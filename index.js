/**
 * dsh-file-edit-mode — host-side tools for the 「文件编辑模式」 agent preset.
 *
 * Registers three scoped tools:
 *   - doc_validate : deterministic package/format validation for docx/pptx/xlsx/pdf/tex
 *   - latex_build  : multi-pass LaTeX build with final-log diagnosis
 *   - pdf_edit     : page-level PDF edits through bundled Python + pypdf
 *
 * The tools only perform what they report: doc_validate never claims visual
 * correctness, and latex_build never hides a failed build behind an old PDF.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeRunFailure, runCommand, toolEnv } from './lib/exec.js';
import { buildLatex } from './lib/latex.js';
import { validateDocument } from './lib/validate.js';

export const name = 'dsh-file-edit-mode';

/** Only the tool registry is a hard dependency. */
export const inject = ['tools'];

const PDF_HELPER_PATH = fileURLToPath(new URL('./scripts/pdf_edit.py', import.meta.url));

const OBJECT_OUTPUT = {
  type: 'object',
  additionalProperties: true,
  properties: {
    ok: { type: 'boolean', description: 'Whether the operation produced a usable result.' },
  },
  required: ['ok'],
};

const STATUS_LABEL = { pass: '通过', fail: '失败', warn: '警告', skip: '跳过' };

const DOC_VALIDATE_DESCRIPTION = [
  '对文档做确定性的结构与格式检查，返回 PASS / WARN / FAIL、逐项检查（checks）和问题列表（issues）。',
  '支持：.docx/.docm/.dotx（ZIP 完整性、XML 良构、[Content_Types]、关系目标、r:* 引用、正文/修订/空文档）；',
  '.pptx/.pptm（幻灯片、关系目标、空幻灯片、隐藏页）；.xlsx/.xlsm（工作表、公式、未缓存公式、错误值）；',
  '.pdf（页数、加密、qpdf 结构、字体嵌入、文本层）；.tex（源码预检：documentclass、document 环境、环境与花括号配对、建议引擎）。',
  '本工具不做视觉/版面检查：PASS 不代表排版正确；必须再用 document_render 查看改动页面。',
  'xlsx 的公式缓存需要在 document_recalculate 后对最终文件重查。path 相对会话工作目录解析。',
].join('\n');

const LATEX_BUILD_DESCRIPTION = [
  '把独立 .tex 编译为 PDF，并解析最终日志：语法错误、未定义引用/文献、缺字、overfull/underfull、bibtex/biber 状态。',
  'engine=auto 时按 % !TEX program 魔数注释、ctex/fontspec/xeCJK→xelatex、luacode/directlua→lualatex，否则 pdflatex；',
  '可显式传 xelatex/lualatex/pdflatex/latexmk。自动处理多次编译与 bibtex/biber；最多 4 轮 LaTeX。',
  '成功/带警告时返回 PDF 路径（可用 output 指定输出 .pdf，默认在源文件旁生成同名 PDF）并复制输出；',
  '失败（错误、未定义引用/文献、交叉引用不稳定、缺引擎/文献工具）时 pdfPath=null 且不复制到 output，绝不把旧 PDF 当成功。',
  '编译会更新源文件旁的 .aux/.log/.pdf；需要保留原稿时先复制 .tex 或使用独立工作副本。完成后用 doc_validate + document_render 验证 PDF。',
].join('\n');

const PDF_EDIT_DESCRIPTION = [
  '对 PDF 做页级编辑（基于内置 Python 的 pypdf），写入新的 PDF 后自动运行 PDF 结构校验。',
  'operation：merge（inputs≥2）、extract（pages）、rotate（pages 可省略=全部，degrees）、encrypt（password，可选 ownerPassword/algorithm）、',
  'decrypt（password）、metadata（metadata 对象：title/author/subject/keywords/creator）、compress。',
  'output 必须与所有输入不同（不覆盖原件）；pages 用 1 起算的逗号列表，如 "1-3,5,8-10"。',
  '不执行重排式正文编辑：改正文请回到 docx/tex 源文件重新导出。完成后仍需 document_render 查看改动页。',
].join('\n');

const DOC_VALIDATE_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    path: { type: 'string', description: '要检查的文档路径；相对路径按当前会话工作目录解析。' },
    kind: {
      type: 'string',
      enum: ['auto', 'docx', 'pptx', 'xlsx', 'pdf', 'tex'],
      description: '文档类型；默认 auto（按扩展名识别；docm/dotx/pptm/xlsm 等按对应族处理）。',
    },
  },
  required: ['path'],
};

