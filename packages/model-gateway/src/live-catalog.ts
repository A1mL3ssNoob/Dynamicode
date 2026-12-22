import type {
  ModelBenchmark,
  ModelDefinition,
  ModelPrice,
  ReasoningEffort,
  Vendor,
} from '@dynamic/protocol';
import {
  ARENA_BOARDS,
  ARENA_SOURCE_LABEL,
  buildArenaBenchmarks,
  fetchArenaBoard,
  type ArenaBoard,
  type ArenaRow,
} from './arena.js';
import { modelMatchesExternalLabel } from './model-match.js';
import {
  discoverAntigravityAcpModels,
  type AntigravityAcpDiscoveryResult,
} from './drivers/antigravity-cli.js';

export type ModelCliProvider = 'claude' | 'codex' | 'antigravity';

export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
export const SWEBENCH_LEADERBOARDS_URL =
  'https://raw.githubusercontent.com/swe-bench/swe-bench.github.io/master/data/leaderboards.json';
export const LIVEBENCH_LATEST_CSV_URL = 'https://livebench.ai/data/20261216/table.csv';
export const LIVEBENCH_COHORT_LABEL = 'LiveBench 2026-12-16';
const LIVEBENCH_HOME_URL = 'https://livebench.ai/';
/** Used when the site's release list can't be read */
const LIVEBENCH_KNOWN_RELEASE = '20261216';

export interface FetchLiveCatalogOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxModelsPerVendor?: number;
  /** Optional injectable ACP model discovery override (for unit tests) */
  discoverAntigravityModels?: () => Promise<AntigravityAcpDiscoveryResult>;
}

export interface LiveModelsCatalogResult {
  vendors: Vendor[];
  models: ModelDefinition[];
  modelPrices: Record<string, ModelPrice>;
  warnings: string[];
  fetchedAt: string;
}

export interface VerifiedDomainScore {
  score: number;
  sourceName: string;
  sourceUrl: string;
}

export interface MainBotResearchScore {
  modelId: string;
  domain: string;
  score: number;
  sourceName: string;
  sourceUrl: string;
}

export interface FetchLiveBenchmarksOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Existing benchmarks so user-entered `手动录入` scores are ALWAYS preserved */
  existingBenchmarks?: Record<string, ModelBenchmark>;
  /** Source switches (`settings.benchmarks.sources`); a source is on unless set to false */
  sources?: Record<string, boolean>;
  /** Optional callback invoking the user's authenticated Coding Agent to research missing official scores */
  mainBotResearcher?: (prompt: string) => Promise<string>;
}

export interface LiveBenchmarksResult {
  benchmarks: Record<string, ModelBenchmark>;
  domainScores: Record<string, Record<string, VerifiedDomainScore>>;
  modelPrices: Record<string, ModelPrice>;
  updatedModels: ModelDefinition[];
  fetchedAt: string;
  errors: string[];
  sourcesSucceeded: string[];
}

interface OpenRouterPricingRaw {
  prompt?: string | number;
  completion?: string | number;
  input_cache_read?: string | number;
}

interface OpenRouterModelRaw {
  id?: string;
  name?: string;
  created?: number;
  context_length?: number;
  pricing?: OpenRouterPricingRaw;
}

interface SweBenchEntryRaw {
  name?: string;
  model_display?: string;
  model_org?: string;
  folder?: string;
  resolved?: number;
  checked?: boolean;
}

interface SweBenchLeaderboardRaw {
  name?: string;
  results?: SweBenchEntryRaw[];
}

const PROVIDER_TO_VENDOR: Record<ModelCliProvider, Vendor> = {
  claude: { id: 'anthropic', name: 'Anthropic' },
  codex: { id: 'openai', name: 'OpenAI' },
  antigravity: { id: 'antigravity', name: 'Antigravity' },
};

const EXCLUDED_MODEL_PATTERNS = [
  /:/, // :batch, :free, :beta, :extended, :thinking, :exacto
  /\b(image|audio|realtime|tts|whisper|embedding|moderation|safeguard|guard|live)\b/i,
  /nano-banana/i,
  /search-preview/i,
  /transcribe/i,
  /dall-e/i,
  /computer-use/i,
  /deep-research/i,
  /chat-latest/i,
  /-exp\b/i,
  /-\d{4}-\d{2}-\d{2}$/i,
  /-\d{8}$/i,
];

const SWEBENCH_BOARD_SPECS: Record<
  string,
  { id: string; name: string; what: string; domain: string }
> = {
  verified: {
    id: 'swe',
    name: 'SWE-bench Verified',
    what: '真实开源仓库 Issue 修复（人工校验集）',
    domain: 'code',
  },
  'bash-only': {
    id: 'swe-bash',
    name: 'SWE-bench Bash-only',
    what: '仅用终端命令完成真实仓库 Issue 修复',
    domain: 'code',
  },
  'bash only': {
    id: 'swe-bash',
    name: 'SWE-bench Bash-only',
    what: '仅用终端命令完成真实仓库 Issue 修复',
    domain: 'code',
  },
  multimodal: {
    id: 'swe-multimodal',
    name: 'SWE-bench Multimodal',
    what: '含界面截图与视觉信息的真实仓库修复',
    domain: 'vision',
  },
  multilingual: {
    id: 'swe-multilingual',
    name: 'SWE-bench Multilingual',
    what: '多编程语言真实开源仓库 Issue 修复',
    domain: 'code',
  },
  lite: {
    id: 'swe-lite',
    name: 'SWE-bench Lite',
    what: '真实开源仓库 Issue 修复（轻量集）',
    domain: 'code',
  },
};

const LIVEBENCH_METRIC_SPECS: Record<
  string,
  { id: string; name: string; what: string; domain: string }
