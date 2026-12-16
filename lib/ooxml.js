/**
 * Structural validation for OOXML packages (docx / pptx / xlsx).
 *
 * The checks are deterministic and package-level: ZIP integrity, XML
 * well-formedness, content types, relationship targets and cross references,
 * required format parts, plus a few format-specific content signals (tracked
 * changes, empty slides/sheets, formula results and error cells).
 *
 * They do NOT verify rendered layout. Callers must still render changed pages.
 */
import { readZip } from './zip.js';
import { attr, children, descendants, firstChild, parseXml, textContent } from './xml.js';

const MAX_XML_PART_BYTES = 32 * 1024 * 1024;
const ERROR_VALUE_RE = /^#(?:REF!|DIV\/0!|VALUE!|NAME\?|NUM!|N\/A|NULL!|SPILL!|CALC!|FIELD!|BLOCKED!|UNKNOWN!|CONNECT!|GETTING_DATA)$/;
const OFFICE_FAMILY = {
  docx: {
    main: 'word/document.xml',
    title: 'Word (docx)',
    contentType: /^application\/vnd\.(?:openxmlformats-officedocument\.wordprocessingml\.|ms-word\.).*main\+xml$/i,
  },
  pptx: {
    main: 'ppt/presentation.xml',
    title: 'PowerPoint (pptx)',
    contentType: /^application\/vnd\.(?:openxmlformats-officedocument\.presentationml\.|ms-powerpoint\.).*main\+xml$/i,
  },
  xlsx: {
    main: 'xl/workbook.xml',
    title: 'Excel (xlsx)',
    contentType: /^application\/vnd\.(?:openxmlformats-officedocument\.spreadsheetml\.|ms-excel\.).*main\+xml$/i,
  },
};

function decodeXml(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return new TextDecoder('utf-16le', { fatal: true }).decode(buffer);
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return new TextDecoder('utf-16be', { fatal: true }).decode(buffer);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
}

function relationshipAttribute(node) {
  if (!node?.attrs) return undefined;
  if (typeof node.attrs['r:id'] === 'string') return node.attrs['r:id'];
  for (const [key, value] of Object.entries(node.attrs)) {
    if (key.includes(':') && key.slice(key.indexOf(':') + 1) === 'id') return value;
  }
  return undefined;
}

function normalizePartPath(partName) {
  return partName.replace(/^\/+/, '');
}

function relsPathForPart(partName) {
  if (partName === '') return '_rels/.rels';
  const slash = partName.lastIndexOf('/');
  const dir = slash >= 0 ? partName.slice(0, slash + 1) : '';
  return `${dir}_rels/${partName.slice(slash + 1)}.rels`;
}

function relsSourcePart(relsPath) {
  if (relsPath === '_rels/.rels') return '';
  const match = /^(.*?)\/?_rels\/([^/]+)\.rels$/.exec(relsPath);
  if (!match) return null;
  return `${match[1] ? `${match[1]}/` : ''}${match[2]}`;
}

function resolveRelationshipTarget(sourcePart, target) {
  let normalized = target;
  const hash = normalized.indexOf('#');
  if (hash >= 0) normalized = normalized.slice(0, hash);
  if (normalized.startsWith('/')) normalized = normalized.slice(1);
  else {
    const slash = sourcePart.lastIndexOf('/');
    normalized = `${slash >= 0 ? sourcePart.slice(0, slash + 1) : ''}${normalized}`;
  }
  const out = [];
  for (const segment of normalized.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (out.length === 0) return null;
      out.pop();
    } else {
      out.push(segment);
    }
  }
  return out.join('/');
}

function isExternalUri(target) {
  return /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//');
}

function countTextChars(root) {
  let total = 0;
  for (const node of descendants(root, 't')) total += textContent(node).length;
  return total;
}

