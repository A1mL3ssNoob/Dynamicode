import type {
  CliProviderAdapter,
  CliProviderCapabilities,
  CliSteerInput,
  CliStreamChunk,
  CliTurnAttachment,
  CliTurnRequest,
  CliTurnResult,
  ModelPrice,
} from '@dynamic/protocol';
import { detectCli, invalidateCliCache } from '../cli-detector.js';
import {
  AbortBeforeSpawnError,
  buildUsageSummary,
  composePromptWithContext,
  createLineSplitter,
  createThinkingDeltaFilter,
  formatAttachmentFallbackNotes,
  mapModelAliasToCliModel,
  resolveAttachmentImageBase64,
  spawnCliProcess,
  terminateChildProcess,
  type SpawnedCliHandle,
} from './process-utils.js';
import { WarmSessionPool, type PoolableRuntime } from './session-pool.js';
import { normalizeToolActivity } from './tool-normalizer.js';

export interface ClaudeCliDriverOptions {
  binaryName?: string;
  /** Force one-shot `-p` mode (disables persistent stdin stream-json pool) */
  oneShot?: boolean;
  /** Explicitly enable persistent stdin stream-json pool (defaults to true for real `claude` CLI) */
  enablePool?: boolean;
  /** Idle eviction TTL in ms for warm Claude processes (default: 10 minutes) */
  idleTtlMs?: number;
  prices?: Record<string, ModelPrice>;
}

export interface ParsedClaudeEvent {
  chunks: CliStreamChunk[];
  providerSessionId?: string;
  assistantText?: string;
  usage?: {
    input: number;
    cache: number;
    output: number;
    costUsd?: number;
  };
  errorMessage?: string;
  isResult?: boolean;
}

const CLAUDE_POOL_IDLE_TTL_MS = 10 * 60_000;

const CLAUDE_SPEED_ENV: Record<string, string | undefined> = {
  FORCE_CODE_TERMINAL: undefined,
  CLAUDE_CODE_AUTO_CONNECT_IDE: '0',
  CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: '1',
};

function isEnoentError(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === 'ENOENT',
  );
}

/**
 * Pure parser for official Claude Code `--output-format stream-json --verbose` NDJSON events.
 */
