import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CliAccountStatusSchema,
  CliStreamChunkSchema,
  HandoffPacketSchema,
  type CliProviderAdapter,
  type CliStreamChunk,
  type CliTurnRequest,
  type ModelBenchmark,
  type ModelDefinition,
  type ModelPrice,
  type QuotaSubscription,
  type RoutingRule,
  type UsageRequestLog,
} from '@dynamic/protocol';
import {
  AcpCliDriver,
  ModelGatewayRegistry,
  OPENROUTER_MODELS_URL,
  SWEBENCH_LEADERBOARDS_URL,
  SandboxCliDriver,
  buildClaudeCliArgs,
  buildCodexCliArgs,
  buildGeminiCliArgs,
  buildHandoffPacket,
  calculateCacheHitRate,
  calculateSwitchCost,
  computeCompositeScore,
  computeModelTelemetry,
  computeMonthlySubscriptionValue,
  detectAllClis,
  detectCli,
  detectCliAccounts,
  dominates,
  estimateTaskCost,
  fetchLiveBenchmarks,
  fetchLiveModelsForProviders,
  mapAcpSessionUpdate,
  mapModelAliasToCliModel,
  modelMatchesLeaderboardEntry,
  normalizeBenchmarkScore,
  normalizeModelMatchTokens,
  parseClaudeAuthStatusOutput,
  parseClaudeStreamEvent,
  parseCodexAuthStatusOutput,
  parseCodexStreamEvent,
  parseGeminiAuthStatusOutput,
  parseGeminiStreamEvent,
  parseGhAuthStatusOutput,
  prepareHandoffContext,
  rankModelsForRule,
  rebalanceWeights,
  refreshBenchmarks,
  resolveProviderForModel,
} from '../src/index.js';

const SAMPLE_MODELS: ModelDefinition[] = [
  {
    id: 'anthropic/claude-opus-4.6',
    vendor: 'anthropic',
    name: 'Claude Opus 4.6',
    note: '200K 上下文',
    cliModelId: 'claude-opus-4.6',
  },
  {
    id: 'anthropic/claude-sonnet-4.6',
    vendor: 'anthropic',
    name: 'Claude Sonnet 4.6',
    note: '200K 上下文',
    cliModelId: 'claude-sonnet-4.6',
  },
  {
    id: 'anthropic/claude-haiku-4.5',
    vendor: 'anthropic',
    name: 'Claude Haiku 4.5',
    note: '200K 上下文',
    cliModelId: 'claude-haiku-4.5',
  },
  {
    id: 'openai/gpt-5.2-codex',
    vendor: 'openai',
    name: 'GPT-5.2 Codex',
    note: '200K 上下文',
    cliModelId: 'gpt-5.2-codex',
  },
  {
    id: 'google/gemini-3-pro',
    vendor: 'google',
    name: 'Gemini 3 Pro',
    note: '1M 上下文',
    cliModelId: 'gemini-3-pro',
  },
  {
    id: 'google/gemini-3-flash',
    vendor: 'google',
    name: 'Gemini 3 Flash',
    note: '1M 上下文',
    cliModelId: 'gemini-3-flash',
  },
];

const SAMPLE_PRICES: Record<string, ModelPrice> = {
  'anthropic/claude-opus-4.6': {
    modelId: 'anthropic/claude-opus-4.6',
    inputPerM: 15,
    cacheReadPerM: 1.5,
    outputPerM: 75,
  },
  'anthropic/claude-sonnet-4.6': {
    modelId: 'anthropic/claude-sonnet-4.6',
    inputPerM: 3,
    cacheReadPerM: 0.3,
    outputPerM: 15,
  },
  'anthropic/claude-haiku-4.5': {
    modelId: 'anthropic/claude-haiku-4.5',
    inputPerM: 0.8,
    cacheReadPerM: 0.08,
    outputPerM: 4,
  },
  'openai/gpt-5.2-codex': {
    modelId: 'openai/gpt-5.2-codex',
    inputPerM: 2.5,
    cacheReadPerM: 0.25,
    outputPerM: 10,
  },
  'google/gemini-3-pro': {
    modelId: 'google/gemini-3-pro',
    inputPerM: 2,
    cacheReadPerM: 0.2,
    outputPerM: 12,
  },
  'google/gemini-3-flash': {
    modelId: 'google/gemini-3-flash',
    inputPerM: 0.3,
    cacheReadPerM: 0.03,
    outputPerM: 2.5,
  },
};

