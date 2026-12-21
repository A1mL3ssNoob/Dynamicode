import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  WorkspaceSnapshotSchema,
  type CanonicalEvent,
  type CliAccountStatus,
  type EventActor,
  type HandoffPacket,
  type ModelBenchmark,
  type OrchestratorEngine,
  type UiEmission,
} from '@dynamic/protocol';
import {
  EventStore,
  KernelEventBus,
  KernelHost,
  applyEvent,
  backupDatabase,
  ensureKernelDirectories,
  rebuildProjection,
  resolveKernelConfig,
} from '../src/index.js';

const USER_ACTOR: EventActor = { kind: 'user', id: 'u-1', name: '你' };
const BOT_ACTOR: EventActor = { kind: 'bot', id: 'main', name: '主 Bot' };
const SYSTEM_ACTOR: EventActor = { kind: 'system', id: 'kernel', name: 'Dynamicode Kernel' };

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup contention on Windows
    }
  }
});

describe('Kernel Config & Side-by-Side Stable/Dev Isolation', () => {
  it('resolves isolated defaults for stable vs dev channels', () => {
    const fakeHome = path.resolve(os.tmpdir(), 'dynamic-fake-home');
    const stable = resolveKernelConfig({}, {}, fakeHome);
    const dev = resolveKernelConfig({}, { DYNAMIC_CHANNEL: 'dev' }, fakeHome);

    expect(stable.channel).toBe('stable');
    expect(stable.port).toBe(5173);
    expect(stable.serviceName).toBe('dynamic');
    expect(stable.homeDir).toBe(path.join(fakeHome, '.dynamic'));
    expect(stable.dbPath).toBe(path.join(fakeHome, '.dynamic', 'dynamic.db'));
    expect(stable.seedMode).toBe('empty');

    expect(dev.channel).toBe('dev');
    expect(dev.port).toBe(5174);
    expect(dev.serviceName).toBe('dynamic-dev');
    expect(dev.homeDir).toBe(path.join(fakeHome, '.dynamic-dev'));
    expect(dev.dbPath).toBe(path.join(fakeHome, '.dynamic-dev', 'dynamic.db'));
    expect(dev.seedMode).toBe('empty');

    expect(stable.homeDir).not.toBe(dev.homeDir);
    expect(stable.port).not.toBe(dev.port);
    expect(stable.serviceName).not.toBe(dev.serviceName);
  });

  it('respects DYNAMIC_HOME, DYNAMIC_PORT, DYNAMIC_SERVICE_NAME, and rejects removed prototype seed mode', () => {
    const fakeHome = path.resolve(os.tmpdir(), 'dynamic-env-home');
    const cfg = resolveKernelConfig(
      {},
      {
        DYNAMIC_CHANNEL: 'dev',
        DYNAMIC_HOME: '~/custom-dynamic-dev',
        DYNAMIC_PORT: '6180',
        DYNAMIC_SERVICE_NAME: 'my-ade-dev',
        DYNAMIC_SEED_MODE: 'empty',
      },
      fakeHome,
    );

    expect(cfg.homeDir).toBe(path.join(fakeHome, 'custom-dynamic-dev'));
    expect(cfg.dbPath).toBe(path.join(fakeHome, 'custom-dynamic-dev', 'dynamic.db'));
    expect(cfg.port).toBe(6180);
    expect(cfg.serviceName).toBe('my-ade-dev');
    expect(cfg.seedMode).toBe('empty');

    expect(() =>
      resolveKernelConfig({}, { DYNAMIC_SEED_MODE: 'prototype' }, fakeHome),
    ).toThrow(/Invalid DYNAMIC_SEED_MODE/);
  });

  it('creates directories and performs pre-migration SQLite backups on disk', () => {
    const tmp = makeTempDir('dynamic-kernel-cfg-');
    const cfg = resolveKernelConfig({
      channel: 'dev',
      homeDir: path.join(tmp, 'ade-dev'),
    });
    ensureKernelDirectories(cfg);
    expect(fs.existsSync(cfg.homeDir)).toBe(true);
    expect(fs.existsSync(cfg.backupsDir)).toBe(true);

    const store = new EventStore({ dbPath: cfg.dbPath, backupsDir: cfg.backupsDir });
    store.append({
      type: 'chat.message.created',
      actor: USER_ACTOR,
      entityType: 'chat',
      entityId: 'main',
      payload: { k: 'user', text: 'persist test' },
    });
    store.close();

    const backupPath = backupDatabase(cfg.dbPath, {
      backupsDir: cfg.backupsDir,
      label: 'pre-migrate',
    });
    expect(backupPath).not.toBeNull();
    expect(fs.existsSync(backupPath!)).toBe(true);
    expect(backupDatabase(':memory:')).toBeNull();
  });
});

