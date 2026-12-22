import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CliProviderKind,
  CliTurnAttachment,
  CliTurnRequest,
  CliTurnResult,
  ModelPrice,
} from '@dynamic/protocol';
import { calculateUsageCost, formatHandoffPacketPrompt } from '../handoff.js';
import { extractToolArg } from './tool-normalizer.js';

export class AbortBeforeSpawnError extends Error {
  constructor(message = '任务已取消') {
    super(message);
    this.name = 'AbortBeforeSpawnError';
  }
}

export interface SpawnCliOptions {
  cwd: string;
  env?: Record<string, string | undefined>;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Hard wall-clock ceiling when inactivity/idle timeout mode is active (default: max(timeoutMs * 4, 900_000)) */
  maxWallMs?: number;
  /** Override whether timeoutMs acts as an inactivity/idle timeout (default: timeoutMs >= 30_000) */
  idleTimeoutMode?: boolean;
  /** Called BEFORE terminating the child process on abort (e.g. send `session/cancel` or `turn/interrupt`) */
  onBeforeTerminate?: () => void;
  /** Grace period in ms after `onBeforeTerminate` before force-killing child (default: 0) */
  gracefulAbortMs?: number;
  platform?: NodeJS.Platform;
}

export interface SpawnedCliHandle {
  child: ChildProcess;
  dispose: () => void;
  wasAborted: () => boolean;
  wasTimedOut: () => boolean;
  setOnBeforeTerminate: (fn?: () => void) => void;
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

export const MAX_IMAGE_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MiB

const SUPPORTED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/bmp',
  'image/gif',
]);

function normalizeImageMime(raw?: string): string | undefined {
  if (!raw) return undefined;
  const lowered = raw.trim().toLowerCase().split(';')[0]?.trim() ?? '';
  if (lowered === 'image/jpg') return 'image/jpeg';
  return SUPPORTED_IMAGE_MIMES.has(lowered) ? lowered : undefined;
}

export function sniffImageMime(buf: Buffer): string | undefined {
  if (buf.length >= 8) {
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    ) {
      return 'image/png';
    }
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 4 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38
  ) {
    return 'image/gif';
  }
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) {
    return 'image/bmp';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return undefined;
}

/**
 * Resolve an image attachment to raw base64 + validated MIME type (`image/png|jpeg|webp|bmp|gif`),
 * reading from `att.dataBase64` if present or `att.path` via `fs.promises.readFile` (up to 10 MiB).
 * Returns `undefined` safely for non-images, oversized files, or unreadable paths.
 */
export async function resolveAttachmentImageBase64(
  att: CliTurnAttachment,
): Promise<{ data: string; mimeType: string } | undefined> {
  const declaredMime = normalizeImageMime(att.mimeType);
  if (att.kind !== 'image' && !declaredMime) {
    return undefined;
  }

  if (typeof att.dataBase64 === 'string' && att.dataBase64.trim().length > 0) {
    let raw = att.dataBase64.trim();
    let dataUriMime: string | undefined;
    const dataUriMatch = raw.match(/^data:([^;]+);base64,(.+)$/is);
    if (dataUriMatch) {
      dataUriMime = normalizeImageMime(dataUriMatch[1]);
      raw = dataUriMatch[2].trim();
    }
    const buf = Buffer.from(raw, 'base64');
    if (buf.length === 0 || buf.length > MAX_IMAGE_ATTACHMENT_BYTES) {
      return undefined;
    }
    const mimeType = sniffImageMime(buf) ?? dataUriMime ?? declaredMime;
    if (!mimeType) return undefined;
    return { data: raw, mimeType };
  }

  if (att.path && att.path.trim().length > 0) {
    try {
      const stat = await fs.promises.stat(att.path);
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_IMAGE_ATTACHMENT_BYTES) {
        return undefined;
      }
      const buf = await fs.promises.readFile(att.path);
      if (buf.length === 0 || buf.length > MAX_IMAGE_ATTACHMENT_BYTES) {
        return undefined;
      }
      const mimeType = sniffImageMime(buf) ?? declaredMime;
      if (!mimeType) return undefined;
      return { data: buf.toString('base64'), mimeType };
    } catch {
      return undefined;
    }
  }

  return undefined;
}

/**
 * Format concise fallback attachment reference lines for non-image files or text-only CLI fallbacks.
 */
