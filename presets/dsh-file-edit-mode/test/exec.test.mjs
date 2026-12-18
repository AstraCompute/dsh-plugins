import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildToolPath, newestTexliveBin, runCommand, windowsToolDirs } from '../lib/exec.js';

/** A fake Windows environment whose install locations live under one temp root. */
function fakeWindowsEnv(root) {
  return {
    LOCALAPPDATA: path.join(root, 'AppData', 'Local'),
    ProgramFiles: path.join(root, 'Program Files'),
    USERPROFILE: path.join(root, 'user'),
    // Points at the temp root's drive, where no texlive\<year> exists in CI.
    SystemDrive: path.parse(root).root.replace(/[\\/]$/, ''),
  };
}

test('buildToolPath: the Windows branch appends MiKTeX and qpdf locations that exist, nothing else', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-exec-path-'));
  try {
    const env = fakeWindowsEnv(root);
    const miktexUser = path.join(env.LOCALAPPDATA, 'Programs', 'MiKTeX', 'miktex', 'bin', 'x64');
    const qpdf = path.join(env.ProgramFiles, 'qpdf', 'bin');
    const miktexSystem = path.join(env.ProgramFiles, 'MiKTeX', 'miktex', 'bin', 'x64');
    for (const dir of [miktexUser, qpdf]) fs.mkdirSync(dir, { recursive: true });
    // miktexSystem is deliberately not created: a missing directory must not be offered.
    const base = path.join(root, 'base');
    const result = buildToolPath(base, { platform: 'win32', env });
    const parts = result.split(path.delimiter);
    assert.equal(parts[0], base, 'the caller PATH comes first so an explicit PATH still wins');
    assert.ok(parts.includes(miktexUser), 'per-user MiKTeX is on the tool PATH');
    assert.ok(parts.includes(qpdf), 'qpdf is on the tool PATH');
    assert.ok(!parts.includes(miktexSystem), 'a MiKTeX directory that does not exist is skipped');
    assert.equal(new Set(parts).size, parts.length, 'no duplicates');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildToolPath: an injected environment is never cached, the real one is', () => {
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-exec-cache-a-'));
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-exec-cache-b-'));
  try {
    fs.mkdirSync(path.join(fakeWindowsEnv(a).LOCALAPPDATA, 'Programs', 'MiKTeX', 'miktex', 'bin', 'x64'), { recursive: true });
    const first = windowsToolDirs(fakeWindowsEnv(a));
    const second = windowsToolDirs(fakeWindowsEnv(b));
    assert.ok(first.some((dir) => dir.startsWith(a)), 'the first probe sees its MiKTeX');
    assert.ok(!second.some((dir) => dir.startsWith(a)), 'a different environment is probed afresh, not served from the cache');
  } finally {
    fs.rmSync(a, { recursive: true, force: true });
    fs.rmSync(b, { recursive: true, force: true });
  }
});

test('buildToolPath: other platforms keep their original directories', () => {
  assert.equal(buildToolPath('/base', { platform: 'darwin', env: {} }), ['/base', '/Library/TeX/texbin', '/opt/homebrew/bin', '/usr/local/bin'].join(path.delimiter));
  assert.equal(buildToolPath('/base', { platform: 'linux', env: {} }), ['/base', '/usr/local/bin', '/usr/bin'].join(path.delimiter));
});

test('newestTexliveBin picks the newest year directory only', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-exec-texlive-'));
  try {
    assert.deepEqual(newestTexliveBin(root), [], 'no year directories: nothing to add');
    assert.deepEqual(newestTexliveBin(path.join(root, 'missing')), [], 'a missing root is not an error');
    for (const year of ['2023', '2025', 'notayear', '2024']) fs.mkdirSync(path.join(root, year, 'bin', 'windows'), { recursive: true });
    fs.writeFileSync(path.join(root, '2026'), 'a file named like a year is not a distribution');
    assert.deepEqual(newestTexliveBin(root), [path.join(root, '2025', 'bin', 'windows')]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a Windows timeout kills the whole process tree so the call settles', { skip: process.platform !== 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-exec-tree-'));
  try {
    const parent = path.join(dir, 'parent.mjs');
    fs.writeFileSync(parent, [
      "import { spawn } from 'node:child_process';",
      "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'pipe'] });",
      "process.stdout.write(JSON.stringify({ pid: child.pid }) + '\\n');",
      "setInterval(() => {}, 1000);",
    ].join('\n'));
    const startedAt = Date.now();
    const result = await runCommand(process.execPath, [parent], { timeoutMs: 1500 });
    assert.equal(result.timedOut, true);
    assert.ok(Date.now() - startedAt < 15000, 'the timeout must settle (a grandchild must not hold the pipes open)');
    const grandchild = JSON.parse(result.stdout.trim().split(/\r?\n/).filter(Boolean).pop()).pid;
    let alive = true;
    for (let i = 0; i < 30 && alive; i += 1) {
      try {
        process.kill(grandchild, 0);
        await new Promise((resolve) => setTimeout(resolve, 100));
      } catch {
        alive = false;
      }
    }
    assert.equal(alive, false, 'the grandchild must be gone after the timeout');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
