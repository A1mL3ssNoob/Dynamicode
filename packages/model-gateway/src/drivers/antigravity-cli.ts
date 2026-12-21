import type {
  CliProviderAdapter,
  CliProviderCapabilities,
  CliStreamChunk,
  CliTurnRequest,
  CliTurnResult,
  ModelPrice,
  PlanStep,
  ReasoningEffort,
  SandboxMode,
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

export interface AntigravityCliDriverOptions {
  binaryName?: string;
  /** Override base CLI args (default: ['acp', '--stdio']) — useful for mock stdio ACP tests */
  args?: string[];
  prices?: Record<string, ModelPrice>;
}

export interface AcpConfigOptionValue {
  value: string;
  name?: string;
  description?: string;
}

export interface AcpConfigOption {
  id: string;
  category?: string;
  name?: string;
  currentValue?: string;
  options: AcpConfigOptionValue[];
}

export interface AntigravityDiscoveredModel {
  id: string;
  name: string;
  description?: string;
  supportedEfforts?: ReasoningEffort[];
}

export interface AntigravityAcpSessionMeta {
  models: AntigravityDiscoveredModel[];
  currentModelId?: string;
  modelConfigOption?: AcpConfigOption;
  effortConfigOption?: AcpConfigOption;
  rawConfigOptions: AcpConfigOption[];
}

export interface AntigravityAcpDiscoveryResult {
  models: AntigravityDiscoveredModel[];
  rawConfigOptions: AcpConfigOption[];
  authenticated: boolean;
  error?: string;
}

export interface DiscoverAntigravityAcpOptions {
  binaryName?: string;
  args?: string[];
  cwd?: string;
  timeoutMs?: number;
  env?: Record<string, string>;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
}

class JsonRpcError extends Error {
  readonly code?: number;
  readonly data?: unknown;
  constructor(message: string, code?: number, data?: unknown) {
    super(message);
    this.name = 'JsonRpcError';
    this.code = code;
    this.data = data;
  }
}

function formatJsonRpcErrorMessage(error: { code?: number; message?: string; data?: unknown }): string {
  const base = error.message ?? `ACP RPC error ${error.code ?? ''}`.trim();
  if (error.data === undefined || error.data === null) return base;
  const detail =
    typeof error.data === 'string'
      ? error.data.trim()
      : (() => {
          try {
            return JSON.stringify(error.data);
          } catch {
            return String(error.data);
          }
        })();
  if (!detail || base.includes(detail)) return base;
  return `${base}: ${detail}`;
}

const ALL_ANTIGRAVITY_EFFORTS: ReasoningEffort[] = [
  'none',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

function normalizeEffortToken(raw: string): ReasoningEffort | undefined {
  const lowered = raw.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (lowered === 'none' || lowered === 'off' || lowered === 'disabled') return 'none';
  if (lowered === 'low' || lowered === 'minimal') return 'low';
  if (lowered === 'medium' || lowered === 'med' || lowered === 'default' || lowered === 'normal') {
    return 'medium';
  }
  if (lowered === 'high') return 'high';
  if (lowered === 'xhigh' || lowered === 'extrahigh' || lowered === 'extra') return 'xhigh';
  if (lowered === 'max' || lowered === 'maximum') return 'max';
  return undefined;
}

function flattenConfigOptionValues(rawOptions: unknown): AcpConfigOptionValue[] {
  if (!Array.isArray(rawOptions)) return [];
  const out: AcpConfigOptionValue[] = [];
  for (const entry of rawOptions) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    if (Array.isArray(obj.options)) {
      // Grouped option set: { group, name, options: [...] }
      out.push(...flattenConfigOptionValues(obj.options));
      continue;
    }
    const value =
      typeof obj.value === 'string'
        ? obj.value
        : typeof obj.id === 'string'
          ? obj.id
          : undefined;
    if (!value) continue;
    out.push({
      value,
      name: typeof obj.name === 'string' ? obj.name : typeof obj.label === 'string' ? obj.label : undefined,
      description: typeof obj.description === 'string' ? obj.description : undefined,
    });
  }
  return out;
}

/**
 * Pure parser extracting real models & configOptions from ACP `session/new` (or `session/load`) result.
 */
export function extractModelsFromAcpSessionNew(
  sessionResult: Record<string, unknown>,
): AntigravityAcpSessionMeta {
  const rawConfigOptions: AcpConfigOption[] = [];
  if (Array.isArray(sessionResult.configOptions)) {
    for (const item of sessionResult.configOptions) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const id = typeof obj.id === 'string' ? obj.id : '';
      if (!id) continue;
      rawConfigOptions.push({
        id,
        category: typeof obj.category === 'string' ? obj.category : undefined,
        name: typeof obj.name === 'string' ? obj.name : undefined,
        currentValue: typeof obj.currentValue === 'string' ? obj.currentValue : undefined,
        options: flattenConfigOptionValues(obj.options),
      });
    }
  }

  const modelConfigOption = rawConfigOptions.find(
    (opt) => opt.category === 'model' || /\bmodel\b/i.test(opt.id) || /\bmodel\b/i.test(opt.name ?? ''),
  );
  const effortConfigOption = rawConfigOptions.find(
    (opt) =>
      opt.category === 'thought_level' ||
      opt.category === 'reasoning_effort' ||
      /effort|thought|reasoning/i.test(opt.id) ||
      /effort|thought|reasoning/i.test(opt.name ?? ''),
  );

  const parsedEfforts = effortConfigOption
    ? Array.from(
        new Set(
          effortConfigOption.options
            .map((o) => normalizeEffortToken(o.value) ?? (o.name ? normalizeEffortToken(o.name) : undefined))
            .filter((e): e is ReasoningEffort => e !== undefined),
        ),
      )
    : [];
  const supportedEfforts = parsedEfforts.length > 0 ? parsedEfforts : ALL_ANTIGRAVITY_EFFORTS;

  const modelsById = new Map<string, AntigravityDiscoveredModel>();
  let currentModelId: string | undefined;

  const modelsField =
    sessionResult.models && typeof sessionResult.models === 'object'
      ? (sessionResult.models as Record<string, unknown>)
      : undefined;

  if (modelsField) {
    if (typeof modelsField.currentModelId === 'string' && modelsField.currentModelId) {
      currentModelId = modelsField.currentModelId;
    }
    const available = Array.isArray(modelsField.availableModels)
      ? modelsField.availableModels
      : Array.isArray(modelsField.models)
        ? modelsField.models
        : [];
    for (const m of available) {
      if (!m || typeof m !== 'object') continue;
      const obj = m as Record<string, unknown>;
      const id =
        typeof obj.modelId === 'string'
          ? obj.modelId
          : typeof obj.id === 'string'
            ? obj.id
            : '';
      if (!id) continue;
      const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : id;
      const description = typeof obj.description === 'string' ? obj.description : undefined;
      modelsById.set(id, { id, name, description, supportedEfforts });
    }
  }

  if (modelConfigOption) {
    if (!currentModelId && modelConfigOption.currentValue) {
      currentModelId = modelConfigOption.currentValue;
    }
    for (const opt of modelConfigOption.options) {
      if (!modelsById.has(opt.value)) {
        modelsById.set(opt.value, {
          id: opt.value,
          name: opt.name?.trim() || opt.value,
          description: opt.description,
          supportedEfforts,
        });
      }
    }
  }

  return {
    models: Array.from(modelsById.values()),
    currentModelId,
    modelConfigOption,
    effortConfigOption,
    rawConfigOptions,
  };
}

