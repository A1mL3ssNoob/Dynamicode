import crypto from 'node:crypto';
import {
  HandoffPacketSchema,
  type HandoffArtifact,
  type HandoffFailedAttempt,
  type HandoffPacket,
  type HandoffTurn,
  type ModelDefinition,
  type ModelPrice,
  type QuotaSubscription,
  type UsageRequestLog,
} from '@dynamic/protocol';

export type HandoffMode = 'packet' | 'replay' | 'isolated' | 'anchor';
export type PacketLimitLabel = '2K' | '3.5K' | '5K';

export interface BuildHandoffPacketInput {
  id?: string;
  taskId: string;
  fromModel?: string;
  toModel?: string;
  fromModelLabel?: string;
  toModelLabel?: string;
  taskGoal: string;
  currentPhase: string;
  completedSummary?: string[];
  artifacts?: HandoffArtifact[];
  lockedDecisions?: string[];
  failedAttempts?: HandoffFailedAttempt[];
  openQuestions?: string[];
  nextObjective: string;
  recentVerbatimTurns?: HandoffTurn[];
  packetLimit?: PacketLimitLabel | number;
}

export interface BuiltHandoffResult {
  packet: HandoffPacket;
  estimatedTokens: number;
  budgetTokens: number;
  trimmed: boolean;
  formattedPrompt: string;
}

export interface PrepareHandoffContextInput extends BuildHandoffPacketInput {
  mode: HandoffMode;
  fullTranscriptTurns?: HandoffTurn[];
  maxReplayTurns?: number;
}

export interface PreparedHandoffContext {
  mode: 'packet' | 'replay' | 'isolated';
  packet?: HandoffPacket;
  promptBlock: string;
  injectedTokens: number;
  budgetTokens: number;
  trimmed: boolean;
  fullReplayTokens?: number;
  savingsVsFullReplayPct?: number;
}

export interface SwitchCostInput {
  /** Cost in USD spent generating the handoff packet (0 for deterministic/rule-based packing) */
  packetGenCostUsd?: number;
  /** Number of input tokens injected into target model B */
  injectedTokens: number;
  /** Target model B pricing */
  targetModelPrice: ModelPrice;
  /** Optional evicted prefix tokens on source model A (when A's cache expires before returning) */
  evictedPrefixTokensA?: number;
  /** Optional source model A pricing (required if computing cache eviction penalty from tokens) */
  sourceModelPrice?: ModelPrice;
  /** Explicit cache eviction penalty in USD (overrides token-derived calculation if set) */
  cacheEvictionPenaltyUsd?: number;
  /** Optional baseline token count if full replay were used instead */
  fullReplayTokens?: number;
}

export interface SwitchCostBreakdown {
  packetGenCostUsd: number;
  injectionCostUsd: number;
  cacheEvictionPenaltyUsd: number;
  totalSwitchCostUsd: number;
  savingsVsFullReplayPct?: number;
}

export interface ModelTelemetryRow {
  modelId: string;
  modelName: string;
  requestCount: number;
  scaledRequestCount: number;
  avgTtftSec: number;
  avgTps: number;
  cacheHitRate: number;
  successRate: number;
  avgCostPerRequestUsd: number;
  totalApiCostUsd: number;
}

export interface MonthlySubscriptionValue {
  monthlyApiEquivalentUsd: number;
  monthlySubscriptionFeeUsd: number;
  valueMultiplier: number;
}

export interface HandoffTelemetryRecord {
  injectedTokens: number;
  fullReplayTokens: number;
  repeatFailure?: boolean;
  humanCorrected?: boolean;
  constraintAdhered?: boolean;
}

export interface HandoffTelemetrySummary {
  totalHandoffs: number;
  avgInjectedTokens: number;
  avgSavingsVsFullReplayPct: number;
  repeatFailureRate: number;
  humanCorrectionRate: number;
  constraintAdherenceRate: number;
}

export const PROTOTYPE_DAILY_LOG_SCALE = 26.75;
export const PROTOTYPE_MONTHLY_WORK_DAYS = 21;

