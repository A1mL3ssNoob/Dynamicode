import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CliStreamChunkSchema,
  HandoffPacketSchema,
  createPrototypeSeedState,
  type CliProviderAdapter,
  type CliStreamChunk,
  type CliTurnRequest,
} from '@dynamic/protocol';
import {
  AcpCliDriver,
  ModelGatewayRegistry,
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
  dominates,
  estimateTaskCost,
  mapAcpSessionUpdate,
  normalizeBenchmarkScore,
  parseClaudeStreamEvent,
  parseCodexStreamEvent,
  parseGeminiStreamEvent,
  prepareHandoffContext,
  rankModelsForRule,
  rebalanceWeights,
  refreshBenchmarks,
  resolveProviderForModel,
} from '../src/index.js';

describe('@dynamic/model-gateway — Ranking & Pareto Frontier Engine', () => {
  const seed = createPrototypeSeedState();

  it('picks #1 composite score in strongest mode regardless of price', () => {
    const backend = rankModelsForRule({
      rule: seed.routingRules.backend,
      models: seed.models,
      benchmarks: seed.benchmarks,
      prices: seed.modelPrices,
    });
    expect(backend.best.modelId).toBe('opus');
    expect(backend.autoPick.modelId).toBe('opus');
    expect(backend.selectedModelId).toBe('opus');
    expect(backend.reason).toContain('综合分第 1');

    const debug = rankModelsForRule({
      rule: seed.routingRules.debug,
      models: seed.models,
      benchmarks: seed.benchmarks,
      prices: seed.modelPrices,
    });
    expect(debug.autoPick.modelId).toBe('codex');

    const vision = rankModelsForRule({
      rule: seed.routingRules.vision,
      models: seed.models,
      benchmarks: seed.benchmarks,
      prices: seed.modelPrices,
    });
    expect(vision.autoPick.modelId).toBe('astra');
  });

  it('picks cheaper Pareto frontier model within maxDropPct in balanced mode', () => {
    const research = rankModelsForRule({
      rule: seed.routingRules.research,
      models: seed.models,
      benchmarks: seed.benchmarks,
      prices: seed.modelPrices,
    });

    // Strongest overall on research is astra, but balanced (<= 10% drop) picks cheaper frontier model
    expect(research.best.modelId).toBe('astra');
    expect(research.autoPick.modelId).not.toBe('astra');
    expect(research.autoPick.isParetoOptimal).toBe(true);
    expect(research.autoPick.estimatedCost).toBeLessThan(research.best.estimatedCost);
    expect(research.autoPick.compositeScore).toBeGreaterThanOrEqual(
      research.best.compositeScore * 0.9,
    );
    expect(research.autoPick.modelId).toBe('gpt6');

    // Raising tolerance to 15% picks even cheaper Gemini Pro on the frontier
    const researchWide = rankModelsForRule({
      rule: { ...seed.routingRules.research, tolerancePct: 15 },
      models: seed.models,
      benchmarks: seed.benchmarks,
      prices: seed.modelPrices,
    });
    expect(researchWide.autoPick.modelId).toBe('gemini');
    expect(researchWide.autoPick.estimatedCost).toBeLessThan(research.autoPick.estimatedCost);
  });

  it('computes Pareto frontier accurately and annotates every dominated model with a strict dominator', () => {
    const research = rankModelsForRule({
      rule: seed.routingRules.research,
      models: seed.models,
      benchmarks: seed.benchmarks,
      prices: seed.modelPrices,
    });

    expect(research.paretoFrontier.length).toBeGreaterThan(0);

    // No frontier model may be dominated by any other model
    for (const frontRow of research.paretoFrontier) {
      expect(frontRow.paretoLayer).toBe(1);
      expect(frontRow.dominatedBy).toBeUndefined();
      const anyDominator = research.rows.find((other) => dominates(other, frontRow));
      expect(anyDominator).toBeUndefined();
    }

    // Every dominated model must cite a real dominator that strictly beats it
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
    const partialBench = {
      ...seed.benchmarks.swe,
      scores: { opus: 80, sonnet: 72 }, // codex missing
    };
    expect(normalizeBenchmarkScore(partialBench, 'opus')).toBe(100);
    expect(normalizeBenchmarkScore(partialBench, 'sonnet')).toBe(90);
    expect(normalizeBenchmarkScore(partialBench, 'codex')).toBeNull();

    const comp = computeCompositeScore(
      { swe: 50, tb: 50 },
      { swe: partialBench, tb: seed.benchmarks.tb },
      'codex',
    );
    expect(comp.normalizedScores.swe).toBeNull();
    expect(comp.missingBenchmarks).toEqual(['swe']);
    // Only tb (codex is #1 on tb = 100%) counts
    expect(comp.compositeScore).toBeCloseTo(100, 5);
  });

  it('calculates exact per-task cost with input, cache, and output tokens', () => {
    const cost = estimateTaskCost(
      { inputTokens: 200_000, cachedTokens: 500_000, outputTokens: 30_000 },
      seed.modelPrices.opus, // in: 5, cache: 0.5, out: 25
    );
    // (200_000*5 + 500_000*0.5 + 30_000*25) / 1_000_000 = (1_000_000 + 250_000 + 750_000) / 1_000_000 = 2.0
    expect(cost).toBeCloseTo(2.0, 6);
  });

  it('rebalances weights to sum to 100 and reports changes on manual benchmark refresh', () => {
    const rebalanced = rebalanceWeights({ swe: 50, lcb: 30, tb: 20 }, 'swe', 60);
    const sum = Object.values(rebalanced).reduce((a, b) => a + b, 0);
    expect(sum).toBe(100);
    expect(rebalanced.swe).toBe(60);

    // Boost sonnet dramatically on swe/lcb/tb to trigger backend top-pick change
    const refresh = refreshBenchmarks({
      previousBenchmarks: seed.benchmarks,
      scorePatches: {
        swe: { sonnet: 95 },
        lcb: { sonnet: 96 },
        tb: { sonnet: 92 },
      },
      models: seed.models,
      prices: seed.modelPrices,
      routingRules: seed.routingRules,
    });

    const backendChange = refresh.changes.find((c) => c.ruleId === 'backend')!;
    expect(backendChange.changed).toBe(true);
    expect(backendChange.previousModelId).toBe('opus');
    expect(backendChange.newModelId).toBe('sonnet');
    expect(refresh.changedCount).toBeGreaterThanOrEqual(1);
    expect(refresh.summary).toContain('写后端、改代码');
  });
});