/**
 * Flexibly match a requested model ID/alias/name against live ACP `availableModels` / `configOptions`.
 */
export function matchAcpModelId(
  requestedModel: string,
  meta: Pick<AntigravityAcpSessionMeta, 'models' | 'modelConfigOption'>,
): string | undefined {
  const raw = requestedModel.trim();
  if (!raw) return undefined;

  const candidates = meta.models.length > 0
    ? meta.models
    : (meta.modelConfigOption?.options ?? []).map((o) => ({
        id: o.value,
        name: o.name ?? o.value,
      }));
  if (candidates.length === 0) return undefined;

  const stripped = (s: string): string => {
    const noPrefix = s.includes('/') ? s.slice(s.indexOf('/') + 1) : s;
    const noVariant = noPrefix.includes(':') ? noPrefix.slice(0, noPrefix.indexOf(':')) : noPrefix;
    return noVariant.trim().toLowerCase();
  };
  const norm = (s: string): string =>
    stripped(s)
      .replace(/(\d+)\.(\d+)/g, '$1-$2')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');

  const reqLower = raw.toLowerCase();
  const reqStripped = stripped(raw);
  const reqNorm = norm(raw);

  // 1. Exact ID match
  const exact = candidates.find((c) => c.id.toLowerCase() === reqLower);
  if (exact) return exact.id;

  // 2. Stripped prefix / exact name match
  const byStripped = candidates.find(
    (c) => stripped(c.id) === reqStripped || c.name.toLowerCase() === reqLower,
  );
  if (byStripped) return byStripped.id;

  // 3. Normalized slug match (handles dots vs hyphens, spaces vs hyphens)
  const byNorm = candidates.find((c) => norm(c.id) === reqNorm || norm(c.name) === reqNorm);
  if (byNorm) return byNorm.id;

  // 4. Short-name token match (e.g. 'neon', 'carbon', 'hydrogen', 'orchestrator')
  const reqTokens = reqNorm.split('-').filter((t) => t.length >= 3);
  if (reqTokens.length > 0) {
    const tokenHit = candidates.find((c) => {
      const hay = `${norm(c.id)}-${norm(c.name)}`;
      return reqTokens.every((tok) => hay.includes(tok));
    });
    if (tokenHit) return tokenHit.id;
  }

  return undefined;
}

