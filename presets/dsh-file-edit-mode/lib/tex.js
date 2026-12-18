/**
 * Pure LaTeX source preflight and engine detection.
 */

const ENGINE_RE = /^(xelatex|lualatex|pdflatex|latexmk)$/;
const MAGIC_RE = /^%+\s*!\s*TEX\s+(?:TS-)?program\s*=\s*(xelatex|lualatex|pdflatex|latexmk)\b/im;
const XETEX_HINT = /\\usepackage(?:\[[^\]]*\])?\{[^}\n]*\b(?:fontspec|xeCJK|ctex|polyglossia|unicode-math)\b|\\documentclass(?:\[[^\]]*\])?\{ctex(?:art|rep|book|beamer)\}/;
const LUATEX_HINT = /\\directlua\b|\\begin\{luacode\*?\}|\\usepackage(?:\[[^\]]*\])?\{[^}\n]*\b(?:luatexja|luacode)\b/;

/**
 * Strip a TeX comment from one line, honoring an escaped percent sign.
 */
export function stripTexComment(line) {
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== '%') continue;
    let backslashes = 0;
    for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) backslashes++;
    if (backslashes % 2 === 0) return line.slice(0, i);
  }
  return line;
}

/**
 * Pick an engine. Explicit request > magic comment > package heuristic.
 *
 * @param {string} source
 * @param {'auto'|'xelatex'|'lualatex'|'pdflatex'|'latexmk'} [requested]
 */
export function detectLatexEngine(source, requested = 'auto') {
  let autoEngine = 'pdflatex';
  // Editors on Windows commonly save TeX sources with a UTF-8 BOM; without
  // stripping it the leading U+FEFF hides the `% !TEX program=…` first line.
  const text = source.replace(/^\uFEFF/, '');
  if (LUATEX_HINT.test(text)) autoEngine = 'lualatex';
  else if (XETEX_HINT.test(text)) autoEngine = 'xelatex';

  if (requested !== 'auto') {
    if (!ENGINE_RE.test(requested)) throw new Error(`unsupported LaTeX engine: ${requested}`);
    return { engine: requested, autoEngine, source: 'explicit' };
  }
  const magic = MAGIC_RE.exec(text.slice(0, 100_000));
  if (magic) {
    const engine = magic[1].toLowerCase();
    return engine === 'latexmk'
      ? { engine: 'latexmk', variant: autoEngine, autoEngine, source: 'magic' }
      : { engine, autoEngine, source: 'magic' };
  }
  return { engine: autoEngine, autoEngine, source: 'packages' };
}

/**
 * Static source checks for a standalone .tex document.
 *
 * @param {{filePath: string, text: string}} input
 */
