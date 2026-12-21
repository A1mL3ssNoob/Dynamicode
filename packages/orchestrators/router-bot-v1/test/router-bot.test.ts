import { describe, expect, it, vi } from 'vitest';
import {
  createPrototypeSeedState,
  type CanonicalEvent,
  type CliProviderAdapter,
  type CliStreamChunk,
  type ContextStore,
  type HandoffPacket,
  type IntegrationsGateway,
  type KernelContext,
  type NewCanonicalEvent,
  type ScheduleItem,
  type UiEmission,
  type WorkerJob,
  type WorkerJobResult,
  type WorkspaceSnapshot,
} from '@dynamic/protocol';
import { ModelGatewayRegistry, rankModelsForRule } from '@dynamic/model-gateway';
import {
  classifyIntent,
  createRouterBotV1Engine,
  createStageHandoff,
  DiffReviewAgent,
  isNoisyChunk,
  parseNaturalSchedule,
  PolicyGate,
  projectWorkerStream,
  resolveChannelContext,
  rewriteRoutingRuleFromGuide,
  ScheduleRunner,
  selectModelForTask,
  selectWorkerDevice,
} from '../src/index.js';

function createMockKernelContext(initialSnapshot: WorkspaceSnapshot): {
  ctx: KernelContext;
  emittedEvents: CanonicalEvent[];
  uiEmissions: UiEmission[];
  dispatchedJobs: Array<{ deviceId: string; job: WorkerJob }>;
  savedHandoffs: HandoffPacket[];
  setJobResult: (result: WorkerJobResult) => void;
} {
  let snapshot = structuredClone(initialSnapshot);
  let seq = snapshot.lastEventSeq;
  const emittedEvents: CanonicalEvent[] = [];
  const uiEmissions: UiEmission[] = [];
  const dispatchedJobs: Array<{ deviceId: string; job: WorkerJob }> = [];
  const savedHandoffs: HandoffPacket[] = [];
  let nextJobResult: WorkerJobResult = {
    jobId: 'job-mock',
    deviceId: 'win-desk',
    ok: true,
    data: {
      chunks: [
        { kind: 'thinking', text: 'Inspecting repository structure...', secs: 2 },
        { kind: 'tool_start', callId: 'c1', verb: 'Grep', arg: 'orderService apps/' },
        { kind: 'tool_output', callId: 'c1', out: 'apps/api/order.ts:12' },
        { kind: 'tool_end', callId: 'c1', ok: true, meta: '1 match' },
        { kind: 'tool_start', callId: 'c2', verb: 'Edit', arg: 'apps/api/order.ts' },
        { kind: 'tool_end', callId: 'c2', ok: true, meta: '+12 -2' },
        { kind: 'tool_start', callId: 'c3', verb: 'Run', arg: 'pnpm test order' },
        { kind: 'tool_end', callId: 'c3', ok: true, out: 'PASS order.spec.ts (12/12)' },
        { kind: 'text', text: '已完成接口改造并通过 12 项测试。' },
      ] satisfies CliStreamChunk[],
    },
  };

  const contextStore: ContextStore = {
    getSnapshot: () => snapshot,
    appendEvent: async (newEvent: NewCanonicalEvent) => {
      seq += 1;
      const full: CanonicalEvent = {
        id: newEvent.id ?? `evt-${seq}`,
        seq,
        ts: newEvent.ts ?? '2026-12-21T10:30:00.000Z',
        type: newEvent.type,
        actor: newEvent.actor,
        entityType: newEvent.entityType,
        entityId: newEvent.entityId,
        payload: newEvent.payload,
      };
      emittedEvents.push(full);
      if (full.type === 'thread.created') {
        snapshot.counters.nextThread += 1;
      } else if (full.type === 'session.created') {
        snapshot.counters.nextSession += 1;
      } else if (full.type === 'issue.created') {
        snapshot.counters.nextIssue += 1;
      }
      return full;
    },
    listEvents: async () => emittedEvents,
    getHandoff: (taskId: string) => snapshot.handoffs[taskId],
    saveHandoff: async (packet: HandoffPacket) => {
      savedHandoffs.push(packet);
      snapshot.handoffs[packet.taskId] = packet;
    },
  };

  const integrations: IntegrationsGateway = {
    list: () => snapshot.integrations,
    checkApprovalLevel: (action: string) =>
      (snapshot.settings.approval as Record<string, 'L0' | 'L1' | 'L2'>)[action] ?? 'L2',
    invokeTool: async () => ({ ok: true, data: { merged: true } }),
  };

  const ctx: KernelContext = {
    emitUI: async (emission) => {
      uiEmissions.push(emission);
    },
    dispatchJob: async (deviceId, job) => {
      dispatchedJobs.push({ deviceId, job });
      return { ...nextJobResult, jobId: job.id, deviceId };
    },
    contextStore,
    integrations,
  };

  return {
    ctx,
    emittedEvents,
    uiEmissions,
    dispatchedJobs,
    savedHandoffs,
    setJobResult: (res) => {
      nextJobResult = res;
    },
  };
}