/**
 * Match a ReasoningEffort level against actual ACP effort/thought_level configOption values.
 */
export function matchAcpEffortValue(
  requestedEffort: ReasoningEffort | undefined,
  effortConfigOption?: AcpConfigOption,
): string | undefined {
  if (!requestedEffort || !effortConfigOption || effortConfigOption.options.length === 0) {
    return undefined;
  }

  const byExact = effortConfigOption.options.find(
    (o) => o.value.toLowerCase() === requestedEffort.toLowerCase(),
  );
  if (byExact) return byExact.value;

  const fallbackOrder: Record<ReasoningEffort, string[]> = {
    none: ['none', 'off', 'disabled', 'minimal', 'low'],
    low: ['low', 'minimal'],
    medium: ['medium', 'med', 'normal', 'default'],
    high: ['high'],
    xhigh: ['xhigh', 'extra_high', 'extra-high', 'extra', 'high'],
    max: ['max', 'maximum', 'xhigh', 'extra_high', 'extra', 'high'],
  };

  for (const target of fallbackOrder[requestedEffort]) {
    const hit = effortConfigOption.options.find(
      (o) =>
        o.value.toLowerCase() === target ||
        (o.name && o.name.toLowerCase().replace(/[\s-]+/g, '_') === target) ||
        normalizeEffortToken(o.value) === normalizeEffortToken(target),
    );
    if (hit) return hit.value;
  }

  return undefined;
}

/**
 * Pure helper selecting the appropriate optionId for an incoming ACP `session/request_permission`
 * server-to-client JSON-RPC request so the ACP server NEVER blocks waiting for approval.
 */
export function selectAcpPermissionOption(
  params: Record<string, unknown>,
  sandbox: SandboxMode = 'workspace-write',
): string | undefined {
  const options = Array.isArray(params.options)
    ? params.options.filter((o): o is Record<string, unknown> => Boolean(o && typeof o === 'object'))
    : [];
  if (options.length === 0) return undefined;

  const getOptionId = (o: Record<string, unknown>): string | undefined =>
    typeof o.optionId === 'string'
      ? o.optionId
      : typeof o.id === 'string'
        ? o.id
        : undefined;

  const toolCall =
    params.toolCall && typeof params.toolCall === 'object'
      ? (params.toolCall as Record<string, unknown>)
      : undefined;
  const toolSummary = [
    toolCall?.title,
    toolCall?.kind,
    params.title,
    params.toolName,
  ]
    .filter((x): x is string => typeof x === 'string')
    .join(' ');

  const looksMutating =
    /\b(edit|write|delete|remove|rm|exec|bash|shell|command|run|patch|create|move|rename|modify|apply)\b/i.test(
      toolSummary,
    );

  if (sandbox === 'read-only' && looksMutating) {
    const reject =
      options.find((o) => o.kind === 'reject_once' || o.kind === 'reject_always') ??
      options.find((o) =>
        /reject|deny|cancel/i.test(`${String(o.optionId ?? '')} ${String(o.name ?? '')}`),
      );
    const rejectId = reject ? getOptionId(reject) : undefined;
    if (rejectId) return rejectId;
  }

  const preferred =
    options.find((o) => o.kind === 'allow_once') ??
    options.find((o) => o.kind === 'allow_always') ??
    options.find((o) =>
      /allow|approve|accept|yes/i.test(`${String(o.optionId ?? '')} ${String(o.name ?? '')}`),
    ) ??
    options[0];

  return preferred ? getOptionId(preferred) : undefined;
}

