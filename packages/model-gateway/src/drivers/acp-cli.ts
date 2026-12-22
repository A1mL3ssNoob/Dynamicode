import {
  DYNAMICODE_VERSION,
  type CliProviderAdapter,
  type CliProviderCapabilities,
  type CliStreamChunk,
  type CliTurnRequest,
  type CliTurnResult,
  type ModelPrice,
} from '@dynamic/protocol';
import { detectCli, invalidateCliCache } from '../cli-detector.js';
import {
  parseAcpSessionUpdate,
  selectAcpPermissionOption,
} from './antigravity-cli.js';
import {
  AbortBeforeSpawnError,
  buildUsageSummary,
  composePromptWithContext,
  createLineSplitter,
  createThinkingDeltaFilter,
  spawnCliProcess,
  terminateChildProcess,
  type SpawnedCliHandle,
} from './process-utils.js';
import { createAcpToolStateTracker } from './tool-normalizer.js';

export interface AcpCliDriverOptions {
  /** Binary name or absolute path to an ACP-compatible local agent CLI (default: 'opencode') */
  binaryName?: string;
  /** Arguments to start the binary in ACP stdio mode (default: ['acp']) */
  args?: string[];
  prices?: Record<string, ModelPrice>;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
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
  const parsed = parseAcpSessionUpdate(params);
  return { chunks: parsed.chunks, textDelta: parsed.textDelta };
}

/**
 * Standard ACP (Agent Client Protocol) JSON-RPC 2.0 over stdio adapter.
 * Lifecycle: `initialize` -> `session/new` (or `session/load`) -> `session/prompt` -> streaming `session/update`.
 * Handles bidirectional `session/request_permission` requests and returns `-32601` for unknown methods
 * so ACP agents (e.g. OpenCode) NEVER deadlock.
 */
export class AcpCliDriver implements CliProviderAdapter {
  readonly provider = 'acp' as const;
  private readonly binaryName: string;
  private readonly baseArgs: string[];
  private prices?: Record<string, ModelPrice>;

  constructor(options: AcpCliDriverOptions = {}) {
    this.binaryName = options.binaryName ?? 'opencode';
    this.baseArgs = options.args ?? ['acp'];
    this.prices = options.prices;
  }

  updatePrices(prices: Record<string, ModelPrice>): void {
    this.prices = prices;
  }

  dispose(): void {
    // Stateless per-turn driver — no pooled processes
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

    const fullPrompt = composePromptWithContext(req, { includeSystemPrompt: true });
    const startMs = Date.now();
    let firstTokenMs: number | undefined;
    let acpSessionId: string | undefined;
    let streamedText = '';
    let settled = false;

    let spawned: SpawnedCliHandle;
    try {
      spawned = spawnCliProcess(caps.binaryPath, this.baseArgs, {
        cwd: req.cwd,
        env: req.env,
        signal,
        timeoutMs: req.timeoutMs,
        gracefulAbortMs: 300,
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
    const toolTracker = createAcpToolStateTracker();
    const thinkingFilter = createThinkingDeltaFilter();
    let nextRpcId = 1;
    const pending = new Map<
      number,
      { resolve: (val: Record<string, unknown>) => void; reject: (err: Error) => void }
    >();

    const writeJsonRpc = (payload: Record<string, unknown>): void => {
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

    // Send `session/cancel` FIRST before `spawnCliProcess` force-kills after `gracefulAbortMs`!
    spawned.setOnBeforeTerminate(() => {
      if (acpSessionId) {
        writeJsonRpc({
          jsonrpc: '2.0',
          method: 'session/cancel',
          params: { sessionId: acpSessionId },
        });
      }
      rejectAllPending(new Error('任务已取消'));
    });

    const splitter = createLineSplitter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg: JsonRpcMessage;
      try {
        msg = JSON.parse(trimmed) as JsonRpcMessage;
      } catch {
        return;
      }

      if (typeof msg.id === 'number' && !msg.method && pending.has(msg.id)) {
        const waiter = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.error) {
          waiter.reject(new Error(msg.error.message ?? `ACP RPC error ${msg.error.code ?? ''}`));
        } else {
          waiter.resolve(msg.result ?? {});
        }
        return;
      }

      // Bidirectional server-to-client requests (NEVER deadlock OpenCode/ACP agents!)
      if (msg.id !== undefined && msg.id !== null && typeof msg.method === 'string') {
        if (msg.method === 'session/request_permission') {
          const optionId = selectAcpPermissionOption(msg.params ?? {}, req.sandbox);
          writeJsonRpc({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' },
            },
          });
        } else {
          writeJsonRpc({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32601, message: 'Method not supported by client' },
          });
        }
        return;
      }

      if (msg.method === 'session/update' && msg.params) {
        const mapped = parseAcpSessionUpdate(msg.params, { toolTracker, thinkingFilter });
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
      if ((err as { code?: unknown }).code === 'ENOENT') {
        invalidateCliCache(this.binaryName);
      }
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
      await sendRequest('initialize', {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: {
          name: 'dynamicode',
          version: DYNAMICODE_VERSION,
        },
      });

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
      const message = spawned.wasAborted()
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
      spawned.dispose();
      spawned.child.stdin?.end();
      terminateChildProcess(spawned.child);
    }
  }
}