describe('1. Intent Router (docs/00 §2.1)', () => {
  const snapshot = createPrototypeSeedState();

  it('classifies small talk and answers directly without opening a thread', () => {
    const res = classifyIntent('今天天气怎么样？', 'main', snapshot);
    expect(res.kind).toBe('small_talk');
    if (res.kind === 'small_talk') {
      expect(res.directReply.length).toBeGreaterThan(4);
    }
  });

  it('classifies natural-language schedule requests with cadence & stop condition', () => {
    const daily = classifyIntent('每天早上 9 点看一下昨晚的 CI', 'main', snapshot);
    expect(daily.kind).toBe('schedule_create');
    if (daily.kind === 'schedule_create') {
      expect(daily.parsedSchedule.freq).toBe('daily');
      expect(daily.parsedSchedule.time).toBe('09:00');
      expect(daily.parsedSchedule.prompt).toContain('CI');
    }

    const weekly = classifyIntent('每周五晚上 8 点清理构建缓存，失败才通知我', 'main', snapshot);
    expect(weekly.kind).toBe('schedule_create');
    if (weekly.kind === 'schedule_create') {
      expect(weekly.parsedSchedule.freq).toBe('weekly');
      expect(weekly.parsedSchedule.day).toBe('周五');
      expect(weekly.parsedSchedule.time).toBe('20:00');
      expect(weekly.parsedSchedule.notify).toBe('fail');
    }
  });

  it('classifies thread follow-up by keyword overlap and by explicit thread ID', () => {
    const byKeyword = classifyIntent('分页改成每页 30 条', 'main', snapshot);
    expect(byKeyword.kind).toBe('thread_followup');
    if (byKeyword.kind === 'thread_followup') {
      expect(byKeyword.targetThreadId).toBe('T-140');
      expect(byKeyword.targetSessionId).toBe('S-198');
      expect(byKeyword.matchedBy).toBe('keyword_overlap');
    }

    const byId = classifyIntent('T-139 把验证码倒计时改成 60 秒', 'main', snapshot);
    expect(byId.kind).toBe('thread_followup');
    if (byId.kind === 'thread_followup') {
      expect(byId.targetThreadId).toBe('T-139');
      expect(byId.targetSessionId).toBe('S-201');
      expect(byId.matchedBy).toBe('explicit_id');
    }
  });

  it('classifies new demands with project badge and deterministic model-gateway ranking + rationale', () => {
    const demand = classifyIntent('帮我给运营后台数据看板加一个导出 CSV 的按钮', 'main', snapshot);
    expect(demand.kind).toBe('new_demand');
    if (demand.kind === 'new_demand') {
      expect(demand.projectId).toBe('admin');
      expect(demand.projectBadge).toContain('运营后台');
      expect(demand.workCategory).toBe('front');

      // Verify determinism against @dynamic/model-gateway rankModelsForRule
      const expectedRanking = rankModelsForRule({
        rule: snapshot.routingRules.front,
        models: snapshot.models,
        benchmarks: snapshot.benchmarks,
        prices: snapshot.modelPrices,
      });
      expect(demand.modelId).toBe(expectedRanking.selectedModelId);
      expect(demand.modelRationale).toContain(demand.modelName);
    }

    const researchDemand = classifyIntent(
      '帮我调研最新的多 Agent 记忆管理 arXiv 论文并整理报告',
      'main',
      snapshot,
    );
    expect(researchDemand.kind).toBe('new_demand');
    if (researchDemand.kind === 'new_demand') {
      expect(researchDemand.workCategory).toBe('research');
      expect(researchDemand.projectId).toBe('research');
      const expected = rankModelsForRule({
        rule: snapshot.routingRules.research,
        models: snapshot.models,
        benchmarks: snapshot.benchmarks,
        prices: snapshot.modelPrices,
      });
      expect(researchDemand.modelId).toBe(expected.selectedModelId);
      expect(researchDemand.modelRationale).toContain('兼顾成本');
    }
  });
});

