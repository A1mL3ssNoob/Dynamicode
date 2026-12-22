import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { resolveSafeRepoPath } from '../path-utils.js';

export interface ShellSpec {
  executable: string;
  execArgs: (command: string) => string[];
  interactiveArgs: string[];
  kind: 'powershell' | 'cmd' | 'zsh' | 'bash' | 'sh';
}

export interface ExecOutputChunk {
  stream: 'stdout' | 'stderr';
  data: string;
}

export interface ExecRunOptions {
  command: string;
  args?: string[];
  cwd?: string;
  repoRoot?: string;
  env?: Record<string, string>;
  shell?: boolean | string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  onData?: (chunk: ExecOutputChunk) => void;
}

export interface ExecRunResult {
  ok: boolean;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  aborted: boolean;
  truncated: boolean;
  error?: string;
}

export interface TerminalOpenOptions {
  ptyId?: string;
  cwd?: string;
  repoRoot?: string;
  shell?: string;
  cols?: number;
  rows?: number;
  env?: Record<string, string>;
}

export interface TerminalSessionInfo {
  ptyId: string;
  shell: string;
  cwd: string;
  cols: number;
  rows: number;
  pid?: number;
  startedAt: string;
}

export interface TerminalManagerCallbacks {
  onData?: (ptyId: string, data: string) => void;
  onExit?: (ptyId: string, exitCode: number) => void;
}

interface InternalTerminalSession {
  info: TerminalSessionInfo;
  child: ChildProcess;
  closed: boolean;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

/**
 * Resolve the appropriate OS-native shell for Windows, macOS, or Linux.
 */
export function resolveDefaultShell(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  preferred?: string,
): ShellSpec {
  const prefLower = preferred?.trim().toLowerCase();

  if (platform === 'win32') {
    if (prefLower === 'cmd' || prefLower === 'cmd.exe') {
      const comspec = env.ComSpec || 'cmd.exe';
      return {
        executable: comspec,
        execArgs: (cmd) => ['/d', '/s', '/c', cmd],
        interactiveArgs: ['/Q'],
        kind: 'cmd',
      };
    }

    const psExe =
      prefLower === 'pwsh' || prefLower === 'pwsh.exe'
        ? 'pwsh.exe'
        : preferred && preferred.trim() !== '' && prefLower !== 'powershell'
          ? preferred.trim()
          : 'powershell.exe';

    return {
      executable: psExe,
      execArgs: (cmd) => [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-InputFormat',
        'Text',
        '-OutputFormat',
        'Text',
        '-Command',
        cmd,
      ],
      interactiveArgs: [
        '-NoLogo',
        '-NoProfile',
        '-InputFormat',
        'Text',
        '-OutputFormat',
        'Text',
        '-Command',
        '-',
      ],
      kind: 'powershell',
    };
  }

  const candidate =
    preferred && preferred.trim() !== ''
      ? preferred.trim()
      : env.SHELL ||
        (platform === 'darwin'
          ? fs.existsSync('/bin/zsh')
            ? '/bin/zsh'
            : '/bin/bash'
          : fs.existsSync('/bin/bash')
            ? '/bin/bash'
            : '/bin/sh');

  const base = path.basename(candidate).toLowerCase();
  const kind: ShellSpec['kind'] =
    base.includes('zsh') ? 'zsh' : base.includes('bash') ? 'bash' : 'sh';

  return {
    executable: candidate,
    execArgs: (cmd) => ['-c', cmd],
    interactiveArgs: [],
    kind,
  };
}

/**
 * Truncate a UTF-8 string cleanly at code-point boundaries so multi-byte characters
 * (such as CJK or emoji) are never split into garbled replacement characters.
 */
function truncateUtf8Safe(text: string, maxBytes: number): { text: string; bytes: number; truncated: boolean } {
  if (maxBytes <= 0) {
    return { text: '', bytes: 0, truncated: text.length > 0 };
  }
  const fullBytes = Buffer.byteLength(text, 'utf8');
  if (fullBytes <= maxBytes) {
    return { text, bytes: fullBytes, truncated: false };
  }
  let usedBytes = 0;
  let out = '';
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (usedBytes + chBytes > maxBytes) {
      break;
    }
    out += ch;
    usedBytes += chBytes;
  }
  return { text: out, bytes: usedBytes, truncated: true };
}

