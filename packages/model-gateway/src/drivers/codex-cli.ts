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
  terminateChildProcess,
} from './process-utils.js';

export interface CodexCliDriverOptions {
  binaryName?: string;
  /** Override `codex app-server` arguments (useful for mock stdio app-server tests) */
  appServerArgs?: string[];
  /** Override `codex exec` prefix arguments (useful for mock exec fallback tests) */
  execArgsPrefix?: string[];
  /** Disable app-server and go straight to `codex exec --json` if explicitly desired */
  disableAppServer?: boolean;
  prices?: Record<string, ModelPrice>;
}

export interface ParsedCodexEvent {
  chunks: CliStreamChunk[];
  providerSessionId?: string;
  assistantText?: string;
  usage?: {
    input: number;
    cache: number;
    output: number;
  };
  errorMessage?: string;
  turnCompleted?: boolean;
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
 * Map Dynamicode ReasoningEffort to official Codex effort level (`max` -> `xhigh`).
 */
export function mapCodexEffort(effort?: CliTurnRequest['effort']): string | undefined {
  if (!effort || effort === 'none') return undefined;
  return effort === 'max' ? 'xhigh' : effort;
}

/**
 * Pure parser for official OpenAI Codex CLI `codex exec --json` JSONL stream events.
 */
export function parseCodexStreamEvent(raw: unknown): ParsedCodexEvent {
  const result: ParsedCodexEvent = { chunks: [] };
  if (!raw || typeof raw !== 'object') return result;

  const event = raw as Record<string, unknown>;
  const type = typeof event.type === 'string' ? event.type : '';

  if (type === 'thread.started' && typeof event.thread_id === 'string') {
    result.providerSessionId = event.thread_id;
    return result;
  }

  if (
    (type === 'item.started' || type === 'item.updated' || type === 'item.completed') &&
    event.item &&
    typeof event.item === 'object'
  ) {
    const item = event.item as Record<string, unknown>;
    const itemType = typeof item.type === 'string' ? item.type : '';
    const callId = typeof item.id === 'string' && item.id ? item.id : `codex-${Date.now()}`;

    if (itemType === 'reasoning' && typeof item.text === 'string' && item.text.trim().length > 0) {
      result.chunks.push({ kind: 'thinking', text: item.text });
      return result;
    }

    if (itemType === 'agent_message' && typeof item.text === 'string') {
      if (type === 'item.completed' || type === 'item.updated') {
        result.chunks.push({ kind: 'text', text: item.text, delta: false });
        result.assistantText = item.text;
      }
      return result;
    }

    if (itemType === 'command_execution') {
      const command = typeof item.command === 'string' ? item.command : '';
      const out = typeof item.aggregated_output === 'string' ? item.aggregated_output : undefined;
      const exitCode = typeof item.exit_code === 'number' ? item.exit_code : undefined;

      if (type === 'item.started') {
        result.chunks.push({ kind: 'tool_start', callId, verb: 'Run', arg: command });
      } else if (type === 'item.updated' && out) {
        result.chunks.push({ kind: 'tool_output', callId, out: out.slice(0, 4000) });
      } else if (type === 'item.completed') {
        result.chunks.push({
          kind: 'tool_end',
          callId,
          meta: exitCode !== undefined ? `exit ${exitCode}` : undefined,
          out: out?.slice(0, 4000),
          ok: exitCode === undefined ? item.status !== 'failed' : exitCode === 0,
        });
      }
      return result;
    }

    if (itemType === 'file_change') {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const firstPath =
        changes[0] && typeof changes[0] === 'object' && 'path' in changes[0]
          ? String((changes[0] as { path?: unknown }).path ?? '')
          : 'workspace';
      if (type === 'item.started') {
        result.chunks.push({ kind: 'tool_start', callId, verb: 'Edit', arg: firstPath });
      } else if (type === 'item.completed') {
        result.chunks.push({
          kind: 'tool_end',
          callId,
          meta: `${changes.length || 1} file(s)`,
          ok: item.status !== 'failed',
        });
      }
      return result;
    }

    if (itemType === 'mcp_tool_call') {
      const toolName =
        typeof item.tool === 'string'
          ? item.tool
          : typeof item.name === 'string'
            ? item.name
            : 'MCP';
      if (type === 'item.started') {
        result.chunks.push({
          kind: 'tool_start',
          callId,
          verb: toolName,
          arg: summarizeToolArgs(item.arguments),
        });
      } else if (type === 'item.completed') {
        result.chunks.push({
          kind: 'tool_end',
          callId,
          out: typeof item.result === 'string' ? item.result.slice(0, 4000) : undefined,
          ok: item.status !== 'failed',
        });
      }
      return result;
    }

    if (itemType === 'todo_list' && Array.isArray(item.items)) {
      const planItems: PlanStep[] = item.items
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((x) => ({
          text: String(x.text ?? ''),
          status: x.completed === true ? 'done' : x.in_progress === true ? 'run' : 'todo',
        }));
      if (planItems.length > 0) {
        result.chunks.push({ kind: 'plan', items: planItems });
      }
      return result;
    }
  }

  if (type === 'turn.completed' && event.usage && typeof event.usage === 'object') {
    const u = event.usage as Record<string, unknown>;
    const input = Number(u.input_tokens ?? 0);
    const cache = Number(u.cached_input_tokens ?? 0);
    const output = Number(u.output_tokens ?? 0);
    result.usage = { input, cache, output };
    result.turnCompleted = true;
    return result;
  }

  if (type === 'turn.failed' || type === 'error') {
    const errObj =
      event.error && typeof event.error === 'object'
        ? (event.error as Record<string, unknown>)
        : undefined;
    const msg =
      (typeof event.message === 'string' && event.message) ||
      (typeof errObj?.message === 'string' && errObj.message) ||
      'Codex CLI turn failed';
    result.errorMessage = msg;
    result.chunks.push({ kind: 'error', message: msg, code: 'CODEX_TURN_ERROR' });
    result.turnCompleted = true;
  }

  return result;
}

/**
 * Pure parser for official `codex app-server` JSON-RPC 2.0 notifications.
 */
export function parseCodexAppServerNotification(
  method: string,
  params: Record<string, unknown> = {},
): ParsedCodexEvent {
  const result: ParsedCodexEvent = { chunks: [] };

  if (method === 'item/agentMessage/delta') {
    const delta =
      typeof params.delta === 'string'
        ? params.delta
        : typeof params.text === 'string'
          ? params.text
          : '';
    if (delta.length > 0) {
      result.chunks.push({ kind: 'text', text: delta, delta: true });
      result.assistantText = delta;
    }
    return result;
  }

  if (
    method === 'item/reasoning/textDelta' ||
    method === 'item/reasoning/summaryTextDelta'
  ) {
    const delta =
      typeof params.delta === 'string'
        ? params.delta
        : typeof params.text === 'string'
          ? params.text
          : '';
    if (delta.trim().length > 0) {
      result.chunks.push({ kind: 'thinking', text: delta });
    }
    return result;
  }

  if (method === 'item/commandExecution/outputDelta') {
    const callId =
      typeof params.itemId === 'string' && params.itemId
        ? params.itemId
        : typeof params.callId === 'string' && params.callId
          ? params.callId
          : 'codex-cmd';
    const delta = typeof params.delta === 'string' ? params.delta : '';
    if (delta.length > 0) {
      result.chunks.push({ kind: 'tool_output', callId, out: delta.slice(0, 4000) });
    }
    return result;
  }

  if (method === 'item/started' || method === 'item/completed') {
    const item =
      params.item && typeof params.item === 'object'
        ? (params.item as Record<string, unknown>)
        : undefined;
    if (!item) return result;

    const rawType = typeof item.type === 'string' ? item.type : '';
    const callId = typeof item.id === 'string' && item.id ? item.id : `codex-${Date.now()}`;
    const isStart = method === 'item/started';

    if (rawType === 'agentMessage' || rawType === 'agent_message') {
      const text = typeof item.text === 'string' ? item.text : '';
      if (!isStart && text.length > 0) {
        result.chunks.push({ kind: 'text', text, delta: false });
        result.assistantText = text;
      }
      return result;
    }

    if (rawType === 'reasoning') {
      const text =
        typeof item.text === 'string'
          ? item.text
          : Array.isArray(item.summary)
            ? item.summary.map((s) => String(s ?? '')).join('\n')
            : '';
      if (!isStart && text.trim().length > 0) {
        result.chunks.push({ kind: 'thinking', text });
      }
      return result;
    }

    if (rawType === 'commandExecution' || rawType === 'command_execution') {
      const command = typeof item.command === 'string' ? item.command : '';
      const out =
        typeof item.aggregatedOutput === 'string'
          ? item.aggregatedOutput
          : typeof item.aggregated_output === 'string'
            ? item.aggregated_output
            : undefined;
      const exitCode =
        typeof item.exitCode === 'number'
          ? item.exitCode
          : typeof item.exit_code === 'number'
            ? item.exit_code
            : undefined;
      if (isStart) {
        result.chunks.push({ kind: 'tool_start', callId, verb: 'Run', arg: command });
      } else {
        result.chunks.push({
          kind: 'tool_end',
          callId,
          meta: exitCode !== undefined ? `exit ${exitCode}` : undefined,
          out: out?.slice(0, 4000),
          ok: exitCode === undefined ? item.status !== 'failed' : exitCode === 0,
        });
      }
      return result;
    }

    if (rawType === 'fileChange' || rawType === 'file_change') {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const firstPath =
        changes[0] && typeof changes[0] === 'object' && 'path' in changes[0]
          ? String((changes[0] as { path?: unknown }).path ?? '')
          : 'workspace';
      if (isStart) {
        result.chunks.push({ kind: 'tool_start', callId, verb: 'Edit', arg: firstPath });
      } else {
        result.chunks.push({
          kind: 'tool_end',
          callId,
          meta: `${changes.length || 1} file(s)`,
          ok: item.status !== 'failed',
        });
      }
      return result;
    }

    if (rawType === 'mcpToolCall' || rawType === 'mcp_tool_call') {
      const verb =
        typeof item.tool === 'string'
          ? item.tool
          : typeof item.name === 'string'
            ? item.name
            : 'MCP';
      if (isStart) {
        result.chunks.push({
          kind: 'tool_start',
          callId,
          verb,
          arg: summarizeToolArgs(item.arguments),
        });
      } else {
        result.chunks.push({
          kind: 'tool_end',
          callId,
          out: typeof item.result === 'string' ? item.result.slice(0, 4000) : undefined,
          ok: item.status !== 'failed',
        });
      }
      return result;
    }

    if (rawType === 'plan' || rawType === 'todoList' || rawType === 'todo_list') {
      const rawItems = Array.isArray(item.items) ? item.items : [];
      const planItems: PlanStep[] = rawItems
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((x): PlanStep => ({
          text: String(x.text ?? x.step ?? ''),
          status:
            x.completed === true || x.status === 'completed'
              ? 'done'
              : x.in_progress === true || x.status === 'in_progress'
                ? 'run'
                : 'todo',
        }))
        .filter((s) => s.text.length > 0);
      if (planItems.length > 0) {
        result.chunks.push({ kind: 'plan', items: planItems });
      }
      return result;
    }
  }

  if (method === 'thread/tokenUsage/updated' || method === 'turn/completed') {
    const turnObj =
      params.turn && typeof params.turn === 'object'
        ? (params.turn as Record<string, unknown>)
        : undefined;
    const usageSource =
      (params.tokenUsage && typeof params.tokenUsage === 'object'
        ? (params.tokenUsage as Record<string, unknown>)
        : undefined) ??
      (params.usage && typeof params.usage === 'object'
        ? (params.usage as Record<string, unknown>)
        : undefined) ??
      (turnObj?.usage && typeof turnObj.usage === 'object'
        ? (turnObj.usage as Record<string, unknown>)
        : undefined);

    const lastUsage =
      usageSource?.last && typeof usageSource.last === 'object'
        ? (usageSource.last as Record<string, unknown>)
        : usageSource?.total && typeof usageSource.total === 'object'
          ? (usageSource.total as Record<string, unknown>)
          : usageSource;

    if (lastUsage) {
      const input = Number(lastUsage.inputTokens ?? lastUsage.input_tokens ?? 0);
      const cache = Number(
        lastUsage.cachedInputTokens ?? lastUsage.cached_input_tokens ?? lastUsage.cachedTokens ?? 0,
      );
      const output = Number(lastUsage.outputTokens ?? lastUsage.output_tokens ?? 0);
      if (input > 0 || output > 0) {
        result.usage = { input, cache, output };
      }
    }

    if (method === 'turn/completed') {
      result.turnCompleted = true;
      const status = typeof turnObj?.status === 'string' ? turnObj.status : typeof params.status === 'string' ? params.status : '';
      if (status === 'failed' || turnObj?.error || params.error) {
        const errObj = (turnObj?.error ?? params.error) as Record<string, unknown> | string | undefined;
        const msg =
          typeof errObj === 'string'
            ? errObj
            : typeof errObj?.message === 'string'
              ? errObj.message
              : 'Codex app-server turn failed';
        result.errorMessage = msg;
        result.chunks.push({ kind: 'error', message: msg, code: 'CODEX_TURN_ERROR' });
      }
    }
    return result;
  }

  if (method === 'turn/failed' || method === 'error') {
    const errObj =
      params.error && typeof params.error === 'object'
        ? (params.error as Record<string, unknown>)
        : undefined;
    const msg =
      (typeof params.message === 'string' && params.message) ||
      (typeof errObj?.message === 'string' && errObj.message) ||
      'Codex app-server error';
    result.errorMessage = msg;
    result.chunks.push({ kind: 'error', message: msg, code: 'CODEX_APP_SERVER_ERROR' });
    result.turnCompleted = true;
  }

  return result;
}

export function buildCodexAppServerTurnParams(
  req: CliTurnRequest,
  threadId: string,
): Record<string, unknown> {
  const fullPrompt = composePromptWithContext(req, { includeSystemPrompt: true });
  const mappedModel = mapModelAliasToCliModel('codex', req.model);
  const effort = mapCodexEffort(req.effort);

  const params: Record<string, unknown> = {
    threadId,
    input: [{ type: 'text', text: fullPrompt }],
  };
  if (mappedModel) {
    params.model = mappedModel;
  }
  if (effort) {
    params.effort = effort;
  }
  return params;
}

export function buildCodexCliArgs(
  req: CliTurnRequest,
  useStdinPrompt = false,
): { args: string[]; stdinPrompt?: string } {
  const fullPrompt = composePromptWithContext(req, { includeSystemPrompt: true });
  const args: string[] = ['exec', '--json', '--cd', req.cwd];

  const mappedModel = mapModelAliasToCliModel('codex', req.model);
  if (mappedModel) {
    args.push('--model', mappedModel);
  }
  const codexEffort = mapCodexEffort(req.effort);
  if (codexEffort) {
    args.push('-c', `model_reasoning_effort=${codexEffort}`);
  }
  if (req.sandbox !== 'none') {
    args.push('--sandbox', req.sandbox);
  }

  if (useStdinPrompt || fullPrompt.length > 6000) {
    args.push('-');
    return { args, stdinPrompt: fullPrompt };
  }

  args.push(fullPrompt);
  return { args };
}

/**
 * Official OpenAI Codex BYOS CLI adapter.
 * Primary protocol: `codex app-server` JSON-RPC 2.0 over stdio (matching T3 Code).
 * Automatic fallback: `codex exec --json` if `codex app-server` fails handshake or exits immediately.
 */
export class CodexCliDriver implements CliProviderAdapter {
  readonly provider = 'codex' as const;
  private readonly binaryName: string;
  private readonly appServerArgs: string[];
  private readonly execArgsPrefix: string[];
  private readonly disableAppServer: boolean;
  private readonly prices?: Record<string, ModelPrice>;

