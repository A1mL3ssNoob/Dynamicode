import type {
  ModelBenchmark,
  ModelDefinition,
  ModelPrice,
  RoutingRule,
  RoutingStrategy,
} from '@dynamic/protocol';

export interface TaskTokenEstimate {
  inputTokens: number;
  cachedTokens?: number;
  outputTokens: number;
}

export interface RankedModelRow {
  modelId: string;
  modelName: string;
  vendor: string;
  compositeScore: number;
  estimatedCost: number;
  normalizedScores: Record<string, number | null>;
  missingBenchmarks: string[];
  paretoLayer: number;
  isParetoOptimal: boolean;
  dominatedBy?: {
    modelId: string;
    modelName: string;
    compositeScore: number;
    estimatedCost: number;
  };
}

export interface RouteRankingResult {
  ruleId: string;
  ruleName: string;
  strategy: RoutingStrategy;
  maxDropPct: number;
  rows: RankedModelRow[];
  capabilityRanking: RankedModelRow[];
  paretoRanking: RankedModelRow[];
  paretoFrontier: RankedModelRow[];
  best: RankedModelRow;
  autoPick: RankedModelRow;
  selectedModelId: string;
  isManualOverride: boolean;
  reason: string;
}

export interface RankRuleInput {
  rule: RoutingRule;
  models: ModelDefinition[];
  benchmarks: Record<string, ModelBenchmark>;
  prices: Record<string, ModelPrice>;
  cachedTokensK?: number;
}

export interface BenchmarkRefreshChange {
  ruleId: string;
  ruleName: string;
  previousModelId: string;
  newModelId: string;
  previousScore: number;
  newScore: number;
  changed: boolean;
  reason: string;
}

export interface BenchmarkRefreshResult {
  updatedBenchmarks: Record<string, ModelBenchmark>;
  updatedAt: string;
  rankings: Record<string, RouteRankingResult>;
  changes: BenchmarkRefreshChange[];
  changedCount: number;
  summary: string;
}

/**
 * Normalize a single benchmark score as "% of #1" across models that have a score.
 * Missing scores return null and are NEVER guessed or imputed.
 * Faithful to Prototype/app/views/bench.js (including Elo expected-score formula).
 */
export function normalizeBenchmarkScore(
  benchmark: ModelBenchmark,
  modelId: string,
): number | null {
  const scores = benchmark.scores;
  if (!(modelId in scores)) {
    return null;
  }
  const value = scores[modelId];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  const allValues = Object.values(scores).filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v),
  );
  if (allValues.length === 0) {
    return null;
  }
  const max = Math.max(...allValues);
  if (benchmark.unit === 'Elo') {
    return 200 / (1 + 10 ** ((max - value) / 400));
  }
  if (max <= 0) {
    return 0;
  }
  return (value / max) * 100;
}

/**
 * Compute weighted composite score across weighted benchmarks where the model has a score.
 * Benchmarks with missing scores are omitted from both numerator and denominator.
 */
export function computeCompositeScore(
  weights: Record<string, number>,
  benchmarks: Record<string, ModelBenchmark>,
  modelId: string,
): {
  compositeScore: number;
  normalizedScores: Record<string, number | null>;
  missingBenchmarks: string[];
} {
  let weightedSum = 0;
  let totalWeight = 0;
  const normalizedScores: Record<string, number | null> = {};
  const missingBenchmarks: string[] = [];

  for (const [benchId, weight] of Object.entries(weights)) {
    if (!weight || weight <= 0) continue;
    const bench = benchmarks[benchId];
    if (!bench) {
      normalizedScores[benchId] = null;
      missingBenchmarks.push(benchId);
      continue;
    }
    const norm = normalizeBenchmarkScore(bench, modelId);
    normalizedScores[benchId] = norm;
    if (norm === null) {
      missingBenchmarks.push(benchId);
      continue;
    }
    weightedSum += weight * norm;
    totalWeight += weight;
  }

  return {
    compositeScore: totalWeight > 0 ? weightedSum / totalWeight : 0,
    normalizedScores,
    missingBenchmarks,
  };
}