const SAMPLE_BENCHMARKS: Record<string, ModelBenchmark> = {
  swe: {
    id: 'swe',
    name: 'SWE-bench Verified',
    what: '真实开源仓库 Issue 修复',
    src: 'SWE-bench Official',
    unit: '%',
    scores: {
      'anthropic/claude-opus-4.6': 80.8,
      'anthropic/claude-sonnet-4.6': 77.2,
      'anthropic/claude-haiku-4.5': 68.0,
      'openai/gpt-5.2-codex': 78.5,
      'google/gemini-3-pro': 74.0,
      'google/gemini-3-flash': 72.7,
    },
    sourceUrl: 'https://www.swebench.com/',
    verified: true,
  },
  multilingual: {
    id: 'multilingual',
    name: 'SWE-bench Multilingual',
    what: '多语言真实开源仓库 Issue 修复',
    src: 'SWE-bench Official',
    unit: '%',
    scores: {
      'anthropic/claude-opus-4.6': 76.0,
      'anthropic/claude-sonnet-4.6': 72.0,
      'anthropic/claude-haiku-4.5': 61.0,
      'openai/gpt-5.2-codex': 79.0,
      'google/gemini-3-pro': 71.5,
      'google/gemini-3-flash': 72.7,
    },
    sourceUrl: 'https://www.swebench.com/',
    verified: true,
  },
};

const SAMPLE_RULES: Record<string, RoutingRule> = {
  backend: {
    id: 'backend',
    name: '写后端、改代码',
    strategy: 'strongest',
    tolerancePct: 10,
    manualModel: 'auto',
    weights: { swe: 70, multilingual: 30 },
    typicalTokensK: [200, 30],
  },
  research: {
    id: 'research',
    name: '调研和长文档',
    strategy: 'balanced',
    tolerancePct: 10,
    manualModel: 'auto',
    weights: { swe: 50, multilingual: 50 },
    typicalTokensK: [1000, 30],
  },
};

describe('@dynamic/model-gateway — Ranking & Pareto Frontier Engine', () => {
  it('picks #1 composite score in strongest mode regardless of price', () => {
    const backend = rankModelsForRule({
      rule: SAMPLE_RULES.backend,
      models: SAMPLE_MODELS,
      benchmarks: SAMPLE_BENCHMARKS,
      prices: SAMPLE_PRICES,
    });
    expect(backend.best.modelId).toBe('anthropic/claude-opus-4.6');
    expect(backend.autoPick.modelId).toBe('anthropic/claude-opus-4.6');
    expect(backend.selectedModelId).toBe('anthropic/claude-opus-4.6');
    expect(backend.reason).toContain('综合分第 1');
  });

  it('picks cheaper Pareto frontier model within maxDropPct in balanced mode', () => {
    const research = rankModelsForRule({
      rule: SAMPLE_RULES.research,
      models: SAMPLE_MODELS,
      benchmarks: SAMPLE_BENCHMARKS,
      prices: SAMPLE_PRICES,
    });

    // Highest composite on 50/50 swe+multilingual is gpt-5.2-codex (~98.6),
    // and gemini-3-flash (~91.0) is within 10% drop at a fraction of the cost on the frontier!
    expect(research.autoPick.isParetoOptimal).toBe(true);
    expect(research.autoPick.estimatedCost).toBeLessThan(research.best.estimatedCost);
    expect(research.autoPick.compositeScore).toBeGreaterThanOrEqual(
      research.best.compositeScore * 0.9,
    );
    expect(research.autoPick.modelId).toBe('google/gemini-3-flash');
  });

  it('computes Pareto frontier accurately and annotates every dominated model with a strict dominator', () => {
    const research = rankModelsForRule({
      rule: SAMPLE_RULES.research,
      models: SAMPLE_MODELS,
      benchmarks: SAMPLE_BENCHMARKS,
      prices: SAMPLE_PRICES,
    });

    expect(research.paretoFrontier.length).toBeGreaterThan(0);

    for (const frontRow of research.paretoFrontier) {
      expect(frontRow.paretoLayer).toBe(1);
      expect(frontRow.dominatedBy).toBeUndefined();
      const anyDominator = research.rows.find((other) => dominates(other, frontRow));
      expect(anyDominator).toBeUndefined();
    }

    const dominatedRows = research.rows.filter((r) => !r.isParetoOptimal);
    expect(dominatedRows.length).toBeGreaterThan(0);
    for (const row of dominatedRows) {
      expect(row.paretoLayer).toBeGreaterThan(1);
      expect(row.dominatedBy).toBeDefined();
      const dom = research.rows.find((x) => x.modelId === row.dominatedBy!.modelId)!;
      expect(dominates(dom, row)).toBe(true);
    }
  });

  it('leaves missing benchmark scores blank (null) and never guesses them', () => {
    const partialBench: ModelBenchmark = {
      ...SAMPLE_BENCHMARKS.swe,
      scores: {
        'anthropic/claude-opus-4.6': 80,
        'anthropic/claude-sonnet-4.6': 72,
      },
    };
    expect(normalizeBenchmarkScore(partialBench, 'anthropic/claude-opus-4.6')).toBe(100);
    expect(normalizeBenchmarkScore(partialBench, 'anthropic/claude-sonnet-4.6')).toBe(90);
    expect(normalizeBenchmarkScore(partialBench, 'openai/gpt-5.2-codex')).toBeNull();

    const comp = computeCompositeScore(
      { swe: 50, multilingual: 50 },
      { swe: partialBench, multilingual: SAMPLE_BENCHMARKS.multilingual },
      'openai/gpt-5.2-codex',
    );
    expect(comp.normalizedScores.swe).toBeNull();
    expect(comp.missingBenchmarks).toEqual(['swe']);
    expect(comp.compositeScore).toBeCloseTo(100, 5);
  });

  it('calculates exact per-task cost with input, cache, and output tokens', () => {
    const cost = estimateTaskCost(
      { inputTokens: 200_000, cachedTokens: 500_000, outputTokens: 30_000 },
      SAMPLE_PRICES['anthropic/claude-sonnet-4.6'], // in: 3, cache: 0.3, out: 15
    );
    // (200_000*3 + 500_000*0.3 + 30_000*15) / 1_000_000 = (600_000 + 150_000 + 450_000) / 1e6 = 1.2
    expect(cost).toBeCloseTo(1.2, 6);
  });

  it('rebalances weights to sum to 100 and reports changes on manual benchmark refresh', () => {
    const rebalanced = rebalanceWeights({ swe: 70, multilingual: 30 }, 'swe', 60);
    const sum = Object.values(rebalanced).reduce((a, b) => a + b, 0);
    expect(sum).toBe(100);
    expect(rebalanced.swe).toBe(60);

    const refresh = refreshBenchmarks({
      previousBenchmarks: SAMPLE_BENCHMARKS,
      scorePatches: {
        swe: { 'anthropic/claude-sonnet-4.6': 95 },
        multilingual: { 'anthropic/claude-sonnet-4.6': 96 },
      },
      models: SAMPLE_MODELS,
      prices: SAMPLE_PRICES,
      routingRules: SAMPLE_RULES,
    });

    const backendChange = refresh.changes.find((c) => c.ruleId === 'backend')!;
    expect(backendChange.changed).toBe(true);
    expect(backendChange.previousModelId).toBe('anthropic/claude-opus-4.6');
    expect(backendChange.newModelId).toBe('anthropic/claude-sonnet-4.6');
    expect(refresh.changedCount).toBeGreaterThanOrEqual(1);
    expect(refresh.summary).toContain('写后端、改代码');
  });
});

