import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validateDocument } from '../lib/validate.js';
import { cleanup, hasCommand, prepareFixtures } from './helpers.mjs';

let fixtures;
let dir;

before(() => {
  fixtures = prepareFixtures();
  dir = fixtures.dir;
});

after(() => {
  if (dir) cleanup(dir);
});

const fixture = (name) => path.join(dir, name);
const hasCode = (result, code) => result.issues.some((issue) => issue.code === code);

test('valid docx / pptx / xlsx pass structural validation (xlsx warns about uncached formulas)', async () => {
  const docx = await validateDocument({ filePath: fixture('valid.docx') });
  assert.equal(docx.kind, 'docx');
  assert.equal(docx.ok, true);
  assert.equal(docx.verdict, 'PASS');
  assert.equal(docx.stats.tables, 1);
  assert.equal(docx.visualCheckRequired, true);
  assert.ok(docx.checks.some((check) => check.id === 'zip' && check.status === 'pass'));

  const pptx = await validateDocument({ filePath: fixture('valid.pptx') });
  assert.equal(pptx.verdict, 'PASS');
  assert.equal(pptx.stats.slideCount, 2);
  assert.ok(pptx.checks.some((check) => check.id === 'pptx-layout-limit' && check.status === 'skip'));

  const xlsx = await validateDocument({ filePath: fixture('valid.xlsx') });
  assert.equal(xlsx.ok, true);
  assert.equal(xlsx.verdict, 'WARN');
  assert.ok(hasCode(xlsx, 'XLSX_UNCACHED_FORMULAS'));
  assert.equal(xlsx.stats.formulas, 3);
  assert.equal(xlsx.stats.uncachedFormulas, 3);

  const cached = await validateDocument({ filePath: fixture('cached.xlsx') });
  assert.equal(cached.verdict, 'PASS');
  assert.equal(cached.stats.uncachedFormulas, 0);
});

test('detects broken OOXML relationships, malformed XML and duplicate ZIP entries', async () => {
  const brokenRel = await validateDocument({ filePath: fixture('broken-rel.docx') });
  assert.equal(brokenRel.verdict, 'FAIL');
  assert.ok(hasCode(brokenRel, 'RELS_BROKEN_TARGET'));

  const brokenXml = await validateDocument({ filePath: fixture('broken-xml.docx') });
  assert.equal(brokenXml.verdict, 'FAIL');
  assert.ok(hasCode(brokenXml, 'XML_MALFORMED'));

  const duplicate = await validateDocument({ filePath: fixture('dup-entry.docx') });
  assert.equal(duplicate.verdict, 'FAIL');
  assert.ok(hasCode(duplicate, 'ZIP_STRUCTURE'));
});

test('pptx empty slide and xlsx error cells are reported with locations', async () => {
  const pptx = await validateDocument({ filePath: fixture('empty-slide.pptx') });
  assert.equal(pptx.ok, true);
  assert.equal(pptx.verdict, 'WARN');
  assert.ok(hasCode(pptx, 'PPTX_EMPTY_SLIDE'));

  const xlsx = await validateDocument({ filePath: fixture('formulas.xlsx') });
  assert.equal(xlsx.verdict, 'FAIL');
  assert.ok(hasCode(xlsx, 'XLSX_ERROR_CELLS'));
  assert.ok(xlsx.issues.some((issue) => issue.code === 'XLSX_ERROR_CELLS' && /Calc!A3/.test(issue.message)));
  assert.ok(hasCode(xlsx, 'XLSX_UNCACHED_FORMULAS'));
});

test('PDF validation reports structural integrity, text layer and encryption', async () => {
  // pdfinfo/qpdf are absent on a default Windows machine; page count and encryption then come
  // from the fixture interpreter's pypdf, exactly as the doc_validate tool does in production.
  const resolvePython = () => fixtures.python;
  const valid = await validateDocument({ filePath: fixture('valid.pdf'), resolvePython });
  assert.equal(valid.errorCount, 0);
  assert.equal(valid.stats.pages, 2);
  assert.ok(valid.checks.some((check) => check.id === 'pdf-pages' && check.status === 'pass'));
  if (hasCommand('pdftotext')) assert.ok(hasCode(valid, 'PDF_NO_TEXT'));

  const encrypted = await validateDocument({ filePath: fixture('encrypted.pdf'), resolvePython });
  assert.equal(encrypted.errorCount, 0);
  assert.ok(hasCode(encrypted, 'PDF_ENCRYPTED'));
  assert.equal(encrypted.stats.encrypted, true);

  if (hasCommand('qpdf') && hasCommand('pdfinfo')) {
    const truncated = await validateDocument({ filePath: fixture('truncated.pdf'), resolvePython });
    assert.equal(truncated.verdict, 'FAIL');
    assert.ok(truncated.errorCount > 0);
  }
});

test('LaTeX preflight catches environment/brace problems without compiling', async () => {
  const good = await validateDocument({ filePath: fixture('tex/good.tex') });
  assert.equal(good.verdict, 'PASS');
  assert.equal(good.stats.suggestedEngine, 'pdflatex');
  assert.ok(good.checks.some((check) => check.id === 'tex-build' && check.status === 'skip'));

  const cjk = await validateDocument({ filePath: fixture('tex/cjk.tex') });
  assert.equal(cjk.verdict, 'PASS');
  assert.equal(cjk.stats.suggestedEngine, 'xelatex');

  const malformed = await validateDocument({ filePath: fixture('tex/malformed.tex') });
  assert.equal(malformed.verdict, 'FAIL');
  assert.ok(hasCode(malformed, 'TEX_ENV_MISMATCH') || hasCode(malformed, 'TEX_ENV_UNCLOSED'));
});

test('unsupported and legacy formats return actionable failures', async () => {
  const legacy = path.join(dir, 'legacy.doc');
  fs.writeFileSync(legacy, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]));
  const result = await validateDocument({ filePath: legacy });
  assert.equal(result.verdict, 'FAIL');
  assert.ok(hasCode(result, 'LEGACY_FORMAT'));
});