  constructor(options: CodexCliDriverOptions = {}) {
    this.binaryName = options.binaryName ?? 'codex';
    this.appServerArgs = options.appServerArgs ?? ['app-server'];
    this.execArgsPrefix = options.execArgsPrefix ?? [];
    this.disableAppServer = options.disableAppServer === true;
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

    if (!this.disableAppServer) {
      const appServerOutcome = await this.runViaAppServer(caps.binaryPath, req, onChunk, signal);
      if (appServerOutcome.kind === 'result') {
        return appServerOutcome.result;
      }
      // Handshake failed before emitting any chunks — fall back cleanly to `codex exec --json`
      if (signal?.aborted) {
        const msg = '任务已取消';
        onChunk({ kind: 'error', message: msg, code: 'ABORTED' });
        onChunk({ kind: 'done', exitCode: 130 });
        return { ok: false, text: '', exitCode: 130, error: msg };
      }
    }

    return this.runViaExecJson(caps.binaryPath, req, onChunk, signal);
  }

  private async runViaAppServer(
    binaryPath: string,
    req: CliTurnRequest,
    onChunk: (chunk: CliStreamChunk) => void,
    signal?: AbortSignal,
  ): Promise<{ kind: 'result'; result: CliTurnResult } | { kind: 'fallback'; reason: string }> {
    const startMs = Date.now();
    let firstTokenMs: number | undefined;
    let threadId: string | undefined;
    let turnId: string | undefined;
    let streamedText = '';
    let hasStreamedTextDeltas = false;
    let hasStreamedThinkingDeltas = false;
    let emittedAnyChunk = false;
    let handshakeDone = false;
    let settled = false;
    let usageRaw: ParsedCodexEvent['usage'];
    let errorMessage: string | undefined;

    const spawned = spawnCliProcess(binaryPath, this.appServerArgs, {
      cwd: req.cwd,
      env: req.env,
      signal,
      timeoutMs: req.timeoutMs,
    });

    const stderrChunks: string[] = [];
    let nextId = 1;
    const pending = new Map<
      number,
      { resolve: (val: Record<string, unknown>) => void; reject: (err: Error) => void }
    >();

    let resolveTurnDone!: () => void;
    let rejectTurnDone!: (err: Error) => void;
    const turnDonePromise = new Promise<void>((resolve, reject) => {
      resolveTurnDone = resolve;
      rejectTurnDone = reject;
    });
    // Prevent unhandled rejection if handshake fails before `await turnDonePromise` is reached
    turnDonePromise.catch(() => {});

    const writeMsg = (payload: Record<string, unknown>): void => {
      if (spawned.child.stdin && !spawned.child.stdin.destroyed) {
        spawned.child.stdin.write(`${JSON.stringify(payload)}\n`, 'utf8');
      }
    };

    const sendRequest = (
      method: string,
      params?: Record<string, unknown>,
    ): Promise<Record<string, unknown>> => {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        writeMsg({ jsonrpc: '2.0', id, method, params });
      });
    };