describe('@dynamic/model-gateway — HandoffPacket & Telemetry', () => {
  it('builds Zod-validated HandoffPacket strictly within token budget', () => {
    const hugeTurns = Array.from({ length: 12 }, (_, idx) => ({
      role: idx % 2 === 0 ? ('user' as const) : ('assistant' as const),
      text: `第 ${idx + 1} 轮讨论：${'详细需求背景和实现细节记录。'.repeat(120)}`,
    }));

    const built = buildHandoffPacket({
      taskId: 'T-200',
      fromModel: 'anthropic/claude-opus-4.6',
      toModel: 'google/gemini-3-pro',
      fromModelLabel: 'Claude Opus 4.6',
      toModelLabel: 'Gemini 3 Pro',
      taskGoal: '完成订单列表 cursor 分页并接入无限滚动',
      currentPhase: '后端接口已合入，进入前端列表开发',
      completedSummary: Array.from({ length: 10 }, (_, i) => `已完成步骤 ${i + 1}：接口契约确认与单测`),
      artifacts: [
        { path: 'apps/api/src/orders.ts', role: 'code', gitRef: 'abc1234', note: '核心分页实现' },
        { path: 'docs/api/orders.yaml', role: 'api-contract' },
      ],
      lockedDecisions: ['必须使用 cursor 分页', '单页上限 100 条'],
      failedAttempts: [{ approach: 'offset 分页', reason: '深翻页超过 2 秒' }],
      openQuestions: ['是否缓存上一页状态'],
      nextObjective: '实现前端 OrderList 滚动到底部加载并补充 E2E 测试',
      recentVerbatimTurns: hugeTurns,
      packetLimit: '2K',
    });

    expect(() => HandoffPacketSchema.parse(built.packet)).not.toThrow();
    expect(built.trimmed).toBe(true);
    expect(built.estimatedTokens).toBeLessThanOrEqual(2000);
    expect(built.packet.lockedDecisions).toEqual(['必须使用 cursor 分页', '单页上限 100 条']);
    expect(built.packet.header).toContain('Claude Opus 4.6 交给 Gemini 3 Pro');
  });

  it('supports packet, replay, and isolated handoff modes', () => {
    const fullTranscriptTurns = Array.from({ length: 10 }, (_, i) => ({
      role: i % 2 === 0 ? ('user' as const) : ('assistant' as const),
      text: `历史对话轮次 ${i + 1}：` + '详细工具日志与中间分析内容。'.repeat(60),
    }));

    const base = {
      taskId: 'T-201',
      taskGoal: '重构登录页',
      currentPhase: '原型确认完成',
      lockedDecisions: ['去掉记住我', '增加验证码登录'],
      artifacts: [{ path: 'apps/mobile/Login.tsx', role: 'code' as const }],
      nextObjective: '按原型 v4 更新 Login.tsx',
      fullTranscriptTurns,
      recentVerbatimTurns: fullTranscriptTurns.slice(-2),
    };

    const packetCtx = prepareHandoffContext({ ...base, mode: 'packet', packetLimit: '3.5K' });
    const replayCtx = prepareHandoffContext({ ...base, mode: 'replay' });
    const isolatedCtx = prepareHandoffContext({ ...base, mode: 'isolated' });

    expect(packetCtx.mode).toBe('packet');
    expect(packetCtx.packet).toBeDefined();
    expect(replayCtx.mode).toBe('replay');
    expect(isolatedCtx.mode).toBe('isolated');
    expect(isolatedCtx.injectedTokens).toBeLessThan(packetCtx.injectedTokens);
    expect(packetCtx.injectedTokens).toBeLessThan(replayCtx.injectedTokens);
  });

  it('computes switch cost formula and usage telemetry accurately', () => {
    const breakdown = calculateSwitchCost({
      packetGenCostUsd: 0.005,
      injectedTokens: 3000,
      targetModelPrice: SAMPLE_PRICES['google/gemini-3-pro'], // in: 2 / M
      evictedPrefixTokensA: 40_000,
      sourceModelPrice: SAMPLE_PRICES['anthropic/claude-sonnet-4.6'], // in: 3, cache: 0.3 => delta 2.7 / M
      fullReplayTokens: 60_000,
    });

    // injection = 3000 * 2 / 1e6 = 0.006
    // eviction = 40_000 * 2.7 / 1e6 = 0.108
    expect(breakdown.packetGenCostUsd).toBeCloseTo(0.005, 6);
    expect(breakdown.injectionCostUsd).toBeCloseTo(0.006, 6);
    expect(breakdown.cacheEvictionPenaltyUsd).toBeCloseTo(0.108, 6);
    expect(breakdown.totalSwitchCostUsd).toBeCloseTo(0.119, 6);
    expect(breakdown.savingsVsFullReplayPct).toBeGreaterThan(0);

    const logs: UsageRequestLog[] = [
      {
        id: 'req-1',
        time: '10:00:00',
        session: 'S-1',
        model: 'anthropic/claude-sonnet-4.6',
        input: 20_000,
        cache: 15_000,
        output: 1200,
        ok: true,
        err: '',
        ttft: 0.8,
        tps: 75,
        dur: 16.8,
        cost: 0.0375,
      },
      {
        id: 'req-2',
        time: '10:02:00',
        session: 'S-1',
        model: 'anthropic/claude-sonnet-4.6',
        input: 10_000,
        cache: 6_000,
        output: 800,
        ok: true,
        err: '',
        ttft: 0.6,
        tps: 85,
        dur: 10.0,
        cost: 0.0258,
      },
    ];
    const quotas: QuotaSubscription[] = [
      { id: 'claude', name: 'Claude Max', used: 0.4, reset: '14:00', week: 0.2, fee: 100 },
    ];

    expect(calculateCacheHitRate(logs)).toBeCloseTo(21_000 / 30_000, 5);
    const perModel = computeModelTelemetry(logs, SAMPLE_MODELS);
    expect(perModel).toHaveLength(1);
    expect(perModel[0].avgTtftSec).toBeCloseTo(0.7, 5);
    expect(perModel[0].avgTps).toBeCloseTo(80, 5);

    const monthly = computeMonthlySubscriptionValue(logs, quotas, {
      dailyScale: 10,
      daysPerMonth: 20,
    });
    expect(monthly.monthlySubscriptionFeeUsd).toBe(100);
    expect(monthly.monthlyApiEquivalentUsd).toBeCloseTo((0.0375 + 0.0258) * 200, 5);
  });
});