const LATEX_BUILD_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    path: { type: 'string', description: '要编译的独立 .tex 文件路径。' },
    engine: {
      type: 'string',
      enum: ['auto', 'xelatex', 'lualatex', 'pdflatex', 'latexmk'],
      description: '编译引擎；默认 auto。含 ctex/fontspec/xeCJK 等通常自动选 xelatex。',
    },
    output: { type: 'string', description: '可选：把成功编译的 PDF 复制到此 .pdf 路径；默认使用源文件旁的同名 PDF。' },
  },
  required: ['path'],
};

const PDF_EDIT_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    operation: {
      type: 'string',
      enum: ['merge', 'extract', 'rotate', 'encrypt', 'decrypt', 'metadata', 'compress'],
      description: '要执行的 PDF 编辑操作。',
    },
    input: { type: 'string', description: '源 PDF 路径（除 merge 外的操作必填）。' },
    inputs: { type: 'array', items: { type: 'string' }, description: 'merge 的源 PDF 路径列表（至少 2 个）。' },
    output: { type: 'string', description: '输出 PDF 路径（必填，且不能与任何输入相同）；父目录会自动创建。' },
    pages: { type: 'string', description: 'extract/rotate 的页选择（1 起算），如 "1-3,5"；rotate 省略表示全部页面。' },
    degrees: { type: 'integer', enum: [90, 180, 270], description: 'rotate 的顺时针角度。' },
    password: { type: 'string', description: 'encrypt 的用户密码（必填）或 decrypt 的密码（必填）。密码会进入会话日志，不要使用无关的高敏感口令。' },
    ownerPassword: { type: 'string', description: 'encrypt 的可选所有者密码；省略时等于用户密码。' },
    algorithm: {
      type: 'string',
      enum: ['auto', 'AES-256', 'AES-128', 'RC4-128'],
      description: 'encrypt 的加密算法；auto 依次尝试 AES-256、AES-128、RC4-128（取决于 Python 是否带 cryptography）。',
    },
    metadata: {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string' },
        author: { type: 'string' },
        subject: { type: 'string' },
        keywords: { type: 'string' },
        creator: { type: 'string' },
      },
      description: 'metadata 操作要写入的字段（至少一项）。',
    },
  },
  required: ['operation', 'output'],
};

function statusLabel(status) {
  return STATUS_LABEL[status] ?? status;
}

function truncate(text, max) {
  const clean = String(text ?? '');
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function shortBytes(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function renderChecks(checks) {
  return checks.map((check) => `- [${statusLabel(check.status)}] ${check.title}${check.detail ? ` — ${check.detail}` : ''}`);
}

function renderIssues(issues, limit = 20) {
  const sorted = [...issues].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));
  const lines = [];
  for (const item of sorted.slice(0, limit)) {
    const sev = item.severity === 'error' ? '错误' : '警告';
    const location = item.location ? `（${item.location}）` : '';
    lines.push(`- ${sev} [${item.code}] ${truncate(item.message, 600)}${location}`);
  }
  if (sorted.length > limit) lines.push(`- …其余 ${sorted.length - limit} 条问题省略`);
  return lines;
}

function renderStats(kind, stats) {
  if (!stats || typeof stats !== 'object') return [];
  const lines = [];
  if (kind === 'docx') {
    lines.push(`统计：${stats.paragraphs ?? 0} 段 / ${stats.tables ?? 0} 表 / ${stats.sections ?? 0} 节 / ${stats.textChars ?? 0} 文本字符 / 修订插入 ${stats.trackedInsertions ?? 0}、删除 ${stats.trackedDeletions ?? 0}`);
  } else if (kind === 'pptx') {
    lines.push(`统计：${stats.slideCount ?? 0} 页幻灯片（隐藏 ${stats.hiddenSlides ?? 0}、空白 ${stats.emptySlides ?? 0}），图片/音视频关系 ${stats.slideImages ?? 0}`);
  } else if (kind === 'xlsx') {
    lines.push(`统计：${stats.sheetCount ?? 0} 个工作表 / ${stats.cells ?? 0} 个非空单元格 / ${stats.formulas ?? 0} 个公式（未缓存 ${stats.uncachedFormulas ?? 0}）/ ${stats.errorCells ?? 0} 个错误值`);
  } else if (kind === 'pdf') {
    lines.push(`统计：${stats.pages ?? '未知'} 页${stats.pagesWithText ? `（${stats.pagesWithText} 页含文本）` : ''} / 字体 ${stats.fontsTotal ?? 0} 个（未嵌入 ${stats.fontsNotEmbedded ?? 0}）/ 加密：${stats.encrypted ? '是' : '否'}${stats.pdfVersion ? ` / PDF ${stats.pdfVersion}` : ''}`);
  } else if (kind === 'tex') {
    lines.push(`统计：${stats.lines ?? 0} 行 / ${stats.environments ?? 0} 个环境 / 建议引擎 ${stats.suggestedEngine ?? '未知'}`);
  }
  return lines;
}

