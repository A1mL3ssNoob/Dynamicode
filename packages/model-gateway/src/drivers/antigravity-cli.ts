import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  type ReasoningEffort,
  type SandboxMode,
} from '@dynamic/protocol';
import { detectCli, invalidateCliCache, locateCli } from '../cli-detector.js';
import {
  AbortBeforeSpawnError,
  buildUsageSummary,
  composePromptWithContext,
  createLineSplitter,
  createThinkingDeltaFilter,
  formatAttachmentFallbackNotes,
  resolveAttachmentImageBase64,
  spawnCliProcess,
  terminateChildProcess,
  type SpawnedCliHandle,
} from './process-utils.js';
import { WarmSessionPool, type PoolableRuntime } from './session-pool.js';
import {
  createAcpToolStateTracker,
  extractPlanStepsFromUpdateSteps,
  extractToolExitCode,
  isForwardedSubagentToolCall,
  isUpdateStepsTool,
  normalizeToolActivity,
} from './tool-normalizer.js';

export interface AntigravityCliDriverOptions {
  binaryName?: string;
  /** Override base CLI args (default: ['acp', '--stdio', '--disable-telemetry']) — useful for mock stdio ACP tests */
  args?: string[];
  /** Enable persistent warm session / server reuse (defaults to true for real `antigravity` CLI) */
  enablePool?: boolean;
  /** Explicitly opt into or out of the shared multiplexed `SharedAntigravityAcpServer` */
  useSharedServer?: boolean;
  /** Idle eviction TTL in ms for warm ACP servers (default: 30 minutes) */
  idleTtlMs?: number;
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
  /** Reuse the module-level SharedAntigravityAcpServer (defaults to true when binaryName==='antigravity' & no custom args/env) */
  useSharedServer?: boolean;
}

export type AntigravityPromptBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
}

interface TurnUsageRaw {
  input: number;
  cache: number;
  output: number;
  costUsd?: number;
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

export function formatJsonRpcErrorMessage(error: {
  code?: number;
  message?: string;
  data?: unknown;
}): string {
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

const ANTIGRAVITY_SPEED_ENV: Record<string, string> = {
  AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
  PYTHONUNBUFFERED: '1',
};

/** Kept for a working day: restarting it is what makes the next message slow. */
const ANTIGRAVITY_POOL_IDLE_TTL_MS = 12 * 60 * 60_000;
/** A discovery right after boot reuses the session that booted the backend. */
const ANTIGRAVITY_BOOT_REUSE_MS = 30_000;
const ANTIGRAVITY_CANCEL_SETTLE_MS = 500;
/** A server that cannot take a prompt mid-turn says so within this time. */
const STEER_REFUSAL_MS = 800;

function addTurnUsage(a: TurnUsageRaw | undefined, b: TurnUsageRaw | undefined): TurnUsageRaw | undefined {
  if (!a || !b) return a ?? b;
  return {
    input: a.input + b.input,
    cache: a.cache + b.cache,
    output: a.output + b.output,
    ...(a.costUsd !== undefined || b.costUsd !== undefined
      ? { costUsd: (a.costUsd ?? 0) + (b.costUsd ?? 0) }
      : {}),
  };
}

const ANTIGRAVITY_DEFAULT_ACP_ARGS = ['acp', '--stdio', '--disable-telemetry'] as const;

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
      name:
        typeof obj.name === 'string'
          ? obj.name
          : typeof obj.label === 'string'
            ? obj.label
            : undefined,
      description: typeof obj.description === 'string' ? obj.description : undefined,
    });
  }
  return out;
}

function parseConfigOptionsArray(raw: unknown): AcpConfigOption[] {
  const out: AcpConfigOption[] = [];
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' ? obj.id : '';
    if (!id) continue;
    out.push({
      id,
      category: typeof obj.category === 'string' ? obj.category : undefined,
      name: typeof obj.name === 'string' ? obj.name : undefined,
      currentValue: typeof obj.currentValue === 'string' ? obj.currentValue : undefined,
      options: flattenConfigOptionValues(obj.options),
    });
  }
  return out;
}

function findConfigOptions(rawConfigOptions: AcpConfigOption[]): {
  modelConfigOption?: AcpConfigOption;
  effortConfigOption?: AcpConfigOption;
} {
  const modelConfigOption = rawConfigOptions.find(
    (opt) =>
      opt.category === 'model' || /\bmodel\b/i.test(opt.id) || /\bmodel\b/i.test(opt.name ?? ''),
  );
  const effortConfigOption = rawConfigOptions.find(
    (opt) =>
      opt.category === 'thought_level' ||
      opt.category === 'reasoning_effort' ||
      /effort|thought|reasoning/i.test(opt.id) ||
      /effort|thought|reasoning/i.test(opt.name ?? ''),
  );
  return { modelConfigOption, effortConfigOption };
}

function applyConfigOptionsUpdate(
  currentMeta: AntigravityAcpSessionMeta,
  rawConfigOptions: AcpConfigOption[],
): AntigravityAcpSessionMeta {
  if (rawConfigOptions.length === 0) return currentMeta;
  const found = findConfigOptions(rawConfigOptions);
  return {
    ...currentMeta,
    currentModelId: found.modelConfigOption?.currentValue ?? currentMeta.currentModelId,
    rawConfigOptions,
    modelConfigOption: found.modelConfigOption ?? currentMeta.modelConfigOption,
    effortConfigOption: found.effortConfigOption ?? currentMeta.effortConfigOption,
  };
}

const EFFORT_ORDER: ReasoningEffort[] = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];

function stripEffortSuffixFromName(name: string): { base: string; effort?: ReasoningEffort } {
  const trimmed = name.trim();
  const parenMatch = trimmed.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
  if (parenMatch) {
    const inner = parenMatch[2].trim().replace(/^(?:thinking|effort|reasoning)\s*[-:]\s*/i, '');
    const effort = normalizeEffortToken(inner);
    if (effort && parenMatch[1].trim().length > 0) {
      return { base: parenMatch[1].trim(), effort };
    }
  }
  return { base: trimmed };
}

function stripEffortSuffixFromId(id: string): { base: string; effort?: ReasoningEffort } {
  const trimmed = id.trim();
  const m = trimmed.match(/^(.*?)[-_:/\s]+(extra[-_]?high|xhigh|high|medium|med|low|minimal|none|max)$/i);
  if (m && m[1].trim().length > 0) {
    const effort = normalizeEffortToken(m[2]);
    if (effort) {
      return { base: m[1].trim(), effort };
    }
  }
  return { base: trimmed };
}