function columnName(index) {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function cellRef(cell, rowIndex, cellIndex) {
  const given = attr(cell, 'r');
  if (typeof given === 'string' && given.length > 0) return given;
  return `${columnName(cellIndex)}${rowIndex + 1}`;
}

function checkTitle(kind) {
  return OFFICE_FAMILY[kind]?.title ?? kind.toUpperCase();
}

/**
 * Validate the structural integrity of a docx / pptx / xlsx buffer.
 *
 * @param {{kind: 'docx'|'pptx'|'xlsx', buffer: Buffer, filePath?: string}} input
 */
export function validateOoxml({ kind, buffer, filePath = '' }) {
  const family = OFFICE_FAMILY[kind];
  if (family === undefined) throw new Error(`unsupported OOXML kind: ${kind}`);

  const issues = [];
  const checks = [];
  const stats = {};
  let errorCount = 0;
  let warningCount = 0;

  const addIssue = (severity, code, message, location) => {
    issues.push({ severity, code, message, ...(location ? { location } : {}) });
    if (severity === 'error') errorCount++;
    else warningCount++;
  };
  const error = (code, message, location) => addIssue('error', code, message, location);
  const warning = (code, message, location) => addIssue('warning', code, message, location);
  const finish = () => ({
    kind,
    title: checkTitle(kind),
    filePath,
    ok: errorCount === 0,
    verdict: errorCount === 0 ? (warningCount > 0 ? 'WARN' : 'PASS') : 'FAIL',
    checks,
    issues,
    stats,
    visualCheckRequired: true,
    errorCount,
    warningCount,
  });
  const stage = (id, title, fn) => {
    const e0 = errorCount;
    const w0 = warningCount;
    let detail;
    try {
      detail = fn();
    } catch (caught) {
      error('VALIDATOR_ERROR', `unexpected validation error: ${caught instanceof Error ? caught.message : String(caught)}`);
    }
    checks.push({
      id,
      title,
      status: errorCount > e0 ? 'fail' : warningCount > w0 ? 'warn' : 'pass',
      ...(typeof detail === 'string' && detail.length > 0 ? { detail } : {}),
    });
  };

  let zip;
  try {
    zip = readZip(buffer);
  } catch (caught) {
    error('ZIP_FORMAT', caught instanceof Error ? caught.message : String(caught));
    checks.push({ id: 'zip', title: 'ZIP 包完整性', status: 'fail' });
    return finish();
  }

  for (const message of zip.errors) error('ZIP_STRUCTURE', message);
  for (const message of zip.warnings) warning('ZIP_WARNING', message);

  const parts = new Map();
  const fileEntries = zip.entries.filter((entry) => !entry.isDirectory);
  let extractedBytes = 0;
  const MAX_EXTRACTED_BYTES = 512 * 1024 * 1024;
  for (const entry of fileEntries) {
    if (extractedBytes + entry.uncompressedSize > MAX_EXTRACTED_BYTES) {
      error('ZIP_TOO_LARGE', `解压总量超过校验上限 ${MAX_EXTRACTED_BYTES} 字节，停止继续解压（已检查 ${parts.size} 个条目）`);
      break;
    }
    try {
      const data = zip.readEntry(entry);
      parts.set(entry.name, data);
      extractedBytes += data.length;
    } catch (caught) {
      error('ZIP_INTEGRITY', caught instanceof Error ? caught.message : String(caught), entry.name);
    }
  }
  stats.fileParts = fileEntries.length;
  checks.push({
    id: 'zip',
    title: 'ZIP 包完整性',
    status: errorCount > 0 && issues.some((item) => item.code.startsWith('ZIP_')) ? 'fail' : 'pass',
    detail: `${fileEntries.length} 个文件条目；逐一校验了中央目录、CRC 与压缩后大小`,
  });

  const xmlDocs = new Map();
  const xmlPartNames = [...parts.keys()].filter((name) => name.endsWith('.xml') || name.endsWith('.rels')).sort();
  stage('xml', 'XML 良构性', () => {
    let parsed = 0;
    let skipped = 0;
    for (const name of xmlPartNames) {
      const data = parts.get(name);
      if (data.length > MAX_XML_PART_BYTES) {
        warning('XML_TOO_LARGE', `XML 部件 ${name} 超过 32 MiB，跳过深度解析`, name);
        skipped++;
        continue;
      }
      let text;
      try {
        text = decodeXml(data);
      } catch (caught) {
        error('XML_ENCODING', `XML 部件编码无法解析：${caught instanceof Error ? caught.message : String(caught)}`, name);
        continue;
      }
      const parsedXml = parseXml(text);
      if (!parsedXml.ok) {
        for (const problem of parsedXml.errors.slice(0, 5)) {
          error('XML_MALFORMED', `${problem.message}（第 ${problem.line} 行第 ${problem.column} 列）`, name);
        }
      } else {
        xmlDocs.set(name, parsedXml.root);
        parsed++;
      }
    }
    return `${parsed} 个 XML/RELS 部件解析通过${skipped > 0 ? `，${skipped} 个因体积跳过` : ''}`;
  });

  const defaults = new Map();
  const overrides = new Map();
  let contentTypesRoot;
  stage('content-types', '[Content_Types].xml 与部件类型覆盖', () => {
    if (!parts.has('[Content_Types].xml')) {
      error('CONTENT_TYPES_MISSING', '缺少 [Content_Types].xml');
      return '缺少内容类型清单';
    }
    contentTypesRoot = xmlDocs.get('[Content_Types].xml');
    if (!contentTypesRoot) return '内容类型清单无法解析，跳过覆盖检查';
    if (contentTypesRoot.local !== 'Types') {
      error('CONTENT_TYPES_ROOT', `[Content_Types].xml 根元素应为 Types，实际为 ${contentTypesRoot.name}`);
    }
    for (const node of contentTypesRoot.children) {
      if (node.local === 'Default') {
        const ext = (attr(node, 'Extension') ?? '').toLowerCase();
        const type = attr(node, 'ContentType') ?? '';
        if (!ext) error('CONTENT_TYPES_DEFAULT', 'Default 条目缺少 Extension');
        else if (defaults.has(ext)) error('CONTENT_TYPES_DUPLICATE', `重复的 Default Extension="${ext}"`);
        else defaults.set(ext, type);
      } else if (node.local === 'Override') {
        const partName = normalizePartPath(attr(node, 'PartName') ?? '');
        const type = attr(node, 'ContentType') ?? '';
        if (!partName) error('CONTENT_TYPES_OVERRIDE', 'Override 条目缺少 PartName');
        else if (overrides.has(partName)) error('CONTENT_TYPES_DUPLICATE', `重复的 Override PartName="/${partName}"`);
        else overrides.set(partName, type);
      }
    }
    for (const [partName] of overrides) {
      if (!parts.has(partName)) error('CONTENT_TYPE_ORPHAN', `Override 指向不存在的部件：/${partName}`, partName);
    }
    let missing = 0;
    for (const name of parts.keys()) {
      if (name === '[Content_Types].xml') continue;
      const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
      if (overrides.has(name)) continue;
      if (ext && defaults.has(ext)) continue;
      error('CONTENT_TYPE_MISSING', `部件 ${name} 没有对应的 Override 或 Default 内容类型`, name);
      missing++;
    }
    return `${defaults.size} 个 Default、${overrides.size} 个 Override，覆盖 ${parts.size - 1} 个部件${missing > 0 ? `，缺失 ${missing} 个` : ''}`;
  });

  const relationshipsByPart = new Map();
  const allRelationships = [];
  stage('relationships', '关系部件与内部目标', () => {
    if (!parts.has('_rels/.rels')) error('PACKAGE_RELS_MISSING', '缺少包级关系文件 _rels/.rels');
    let relationshipCount = 0;
    for (const name of xmlPartNames) {
      if (!name.endsWith('.rels')) continue;
      const root = xmlDocs.get(name);
      if (!root) continue;
      if (root.local !== 'Relationships') {
        error('RELS_ROOT', `关系文件根元素应为 Relationships，实际为 ${root.name}`, name);
        continue;
      }
      const sourcePart = relsSourcePart(name);
      if (sourcePart === null) {
        error('RELS_PATH', `关系部件路径不合法：${name}`, name);
        continue;
      }
      if (sourcePart !== '' && !parts.has(sourcePart)) {
        error('RELS_ORPHAN', `关系部件 ${name} 对应的源部件 ${sourcePart} 不存在`, name);
        continue;
      }
      const map = new Map();
      relationshipsByPart.set(sourcePart, map);
      for (const rel of children(root, 'Relationship')) {
        relationshipCount++;
        const id = attr(rel, 'Id');
        const type = attr(rel, 'Type');
        const target = attr(rel, 'Target');
        const mode = (attr(rel, 'TargetMode') ?? '').toLowerCase();
        if (!id) { error('RELS_ID', `关系缺少 Id（${name}）`, name); continue; }
        if (!type) error('RELS_TYPE', `关系 ${id} 缺少 Type`, name);
        if (target === undefined || target === '') { error('RELS_TARGET', `关系 ${id} 缺少 Target`, name); continue; }
        if (map.has(id)) {
          error('RELS_DUPLICATE_ID', `关系 Id 重复：${id}（${name}）`, name);
          continue;
        }
        const external = mode === 'external';
        let resolved = null;
        let exists = null;
        if (!external) {
          if (isExternalUri(target)) {
            warning('RELS_EXTERNAL_MODE', `关系 ${id} 指向外部 URI，但没有标记 TargetMode="External"：${target}`, name);
          } else {
            resolved = resolveRelationshipTarget(sourcePart, target);
            if (resolved === null) {
              error('RELS_ESCAPE', `关系 ${id} 的目标越出包根目录：${target}`, name);
            } else if (parts.has(resolved)) {
              exists = true;
            } else {
              let decoded = null;
              try { decoded = decodeURIComponent(resolved); } catch { /* invalid escaping */ }
              if (decoded !== null && parts.has(decoded)) {
                resolved = decoded;
                exists = true;
              } else {
                exists = false;
                error('RELS_BROKEN_TARGET', `关系 ${id} 指向不存在的部件：${resolved}`, name);
              }
            }
          }
        }
        const relationship = { id, type, target, external, resolved, exists, source: sourcePart, relsPart: name };
        map.set(id, relationship);
        allRelationships.push(relationship);
      }
    }
    return `${allRelationships.length} 条关系，内部目标均存在`;
  });

  // Every prefixed relationship attribute (for example r:id / r:embed / r:link)
  // must resolve through the owning part's relationship map.
  stage('relationship-refs', 'XML 中的关系引用', () => {
    let checked = 0;
    for (const [name, root] of xmlDocs) {
      if (name.endsWith('.rels') || name === '[Content_Types].xml' || name === '_rels/.rels') continue;
      const rels = relationshipsByPart.get(name);
      const stack = [root];
      while (stack.length > 0) {
        const node = stack.pop();
        for (const [key, value] of Object.entries(node.attrs)) {
          if (!key.startsWith('r:') || value === '') continue;
          checked++;
          if (!rels || !rels.has(value)) {
            error('RELS_DANGLING_REFERENCE', `<${node.name}> 引用了不存在的关系 ${key}="${value}"`, name);
          }
        }
        for (const child of node.children) stack.push(child);
      }
    }
    return `检查了 ${checked} 处 r:* 引用，全部能解析到关系`;
  });

  const conventionsMain = family.main;
  let mainPart = conventionsMain;
  let mainContentType;
  stage('main-part', '主文档部件与内容类型', () => {
    const packageRels = relationshipsByPart.get('') ?? new Map();
    const officeDocument = [...packageRels.values()].find((rel) => /\/officeDocument$/i.test(rel.type));
    if (!officeDocument) {
      error('MAIN_PART_RELS', '包级关系中缺少 officeDocument 关系');
    } else if (officeDocument.resolved) {
      mainPart = officeDocument.resolved;
    }
    if (!parts.has(mainPart)) {
      error('MAIN_PART_MISSING', `主文档部件不存在：${mainPart}`, mainPart);
    }
    if (!xmlDocs.has(mainPart)) {
      error('MAIN_PART_UNREADABLE', `主文档部件无法解析：${mainPart}`, mainPart);
    }
    mainContentType = overrides.get(mainPart) ?? defaults.get(mainPart.slice(mainPart.lastIndexOf('.') + 1).toLowerCase());
    if (!mainContentType) {
      error('MAIN_PART_CONTENT_TYPE_MISSING', `主文档部件缺少内容类型：${mainPart}`, mainPart);
    } else if (!family.contentType.test(mainContentType)) {
      error('MAIN_PART_CONTENT_TYPE', `主文档内容类型与 ${kind} 不匹配：${mainContentType}`, mainPart);
    }
    return `${mainPart}${mainContentType ? `（${mainContentType}）` : ''}`;
  });

  const mainRoot = xmlDocs.get(mainPart);
  if (!mainRoot) return finish();

  if (kind === 'docx') validateDocx({ mainRoot, issues, checks, stats, error, warning, stage, addIssue });
  else if (kind === 'pptx') validatePptx({ mainRoot, mainPart, xmlDocs, relationshipsByPart, checks, stats, error, warning, stage });
  else validateXlsx({ mainRoot, mainPart, xmlDocs, relationshipsByPart, checks, stats, error, warning, stage });

  stats.relationships = allRelationships.length;
  stats.mainPart = mainPart;
  stats.mainContentType = mainContentType;
  return finish();
}

function validateDocx({ mainRoot, checks, stats, error, warning, stage }) {
  stage('format-docx', 'Word 文档结构', () => {
    if (mainRoot.local !== 'document') {
      error('DOCX_ROOT', `word/document.xml 根元素应为 document，实际为 ${mainRoot.name}`);
      return '根元素不正确';
    }
    const body = firstChild(mainRoot, 'body');
    if (!body) {
      error('DOCX_BODY', 'word/document.xml 缺少 body');
      return '缺少 body';
    }
    const paragraphs = descendants(body, 'p').length;
    const tables = descendants(body, 'tbl').length;
    const runs = descendants(body, 'r').length;
    const sections = descendants(body, 'sectPr').length;
    const drawings = descendants(body, 'drawing').length + descendants(body, 'pict').length;
    const textChars = countTextChars(body);
    const insertions = descendants(body, 'ins').length;
    const deletions = descendants(body, 'del').length;
    stats.paragraphs = paragraphs;
    stats.tables = tables;
    stats.runs = runs;
    stats.sections = sections;
    stats.drawings = drawings;
    stats.textChars = textChars;
    stats.trackedInsertions = insertions;
    stats.trackedDeletions = deletions;
    if (textChars === 0 && tables === 0 && drawings === 0) {
      warning('DOCX_EMPTY', '文档正文没有可见文字、表格或图片，请确认这是有意为之');
    }
    if (insertions + deletions > 0) {
      warning('DOCX_TRACKED_CHANGES', `文档包含修订标记（插入 ${insertions}、删除 ${deletions}）；不同软件对修订的显示/接受状态可能不同，交付前请确认`);
    }
    return `${paragraphs} 段、${tables} 个表格、${runs} 个 run、${sections} 个节、${textChars} 个正文文本字符`;
  });
}

function validatePptx({ mainRoot, mainPart, xmlDocs, relationshipsByPart, checks, stats, error, warning, stage }) {
  stage('format-pptx', 'PowerPoint 幻灯片结构', () => {
    if (mainRoot.local !== 'presentation') {
      error('PPTX_ROOT', `ppt/presentation.xml 根元素应为 presentation，实际为 ${mainRoot.name}`);
      return '根元素不正确';
    }
    const slideList = firstChild(mainRoot, 'sldIdLst');
    const slideIds = slideList ? children(slideList, 'sldId') : [];
    if (slideIds.length === 0) {
      error('PPTX_NO_SLIDES', '演示文稿没有任何幻灯片（p:sldIdLst 为空或缺失）');
    }
    const slideSize = firstChild(mainRoot, 'sldSz');
    if (!slideSize) warning('PPTX_NO_SLIDE_SIZE', '缺少幻灯片尺寸 p:sldSz');
    const mainRels = relationshipsByPart.get(mainPart) ?? new Map();
    const slides = [];
    let emptySlides = 0;
    let hiddenSlides = 0;
    for (let i = 0; i < slideIds.length; i++) {
      const slideId = slideIds[i];
      const rId = relationshipAttribute(slideId);
      const rel = rId ? mainRels.get(rId) : undefined;
      const slidePart = rel?.resolved;
      const root = slidePart ? xmlDocs.get(slidePart) : undefined;
      const info = { index: i + 1, part: slidePart ?? null, hidden: false, empty: false, textChars: 0, shapes: 0 };
      if (!root) {
        info.empty = true;
        emptySlides++;
        error('PPTX_SLIDE_UNREADABLE', `第 ${i + 1} 张幻灯片的部件无法解析或不存在（r:id=${rId ?? '缺失'}）`, slidePart ?? mainPart);
        slides.push(info);
        continue;
      }
      const shapes = descendants(root, 'sp').length;
      const pictures = descendants(root, 'pic').length;
      const tables = descendants(root, 'tbl').length;
      const frames = descendants(root, 'graphicFrame').length;
      const textChars = countTextChars(root);
      const hidden = attr(root, 'show') === '0' || attr(root, 'show') === 'false';
      const empty = shapes === 0 && pictures === 0 && tables === 0 && frames === 0 && textChars === 0;
      info.hidden = hidden;
      info.empty = empty;
      info.textChars = textChars;
      info.shapes = shapes;
      info.pictures = pictures;
      info.tables = tables;
      if (hidden) hiddenSlides++;
      if (empty) {
        emptySlides++;
        warning('PPTX_EMPTY_SLIDE', `第 ${i + 1} 张幻灯片没有可见文本或形状，请确认不是误留空白页`, slidePart);
      }
      slides.push(info);
    }
    const slideImageRels = [...relationshipsByPart.values()].flatMap((map) => [...map.values()])
      .filter((rel) => /\/(?:image|video|audio)$/i.test(rel.type));
    stats.slideCount = slideIds.length;
    stats.hiddenSlides = hiddenSlides;
    stats.emptySlides = emptySlides;
    stats.slideImages = slideImageRels.length;
    stats.slideSize = slideSize ? { cx: attr(slideSize, 'cx') ?? null, cy: attr(slideSize, 'cy') ?? null } : null;
    stats.slides = slides;
    return `${slideIds.length} 张幻灯片（隐藏 ${hiddenSlides}、空白 ${emptySlides}），${slideImageRels.length} 个图片/音视频关系`;
  });
  checks.push({
    id: 'pptx-layout-limit',
    title: '版面与文本溢出检查',
    status: 'skip',
    detail: 'python-pptx 与包结构检查都无法测量文本是否溢出或重叠；必须用 document_render 查看受影响幻灯片',
  });
}

function validateXlsx({ mainRoot, mainPart, xmlDocs, relationshipsByPart, checks, stats, error, warning, stage }) {
  stage('format-xlsx', 'Excel 工作簿结构', () => {
    if (mainRoot.local !== 'workbook') {
      error('XLSX_ROOT', `xl/workbook.xml 根元素应为 workbook，实际为 ${mainRoot.name}`);
      return '根元素不正确';
    }
    const sheetsNode = firstChild(mainRoot, 'sheets');
    const sheetNodes = sheetsNode ? children(sheetsNode, 'sheet') : [];
    if (sheetNodes.length === 0) {
      error('XLSX_NO_SHEETS', '工作簿没有任何工作表（sheets 为空或缺失）');
      return '没有工作表';
    }
    const mainRels = relationshipsByPart.get(mainPart) ?? new Map();
    const names = new Set();
    const sheets = [];
    let totalCells = 0;
    let totalFormulas = 0;
    let totalUncached = 0;
    let totalErrorCells = 0;
    let chartSheets = 0;
    const uncachedExamples = [];
    const errorExamples = [];
    const newUncachedExamples = [];
    const newErrorExamples = [];

    for (let i = 0; i < sheetNodes.length; i++) {
      const sheet = sheetNodes[i];
      const name = attr(sheet, 'name') ?? `Sheet${i + 1}`;
      const state = attr(sheet, 'state') ?? 'visible';
      const key = name.toLowerCase();
      if (names.has(key)) error('XLSX_DUPLICATE_SHEET', `工作表名称重复（不区分大小写）：${name}`);
      names.add(key);
      const rId = relationshipAttribute(sheet);
      const rel = rId ? mainRels.get(rId) : undefined;
      const sheetPart = rel?.resolved;
      const root = sheetPart ? xmlDocs.get(sheetPart) : undefined;
      const info = {
        name,
        state,
        part: sheetPart ?? null,
        rows: 0,
        cells: 0,
        formulas: 0,
        uncachedFormulas: 0,
        errorCells: 0,
        dimension: null,
      };
      if (!root) {
        error('XLSX_SHEET_UNREADABLE', `工作表「${name}」的部件无法解析或不存在（r:id=${rId ?? '缺失'}）`, sheetPart ?? mainPart);
        sheets.push(info);
        continue;
      }
      if (root.local !== 'worksheet') {
        if (['chartsheet', 'dialogsheet', 'macrosheet'].includes(root.local)) {
          if (root.local === 'chartsheet') chartSheets++;
          sheets.push(info);
          continue;
        }
        error('XLSX_SHEET_ROOT', `工作表「${name}」部件根元素不是 worksheet：${root.name}`, sheetPart);
        sheets.push(info);
        continue;
      }
      const dimensionNode = firstChild(root, 'dimension');
      info.dimension = dimensionNode ? (attr(dimensionNode, 'ref') ?? null) : null;
      const sheetData = firstChild(root, 'sheetData');
      if (!sheetData) {
        warning('XLSX_NO_SHEET_DATA', `工作表「${name}」缺少 sheetData，将被视为空表`, sheetPart);
      } else {
        const rows = children(sheetData, 'row');
        for (let r = 0; r < rows.length; r++) {
          const row = rows[r];
          let rowHasContent = false;
          const cells = children(row, 'c');
          for (let c = 0; c < cells.length; c++) {
            const cell = cells[c];
            const formula = firstChild(cell, 'f');
            const valueNode = firstChild(cell, 'v');
            const inline = firstChild(cell, 'is');
            const type = attr(cell, 't');
            const value = valueNode ? textContent(valueNode) : '';
            const hasContent = formula !== undefined || value.length > 0 || (inline !== undefined && textContent(inline).length > 0);
            if (!hasContent) continue;
            rowHasContent = true;
            info.cells++;
            if (formula !== undefined) {
              info.formulas++;
              // openpyxl writes an empty <v></v> for formulas; a cached empty
              // string is normally tagged t="str", so treat only that as cached.
              if (valueNode === undefined || (value === '' && type !== 'str')) {
                info.uncachedFormulas++;
                const where = `${name}!${cellRef(cell, r, c)}`;
                if (uncachedExamples.length < 8) uncachedExamples.push(where);
                if (newUncachedExamples.length < 4) newUncachedExamples.push(where);
              }
            }
            if (type === 'e' || (formula !== undefined && ERROR_VALUE_RE.test(value))) {
              info.errorCells++;
              const detail = `${name}!${cellRef(cell, r, c)}${value ? ` → ${value}` : ''}`;
              if (errorExamples.length < 12) errorExamples.push(detail);
              if (newErrorExamples.length < 5) newErrorExamples.push(detail);
            }
          }
          if (rowHasContent) info.rows++;
        }
      }
      if (info.cells === 0) warning('XLSX_EMPTY_SHEET', `工作表「${name}」没有任何单元格内容，请确认不是误留空表`, sheetPart);
      if (info.uncachedFormulas > 0) {
        warning('XLSX_UNCACHED_FORMULAS', `工作表「${name}」有 ${info.uncachedFormulas} 个公式没有缓存结果（如 ${newUncachedExamples.slice(0, 3).join('、')}）；用 document_recalculate 重算后再交付`, sheetPart);
      }
      if (info.errorCells > 0) {
        error('XLSX_ERROR_CELLS', `工作表「${name}」有 ${info.errorCells} 个错误值或错误缓存（${newErrorExamples.join('；')}）；请修复公式或说明原因`, sheetPart);
      }
      totalCells += info.cells;
      totalFormulas += info.formulas;
      totalUncached += info.uncachedFormulas;
      totalErrorCells += info.errorCells;
      sheets.push(info);
    }

    for (const definedName of descendants(mainRoot, 'definedName')) {
      const value = textContent(definedName);
      if (value.includes('#REF!')) {
        warning('XLSX_BROKEN_DEFINED_NAME', `定义名称「${attr(definedName, 'name') ?? '(未命名)'}」引用了 #REF!：${value.slice(0, 120)}`);
      }
    }
    let uncachedSummary = '';
    if (totalUncached > 0) uncachedSummary = `未缓存公式 ${totalUncached} 个（${uncachedExamples.slice(0, 4).join('、')}${totalUncached > 4 ? ' 等' : ''}）`;
    let errorSummary = '';
    if (totalErrorCells > 0) errorSummary = `错误值 ${totalErrorCells} 个（${errorExamples.slice(0, 4).join('；')}${totalErrorCells > 4 ? ' 等' : ''}）`;

    stats.sheetCount = sheetNodes.length;
    stats.sheets = sheets;
    stats.chartSheets = chartSheets;
    stats.cells = totalCells;
    stats.formulas = totalFormulas;
    stats.uncachedFormulas = totalUncached;
    stats.errorCells = totalErrorCells;
    return `${sheetNodes.length} 个工作表、${totalCells} 个非空单元格、${totalFormulas} 个公式`
      + `${uncachedSummary ? `；${uncachedSummary}` : ''}${errorSummary ? `；${errorSummary}` : ''}`;
  });
  checks.push({
    id: 'xlsx-values-limit',
    title: '公式计算结果',
    status: stats.formulas > 0 ? 'skip' : 'pass',
    detail: stats.formulas > 0
      ? '本工具只检查已有缓存值；交付前请用 document_recalculate 重算并检查重新计算后的文件'
      : '工作簿不含公式',
  });
}

export { OFFICE_FAMILY };