describe('@dynamic/model-gateway — Real CLI Detector & Auth Account Probing', () => {
  it('detects known CLIs cleanly and parses real auth probe outputs', async () => {
    const all = await detectAllClis({ timeoutMs: 2000 });
    expect(Object.keys(all)).toEqual(
      expect.arrayContaining([
        'claude',
        'codex',
        'gemini',
        'opencode',
        'gh',
        'git',
        'docker',
        'adb',
        'xcrun',
        'tailscale',
      ]),
    );

    const missing = await detectCli('__dynamic_nonexistent_cli_99999__', { timeoutMs: 1000 });
    expect(missing.installed).toBe(false);
    expect(missing.binaryPath).toBeUndefined();

    // Real account probing returns valid CliAccountStatus[] without throwing
    const accounts = await detectCliAccounts({ timeoutMs: 3000 });
    expect(accounts.map((a) => a.provider)).toEqual(['claude', 'codex', 'gemini', 'github']);
    for (const acc of accounts) {
      expect(() => CliAccountStatusSchema.parse(acc)).not.toThrow();
    }

    // Pure parser checks
    const claudeOk = parseClaudeAuthStatusOutput(
      JSON.stringify({
        loggedIn: true,
        email: 'dev@example.com',
        orgName: 'Dev Org',
        planTier: 'max_5x',
      }),
    );
    expect(claudeOk).toMatchObject({
      authenticated: true,
      accountLabel: 'dev@example.com',
      planTier: 'max_5x',
    });

    const ghOk = parseGhAuthStatusOutput(
      'github.com\n  ✓ Logged in to github.com account A1mL3ssNoob (keyring)\n',
      '',
      true,
    );
    expect(ghOk).toMatchObject({ authenticated: true, accountLabel: 'A1mL3ssNoob' });

    const codexLoggedOut = parseCodexAuthStatusOutput('Not logged in', '', false);
    expect(codexLoggedOut.authenticated).toBe(false);

    const geminiLoggedIn = parseGeminiAuthStatusOutput(
      JSON.stringify({ loggedIn: true, email: 'user@gmail.com' }),
      '',
      true,
    );
    expect(geminiLoggedIn).toMatchObject({ authenticated: true, accountLabel: 'user@gmail.com' });
  }, 15_000);
});

