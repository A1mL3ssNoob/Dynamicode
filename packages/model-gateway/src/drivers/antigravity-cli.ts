import type {
  CliProviderAdapter,
  CliProviderCapabilities,
  CliStreamChunk,
  CliTurnRequest,
  CliTurnResult,
  ModelPrice,
  PlanStep,
} from '@dynamic/protocol';
import { detectCli } from '../cli-detector.js';
import {
  buildUsageSummary,
  composePromptWithContext,
  createLineSplitter,
  mapModelAliasToCliModel,
  spawnCliProcess,
  summarizeToolArgs,
} from './process-utils.js';

export interface AntigravityCliDriverOptions {
  binaryName?: string;
  prices?: Record<string, ModelPrice>;
}

export interface ParsedAntigravityEvent {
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
}

/**
 * Pure parser for official Antigravity (`agy --print <prompt> --output-format stream-json`) NDJSON events.
 * Strictly avoids emitting empty `{ kind: 'thinking', text: '' }` chunks unless explicitly redacted.
 */
export function parseAntigravityStreamEvent(raw: unknown): ParsedAntigravityEvent {
  const result: ParsedAntigravityEvent = { chunks: [] };
  if (!raw || typeof raw !== 'object') return result;

  const event = raw as Record<string, unknown>;
  const type = typeof event.type === 'string' ? event.type : '';

  const sessionId =
    (typeof event.conversation_id === 'string' && event.conversation_id) ||
    (typeof event.conversationId === 'string' && event.conversationId) ||
    (typeof event.session_id === 'string' && event.session_id) ||
    undefined;
  if (sessionId) {
    result.providerSessionId = sessionId;
  }

  if (type === 'init' || type === 'system') {
    return result;
  }

  if (type === 'stream_event' && event.event && typeof event.event === 'object') {
    const inner = event.event as Record<string, unknown>;
    if (inner.type === 'content_block_delta' && inner.delta && typeof inner.delta === 'object') {
      const delta = inner.delta as Record<string, unknown>;
      if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) {
        result.chunks.push({ kind: 'text', text: delta.text, delta: true });
        result.assistantText = delta.text;
      } else if (
        delta.type === 'thinking_delta' &&
        typeof delta.thinking === 'string' &&
        delta.thinking.trim().length > 0
      ) {
        result.chunks.push({ kind: 'thinking', text: delta.thinking });
      }
    }
    return result;
  }

  if (type === 'redacted_thinking') {
    result.chunks.push({ kind: 'thinking', text: '', redacted: true });
    return result;
  }

  if (type === 'thought' || type === 'thinking') {
    const text =
      typeof event.thinking === 'string'
        ? event.thinking
        : typeof event.content === 'string'
          ? event.content
          : typeof event.text === 'string'
            ? event.text
            : '';
    if (event.redacted === true && text.trim().length === 0) {
      result.chunks.push({ kind: 'thinking', text: '', redacted: true });
    } else if (text.trim().length > 0) {
      result.chunks.push({ kind: 'thinking', text });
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
        } else if (b.redacted === true) {
          result.chunks.push({ kind: 'thinking', text: '', redacted: true });
        }
      } else if (b.type === 'text' && typeof b.text === 'string' && b.text.length > 0) {
        result.chunks.push({ kind: 'text', text: b.text, delta: false });
        textParts.push(b.text);
      } else if (b.type === 'tool_use') {
        const callId = typeof b.id === 'string' && b.id ? b.id : `agy-tool-${Date.now()}`;
        const verb = typeof b.name === 'string' && b.name ? b.name : 'Tool';
        result.chunks.push({
          kind: 'tool_start',
          callId,
          verb,
          arg: summarizeToolArgs(b.input),
        });
      }
    }

    if (textParts.length > 0) {
      result.assistantText = textParts.join('');
    }
    return result;
  }

  if (type === 'message' || type === 'text') {
    const role = typeof event.role === 'string' ? event.role : 'assistant';
    if (role !== 'user') {
      const content =
        typeof event.content === 'string'
          ? event.content
          : typeof event.text === 'string'
            ? event.text
            : '';
      if (content.length > 0) {
        const isDelta = event.delta === true;
        result.chunks.push({ kind: 'text', text: content, delta: isDelta });
        result.assistantText = content;
      }
    }
    return result;
  }

  if (type === 'plan' && Array.isArray(event.items)) {
    const items: PlanStep[] = event.items
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      .map((x) => {
        const st = String(x.status ?? 'todo');
        return {
          text: String(x.text ?? x.title ?? ''),
          status: st === 'done' || st === 'completed' ? 'done' : st === 'run' || st === 'in_progress' ? 'run' : 'todo',
        };
      });
    if (items.length > 0) {
      result.chunks.push({ kind: 'plan', items });
    }
    return result;
  }

  if (type === 'tool_use' || type === 'tool_call') {
    const callId =
      (typeof event.tool_id === 'string' && event.tool_id) ||
      (typeof event.id === 'string' && event.id) ||
      `agy-tool-${Date.now()}`;
    const verb =
      (typeof event.tool_name === 'string' && event.tool_name) ||
      (typeof event.name === 'string' && event.name) ||
      'Tool';
    result.chunks.push({
      kind: 'tool_start',
      callId,
      verb,
      arg: summarizeToolArgs(event.input ?? event.parameters ?? event.args),
    });
    return result;
  }

  if (type === 'tool_result') {
    const callId =
      (typeof event.tool_use_id === 'string' && event.tool_use_id) ||
      (typeof event.tool_id === 'string' && event.tool_id) ||
      (typeof event.id === 'string' && event.id) ||
      'agy-tool';
    const out =
      typeof event.output === 'string'
        ? event.output
        : typeof event.content === 'string'
          ? event.content
          : typeof event.result === 'string'
            ? event.result
            : '';
    const ok = event.status !== 'error' && event.is_error !== true;
    result.chunks.push({
      kind: 'tool_end',
      callId,
      out: out.slice(0, 4000),
      ok,
    });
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
          typeof b.tool_use_id === 'string' && b.tool_use_id ? b.tool_use_id : 'agy-tool';
        const out = typeof b.content === 'string' ? b.content : '';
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

  if (type === 'error') {
    const msg =
      typeof event.message === 'string'
        ? event.message
        : typeof event.error === 'string'
          ? event.error
          : 'Antigravity CLI error';
    result.errorMessage = msg;
    result.chunks.push({ kind: 'error', message: msg, code: 'ANTIGRAVITY_ERROR' });
    return result;
  }

  if (type === 'usage' || type === 'result') {
    const usageObj =
      (event.usage && typeof event.usage === 'object'
        ? (event.usage as Record<string, unknown>)
        : event.stats && typeof event.stats === 'object'
          ? (event.stats as Record<string, unknown>)
          : type === 'usage'
            ? event
            : undefined);

    if (usageObj) {
      const inputRaw = Number(usageObj.input_tokens ?? usageObj.inputTokens ?? 0);
      const cacheRead = Number(
        usageObj.cache_read_input_tokens ??
          usageObj.cached_tokens ??
          usageObj.cachedTokens ??
          usageObj.cached ??
          0,
      );
      const cacheCreate = Number(usageObj.cache_creation_input_tokens ?? 0);
      const output = Number(usageObj.output_tokens ?? usageObj.outputTokens ?? 0);
      const totalInput = inputRaw + cacheCreate;
      const costUsd =
        typeof event.total_cost_usd === 'number'
          ? event.total_cost_usd
          : typeof usageObj.cost === 'number'
            ? usageObj.cost
            : undefined;

      if (totalInput > 0 || output > 0 || costUsd !== undefined) {
        result.usage = {
          input: Math.max(totalInput, cacheRead),
          cache: cacheRead,
          output,
          costUsd,
        };
      }
    }

    if (event.is_error === true || event.status === 'error') {
      const msg =
        (typeof event.result === 'string' && event.result) ||
        (typeof event.error === 'string' && event.error) ||
        'Antigravity CLI returned an error result';
      result.errorMessage = msg;
      result.chunks.push({ kind: 'error', message: msg, code: 'ANTIGRAVITY_RESULT_ERROR' });
    } else if (typeof event.result === 'string' && event.result.length > 0) {
      result.assistantText = event.result;
    }
  }

  return result;
}