function extractAcpContentText(obj: Record<string, unknown>): string {
  if (typeof obj.text === 'string') return obj.text;
  if (typeof obj.thinking === 'string') return obj.thinking;
  if (typeof obj.content === 'string') return obj.content;
  if (obj.content && typeof obj.content === 'object') {
    if (Array.isArray(obj.content)) {
      return obj.content
        .map((item) => {
          if (typeof item === 'string') return item;
          if (item && typeof item === 'object') {
            const c = item as Record<string, unknown>;
            if (typeof c.text === 'string') return c.text;
            if (c.content && typeof c.content === 'object' && 'text' in c.content) {
              return String((c.content as { text?: unknown }).text ?? '');
            }
          }
          return '';
        })
        .join('');
    }
    const c = obj.content as Record<string, unknown>;
    if (typeof c.text === 'string') return c.text;
    if (typeof c.thinking === 'string') return c.thinking;
  }
  return '';
}

/**
 * Pure parser for ACP `session/update` notifications (supporting both ACP v1 `sessionUpdate`
 * and v2 `type`, plus string or `{ type: 'text', text }` content blocks).
 * Strictly skips empty non-redacted thinking chunks!
 */
export function parseAcpSessionUpdate(params: Record<string, unknown>): {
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

  if (kind === 'redacted_thinking') {
    chunks.push({ kind: 'thinking', text: '', redacted: true });
    return { chunks };
  }

  if (kind === 'agent_thought_chunk' || kind === 'thought' || kind === 'thinking') {
    const text = extractAcpContentText(update);
    if (update.redacted === true && text.trim().length === 0) {
      chunks.push({ kind: 'thinking', text: '', redacted: true });
    } else if (text.trim().length > 0) {
      chunks.push({ kind: 'thinking', text });
    }
    return { chunks };
  }

  if (kind === 'agent_message_chunk' || kind === 'message' || kind === 'text') {
    const role = typeof update.role === 'string' ? update.role : 'assistant';
    if (role !== 'user') {
      const text = extractAcpContentText(update);
      if (text.length > 0) {
        chunks.push({ kind: 'text', text, delta: true });
        textDelta = text;
      }
    }
    return { chunks, textDelta };
  }

  if (kind === 'plan') {
    const rawEntries = Array.isArray(update.entries)
      ? update.entries
      : Array.isArray(update.items)
        ? update.items
        : [];
    const items: PlanStep[] = rawEntries
      .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
      .map((e): PlanStep => {
        const status = String(e.status ?? 'pending').toLowerCase();
        return {
          text: String(e.content ?? e.text ?? e.title ?? ''),
          status:
            status === 'completed' || status === 'done'
              ? 'done'
              : status === 'in_progress' || status === 'running' || status === 'run'
                ? 'run'
                : 'todo',
        };
      })
      .filter((s) => s.text.length > 0);
    if (items.length > 0) {
      chunks.push({ kind: 'plan', items });
    }
    return { chunks };
  }

  if (kind === 'tool_call' || kind === 'tool_use') {
    const callId =
      (typeof update.toolCallId === 'string' && update.toolCallId) ||
      (typeof update.id === 'string' && update.id) ||
      `agy-tool-${Date.now()}`;
    const verb =
      (typeof update.title === 'string' && update.title) ||
      (typeof update.tool_name === 'string' && update.tool_name) ||
      (typeof update.name === 'string' && update.name) ||
      (typeof update.kind === 'string' && update.kind) ||
      'Tool';
    chunks.push({
      kind: 'tool_start',
      callId,
      verb,
      arg: summarizeToolArgs(update.rawInput ?? update.input ?? update.locations ?? update.args),
    });
    return { chunks };
  }

  if (kind === 'tool_call_update' || kind === 'tool_result') {
    const callId =
      (typeof update.toolCallId === 'string' && update.toolCallId) ||
      (typeof update.tool_use_id === 'string' && update.tool_use_id) ||
      (typeof update.id === 'string' && update.id) ||
      'agy-tool';
    const status = typeof update.status === 'string' ? update.status.toLowerCase() : '';
    const out =
      typeof update.rawOutput === 'string'
        ? update.rawOutput
        : update.rawOutput !== undefined && update.rawOutput !== null
          ? JSON.stringify(update.rawOutput)
          : extractAcpContentText(update);

    if (
      kind === 'tool_result' ||
      status === 'completed' ||
      status === 'failed' ||
      status === 'error' ||
      status === 'cancelled'
    ) {
      chunks.push({
        kind: 'tool_end',
        callId,
        out: out ? out.slice(0, 4000) : undefined,
        ok: status === 'completed' || (kind === 'tool_result' && update.is_error !== true && status !== 'error'),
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
 * Backward-compatible alias for pure Antigravity ACP update parsing.
 */
export function parseAntigravityStreamEvent(raw: unknown): {
  chunks: CliStreamChunk[];
  providerSessionId?: string;
  assistantText?: string;
} {
  if (!raw || typeof raw !== 'object') return { chunks: [] };
  const obj = raw as Record<string, unknown>;
  const providerSessionId =
    (typeof obj.sessionId === 'string' && obj.sessionId) ||
    (typeof obj.conversation_id === 'string' && obj.conversation_id) ||
    (typeof obj.session_id === 'string' && obj.session_id) ||
    undefined;
  const parsed = parseAcpSessionUpdate(obj);
  return {
    chunks: parsed.chunks,
    providerSessionId,
    assistantText: parsed.textDelta,
  };
}

export function extractAcpPromptUsage(promptResult: Record<string, unknown>): {
  input: number;
  cache: number;
  output: number;
  costUsd?: number;
} | undefined {
  const meta =
    promptResult._meta && typeof promptResult._meta === 'object'
      ? (promptResult._meta as Record<string, unknown>)
      : undefined;
  const agyMeta =
    meta?.antigravity && typeof meta.antigravity === 'object'
      ? (meta.antigravity as Record<string, unknown>)
      : undefined;

  const usageObj =
    (promptResult.usage && typeof promptResult.usage === 'object'
      ? (promptResult.usage as Record<string, unknown>)
      : undefined) ??
    (agyMeta?.turnUsage && typeof agyMeta.turnUsage === 'object'
      ? (agyMeta.turnUsage as Record<string, unknown>)
      : undefined) ??
    (meta?.usage && typeof meta.usage === 'object'
      ? (meta.usage as Record<string, unknown>)
      : undefined);

  if (!usageObj) return undefined;

  const input = Number(
    usageObj.inputTokens ?? usageObj.input_tokens ?? usageObj.promptTokens ?? usageObj.prompt_tokens ?? 0,
  );
  const cache = Number(
    usageObj.cachedTokens ??
      usageObj.cached_tokens ??
      usageObj.cacheReadTokens ??
      usageObj.cache_read_input_tokens ??
      0,
  );
  const output = Number(
    usageObj.outputTokens ??
      usageObj.output_tokens ??
      usageObj.completionTokens ??
      usageObj.completion_tokens ??
      0,
  );
  const costUsd =
    typeof usageObj.costUsd === 'number'
      ? usageObj.costUsd
      : typeof usageObj.totalCostUsd === 'number'
        ? usageObj.totalCostUsd
        : undefined;

  if (input <= 0 && output <= 0 && costUsd === undefined) return undefined;
  return {
    input: Math.max(input, cache),
    cache,
    output,
    costUsd,
  };
}

export function buildAntigravityAcpArgs(
  sandbox: SandboxMode = 'workspace-write',
  baseArgs: string[] = ['acp', '--stdio'],
): string[] {
  const args = [...baseArgs];
  if (sandbox === 'danger-full-access' && !args.includes('--dangerously-skip-permissions')) {
    args.push('--dangerously-skip-permissions');
  }
  return args;
}

function isAcpAuthError(err: unknown): boolean {
  if (err instanceof JsonRpcError && err.code === -32000) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /auth|not signed in|sign.?in|login required|unauthenticated|-32000/i.test(msg);
}

/**
 * Spawn `agy acp --stdio` briefly (timeout 8s), perform `initialize` + `session/new`,
 * and discover Antigravity's real authenticated subscription models and reasoning effort options.
 */
export async function discoverAntigravityAcpModels(
  options: DiscoverAntigravityAcpOptions = {},
): Promise<AntigravityAcpDiscoveryResult> {
  const binaryName = options.binaryName ?? 'antigravity';
  const detected = await detectCli(binaryName, { env: options.env });
  if (!detected.installed || !detected.binaryPath) {
    return {
      models: [],
      rawConfigOptions: [],
      authenticated: false,
      error: 'CLI agy 未安装',
    };
  }

  const timeoutMs = options.timeoutMs ?? 8_000;
  const args = options.args ?? ['acp', '--stdio'];
  const spawned = spawnCliProcess(detected.binaryPath, args, {
    cwd: options.cwd ?? process.cwd(),
    env: options.env,
    timeoutMs,
  });

  let nextId = 1;
  const pending = new Map<
    number,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }
  >();
  let settled = false;
  const stderrChunks: string[] = [];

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
    for (const [, w] of pending) w.reject(err);
    pending.clear();
  };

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
        waiter.reject(
          new JsonRpcError(
            formatJsonRpcErrorMessage(msg.error),
            msg.error.code,
            msg.error.data,
          ),
        );
      } else {
        waiter.resolve(msg.result ?? {});
      }
      return;
    }

    // Never block server-to-client requests during discovery
    if (msg.id !== undefined && msg.id !== null && typeof msg.method === 'string') {
      writeMsg({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: 'Method not supported by client' },
      });
    }
  });

  spawned.child.stdout?.on('data', (buf: Buffer) => splitter.push(buf));
  spawned.child.stderr?.on('data', (buf: Buffer) => stderrChunks.push(buf.toString('utf8')));
  spawned.child.on('error', (err) => rejectAll(err));
  spawned.child.on('close', (code) => {
    splitter.flush();
    if (!settled) {
      const detail = stderrChunks.join('').trim();
      rejectAll(new Error(detail || `agy acp exited with code ${code ?? 1}`));
    }
  });

  try {
    await sendRequest('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'dynamicode', version: '0.1.3' },
    });

    const sessionRes = await sendRequest('session/new', {
      cwd: options.cwd ?? process.cwd(),
      mcpServers: [],
    });

    settled = true;
    const meta = extractModelsFromAcpSessionNew(sessionRes);
    return {
      models: meta.models,
      rawConfigOptions: meta.rawConfigOptions,
      authenticated: true,
    };
  } catch (err) {
    settled = true;
    if (isAcpAuthError(err)) {
      return {
        models: [],
        rawConfigOptions: [],
        authenticated: false,
        error: 'Antigravity 尚未登录，请先运行 agy login 完成 Google 登录',
      };
    }
    return {
      models: [],
      rawConfigOptions: [],
      authenticated: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    spawned.dispose();
    spawned.child.stdin?.end();
    terminateChildProcess(spawned.child);
  }
}

