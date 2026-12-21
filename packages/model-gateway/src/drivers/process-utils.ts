import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import type {
  CliProviderKind,
  CliTurnRequest,
  CliTurnResult,
  ModelPrice,
} from '@dynamic/protocol';
import { calculateUsageCost, formatHandoffPacketPrompt } from '../handoff.js';

export interface SpawnCliOptions {
  cwd: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Hard wall-clock ceiling when inactivity/idle timeout mode is active (default: max(timeoutMs * 4, 900_000)) */
  maxWallMs?: number;
  /** Override whether timeoutMs acts as an inactivity/idle timeout (default: timeoutMs >= 30_000) */
  idleTimeoutMode?: boolean;
  platform?: NodeJS.Platform;
}

export interface SpawnedCliHandle {
  child: ChildProcess;
  dispose: () => void;
  wasAborted: () => boolean;
  wasTimedOut: () => boolean;
}

const DEFAULT_MODEL_ALIASES: Record<CliProviderKind, Record<string, string>> = {
  claude: {
    opus: 'opus',
    sonnet: 'sonnet',
    haiku: 'haiku',
  },
  codex: {},
  antigravity: {},
  acp: {},
};

export function mapModelAliasToCliModel(provider: CliProviderKind, model: string): string {
  const trimmed = model.trim();
  if (!trimmed) return trimmed;

  const aliases = DEFAULT_MODEL_ALIASES[provider];
  if (trimmed in aliases) {
    return aliases[trimmed];
  }

  // Strip vendor namespace prefix (e.g. "anthropic/claude-opus-5.5:thinking" -> "claude-opus-5.5:thinking")
  const slashIdx = trimmed.indexOf('/');
  const withoutVendor = slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;

  // Strip any OpenRouter ":variant" suffix (e.g. ":thinking", ":beta", ":free", ":batch")
  const colonIdx = withoutVendor.indexOf(':');
  const bare = (colonIdx >= 0 ? withoutVendor.slice(0, colonIdx) : withoutVendor).trim();

  if (provider === 'claude') {
    if (bare in aliases) return aliases[bare];
    // Official Claude CLI requires hyphenated version numbers (e.g. "claude-haiku-5-5", "claude-3-7-sonnet")
    return bare.replace(/(?<=\d)\.(?=\d)/g, '-');
  }

  if (provider === 'codex' || provider === 'antigravity') {
    return bare;
  }

  // ACP accepts full IDs; still strip trailing ":variant" if present
  const fullColonIdx = trimmed.indexOf(':');
  return fullColonIdx >= 0 ? trimmed.slice(0, fullColonIdx).trim() : trimmed;
}

export function composePromptWithContext(
  req: CliTurnRequest,
  options: { includeSystemPrompt?: boolean } = {},
): string {
  const sections: string[] = [];
  if (options.includeSystemPrompt && req.systemPrompt?.trim()) {
    sections.push(req.systemPrompt.trim());
  }
  if (req.handoffPacket) {
    sections.push(formatHandoffPacketPrompt(req.handoffPacket));
  }
  sections.push(req.prompt);
  return sections.join('\n\n');
}

function quoteCmdArg(arg: string): string {
  if (/^[A-Za-z0-9_./:@=-]+$/.test(arg)) {
    return arg;
  }
  return `"${arg.replace(/"/g, '""')}"`;
}