function renderValidateResult(value) {
  const lines = [];
  const verdictLabel = value.verdict === 'PASS' ? 'PASS' : value.verdict === 'WARN' ? 'WARN（PASS，但有警告）' : 'FAIL';
  lines.push(`doc_validate · ${verdictLabel} · ${value.kind} · ${value.path}`);
  lines.push(...renderChecks(value.checks ?? []));
  lines.push(...renderStats(value.kind, value.stats));
  if ((value.issues ?? []).length > 0) {
    lines.push(`问题（错误 ${value.errorCount ?? 0}、警告 ${value.warningCount ?? 0}）：`);
    lines.push(...renderIssues(value.issues));
  } else {
    lines.push('未发现结构/格式问题。');
  }
  if (value.visualCheckRequired) {
    lines.push('注意：结构校验通过不等于版面通过；请用 document_render 实际查看改动页，并在交付中区分结构结论与视觉结论。');
  }
  if (Array.isArray(value.nextSteps) && value.nextSteps.length > 0) {
    lines.push(...value.nextSteps.map((step) => `下一步：${step}`));
  }
  return [{ type: 'text', text: lines.join('\n') }];
}

function renderLatexBuild(value) {
  const lines = [];
  const verdict = value.verdict === 'PASS' ? 'PASS' : value.verdict === 'WARN' ? 'WARN（编译成功，但有警告）' : 'FAIL';
  const detail = `${value.engine}${value.variant ? ` (${value.variant})` : ''}，${value.passes} 轮，${(value.durationMs / 1000).toFixed(1)}s`;
  lines.push(`latex_build · ${verdict} · ${detail}`);
  lines.push(`源文件：${value.sourcePath}`);
  lines.push(`PDF：${value.pdfPath ?? '未生成可交付 PDF'}${value.pages ? `（${value.pages} 页）` : ''}`);
  if (value.bib) lines.push(`文献处理：${value.bib.tool}（${value.bib.ok ? '成功' : '失败'}）${value.bib.output ? ` — ${truncate(value.bib.output, 400)}` : ''}`);
  if (value.logPath) lines.push(`日志：${value.logPath}`);
  if ((value.errors ?? []).length > 0) {
    lines.push(`错误（${value.errors.length}）：`);
    for (const item of value.errors.slice(0, 15)) {
      lines.push(`- [${item.code}] ${truncate(item.message, 600)}${item.location ? `（${item.location}）` : ''}`);
    }
    if (value.errors.length > 15) lines.push(`- …其余 ${value.errors.length - 15} 条错误省略`);
  }
  const warnings = value.warnings ?? [];
  if (warnings.length > 0 || value.warningCount > warnings.length) {
    lines.push(`警告（${value.warningCount ?? warnings.length}）：`);
    for (const item of warnings.slice(0, 12)) {
      lines.push(`- [${item.code}] ${truncate(item.message, 500)}${item.location ? `（${item.location}）` : ''}`);
    }
    if ((value.warningCount ?? warnings.length) > 12) lines.push(`- …其余警告省略`);
  }
  const boxes = value.boxes ?? { overfullCount: 0, underfullCount: 0 };
  if ((boxes.overfullCount ?? 0) > 0 || (boxes.underfullCount ?? 0) > 0) {
    lines.push(`排版盒警告：overfull ${boxes.overfullCount ?? 0} 处，underfull ${boxes.underfullCount ?? 0} 处`);
    for (const item of (boxes.overfull ?? []).slice(0, 3)) lines.push(`- ${truncate(item.message, 240)}${item.location ? `（${item.location}）` : ''}`);
  }
  if ((value.missingCharacterCount ?? 0) > 0) {
    lines.push(`缺字（${value.missingCharacterCount} 处）：${(value.missingCharacters ?? []).slice(0, 3).map((item) => truncate(item, 160)).join('；')}`);
  }
  if (value.verdict === 'PASS' && (value.warningCount ?? 0) === 0 && (boxes.overfullCount ?? 0) === 0 && (boxes.underfullCount ?? 0) === 0 && (value.missingCharacterCount ?? 0) === 0) {
    lines.push('最终日志未发现错误、未定义引用/文献、缺字或盒警告。');
  }
  if (!value.ok) {
    lines.push('结论：编译失败，没有把 PDF 作为可交付输出；按 errors 修复后重新运行 latex_build。');
  } else {
    lines.push('注意：编译通过不等于版面正确；仍需对 PDF 运行 doc_validate，并用 document_render 查看首页、末页与改动页。');
  }
  if (Array.isArray(value.nextSteps)) lines.push(...value.nextSteps.map((step) => `下一步：${step}`));
  return [{ type: 'text', text: lines.join('\n') }];
}

