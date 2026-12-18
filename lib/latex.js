/**
 * LaTeX → PDF build with explicit passes, bibliography handling, and final-log
 * diagnosis. This is not a general TeX runner: it targets one standalone .tex
 * document and makes failures visible instead of hiding them.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { describeRunFailure, runCommand, toolEnv } from './exec.js';
import { getPdfPageCount } from './pdf.js';
import { detectLatexEngine } from './tex.js';

const ENGINE_ARGS = ['-interaction=nonstopmode', '-halt-on-error', '-file-line-error'];
const MAX_ENGINE_PASSES = 4;
const ENGINE_TIMEOUT_MS = 120_000;
const LATEXMK_TIMEOUT_MS = 240_000;
const BIB_TIMEOUT_MS = 120_000;
const FILE_LINE_RE = /^(.*?\.(?:tex|ltx|sty|cls|cfg|def|fd|clo|bib|aux|toc|lof|lot|out)):(\d+):\s?(.*)$/;
const WARNING_LINE_RE = /^(?:LaTeX(?: Font)? Warning:|Package \S+ Warning:|Class \S+ Warning:|pdfTeX warning|XeTeX warning|LuaTeX warning|Font Warning:)/i;
const UNDEFINED_REF_RE = /^(?:(?:LaTeX|Package \S+) Warning: )?Reference [`'](.+?)['`](?: on page \S+)? undefined(?: on input line (\d+))?\.?$/;
const UNDEFINED_CITE_RE = /^(?:(?:LaTeX|Package \S+) Warning: )?Citation [`'](.+?)['`](?: on page \S+)? undefined(?: on input line (\d+))?\.?$/;
const RERUN_RE = /Rerun to get (?:cross-references|outlines) right|Label\(s\) may have changed|Rerun LaTeX/i;
const ASKS_BIBER_RE = /Please \(re\)run Biber/i;
const ASKS_BIBTEX_RE = /Please \(re\)run BibTeX/i;

function cleanLine(line) {
  return line.replace(/\r$/, '');
}

function short(text, max = 600) {
  const clean = String(text).replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/**
 * Parse a LaTeX .log file into structured signals.
 *
 * @param {string} raw
 */