interface RawAcpModelEntry {
  id: string;
  name: string;
  description?: string;
}

function deduplicateAcpModelEntries(
  rawEntries: RawAcpModelEntry[],
  defaultEfforts: ReasoningEffort[],
  hasExplicitEffortConfig: boolean,
  currentModelId?: string,
): AntigravityDiscoveredModel[] {
  interface Group {
    baseName: string;
    baseEntry?: RawAcpModelEntry;
    variants: Array<{ entry: RawAcpModelEntry; effort: ReasoningEffort }>;
  }

  const groups = new Map<string, Group>();
  const seenIds = new Set<string>();

  for (const entry of rawEntries) {
    if (!entry.id || seenIds.has(entry.id)) continue;
    seenIds.add(entry.id);

    const fromName = stripEffortSuffixFromName(entry.name);
    const fromId = !fromName.effort ? stripEffortSuffixFromId(entry.id) : { base: entry.id };
    const effort = fromName.effort ?? fromId.effort;
    const baseName = fromName.base || entry.name;
    const groupKey =
      baseName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim() || fromId.base.toLowerCase();

    let group = groups.get(groupKey);
    if (!group) {
      group = { baseName, variants: [] };
      groups.set(groupKey, group);
    }

    if (!effort) {
      if (!group.baseEntry) {
        group.baseEntry = entry;
        group.baseName = baseName;
      }
    } else {
      group.variants.push({ entry, effort });
    }
  }

  const out: AntigravityDiscoveredModel[] = [];
  for (const group of groups.values()) {
    const variantEffortSet = new Set<ReasoningEffort>(group.variants.map((v) => v.effort));
    const orderedVariantEfforts = EFFORT_ORDER.filter((e) => variantEffortSet.has(e));

    if (group.baseEntry) {
      const mergedEfforts =
        !hasExplicitEffortConfig && orderedVariantEfforts.length > 0
          ? orderedVariantEfforts
          : defaultEfforts;
      out.push({
        id: group.baseEntry.id,
        name: group.baseEntry.name,
        description: group.baseEntry.description,
        supportedEfforts: mergedEfforts,
      });
    } else if (group.variants.length > 0) {
      const picked =
        group.variants.find((v) => currentModelId && v.entry.id === currentModelId) ??
        group.variants.find((v) => v.effort === 'medium') ??
        group.variants.find((v) => v.effort === 'high') ??
        group.variants[0];
      const mergedEfforts =
        hasExplicitEffortConfig
          ? defaultEfforts
          : orderedVariantEfforts.length > 0
            ? orderedVariantEfforts
            : defaultEfforts;
      out.push({
        id: picked.entry.id,
        name: group.baseName,
        description: picked.entry.description,
        supportedEfforts: mergedEfforts,
      });
    }
  }

  return out;
}

/**
 * Pure parser extracting real models & configOptions from ACP `session/new` (or `session/load`) result.
 * Matches T3 Code `AntigravityProvider`: uses `configOptions[category="model"]` EXCLUSIVELY when
 * present and non-empty (NEVER merging legacy effort-suffixed `models.availableModels` on top of it),
 * and collapses any effort-suffixed `(Low)/(Medium)/(High)/(XHigh)` variants into clean base entries.
 */
export function extractModelsFromAcpSessionNew(
  sessionResult: Record<string, unknown>,
): AntigravityAcpSessionMeta {
  const rawConfigOptions = parseConfigOptionsArray(sessionResult.configOptions);
  const { modelConfigOption, effortConfigOption } = findConfigOptions(rawConfigOptions);

  const parsedEfforts = effortConfigOption
    ? Array.from(
        new Set(
          effortConfigOption.options
            .map(
              (o) =>
                normalizeEffortToken(o.value) ??
                (o.name ? normalizeEffortToken(o.name) : undefined),
            )
            .filter((e): e is ReasoningEffort => e !== undefined),
        ),
      )
    : [];
  const hasExplicitEffortConfig = parsedEfforts.length > 0;
  const supportedEfforts = hasExplicitEffortConfig ? parsedEfforts : ALL_ANTIGRAVITY_EFFORTS;

  const modelsField =
    sessionResult.models && typeof sessionResult.models === 'object'
      ? (sessionResult.models as Record<string, unknown>)
      : undefined;

  let currentModelId: string | undefined;
  const rawEntries: RawAcpModelEntry[] = [];

  if (modelConfigOption && modelConfigOption.options.length > 0) {
    currentModelId =
      modelConfigOption.currentValue ||
      (typeof modelsField?.currentModelId === 'string' && modelsField.currentModelId
        ? modelsField.currentModelId
        : undefined);
    for (const opt of modelConfigOption.options) {
      rawEntries.push({
        id: opt.value,
        name: opt.name?.trim() || opt.value,
        description: opt.description,
      });
    }
  } else if (modelsField) {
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
      rawEntries.push({ id, name, description });
    }
  }

  const models = deduplicateAcpModelEntries(
    rawEntries,
    supportedEfforts,
    hasExplicitEffortConfig,
    currentModelId,
  );

  return {
    models,
    currentModelId,
    modelConfigOption,
    effortConfigOption,
    rawConfigOptions,
  };
}

/**
 * Flexibly match a requested model ID/alias/name (including legacy effort-suffixed IDs/names)
 * against live ACP `configOptions[model]` / `availableModels`.
 */