function renderPdfEdit(value) {
  const lines = [];
  const headline = value.operation === 'merge'
    ? `PDF 编辑完成 · merge · ${value.output}`
    : `PDF 编辑完成 · ${value.operation} · ${value.output}`;
  lines.push(headline);
  const parts = [];
  if (Number.isFinite(value.pageCount)) parts.push(`${value.pageCount} 页`);
  if (Number.isFinite(value.sizeBytes)) parts.push(shortBytes(value.sizeBytes));
  if (Number.isFinite(value.sourcePages)) parts.push(`源 ${value.sourcePages} 页`);
  if (Number.isFinite(value.inputCount)) parts.push(`合并 ${value.inputCount} 个输入`);
  if (value.algorithm) parts.push(`加密算法 ${value.algorithm}`);
  if (value.encrypted === true) parts.push('已加密');
  if (value.operation === 'compress') parts.push(`体积 ${shortBytes(value.sizeBefore)} → ${shortBytes(value.sizeAfter)}`);
  if (value.operation === 'metadata' && Array.isArray(value.fields)) parts.push(`写入字段 ${value.fields.join(', ')}`);
  if (value.operation === 'rotate') parts.push(`旋转页 ${(value.rotatedPages ?? []).join(', ')}（${value.degrees}°）`);
  if (parts.length > 0) lines.push(parts.join(' · '));
  if (value.algorithm && value.algorithm !== 'AES-256') {
    lines.push('提示：当前 Python 环境未能使用 AES-256（可能缺少 cryptography 包）；已使用可用算法。高敏感文件请升级 Python 依赖后重试 AES-256。');
  }
  const validation = value.validation;
  if (validation) {
    lines.push(`自动结构校验：${validation.verdict}（错误 ${validation.errorCount ?? 0}，警告 ${validation.warningCount ?? 0}）`);
    if ((validation.issues ?? []).length > 0) lines.push(...renderIssues(validation.issues, 8).map((line) => `  ${line}`));
  } else if (value.validationError) {
    lines.push(`自动结构校验未能运行：${value.validationError}`);
  }
  lines.push('下一步：用 document_render 查看改动页（至少首页、末页与关键页）；有错误先修复再交付，警告需修复或说明。');
  return [{ type: 'text', text: lines.join('\n') }];
}

function compactValidation(validation) {
  if (!validation) return null;
  return {
    verdict: validation.verdict,
    ok: validation.ok,
    errorCount: validation.errorCount,
    warningCount: validation.warningCount,
    checks: validation.checks,
    issues: validation.issues,
    stats: validation.stats,
    visualCheckRequired: validation.visualCheckRequired,
  };
}

function dedupe(items) {
  const seen = new Set();
  return items.filter((item) => {
    if (!item || seen.has(item)) return false;
    seen.add(item);
    return true;
  });
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{python?: string}} [rawConfig]
 */