export function formatAttachmentFallbackNotes(
  attachments?: CliTurnAttachment[],
  options: { includeImages?: boolean } = {},
): string {
  if (!attachments || attachments.length === 0) return '';
  const includeImages = options.includeImages === true;
  const lines: string[] = [];

  for (const att of attachments) {
    const isImage = att.kind === 'image' || Boolean(normalizeImageMime(att.mimeType));
    if (isImage && !includeImages) continue;
    const loc = att.path?.trim() || att.url?.trim() || att.name;
    const label = isImage ? 'Attached image' : 'Attached file';
    lines.push(`[${label}: "${att.name}" (${loc})]`);
  }

  return lines.join('\n');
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

/**
 * What an npm-installed CLI's `.cmd` wrapper really starts. Going through cmd.exe would cut every
 * argument at its first line break, and a system prompt has many.
 */
export function readNpmShim(cmdPath: string): { file: string; args: string[] } | undefined {
  let script: string;
  try {
    script = fs.readFileSync(cmdPath, 'utf8');
  } catch {
    return undefined;
  }
  const target = /"%(?:~dp0|dp0%)\\([^"]+\.(?:[cm]?js|exe))"\s+%\*/i.exec(script)?.[1];
  if (!target) return undefined;
  const dir = path.dirname(cmdPath);
  const file = path.join(dir, target);
  if (!fs.existsSync(file)) return undefined;
  if (/\.exe$/i.test(file)) return { file, args: [] };
  const ownNode = path.join(dir, 'node.exe');
  return { file: fs.existsSync(ownNode) ? ownNode : 'node', args: [file] };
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
 * Cross-platform child_process.spawn wrapper that:
 * - Short-circuits BEFORE spawning if `signal?.aborted === true`
 * - Safely handles Windows `.cmd`/`.bat` shims without shell injection
 * - Supports `onBeforeTerminate` + `gracefulAbortMs` so `session/cancel` / `turn/interrupt` flushes before kill
 * - Uses inactivity/idle timeout when `timeoutMs >= 30_000` (reset on stdout/stderr data) + hard ceiling
 */
export function spawnCliProcess(
  binaryPath: string,
  args: string[],
  options: SpawnCliOptions,
): SpawnedCliHandle {
  if (options.signal?.aborted) {
    throw new AbortBeforeSpawnError();
  }

  const platform = options.platform ?? process.platform;
  const ext = path.extname(binaryPath).toLowerCase();
  const mergedEnv: NodeJS.ProcessEnv = { ...process.env };
  if (options.env) {
    for (const [k, v] of Object.entries(options.env)) {
      if (v === undefined) {
        delete mergedEnv[k];
      } else {
        mergedEnv[k] = v;
      }
    }
  }

  let child: ChildProcess;
  const viaCmd = platform === 'win32' && (ext === '.cmd' || ext === '.bat');
  const shim = viaCmd ? readNpmShim(binaryPath) : undefined;
  if (viaCmd && !shim) {
    const comspec = mergedEnv.ComSpec ?? 'cmd.exe';
    // cmd.exe drops the first and last quote of what follows /s /c
    const cmdLine = `"${[quoteCmdArg(binaryPath), ...args.map(quoteCmdArg)].join(' ')}"`;
    child = spawn(comspec, ['/d', '/s', '/c', cmdLine], {
      cwd: options.cwd,
      env: mergedEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
  } else {
    child = spawn(shim?.file ?? binaryPath, [...(shim?.args ?? []), ...args], {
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
  let gracefulKillHandle: NodeJS.Timeout | undefined;
  let onActivity: (() => void) | undefined;
  let beforeTerminate = options.onBeforeTerminate;
  const gracefulAbortMs = Math.max(0, options.gracefulAbortMs ?? 0);

  const triggerTimeout = (): void => {
    timedOut = true;
    terminateChildProcess(child, platform);
  };

  const onAbort = (): void => {
    aborted = true;
    try {
      beforeTerminate?.();
    } catch {
      // ignore pre-terminate hook errors
    }
    if (gracefulAbortMs > 0) {
      gracefulKillHandle = setTimeout(() => {
        terminateChildProcess(child, platform);
      }, gracefulAbortMs);
      gracefulKillHandle.unref();
    } else {
      terminateChildProcess(child, platform);
    }
  };

  if (options.signal) {
    options.signal.addEventListener('abort', onAbort, { once: true });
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
    if (gracefulKillHandle) {
      clearTimeout(gracefulKillHandle);
      gracefulKillHandle = undefined;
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
    setOnBeforeTerminate: (fn?: () => void) => {
      beforeTerminate = fn;
    },
  };
}

/**
 * Stateful thinking-delta whitespace filter:
 * Drops leading whitespace BEFORE the first non-whitespace thinking token of a turn,
 * then preserves ALL subsequent single-space (`" "`) and newline (`"\n"`) streamed tokens intact!
 */
export function createThinkingDeltaFilter(): {
  accept: (text: string) => string | undefined;
  reset: () => void;
} {
  let seenNonWhitespace = false;
  return {
    accept(text: string): string | undefined {
      if (!text) return undefined;
      if (!seenNonWhitespace) {
        if (text.trim().length === 0) return undefined;
        seenNonWhitespace = true;
        return text;
      }
      return text;
    },
    reset(): void {
      seenNonWhitespace = false;
    },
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
  return extractToolArg(input);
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