export function preflightTex({ filePath, text }) {
  const issues = [];
  const checks = [];
  let errorCount = 0;
  let warningCount = 0;
  const add = (severity, code, message, location) => {
    issues.push({ severity, code, message, ...(location ? { location } : {}) });
    if (severity === 'error') errorCount++;
    else warningCount++;
  };
  const error = (code, message, location) => add('error', code, message, location);
  const warning = (code, message, location) => add('warning', code, message, location);

  if (text.includes('\0')) error('TEX_BINARY', 'LaTeX 源文件包含 NUL 字节，可能不是文本文件或已损坏');
  const lines = text.split(/\r?\n/);
  const stripped = lines.map(stripTexComment);
  const clean = stripped.join('\n');

  let documentclassCount = 0;
  let beginDocumentCount = 0;
  let endDocumentCount = 0;
  const envStack = [];
  let envMismatch = 0;
  let braceDepth = 0;
  let braceNegative = false;
  let envCount = 0;

  documentclassCount = (clean.match(/\\documentclass\b/g) ?? []).length;
  beginDocumentCount = (clean.match(/\\begin\s*\{document\}/g) ?? []).length;
  endDocumentCount = (clean.match(/\\end\s*\{document\}/g) ?? []).length;

  const envRe = /\\(begin|end)\s*\{([^{}]+)\}/g;
  for (let lineNo = 0; lineNo < stripped.length; lineNo++) {
    const line = stripped[lineNo];
    envRe.lastIndex = 0;
    let match;
    while ((match = envRe.exec(line)) !== null) {
      const kind = match[1];
      const name = match[2].trim();
      if (kind === 'begin') {
        envStack.push({ name, line: lineNo + 1 });
        envCount++;
      } else if (envStack.length === 0) {
        envMismatch++;
        if (envMismatch <= 5) error('TEX_ENV_EXTRA_END', `多余的 \\end{${name}}，没有对应的 \\begin`, filePath ? `第 ${lineNo + 1} 行` : undefined);
      } else {
        const open = envStack.pop();
        if (open.name !== name) {
          envMismatch++;
          if (envMismatch <= 5) {
            error('TEX_ENV_MISMATCH', `环境不匹配：第 ${open.line} 行的 \\begin{${open.name}} 被第 ${lineNo + 1} 行的 \\end{${name}} 关闭`, `第 ${lineNo + 1} 行`);
          }
        }
      }
    }
    let escaped = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '{') braceDepth++;
      else if (ch === '}') {
        braceDepth--;
        if (braceDepth < 0) {
          braceDepth = 0;
          if (!braceNegative) {
            braceNegative = true;
            error('TEX_BRACE', `花括号不平衡：第 ${lineNo + 1} 行出现多余的 }`, `第 ${lineNo + 1} 行`);
          }
        }
      }
    }
  }
  for (const open of envStack) {
    envMismatch++;
    if (envMismatch <= 8) error('TEX_ENV_UNCLOSED', `环境 \\begin{${open.name}} 没有对应的 \\end`, `第 ${open.line} 行`);
  }
  if (braceDepth !== 0) error('TEX_BRACE_UNCLOSED', `花括号不平衡：文件结束时仍有 ${braceDepth} 层未闭合`);
  if (documentclassCount === 0) {
    error('TEX_NO_DOCUMENTCLASS', '缺少 \\documentclass；这不是可独立编译的 LaTeX 主文件，请对主文件运行 latex_build');
  }
  if (beginDocumentCount === 0) {
    error('TEX_NO_BEGIN_DOCUMENT', '缺少 \\begin{document}');
  }
  if (endDocumentCount === 0) {
    error('TEX_NO_END_DOCUMENT', '缺少 \\end{document}');
  }
  if (beginDocumentCount > 1 || endDocumentCount > 1) {
    warning('TEX_MULTIPLE_DOCUMENT', `检测到多个 document 环境（begin=${beginDocumentCount}, end=${endDocumentCount}），请确认没有拼接错误`);
  }

  checks.push({
    id: 'tex-source',
    title: 'LaTeX 源码预检',
    status: errorCount > 0 ? 'fail' : warningCount > 0 ? 'warn' : 'pass',
    detail: `${lines.length} 行、${envCount} 个环境；documentclass=${documentclassCount}，document 环境配对 ${beginDocumentCount}/${endDocumentCount}`,
  });
  checks.push({
    id: 'tex-build',
    title: 'LaTeX 编译',
    status: 'skip',
    detail: '静态预检不编译；真正的语法、引用与版面检查请运行 latex_build',
  });

  const detected = detectLatexEngine(text, 'auto');
  return {
    kind: 'tex',
    title: 'LaTeX 源码',
    filePath,
    ok: errorCount === 0,
    verdict: errorCount === 0 ? (warningCount > 0 ? 'WARN' : 'PASS') : 'FAIL',
    checks,
    issues,
    stats: {
      lines: lines.length,
      characters: text.length,
      environments: envCount,
      documentclassCount,
      suggestedEngine: detected.engine === 'latexmk' ? `latexmk (${detected.variant})` : detected.engine,
      keyPresent: /\\maketitle\b/.test(clean),
      bibliography: /\\bibliography\s*\{|\\addbibresource\s*\{|\\printbibliography\b|\\begin\{thebibliography\}/.test(clean),
    },
    visualCheckRequired: true,
    errorCount,
    warningCount,
  };
}
