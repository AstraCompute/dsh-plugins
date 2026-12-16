/**
 * Small read-only ZIP reader with CRC and size verification. It is sufficient
 * for OOXML packages and avoids depending on system unzip/python at validation
 * time. Supports stored/deflated entries and ZIP64 records.
 */
import zlib from 'node:zlib';

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;

export class ZipFormatError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ZipFormatError';
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function readU16(buffer, offset) {
  return buffer.readUInt16LE(offset);
}

function readU32(buffer, offset) {
  return buffer.readUInt32LE(offset);
}

function readU64(buffer, offset) {
  const value = buffer.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ZipFormatError('ZIP64 value exceeds JavaScript safe integer range');
  return Number(value);
}

function parseZip64Extra(extra, fields) {
  let pos = 0;
  while (pos + 4 <= extra.length) {
    const id = extra.readUInt16LE(pos);
    const size = extra.readUInt16LE(pos + 2);
    const dataStart = pos + 4;
    const dataEnd = dataStart + size;
    if (dataEnd > extra.length) break;
    if (id === 0x0001) {
      let p = dataStart;
      if (fields.uncompressedSize === 0xffffffff) {
        if (p + 8 > dataEnd) throw new ZipFormatError('truncated ZIP64 extra field');
        fields.uncompressedSize = readU64(extra, p);
        p += 8;
      }
      if (fields.compressedSize === 0xffffffff) {
        if (p + 8 > dataEnd) throw new ZipFormatError('truncated ZIP64 extra field');
        fields.compressedSize = readU64(extra, p);
        p += 8;
      }
      if (fields.localHeaderOffset === 0xffffffff) {
        if (p + 8 > dataEnd) throw new ZipFormatError('truncated ZIP64 extra field');
        fields.localHeaderOffset = readU64(extra, p);
        p += 8;
      }
      if (fields.diskStart === 0xffff) {
        if (p + 4 > dataEnd) throw new ZipFormatError('truncated ZIP64 extra field');
        fields.diskStart = extra.readUInt32LE(p);
      }
    }
    pos = dataEnd;
  }
}

/**
 * Parse the central directory of a ZIP buffer.
 *
 * @param {Buffer} buffer
 * @param {{maxEntries?: number, maxEntryUncompressed?: number, maxTotalUncompressed?: number}} [options]
 * @returns {{
 *   entries: Array<object>, byName: Map<string, object>, errors: string[], warnings: string[],
 *   meta: {zip64: boolean, comment: string},
 *   readEntry: (entry: object|string) => Buffer,
 *   isDirectory: (name: string) => boolean,
 * }}
 */