/**
 * Terminate a child process (and its process tree on Windows / process group on POSIX) safely.
 */
export function terminateProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid || child.killed) {
    try {
      child.kill();
    } catch {
      // Ignore already exited
    }
    return;
  }

  if (process.platform === 'win32') {
    try {
      execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, (err) => {
        if (err && child.exitCode === null && !child.killed) {
          try {
            child.kill();
          } catch {
            // Ignore already exited
          }
        }
      });
    } catch {
      try {
        child.kill();
      } catch {
        // Ignore
      }
    }
    return;
  }

  // On POSIX, children are spawned with `detached: true` so `-pid` targets the entire process group
  const killPosixGroup = (sig: NodeJS.Signals): void => {
    try {
      process.kill(-pid, sig);
    } catch {
      try {
        child.kill(sig);
      } catch {
        // Ignore already exited
      }
    }
  };

  killPosixGroup('SIGTERM');

  const killTimer = setTimeout(() => {
    if (child.exitCode === null) {
      killPosixGroup('SIGKILL');
    }
  }, 1500);
  killTimer.unref();
}

function resolveExecutionCwd(cwd?: string, repoRoot?: string): string {
  if (repoRoot) {
    if (!cwd || cwd.trim() === '' || cwd.trim() === '.') {
      return path.resolve(repoRoot);
    }
    if (path.isAbsolute(cwd)) {
      const rootAbs = path.resolve(repoRoot);
      const targetAbs = path.resolve(cwd);
      const rel = path.relative(rootAbs, targetAbs);
      if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
        return targetAbs;
      }
      throw new Error(`Execution cwd "${cwd}" escapes repoRoot "${rootAbs}"`);
    }
    return resolveSafeRepoPath(repoRoot, cwd, { allowRoot: true });
  }
  return cwd ? path.resolve(cwd) : process.cwd();
}

/**
 * Execute a structured command or shell expression with cross-platform adaptation,
 * streaming stdout/stderr chunks, timeout protection, and AbortSignal cancellation.
 */