/**
 * Official Google Antigravity (`agy acp --stdio`) BYOS CLI adapter speaking JSON-RPC 2.0 ACP.
 */
export class AntigravityCliDriver implements CliProviderAdapter {
  readonly provider = 'antigravity' as const;
  private readonly binaryName: string;
  private readonly baseArgs: string[];
  private readonly prices?: Record<string, ModelPrice>;

  constructor(options: AntigravityCliDriverOptions = {}) {
    this.binaryName = options.binaryName ?? 'antigravity';
    this.baseArgs = options.args ?? ['acp', '--stdio'];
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

    const args = buildAntigravityAcpArgs(req.sandbox, this.baseArgs);
    const fullPrompt = composePromptWithContext(req, { includeSystemPrompt: true });
    const startMs = Date.now();
    let firstTokenMs: number | undefined;
    let acpSessionId: string | undefined;
    let streamedText = '';
    let settled = false;

    const spawned = spawnCliProcess(caps.binaryPath, args, {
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

      // Response to one of our outgoing JSON-RPC requests
      if (typeof msg.id === 'number' && !msg.method && pending.has(msg.id)) {
        const waiter = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.error) {
          waiter.reject(
            new JsonRpcError(
              msg.error.message ?? `ACP RPC error ${msg.error.code ?? ''}`,
              msg.error.code,
            ),
          );
        } else {
          waiter.resolve(msg.result ?? {});
        }
        return;
      }

      // Bidirectional server-to-client JSON-RPC request (MUST ALWAYS reply so server never hangs!)
      if (msg.id !== undefined && msg.id !== null && typeof msg.method === 'string') {
        if (msg.method === 'session/request_permission') {
          const optionId = selectAcpPermissionOption(msg.params ?? {}, req.sandbox);
          writeJsonRpc({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              outcome: optionId
                ? { outcome: 'selected', optionId }
                : { outcome: 'cancelled' },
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

      // Streaming server-to-client notification
      if (msg.method === 'session/update' && msg.params) {
        const mapped = parseAcpSessionUpdate(msg.params);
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
    spawned.child.on('error', (err) => rejectAllPending(err));
    spawned.child.on('close', (code) => {
      splitter.flush();
      if (!settled) {
        const detail = stderrChunks.join('').trim();
        rejectAllPending(
          new Error(detail || `agy acp exited unexpectedly with code ${code ?? 1}`),
        );
      }
    });

    try {
      // 1. Initialize handshake
      await sendRequest('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'dynamicode', version: '0.1.3' },
      });

      // 2. Open or resume ACP session
      let sessionRes: Record<string, unknown>;
      if (req.resumeSessionId) {
        try {
          sessionRes = await sendRequest('session/load', {
            sessionId: req.resumeSessionId,
            cwd: req.cwd,
            mcpServers: [],
          });
          acpSessionId =
            typeof sessionRes.sessionId === 'string' ? sessionRes.sessionId : req.resumeSessionId;
        } catch (resumeErr) {
          if (isAcpAuthError(resumeErr)) throw resumeErr;
          sessionRes = await sendRequest('session/new', {
            cwd: req.cwd,
            mcpServers: [],
          });
          acpSessionId = typeof sessionRes.sessionId === 'string' ? sessionRes.sessionId : req.sessionId;
        }
      } else {
        sessionRes = await sendRequest('session/new', {
          cwd: req.cwd,
          mcpServers: [],
        });
        acpSessionId = typeof sessionRes.sessionId === 'string' ? sessionRes.sessionId : req.sessionId;
      }

      // 3. Apply matched model & effort via configOptions / set_model
      const meta = extractModelsFromAcpSessionNew(sessionRes);
      const matchedModelId = matchAcpModelId(req.model, meta);
      if (matchedModelId && matchedModelId !== meta.currentModelId) {
        try {
          if (meta.modelConfigOption) {
            await sendRequest('session/set_config_option', {
              sessionId: acpSessionId,
              configId: meta.modelConfigOption.id,
              value: matchedModelId,
            });
          } else {
            await sendRequest('session/set_model', {
              sessionId: acpSessionId,
              modelId: matchedModelId,
            });
          }
        } catch {
          // Keep proceeding with session default if server rejects non-critical model switch
        }
      }

      const matchedEffort = matchAcpEffortValue(req.effort, meta.effortConfigOption);
      if (matchedEffort && meta.effortConfigOption && matchedEffort !== meta.effortConfigOption.currentValue) {
        try {
          await sendRequest('session/set_config_option', {
            sessionId: acpSessionId,
            configId: meta.effortConfigOption.id,
            value: matchedEffort,
          });
        } catch {
          // Non-fatal if effort option is unsupported on the active model
        }
      }

      // 4. Send prompt and stream live notifications until completion
      const promptRes = await sendRequest('session/prompt', {
        sessionId: acpSessionId,
        prompt: [{ type: 'text', text: fullPrompt }],
      });

      settled = true;
      const endMs = Date.now();
      const rawUsage = extractAcpPromptUsage(promptRes);
      const usage = rawUsage
        ? buildUsageSummary({
            startMs,
            firstTokenMs,
            endMs,
            input: rawUsage.input,
            cache: rawUsage.cache,
            output: rawUsage.output,
            explicitCostUsd: rawUsage.costUsd,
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
          ? `agy acp 执行超时 (${req.timeoutMs}ms)`
          : isAcpAuthError(err)
            ? 'Antigravity 尚未登录，请先运行 agy login 完成 Google 登录'
            : err instanceof Error
              ? err.message
              : String(err);
      const code = spawned.wasAborted()
        ? 'ABORTED'
        : spawned.wasTimedOut()
          ? 'TIMEOUT'
          : isAcpAuthError(err)
            ? 'AUTH_REQUIRED'
            : 'ANTIGRAVITY_ACP_ERROR';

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
