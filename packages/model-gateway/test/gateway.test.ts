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
  AbortBeforeSpawnError,
  AcpCliDriver,
  AntigravityCliDriver,
  ClaudeCliDriver,
  CodexCliDriver,
  LIVEBENCH_COHORT_LABEL,
  LIVEBENCH_LATEST_CSV_URL,
  ModelGatewayRegistry,
  OPENROUTER_MODELS_URL,
  SWEBENCH_LEADERBOARDS_URL,
  SandboxCliDriver,
  buildAntigravityAcpArgs,
  buildAntigravityPromptBlocks,
  buildClaudeCliArgs,
  buildClaudePersistentArgs,
  buildClaudeUserMessageFrame,
  buildCodexAppServerTurnParams,
  buildCodexAppServerTurnParamsAsync,
  buildCodexApprovalResponse,
  buildCodexCliArgs,
  buildCodexThreadParams,
  buildHandoffPacket,
  buildMainBotBenchmarkPrompt,
  calculateCacheHitRate,
  calculateSwitchCost,
  computeCompositeScore,
  computeModelTelemetry,
  computeMonthlySubscriptionValue,
  createAcpToolStateTracker,
  createClaudeStreamNormalizer,
  createThinkingDeltaFilter,
  detectAllClis,
  detectCli,
  detectCliAccounts,
  detectCliAuth,
  discoverAntigravityAcpModels,
  disposeSharedAntigravityServers,
  dominates,
  estimateTaskCost,
  extractAcpPromptUsage,
  extractLiveBenchScores,
  extractModelsFromAcpSessionNew,
  fetchLiveBenchmarks,
  fetchLiveModelsForProviders,
  formatAttachmentFallbackNotes,
  inferSupportedEfforts,
  invalidateCliCache,
  isAcpAuthError,
  isForwardedSubagentToolCall,
  mapAcpSessionUpdate,
  mapModelAliasToCliModel,
  matchAcpEffortValue,
  matchAcpModelId,
  mergeMainBotScoresIntoBenchmarks,
  modelMatchesLeaderboardEntry,
  parseLiveBenchReleases,
  normalizeBenchmarkScore,
  normalizeModelMatchTokens,
  normalizeToolActivity,
  parseAcpSessionUpdate,
  parseAntigravityAuthStatusOutput,
  parseAntigravityStreamEvent,
  parseClaudeAuthStatusOutput,
  parseClaudeStreamEvent,
  parseCodexAppServerNotification,
  parseCodexAuthStatusOutput,
  parseCodexStreamEvent,
  parseGhAuthStatusOutput,
  parseMainBotResearchResponse,
  prepareHandoffContext,
  rankModelsForRule,
  rebalanceWeights,
  refreshBenchmarks,
  resolveSafeDiscoveryCwd,
  resolveAttachmentImageBase64,
  resolveProviderForModel,
  selectAcpPermissionOption,
  spawnCliProcess,
  updateCodingAgentCli,
} from '../src/index.js';

const SAMPLE_MODELS: ModelDefinition[] = [
  {
    id: 'anthropic/claude-opus-4.6',
    vendor: 'anthropic',
    name: 'Claude Opus 4.6',
    note: '200K 上下文',
    cliModelId: 'claude-opus-4-6',
  },
  {
    id: 'anthropic/claude-sonnet-4.6',
    vendor: 'anthropic',
    name: 'Claude Sonnet 4.6',
    note: '200K 上下文',
    cliModelId: 'claude-sonnet-4-6',
  },
  {
    id: 'anthropic/claude-haiku-4.5',
    vendor: 'anthropic',
    name: 'Claude Haiku 4.5',
    note: '200K 上下文',
    cliModelId: 'claude-haiku-4-5',
  },
  {
    id: 'openai/gpt-5.2-codex',
    vendor: 'openai',
    name: 'GPT-5.2 Codex',
    note: '200K 上下文',
    cliModelId: 'gpt-5.2-codex',
  },
  {
    id: 'google/gemini-2.5-pro',
    vendor: 'antigravity',
    name: 'Gemini 2.5 Pro',
    note: '1M 上下文',
    cliModelId: 'gemini-2.5-pro',
  },
  {
    id: 'google/gemini-2.5-flash',
    vendor: 'antigravity',
    name: 'Gemini 2.5 Flash',
    note: '1M 上下文',
    cliModelId: 'gemini-2.5-flash',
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
  'google/gemini-2.5-pro': {
    modelId: 'google/gemini-2.5-pro',
    inputPerM: 1.25,
    cacheReadPerM: 0.31,
    outputPerM: 10,
  },
  'google/gemini-2.5-flash': {
    modelId: 'google/gemini-2.5-flash',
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
      'google/gemini-2.5-pro': 74.0,
      'google/gemini-2.5-flash': 72.7,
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
      'google/gemini-2.5-pro': 71.5,
      'google/gemini-2.5-flash': 72.7,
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

    expect(research.autoPick.isParetoOptimal).toBe(true);
    expect(research.autoPick.estimatedCost).toBeLessThan(research.best.estimatedCost);
    expect(research.autoPick.compositeScore).toBeGreaterThanOrEqual(
      research.best.compositeScore * 0.9,
    );
    expect(research.autoPick.modelId).toBe('google/gemini-2.5-flash');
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
      SAMPLE_PRICES['anthropic/claude-sonnet-4.6'],
    );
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
      toModel: 'google/gemini-2.5-pro',
      fromModelLabel: 'Claude Opus 4.6',
      toModelLabel: 'Gemini 2.5 Pro',
      taskGoal: '完成订单列表 cursor 分页并接入无限滚动',
      currentPhase: '后端接口已合入，进入前端列表开发',
      completedSummary: Array.from(
        { length: 10 },
        (_, i) => `已完成步骤 ${i + 1}：接口契约确认与单测`,
      ),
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
    expect(built.packet.header).toContain('Claude Opus 4.6 交给 Gemini 2.5 Pro');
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
      targetModelPrice: SAMPLE_PRICES['google/gemini-2.5-pro'], // in: 1.25 / M
      evictedPrefixTokensA: 40_000,
      sourceModelPrice: SAMPLE_PRICES['anthropic/claude-sonnet-4.6'], // in: 3, cache: 0.3 => delta 2.7 / M
      fullReplayTokens: 60_000,
    });

    expect(breakdown.packetGenCostUsd).toBeCloseTo(0.005, 6);
    expect(breakdown.injectionCostUsd).toBeCloseTo(0.00375, 6);
    expect(breakdown.cacheEvictionPenaltyUsd).toBeCloseTo(0.108, 6);
    expect(breakdown.totalSwitchCostUsd).toBeCloseTo(0.11675, 6);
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

describe('@dynamic/model-gateway — Real CLI Detector, Antigravity Auth & In-App Update', () => {
  it(
    'detects known CLIs (including antigravity/agy) cleanly and parses real auth probe outputs',
    async () => {
      const all = await detectAllClis({ timeoutMs: 2000 });
      expect(Object.keys(all)).toEqual(
        expect.arrayContaining([
          'claude',
          'codex',
          'antigravity',
          'opencode',
          'gh',
          'git',
          'docker',
          'adb',
          'xcrun',
          'tailscale',
        ]),
      );
      expect(all.antigravity.providerKind).toBe('antigravity');

      const missing = await detectCli('__dynamic_nonexistent_cli_99999__', { timeoutMs: 1000 });
      expect(missing.installed).toBe(false);
      expect(missing.binaryPath).toBeUndefined();

      // Real account probing returns valid CliAccountStatus[] without throwing
      const accounts = await detectCliAccounts({ timeoutMs: 3000 });
      expect(accounts.map((a) => a.provider)).toEqual([
        'claude',
        'codex',
        'antigravity',
        'github',
      ]);
      for (const acc of accounts) {
        expect(() => CliAccountStatusSchema.parse(acc)).not.toThrow();
      }

      const single = await detectCliAuth('antigravity', { timeoutMs: 3000 });
      expect(single.provider).toBe('antigravity');
      expect(single.cliName).toBe('agy');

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

      const agySignedIn = parseAntigravityAuthStatusOutput(
        'Signed in as user@gmail.com',
        '',
        true,
      );
      expect(agySignedIn).toMatchObject({
        authenticated: true,
        accountLabel: 'user@gmail.com',
      });

      const agySignedOut = parseAntigravityAuthStatusOutput(
        '',
        "Error: not signed in; run 'agy.EXE login' to sign in",
        false,
      );
      expect(agySignedOut.authenticated).toBe(false);
    },
    15_000,
  );

  it(
    'updateCodingAgentCli returns structured error gracefully when target CLI binary is absent',
    async () => {
      const res = await updateCodingAgentCli('claude', {
        env: { PATH: '', USERPROFILE: path.join(os.tmpdir(), '__empty_home_dynamic__') },
        timeoutMs: 1000,
        updateTimeoutMs: 2000,
      });
      expect(res.ok).toBe(false);
      expect(res.provider).toBe('claude');
      expect(res.command).toBe('claude update');
      expect(res.error).toContain('未找到');
    },
    15_000,
  );
});

