import { describe, expect, it } from 'vitest';
import {
  CanonicalEventSchema,
  ChatMessageSchema,
  CliAccountStatusSchema,
  CliStreamChunkSchema,
  CliTurnAttachmentSchema,
  CliTurnRequestSchema,
  CreateProjectRequestSchema,
  CreateSessionRequestSchema,
  DYNAMICODE_VERSION,
  DeviceNodeSchema,
  DiskVolumeSchema,
  IssueCommentSchema,
  IssueSchema,
  MessageAttachmentSchema,
  ModelBenchmarkSchema,
  ModelDefinitionSchema,
  ProjectSchema,
  ReasoningEffortSchema,
  ReleaseStateSchema,
  ResolveAskRequestSchema,
  SendChatMessageRequestSchema,
  SessionSchema,
  TranscriptItemSchema,
  TurnPhaseSchema,
  UpdateSettingsRequestSchema,
  WorkerRpcMessageSchema,
  WorkspaceSnapshotSchema,
  WsClientMessageSchema,
  WsServerMessageSchema,
  calculateRequestCost,
  createEmptySeedState,
  createInitialWorkspaceState,
} from '../src/index.js';

describe('@dynamic/protocol', () => {
  it('validates createInitialWorkspaceState() / createEmptySeedState() with ZERO fake models or benchmarks', () => {
    const raw = createInitialWorkspaceState();
    const parsed = WorkspaceSnapshotSchema.parse(raw);

    expect(parsed.mode).toBe('empty');
    expect(parsed.vendors).toHaveLength(0);
    expect(parsed.models).toHaveLength(0);
    expect(Object.keys(parsed.modelPrices)).toHaveLength(0);
    expect(Object.keys(parsed.modelPerf)).toHaveLength(0);
    expect(parsed.quotas).toHaveLength(0);
    expect(Object.keys(parsed.benchmarks)).toHaveLength(0);
    expect(parsed.benchmarkDomains).toHaveLength(8);
    const allWiredBenchIds = parsed.benchmarkDomains.flatMap((d) => d.benchmarks);
    for (const id of [
      'swe',
      'swe-bash',
      'swe-multilingual',
      'swe-multimodal',
      'lcb',
      'livebench-reasoning',
      'livebench-math',
      'livebench-language',
      'livebench-agent',
      'livebench-data',
      'livebench-design',
      'livebench-research',
      'arena-vision',
      'arena-math',
      'arena-long',
    ]) {
      expect(allWiredBenchIds).toContain(id);
    }
    expect(parsed.benchmarkSources.map((s) => s.id)).toEqual([
      'swebench',
      'livebench',
      'lmarena',
      'openrouter',
      'mainbot',
    ]);

    expect(parsed.integrations.map((i) => i.id)).toEqual(['github', 'gh-actions']);
    expect(parsed.integrations.every((i) => !i.on)).toBe(true);

    expect(parsed.channels).toHaveLength(1);
    expect(parsed.channels[0].id).toBe('main');
    expect(parsed.bots.main.workStyle.model).toBe('');
    expect(parsed.chatMessages.main[1]).toMatchObject({
      k: 'bot',
      text: '欢迎使用 Dynamicode。直接告诉我你想做什么，我会为你开线程并调度合适的模型与设备。',
    });

    expect(parsed.projects).toHaveLength(0);
    expect(parsed.threads).toHaveLength(0);
    expect(parsed.sessions).toHaveLength(0);
    expect(Object.keys(parsed.transcripts)).toHaveLength(0);
    expect(parsed.asks).toHaveLength(0);
    expect(parsed.issues).toHaveLength(0);
    expect(parsed.triage).toHaveLength(0);
    expect(parsed.schedules).toHaveLength(0);
    expect(Object.keys(parsed.reviews)).toHaveLength(0);
    expect(Object.keys(parsed.ciRuns)).toHaveLength(0);
    expect(parsed.protoPages).toHaveLength(0);
    expect(parsed.designSystems).toHaveLength(0);
    expect(parsed.devices).toHaveLength(0);
    expect(parsed.cliAccounts).toEqual([]);
    expect(parsed.usageLogs).toHaveLength(0);

    expect(Object.keys(parsed.routingRules)).toEqual([
      'backend',
      'front',
      'debug',
      'vision',
      'research',
    ]);
    for (const rule of Object.values(parsed.routingRules)) {
      expect(rule.manualModel).toBe('auto');
      expect(Object.values(rule.weights).reduce((a, b) => a + b, 0)).toBe(100);
      // Only benchmarks the app fetches: unknown ones score every model 0
      for (const id of Object.keys(rule.weights)) {
        expect(id).toMatch(/^(lcb|livebench-(agent|design|research|data)|arena-(vision|long))$/);
        expect(allWiredBenchIds).toContain(id);
      }
    }

    expect(DYNAMICODE_VERSION).toBe('0.1.12');
    expect(parsed.settings.mainModel).toBe('');
    expect(parsed.settings.mainEffort).toBe('medium');
    expect(parsed.settings.release.downloadMirror).toBe('auto');
    expect(parsed.settings.hiddenAgents).toEqual([]);
    expect(parsed.settings.hiddenModels).toEqual([]);
    expect(parsed.settings.review.model).toBe('');
    expect(parsed.settings.benchmarks.updatedAt).toBe('');
    expect(parsed.settings.accounts).toEqual({
      claude: false,
      codex: false,
      antigravity: false,
      github: false,
    });
    expect('sandbox' in parsed.settings).toBe(false);
    expect(parsed.release.repo).toBe('A1mL3ssNoob/Dynamicode');
    expect(parsed.release.currentVersion).toBe('0.1.12');
    expect(parsed.release.releases[0].notes).toContain('Dynamicode v0.1.12');
    expect(parsed.release.devBuild.ver).toBe('0.1.12-dev');

    const liveRelease = ReleaseStateSchema.parse({
      ...parsed.release,
      phase: 'ready',
      lastCheckedAt: '2026-12-21T08:40:00.000Z',
      availableVersion: '0.2.0',
      availableTag: 'v0.2.0',
      availableUrl: 'https://github.com/A1mL3ssNoob/Dynamicode/releases/tag/v0.2.0',
      availableAssetName: 'Dynamicode_0.2.0_x64-setup.exe',
      availableAssetSize: 42_000_000,
      availableDownloadUrl:
        'https://github.com/A1mL3ssNoob/Dynamicode/releases/download/v0.2.0/Dynamicode_0.2.0_x64-setup.exe',
      availableSha256: 'a'.repeat(64),
      availableHotAssetName: 'dynamicode-hot-0.2.0-win32-x64.tar.gz',
      availableHotAssetSize: 12_000_000,
      availableHotDownloadUrl:
        'https://github.com/A1mL3ssNoob/Dynamicode/releases/download/v0.2.0/dynamicode-hot-0.2.0-win32-x64.tar.gz',
      availableHotSha256: 'b'.repeat(64),
      updateKind: 'hot',
      downloadedPath: 'C:/Users/dev/.dynamic/updates/Dynamicode_0.2.0_x64-setup.exe',
      downloadProgress: 1,
      downloadSpeedBps: 5_242_880,
      downloadedBytes: 12_000_000,
      downloadTotalBytes: 12_000_000,
      activeDownloadSource: 'direct',
      error: null,
    });
    expect(liveRelease.phase).toBe('ready');
    expect(liveRelease.downloadProgress).toBe(1);
    expect(liveRelease.updateKind).toBe('hot');
    expect(liveRelease.downloadSpeedBps).toBe(5_242_880);
    expect(liveRelease.activeDownloadSource).toBe('direct');
  });

  it('returns isolated deep copies from createEmptySeedState()', () => {
    const a = createEmptySeedState();
    const b = createInitialWorkspaceState();
    a.channels.pop();
    a.settings.mainModel = 'anthropic/claude-sonnet-4';
    expect(b.channels).toHaveLength(1);
    expect(b.settings.mainModel).toBe('');
  });

  it('validates antigravity provider, ReasoningEffort, DiskVolume, redacted thinking, and calculateRequestCost', () => {
    expect(ReasoningEffortSchema.options).toEqual(['none', 'low', 'medium', 'high', 'xhigh', 'max']);

    const acct = CliAccountStatusSchema.parse({
      provider: 'antigravity',
      cliName: 'Antigravity CLI',
      installed: true,
      authenticated: true,
      accountLabel: 'user@example.com',
      planTier: 'ultra',
      version: '1.2.0',
      checkedAt: '2026-12-21T09:00:00.000Z',
    });
    expect(acct.provider).toBe('antigravity');

    const vol = DiskVolumeSchema.parse({
      mount: 'D:\\',
      label: 'Data',
      usedGb: 320.5,
      totalGb: 1000,
    });
    const device = DeviceNodeSchema.parse({
      id: 'dev-1',
      name: 't9er-laptop',
      role: 'Worker',
      icon: 'laptop',
      os: 'windows',
      osVersion: 'Windows 11',
      arch: 'x64',
      status: 'online',
      tailscaleIp: '100.64.0.10',
      latency: '1 ms',
      cpu: 18,
      mem: [12, 32],
      disk: [320.5, 1000],
      diskVolumes: [vol],
      capabilities: ['claude', 'antigravity'],
      tools: ['gh', 'git'],
      cliProviders: ['claude', 'antigravity'],
      cliAccounts: [acct],
      repos: [],
      uptime: '2h',
    });
    expect(device.diskVolumes).toHaveLength(1);

    const model = ModelDefinitionSchema.parse({
      id: 'anthropic/claude-sonnet-4',
      vendor: 'anthropic',
      name: 'Claude Sonnet 4',
      note: 'OpenRouter live catalog',
      cliModelId: 'claude-sonnet-4-20250514',
      contextWindow: 200000,
      source: 'openrouter',
      supportedEfforts: ['low', 'medium', 'high', 'max'],
    });
    expect(model.supportedEfforts).toContain('max');

    const bench = ModelBenchmarkSchema.parse({
      id: 'swe',
      name: 'SWE-bench Verified',
      what: '真实开源仓库 issue 修复',
      src: 'swebench.com',
      unit: '%',
      scores: { 'anthropic/claude-sonnet-4': 72.7 },
      sourceUrl: 'https://www.swebench.com/',
      fetchedAt: '2026-12-21T09:00:00.000Z',
      verified: true,
      cohort: 'Verified',
    });
    expect(bench.verified).toBe(true);
    expect(bench.cohort).toBe('Verified');

    const redactedThink = TranscriptItemSchema.parse({
      id: 'th-1',
      k: 'think',
      secs: 4,
      text: '',
      redacted: true,
    });
    expect(redactedThink.k === 'think' && redactedThink.redacted).toBe(true);

    const failedTool = TranscriptItemSchema.parse({
      id: 'tl-1',
      k: 'tool',
      verb: 'Run',
      arg: 'pnpm test',
      ok: false,
    });
    expect(failedTool.k === 'tool' && failedTool.ok).toBe(false);

    const sessWithResume = SessionSchema.parse({
      id: 'S-1',
      title: 'Resume Session',
      model: 'anthropic/claude-sonnet-4',
      device: 'dev-1',
      status: 'run',
      time: '刚刚',
      state: '执行中',
      providerSessionId: 'cli-sess-abc123',
      cwd: 'D:/Dynamic',
    });
    expect(sessWithResume.providerSessionId).toBe('cli-sess-abc123');
    expect(sessWithResume.cwd).toBe('D:/Dynamic');

    const imgAtt = MessageAttachmentSchema.parse({
      id: 'att-1',
      kind: 'image',
      name: 'screenshot.png',
      mimeType: 'image/png',
      size: 2048,
      url: '/api/attachments/att-1',
      path: 'C:/Users/dev/.dynamic/attachments/att-1.png',
    });
    const chatUserMsg = ChatMessageSchema.parse({
      id: 'm-1',
      k: 'user',
      time: '01:20',
      text: '',
      attachments: [imgAtt],
    });
    expect(chatUserMsg.k === 'user' && chatUserMsg.attachments?.[0]?.name).toBe('screenshot.png');

    const trUserMsg = TranscriptItemSchema.parse({
      id: 'tr-u1',
      k: 'user',
      text: '',
      attachments: [imgAtt],
    });
    expect(trUserMsg.k === 'user' && trUserMsg.attachments).toHaveLength(1);

    const projWithPath = ProjectSchema.parse({
      id: 'p-1',
      name: 'Dynamicode',
      repo: 'A1mL3ssNoob/Dynamicode',
      localPath: 'D:/Dynamic',
      ds: null,
      frame: 'web',
      features: [],
    });
    expect(projWithPath.localPath).toBe('D:/Dynamic');

    const cliAtt = CliTurnAttachmentSchema.parse({ ...imgAtt, dataBase64: 'iVBORw0KGgo=' });
    expect(cliAtt.dataBase64).toBe('iVBORw0KGgo=');
    expect(SendChatMessageRequestSchema.parse({ text: '', attachments: [imgAtt] }).attachments).toHaveLength(1);
    expect(CreateProjectRequestSchema.parse({ name: 'Demo', localPath: 'D:/Demo' }).localPath).toBe('D:/Demo');
    expect(
      CreateSessionRequestSchema.parse({
        prompt: '',
        attachments: [imgAtt],
        model: 'anthropic/claude-sonnet-4',
        device: 'dev-1',
        cwd: 'D:/Demo',
      }).cwd,
    ).toBe('D:/Demo');

    const cost = calculateRequestCost(
      'anthropic/claude-sonnet-4',
      100_000,
      50_000,
      10_000,
      {
        'anthropic/claude-sonnet-4': {
          modelId: 'anthropic/claude-sonnet-4',
          inputPerM: 3,
          cacheReadPerM: 0.3,
          outputPerM: 15,
        },
      },
    );
    expect(cost).toBeCloseTo(0.315, 6);
    expect(calculateRequestCost('unknown', 1000, 0, 100)).toBe(0);
  });

  it('validates CanonicalEvent, CLI with effort & redacted thinking, Worker RPC, IssueComment, and WS envelopes', () => {
    const event = CanonicalEventSchema.parse({
      id: 'evt_1',
      seq: 1,
      ts: '2026-12-21T09:10:00.000Z',
      type: 'catalog.synced',
      actor: { kind: 'system', id: 'hub' },
      entityType: 'catalog',
      entityId: 'workspace',
      payload: { models: [], cliAccounts: [] },
    });
    expect(event.type).toBe('catalog.synced');

    const cliReq = CliTurnRequestSchema.parse({
      sessionId: 'S-1',
      provider: 'antigravity',
      model: 'google/gemini-2.5-pro',
      effort: 'xhigh',
      prompt: 'Fix lint errors',
      cwd: 'D:/Dynamic',
      sandbox: 'workspace-write',
    });
    expect(cliReq.effort).toBe('xhigh');

    const thinkingChunk = CliStreamChunkSchema.parse({
      kind: 'thinking',
      text: '',
      secs: 3,
      redacted: true,
    });
    expect(thinkingChunk.kind === 'thinking' && thinkingChunk.redacted).toBe(true);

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
      sessionId: 'S-1',
      chunk,
    });
    expect(rpc.kind).toBe('rpc.job.chunk');

    const serverMsg = WsServerMessageSchema.parse({
      type: 'ws:event',
      event,
    });
    expect(serverMsg.type).toBe('ws:event');

    expect(TurnPhaseSchema.options).toEqual([
      'queued',
      'connecting',
      'waiting_model',
      'thinking',
      'tool_calling',
      'streaming',
      'completed',
      'failed',
      'aborted',
    ]);
    const turnStatusMsg = WsServerMessageSchema.parse({
      type: 'ws:turn.status',
      sessionId: 'S-1',
      channelId: 'main',
      phase: 'waiting_model',
      detail: '等待模型首字响应',
      model: 'anthropic/claude-sonnet-4',
      effort: 'high',
      startedAt: '2026-12-21T10:25:00.000Z',
      updatedAt: '2026-12-21T10:25:01.000Z',
    });
    expect(turnStatusMsg.type).toBe('ws:turn.status');

    const telemetryMsg = WsServerMessageSchema.parse({
      type: 'ws:device.telemetry',
      deviceId: 'dev-1',
      cpu: 24.5,
      mem: [12.3, 32],
      disk: [400, 1000],
      diskVolumes: [{ mount: 'C:', usedGb: 120, totalGb: 256 }],
      latency: 4,
      ts: '2026-12-21T13:15:00.000Z',
    });
    expect(telemetryMsg.type).toBe('ws:device.telemetry');

    const clientMsg = WsClientMessageSchema.parse({
      type: 'ws:subscribe',
      sinceSeq: 0,
    });
    expect(clientMsg.type).toBe('ws:subscribe');

    const ptyExitClientMsg = WsClientMessageSchema.parse({
      type: 'ws:terminal.exit',
      ptyId: 'pty-1',
      deviceId: 'dev-1',
      exitCode: 0,
    });
    expect(ptyExitClientMsg.type).toBe('ws:terminal.exit');

    const resolveAsk = ResolveAskRequestSchema.parse({
      decision: 'approve',
      note: 'LGTM',
    });
    expect(resolveAsk.decision).toBe('approve');

    const patch = UpdateSettingsRequestSchema.parse({
      mainModel: 'anthropic/claude-sonnet-4',
      mainEffort: 'max',
      hiddenAgents: ['codex'],
      hiddenModels: ['anthropic/claude-haiku-3.5'],
    });
    expect(patch.mainEffort).toBe('max');

    const comment = IssueCommentSchema.parse({
      id: 'cmt-1',
      author: '你',
      time: '15:30',
      text: '优先处理移动端缓存',
    });
    const issueWithComments = IssueSchema.parse({
      id: 'DYN-1',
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
        ts: '2026-12-21T00:00:00Z',
        type: 'unknown.event',
        actor: { kind: 'user', id: 'owner' },
        entityType: 'chat',
        entityId: 'main',
        payload: {},
      }),
    ).toThrow();
  });
});