export function parsePacketLimit(limit: PacketLimitLabel | number = '3.5K'): number {
  if (typeof limit === 'number' && Number.isFinite(limit) && limit > 0) {
    return Math.round(limit);
  }
  switch (limit) {
    case '2K':
      return 2000;
    case '5K':
      return 5000;
    case '3.5K':
    default:
      return 3500;
  }
}

export function formatTokenCount(tokens: number): string {
  const safe = Math.max(0, Math.round(tokens));
  if (safe >= 1_000_000) {
    return `${(safe / 1_000_000).toFixed(1)}M`;
  }
  if (safe >= 1000) {
    return `${(safe / 1000).toFixed(1)}K`;
  }
  return String(safe);
}

/**
 * Deterministic CJK + Latin aware token estimator.
 * CJK ideographs average ~1.5 chars/token; ASCII/Latin text averages ~4 chars/token.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjkChars = 0;
  let otherChars = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x30ff) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjkChars += 1;
    } else {
      otherChars += 1;
    }
  }
  return Math.ceil(cjkChars / 1.5 + otherChars / 4);
}

export function formatHandoffPacketPrompt(packet: HandoffPacket): string {
  const lines: string[] = [
    `[HandoffPacket ${packet.id} | Task ${packet.taskId}]`,
    `Goal: ${packet.taskGoal}`,
    `Current Phase: ${packet.currentPhase}`,
    `Next Objective: ${packet.nextObjective}`,
  ];

  if (packet.completedSummary.length > 0) {
    lines.push('Completed:');
    for (const item of packet.completedSummary) {
      lines.push(`- ${item}`);
    }
  }

  if (packet.lockedDecisions.length > 0) {
    lines.push('Locked Decisions (DO NOT VIOLATE):');
    for (const dec of packet.lockedDecisions) {
      lines.push(`- ${dec}`);
    }
  }

  if (packet.artifacts.length > 0) {
    lines.push('Grounded Artifacts:');
    for (const art of packet.artifacts) {
      const ref = art.gitRef ? ` @${art.gitRef}` : '';
      const note = art.note ? ` — ${art.note}` : '';
      lines.push(`- [${art.role}] ${art.path}${ref}${note}`);
    }
  }

  if (packet.failedAttempts.length > 0) {
    lines.push('Failed Attempts (DO NOT REPEAT):');
    for (const fa of packet.failedAttempts) {
      lines.push(`- ${fa.approach}: ${fa.reason}`);
    }
  }

  if (packet.openQuestions.length > 0) {
    lines.push('Open Questions:');
    for (const q of packet.openQuestions) {
      lines.push(`- ${q}`);
    }
  }

  if (packet.recentVerbatimTurns && packet.recentVerbatimTurns.length > 0) {
    lines.push('Recent Verbatim Turns:');
    for (const turn of packet.recentVerbatimTurns) {
      lines.push(`[${turn.role}] ${turn.text}`);
    }
  }

  return lines.join('\n');
}

export function estimateHandoffPacketTokens(packet: HandoffPacket): number {
  return estimateTokens(formatHandoffPacketPrompt(packet));
}

function truncateTextToTokens(text: string, maxTokens: number): string {
  if (maxTokens <= 0) return '';
  if (estimateTokens(text) <= maxTokens) return text;
  // Binary search longest prefix within maxTokens
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (estimateTokens(text.slice(0, mid) + '…') <= maxTokens) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return text.slice(0, Math.max(0, lo)) + '…';
}

/**
 * Build a Zod-validated HandoffPacket strictly enforced within the configured token budget.
 * Preserves hard invariants (taskGoal, currentPhase, nextObjective, lockedDecisions, artifacts, failedAttempts)
 * while trimming lower-priority verbose fields when over budget.
 */
