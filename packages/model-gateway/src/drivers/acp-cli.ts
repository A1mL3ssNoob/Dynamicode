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
  spawnCliProcess,
  summarizeToolArgs,
  terminateChildProcess,
} from './process-utils.js';

export interface AcpCliDriverOptions {
  /** Binary name or absolute path to an ACP-compatible local agent CLI (default: 'opencode') */
  binaryName?: string;
  /** Arguments to start the binary in ACP stdio mode (default: ['acp']) */
  args?: string[];
  prices?: Record<string, ModelPrice>;
}

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
}

/**
 * Map a standard ACP `session/update` notification `params` object to zero or more CliStreamChunks.
 */
export function mapAcpSessionUpdate(params: Record<string, unknown>): {
  chunks: CliStreamChunk[];
  textDelta?: string;
} {
  const chunks: CliStreamChunk[] = [];
  let textDelta: string | undefined;

  const update =
    params.update && typeof params.update === 'object'
      ? (params.update as Record<string, unknown>)
      : params;
  const kind =
    typeof update.sessionUpdate === 'string'
      ? update.sessionUpdate
      : typeof update.type === 'string'
        ? update.type
        : '';

  const extractContentText = (obj: Record<string, unknown>): string => {
    if (typeof obj.text === 'string') return obj.text;
    if (obj.content && typeof obj.content === 'object') {
      const c = obj.content as Record<string, unknown>;
      if (typeof c.text === 'string') return c.text;
    }
    if (typeof obj.content === 'string') return obj.content;
    return '';
  };

  if (kind === 'agent_thought_chunk' || kind === 'thought') {
    const text = extractContentText(update);
    if (text) {
      chunks.push({ kind: 'thinking', text });
    }
    return { chunks };
  }

  if (kind === 'agent_message_chunk' || kind === 'message') {
    const text = extractContentText(update);
    if (text) {
      chunks.push({ kind: 'text', text, delta: true });
      textDelta = text;
    }
    return { chunks, textDelta };
  }

  if (kind === 'plan' && Array.isArray(update.entries)) {
    const items: PlanStep[] = update.entries
      .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
      .map((e) => {
        const status = String(e.status ?? 'pending');
        return {
          text: String(e.content ?? e.title ?? ''),
          status:
            status === 'completed' || status === 'done'
              ? 'done'
              : status === 'in_progress' || status === 'running'
                ? 'run'
                : 'todo',
        };
      });
    if (items.length > 0) {
      chunks.push({ kind: 'plan', items });
    }
    return { chunks };
  }

  if (kind === 'tool_call') {
    const callId =
      typeof update.toolCallId === 'string' && update.toolCallId
        ? update.toolCallId
        : `acp-tool-${Date.now()}`;
    const verb =
      typeof update.title === 'string' && update.title
        ? update.title
        : typeof update.kind === 'string'
          ? update.kind
          : 'Tool';
    chunks.push({
      kind: 'tool_start',
      callId,
      verb,
      arg: summarizeToolArgs(update.rawInput ?? update.locations),
    });
    return { chunks };
  }

  if (kind === 'tool_call_update') {
    const callId =
      typeof update.toolCallId === 'string' && update.toolCallId ? update.toolCallId : 'acp-tool';
    const status = typeof update.status === 'string' ? update.status : '';
    const out =
      typeof update.rawOutput === 'string'
        ? update.rawOutput
        : update.rawOutput
          ? JSON.stringify(update.rawOutput)
          : extractContentText(update);

    if (status === 'completed' || status === 'failed' || status === 'error') {
      chunks.push({
        kind: 'tool_end',
        callId,
        out: out ? out.slice(0, 4000) : undefined,
        ok: status === 'completed',
      });
    } else if (out) {
      chunks.push({
        kind: 'tool_output',
        callId,
        out: out.slice(0, 4000),
      });
    }
  }

  return { chunks };
}

/**
 * Standard ACP (Agent Client Protocol) JSON-RPC 2.0 over stdio adapter.
 * Lifecycle: `initialize` -> `session/new` (or `session/load`) -> `session/prompt` -> streaming `session/update`.
 */
export class AcpCliDriver implements CliProviderAdapter {
  readonly provider = 'acp' as const;
  private readonly binaryName: string;
  private readonly baseArgs: string[];
  private readonly prices?: Record<string, ModelPrice>;

  constructor(options: AcpCliDriverOptions = {}) {
    this.binaryName = options.binaryName ?? 'opencode';
    this.baseArgs = options.args ?? ['acp'];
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
      const error = `CLI ${this.binaryName} 未安装或未登录`;
      onChunk({ kind: 'error', message: error, code: 'CLI_UNAVAILABLE' });
      return { ok: false, text: '', error };
    }

    const fullPrompt = composePromptWithContext(req, { includeSystemPrompt: true });
    const startMs = Date.now();
    let firstTokenMs: number | undefined;
    let acpSessionId: string | undefined;
    let streamedText = '';
    let settled = false;

    const spawned = spawnCliProcess(caps.binaryPath, this.baseArgs, {
      cwd: req.cwd,
      env: req.env,
      signal,
      timeoutMs: req.timeoutMs,
    });

    const stderrChunks: string[] = [];
    let nextRpcId = 1;
    const pending = new Map<
      number,
      { resolve: (val: Record<string, unknown>) => void; reject: (err: Error) => void }
    >();