export function execRun(options: ExecRunOptions): Promise<ExecRunResult> {
  const startMs = Date.now();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

  let cwd: string;
  try {
    cwd = resolveExecutionCwd(options.cwd, options.repoRoot);
  } catch (err) {
    return Promise.resolve({
      ok: false,
      exitCode: null,
      signal: null,
      stdout: '',
      stderr: '',
      durationMs: Date.now() - startMs,
      timedOut: false,
      aborted: false,
      truncated: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  if (options.signal?.aborted) {
    return Promise.resolve({
      ok: false,
      exitCode: null,
      signal: null,
      stdout: '',
      stderr: '',
      durationMs: Date.now() - startMs,
      timedOut: false,
      aborted: true,
      truncated: false,
      error: 'Command aborted before start',
    });
  }

  const useShell =
    options.shell === true ||
    typeof options.shell === 'string' ||
    options.args === undefined;

  let executable: string;
  let spawnArgs: string[];

  if (useShell) {
    const shellPref = typeof options.shell === 'string' ? options.shell : undefined;
    const spec = resolveDefaultShell(process.platform, process.env, shellPref);
    executable = spec.executable;
    const fullCmd =
      options.args && options.args.length > 0
        ? [options.command, ...options.args].join(' ')
        : options.command;
    spawnArgs = spec.execArgs(fullCmd);
  } else {
    const ext = path.extname(options.command).toLowerCase();
    if (process.platform === 'win32' && (ext === '.cmd' || ext === '.bat')) {
      executable = process.env.ComSpec || 'cmd.exe';
      spawnArgs = ['/d', '/s', '/c', options.command, ...(options.args ?? [])];
    } else {
      executable = options.command;
      spawnArgs = options.args ?? [];
    }
  }

  return new Promise<ExecRunResult>((resolve) => {
    let stdout = '';
    let stderr = '';
    let totalBytes = 0;
    let truncated = false;
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let forceSettleTimer: ReturnType<typeof setTimeout> | undefined;

    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');

    const child = spawn(executable, spawnArgs, {
      cwd,
      env: { ...process.env, ...options.env },
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const appendDecodedText = (stream: 'stdout' | 'stderr', text: string): void => {
      if (!text) return;
      options.onData?.({ stream, data: text });

      const remaining = maxOutputBytes - totalBytes;
      if (remaining <= 0) {
        truncated = true;
        return;
      }

      const safeSlice = truncateUtf8Safe(text, remaining);
      if (safeSlice.truncated) {
        truncated = true;
      }
      totalBytes += safeSlice.bytes;
      if (stream === 'stdout') {
        stdout += safeSlice.text;
      } else {
        stderr += safeSlice.text;
      }
    };

    const appendOutput = (stream: 'stdout' | 'stderr', chunkBuf: Buffer): void => {
      const decoder = stream === 'stdout' ? stdoutDecoder : stderrDecoder;
      appendDecodedText(stream, decoder.write(chunkBuf));
    };

    child.stdout?.on('data', (chunk: Buffer) => appendOutput('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => appendOutput('stderr', chunk));
    child.stdout?.on('end', () => appendDecodedText('stdout', stdoutDecoder.end()));
    child.stderr?.on('end', () => appendDecodedText('stderr', stderrDecoder.end()));

    const cleanup = (): void => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (forceSettleTimer) clearTimeout(forceSettleTimer);
      options.signal?.removeEventListener('abort', onAbort);
    };

    const finish = (result: ExecRunResult): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const settleWithExit = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
      appendDecodedText('stdout', stdoutDecoder.end());
      appendDecodedText('stderr', stderrDecoder.end());

      const ok = !timedOut && !aborted && exitCode === 0;
      const error = timedOut
        ? `Command timed out after ${timeoutMs}ms`
        : aborted
          ? 'Command aborted'
          : exitCode !== 0
            ? stderr.trim() || `Process exited with code ${exitCode ?? 'unknown'}`
            : undefined;

      finish({
        ok,
        exitCode,
        signal,
        stdout,
        stderr,
        durationMs: Date.now() - startMs,
        timedOut,
        aborted,
        truncated,
        error,
      });
    };

    const onAbort = (): void => {
      aborted = true;
      terminateProcessTree(child);
    };

    if (options.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    const timeoutTimer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            terminateProcessTree(child);
          }, timeoutMs)
        : undefined;
    timeoutTimer?.unref();

    child.on('error', (err) => {
      finish({
        ok: false,
        exitCode: null,
        signal: null,
        stdout,
        stderr,
        durationMs: Date.now() - startMs,
        timedOut,
        aborted,
        truncated,
        error: err.message,
      });
    });

    child.on('exit', (exitCode, signal) => {
      // On abort/timeout, prevent inherited grandchild stdout/stderr FDs from hanging `close` forever
      if ((aborted || timedOut) && !settled && !forceSettleTimer) {
        forceSettleTimer = setTimeout(() => {
          if (settled) return;
          try {
            child.stdout?.destroy();
            child.stderr?.destroy();
          } catch {
            // Ignore stream destroy errors
          }
          settleWithExit(exitCode, signal);
        }, 500);
        forceSettleTimer.unref();
      }
    });

    child.on('close', (exitCode, signal) => {
      settleWithExit(exitCode, signal);
    });
  });
}

/**
 * Cross-platform interactive shell session manager supporting Windows (PowerShell / cmd)
 * and macOS/Linux (zsh / bash / sh) with streaming output, input write, resize, and cleanup.
 */
export class TerminalSessionManager {
  private readonly sessions = new Map<string, InternalTerminalSession>();
  private readonly callbacks: TerminalManagerCallbacks;

  constructor(callbacks: TerminalManagerCallbacks = {}) {
    this.callbacks = callbacks;
  }

  open(options: TerminalOpenOptions = {}): TerminalSessionInfo {
    const ptyId = options.ptyId?.trim() || `pty-${crypto.randomBytes(4).toString('hex')}`;
    if (this.sessions.has(ptyId)) {
      throw new Error(`Terminal session already exists: ${ptyId}`);
    }

    const cwd = resolveExecutionCwd(options.cwd, options.repoRoot);
    const cols = Math.max(20, Math.floor(options.cols ?? 120));
    const rows = Math.max(5, Math.floor(options.rows ?? 32));
    const spec = resolveDefaultShell(process.platform, process.env, options.shell);

    const child = spawn(spec.executable, spec.interactiveArgs, {
      cwd,
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        COLUMNS: String(cols),
        LINES: String(rows),
        ...options.env,
      },
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    // Guard against unhandled EPIPE errors when writing to an already-exited shell
    child.stdin?.on('error', () => {});

    const info: TerminalSessionInfo = {
      ptyId,
      shell: spec.executable,
      cwd,
      cols,
      rows,
      pid: child.pid,
      startedAt: new Date().toISOString(),
    };

    const entry: InternalTerminalSession = {
      info,
      child,
      closed: false,
    };

    this.sessions.set(ptyId, entry);

    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');

    child.stdout?.on('data', (buf: Buffer) => {
      if (entry.closed) return;
      const text = stdoutDecoder.write(buf);
      if (text) this.callbacks.onData?.(ptyId, text);
    });
    child.stderr?.on('data', (buf: Buffer) => {
      if (entry.closed) return;
      const text = stderrDecoder.write(buf);
      if (text) this.callbacks.onData?.(ptyId, text);
    });

    const handleExit = (code: number | null): void => {
      if (entry.closed) return;
      const tailOut = stdoutDecoder.end();
      const tailErr = stderrDecoder.end();
      if (tailOut) this.callbacks.onData?.(ptyId, tailOut);
      if (tailErr) this.callbacks.onData?.(ptyId, tailErr);
      entry.closed = true;
      this.sessions.delete(ptyId);
      this.callbacks.onExit?.(ptyId, code ?? 0);
    };

    child.on('exit', (code) => handleExit(code));
    child.on('error', (err) => {
      this.callbacks.onData?.(ptyId, `\r\n[terminal error] ${err.message}\r\n`);
      handleExit(1);
    });

    return { ...info };
  }

  write(ptyId: string, data: string): boolean {
    const entry = this.sessions.get(ptyId);
    if (!entry || entry.closed || !entry.child.stdin || entry.child.stdin.destroyed) {
      return false;
    }
    entry.child.stdin.write(data);
    return true;
  }

  resize(ptyId: string, cols: number, rows: number): boolean {
    const entry = this.sessions.get(ptyId);
    if (!entry || entry.closed) {
      return false;
    }
    entry.info.cols = Math.max(20, Math.floor(cols));
    entry.info.rows = Math.max(5, Math.floor(rows));
    return true;
  }

  close(ptyId: string): boolean {
    const entry = this.sessions.get(ptyId);
    if (!entry) return false;
    entry.closed = true;
    this.sessions.delete(ptyId);
    try {
      entry.child.stdin?.end();
      entry.child.stdout?.destroy();
      entry.child.stderr?.destroy();
    } catch {
      // Ignore
    }
    terminateProcessTree(entry.child);
    return true;
  }

  closeAll(): void {
    for (const ptyId of Array.from(this.sessions.keys())) {
      this.close(ptyId);
    }
  }

  get(ptyId: string): TerminalSessionInfo | undefined {
    const entry = this.sessions.get(ptyId);
    return entry ? { ...entry.info } : undefined;
  }

  list(): TerminalSessionInfo[] {
    return Array.from(this.sessions.values()).map((entry) => ({ ...entry.info }));
  }
}
