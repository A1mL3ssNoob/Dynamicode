import {
  DYNAMICODE_VERSION,
  type CliProviderAdapter,
  type CliProviderCapabilities,
  type CliSteerInput,
  type CliStreamChunk,
  type CliTurnAttachment,
  type CliTurnRequest,
  type CliTurnResult,
  type ModelPrice,
  type PlanStep,
  type SandboxMode,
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

export interface CodexCliDriverOptions {
  binaryName?: string;
  /** Override `codex app-server` arguments (useful for mock stdio app-server tests) */
  appServerArgs?: string[];
  /** Override `codex exec` prefix arguments (useful for mock exec fallback tests) */
  execArgsPrefix?: string[];
  /** Disable app-server and go straight to `codex exec --json` if explicitly desired */
  disableAppServer?: boolean;
  /** Enable shared multi-thread `codex app-server` pool (defaults to true for real `codex` CLI) */
  enablePool?: boolean;
  /** Idle eviction TTL in ms for warm `codex app-server` processes (default: 10 minutes) */
  idleTtlMs?: number;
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

const CODEX_POOL_IDLE_TTL_MS = 10 * 60_000;
const CODEX_INIT_TIMEOUT_MS = 30_000;
const CODEX_SPEED_ENV: Record<string, string> = {
  CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'dynamicode',
};

function isEnoentError(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === 'ENOENT',
  );
}

/**
 * Map Dynamicode ReasoningEffort to official Codex effort level (`max` -> `xhigh`).
 */
export function mapCodexEffort(effort?: CliTurnRequest['effort']): string | undefined {
  if (!effort || effort === 'none') return undefined;
  return effort === 'max' ? 'xhigh' : effort;
}

/**
 * Build distinct Codex app-server approval response payload per server-to-client method name.
 */
export function buildCodexApprovalResponse(
  method: string,
  params: Record<string, unknown>,
  sandbox: SandboxMode,
): Record<string, unknown> {
  const allow = sandbox !== 'read-only';
  if (method === 'execCommandApproval' || method === 'applyPatchApproval') {
    return { reviewDecision: allow ? 'approved' : 'denied' };
  }
  if (method === 'item/permissions/requestApproval') {
    return {
      permissions: allow ? (params.permissions ?? {}) : {},
      scope: 'turn',
    };
  }
  // `item/commandExecution/requestApproval` & `item/fileChange/requestApproval`
  return { decision: allow ? 'accept' : 'decline' };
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
      const normalized = normalizeToolActivity({
        rawName: 'command_execution',
        input: { command: item.command },
      });
      const out = typeof item.aggregated_output === 'string' ? item.aggregated_output : undefined;
      const exitCode = typeof item.exit_code === 'number' ? item.exit_code : undefined;

      if (type === 'item.started') {
        result.chunks.push({
          kind: 'tool_start',
          callId,
          verb: normalized.verb,
          arg: normalized.arg,
        });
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
      const normalized = normalizeToolActivity({
        rawName: 'mcp_tool_call',
        input: { ToolName: toolName, Arguments: item.arguments },
      });
      if (type === 'item.started') {
        result.chunks.push({
          kind: 'tool_start',
          callId,
          verb: normalized.verb,
          arg: normalized.arg,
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
        .map((x): PlanStep => ({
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
 * Preserves whitespace/newlines in thinking deltas when `thinkingFilter` is provided!
 */
export function parseCodexAppServerNotification(
  method: string,
  params: Record<string, unknown> = {},
  thinkingFilter?: ReturnType<typeof createThinkingDeltaFilter>,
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
    const accepted = thinkingFilter
      ? thinkingFilter.accept(delta)
      : delta.trim().length > 0
        ? delta
        : undefined;
    if (accepted !== undefined) {
      result.chunks.push({ kind: 'thinking', text: accepted });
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
      const normalized = normalizeToolActivity({
        rawName: 'command_execution',
        input: { command: item.command },
      });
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
        result.chunks.push({
          kind: 'tool_start',
          callId,
          verb: normalized.verb,
          arg: normalized.arg,
        });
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
      const toolName =
        typeof item.tool === 'string'
          ? item.tool
          : typeof item.name === 'string'
            ? item.name
            : 'MCP';
      const normalized = normalizeToolActivity({
        rawName: 'mcp_tool_call',
        input: { ToolName: toolName, Arguments: item.arguments },
      });
      if (isStart) {
        result.chunks.push({
          kind: 'tool_start',
          callId,
          verb: normalized.verb,
          arg: normalized.arg,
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
      const status =
        typeof turnObj?.status === 'string'
          ? turnObj.status
          : typeof params.status === 'string'
            ? params.status
            : '';
      if (status === 'failed' || turnObj?.error || params.error) {
        const errObj = (turnObj?.error ?? params.error) as
          | Record<string, unknown>
          | string
          | undefined;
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

export function buildCodexThreadParams(
  req: CliTurnRequest,
  threadId?: string,
): Record<string, unknown> {
  const mappedModel = mapModelAliasToCliModel('codex', req.model);
  const reasoningEffort = mapCodexEffort(req.effort);
  const approvalPolicy = req.sandbox === 'danger-full-access' ? 'never' : 'on-request';

  const params: Record<string, unknown> = {
    cwd: req.cwd,
    approvalPolicy,
  };
  if (threadId) params.threadId = threadId;
  if (mappedModel) params.model = mappedModel;
  if (reasoningEffort) params.reasoningEffort = reasoningEffort;
  if (req.sandbox !== 'none') params.sandbox = req.sandbox;
  if (req.systemPrompt?.trim()) params.developerInstructions = req.systemPrompt.trim();
  return params;
}

export type CodexTurnInputItem =
  | { type: 'text'; text: string }
  | { type: 'localImage'; path: string }
  | { type: 'image'; url: string };

/**
 * Build native multimodal `turn/start` params for `codex app-server`.
 * Uses `{ type: 'localImage', path }` when an image attachment has a local path, or
 * `{ type: 'image', url: 'data:<mimeType>;base64,<data>' }` when provided inline.
 */
export async function buildCodexAppServerTurnParamsAsync(
  req: CliTurnRequest,
  threadId: string,
): Promise<Record<string, unknown>> {
  const basePrompt = composePromptWithContext(req, { includeSystemPrompt: false });
  const mappedModel = mapModelAliasToCliModel('codex', req.model);
  const effort = mapCodexEffort(req.effort);

  const mediaItems: Array<{ type: 'localImage'; path: string } | { type: 'image'; url: string }> =
    [];
  const fallbackAttachments: CliTurnAttachment[] = [];

  for (const att of req.attachments ?? []) {
    const isImage = att.kind === 'image' || /^image\//i.test(att.mimeType);
    if (isImage) {
      if (att.path && att.path.trim().length > 0) {
        mediaItems.push({ type: 'localImage', path: att.path.trim() });
        continue;
      }
      const resolved = await resolveAttachmentImageBase64(att);
      if (resolved) {
        mediaItems.push({
          type: 'image',
          url: `data:${resolved.mimeType};base64,${resolved.data}`,
        });
        continue;
      }
    }
    fallbackAttachments.push(att);
  }

  const fallbackNotes = formatAttachmentFallbackNotes(fallbackAttachments, { includeImages: true });
  const trimmed = basePrompt.trim();
  const baseText =
    trimmed.length > 0
      ? trimmed
      : mediaItems.length > 0 || fallbackNotes.length > 0
        ? '请查看附带的图片/文件。'
        : basePrompt;
  const finalText = fallbackNotes ? `${baseText}\n\n${fallbackNotes}` : baseText;

  const input: CodexTurnInputItem[] = [{ type: 'text', text: finalText }, ...mediaItems];

  const params: Record<string, unknown> = {
    threadId,
    input,
  };
  if (mappedModel) {
    params.model = mappedModel;
  }
  if (effort) {
    params.effort = effort;
  }
  return params;
}

export function buildCodexAppServerTurnParams(
  req: CliTurnRequest,
  threadId: string,
): Record<string, unknown> {
  // System prompt is passed via `developerInstructions` on thread/start & thread/resume
  const basePrompt = composePromptWithContext(req, { includeSystemPrompt: false });
  const mappedModel = mapModelAliasToCliModel('codex', req.model);
  const effort = mapCodexEffort(req.effort);

  const mediaItems: Array<{ type: 'localImage'; path: string } | { type: 'image'; url: string }> =
    [];
  const fallbackAttachments: CliTurnAttachment[] = [];

  for (const att of req.attachments ?? []) {
    const isImage = att.kind === 'image' || /^image\//i.test(att.mimeType);
    if (isImage && att.path && att.path.trim().length > 0) {
      mediaItems.push({ type: 'localImage', path: att.path.trim() });
    } else if (isImage && att.dataBase64 && att.dataBase64.trim().length > 0) {
      const raw = att.dataBase64.trim();
      const url = raw.startsWith('data:')
        ? raw
        : `data:${att.mimeType || 'image/png'};base64,${raw}`;
      mediaItems.push({ type: 'image', url });
    } else {
      fallbackAttachments.push(att);
    }
  }

  const fallbackNotes = formatAttachmentFallbackNotes(fallbackAttachments, { includeImages: true });
  const trimmed = basePrompt.trim();
  const baseText =
    trimmed.length > 0
      ? trimmed
      : mediaItems.length > 0 || fallbackNotes.length > 0
        ? '请查看附带的图片/文件。'
        : basePrompt;
  const finalText = fallbackNotes ? `${baseText}\n\n${fallbackNotes}` : baseText;

  const params: Record<string, unknown> = {
    threadId,
    input: [{ type: 'text', text: finalText }, ...mediaItems],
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
  const basePrompt = composePromptWithContext(req, { includeSystemPrompt: true });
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

  const fallbackAttachments: CliTurnAttachment[] = [];
  for (const att of req.attachments ?? []) {
    const isImage = att.kind === 'image' || /^image\//i.test(att.mimeType);
    if (isImage && att.path && att.path.trim().length > 0) {
      args.push('-i', att.path.trim());
    } else {
      fallbackAttachments.push(att);
    }
  }

  const fallbackNotes = formatAttachmentFallbackNotes(fallbackAttachments, { includeImages: true });
  const fullPrompt = fallbackNotes
    ? `${basePrompt.trim() || '请查看附带的图片/文件。'}\n\n${fallbackNotes}`
    : basePrompt;

  if (useStdinPrompt || fullPrompt.length > 6000) {
    args.push('-');
    return { args, stdinPrompt: fullPrompt };
  }

  args.push(fullPrompt);
  return { args };
}

interface CodexTurnSubscription {
  sandbox: SandboxMode;
  onNotification: (method: string, params: Record<string, unknown>) => void;
  onFatalExit: (err: Error) => void;
}

/**
 * Shared warm `codex app-server` JSON-RPC 2.0 runtime multiplexing multiple threads
 * per `(binaryPath, cwd)` (10-minute idle eviction).
 */
class WarmCodexAppServerRuntime implements PoolableRuntime {
  private readonly spawned: SpawnedCliHandle;
  private readonly pending = new Map<
    number,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }
  >();
  private readonly threadListeners = new Map<string, CodexTurnSubscription>();
  private fallbackListener?: CodexTurnSubscription;
  private readonly stderrChunks: string[] = [];
  private nextId = 1;
  private alive = true;
  private disposed = false;
  initialized = false;

  constructor(
    binaryPath: string,
    args: string[],
    cwd: string,
    env?: Record<string, string>,
  ) {
    this.spawned = spawnCliProcess(binaryPath, args, {
      cwd,
      env: { ...CODEX_SPEED_ENV, ...(env ?? {}) },
    });

    const splitter = createLineSplitter((line) => this.handleLine(line));
    this.spawned.child.stdout?.on('data', (buf: Buffer) => splitter.push(buf));
    this.spawned.child.stderr?.on('data', (buf: Buffer) => {
      this.stderrChunks.push(buf.toString('utf8'));
    });

    this.spawned.child.on('error', (err) => {
      this.alive = false;
      if (isEnoentError(err)) {
        invalidateCliCache('codex');
      }
      this.failAll(err);
    });

    this.spawned.child.on('close', (code) => {
      splitter.flush();
      this.alive = false;
      const detail = this.stderrChunks.join('').trim();
      this.failAll(new Error(detail || `codex app-server exited with code ${code ?? 1}`));
    });
  }

  isAlive(): boolean {
    return this.alive && !this.disposed && this.spawned.child.exitCode === null;
  }

  writeMsg(payload: Record<string, unknown>): void {
    if (this.spawned.child.stdin && !this.spawned.child.stdin.destroyed) {
      this.spawned.child.stdin.write(`${JSON.stringify(payload)}\n`, 'utf8');
    }
  }

  sendRequest(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<Record<string, unknown>> {
    if (!this.isAlive()) {
      return Promise.reject(new Error('codex app-server 进程已退出'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
      };
      if (timeoutMs && timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`codex app-server ${method} 超时 (${timeoutMs}ms)`));
        }, timeoutMs);
        timer.unref();
      }
      this.pending.set(id, {
        resolve: (v) => {
          cleanup();
          resolve(v);
        },
        reject: (e) => {
          cleanup();
          reject(e);
        },
      });
      this.writeMsg({ jsonrpc: '2.0', id, method, params });
    });
  }

  async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    await this.sendRequest(
      'initialize',
      {
        clientInfo: { name: 'dynamicode', version: DYNAMICODE_VERSION },
        capabilities: {
          experimentalApi: true,
          optOutNotificationMethods: ['turn/diff/updated'],
        },
      },
      CODEX_INIT_TIMEOUT_MS,
    );
    this.writeMsg({ jsonrpc: '2.0', method: 'initialized', params: {} });
    this.initialized = true;
  }

  registerThreadListener(threadId: string, sub: CodexTurnSubscription): () => void {
    this.threadListeners.set(threadId, sub);
    this.fallbackListener = sub;
    return () => {
      if (this.threadListeners.get(threadId) === sub) {
        this.threadListeners.delete(threadId);
      }
      if (this.fallbackListener === sub) {
        this.fallbackListener = Array.from(this.threadListeners.values()).slice(-1)[0];
      }
    };
  }

  sendInterrupt(threadId: string, turnId?: string): void {
    this.writeMsg({
      jsonrpc: '2.0',
      id: this.nextId++,
      method: 'turn/interrupt',
      params: turnId ? { threadId, turnId } : { threadId },
    });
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

  private resolveThreadListener(params: Record<string, unknown>): CodexTurnSubscription | undefined {
    const tid =
      (typeof params.threadId === 'string' && params.threadId) ||
      (typeof params.thread_id === 'string' && params.thread_id) ||
      (params.turn && typeof params.turn === 'object' && typeof (params.turn as Record<string, unknown>).threadId === 'string'
        ? String((params.turn as Record<string, unknown>).threadId)
        : undefined);
    if (tid && this.threadListeners.has(tid)) {
      return this.threadListeners.get(tid);
    }
    return this.fallbackListener;
  }

  private failAll(err: Error): void {
    for (const [, waiter] of this.pending) waiter.reject(err);
    this.pending.clear();
    for (const sub of new Set(this.threadListeners.values())) {
      sub.onFatalExit(err);
    }
    this.threadListeners.clear();
    this.fallbackListener = undefined;
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(trimmed) as JsonRpcMessage;
    } catch {
      return;
    }

    if (typeof msg.id === 'number' && !msg.method && this.pending.has(msg.id)) {
      const waiter = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      if (msg.error) {
        waiter.reject(new Error(msg.error.message ?? `Codex RPC error ${msg.error.code ?? ''}`));
      } else {
        waiter.resolve(msg.result ?? {});
      }
      return;
    }

    // Bidirectional server-to-client approval requests (NEVER block!)
    if (msg.id !== undefined && msg.id !== null && typeof msg.method === 'string') {
      const params = msg.params ?? {};
      const listener = this.resolveThreadListener(params);
      const sandbox = listener?.sandbox ?? 'workspace-write';

      if (/approval|approve/i.test(msg.method)) {
        this.writeMsg({
          jsonrpc: '2.0',
          id: msg.id,
          result: buildCodexApprovalResponse(msg.method, params, sandbox),
        });
      } else {
        this.writeMsg({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: 'Method not supported by client' },
        });
      }
      return;
    }

    if (typeof msg.method === 'string') {
      const params = msg.params ?? {};
      const listener = this.resolveThreadListener(params);
      listener?.onNotification(msg.method, params);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.alive = false;
    this.failAll(new Error('codex app-server runtime disposed'));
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
 * Official OpenAI Codex BYOS CLI adapter.
 * Primary protocol: shared persistent multi-thread `codex app-server` JSON-RPC 2.0 over stdio
 * (10-minute idle eviction per `(binaryPath, cwd)`).
 * Automatic fallback: `codex exec --json` if `codex app-server` fails handshake or exits immediately.
 */
export class CodexCliDriver implements CliProviderAdapter {
  readonly provider = 'codex' as const;
  private readonly binaryName: string;
  private readonly appServerArgs: string[];
  private readonly execArgsPrefix: string[];
  private readonly disableAppServer: boolean;
  private readonly enablePool: boolean;
  private readonly pool: WarmSessionPool<WarmCodexAppServerRuntime>;
  private prices?: Record<string, ModelPrice>;

  constructor(options: CodexCliDriverOptions = {}) {
    this.binaryName = options.binaryName ?? 'codex';
    this.appServerArgs = options.appServerArgs ?? ['app-server'];
    this.execArgsPrefix = options.execArgsPrefix ?? [];
    this.disableAppServer = options.disableAppServer === true;
    this.enablePool =
      options.enablePool ?? (this.binaryName === 'codex' && options.appServerArgs === undefined);
    this.pool = new WarmSessionPool<WarmCodexAppServerRuntime>(
      options.idleTtlMs ?? CODEX_POOL_IDLE_TTL_MS,
    );
    this.prices = options.prices;
  }

  updatePrices(prices: Record<string, ModelPrice>): void {
    this.prices = prices;
  }

  dispose(): void {
    this.pool.disposeAll();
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

    if (!this.disableAppServer) {
      const appServerOutcome = await this.runViaAppServer(caps.binaryPath, req, onChunk, signal);
      if (appServerOutcome.kind === 'result') {
        return appServerOutcome.result;
      }
      if (signal?.aborted) {
        const msg = '任务已取消';
        onChunk({ kind: 'error', message: msg, code: 'ABORTED' });
        onChunk({ kind: 'done', exitCode: 130 });
        return { ok: false, text: '', exitCode: 130, error: msg };
      }
    }

    return this.runViaExecJson(caps.binaryPath, req, onChunk, signal);
  }

  private readonly steerable = new Map<string, (input: CliSteerInput) => Promise<boolean>>();

  async steer(sessionId: string, input: CliSteerInput): Promise<boolean> {
    return (await this.steerable.get(sessionId)?.(input)) ?? false;
  }

  private async runViaAppServer(
    binaryPath: string,
    req: CliTurnRequest,
    onChunk: (chunk: CliStreamChunk) => void,
    signal?: AbortSignal,
  ): Promise<{ kind: 'result'; result: CliTurnResult } | { kind: 'fallback'; reason: string }> {
    const poolKey = `${binaryPath}\0${req.cwd}`;
    let runtime = this.enablePool ? this.pool.get(poolKey) : undefined;
    let isFresh = false;

    if (!runtime) {
      runtime = new WarmCodexAppServerRuntime(binaryPath, this.appServerArgs, req.cwd, req.env);
      isFresh = true;
    } else {
      this.pool.touch(poolKey);
    }

    const startMs = Date.now();
    let firstTokenMs: number | undefined;
    let threadId: string | undefined;
    let turnId: string | undefined;
    let streamedText = '';
    let hasStreamedTextDeltas = false;
    let hasStreamedThinkingDeltas = false;
    let emittedAnyChunk = false;
    let handshakeDone = runtime.initialized;
    let aborted = false;
    let timedOut = false;
    let usageRaw: ParsedCodexEvent['usage'];
    let errorMessage: string | undefined;

    const thinkingFilter = createThinkingDeltaFilter();

    let resolveTurnDone!: () => void;
    let rejectTurnDone!: (err: Error) => void;
    const turnDonePromise = new Promise<void>((resolve, reject) => {
      resolveTurnDone = resolve;
      rejectTurnDone = reject;
    });
    turnDonePromise.catch(() => {});

    let unregisterListener = () => {};

    const onAbort = (): void => {
      aborted = true;
      if (threadId) {
        runtime!.sendInterrupt(threadId, turnId);
      }
      setTimeout(() => {
        rejectTurnDone(new Error('任务已取消'));
      }, 250).unref();
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const clearTurnTimeout = runtime.attachTurnTimeout(req.timeoutMs, () => {
      timedOut = true;
      rejectTurnDone(new Error(`codex app-server 执行超时 (${req.timeoutMs}ms)`));
    });

    try {
      await runtime.ensureInitialized();
      handshakeDone = true;
      if (isFresh && this.enablePool) {
        this.pool.set(poolKey, runtime);
      }

      // Start or resume thread — passing model, reasoningEffort, approvalPolicy, sandbox & developerInstructions on BOTH!
      let threadRes: Record<string, unknown>;
      if (req.resumeSessionId) {
        try {
          threadRes = await runtime.sendRequest(
            'thread/resume',
            buildCodexThreadParams(req, req.resumeSessionId),
            30_000,
          );
        } catch {
          threadRes = await runtime.sendRequest(
            'thread/start',
            buildCodexThreadParams(req),
            30_000,
          );
        }
      } else {
        threadRes = await runtime.sendRequest(
          'thread/start',
          buildCodexThreadParams(req),
          30_000,
        );
      }

      const threadObj =
        threadRes.thread && typeof threadRes.thread === 'object'
          ? (threadRes.thread as Record<string, unknown>)
          : undefined;
      threadId =
        (typeof threadRes.threadId === 'string' && threadRes.threadId) ||
        (typeof threadObj?.id === 'string' && threadObj.id) ||
        req.sessionId;

      unregisterListener = runtime.registerThreadListener(threadId, {
        sandbox: req.sandbox,
        onNotification: (method, params) => {
          const parsed = parseCodexAppServerNotification(method, params, thinkingFilter);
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
              if (method === 'item/completed' && hasStreamedThinkingDeltas) continue;
              if (method.includes('Delta')) hasStreamedThinkingDeltas = true;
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
        },
        onFatalExit: (err) => {
          rejectTurnDone(err);
        },
      });

      const turnParams = await buildCodexAppServerTurnParamsAsync(req, threadId);
      const turnRes = await runtime.sendRequest('turn/start', turnParams);
      const turnObj =
        turnRes.turn && typeof turnRes.turn === 'object'
          ? (turnRes.turn as Record<string, unknown>)
          : undefined;
      turnId =
        (typeof turnRes.turnId === 'string' && turnRes.turnId) ||
        (typeof turnObj?.id === 'string' && turnObj.id) ||
        undefined;

      const steer = async (input: CliSteerInput): Promise<boolean> => {
        const params = await buildCodexAppServerTurnParamsAsync(
          { ...req, handoffPacket: undefined, ...input, attachments: input.attachments },
          threadId!,
        );
        return runtime!
          .sendRequest(
            'turn/steer',
            { threadId, input: params.input, expectedTurnId: turnId },
            10_000,
          )
          .then(
            () => true,
            () => false,
          );
      };
      if (turnId) this.steerable.set(req.sessionId, steer);
      try {
        await turnDonePromise;
      } finally {
        if (this.steerable.get(req.sessionId) === steer) this.steerable.delete(req.sessionId);
      }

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

      if (this.enablePool) {
        this.pool.touch(poolKey);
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
      const reason = err instanceof Error ? err.message : String(err);

      if (!handshakeDone && !emittedAnyChunk && !aborted && !timedOut) {
        if (this.enablePool) {
          this.pool.evict(poolKey);
        } else {
          runtime.dispose();
        }
        return { kind: 'fallback', reason };
      }

      if (!runtime.isAlive() || timedOut) {
        if (this.enablePool) {
          this.pool.evict(poolKey);
        } else {
          runtime.dispose();
        }
      }

      const message = aborted
        ? '任务已取消'
        : timedOut
          ? `codex app-server 执行超时 (${req.timeoutMs}ms)`
          : reason;
      const code = aborted ? 'ABORTED' : timedOut ? 'TIMEOUT' : 'CODEX_APP_SERVER_ERROR';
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
      clearTurnTimeout();
      unregisterListener();
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      if (!this.enablePool) {
        runtime.dispose();
      }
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

    let spawned: SpawnedCliHandle;
    try {
      spawned = spawnCliProcess(binaryPath, args, {
        cwd: req.cwd,
        env: { ...CODEX_SPEED_ENV, ...(req.env ?? {}) },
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
        if (isEnoentError(err)) {
          invalidateCliCache('codex');
        }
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
