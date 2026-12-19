/**
 * Unified document validation entry point.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { validateOoxml } from './ooxml.js';
import { validatePdf } from './pdf.js';
import { preflightTex } from './tex.js';

const EXTENSION_KIND = new Map([
  ['.docx', 'docx'], ['.docm', 'docx'], ['.dotx', 'docx'], ['.dotm', 'docx'],
  ['.pptx', 'pptx'], ['.pptm', 'pptx'], ['.potx', 'pptx'], ['.ppsx', 'pptx'],
  ['.xlsx', 'xlsx'], ['.xlsm', 'xlsx'], ['.xltx', 'xlsx'],
  ['.pdf', 'pdf'],
  ['.tex', 'tex'], ['.ltx', 'tex'],
]);

const LEGACY_EXTENSIONS = new Map([
  ['.doc', '.docx'], ['.ppt', '.pptx'], ['.xls', '.xlsx'],
]);

const SUPPORTED = ['docx', 'pptx', 'xlsx', 'pdf', 'tex'];

function unsupportedResult({ filePath, kind, message, code = 'UNSUPPORTED_FORMAT' }) {
  return {
    kind: kind ?? 'unknown',
    title: '文档校验',
    filePath,
    ok: false,
    verdict: 'FAIL',
    checks: [{ id: 'format', title: '文件类型', status: 'fail', detail: message }],
    issues: [{ severity: 'error', code, message }],
    stats: {},
    visualCheckRequired: false,
    errorCount: 1,
    warningCount: 0,
    nextSteps: ['确认文件类型；doc_validate 支持 docx / pptx / xlsx / pdf / tex。'],
  };
}

export function kindFromExtension(filePath) {
  return EXTENSION_KIND.get(path.extname(filePath).toLowerCase());
}

/**
 * Validate a docx / pptx / xlsx / pdf / tex file. Relative paths are resolved
 * by the caller against the session working directory; pass an absolute path.
 *
 * @param {{filePath: string, kind?: string, signal?: AbortSignal, resolvePython?: () => Promise<string|null>}} input
 *   `resolvePython` is used by PDF validation only when Poppler/qpdf are missing (the default
 *   on Windows) and returns the pypdf-capable interpreter lazily.
  */
export async function validateDocument({ filePath, kind = 'auto', signal, resolvePython = null } = {}) {
  if (typeof filePath !== 'string' || filePath.trim() === '') throw new Error('doc_validate requires a non-empty path');
  const absolute = path.resolve(filePath);
  const ext = path.extname(absolute).toLowerCase();
  let resolvedKind = kind === 'auto' || kind === undefined ? kindFromExtension(absolute) : kind;
  if (kind !== undefined && kind !== 'auto' && !SUPPORTED.includes(kind)) {
    throw new Error(`unsupported kind "${kind}"; expected auto, ${SUPPORTED.join(', ')}`);
  }
  if (!resolvedKind && LEGACY_EXTENSIONS.has(ext)) {
    const target = LEGACY_EXTENSIONS.get(ext);
    return unsupportedResult({
      filePath: absolute,
      kind: target,
      code: 'LEGACY_FORMAT',
      message: `旧版 ${ext} 文件无法直接校验；先用 document_convert 转成 ${target} 再编辑/校验`,
    });
  }
  if (!resolvedKind) {
    return unsupportedResult({
      filePath: absolute,
      message: `不支持的扩展名 ${ext || '(无)'}；doc_validate 支持 .docx/.docm/.pptx/.pptm/.xlsx/.xlsm/.pdf/.tex`,
    });
  }

  let stat;
  try {
    stat = await fs.stat(absolute);
  } catch (caught) {
    if (caught?.code === 'ENOENT') throw new Error(`file not found: ${absolute}`);
    throw caught;
  }
  if (!stat.isFile()) throw new Error(`not a regular file: ${absolute}`);

  if (signal?.aborted) throw new Error('aborted');

  if (resolvedKind === 'pdf') {
    const result = await validatePdf({ filePath: absolute, signal, resolvePython });
    result.nextSteps = [
      '用 document_render 渲染并查看改动页（至少首页、末页与关键页）；结构校验不能代替视觉检查。',
      '若加密/缺少字体/无文本层等警告与交付目标冲突，先修复或解密到副本后重验。',
    ];
    return result;
  }

  if (resolvedKind === 'tex') {
    if (stat.size > 32 * 1024 * 1024) {
      return unsupportedResult({ filePath: absolute, kind: 'tex', message: 'LaTeX 源文件超过 32 MiB，拒绝在内存中预检' });
    }
    const raw = await fs.readFile(absolute);
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    } catch (caught) {
      return unsupportedResult({ filePath: absolute, kind: 'tex', code: 'TEX_ENCODING', message: `LaTeX 源文件不是有效 UTF-8：${caught instanceof Error ? caught.message : String(caught)}` });
    }
    const result = preflightTex({ filePath: absolute, text });
    result.nextSteps = [
      '运行 latex_build 编译该 .tex；编译通过且无未定义引用后，再对输出 PDF 运行 doc_validate。',
      '用 document_render 查看生成的 PDF（首页、末页、改动页）。',
    ];
    return result;
  }

  if (stat.size > 512 * 1024 * 1024) {
    return unsupportedResult({ filePath: absolute, kind: resolvedKind, message: '文件超过 512 MiB，拒绝在内存中做 OOXML 校验' });
  }
  if (signal?.aborted) throw new Error('aborted');
  const buffer = await fs.readFile(absolute);
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b) {
    // normal ZIP signature
  } else if (buffer.length >= 4 && buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0) {
    const result = validateOoxml({ kind: resolvedKind, buffer, filePath: absolute });
    // validateOoxml already records the OLE diagnosis as FAIL; attach guidance.
    result.nextSteps = ['该文件是旧版/加密的 OLE 复合文档，不是 ZIP 形式的 OOXML；用 document_convert 转换或先解密。'];
    return result;
  }
  const result = validateOoxml({ kind: resolvedKind, buffer, filePath: absolute });
  const nextSteps = [];
  if (resolvedKind === 'docx') {
    nextSteps.push('用 document_render 查看所有改动页，确认分页、字体替换、表格/图片未溢出或被截断。');
    nextSteps.push('如含修订标记，确认交付状态（接受/显示修订）符合预期。');
  } else if (resolvedKind === 'pptx') {
    nextSteps.push('用 document_render 查看所有改动过的幻灯片，逐页检查文本溢出、重叠、截断与图片比例。');
    nextSteps.push('检查隐藏页与空白页是否符合预期。');
  } else {
    nextSteps.push('如工作簿含公式：用 document_recalculate 重算，把输出复制为交付文件，再对最终文件运行 doc_validate。');
    nextSteps.push('用 document_render 查看改动的工作表区域，检查列宽、换行、数字格式与图表。');
  }
  result.nextSteps = nextSteps;
  return result;
}

export { SUPPORTED as SUPPORTED_KINDS };