describe('2. Context & Handoff Manager (docs/00 §2.3 & docs/03 §3.2)', () => {
  it('strictly isolates channel/project context and never leaks other projects memories or secrets', () => {
    const snapshot = createPrototypeSeedState();
    // Inject a sensitive secret and private memory into another project's channel (`ade`)
    snapshot.bots.ade.memories.push({
      id: 'mem-ade-secret',
      kind: 'proj',
      text: 'ADE 内部部署密钥 sk-supersecret1234567890abcdef 不能泄露',
      meta: 'test',
    });
    // Also inject an inline secret into current channel to confirm redaction
    snapshot.bots.backend.memories.push({
      id: 'mem-be-token',
      kind: 'proj',
      text: '测试环境 token: ghp_1234567890abcdef1234',
      meta: 'test',
    });

    const ctx = resolveChannelContext({
      snapshot,
      channelId: 'backend',
    });

    expect(ctx.project?.id).toBe('shop');
    expect(ctx.repo).toBe('you/shop-app');
    expect(ctx.isolated).toBe(true);
    expect(ctx.excludedProjectIds).toContain('ade');
    expect(ctx.excludedProjectIds).toContain('admin');
    expect(ctx.excludedChannelIds).toContain('ade');

    // Must include own project's rule & memory (with secret redacted)
    expect(ctx.rules).toContain('分页一律用 cursor');
    expect(ctx.systemPrompt).toContain('订单列表每页最多 100 条');
    expect(ctx.systemPrompt).toContain('[REDACTED_SECRET]');
    expect(ctx.systemPrompt).not.toContain('ghp_1234567890abcdef1234');

    // Must NEVER leak other projects' memories, rules, threads, or secrets
    expect(ctx.systemPrompt).not.toContain('ADE 内部部署密钥');
    expect(ctx.systemPrompt).not.toContain('sk-supersecret1234567890abcdef');
    expect(ctx.systemPrompt).not.toContain('按钮圆角统一 8');
    expect(ctx.systemPrompt).not.toContain('报告存在 reports/ 下');
    expect(ctx.relatedThreadIds).not.toContain('T-136'); // infra project thread
  });

  it('builds a Zod-validated HandoffPacket with switch cost and transcript item on stage switch', () => {
    const snapshot = createPrototypeSeedState();
    const res = createStageHandoff({
      snapshot,
      threadId: 'T-140',
      fromSessionId: 'S-196',
      fromModelId: 'opus',
      toModelId: 'gemini',
      currentPhase: '后端 cursor 分页完成，转入前端列表接入',
      nextObjective: '将 OrderList 改为 cursor 无限滚动加载，遵守每页最多 100 条',
    });

    expect(res.packet.taskId).toBe('T-140');
    expect(res.packet.fromModel).toBe('opus');
    expect(res.packet.toModel).toBe('gemini');
    expect(res.packet.artifacts.length).toBeGreaterThan(0);
    expect(res.packet.recentVerbatimTurns?.length).toBeGreaterThan(0);
    expect(res.preparedContext.injectedTokens).toBeLessThanOrEqual(3500);
    expect(res.switchCost.totalSwitchCostUsd).toBeGreaterThanOrEqual(0);
    expect(res.transcriptItem.k).toBe('handoff');
    expect(res.transcriptItem.toModel).toBe('gemini');
  });
});

describe('3. Planner & Node Scheduler', () => {
  const snapshot = createPrototypeSeedState();

  it('routes Xcode/iOS tasks to online macOS node, default tasks to win-desk, and skips offline/sleep nodes', () => {
    const iosPick = selectWorkerDevice(snapshot, {
      prompt: '用 Xcode 构建 iOS 1.8.0 并跑 iOS 模拟器测试',
      project: snapshot.projects.find((p) => p.id === 'shop'),
      cliProvider: 'claude',
    });
    expect(iosPick.online).toBe(true);
    expect(iosPick.deviceId).toBe('mac-mini');
    expect(iosPick.skippedOfflineDevices).toContain('win-book');
    expect(iosPick.skippedOfflineDevices).toContain('linux-server');

    const defaultPick = selectWorkerDevice(snapshot, {
      prompt: '重构订单查询接口的分页参数校验',
      project: snapshot.projects.find((p) => p.id === 'shop'),
      cliProvider: 'claude',
    });
    expect(defaultPick.online).toBe(true);
    expect(defaultPick.deviceId).toBe('win-desk');

    // Even a Linux/GPU prompt must skip offline `linux-server` and pick an online node
    const gpuPick = selectWorkerDevice(snapshot, {
      prompt: '跑一下 Docker 容器里的 Ollama 推理脚本',
    });
    expect(gpuPick.online).toBe(true);
    expect(gpuPick.deviceId).not.toBe('linux-server');
    expect(gpuPick.deviceId).not.toBe('win-book');
  });

  it('supports "让主 Bot 重写" weight rebalancing keeping weights summing strictly to 100', () => {
    const rewritten = rewriteRoutingRuleFromGuide({
      snapshot,
      ruleId: 'backend',
      instruction: '更看重终端能力，并放宽到 15% 兼顾成本',
    });

    const weightSum = Object.values(rewritten.rule.weights).reduce((a, b) => a + b, 0);
    expect(weightSum).toBe(100);
    expect(rewritten.rule.strategy).toBe('balanced');
    expect(rewritten.rule.tolerancePct).toBe(15);
    expect(rewritten.rule.weights.tb).toBeGreaterThan(20);
    expect(rewritten.ranking.selectedModelId).toBeTruthy();
  });
});

