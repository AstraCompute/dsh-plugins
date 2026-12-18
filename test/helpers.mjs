import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function runSync(command, args, options = {}) {
  return spawnSync(command, args, { encoding: 'utf8', ...options });
}

export function findPython() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const runtimeRoots = [process.env.DSH_PRIMARY_RUNTIME, path.join(home, 'dsh-runtimes', 'dsh-primary-runtime')].filter(Boolean);
  const candidates = [process.env.DSH_PYTHON, process.env.TEST_PYTHON];
  for (const root of runtimeRoots) {
    // The bundled runtime uses bin/python3 on POSIX and python.exe at the root on Windows.
    candidates.push(path.join(root, 'dependencies', 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3'));
    if (process.platform !== 'win32') candidates.push(path.join(root, 'dependencies', 'python', 'bin', 'python'));
  }
  candidates.push(process.platform === 'win32' ? 'python' : 'python3', 'python');
  for (const candidate of candidates) {
    if (!candidate) continue;
    const probe = runSync(candidate, ['-c', 'import docx, pptx, openpyxl, pypdf, PIL'], { timeout: 20_000 });
    if (probe.status === 0) return candidate;
  }
  throw new Error('No Python interpreter with python-docx/python-pptx/openpyxl/pypdf/Pillow found for tests');
}

export function hasCommand(command) {
  const result = runSync(command, ['--version'], { timeout: 20_000 });
  return result.status === 0 || result.status === 1 || result.status === null && !result.error;
}

export function prepareFixtures() {
  const python = findPython();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-file-edit-'));
  const result = runSync(python, [path.join(HERE, 'fixtures.py'), dir], { timeout: 60_000 });
  if (result.status !== 0) {
    throw new Error(`fixture generation failed: ${result.stderr || result.stdout}`);
  }
  return { dir, python };
}

export function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

export function makeMockContext(cwd) {
  const tools = new Map();
  const ctx = {
    tools: { register(definition) { tools.set(definition.name, definition); } },
    get(name) {
      if (name === 'workingDirectory') {
        return { async ensure() { return cwd; } };
      }
      return undefined;
    },
    logger: console,
  };
  return { ctx, tools };
}

export const fixtureScript = path.join(HERE, 'fixtures.py');