export function terminateChildProcess(
  child: ChildProcess,
  platform: NodeJS.Platform = process.platform,
): void {
  if (child.killed || child.exitCode !== null) return;
  try {
    if (platform === 'win32' && child.pid) {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('error', () => {
        try {
          child.kill();
        } catch {
          // ignore
        }
      });
    } else {
      child.kill('SIGTERM');
      const timer = setTimeout(() => {
        if (child.exitCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }, 2000);
      timer.unref();
    }
  } catch {
    // ignore termination errors
  }
}

/**
 * Cross-platform child_process.spawn wrapper that safely handles Windows `.cmd`/`.bat` shims
 * (avoiding Node 24 EINVAL on direct `.cmd` spawn) without shell injection on `.exe`/POSIX binaries.
 */
export function spawnCliProcess(
  binaryPath: string,
  args: string[],
  options: SpawnCliOptions,
): SpawnedCliHandle {
  const platform = options.platform ?? process.platform;
  const ext = path.extname(binaryPath).toLowerCase();
  const mergedEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ...(options.env ?? {}),
  };

  let child: ChildProcess;
  if (platform === 'win32' && (ext === '.cmd' || ext === '.bat')) {
    const comspec = mergedEnv.ComSpec ?? 'cmd.exe';
    const cmdLine = [quoteCmdArg(binaryPath), ...args.map(quoteCmdArg)].join(' ');
    child = spawn(comspec, ['/d', '/s', '/c', cmdLine], {
      cwd: options.cwd,
      env: mergedEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
  } else {
    child = spawn(binaryPath, args, {
      cwd: options.cwd,
      env: mergedEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
  }

  let aborted = false;
  let timedOut = false;
  let idleHandle: NodeJS.Timeout | undefined;
  let wallHandle: NodeJS.Timeout | undefined;
  let onActivity: (() => void) | undefined;

  const triggerTimeout = (): void => {
    timedOut = true;
    terminateChildProcess(child, platform);
  };

  const onAbort = (): void => {
    aborted = true;
    terminateChildProcess(child, platform);
  };

  if (options.signal) {
    if (options.signal.aborted) {
      onAbort();
    } else {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }
  }

  if (options.timeoutMs && options.timeoutMs > 0) {
    const useIdleMode = options.idleTimeoutMode ?? options.timeoutMs >= 30_000;
    if (useIdleMode) {
      const idleMs = options.timeoutMs;
      const maxWallMs = options.maxWallMs ?? Math.max(idleMs * 4, 900_000);

      const resetIdleTimer = (): void => {
        if (idleHandle) clearTimeout(idleHandle);
        idleHandle = setTimeout(triggerTimeout, idleMs);
        idleHandle.unref();
      };

      onActivity = resetIdleTimer;
      resetIdleTimer();
      child.stdout?.on('data', resetIdleTimer);
      child.stderr?.on('data', resetIdleTimer);

      wallHandle = setTimeout(triggerTimeout, maxWallMs);
      wallHandle.unref();
    } else {
      wallHandle = setTimeout(triggerTimeout, options.timeoutMs);
      wallHandle.unref();
    }
  }

  const dispose = (): void => {
    if (idleHandle) {
      clearTimeout(idleHandle);
      idleHandle = undefined;
    }
    if (wallHandle) {
      clearTimeout(wallHandle);
      wallHandle = undefined;
    }
    if (onActivity) {
      child.stdout?.off('data', onActivity);
      child.stderr?.off('data', onActivity);
      onActivity = undefined;
    }
    if (options.signal) {
      options.signal.removeEventListener('abort', onAbort);
    }
  };

  return {
    child,
    dispose,
    wasAborted: () => aborted,
    wasTimedOut: () => timedOut,
  };
}

/**
 * Incremental NDJSON / line splitter resilient to arbitrary chunk boundaries and CRLF.
 */
export function createLineSplitter(onLine: (line: string) => void): {
  push: (chunk: Buffer | string) => void;
  flush: () => void;
} {
  let buffer = '';
  return {
    push(chunk: Buffer | string) {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      let idx = buffer.indexOf('\n');
      while (idx !== -1) {
        const line = buffer.slice(0, idx).replace(/\r$/, '');
        buffer = buffer.slice(idx + 1);
        onLine(line);
        idx = buffer.indexOf('\n');
      }
    },
    flush() {
      const rem = buffer.replace(/\r$/, '');
      buffer = '';
      if (rem.length > 0) {
        onLine(rem);
      }
    },
  };
}

export function summarizeToolArgs(input: unknown): string {
  if (typeof input === 'string') return input.slice(0, 180);
  if (!input || typeof input !== 'object') return '';
  const obj = input as Record<string, unknown>;
  for (const key of ['file_path', 'path', 'command', 'pattern', 'query', 'url', 'description']) {
    if (typeof obj[key] === 'string' && obj[key].trim().length > 0) {
      return (obj[key] as string).slice(0, 180);
    }
  }
  try {
    return JSON.stringify(obj).slice(0, 180);
  } catch {
    return '';
  }
}

export function buildUsageSummary(params: {
  startMs: number;
  firstTokenMs?: number;
  endMs: number;
  input: number;
  cache: number;
  output: number;
  explicitCostUsd?: number;
  price?: ModelPrice;
}): NonNullable<CliTurnResult['usage']> {
  const dur = Math.max(0.001, (params.endMs - params.startMs) / 1000);
  const ttft = params.firstTokenMs
    ? Math.max(0, (params.firstTokenMs - params.startMs) / 1000)
    : dur;
  const genDur = Math.max(0.001, dur - ttft);
  const tps = params.output > 0 ? params.output / genDur : 0;
  const cost =
    typeof params.explicitCostUsd === 'number' && Number.isFinite(params.explicitCostUsd)
      ? params.explicitCostUsd
      : calculateUsageCost(params.input, params.cache, params.output, params.price);

  return {
    input: Math.max(0, Math.round(params.input)),
    cache: Math.max(0, Math.round(params.cache)),
    output: Math.max(0, Math.round(params.output)),
    ttft: Number(ttft.toFixed(3)),
    tps: Number(tps.toFixed(2)),
    dur: Number(dur.toFixed(3)),
    cost: Number(cost.toFixed(6)),
  };
}