    const writeJsonRpc = (payload: JsonRpcRequest | JsonRpcNotification): void => {
      if (spawned.child.stdin && !spawned.child.stdin.destroyed) {
        spawned.child.stdin.write(`${JSON.stringify(payload)}\n`, 'utf8');
      }
    };

    const sendRequest = (
      method: string,
      params?: Record<string, unknown>,
    ): Promise<Record<string, unknown>> => {
      const id = nextRpcId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        writeJsonRpc({ jsonrpc: '2.0', id, method, params });
      });
    };

    const rejectAllPending = (err: Error): void => {
      for (const [, waiter] of pending) {
        waiter.reject(err);
      }
      pending.clear();
    };

    const onAbortNotify = (): void => {
      if (acpSessionId) {
        writeJsonRpc({
          jsonrpc: '2.0',
          method: 'session/cancel',
          params: { sessionId: acpSessionId },
        });
      }
      rejectAllPending(new Error('任务已取消'));
    };

    if (signal) {
      if (signal.aborted) {
        onAbortNotify();
      } else {
        signal.addEventListener('abort', onAbortNotify, { once: true });
      }
    }

    const splitter = createLineSplitter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg: JsonRpcMessage;
      try {
        msg = JSON.parse(trimmed) as JsonRpcMessage;
      } catch {
        return;
      }

      if (typeof msg.id === 'number' && pending.has(msg.id)) {
        const waiter = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.error) {
          waiter.reject(new Error(msg.error.message ?? `ACP RPC error ${msg.error.code ?? ''}`));
        } else {
          waiter.resolve(msg.result ?? {});
        }
        return;
      }

      if (msg.method === 'session/update' && msg.params) {
        const mapped = mapAcpSessionUpdate(msg.params);
        for (const chunk of mapped.chunks) {
          if (!firstTokenMs && (chunk.kind === 'text' || chunk.kind === 'thinking')) {
            firstTokenMs = Date.now();
          }
          onChunk(chunk);
        }
        if (mapped.textDelta) {
          streamedText += mapped.textDelta;
        }
      }
    });

    spawned.child.stdout?.on('data', (buf: Buffer) => splitter.push(buf));
    spawned.child.stderr?.on('data', (buf: Buffer) => {
      stderrChunks.push(buf.toString('utf8'));
    });

    spawned.child.on('error', (err) => {
      rejectAllPending(err);
    });

    spawned.child.on('close', (code) => {
      splitter.flush();
      if (!settled) {
        const detail = stderrChunks.join('').trim();
        rejectAllPending(
          new Error(detail || `ACP agent exited unexpectedly with code ${code ?? 1}`),
        );
      }
    });

    try {
      // Step 1: ACP initialize handshake
      await sendRequest('initialize', {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: {
          name: 'dynamic-ade',
          version: '0.1.0',
        },
      });

      // Step 2: Create or resume ACP session
      if (req.resumeSessionId) {
        const loadRes = await sendRequest('session/load', {
          sessionId: req.resumeSessionId,
          cwd: req.cwd,
          mcpServers: [],
        });
        acpSessionId =
          typeof loadRes.sessionId === 'string' ? loadRes.sessionId : req.resumeSessionId;
      } else {
        const newRes = await sendRequest('session/new', {
          cwd: req.cwd,
          mcpServers: [],
        });
        acpSessionId = typeof newRes.sessionId === 'string' ? newRes.sessionId : req.sessionId;
      }

      // Step 3: Send prompt & stream notifications until completion
      const promptRes = await sendRequest('session/prompt', {
        sessionId: acpSessionId,
        prompt: [{ type: 'text', text: fullPrompt }],
      });

      settled = true;
      const endMs = Date.now();

      const usageObj =
        promptRes.usage && typeof promptRes.usage === 'object'
          ? (promptRes.usage as Record<string, unknown>)
          : undefined;

      const usage = usageObj
        ? buildUsageSummary({
            startMs,
            firstTokenMs,
            endMs,
            input: Number(usageObj.inputTokens ?? usageObj.input_tokens ?? 0),
            cache: Number(usageObj.cachedTokens ?? usageObj.cached_tokens ?? 0),
            output: Number(usageObj.outputTokens ?? usageObj.output_tokens ?? 0),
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

      onChunk({ kind: 'done', providerSessionId: acpSessionId, exitCode: 0 });

      return {
        ok: true,
        text: streamedText,
        providerSessionId: acpSessionId,
        exitCode: 0,
        usage,
      };
    } catch (err) {
      settled = true;
      const message =
        spawned.wasAborted()
          ? '任务已取消'
          : spawned.wasTimedOut()
            ? `ACP agent 执行超时 (${req.timeoutMs}ms)`
            : err instanceof Error
              ? err.message
              : String(err);
      const code = spawned.wasAborted()
        ? 'ABORTED'
        : spawned.wasTimedOut()
          ? 'TIMEOUT'
          : 'ACP_ERROR';
      onChunk({ kind: 'error', message, code });
      onChunk({ kind: 'done', providerSessionId: acpSessionId, exitCode: 1 });
      return {
        ok: false,
        text: streamedText,
        providerSessionId: acpSessionId,
        exitCode: 1,
        error: message,
      };
    } finally {
      if (signal) {
        signal.removeEventListener('abort', onAbortNotify);
      }
      spawned.dispose();
      spawned.child.stdin?.end();
      terminateChildProcess(spawned.child);
    }
  }
}