describe('4. Policy & Approval Gate', () => {
  const snapshot = createPrototypeSeedState();

  it('intercepts L2 actions and human-only actions into attention-first AskCards', () => {
    const gate = new PolicyGate(snapshot.settings);

    const readRes = gate.evaluateAndBuildAskCard({
      action: 'read',
      taskId: 'T-140',
      sessionId: 'S-198',
      settings: snapshot.settings,
    });
    expect(readRes.allowed).toBe(true);
    expect(readRes.requiresAsk).toBe(false);

    const forceRes = gate.evaluateAndBuildAskCard({
      action: 'force',
      taskId: 'T-140',
      sessionId: 'S-198',
      settings: snapshot.settings,
    });
    expect(forceRes.allowed).toBe(false);
    expect(forceRes.requiresAsk).toBe(true);
    expect(forceRes.askCard?.title).toBeTruthy();
    expect(forceRes.askCard?.doing).toBeTruthy();
    expect(forceRes.askCard?.why).toBeTruthy();
    expect(forceRes.askCard?.after).toBeTruthy();
    expect(forceRes.actions.length).toBeGreaterThanOrEqual(2);

    const secretRes = gate.evaluateAndBuildAskCard({
      action: 'secret',
      taskId: 'T-140',
      sessionId: 'S-198',
      settings: snapshot.settings,
      secretKey: 'STRIPE_API_KEY',
      projectId: 'shop',
    });
    expect(secretRes.requiresAsk).toBe(true);
    expect(secretRes.askCard?.kind).toBe('secret');
    expect(secretRes.askCard?.key).toBe('STRIPE_API_KEY');
  });

  it('enforces CI + Review dual merge gate before enabling merge approval', () => {
    const gate = new PolicyGate(snapshot.settings);

    // PR #128 in seed has passing CI + approved Review -> canMerge = true
    const green = gate.checkMergeGate(snapshot.ciRuns['128'], snapshot.reviews['128']);
    expect(green.canMerge).toBe(true);
    expect(green.buttonLabel).toBe('批准合并');
    expect(green.actions[0].disabled).toBe(false);

    // PR #129 in seed has failing CI + blocking P0 review -> canMerge = false
    const blocked = gate.checkMergeGate(snapshot.ciRuns['129'], snapshot.reviews['129']);
    expect(blocked.canMerge).toBe(false);
    expect(blocked.buttonLabel).toBe('等 CI 和审查');
    expect(blocked.actions[0].disabled).toBe(true);
    expect(blocked.blockedReason).toBeTruthy();
  });
});

describe('5. Output Projection & Noise Filter (docs/00 §1.1 & docs/03 §4.2)', () => {
  it('keeps raw tool/thinking/diff chunks out of chat while emitting plain-language thread milestones', () => {
    const chunks: CliStreamChunk[] = [
      { kind: 'thinking', text: 'Internal chain of thought: inspecting AST nodes', secs: 3 },
      { kind: 'tool_start', callId: 't1', verb: 'Grep', arg: 'findAll apps/api' },
      { kind: 'tool_output', callId: 't1', out: 'RAW_TOOL_STDOUT_LINE_1\nRAW_TOOL_STDOUT_LINE_2' },
      { kind: 'tool_end', callId: 't1', ok: true, meta: '2 matches' },
      { kind: 'tool_start', callId: 't2', verb: 'Read', arg: 'apps/api/order.service.ts' },
      { kind: 'tool_end', callId: 't2', ok: true },
      {
        kind: 'diff',
        file: 'apps/api/order.service.ts',
        meta: '+5 -1',
        lines: [{ kind: 'add', line: 42, code: 'const take = Math.min(limit, 100);' }],
      },
      { kind: 'tool_start', callId: 't3', verb: 'Run', arg: 'pnpm test order' },
      { kind: 'tool_end', callId: 't3', ok: true, out: '24 passed' },
      { kind: 'text', text: '订单接口已改为 cursor 分页，上限设为 100，24 项测试全部通过。' },
    ];

    expect(isNoisyChunk(chunks[0])).toBe(true);
    expect(isNoisyChunk(chunks[1])).toBe(true);
    expect(isNoisyChunk(chunks[chunks.length - 1])).toBe(false);

    const projected = projectWorkerStream(chunks, {
      threadId: 'T-140',
      sessionId: 'S-196',
      time: '10:30',
    });

    // Developer transcript retains full raw detail
    expect(projected.transcriptItems.some((it) => it.k === 'think')).toBe(true);
    expect(projected.transcriptItems.some((it) => it.k === 'tool')).toBe(true);
    expect(projected.transcriptItems.some((it) => it.k === 'diff')).toBe(true);
    expect(projected.transcriptItems.some((it) => it.k === 'cmd')).toBe(true);

    // Thread timeline gets clean coalesced plain-language milestones
    expect(projected.timelineItems.length).toBe(3);
    expect(projected.timelineItems[0].title).toContain('已检索');
    expect(projected.timelineItems[0].tools).toBe(2);
    expect(projected.timelineItems[1].title).toContain('apps/api/order.service.ts');
    expect(projected.timelineItems[2].title).toContain('测试已通过');

    // Main Bot chat gets ONLY 1 clean summary message — ZERO raw tool stdout, thinking, or diff noise!
    expect(projected.chatMessages.length).toBe(1);
    const chatMsg = projected.chatMessages[0];
    expect(chatMsg.k).toBe('bot');
    if (chatMsg.k === 'bot') {
      expect(chatMsg.text).toContain('订单接口已改为 cursor 分页');
      expect(chatMsg.text).not.toContain('RAW_TOOL_STDOUT');
      expect(chatMsg.text).not.toContain('Internal chain of thought');
      expect(chatMsg.text).not.toContain('Grep');
    }
  });
});