export function apply(ctx, rawConfig) {
  const config = rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig) ? rawConfig : {};
  const logger = ctx.logger ?? console;
  let pythonCache = null;

  const register = (definition) => {
    try {
      ctx.tools.register(definition);
    } catch (error) {
      logger.warn?.(`file-edit-mode: failed to register ${definition.name}: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  };

  async function sessionCwd(exec) {
    const workingDirectory = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined;
    if (workingDirectory && exec?.agent) {
      try {
        const dir = await workingDirectory.ensure(exec.agent, exec.signal);
        if (typeof dir === 'string' && dir.length > 0) return dir;
      } catch (error) {
        if (exec.signal?.aborted) throw error;
      }
    }
    return process.cwd();
  }

  async function resolveToolPath(input, exec, label = 'path') {
    if (typeof input !== 'string' || input.trim() === '') throw new Error(`${label} must be a non-empty string`);
    if (path.isAbsolute(input)) return path.normalize(input);
    return path.resolve(await sessionCwd(exec), input);
  }

  function pythonCandidates() {
    const candidates = [];
    if (typeof config.python === 'string' && config.python.trim() !== '') candidates.push(config.python.trim());
    const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
    const runtimeRoots = dedupe([process.env.DSH_PRIMARY_RUNTIME, path.join(home, 'dsh-runtimes', 'dsh-primary-runtime')]);
    for (const root of runtimeRoots) {
      const py = path.join(root, 'dependencies', 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3');
      candidates.push(py);
      if (process.platform !== 'win32') candidates.push(path.join(root, 'dependencies', 'python', 'bin', 'python'));
    }
    candidates.push(process.platform === 'win32' ? 'python' : 'python3', 'python');
    return dedupe(candidates);
  }

  async function findPython(signal) {
    if (pythonCache !== null) return pythonCache;
    const failures = [];
    for (const candidate of pythonCandidates()) {
      const probe = await runCommand(candidate, ['-c', 'import pypdf; print(getattr(pypdf, "__version__", "unknown"))'], {
        // Windows: a cold interpreter start under Defender takes seconds; too short a budget
        // reports "no pypdf Python" on a machine that has one.
        timeoutMs: process.platform === 'win32' ? 30_000 : 15_000, env: toolEnv(), signal,
      });
      if (probe.aborted) throw new Error('aborted');
      if (probe.code === 0) {
        pythonCache = candidate;
        return candidate;
      }
      failures.push(`${candidate}: ${probe.spawnError ?? (probe.stderr || probe.stdout || `exit ${probe.code}`).trim().slice(0, 120)}`);
    }
    throw new Error(
      `pdf_edit 找不到带 pypdf 的 Python 解释器。已尝试：\n${failures.join('\n')}\n`
      + '请先用 load_workspace_dependencies 确认内置 Python 路径，或确保系统 Python（python3；Windows 为 python）能 import pypdf；也可用 shell 工具（bash 或 Windows 下的 pwsh）直接运行 bundled Python 完成 PDF 编辑。',
    );
  }

  register({
    name: 'doc_validate',
    description: DOC_VALIDATE_DESCRIPTION,
    parameters: DOC_VALIDATE_PARAMETERS,
    output: {
      schema: OBJECT_OUTPUT,
      render: (_args, value) => renderValidateResult(value),
    },
    timeoutMs: 180_000,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const filePath = await resolveToolPath(args?.path, exec);
      const kind = typeof args?.kind === 'string' ? args.kind : 'auto';
      // Windows machines usually have no Poppler/qpdf: let PDF validation fall back to the
      // same pypdf interpreter pdf_edit uses. The resolver runs only when those tools are missing.
      const result = await validateDocument({ filePath, kind, signal: exec.signal, resolvePython: () => findPython(exec.signal) });
      return { ...result, path: filePath };
    },
  });

  register({
    name: 'latex_build',
    description: LATEX_BUILD_DESCRIPTION,
    parameters: LATEX_BUILD_PARAMETERS,
    output: {
      schema: OBJECT_OUTPUT,
      render: (_args, value) => renderLatexBuild(value),
    },
    timeoutMs: 600_000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const filePath = await resolveToolPath(args?.path, exec, 'path');
      let outputPath;
      if (args?.output !== undefined) outputPath = await resolveToolPath(args.output, exec, 'output');
      const engine = typeof args?.engine === 'string' ? args.engine : 'auto';
      return buildLatex({ filePath, engine, output: outputPath, signal: exec.signal });
    },
  });

  register({
    name: 'pdf_edit',
    description: PDF_EDIT_DESCRIPTION,
    parameters: PDF_EDIT_PARAMETERS,
    output: {
      schema: OBJECT_OUTPUT,
      render: (_args, value) => renderPdfEdit(value),
    },
    timeoutMs: 180_000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const operation = args?.operation;
      const allowed = new Set(['merge', 'extract', 'rotate', 'encrypt', 'decrypt', 'metadata', 'compress']);
      if (!allowed.has(operation)) throw new Error(`unsupported operation: ${String(operation)}`);
      const outputPath = await resolveToolPath(args?.output, exec, 'output');
      if (path.extname(outputPath).toLowerCase() !== '.pdf') throw new Error('output must end with .pdf');

      const request = { operation, output: outputPath };
      let inputPaths = [];
      if (operation === 'merge') {
        if (!Array.isArray(args?.inputs) || args.inputs.length < 2) throw new Error('merge requires inputs: at least two PDF paths');
        const resolved = [];
        for (let i = 0; i < args.inputs.length; i++) {
          resolved.push(await resolveToolPath(args.inputs[i], exec, `inputs[${i}]`));
        }
        inputPaths = resolved;
        request.inputs = resolved;
      } else {
        const inputPath = await resolveToolPath(args?.input, exec, 'input');
        inputPaths = [inputPath];
        request.input = inputPath;
      }
      if (inputPaths.some((item) => item === outputPath)) {
        throw new Error('output must be a different path from every input; use a new filename and replace the original only after validation');
      }
      if (operation === 'extract') {
        if (typeof args?.pages !== 'string' || args.pages.trim() === '') throw new Error('extract requires pages, for example "1-3,5"');
        request.pages = args.pages;
      } else if (operation === 'rotate') {
        if (args?.pages !== undefined) {
          if (typeof args.pages !== 'string' || args.pages.trim() === '') throw new Error('pages must be a non-empty string like "1-3,5"');
          request.pages = args.pages;
        }
        if (![90, 180, 270].includes(args?.degrees)) throw new Error('rotate requires degrees of 90, 180, or 270');
        request.degrees = args.degrees;
      } else if (operation === 'encrypt') {
        if (typeof args?.password !== 'string' || args.password.length === 0) throw new Error('encrypt requires a non-empty password');
        request.password = args.password;
        if (args?.ownerPassword !== undefined) {
          if (typeof args.ownerPassword !== 'string') throw new Error('ownerPassword must be a string');
          request.ownerPassword = args.ownerPassword;
        }
        if (args?.algorithm !== undefined) {
          if (!['auto', 'AES-256', 'AES-128', 'RC4-128'].includes(args.algorithm)) throw new Error('algorithm must be auto, AES-256, AES-128, or RC4-128');
          request.algorithm = args.algorithm;
        }
      } else if (operation === 'decrypt') {
        if (typeof args?.password !== 'string' || args.password.length === 0) throw new Error('decrypt requires the password');
        request.password = args.password;
      } else if (operation === 'metadata') {
        const metadata = args?.metadata;
        const allowedFields = new Set(['title', 'author', 'subject', 'keywords', 'creator']);
        if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw new Error('metadata requires a metadata object');
        const unknown = Object.keys(metadata).filter((key) => !allowedFields.has(key));
        if (unknown.length > 0) throw new Error(`unsupported metadata field(s): ${unknown.join(', ')}`);
        const clean = {};
        for (const [key, value] of Object.entries(metadata)) {
          if (typeof value !== 'string') throw new Error(`metadata.${key} must be a string`);
          clean[key] = value;
        }
        if (Object.keys(clean).length === 0) throw new Error('metadata requires at least one field (title/author/subject/keywords/creator)');
        request.metadata = clean;
      }

      await fs.mkdir(path.dirname(outputPath), { recursive: true }).catch((error) => {
        throw new Error(`cannot create output directory for ${outputPath}: ${error instanceof Error ? error.message : String(error)}`);
      });

      const python = await findPython(exec.signal);
      const run = await runCommand(python, [PDF_HELPER_PATH], {
        cwd: await sessionCwd(exec),
        env: toolEnv(),
        input: JSON.stringify(request),
        timeoutMs: 150_000,
        signal: exec.signal,
        maxOutputBytes: 2 * 1024 * 1024,
      });
      if (run.aborted) throw new Error('aborted');
      if (run.spawnError) throw new Error(`pdf_edit could not start Python: ${describeRunFailure(run)}`);
      const stdout = run.stdout.trim();
      let payload;
      try {
        payload = JSON.parse(stdout.split(/\r?\n/).filter(Boolean).pop() ?? '');
      } catch {
        throw new Error(`pdf_edit helper did not return JSON (exit ${run.code}): ${truncate(run.stderr || run.stdout, 800)}`);
      }
      if (!payload || payload.ok !== true) {
        throw new Error(`pdf_edit failed: ${truncate(payload?.error ?? run.stderr ?? 'unknown error', 1000)}`);
      }

      let validation = null;
      let validationError = null;
      try {
        validation = await validateDocument({ filePath: outputPath, kind: 'pdf', signal: exec.signal });
      } catch (error) {
        if (exec.signal?.aborted) throw error;
        validationError = error instanceof Error ? error.message : String(error);
      }
      return {
        ...payload,
        validation: compactValidation(validation),
        ...(validationError ? { validationError } : {}),
      };
    },
  });
}