/**
 * Exact per-task estimated cost:
 * (inputTokens * price.inputPerM + cachedTokens * price.cacheReadPerM + outputTokens * price.outputPerM) / 1_000_000
 */
export function estimateTaskCost(
  tokens: TaskTokenEstimate,
  price?: ModelPrice,
): number {
  if (!price) return 0;
  const inputTokens = Math.max(0, tokens.inputTokens);
  const cachedTokens = Math.max(0, tokens.cachedTokens ?? 0);
  const outputTokens = Math.max(0, tokens.outputTokens);
  return (
    (inputTokens * price.inputPerM +
      cachedTokens * price.cacheReadPerM +
      outputTokens * price.outputPerM) /
    1_000_000
  );
}

/**
 * Strict Pareto dominance check:
 * `b` dominates `a` iff b.compositeScore >= a.compositeScore AND b.estimatedCost <= a.estimatedCost
 * with at least one strict inequality.
 */
export function dominates(
  b: Pick<RankedModelRow, 'modelId' | 'compositeScore' | 'estimatedCost'>,
  a: Pick<RankedModelRow, 'modelId' | 'compositeScore' | 'estimatedCost'>,
): boolean {
  if (b.modelId === a.modelId) return false;
  return (
    b.compositeScore >= a.compositeScore &&
    b.estimatedCost <= a.estimatedCost &&
    (b.compositeScore > a.compositeScore || b.estimatedCost < a.estimatedCost)
  );
}

/**
 * Compute deterministic Capability Ranking, Pareto Frontier layers, dominator annotations,
 * and Auto Selection (`strongest` or `balanced`) for a single routing rule.
 */