describe('6. Independent Diff-Only Review Agent (docs/00 §2.4)', () => {
  const sampleDangerousDiff = [
    'diff --git a/src/order/query.ts b/src/order/query.ts',
    'index 1111111..2222222 100644',
    '--- a/src/order/query.ts',
    '+++ b/src/order/query.ts',
    '@@ -10,4 +10,12 @@ export async function listOrders(cursor: string, limit: number) {',
    '   const db = getDb();',
    '+  const sql = `SELECT * FROM orders WHERE id < ${cursor}`;',
    '+  try {',
    '+    const rows: any = await db.query(sql);',
    '+    console.log("debug rows", rows.length);',
    '+    // TODO: clean up before release',
    '+    return rows;',
    '+  } catch (e) {}',
    ' }',
  ].join('\n');

  const sampleMinorDiff = [
    'diff --git a/src/ui/button.ts b/src/ui/button.ts',
    'index 1111111..2222222 100644',
    '--- a/src/ui/button.ts',
    '+++ b/src/ui/button.ts',
    '@@ -1,3 +1,5 @@ export function renderButton() {',
    '+  console.log("render button");',
    '+  // TODO: extract spacing token',
    '   return "<button>OK</button>";',
    ' }',
  ].join('\n');

  it('generates structured P0-P3 findings in isolated diff-only context and respects blocking threshold', async () => {
    const agent = new DiffReviewAgent();
    const baseSettings = createPrototypeSeedState().settings.review;

    const dangerousRes = await agent.reviewDiff({
      pr: 201,
      title: 'Add cursor pagination query',
      threadId: 'T-140',
      projectId: 'shop',
      repo: 'you/shop-app',
      branch: 'agent/t-140-paging',
      diff: sampleDangerousDiff,
      reviewSettings: { ...baseSettings, block: 'P1' },
    });

    expect(dangerousRes.isolatedContext).toBe(true);
    expect(dangerousRes.verdict).toBe('block');
    expect(dangerousRes.risk).toBe('high');
    expect(dangerousRes.findings.some((f) => f.sev === 'P0')).toBe(true);
    expect(dangerousRes.findings.some((f) => f.sev === 'P1')).toBe(true);
    expect(dangerousRes.findings.some((f) => f.sev === 'P2')).toBe(true);
    expect(dangerousRes.findings.some((f) => f.sev === 'P3')).toBe(true);
    for (const f of dangerousRes.findings) {
      expect(f.file).toBe('src/order/query.ts');
      expect(f.line).toBeGreaterThan(0);
      expect(f.code.length).toBeGreaterThan(0);
      expect(f.fix.length).toBeGreaterThan(4);
    }

    // With threshold P1, a diff with only P2/P3 findings is APPROVED
    const approvedUnderP1 = await agent.reviewDiff({
      pr: 202,
      title: 'Minor button logging',
      threadId: 'T-139',
      projectId: 'shop',
      repo: 'you/shop-app',
      branch: 'agent/t-139-btn',
      diff: sampleMinorDiff,
      reviewSettings: { ...baseSettings, block: 'P1' },
    });
    expect(approvedUnderP1.verdict).toBe('approve');
    expect(approvedUnderP1.risk).toBe('low');

    // Tightening threshold to P2 causes the exact same diff to BLOCK
    const blockedUnderP2 = await agent.reviewDiff({
      pr: 202,
      title: 'Minor button logging',
      threadId: 'T-139',
      projectId: 'shop',
      repo: 'you/shop-app',
      branch: 'agent/t-139-btn',
      diff: sampleMinorDiff,
      reviewSettings: { ...baseSettings, block: 'P2' },
    });
    expect(blockedUnderP2.verdict).toBe('block');
  });

  it('enforces the 3K-12K token budget and supports optional native CLI driver via ModelGatewayRegistry', async () => {
    const mockDriver: CliProviderAdapter = {
      provider: 'codex',
      probe: async () => ({
        provider: 'codex',
        installed: true,
        supportsStreaming: true,
        supportsResume: false,
        supportsAcp: false,
        defaultSandbox: 'read-only',
      }),
      runTurn: async () => ({
        ok: true,
        text: JSON.stringify({
          summary: '发现 1 处 P1 边界校验问题',
          risk: 'med',
          findings: [
            {
              sev: 'P1',
              file: 'src/ui/button.ts',
              line: 2,
              title: '缺少空值防御',
              body: '传入空参数时可能抛出运行时异常',
              fix: '补充参数判空逻辑',
            },
          ],
        }),
      }),
    };

    const registry = new ModelGatewayRegistry({ drivers: { codex: mockDriver } });
    const agent = new DiffReviewAgent({ gatewayRegistry: registry });
    const baseSettings = createPrototypeSeedState().settings.review;

    const cliRes = await agent.reviewDiff({
      pr: 203,
      title: 'CLI review check',
      threadId: 'T-139',
      projectId: 'shop',
      repo: 'you/shop-app',
      branch: 'agent/t-139-cli',
      diff: sampleMinorDiff,
      reviewSettings: { ...baseSettings, model: 'codex', block: 'P1' },
      useModelDriver: true,
    });

    expect(cliRes.source).toBe('cli-driver');
    expect(cliRes.verdict).toBe('block');
    expect(cliRes.findings[0].sev).toBe('P1');

    // Huge diff gets truncated strictly within 12K budget
    const hugeLines = Array.from({ length: 4000 }, (_, i) => `+const x${i} = "payload_${i}_abcdef";`).join('\n');
    const hugeDiff = `diff --git a/big.ts b/big.ts\n--- a/big.ts\n+++ b/big.ts\n@@ -1,1 +1,4000 @@\n${hugeLines}`;
    const budgetRes = await agent.reviewDiff({
      pr: 204,
      title: 'Huge diff',
      threadId: 'T-140',
      projectId: 'shop',
      repo: 'you/shop-app',
      branch: 'agent/t-140-big',
      diff: hugeDiff,
      reviewSettings: baseSettings,
    });
    expect(budgetRes.budgetTruncated).toBe(true);
    expect(budgetRes.tokensUsed).toBeLessThanOrEqual(12000);
  });
});