export function parseClaudeStreamEvent(
  raw: unknown,
  thinkingFilter?: ReturnType<typeof createThinkingDeltaFilter>,
): ParsedClaudeEvent {
  const result: ParsedClaudeEvent = { chunks: [] };
  if (!raw || typeof raw !== 'object') return result;

  const event = raw as Record<string, unknown>;
  const type = typeof event.type === 'string' ? event.type : '';

  if (typeof event.session_id === 'string' && event.session_id.length > 0) {
    result.providerSessionId = event.session_id;
  }

  if (type === 'stream_event' && event.event && typeof event.event === 'object') {
    const inner = event.event as Record<string, unknown>;
    if (inner.type === 'content_block_delta' && inner.delta && typeof inner.delta === 'object') {
      const delta = inner.delta as Record<string, unknown>;
      if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) {
        result.chunks.push({ kind: 'text', text: delta.text, delta: true });
        result.assistantText = delta.text;
      } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
        const accepted = thinkingFilter
          ? thinkingFilter.accept(delta.thinking)
          : delta.thinking.trim().length > 0
            ? delta.thinking
            : undefined;
        if (accepted !== undefined) {
          result.chunks.push({ kind: 'thinking', text: accepted });
        }
      }
    }
    return result;
  }

  if (type === 'assistant' && event.message && typeof event.message === 'object') {
    const msg = event.message as Record<string, unknown>;
    const content = Array.isArray(msg.content) ? msg.content : [];
    const textParts: string[] = [];

    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      const b = block as Record<string, unknown>;
      if (b.type === 'redacted_thinking') {
        result.chunks.push({ kind: 'thinking', text: '', redacted: true });
      } else if (b.type === 'thinking' && typeof b.thinking === 'string') {
        if (b.thinking.trim().length > 0) {
          result.chunks.push({ kind: 'thinking', text: b.thinking });
        }
      } else if (b.type === 'text' && typeof b.text === 'string' && b.text.length > 0) {
        result.chunks.push({ kind: 'text', text: b.text, delta: false });
        textParts.push(b.text);
      } else if (b.type === 'tool_use') {
        const callId = typeof b.id === 'string' && b.id ? b.id : `tool-${Date.now()}`;
        const rawName = typeof b.name === 'string' && b.name ? b.name : 'Tool';
        const normalized = normalizeToolActivity({ rawName, input: b.input });
        result.chunks.push({
          kind: 'tool_start',
          callId,
          verb: normalized.verb,
          arg: normalized.arg,
        });
      }
    }

    if (textParts.length > 0) {
      result.assistantText = textParts.join('');
    }
    return result;
  }

  if (type === 'user' && event.message && typeof event.message === 'object') {
    const msg = event.message as Record<string, unknown>;
    const content = Array.isArray(msg.content) ? msg.content : [];
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      const b = block as Record<string, unknown>;
      if (b.type === 'tool_result') {
        const callId =
          typeof b.tool_use_id === 'string' && b.tool_use_id ? b.tool_use_id : 'tool';
        const out =
          typeof b.content === 'string'
            ? b.content
            : Array.isArray(b.content)
              ? b.content
                  .map((p) =>
                    p && typeof p === 'object' && 'text' in p
                      ? String((p as { text?: unknown }).text ?? '')
                      : '',
                  )
                  .join('\n')
              : '';
        result.chunks.push({
          kind: 'tool_end',
          callId,
          out: out.slice(0, 4000),
          ok: b.is_error !== true,
        });
      }
    }
    return result;
  }

  if (type === 'result') {
    result.isResult = true;
    const usageObj =
      event.usage && typeof event.usage === 'object'
        ? (event.usage as Record<string, unknown>)
        : undefined;
    const inputRaw = Number(usageObj?.input_tokens ?? 0);
    const cacheRead = Number(usageObj?.cache_read_input_tokens ?? 0);
    const cacheCreate = Number(usageObj?.cache_creation_input_tokens ?? 0);
    const output = Number(usageObj?.output_tokens ?? 0);
    const totalInput = inputRaw + cacheRead + cacheCreate;
    const costUsd = typeof event.total_cost_usd === 'number' ? event.total_cost_usd : undefined;

    if (totalInput > 0 || output > 0 || costUsd !== undefined) {
      result.usage = {
        input: totalInput,
        cache: cacheRead,
        output,
        costUsd,
      };
    }

    if (event.is_error === true) {
      const errText =
        typeof event.result === 'string' && event.result
          ? event.result
          : 'Claude CLI returned an error result';
      result.errorMessage = errText;
      result.chunks.push({ kind: 'error', message: errText, code: 'CLAUDE_RESULT_ERROR' });
    } else if (typeof event.result === 'string' && event.result.length > 0) {
      result.assistantText = event.result;
    }
  }

  return result;
}

/**
 * Stateful stream normalizer for Claude Code `--output-format stream-json --verbose --include-partial-messages`.
 * Deduplicates summary `assistant` text/thinking blocks whenever incremental `stream_event` deltas
 * have already been emitted for the current assistant turn step, AND preserves single-space/newline
 * thinking tokens after the first non-whitespace thinking token!
 */
export function createClaudeStreamNormalizer(): {
  process: (raw: unknown) => ParsedClaudeEvent;
  reset: () => void;
} {
  let hasStreamedTextDeltas = false;
  let hasStreamedThinkingDeltas = false;
  const thinkingFilter = createThinkingDeltaFilter();

  const reset = (): void => {
    hasStreamedTextDeltas = false;
    hasStreamedThinkingDeltas = false;
    thinkingFilter.reset();
  };

  return {
    process(raw: unknown): ParsedClaudeEvent {
      const parsed = parseClaudeStreamEvent(raw, thinkingFilter);
      if (!raw || typeof raw !== 'object') return parsed;

      const event = raw as Record<string, unknown>;
      const type = typeof event.type === 'string' ? event.type : '';

      if (type === 'stream_event') {
        for (const chunk of parsed.chunks) {
          if (chunk.kind === 'text' && chunk.delta) {
            hasStreamedTextDeltas = true;
          } else if (chunk.kind === 'thinking' && !chunk.redacted) {
            hasStreamedThinkingDeltas = true;
          }
        }
        return parsed;
      }

      if (type === 'assistant') {
        const filteredChunks = parsed.chunks.filter((chunk) => {
          if (chunk.kind === 'text' && !chunk.delta && hasStreamedTextDeltas) {
            return false;
          }
          if (chunk.kind === 'thinking' && !chunk.redacted && hasStreamedThinkingDeltas) {
            return false;
          }
          return true;
        });
        hasStreamedTextDeltas = false;
        hasStreamedThinkingDeltas = false;
        thinkingFilter.reset();
        return {
          ...parsed,
          chunks: filteredChunks,
        };
      }

      if (type === 'user' || type === 'result') {
        reset();
      }

      return parsed;
    },
    reset,
  };
}

