import type {
  CliProviderAdapter,
  CliProviderCapabilities,
  CliStreamChunk,
  CliTurnRequest,
  CliTurnResult,
  ModelPrice,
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

export interface ClaudeCliDriverOptions {
  binaryName?: string;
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
}

/**
 * Pure parser for official Claude Code `--output-format stream-json --verbose` NDJSON events.
 */
export function parseClaudeStreamEvent(raw: unknown): ParsedClaudeEvent {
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
    const usageObj =
      event.usage && typeof event.usage === 'object'
        ? (event.usage as Record<string, unknown>)
        : undefined;
    const inputRaw = Number(usageObj?.input_tokens ?? 0);
    const cacheRead = Number(usageObj?.cache_read_input_tokens ?? 0);
    const cacheCreate = Number(usageObj?.cache_creation_input_tokens ?? 0);
    const output = Number(usageObj?.output_tokens ?? 0);
    const totalInput = inputRaw + cacheRead + cacheCreate;
    const costUsd =
      typeof event.total_cost_usd === 'number' ? event.total_cost_usd : undefined;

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
 * have already been emitted for the current assistant turn step.
 */
export function createClaudeStreamNormalizer(): {
  process: (raw: unknown) => ParsedClaudeEvent;
} {
  let hasStreamedTextDeltas = false;
  let hasStreamedThinkingDeltas = false;

  return {
    process(raw: unknown): ParsedClaudeEvent {
      const parsed = parseClaudeStreamEvent(raw);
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
        // Reset delta flags after consuming the summary assistant message for this step
        hasStreamedTextDeltas = false;
        hasStreamedThinkingDeltas = false;
        return {
          ...parsed,
          chunks: filteredChunks,
        };
      }

      if (type === 'user' || type === 'result') {
        hasStreamedTextDeltas = false;
        hasStreamedThinkingDeltas = false;
      }

      return parsed;
    },
  };
}

export function buildClaudeCliArgs(req: CliTurnRequest): string[] {
  const prompt = composePromptWithContext(req, { includeSystemPrompt: false });
  const args: string[] = [
    '-p',
    prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
  ];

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
        'WebSearch,WebFetch,Read,Glob,Grep',
      );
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
 * Official Claude Code BYOS CLI adapter.
 * Spawns local `claude` CLI via child_process with `--output-format stream-json --verbose`.
 */
export class ClaudeCliDriver implements CliProviderAdapter {
  readonly provider = 'claude' as const;
  private readonly binaryName: string;
  private readonly prices?: Record<string, ModelPrice>;

  constructor(options: ClaudeCliDriverOptions = {}) {
    this.binaryName = options.binaryName ?? 'claude';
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
      supportsAcp: false,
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
      const error = `CLI ${this.binaryName} 未安装或未登录`;
      onChunk({ kind: 'error', message: error, code: 'CLI_UNAVAILABLE' });
      return { ok: false, text: '', error };
    }

    const args = buildClaudeCliArgs(req);
    const startMs = Date.now();
    let firstTokenMs: number | undefined;
    let providerSessionId: string | undefined;
    let streamedText = '';
    let finalResultText: string | undefined;
    let errorMessage: string | undefined;
    let usageRaw: ParsedClaudeEvent['usage'];

    const spawned = spawnCliProcess(caps.binaryPath, args, {
      cwd: req.cwd,
      env: req.env,
      signal,
      timeoutMs: req.timeoutMs,
    });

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
          // Non-JSON informational line on stdout — emit cleanly as text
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