export function buildHandoffPacket(input: BuildHandoffPacketInput): BuiltHandoffResult {
  const budgetTokens = parsePacketLimit(input.packetLimit ?? '3.5K');
  const id = input.id ?? `ho-${input.taskId.toLowerCase()}-${crypto.randomBytes(3).toString('hex')}`;
  const fromLabel = input.fromModelLabel ?? input.fromModel ?? '主 Bot';
  const toLabel = input.toModelLabel ?? input.toModel ?? '目标模型';

  let completedSummary = [...(input.completedSummary ?? [])];
  let artifacts = (input.artifacts ?? []).map((a) => ({ ...a }));
  const lockedDecisions = [...(input.lockedDecisions ?? [])];
  let failedAttempts = (input.failedAttempts ?? []).map((f) => ({ ...f }));
  let openQuestions = [...(input.openQuestions ?? [])];
  // Retain up to 4 most recent verbatim turns by default (per docs/03 §3.2)
  let recentVerbatimTurns = (input.recentVerbatimTurns ?? []).slice(-4).map((t) => ({ ...t }));
  let trimmed = (input.recentVerbatimTurns?.length ?? 0) > 4;

  const makeCandidate = (): HandoffPacket => ({
    id,
    taskId: input.taskId,
    header: `${fromLabel} 交给 ${toLabel} · 结构化交接包`,
    fromModel: input.fromModel,
    toModel: input.toModel,
    taskGoal: input.taskGoal,
    currentPhase: input.currentPhase,
    completedSummary,
    artifacts,
    lockedDecisions,
    failedAttempts,
    openQuestions,
    nextObjective: input.nextObjective,
    recentVerbatimTurns: recentVerbatimTurns.length > 0 ? recentVerbatimTurns : undefined,
  });

  // Priority-ordered trimming to strictly satisfy budgetTokens:
  // 1. Trim oldest verbatim turns (keep newest user intent as long as possible)
  while (estimateHandoffPacketTokens(makeCandidate()) > budgetTokens && recentVerbatimTurns.length > 1) {
    recentVerbatimTurns = recentVerbatimTurns.slice(1);
    trimmed = true;
  }

  // 2. If single remaining verbatim turn is huge, truncate its text
  if (estimateHandoffPacketTokens(makeCandidate()) > budgetTokens && recentVerbatimTurns.length === 1) {
    const withoutTurns = { ...makeCandidate(), recentVerbatimTurns: undefined };
    const remainingForTurn = budgetTokens - estimateHandoffPacketTokens(withoutTurns) - 16;
    if (remainingForTurn > 40) {
      recentVerbatimTurns = [
        {
          ...recentVerbatimTurns[0],
          text: truncateTextToTokens(recentVerbatimTurns[0].text, remainingForTurn),
        },
      ];
    } else {
      recentVerbatimTurns = [];
    }
    trimmed = true;
  }

  // 3. Trim openQuestions from end
  while (estimateHandoffPacketTokens(makeCandidate()) > budgetTokens && openQuestions.length > 0) {
    openQuestions = openQuestions.slice(0, -1);
    trimmed = true;
  }

  // 4. Trim oldest completedSummary items
  while (estimateHandoffPacketTokens(makeCandidate()) > budgetTokens && completedSummary.length > 1) {
    completedSummary = completedSummary.slice(1);
    trimmed = true;
  }

  // 5. Trim verbose artifact notes before dropping artifacts
  if (estimateHandoffPacketTokens(makeCandidate()) > budgetTokens) {
    artifacts = artifacts.map((a) => ({ path: a.path, role: a.role, gitRef: a.gitRef }));
    trimmed = true;
  }

  // 6. Trim oldest completedSummary completely if still over
  while (estimateHandoffPacketTokens(makeCandidate()) > budgetTokens && completedSummary.length > 0) {
    completedSummary = completedSummary.slice(1);
    trimmed = true;
  }

  // 7. Trim oldest failedAttempts / artifacts only if extremely small budget
  while (estimateHandoffPacketTokens(makeCandidate()) > budgetTokens && failedAttempts.length > 1) {
    failedAttempts = failedAttempts.slice(1);
    trimmed = true;
  }
  while (estimateHandoffPacketTokens(makeCandidate()) > budgetTokens && artifacts.length > 2) {
    artifacts = artifacts.slice(0, -1);
    trimmed = true;
  }

  // 8. Final safeguard: truncate long goal/objective text if budget is artificially tiny
  let candidate = makeCandidate();
  let estimatedTokens = estimateHandoffPacketTokens(candidate);
  if (estimatedTokens > budgetTokens) {
    const coreBudget = Math.max(20, Math.floor(budgetTokens / 3));
    candidate = {
      ...candidate,
      taskGoal: truncateTextToTokens(candidate.taskGoal, coreBudget),
      nextObjective: truncateTextToTokens(candidate.nextObjective, coreBudget),
      completedSummary: [],
      openQuestions: [],
      recentVerbatimTurns: undefined,
    };
    trimmed = true;
    estimatedTokens = estimateHandoffPacketTokens(candidate);
  }

  const tokensEstimate = formatTokenCount(estimatedTokens);
  candidate.tokensEstimate = tokensEstimate;
  candidate.header = `${fromLabel} 交给 ${toLabel} · ${tokensEstimate} tokens · 结构化交接包`;

  // Strict Zod validation against @dynamic/protocol
  const validated = HandoffPacketSchema.parse(candidate);
  const formattedPrompt = formatHandoffPacketPrompt(validated);
  const finalEstimatedTokens = estimateTokens(formattedPrompt);

  return {
    packet: validated,
    estimatedTokens: finalEstimatedTokens,
    budgetTokens,
    trimmed,
    formattedPrompt,
  };
}