> = {
  coding: {
    id: 'lcb',
    name: 'LiveBench Coding',
    what: 'LiveBench 实时编程评测（防数据污染）',
    domain: 'code',
  },
  reasoning: {
    id: 'livebench-reasoning',
    name: 'LiveBench Reasoning',
    what: 'LiveBench 逻辑与多步推理评测',
    domain: 'reason',
  },
  mathematics: {
    id: 'livebench-math',
    name: 'LiveBench Mathematics',
    what: 'LiveBench 数学竞赛与推导评测',
    domain: 'math',
  },
  language: {
    id: 'livebench-language',
    name: 'LiveBench Language',
    what: 'LiveBench 语言理解与文本处理评测',
    domain: 'text',
  },
  agent: {
    id: 'livebench-agent',
    name: 'LiveBench Agentic / IF',
    what: 'LiveBench 长程 Agent 与指令遵循评测',
    domain: 'agent',
  },
  data_analysis: {
    id: 'livebench-data',
    name: 'LiveBench Data Analysis',
    what: 'LiveBench 表格与数据分析评测',
    domain: 'data',
  },
  design: {
    id: 'livebench-design',
    name: 'LiveBench Design',
    what: 'LiveBench 界面设计与前端实现评测',
    domain: 'front',
  },
  research: {
    id: 'livebench-research',
    name: 'LiveBench Research',
    what: 'LiveBench 信息调研与事实准确性评测',
    domain: 'fact',
  },
};

const MAINBOT_DOMAIN_NAMES: Record<string, { name: string; what: string }> = {
  code: { name: '主 Bot 核验 · 写代码', what: '主 Bot 查证的官方公开编程榜单成绩' },
  front: { name: '主 Bot 核验 · 前端与界面', what: '主 Bot 查证的官方前端/WebDev 榜单成绩' },
  vision: { name: '主 Bot 核验 · 视觉', what: '主 Bot 查证的 MMMU / ScreenSpot 官方成绩' },
  reason: { name: '主 Bot 核验 · 推理', what: '主 Bot 查证的 GPQA / HLE 官方成绩' },
  agent: { name: '主 Bot 核验 · Agent 与工具', what: '主 Bot 查证的 OSWorld / τ²-bench 官方成绩' },
  math: { name: '主 Bot 核验 · 数学', what: '主 Bot 查证的官方数学基准成绩' },
  text: { name: '主 Bot 核验 · 语言', what: '主 Bot 查证的官方语言基准成绩' },
  data: { name: '主 Bot 核验 · 数据分析', what: '主 Bot 查证的官方数据分析基准成绩' },
  long: { name: '主 Bot 核验 · 长上下文', what: '主 Bot 查证的官方长上下文基准成绩' },
  fact: { name: '主 Bot 核验 · 事实准确', what: '主 Bot 查证的官方事实准确性成绩' },
};

/**
 * Determine supported reasoning effort levels for a model belonging to a Coding Agent CLI provider.
 */
export function inferSupportedEfforts(
  provider: ModelCliProvider,
  modelId: string,
): ReasoningEffort[] {
  const lower = modelId.toLowerCase();
  if (provider === 'claude') {
    if (lower.includes('haiku')) {
      return ['low', 'medium', 'high'];
    }
    return ['low', 'medium', 'high', 'xhigh', 'max'];
  }
  if (provider === 'codex') {
    return ['low', 'medium', 'high', 'xhigh'];
  }
  return ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
}

function roundPrice(usdPerM: number): number {
  return Math.round(usdPerM * 10000) / 10000;
}