export function parseLatexLog(raw) {
  const errors = [];
  const warnings = [];
  const undefinedReferences = [];
  const undefinedCitations = [];
  const missingCharacters = [];
  const overfull = [];
  const underfull = [];
  let undefinedReferenceCount = 0;
  let undefinedCitationCount = 0;
  let warningCount = 0;
  let missingCharacterCount = 0;
  let overfullCount = 0;
  let underfullCount = 0;
  let needsRerun = false;
  let asksBiber = false;
  let asksBibtex = false;
  let undefinedReferenceSummary = false;
  let undefinedCitationSummary = false;
  let multipleDefinedLabels = 0;
  const seenErrors = new Set();
  const addError = (code, message, location) => {
    const key = `${code}\u0000${message}\u0000${location ?? ''}`;
    if (seenErrors.has(key)) return;
    seenErrors.add(key);
    if (errors.length < 30) errors.push({ code, message, ...(location ? { location } : {}) });
  };
  const addWarning = (code, message, location) => {
    warningCount++;
    if (warnings.length < 30) warnings.push({ code, message, ...(location ? { location } : {}) });
  };

  const lines = String(raw).split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    let line = cleanLine(lines[index]);
    if (line.length === 0) continue;

    // Overfull/underfull boxes are reported as standalone lines.
    const box = /^(Overfull|Underfull) \\[hv]box \(([^)]*)\)(?:.*?)(?:at lines? (\d+)(?:--(\d+))?|detected at line (\d+))?/.exec(line);
    if (box) {
      const kind = box[1].toLowerCase();
      const lineNumber = box[3] ?? box[5] ?? null;
      const location = lineNumber ? `第 ${lineNumber} 行` : undefined;
      const message = short(line.trim(), 300);
      if (kind === 'overfull') {
        overfullCount++;
        if (overfull.length < 10) overfull.push({ message, ...(location ? { location } : {}) });
      } else {
        underfullCount++;
        if (underfull.length < 10) underfull.push({ message, ...(location ? { location } : {}) });
      }
      continue;
    }

    // Missing glyphs (XeTeX/LuaTeX).
    if (/^Missing character: There is no /.test(line)) {
      missingCharacterCount++;
      if (missingCharacters.length < 10) missingCharacters.push(short(line.trim(), 260));
      continue;
    }

    if (/^LaTeX Warning: There were undefined references?\.?$/.test(line) || /^LaTeX Warning: There were undefined citations?\.?$/.test(line)) {
      if (/reference/i.test(line)) undefinedReferenceSummary = true;
      if (/citation/i.test(line)) undefinedCitationSummary = true;
      continue;
    }
    if (RERUN_RE.test(line)) {
      needsRerun = true;
      continue;
    }
    if (ASKS_BIBER_RE.test(line)) {
      asksBiber = true;
      continue;
    }
    if (ASKS_BIBTEX_RE.test(line)) {
      asksBibtex = true;
      continue;
    }

    // Lines that start with "!" are classic TeX errors.
    if (line.startsWith('! ')) {
      let extra = '';
      for (let look = index + 1; look < Math.min(lines.length, index + 4); look++) {
        const next = cleanLine(lines[look]);
        const ctx = /^l\.\d+\s+(.*)$/.exec(next);
        if (ctx) { extra = `（上下文：${short(ctx[1], 120)}）`; break; }
      }
      addError('LATEX_ERROR', `${short(line.slice(2), 500)}${extra}`);
      continue;
    }

    let body = line;
    let location;
    const fileLine = FILE_LINE_RE.exec(line);
    if (fileLine) {
      location = `${fileLine[1]}:${fileLine[2]}`;
      body = fileLine[3];
    }

    const undefinedRef = UNDEFINED_REF_RE.exec(body);
    if (undefinedRef) {
      undefinedReferenceCount++;
      const lineNumber = undefinedRef[2] ? Number(undefinedRef[2]) : null;
      if (undefinedReferences.length < 20) undefinedReferences.push({ key: undefinedRef[1], line: lineNumber, location: location ?? (lineNumber ? `第 ${lineNumber} 行` : undefined) });
      continue;
    }
    const undefinedCite = UNDEFINED_CITE_RE.exec(body);
    if (undefinedCite) {
      undefinedCitationCount++;
      const lineNumber = undefinedCite[2] ? Number(undefinedCite[2]) : null;
      if (undefinedCitations.length < 20) undefinedCitations.push({ key: undefinedCite[1], line: lineNumber, location: location ?? (lineNumber ? `第 ${lineNumber} 行` : undefined) });
      continue;
    }
    if (/^LaTeX Warning: Label [`'](.+?)['`] multiply defined\.?$/.test(body)) {
      multipleDefinedLabels++;
      addWarning('LATEX_MULTIPLY_DEFINED_LABEL', body, location);
      continue;
    }
    if (RERUN_RE.test(body)) {
      needsRerun = true;
      continue;
    }
    if (ASKS_BIBER_RE.test(body)) {
      asksBiber = true;
      continue;
    }
    if (ASKS_BIBTEX_RE.test(body)) {
      asksBibtex = true;
      continue;
    }
    if (/^LaTeX Warning: There were undefined references?\.?$/i.test(body) || /^LaTeX Warning: There were undefined citations?\.?$/i.test(body)) {
      if (/reference/i.test(body)) undefinedReferenceSummary = true;
      if (/citation/i.test(body)) undefinedCitationSummary = true;
      continue;
    }
    if (WARNING_LINE_RE.test(body) || (fileLine && /Warning:/i.test(body) && !/\bError\b/i.test(body))) {
      addWarning('LATEX_WARNING', short(body, 500), location);
      continue;
    }
    if (fileLine) {
      // With -file-line-error, errors use file:line: message form. Warnings
      // were classified above, so what remains is an error.
      addError('LATEX_ERROR', short(body, 500), location);
      continue;
    }
    if (/^Emergency stop\.?$/.test(line) || /^Fatal error occurred/.test(line)) {
      addError('LATEX_FATAL', short(line, 300));
      continue;
    }
    if (/^LaTeX Error:/.test(line)) {
      addError('LATEX_ERROR', short(line, 500));
      continue;
    }
    if (/^Runaway argument\?/.test(line)) {
      addError('LATEX_RUNAWAY', short(line, 500));
    }
  }

  return {
    errors,
    warnings,
    errorCount: errors.length,
    warningCount,
    undefinedReferences,
    undefinedCitations,
    undefinedReferenceCount,
    undefinedCitationCount,
    undefinedReferenceSummary,
    undefinedCitationSummary,
    missingCharacters,
    missingCharacterCount,
    overfull,
    underfull,
    overfullCount,
    underfullCount,
    needsRerun,
    asksBiber,
    asksBibtex,
    multipleDefinedLabels,
  };
}

