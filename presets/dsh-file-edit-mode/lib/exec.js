/**
 * Bounded, shell-free subprocess execution for document tooling.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';

export const DEFAULT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/**
 * PATH that also covers common macOS TeX/Poppler install locations.
 */
export function buildToolPath(basePath = process.env.PATH ?? '') {
  const parts = basePath.split(path.delimiter).filter(Boolean);
  if (process.platform === 'darwin') parts.push('/Library/TeX/texbin', '/opt/homebrew/bin', '/usr/local/bin');
  else if (process.platform !== 'win32') parts.push('/usr/local/bin', '/usr/bin');
  const seen = new Set();
  return parts.filter((part) => {
    if (seen.has(part)) return false;
    seen.add(part);
    return true;
  }).join(path.delimiter);
}

export function toolEnv(extra = {}) {
  return { ...process.env, PATH: buildToolPath(), ...extra };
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
      try { child?.kill('SIGKILL'); } catch { /* already exited */ }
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
        try { child.kill('SIGKILL'); } catch { /* already exited */ }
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
