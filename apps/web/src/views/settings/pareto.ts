import type {
  ModelBenchmark,
  ModelDefinition,
  ModelPrice,
  RoutingRule,
  WorkspaceSnapshot,
} from '@dynamic/protocol';
import type { RankModelData, RankModelEntry } from '../../types/view-context';

export const BENCH_SHORT: Record<string, string> = {
  swe: 'SWE-bench',
  'swe-lite': 'SWE-bench Lite',
  'swe-bash': 'SWE Bash',
  'swe-multilingual': 'SWE Multi',
  'swe-multimodal': 'SWE Vision',
  tb: 'Terminal-Bench',
  lcb: 'LiveBench 编程',
  webdev: 'WebDev Arena',
  mmmu: 'MMMU',
  screenspot: 'ScreenSpot',
  gpqa: 'GPQA',
  hle: 'HLE',
  tau: 'τ²-bench',
  osworld: 'OSWorld',
  browse: 'BrowseComp',
  mrcr: 'MRCR',
  simpleqa: 'SimpleQA',
  'livebench-reasoning': 'LiveBench 推理',
  'livebench-math': 'LiveBench 数学',
  'livebench-language': 'LiveBench 语言',
  'livebench-agent': 'LiveBench 工具',
  'livebench-data': 'LiveBench 数据',
  'livebench-design': 'LiveBench 设计',
  'livebench-research': 'LiveBench 调研',
  'arena-code': 'Arena 编程',
  'arena-vision': 'Arena 视觉',
  'arena-expert': 'Arena 专家问题',
  'arena-math': 'Arena 数学',
  'arena-long': 'Arena 长输入',
  'arena-document': 'Arena 文档',
  'arena-fact': 'Arena 事实',
  'mainbot-code': '主 Bot 编程',
  'mainbot-front': '主 Bot 前端',
  'mainbot-vision': '主 Bot 视觉',
  'mainbot-reason': '主 Bot 推理',
  'mainbot-math': '主 Bot 数学',
  'mainbot-agent': '主 Bot 工具',
  'mainbot-long': '主 Bot 长文',
  'mainbot-text': '主 Bot 文本',
  'mainbot-fact': '主 Bot 事实',
  'mainbot-data': '主 Bot 数据',
};

/** Name of the board a score comes from, short enough for a column head */
export function benchShortSource(bench: ModelBenchmark): string {
  const known = ['SWE-bench', 'LiveBench'].find((s) => bench.src.startsWith(s));
  if (known) return known;
  return bench.src.startsWith('LMArena') ? 'Arena' : bench.src;
}

export interface ExtendedRankEntry extends RankModelEntry {
  hasScore: boolean;
  hasPrice: boolean;
  dominatedByName?: string;
}

export interface ExtendedRankData extends RankModelData {
  hasScores: boolean;
  rows: ExtendedRankEntry[];
  cap: ExtendedRankEntry[];
  par: ExtendedRankEntry[];
  best: ExtendedRankEntry;
  pick: ExtendedRankEntry;
}

/**
 * Normalize a single benchmark score to % of the #1 model.
 * Missing scores return null and are never guessed.
 * For Elo benchmarks, uses expected win-rate scaling against the leader (leader = 100).
 */
export function normScore(bench: ModelBenchmark | undefined, modelId: string): number | null {
  if (!bench) return null;
  const v = bench.scores[modelId];
  if (typeof v !== 'number' || Number.isNaN(v)) return null;
  const vals = Object.values(bench.scores).filter((n) => typeof n === 'number' && !Number.isNaN(n));
  if (vals.length === 0) return null;
  const max = Math.max(...vals);
  if (max <= 0) return null;
  if (bench.unit === 'Elo') {
    return 200 / (1 + Math.pow(10, (max - v) / 400));
  }
  return (v / max) * 100;
}

/**
 * Weighted composite score over benchmarks where the model has a recorded score.
 * Returns null if no weighted benchmark has a recorded score for this model.
 */
export function compositeScoreNullable(
  weights: Record<string, number>,
  benchmarks: Record<string, ModelBenchmark>,
  modelId: string,
): number | null {
  let sum = 0;
  let totalW = 0;
  for (const [benchId, weight] of Object.entries(weights)) {
    if (!weight || weight <= 0) continue;
    const ns = normScore(benchmarks[benchId], modelId);
    if (ns === null) continue;
    sum += weight * ns;
    totalW += weight;
  }
  return totalW > 0 ? sum / totalW : null;
}

export function compositeScore(
  weights: Record<string, number>,
  benchmarks: Record<string, ModelBenchmark>,
  modelId: string,
): number {
  return compositeScoreNullable(weights, benchmarks, modelId) ?? 0;
}