describe('7. Schedule Runner (Natural-Language Parser & Stop-When-Achieved)', () => {
  it('parses Chinese & English schedule specs across all frequencies', () => {
    const ref = new Date('2026-12-21T08:00:00');

    const daily = parseNaturalSchedule('每天早上 9 点看一下昨晚的 CI', ref);
    expect(daily?.freq).toBe('daily');
    expect(daily?.time).toBe('09:00');
    expect(new Date(daily!.nextRunAt).getTime()).toBeGreaterThan(ref.getTime());

    const weekdays = parseNaturalSchedule('工作日 18:30 汇总今天提交', ref);
    expect(weekdays?.freq).toBe('weekdays');
    expect(weekdays?.time).toBe('18:30');

    const weekly = parseNaturalSchedule('每周五晚上 8 点检查依赖安全', ref);
    expect(weekly?.freq).toBe('weekly');
    expect(weekly?.day).toBe('周五');
    expect(weekly?.time).toBe('20:00');

    const interval = parseNaturalSchedule('每隔 30 分钟查一次 App Store 审核，过审了就停', ref);
    expect(interval?.freq).toBe('every');
    expect(interval?.every).toBe('30m');
    expect(interval?.until).toBe('goal');
    expect(interval?.stopCondition).toContain('过审');

    const once = parseNaturalSchedule('仅一次 14:30 提醒我合并发布分支', ref);
    expect(once?.freq).toBe('once');
    expect(once?.time).toBe('14:30');
  });

  it('evaluates due schedules, honors notify policies, opens threads on findings, and stops when goal achieved', async () => {
    const runner = new ScheduleRunner();
    const schedules: ScheduleItem[] = [
      {
        id: 'sch-appstore',
        name: '盯 1.8.0 过审',
        prompt: '查 App Store 1.8.0 审核状态',
        freq: 'every',
        every: '30m',
        time: '30m',
        channel: 'main',
        model: 'opus',
        device: 'mac-mini',
        notify: 'found',
        until: 'goal',
        on: true,
        runs: [],
      },
      {
        id: 'sch-ci',
        name: '晨间 CI 巡检',
        prompt: '检查昨晚的 CI 失败',
        freq: 'daily',
        time: '09:00',
        channel: 'main',
        model: 'codex',
        device: 'win-desk',
        notify: 'fail',
        until: 'never',
        on: true,
        runs: [],
      },
    ];

    const t1 = new Date('2026-12-21T09:05:00');
    const tick1 = await runner.evaluateTick(schedules, t1, (s) => {
      if (s.id === 'sch-appstore') {
        return {
          status: 'ok',
          summary: '仍在审核中',
          hasFinding: false,
          goalAchieved: false,
        };
      }
      return {
        status: 'fail',
        summary: '夜间 E2E 测试有 2 项失败',
        hasFinding: true,
        requiresAction: true,
      };
    });

    expect(tick1.dueCount).toBe(2);
    const appRes1 = tick1.outcomes.find((o) => o.scheduleId === 'sch-appstore')!;
    expect(appRes1.shouldNotify).toBe(false);
    expect(appRes1.shouldDisable).toBe(false);

    const ciRes1 = tick1.outcomes.find((o) => o.scheduleId === 'sch-ci')!;
    expect(ciRes1.shouldNotify).toBe(true);
    expect(ciRes1.shouldOpenThread).toBe(true);

    // 35 minutes later: appstore interval is due again and achieves goal -> stops automatically!
    const t2 = new Date('2026-12-21T09:40:00');
    const tick2 = await runner.evaluateTick(schedules, t2, () => ({
      status: 'ok',
      summary: '1.8.0 已过审并可供发布',
      hasFinding: true,
      goalAchieved: true,
      requiresAction: false,
    }));

    expect(tick2.dueCount).toBe(1);
    expect(tick2.outcomes[0].scheduleId).toBe('sch-appstore');
    expect(tick2.outcomes[0].goalAchieved).toBe(true);
    expect(tick2.outcomes[0].shouldDisable).toBe(true);
    expect(tick2.outcomes[0].shouldNotify).toBe(true);
    expect(tick2.outcomes[0].nextRunAt).toBeNull();
  });
});

