/**
 * Bounded, shell-free subprocess execution for document tooling.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/**
 * `bin\windows` of the newest year directory under one TeX Live root;
 * an empty array when the root holds no `texlive\<year>` layout.
 */
export function newestTexliveBin(root) {
  let years = [];
  try {
    years = fs.readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d{4}$/.test(entry.name))
      .map((entry) => Number(entry.name))
      .sort((a, b) => b - a);
  } catch {
    /* no TeX Live here */
  }
  return years.slice(0, 1).map((year) => path.join(root, String(year), 'bin', 'windows'));
}

/**
 * Windows directories that hold a TeX distribution or qpdf when the installer
 * did not add them to PATH (MiKTeX's per-user install and TeX Live never do).
 * Only directories that exist are returned; the real environment's result is
 * cached for the process, an injected one (tests) is probed every time.
 */
export function windowsToolDirs(env = process.env) {
  const cacheable = env === process.env;
  if (cacheable && windowsToolDirs.cache !== null) return windowsToolDirs.cache;
  const dirs = [];
  const local = env.LOCALAPPDATA ?? '';
  const programFiles = env.ProgramFiles ?? 'C:\\Program Files';
  const userProfile = env.USERPROFILE ?? '';
  const systemDrive = env.SystemDrive ?? 'C:';
  const fixed = [
    local ? path.join(local, 'Programs', 'MiKTeX', 'miktex', 'bin', 'x64') : null,
    path.join(programFiles, 'MiKTeX', 'miktex', 'bin', 'x64'),
    path.join(programFiles, 'qpdf', 'bin'),
  ];
  for (const dir of fixed) if (dir && !dirs.includes(dir)) dirs.push(dir);
  // TeX Live: system-wide `<drive>:\texlive\<year>` and per-user `%USERPROFILE%\texlive\<year>`.
  for (const root of [path.join(systemDrive + path.sep, 'texlive'), userProfile ? path.join(userProfile, 'texlive') : null]) {
    if (root) dirs.push(...newestTexliveBin(root));
  }
  const existing = dirs.filter((dir) => {
    try { return fs.statSync(dir).isDirectory(); } catch { return false; }
  });
  if (cacheable) windowsToolDirs.cache = existing;
  return existing;
}
windowsToolDirs.cache = null;

/**
 * PATH that also covers common macOS and Windows TeX/Poppler install locations.
 * `platform` and `env` are injectable so the Windows branch can be tested anywhere.
 */
export function buildToolPath(basePath = process.env.PATH ?? '', { platform = process.platform, env = process.env } = {}) {
  const parts = basePath.split(path.delimiter).filter(Boolean);
  if (platform === 'darwin') parts.push('/Library/TeX/texbin', '/opt/homebrew/bin', '/usr/local/bin');
  else if (platform === 'win32') parts.push(...windowsToolDirs(env));
  else parts.push('/usr/local/bin', '/usr/bin');
  const seen = new Set();
  return parts.filter((part) => {
    if (seen.has(part)) return false;
    seen.add(part);
    return true;
  }).join(path.delimiter);
}