/**
 * Estimated per-task USD cost given typical [inputK, outputK] tokens and optional cachedK tokens.
 */
export function estimateTaskCost(
  typicalTokensK: [number, number],
  modelPrices: Record<string, ModelPrice>,
  modelId: string,
  cachedK = 0,
): number {
  const [inputK, outputK] = typicalTokensK;
  const p = modelPrices[modelId];
  if (!p) return 0;
  const clampedCached = Math.max(0, Math.min(inputK, cachedK));
  const uncachedIn = Math.max(0, inputK - clampedCached);
  return (uncachedIn * p.inputPerM + clampedCached * p.cacheReadPerM + outputK * p.outputPerM) / 1000;
}

/** A model without a price is of unknown cost, not free */
const costOf = (r: ExtendedRankEntry) => (r.hasPrice ? r.cost : Infinity);

function dominates(b: ExtendedRankEntry, a: ExtendedRankEntry): boolean {
  return (
    b.score >= a.score &&
    costOf(b) <= costOf(a) &&
    (b.score > a.score || costOf(b) < costOf(a))
  );
}

/**
 * Pure deterministic calculation of capability ranking, Pareto frontier layers,
 * dominance relationships, and recommended model pick for a routing rule.
 * Handles 0 models and 0 benchmarks cleanly without fabricated scores or NaN.
 */
export function computeRouteRank(
  rule: RoutingRule,
  snapshot: Pick<WorkspaceSnapshot, 'models' | 'benchmarks' | 'modelPrices'>,
  cachedK = 0,
): ExtendedRankData {
  const models: ModelDefinition[] = snapshot.models;
  const rows: ExtendedRankEntry[] = models.map((m) => {
    const rawScore = compositeScoreNullable(rule.weights, snapshot.benchmarks, m.id);
    const hasPrice = Boolean(snapshot.modelPrices[m.id]);
    return {
      modelId: m.id,
      modelName: m.name,
      score: rawScore ?? 0,
      hasScore: rawScore !== null,
      cost: estimateTaskCost(rule.typicalTokensK, snapshot.modelPrices, m.id, cachedK),
      hasPrice,
      layer: 1,
    };
  });

  const hasScores = rows.some((r) => r.hasScore);

  if (hasScores) {
    // Only compute Pareto dominance layers when real benchmark scores exist
    let remaining = rows.slice();
    let layer = 1;
    while (remaining.length > 0) {
      const frontier = remaining.filter(
        (a) => !remaining.some((b) => b !== a && dominates(b, a)),
      );
      for (const entry of frontier) {
        entry.layer = layer;
      }
      remaining = remaining.filter((entry) => !frontier.includes(entry));
      layer += 1;
    }

    for (const r of rows) {
      const dominators = rows
        .filter((b) => b !== r && dominates(b, r))
        .sort((x, y) => x.cost - y.cost || y.score - x.score);
      if (dominators.length > 0) {
        r.dominatedBy = dominators[0].modelId;
        r.dominatedByName = dominators[0].modelName;
      }
    }
  }

  const cap = hasScores
    ? rows.slice().sort((x, y) => {
        if (x.hasScore !== y.hasScore) return x.hasScore ? -1 : 1;
        return y.score - x.score || x.cost - y.cost;
      })
    : rows.slice();

  const par = hasScores
    ? rows
        .slice()
        .sort((x, y) => x.layer - y.layer || y.score - x.score || x.cost - y.cost)
    : rows.slice().sort((x, y) => {
        if (x.hasPrice !== y.hasPrice) return x.hasPrice ? -1 : 1;
        return x.cost - y.cost;
      });

  const emptyPlaceholder: ExtendedRankEntry = {
    modelId: '',
    modelName: '未就绪',
    score: 0,
    hasScore: false,
    cost: 0,
    hasPrice: false,
    layer: 1,
  };
  const best = cap[0] ?? emptyPlaceholder;

  let pick = best;
  if (hasScores && rule.strategy === 'balanced' && best.score > 0) {
    const floor = best.score * (1 - rule.tolerancePct / 100);
    const eligible = rows
      .filter((r) => r.hasScore && r.layer === 1 && r.score >= floor)
      .sort((x, y) => costOf(x) - costOf(y) || y.score - x.score);
    if (eligible.length > 0) {
      pick = eligible[0];
    }
  }

  return { hasScores, rows, cap, par, best, pick };
}