describe('8. RouterBotV1Engine End-to-End Orchestration', () => {
  it('handles small talk without opening a thread, and dispatches new demands cleanly without raw tool noise in chat', async () => {
    const engine = createRouterBotV1Engine();
    expect(engine.id).toBe('router-bot-v1');
    expect(engine.version).toBe('1.0.0');

    // A) Small talk
    const mock1 = createMockKernelContext(createPrototypeSeedState());
    await engine.onEvent(
      {
        id: 'evt-in-1',
        seq: 1,
        ts: '2026-12-21T10:30:00.000Z',
        type: 'chat.message.created',
        actor: { kind: 'user', id: 'u1', name: '你' },
        entityType: 'chat',
        entityId: 'main',
        payload: { channelId: 'main', k: 'user', text: '今天天气怎么样？' },
      },
      mock1.ctx,
    );

    expect(mock1.emittedEvents.some((e) => e.type === 'thread.created')).toBe(false);
    expect(mock1.emittedEvents.some((e) => e.type === 'chat.message.created')).toBe(true);
    expect(mock1.dispatchedJobs.length).toBe(0);

    // B) New demand
    const mock2 = createMockKernelContext(createPrototypeSeedState());
    await engine.onEvent(
      {
        id: 'evt-in-2',
        seq: 2,
        ts: '2026-12-21T10:31:00.000Z',
        type: 'chat.message.created',
        actor: { kind: 'user', id: 'u1', name: '你' },
        entityType: 'chat',
        entityId: 'main',
        payload: {
          channelId: 'main',
          k: 'user',
          text: '给移动商城加一个优惠券核销接口',
        },
      },
      mock2.ctx,
    );

    expect(mock2.emittedEvents.some((e) => e.type === 'thread.created')).toBe(true);
    expect(mock2.emittedEvents.some((e) => e.type === 'issue.created')).toBe(true);
    expect(mock2.emittedEvents.some((e) => e.type === 'session.created')).toBe(true);
    expect(
      mock2.emittedEvents.some(
        (e) => e.type === 'chat.message.created' && e.payload.k === 'dispatch',
      ),
    ).toBe(true);
    expect(mock2.dispatchedJobs.length).toBe(1);

    // Raw tool outputs landed in transcript, NOT in chat
    const transcriptEvents = mock2.emittedEvents.filter(
      (e) => e.type === 'transcript.entry.appended',
    );
    expect(transcriptEvents.length).toBeGreaterThan(0);

    const chatTexts = mock2.emittedEvents
      .filter((e) => e.type === 'chat.message.created')
      .map((e) => JSON.stringify(e.payload))
      .join('\n');
    expect(chatTexts).not.toContain('Inspecting repository structure');
    expect(chatTexts).not.toContain('orderService apps/');
    expect(chatTexts).toContain('已完成接口改造并通过 12 项测试');

    // C) Schedule tick opens thread and disables achieved goal schedule
    const mock3 = createMockKernelContext(createPrototypeSeedState());
    const snap3 = mock3.ctx.contextStore.getSnapshot();
    snap3.schedules = [
      {
        id: 'sch-goal',
        name: '盯提审',
        prompt: '查审核状态',
        freq: 'every',
        every: '15m',
        time: '15m',
        channel: 'main',
        model: 'opus',
        device: 'mac-mini',
        notify: 'found',
        until: 'goal',
        on: true,
        runs: [],
      },
    ];

    const execSpy = vi.fn(() => ({
      status: 'ok' as const,
      summary: '已过审，需发布',
      hasFinding: true,
      goalAchieved: true,
      requiresAction: true,
    }));

    const tickRes = await engine.runScheduleTick(
      mock3.ctx,
      new Date('2026-12-21T10:45:00'),
      execSpy,
    );
    expect(tickRes.dueCount).toBe(1);
    expect(mock3.emittedEvents.some((e) => e.type === 'thread.created')).toBe(true);
    expect(mock3.emittedEvents.some((e) => e.type === 'schedule.run.recorded')).toBe(true);
    expect(
      mock3.emittedEvents.some(
        (e) => e.type === 'schedule.updated' && e.payload.on === false,
      ),
    ).toBe(true);
  });

  it('filters auto-routing candidates by online Worker installed CLIs and falls back cleanly', () => {
    const claudeOnlySnap = createPrototypeSeedState();
    // Simulate a Windows workstation where ONLY claude CLI is installed on online workers
    claudeOnlySnap.devices = [
      {
        ...claudeOnlySnap.devices[1],
        id: 'win-only-claude',
        name: 'win-only-claude',
        status: 'online',
        cliProviders: ['claude'],
      },
      {
        ...claudeOnlySnap.devices[0],
        status: 'offline',
        cliProviders: ['claude', 'codex'],
      },
    ];
    claudeOnlySnap.settings.sandbox = { enabled: false };

    // Normally `debug` picks `codex` and `vision` picks `astra` (codex CLI),
    // but with only `claude` installed online, selectModelForTask MUST pick a Claude model!
    const debugPick = selectModelForTask({ snapshot: claudeOnlySnap, ruleId: 'debug' });
    expect(debugPick.cliProvider).toBe('claude');
    expect(['opus', 'sonnet', 'haiku']).toContain(debugPick.modelId);
    expect(debugPick.filteredByInstalledClis).toBe(true);
    expect(debugPick.installedCliProviders).toEqual(['claude']);
    expect(debugPick.rationale).toContain('已结合本机已安装的 claude CLI 按评测择优');

    const visionPick = selectModelForTask({ snapshot: claudeOnlySnap, ruleId: 'vision' });
    expect(visionPick.cliProvider).toBe('claude');
    expect(['opus', 'sonnet', 'haiku']).toContain(visionPick.modelId);

    // classifyIntent must also pick Claude on a Claude-only machine
    const intent = classifyIntent('帮我排查一个崩溃报错的 bug', 'main', claudeOnlySnap);
    expect(intent.kind).toBe('new_demand');
    if (intent.kind === 'new_demand') {
      expect(['opus', 'sonnet', 'haiku']).toContain(intent.modelId);
      expect(intent.modelRationale).toContain('已结合本机已安装的 claude CLI');
    }

    // When sandbox.enabled === true, global ranking is used without filtering out uninstalled CLIs
    const sandboxSnap = structuredClone(claudeOnlySnap);
    sandboxSnap.settings.sandbox = { enabled: true };
    const sandboxDebug = selectModelForTask({ snapshot: sandboxSnap, ruleId: 'debug' });
    expect(sandboxDebug.filteredByInstalledClis).toBe(false);
    expect(sandboxDebug.modelId).toBe('codex');

    // When NO online device has any matching CLI installed, fall back cleanly to global ranking
    const noCliSnap = structuredClone(claudeOnlySnap);
    noCliSnap.devices[0].cliProviders = [];
    const fallbackDebug = selectModelForTask({ snapshot: noCliSnap, ruleId: 'debug' });
    expect(fallbackDebug.filteredByInstalledClis).toBe(false);
    expect(fallbackDebug.modelId).toBe('codex');
  });

  it('emits terminal session.updated, thread.updated, and usage.logged after dispatchSessionTurn (success & fail)', async () => {
    const engine = createRouterBotV1Engine();

    // 1) Success turn with usage payload
    const mockOk = createMockKernelContext(createPrototypeSeedState());
    mockOk.setJobResult({
      jobId: 'job-ok',
      deviceId: 'win-desk',
      ok: true,
      durationMs: 2450,
      data: {
        chunks: [
          { kind: 'tool_start', callId: 'c1', verb: 'Read', arg: 'src/order.ts' },
          { kind: 'tool_end', callId: 'c1', ok: true },
          { kind: 'text', text: '接口已实现并验证通过。' },
          { kind: 'usage', input: 12000, cache: 9000, output: 800, ttft: 0.7, tps: 65 },
        ],
        text: '接口已实现并验证通过。',
        usage: {
          input: 12000,
          cache: 9000,
          output: 800,
          ttft: 0.7,
          tps: 65,
          dur: 2.45,
        },
      },
    });

    await engine.onEvent(
      {
        id: 'evt-term-ok',
        seq: 10,
        ts: '2026-12-21T15:35:00.000Z',
        type: 'chat.message.created',
        actor: { kind: 'user', id: 'u1', name: '你' },
        entityType: 'chat',
        entityId: 'main',
        payload: { channelId: 'main', k: 'user', text: '给移动商城加一个发票下载接口' },
      },
      mockOk.ctx,
    );

    const sessionDone = mockOk.emittedEvents.find((e) => e.type === 'session.updated');
    expect(sessionDone).toBeDefined();
    expect(sessionDone?.payload.status).toBe('done');
    expect(sessionDone?.payload.state).toBe('已完成');
    expect(sessionDone?.payload.tokens).toBe('12.8K');

    const threadDone = mockOk.emittedEvents.find((e) => e.type === 'thread.updated');
    expect(threadDone).toBeDefined();
    expect(threadDone?.payload.status).toBe('done');
    expect(threadDone?.payload.progress).toBe(1);
    expect(threadDone?.payload.tokens).toBe('12.8K');
    expect(threadDone?.payload.cache).toBe('75%');

    const usageEvt = mockOk.emittedEvents.find((e) => e.type === 'usage.logged');
    expect(usageEvt).toBeDefined();
    expect(usageEvt?.payload.input).toBe(12000);
    expect(usageEvt?.payload.cache).toBe(9000);
    expect(usageEvt?.payload.output).toBe(800);
    expect(usageEvt?.payload.ok).toBe(true);
    expect(typeof usageEvt?.payload.cost).toBe('number');
    expect((usageEvt?.payload.cost as number)).toBeGreaterThan(0);

    // 2) Failed turn must NOT leave session/thread stuck in `run`
    const mockFail = createMockKernelContext(createPrototypeSeedState());
    mockFail.setJobResult({
      jobId: 'job-fail',
      deviceId: 'win-desk',
      ok: false,
      error: 'CLI claude 执行超时',
      data: { chunks: [] },
    });

    await engine.onEvent(
      {
        id: 'evt-term-fail',
        seq: 11,
        ts: '2026-12-21T15:36:00.000Z',
        type: 'chat.message.created',
        actor: { kind: 'user', id: 'u1', name: '你' },
        entityType: 'chat',
        entityId: 'main',
        payload: { channelId: 'main', k: 'user', text: '给移动商城加一个积分兑换接口' },
      },
      mockFail.ctx,
    );

    const sessionFail = mockFail.emittedEvents.find((e) => e.type === 'session.updated');
    expect(sessionFail).toBeDefined();
    expect(sessionFail?.payload.status).toBe('fail');
    expect(sessionFail?.payload.state).toBe('执行失败');

    const threadFail = mockFail.emittedEvents.find((e) => e.type === 'thread.updated');
    expect(threadFail).toBeDefined();
    expect(threadFail?.payload.status).toBe('fail');
  });
});