describe('@dynamic/model-gateway — Live Model Catalog & Live Benchmark Fetcher', () => {
  const mockOpenRouterPayload = {
    data: [
      {
        id: 'anthropic/claude-opus-5.5',
        name: 'Anthropic: Claude Opus 5.5',
        created: 1790094732,
        context_length: 1000000,
        pricing: { prompt: '0.000005', completion: '0.000025', input_cache_read: '0.0000005' },
      },
      {
        id: 'anthropic/claude-opus-5.5:batch',
        name: 'Anthropic: Claude Opus 5.5 (batch)',
        created: 1790094732,
        context_length: 1000000,
        pricing: { prompt: '0.0000025', completion: '0.0000125' },
      },
      {
        id: 'anthropic/claude-opus-4.6',
        name: 'Anthropic: Claude Opus 4.6',
        created: 1770219050,
        context_length: 200000,
        pricing: { prompt: '0.000015', completion: '0.000075', input_cache_read: '0.0000015' },
      },
      {
        id: 'openai/gpt-5.2-codex',
        name: 'OpenAI: GPT-5.2 Codex',
        created: 1785000000,
        context_length: 256000,
        pricing: { prompt: '0.0000025', completion: '0.00001', input_cache_read: '0.00000025' },
      },
      {
        id: 'google/gemini-3-flash',
        name: 'Google: Gemini 3 Flash',
        created: 1782000000,
        context_length: 1048576,
        pricing: { prompt: '0.0000003', completion: '0.0000025', input_cache_read: '0.00000003' },
      },
    ],
  };

  const mockSweBenchPayload = {
    leaderboards: [
      {
        name: 'Verified',
        results: [
          { model_display: 'Claude 4.6 Opus', resolved: 80.8, checked: true },
          { model_display: 'Claude 4.6 Opus', resolved: 79.1, checked: true },
          { model_display: 'GPT 5.2 Codex', resolved: 78.4, checked: true },
        ],
      },
      {
        name: 'Multilingual',
        results: [{ model_display: 'Gemini 3 Flash', resolved: 72.7, checked: true }],
      },
    ],
  };

  it('returns ZERO models when no CLI provider is authenticated', async () => {
    let fetchCalled = false;
    const mockFetch: typeof fetch = async () => {
      fetchCalled = true;
      throw new Error('Should not be called');
    };

    const res = await fetchLiveModelsForProviders([], { fetchImpl: mockFetch });
    expect(fetchCalled).toBe(false);
    expect(res.vendors).toEqual([]);
    expect(res.models).toEqual([]);
    expect(res.modelPrices).toEqual({});
    expect(res.warnings).toEqual([]);
  });

  it('fetches live models and real prices ONLY for authenticated providers and excludes batch variants', async () => {
    const mockFetch: typeof fetch = async (input) => {
      expect(String(input)).toBe(OPENROUTER_MODELS_URL);
      return new Response(JSON.stringify(mockOpenRouterPayload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const res = await fetchLiveModelsForProviders(['claude'], { fetchImpl: mockFetch });
    expect(res.vendors).toEqual([{ id: 'anthropic', name: 'Anthropic' }]);
    expect(res.models.map((m) => m.id)).toEqual([
      'anthropic/claude-opus-5.5',
      'anthropic/claude-opus-4.6',
    ]);
    // Never leaks unauthenticated OpenAI / Google models or :batch duplicates
    expect(res.models.some((m) => m.vendor !== 'anthropic')).toBe(false);
    expect(res.models.some((m) => m.id.includes(':batch'))).toBe(false);

    expect(res.models[0]).toMatchObject({
      cliModelId: 'claude-opus-5-5',
      contextWindow: 1000000,
      source: OPENROUTER_MODELS_URL,
    });
    expect(res.modelPrices['anthropic/claude-opus-5.5']).toEqual({
      modelId: 'anthropic/claude-opus-5.5',
      inputPerM: 5,
      cacheReadPerM: 0.5,
      outputPerM: 25,
    });
  });

  it('returns honest offline CLI alias fallback with EMPTY prices when OpenRouter is unreachable', async () => {
    const failingFetch: typeof fetch = async () => {
      throw new Error('ENOTFOUND openrouter.ai');
    };

    const res = await fetchLiveModelsForProviders(['claude'], { fetchImpl: failingFetch });
    expect(res.vendors).toEqual([{ id: 'anthropic', name: 'Anthropic' }]);
    expect(res.models.map((m) => m.cliModelId)).toEqual(['sonnet', 'opus', 'haiku']);
    expect(res.modelPrices).toEqual({});
    expect(res.warnings[0]).toContain('离线模式');
  });

  it('fetches real SWE-bench scores, omits unmatched models (never guesses), and reports network errors honestly', async () => {
    expect(normalizeModelMatchTokens('Anthropic: Claude Opus 4.6')).toEqual([
      '4.6',
      'claude',
      'opus',
    ]);
    expect(
      modelMatchesLeaderboardEntry(
        { id: 'anthropic/claude-opus-4.6', name: 'Claude Opus 4.6', cliModelId: 'claude-opus-4.6' },
        { model_display: 'Claude 4.6 Opus' },
      ),
    ).toBe(true);
    expect(
      modelMatchesLeaderboardEntry(
        { id: 'anthropic/claude-opus-5.5', name: 'Claude Opus 5.5', cliModelId: 'claude-opus-5.5' },
        { model_display: 'Claude 4.6 Opus' },
      ),
    ).toBe(false);

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === SWEBENCH_LEADERBOARDS_URL) {
        return new Response(JSON.stringify(mockSweBenchPayload), { status: 200 });
      }
      if (url === OPENROUTER_MODELS_URL) {
        return new Response(JSON.stringify(mockOpenRouterPayload), { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    };

    const models: ModelDefinition[] = [
      {
        id: 'anthropic/claude-opus-5.5',
        vendor: 'anthropic',
        name: 'Claude Opus 5.5',
        note: '1M 上下文',
        cliModelId: 'claude-opus-5.5',
      },
      {
        id: 'anthropic/claude-opus-4.6',
        vendor: 'anthropic',
        name: 'Claude Opus 4.6',
        note: '200K 上下文',
        cliModelId: 'claude-opus-4.6',
      },
    ];

    const res = await fetchLiveBenchmarks(models, { fetchImpl: mockFetch });
    expect(res.errors).toEqual([]);
    expect(res.sourcesSucceeded).toEqual(['SWE-bench Official', 'OpenRouter Pricing API']);
    // Matched best verified score for Claude Opus 4.6
    expect(res.benchmarks.swe.scores['anthropic/claude-opus-4.6']).toBe(80.8);
    expect(res.benchmarks.swe.verified).toBe(true);
    expect(res.benchmarks.swe.sourceUrl).toBe('https://www.swebench.com/');
    // Claude Opus 5.5 is NOT on SWE-bench -> strictly omitted (blank), NEVER guessed!
    expect('anthropic/claude-opus-5.5' in res.benchmarks.swe.scores).toBe(false);
    // Live prices refreshed from OpenRouter
    expect(res.modelPrices['anthropic/claude-opus-5.5']?.inputPerM).toBe(5);

    // Partial failure test: SWE-bench fails -> error reported honestly, OpenRouter still succeeds
    const partialFailFetch: typeof fetch = async (input) => {
      if (String(input) === SWEBENCH_LEADERBOARDS_URL) {
        return new Response('Rate limited', { status: 503, statusText: 'Service Unavailable' });
      }
      return new Response(JSON.stringify(mockOpenRouterPayload), { status: 200 });
    };
    const partialRes = await fetchLiveBenchmarks(models, { fetchImpl: partialFailFetch });
    expect(partialRes.errors.length).toBe(1);
    expect(partialRes.errors[0]).toContain('SWE-bench');
    expect(partialRes.sourcesSucceeded).toEqual(['OpenRouter Pricing API']);
  });
});

describe('@dynamic/model-gateway — CLI Stream Parsers, ACP Stdio, Sandbox & Registry', () => {
  const sampleReq: CliTurnRequest = {
    sessionId: 'S-test-1',
    provider: 'claude',
    model: 'anthropic/claude-opus-5.5',
    prompt: '检查登录页代码并给出修改建议',
    cwd: process.cwd(),
    sandbox: 'workspace-write',
  };

  it('maps real OpenRouter/CLI model IDs cleanly (normalizing Claude version dots & stripping :variants) and parses streams', () => {
    expect(mapModelAliasToCliModel('claude', 'anthropic/claude-opus-5.5')).toBe('claude-opus-5-5');
    expect(mapModelAliasToCliModel('claude', 'anthropic/claude-haiku-5.5')).toBe('claude-haiku-5-5');
    expect(mapModelAliasToCliModel('claude', 'anthropic/claude-sonnet-4.6')).toBe('claude-sonnet-4-6');
    expect(mapModelAliasToCliModel('claude', 'anthropic/claude-3.7-sonnet:thinking')).toBe(
      'claude-3-7-sonnet',
    );
    expect(mapModelAliasToCliModel('claude', 'claude-opus-4.5:beta')).toBe('claude-opus-4-5');
    expect(mapModelAliasToCliModel('claude', 'opus')).toBe('opus');
    expect(mapModelAliasToCliModel('codex', 'openai/gpt-5.2-codex')).toBe('gpt-5.2-codex');
    expect(mapModelAliasToCliModel('codex', 'openai/gpt-5.2-codex:free')).toBe('gpt-5.2-codex');
    expect(mapModelAliasToCliModel('gemini', 'google/gemini-3-flash')).toBe('gemini-3-flash');
    expect(mapModelAliasToCliModel('gemini', 'google/gemini-2.5-pro:thinking')).toBe(
      'gemini-2.5-pro',
    );

    const claudeArgs = buildClaudeCliArgs(sampleReq);
    expect(claudeArgs).toContain('--output-format');
    expect(claudeArgs).toContain('stream-json');
    expect(claudeArgs).toContain('--verbose');
    expect(claudeArgs).toContain('claude-opus-5-5');

    const codexBuilt = buildCodexCliArgs({
      ...sampleReq,
      provider: 'codex',
      model: 'openai/gpt-5.2-codex',
    });
    expect(codexBuilt.args.slice(0, 3)).toEqual(['exec', '--json', '--cd']);
    expect(codexBuilt.args).toContain('gpt-5.2-codex');

    const geminiArgs = buildGeminiCliArgs({
      ...sampleReq,
      provider: 'gemini',
      model: 'google/gemini-3-flash',
    });
    expect(geminiArgs).toContain('--output-format');
    expect(geminiArgs).toContain('stream-json');
    expect(geminiArgs).toContain('gemini-3-flash');

    const parsedClaude = parseClaudeStreamEvent({
      type: 'assistant',
      session_id: 'cl-sess-1',
      message: {
        content: [
          { type: 'thinking', thinking: 'Checking auth module' },
          { type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: 'src/auth.ts' } },
          { type: 'text', text: '发现 1 处可优化点。' },
        ],
      },
    });
    expect(parsedClaude.providerSessionId).toBe('cl-sess-1');
    expect(parsedClaude.chunks.map((c) => c.kind)).toEqual(['thinking', 'tool_start', 'text']);
    for (const chunk of parsedClaude.chunks) {
      expect(() => CliStreamChunkSchema.parse(chunk)).not.toThrow();
    }

    const parsedCodex = parseCodexStreamEvent({
      type: 'item.completed',
      item: {
        id: 'cmd-1',
        type: 'command_execution',
        command: 'pnpm test',
        aggregated_output: 'All tests passed',
        exit_code: 0,
      },
    });
    expect(parsedCodex.chunks[0]).toMatchObject({ kind: 'tool_end', callId: 'cmd-1', ok: true });

    const parsedGemini = parseGeminiStreamEvent({
      type: 'message',
      role: 'assistant',
      content: '分页实现已就绪',
      delta: true,
    });
    expect(parsedGemini.chunks[0]).toMatchObject({
      kind: 'text',
      text: '分页实现已就绪',
      delta: true,
    });

    const parsedAcp = mapAcpSessionUpdate({
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'ACP chunk' },
      },
    });
    expect(parsedAcp.chunks[0]).toMatchObject({ kind: 'text', text: 'ACP chunk', delta: true });
  });

  it('completes a real ACP JSON-RPC 2.0 handshake and streaming turn over stdio', async () => {
    const tmpScript = path.join(os.tmpdir(), `dynamic-mock-acp-${Date.now()}.mjs`);
    fs.writeFileSync(
      tmpScript,
      `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\\n');
  } else if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp-sess-42' } }) + '\\n');
  } else if (msg.method === 'session/prompt') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_thought_chunk', content: { text: 'Planning ACP response' } } } }) + '\\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'Hello from ACP!' } } } }) + '\\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn', usage: { inputTokens: 120, cachedTokens: 40, outputTokens: 18 } } }) + '\\n');
  }
});
`,
      'utf8',
    );

    try {
      const driver = new AcpCliDriver({
        binaryName: process.execPath,
        args: [tmpScript],
      });
      const chunks: CliStreamChunk[] = [];
      const res = await driver.runTurn(
        { ...sampleReq, provider: 'acp', model: 'custom-acp' },
        (chunk) => chunks.push(chunk),
      );
      expect(res.ok).toBe(true);
      expect(res.providerSessionId).toBe('acp-sess-42');
      expect(res.text).toBe('Hello from ACP!');
      expect(res.usage?.input).toBe(120);
      expect(chunks.map((c) => c.kind)).toEqual(['thinking', 'text', 'usage', 'done']);
    } finally {
      fs.rmSync(tmpScript, { force: true });
    }
  }, 15_000);

  it('streams structured chunks cleanly from SandboxCliDriver when explicitly enabled', async () => {
    const sandboxDriver = new SandboxCliDriver({ stepDelayMs: 0, prices: SAMPLE_PRICES });
    expect(sandboxDriver.sandbox).toBe(true);

    const registry = new ModelGatewayRegistry({
      sandboxMode: true,
      sandboxDriver,
      prices: SAMPLE_PRICES,
    });

    const chunks: CliStreamChunk[] = [];
    const res = await registry.runTurn(sampleReq, (c) => chunks.push(c));

    expect(res.ok).toBe(true);
    expect(res.text).toContain('Sandbox');
    expect(res.usage?.input).toBeGreaterThan(0);
    expect(chunks.map((c) => c.kind)).toEqual([
      'thinking',
      'plan',
      'tool_start',
      'tool_output',
      'tool_end',
      'tool_start',
      'tool_end',
      'diff',
      'text',
      'usage',
      'done',
    ]);
    for (const chunk of chunks) {
      expect(() => CliStreamChunkSchema.parse(chunk)).not.toThrow();
    }
  });

  it('rejects missing CLI with actionable error when sandboxMode is disabled (never silently fakes)', async () => {
    const missingDriver: CliProviderAdapter = {
      provider: 'claude',
      async probe() {
        return {
          provider: 'claude',
          installed: false,
          supportsStreaming: true,
          supportsResume: true,
          supportsAcp: false,
          defaultSandbox: 'workspace-write',
        };
      },
      async runTurn() {
        throw new Error('Should never invoke runTurn when probe reports uninstalled');
      },
    };

    const registry = new ModelGatewayRegistry({
      sandboxMode: false,
      drivers: { claude: missingDriver },
    });

    expect(registry.isSandboxMode()).toBe(false);
    expect(resolveProviderForModel('anthropic/claude-opus-5.5')).toBe('claude');
    expect(resolveProviderForModel('openai/gpt-5.2-codex')).toBe('codex');
    expect(resolveProviderForModel('google/gemini-3-flash')).toBe('gemini');

    const chunks: CliStreamChunk[] = [];
    const res = await registry.runTurn(sampleReq, (c) => chunks.push(c));

    expect(res.ok).toBe(false);
    expect(res.error).toContain('CLI claude 未安装或未登录');
    expect(chunks).toEqual([
      {
        kind: 'error',
        code: 'CLI_UNAVAILABLE',
        message: 'CLI claude 未安装或未登录',
      },
    ]);
  });

  it('supports aborting an active turn via AbortSignal', async () => {
    const slowSandbox = new SandboxCliDriver({ stepDelayMs: 50 });
    const registry = new ModelGatewayRegistry({
      sandboxMode: true,
      sandboxDriver: slowSandbox,
    });

    const controller = new AbortController();
    const chunks: CliStreamChunk[] = [];
    const turnPromise = registry.runTurn(
      sampleReq,
      (c) => {
        chunks.push(c);
        if (c.kind === 'thinking') {
          controller.abort();
        }
      },
      controller.signal,
    );

    const res = await turnPromise;
    expect(res.ok).toBe(false);
    expect(res.error).toBe('任务已取消');
    expect(chunks.some((c) => c.kind === 'error' && c.code === 'ABORTED')).toBe(true);
    expect(chunks[chunks.length - 1]?.kind).toBe('done');
  });
});