describe('EventStore (node:sqlite)', () => {
  it('appends events, queries since seq, stores snapshots, and encrypts secrets in kv_meta', () => {
    const store = new EventStore(':memory:');
    try {
      expect(store.getHeadSeq()).toBe(0);

      const e1 = store.append({
        type: 'project.created',
        actor: USER_ACTOR,
        entityType: 'project',
        entityId: 'proj-alpha',
        payload: { name: 'Alpha', repo: 'you/alpha' },
      });
      const e2 = store.append({
        type: 'channel.created',
        actor: USER_ACTOR,
        entityType: 'channel',
        entityId: 'ch-alpha',
        payload: { name: 'Alpha 频道', project: 'proj-alpha' },
      });

      expect(e1.seq).toBe(1);
      expect(e2.seq).toBe(2);
      expect(store.getHeadSeq()).toBe(2);
      expect(store.listAll()).toHaveLength(2);
      expect(store.listSince(1)).toHaveLength(1);
      expect(store.listSince(1)[0].id).toBe(e2.id);
      expect(store.listSince(0, 1)).toHaveLength(1);
      expect(store.listByEntity('project', 'proj-alpha')).toHaveLength(1);

      store.setSecret('REDIS_URL', 'redis://127.0.0.1:6379/0');
      const rawMeta = store.getMeta('secret:REDIS_URL');
      expect(rawMeta).not.toBeNull();
      expect(rawMeta).not.toContain('redis://127.0.0.1:6379/0');
      expect(store.getSecret('REDIS_URL')).toBe('redis://127.0.0.1:6379/0');
      expect(store.listSecretKeys()).toEqual(['REDIS_URL']);
      store.deleteSecret('REDIS_URL');
      expect(store.getSecret('REDIS_URL')).toBeNull();

      store.clearAll();
      expect(store.getHeadSeq()).toBe(0);
      expect(store.listAll()).toHaveLength(0);
    } finally {
      store.close();
    }
  });
});