export function buildAntigravityCliArgs(req: CliTurnRequest): string[] {
  const prompt = composePromptWithContext(req, { includeSystemPrompt: true });
  const args: string[] = ['--print', prompt, '--output-format', 'stream-json'];

  const mappedModel = mapModelAliasToCliModel('antigravity', req.model);
  if (mappedModel) {
    args.push('--model', mappedModel);
  }
  if (req.effort) {
    args.push('--effort', req.effort);
  }
  if (req.resumeSessionId) {
    args.push('--conversation', req.resumeSessionId);
  }

  switch (req.sandbox) {
    case 'read-only':
      args.push('--mode', 'plan');
      break;
    case 'workspace-write':
      args.push('--mode', 'accept-edits');
      break;
    case 'danger-full-access':
      args.push('--dangerously-skip-permissions');
      break;
    case 'none':
    default:
      break;
  }

  return args;
}

/**
 * Official Antigravity (反重力 `agy`) BYOS CLI adapter.
 * Spawns local `agy --print <prompt> --output-format stream-json` as a child process.
 */
export class AntigravityCliDriver implements CliProviderAdapter {
  readonly provider = 'antigravity' as const;
  private readonly binaryName: string;
  private readonly prices?: Record<string, ModelPrice>;

  constructor(options: AntigravityCliDriverOptions = {}) {
    this.binaryName = options.binaryName ?? 'antigravity';
    this.prices = options.prices;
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
      supportsAcp: true,
      defaultSandbox: 'workspace-write',
    };
  }

  async runTurn(
    req: CliTurnRequest,
    onChunk: (chunk: CliStreamChunk) => void,
    signal?: AbortSignal,
  ): Promise<CliTurnResult> {
    const caps = await this.probe();
    if (!caps.installed || !caps.binaryPath) {
      const error = 'CLI agy 未安装或未登录';
      onChunk({ kind: 'error', message: error, code: 'CLI_UNAVAILABLE' });
      return { ok: false, text: '', error };
    }

    const args = buildAntigravityCliArgs(req);
    const startMs = Date.now();
    let firstTokenMs: number | undefined;
    let providerSessionId: string | undefined;
    let streamedText = '';
    let finalResultText: string | undefined;
    let errorMessage: string | undefined;
    let usageRaw: ParsedAntigravityEvent['usage'];

    const spawned = spawnCliProcess(caps.binaryPath, args, {
      cwd: req.cwd,
      env: req.env,
      signal,
      timeoutMs: req.timeoutMs,
    });

    const stderrChunks: string[] = [];

    return new Promise<CliTurnResult>((resolve) => {
      const handleLine = (line: string): void => {
        const trimmed = line.trim();
        if (!trimmed) return;
        try {
          const parsedJson: unknown = JSON.parse(trimmed);
          const parsed = parseAntigravityStreamEvent(parsedJson);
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
          streamedText += `${line}\n`;
          onChunk({ kind: 'text', text: `${line}\n`, delta: true });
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
        const msg = `启动 agy CLI 失败: ${err.message}`;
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
          const msg = `agy CLI 执行超时 (${req.timeoutMs}ms)`;
          onChunk({ kind: 'error', message: msg, code: 'TIMEOUT' });
          onChunk({ kind: 'done', providerSessionId, exitCode });
          resolve({ ok: false, text, providerSessionId, exitCode, usage, error: msg });
          return;
        }

        if (exitCode !== 0 && !errorMessage) {
          const stderrText = stderrChunks.join('').trim();
          errorMessage = stderrText || `agy CLI exited with code ${exitCode}`;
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