describe('@dynamic/model-gateway — HandoffPacket & Telemetry', () => {
  const seed = createPrototypeSeedState();

  it('builds Zod-validated HandoffPacket strictly within token budget', () => {
    const hugeTurns = Array.from({ length: 12 }, (_, idx) => ({
      role: idx % 2 === 0 ? ('user' as const) : ('assistant' as const),
      text: `第 ${idx + 1} 轮讨论：${'详细需求背景和实现细节记录。'.repeat(120)}`,
    }));

    const built = buildHandoffPacket({
      taskId: 'T-200',
      fromModel: 'opus',
      toModel: 'gemini',
      fromModelLabel: 'Claude Opus',
      toModelLabel: 'Gemini Pro',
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
    expect(built.packet.header).toContain('Claude Opus 交给 Gemini Pro');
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

  it('computes switch cost formula and usage.js telemetry accurately', () => {
    const breakdown = calculateSwitchCost({
      packetGenCostUsd: 0.005,
      injectedTokens: 3000,
      targetModelPrice: seed.modelPrices.gemini, // in: 1.25 / M
      evictedPrefixTokensA: 40_000,
      sourceModelPrice: seed.modelPrices.opus, // in: 5, cache: 0.5 => delta 4.5 / M
      fullReplayTokens: 60_000,
    });

    // injection = 3000 * 1.25 / 1e6 = 0.00375
    // eviction = 40_000 * 4.5 / 1e6 = 0.18
    expect(breakdown.packetGenCostUsd).toBeCloseTo(0.005, 6);
    expect(breakdown.injectionCostUsd).toBeCloseTo(0.00375, 6);
    expect(breakdown.cacheEvictionPenaltyUsd).toBeCloseTo(0.18, 6);
    expect(breakdown.totalSwitchCostUsd).toBeCloseTo(0.18875, 6);
    expect(breakdown.savingsVsFullReplayPct).toBeGreaterThan(0);

    const hitRate = calculateCacheHitRate(seed.usageLogs);
    expect(hitRate).toBeGreaterThan(0.4);
    expect(hitRate).toBeLessThan(1);

    const perModel = computeModelTelemetry(seed.usageLogs, seed.models);
    expect(perModel.length).toBeGreaterThan(0);
    for (const row of perModel) {
      expect(row.avgTtftSec).toBeGreaterThan(0);
      expect(row.avgTps).toBeGreaterThan(0);
    }

    const monthly = computeMonthlySubscriptionValue(seed.usageLogs, seed.quotas);
    expect(monthly.monthlySubscriptionFeeUsd).toBe(420);
    expect(monthly.monthlyApiEquivalentUsd).toBeGreaterThan(0);
    expect(monthly.valueMultiplier).toBeGreaterThan(1);
  });
});

describe('@dynamic/model-gateway — Cross-Platform CLI Detector', () => {
  it('detects all known CLIs cleanly without throwing and reports missing binaries safely', async () => {
    const all = await detectAllClis({ timeoutMs: 2000 });
    expect(Object.keys(all)).toEqual(
      expect.arrayContaining(['claude', 'codex', 'gemini', 'opencode', 'gh', 'git', 'docker', 'adb', 'xcrun', 'tailscale']),
    );
    expect(all.claude.providerKind).toBe('claude');
    expect(all.codex.providerKind).toBe('codex');
    expect(all.gemini.providerKind).toBe('gemini');
    expect(all.opencode.providerKind).toBe('acp');

    const missing = await detectCli('__dynamic_nonexistent_cli_99999__', { timeoutMs: 1000 });
    expect(missing.installed).toBe(false);
    expect(missing.binaryPath).toBeUndefined();
    expect(missing.authHint.length).toBeGreaterThan(0);
  });
});

describe('@dynamic/model-gateway — CLI Stream Parsers, ACP Stdio, Sandbox & Registry', () => {
  const sampleReq: CliTurnRequest = {
    sessionId: 'S-test-1',
    provider: 'claude',
    model: 'opus',
    prompt: '检查登录页代码并给出修改建议',
    cwd: process.cwd(),
    sandbox: 'workspace-write',
  };

  it('builds official CLI flags and parses Claude, Codex, Gemini, and ACP stream payloads', () => {
    const claudeArgs = buildClaudeCliArgs(sampleReq);
    expect(claudeArgs).toContain('--output-format');
    expect(claudeArgs).toContain('stream-json');
    expect(claudeArgs).toContain('--verbose');

    const codexBuilt = buildCodexCliArgs({ ...sampleReq, provider: 'codex', model: 'codex' });
    expect(codexBuilt.args.slice(0, 3)).toEqual(['exec', '--json', '--cd']);

    const geminiArgs = buildGeminiCliArgs({ ...sampleReq, provider: 'gemini', model: 'gemini' });
    expect(geminiArgs).toContain('--output-format');
    expect(geminiArgs).toContain('stream-json');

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
    expect(parsedGemini.chunks[0]).toMatchObject({ kind: 'text', text: '分页实现已就绪', delta: true });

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
  });

  it('streams structured chunks cleanly from SandboxCliDriver when explicitly enabled', async () => {
    const seed = createPrototypeSeedState();
    const sandboxDriver = new SandboxCliDriver({ stepDelayMs: 0, prices: seed.modelPrices });
    expect(sandboxDriver.sandbox).toBe(true);

    const registry = new ModelGatewayRegistry({
      sandboxMode: true,
      sandboxDriver,
      prices: seed.modelPrices,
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
    expect(resolveProviderForModel('opus')).toBe('claude');
    expect(resolveProviderForModel('codex')).toBe('codex');
    expect(resolveProviderForModel('gemini')).toBe('gemini');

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

  it('supports aborting an active turn via AbortSignal or registry.abortSession', async () => {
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