function formatContextNote(contextLength?: number): string {
  if (!contextLength || !Number.isFinite(contextLength) || contextLength <= 0) {
    return 'OpenRouter 实时目录';
  }
  if (contextLength >= 1_000_000) {
    const m = contextLength / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M 上下文`;
  }
  return `${Math.round(contextLength / 1000)}K 上下文`;
}

function cleanDisplayName(rawName: string | undefined, fallbackId: string): string {
  const base = (rawName && rawName.trim()) || fallbackId;
  return base.replace(/^(Anthropic|OpenAI|Google):\s*/i, '').trim();
}

function stripVendorPrefix(modelId: string): string {
  const idx = modelId.indexOf('/');
  const withoutVendor = idx >= 0 ? modelId.slice(idx + 1) : modelId;
  const colonIdx = withoutVendor.indexOf(':');
  return colonIdx >= 0 ? withoutVendor.slice(0, colonIdx) : withoutVendor;
}

function toCliModelId(provider: ModelCliProvider, modelId: string): string {
  const bare = stripVendorPrefix(modelId);
  if (provider === 'claude') {
    return bare.replace(/(?<=\d)\.(?=\d)/g, '-');
  }
  return bare;
}

function matchesProviderModel(provider: ModelCliProvider, modelId: string): boolean {
  const lower = modelId.toLowerCase();
  if (provider === 'claude') {
    return lower.startsWith('anthropic/claude-');
  }
  if (provider === 'codex') {
    return (
      lower.startsWith('openai/gpt-') ||
      lower.startsWith('openai/o3') ||
      lower.startsWith('openai/o4') ||
      lower.startsWith('openai/codex')
    );
  }
  // Antigravity (agy) supports Google Gemini & Anthropic Claude models
  return lower.startsWith('google/gemini-') || lower.startsWith('anthropic/claude-');
}

function isCleanCodingCandidate(modelId: string): boolean {
  return !EXCLUDED_MODEL_PATTERNS.some((re) => re.test(modelId));
}

function parseOpenRouterPrice(
  modelId: string,
  pricing?: OpenRouterPricingRaw,
): ModelPrice | undefined {
  if (!pricing) return undefined;
  const prompt = Number(pricing.prompt);
  const completion = Number(pricing.completion);
  if (!Number.isFinite(prompt) || !Number.isFinite(completion) || prompt < 0 || completion < 0) {
    return undefined;
  }

  const cacheRaw =
    pricing.input_cache_read !== undefined ? Number(pricing.input_cache_read) : undefined;
  const cachePerM =
    cacheRaw !== undefined && Number.isFinite(cacheRaw) && cacheRaw >= 0
      ? roundPrice(cacheRaw * 1_000_000)
      : prompt > 0
        ? roundPrice(prompt * 0.1 * 1_000_000)
        : 0;

  return {
    modelId,
    inputPerM: roundPrice(prompt * 1_000_000),
    cacheReadPerM: cachePerM,
    outputPerM: roundPrice(completion * 1_000_000),
  };
}

async function fetchTextWithTimeout(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  accept = 'application/json, text/csv, text/plain',
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Accept: accept,
        'User-Agent': 'Dynamic-ADE/0.1',
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
    }
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonWithTimeout(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<unknown> {
  const text = await fetchTextWithTimeout(url, fetchImpl, timeoutMs, 'application/json');
  return JSON.parse(text);
}

function buildOfflineFallback(
  uniqueProviders: ModelCliProvider[],
  fetchedAt: string,
  reason: string,
): LiveModelsCatalogResult {
  const vendors: Vendor[] = [];
  const models: ModelDefinition[] = [];

  for (const provider of uniqueProviders) {
    vendors.push(PROVIDER_TO_VENDOR[provider]);
    if (provider === 'claude') {
      models.push(
        {
          id: 'sonnet',
          vendor: 'anthropic',
          name: 'Claude Sonnet (CLI)',
          note: '本机 Claude CLI 默认别名',
          cliModelId: 'sonnet',
          source: 'cli-offline-fallback',
          supportedEfforts: inferSupportedEfforts('claude', 'sonnet'),
        },
        {
          id: 'opus',
          vendor: 'anthropic',
          name: 'Claude Opus (CLI)',
          note: '本机 Claude CLI 别名',
          cliModelId: 'opus',
          source: 'cli-offline-fallback',
          supportedEfforts: inferSupportedEfforts('claude', 'opus'),
        },
        {
          id: 'haiku',
          vendor: 'anthropic',
          name: 'Claude Haiku (CLI)',
          note: '本机 Claude CLI 别名',
          cliModelId: 'haiku',
          source: 'cli-offline-fallback',
          supportedEfforts: inferSupportedEfforts('claude', 'haiku'),
        },
      );
    } else if (provider === 'codex') {
      models.push({
        id: 'codex',
        vendor: 'openai',
        name: 'Codex Default (CLI)',
        note: '本机 Codex CLI 默认模型',
        cliModelId: 'codex',
        source: 'cli-offline-fallback',
        supportedEfforts: inferSupportedEfforts('codex', 'codex'),
      });
    } else if (provider === 'antigravity') {
      models.push(
        {
          id: 'google/gemini-2.5-pro',
          vendor: 'antigravity',
          name: 'Gemini 2.5 Pro (Antigravity CLI)',
          note: '本机 Antigravity CLI 默认别名',
          cliModelId: 'gemini-2.5-pro',
          source: 'cli-offline-fallback',
          supportedEfforts: inferSupportedEfforts('antigravity', 'gemini-2.5-pro'),
        },
        {
          id: 'google/gemini-2.5-flash',
          vendor: 'antigravity',
          name: 'Gemini 2.5 Flash (Antigravity CLI)',
          note: '本机 Antigravity CLI 别名',
          cliModelId: 'gemini-2.5-flash',
          source: 'cli-offline-fallback',
          supportedEfforts: inferSupportedEfforts('antigravity', 'gemini-2.5-flash'),
        },
      );
    }
  }

  return {
    vendors,
    models,
    modelPrices: {},
    warnings: [
      `离线模式：无法访问 OpenRouter 目录（${reason}），仅列出已认证 CLI 默认别名，价格留空`,
    ],
    fetchedAt,
  };
}

/**
 * Fetch real, live first-party models and real pricing from OpenRouter ONLY for the user's
 * currently authenticated Coding Agent CLI providers (`claude`, `codex`, `antigravity`).
 *
 * Honesty guarantees:
 * - Empty authenticatedProviders -> empty catalog (zero phantom models).
 * - Unauthenticated providers are NEVER included.
 * - Offline fallback lists only authenticated CLI aliases with empty `modelPrices: {}` and an explicit warning.
 */
export async function fetchLiveModelsForProviders(
  authenticatedProviders: ModelCliProvider[],
  options: FetchLiveCatalogOptions = {},
): Promise<LiveModelsCatalogResult> {
  const fetchedAt = new Date().toISOString();
  const uniqueProviders = [...new Set(authenticatedProviders)].filter(
    (p): p is ModelCliProvider => p in PROVIDER_TO_VENDOR,
  );

  if (uniqueProviders.length === 0) {
    return {
      vendors: [],
      models: [],
      modelPrices: {},
      warnings: [],
      fetchedAt,
    };
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxModelsPerVendor = options.maxModelsPerVendor ?? 10;
  const hasAntigravity = uniqueProviders.includes('antigravity');

  // Run Antigravity ACP model discovery and OpenRouter catalog fetch in parallel
  // so startup sync latency is max(agy, openrouter) instead of sum(agy, openrouter).
  const agyTask: Promise<AntigravityAcpDiscoveryResult | undefined> = hasAntigravity
    ? (async () => {
        const discoverFn =
          options.discoverAntigravityModels ??
          (() => discoverAntigravityAcpModels({ timeoutMs: 30_000 }));
        try {
          return await discoverFn();
        } catch (err) {
          return {
            models: [],
            rawConfigOptions: [],
            authenticated: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      })()
    : Promise.resolve(undefined);

  const openRouterTask: Promise<{
    rawModels: OpenRouterModelRaw[] | null;
    error?: string;
  }> = (async () => {
    try {
      const payload = (await fetchJsonWithTimeout(
        OPENROUTER_MODELS_URL,
        fetchImpl,
        timeoutMs,
      )) as { data?: OpenRouterModelRaw[] };
      const data = Array.isArray(payload?.data) ? payload.data : null;
      return {
        rawModels: data,
        error: data ? undefined : 'OpenRouter 响应缺少 data 数组',
      };
    } catch (err) {
      return {
        rawModels: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  })();

  const [agyDiscovery, openRouterRes] = await Promise.all([agyTask, openRouterTask]);
  const rawModels = openRouterRes.rawModels;
  const openRouterError = openRouterRes.error;

  // If OpenRouter failed and we have no ACP-discovered models either, return honest offline fallback
  if (!rawModels && (!agyDiscovery || agyDiscovery.models.length === 0)) {
    return buildOfflineFallback(uniqueProviders, fetchedAt, openRouterError ?? '网络不可用');
  }

  const vendors: Vendor[] = [];
  const models: ModelDefinition[] = [];
  const modelPrices: Record<string, ModelPrice> = {};
  const warnings: string[] = [];
  const seenIds = new Set<string>();
  const hasClaudeAuth = uniqueProviders.includes('claude');

  if (openRouterError) {
    warnings.push(`OpenRouter 定价暂不可用（${openRouterError}），部分模型价格留空`);
  }

  const familyPriority = (provider: ModelCliProvider, modelId: string): number => {
    const lower = modelId.toLowerCase();
    if (provider === 'claude') {
      return /\b(opus|sonnet|haiku)\b/.test(lower.replace(/[-/]/g, ' ')) ? 0 : 1;
    }
    if (provider === 'codex') {
      return /\b(codex|gpt|o3|o4)\b/.test(lower.replace(/[-/]/g, ' ')) ? 0 : 1;
    }
    if (lower.startsWith('google/gemini-')) return 0;
    if (lower.startsWith('anthropic/claude-') && /\b(opus|sonnet|haiku)\b/.test(lower.replace(/[-/]/g, ' '))) {
      return 1;
    }
    return 2;
  };

  for (const provider of uniqueProviders) {
    const vendor = PROVIDER_TO_VENDOR[provider];
    vendors.push(vendor);

    // Antigravity: prefer REAL subscription models discovered from `agy acp --stdio`
    if (provider === 'antigravity' && agyDiscovery && agyDiscovery.models.length > 0) {
      const orCandidates = (rawModels ?? []).filter(
        (m): m is Required<Pick<OpenRouterModelRaw, 'id'>> & OpenRouterModelRaw =>
          typeof m.id === 'string' && !m.id.includes(':'),
      );

      for (const acpModel of agyDiscovery.models) {
        const modelId = acpModel.id.includes('/') ? acpModel.id : `antigravity/${acpModel.id}`;
        if (seenIds.has(modelId)) continue;
        seenIds.add(modelId);

        // Enrich with OpenRouter pricing & context window when matched by name/slug
        const orMatch = orCandidates.find(
          (item) =>
            modelMatchesExternalLabel(
              { id: acpModel.id, name: acpModel.name, cliModelId: acpModel.id },
              item.name || item.id,
            ) ||
            modelMatchesExternalLabel(
              { id: acpModel.id, name: acpModel.name, cliModelId: acpModel.id },
              item.id,
            ),
        );

        const contextWindow =
          typeof orMatch?.context_length === 'number' &&
          Number.isInteger(orMatch.context_length) &&
          orMatch.context_length > 0
            ? orMatch.context_length
            : undefined;

        models.push({
          id: modelId,
          vendor: vendor.id,
          name: acpModel.name,
          note: acpModel.description?.trim() || (contextWindow ? formatContextNote(contextWindow) : ''),
          cliModelId: acpModel.id,
          contextWindow,
          source: 'antigravity-acp',
          supportedEfforts: acpModel.supportedEfforts ?? inferSupportedEfforts('antigravity', acpModel.id),
        });

        const price = parseOpenRouterPrice(modelId, orMatch?.pricing);
        if (price) {
          modelPrices[modelId] = price;
        }
      }
      continue;
    }

    if (!rawModels) {
      // Offline fallback for non-antigravity providers when ACP succeeded but OpenRouter failed
      const partial = buildOfflineFallback([provider], fetchedAt, openRouterError ?? '离线');
      for (const m of partial.models) {
        if (!seenIds.has(m.id)) {
          seenIds.add(m.id);
          models.push(m);
        }
      }
      continue;
    }

    const matched = rawModels
      .filter((m): m is Required<Pick<OpenRouterModelRaw, 'id'>> & OpenRouterModelRaw => {
        if (typeof m.id !== 'string') return false;
        if (!matchesProviderModel(provider, m.id) || !isCleanCodingCandidate(m.id)) {
          return false;
        }
        if (provider === 'antigravity' && hasClaudeAuth && m.id.toLowerCase().startsWith('anthropic/')) {
          return false;
        }
        return true;
      })
      .sort(
        (a, b) =>
          familyPriority(provider, a.id) - familyPriority(provider, b.id) ||
          (b.created ?? 0) - (a.created ?? 0),
      );

    const selected = matched.slice(0, maxModelsPerVendor);

    for (const raw of selected) {
      if (seenIds.has(raw.id)) continue;
      seenIds.add(raw.id);

      const contextWindow =
        typeof raw.context_length === 'number' &&
        Number.isInteger(raw.context_length) &&
        raw.context_length > 0
          ? raw.context_length
          : undefined;

      const def: ModelDefinition = {
        id: raw.id,
        vendor: vendor.id,
        name: cleanDisplayName(raw.name, raw.id),
        note: formatContextNote(contextWindow),
        cliModelId: toCliModelId(provider, raw.id),
        contextWindow,
        source: OPENROUTER_MODELS_URL,
        supportedEfforts: inferSupportedEfforts(provider, raw.id),
      };
      models.push(def);

      const price = parseOpenRouterPrice(raw.id, raw.pricing);
      if (price) {
        modelPrices[raw.id] = price;
      }
    }

    if (selected.length === 0) {
      warnings.push(`OpenRouter 目录中未匹配到 ${vendor.name} 的可用模型`);
    }
  }

  return {
    vendors,
    models,
    modelPrices,
    warnings,
    fetchedAt,
  };
}

export function modelMatchesLeaderboardEntry(
  model: Pick<ModelDefinition, 'id' | 'name' | 'cliModelId'>,
  entry: SweBenchEntryRaw,
): boolean {
  const entryLabel = (entry.model_display || entry.name || '').trim();
  return modelMatchesExternalLabel(model, entryLabel);
}

/** LiveBench keeps its release list inside the site's script, as an array of YYYYMMDD strings. */
export function parseLiveBenchReleases(script: string): string[] {
  const lists = script.match(/\["20\d{6}"(?:,"20\d{6}")*\]/g) ?? [];
  return [...new Set(lists.flatMap((l) => JSON.parse(l) as string[]))].sort();
}

/** Newest LiveBench table; one release per fetch, never mixed. Falls back to the known release. */
async function fetchLiveBenchTable(
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ date: string; csv: string }> {
  const label = (r: string) => `${r.slice(0, 4)}-${r.slice(4, 6)}-${r.slice(6)}`;
  try {
    const lookupMs = Math.min(timeoutMs, 6000);
    const html = await fetchTextWithTimeout(LIVEBENCH_HOME_URL, fetchImpl, lookupMs, 'text/html');
    const src = /src="([^"]*main[^"]*\.js)"/.exec(html)?.[1];
    if (src) {
      const scriptUrl = new URL(src, LIVEBENCH_HOME_URL);
      if (scriptUrl.origin === new URL(LIVEBENCH_HOME_URL).origin) {
        const script = await fetchTextWithTimeout(scriptUrl.href, fetchImpl, lookupMs, '*/*');
        const newest = parseLiveBenchReleases(script).at(-1);
        if (newest && newest > LIVEBENCH_KNOWN_RELEASE) {
          const url = `${LIVEBENCH_HOME_URL}data/${newest}/table.csv`;
          const csv = await fetchTextWithTimeout(url, fetchImpl, timeoutMs, 'text/csv, text/plain');
          if (/^model,/i.test(csv.replace(/^\uFEFF/, ''))) return { date: label(newest), csv };
        }
      }
    }
  } catch {
    // The known release below still gives real scores
  }
  const csv = await fetchTextWithTimeout(
    LIVEBENCH_LATEST_CSV_URL,
    fetchImpl,
    timeoutMs,
    'text/csv, text/plain',
  );
  return { date: label(LIVEBENCH_KNOWN_RELEASE), csv };
}

/**
 * Simple RFC-4180 compliant CSV parser for LiveBench table.csv files.
 */
export function parseCsvTable(csvText: string): Array<Record<string, string>> {
  const lines = csvText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];

  const splitRow = (line: string): string[] => {
    const cols: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        cols.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cols.push(cur.trim());
    return cols;
  };

  const headers = splitRow(lines[0]);
  const rows: Array<Record<string, string>> = [];
  for (let i = 1; i < lines.length; i++) {
    const values = splitRow(lines[i]);
    const row: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      row[headers[c]] = values[c] ?? '';
    }
    rows.push(row);
  }
  return rows;
}

function parseNumericScore(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === 'n/a' || trimmed === 'na' || trimmed === '-' || trimmed === 'null') {
    return undefined;
  }
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0 || n > 100) return undefined;
  return Math.round(n * 100) / 100;
}

function averageScores(nums: number[]): number | undefined {
  if (nums.length === 0) return undefined;
  const avg = nums.reduce((a, b) => a + b, 0) / nums.length;
  return Math.round(avg * 100) / 100;
}

/**
 * Parse a single unified LiveBench CSV cohort (`data/<release>/table.csv`)
 * into normalized category scores per model. Strictly single-cohort — never mixes releases.
 */
export function extractLiveBenchScores(
  csvText: string,
  models: ModelDefinition[],
): Record<string, Record<string, number>> {
  const rows = parseCsvTable(csvText);
  if (rows.length === 0) return {};

  const metricScores: Record<string, Record<string, number>> = {};

  const recordBest = (metricKey: string, modelId: string, score: number): void => {
    if (!metricScores[metricKey]) metricScores[metricKey] = {};
    const prev = metricScores[metricKey][modelId];
    if (prev === undefined || score > prev) {
      metricScores[metricKey][modelId] = score;
    }
  };

  for (const row of rows) {
    const modelLabel = row.model || row.Model || '';
    if (!modelLabel) continue;

    const matchedModels = models.filter((m) => modelMatchesExternalLabel(m, modelLabel));
    if (matchedModels.length === 0) continue;

    const codingScore = parseNumericScore(row.coding);
    const reasoningScore = parseNumericScore(row.reasoning);
    const mathScore = parseNumericScore(row.mathematics ?? row.math);
    const languageScore = parseNumericScore(row.language);
    const agentScore = averageScores(
      [parseNumericScore(row.long_agentic), parseNumericScore(row.browser), parseNumericScore(row.if)].filter(
        (v): v is number => v !== undefined,
      ),
    );
    const dataScore = parseNumericScore(row.data_analysis);
    const designScore = parseNumericScore(row.design);
    const researchScore = parseNumericScore(row.research);

    for (const model of matchedModels) {
      if (codingScore !== undefined) recordBest('coding', model.id, codingScore);
      if (reasoningScore !== undefined) recordBest('reasoning', model.id, reasoningScore);
      if (mathScore !== undefined) recordBest('mathematics', model.id, mathScore);
      if (languageScore !== undefined) recordBest('language', model.id, languageScore);
      if (agentScore !== undefined) recordBest('agent', model.id, agentScore);
      if (dataScore !== undefined) recordBest('data_analysis', model.id, dataScore);
      if (designScore !== undefined) recordBest('design', model.id, designScore);
      if (researchScore !== undefined) recordBest('research', model.id, researchScore);
    }
  }

  return metricScores;
}

/**
 * Build a crisp, focused research prompt for Main Bot benchmark lookup (`主 Bot 联网补全`).
 * Prioritizes models no board has scored at all; if every model has some score, selects up to
 * `maxModels` missing secondary
 * domains (`vision` / `math` / `long`). Capping at `maxModels = 6` keeps search duration fast (~25–60s).
 */
export function buildMainBotBenchmarkPrompt(
  models: ModelDefinition[],
  existingBenchmarks: Record<string, ModelBenchmark>,
  maxModels = 6,
): { prompt: string; targetModels: ModelDefinition[] } {
  const cap = Math.max(1, Math.floor(maxModels));
  // Routers pick other models and never appear on a public board; asking about them wastes the slots.
  const candidates = models.filter((m) => !/\borchestrator\b/i.test(m.name));
  const missingEverywhere = candidates.filter(
    (m) => !Object.values(existingBenchmarks).some((b) => m.id in b.scores),
  );

  let targetModels: ModelDefinition[];
  let focusHint: string;

  if (missingEverywhere.length > 0) {
    targetModels = missingEverywhere.slice(0, cap);
    focusHint =
      '重点补全这些模型在 LiveBench 2026、SWE-bench、Artificial Analysis、GPQA、MMMU、OSWorld 的官方成绩。';
  } else {
    const hasSecondary = (modelId: string, keys: string[]): boolean =>
      keys.some((k) => {
        const sc = existingBenchmarks[k]?.scores;
        return Boolean(sc && modelId in sc);
      });

    const missingSecondary = candidates.filter(
      (m) =>
        !hasSecondary(m.id, ['arena-vision', 'mainbot-vision', 'swe-multimodal', 'mmmu', 'screenspot']) ||
        !hasSecondary(m.id, ['arena-math', 'mainbot-math', 'livebench-math']) ||
        !hasSecondary(m.id, ['arena-long', 'mainbot-long', 'mrcr']),
    );
    targetModels = (missingSecondary.length > 0 ? missingSecondary : candidates).slice(0, cap);
    focusHint =
      '这些模型已有主榜成绩，请重点补全视觉（MMMU / ScreenSpot）、数学（LiveBench Math / AIME）、长上下文（MRCR）与 Agent（OSWorld / τ²-bench）等次级领域官方成绩。';
  }

  const modelLines = targetModels.map((m) => `- ${m.id} (${m.name})`).join('\n');
  const prompt = [
    '请使用联网搜索查证以下模型在权威公开排行榜（LiveBench 2026、SWE-bench、Artificial Analysis、GPQA、MMMU、OSWorld）的最新官方成绩。',
    focusHint,
    '执行约束：',
    '1. 最多执行 3–4 次高命中率的汇总榜搜索，避免逐项发散查询导致超时。',
    '2. 必须严格使用下方列出的精确 modelId 字符串，绝不改写 modelId。',
    '3. 只输出你能附上真实 https:// 官方来源链接且分数在 0–100 范围内的公开成绩；查不到的直接省略，绝不估算或编造。',
    '4. 最终只返回严格 JSON（不要附带多余解释）：',
    '{"scores":[{"modelId":"...","domain":"code|front|vision|reason|agent|math|text|data|long|fact","score":0,"sourceName":"...","sourceUrl":"https://..."}]}',
    '',
    '待查证模型（精确 modelId）：',
    modelLines,
  ].join('\n');

  return { prompt, targetModels };
}

/**
 * Pure helper merging validated `MainBotResearchScore[]` into a cloned copy of `existingBenchmarks`.
 * Preserves all existing benchmarks and user-entered `手动录入` scores intact.
 */
export function mergeMainBotScoresIntoBenchmarks(
  existingBenchmarks: Record<string, ModelBenchmark>,
  verifiedEntries: MainBotResearchScore[],
  fetchedAt: string,
): { benchmarks: Record<string, ModelBenchmark>; addedCount: number } {
  const benchmarks: Record<string, ModelBenchmark> = {};
  for (const [id, bench] of Object.entries(existingBenchmarks)) {
    benchmarks[id] = {
      ...bench,
      scores: { ...bench.scores },
    };
  }

  let addedCount = 0;
  for (const entry of verifiedEntries) {
    const benchId = `mainbot-${entry.domain}`;
    const meta = MAINBOT_DOMAIN_NAMES[entry.domain] ?? {
      name: `主 Bot 核验 · ${entry.domain}`,
      what: '主 Bot 实时查证的官方公开榜单成绩',
    };
    const prev = benchmarks[benchId];
    if (!prev) {
      benchmarks[benchId] = {
        id: benchId,
        name: meta.name,
        what: meta.what,
        src: entry.sourceName,
        cohort: entry.sourceName,
        unit: '%',
        scores: { [entry.modelId]: entry.score },
        sourceUrl: entry.sourceUrl,
        fetchedAt,
        verified: true,
      };
      addedCount += 1;
    } else {
      // Never overwrite a manual entry if benchId somehow belonged to manual data
      if (prev.src === '手动录入') continue;
      if (prev.scores[entry.modelId] !== entry.score) {
        prev.scores[entry.modelId] = entry.score;
        addedCount += 1;
      }
      prev.fetchedAt = fetchedAt;
      prev.verified = true;
      if (!prev.sourceUrl) prev.sourceUrl = entry.sourceUrl;
      if (!prev.cohort) prev.cohort = entry.sourceName;
    }
  }

  return { benchmarks, addedCount };
}

/**
 * Parse and strictly validate JSON returned by the optional `mainBotResearcher` callback.
 * ONLY accepts entries with:
 * - modelId present in `allowedModelIds`
 * - real `https://` `sourceUrl`
 * - numeric `score` in [0, 100]
 * - non-empty `domain` and `sourceName`
 */
export function parseMainBotResearchResponse(
  rawText: string,
  allowedModelIds: Set<string>,
): MainBotResearchScore[] {
  const trimmed = rawText.trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    return [];
  }

  const scoresArr =
    parsed && typeof parsed === 'object' && Array.isArray((parsed as { scores?: unknown }).scores)
      ? ((parsed as { scores: unknown[] }).scores)
      : [];

  const accepted: MainBotResearchScore[] = [];
  for (const item of scoresArr) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const modelId = typeof obj.modelId === 'string' ? obj.modelId.trim() : '';
    const domain = typeof obj.domain === 'string' ? obj.domain.trim().toLowerCase() : '';
    const score = typeof obj.score === 'number' ? obj.score : Number.NaN;
    const sourceName = typeof obj.sourceName === 'string' ? obj.sourceName.trim() : '';
    const sourceUrl = typeof obj.sourceUrl === 'string' ? obj.sourceUrl.trim() : '';

    if (!allowedModelIds.has(modelId)) continue;
    if (!domain || !sourceName) continue;
    if (!Number.isFinite(score) || score < 0 || score > 100) continue;
    if (!sourceUrl.startsWith('https://') || sourceUrl.length < 12) continue;

    accepted.push({
      modelId,
      domain,
      score: Math.round(score * 100) / 100,
      sourceName,
      sourceUrl,
    });
  }

  return accepted;
}