    const rejectAll = (err: Error): void => {
      for (const [, waiter] of pending) waiter.reject(err);
      pending.clear();
      if (!settled) {
        rejectTurnDone(err);
      }
    };

    const onAbortNotify = (): void => {
      if (threadId && turnId) {
        writeMsg({
          jsonrpc: '2.0',
          id: nextId++,
          method: 'turn/interrupt',
          params: { threadId, turnId },
        });
      }
      rejectAll(new Error('任务已取消'));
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

      if (typeof msg.id === 'number' && !msg.method && pending.has(msg.id)) {
        const waiter = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.error) {
          waiter.reject(new Error(msg.error.message ?? `Codex RPC error ${msg.error.code ?? ''}`));
        } else {
          waiter.resolve(msg.result ?? {});
        }
        return;
      }

      // Bidirectional server-to-client approval requests (NEVER block!)
      if (msg.id !== undefined && msg.id !== null && typeof msg.method === 'string') {
        if (/approval|approve/i.test(msg.method)) {
          const decision = req.sandbox === 'read-only' ? 'decline' : 'accept';
          writeMsg({
            jsonrpc: '2.0',
            id: msg.id,
            result: { decision },
          });
        } else {
          writeMsg({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32601, message: 'Method not supported by client' },
          });
        }
        return;
      }

      if (typeof msg.method === 'string') {
        const parsed = parseCodexAppServerNotification(msg.method, msg.params ?? {});
        if (parsed.usage) {
          usageRaw = parsed.usage;
        }
        if (parsed.errorMessage) {
          errorMessage = parsed.errorMessage;
        }

        for (const chunk of parsed.chunks) {
          if (chunk.kind === 'text' && chunk.delta) {
            hasStreamedTextDeltas = true;
            streamedText += chunk.text;
          } else if (chunk.kind === 'text' && !chunk.delta) {
            if (hasStreamedTextDeltas) continue;
            streamedText = chunk.text;
          } else if (chunk.kind === 'thinking') {
            if (msg.method === 'item/completed' && hasStreamedThinkingDeltas) continue;
            if (msg.method.includes('Delta')) hasStreamedThinkingDeltas = true;
          }

          if (!firstTokenMs && (chunk.kind === 'text' || chunk.kind === 'thinking')) {
            firstTokenMs = Date.now();
          }
          emittedAnyChunk = true;
          onChunk(chunk);
        }

        if (parsed.turnCompleted) {
          resolveTurnDone();
        }
      }
    });

    spawned.child.stdout?.on('data', (buf: Buffer) => splitter.push(buf));
    spawned.child.stderr?.on('data', (buf: Buffer) => stderrChunks.push(buf.toString('utf8')));
    spawned.child.on('error', (err) => rejectAll(err));
    spawned.child.on('close', (code) => {
      splitter.flush();
      if (!settled) {
        const detail = stderrChunks.join('').trim();
        rejectAll(new Error(detail || `codex app-server exited with code ${code ?? 1}`));
      }
    });

    try {
      // 1. Handshake: initialize -> initialized
      await sendRequest('initialize', {
        clientInfo: { name: 'dynamicode', version: '0.1.3' },
        capabilities: {},
      });
      writeMsg({ jsonrpc: '2.0', method: 'initialized', params: {} });
      handshakeDone = true;

      // 2. Start or resume thread
      const mappedModel = mapModelAliasToCliModel('codex', req.model);
      const approvalPolicy = req.sandbox === 'danger-full-access' ? 'never' : 'on-request';
      let threadRes: Record<string, unknown>;
      if (req.resumeSessionId) {
        try {
          threadRes = await sendRequest('thread/resume', {
            threadId: req.resumeSessionId,
            cwd: req.cwd,
          });
        } catch {
          threadRes = await sendRequest('thread/start', {
            cwd: req.cwd,
            model: mappedModel || undefined,
            approvalPolicy,
            sandbox: req.sandbox !== 'none' ? req.sandbox : undefined,
          });
        }
      } else {
        threadRes = await sendRequest('thread/start', {
          cwd: req.cwd,
          model: mappedModel || undefined,
          approvalPolicy,
          sandbox: req.sandbox !== 'none' ? req.sandbox : undefined,
        });
      }

      const threadObj =
        threadRes.thread && typeof threadRes.thread === 'object'
          ? (threadRes.thread as Record<string, unknown>)
          : undefined;
      threadId =
        (typeof threadRes.threadId === 'string' && threadRes.threadId) ||
        (typeof threadObj?.id === 'string' && threadObj.id) ||
        req.sessionId;

      // 3. Start turn with model + effort
      const turnRes = await sendRequest(
        'turn/start',
        buildCodexAppServerTurnParams(req, threadId),
      );
      const turnObj =
        turnRes.turn && typeof turnRes.turn === 'object'
          ? (turnRes.turn as Record<string, unknown>)
          : undefined;
      turnId =
        (typeof turnRes.turnId === 'string' && turnRes.turnId) ||
        (typeof turnObj?.id === 'string' && turnObj.id) ||
        undefined;

      // 4. Wait for turn/completed (or turn/failed) notification
      await turnDonePromise;

      settled = true;
      const endMs = Date.now();
      const usage = usageRaw
        ? buildUsageSummary({
            startMs,
            firstTokenMs,
            endMs,
            input: usageRaw.input,
            cache: usageRaw.cache,
            output: usageRaw.output,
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

      onChunk({ kind: 'done', providerSessionId: threadId, exitCode: errorMessage ? 1 : 0 });
      return {
        kind: 'result',
        result: {
          ok: !errorMessage,
          text: streamedText,
          providerSessionId: threadId,
          exitCode: errorMessage ? 1 : 0,
          usage,
          error: errorMessage,
        },
      };
    } catch (err) {
      settled = true;
      const reason = err instanceof Error ? err.message : String(err);

      // Clean fallback to `codex exec --json` when `app-server` isn't supported / fails handshake
      if (!handshakeDone && !emittedAnyChunk && !spawned.wasAborted() && !spawned.wasTimedOut()) {
        return { kind: 'fallback', reason };
      }

      const message = spawned.wasAborted()
        ? '任务已取消'
        : spawned.wasTimedOut()
          ? `codex app-server 执行超时 (${req.timeoutMs}ms)`
          : reason;
      const code = spawned.wasAborted()
        ? 'ABORTED'
        : spawned.wasTimedOut()
          ? 'TIMEOUT'
          : 'CODEX_APP_SERVER_ERROR';
      onChunk({ kind: 'error', message, code });
      onChunk({ kind: 'done', providerSessionId: threadId, exitCode: 1 });
      return {
        kind: 'result',
        result: {
          ok: false,
          text: streamedText,
          providerSessionId: threadId,
          exitCode: 1,
          error: message,
        },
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

  private async runViaExecJson(
    binaryPath: string,
    req: CliTurnRequest,
    onChunk: (chunk: CliStreamChunk) => void,
    signal?: AbortSignal,
  ): Promise<CliTurnResult> {
    const { args: execArgs, stdinPrompt } = buildCodexCliArgs(req);
    const args = [...this.execArgsPrefix, ...execArgs];
    const startMs = Date.now();
    let firstTokenMs: number | undefined;
    let providerSessionId: string | undefined;
    let finalText = '';
    let errorMessage: string | undefined;
    let usageRaw: ParsedCodexEvent['usage'];

    const spawned = spawnCliProcess(binaryPath, args, {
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
          const parsed = parseCodexStreamEvent(parsedJson);
          if (parsed.providerSessionId) {
            providerSessionId = parsed.providerSessionId;
          }
          if (parsed.usage) {
            usageRaw = parsed.usage;
          }
          if (parsed.errorMessage) {
            errorMessage = parsed.errorMessage;
          }
          if (parsed.assistantText) {
            finalText = parsed.assistantText;
          }
          for (const chunk of parsed.chunks) {
            if (!firstTokenMs && (chunk.kind === 'text' || chunk.kind === 'thinking')) {
              firstTokenMs = Date.now();
            }
            onChunk(chunk);
          }
        } catch {
          if (!firstTokenMs) firstTokenMs = Date.now();
          finalText += `${trimmed}\n`;
          onChunk({ kind: 'text', text: `${trimmed}\n`, delta: true });
        }
      };

      const splitter = createLineSplitter(handleLine);
      spawned.child.stdout?.on('data', (buf: Buffer) => splitter.push(buf));
      spawned.child.stderr?.on('data', (buf: Buffer) => {
        stderrChunks.push(buf.toString('utf8'));
      });

      if (stdinPrompt !== undefined) {
        spawned.child.stdin?.write(stdinPrompt, 'utf8');
      }
      spawned.child.stdin?.end();

      spawned.child.on('error', (err) => {
        spawned.dispose();
        const msg = `启动 codex CLI 失败: ${err.message}`;
        onChunk({ kind: 'error', message: msg, code: 'SPAWN_ERROR' });
        resolve({ ok: false, text: finalText, error: msg });
      });

      spawned.child.on('close', (code) => {
        splitter.flush();
        spawned.dispose();
        const endMs = Date.now();
        const exitCode = typeof code === 'number' ? code : 1;

        const usage = usageRaw
          ? buildUsageSummary({
              startMs,
              firstTokenMs,
              endMs,
              input: usageRaw.input,
              cache: usageRaw.cache,
              output: usageRaw.output,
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
          resolve({ ok: false, text: finalText, providerSessionId, exitCode, usage, error: msg });
          return;
        }

        if (spawned.wasTimedOut()) {
          const msg = `codex CLI 执行超时 (${req.timeoutMs}ms)`;
          onChunk({ kind: 'error', message: msg, code: 'TIMEOUT' });
          onChunk({ kind: 'done', providerSessionId, exitCode });
          resolve({ ok: false, text: finalText, providerSessionId, exitCode, usage, error: msg });
          return;
        }

        if (exitCode !== 0 && !errorMessage) {
          const stderrText = stderrChunks.join('').trim();
          errorMessage = stderrText || `codex CLI exited with code ${exitCode}`;
          onChunk({ kind: 'error', message: errorMessage, code: 'NON_ZERO_EXIT' });
        }

        onChunk({ kind: 'done', providerSessionId, exitCode });
        resolve({
          ok: exitCode === 0 && !errorMessage,
          text: finalText,
          providerSessionId,
          exitCode,
          usage,
          error: errorMessage,
        });
      });
    });
  }
}