describe('Projection Determinism & Full Domain Coverage', () => {
  it('builds full workspace via canonical events and reproduces identical state after dropping snapshot and replaying', async () => {
    const host = new KernelHost({
      config: { dbPath: ':memory:' },
    });

    try {
      // 0. Sync real authenticated catalog first
      const cliAccounts: CliAccountStatus[] = [
        {
          provider: 'claude',
          cliName: 'claude',
          installed: true,
          authenticated: true,
          accountLabel: 'dev@example.com',
          planTier: 'max_5x',
          version: '2.1.0',
          checkedAt: '2026-12-21T10:00:00.000Z',
        },
        {
          provider: 'github',
          cliName: 'gh',
          installed: true,
          authenticated: true,
          accountLabel: 'octocat',
          version: '2.65.0',
          checkedAt: '2026-12-21T10:00:00.000Z',
        },
      ];
      await host.commitEvent({
        type: 'catalog.synced',
        actor: SYSTEM_ACTOR,
        entityType: 'catalog',
        entityId: 'catalog',
        payload: {
          vendors: [{ id: 'anthropic', name: 'Anthropic' }],
          models: [
            {
              id: 'anthropic/claude-sonnet-4.5',
              vendor: 'anthropic',
              name: 'Claude Sonnet 4.5',
              note: 'Anthropic 官方模型',
              cliModelId: 'claude-sonnet-4-5',
              contextWindow: 200000,
              source: 'https://openrouter.ai/api/v1/models',
            },
            {
              id: 'anthropic/claude-opus-4.5',
              vendor: 'anthropic',
              name: 'Claude Opus 4.5',
              note: 'Anthropic 旗舰模型',
              cliModelId: 'claude-opus-4-5',
              contextWindow: 200000,
              source: 'https://openrouter.ai/api/v1/models',
            },
          ],
          modelPrices: {
            'anthropic/claude-sonnet-4.5': {
              modelId: 'anthropic/claude-sonnet-4.5',
              inputPerM: 3,
              cacheReadPerM: 0.3,
              outputPerM: 15,
            },
            'anthropic/claude-opus-4.5': {
              modelId: 'anthropic/claude-opus-4.5',
              inputPerM: 15,
              cacheReadPerM: 1.5,
              outputPerM: 75,
            },
          },
          cliAccounts,
          mode: 'live',
        },
      });

      // 1. Project, Design System, Channel, Bot & Chat
      await host.commitEvent({
        type: 'design-system.created',
        actor: USER_ACTOR,
        entityType: 'design-system',
        entityId: 'ds-base',
        payload: { name: '基础规范', ver: 'v1.0', platform: 'Web' },
      });
      await host.commitEvent({
        type: 'design-system.created',
        actor: USER_ACTOR,
        entityType: 'design-system',
        entityId: 'ds-lab',
        payload: { duplicateFromId: 'ds-base', name: 'Lab 规范' },
      });
      await host.commitEvent({
        type: 'design-system.updated',
        actor: USER_ACTOR,
        entityType: 'design-system',
        entityId: 'ds-lab',
        payload: { tokens: { radius: 10 } },
      });
      await host.commitEvent({
        type: 'project.created',
        actor: USER_ACTOR,
        entityType: 'project',
        entityId: 'lab',
        payload: { name: 'AI Lab', repo: null, ds: null, frame: 'web' },
      });
      await host.commitEvent({
        type: 'project.updated',
        actor: USER_ACTOR,
        entityType: 'project',
        entityId: 'lab',
        payload: { repo: 'you/ai-lab', ds: 'ds-lab' },
      });
      await host.commitEvent({
        type: 'channel.created',
        actor: USER_ACTOR,
        entityType: 'channel',
        entityId: 'lab-ch',
        payload: { name: '实验室', project: 'lab' },
      });
      await host.commitEvent({
        type: 'channel.updated',
        actor: USER_ACTOR,
        entityType: 'channel',
        entityId: 'lab-ch',
        payload: { name: 'AI 实验室', muted: true },
      });
      await host.commitEvent({
        type: 'bot.updated',
        actor: USER_ACTOR,
        entityType: 'bot',
        entityId: 'lab-ch',
        payload: {
          name: '实验 Bot',
          color: 'purple',
          report: 'step',
          tone: 'detail',
          model: 'anthropic/claude-opus-4.5',
          presets: ['science'],
          rules: ['实验可复现'],
        },
      });
      await host.commitEvent({
        type: 'bot.memory.added',
        actor: USER_ACTOR,
        entityType: 'bot',
        entityId: 'lab-ch',
        payload: { id: 'mem-lab-1', kind: 'decide', text: '优先用 Node 24' },
      });
      await host.commitEvent({
        type: 'chat.message.created',
        actor: USER_ACTOR,
        entityType: 'chat',
        entityId: 'lab-ch',
        payload: { k: 'user', text: '跑一下微内核基准测试' },
      });

      // 2. Thread, Session, Transcript, Model/Device Switch, Ask & Synced Merge Approval
      await host.commitEvent({
        type: 'thread.created',
        actor: BOT_ACTOR,
        entityType: 'thread',
        entityId: 'T-1',
        payload: {
          title: '微内核基准测试',
          channel: 'lab-ch',
          project: 'lab',
          model: 'anthropic/claude-sonnet-4.5',
          device: 'win-local',
          pr: 12,
          brief: {
            taskId: 'T-1',
            quote: '跑一下微内核基准测试',
            reason: '性能验证',
            summary: ['目标：验证回放耗时'],
          },
        },
      });
      await host.commitEvent({
        type: 'session.created',
        actor: BOT_ACTOR,
        entityType: 'session',
        entityId: 'S-1',
        payload: {
          thread: 'T-1',
          title: 'S-1 基准测试',
          model: 'anthropic/claude-sonnet-4.5',
          device: 'win-local',
          cliProvider: 'claude',
          sandbox: 'workspace-write',
        },
      });
      await host.commitEvent({
        type: 'transcript.entry.appended',
        actor: BOT_ACTOR,
        entityType: 'transcript',
        entityId: 'S-1',
        payload: { id: 'tr-1-1', k: 'assistant', text: '正在初始化' },
      });
      await host.commitEvent({
        type: 'transcript.entry.updated',
        actor: BOT_ACTOR,
        entityType: 'transcript',
        entityId: 'S-1',
        payload: { itemId: 'tr-1-1', appendText: '…完成！' },
      });
      await host.commitEvent({
        type: 'session.paused',
        actor: USER_ACTOR,
        entityType: 'session',
        entityId: 'S-1',
        payload: {},
      });
      await host.commitEvent({
        type: 'session.resumed',
        actor: USER_ACTOR,
        entityType: 'session',
        entityId: 'S-1',
        payload: {},
      });
      await host.commitEvent({
        type: 'session.model.switched',
        actor: USER_ACTOR,
        entityType: 'session',
        entityId: 'S-1',
        payload: { model: 'anthropic/claude-opus-4.5', cliProvider: 'claude' },
      });
      await host.commitEvent({
        type: 'session.device.switched',
        actor: USER_ACTOR,
        entityType: 'session',
        entityId: 'S-1',
        payload: { device: 'mac-mini' },
      });
      await host.commitEvent({
        type: 'thread.timeline.appended',
        actor: BOT_ACTOR,
        entityType: 'thread',
        entityId: 'T-1',
        payload: { icon: 'terminal', title: '基准完成：1000 条事件回放 12ms', session: 'S-1' },
      });

      // 3. Issue, Review, CI, Ask & Approval syncing across thread/session/issue/review
      await host.commitEvent({
        type: 'issue.created',
        actor: USER_ACTOR,
        entityType: 'issue',
        entityId: 'DYN-1',
        payload: {
          title: '补充 SQLite 回放压测',
          project: 'lab',
          pri: 2,
          thread: 'T-1',
          pr: 12,
          subs: ['生成 1000 事件', '合并到 main'],
        },
      });
      await host.commitEvent({
        type: 'issue.updated',
        actor: USER_ACTOR,
        entityType: 'issue',
        entityId: 'DYN-1',
        payload: {
          status: 'progress',
          toggleSubtaskIndex: 0,
          addSubtask: '写报告',
          comment: '已完成初版脚本',
        },
      });
      await host.commitEvent({
        type: 'review.started',
        actor: SYSTEM_ACTOR,
        entityType: 'review',
        entityId: '12',
        payload: {
          pr: 12,
          title: 'PR #12 微内核压测',
          thread: 'T-1',
          project: 'lab',
          repo: 'you/ai-lab',
          branch: 'agent/t-1',
          model: 'anthropic/claude-opus-4.5',
        },
      });
      await host.commitEvent({
        type: 'review.completed',
        actor: SYSTEM_ACTOR,
        entityType: 'review',
        entityId: '12',
        payload: {
          pr: 12,
          verdict: 'ok',
          risk: 'low',
          summary: '回放逻辑干净，可以合并',
          findings: [],
        },
      });
      await host.commitEvent({
        type: 'ci.run.started',
        actor: SYSTEM_ACTOR,
        entityType: 'ci',
        entityId: '12',
        payload: {
          pr: 12,
          provider: 'GitHub Actions',
          checks: [{ name: 'test', status: 'run', dur: '—' }],
        },
      });
      await host.commitEvent({
        type: 'ci.run.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'ci',
        entityId: '12',
        payload: {
          pr: 12,
          result: 'ok',
          dur: '42s',
          checks: [{ name: 'test', status: 'ok', dur: '42s' }],
        },
      });
      await host.commitEvent({
        type: 'ask.created',
        actor: BOT_ACTOR,
        entityType: 'ask',
        entityId: 'ap-12',
        payload: {
          kind: 'merge',
          task: 'T-1',
          session: 'S-1',
          title: '合并 PR #12 到 main',
          doing: 'CI 和审查均通过',
          why: '合并到 main 是 L2 操作',
          after: '合并后关闭任务',
          detail: '测试全过',
          ci: 12,
          review: 12,
        },
      });
      await host.commitEvent({
        type: 'approval.resolved',
        actor: USER_ACTOR,
        entityType: 'approval',
        entityId: 'ap-12',
        payload: { decision: 'approve', note: 'LGTM' },
      });

      // 4. Triage, Schedule, Proto Page
      await host.commitEvent({
        type: 'triage.created',
        actor: BOT_ACTOR,
        entityType: 'triage',
        entityId: 'tr-1',
        payload: {
          raw: '优化日志导出速度',
          source: '主 Bot',
          draft: {
            title: '优化日志导出速度',
            project: 'lab',
            pri: 3,
            labels: ['perf'],
            desc: '大数据量下分批导出',
            subs: ['流式写入'],
          },
        },
      });
      await host.commitEvent({
        type: 'triage.accepted',
        actor: USER_ACTOR,
        entityType: 'triage',
        entityId: 'tr-1',
        payload: {},
      });
      await host.commitEvent({
        type: 'schedule.created',
        actor: USER_ACTOR,
        entityType: 'schedule',
        entityId: 'sch-bench',
        payload: {
          name: '每日回放校验',
          prompt: '跑一次事件回放自检',
          freq: 'daily',
          time: '04:00',
          channel: 'lab-ch',
        },
      });
      await host.commitEvent({
        type: 'schedule.run.recorded',
        actor: SYSTEM_ACTOR,
        entityType: 'schedule',
        entityId: 'sch-bench',
        payload: { st: 'ok', sum: '回放一致，0 差异' },
      });
      await host.commitEvent({
        type: 'proto.page.created',
        actor: BOT_ACTOR,
        entityType: 'proto',
        entityId: 'login',
        payload: {
          project: 'lab',
          feature: 'auth',
          name: '登录页',
          ver: 'v1',
          state: 'issue',
          blocks: [{ type: 'btn', arg: '登录', opts: { t: 'd1', radius: 24, m: 1 } }],
          issues: [{ id: 'd1', text: '按钮圆角应为 10', target: 'd1' }],
        },
      });
      await host.commitEvent({
        type: 'proto.page.updated',
        actor: USER_ACTOR,
        entityType: 'proto',
        entityId: 'login',
        payload: { fixIssueId: 'd1' },
      });
      await host.commitEvent({
        type: 'proto.page.confirmed',
        actor: USER_ACTOR,
        entityType: 'proto',
        entityId: 'login',
        payload: {},
      });

      // 5. Integrations, Usage, Real Benchmarks, Route, Guide, Release, Settings
      await host.commitEvent({
        type: 'integration.toggled',
        actor: USER_ACTOR,
        entityType: 'integration',
        entityId: 'sentry',
        payload: { on: true },
      });
      await host.commitEvent({
        type: 'usage.logged',
        actor: SYSTEM_ACTOR,
        entityType: 'usage',
        entityId: 'req_test_1',
        payload: {
          session: 'S-1',
          model: 'anthropic/claude-sonnet-4.5',
          input: 10000,
          cache: 8000,
          output: 1200,
          ttft: 0.9,
          tps: 55,
          dur: 22.7,
        },
      });
      const verifiedBench: ModelBenchmark = {
        id: 'swe',
        name: 'SWE-bench Verified',
        what: '真实开源仓库 issue 修复率',
        src: 'SWE-bench Official',
        unit: '%',
        scores: { 'anthropic/claude-sonnet-4.5': 77.2 },
        sourceUrl: 'https://www.swebench.com/',
        fetchedAt: '2026-12-21T10:05:00.000Z',
        verified: true,
      };
      await host.commitEvent({
        type: 'benchmark.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'benchmark',
        entityId: 'all',
        payload: {
          replace: true,
          benchmarks: [verifiedBench],
          fetchedAt: '2026-12-21T10:05:00.000Z',
        },
      });
      await host.commitEvent({
        type: 'route.updated',
        actor: USER_ACTOR,
        entityType: 'route',
        entityId: 'research',
        payload: { tolerancePct: 15 },
      });
      await host.commitEvent({
        type: 'guide.updated',
        actor: USER_ACTOR,
        entityType: 'guide',
        entityId: 'orchestration-guide',
        payload: { content: '自定义编排原则 v1' },
      });
      await host.commitEvent({
        type: 'release.updated',
        actor: USER_ACTOR,
        entityType: 'release',
        entityId: 'release',
        payload: { availableVersion: '0.2.0' },
      });
      await host.commitEvent({
        type: 'release.updated',
        actor: USER_ACTOR,
        entityType: 'release',
        entityId: 'release',
        payload: { action: 'update' },
      });
      await host.commitEvent({
        type: 'release.rolled-back',
        actor: USER_ACTOR,
        entityType: 'release',
        entityId: 'release',
        payload: { targetVersion: '0.1.0' },
      });
      await host.commitEvent({
        type: 'setting.updated',
        actor: USER_ACTOR,
        entityType: 'setting',
        entityId: 'settings',
        payload: { theme: 'dark', notify: { urgent: false }, sandbox: { enabled: true } },
      });

      const liveState = host.getSnapshot();

      // Verify strict schema compliance & projected outcomes
      expect(() => WorkspaceSnapshotSchema.parse(liveState)).not.toThrow();
      expect(liveState.projects.find((p) => p.id === 'lab')?.repo).toBe('you/ai-lab');
      expect(liveState.bots['lab-ch'].memories).toHaveLength(1);
      expect(liveState.transcripts['S-1'][0]).toMatchObject({
        k: 'assistant',
        text: '正在初始化…完成！',
      });
      expect(liveState.sessions.find((s) => s.id === 'S-1')?.model).toBe(
        'anthropic/claude-opus-4.5',
      );
      expect(liveState.sessions.find((s) => s.id === 'S-1')?.device).toBe('mac-mini');

      // Approval ap-12 synced across thread, session, issue, review
      expect(liveState.approvals['ap-12'].state).toBe('approved');
      expect(liveState.threads.find((t) => t.id === 'T-1')?.status).toBe('done');
      expect(liveState.sessions.find((s) => s.id === 'S-1')?.status).toBe('done');
      const dyn1 = liveState.issues.find((i) => i.id === 'DYN-1');
      expect(dyn1?.status).toBe('done');
      expect(dyn1?.desc).toBeUndefined();
      expect(dyn1?.comments).toHaveLength(1);
      expect(dyn1?.comments?.[0]).toMatchObject({ author: '你', text: '已完成初版脚本' });
      expect(liveState.reviews['12'].state).toBe('merged');

      // Proto & DS
      expect(liveState.protoPages.find((p) => p.id === 'login')?.state).toBe('done');
      expect(liveState.designSystems.find((d) => d.id === 'ds-lab')?.tokens.radius).toBe(10);

      // Verified benchmark persisted
      expect(liveState.benchmarks.swe).toMatchObject({
        id: 'swe',
        verified: true,
        sourceUrl: 'https://www.swebench.com/',
        fetchedAt: '2026-12-21T10:05:00.000Z',
        scores: { 'anthropic/claude-sonnet-4.5': 77.2 },
      });
      expect(liveState.settings.benchmarks.updatedAt).toBe('2026-12-21T10:05:00.000Z');

      // Release rolled back & auto-update paused; legacy sandbox field stripped
      expect(liveState.release.currentVersion).toBe('0.1.0');
      expect(liveState.settings.release.auto).toBe(false);
      expect(liveState.settings.theme).toBe('dark');
      expect(liveState.settings.notify.urgent).toBe(false);
      expect('sandbox' in (liveState.settings as unknown as Record<string, unknown>)).toBe(false);

      // Drop cached snapshot & rebuild strictly from append-only events table
      const rebuiltState = host.rebuildFromEventLog();
      expect(rebuiltState).toEqual(liveState);
      expect(rebuiltState.lastEventSeq).toBe(host.eventStore.getHeadSeq());
    } finally {
      host.close();
    }
  });

  it('never mutates input state in pure applyEvent()', () => {
    const host = new KernelHost({ config: { dbPath: ':memory:' } });
    try {
      const before = host.getSnapshot();
      const beforeCopy = structuredClone(before);
      const evt: CanonicalEvent = {
        id: 'evt-pure-1',
        seq: 1,
        ts: '2026-12-20T10:00:00.000Z',
        type: 'project.created',
        actor: USER_ACTOR,
        entityType: 'project',
        entityId: 'p1',
        payload: { name: 'Pure Project' },
      };

      const after = applyEvent(before, evt);
      expect(before).toEqual(beforeCopy);
      expect(after.projects).toHaveLength(1);
      expect(rebuildProjection(before, [evt])).toEqual(after);
    } finally {
      host.close();
    }
  });

  it('stores structured issue.comments[] without corrupting issue.desc and replays deterministically', async () => {
    const host = new KernelHost({ config: { dbPath: ':memory:' } });
    try {
      await host.commitEvent({
        type: 'issue.created',
        actor: USER_ACTOR,
        entityType: 'issue',
        entityId: 'DYN-1',
        payload: {
          title: '结构化评论测试',
          project: 'p1',
          desc: '原始描述必须保持干净',
        },
      });
      await host.commitEvent({
        type: 'issue.updated',
        actor: USER_ACTOR,
        entityType: 'issue',
        entityId: 'DYN-1',
        payload: { comment: '第一条评论' },
      });
      await host.commitEvent({
        type: 'issue.updated',
        actor: BOT_ACTOR,
        entityType: 'issue',
        entityId: 'DYN-1',
        payload: { comment: { author: '审核 Bot', text: '第二条结构化评论' } },
      });

      const snap = host.getSnapshot();
      expect(() => WorkspaceSnapshotSchema.parse(snap)).not.toThrow();
      const issue = snap.issues.find((i) => i.id === 'DYN-1');
      expect(issue?.desc).toBe('原始描述必须保持干净');
      expect(issue?.comments).toHaveLength(2);
      expect(issue?.comments?.[0]).toMatchObject({ author: '你', text: '第一条评论' });
      expect(issue?.comments?.[1]).toMatchObject({ author: '审核 Bot', text: '第二条结构化评论' });
      expect(host.rebuildFromEventLog()).toEqual(snap);
    } finally {
      host.close();
    }
  });

  it('merges all live GitHub Release fields and phases cleanly across checking -> downloading -> ready -> update -> rollback', async () => {
    const host = new KernelHost({ config: { dbPath: ':memory:' } });
    try {
      expect(host.getSnapshot().release.repo).toBe('A1mL3ssNoob/Dynamicode');

      // 1. Checking
      await host.commitEvent({
        type: 'release.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'release',
        entityId: 'release',
        payload: { phase: 'checking', error: null },
      });
      expect(host.getSnapshot().release.phase).toBe('checking');

      // 2. Check completed with real GitHub Release asset + SHA-256
      await host.commitEvent({
        type: 'release.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'release',
        entityId: 'release',
        payload: {
          repo: 'A1mL3ssNoob/Dynamicode',
          phase: null,
          lastCheckedAt: '2026-12-21T16:45:00.000Z',
          availableVersion: '0.2.0',
          availableTag: 'v0.2.0',
          availableUrl: 'https://github.com/A1mL3ssNoob/Dynamicode/releases/tag/v0.2.0',
          availableAssetName: 'Dynamicode_0.2.0_x64-setup.exe',
          availableAssetSize: 42_100_000,
          availableDownloadUrl:
            'https://github.com/A1mL3ssNoob/Dynamicode/releases/download/v0.2.0/Dynamicode_0.2.0_x64-setup.exe',
          availableSha256: 'a'.repeat(64),
          error: null,
        },
      });
      let snap = host.getSnapshot();
      expect(() => WorkspaceSnapshotSchema.parse(snap)).not.toThrow();
      expect(snap.release).toMatchObject({
        repo: 'A1mL3ssNoob/Dynamicode',
        lastCheckedAt: '2026-12-21T16:45:00.000Z',
        availableVersion: '0.2.0',
        availableTag: 'v0.2.0',
        availableAssetName: 'Dynamicode_0.2.0_x64-setup.exe',
        availableAssetSize: 42_100_000,
        availableSha256: 'a'.repeat(64),
        phase: null,
        error: null,
      });

      // 3. Downloading with progress -> Ready with downloadedPath
      await host.commitEvent({
        type: 'release.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'release',
        entityId: 'release',
        payload: { phase: 'downloading', downloadProgress: 0.45 },
      });
      expect(host.getSnapshot().release.downloadProgress).toBe(0.45);

      await host.commitEvent({
        type: 'release.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'release',
        entityId: 'release',
        payload: {
          phase: 'ready',
          downloadProgress: 1,
          downloadedPath: 'C:\\Users\\test\\.dynamic\\updates\\v0.2.0\\Dynamicode_0.2.0_x64-setup.exe',
        },
      });
      snap = host.getSnapshot();
      expect(snap.release.phase).toBe('ready');
      expect(snap.release.downloadProgress).toBe(1);
      expect(snap.release.downloadedPath).toContain('Dynamicode_0.2.0_x64-setup.exe');
      expect(() => WorkspaceSnapshotSchema.parse(snap)).not.toThrow();

      // 4. Error phase records error cleanly, then update promotes version & clears stale download metadata
      await host.commitEvent({
        type: 'release.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'release',
        entityId: 'release',
        payload: { phase: 'error', error: 'SHA-256 mismatch' },
      });
      expect(host.getSnapshot().release.phase).toBe('error');
      expect(host.getSnapshot().release.error).toBe('SHA-256 mismatch');

      await host.commitEvent({
        type: 'release.updated',
        actor: USER_ACTOR,
        entityType: 'release',
        entityId: 'release',
        payload: { action: 'update' },
      });
      snap = host.getSnapshot();
      expect(snap.release.currentVersion).toBe('0.2.0');
      expect(snap.release.availableVersion).toBeNull();
      expect(snap.release.availableTag).toBeUndefined();
      expect(snap.release.downloadedPath).toBeUndefined();
      expect(snap.release.downloadProgress).toBeUndefined();
      expect(snap.release.phase).toBeNull();
      expect(snap.release.error).toBeNull();
      expect(() => WorkspaceSnapshotSchema.parse(snap)).not.toThrow();

      // 5. Replay determinism
      expect(host.rebuildFromEventLog()).toEqual(snap);
    } finally {
      host.close();
    }
  });

  it('catalog.synced populates only authenticated real models/prices/accounts and reconciles mainModel', async () => {
    const host = new KernelHost({ config: { dbPath: ':memory:' } });
    try {
      const initial = host.getSnapshot();
      expect(initial.vendors).toEqual([]);
      expect(initial.models).toEqual([]);
      expect(initial.benchmarks).toEqual({});
      expect(initial.settings.mainModel).toBe('');
      expect(initial.bots.main.workStyle.model).toBe('');

      await host.commitEvent({
        type: 'catalog.synced',
        actor: SYSTEM_ACTOR,
        entityType: 'catalog',
        entityId: 'catalog',
        payload: {
          vendors: [{ id: 'anthropic', name: 'Anthropic' }],
          models: [
            {
              id: 'anthropic/claude-sonnet-4.5',
              vendor: 'anthropic',
              name: 'Claude Sonnet 4.5',
              note: 'Anthropic 官方模型',
              cliModelId: 'claude-sonnet-4-5',
              contextWindow: 200000,
              source: 'https://openrouter.ai/api/v1/models',
            },
          ],
          modelPrices: {
            'anthropic/claude-sonnet-4.5': {
              modelId: 'anthropic/claude-sonnet-4.5',
              inputPerM: 3,
              cacheReadPerM: 0.3,
              outputPerM: 15,
            },
          },
          cliAccounts: [
            {
              provider: 'claude',
              cliName: 'claude',
              installed: true,
              authenticated: true,
              accountLabel: 'user@example.com',
              planTier: 'max_5x',
              checkedAt: '2026-12-21T12:00:00.000Z',
            },
            {
              provider: 'codex',
              cliName: 'codex',
              installed: true,
              authenticated: false,
              checkedAt: '2026-12-21T12:00:00.000Z',
            },
          ],
        },
      });

      const afterSync = host.getSnapshot();
      expect(afterSync.models).toHaveLength(1);
      expect(afterSync.settings.accounts).toEqual({
        claude: true,
        chatgpt: false,
        gemini: false,
        github: false,
      });
      expect(afterSync.settings.mainModel).toBe('anthropic/claude-sonnet-4.5');
      expect(afterSync.bots.main.workStyle.model).toBe('anthropic/claude-sonnet-4.5');

      // When user logs out of all CLIs, models and mainModel clear honestly to empty
      await host.commitEvent({
        type: 'catalog.synced',
        actor: SYSTEM_ACTOR,
        entityType: 'catalog',
        entityId: 'catalog',
        payload: {
          vendors: [],
          models: [],
          modelPrices: {},
          cliAccounts: [
            {
              provider: 'claude',
              cliName: 'claude',
              installed: true,
              authenticated: false,
              checkedAt: '2026-12-21T12:05:00.000Z',
            },
          ],
        },
      });

      const afterLogout = host.getSnapshot();
      expect(afterLogout.models).toEqual([]);
      expect(afterLogout.settings.accounts.claude).toBe(false);
      expect(afterLogout.settings.mainModel).toBe('');
      expect(afterLogout.bots.main.workStyle.model).toBe('');
      expect(host.rebuildFromEventLog()).toEqual(afterLogout);
    } finally {
      host.close();
    }
  });

  it('truthfully syncs cliAccounts & settings.accounts from live online devices (authenticated-only when cliAccounts present)', async () => {
    const host = new KernelHost({ config: { dbPath: ':memory:' } });
    try {
      expect(host.getSnapshot().settings.accounts).toEqual({
        claude: false,
        chatgpt: false,
        gemini: false,
        github: false,
      });

      // Register worker reporting cliAccounts where claude is authenticated, codex is installed-but-NOT-logged-in
      await host.commitEvent({
        type: 'device.registered',
        actor: SYSTEM_ACTOR,
        entityType: 'device',
        entityId: 'win-local',
        payload: {
          device: {
            id: 'win-local',
            name: 'win-local',
            role: 'Worker',
            icon: 'monitor',
            os: 'windows',
            osVersion: 'Windows 11',
            arch: 'x64',
            status: 'online',
            tailscaleIp: '127.0.0.1',
            latency: '1 ms',
            cpu: 10,
            mem: [8, 32],
            disk: [100, 512],
            capabilities: ['Node 24', 'Claude Code', 'Codex CLI', 'GitHub CLI'],
            tools: ['node', 'git', 'gh'],
            cliProviders: ['claude', 'codex'],
            cliAccounts: [
              {
                provider: 'claude',
                cliName: 'claude',
                installed: true,
                authenticated: true,
                accountLabel: 'real@example.com',
                planTier: 'max_5x',
                checkedAt: '2026-12-21T10:00:00.000Z',
              },
              {
                provider: 'codex',
                cliName: 'codex',
                installed: true,
                authenticated: false,
                checkedAt: '2026-12-21T10:00:00.000Z',
              },
              {
                provider: 'github',
                cliName: 'gh',
                installed: true,
                authenticated: true,
                accountLabel: 'realuser',
                checkedAt: '2026-12-21T10:00:00.000Z',
              },
            ],
            repos: [],
            uptime: '刚刚',
          },
        },
      });

      // codex is installed but authenticated=false -> chatgpt MUST be false!
      expect(host.getSnapshot().settings.accounts).toEqual({
        claude: true,
        chatgpt: false,
        gemini: false,
        github: true,
      });
      expect(host.getSnapshot().cliAccounts).toHaveLength(3);

      // Plain CPU heartbeat preserves explicit user toggle
      await host.commitEvent({
        type: 'setting.updated',
        actor: USER_ACTOR,
        entityType: 'setting',
        entityId: 'settings',
        payload: { accounts: { claude: false } },
      });
      await host.commitEvent({
        type: 'device.status.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'device',
        entityId: 'win-local',
        payload: { cpu: 42, latency: '3 ms' },
      });
      expect(host.getSnapshot().settings.accounts).toEqual({
        claude: false,
        chatgpt: false,
        gemini: false,
        github: true,
      });

      // Device goes offline -> all accounts flip to false and cliAccounts cleared
      await host.commitEvent({
        type: 'device.status.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'device',
        entityId: 'win-local',
        payload: { status: 'offline' },
      });
      expect(host.getSnapshot().settings.accounts).toEqual({
        claude: false,
        chatgpt: false,
        gemini: false,
        github: false,
      });
      expect(host.getSnapshot().cliAccounts).toEqual([]);

      expect(host.rebuildFromEventLog()).toEqual(host.getSnapshot());
    } finally {
      host.close();
    }
  });
});