/** Tools that reach other sessions on this computer or outlive the turn; a task has no use for them. */
const CLAUDE_OUTSIDE_TOOLS = [
  'SendMessage',
  'ListAgents',
  'RemoteTrigger',
  'PushNotification',
  'CronCreate',
  'CronDelete',
  'CronList',
  'ScheduleWakeup',
  'EnterWorktree',
  'ExitWorktree',
];

function appendClaudeCommonFlags(args: string[], req: CliTurnRequest): void {
  args.push('--disallowedTools', CLAUDE_OUTSIDE_TOOLS.join(','));
  const mappedModel = mapModelAliasToCliModel('claude', req.model);
  if (mappedModel) {
    args.push('--model', mappedModel);
  }
  if (req.effort && req.effort !== 'none') {
    args.push('--effort', req.effort);
  }
  if (req.resumeSessionId) {
    args.push('--resume', req.resumeSessionId);
  }
  if (req.systemPrompt?.trim()) {
    args.push('--append-system-prompt', req.systemPrompt.trim());
  }

  switch (req.sandbox) {
    case 'read-only':
      args.push('--permission-mode', 'plan', '--allowedTools', 'WebSearch,WebFetch,Read,Glob,Grep');
      break;
    case 'workspace-write':
      args.push(
        '--permission-mode',
        'acceptEdits',
        '--allowedTools',
        'WebSearch,WebFetch,Read,Glob,Grep,Edit,Write,NotebookEdit,Bash,PowerShell',
      );
      break;
    case 'danger-full-access':
      args.push('--dangerously-skip-permissions');
      break;
    case 'none':
    default:
      break;
  }
}

export type ClaudeContentBlock =
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  | { type: 'text'; text: string };

/**
 * Build NDJSON user message payload for Claude Code `--input-format stream-json`.
 * Uses native multimodal `[...imageBlocks, { type: 'text', text }]` content array when images are present.
 */
export async function buildClaudeUserMessageFrame(
  promptText: string,
  attachments?: CliTurnAttachment[],
): Promise<{
  type: 'user';
  message: {
    role: 'user';
    content: string | ClaudeContentBlock[];
  };
}> {
  const imageBlocks: Array<{
    type: 'image';
    source: { type: 'base64'; media_type: string; data: string };
  }> = [];
  const fallbackAttachments: CliTurnAttachment[] = [];

  for (const att of attachments ?? []) {
    const resolved = await resolveAttachmentImageBase64(att);
    if (resolved) {
      imageBlocks.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: resolved.mimeType,
          data: resolved.data,
        },
      });
    } else {
      fallbackAttachments.push(att);
    }
  }

  const fallbackNotes = formatAttachmentFallbackNotes(fallbackAttachments, { includeImages: true });
  const trimmed = promptText.trim();
  const baseText =
    trimmed.length > 0
      ? trimmed
      : imageBlocks.length > 0 || fallbackNotes.length > 0
        ? '请查看附带的图片/文件。'
        : promptText;
  const finalText = fallbackNotes ? `${baseText}\n\n${fallbackNotes}` : baseText;

  if (imageBlocks.length > 0) {
    return {
      type: 'user',
      message: {
        role: 'user',
        content: [...imageBlocks, { type: 'text', text: finalText }],
      },
    };
  }

  return {
    type: 'user',
    message: {
      role: 'user',
      content: finalText,
    },
  };
}

export function buildClaudeCliArgs(req: CliTurnRequest): string[] {
  const basePrompt = composePromptWithContext(req, { includeSystemPrompt: false });
  const attNotes = formatAttachmentFallbackNotes(req.attachments, { includeImages: true });
  const prompt = attNotes
    ? `${basePrompt.trim() || '请查看附带的图片/文件。'}\n\n${attNotes}`
    : basePrompt;
  const args: string[] = [
    '-p',
    prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
  ];
  appendClaudeCommonFlags(args, req);
  return args;
}

export function buildClaudePersistentArgs(req: CliTurnRequest): string[] {
  const args: string[] = [
    '--print',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    // Echoes each user message once the model has read it, which is how a steered turn knows it is over
    '--replay-user-messages',
  ];
  appendClaudeCommonFlags(args, req);
  return args;
}