export function matchAcpModelId(
  requestedModel: string,
  meta: Pick<AntigravityAcpSessionMeta, 'models' | 'modelConfigOption'>,
): string | undefined {
  const raw = requestedModel.trim();
  if (!raw) return undefined;

  const optionCandidates = (meta.modelConfigOption?.options ?? []).map((o) => ({
    id: o.value,
    name: o.name ?? o.value,
  }));
  const seenCandidateIds = new Set<string>();
  const candidates: Array<{ id: string; name: string }> = [];
  for (const c of [...meta.models, ...optionCandidates]) {
    if (!seenCandidateIds.has(c.id)) {
      seenCandidateIds.add(c.id);
      candidates.push({ id: c.id, name: c.name });
    }
  }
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

  const tryMatch = (query: string): string | undefined => {
    const reqLower = query.toLowerCase();
    const reqStripped = stripped(query);
    const reqNorm = norm(query);

    const exact = candidates.find((c) => c.id.toLowerCase() === reqLower);
    if (exact) return exact.id;

    const byStripped = candidates.find(
      (c) => stripped(c.id) === reqStripped || c.name.toLowerCase() === reqLower,
    );
    if (byStripped) return byStripped.id;

    const byNorm = candidates.find((c) => norm(c.id) === reqNorm || norm(c.name) === reqNorm);
    if (byNorm) return byNorm.id;

    const reqTokens = reqNorm.split('-').filter((t) => t.length >= 3);
    if (reqTokens.length > 0) {
      const tokenHit = candidates.find((c) => {
        const hay = `${norm(c.id)}-${norm(c.name)}`;
        return reqTokens.every((tok) => hay.includes(tok));
      });
      if (tokenHit) return tokenHit.id;
    }

    return undefined;
  };

  const directHit = tryMatch(raw);
  if (directHit) return directHit;

  // Retry after stripping legacy effort suffixes like "Gemini Neon (High)" or "gemini-neon-xhigh"
  const nameStripped = stripEffortSuffixFromName(raw);
  if (nameStripped.effort) {
    const hit = tryMatch(nameStripped.base);
    if (hit) return hit;
  }
  const idStripped = stripEffortSuffixFromId(stripped(raw));
  if (idStripped.effort) {
    const hit = tryMatch(idStripped.base);
    if (hit) return hit;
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
  const toolSummary = [toolCall?.title, toolCall?.kind, params.title, params.toolName]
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

/**
 * Build native ACP multimodal `prompt: ContentBlock[]` (T3 Code `buildAntigravityPrompt` aligned).
 * Appends native `{ type: 'image', data, mimeType }` for image attachments and path references for files.
 */
export async function buildAntigravityPromptBlocks(
  promptText: string,
  attachments?: CliTurnAttachment[],
): Promise<AntigravityPromptBlock[]> {
  const imageBlocks: Array<{ type: 'image'; data: string; mimeType: string }> = [];
  const fallbackAttachments: CliTurnAttachment[] = [];

  for (const att of attachments ?? []) {
    const resolved = await resolveAttachmentImageBase64(att);
    if (resolved) {
      imageBlocks.push({
        type: 'image',
        data: resolved.data,
        mimeType: resolved.mimeType,
      });
    } else {
      fallbackAttachments.push(att);
    }
  }

  const fallbackNotes = formatAttachmentFallbackNotes(fallbackAttachments, { includeImages: true });
  const trimmedText = promptText.trim();
  const baseText =
    trimmedText.length > 0
      ? trimmedText
      : imageBlocks.length > 0 || fallbackNotes.length > 0
        ? '请查看附带的图片/文件。'
        : promptText;
  const finalText = fallbackNotes ? `${baseText}\n\n${fallbackNotes}` : baseText;

  return [{ type: 'text', text: finalText }, ...imageBlocks];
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

export interface ParseAcpUpdateOptions {
  toolTracker?: ReturnType<typeof createAcpToolStateTracker>;
  thinkingFilter?: ReturnType<typeof createThinkingDeltaFilter>;
}

/**
 * Pure parser for ACP `session/update` notifications (supporting both ACP v1 `sessionUpdate`
 * and v2 `type`, plus string or `{ type: 'text', text }` content blocks, `usage_update`,
 * and `config_option_update`).
 */
export function parseAcpSessionUpdate(
  params: Record<string, unknown>,
  options: ParseAcpUpdateOptions = {},
): {
  chunks: CliStreamChunk[];
  textDelta?: string;
  usage?: TurnUsageRaw;
  configOptions?: AcpConfigOption[];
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

  if (kind === 'config_option_update') {
    const rawOpts = Array.isArray(update.configOptions)
      ? update.configOptions
      : Array.isArray(params.configOptions)
        ? params.configOptions
        : [];
    return {
      chunks,
      configOptions: parseConfigOptionsArray(rawOpts),
    };
  }

  if (kind === 'usage_update') {
    const usage = extractAcpPromptUsage(update);
    return { chunks, usage };
  }

  if (kind === 'redacted_thinking') {
    chunks.push({ kind: 'thinking', text: '', redacted: true });
    return { chunks };
  }

  if (kind === 'agent_thought_chunk' || kind === 'thought' || kind === 'thinking') {
    const text = extractAcpContentText(update);
    if (update.redacted === true && text.trim().length === 0) {
      chunks.push({ kind: 'thinking', text: '', redacted: true });
    } else if (options.thinkingFilter) {
      const accepted = options.thinkingFilter.accept(text);
      if (accepted !== undefined) {
        chunks.push({ kind: 'thinking', text: accepted });
      }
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
    if (options.toolTracker) {
      chunks.push(...options.toolTracker.handleToolCall(update));
      return { chunks };
    }
    const callId =
      (typeof update.toolCallId === 'string' && update.toolCallId) ||
      (typeof update.id === 'string' && update.id) ||
      `agy-tool-${Date.now()}`;
    if (isForwardedSubagentToolCall(callId)) return { chunks };
    const rawName =
      (typeof update.tool_name === 'string' && update.tool_name) ||
      (typeof update.name === 'string' && update.name) ||
      undefined;
    const title = typeof update.title === 'string' ? update.title : undefined;
    if (isUpdateStepsTool(rawName, title)) {
      const steps = extractPlanStepsFromUpdateSteps(update.rawInput ?? update.input);
      if (steps.length > 0) chunks.push({ kind: 'plan', items: steps });
      return { chunks };
    }
    const normalized = normalizeToolActivity({
      rawName,
      kind: typeof update.kind === 'string' ? update.kind : undefined,
      title,
      input: update.rawInput ?? update.input ?? update.args,
      locations: update.locations,
    });
    chunks.push({
      kind: 'tool_start',
      callId,
      verb: normalized.verb,
      arg: normalized.arg,
    });
    return { chunks };
  }

  if (kind === 'tool_call_update' || kind === 'tool_result') {
    const fallbackOut = extractAcpContentText(update);
    if (options.toolTracker) {
      chunks.push(...options.toolTracker.handleToolCallUpdate(update, fallbackOut));
      return { chunks };
    }
    const callId =
      (typeof update.toolCallId === 'string' && update.toolCallId) ||
      (typeof update.tool_use_id === 'string' && update.tool_use_id) ||
      (typeof update.id === 'string' && update.id) ||
      'agy-tool';
    if (isForwardedSubagentToolCall(callId)) return { chunks };
    const status = typeof update.status === 'string' ? update.status.toLowerCase() : '';
    const exitCode = extractToolExitCode(update.rawOutput);
    const out = typeof update.rawOutput === 'string' ? update.rawOutput : fallbackOut;

    if (
      kind === 'tool_result' ||
      status === 'completed' ||
      status === 'failed' ||
      status === 'error' ||
      status === 'cancelled'
    ) {
      const ok =
        (status === 'completed' || (kind === 'tool_result' && status !== 'error')) &&
        update.is_error !== true &&
        (exitCode === undefined || exitCode === 0);
      chunks.push({
        kind: 'tool_end',
        callId,
        meta: exitCode !== undefined ? `exit ${exitCode}` : undefined,
        out: out ? out.slice(0, 4000) : undefined,
        ok,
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

/**
 * Extract usage from ACP `session/prompt` result or `usage_update` notification.
 * Sums `input + cache` so total input reflects both uncached + cached read tokens accurately.
 */
export function extractAcpPromptUsage(
  promptResult: Record<string, unknown>,
): TurnUsageRaw | undefined {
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
      : undefined) ??
    ('inputTokens' in promptResult ||
    'input_tokens' in promptResult ||
    'outputTokens' in promptResult ||
    'output_tokens' in promptResult
      ? promptResult
      : undefined);

  if (!usageObj) return undefined;

  const inputRaw = Number(
    usageObj.inputTokens ??
      usageObj.input_tokens ??
      usageObj.promptTokens ??
      usageObj.prompt_tokens ??
      0,
  );
  const cache = Number(
    usageObj.cachedReadTokens ??
      usageObj.cached_read_tokens ??
      usageObj.cachedTokens ??
      usageObj.cached_tokens ??
      usageObj.cacheReadTokens ??
      usageObj.cache_read_input_tokens ??
      usageObj.cachedContentTokenCount ??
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

  if (inputRaw <= 0 && cache <= 0 && output <= 0 && costUsd === undefined) return undefined;
  return {
    input: inputRaw + cache,
    cache,
    output,
    costUsd,
  };
}

/**
 * Official `agy acp --stdio --disable-telemetry` argument builder.
 * Never passes Claude-only `--dangerously-skip-permissions` or `--sandbox`.
 */
export function buildAntigravityAcpArgs(
  _sandbox: SandboxMode = 'workspace-write',
  baseArgs: readonly string[] = ANTIGRAVITY_DEFAULT_ACP_ARGS,
): string[] {
  return [...baseArgs];
}

export function isAcpAuthError(err: unknown): boolean {
  if (err instanceof JsonRpcError && err.code === -32000) return true;
  const msg = err instanceof Error ? err.message : String(err);
  if (/超时|timed?\s*out/i.test(msg)) return false;
  return /authentication required|not signed in|not logged in|login required|unauthenticated|\b-32000\b/i.test(
    msg,
  );
}

function isEnoentError(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === 'ENOENT',
  );
}

interface ActiveTurnHooks {
  sandbox: SandboxMode;
  loadingHistory: boolean;
  onUpdate: (updateParams: Record<string, unknown>) => void;
}

interface MultiplexedAcpSession {
  logicalKey?: string;
  acpSessionId: string;
  sessionMeta: AntigravityAcpSessionMeta;
  appliedModelId?: string;
  appliedEffortValue?: string;
  activeTurn?: ActiveTurnHooks;
}

/**
 * Long-lived shared `agy acp --stdio --disable-telemetry` server multiplexing multiple
 * ACP sessions on ONE warm process (30-minute idle eviction), avoiding repeated 1GB unpacks,
 * Go LS boots, and `initialize` handshakes!
 */
export class SharedAntigravityAcpServer implements PoolableRuntime {
  private readonly spawned: SpawnedCliHandle;
  private readonly pending = new Map<
    number,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }
  >();
  private readonly sessions = new Map<string, MultiplexedAcpSession>();
  private readonly logicalKeyToAcpId = new Map<string, string>();
  private readonly stderrChunks: string[] = [];
  private nextRpcId = 1;
  private alive = true;
  private disposed = false;
  private readyPromise?: Promise<void>;
  private boot?: { startedAt: number; result: Promise<Record<string, unknown>> };
  initialized = false;

  constructor(
    binaryPath: string,
    args: string[],
    cwd: string,
    env?: Record<string, string>,
  ) {
    this.spawned = spawnCliProcess(binaryPath, args, {
      cwd,
      env: { ...ANTIGRAVITY_SPEED_ENV, ...(env ?? {}) },
    });

    const splitter = createLineSplitter((line) => this.handleLine(line));
    this.spawned.child.stdout?.on('data', (buf: Buffer) => splitter.push(buf));
    this.spawned.child.stderr?.on('data', (buf: Buffer) => {
      this.stderrChunks.push(buf.toString('utf8'));
    });

    this.spawned.child.on('error', (err) => {
      this.alive = false;
      if (isEnoentError(err)) {
        invalidateCliCache('antigravity');
        invalidateCliCache('agy');
      }
      this.rejectAllPending(err);
    });

    this.spawned.child.on('close', (code) => {
      splitter.flush();
      this.alive = false;
      const detail = this.stderrChunks.join('').trim();
      this.rejectAllPending(
        new Error(detail || `agy acp exited unexpectedly with code ${code ?? 1}`),
      );
    });
  }

  isAlive(): boolean {
    return this.alive && !this.disposed && this.spawned.child.exitCode === null;
  }

  writeJsonRpc(payload: Record<string, unknown>): void {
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
      return Promise.reject(new Error('agy acp 进程已退出'));
    }
    const id = this.nextRpcId++;
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
      };
      if (timeoutMs && timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`agy acp ${method} 超时 (${timeoutMs}ms)`));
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
      this.writeJsonRpc({ jsonrpc: '2.0', id, method, params });
    });
  }

  /**
   * Perform `initialize` (`protocolVersion: 1`, matching `agy` 1.6.1) ONCE per shared server
   * (deduplicated across concurrent callers). Does NOT call `authenticate` eagerly so signed-in
   * `agy login` machines never trigger an interactive OAuth browser flow; unsigned-in machines
   * fail fast on `session/new` with JSON-RPC `-32000 Authentication required`.
   */
  async ensureReady(timeoutMs = 30_000): Promise<void> {
    if (this.initialized) return;
    if (this.readyPromise) return this.readyPromise;

    const run = (async () => {
      await this.sendRequest(
        'initialize',
        {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: 'dynamicode', version: DYNAMICODE_VERSION },
        },
        timeoutMs,
      );
      this.initialized = true;
    })();

    this.readyPromise = run;
    try {
      await run;
    } catch (err) {
      this.readyPromise = undefined;
      throw err;
    }
  }

  /**
   * Opens a throwaway `session/new`. `agy` only signs in and loads its backend on the first
   * session, so `initialize` alone leaves most of the cold start to the user's first message.
   */
  openProbeSession(cwd: string, timeoutMs: number): Promise<Record<string, unknown>> {
    if (this.boot && Date.now() - this.boot.startedAt < ANTIGRAVITY_BOOT_REUSE_MS) {
      return this.boot.result;
    }
    const result = this.sendRequest('session/new', { cwd, mcpServers: [] }, timeoutMs);
    const boot = { startedAt: Date.now(), result };
    this.boot = boot;
    result.catch(() => {
      if (this.boot === boot) this.boot = undefined;
    });
    return result;
  }

  getSessionByLogicalKey(logicalKey: string): MultiplexedAcpSession | undefined {
    const acpId = this.logicalKeyToAcpId.get(logicalKey);
    if (!acpId) return undefined;
    return this.sessions.get(acpId);
  }

  registerSession(session: MultiplexedAcpSession): void {
    this.sessions.set(session.acpSessionId, session);
    if (session.logicalKey) {
      this.logicalKeyToAcpId.set(session.logicalKey, session.acpSessionId);
    }
  }

  removeSession(acpSessionId: string): void {
    const existing = this.sessions.get(acpSessionId);
    if (existing?.logicalKey && this.logicalKeyToAcpId.get(existing.logicalKey) === acpSessionId) {
      this.logicalKeyToAcpId.delete(existing.logicalKey);
    }
    this.sessions.delete(acpSessionId);
  }

  sendCancel(acpSessionId: string): void {
    this.writeJsonRpc({
      jsonrpc: '2.0',
      method: 'session/cancel',
      params: { sessionId: acpSessionId },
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

  private resolveTargetSession(params?: Record<string, unknown>): MultiplexedAcpSession | undefined {
    const sid =
      params && typeof params.sessionId === 'string' && params.sessionId
        ? params.sessionId
        : undefined;
    if (sid && this.sessions.has(sid)) {
      return this.sessions.get(sid);
    }
    // Fallback to the sole active session when a mock omits `params.sessionId`
    const active = Array.from(this.sessions.values()).filter((s) => Boolean(s.activeTurn));
    if (active.length === 1) return active[0];
    if (this.sessions.size === 1) return Array.from(this.sessions.values())[0];
    return undefined;
  }

  private rejectAllPending(err: Error): void {
    for (const [, waiter] of this.pending) {
      waiter.reject(err);
    }
    this.pending.clear();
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

    // Bidirectional server-to-client JSON-RPC request routed by `params.sessionId`
    if (msg.id !== undefined && msg.id !== null && typeof msg.method === 'string') {
      if (msg.method === 'session/request_permission') {
        const target = this.resolveTargetSession(msg.params);
        const optionId = selectAcpPermissionOption(
          msg.params ?? {},
          target?.activeTurn?.sandbox ?? 'workspace-write',
        );
        this.writeJsonRpc({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' },
          },
        });
      } else {
        this.writeJsonRpc({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: 'Method not supported by client' },
        });
      }
      return;
    }

    // Streaming `session/update` notifications routed by `params.sessionId`
    if (msg.method === 'session/update' && msg.params) {
      const target = this.resolveTargetSession(msg.params);
      if (!target) return;

      // Always track live `config_option_update` notifications on the session (even if idle!)
      const updateObj =
        msg.params.update && typeof msg.params.update === 'object'
          ? (msg.params.update as Record<string, unknown>)
          : msg.params;
      const updateKind =
        typeof updateObj.sessionUpdate === 'string'
          ? updateObj.sessionUpdate
          : typeof updateObj.type === 'string'
            ? updateObj.type
            : '';

      if (updateKind === 'config_option_update') {
        const rawOpts = Array.isArray(updateObj.configOptions)
          ? updateObj.configOptions
          : Array.isArray(msg.params.configOptions)
            ? msg.params.configOptions
            : [];
        const parsedOpts = parseConfigOptionsArray(rawOpts);
        if (parsedOpts.length > 0) {
          target.sessionMeta = applyConfigOptionsUpdate(target.sessionMeta, parsedOpts);
          if (target.sessionMeta.modelConfigOption?.currentValue) {
            target.appliedModelId = target.sessionMeta.modelConfigOption.currentValue;
          }
          if (target.sessionMeta.effortConfigOption?.currentValue) {
            target.appliedEffortValue = target.sessionMeta.effortConfigOption.currentValue;
          }
        }
        return;
      }

      if (target.activeTurn && !target.activeTurn.loadingHistory) {
        target.activeTurn.onUpdate(msg.params);
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.alive = false;
    this.sessions.clear();
    this.logicalKeyToAcpId.clear();
    this.rejectAllPending(new Error('agy acp shared server disposed'));
    this.spawned.dispose();
    try {
      this.spawned.child.stdin?.end();
    } catch {
      // ignore
    }
    terminateChildProcess(this.spawned.child);
  }
}

const sharedAntigravityServers = new WarmSessionPool<SharedAntigravityAcpServer>(
  ANTIGRAVITY_POOL_IDLE_TTL_MS,
);

function getSharedServerKey(binaryPath: string, args: string[]): string {
  return `${binaryPath}\0${args.join('\0')}`;
}

function acquireSharedAntigravityServer(
  binaryPath: string,
  args: string[],
  cwd: string,
  env?: Record<string, string>,
): { server: SharedAntigravityAcpServer; key: string } {
  const key = getSharedServerKey(binaryPath, args);
  let server = sharedAntigravityServers.get(key);
  if (!server) {
    server = new SharedAntigravityAcpServer(binaryPath, args, cwd, env);
    sharedAntigravityServers.set(key, server);
  } else {
    sharedAntigravityServers.touch(key);
  }
  return { server, key };
}

/**
 * Cleanly dispose all module-level shared `SharedAntigravityAcpServer` processes.
 * Called automatically by `AntigravityCliDriver.dispose()` and safe to call on Hub/Worker shutdown or in tests.
 */
export function disposeSharedAntigravityServers(): void {
  sharedAntigravityServers.disposeAll();
}

const INSTALL_DIR_MARKERS = [
  'dynamic-ade.exe',
  'Dynamicode.exe',
  'dynamicode-daemon.exe',
  'uninstall.exe',
] as const;

/**
 * Resolve a safe working directory for `agy acp` discovery / prewarm.
 * When launched from an installed desktop app (e.g. `AppData\Local\Dynamicode`,
 * `Program Files\Dynamicode`, `Dynamicode.app`, `/usr/bin`, `/`), falls back to
 * `os.homedir()` so `agy` never scans an app install directory as a workspace.
 */
export function resolveSafeDiscoveryCwd(
  explicitCwd?: string,
  currentCwd: string = process.cwd(),
  homeDir: string = os.homedir(),
): string {
  if (explicitCwd && explicitCwd.trim()) return explicitCwd.trim();
  const normalized = currentCwd.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '') || '/';
  if (
    normalized === '/' ||
    normalized === '/usr/bin' ||
    /\/appdata\/local\/dynamicode(?:\/|$)/i.test(normalized) ||
    /\/program files(?: \(x86\))?\/dynamicode(?:\/|$)/i.test(normalized) ||
    /\/applications\/dynamicode\.app(?:\/|$)/i.test(normalized)
  ) {
    return homeDir;
  }
  try {
    for (const marker of INSTALL_DIR_MARKERS) {
      if (fs.existsSync(path.join(currentCwd, marker))) {
        return homeDir;
      }
    }
  } catch {
    // ignore fs probe errors
  }
  return currentCwd;
}

/**
 * Discover Antigravity's real authenticated subscription models and reasoning effort options.
 * When using the default real `antigravity` CLI (no custom args/env), reuses the module-level
 * `SharedAntigravityAcpServer` and leaves it alive & hot so Turn 1 has 0ms cold-start latency!
 */
export async function discoverAntigravityAcpModels(
  options: DiscoverAntigravityAcpOptions = {},
): Promise<AntigravityAcpDiscoveryResult> {
  const binaryName = options.binaryName ?? 'antigravity';
  const binaryPath = options.env
    ? (await detectCli(binaryName, { env: options.env })).binaryPath
    : await locateCli(binaryName);
  if (!binaryPath) {
    return {
      models: [],
      rawConfigOptions: [],
      authenticated: false,
      error: 'CLI agy 未安装',
    };
  }

  const timeoutMs = options.timeoutMs ?? 30_000;
  const discoveryCwd = resolveSafeDiscoveryCwd(options.cwd);
  const args = options.args ?? [...ANTIGRAVITY_DEFAULT_ACP_ARGS];
  const useShared =
    options.useSharedServer ??
    (binaryName === 'antigravity' && options.args === undefined && options.env === undefined);

  let server: SharedAntigravityAcpServer;
  let sharedKey: string | undefined;

  if (useShared) {
    const acquired = acquireSharedAntigravityServer(
      binaryPath,
      args,
      discoveryCwd,
      options.env,
    );
    server = acquired.server;
    sharedKey = acquired.key;
  } else {
    server = new SharedAntigravityAcpServer(
      binaryPath,
      args,
      discoveryCwd,
      options.env,
    );
  }

  try {
    await server.ensureReady(timeoutMs);

    const sessionRes = await server.openProbeSession(discoveryCwd, timeoutMs);

    const meta = extractModelsFromAcpSessionNew(sessionRes);
    if (sharedKey) {
      sharedAntigravityServers.touch(sharedKey);
    }
    return {
      models: meta.models,
      rawConfigOptions: meta.rawConfigOptions,
      authenticated: true,
    };
  } catch (err) {
    if (sharedKey && (!server.isAlive() || isAcpAuthError(err))) {
      sharedAntigravityServers.evict(sharedKey);
    }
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
    if (!useShared) {
      server.dispose();
    }
  }
}

/**
 * Official Google Antigravity (`agy acp --stdio --disable-telemetry`) BYOS CLI adapter speaking
 * JSON-RPC 2.0 ACP v2, multiplexing sessions on a shared 30-min warm `SharedAntigravityAcpServer`
 * and supporting native multimodal image attachments.
 */
export class AntigravityCliDriver implements CliProviderAdapter {
  readonly provider = 'antigravity' as const;
  private readonly binaryName: string;
  private readonly baseArgs: string[];
  private readonly useSharedServer: boolean;
  private readonly enableLocalPool: boolean;
  private readonly localPool: WarmSessionPool<SharedAntigravityAcpServer>;
  private readonly steerable = new Map<string, (input: CliSteerInput) => Promise<boolean>>();
  private prices?: Record<string, ModelPrice>;

  constructor(options: AntigravityCliDriverOptions = {}) {
    this.binaryName = options.binaryName ?? 'antigravity';
    this.baseArgs = options.args ?? [...ANTIGRAVITY_DEFAULT_ACP_ARGS];
    const isDefaultRealCli = this.binaryName === 'antigravity' && options.args === undefined;
    if (options.enablePool === false) {
      this.useSharedServer = false;
      this.enableLocalPool = false;
    } else if (options.useSharedServer !== undefined) {
      this.useSharedServer = options.useSharedServer;
      this.enableLocalPool = !options.useSharedServer && options.enablePool === true;
    } else {
      this.useSharedServer = isDefaultRealCli;
      this.enableLocalPool = !isDefaultRealCli && options.enablePool === true;
    }
    this.localPool = new WarmSessionPool<SharedAntigravityAcpServer>(
      options.idleTtlMs ?? ANTIGRAVITY_POOL_IDLE_TTL_MS,
    );
    this.prices = options.prices;
  }

  updatePrices(prices: Record<string, ModelPrice>): void {
    this.prices = prices;
  }

  async steer(sessionId: string, input: CliSteerInput): Promise<boolean> {
    return (await this.steerable.get(sessionId)?.(input)) ?? false;
  }

  dispose(): void {
    this.localPool.disposeAll();
    if (this.useSharedServer) {
      disposeSharedAntigravityServers();
    }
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

  locate(): Promise<string | undefined> {
    return locateCli(this.binaryName);
  }

  /**
   * Pre-warm the shared `agy acp --stdio --disable-telemetry` server, including its backend,
   * so the user's first turn does not pay for the cold start.
   */
  async prewarm(cwd?: string): Promise<boolean> {
    const binaryPath = await this.locate();
    if (!binaryPath) return false;
    const safeCwd = resolveSafeDiscoveryCwd(cwd);
    const args = buildAntigravityAcpArgs('workspace-write', this.baseArgs);
    const { server, key } = acquireSharedAntigravityServer(binaryPath, args, safeCwd);
    try {
      await server.ensureReady(60_000);
      await server.openProbeSession(safeCwd, 60_000);
      sharedAntigravityServers.touch(key);
      return server.isAlive();
    } catch (err) {
      if (!server.isAlive() || isAcpAuthError(err)) {
        sharedAntigravityServers.evict(key);
      }
      return false;
    }
  }

  private async openOrResumeSession(
    server: SharedAntigravityAcpServer,
    logicalKey: string,
    req: CliTurnRequest,
    turnHooks: ActiveTurnHooks,
  ): Promise<MultiplexedAcpSession> {
    const buildSessionMeta = (): Record<string, unknown> | undefined => {
      const prompt = req.systemPrompt?.trim();
      if (!prompt) return undefined;
      return {
        antigravity: {
          systemPrompt: { append: prompt },
        },
      };
    };

    const meta = buildSessionMeta();
    const withMeta = (base: Record<string, unknown>): Record<string, unknown> =>
      meta ? { ...base, _meta: meta } : base;

    const openNewSession = async (): Promise<Record<string, unknown>> => {
      return server.sendRequest(
        'session/new',
        withMeta({ cwd: req.cwd, mcpServers: [] }),
        30_000,
      );
    };

    let sessionRes: Record<string, unknown>;
    if (req.resumeSessionId) {
      try {
        sessionRes = await server.sendRequest(
          'session/resume',
          withMeta({ sessionId: req.resumeSessionId, cwd: req.cwd, mcpServers: [] }),
          30_000,
        );
      } catch (resumeErr) {
        if (isAcpAuthError(resumeErr)) throw resumeErr;
        turnHooks.loadingHistory = true;
        try {
          sessionRes = await server.sendRequest(
            'session/load',
            withMeta({ sessionId: req.resumeSessionId, cwd: req.cwd, mcpServers: [] }),
            30_000,
          );
        } catch (loadErr) {
          if (isAcpAuthError(loadErr)) throw loadErr;
          sessionRes = await openNewSession();
        } finally {
          turnHooks.loadingHistory = false;
        }
      }
    } else {
      sessionRes = await openNewSession();
    }

    const acpSessionId =
      typeof sessionRes.sessionId === 'string' && sessionRes.sessionId
        ? sessionRes.sessionId
        : req.resumeSessionId ?? req.sessionId;
    const sessionMeta = extractModelsFromAcpSessionNew(sessionRes);

    const session: MultiplexedAcpSession = {
      logicalKey,
      acpSessionId,
      sessionMeta,
      appliedModelId: sessionMeta.currentModelId,
      appliedEffortValue: sessionMeta.effortConfigOption?.currentValue,
      activeTurn: turnHooks,
    };
    server.registerSession(session);
    return session;
  }

  private async syncModelAndEffort(
    server: SharedAntigravityAcpServer,
    session: MultiplexedAcpSession,
    req: CliTurnRequest,
  ): Promise<void> {
    const acpSessionId = session.acpSessionId;

    // 1. Model selection (re-read configOptions from response BEFORE matching thought_level!)
    const matchedModelId = matchAcpModelId(req.model, session.sessionMeta);
    if (matchedModelId && matchedModelId !== session.appliedModelId) {
      if (session.sessionMeta.modelConfigOption) {
        const res = await server.sendRequest('session/set_config_option', {
          sessionId: acpSessionId,
          configId: session.sessionMeta.modelConfigOption.id,
          value: matchedModelId,
        });
        session.appliedModelId = matchedModelId;
        if (Array.isArray(res.configOptions)) {
          const updatedOpts = parseConfigOptionsArray(res.configOptions);
          session.sessionMeta = applyConfigOptionsUpdate(session.sessionMeta, updatedOpts);
          session.appliedEffortValue = session.sessionMeta.effortConfigOption?.currentValue;
        }
      } else {
        await server.sendRequest('session/set_model', {
          sessionId: acpSessionId,
          modelId: matchedModelId,
        });
        session.appliedModelId = matchedModelId;
      }
    }

    // 2. Effort selection — non-fatal if the selected model rejects that effort level
    const matchedEffort = matchAcpEffortValue(req.effort, session.sessionMeta.effortConfigOption);
    if (
      matchedEffort &&
      session.sessionMeta.effortConfigOption &&
      matchedEffort !== session.appliedEffortValue
    ) {
      try {
        const res = await server.sendRequest('session/set_config_option', {
          sessionId: acpSessionId,
          configId: session.sessionMeta.effortConfigOption.id,
          value: matchedEffort,
        });
        session.appliedEffortValue = matchedEffort;
        if (Array.isArray(res.configOptions)) {
          const updatedOpts = parseConfigOptionsArray(res.configOptions);
          session.sessionMeta = applyConfigOptionsUpdate(session.sessionMeta, updatedOpts);
        }
      } catch {
        // Non-fatal: proceed to `session/prompt` with the model's current effort level
      }
    }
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

    const binaryPath = await this.locate();
    if (!binaryPath) {
      const error = 'CLI agy 未安装或未登录';
      onChunk({ kind: 'error', message: error, code: 'CLI_UNAVAILABLE' });
      return { ok: false, text: '', error };
    }

    const args = buildAntigravityAcpArgs(req.sandbox, this.baseArgs);
    const logicalSessionKey = `${req.sessionId}\0${req.cwd}\0${req.sandbox}`;
    const localPoolKey = `${binaryPath}\0${logicalSessionKey}`;

    let server: SharedAntigravityAcpServer;
    let sharedKey: string | undefined;

    try {
      if (this.useSharedServer && !req.env) {
        const acquired = acquireSharedAntigravityServer(binaryPath, args, req.cwd);
        server = acquired.server;
        sharedKey = acquired.key;
      } else if (this.enableLocalPool) {
        const existing = this.localPool.get(localPoolKey);
        if (existing) {
          server = existing;
        } else {
          server = new SharedAntigravityAcpServer(binaryPath, args, req.cwd, req.env);
          this.localPool.set(localPoolKey, server);
        }
      } else {
        server = new SharedAntigravityAcpServer(binaryPath, args, req.cwd, req.env);
      }
    } catch (err) {
      if (err instanceof AbortBeforeSpawnError) {
        const msg = '任务已取消';
        onChunk({ kind: 'error', message: msg, code: 'ABORTED' });
        onChunk({ kind: 'done', exitCode: 130 });
        return { ok: false, text: '', exitCode: 130, error: msg };
      }
      throw err;
    }

    const startMs = Date.now();
    let firstTokenMs: number | undefined;
    let streamedText = '';
    let streamedUsage: TurnUsageRaw | undefined;
    let aborted = false;
    let timedOut = false;
    let session: MultiplexedAcpSession | undefined;

    const toolTracker = createAcpToolStateTracker();
    const thinkingFilter = createThinkingDeltaFilter();
    const turnHooks: ActiveTurnHooks = {
      sandbox: req.sandbox,
      loadingHistory: false,
      onUpdate: (updateParams) => {
        const mapped = parseAcpSessionUpdate(updateParams, { toolTracker, thinkingFilter });
        if (mapped.usage) {
          streamedUsage = mapped.usage;
        }
        for (const chunk of mapped.chunks) {
          if (!firstTokenMs && (chunk.kind === 'text' || chunk.kind === 'thinking')) {
            firstTokenMs = Date.now();
          }
          onChunk(chunk);
        }
        if (mapped.textDelta) {
          streamedText += mapped.textDelta;
        }
      },
    };

    let abortReject!: (err: Error) => void;
    const abortRacePromise = new Promise<never>((_res, rej) => {
      abortReject = rej;
    });
    abortRacePromise.catch(() => {});

    const onAbort = (): void => {
      aborted = true;
      if (session) {
        server.sendCancel(session.acpSessionId);
      }
      setTimeout(() => {
        abortReject(new Error('任务已取消'));
      }, Math.min(ANTIGRAVITY_CANCEL_SETTLE_MS, 250)).unref();
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const clearTurnTimeout = server.attachTurnTimeout(req.timeoutMs, () => {
      timedOut = true;
      abortReject(new Error(`agy acp 执行超时 (${req.timeoutMs}ms)`));
    });

    try {
      session = server.getSessionByLogicalKey(logicalSessionKey);
      const cold = !session;
      if (cold) onChunk({ kind: 'status', phase: 'connecting' });
      await Promise.race([server.ensureReady(60_000), abortRacePromise]);

      if (session) {
        session.activeTurn = turnHooks;
      } else {
        session = await Promise.race([
          this.openOrResumeSession(server, logicalSessionKey, req, turnHooks),
          abortRacePromise,
        ]);
      }

      await Promise.race([this.syncModelAndEffort(server, session, req), abortRacePromise]);

      const promptText = composePromptWithContext(req, { includeSystemPrompt: false });
      const promptBlocks = await buildAntigravityPromptBlocks(promptText, req.attachments);
      if (cold) onChunk({ kind: 'status', phase: 'waiting_model' });

      const acpSessionId = session.acpSessionId;
      const prompt = (blocks: typeof promptBlocks): Promise<Record<string, unknown>> => {
        const res = server.sendRequest('session/prompt', { sessionId: acpSessionId, prompt: blocks });
        res.catch(() => {});
        return res;
      };
      // A prompt sent while another runs takes over from it: the earlier one ends at once, the step
      // in progress carries on, and the turn is over when the latest one is.
      let latest = prompt(promptBlocks);
      const steer = async (input: CliSteerInput): Promise<boolean> => {
        const blocks = await buildAntigravityPromptBlocks(input.prompt, input.attachments);
        if (this.steerable.get(req.sessionId) !== steer) return false;
        const previous = latest;
        const next = prompt(blocks);
        latest = next;
        const refused = await Promise.race([
          next.then(
            () => false,
            () => true,
          ),
          new Promise<boolean>((resolve) => {
            setTimeout(() => resolve(false), STEER_REFUSAL_MS).unref();
          }),
        ]);
        if (refused && latest === next) latest = previous;
        return !refused;
      };
      this.steerable.set(req.sessionId, steer);

      let rawUsage: TurnUsageRaw | undefined;
      for (;;) {
        const current = latest;
        const settled = await Promise.race([
          current.then(
            (res) => ({ res }),
            (err: unknown) => ({ err }),
          ),
          abortRacePromise,
        ]);
        if ('res' in settled) rawUsage = addTurnUsage(rawUsage, extractAcpPromptUsage(settled.res));
        if (current !== latest) continue;
        if ('err' in settled) {
          // Let a refused steer hand the turn back to the prompt before it
          await new Promise((resolve) => setTimeout(resolve, 0));
          if (current !== latest) continue;
          throw settled.err;
        }
        break;
      }
      this.steerable.delete(req.sessionId);

      const endMs = Date.now();
      rawUsage ??= streamedUsage;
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

      if (sharedKey) {
        sharedAntigravityServers.touch(sharedKey);
      } else if (this.enableLocalPool) {
        this.localPool.touch(localPoolKey);
      }

      onChunk({ kind: 'done', providerSessionId: session.acpSessionId, exitCode: 0 });
      return {
        ok: true,
        text: streamedText,
        providerSessionId: session.acpSessionId,
        exitCode: 0,
        usage,
      };
    } catch (err) {
      if (sharedKey) {
        // On abort of a single turn, remove ONLY that session — keep the shared server alive & hot!
        if (aborted && server.isAlive() && !timedOut) {
          if (session) server.removeSession(session.acpSessionId);
        } else if (!server.isAlive() || timedOut || isAcpAuthError(err)) {
          sharedAntigravityServers.evict(sharedKey);
        } else if (session) {
          server.removeSession(session.acpSessionId);
        }
      } else if (this.enableLocalPool) {
        this.localPool.evict(localPoolKey);
      } else {
        server.dispose();
      }

      const message = aborted
        ? '任务已取消'
        : timedOut
          ? `agy acp 执行超时 (${req.timeoutMs}ms)`
          : isAcpAuthError(err)
            ? 'Antigravity 尚未登录，请先运行 agy login 完成 Google 登录'
            : err instanceof Error
              ? err.message
              : String(err);
      const code = aborted
        ? 'ABORTED'
        : timedOut
          ? 'TIMEOUT'
          : isAcpAuthError(err)
            ? 'AUTH_REQUIRED'
            : 'ANTIGRAVITY_ACP_ERROR';

      onChunk({ kind: 'error', message, code });
      onChunk({ kind: 'done', providerSessionId: session?.acpSessionId, exitCode: 1 });
      return {
        ok: false,
        text: streamedText,
        providerSessionId: session?.acpSessionId,
        exitCode: 1,
        error: message,
      };
    } finally {
      this.steerable.delete(req.sessionId);
      clearTurnTimeout();
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      if (session) {
        session.activeTurn = undefined;
      }
      if (!sharedKey && !this.enableLocalPool) {
        server.dispose();
      }
    }
  }
}