export function rankModelsForRule(input: RankRuleInput): RouteRankingResult {
  const { rule, models, benchmarks, prices, cachedTokensK = 0 } = input;
  const [inputK, outputK] = rule.typicalTokensK;
  const maxDropPct = Number.isFinite(rule.tolerancePct) ? rule.tolerancePct : 10;

  const rows: RankedModelRow[] = models.map((model) => {
    const { compositeScore, normalizedScores, missingBenchmarks } = computeCompositeScore(
      rule.weights,
      benchmarks,
      model.id,
    );
    const estimatedCost = estimateTaskCost(
      {
        inputTokens: inputK * 1000,
        cachedTokens: cachedTokensK * 1000,
        outputTokens: outputK * 1000,
      },
      prices[model.id],
    );
    return {
      modelId: model.id,
      modelName: model.name,
      vendor: model.vendor,
      compositeScore,
      estimatedCost,
      normalizedScores,
      missingBenchmarks,
      paretoLayer: 1,
      isParetoOptimal: false,
    };
  });

  // A model without a price is of unknown cost, not free
  const costOf = (r: RankedModelRow) => (prices[r.modelId] ? r.estimatedCost : Infinity);
  const beats = (b: RankedModelRow, a: RankedModelRow) =>
    dominates({ ...b, estimatedCost: costOf(b) }, { ...a, estimatedCost: costOf(a) });

  // Peel Pareto frontier layers (layer 1 = Pareto optimal frontier)
  let remaining = rows.slice();
  let layer = 1;
  while (remaining.length > 0) {
    const front = remaining.filter(
      (candidate) => !remaining.some((other) => beats(other, candidate)),
    );
    for (const row of front) {
      row.paretoLayer = layer;
      row.isParetoOptimal = layer === 1;
    }
    const frontSet = new Set(front);
    remaining = remaining.filter((row) => !frontSet.has(row));
    layer += 1;
  }

  // Annotate every dominated model with its cheapest dominating model (preferring layer-1 frontier)
  for (const row of rows) {
    if (row.isParetoOptimal) continue;
    const dominators = rows
      .filter((other) => beats(other, row))
      .sort(
        (x, y) =>
          x.estimatedCost - y.estimatedCost ||
          x.paretoLayer - y.paretoLayer ||
          y.compositeScore - x.compositeScore,
      );
    const topDominator = dominators[0];
    if (topDominator) {
      row.dominatedBy = {
        modelId: topDominator.modelId,
        modelName: topDominator.modelName,
        compositeScore: topDominator.compositeScore,
        estimatedCost: topDominator.estimatedCost,
      };
    }
  }

  const capabilityRanking = rows
    .slice()
    .sort((x, y) => y.compositeScore - x.compositeScore || x.estimatedCost - y.estimatedCost);

  const paretoRanking = rows
    .slice()
    .sort(
      (x, y) =>
        x.paretoLayer - y.paretoLayer ||
        y.compositeScore - x.compositeScore ||
        x.estimatedCost - y.estimatedCost,
    );

  const paretoFrontier = rows
    .filter((r) => r.isParetoOptimal)
    .sort((x, y) => x.estimatedCost - y.estimatedCost || y.compositeScore - x.compositeScore);

  const best = capabilityRanking[0];
  if (!best) {
    throw new Error(`Cannot rank rule "${rule.id}": models list is empty`);
  }

  let autoPick: RankedModelRow;
  if (rule.strategy === 'strongest') {
    autoPick = best;
  } else {
    const floor = best.compositeScore * (1 - maxDropPct / 100);
    const eligible = rows
      .filter((r) => r.isParetoOptimal && r.compositeScore >= floor)
      .sort((x, y) => costOf(x) - costOf(y) || y.compositeScore - x.compositeScore);
    autoPick = eligible[0] ?? best;
  }

  const isManualOverride = Boolean(rule.manualModel && rule.manualModel !== 'auto');
  const selectedModelId = isManualOverride ? rule.manualModel : autoPick.modelId;

  let reason: string;
  if (isManualOverride) {
    reason = `${rule.name}：你在设置里指定的`;
  } else if (autoPick.modelId === best.modelId) {
    reason = `综合分第 1 · ${autoPick.compositeScore.toFixed(1)}`;
  } else {
    const dropPct =
      best.compositeScore > 0
        ? Math.round((1 - autoPick.compositeScore / best.compositeScore) * 100)
        : 0;
    reason = `比最强低 ${dropPct}%`;
    if (autoPick.estimatedCost > 0 && best.estimatedCost > 0) {
      const costRatio = Math.round(best.estimatedCost / autoPick.estimatedCost);
      reason += ` · 每次便宜 ${Math.max(1, costRatio)} 倍`;
    }
  }

  return {
    ruleId: rule.id,
    ruleName: rule.name,
    strategy: rule.strategy,
    maxDropPct,
    rows,
    capabilityRanking,
    paretoRanking,
    paretoFrontier,
    best,
    autoPick,
    selectedModelId,
    isManualOverride,
    reason,
  };
}

/**
 * Rank all routing rules in a workspace.
 */
export function rankAllRoutingRules(params: {
  routingRules: Record<string, RoutingRule>;
  models: ModelDefinition[];
  benchmarks: Record<string, ModelBenchmark>;
  prices: Record<string, ModelPrice>;
}): Record<string, RouteRankingResult> {
  if (params.models.length === 0) {
    return {};
  }
  const out: Record<string, RouteRankingResult> = {};
  for (const [id, rule] of Object.entries(params.routingRules)) {
    out[id] = rankModelsForRule({
      rule,
      models: params.models,
      benchmarks: params.benchmarks,
      prices: params.prices,
    });
  }
  return out;
}

/**
 * Rebalance benchmark weights so they always sum to 100 after editing one benchmark weight.
 * Setting newWeight to 0 removes the benchmark (if at least one other benchmark remains).
 */