/** Text of a user message Claude Code echoes back when it reads it; undefined for anything else. */
export function readReplayedUserText(event: unknown): string | undefined {
  if (!event || typeof event !== 'object') return undefined;
  const e = event as { type?: unknown; isReplay?: unknown; message?: { content?: unknown } };
  if (e.type !== 'user' || e.isReplay !== true) return undefined;
  return userFrameText(e.message?.content);
}

function userFrameText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b: { type?: unknown; text?: unknown }) =>
      b?.type === 'text' && typeof b.text === 'string' ? b.text : '',
    )
    .join('');
}

interface ActiveClaudeTurn {
  onLine: (line: string) => void;
  onExit: (code: number | null, stderr: string) => void;
  onError: (err: Error) => void;
}

class WarmClaudeStreamRuntime implements PoolableRuntime {
  private readonly spawned: SpawnedCliHandle;
  private readonly stderrChunks: string[] = [];
  private alive = true;
  private disposed = false;
  private activeTurn?: ActiveClaudeTurn;
  readonly sessionId: string;
  private billedUsd = 0;
  providerSessionId?: string;

  constructor(
    sessionId: string,
    binaryPath: string,
    args: string[],
    cwd: string,
    env?: Record<string, string>,
  ) {
    this.sessionId = sessionId;
    this.spawned = spawnCliProcess(binaryPath, args, {
      cwd,
      env: { ...CLAUDE_SPEED_ENV, ...(env ?? {}) },
    });

    const splitter = createLineSplitter((line) => {
      this.activeTurn?.onLine(line);
    });
    this.spawned.child.stdout?.on('data', (buf: Buffer) => splitter.push(buf));
    this.spawned.child.stderr?.on('data', (buf: Buffer) => {
      this.stderrChunks.push(buf.toString('utf8'));
    });
    this.spawned.child.on('error', (err) => {
      this.alive = false;
      if (isEnoentError(err)) {
        invalidateCliCache('claude');
      }
      this.activeTurn?.onError(err);
    });
    this.spawned.child.on('close', (code) => {
      splitter.flush();
      this.alive = false;
      const stderrText = this.stderrChunks.join('').trim();
      this.activeTurn?.onExit(code, stderrText);
    });
  }

  isAlive(): boolean {
    return this.alive && !this.disposed && this.spawned.child.exitCode === null;
  }

  /**
   * The CLI reports what the whole process has cost so far. Returns this turn's share: what came on
   * top since the last report, added to what the turn already had.
   */
  costSince(totalUsd: number | undefined, soFar = 0): number | undefined {
    if (totalUsd === undefined) return soFar || undefined;
    const added = totalUsd >= this.billedUsd ? totalUsd - this.billedUsd : totalUsd;
    this.billedUsd = totalUsd;
    return soFar + added;
  }

  setActiveTurn(turn?: ActiveClaudeTurn): void {
    this.activeTurn = turn;
  }

  sendUserFrame(frameObj: Record<string, unknown>): void {
    const frame = JSON.stringify(frameObj);
    if (this.spawned.child.stdin && !this.spawned.child.stdin.destroyed) {
      this.spawned.child.stdin.write(`${frame}\n`, 'utf8');
    }
  }

  attachTurnTimeout(timeoutMs: number | undefined, onTimeout: () => void): () => void {
    if (!timeoutMs || timeoutMs <= 0) return () => {};
    const useIdleMode = timeoutMs >= 30_000;
    let idleHandle: NodeJS.Timeout | undefined;
    let wallHandle: NodeJS.Timeout | undefined;

    if (useIdleMode) {
      const maxWallMs = Math.max(timeoutMs * 4, 900_000);
      const resetIdle = (): void => {
        if (idleHandle) clearTimeout(idleHandle);
        idleHandle = setTimeout(onTimeout, timeoutMs);
        idleHandle.unref();
      };
      resetIdle();
      this.spawned.child.stdout?.on('data', resetIdle);
      this.spawned.child.stderr?.on('data', resetIdle);
      wallHandle = setTimeout(onTimeout, maxWallMs);
      wallHandle.unref();
      return () => {
        if (idleHandle) clearTimeout(idleHandle);
        if (wallHandle) clearTimeout(wallHandle);
        this.spawned.child.stdout?.off('data', resetIdle);
        this.spawned.child.stderr?.off('data', resetIdle);
      };
    }

    wallHandle = setTimeout(onTimeout, timeoutMs);
    wallHandle.unref();
    return () => {
      if (wallHandle) clearTimeout(wallHandle);
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.alive = false;
    this.activeTurn = undefined;
    this.spawned.dispose();
    try {
      this.spawned.child.stdin?.end();
    } catch {
      // ignore
    }
    terminateChildProcess(this.spawned.child);
  }
}

/**
 * Official Claude Code BYOS CLI adapter.
 * Primary mode: persistent bidirectional `--input-format stream-json --output-format stream-json`
 * warm pool (10-minute idle eviction) eliminating cold startup & Windows argv escaping limits.
 * Fallback mode: one-shot `claude -p <prompt> --output-format stream-json --verbose --include-partial-messages`.
 */
export class ClaudeCliDriver implements CliProviderAdapter {
  readonly provider = 'claude' as const;
  private readonly binaryName: string;
  private readonly enablePool: boolean;
  private readonly pool: WarmSessionPool<WarmClaudeStreamRuntime>;
  private readonly steerable = new Map<string, (input: CliSteerInput) => Promise<boolean>>();
  private prices?: Record<string, ModelPrice>;