async function readIfExists(filePath) {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

async function statIfExists(filePath) {
  try {
    return await fs.stat(filePath);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function summarizeBibOutput(result) {
  return short(`${result.stdout}\n${result.stderr}`, 800);
}

/** Compare two resolved paths as the filesystem does (Windows ignores case). */
function samePath(left, right) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/**
 * Build a standalone .tex document to PDF.
 *
 * @param {{
 *   filePath: string,
 *   engine?: 'auto'|'xelatex'|'lualatex'|'pdflatex'|'latexmk',
 *   output?: string,
 *   signal?: AbortSignal,
 * }} input
 */
export async function buildLatex({ filePath, engine = 'auto', output, signal } = {}) {
  if (typeof filePath !== 'string' || filePath.trim() === '') throw new Error('latex_build requires a non-empty path');
  if (engine !== 'auto' && !['xelatex', 'lualatex', 'pdflatex', 'latexmk'].includes(engine)) {
    throw new Error(`unsupported LaTeX engine "${engine}"`);
  }
  const absolute = path.resolve(filePath);
  const startedAt = Date.now();
  const stat = await fs.stat(absolute).catch((error) => {
    if (error?.code === 'ENOENT') throw new Error(`file not found: ${absolute}`);
    throw error;
  });
  if (!stat.isFile()) throw new Error(`not a regular file: ${absolute}`);
  let outputPath = null;
  if (output !== undefined && output !== null && output !== '') {
    if (typeof output !== 'string') throw new Error('output must be a string path');
    outputPath = path.resolve(output);
    if (path.extname(outputPath).toLowerCase() !== '.pdf') throw new Error('output must end with .pdf');
    if (samePath(outputPath, absolute)) throw new Error('output must not overwrite the .tex source');
  }
  const source = await fs.readFile(absolute, 'utf8');
  if (source.includes('\0')) throw new Error('LaTeX source contains NUL bytes');

  const detection = detectLatexEngine(source, engine);
  if (detection.engine === 'latexmk' && detection.variant === undefined) {
    detection.variant = detection.autoEngine;
  }
  const selectedEngine = detection.engine;
  const texDir = path.dirname(absolute);
  const texBase = path.basename(absolute);
  const jobName = texBase.replace(/\.[^.]+$/, '');
  const compiledPdf = path.join(texDir, `${jobName}.pdf`);
  const logPath = path.join(texDir, `${jobName}.log`);
  const auxPath = path.join(texDir, `${jobName}.aux`);
  const env = toolEnv();

  const errors = [];
  const warnings = [];
  const boxes = { overfull: [], underfull: [], overfullCount: 0, underfullCount: 0 };
  const missingCharacters = [];
  let passes = 0;
  let bib = null;
  let finalParsed = null;
  let lastRun = null;
  let fatalError = null;
  let aborted = false;
  const buildStart = Date.now();

  const beforePdf = await statIfExists(compiledPdf);
  const failFast = (code, message) => {
    fatalError = { code, message };
  };
  const readFreshLog = async () => {
    const logStat = await statIfExists(logPath);
    if (!logStat || logStat.mtimeMs < buildStart) return null;
    return readIfExists(logPath);
  };

  if (signal?.aborted) throw new Error('aborted');

  if (selectedEngine === 'latexmk') {
    const variantFlag = detection.variant === 'xelatex' ? '-xelatex' : detection.variant === 'lualatex' ? '-lualatex' : '-pdf';
    const run = await runCommand('latexmk', [variantFlag, ...ENGINE_ARGS, texBase], {
      cwd: texDir, env, timeoutMs: LATEXMK_TIMEOUT_MS, signal,
    });
    passes = 1;
    lastRun = run;
    if (run.aborted) aborted = true;
    if (run.spawnError === 'ENOENT') {
      failFast('LATEX_ENGINE_MISSING', 'latexmk 未找到；请安装 TeX 发行版或改用 xelatex/lualatex/pdflatex');
    } else if (run.code !== 0) {
      // Details come from the log below; a spawn/exec failure without a log
      // still needs a visible error.
      if (!(await statIfExists(logPath))) failFast('LATEX_ENGINE_FAILED', describeRunFailure(run));
    }
    const logText = await readFreshLog();
    if (logText !== null) finalParsed = parseLatexLog(logText);
  } else {
    let bibDone = false;
    let bibliographyFailed = null;
    for (let passIndex = 0; passIndex < MAX_ENGINE_PASSES; passIndex++) {
      if (signal?.aborted) { aborted = true; break; }
      const run = await runCommand(selectedEngine, [...ENGINE_ARGS, texBase], {
        cwd: texDir, env, timeoutMs: ENGINE_TIMEOUT_MS, signal,
      });
      passes++;
      lastRun = run;
      if (run.aborted) { aborted = true; break; }
      if (run.spawnError === 'ENOENT') {
        failFast('LATEX_ENGINE_MISSING', `${selectedEngine} 未找到；请安装对应 TeX 引擎或换用已安装的引擎`);
        break;
      }
      const logText = await readFreshLog();
      const parsed = logText === null ? null : parseLatexLog(logText);

      if (passes === 1 && !bibDone && run.code === 0) {
        const auxText = (await readIfExists(auxPath)) ?? '';
        const wantsBiber = parsed?.asksBiber === true;
        const wantsBibtex = parsed?.asksBibtex === true || (!wantsBiber && /\\bibdata\s*\{/.test(auxText));
        if (wantsBiber || wantsBibtex) {
          const tool = wantsBiber ? 'biber' : 'bibtex';
          const bibRun = await runCommand(tool, [jobName], {
            cwd: texDir, env, timeoutMs: BIB_TIMEOUT_MS, signal,
          });
          bibDone = true;
          const outputPreview = summarizeBibOutput(bibRun);
          bib = { tool, ok: bibRun.code === 0 && !bibRun.spawnError, output: outputPreview };
          if (bibRun.aborted) { aborted = true; break; }
          if (bibRun.spawnError === 'ENOENT') {
            bibliographyFailed = { code: 'LATEX_BIB_TOOL_MISSING', message: `${tool} 未找到，但文档的参考文献需要它` };
          } else if (bibRun.code !== 0) {
            bibliographyFailed = {
              code: 'LATEX_BIB_FAILED',
              message: `${tool} 运行失败（exit ${bibRun.code}）：${outputPreview}`,
            };
          }
          // Always rerun LaTeX after a bibliography pass.
          continue;
        }
      }

      if (run.code !== 0) break;
      if (parsed === null) break;
      const unstable = parsed.needsRerun
        || parsed.undefinedReferenceCount > 0
        || parsed.undefinedCitationCount > 0
        || parsed.undefinedReferenceSummary
        || parsed.undefinedCitationSummary;
      if (!unstable) break;
    }
    if (bibliographyFailed) errors.push({ ...bibliographyFailed });
    const logText = await readFreshLog();
    if (logText !== null) finalParsed = parseLatexLog(logText);
  }

  if (aborted || signal?.aborted) throw new Error('aborted');

  if (fatalError) errors.push(fatalError);
  const finalRunFailed = lastRun && (lastRun.code !== 0 || lastRun.spawnError);
  if (finalParsed) {
    errors.push(...finalParsed.errors);
    warnings.push(...finalParsed.warnings);
    boxes.overfull = finalParsed.overfull;
    boxes.underfull = finalParsed.underfull;
    boxes.overfullCount = finalParsed.overfullCount;
    boxes.underfullCount = finalParsed.underfullCount;
    missingCharacters.push(...finalParsed.missingCharacters);
    if (finalParsed.undefinedReferenceCount > 0 || (finalParsed.undefinedReferenceSummary && finalParsed.undefinedCitationCount === 0 && !finalParsed.undefinedCitationSummary)) {
      const details = finalParsed.undefinedReferences.slice(0, 6)
        .map((ref) => `${ref.key}${ref.location ? `（${ref.location}）` : ref.line ? `（第 ${ref.line} 行）` : ''}`).join('、');
      errors.push({
        code: 'LATEX_UNDEFINED_REFERENCES',
        message: details
          ? `仍有 ${finalParsed.undefinedReferenceCount || '若干'} 个未定义引用：${details}`
          : '编译结束仍有未定义引用（undefined references）',
      });
    }
    if (finalParsed.undefinedCitationCount > 0 || finalParsed.undefinedCitationSummary) {
      const details = finalParsed.undefinedCitations.slice(0, 6)
        .map((ref) => `${ref.key}${ref.location ? `（${ref.location}）` : ref.line ? `（第 ${ref.line} 行）` : ''}`).join('、');
      errors.push({
        code: 'LATEX_UNDEFINED_CITATIONS',
        message: details
          ? `仍有 ${finalParsed.undefinedCitationCount || '若干'} 个未定义文献引用：${details}`
          : '编译结束仍有未定义文献引用（undefined citations）',
      });
    }
    if (finalParsed.needsRerun) {
      errors.push({
        code: 'LATEX_RERUN_UNSTABLE',
        message: passes >= MAX_ENGINE_PASSES
          ? `经过 ${passes} 轮编译后交叉引用仍不稳定（日志仍要求 Rerun）；请检查引用/目录或手动再编译`
          : '编译日志仍要求重新编译以稳定交叉引用',
      });
    }
    if (finalParsed.asksBibtex || finalParsed.asksBiber) {
      errors.push({
        code: 'LATEX_BIB_RERUN_REQUIRED',
        message: `最终日志仍要求重新运行 ${finalParsed.asksBiber ? 'Biber' : 'BibTeX'}；参考文献尚未稳定（常见原因：.bib 缺条目、文献工具失败或后端不匹配）`,
      });
    }
  } else if (!fatalError) {
    errors.push({
      code: 'LATEX_NO_LOG',
      message: lastRun
        ? `未生成 ${jobName}.log；${describeRunFailure(lastRun)}${lastRun.stderr ? `：${short(lastRun.stderr, 500)}` : ''}`
        : '没有可读取的编译日志',
    });
  } else if (finalRunFailed && fatalError.code !== 'LATEX_ENGINE_MISSING' && lastRun) {
    // Keep the fatal error, but include engine output tail when no log exists.
    if (!(await statIfExists(logPath))) {
      fatalError.message = `${fatalError.message}${lastRun.stderr ? `：${short(lastRun.stderr, 500)}` : ''}`;
    }
  }
  if (finalRunFailed && lastRun && !fatalError && finalParsed && finalParsed.errors.length === 0) {
    // A non-zero engine exit with a parsed log that contains no explicit error
    // (rare) must not silently pass.
    errors.push({
      code: 'LATEX_ENGINE_FAILED',
      message: `${describeRunFailure(lastRun)}${lastRun.stderr ? `：${short(lastRun.stderr, 500)}` : ''}`,
    });
  }

  const afterPdf = await statIfExists(compiledPdf);
  let pdfFresh = false;
  if (afterPdf) {
    pdfFresh = beforePdf === null
      || afterPdf.mtimeMs >= buildStart
      || afterPdf.size !== beforePdf.size;
  }
  if (!afterPdf) {
    if (!errors.some((item) => /PDF/.test(item.code))) {
      errors.push({ code: 'LATEX_NO_PDF', message: `没有生成 PDF：${compiledPdf}` });
    }
  } else if (!pdfFresh && !errors.some((item) => item.code === 'LATEX_NO_PDF')) {
    errors.push({ code: 'LATEX_STALE_PDF', message: `编译结束后 PDF 仍是旧的（未重新生成）：${compiledPdf}` });
  }

  const dedupedErrors = [];
  const seen = new Set();
  for (const item of errors) {
    const key = `${item.code}\u0000${item.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    dedupedErrors.push(item);
  }

  const verdict = dedupedErrors.length > 0
    ? 'FAIL'
    : (warnings.length > 0 || boxes.overfullCount > 0 || boxes.underfullCount > 0 || missingCharacters.length > 0)
      ? 'WARN'
      : 'PASS';
  const ok = verdict !== 'FAIL';

  let deliveredPdf = null;
  let deliveryError = null;
  if (ok && afterPdf) {
    if (outputPath && !samePath(outputPath, compiledPdf)) {
      try {
        await fs.mkdir(path.dirname(outputPath), { recursive: true });
        await fs.copyFile(compiledPdf, outputPath);
        deliveredPdf = outputPath;
      } catch (caught) {
        deliveryError = { code: 'LATEX_OUTPUT_COPY', message: `无法写入输出 PDF ${outputPath}：${caught instanceof Error ? caught.message : String(caught)}` };
      }
    } else {
      deliveredPdf = compiledPdf;
    }
  }
  if (deliveryError) dedupedErrors.push(deliveryError);
  const finalVerdict = dedupedErrors.length > 0 ? 'FAIL' : verdict;
  const pages = ok ? await getPdfPageCount(compiledPdf, { signal }) : null;
  const diagnostics = [
    ...dedupedErrors,
    ...warnings.map((item) => ({ ...item, severity: 'warning' })),
  ];

  return {
    ok: finalVerdict !== 'FAIL',
    verdict: finalVerdict,
    sourcePath: absolute,
    engine: selectedEngine,
    engineSource: detection.source,
    variant: selectedEngine === 'latexmk' ? detection.variant : undefined,
    passes,
    durationMs: Date.now() - startedAt,
    pdfPath: finalVerdict === 'FAIL' ? null : deliveredPdf,
    builtPdfPath: afterPdf ? compiledPdf : null,
    outputPath: outputPath ?? compiledPdf,
    pdfFresh,
    pages,
    logPath: (await statIfExists(logPath)) ? logPath : null,
    bib,
    errors: dedupedErrors,
    warnings: warnings.slice(0, 30),
    warningCount: finalParsed?.warningCount ?? warnings.length,
    boxes,
    missingCharacters,
    missingCharacterCount: finalParsed?.missingCharacterCount ?? missingCharacters.length,
    multipleDefinedLabels: finalParsed?.multipleDefinedLabels ?? 0,
    diagnostics,
    nextSteps: finalVerdict === 'FAIL'
      ? ['按 errors 修复源文件后重新运行 latex_build；失败时不会把 PDF 复制到 output。', '检查 bib 输出、未定义引用/文献与日志路径；不要带错误交付。']
      : ['对生成的 PDF 运行 doc_validate，并用 document_render 查看首页、末页与改动页。', '检查 overfull/underfull 与缺字警告；影响版面或内容的必须修复。'],
  };
}
