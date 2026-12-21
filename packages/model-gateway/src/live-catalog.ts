import type {
  ModelBenchmark,
  ModelDefinition,
  ModelPrice,
  Vendor,
} from '@dynamic/protocol';

export type ModelCliProvider = 'claude' | 'codex' | 'gemini';

export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
export const SWEBENCH_LEADERBOARDS_URL =
  'https://raw.githubusercontent.com/swe-bench/swe-bench.github.io/master/data/leaderboards.json';

export interface FetchLiveCatalogOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxModelsPerVendor?: number;
}

export interface LiveModelsCatalogResult {
  vendors: Vendor[];
  models: ModelDefinition[];
  modelPrices: Record<string, ModelPrice>;
  warnings: string[];
  fetchedAt: string;
}

export interface FetchLiveBenchmarksOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface LiveBenchmarksResult {
  benchmarks: Record<string, ModelBenchmark>;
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
  gemini: { id: 'google', name: 'Google' },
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
  /-\d{4}-\d{2}-\d{2}$/i, // dated snapshot duplicates when unversioned alias exists
  /-\d{8}$/i,
];

const SWEBENCH_BOARD_SPECS: Record<
  string,
  { id: string; name: string; what: string }
> = {
  verified: {
    id: 'swe',
    name: 'SWE-bench Verified',
    what: '真实开源仓库 Issue 修复（人工校验集）',
  },
  'bash-only': {
    id: 'swe-bash',
    name: 'SWE-bench Bash-only',
    what: '仅用终端命令完成真实仓库 Issue 修复',
  },
  multimodal: {
    id: 'swe-multimodal',
    name: 'SWE-bench Multimodal',
    what: '含界面截图与视觉信息的真实仓库修复',
  },
  multilingual: {
    id: 'swe-multilingual',
    name: 'SWE-bench Multilingual',
    what: '多编程语言真实开源仓库 Issue 修复',
  },
  lite: {
    id: 'swe-lite',
    name: 'SWE-bench Lite',
    what: '真实开源仓库 Issue 修复（轻量集）',
  },
};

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

function toCliModelId(vendorId: string, modelId: string): string {
  const bare = stripVendorPrefix(modelId);
  if (vendorId === 'anthropic') {
    return bare.replace(/(?<=\d)\.(?=\d)/g, '-');
  }
  return bare;
}