export function toolEnv(extra = {}) {
  // The bundled Python on Windows decodes stdin/stdout with the OEM code page (gbk)
  // unless forced to UTF-8. The pdf_edit helper exchanges JSON with Chinese metadata
  // over those streams, so UTF-8 mode is part of the tool environment, not the caller's.
  return { ...process.env, PATH: buildToolPath(), PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', ...extra };
}

/**
 * Stop a child and everything it started. On Windows child.kill() ends only
 * the direct child: latexmk leaves its xelatex/bibtex children running, and
 * their inherited stdout/stderr pipes keep the 'close' event from firing, so
 * a timeout or an abort would never settle. taskkill /T walks the tree.
 */
function killProcessTree(child) {
  if (child === null || child === undefined) return;
  if (process.platform === 'win32' && Number.isInteger(child.pid) && child.pid > 0) {
    try {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.on('error', () => {
        try { child.kill('SIGKILL'); } catch { /* already exited */ }
      });
      killer.unref?.();
      return;
    } catch {
      /* fall through to the direct kill */
    }
  }
  try { child.kill('SIGKILL'); } catch { /* already exited */ }
}

function collector(maxBytes) {
  const chunks = [];
  let size = 0;
  let truncated = false;
  return {
    push(chunk) {
      if (size >= maxBytes) {
        truncated = true;
        return;
      }
      const remaining = maxBytes - size;
      if (chunk.length > remaining) {
        chunks.push(chunk.subarray(0, remaining));
        size = maxBytes;
        truncated = true;
      } else {
        chunks.push(chunk);
        size += chunk.length;
      }
    },
    text() {
      const text = Buffer.concat(chunks).toString('utf8');
      return truncated ? `${text}\n...[output truncated]` : text;
    },
  };
}

/**
 * Run a command without a shell and resolve with a result object. The promise
 * never rejects for spawn failures, timeouts, or non-zero exit codes; callers
 * inspect the returned fields.
 *
 * @returns {Promise<{
 *   command: string, args: string[], code: number|null, signal: string|null,
 *   stdout: string, stderr: string, timedOut: boolean, aborted: boolean,
 *   spawnError: string|null, spawnMessage: string|null, durationMs: number
 * }>}
 */
export function runCommand(command, args, options = {}) {
  const {
    cwd,
    timeoutMs = 60_000,
    signal,
    env,
    input,
    maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
  } = options;

  return new Promise((resolve) => {
    const startedAt = Date.now();
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let timer;
    let child;

    const finish = (fields) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (signal !== undefined) signal.removeEventListener('abort', onAbort);
      resolve({
        command,
        args,
        code: null,
        signal: null,
        stdout: '',
        stderr: '',
        timedOut,
        aborted,
        spawnError: null,
        spawnMessage: null,
        durationMs: Date.now() - startedAt,
        ...fields,
      });
    };

    const onAbort = () => {
      aborted = true;
      killProcessTree(child);
    };

    if (signal?.aborted) {
      aborted = true;
      finish({});
      return;
    }

    try {
      child = spawn(command, args, {
        cwd,
        env: env ?? process.env,
        windowsHide: true,
        stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      finish({
        spawnError: error?.code ?? 'SPAWN_FAILED',
        spawnMessage: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    const out = collector(maxOutputBytes);
    const err = collector(maxOutputBytes);
    child.stdout?.on('data', (chunk) => out.push(chunk));
    child.stderr?.on('data', (chunk) => err.push(chunk));

    child.on('error', (error) => {
      finish({
        spawnError: error?.code ?? 'SPAWN_FAILED',
        spawnMessage: error instanceof Error ? error.message : String(error),
        stdout: out.text(),
        stderr: err.text(),
      });
    });

    child.on('close', (code, exitSignal) => {
      finish({
        code,
        signal: exitSignal ?? null,
        stdout: out.text(),
        stderr: err.text(),
      });
    });

    if (input !== undefined) {
      child.stdin?.on('error', () => { /* child may exit before consuming input */ });
      child.stdin?.end(input);
    }

    if (signal !== undefined) signal.addEventListener('abort', onAbort, { once: true });

    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        killProcessTree(child);
      }, timeoutMs);
      timer.unref?.();
    }
  });
}

export function describeRunFailure(result) {
  if (result.spawnError === 'ENOENT') {
    return `executable not found: ${result.command}`;
  }
  if (result.spawnError) {
    return `could not start ${result.command}: ${result.spawnMessage ?? result.spawnError}`;
  }
  if (result.timedOut) {
    return `${result.command} timed out after ${Math.round(result.durationMs / 1000)}s`;
  }
  if (result.aborted) {
    return `${result.command} was cancelled`;
  }
  return `${result.command} exited with code ${result.code}`;
}