  constructor(options: ClaudeCliDriverOptions = {}) {
    this.binaryName = options.binaryName ?? 'claude';
    this.enablePool =
      options.oneShot === true ? false : (options.enablePool ?? this.binaryName === 'claude');
    this.pool = new WarmSessionPool<WarmClaudeStreamRuntime>(
      options.idleTtlMs ?? CLAUDE_POOL_IDLE_TTL_MS,
    );
    this.prices = options.prices;
  }

  updatePrices(prices: Record<string, ModelPrice>): void {
    this.prices = prices;
  }

  dispose(): void {
    this.pool.disposeAll();
  }

  async steer(sessionId: string, input: CliSteerInput): Promise<boolean> {
    return (await this.steerable.get(sessionId)?.(input)) ?? false;
  }

  async probe(): Promise<CliProviderCapabilities> {
    const detected = await detectCli(this.binaryName);
    return {
      provider: this.provider,
      installed: detected.installed,
      version: detected.version,
      binaryPath: detected.binaryPath,
      supportsStreaming: true,
      supportsResume: true,
      supportsAcp: false,
      defaultSandbox: 'workspace-write',
    };
  }

  async runTurn(
    req: CliTurnRequest,
    onChunk: (chunk: CliStreamChunk) => void,
    signal?: AbortSignal,
  ): Promise<CliTurnResult> {
    if (signal?.aborted) {
      const msg = '任务已取消';
      onChunk({ kind: 'error', message: msg, code: 'ABORTED' });
      onChunk({ kind: 'done', exitCode: 130 });
      return { ok: false, text: '', exitCode: 130, error: msg };
    }

    const caps = await this.probe();
    if (!caps.installed || !caps.binaryPath) {
      const error = `CLI ${this.binaryName} 未安装或未登录`;
      onChunk({ kind: 'error', message: error, code: 'CLI_UNAVAILABLE' });
      return { ok: false, text: '', error };
    }

    if (this.enablePool) {
      const persistentOutcome = await this.runViaPersistentPool(
        caps.binaryPath,
        req,
        onChunk,
        signal,
      );
      if (persistentOutcome.kind === 'result') {
        return persistentOutcome.result;
      }
      if (signal?.aborted) {
        const msg = '任务已取消';
        onChunk({ kind: 'error', message: msg, code: 'ABORTED' });
        onChunk({ kind: 'done', exitCode: 130 });
        return { ok: false, text: '', exitCode: 130, error: msg };
      }
    }

    return this.runOneShot(caps.binaryPath, req, onChunk, signal);
  }