/**
 * Prepare handoff context for any of the 3 modes defined in docs/03 §3.2:
 * - 'packet' (Mode B): Structured HandoffPacket + grounded pointers within packetLimit
 * - 'replay' (Mode A): Full normalized replay of recent conversation turns
 * - 'isolated' | 'anchor' (Mode C): Clean isolated sub-agent brief (goal + locked decisions + artifact pointers only)
 */
export function prepareHandoffContext(input: PrepareHandoffContextInput): PreparedHandoffContext {
  const normalizedMode: 'packet' | 'replay' | 'isolated' =
    input.mode === 'anchor' ? 'isolated' : input.mode;
  const budgetTokens = parsePacketLimit(input.packetLimit ?? '3.5K');

  const fullReplayText = (input.fullTranscriptTurns ?? [])
    .map((t) => `[${t.role}] ${t.text}`)
    .join('\n');
  const fullReplayTokens = fullReplayText ? estimateTokens(fullReplayText) : undefined;

  if (normalizedMode === 'packet') {
    const built = buildHandoffPacket(input);
    const savingsVsFullReplayPct =
      fullReplayTokens && fullReplayTokens > 0
        ? Math.round((1 - built.estimatedTokens / fullReplayTokens) * 100)
        : undefined;
    return {
      mode: 'packet',
      packet: built.packet,
      promptBlock: built.formattedPrompt,
      injectedTokens: built.estimatedTokens,
      budgetTokens: built.budgetTokens,
      trimmed: built.trimmed,
      fullReplayTokens,
      savingsVsFullReplayPct,
    };
  }

  if (normalizedMode === 'replay') {
    const turns = (input.fullTranscriptTurns ?? input.recentVerbatimTurns ?? []).slice(
      -(input.maxReplayTurns ?? 30),
    );
    const lines = [
      `[Normalized Replay | Task ${input.taskId}]`,
      `Goal: ${input.taskGoal}`,
      `Next Objective: ${input.nextObjective}`,
      ...turns.map((t) => `[${t.role}] ${t.text}`),
    ];
    const promptBlock = lines.join('\n');
    const injectedTokens = estimateTokens(promptBlock);
    return {
      mode: 'replay',
      promptBlock,
      injectedTokens,
      budgetTokens,
      trimmed: false,
      fullReplayTokens: fullReplayTokens ?? injectedTokens,
      savingsVsFullReplayPct: 0,
    };
  }

  // Mode C: isolated clean sub-agent context (zero prior conversation history)
  const isolatedLines = [
    `[Isolated Sub-Agent Brief | Task ${input.taskId}]`,
    `Goal: ${input.taskGoal}`,
    `Objective: ${input.nextObjective}`,
  ];
  if (input.lockedDecisions && input.lockedDecisions.length > 0) {
    isolatedLines.push('Locked Decisions:');
    for (const d of input.lockedDecisions) isolatedLines.push(`- ${d}`);
  }
  if (input.artifacts && input.artifacts.length > 0) {
    isolatedLines.push('Artifacts:');
    for (const a of input.artifacts) {
      isolatedLines.push(`- [${a.role}] ${a.path}${a.gitRef ? ` @${a.gitRef}` : ''}`);
    }
  }
  const promptBlock = isolatedLines.join('\n');
  const injectedTokens = estimateTokens(promptBlock);
  const savingsVsFullReplayPct =
    fullReplayTokens && fullReplayTokens > 0
      ? Math.round((1 - injectedTokens / fullReplayTokens) * 100)
      : undefined;

  return {
    mode: 'isolated',
    promptBlock,
    injectedTokens,
    budgetTokens,
    trimmed: false,
    fullReplayTokens,
    savingsVsFullReplayPct,
  };
}