describe('Workspace Initialization & Reset', () => {
  it('boots cleanly in honest empty mode with zero fake models, benchmarks, or entities', () => {
    const host = new KernelHost({
      config: { dbPath: ':memory:' },
    });

    try {
      const snap = host.getSnapshot();
      expect(host.config.seedMode).toBe('empty');
      expect(snap.mode).toBe('empty');
      expect(snap.vendors).toHaveLength(0);
      expect(snap.models).toHaveLength(0);
      expect(Object.keys(snap.benchmarks)).toHaveLength(0);
      expect(snap.projects).toHaveLength(0);
      expect(snap.threads).toHaveLength(0);
      expect(snap.sessions).toHaveLength(0);
      expect(snap.issues).toHaveLength(0);
      expect(snap.triage).toHaveLength(0);
      expect(snap.schedules).toHaveLength(0);
      expect(snap.protoPages).toHaveLength(0);
      expect(snap.designSystems).toHaveLength(0);
      expect(snap.devices).toHaveLength(0);
      expect(snap.cliAccounts).toEqual([]);
      expect(Object.keys(snap.reviews)).toHaveLength(0);
      expect(() => WorkspaceSnapshotSchema.parse(snap)).not.toThrow();
    } finally {
      host.close();
    }
  });

  it('resets workspace cleanly to empty and replays deterministically across resets', async () => {
    const host = new KernelHost({
      config: { dbPath: ':memory:' },
    });

    const emissions: UiEmission[] = [];
    host.eventBus.onUiEmission((e) => emissions.push(e));

    try {
      await host.commitEvent({
        type: 'project.created',
        actor: USER_ACTOR,
        entityType: 'project',
        entityId: 'old-proj',
        payload: { name: '旧项目' },
      });
      expect(host.getSnapshot().projects).toHaveLength(1);

      await host.resetWorkspace();
      expect(host.getSnapshot().mode).toBe('empty');
      expect(host.getSnapshot().projects).toHaveLength(0);
      expect(emissions.some((e) => e.kind === 'snapshot.refresh')).toBe(true);

      await host.commitEvent({
        type: 'project.created',
        actor: USER_ACTOR,
        entityType: 'project',
        entityId: 'fresh-proj',
        payload: { name: '全新项目' },
      });

      const liveAfterReset = host.getSnapshot();
      expect(liveAfterReset.projects).toHaveLength(1);
      expect(liveAfterReset.projects[0].name).toBe('全新项目');

      expect(host.rebuildFromEventLog()).toEqual(liveAfterReset);
    } finally {
      host.close();
    }
  });
});