  private async runViaPersistentPool(
    binaryPath: string,
    req: CliTurnRequest,
    onChunk: (chunk: CliStreamChunk) => void,
    signal?: AbortSignal,
  ): Promise<{ kind: 'result'; result: CliTurnResult } | { kind: 'fallback'; reason: string }> {
    const mappedModel = mapModelAliasToCliModel('claude', req.model);
    const poolKey = `${binaryPath}\0${req.sessionId}\0${req.cwd}\0${mappedModel}\0${req.effort ?? ''}\0${req.sandbox}`;

    let runtime = this.pool.get(poolKey);
    const isFresh = !runtime;
    if (!runtime) {
      // Evict any stale warm process for the same sessionId if model/effort/sandbox/cwd changed
      this.pool.evictMatching((k, rt) => k !== poolKey && rt.sessionId === req.sessionId);
      const args = buildClaudePersistentArgs(req);
      runtime = new WarmClaudeStreamRuntime(req.sessionId, binaryPath, args, req.cwd, req.env);
      this.pool.set(poolKey, runtime);
    } else {
      this.pool.touch(poolKey);
    }

    const startMs = Date.now();
    let firstTokenMs: number | undefined;
    let streamedText = '';
    let finalResultText: string | undefined;
    let errorMessage: string | undefined;
    let usageRaw: ParsedClaudeEvent['usage'];
    let emittedAnyChunk = false;
    const normalizer = createClaudeStreamNormalizer();
    // Messages written to the process that the model has not read yet. Older CLIs echo nothing,
    // so nothing is waited for until the first echo proves this one does.
    const unread: string[] = [];
    let echoes = false;

    return new Promise((resolve) => {
      let finished = false;
      const finish = (
        outcome: { kind: 'result'; result: CliTurnResult } | { kind: 'fallback'; reason: string },
      ): void => {
        if (finished) return;
        finished = true;
        clearTurnTimeout();
        if (signal) signal.removeEventListener('abort', onAbort);
        if (this.steerable.get(req.sessionId) === steer) this.steerable.delete(req.sessionId);
        runtime!.setActiveTurn(undefined);
        resolve(outcome);
      };

      const onAbort = (): void => {
        this.pool.evict(poolKey);
        const msg = '任务已取消';
        onChunk({ kind: 'error', message: msg, code: 'ABORTED' });
        onChunk({ kind: 'done', providerSessionId: runtime!.providerSessionId, exitCode: 130 });
        finish({
          kind: 'result',
          result: {
            ok: false,
            text: streamedText,
            providerSessionId: runtime!.providerSessionId,
            exitCode: 130,
            error: msg,
          },
        });
      };

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      const send = (frame: Awaited<ReturnType<typeof buildClaudeUserMessageFrame>>): void => {
        unread.push(userFrameText(frame.message.content));
        runtime!.sendUserFrame(frame);
      };
      const steer = async (input: CliSteerInput): Promise<boolean> => {
        const frame = await buildClaudeUserMessageFrame(input.prompt, input.attachments);
        // The process may still be starting; only one that echoes can be trusted not to lose this
        for (let i = 0; i < 200 && !echoes && !finished; i++) {
          await new Promise((r) => setTimeout(r, 100));
        }
        if (finished || !echoes || !runtime!.isAlive()) return false;
        send(frame);
        return true;
      };
      this.steerable.set(req.sessionId, steer);

      const clearTurnTimeout = runtime!.attachTurnTimeout(req.timeoutMs, () => {
        this.pool.evict(poolKey);
        const msg = `claude CLI 执行超时 (${req.timeoutMs}ms)`;
        onChunk({ kind: 'error', message: msg, code: 'TIMEOUT' });
        onChunk({ kind: 'done', providerSessionId: runtime!.providerSessionId, exitCode: 1 });
        finish({
          kind: 'result',
          result: {
            ok: false,
            text: streamedText,
            providerSessionId: runtime!.providerSessionId,
            exitCode: 1,
            error: msg,
          },
        });
      });

      runtime!.setActiveTurn({
        onLine: (line) => {
          const trimmed = line.trim();
          if (!trimmed) return;
          try {
            const parsedJson: unknown = JSON.parse(trimmed);
            const echoed = readReplayedUserText(parsedJson);
            if (echoed !== undefined) {
              echoes = true;
              const at = unread.indexOf(echoed);
              if (at >= 0) unread.splice(at, 1);
              return;
            }
            const parsed = normalizer.process(parsedJson);
            if (parsed.providerSessionId) {
              runtime!.providerSessionId = parsed.providerSessionId;
            }
            if (parsed.usage) {
              usageRaw = {
                input: (usageRaw?.input ?? 0) + parsed.usage.input,
                cache: (usageRaw?.cache ?? 0) + parsed.usage.cache,
                output: (usageRaw?.output ?? 0) + parsed.usage.output,
                costUsd: runtime!.costSince(parsed.usage.costUsd, usageRaw?.costUsd),
              };
            }
            if (parsed.errorMessage) {
              errorMessage = parsed.errorMessage;
            }
            for (const chunk of parsed.chunks) {
              if (!firstTokenMs && (chunk.kind === 'text' || chunk.kind === 'thinking')) {
                firstTokenMs = Date.now();
              }
              if (chunk.kind === 'text') {
                streamedText = chunk.delta ? streamedText + chunk.text : chunk.text;
              }
              emittedAnyChunk = true;
              onChunk(chunk);
            }
            if (parsed.assistantText && parsed.chunks.length === 0) {
              finalResultText = parsed.assistantText;
            }

            // A message that arrived while the last answer was being written is read right after it
            if (parsed.isResult && !errorMessage && echoes && unread.length > 0) {
              if (streamedText) {
                streamedText += '\n\n';
                onChunk({ kind: 'text', text: '\n\n', delta: true });
              }
              return;
            }

            if (parsed.isResult) {
              const endMs = Date.now();
              const text = streamedText || finalResultText || '';
              const usage = usageRaw
                ? buildUsageSummary({
                    startMs,
                    firstTokenMs,
                    endMs,
                    input: usageRaw.input,
                    cache: usageRaw.cache,
                    output: usageRaw.output,
                    explicitCostUsd: usageRaw.costUsd,
                    price: this.prices?.[req.model],
                  })
                : undefined;

              if (usage) {
                onChunk({
                  kind: 'usage',
                  input: usage.input,
                  cache: usage.cache,
                  output: usage.output,
                  ttft: usage.ttft,
                  tps: usage.tps,
                  cost: usage.cost,
                });
              }

              if (errorMessage) {
                this.pool.evict(poolKey);
              } else {
                this.pool.touch(poolKey);
              }

              const ok = !errorMessage;
              onChunk({
                kind: 'done',
                providerSessionId: runtime!.providerSessionId,
                exitCode: ok ? 0 : 1,
              });
              finish({
                kind: 'result',
                result: {
                  ok,
                  text,
                  providerSessionId: runtime!.providerSessionId,
                  exitCode: ok ? 0 : 1,
                  usage,
                  error: errorMessage,
                },
              });
            }
          } catch {
            if (!firstTokenMs) firstTokenMs = Date.now();
            streamedText += `${trimmed}\n`;
            emittedAnyChunk = true;
            onChunk({ kind: 'text', text: `${trimmed}\n`, delta: true });
          }
        },
        onError: (err) => {
          this.pool.evict(poolKey);
          if (isFresh && !emittedAnyChunk) {
            finish({ kind: 'fallback', reason: err.message });
            return;
          }
          const msg = `claude CLI 进程异常: ${err.message}`;
          onChunk({ kind: 'error', message: msg, code: 'SPAWN_ERROR' });
          onChunk({ kind: 'done', providerSessionId: runtime!.providerSessionId, exitCode: 1 });
          finish({
            kind: 'result',
            result: {
              ok: false,
              text: streamedText,
              providerSessionId: runtime!.providerSessionId,
              exitCode: 1,
              error: msg,
            },
          });
        },
        onExit: (code, stderrText) => {
          this.pool.evict(poolKey);
          if (isFresh && !emittedAnyChunk && code !== 0) {
            finish({
              kind: 'fallback',
              reason: stderrText || `claude persistent exited with code ${code ?? 1}`,
            });
            return;
          }
          const exitCode = typeof code === 'number' ? code : 1;
          const msg =
            errorMessage || stderrText || `claude CLI exited unexpectedly with code ${exitCode}`;
          if (exitCode !== 0 && !errorMessage) {
            onChunk({ kind: 'error', message: msg, code: 'NON_ZERO_EXIT' });
          }
          onChunk({ kind: 'done', providerSessionId: runtime!.providerSessionId, exitCode });
          finish({
            kind: 'result',
            result: {
              ok: exitCode === 0 && !errorMessage,
              text: streamedText || finalResultText || '',
              providerSessionId: runtime!.providerSessionId,
              exitCode,
              error: exitCode === 0 ? errorMessage : msg,
            },
          });
        },
      });

      const prompt = composePromptWithContext(req, { includeSystemPrompt: false });
      void buildClaudeUserMessageFrame(prompt, req.attachments).then((frame) => {
        if (!finished) send(frame);
      });
    });
  }

