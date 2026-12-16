import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { apply } from '../index.js';
import { cleanup, hasCommand, makeMockContext, prepareFixtures } from './helpers.mjs';

let dir;
let tools;
let exec;

before(() => {
  dir = prepareFixtures().dir;
  const mock = makeMockContext(dir);
  apply(mock.ctx, {});
  tools = mock.tools;
  exec = { agent: {}, signal: new AbortController().signal };
});

after(() => {
  if (dir) cleanup(dir);
});

test('registers the three file-edit tools', () => {
  assert.deepEqual([...tools.keys()].sort(), ['doc_validate', 'latex_build', 'pdf_edit']);
});

test('doc_validate resolves relative paths and renders a PASS verdict', async () => {
  const definition = tools.get('doc_validate');
  const result = await definition.execute({ path: 'valid.docx' }, exec);
  assert.equal(result.path, path.join(dir, 'valid.docx'));
  assert.equal(result.verdict, 'PASS');
  const text = definition.output.render({ path: 'valid.docx' }, result)[0].text;
  assert.match(text, /doc_validate · PASS · docx/);
  assert.match(text, /document_render/);
});

test('doc_validate surfaces a FAIL with codes when a relationship is broken', async () => {
  const definition = tools.get('doc_validate');
  const result = await definition.execute({ path: 'broken-rel.docx' }, exec);
  assert.equal(result.verdict, 'FAIL');
  const text = definition.output.render({}, result)[0].text;
  assert.match(text, /RELS_BROKEN_TARGET/);
  assert.match(text, /FAIL/);
});

test('doc_validate rejects missing files and unsupported kinds', async () => {
  const definition = tools.get('doc_validate');
  await assert.rejects(definition.execute({ path: 'missing.docx' }, exec), /file not found/);
  await assert.rejects(definition.execute({ path: 'valid.docx', kind: 'zip' }, exec), /unsupported kind/);
});

test('latex_build resolves paths relative to the session and writes the PDF', { skip: !hasCommand('pdflatex') }, async () => {
  const definition = tools.get('latex_build');
  const result = await definition.execute({ path: 'tex/good.tex', output: 'out/tool-good.pdf' }, exec);
  assert.equal(result.verdict, 'PASS');
  assert.equal(result.pdfPath, path.join(dir, 'out', 'tool-good.pdf'));
  assert.equal(fs.existsSync(result.pdfPath), true);
  const text = definition.output.render({}, result)[0].text;
  assert.match(text, /latex_build · PASS/);
});

test('latex_build failure leaves no deliverable PDF at output', { skip: !hasCommand('pdflatex') }, async () => {
  const definition = tools.get('latex_build');
  const output = 'out/tool-bad.pdf';
  const result = await definition.execute({ path: 'tex/bad.tex', output }, exec);
  assert.equal(result.verdict, 'FAIL');
  assert.equal(result.pdfPath, null);
  assert.equal(fs.existsSync(path.join(dir, output)), false);
  const text = definition.output.render({}, result)[0].text;
  assert.match(text, /latex_build · FAIL/);
});

test('pdf_edit extracts pages, validates structurally and renders a summary', async () => {
  const definition = tools.get('pdf_edit');
  const result = await definition.execute({
    operation: 'extract', input: 'valid.pdf', output: 'edit/extracted.pdf', pages: '1',
  }, exec);
  assert.equal(result.ok, true);
  assert.equal(result.pageCount, 1);
  assert.equal(result.sourcePages, 2);
  assert.ok(result.validation && ['PASS', 'WARN'].includes(result.validation.verdict));
  assert.equal(fs.existsSync(path.join(dir, 'edit', 'extracted.pdf')), true);
  const text = definition.output.render({}, result)[0].text;
  assert.match(text, /PDF 编辑完成 · extract/);
  assert.match(text, /自动结构校验/);
});

test('pdf_edit merge, rotate, encrypt and decrypt work and never overwrite inputs', async () => {
  const definition = tools.get('pdf_edit');
  const merged = await definition.execute({ operation: 'merge', inputs: ['valid.pdf', 'valid.pdf'], output: 'edit/merged.pdf' }, exec);
  assert.equal(merged.pageCount, 4);
  assert.equal(merged.inputCount, 2);

  const rotated = await definition.execute({ operation: 'rotate', input: 'edit/merged.pdf', output: 'edit/rotated.pdf', pages: '1', degrees: 90 }, exec);
  assert.deepEqual(rotated.rotatedPages, [1]);

  const encrypted = await definition.execute({ operation: 'encrypt', input: 'valid.pdf', output: 'edit/secure.pdf', password: 'test-password' }, exec);
  assert.equal(encrypted.encrypted, true);
  assert.ok(['AES-256', 'AES-128', 'RC4-128'].includes(encrypted.algorithm));
  assert.equal(encrypted.validation?.errorCount, 0);

  const decrypted = await definition.execute({ operation: 'decrypt', input: 'edit/secure.pdf', output: 'edit/decrypted.pdf', password: 'test-password' }, exec);
  assert.equal(decrypted.encrypted, false);
  assert.equal(decrypted.pageCount, 2);

  await assert.rejects(
    definition.execute({ operation: 'extract', input: 'valid.pdf', output: 'valid.pdf', pages: '1' }, exec),
    /must be a different path/,
  );
  await assert.rejects(
    definition.execute({ operation: 'decrypt', input: 'edit/secure.pdf', output: 'edit/wrong.pdf', password: 'nope' }, exec),
    /wrong password/,
  );
});

test('pdf_edit metadata and compress operations complete with validation', async () => {
  const definition = tools.get('pdf_edit');
  const meta = await definition.execute({
    operation: 'metadata', input: 'valid.pdf', output: 'edit/meta.pdf', metadata: { title: '新标题', author: 'DSH' },
  }, exec);
  assert.deepEqual(meta.fields.sort(), ['author', 'title']);

  const compressed = await definition.execute({ operation: 'compress', input: 'valid.pdf', output: 'edit/compressed.pdf' }, exec);
  assert.equal(compressed.ok, true);
  assert.equal(compressed.pageCount, 2);
});