describe('@dynamic/model-gateway — Live Model Catalog & Multi-Source Benchmark Fetcher', () => {
  const mockOpenRouterPayload = {
    data: [
      {
        id: 'anthropic/claude-opus-5.5',
        name: 'Anthropic: Claude Opus 5.5',
        created: 1790094732,
        context_length: 1000000,
        pricing: { prompt: '0.000004', completion: '0.00002', input_cache_read: '0.0000002' },
      },
      {
        id: 'anthropic/claude-haiku-5.5',
        name: 'Anthropic: Claude Haiku 5.5',
        created: 1791397883,
        context_length: 1000000,
        pricing: { prompt: '0.0000001', completion: '0.0000005', input_cache_read: '0.00000001' },
      },
      {
        id: 'anthropic/claude-opus-5.5:batch',
        name: 'Anthropic: Claude Opus 5.5 (batch)',
        created: 1790094732,
        context_length: 1000000,
        pricing: { prompt: '0.000002', completion: '0.00001' },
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
        id: 'google/gemini-2.5-pro',
        name: 'Google: Gemini 2.5 Pro',
        created: 1782000000,
        context_length: 1048576,
        pricing: { prompt: '0.00000125', completion: '0.00001', input_cache_read: '0.00000031' },
      },
      {
        id: 'google/gemini-2.5-flash',
        name: 'Google: Gemini 2.5 Flash',
        created: 1781000000,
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
        results: [{ model_display: 'Claude 4.6 Opus', resolved: 72.0, checked: true }],
      },
    ],
  };

  const mockLiveBenchV2Csv = [
    'model,long_agentic,reasoning,coding,browser,data_analysis,research,design',
    'claude-opus-5.5,82.5,88.0,91.2,79.0,85.4,81.3,87.1',
    'claude-haiku-5.5,64.0,71.5,74.2,61.0,68.8,63.2,66.4',
    'gemini-2.5-pro,76.0,84.0,82.1,75.0,80.0,78.5,79.2',
  ].join('\n');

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

  it('fetches live models with supportedEfforts ONLY for authenticated providers (claude, codex, antigravity)', async () => {
    const mockFetch: typeof fetch = async (input) => {
      expect(String(input)).toBe(OPENROUTER_MODELS_URL);
      return new Response(JSON.stringify(mockOpenRouterPayload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    expect(inferSupportedEfforts('claude', 'anthropic/claude-opus-5.5')).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(inferSupportedEfforts('claude', 'anthropic/claude-haiku-5.5')).toEqual([
      'low',
      'medium',
      'high',
    ]);
    expect(inferSupportedEfforts('codex', 'openai/gpt-5.2-codex')).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
    expect(inferSupportedEfforts('antigravity', 'google/gemini-2.5-pro')).toEqual([
      'none',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);

    const claudeOnly = await fetchLiveModelsForProviders(['claude'], { fetchImpl: mockFetch });
    expect(claudeOnly.vendors).toEqual([{ id: 'anthropic', name: 'Anthropic' }]);
    expect(claudeOnly.models.map((m) => m.id)).toEqual([
      'anthropic/claude-haiku-5.5',
      'anthropic/claude-opus-5.5',
      'anthropic/claude-opus-4.6',
    ]);
    expect(claudeOnly.models[0].supportedEfforts).toEqual(['low', 'medium', 'high']);
    expect(claudeOnly.models[1]).toMatchObject({
      cliModelId: 'claude-opus-5-5',
      contextWindow: 1000000,
      source: OPENROUTER_MODELS_URL,
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    });
    expect(claudeOnly.modelPrices['anthropic/claude-opus-5.5']).toEqual({
      modelId: 'anthropic/claude-opus-5.5',
      inputPerM: 4,
      cacheReadPerM: 0.2,
      outputPerM: 20,
    });

    // Antigravity alone prefers real ACP-discovered models enriched with OpenRouter pricing/context
    const agyAcp = await fetchLiveModelsForProviders(['antigravity'], {
      fetchImpl: mockFetch,
      discoverAntigravityModels: async () => ({
        authenticated: true,
        rawConfigOptions: [],
        models: [
          {
            id: 'gemini-2.5-pro',
            name: 'Gemini 2.5 Pro',
            supportedEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
          },
          {
            id: 'gemini-4-neon',
            name: 'Gemini 4 Neon',
            supportedEfforts: ['low', 'medium', 'high', 'max'],
          },
        ],
      }),
    });
    expect(agyAcp.vendors).toEqual([{ id: 'antigravity', name: 'Antigravity' }]);
    expect(agyAcp.models.map((m) => m.cliModelId)).toEqual(['gemini-2.5-pro', 'gemini-4-neon']);
    expect(agyAcp.models[0].source).toBe('antigravity-acp');
    expect(agyAcp.models[0].contextWindow).toBe(1048576);
    expect(agyAcp.modelPrices['antigravity/gemini-2.5-pro']?.inputPerM).toBe(1.25);

    // Antigravity falls back to OpenRouter models only when ACP discovery returns 0 models
    const agyFallback = await fetchLiveModelsForProviders(['antigravity'], {
      fetchImpl: mockFetch,
      discoverAntigravityModels: async () => ({
        authenticated: false,
        rawConfigOptions: [],
        models: [],
      }),
    });
    expect(agyFallback.vendors).toEqual([{ id: 'antigravity', name: 'Antigravity' }]);
    expect(agyFallback.models.map((m) => m.id)).toContain('google/gemini-2.5-pro');
    expect(agyFallback.models.map((m) => m.id)).toContain('google/gemini-2.5-flash');
    expect(agyFallback.models.map((m) => m.id)).toContain('anthropic/claude-opus-5.5');
    expect(agyFallback.models.every((m) => m.supportedEfforts?.includes('none'))).toBe(true);

    // Claude + Antigravity together deduplicates Anthropic models cleanly
    const both = await fetchLiveModelsForProviders(['claude', 'antigravity'], {
      fetchImpl: mockFetch,
      discoverAntigravityModels: async () => ({
        authenticated: false,
        rawConfigOptions: [],
        models: [],
      }),
    });
    const uniqueIds = new Set(both.models.map((m) => m.id));
    expect(uniqueIds.size).toBe(both.models.length);
  });

  it('returns honest offline CLI alias fallback with EMPTY prices when OpenRouter is unreachable', async () => {
    const failingFetch: typeof fetch = async () => {
      throw new Error('ENOTFOUND openrouter.ai');
    };

    const res = await fetchLiveModelsForProviders(['claude', 'antigravity'], {
      fetchImpl: failingFetch,
      discoverAntigravityModels: async () => ({
        authenticated: false,
        rawConfigOptions: [],
        models: [],
      }),
    });
    expect(res.vendors.map((v) => v.id)).toEqual(['anthropic', 'antigravity']);
    expect(res.models.map((m) => m.cliModelId)).toEqual([
      'sonnet',
      'opus',
      'haiku',
      'gemini-2.5-pro',
      'gemini-2.5-flash',
    ]);
    expect(res.modelPrices).toEqual({});
    expect(res.warnings[0]).toContain('离线模式');
  });

  it('fetches strict single-cohort multi-source benchmarks (SWE-bench + LiveBench 2026-12-16 + OpenRouter + Main Bot Research) and preserves manual scores', async () => {
    expect(normalizeModelMatchTokens('Anthropic: Claude Opus 4.6')).toEqual([
      '4.6',
      'claude',
      'opus',
    ]);
    expect(
      modelMatchesLeaderboardEntry(
        { id: 'anthropic/claude-opus-4.6', name: 'Claude Opus 4.6', cliModelId: 'claude-opus-4-6' },
        { model_display: 'Claude 4.6 Opus' },
      ),
    ).toBe(true);
    // Zero cross-version mismatches: 4.5 MUST NOT match 4.6 or 5.5
    expect(
      modelMatchesLeaderboardEntry(
        { id: 'anthropic/claude-opus-5.5', name: 'Claude Opus 5.5', cliModelId: 'claude-opus-5-5' },
        { model_display: 'Claude 4.5 Opus' },
      ),
    ).toBe(false);
    expect(
      modelMatchesLeaderboardEntry(
        { id: 'anthropic/claude-opus-4.6', name: 'Claude Opus 4.6', cliModelId: 'claude-opus-4-6' },
        { model_display: 'Claude 4.5 Opus' },
      ),
    ).toBe(false);

    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url === SWEBENCH_LEADERBOARDS_URL) {
        return new Response(JSON.stringify(mockSweBenchPayload), { status: 200 });
      }
      if (url === LIVEBENCH_LATEST_CSV_URL) {
        return new Response(mockLiveBenchV2Csv, { status: 200 });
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
        cliModelId: 'claude-opus-5-5',
      },
      {
        id: 'anthropic/claude-opus-4.6',
        vendor: 'anthropic',
        name: 'Claude Opus 4.6',
        note: '200K 上下文',
        cliModelId: 'claude-opus-4-6',
      },
    ];

    const lbExtracted = extractLiveBenchScores(mockLiveBenchV2Csv, models);
    expect(lbExtracted.coding['anthropic/claude-opus-5.5']).toBe(91.2);
    expect(lbExtracted.reasoning['anthropic/claude-opus-5.5']).toBe(88);
    // Single-cohort purity: Claude Opus 4.6 is NOT in 2026-12-16 CSV -> strictly absent
    expect('anthropic/claude-opus-4.6' in lbExtracted.coding).toBe(false);

    const manualBench: ModelBenchmark = {
      id: 'manual-custom',
      name: '团队内部代码评审基准',
      what: '手动录入的内测成绩',
      src: '手动录入',
      unit: '%',
      scores: { 'anthropic/claude-opus-5.5': 94.5 },
      verified: true,
    };

    // Main Bot researcher returns one valid https:// score + two invalid entries that MUST be rejected!
    const mainBotResearcher = async () =>
      JSON.stringify({
        scores: [
          {
            modelId: 'anthropic/claude-opus-5.5',
            domain: 'vision',
            score: 86.4,
            sourceName: 'MMMU Official',
            sourceUrl: 'https://mmmu-benchmark.github.io/',
          },
          {
            modelId: 'anthropic/claude-opus-5.5',
            domain: 'reason',
            score: 99.9,
            sourceName: 'Unverified HTTP',
            sourceUrl: 'http://insecure.example.com/', // rejected: not https://
          },
          {
            modelId: 'anthropic/claude-opus-5.5',
            domain: 'agent',
            score: 150, // rejected: out of 0..100
            sourceName: 'Invalid Score',
            sourceUrl: 'https://os-world.github.io/',
          },
        ],
      });

    const parsedResearch = parseMainBotResearchResponse(
      await mainBotResearcher(),
      new Set(models.map((m) => m.id)),
    );
    expect(parsedResearch).toHaveLength(1);
    expect(parsedResearch[0].domain).toBe('vision');

    const res = await fetchLiveBenchmarks(models, {
      fetchImpl: mockFetch,
      existingBenchmarks: { 'manual-custom': manualBench },
      sources: { lmarena: false },
      mainBotResearcher,
    });

    // Strict single-cohort guarantee: NEVER fetches legacy 2025 v1 LiveBench endpoints
    expect(requestedUrls.some((u) => u.includes('table_2025_11_25'))).toBe(false);

    expect(res.errors).toEqual([]);
    expect(res.sourcesSucceeded).toEqual([
      'SWE-bench Official',
      'LiveBench Official (2026-12-16)',
      'OpenRouter Pricing API',
      '主 Bot 官网与公开榜抓取',
    ]);
    // SWE-bench Verified cohort & matched scores
    expect(res.benchmarks.swe.cohort).toBe('SWE-bench Verified');
    expect(res.benchmarks.swe.scores['anthropic/claude-opus-4.6']).toBe(80.8);
    expect('anthropic/claude-opus-5.5' in res.benchmarks.swe.scores).toBe(false);
    // LiveBench 2026-12-16 single cohort: matches Claude Opus 5.5, leaves Claude Opus 4.6 blank
    expect(res.benchmarks.lcb.cohort).toBe(LIVEBENCH_COHORT_LABEL);
    expect(res.benchmarks.lcb.src).toBe('LiveBench Official (2026-12-16)');
    expect(res.benchmarks.lcb.scores['anthropic/claude-opus-5.5']).toBe(91.2);
    expect('anthropic/claude-opus-4.6' in res.benchmarks.lcb.scores).toBe(false);
    expect(res.benchmarks['livebench-reasoning'].cohort).toBe(LIVEBENCH_COHORT_LABEL);
    expect(res.benchmarks['livebench-reasoning'].scores['anthropic/claude-opus-5.5']).toBe(88);
    expect(res.benchmarks['livebench-data'].scores['anthropic/claude-opus-5.5']).toBe(85.4);
    // Main Bot research accepted ONLY the https:// verified vision score
    expect(res.benchmarks['mainbot-vision'].scores['anthropic/claude-opus-5.5']).toBe(86.4);
    expect(res.benchmarks['mainbot-reason']).toBeUndefined();
    expect(res.benchmarks['mainbot-agent']).toBeUndefined();
    // User-entered `手动录入` score preserved!
    expect(res.benchmarks['manual-custom'].scores['anthropic/claude-opus-5.5']).toBe(94.5);
    // OpenRouter live pricing refreshed
    expect(res.modelPrices['anthropic/claude-opus-5.5']?.inputPerM).toBe(4);
  });

  it('reads LMArena boards and keeps earlier findings when a source fails or is refreshed', async () => {
    const parquet = fs.readFileSync(new URL('./fixtures/arena-document.parquet', import.meta.url));
    const models: ModelDefinition[] = [
      { id: 'anthropic/claude-opus-5', vendor: 'anthropic', name: 'Claude Opus 5', note: '' },
      { id: 'x/unlisted', vendor: 'x', name: 'Unlisted 9', note: '' },
    ];
    const hosts: string[] = [];
    const fetchImpl = (async (input: string | URL) => {
      const url = String(input);
      if (url.includes('/document/')) {
        hosts.push(new URL(url).host);
        // The first host is unreachable, the mirror answers
        if (url.startsWith('https://huggingface.co')) throw new Error('ENOTFOUND');
        return new Response(parquet);
      }
      return new Response('nope', { status: 503 });
    }) as typeof fetch;
    const bench = (id: string, src: string): ModelBenchmark => ({
      id,
      name: id,
      what: '',
      src,
      unit: '%',
      scores: { 'anthropic/claude-opus-5': 70 },
    });

    const res = await fetchLiveBenchmarks(models, {
      fetchImpl,
      existingBenchmarks: {
        lcb: bench('lcb', 'LiveBench Official (2026-12-16)'),
        'mainbot-vision': bench('mainbot-vision', 'MMMU Official'),
      },
    });

    expect(hosts).toEqual(['huggingface.co', 'hf-mirror.com']);
    const doc = res.benchmarks['arena-document'];
    expect(doc.unit).toBe('Elo');
    expect(doc.cohort).toMatch(/^LMArena 20\d\d-/);
    expect(doc.scores['anthropic/claude-opus-5']).toBeGreaterThan(1400);
    expect('x/unlisted' in doc.scores).toBe(false);
    // LiveBench failed this time and the Main Bot's findings came from another run: both stay
    expect(res.benchmarks.lcb.scores['anthropic/claude-opus-5']).toBe(70);
    expect(res.benchmarks['mainbot-vision'].scores['anthropic/claude-opus-5']).toBe(70);
    expect(res.errors.some((e) => e.includes('LMArena'))).toBe(true);
  });

  it('does not treat a model without a price as free when balancing cost', () => {
    const price = (modelId: string, perM: number): ModelPrice => ({
      modelId,
      inputPerM: perM,
      cacheReadPerM: 0,
      outputPerM: perM,
    });
    const result = rankModelsForRule({
      rule: {
        id: 'backend',
        name: '后端',
        typicalTokensK: [100, 10],
        weights: { lcb: 100 },
        strategy: 'balanced',
        tolerancePct: 10,
        manualModel: 'auto',
      } as RoutingRule,
      models: ['a', 'b', 'c'].map((id) => ({ id, name: id, vendor: 'x' }) as ModelDefinition),
      benchmarks: {
        lcb: { id: 'lcb', name: 'lcb', what: '', src: '', unit: '%', scores: { a: 100, b: 98, c: 97 } },
      },
      prices: { a: price('a', 10), b: price('b', 2) },
    });
    expect(result.selectedModelId).toBe('b');
  });

  it('finds LiveBench releases in the site script', () => {
    expect(
      parseLiveBenchReleases('a=1,Yt=["20261014","20261216","20270108"],x=["en"],y=["2026"]'),
    ).toEqual(['20261014', '20261216', '20270108']);
    expect(parseLiveBenchReleases('nothing here')).toEqual([]);
  });

  it('buildMainBotBenchmarkPrompt focuses on missing models capped at 6 and mergeMainBotScoresIntoBenchmarks preserves manual scores', () => {
    const manyModels: ModelDefinition[] = Array.from({ length: 10 }, (_, i) => ({
      id: `anthropic/claude-model-${i + 1}`,
      vendor: 'anthropic',
      name: `Claude Model ${i + 1}`,
      note: '',
    }));

    // Model 1 & 2 already have both lcb and livebench-reasoning -> prompt must prioritize models 3..8 (capped at 6!)
    const existing: Record<string, ModelBenchmark> = {
      lcb: {
        id: 'lcb',
        name: 'LiveBench Coding',
        what: '',
        src: 'LiveBench Official (2026-12-16)',
        cohort: 'LiveBench 2026-12-16',
        unit: '%',
        scores: {
          'anthropic/claude-model-1': 80,
          'anthropic/claude-model-2': 78,
        },
        verified: true,
      },
      'livebench-reasoning': {
        id: 'livebench-reasoning',
        name: 'LiveBench Reasoning',
        what: '',
        src: 'LiveBench Official (2026-12-16)',
        cohort: 'LiveBench 2026-12-16',
        unit: '%',
        scores: {
          'anthropic/claude-model-1': 90,
          'anthropic/claude-model-2': 88,
        },
        verified: true,
      },
      'manual-custom': {
        id: 'manual-custom',
        name: '手工录入基准',
        what: '',
        src: '手动录入',
        unit: '%',
        scores: { 'anthropic/claude-model-1': 95 },
        verified: true,
      },
    };

    const built = buildMainBotBenchmarkPrompt(manyModels, existing, 6);
    expect(built.targetModels).toHaveLength(6);
    expect(built.targetModels.map((m) => m.id)).toEqual([
      'anthropic/claude-model-3',
      'anthropic/claude-model-4',
      'anthropic/claude-model-5',
      'anthropic/claude-model-6',
      'anthropic/claude-model-7',
      'anthropic/claude-model-8',
    ]);
    expect(built.prompt).toContain('anthropic/claude-model-3');
    expect(built.prompt).not.toContain('anthropic/claude-model-1 ');

    // When all models already have LiveBench scores, falls back to secondary domains (capped at 6)
    const twoModels = manyModels.slice(0, 2);
    const secondary = buildMainBotBenchmarkPrompt(twoModels, existing, 6);
    expect(secondary.targetModels.map((m) => m.id)).toEqual([
      'anthropic/claude-model-1',
      'anthropic/claude-model-2',
    ]);
    expect(secondary.prompt).toContain('次级领域');

    // Pure merge helper preserves existing & manual entries and sets cohort/verified/sourceUrl
    const merged = mergeMainBotScoresIntoBenchmarks(
      existing,
      [
        {
          modelId: 'anthropic/claude-model-3',
          domain: 'vision',
          score: 84.5,
          sourceName: 'MMMU Official',
          sourceUrl: 'https://mmmu-benchmark.github.io/',
        },
        {
          modelId: 'anthropic/claude-model-4',
          domain: 'vision',
          score: 81.2,
          sourceName: 'MMMU Official',
          sourceUrl: 'https://mmmu-benchmark.github.io/',
        },
      ],
      '2026-12-21T12:00:00.000Z',
    );
    expect(merged.addedCount).toBe(2);
    expect(merged.benchmarks['manual-custom'].scores['anthropic/claude-model-1']).toBe(95);
    expect(merged.benchmarks['mainbot-vision']).toMatchObject({
      cohort: 'MMMU Official',
      verified: true,
      sourceUrl: 'https://mmmu-benchmark.github.io/',
      scores: {
        'anthropic/claude-model-3': 84.5,
        'anthropic/claude-model-4': 81.2,
      },
    });
    // Input existingBenchmarks was not mutated
    expect(existing['mainbot-vision']).toBeUndefined();
  });
});

describe('@dynamic/model-gateway — CLI Drivers, Effort Flags, Thinking Hygiene & Registry', () => {
  const sampleReq: CliTurnRequest = {
    sessionId: 'S-test-1',
    provider: 'claude',
    model: 'anthropic/claude-opus-5.5',
    effort: 'high',
    prompt: '检查登录页代码并给出修改建议',
    cwd: process.cwd(),
    sandbox: 'workspace-write',
  };

  it('wires effort flags across Claude, Codex, and Antigravity and prevents empty thinking chunks', () => {
    // Model alias mapping
    expect(mapModelAliasToCliModel('claude', 'anthropic/claude-opus-5.5')).toBe('claude-opus-5-5');
    expect(mapModelAliasToCliModel('claude', 'anthropic/claude-haiku-5.5')).toBe('claude-haiku-5-5');
    expect(mapModelAliasToCliModel('claude', 'anthropic/claude-sonnet-4.6')).toBe(
      'claude-sonnet-4-6',
    );
    expect(mapModelAliasToCliModel('claude', 'anthropic/claude-3.7-sonnet:thinking')).toBe(
      'claude-3-7-sonnet',
    );
    expect(mapModelAliasToCliModel('codex', 'openai/gpt-5.2-codex:free')).toBe('gpt-5.2-codex');
    expect(mapModelAliasToCliModel('antigravity', 'google/gemini-2.5-pro:thinking')).toBe(
      'gemini-2.5-pro',
    );

    // Claude effort flag, --include-partial-messages & non-interactive WebSearch/WebFetch/Bash allowlist
    const claudeArgs = buildClaudeCliArgs(sampleReq);
    expect(claudeArgs).toContain('--output-format');
    expect(claudeArgs).toContain('stream-json');
    expect(claudeArgs).toContain('--verbose');
    expect(claudeArgs).toContain('--include-partial-messages');
    expect(claudeArgs).toContain('claude-opus-5-5');
    expect(claudeArgs).toContain('--effort');
    expect(claudeArgs).toContain('high');
    expect(claudeArgs).toContain('--allowedTools');
    expect(claudeArgs).toContain('WebSearch,WebFetch,Read,Glob,Grep,Edit,Write,NotebookEdit,Bash,PowerShell');

    const claudePersistentArgs = buildClaudePersistentArgs(sampleReq);
    expect(claudePersistentArgs).toContain('--input-format');
    expect(claudePersistentArgs).toContain('stream-json');

    const claudeReadOnlyArgs = buildClaudeCliArgs({ ...sampleReq, sandbox: 'read-only' });
    expect(claudeReadOnlyArgs).toContain('--allowedTools');
    expect(claudeReadOnlyArgs).toContain('WebSearch,WebFetch,Read,Glob,Grep');

    const claudeNoEffort = buildClaudeCliArgs({ ...sampleReq, effort: 'none' });
    expect(claudeNoEffort).not.toContain('--effort');

    // Claude partial-message delta deduplication
    const normalizer = createClaudeStreamNormalizer();
    const d1 = normalizer.process({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Step 1' } },
    });
    const d2 = normalizer.process({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello ' } },
    });
    const d3 = normalizer.process({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'world!' } },
    });
    const summary = normalizer.process({
      type: 'assistant',
      message: {
        content: [
          { type: 'thinking', thinking: 'Step 1' }, // duplicated -> must be suppressed
          { type: 'text', text: 'Hello world!' }, // duplicated -> must be suppressed
          { type: 'tool_use', id: 'tu-2', name: 'Read', input: { file_path: 'README.md' } }, // kept!
        ],
      },
    });
    expect(d1.chunks).toEqual([{ kind: 'thinking', text: 'Step 1' }]);
    expect(d2.chunks).toEqual([{ kind: 'text', text: 'Hello ', delta: true }]);
    expect(d3.chunks).toEqual([{ kind: 'text', text: 'world!', delta: true }]);
    expect(summary.chunks).toEqual([
      { kind: 'tool_start', callId: 'tu-2', verb: 'Read', arg: 'README.md' },
    ]);

    // Codex effort flag ('max' -> 'xhigh') & app-server turn params
    const codexMax = buildCodexCliArgs({
      ...sampleReq,
      provider: 'codex',
      model: 'openai/gpt-5.2-codex',
      effort: 'max',
    });
    expect(codexMax.args.slice(0, 3)).toEqual(['exec', '--json', '--cd']);
    expect(codexMax.args).toContain('-c');
    expect(codexMax.args).toContain('model_reasoning_effort=xhigh');

    const codexAppParams = buildCodexAppServerTurnParams(
      { ...sampleReq, provider: 'codex', model: 'openai/gpt-5.2-codex', effort: 'max' },
      'thr-1',
    );
    expect(codexAppParams).toMatchObject({
      threadId: 'thr-1',
      model: 'gpt-5.2-codex',
      effort: 'xhigh',
    });

    const codexNone = buildCodexCliArgs({
      ...sampleReq,
      provider: 'codex',
      model: 'openai/gpt-5.2-codex',
      effort: 'none',
    });
    expect(codexNone.args).not.toContain('-c');

    // Antigravity ACP args & pure helpers (passes --disable-telemetry, never passes invalid Claude flags)
    expect(buildAntigravityAcpArgs('workspace-write')).toEqual([
      'acp',
      '--stdio',
      '--disable-telemetry',
    ]);
    expect(buildAntigravityAcpArgs('danger-full-access')).toEqual([
      'acp',
      '--stdio',
      '--disable-telemetry',
    ]);
    expect(buildAntigravityAcpArgs('read-only')).toEqual([
      'acp',
      '--stdio',
      '--disable-telemetry',
    ]);

    const acpSessionMeta = extractModelsFromAcpSessionNew({
      models: {
        currentModelId: 'gemini-4-neon',
        availableModels: [
          { modelId: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          { modelId: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
        ],
      },
      configOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: 'gemini-4-neon',
          options: [
            { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
            { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
          ],
        },
        {
          id: 'thought_level',
          category: 'thought_level',
          currentValue: 'medium',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' },
            { value: 'extra', name: 'Extra High' },
          ],
        },
      ],
    });
    expect(acpSessionMeta.models.map((m) => m.id)).toEqual(['gemini-4-neon', 'gemini-4-carbon']);
    expect(matchAcpModelId('neon', acpSessionMeta)).toBe('gemini-4-neon');
    expect(matchAcpModelId('Gemini 4 Carbon', acpSessionMeta)).toBe('gemini-4-carbon');
    expect(matchAcpEffortValue('xhigh', acpSessionMeta.effortConfigOption)).toBe('extra');

    expect(
      selectAcpPermissionOption(
        {
          toolCall: { title: 'Edit file', kind: 'edit' },
          options: [
            { optionId: 'allow-1', kind: 'allow_once', name: 'Allow once' },
            { optionId: 'reject-1', kind: 'reject_once', name: 'Reject' },
          ],
        },
        'workspace-write',
      ),
    ).toBe('allow-1');
    expect(
      selectAcpPermissionOption(
        {
          toolCall: { title: 'Edit file', kind: 'edit' },
          options: [
            { optionId: 'allow-1', kind: 'allow_once', name: 'Allow once' },
            { optionId: 'reject-1', kind: 'reject_once', name: 'Reject' },
          ],
        },
        'read-only',
      ),
    ).toBe('reject-1');

    // Claude stream parser: skips empty thinking, marks redacted_thinking properly
    const parsedClaude = parseClaudeStreamEvent({
      type: 'assistant',
      session_id: 'cl-sess-1',
      message: {
        content: [
          { type: 'thinking', thinking: '   ' }, // MUST be skipped!
          { type: 'redacted_thinking', data: 'encrypted' }, // MUST emit redacted: true
          { type: 'thinking', thinking: 'Checking auth module' },
          { type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: 'src/auth.ts' } },
          { type: 'text', text: '发现 1 处可优化点。' },
        ],
      },
    });
    expect(parsedClaude.providerSessionId).toBe('cl-sess-1');
    expect(parsedClaude.chunks).toEqual([
      { kind: 'thinking', text: '', redacted: true },
      { kind: 'thinking', text: 'Checking auth module' },
      { kind: 'tool_start', callId: 'tu-1', verb: 'Read', arg: 'src/auth.ts' },
      { kind: 'text', text: '发现 1 处可优化点。', delta: false },
    ]);
    for (const chunk of parsedClaude.chunks) {
      expect(() => CliStreamChunkSchema.parse(chunk)).not.toThrow();
    }

    // Antigravity ACP session/update parser: skips empty thinking, handles v1 & v2 formats
    expect(
      parseAcpSessionUpdate({ update: { sessionUpdate: 'agent_thought_chunk', content: { text: '   ' } } }).chunks,
    ).toEqual([]);
    expect(parseAntigravityStreamEvent({ type: 'redacted_thinking' }).chunks).toEqual([
      { kind: 'thinking', text: '', redacted: true },
    ]);
    const parsedAgyMsg = parseAcpSessionUpdate({
      update: { type: 'agent_message_chunk', content: '分页实现已就绪' },
    });
    expect(parsedAgyMsg.chunks[0]).toMatchObject({
      kind: 'text',
      text: '分页实现已就绪',
      delta: true,
    });

    // Codex exec & app-server notification parsers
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

    const parsedCodexAppDelta = parseCodexAppServerNotification('item/agentMessage/delta', {
      delta: 'Codex live token',
    });
    expect(parsedCodexAppDelta.chunks).toEqual([
      { kind: 'text', text: 'Codex live token', delta: true },
    ]);

    // ACP update parser
    const parsedAcp = mapAcpSessionUpdate({
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'ACP chunk' },
      },
    });
    expect(parsedAcp.chunks[0]).toMatchObject({ kind: 'text', text: 'ACP chunk', delta: true });
  });

  it(
    'runs AntigravityCliDriver over real ACP JSON-RPC stdio (model+effort config, permission request, streaming, discovery & auth-error fail-fast)',
    async () => {
      const tmpScript = path.join(os.tmpdir(), `dynamic-mock-agy-acp-${Date.now()}.mjs`);
      fs.writeFileSync(
        tmpScript,
        `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
const state = { configSets: [], permissionHandled: false, cancelled: false };
let promptId = null;
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 2, authMethods: [{ id: 'oauth-personal' }] } }) + '\\n');
  } else if (msg.method === 'authenticate') {
    if (process.env.MOCK_AUTH_FAIL === '1') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'Login required' } }) + '\\n');
    } else {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }) + '\\n');
    }
  } else if (msg.method === 'session/new') {
    if (process.env.MOCK_AUTH_FAIL === '1') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'Authentication required' } }) + '\\n');
      return;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: 'agy-sess-99',
        models: {
          currentModelId: 'gemini-4-carbon',
          availableModels: [
            { modelId: 'gemini-4-neon', name: 'Gemini 4 Neon' },
            { modelId: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
          ],
        },
        configOptions: [
          {
            id: 'model',
            category: 'model',
            currentValue: 'gemini-4-carbon',
            options: [
              { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
              { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
            ],
          },
          {
            id: 'thought_level',
            category: 'thought_level',
            currentValue: 'medium',
            options: [
              { value: 'low', name: 'Low' },
              { value: 'medium', name: 'Medium' },
              { value: 'extra', name: 'Extra High' },
            ],
          },
        ],
      },
    }) + '\\n');
  } else if (msg.method === 'session/set_config_option') {
    state.configSets.push(msg.params);
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }) + '\\n');
  } else if (msg.method === 'session/prompt') {
    promptId = msg.id;
    // Emit thinking + tool_call + bidirectional permission request!
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Inspecting project' } } } }) + '\\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: 'ReadFile', rawInput: { path: 'src/index.ts' } } } }) + '\\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 'srv-perm-1',
      method: 'session/request_permission',
      params: {
        toolCall: { title: 'ReadFile', kind: 'read' },
        options: [{ optionId: 'allow_once_1', kind: 'allow_once', name: 'Allow once' }],
      },
    }) + '\\n');
  } else if (msg.id === 'srv-perm-1' && msg.result) {
    state.permissionHandled = msg.result.outcome?.optionId === 'allow_once_1';
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed', rawOutput: 'OK' } } }) + '\\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done via ACP (' + state.configSets.map(c => c.configId + '=' + c.value).join(',') + ',perm=' + state.permissionHandled + ')' } } } }) + '\\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: promptId,
      result: {
        stopReason: 'end_turn',
        _meta: { antigravity: { turnUsage: { inputTokens: 250, cachedTokens: 100, outputTokens: 32 } } },
      },
    }) + '\\n');
  }
});
`,
        'utf8',
      );

      try {
        // 1. Discover real models from mock ACP server
        const discovered = await discoverAntigravityAcpModels({
          binaryName: process.execPath,
          args: [tmpScript],
          timeoutMs: 5000,
        });
        expect(discovered.authenticated).toBe(true);
        expect(discovered.models.map((m) => m.id)).toEqual(['gemini-4-neon', 'gemini-4-carbon']);

        // 2. Full streaming turn with model + effort config + bidirectional permission approval
        const driver = new AntigravityCliDriver({
          binaryName: process.execPath,
          args: [tmpScript],
        });
        const chunks: CliStreamChunk[] = [];
        const res = await driver.runTurn(
          {
            ...sampleReq,
            provider: 'antigravity',
            model: 'google/gemini-4-neon',
            effort: 'xhigh',
          },
          (c) => chunks.push(c),
        );
        expect(res.ok).toBe(true);
        expect(res.providerSessionId).toBe('agy-sess-99');
        expect(res.text).toBe('Done via ACP (model=gemini-4-neon,thought_level=extra,perm=true)');
        // extractAcpPromptUsage sums input + cache (250 + 100 = 350)
        expect(res.usage?.input).toBe(350);
        expect(res.usage?.cache).toBe(100);
        expect(res.usage?.output).toBe(32);
        expect(chunks.map((c) => (c.kind === 'status' ? c.phase : c.kind))).toEqual([
          'connecting',
          'waiting_model',
          'thinking',
          'tool_start',
          'tool_end',
          'text',
          'usage',
          'done',
        ]);

        // 3. Auth failure (-32000) fails fast with clear login message
        const authFailRes = await driver.runTurn(
          {
            ...sampleReq,
            provider: 'antigravity',
            model: 'google/gemini-4-neon',
            env: { MOCK_AUTH_FAIL: '1' },
          },
          () => {},
        );
        expect(authFailRes.ok).toBe(false);
        expect(authFailRes.error).toContain('agy login');
      } finally {
        fs.rmSync(tmpScript, { force: true });
      }
    },
    15_000,
  );

  it(
    'runs CodexCliDriver via codex app-server JSON-RPC 2.0 and falls back cleanly to codex exec --json',
    async () => {
      const appServerScript = path.join(os.tmpdir(), `dynamic-mock-codex-app-${Date.now()}.mjs`);
      const execFallbackScript = path.join(os.tmpdir(), `dynamic-mock-codex-exec-${Date.now()}.mjs`);

      fs.writeFileSync(
        appServerScript,
        `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: 'codex-app-server' } } }) + '\\n');
  } else if (msg.method === 'thread/start') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { threadId: 'codex-thr-7' } }) + '\\n');
  } else if (msg.method === 'turn/start') {
    const eff = msg.params?.effort || 'none';
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { turnId: 'turn-1' } }) + '\\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'item/reasoning/textDelta', params: { delta: 'Analyzing repo' } }) + '\\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { delta: 'Hello from codex app-server (' + eff + ')' } }) + '\\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'item/completed', params: { item: { id: 'm1', type: 'agentMessage', text: 'Hello from codex app-server (' + eff + ')' } } }) + '\\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed', usage: { inputTokens: 310, cachedInputTokens: 120, outputTokens: 24 } } } }) + '\\n');
  }
});
`,
        'utf8',
      );

      fs.writeFileSync(
        execFallbackScript,
        `
const args = process.argv.slice(2);
if (args[0] === 'app-server') {
  process.stderr.write('unknown subcommand app-server\\n');
  process.exit(2);
}
process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: 'exec-thr-5' }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'item.completed', item: { id: 'a1', type: 'agent_message', text: 'Fallback exec reply' } }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 90, cached_input_tokens: 20, output_tokens: 12 } }) + '\\n');
`,
        'utf8',
      );

      try {
        // 1. Primary codex app-server JSON-RPC flow
        const appDriver = new CodexCliDriver({
          binaryName: process.execPath,
          appServerArgs: [appServerScript],
        });
        const appChunks: CliStreamChunk[] = [];
        const appRes = await appDriver.runTurn(
          { ...sampleReq, provider: 'codex', model: 'openai/gpt-5.2-codex', effort: 'max' },
          (c) => appChunks.push(c),
        );
        expect(appRes.ok).toBe(true);
        expect(appRes.providerSessionId).toBe('codex-thr-7');
        expect(appRes.text).toBe('Hello from codex app-server (xhigh)');
        expect(appRes.usage?.input).toBe(310);
        // Ensure completed agentMessage did NOT duplicate already-streamed delta!
        expect(appChunks.filter((c) => c.kind === 'text')).toHaveLength(1);
        expect(appChunks.map((c) => c.kind)).toEqual(['thinking', 'text', 'usage', 'done']);

        // 2. Fallback to `codex exec --json` when `app-server` exits immediately
        const fallbackDriver = new CodexCliDriver({
          binaryName: process.execPath,
          appServerArgs: [execFallbackScript, 'app-server'],
          execArgsPrefix: [execFallbackScript],
        });
        const fbChunks: CliStreamChunk[] = [];
        const fbRes = await fallbackDriver.runTurn(
          { ...sampleReq, provider: 'codex', model: 'openai/gpt-5.2-codex', effort: 'high' },
          (c) => fbChunks.push(c),
        );
        expect(fbRes.ok).toBe(true);
        expect(fbRes.providerSessionId).toBe('exec-thr-5');
        expect(fbRes.text).toBe('Fallback exec reply');
        expect(fbRes.usage?.input).toBe(90);
      } finally {
        fs.rmSync(appServerScript, { force: true });
        fs.rmSync(execFallbackScript, { force: true });
      }
    },
    15_000,
  );

  it(
    'completes a real ACP JSON-RPC 2.0 handshake and streaming turn over stdio',
    async () => {
      const tmpScript = path.join(os.tmpdir(), `dynamic-mock-acp-${Date.now()}.mjs`);
      fs.writeFileSync(
        tmpScript,
        `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 2, authMethods: [{ id: 'oauth-personal' }] } }) + '\\n');
  } else if (msg.method === 'authenticate') {
    if (process.env.MOCK_AUTH_FAIL === '1') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'Login required' } }) + '\\n');
    } else {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }) + '\\n');
    }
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
    },
    15_000,
  );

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

  it('rejects missing CLI with actionable error when sandboxMode is disabled and resolves providers cleanly', async () => {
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
    expect(resolveProviderForModel('google/gemini-2.5-pro')).toBe('antigravity');
    expect(resolveProviderForModel('antigravity/claude-opus-5.5')).toBe('antigravity');
    expect(
      resolveProviderForModel('anthropic/claude-opus-5.5', [
        {
          id: 'anthropic/claude-opus-5.5',
          vendor: 'antigravity',
          name: 'Claude Opus 5.5',
          note: '',
        },
      ]),
    ).toBe('antigravity');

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

  it(
    'resets inactivity timeout when stdout/stderr emits data and enforces short wall timeout when silent',
    async () => {
      // 1. Active child emitting output every 120ms for ~480ms stays alive past 300ms idle timeout
      const activeHandle = spawnCliProcess(
        process.execPath,
        [
          '-e',
          'let n=0; const t=setInterval(()=>{ process.stdout.write("tick\\n"); if(++n>=4){ clearInterval(t); process.exit(0); } }, 120);',
        ],
        {
          cwd: process.cwd(),
          timeoutMs: 300,
          idleTimeoutMode: true,
          maxWallMs: 5000,
        },
      );
      const activeExit = await new Promise<number | null>((resolve) => {
        activeHandle.child.on('close', (code) => {
          activeHandle.dispose();
          resolve(code);
        });
      });
      expect(activeExit).toBe(0);
      expect(activeHandle.wasTimedOut()).toBe(false);

      // 2. Silent child with short wall-clock timeout (< 30_000ms) times out cleanly
      const silentHandle = spawnCliProcess(
        process.execPath,
        ['-e', 'setTimeout(() => {}, 10000);'],
        {
          cwd: process.cwd(),
          timeoutMs: 250,
        },
      );
      await new Promise<void>((resolve) => {
        silentHandle.child.on('close', () => {
          silentHandle.dispose();
          resolve();
        });
      });
      expect(silentHandle.wasTimedOut()).toBe(true);
    },
    15_000,
  );

  it(
    'caches detectCli results with 5-min TTL and clears cleanly via invalidateCliCache',
    async () => {
      const cliName = '__dynamic_ttl_cache_probe_xyz__';
      invalidateCliCache(cliName);
      const first = await detectCli(cliName, { timeoutMs: 1000 });
      expect(first.installed).toBe(false);

      const t0 = Date.now();
      const second = await detectCli(cliName, { timeoutMs: 1000 });
      const cachedElapsed = Date.now() - t0;
      expect(second).toEqual(first);
      expect(second).not.toBe(first); // defensive copy
      expect(cachedElapsed).toBeLessThan(20);

      invalidateCliCache(cliName);
      const third = await detectCli(cliName, { timeoutMs: 1000, forceRefresh: true });
      expect(third.installed).toBe(false);
    },
    15_000,
  );

  it('normalizes tool activities cleanly (PascalCase fields, ACP merge, no escaped JSON, exitCode!=0, subagent filter, update_steps)', () => {
    // 1. Antigravity PascalCase fields & unescaped single-line args
    expect(
      normalizeToolActivity({
        rawName: 'run_command',
        input: { CommandLine: 'git status --short\n&& echo \\"ok\\"' },
      }),
    ).toEqual({ verb: 'Run', arg: 'git status --short && echo "ok"' });

    expect(
      normalizeToolActivity({
        rawName: 'view_file',
        input: { TargetFile: 'D:\\Dynamic\\packages\\model-gateway\\src\\index.ts' },
      }),
    ).toEqual({ verb: 'Read', arg: 'D:\\Dynamic\\packages\\model-gateway\\src\\index.ts' });

    expect(
      normalizeToolActivity({
        rawName: 'web_search',
        title: 'Searching\nmulti-line\nquery title',
        input: { Query: 'LiveBench 2026 scores' },
      }),
    ).toEqual({ verb: 'Search', arg: 'LiveBench 2026 scores' });

    // Never falls back to raw JSON.stringify(obj)
    const unknownObj = normalizeToolActivity({
      rawName: 'custom_op',
      input: { nested: { a: 1, b: true } },
    });
    expect(unknownObj.verb).toBe('Tool');
    expect(unknownObj.arg).toBe('');

    // 2. ACP tool tracker: merges tool_call + tool_call_update, ignores empty {} overwrite, checks exitCode
    const tracker = createAcpToolStateTracker();
    const startChunks = tracker.handleToolCall({
      toolCallId: 'cmd-9',
      tool_name: 'run_command',
      rawInput: { CommandLine: 'pnpm test' },
    });
    expect(startChunks).toEqual([
      { kind: 'tool_start', callId: 'cmd-9', verb: 'Run', arg: 'pnpm test' },
    ]);

    // Empty {} rawInput in update must NOT erase earlier CommandLine, and exitCode !== 0 -> ok: false!
    const endChunks = tracker.handleToolCallUpdate({
      toolCallId: 'cmd-9',
      rawInput: {},
      status: 'completed',
      rawOutput: { exitCode: 1, stderr: 'Assertion failed' },
    });
    expect(endChunks).toEqual([
      {
        kind: 'tool_end',
        callId: 'cmd-9',
        meta: 'exit 1',
        out: 'Assertion failed',
        ok: false,
      },
    ]);

    // 3. Forwarded child subagent tool calls (`<uuid>:<id>`) are strictly ignored
    const subId = '123e4567-e89b-12d3-a456-426614174000:tool-1';
    expect(isForwardedSubagentToolCall(subId)).toBe(true);
    expect(tracker.handleToolCall({ toolCallId: subId, tool_name: 'read_file' })).toEqual([]);

    // 4. Antigravity `update_steps` translates into `plan` chunks
    const planChunks = tracker.handleToolCall({
      toolCallId: 'steps-1',
      tool_name: 'update_steps',
      rawInput: {
        steps: [
          { step: 'Inspect files', status: 'completed' },
          { step: 'Apply fix', status: 'in_progress' },
        ],
      },
    });
    expect(planChunks).toEqual([
      {
        kind: 'plan',
        items: [
          { text: 'Inspect files', status: 'done' },
          { text: 'Apply fix', status: 'run' },
        ],
      },
    ]);
  });

  it('preserves single-space and newline tokens in thinking deltas after first non-whitespace token', () => {
    const filter = createThinkingDeltaFilter();
    expect(filter.accept('   ')).toBeUndefined(); // leading whitespace dropped
    expect(filter.accept('\n')).toBeUndefined(); // leading newline dropped
    expect(filter.accept('Hello')).toBe('Hello');
    expect(filter.accept(' ')).toBe(' ');
    expect(filter.accept('world')).toBe('world');
    expect(filter.accept('\n')).toBe('\n');
    expect(filter.accept('line2')).toBe('line2');

    // Verify through Claude stream normalizer
    const normalizer = createClaudeStreamNormalizer();
    const tokens = ['  ', 'Hello', ' ', 'world', '\n', 'next'];
    const emitted: string[] = [];
    for (const tok of tokens) {
      const p = normalizer.process({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: tok } },
      });
      for (const c of p.chunks) {
        if (c.kind === 'thinking') emitted.push(c.text);
      }
    }
    expect(emitted.join('')).toBe('Hello world\nnext');

    // Verify through Codex app-server parser
    const codexFilter = createThinkingDeltaFilter();
    const codexEmitted = [' ', 'Check', ' ', 'diff']
      .flatMap((d) =>
        parseCodexAppServerNotification('item/reasoning/textDelta', { delta: d }, codexFilter)
          .chunks,
      )
      .map((c) => (c.kind === 'thinking' ? c.text : ''));
    expect(codexEmitted.join('')).toBe('Check diff');

    // Verify Codex approval response shapes & thread params
    expect(buildCodexApprovalResponse('execCommandApproval', {}, 'workspace-write')).toEqual({
      reviewDecision: 'approved',
    });
    expect(buildCodexApprovalResponse('applyPatchApproval', {}, 'read-only')).toEqual({
      reviewDecision: 'denied',
    });
    expect(
      buildCodexApprovalResponse(
        'item/permissions/requestApproval',
        { permissions: { network: true } },
        'workspace-write',
      ),
    ).toEqual({ permissions: { network: true }, scope: 'turn' });
    expect(
      buildCodexApprovalResponse('item/commandExecution/requestApproval', {}, 'workspace-write'),
    ).toEqual({ decision: 'accept' });

    const resumedParams = buildCodexThreadParams(
      {
        ...sampleReq,
        provider: 'codex',
        model: 'openai/gpt-5.2-codex',
        effort: 'max',
        systemPrompt: 'Be concise.',
      },
      'thr-resume-1',
    );
    expect(resumedParams).toMatchObject({
      threadId: 'thr-resume-1',
      model: 'gpt-5.2-codex',
      reasoningEffort: 'xhigh',
      sandbox: 'workspace-write',
      developerInstructions: 'Be concise.',
    });
  });

  it(
    'reuses a warm persistent ACP process across 2 turns (0 second spawn) and sends session/cancel before kill on abort',
    async () => {
      const idSuffix = `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
      const mockScript = path.join(os.tmpdir(), `dynamic-warm-acp-${idSuffix}.mjs`);
      const logFile = path.join(os.tmpdir(), `dynamic-warm-acp-log-${idSuffix}.txt`);

      fs.writeFileSync(
        mockScript,
        `
import fs from 'node:fs';
import readline from 'node:readline';
const logPath = process.env.MOCK_LOG_FILE;
const append = (line) => fs.appendFileSync(logPath, line + '\\n', 'utf8');
append('SPAWN');
let turnCount = 0;
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    append('INITIALIZE');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 2, authMethods: [{ id: 'oauth-personal' }] } }) + '\\n');
  } else if (msg.method === 'authenticate') {
    append('AUTHENTICATE');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }) + '\\n');
  } else if (msg.method === 'session/new') {
    append('SESSION_NEW');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: 'warm-sess-1',
        models: { currentModelId: 'gemini-4-neon', availableModels: [{ modelId: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
      },
    }) + '\\n');
  } else if (msg.method === 'session/cancel') {
    append('SESSION_CANCEL');
  } else if (msg.method === 'session/prompt') {
    turnCount += 1;
    append('PROMPT_' + turnCount);
    const promptText = msg.params?.prompt?.[0]?.text || '';
    if (promptText.includes('HANG_FOR_ABORT')) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_thought_chunk', content: { text: 'Working...' } } } }) + '\\n');
      return;
    }
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'Reply #' + turnCount } } } }) + '\\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\\n');
  }
});
`,
        'utf8',
      );

      const driver = new AntigravityCliDriver({
        binaryName: process.execPath,
        args: [mockScript],
        enablePool: true,
        idleTtlMs: 60_000,
      });

      try {
        // Turn 1: spawns, initializes, creates session
        const r1 = await driver.runTurn(
          {
            ...sampleReq,
            sessionId: 'S-warm-reuse',
            provider: 'antigravity',
            model: 'gemini-4-neon',
            prompt: 'Turn 1',
            env: { MOCK_LOG_FILE: logFile },
          },
          () => {},
        );
        expect(r1.ok).toBe(true);
        expect(r1.text).toBe('Reply #1');

        // Turn 2 on SAME sessionId: reuses warm process (0 second spawn, 0 initialize, 0 session/new!)
        const r2 = await driver.runTurn(
          {
            ...sampleReq,
            sessionId: 'S-warm-reuse',
            provider: 'antigravity',
            model: 'gemini-4-neon',
            prompt: 'Turn 2',
            env: { MOCK_LOG_FILE: logFile },
          },
          () => {},
        );
        expect(r2.ok).toBe(true);
        expect(r2.text).toBe('Reply #2');

        const eventsAfterTwoTurns = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/);
        expect(eventsAfterTwoTurns.filter((e) => e === 'SPAWN')).toHaveLength(1);
        expect(eventsAfterTwoTurns.filter((e) => e === 'INITIALIZE')).toHaveLength(1);
        expect(eventsAfterTwoTurns.filter((e) => e === 'SESSION_NEW')).toHaveLength(1);
        expect(eventsAfterTwoTurns).toEqual([
          'SPAWN',
          'INITIALIZE',
          'SESSION_NEW',
          'PROMPT_1',
          'PROMPT_2',
        ]);

        // Turn 3: abort mid-turn -> MUST write `session/cancel` before killing/evicting!
        const controller = new AbortController();
        const r3 = await driver.runTurn(
          {
            ...sampleReq,
            sessionId: 'S-warm-reuse',
            provider: 'antigravity',
            model: 'gemini-4-neon',
            prompt: 'HANG_FOR_ABORT',
            env: { MOCK_LOG_FILE: logFile },
          },
          (chunk) => {
            if (chunk.kind === 'thinking') {
              controller.abort();
            }
          },
          controller.signal,
        );
        expect(r3.ok).toBe(false);
        expect(r3.error).toBe('任务已取消');

        const eventsAfterAbort = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/);
        expect(eventsAfterAbort).toContain('SESSION_CANCEL');

        // Pre-aborted signal MUST short-circuit BEFORE spawning any child process
        const alreadyAborted = new AbortController();
        alreadyAborted.abort();
        expect(() =>
          spawnCliProcess(process.execPath, ['-e', 'process.exit(0)'], {
            cwd: process.cwd(),
            signal: alreadyAborted.signal,
          }),
        ).toThrow(AbortBeforeSpawnError);

        // Registry updatePrices & dispose cleanly propagate
        const reg = new ModelGatewayRegistry({ sandboxMode: true });
        reg.updatePrices(SAMPLE_PRICES);
        expect(await reg.prewarmProvider('antigravity')).toBe(true);
        reg.dispose();
      } finally {
        driver.dispose();
        fs.rmSync(mockScript, { force: true });
        fs.rmSync(logFile, { force: true });
      }
    },
    15_000,
  );

  it(
    'multiplexes discovery + multiple sessions on ONE SharedAntigravityAcpServer (protocolVersion 1, NO eager authenticate, config_option_update, non-killing cancel) and never misclassifies timeout errors mentioning "authenticate" as AUTH_REQUIRED',
    async () => {
      // Regression guard for isAcpAuthError(): timeout or generic "authenticate" text MUST NOT be auth error
      expect(isAcpAuthError(new Error('agy acp authenticate 超时 (10000ms)'))).toBe(false);
      expect(isAcpAuthError(new Error('authenticate timed out after 10000ms'))).toBe(false);
      expect(isAcpAuthError(new Error('author field missing in response'))).toBe(false);
      expect(isAcpAuthError(new Error('Authentication required'))).toBe(true);
      expect(isAcpAuthError(new Error('JSON-RPC -32000: not signed in'))).toBe(true);
      expect(isAcpAuthError(new Error('User is unauthenticated'))).toBe(true);

      const idSuffix = `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
      const mockScript = path.join(os.tmpdir(), `dynamic-shared-agy-${idSuffix}.mjs`);
      const logFile = path.join(os.tmpdir(), `dynamic-shared-agy-log-${idSuffix}.txt`);

      fs.writeFileSync(
        mockScript,
        `
import fs from 'node:fs';
import readline from 'node:readline';
const logPath = process.argv[2];
const append = (line) => fs.appendFileSync(logPath, line + '\\n', 'utf8');
append('SPAWN');
let sessSeq = 0;
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    append('INIT_V' + msg.params?.protocolVersion);
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { protocolVersion: 1, authMethods: [{ id: 'oauth-personal' }] },
    }) + '\\n');
  } else if (msg.method === 'authenticate') {
    append('AUTH_' + msg.params?.methodId);
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }) + '\\n');
  } else if (msg.method === 'session/new') {
    sessSeq += 1;
    const sid = 'shared-sess-' + sessSeq;
    append('NEW_' + sid);
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: sid,
        models: {
          currentModelId: 'gemini-4-neon',
          availableModels: [{ modelId: 'gemini-4-neon', name: 'Gemini 4 Neon' }],
        },
        configOptions: [
          {
            id: 'thought_level',
            category: 'thought_level',
            currentValue: 'medium',
            options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }],
          },
        ],
      },
    }) + '\\n');
  } else if (msg.method === 'session/set_config_option') {
    append('SET_' + msg.params?.configId + '=' + msg.params?.value);
    if (msg.params?.value === 'low') {
      // Simulate non-fatal effort rejection to verify driver proceeds cleanly
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32602, message: 'Effort low unsupported on active model' },
      }) + '\\n');
      return;
    }
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }) + '\\n');
  } else if (msg.method === 'session/cancel') {
    append('CANCEL_' + msg.params?.sessionId);
  } else if (msg.method === 'session/prompt') {
    const sid = msg.params?.sessionId;
    const blocks = msg.params?.prompt || [];
    const textBlock = blocks.find((b) => b.type === 'text')?.text || '';
    const imgCount = blocks.filter((b) => b.type === 'image').length;
    if (textBlock.includes('TRIGGER_AUTH_TIMEOUT_MSG')) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32603, message: 'agy acp authenticate 超时 (10000ms)' },
      }) + '\\n');
      return;
    }
    if (textBlock.includes('WAIT_ABORT')) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: sid, update: { sessionUpdate: 'agent_thought_chunk', content: { text: 'Thinking' } } },
      }) + '\\n');
      return;
    }
    // Emit live config_option_update notification before replying!
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'config_option_update',
          configOptions: [
            {
              id: 'thought_level',
              category: 'thought_level',
              currentValue: 'high',
              options: [{ value: 'medium' }, { value: 'high' }, { value: 'max' }],
            },
          ],
        },
      },
    }) + '\\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: { sessionUpdate: 'agent_message_chunk', content: { text: sid + ':imgs=' + imgCount + ':' + textBlock } },
      },
    }) + '\\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\\n');
  }
});
`,
        'utf8',
      );

      disposeSharedAntigravityServers();
      const driver = new AntigravityCliDriver({
        binaryName: process.execPath,
        args: [mockScript, logFile],
        useSharedServer: true,
      });

      try {
        // 1. Discovery acquires & initializes the shared server and leaves it alive
        const discovered = await discoverAntigravityAcpModels({
          binaryName: process.execPath,
          args: [mockScript, logFile],
          useSharedServer: true,
        });
        expect(discovered.authenticated).toBe(true);
        expect(discovered.models.map((m) => m.id)).toEqual(['gemini-4-neon']);

        // 2. Session A runs on the EXACT SAME warm server (non-fatal effort 'low' rejection still succeeds!)
        const rA = await driver.runTurn(
          {
            ...sampleReq,
            sessionId: 'S-shared-A',
            provider: 'antigravity',
            model: 'gemini-4-neon',
            effort: 'low',
            prompt: 'Hello A',
          },
          () => {},
        );
        expect(rA.ok).toBe(true);
        expect(rA.text).toBe('shared-sess-2:imgs=0:Hello A');

        // 3. Session B aborts mid-turn -> sends session/cancel ONLY for Session B, keeps shared server ALIVE!
        const ac = new AbortController();
        const rB = await driver.runTurn(
          {
            ...sampleReq,
            sessionId: 'S-shared-B',
            provider: 'antigravity',
            model: 'gemini-4-neon',
            prompt: 'WAIT_ABORT',
          },
          (chunk) => {
            if (chunk.kind === 'thinking') ac.abort();
          },
          ac.signal,
        );
        expect(rB.ok).toBe(false);
        expect(rB.error).toBe('任务已取消');

        // 4. Session C runs right after abort on the SAME alive shared server (STILL only 1 SPAWN total!)
        const rC = await driver.runTurn(
          {
            ...sampleReq,
            sessionId: 'S-shared-C',
            provider: 'antigravity',
            model: 'gemini-4-neon',
            prompt: 'Hello C',
          },
          () => {},
        );
        expect(rC.ok).toBe(true);
        expect(rC.text).toBe('shared-sess-4:imgs=0:Hello C');

        // 5. Timeout error mentioning "authenticate" MUST NOT be misclassified as AUTH_REQUIRED / "Antigravity 尚未登录"
        const errChunks: CliStreamChunk[] = [];
        const rErr = await driver.runTurn(
          {
            ...sampleReq,
            sessionId: 'S-shared-D',
            provider: 'antigravity',
            model: 'gemini-4-neon',
            prompt: 'TRIGGER_AUTH_TIMEOUT_MSG',
          },
          (chunk) => errChunks.push(chunk),
        );
        expect(rErr.ok).toBe(false);
        expect(rErr.error).not.toContain('Antigravity 尚未登录');
        expect(rErr.error).toContain('agy acp authenticate 超时 (10000ms)');
        const errorChunk = errChunks.find((c) => c.kind === 'error');
        expect(errorChunk && errorChunk.kind === 'error' ? errorChunk.code : undefined).toBe(
          'ANTIGRAVITY_ACP_ERROR',
        );

        const events = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/);
        expect(events.filter((e) => e === 'SPAWN')).toHaveLength(1);
        expect(events.filter((e) => e === 'INIT_V1')).toHaveLength(1);
        expect(events.filter((e) => e.startsWith('AUTH_'))).toHaveLength(0);
        expect(events).toContain('CANCEL_shared-sess-3');
      } finally {
        driver.dispose();
        disposeSharedAntigravityServers();
        fs.rmSync(mockScript, { force: true });
        fs.rmSync(logFile, { force: true });
      }
    },
    15_000,
  );

  it('builds native multimodal image & file attachment payloads across Antigravity, Claude, and Codex', async () => {
    // 1x1 transparent PNG
    const pngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const tmpPng = path.join(os.tmpdir(), `dynamic-test-img-${Date.now()}.png`);
    const tmpTxt = path.join(os.tmpdir(), `dynamic-test-note-${Date.now()}.txt`);
    fs.writeFileSync(tmpPng, Buffer.from(pngBase64, 'base64'));
    fs.writeFileSync(tmpTxt, 'sample log content', 'utf8');

    try {
      const imgFromPath = {
        id: 'att-img-1',
        kind: 'image' as const,
        name: 'screenshot.png',
        mimeType: 'image/png',
        size: 68,
        url: '/api/attachments/att-img-1',
        path: tmpPng,
      };
      const imgInline = {
        id: 'att-img-2',
        kind: 'image' as const,
        name: 'inline.png',
        mimeType: 'image/png',
        size: 68,
        url: '/api/attachments/att-img-2',
        dataBase64: pngBase64,
      };
      const txtFile = {
        id: 'att-file-1',
        kind: 'file' as const,
        name: 'error.log',
        mimeType: 'text/plain',
        size: 18,
        url: '/api/attachments/att-file-1',
        path: tmpTxt,
      };

      // Shared attachment helpers
      const resolvedPath = await resolveAttachmentImageBase64(imgFromPath);
      expect(resolvedPath).toEqual({ data: pngBase64, mimeType: 'image/png' });
      const resolvedInline = await resolveAttachmentImageBase64(imgInline);
      expect(resolvedInline).toEqual({ data: pngBase64, mimeType: 'image/png' });
      expect(await resolveAttachmentImageBase64(txtFile)).toBeUndefined();
      expect(formatAttachmentFallbackNotes([imgFromPath, txtFile])).toContain(
        `[Attached file: "error.log" (${tmpTxt})]`,
      );

      // 1. Antigravity ACP multimodal ContentBlocks (empty prompt -> default Chinese fallback text)
      const agyBlocks = await buildAntigravityPromptBlocks('', [imgFromPath, txtFile]);
      expect(agyBlocks).toHaveLength(2);
      expect(agyBlocks[0]).toMatchObject({ type: 'text' });
      expect((agyBlocks[0] as { type: 'text'; text: string }).text).toContain('请查看附带的图片/文件。');
      expect((agyBlocks[0] as { type: 'text'; text: string }).text).toContain('error.log');
      expect(agyBlocks[1]).toEqual({
        type: 'image',
        data: pngBase64,
        mimeType: 'image/png',
      });

      // 2. Claude Code persistent stream-json multimodal message frame + one-shot `-p` fallback
      const claudeFrame = await buildClaudeUserMessageFrame('分析这张报错截图', [
        imgFromPath,
        txtFile,
      ]);
      expect(claudeFrame.type).toBe('user');
      expect(Array.isArray(claudeFrame.message.content)).toBe(true);
      expect(claudeFrame.message.content).toEqual([
        {
          type: 'image',
          source: { type: 'base64', media_type: 'image/png', data: pngBase64 },
        },
        {
          type: 'text',
          text: `分析这张报错截图\n\n[Attached file: "error.log" (${tmpTxt})]`,
        },
      ]);

      const claudeOneShot = buildClaudeCliArgs({
        ...sampleReq,
        prompt: '看图',
        attachments: [imgFromPath, txtFile],
      });
      const promptArg = claudeOneShot[claudeOneShot.indexOf('-p') + 1];
      expect(promptArg).toContain(`[Attached image: "screenshot.png" (${tmpPng})]`);
      expect(promptArg).toContain(`[Attached file: "error.log" (${tmpTxt})]`);

      // 3. Codex app-server multimodal turn/start + `codex exec -i <path>` fallback
      const codexAppParams = await buildCodexAppServerTurnParamsAsync(
        {
          ...sampleReq,
          provider: 'codex',
          model: 'openai/gpt-5.2-codex',
          prompt: '检查 UI 问题',
          attachments: [imgFromPath, imgInline, txtFile],
        },
        'thr-mm-1',
      );
      expect(codexAppParams.input).toEqual([
        { type: 'text', text: `检查 UI 问题\n\n[Attached file: "error.log" (${tmpTxt})]` },
        { type: 'localImage', path: tmpPng },
        { type: 'image', url: `data:image/png;base64,${pngBase64}` },
      ]);

      const codexExec = buildCodexCliArgs({
        ...sampleReq,
        provider: 'codex',
        model: 'openai/gpt-5.2-codex',
        prompt: '检查 UI 问题',
        attachments: [imgFromPath, txtFile],
      });
      const iIdx = codexExec.args.indexOf('-i');
      expect(iIdx).toBeGreaterThan(-1);
      expect(codexExec.args[iIdx + 1]).toBe(tmpPng);
    } finally {
      fs.rmSync(tmpPng, { force: true });
      fs.rmSync(tmpTxt, { force: true });
    }
  });

  it('deduplicates agy 1.6.1 models (prefers configOptions[model] exclusively, collapses effort suffixes, and omits noisy ACP fallback note)', async () => {
    // Exact agy 1.6.1 payload: BOTH legacy effort-suffixed models.availableModels AND clean configOptions[category="model"]
    const agy161Payload = {
      models: {
        currentModelId: 'gemini-neon-high',
        availableModels: [
          { modelId: 'gemini-neon-low', name: 'Gemini Neon (Low)' },
          { modelId: 'gemini-neon-medium', name: 'Gemini Neon (Medium)' },
          { modelId: 'gemini-neon-high', name: 'Gemini Neon (High)' },
          { modelId: 'gemini-neon-xhigh', name: 'Gemini Neon (XHigh)' },
          { modelId: 'gemini-carbon-low', name: 'Gemini Carbon (Low)' },
          { modelId: 'gemini-carbon-high', name: 'Gemini Carbon (High)' },
          { modelId: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
          { modelId: 'orchestrator-neon', name: 'Orchestrator (Neon)' },
        ],
      },
      configOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: 'gemini-neon',
          options: [
            { value: 'gemini-neon', name: 'Gemini Neon' },
            { value: 'gemini-carbon', name: 'Gemini Carbon' },
            { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
            { value: 'orchestrator-neon', name: 'Orchestrator (Neon)' },
          ],
        },
        {
          id: 'thought_level',
          category: 'thought_level',
          currentValue: 'medium',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' },
            { value: 'xhigh', name: 'XHigh' },
          ],
        },
      ],
    };

    const meta = extractModelsFromAcpSessionNew(agy161Payload);
    expect(meta.currentModelId).toBe('gemini-neon');
    expect(meta.models.map((m) => ({ id: m.id, name: m.name }))).toEqual([
      { id: 'gemini-neon', name: 'Gemini Neon' },
      { id: 'gemini-carbon', name: 'Gemini Carbon' },
      { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
      { id: 'orchestrator-neon', name: 'Orchestrator (Neon)' },
    ]);
    expect(meta.models[0].supportedEfforts).toEqual(['low', 'medium', 'high', 'xhigh']);

    // matchAcpModelId resolves clean IDs AND legacy effort-suffixed IDs/names seamlessly
    expect(matchAcpModelId('antigravity/gemini-neon', meta)).toBe('gemini-neon');
    expect(matchAcpModelId('antigravity/gemini-neon-high', meta)).toBe('gemini-neon');
    expect(matchAcpModelId('Gemini Neon (XHigh)', meta)).toBe('gemini-neon');
    expect(matchAcpModelId('Orchestrator (Neon)', meta)).toBe('orchestrator-neon');

    // Fallback when configOptions[model] is absent: collapses legacy (Low)/(Medium)/(High)/(XHigh) into single clean base models
    const legacyOnlyMeta = extractModelsFromAcpSessionNew({
      models: agy161Payload.models,
      configOptions: [],
    });
    expect(legacyOnlyMeta.models.map((m) => m.name)).toEqual([
      'Gemini Neon',
      'Gemini Carbon',
      'Claude Opus 5.5',
      'Orchestrator (Neon)',
    ]);
    // Current model ID wins when collapsing a pure-variant group, and efforts are unioned cleanly
    expect(legacyOnlyMeta.models[0]).toMatchObject({
      id: 'gemini-neon-high',
      name: 'Gemini Neon',
      supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
    });
    expect(legacyOnlyMeta.models[1]).toMatchObject({
      name: 'Gemini Carbon',
      supportedEfforts: ['low', 'high'],
    });

    // Live catalog for antigravity-acp leaves `note` empty when neither description nor contextWindow exists (NO noisy fallback!)
    const mockEmptyOpenRouterFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ data: [] }), { status: 200 });
    const catalog = await fetchLiveModelsForProviders(['antigravity'], {
      fetchImpl: mockEmptyOpenRouterFetch,
      discoverAntigravityModels: async () => ({
        authenticated: true,
        models: meta.models,
        rawConfigOptions: meta.rawConfigOptions,
      }),
    });
    expect(catalog.models).toHaveLength(4);
    for (const m of catalog.models) {
      expect(m.note).toBe('');
      expect(m.note).not.toContain('Antigravity ACP 实装模型');
    }

    // Official ACP / Antigravity 1.5+ reports cached tokens as `cachedReadTokens`
    expect(
      extractAcpPromptUsage({
        usage: { inputTokens: 200, cachedReadTokens: 800, outputTokens: 150 },
      }),
    ).toEqual({
      input: 1000,
      cache: 800,
      output: 150,
      costUsd: undefined,
    });
  });

  it(
    'passes _meta.antigravity.systemPrompt.append on session/resume, session/load, and session/new',
    async () => {
      const idSuffix = `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
      const mockScript = path.join(os.tmpdir(), `dynamic-agy-resume-meta-${idSuffix}.mjs`);
      const logFile = path.join(os.tmpdir(), `dynamic-agy-resume-meta-${idSuffix}.jsonl`);

      fs.writeFileSync(
        mockScript,
        `
import fs from 'node:fs';
import readline from 'node:readline';
const logPath = process.argv[2];
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\\n');
  } else if (msg.method === 'session/resume') {
    fs.appendFileSync(logPath, JSON.stringify({ method: msg.method, meta: msg.params?._meta }) + '\\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'resume unsupported' } }) + '\\n');
  } else if (msg.method === 'session/load') {
    fs.appendFileSync(logPath, JSON.stringify({ method: msg.method, meta: msg.params?._meta }) + '\\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'load unsupported' } }) + '\\n');
  } else if (msg.method === 'session/new') {
    fs.appendFileSync(logPath, JSON.stringify({ method: msg.method, meta: msg.params?._meta }) + '\\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'fresh-meta-sess' } }) + '\\n');
  } else if (msg.method === 'session/prompt') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: msg.params?.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { text: 'OK' } } },
    }) + '\\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\\n');
  }
});
`,
        'utf8',
      );

      const driver = new AntigravityCliDriver({
        binaryName: process.execPath,
        args: [mockScript, logFile],
        enablePool: false,
      });

      try {
        const res = await driver.runTurn(
          {
            ...sampleReq,
            sessionId: 'S-resume-meta',
            provider: 'antigravity',
            model: 'gemini-neon',
            resumeSessionId: 'stale-sess-1',
            systemPrompt: '你是 Dynamicode ADE 的主 Bot',
            prompt: '你好',
          },
          () => {},
        );
        expect(res.ok).toBe(true);
        const logged = fs
          .readFileSync(logFile, 'utf8')
          .trim()
          .split(/\r?\n/)
          .map((l) => JSON.parse(l) as { method: string; meta?: unknown });
        expect(logged).toEqual([
          {
            method: 'session/resume',
            meta: { antigravity: { systemPrompt: { append: '你是 Dynamicode ADE 的主 Bot' } } },
          },
          {
            method: 'session/load',
            meta: { antigravity: { systemPrompt: { append: '你是 Dynamicode ADE 的主 Bot' } } },
          },
          {
            method: 'session/new',
            meta: { antigravity: { systemPrompt: { append: '你是 Dynamicode ADE 的主 Bot' } } },
          },
        ]);
      } finally {
        driver.dispose();
        fs.rmSync(mockScript, { force: true });
        fs.rmSync(logFile, { force: true });
      }
    },
    15_000,
  );

  it('runs Antigravity ACP discovery and OpenRouter fetch in parallel, resolves safe discovery cwd, and collapses full 28-entry agy 1.6.1 catalog cleanly', async () => {
    // 1. Verify parallel startup in fetchLiveModelsForProviders (both start BEFORE either resolves!)
    let agyStarted = false;
    let orStarted = false;
    let releaseAgy!: () => void;
    let releaseOr!: () => void;
    const agyGate = new Promise<void>((r) => {
      releaseAgy = r;
    });
    const orGate = new Promise<void>((r) => {
      releaseOr = r;
    });

    const parallelCatalogPromise = fetchLiveModelsForProviders(['antigravity'], {
      discoverAntigravityModels: async () => {
        agyStarted = true;
        await agyGate;
        return {
          authenticated: true,
          models: [{ id: 'gemini-neon', name: 'Gemini Neon', supportedEfforts: ['low', 'medium', 'high', 'xhigh'] }],
          rawConfigOptions: [],
        };
      },
      fetchImpl: async () => {
        orStarted = true;
        await orGate;
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      },
    });

    // Wait one microtask tick — BOTH tasks must have started concurrently!
    await new Promise((r) => setTimeout(r, 10));
    expect(agyStarted).toBe(true);
    expect(orStarted).toBe(true);
    releaseAgy();
    releaseOr();

    const parallelCatalog = await parallelCatalogPromise;
    expect(parallelCatalog.models).toHaveLength(1);
    expect(parallelCatalog.models[0].note).toBe('');

    // 2. Verify resolveSafeDiscoveryCwd avoids app install dirs & system roots
    const fakeHome = path.join(os.tmpdir(), 'fake-home');
    expect(resolveSafeDiscoveryCwd('D:\\Projects\\MyApp', 'C:\\Users\\u\\AppData\\Local\\Dynamicode', fakeHome)).toBe(
      'D:\\Projects\\MyApp',
    );
    expect(resolveSafeDiscoveryCwd(undefined, 'C:\\Users\\u\\AppData\\Local\\Dynamicode', fakeHome)).toBe(fakeHome);
    expect(resolveSafeDiscoveryCwd(undefined, 'C:\\Program Files\\Dynamicode', fakeHome)).toBe(fakeHome);
    expect(resolveSafeDiscoveryCwd(undefined, '/Applications/Dynamicode.app/Contents/MacOS', fakeHome)).toBe(fakeHome);
    expect(resolveSafeDiscoveryCwd(undefined, '/usr/bin', fakeHome)).toBe(fakeHome);
    expect(resolveSafeDiscoveryCwd(undefined, '/', fakeHome)).toBe(fakeHome);
    expect(resolveSafeDiscoveryCwd(undefined, 'D:\\Dynamic', fakeHome)).toBe('D:\\Dynamic');

    const tmpInstallDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dynamic-install-marker-'));
    try {
      fs.writeFileSync(path.join(tmpInstallDir, 'Dynamicode.exe'), '');
      expect(resolveSafeDiscoveryCwd(undefined, tmpInstallDir, fakeHome)).toBe(fakeHome);
    } finally {
      fs.rmSync(tmpInstallDir, { recursive: true, force: true });
    }

    // 3. Full realistic 28-entry agy 1.6.1 response collapses cleanly to 8 base models
    const full28AvailableModels = [
      // Gemini Neon (5 entries)
      { modelId: 'gemini-neon-high', name: 'Gemini Neon (High)' },
      { modelId: 'gemini-neon-xhigh', name: 'Gemini Neon (XHigh)' },
      { modelId: 'gemini-neon-medium', name: 'Gemini Neon (Medium)' },
      { modelId: 'gemini-neon-low', name: 'Gemini Neon (Low)' },
      { modelId: 'gemini-neon', name: 'Gemini Neon' },
      // Gemini Carbon (5 entries)
      { modelId: 'gemini-carbon-high', name: 'Gemini Carbon (High)' },
      { modelId: 'gemini-carbon-xhigh', name: 'Gemini Carbon (XHigh)' },
      { modelId: 'gemini-carbon-medium', name: 'Gemini Carbon (Medium)' },
      { modelId: 'gemini-carbon-low', name: 'Gemini Carbon (Low)' },
      { modelId: 'gemini-carbon', name: 'Gemini Carbon' },
      // Gemini Helium (5 entries)
      { modelId: 'gemini-helium-high', name: 'Gemini Helium (High)' },
      { modelId: 'gemini-helium-xhigh', name: 'Gemini Helium (XHigh)' },
      { modelId: 'gemini-helium-medium', name: 'Gemini Helium (Medium)' },
      { modelId: 'gemini-helium-low', name: 'Gemini Helium (Low)' },
      { modelId: 'gemini-helium', name: 'Gemini Helium' },
      // Gemini Hydrogen (4 entries)
      { modelId: 'gemini-hydrogen-high', name: 'Gemini Hydrogen (High)' },
      { modelId: 'gemini-hydrogen-medium', name: 'Gemini Hydrogen (Medium)' },
      { modelId: 'gemini-hydrogen-low', name: 'Gemini Hydrogen (Low)' },
      { modelId: 'gemini-hydrogen', name: 'Gemini Hydrogen' },
      // Orchestrator (2 entries — non-effort parentheticals MUST stay intact!)
      { modelId: 'orchestrator-neon', name: 'Orchestrator (Neon)' },
      { modelId: 'orchestrator-carbon', name: 'Orchestrator (Carbon)' },
      // Claude Opus 5.5 (4 entries)
      { modelId: 'claude-opus-5-5-low', name: 'Claude Opus 5.5 (Low)' },
      { modelId: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
      { modelId: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
      { modelId: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
      // Claude Sonnet 5.5 (3 effort-only entries)
      { modelId: 'claude-sonnet-5-5-low', name: 'Claude Sonnet 5.5 (Low)' },
      { modelId: 'claude-sonnet-5-5-medium', name: 'Claude Sonnet 5.5 (Medium)' },
      { modelId: 'claude-sonnet-5-5-high', name: 'Claude Sonnet 5.5 (High)' },
    ];
    expect(full28AvailableModels).toHaveLength(28);

    const collapsed28 = extractModelsFromAcpSessionNew({
      models: { currentModelId: 'gemini-neon', availableModels: full28AvailableModels },
      configOptions: [],
    });
    expect(collapsed28.models.map((m) => m.name)).toEqual([
      'Gemini Neon',
      'Gemini Carbon',
      'Gemini Helium',
      'Gemini Hydrogen',
      'Orchestrator (Neon)',
      'Orchestrator (Carbon)',
      'Claude Opus 5.5',
      'Claude Sonnet 5.5',
    ]);
    for (const m of collapsed28.models) {
      expect(m.name).not.toMatch(/\((?:None|Low|Medium|High|XHigh|Max)\)$/i);
    }

    const liveCollapsed = await fetchLiveModelsForProviders(['antigravity'], {
      fetchImpl: async () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
      discoverAntigravityModels: async () => ({
        authenticated: true,
        models: collapsed28.models,
        rawConfigOptions: [],
      }),
    });
    expect(liveCollapsed.models).toHaveLength(8);
    expect(liveCollapsed.models.every((m) => m.note !== 'Antigravity ACP 实装模型')).toBe(true);
  });
});

describe('@dynamic/model-gateway — words added while a turn is running', () => {
  it.runIf(process.platform === 'win32')(
    'starts CLIs behind a .cmd file with their arguments intact',
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dynamic shim-'));
      const js = 'process.stdout.write(JSON.stringify(process.argv.slice(2)))';
      fs.writeFileSync(path.join(dir, 'cli.js'), js, 'utf8');
      fs.writeFileSync(path.join(dir, 'npm.cmd'), '"node"  "%dp0%\\cli.js" %*\r\n');
      fs.writeFileSync(path.join(dir, 'other.cmd'), '@node "%~dp0cli.js" %*\r\n');
      const run = async (cmd: string, args: string[]): Promise<unknown> => {
        const { child } = spawnCliProcess(path.join(dir, cmd), args, { cwd: dir });
        let out = '';
        child.stdout?.on('data', (d: Buffer) => (out += d.toString('utf8')));
        await new Promise((resolve) => child.on('close', resolve));
        return JSON.parse(out);
      };
      try {
        const lines = ['--append-system-prompt', '第一行\n第二行 "引号" & x', '--model', 'opus'];
        expect(await run('npm.cmd', lines)).toEqual(lines);
        const plain = ['--a', 'two words', 'x,y'];
        expect(await run('other.cmd', plain)).toEqual(plain);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    },
    20_000,
  );

  const turn: CliTurnRequest = {
    sessionId: 'S-steer',
    provider: 'claude',
    model: 'anthropic/claude-opus-5.5',
    prompt: 'first',
    cwd: os.tmpdir(),
    sandbox: 'workspace-write',
  };
  const say = (obj: string): string => `process.stdout.write(JSON.stringify(${obj}) + '\\n');`;

  function fakeCli(script: string): { dir: string; script: string; bin: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dynamic-steer-'));
    const file = path.join(dir, 'cli.mjs');
    fs.writeFileSync(file, script, 'utf8');
    const win = process.platform === 'win32';
    const bin = path.join(dir, win ? 'cli.cmd' : 'cli.sh');
    fs.writeFileSync(
      bin,
      win
        ? `@ECHO off\r\nSET dp0=%~dp0\r\n"node"  "%dp0%\\cli.mjs" %*\r\n`
        : `#!/bin/sh\nexec "${process.execPath}" "${file}" "$@"\n`,
      { mode: 0o755 },
    );
    return { dir, script: file, bin };
  }

  it.each(['reads it during the work', 'reads it after the answer'])(
    'Claude Code %s, and the turn ends once everything was answered',
    async (when) => {
      const early = when.includes('during');
      const cli = fakeCli(`
import readline from 'node:readline';
const echo = (t) => { ${say(`{ type: 'user', isReplay: true, message: { role: 'user', content: t } }`)} };
const answer = (t) => {
  ${say(`{ type: 'stream_event', session_id: 'c1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } } }`)}
};
const result = (t) => {
  ${say(`{ type: 'result', subtype: 'success', session_id: 'c1', result: t, total_cost_usd: 0.5, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }`)}
};
let n = 0;
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const content = JSON.parse(line).message.content;
  const text = typeof content === 'string' ? content : content.map((c) => c.text ?? '').join('');
  n += 1;
  if (n === 1) { echo(text); answer('working'); return; }
  if (${early}) { echo(text); answer(' both:' + text); result('done'); return; }
  result('one');
  setTimeout(() => { echo(text); answer('two:' + text); result('two'); }, 60);
});
`);
      const driver = new ClaudeCliDriver({ binaryName: cli.bin, enablePool: true });
      try {
        expect(await driver.steer('S-steer', { prompt: 'nobody listens' })).toBe(false);
        let steered: Promise<boolean> | undefined;
        const res = await driver.runTurn(turn, (chunk) => {
          if (chunk.kind === 'text') steered ??= driver.steer('S-steer', { prompt: 'more' });
        });
        expect(await steered).toBe(true);
        expect(res.ok).toBe(true);
        expect(res.text).toBe(early ? 'working both:more' : 'working\n\ntwo:more');
        expect(res.usage?.output).toBe(early ? 5 : 10);
        expect(await driver.steer('S-steer', { prompt: 'too late' })).toBe(false);
      } finally {
        driver.dispose();
        fs.rmSync(cli.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    },
    20_000,
  );

  it('Claude Code: each turn of a running process is charged only its own cost', async () => {
    const cli = fakeCli(`
import readline from 'node:readline';
let cost = 0;
readline.createInterface({ input: process.stdin }).on('line', () => {
  cost += 0.25;
  ${say(`{ type: 'result', subtype: 'success', session_id: 'c1', result: 'ok', total_cost_usd: cost, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }`)}
});
`);
    const driver = new ClaudeCliDriver({ binaryName: cli.bin, enablePool: true });
    try {
      for (let i = 0; i < 3; i++) {
        expect((await driver.runTurn(turn, () => {})).usage?.cost).toBeCloseTo(0.25);
      }
    } finally {
      driver.dispose();
      fs.rmSync(cli.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }, 20_000);

  it.each([true, false])(
    'Antigravity lets a new prompt take over (accepted: %s)',
    async (accepts) => {
      const cli = fakeCli(`
import readline from 'node:readline';
const send = (o) => { ${say('{ jsonrpc: \'2.0\', ...o }')} };
const text = (t) => send({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { text: t } } } });
let running;
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1, authMethods: [] } });
  else if (msg.method === 'session/new') send({ id: msg.id, result: { sessionId: 's1' } });
  else if (msg.method === 'session/prompt') {
    if (running === undefined) { running = msg.id; text('working'); return; }
    if (!${accepts}) {
      send({ id: msg.id, error: { code: -32600, message: 'busy' } });
      setTimeout(() => { text(' alone'); send({ id: running, result: { stopReason: 'end_turn' } }); }, 60);
      return;
    }
    send({ id: running, result: { stopReason: 'end_turn' } });
    setTimeout(() => { text(' ' + msg.params.prompt[0].text); send({ id: msg.id, result: { stopReason: 'end_turn' } }); }, 60);
  } else if (msg.id !== undefined) send({ id: msg.id, result: {} });
});
`);
      const driver = new AntigravityCliDriver({
        binaryName: process.execPath,
        args: [cli.script],
        enablePool: true,
      });
      try {
        let steered: Promise<boolean> | undefined;
        const res = await driver.runTurn({ ...turn, provider: 'antigravity' }, (chunk) => {
          if (chunk.kind === 'text') steered ??= driver.steer('S-steer', { prompt: 'more' });
        });
        expect(await steered).toBe(accepts);
        expect(res.ok).toBe(true);
        expect(res.text).toBe(accepts ? 'working more' : 'working alone');
      } finally {
        driver.dispose();
        fs.rmSync(cli.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    },
    20_000,
  );
});