  private async runOneShot(
    binaryPath: string,
    req: CliTurnRequest,
    onChunk: (chunk: CliStreamChunk) => void,
    signal?: AbortSignal,
  ): Promise<CliTurnResult> {
    const args = buildClaudeCliArgs(req);
    const startMs = Date.now();
    let firstTokenMs: number | undefined;
    let providerSessionId: string | undefined;
    let streamedText = '';
    let finalResultText: string | undefined;
    let errorMessage: string | undefined;
    let usageRaw: ParsedClaudeEvent['usage'];

    let spawned: SpawnedCliHandle;
    try {
      spawned = spawnCliProcess(binaryPath, args, {
        cwd: req.cwd,
        env: { ...CLAUDE_SPEED_ENV, ...(req.env ?? {}) },
        signal,
        timeoutMs: req.timeoutMs,
      });
    } catch (err) {
      if (err instanceof AbortBeforeSpawnError) {
        const msg = '任务已取消';
        onChunk({ kind: 'error', message: msg, code: 'ABORTED' });
        onChunk({ kind: 'done', exitCode: 130 });
        return { ok: false, text: '', exitCode: 130, error: msg };
      }
      throw err;
    }

    const stderrChunks: string[] = [];
    const normalizer = createClaudeStreamNormalizer();

    return new Promise<CliTurnResult>((resolve) => {
      const handleLine = (line: string): void => {
        const trimmed = line.trim();
        if (!trimmed) return;
        try {
          const parsedJson: unknown = JSON.parse(trimmed);
          const parsed = normalizer.process(parsedJson);
          if (parsed.providerSessionId) {
            providerSessionId = parsed.providerSessionId;
          }
          if (parsed.usage) {
            usageRaw = parsed.usage;
          }
          if (parsed.errorMessage) {
            errorMessage = parsed.errorMessage;
          }
          for (const chunk of parsed.chunks) {
            if (!firstTokenMs && (chunk.kind === 'text' || chunk.kind === 'thinking')) {
              firstTokenMs = Date.now();
            }
            if (chunk.kind === 'text') {
              streamedText = chunk.delta ? streamedText + chunk.text : chunk.text;
            }
            onChunk(chunk);
          }
          if (parsed.assistantText && parsed.chunks.length === 0) {
            finalResultText = parsed.assistantText;
          }
        } catch {
          if (!firstTokenMs) firstTokenMs = Date.now();
          streamedText += `${trimmed}\n`;
          onChunk({ kind: 'text', text: `${trimmed}\n`, delta: true });
        }
      };

      const splitter = createLineSplitter(handleLine);
      spawned.child.stdout?.on('data', (buf: Buffer) => splitter.push(buf));
      spawned.child.stderr?.on('data', (buf: Buffer) => {
        stderrChunks.push(buf.toString('utf8'));
      });
      spawned.child.stdin?.end();

      spawned.child.on('error', (err) => {
        spawned.dispose();
        if (isEnoentError(err)) {
          invalidateCliCache('claude');
        }
        const msg = `启动 claude CLI 失败: ${err.message}`;
        onChunk({ kind: 'error', message: msg, code: 'SPAWN_ERROR' });
        resolve({ ok: false, text: streamedText, error: msg });
      });

      spawned.child.on('close', (code) => {
        splitter.flush();
        spawned.dispose();
        const endMs = Date.now();
        const exitCode = typeof code === 'number' ? code : 1;

        const text = streamedText || finalResultText || '';
        const usage = usageRaw
          ? buildUsageSummary({
              startMs,
              firstTokenMs,
              endMs,
              input: usageRaw.input,
              cache: usageRaw.cache,
              output: usageRaw.output,
              explicitCostUsd: usageRaw.costUsd,
              price: this.prices?.[req.model],
            })
          : undefined;

        if (usage) {
          onChunk({
            kind: 'usage',
            input: usage.input,
            cache: usage.cache,
            output: usage.output,
            ttft: usage.ttft,
            tps: usage.tps,
            cost: usage.cost,
          });
        }

        if (spawned.wasAborted()) {
          const msg = '任务已取消';
          onChunk({ kind: 'error', message: msg, code: 'ABORTED' });
          onChunk({ kind: 'done', providerSessionId, exitCode });
          resolve({ ok: false, text, providerSessionId, exitCode, usage, error: msg });
          return;
        }

        if (spawned.wasTimedOut()) {
          const msg = `claude CLI 执行超时 (${req.timeoutMs}ms)`;
          onChunk({ kind: 'error', message: msg, code: 'TIMEOUT' });
          onChunk({ kind: 'done', providerSessionId, exitCode });
          resolve({ ok: false, text, providerSessionId, exitCode, usage, error: msg });
          return;
        }

        if (exitCode !== 0 && !errorMessage) {
          const stderrText = stderrChunks.join('').trim();
          errorMessage = stderrText || `claude CLI exited with code ${exitCode}`;
          onChunk({ kind: 'error', message: errorMessage, code: 'NON_ZERO_EXIT' });
        }

        onChunk({ kind: 'done', providerSessionId, exitCode });
        resolve({
          ok: exitCode === 0 && !errorMessage,
          text,
          providerSessionId,
          exitCode,
          usage,
          error: errorMessage,
        });
      });
    });
  }
}