export function routeWhy(rule: RoutingRule, rank: ExtendedRankData): string {
  if (rank.rows.length === 0) {
    return '尚未登录任何原生 CLI';
  }
  if (!rank.hasScores || rank.best.score <= 0) {
    return '暂无评测分 · 请先拉取真实评测';
  }
  const p = rank.pick;
  if (p.modelId === rank.best.modelId) {
    return `综合分第 1 · ${p.score.toFixed(1)}`;
  }
  const dropPct = Math.round((1 - p.score / rank.best.score) * 100);
  if (p.cost > 0 && rank.best.cost > 0) {
    const ratio = Math.max(1, Math.round(rank.best.cost / p.cost));
    return `比最强低 ${dropPct}% · 每次便宜 ${ratio} 倍`;
  }
  return `比最强低 ${dropPct}%`;
}

export function resolveRouteModel(
  rule: RoutingRule,
  snapshot: Pick<WorkspaceSnapshot, 'models' | 'benchmarks' | 'modelPrices' | 'settings'>,
  cachedK = 0,
): { modelId: string; modelName: string; isManual: boolean; why: string; rank: ExtendedRankData } {
  const rank = computeRouteRank(rule, snapshot, cachedK);
  if (rule.manualModel && rule.manualModel !== 'auto') {
    const found = snapshot.models.find((m) => m.id === rule.manualModel);
    if (found) {
      return {
        modelId: found.id,
        modelName: found.name,
        isManual: true,
        why: '你在设置里指定的',
        rank,
      };
    }
  }
  // Without scores the scheduler uses the main model, so show that one
  const main = rank.hasScores
    ? undefined
    : snapshot.models.find((m) => m.id === snapshot.settings.mainModel);
  return {
    modelId: main?.id ?? rank.pick.modelId,
    modelName: main?.name ?? rank.pick.modelName,
    isManual: false,
    why: routeWhy(rule, rank),
    rank,
  };
}

/**
 * Rebalance benchmark weights so they always sum to 100.
 * Setting nextWeight = 0 removes the benchmark (as long as at least 1 remains).
 */
export function rebalanceWeights(
  current: Record<string, number>,
  benchId: string,
  nextWeight: number,
): Record<string, number> {
  const w: Record<string, number> = { ...current };
  const clamped = Math.max(0, Math.min(100, Math.round(nextWeight)));
  const others = Object.keys(w).filter((k) => k !== benchId);

  if (clamped === 0) {
    if (others.length === 0) return w;
    delete w[benchId];
  } else {
    w[benchId] = clamped;
  }

  const remainingTotal = 100 - (clamped === 0 ? 0 : clamped);
  if (others.length === 0) {
    w[benchId] = 100;
    return w;
  }

  const othersSum = others.reduce((acc, k) => acc + (w[k] ?? 0), 0);
  for (const k of others) {
    w[k] = othersSum > 0
      ? Math.round((w[k] / othersSum) * remainingTotal)
      : Math.round(remainingTotal / others.length);
  }

  const sum = Object.values(w).reduce((acc, v) => acc + v, 0);
  const fixKey = others[0] ?? benchId;
  if (w[fixKey] !== undefined) {
    w[fixKey] = Math.max(0, w[fixKey] + (100 - sum));
  }
  return w;
}

export function benchRankOrder(bench: ModelBenchmark): string[] {
  return Object.entries(bench.scores)
    .filter(([, v]) => typeof v === 'number' && !Number.isNaN(v))
    .sort((x, y) => y[1] - x[1])
    .map(([m]) => m);
}

export function formatScore(bench: ModelBenchmark | undefined, value: number | undefined): string {
  if (value === undefined || Number.isNaN(value) || !bench) return '';
  return bench.unit === 'Elo' ? String(Math.round(value)) : value.toFixed(1);
}

export function formatCost(c: number): string {
  if (c <= 0) return '—';
  if (c >= 10) return '$' + c.toFixed(0);
  return '$' + c.toFixed(2);
}

export function formatTokensK(k: number): string {
  if (k <= 0) return '0';
  if (k >= 1000) {
    const m = k / 1000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  return `${k}K`;
}

export function formatUsd(n: number): string {
  if (n >= 1000) return '$' + Math.round(n).toLocaleString('en-US');
  if (n >= 100) return '$' + n.toFixed(0);
  if (n >= 1) return '$' + n.toFixed(2);
  if (n === 0) return '$0.00';
  return '$' + n.toFixed(3);
}

export function formatSec(n: number): string {
  return n > 0 ? `${n.toFixed(2)}s` : '—';
}

export function formatTps(n: number): string {
  return n > 0 ? `${Math.round(n)} tok/s` : '—';
}

export function formatKCount(n: number): string {
  if (!n || n <= 0) return '—';
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(Math.round(n));
}