/**
 * Compute model switch cost per docs/03 §3.3:
 * SwitchCost = PacketGenCost + (InjectedInputTokens * UncachedRate_B) + CacheEvictionPenalty_A
 *
 * When evictedPrefixTokensA and sourceModelPrice are provided, CacheEvictionPenalty_A equals
 * the extra cost of re-evaluating A's evicted prefix uncached instead of hitting cache:
 *   evictedPrefixTokensA * (sourceModelPrice.inputPerM - sourceModelPrice.cacheReadPerM) / 1_000_000
 */
export function calculateSwitchCost(input: SwitchCostInput): SwitchCostBreakdown {
  const packetGenCostUsd = Math.max(0, input.packetGenCostUsd ?? 0);
  const injectedTokens = Math.max(0, input.injectedTokens);
  const injectionCostUsd = (injectedTokens * input.targetModelPrice.inputPerM) / 1_000_000;

  let cacheEvictionPenaltyUsd = 0;
  if (typeof input.cacheEvictionPenaltyUsd === 'number') {
    cacheEvictionPenaltyUsd = Math.max(0, input.cacheEvictionPenaltyUsd);
  } else if (input.evictedPrefixTokensA && input.sourceModelPrice) {
    const rateDelta = Math.max(
      0,
      input.sourceModelPrice.inputPerM - input.sourceModelPrice.cacheReadPerM,
    );
    cacheEvictionPenaltyUsd = (Math.max(0, input.evictedPrefixTokensA) * rateDelta) / 1_000_000;
  }

  const totalSwitchCostUsd = packetGenCostUsd + injectionCostUsd + cacheEvictionPenaltyUsd;

  let savingsVsFullReplayPct: number | undefined;
  if (input.fullReplayTokens && input.fullReplayTokens > 0) {
    const fullReplayCostUsd =
      (input.fullReplayTokens * input.targetModelPrice.inputPerM) / 1_000_000 +
      cacheEvictionPenaltyUsd;
    if (fullReplayCostUsd > 0) {
      savingsVsFullReplayPct = Math.round((1 - totalSwitchCostUsd / fullReplayCostUsd) * 100);
    }
  }

  return {
    packetGenCostUsd,
    injectionCostUsd,
    cacheEvictionPenaltyUsd,
    totalSwitchCostUsd,
    savingsVsFullReplayPct,
  };
}

/**
 * Usage request cost calculation matching Prototype/app/views/usage.js and @dynamic/protocol seed.ts.
 * Note: `inputTokens` is total input tokens (which includes `cachedTokens`).
 */
export function calculateUsageCost(
  inputTokens: number,
  cachedTokens: number,
  outputTokens: number,
  price?: ModelPrice,
): number {
  if (!price) return 0;
  const uncachedInput = Math.max(0, inputTokens - cachedTokens);
  const safeCache = Math.max(0, Math.min(inputTokens, cachedTokens));
  const safeOutput = Math.max(0, outputTokens);
  return (
    (uncachedInput * price.inputPerM +
      safeCache * price.cacheReadPerM +
      safeOutput * price.outputPerM) /
    1_000_000
  );
}

/**
 * Overall cache hit rate across successful requests (0..1).
 */
export function calculateCacheHitRate(logs: UsageRequestLog[]): number {
  const okLogs = logs.filter((l) => l.ok);
  const totalInput = okLogs.reduce((sum, l) => sum + l.input, 0);
  if (totalInput <= 0) return 0;
  const totalCache = okLogs.reduce((sum, l) => sum + l.cache, 0);
  return Math.max(0, Math.min(1, totalCache / totalInput));
}

/**
 * Compute per-model telemetry metrics (TTFT, tok/s, cache hit rate, success rate, cost)
 * matching Prototype/app/views/usage.js `modelStats()`.
 */
