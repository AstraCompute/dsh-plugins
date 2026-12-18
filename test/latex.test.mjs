import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildLatex, parseLatexLog } from '../lib/latex.js';
import { detectLatexEngine } from '../lib/tex.js';
import { cleanup, hasCommand, prepareFixtures } from './helpers.mjs';

let dir;

before(() => {
  dir = prepareFixtures().dir;
});

after(() => {
  if (dir) cleanup(dir);
});

const tex = (name) => path.join(dir, 'tex', name);
const hasPdflatex = hasCommand('pdflatex');
const hasXelatex = hasCommand('xelatex');
const hasBibtex = hasCommand('bibtex');

test('a UTF-8 BOM does not hide the magic engine comment', () => {
  const source = '\uFEFF% !TEX program = lualatex\n\\documentclass{article}\n\\begin{document}\\end{document}\n';
  assert.equal(detectLatexEngine(source).engine, 'lualatex');
  assert.equal(detectLatexEngine('% !TEX program = xelatex\n').engine, 'xelatex');
});

test('log parser recognizes citation lines without page numbers and biblatex summaries', () => {
  const parsed = parseLatexLog([
    "LaTeX Warning: Citation 'nosuchkey' undefined on input line 5.",
    'LaTeX Warning: There were undefined references.',
    'Package biblatex Warning: Please (re)run BibTeX on the file(s):',
    'Overfull \\hbox (12.0pt too wide) in paragraph at lines 7--9',
    'Missing character: There is no 中 (U+4E2D) in font foo!',
  ].join('\n'));
  assert.equal(parsed.undefinedCitationCount, 1);
  assert.equal(parsed.undefinedCitations[0].key, 'nosuchkey');
  assert.equal(parsed.undefinedCitations[0].line, 5);
  assert.equal(parsed.undefinedReferenceSummary, true);
  assert.equal(parsed.asksBibtex, true);
  assert.equal(parsed.overfullCount, 1);
  assert.equal(parsed.missingCharacterCount, 1);
});

test('builds a valid document to PDF and reports page count', { skip: !hasPdflatex }, async () => {
  const output = path.join(dir, 'out', 'good.pdf');
  const result = await buildLatex({ filePath: tex('good.tex'), output });
  assert.equal(result.verdict, 'PASS');
  assert.equal(result.engine, 'pdflatex');
  assert.equal(result.ok, true);
  assert.ok(result.passes >= 2);
  assert.equal(result.pages, 2);
  assert.equal(result.pdfPath, output);
  assert.equal(fs.existsSync(output), true);
  assert.equal(fs.existsSync(result.logPath), true);
});

test('failed compile returns FAIL, surfaces errors, and does not copy a PDF', { skip: !hasPdflatex }, async () => {
  const output = path.join(dir, 'out', 'bad.pdf');
  fs.rmSync(output, { force: true });
  const result = await buildLatex({ filePath: tex('bad.tex'), output });
  assert.equal(result.verdict, 'FAIL');
  assert.equal(result.ok, false);
  assert.equal(result.pdfPath, null);
  assert.ok(result.errors.some((item) => item.code === 'LATEX_ERROR' && /Undefined control sequence/.test(item.message)));
  assert.equal(fs.existsSync(output), false);
});

test('unresolved references and citations are escalated to errors', { skip: !hasPdflatex }, async () => {
  const result = await buildLatex({ filePath: tex('undef-ref.tex') });
  assert.equal(result.verdict, 'FAIL');
  assert.ok(result.errors.some((item) => item.code === 'LATEX_UNDEFINED_REFERENCES'));
  assert.ok(result.errors.some((item) => item.code === 'LATEX_UNDEFINED_CITATIONS'));
  assert.equal(result.pdfPath, null);
});

test('auto-selects xelatex for ctex and builds Chinese output', { skip: !hasXelatex }, async () => {
  const result = await buildLatex({ filePath: tex('cjk.tex') });
  assert.equal(result.engine, 'xelatex');
  assert.equal(result.verdict, 'PASS');
  assert.equal(result.pages, 1);
});

test('overfull boxes and missing characters produce WARN, not silent PASS', { skip: !hasXelatex }, async () => {
  const result = await buildLatex({ filePath: tex('warn.tex'), engine: 'xelatex' });
  assert.equal(result.verdict, 'WARN');
  assert.equal(result.ok, true);
  assert.ok(result.boxes.overfullCount >= 1);
  assert.ok(result.boxes.underfullCount >= 1);
  assert.ok(result.missingCharacterCount >= 1);
});

test('runs bibtex automatically and reaches a stable bibliography', { skip: !hasPdflatex || !hasBibtex }, async () => {
  const result = await buildLatex({ filePath: tex('refs.tex') });
  assert.equal(result.verdict, 'PASS');
  assert.equal(result.bib?.tool, 'bibtex');
  assert.equal(result.bib?.ok, true);
  assert.ok(result.passes >= 3);
  assert.equal(fs.existsSync(path.join(dir, 'tex', 'refs.bbl')), true);
});

test('latexmk engine runs when available', { skip: !hasCommand('latexmk') || !hasPdflatex }, async () => {
  const result = await buildLatex({ filePath: tex('good.tex'), engine: 'latexmk' });
  assert.equal(result.engine, 'latexmk');
  assert.equal(result.verdict, 'PASS');
  assert.equal(result.pages, 2);
});
