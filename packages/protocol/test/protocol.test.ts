import { describe, expect, it } from 'vitest';
import {
  CanonicalEventSchema,
  CliStreamChunkSchema,
  CliTurnRequestSchema,
  IssueCommentSchema,
  IssueSchema,
  ResolveAskRequestSchema,
  UpdateSettingsRequestSchema,
  WorkerRpcMessageSchema,
  WorkspaceSnapshotSchema,
  WsClientMessageSchema,
  WsServerMessageSchema,
  createEmptySeedState,
  createPrototypeSeedState,
} from '../src/index.js';

describe('@dynamic/protocol', () => {
  it('validates createPrototypeSeedState() against WorkspaceSnapshotSchema with 100% prototype coverage', () => {
    const raw = createPrototypeSeedState();
    const parsed = WorkspaceSnapshotSchema.parse(raw);

    expect(parsed.mode).toBe('prototype');
    expect(parsed.vendors).toHaveLength(3);
    expect(parsed.models).toHaveLength(10);
    expect(Object.keys(parsed.modelPrices)).toHaveLength(10);
    expect(Object.keys(parsed.modelPerf)).toHaveLength(10);
    expect(parsed.botPresets).toHaveLength(6);
    expect(parsed.devices).toHaveLength(4);
    expect(parsed.projects).toHaveLength(5);
    expect(parsed.designSystems).toHaveLength(4);
    expect(parsed.protoPages).toHaveLength(16);
    expect(parsed.channels).toHaveLength(7);
    expect(Object.keys(parsed.bots)).toHaveLength(7);
    expect(Object.keys(parsed.chatMessages)).toHaveLength(7);
    expect(parsed.threads).toHaveLength(8);
    expect(Object.keys(parsed.dispatchBriefs)).toHaveLength(4);
    expect(Object.keys(parsed.timelines)).toHaveLength(4);
    expect(parsed.sessions).toHaveLength(9);
    expect(Object.keys(parsed.transcripts)).toHaveLength(9);
    expect(parsed.asks).toHaveLength(4);
    expect(parsed.asks.map((a) => a.kind).sort()).toEqual(['decide', 'login', 'merge', 'secret']);
    expect(Object.keys(parsed.handoffs)).toHaveLength(2);
    expect(parsed.issues).toHaveLength(18);
    expect(parsed.triage).toHaveLength(3);
    expect(parsed.schedules).toHaveLength(5);
    expect(Object.keys(parsed.ciRuns)).toHaveLength(2);
    expect(Object.keys(parsed.reviews)).toHaveLength(5);
    expect(parsed.integrations).toHaveLength(12);
    expect(parsed.quotas).toHaveLength(3);
    expect(parsed.hourlyTokensK).toHaveLength(24);
    expect(parsed.usageLogs).toHaveLength(48);
    expect(Object.keys(parsed.benchmarks)).toHaveLength(13);
    let totalBenchmarkCells = 0;
    for (const bench of Object.values(parsed.benchmarks)) {
      const count = Object.keys(bench.scores).length;
      expect(count).toBeGreaterThanOrEqual(5);
      expect(count).toBeLessThanOrEqual(10);
      totalBenchmarkCells += count;
    }
    // Unmeasured minor-model cells stay blank rather than being fabricated (13 * 10 = 130 max)
    expect(totalBenchmarkCells).toBeLessThan(13 * 10);
    expect(13 * 10 - totalBenchmarkCells).toBeGreaterThanOrEqual(15);
    expect(parsed.benchmarkDomains).toHaveLength(8);
    expect(parsed.benchmarkSources).toHaveLength(4);
    expect(Object.keys(parsed.routingRules)).toHaveLength(5);
    expect(parsed.routingRules.backend.strategy).toBe('strongest');
    expect(parsed.routingRules.research.strategy).toBe('balanced');
    expect(parsed.release.currentVersion).toBe('0.9.3');
    expect(parsed.release.availableVersion).toBe('0.9.4');
    expect(parsed.release.releases).toHaveLength(4);
    expect(parsed.settings.sandbox?.enabled).toBe(false);

    const patch = UpdateSettingsRequestSchema.parse({ sandbox: { enabled: true } });
    expect(patch.sandbox?.enabled).toBe(true);
  });

  it('validates createEmptySeedState() against WorkspaceSnapshotSchema cleanly', () => {
    const raw = createEmptySeedState();
    const parsed = WorkspaceSnapshotSchema.parse(raw);

    expect(parsed.mode).toBe('empty');
    expect(parsed.channels).toHaveLength(1);
    expect(parsed.channels[0].id).toBe('main');
    expect(parsed.projects).toHaveLength(0);
    expect(parsed.threads).toHaveLength(0);
    expect(parsed.asks).toHaveLength(0);
    expect(parsed.issues).toHaveLength(0);
    expect(parsed.triage).toHaveLength(0);
    expect(parsed.schedules).toHaveLength(0);
    expect(parsed.protoPages).toHaveLength(0);
    expect(parsed.designSystems).toHaveLength(0);
    expect(Object.keys(parsed.reviews)).toHaveLength(0);
    expect(Object.keys(parsed.ciRuns)).toHaveLength(0);
    expect(parsed.devices).toHaveLength(0);
    expect(parsed.usageLogs).toHaveLength(0);
    expect(parsed.chatMessages.main[1]).toMatchObject({
      k: 'bot',
      text: '欢迎使用 Dynamicode。直接告诉我你想做什么，我会为你开线程并调度合适的模型与设备。',
    });
    expect(parsed.release.releases[0].notes).toContain('Dynamicode v1 初始版本');
    expect(parsed.settings.accounts).toEqual({
      claude: false,
      chatgpt: false,
      gemini: false,
      github: false,
    });
    expect(parsed.models).toHaveLength(10);
    expect(Object.keys(parsed.benchmarks)).toHaveLength(13);
    expect(Object.keys(parsed.routingRules)).toHaveLength(5);
  });

  it('returns isolated deep copies from seed builders', () => {
    const a = createPrototypeSeedState();
    const b = createPrototypeSeedState();
    a.projects.pop();
    a.settings.mainModel = 'sonnet';
    expect(b.projects).toHaveLength(5);
    expect(b.settings.mainModel).toBe('opus');
  });

  it('validates CanonicalEvent, CLI, Worker RPC, and WebSocket envelopes', () => {
    const event = CanonicalEventSchema.parse({
      id: 'evt_1',
      seq: 1,
      ts: '2026-12-20T19:10:00.000Z',
      type: 'chat.message.created',
      actor: { kind: 'user', id: 'owner' },
      entityType: 'chat',
      entityId: 'main',
      payload: { text: '帮我修复登录页圆角' },
    });
    expect(event.seq).toBe(1);

    const cliReq = CliTurnRequestSchema.parse({
      sessionId: 'S-201',
      provider: 'codex',
      model: 'codex',
      prompt: 'Fix lint errors',
      cwd: 'D:/Dynamic',
      sandbox: 'workspace-write',
    });
    expect(cliReq.sandbox).toBe('workspace-write');

    const chunk = CliStreamChunkSchema.parse({
      kind: 'tool_start',
      callId: 'call_1',
      verb: 'Run',
      arg: 'pnpm test',
    });
    expect(chunk.kind).toBe('tool_start');

    const rpc = WorkerRpcMessageSchema.parse({
      kind: 'rpc.job.chunk',
      jobId: 'job_1',
      sessionId: 'S-201',
      chunk,
    });
    expect(rpc.kind).toBe('rpc.job.chunk');

    const serverMsg = WsServerMessageSchema.parse({
      type: 'ws:event',
      event,
    });
    expect(serverMsg.type).toBe('ws:event');

    const clientMsg = WsClientMessageSchema.parse({
      type: 'ws:subscribe',
      sinceSeq: 0,
    });
    expect(clientMsg.type).toBe('ws:subscribe');

    const resolveAsk = ResolveAskRequestSchema.parse({
      decision: 'approve',
      note: 'LGTM',
    });
    expect(resolveAsk.decision).toBe('approve');

    const comment = IssueCommentSchema.parse({
      id: 'cmt-1',
      author: '你',
      time: '15:30',
      text: '优先处理移动端缓存',
    });
    const issueWithComments = IssueSchema.parse({
      id: 'DYN-200',
      title: '测试评论字段',
      project: 'default',
      status: 'todo',
      pri: 2,
      who: null,
      labels: ['feat'],
      created: '刚刚',
      updated: '刚刚',
      from: '你',
      comments: [comment],
    });
    expect(issueWithComments.comments).toHaveLength(1);

    expect(() =>
      CanonicalEventSchema.parse({
        id: 'bad',
        seq: -1,
        ts: '2026-12-20T00:00:00Z',
        type: 'unknown.event',
        actor: { kind: 'user', id: 'owner' },
        entityType: 'chat',
        entityId: 'main',
        payload: {},
      }),
    ).toThrow();
  });
});