export function readZip(buffer, options = {}) {
  const maxEntries = options.maxEntries ?? 50_000;
  const maxEntryUncompressed = options.maxEntryUncompressed ?? 128 * 1024 * 1024;
  const maxTotalUncompressed = options.maxTotalUncompressed ?? 512 * 1024 * 1024;

  if (!Buffer.isBuffer(buffer) || buffer.length < 22) throw new ZipFormatError('file is too small to be a ZIP archive');
  if (buffer.length >= 4 && buffer.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) {
    throw new ZipFormatError('file is an OLE compound document, not a ZIP-based Office file');
  }

  const errors = [];
  const warnings = [];
  const minEocd = Math.max(0, buffer.length - 22 - 0xffff);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minEocd; i--) {
    if (readU32(buffer, i) === SIG_EOCD) {
      const commentLength = readU16(buffer, i + 20);
      if (i + 22 + commentLength <= buffer.length) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset < 0) throw new ZipFormatError('ZIP end-of-central-directory record not found');

  const diskNumber = readU16(buffer, eocdOffset + 4);
  const centralDisk = readU16(buffer, eocdOffset + 6);
  const entriesOnDisk = readU16(buffer, eocdOffset + 8);
  let totalEntries = readU16(buffer, eocdOffset + 10);
  let centralSize = readU32(buffer, eocdOffset + 12);
  let centralOffset = readU32(buffer, eocdOffset + 16);
  const comment = buffer.subarray(eocdOffset + 22, eocdOffset + 22 + readU16(buffer, eocdOffset + 20)).toString('utf8');
  let zip64 = false;
  let zip64EntriesOnDisk = null;
  let zip64DiskNumber = 0;
  let zip64CentralDisk = 0;

  if (totalEntries === 0xffff || entriesOnDisk === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    const locatorOffset = eocdOffset - 20;
    if (locatorOffset < 0 || readU32(buffer, locatorOffset) !== SIG_ZIP64_LOCATOR) {
      throw new ZipFormatError('ZIP64 locator is missing');
    }
    const zip64Offset = readU64(buffer, locatorOffset + 8);
    if (zip64Offset + 56 > buffer.length || readU32(buffer, zip64Offset) !== SIG_ZIP64_EOCD) {
      throw new ZipFormatError('ZIP64 end-of-central-directory record is missing');
    }
    const recordSize = readU64(buffer, zip64Offset + 4);
    if (recordSize < 44 || zip64Offset + 12 + recordSize > buffer.length) {
      throw new ZipFormatError('ZIP64 end-of-central-directory record is truncated');
    }
    zip64DiskNumber = readU32(buffer, zip64Offset + 16);
    zip64CentralDisk = readU32(buffer, zip64Offset + 20);
    zip64EntriesOnDisk = readU64(buffer, zip64Offset + 24);
    totalEntries = readU64(buffer, zip64Offset + 32);
    centralSize = readU64(buffer, zip64Offset + 40);
    centralOffset = readU64(buffer, zip64Offset + 48);
    zip64 = true;
  }

  if (zip64) {
    if (zip64DiskNumber !== 0 || zip64CentralDisk !== 0 || (zip64EntriesOnDisk ?? totalEntries) !== totalEntries) {
      errors.push('multi-disk ZIP archives are not supported');
    }
  } else if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== totalEntries) {
    errors.push('multi-disk ZIP archives are not supported');
  }

  if (!Number.isSafeInteger(totalEntries) || totalEntries < 0 || totalEntries > maxEntries) {
    throw new ZipFormatError(`ZIP archive has an unsupported entry count (${totalEntries}); limit is ${maxEntries}`);
  }
  if (centralOffset + centralSize > buffer.length) {
    throw new ZipFormatError('ZIP central directory points beyond the end of the file');
  }

  const entries = [];
  const byName = new Map();
  let pos = centralOffset;
  let totalUncompressed = 0;

  for (let index = 0; index < totalEntries; index++) {
    if (pos + 46 > buffer.length || readU32(buffer, pos) !== SIG_CENTRAL) {
      errors.push(`central directory entry ${index + 1} has an invalid signature`);
      break;
    }
    const flags = readU16(buffer, pos + 8);
    const method = readU16(buffer, pos + 10);
    const crc = readU32(buffer, pos + 16);
    const nameLength = readU16(buffer, pos + 28);
    const extraLength = readU16(buffer, pos + 30);
    const commentLength = readU16(buffer, pos + 32);
    const fields = {
      uncompressedSize: readU32(buffer, pos + 24),
      compressedSize: readU32(buffer, pos + 20),
      localHeaderOffset: readU32(buffer, pos + 42),
      diskStart: readU16(buffer, pos + 34),
    };
    const nameStart = pos + 46;
    const extraStart = nameStart + nameLength;
    const next = extraStart + extraLength + commentLength;
    if (next > buffer.length) {
      errors.push(`central directory entry ${index + 1} is truncated`);
      break;
    }
    const rawName = buffer.subarray(nameStart, nameStart + nameLength);
    const name = rawName.toString('utf8');
    if (fields.uncompressedSize === 0xffffffff || fields.compressedSize === 0xffffffff
      || fields.localHeaderOffset === 0xffffffff || fields.diskStart === 0xffff) {
      try {
        parseZip64Extra(buffer.subarray(extraStart, extraStart + extraLength), fields);
      } catch (error) {
        errors.push(`entry "${name}": ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const isDirectory = name.endsWith('/');
    const entry = {
      name,
      method,
      flags,
      crc32: crc,
      compressedSize: fields.compressedSize,
      uncompressedSize: fields.uncompressedSize,
      localHeaderOffset: fields.localHeaderOffset,
      isDirectory,
      index,
    };
    pos = next;

    if (name.length === 0) {
      errors.push(`entry ${index + 1} has an empty name`);
      continue;
    }
    if (name.startsWith('/') || /^[A-Za-z]:[\\/]/.test(name) || /(^|\/)\.\.(\/|$)/.test(name)) {
      errors.push(`unsafe path in ZIP entry: ${name}`);
    }
    if ((flags & 0x0001) !== 0) {
      errors.push(`entry "${name}" is encrypted; encrypted ZIP packages are not supported`);
    }
    if (method !== 0 && method !== 8) {
      errors.push(`entry "${name}" uses unsupported compression method ${method}`);
    }
    entries.push(entry);
    if (isDirectory) continue;
    if (byName.has(name)) {
      errors.push(`duplicate ZIP entry: ${name}`);
      continue;
    }
    byName.set(name, entry);
    if (entry.uncompressedSize > maxEntryUncompressed) {
      errors.push(`entry "${name}" is too large to validate (${entry.uncompressedSize} bytes)`);
    }
    totalUncompressed += entry.uncompressedSize;
  }

  if (pos !== centralOffset + centralSize) {
    warnings.push(`central directory size mismatch (declared ${centralSize}, consumed ${pos - centralOffset})`);
  }
  if (totalUncompressed > maxTotalUncompressed) {
    errors.push(`archive expands to ${totalUncompressed} bytes, above the validation limit of ${maxTotalUncompressed}`);
  }

  const cache = new Map();
  const readEntry = (entryOrName) => {
    const entry = typeof entryOrName === 'string' ? byName.get(entryOrName) : entryOrName;
    if (entry === undefined) throw new ZipFormatError(`entry not found: ${String(entryOrName)}`);
    if (entry.isDirectory) return Buffer.alloc(0);
    if (cache.has(entry.name)) return cache.get(entry.name);
    const off = entry.localHeaderOffset;
    if (off + 30 > buffer.length || readU32(buffer, off) !== SIG_LOCAL) {
      throw new ZipFormatError(`local header is invalid for entry "${entry.name}"`);
    }
    const localNameLength = readU16(buffer, off + 26);
    const localExtraLength = readU16(buffer, off + 28);
    const dataStart = off + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > buffer.length) throw new ZipFormatError(`entry "${entry.name}" data is truncated`);
    const raw = buffer.subarray(dataStart, dataEnd);
    let data;
    if (entry.method === 0) {
      data = Buffer.from(raw);
    } else if (entry.method === 8) {
      if (entry.uncompressedSize > maxEntryUncompressed) {
        throw new ZipFormatError(`entry "${entry.name}" exceeds the per-entry validation limit`);
      }
      try {
        data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(entry.uncompressedSize, 0) + 1 });
      } catch (error) {
        throw new ZipFormatError(`entry "${entry.name}" could not be inflated: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else {
      throw new ZipFormatError(`entry "${entry.name}" uses unsupported compression method ${entry.method}`);
    }
    if (data.length !== entry.uncompressedSize) {
      throw new ZipFormatError(`entry "${entry.name}" has size ${data.length}, expected ${entry.uncompressedSize}`);
    }
    const actualCrc = crc32(data);
    if (actualCrc !== entry.crc32) {
      throw new ZipFormatError(`entry "${entry.name}" failed CRC check (got ${actualCrc.toString(16)}, expected ${entry.crc32.toString(16)})`);
    }
    cache.set(entry.name, data);
    return data;
  };

  return {
    entries,
    byName,
    errors,
    warnings,
    meta: { zip64, comment },
    readEntry,
    isDirectory: (name) => name.endsWith('/'),
  };
}