export function computeModelTelemetry(
  logs: UsageRequestLog[],
  models: ModelDefinition[],
  options: { scale?: number; rangeMultiplier?: number } = {},
): ModelTelemetryRow[] {
  const scale = options.scale ?? 1;
  const rangeMultiplier = options.rangeMultiplier ?? 1;
  const factor = scale * rangeMultiplier;

  const rows: ModelTelemetryRow[] = [];
  for (const model of models) {
    const all = logs.filter((l) => l.model === model.id);
    if (all.length === 0) continue;
    const ok = all.filter((l) => l.ok);
    const okCount = Math.max(1, ok.length);
    const totalInput = ok.reduce((sum, l) => sum + l.input, 0);
    const totalCache = ok.reduce((sum, l) => sum + l.cache, 0);
    const totalCost = ok.reduce((sum, l) => sum + l.cost, 0);

    rows.push({
      modelId: model.id,
      modelName: model.name,
      requestCount: all.length,
      scaledRequestCount: Math.round(all.length * factor),
      avgTtftSec: ok.reduce((sum, l) => sum + l.ttft, 0) / okCount,
      avgTps: ok.reduce((sum, l) => sum + l.tps, 0) / okCount,
      cacheHitRate: totalInput > 0 ? totalCache / totalInput : 0,
      successRate: ok.length / all.length,
      avgCostPerRequestUsd: totalCost / okCount,
      totalApiCostUsd: totalCost * factor,
    });
  }

  return rows.sort((a, b) => b.scaledRequestCount - a.scaledRequestCount);
}

/**
 * Compute monthly API-equivalent value vs monthly subscription fees and value multiplier,
 * matching Prototype/app/views/usage.js `monthValue()`.
 */
export function computeMonthlySubscriptionValue(
  logs: UsageRequestLog[],
  quotas: QuotaSubscription[],
  options: { dailyScale?: number; daysPerMonth?: number } = {},
): MonthlySubscriptionValue {
  const dailyScale = options.dailyScale ?? PROTOTYPE_DAILY_LOG_SCALE;
  const daysPerMonth = options.daysPerMonth ?? PROTOTYPE_MONTHLY_WORK_DAYS;

  const sampleCost = logs.reduce((sum, l) => sum + (l.ok ? l.cost : 0), 0);
  const monthlyApiEquivalentUsd = sampleCost * dailyScale * daysPerMonth;
  const monthlySubscriptionFeeUsd = quotas.reduce((sum, q) => sum + q.fee, 0);
  const valueMultiplier =
    monthlySubscriptionFeeUsd > 0 ? monthlyApiEquivalentUsd / monthlySubscriptionFeeUsd : 0;

  return {
    monthlyApiEquivalentUsd,
    monthlySubscriptionFeeUsd,
    valueMultiplier,
  };
}

/**
 * Aggregate handoff accuracy and efficiency signals per docs/03 §3.3.
 */
export function computeHandoffTelemetrySummary(
  records: HandoffTelemetryRecord[],
): HandoffTelemetrySummary {
  if (records.length === 0) {
    return {
      totalHandoffs: 0,
      avgInjectedTokens: 0,
      avgSavingsVsFullReplayPct: 0,
      repeatFailureRate: 0,
      humanCorrectionRate: 0,
      constraintAdherenceRate: 1,
    };
  }

  const n = records.length;
  const avgInjectedTokens = Math.round(
    records.reduce((s, r) => s + r.injectedTokens, 0) / n,
  );
  const savingsSum = records.reduce((s, r) => {
    if (r.fullReplayTokens <= 0) return s;
    return s + (1 - r.injectedTokens / r.fullReplayTokens) * 100;
  }, 0);
  const repeatFailures = records.filter((r) => r.repeatFailure).length;
  const humanCorrections = records.filter((r) => r.humanCorrected).length;
  const adhered = records.filter((r) => r.constraintAdhered !== false).length;

  return {
    totalHandoffs: n,
    avgInjectedTokens,
    avgSavingsVsFullReplayPct: Math.round(savingsSum / n),
    repeatFailureRate: repeatFailures / n,
    humanCorrectionRate: humanCorrections / n,
    constraintAdherenceRate: adhered / n,
  };
}