export function rebalanceWeights(
  weights: Record<string, number>,
  benchmarkId: string,
  newWeight: number,
): Record<string, number> {
  const next: Record<string, number> = { ...weights };
  const clamped = Math.max(0, Math.min(100, Math.round(newWeight)));
  const others = Object.keys(next).filter((k) => k !== benchmarkId);

  if (clamped === 0) {
    if (others.length === 0) {
      return next;
    }
    delete next[benchmarkId];
  } else {
    next[benchmarkId] = clamped;
  }

  const remainingBudget = 100 - (clamped === 0 ? 0 : clamped);
  const currentOtherSum = others.reduce((acc, k) => acc + (next[k] ?? 0), 0);

  for (const key of others) {
    next[key] =
      currentOtherSum > 0
        ? Math.round(((next[key] ?? 0) / currentOtherSum) * remainingBudget)
        : Math.round(remainingBudget / others.length);
  }

  const total = Object.values(next).reduce((acc, v) => acc + v, 0);
  const adjustKey = others[0] ?? benchmarkId;
  if (adjustKey in next && total !== 100) {
    next[adjustKey] += 100 - total;
  }

  return next;
}

/**
 * Manual benchmark refresh: merges updated benchmark scores (keeping missing scores blank),
 * recomputes rankings for every work category using existing weights, and reports top-pick changes.
 */
export function refreshBenchmarks(params: {
  previousBenchmarks: Record<string, ModelBenchmark>;
  scorePatches: Record<string, Record<string, number>>;
  models: ModelDefinition[];
  prices: Record<string, ModelPrice>;
  routingRules: Record<string, RoutingRule>;
  updatedAt?: string;
}): BenchmarkRefreshResult {
  const updatedAt = params.updatedAt ?? new Date().toISOString();
  const updatedBenchmarks: Record<string, ModelBenchmark> = {};

  for (const [benchId, bench] of Object.entries(params.previousBenchmarks)) {
    const patch = params.scorePatches[benchId];
    updatedBenchmarks[benchId] = patch
      ? {
          ...bench,
          scores: {
            ...bench.scores,
            ...patch,
          },
        }
      : {
          ...bench,
          scores: { ...bench.scores },
        };
  }

  const before = rankAllRoutingRules({
    routingRules: params.routingRules,
    models: params.models,
    benchmarks: params.previousBenchmarks,
    prices: params.prices,
  });

  const after = rankAllRoutingRules({
    routingRules: params.routingRules,
    models: params.models,
    benchmarks: updatedBenchmarks,
    prices: params.prices,
  });

  if (params.models.length === 0) {
    return {
      updatedBenchmarks,
      updatedAt,
      rankings: {},
      changes: [],
      changedCount: 0,
      summary: '当前没有已认证的可用模型，暂无法计算排名',
    };
  }

  const changes: BenchmarkRefreshChange[] = Object.keys(params.routingRules).map((ruleId) => {
    const prev = before[ruleId];
    const next = after[ruleId];
    const changed = prev.selectedModelId !== next.selectedModelId;
    return {
      ruleId,
      ruleName: next.ruleName,
      previousModelId: prev.selectedModelId,
      newModelId: next.selectedModelId,
      previousScore: prev.autoPick.compositeScore,
      newScore: next.autoPick.compositeScore,
      changed,
      reason: next.reason,
    };
  });

  const changedItems = changes.filter((c) => c.changed);
  const summary =
    changedItems.length === 0
      ? '评测已更新，各类工作按权重重新排了名，模型没有变'
      : `评测已更新，${changedItems.length} 类工作切换了推荐模型：${changedItems
          .map((c) => `${c.ruleName}（${c.previousModelId} → ${c.newModelId}）`)
          .join('、')}`;

  return {
    updatedBenchmarks,
    updatedAt,
    rankings: after,
    changes,
    changedCount: changedItems.length,
    summary,
  };
}