describe('Hot-Swappable OrchestratorEngine & EventBus', () => {
  it('registers multiple engines, hot-swaps active engine, delivers events without recursive loops, and persists handoffs', async () => {
    const bus = new KernelEventBus();
    const host = new KernelHost({
      config: { dbPath: ':memory:' },
      eventBus: bus,
    });

    const receivedV1: string[] = [];
    const receivedV2: string[] = [];
    const uiEvents: UiEmission[] = [];
    const chunks: string[] = [];

    bus.onUiEmission((e) => uiEvents.push(e));
    bus.onSessionChunk(({ sessionId, chunk }) => {
      if (chunk.kind === 'text') chunks.push(`${sessionId}:${chunk.text}`);
    });

    const engineV1: OrchestratorEngine = {
      id: 'router-bot-v1',
      version: '1.0.0',
      async onEvent(event, ctx) {
        receivedV1.push(event.type);
        if (event.type === 'chat.message.created' && event.actor.kind === 'user') {
          await ctx.emitUI({ kind: 'toast', text: 'v1 handled message' });
          await ctx.emitUI({
            kind: 'session.chunk',
            sessionId: 'main',
            chunk: { kind: 'text', text: 'hello from v1' },
          });
          await ctx.contextStore.appendEvent({
            type: 'chat.message.created',
            actor: BOT_ACTOR,
            entityType: 'chat',
            entityId: event.entityId,
            payload: { k: 'bot', text: 'v1 reply' },
          });
        }
      },
    };

    const engineV2: OrchestratorEngine = {
      id: 'swarm-v2',
      version: '2.0.0',
      async onEvent(event, ctx) {
        receivedV2.push(event.type);
        if (event.type === 'chat.message.created' && event.actor.kind === 'user') {
          const packet: HandoffPacket = {
            id: 'ho-v2-1',
            taskId: 'T-1',
            header: 'v2 handoff',
            taskGoal: 'test handoff',
            currentPhase: 'implement',
            completedSummary: ['planned'],
            artifacts: [{ path: 'src/index.ts', role: 'code' }],
            lockedDecisions: ['use sqlite'],
            failedAttempts: [],
            openQuestions: [],
            nextObjective: 'ship',
          };
          await ctx.contextStore.saveHandoff(packet);
        }
      },
    };

    try {
      host.registerOrchestrator(engineV1);
      host.registerOrchestrator(engineV2, { activate: false });

      expect(host.listOrchestrators()).toEqual([
        { id: 'router-bot-v1', version: '1.0.0', active: true },
        { id: 'swarm-v2', version: '2.0.0', active: false },
      ]);

      await host.commitEvent({
        type: 'chat.message.created',
        actor: USER_ACTOR,
        entityType: 'chat',
        entityId: 'main',
        payload: { k: 'user', text: 'ping v1' },
      });

      expect(receivedV1).toEqual(['chat.message.created']);
      expect(receivedV2).toEqual([]);
      expect(chunks).toEqual(['main:hello from v1']);
      expect(uiEvents.some((e) => e.kind === 'toast' && e.text === 'v1 handled message')).toBe(
        true,
      );
      expect(host.getSnapshot().chatMessages.main.at(-1)).toMatchObject({
        k: 'bot',
        text: 'v1 reply',
      });

      host.setActiveOrchestrator('swarm-v2');
      expect(host.getActiveOrchestrator()?.id).toBe('swarm-v2');

      await host.commitEvent({
        type: 'chat.message.created',
        actor: USER_ACTOR,
        entityType: 'chat',
        entityId: 'main',
        payload: { k: 'user', text: 'ping v2' },
      });

      expect(receivedV1).toHaveLength(1);
      expect(receivedV2).toEqual(['chat.message.created']);
      expect(host.getContextStore().getHandoff('T-1')?.taskGoal).toBe('test handoff');

      // Verify persistent file-backed reopening catches up from events newer than snapshot
      const tmpDir = makeTempDir('dynamic-kernel-reopen-');
      const dbPath = path.join(tmpDir, 'reopen.db');
      const h1 = new KernelHost({ config: { dbPath } });
      await h1.commitEvent({
        type: 'project.created',
        actor: USER_ACTOR,
        entityType: 'project',
        entityId: 'p-disk',
        payload: { name: 'Disk Persisted' },
      });
      h1.eventStore.append({
        type: 'project.updated',
        actor: USER_ACTOR,
        entityType: 'project',
        entityId: 'p-disk',
        payload: { repo: 'you/disk-persisted' },
      });
      h1.close();

      const h2 = new KernelHost({ config: { dbPath } });
      try {
        expect(h2.getContextStore().getProject('p-disk')?.repo).toBe('you/disk-persisted');
        expect(h2.getSnapshot().lastEventSeq).toBe(2);
      } finally {
        h2.close();
      }
    } finally {
      host.close();
    }
  });
});
