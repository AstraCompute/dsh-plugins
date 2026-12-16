/**
 * PDF inspection helpers. Structural validation uses poppler/qpdf when
 * available and degrades explicitly (skipped checks) when they are not.
 * PDF page-level editing lives in scripts/pdf_edit.py.
 */
import fs from 'node:fs/promises';
import { describeRunFailure, runCommand, toolEnv } from './exec.js';

const PDF_HEADER_RE = /%PDF-(\d\.\d)/;
const BASE14_RE = /^(?:Helvetica|Times-Roman|Times-Bold|Times-Italic|Times-BoldItalic|Courier|Courier-Bold|Courier-Oblique|Courier-BoldOblique|Symbol|ZapfDingbats)(?:-.*)?$/;

function parseInfo(text) {
  const fields = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Za-z][A-Za-z0-9 _-]*):\s*(.*)$/.exec(line);
    if (match) fields[match[1].trim().toLowerCase()] = match[2].trim();
  }
  return fields;
}

function short(text, max = 400) {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/**
 * Return the page count using pdfinfo, then qpdf; null when neither is usable.
 */
export async function getPdfPageCount(filePath, { signal } = {}) {
  const info = await runCommand('pdfinfo', [filePath], { timeoutMs: 20_000, env: toolEnv(), signal });
  if (info.code === 0) {
    const fields = parseInfo(info.stdout);
    const pages = Number.parseInt(fields.pages ?? '', 10);
    if (Number.isFinite(pages) && pages > 0) return pages;
  }
  const qpdf = await runCommand('qpdf', ['--show-npages', filePath], { timeoutMs: 20_000, env: toolEnv(), signal });
  if (qpdf.code === 0) {
    const pages = Number.parseInt(qpdf.stdout.trim(), 10);
    if (Number.isFinite(pages) && pages > 0) return pages;
  }
  return null;
}

function parsePdfFonts(text) {
  const lines = text.split(/\r?\n/);
  const fonts = [];
  let headerSeen = false;
  for (const line of lines) {
    if (!headerSeen) {
      if (/\bname\b.*\btype\b.*\bencoding\b.*\bemb\b/.test(line)) headerSeen = true;
      continue;
    }
    if (line.trim() === '' || /^[- ]+$/.test(line)) continue;
    const match = /^(.*?)\s+(yes|no)\s+(yes|no)\s+(yes|no)\s+(\d+)\s+(\d+)\s*$/.exec(line);
    if (!match) continue;
    const prefix = match[1].trim();
    const nameMatch = /^(\S+)/.exec(prefix);
    fonts.push({
      name: nameMatch ? nameMatch[1] : prefix,
      embedded: match[2] === 'yes',
      subset: match[3] === 'yes',
      unicode: match[4] === 'yes',
    });
  }
  return fonts;
}

function bufferHasEncryptMarker(buffer) {
  // Cheap heuristic used only when pdfinfo is unavailable.
  const text = buffer.toString('latin1');
  return /\/Encrypt\s*(?:\d+\s+\d+\s+R|<<)/.test(text);
}

/**
 * Validate a PDF and gather page/font/text evidence.
 *
 * @param {{filePath: string, signal?: AbortSignal}} input
 */
export async function validatePdf({ filePath, signal }) {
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

  const stat = await fs.stat(filePath);
  stats.fileSize = stat.size;
  let headerBuffer;
  try {
    const handle = await fs.open(filePath, 'r');
    try {
      headerBuffer = Buffer.alloc(Math.min(2048, stat.size));
      await handle.read(headerBuffer, 0, headerBuffer.length, 0);
    } finally {
      await handle.close();
    }
  } catch (caught) {
    error('PDF_READ', `无法读取 PDF：${caught instanceof Error ? caught.message : String(caught)}`);
    return {
      kind: 'pdf', title: 'PDF', filePath, ok: false, verdict: 'FAIL', checks, issues, stats,
      visualCheckRequired: true, errorCount, warningCount,
    };
  }
  const headerText = headerBuffer.toString('latin1');
  const headerMatch = PDF_HEADER_RE.exec(headerText);
  if (headerMatch) {
    stats.pdfVersion = headerMatch[1];
    checks.push({ id: 'pdf-header', title: 'PDF 文件头', status: 'pass', detail: `%PDF-${headerMatch[1]}` });
  } else {
    error('PDF_HEADER', '文件头 2048 字节内没有找到 %PDF-x.y 标记，可能不是 PDF 或文件已损坏');
    checks.push({ id: 'pdf-header', title: 'PDF 文件头', status: 'fail', detail: '缺少 %PDF-x.y' });
  }

  let infoFields = null;
  let encrypted = null;
  let pdfinfoFailed = false;
  const info = await runCommand('pdfinfo', [filePath], { timeoutMs: 20_000, env: toolEnv(), signal });
  let pdfinfoAvailable = true;
  if (info.spawnError === 'ENOENT') {
    pdfinfoAvailable = false;
  } else if (info.code === 0) {
    infoFields = parseInfo(info.stdout);
    stats.pdfVersion = infoFields['pdf version'] ?? stats.pdfVersion;
    stats.title = infoFields.title ?? '';
    stats.author = infoFields.author ?? '';
    stats.creator = infoFields.creator ?? '';
    stats.producer = infoFields.producer ?? '';
    stats.pageSize = infoFields['page size'] ?? '';
    stats.optimized = infoFields.optimized ?? '';
    encrypted = /^yes\b/i.test(infoFields.encrypted ?? '');
    stats.encrypted = encrypted;
    const pages = Number.parseInt(infoFields.pages ?? '', 10);
    if (Number.isFinite(pages)) stats.pages = pages;
  } else {
    const combined = `${info.stderr}\n${info.stdout}`;
    if (/password|encrypted/i.test(combined)) {
      encrypted = true;
      stats.encrypted = true;
    } else {
      pdfinfoFailed = true;
      error('PDF_INFO_FAILED', `pdfinfo 无法读取该 PDF：${short(combined) || describeRunFailure(info)}`);
    }
  }

  if (info.spawnError === 'ENOENT') {
    // Fallback: read a bounded prefix/suffix to look for an encryption marker.
    try {
      const whole = stat.size <= 64 * 1024 * 1024 ? await fs.readFile(filePath) : headerBuffer;
      encrypted = bufferHasEncryptMarker(whole);
      stats.encrypted = encrypted;
    } catch {
      encrypted = null;
    }
  }

  if (pdfinfoAvailable && encrypted === null) encrypted = false;
  if (encrypted) {
    warning('PDF_ENCRYPTED', 'PDF 已加密；页数、字体嵌入与文本层检查被跳过。如需完整校验，请用 pdf_edit decrypt 生成解密副本后再验');
  }

  // Page count check.
  if (stats.pages !== undefined) {
    if (stats.pages <= 0) {
      error('PDF_NO_PAGES', 'PDF 页数为 0');
      checks.push({ id: 'pdf-pages', title: '页数', status: 'fail', detail: '0 页' });
    } else {
      checks.push({ id: 'pdf-pages', title: '页数', status: 'pass', detail: `${stats.pages} 页` });
    }
  } else if (!encrypted) {
    const pages = pdfinfoFailed ? null : await getPdfPageCount(filePath, { signal });
    if (pages !== null) {
      stats.pages = pages;
      checks.push({ id: 'pdf-pages', title: '页数', status: 'pass', detail: `${pages} 页（qpdf）` });
    } else {
      warning('PDF_PAGES_UNVERIFIED', pdfinfoFailed ? 'pdfinfo 无法解析该 PDF，页数未能确认' : '未找到 pdfinfo/qpdf，无法确认页数；请安装 Poppler 或 qpdf 后重新验证');
      checks.push({ id: 'pdf-pages', title: '页数', status: 'skip', detail: pdfinfoFailed ? 'pdfinfo 解析失败，页数未验证' : '缺少 pdfinfo/qpdf，页数未验证' });
    }
  } else {
    checks.push({ id: 'pdf-pages', title: '页数', status: 'skip', detail: '加密 PDF，跳过页数检查' });
  }

  // qpdf structural check.
  if (encrypted) {
    checks.push({ id: 'pdf-structure', title: 'PDF 结构（qpdf --check）', status: 'skip', detail: '加密 PDF，跳过结构检查' });
  } else {
    const check = await runCommand('qpdf', ['--check', filePath], { timeoutMs: 30_000, env: toolEnv(), signal });
    if (check.spawnError === 'ENOENT') {
      checks.push({ id: 'pdf-structure', title: 'PDF 结构（qpdf --check）', status: 'skip', detail: 'qpdf 未安装，跳过结构检查' });
    } else if (check.code === 0) {
      checks.push({ id: 'pdf-structure', title: 'PDF 结构（qpdf --check）', status: 'pass', detail: 'qpdf 未报告结构问题' });
    } else if (check.code === 3) {
      warning('PDF_STRUCTURE_WARNING', `qpdf 报告警告：${short(`${check.stderr}\n${check.stdout}`)}`);
      checks.push({ id: 'pdf-structure', title: 'PDF 结构（qpdf --check）', status: 'warn', detail: 'qpdf 报告警告' });
    } else {
      error('PDF_STRUCTURE', `qpdf 结构检查失败（exit ${check.code}）：${short(`${check.stderr}\n${check.stdout}`)}`);
      checks.push({ id: 'pdf-structure', title: 'PDF 结构（qpdf --check）', status: 'fail', detail: 'qpdf 报告结构错误' });
    }
  }

  // Font embedding check.
  if (encrypted) {
    checks.push({ id: 'pdf-fonts', title: '字体嵌入', status: 'skip', detail: '加密 PDF，跳过字体检查' });
  } else {
    const fontsRun = await runCommand('pdffonts', [filePath], { timeoutMs: 20_000, env: toolEnv(), signal });
    if (fontsRun.spawnError === 'ENOENT') {
      checks.push({ id: 'pdf-fonts', title: '字体嵌入', status: 'skip', detail: 'pdffonts 未安装，跳过字体嵌入检查' });
    } else if (fontsRun.code !== 0) {
      warning('PDF_FONTS_FAILED', `pdffonts 无法读取字体信息：${short(`${fontsRun.stderr}\n${fontsRun.stdout}`)}`);
      checks.push({ id: 'pdf-fonts', title: '字体嵌入', status: 'warn', detail: '字体信息读取失败' });
    } else {
      const fonts = parsePdfFonts(fontsRun.stdout).filter((font) => !font.name.startsWith('---'));
      stats.fontsTotal = fonts.length;
      const notEmbedded = fonts.filter((font) => !font.embedded && !BASE14_RE.test(font.name));
      stats.fontsNotEmbedded = notEmbedded.length;
      const base14Count = fonts.filter((font) => !font.embedded && BASE14_RE.test(font.name)).length;
      if (notEmbedded.length > 0) {
        warning(
          'PDF_UNEMBEDDED_FONTS',
          `${notEmbedded.length} 个字体未嵌入（${notEmbedded.slice(0, 8).map((font) => font.name).join('、')}${notEmbedded.length > 8 ? ' 等' : ''}）；跨设备打开时可能发生字体替换`,
        );
        checks.push({
          id: 'pdf-fonts', title: '字体嵌入', status: 'warn',
          detail: `${fonts.length} 个字体，${notEmbedded.length} 个未嵌入${base14Count > 0 ? `（另有 ${base14Count} 个标准 14 字体）` : ''}`,
        });
      } else {
        checks.push({
          id: 'pdf-fonts', title: '字体嵌入', status: 'pass',
          detail: fonts.length === 0 ? '没有检测到字体（可能是纯图像 PDF）' : `${fonts.length} 个字体均已嵌入（或为标准 14 字体）`,
        });
      }
    }
  }

  // Text layer check.
  if (encrypted) {
    checks.push({ id: 'pdf-text', title: '文本层', status: 'skip', detail: '加密 PDF，跳过文本层检查' });
  } else {
    const textRun = await runCommand('pdftotext', ['-layout', '-enc', 'UTF-8', filePath, '-'], {
      timeoutMs: 45_000, env: toolEnv(), signal, maxOutputBytes: 8 * 1024 * 1024,
    });
    if (textRun.spawnError === 'ENOENT') {
      checks.push({ id: 'pdf-text', title: '文本层', status: 'skip', detail: 'pdftotext 未安装，跳过文本层检查' });
    } else if (textRun.code !== 0) {
      warning('PDF_TEXT_FAILED', `pdftotext 提取文本失败：${short(`${textRun.stderr}\n${textRun.stdout}`)}`);
      checks.push({ id: 'pdf-text', title: '文本层', status: 'warn', detail: '文本提取失败' });
    } else {
      const pages = textRun.stdout.split('\f');
      const pagesWithText = pages.filter((page) => page.replace(/\s+/g, '').length > 0).length;
      const textChars = textRun.stdout.replace(/\s+/g, '').length;
      stats.textChars = textChars;
      stats.pagesWithText = pagesWithText;
      if (textChars === 0) {
        warning('PDF_NO_TEXT', 'PDF 没有可提取的文本层（可能是扫描件/纯图片）；不能直接改正文，需要 OCR 或回到源文件');
        checks.push({ id: 'pdf-text', title: '文本层', status: 'warn', detail: '无可提取文本' });
      } else {
        checks.push({ id: 'pdf-text', title: '文本层', status: 'pass', detail: `${textChars} 个字符，${pagesWithText} 页含文本` });
      }
    }
  }

  // If pdfinfo is absent but qpdf could establish page count, fine. If an error
  // occurred above (e.g. empty page count), the verdict is already FAIL.
  checks.push({
    id: 'pdf-visual-limit',
    title: '视觉与版面检查',
    status: 'skip',
    detail: 'PDF 结构/字体检查不能发现排版重叠、截断或错位；用 document_render 查看改动页',
  });

  stats.pagesWithText = stats.pagesWithText ?? 0;
  stats.fontsTotal = stats.fontsTotal ?? 0;
  stats.fontsNotEmbedded = stats.fontsNotEmbedded ?? 0;
  stats.textChars = stats.textChars ?? 0;
  return {
    kind: 'pdf',
    title: 'PDF',
    filePath,
    ok: errorCount === 0,
    verdict: errorCount === 0 ? (warningCount > 0 ? 'WARN' : 'PASS') : 'FAIL',
    checks,
    issues,
    stats,
    visualCheckRequired: true,
    errorCount,
    warningCount,
  };
}