function matchesVendorPrefix(vendorId: string, modelId: string): boolean {
  const lower = modelId.toLowerCase();
  if (vendorId === 'anthropic') {
    return lower.startsWith('anthropic/claude-');
  }
  if (vendorId === 'openai') {
    return (
      lower.startsWith('openai/gpt-') ||
      lower.startsWith('openai/o3') ||
      lower.startsWith('openai/o4') ||
      lower.startsWith('openai/codex')
    );
  }
  if (vendorId === 'google') {
    return lower.startsWith('google/gemini-');
  }
  return false;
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

async function fetchJsonWithTimeout(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Dynamic-ADE/0.1',
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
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
        },
        {
          id: 'opus',
          vendor: 'anthropic',
          name: 'Claude Opus (CLI)',
          note: '本机 Claude CLI 别名',
          cliModelId: 'opus',
          source: 'cli-offline-fallback',
        },
        {
          id: 'haiku',
          vendor: 'anthropic',
          name: 'Claude Haiku (CLI)',
          note: '本机 Claude CLI 别名',
          cliModelId: 'haiku',
          source: 'cli-offline-fallback',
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
      });
    } else if (provider === 'gemini') {
      models.push({
        id: 'gemini',
        vendor: 'google',
        name: 'Gemini Default (CLI)',
        note: '本机 Gemini CLI 默认模型',
        cliModelId: 'gemini',
        source: 'cli-offline-fallback',
      });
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
 * currently authenticated CLI providers.
 *
 * Honesty guarantees:
 * - Empty authenticatedProviders -> empty catalog (zero phantom models).
 * - Unauthenticated vendors are NEVER included.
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

  try {
    const payload = (await fetchJsonWithTimeout(
      OPENROUTER_MODELS_URL,
      fetchImpl,
      timeoutMs,
    )) as { data?: OpenRouterModelRaw[] };

    const rawModels = Array.isArray(payload?.data) ? payload.data : null;
    if (!rawModels) {
      throw new Error('OpenRouter 响应缺少 data 数组');
    }

    const vendors: Vendor[] = [];
    const models: ModelDefinition[] = [];
    const modelPrices: Record<string, ModelPrice> = {};
    const warnings: string[] = [];

    const familyPriority = (vendorId: string, modelId: string): number => {
      const lower = modelId.toLowerCase();
      if (vendorId === 'anthropic') {
        return /\b(opus|sonnet|haiku)\b/.test(lower.replace(/[-/]/g, ' ')) ? 0 : 1;
      }
      if (vendorId === 'openai') {
        return /\b(codex|gpt|o3|o4)\b/.test(lower.replace(/[-/]/g, ' ')) ? 0 : 1;
      }
      return 0;
    };

    for (const provider of uniqueProviders) {
      const vendor = PROVIDER_TO_VENDOR[provider];
      vendors.push(vendor);

      const matched = rawModels
        .filter(
          (m): m is Required<Pick<OpenRouterModelRaw, 'id'>> & OpenRouterModelRaw =>
            typeof m.id === 'string' &&
            matchesVendorPrefix(vendor.id, m.id) &&
            isCleanCodingCandidate(m.id),
        )
        .sort(
          (a, b) =>
            familyPriority(vendor.id, a.id) - familyPriority(vendor.id, b.id) ||
            (b.created ?? 0) - (a.created ?? 0),
        );

      const selected = matched.slice(0, maxModelsPerVendor);

      for (const raw of selected) {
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
          cliModelId: toCliModelId(vendor.id, raw.id),
          contextWindow,
          source: OPENROUTER_MODELS_URL,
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
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return buildOfflineFallback(uniqueProviders, fetchedAt, reason);
  }
}

/**
 * Normalize a model name/ID into a canonical sorted set of lowercase tokens so
 * "Claude Opus 4.6" matches "Claude 4.6 Opus", "GPT-5.2 Codex" matches "GPT 5.2 Codex",
 * while NEVER falsely matching different version numbers (e.g. 4.5 != 4.6 != 5.5).
 */
export function normalizeModelMatchTokens(raw: string): string[] {
  const cleaned = raw
    .toLowerCase()
    .replace(/^(anthropic|openai|google|deepseek|meta-llama|qwen)[:/]\s*/g, '')
    .replace(/\([^)]*\)/g, ' ')
    // Normalize dotted/hyphenated version pairs like 4-5 -> 4.5 (only single digit before & after)
    .replace(/\b(\d)-(\d)\b/g, '$1.$2')
    .replace(/\bpreview\b/g, ' ')
    .replace(/\binstruct\b/g, ' ')
    .replace(/\bcli\b/g, ' ')
    .replace(/[^a-z0-9.]+/g, ' ')
    .trim();

  if (!cleaned) return [];
  const tokens = cleaned
    .split(/\s+/)
    .filter((t) => t.length > 0 && !/^\d{8}$/.test(t));

  return [...new Set(tokens)].sort();
}

export function modelMatchesLeaderboardEntry(
  model: Pick<ModelDefinition, 'id' | 'name' | 'cliModelId'>,
  entry: SweBenchEntryRaw,
): boolean {
  const entryLabel = (entry.model_display || entry.name || '').trim();
  if (!entryLabel) return false;

  const entryTokens = normalizeModelMatchTokens(entryLabel);
  if (entryTokens.length === 0) return false;

  const candidates = [model.name, model.cliModelId ?? '', model.id].filter(Boolean);
  for (const cand of candidates) {
    const candTokens = normalizeModelMatchTokens(cand);
    if (
      candTokens.length === entryTokens.length &&
      candTokens.every((t, idx) => t === entryTokens[idx])
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Fetch REAL live benchmarks from official SWE-bench leaderboards and refresh live pricing
 * from OpenRouter for the user's real models.
 *
 * STRICT HONESTY RULE:
 * - Any model NOT found in a fetched leaderboard is strictly omitted from `scores` (left blank).
 * - Network/parse errors are reported honestly in `errors[]` — never silently faked!
 */
export async function fetchLiveBenchmarks(
  models: ModelDefinition[],
  options: FetchLiveBenchmarksOptions = {},
): Promise<LiveBenchmarksResult> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;
  const fetchedAt = new Date().toISOString();
  const benchmarks: Record<string, ModelBenchmark> = {};
  const modelPrices: Record<string, ModelPrice> = {};
  const updatedModels = models.map((m) => ({ ...m }));
  const errors: string[] = [];
  const sourcesSucceeded: string[] = [];

  const [sweSettled, orSettled] = await Promise.allSettled([
    fetchJsonWithTimeout(SWEBENCH_LEADERBOARDS_URL, fetchImpl, timeoutMs),
    fetchJsonWithTimeout(OPENROUTER_MODELS_URL, fetchImpl, timeoutMs),
  ]);

  // 1. Official SWE-bench Leaderboards
  if (sweSettled.status === 'fulfilled') {
    const payload = sweSettled.value as { leaderboards?: SweBenchLeaderboardRaw[] };
    const boards = Array.isArray(payload?.leaderboards) ? payload.leaderboards : null;
    if (!boards) {
      errors.push('SWE-bench 响应格式无效（缺少 leaderboards 数组）');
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
          // STRICT HONESTY: only include if actually found in real leaderboard
          if (bestScore !== undefined) {
            scores[model.id] = bestScore;
          }
        }

        benchmarks[spec.id] = {
          id: spec.id,
          name: spec.name,
          what: spec.what,
          src: 'SWE-bench Official',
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
  }

  // 2. OpenRouter Live Pricing & Context Window Refresh
  if (orSettled.status === 'fulfilled') {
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

  return {
    benchmarks,
    modelPrices,
    updatedModels,
    fetchedAt,
    errors,
    sourcesSucceeded,
  };
}