/**
 * Fetch REAL multi-source live benchmarks:
 * 1. SWE-bench Official (`Verified`, `Bash-only`, `Multilingual`, `Multimodal`, `Lite`) -> `code` & `vision`
 * 2. LiveBench Official (`livebench.ai`) -> `code`, `reason`, `math`, `text`, `agent`, `data`, `front`, `fact`
 * 3. OpenRouter Pricing & Capabilities -> real `modelPrices` & `contextWindow`
 * 4. LMArena leaderboard dataset -> human-preference Elo, incl. vision, math and long inputs
 * 5. Optional Main Bot Live Research (`options.mainBotResearcher`) -> strict `https://` verified lookup
 *
 * STRICT HONESTY RULES:
 * - Any model/benchmark pair NOT found in a real fetched source is strictly omitted (left blank).
 * - Existing user-entered `手动录入` benchmarks/scores are ALWAYS preserved.
 * - Main Bot findings, and the last result of a source that failed this time, are kept too.
 * - Network/parse failures are reported honestly in `errors[]`.
 */
export async function fetchLiveBenchmarks(
  models: ModelDefinition[],
  options: FetchLiveBenchmarksOptions = {},
): Promise<LiveBenchmarksResult> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;
  const fetchedAt = new Date().toISOString();
  const benchmarks: Record<string, ModelBenchmark> = {};
  const domainScores: Record<string, Record<string, VerifiedDomainScore>> = {};
  const modelPrices: Record<string, ModelPrice> = {};
  const updatedModels = models.map((m) => ({ ...m }));
  const errors: string[] = [];
  const sourcesSucceeded: string[] = [];

  const recordDomainScore = (
    domain: string,
    modelId: string,
    score: number,
    sourceName: string,
    sourceUrl: string,
  ): void => {
    if (!domainScores[domain]) domainScores[domain] = {};
    const existing = domainScores[domain][modelId];
    if (!existing || score > existing.score) {
      domainScores[domain][modelId] = { score, sourceName, sourceUrl };
    }
  };

  const isOn = (source: string): boolean => options.sources?.[source] !== false;
  /** Sources that were asked but did not answer; their previous scores stay */
  const failedSrcPrefixes: string[] = [];
  const skipped = Symbol('source switched off');
  const ask = <T>(source: string, run: () => Promise<T>): Promise<T | typeof skipped> =>
    isOn(source) ? run() : Promise.resolve(skipped);

  const [sweSettled, liveBenchSettled, orSettled, arenaSettled] = await Promise.allSettled([
    ask('swebench', () => fetchJsonWithTimeout(SWEBENCH_LEADERBOARDS_URL, fetchImpl, timeoutMs)),
    ask('livebench', () => fetchLiveBenchTable(fetchImpl, timeoutMs)),
    ask('openrouter', () => fetchJsonWithTimeout(OPENROUTER_MODELS_URL, fetchImpl, timeoutMs)),
    ask('lmarena', () =>
      Promise.allSettled(ARENA_BOARDS.map((board) => fetchArenaBoard(board, fetchImpl, timeoutMs))),
    ),
  ]);

  // 1. Official SWE-bench Leaderboards (each board is its own strict single cohort)
  if (sweSettled.status === 'fulfilled' && sweSettled.value === skipped) {
    // switched off
  } else if (sweSettled.status === 'fulfilled') {
    const payload = sweSettled.value as { leaderboards?: SweBenchLeaderboardRaw[] };
    const boards = Array.isArray(payload?.leaderboards) ? payload.leaderboards : null;
    if (!boards) {
      errors.push('SWE-bench 响应格式无效（缺少 leaderboards 数组）');
      failedSrcPrefixes.push('SWE-bench');
    } else {
      sourcesSucceeded.push('SWE-bench Official');
      for (const board of boards) {
        const key = (board.name ?? '').trim().toLowerCase();
        const spec = SWEBENCH_BOARD_SPECS[key];
        if (!spec || !Array.isArray(board.results)) continue;

        const scores: Record<string, number> = {};
        for (const model of updatedModels) {
          let bestScore: number | undefined;
          for (const entry of board.results) {
            if (typeof entry.resolved !== 'number' || !Number.isFinite(entry.resolved)) {
              continue;
            }
            if (!modelMatchesLeaderboardEntry(model, entry)) {
              continue;
            }
            if (bestScore === undefined || entry.resolved > bestScore) {
              bestScore = Math.round(entry.resolved * 100) / 100;
            }
          }
          if (bestScore !== undefined) {
            scores[model.id] = bestScore;
            recordDomainScore(
              spec.domain,
              model.id,
              bestScore,
              spec.name,
              'https://www.swebench.com/',
            );
          }
        }

        // A board that lists none of these models would only add an empty column
        if (Object.keys(scores).length === 0) continue;
        benchmarks[spec.id] = {
          id: spec.id,
          name: spec.name,
          what: spec.what,
          src: 'SWE-bench Official',
          cohort: spec.name,
          unit: '%',
          scores,
          sourceUrl: 'https://www.swebench.com/',
          fetchedAt,
          verified: true,
        };
      }
    }
  } else {
    const msg =
      sweSettled.reason instanceof Error ? sweSettled.reason.message : String(sweSettled.reason);
    errors.push(`无法获取 SWE-bench 官方榜单：${msg}`);
    failedSrcPrefixes.push('SWE-bench');
  }

  // 2. Official LiveBench Single Unified Cohort — NEVER mix older benchmark versions
  if (liveBenchSettled.status === 'fulfilled' && typeof liveBenchSettled.value === 'object') {
    const { date: liveBenchDate, csv: liveBenchCsv } = liveBenchSettled.value;
    const liveBenchScores = extractLiveBenchScores(liveBenchCsv, updatedModels);
    const hasValidCsv =
      Object.keys(liveBenchScores).length > 0 || liveBenchCsv.includes(',');
    if (hasValidCsv) {
      sourcesSucceeded.push(`LiveBench Official (${liveBenchDate})`);
      for (const [metricKey, scoreMap] of Object.entries(liveBenchScores)) {
        const spec = LIVEBENCH_METRIC_SPECS[metricKey];
        if (!spec || Object.keys(scoreMap).length === 0) continue;

        benchmarks[spec.id] = {
          id: spec.id,
          name: spec.name,
          what: spec.what,
          src: `LiveBench Official (${liveBenchDate})`,
          cohort: `LiveBench ${liveBenchDate}`,
          unit: '%',
          scores: scoreMap,
          sourceUrl: 'https://livebench.ai/',
          fetchedAt,
          verified: true,
        };
        for (const [modelId, score] of Object.entries(scoreMap)) {
          recordDomainScore(
            spec.domain,
            modelId,
            score,
            `${spec.name} (${liveBenchDate})`,
            'https://livebench.ai/',
          );
        }
      }
    } else {
      errors.push('无法获取 LiveBench 官方榜单：LiveBench CSV 解析为空');
      failedSrcPrefixes.push('LiveBench');
    }
  } else if (liveBenchSettled.status === 'rejected') {
    const reason =
      liveBenchSettled.reason instanceof Error
        ? liveBenchSettled.reason.message
        : String(liveBenchSettled.reason);
    errors.push(`无法获取 LiveBench 官方榜单：${reason}`);
    failedSrcPrefixes.push('LiveBench');
  }

  // 3. OpenRouter Live Pricing & Context Window Refresh
  if (orSettled.status === 'fulfilled' && orSettled.value === skipped) {
    // switched off
  } else if (orSettled.status === 'fulfilled') {
    const payload = orSettled.value as { data?: OpenRouterModelRaw[] };
    const rawList = Array.isArray(payload?.data) ? payload.data : null;
    if (!rawList) {
      errors.push('OpenRouter 定价响应格式无效（缺少 data 数组）');
    } else {
      sourcesSucceeded.push('OpenRouter Pricing API');
      const byId = new Map<string, OpenRouterModelRaw>();
      const byCliId = new Map<string, OpenRouterModelRaw>();
      for (const item of rawList) {
        if (typeof item.id !== 'string' || item.id.includes(':')) continue;
        byId.set(item.id.toLowerCase(), item);
        const stripped = stripVendorPrefix(item.id).toLowerCase();
        if (!byCliId.has(stripped)) {
          byCliId.set(stripped, item);
        }
        const hyphenated = stripped.replace(/(?<=\d)\.(?=\d)/g, '-');
        if (!byCliId.has(hyphenated)) {
          byCliId.set(hyphenated, item);
        }
      }

      for (const model of updatedModels) {
        const hit =
          byId.get(model.id.toLowerCase()) ??
          (model.cliModelId ? byCliId.get(model.cliModelId.toLowerCase()) : undefined);
        if (!hit) continue;

        const price = parseOpenRouterPrice(model.id, hit.pricing);
        if (price) {
          modelPrices[model.id] = price;
        }
        if (
          typeof hit.context_length === 'number' &&
          Number.isInteger(hit.context_length) &&
          hit.context_length > 0
        ) {
          model.contextWindow = hit.context_length;
        }
      }
    }
  } else {
    const msg =
      orSettled.reason instanceof Error ? orSettled.reason.message : String(orSettled.reason);
    errors.push(`无法获取 OpenRouter 实时定价：${msg}`);
  }

  // 4. LMArena leaderboard dataset
  if (arenaSettled.status === 'fulfilled' && Array.isArray(arenaSettled.value)) {
    const boards: Partial<Record<ArenaBoard, ArenaRow[]>> = {};
    const failures: string[] = [];
    arenaSettled.value.forEach((settled, i) => {
      if (settled.status === 'fulfilled') boards[ARENA_BOARDS[i]] = settled.value;
      else {
        failures.push(settled.reason instanceof Error ? settled.reason.message : String(settled.reason));
      }
    });
    if (failures.length > 0) {
      errors.push(`无法获取 LMArena 官方榜单（${failures.length}/${ARENA_BOARDS.length}）：${failures[0]}`);
      failedSrcPrefixes.push('LMArena');
    }
    if (failures.length < ARENA_BOARDS.length) sourcesSucceeded.push(ARENA_SOURCE_LABEL);
    for (const { bench } of buildArenaBenchmarks(boards, updatedModels, fetchedAt)) {
      benchmarks[bench.id] = bench;
    }
  }

  // 5. Optional Main Bot Live Research Callback
  if (options.mainBotResearcher && updatedModels.length > 0) {
    const { prompt, targetModels } = buildMainBotBenchmarkPrompt(updatedModels, benchmarks);
    const allowedIds = new Set(updatedModels.map((m) => m.id));

    if (targetModels.length > 0) {
      try {
        const raw = await options.mainBotResearcher(prompt);
        const verifiedEntries = parseMainBotResearchResponse(raw, allowedIds);
        if (verifiedEntries.length > 0) {
          sourcesSucceeded.push('主 Bot 官网与公开榜抓取');
          const merged = mergeMainBotScoresIntoBenchmarks(benchmarks, verifiedEntries, fetchedAt);
          for (const [id, bench] of Object.entries(merged.benchmarks)) {
            benchmarks[id] = bench;
          }
          for (const entry of verifiedEntries) {
            recordDomainScore(
              entry.domain,
              entry.modelId,
              entry.score,
              entry.sourceName,
              entry.sourceUrl,
            );
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`主 Bot 联网核验失败：${msg}`);
      }
    }
  }

  // 6. Keep what this run could not have fetched: manual scores, Main Bot findings, failed sources
  if (options.existingBenchmarks) {
    for (const [id, prevBench] of Object.entries(options.existingBenchmarks)) {
      const isManual = prevBench.src === '手动录入' || id.startsWith('manual-');
      if (!isManual) {
        const keep =
          id.startsWith('mainbot-') || failedSrcPrefixes.some((p) => prevBench.src.startsWith(p));
        if (!keep || Object.keys(prevBench.scores).length === 0) continue;
        const fresh = benchmarks[id];
        if (!fresh) benchmarks[id] = { ...prevBench, scores: { ...prevBench.scores } };
        else if (id.startsWith('mainbot-')) {
          benchmarks[id] = { ...fresh, scores: { ...prevBench.scores, ...fresh.scores } };
        }
        continue;
      }
      const current = benchmarks[id];
      if (!current) {
        benchmarks[id] = {
          ...prevBench,
          scores: { ...prevBench.scores },
        };
      } else {
        benchmarks[id] = {
          ...current,
          scores: {
            ...current.scores,
            ...prevBench.scores,
          },
        };
      }
    }
  }

  return {
    benchmarks,
    domainScores,
    modelPrices,
    updatedModels,
    fetchedAt,
    errors,
    sourcesSucceeded,
  };
}
