import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DYNAMICODE_VERSION,
  WorkspaceSnapshotSchema,
  type CanonicalEvent,
  type CliAccountStatus,
  type EventActor,
  type HandoffPacket,
  type MessageAttachment,
  type ModelBenchmark,
  type ModelDefinition,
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
  migrateLegacySnapshot,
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
        entityId: 'github',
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
        cohort: 'Verified',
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
        payload: { targetVersion: DYNAMICODE_VERSION },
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

      // Verified benchmark persisted (including cohort)
      expect(liveState.benchmarks.swe).toMatchObject({
        id: 'swe',
        verified: true,
        cohort: 'Verified',
        sourceUrl: 'https://www.swebench.com/',
        fetchedAt: '2026-12-21T10:05:00.000Z',
        scores: { 'anthropic/claude-sonnet-4.5': 77.2 },
      });
      expect(liveState.settings.benchmarks.updatedAt).toBe('2026-12-21T10:05:00.000Z');

      // Release rolled back & auto-update paused; legacy sandbox field stripped
      expect(liveState.release.currentVersion).toBe(DYNAMICODE_VERSION);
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

      // 2. Check completed with real GitHub Release asset + hot-update bundle + SHA-256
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
          availableHotAssetName: 'dynamicode-v0.2.0-hot.tar.gz',
          availableHotAssetSize: 1_550_000,
          availableHotDownloadUrl:
            'https://github.com/A1mL3ssNoob/Dynamicode/releases/download/v0.2.0/dynamicode-v0.2.0-hot.tar.gz',
          availableHotSha256: 'c'.repeat(64),
          updateKind: 'hot',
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
        availableHotAssetName: 'dynamicode-v0.2.0-hot.tar.gz',
        availableHotAssetSize: 1_550_000,
        availableHotDownloadUrl:
          'https://github.com/A1mL3ssNoob/Dynamicode/releases/download/v0.2.0/dynamicode-v0.2.0-hot.tar.gz',
        availableHotSha256: 'c'.repeat(64),
        updateKind: 'hot',
        phase: null,
        error: null,
      });

      // 3. Downloading with live speed/bytes/source telemetry -> Ready with downloadedPath
      await host.commitEvent({
        type: 'release.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'release',
        entityId: 'release',
        payload: {
          phase: 'downloading',
          downloadProgress: 0.45,
          downloadSpeedBps: 5_242_880,
          downloadedBytes: 697_500,
          downloadTotalBytes: 1_550_000,
          activeDownloadSource: 'hk.gh-proxy.com',
        },
      });
      expect(host.getSnapshot().release).toMatchObject({
        downloadProgress: 0.45,
        downloadSpeedBps: 5_242_880,
        downloadedBytes: 697_500,
        downloadTotalBytes: 1_550_000,
        activeDownloadSource: 'hk.gh-proxy.com',
      });

      await host.commitEvent({
        type: 'release.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'release',
        entityId: 'release',
        payload: {
          phase: 'ready',
          downloadProgress: 1,
          downloadedBytes: 1_550_000,
          downloadSpeedBps: null,
          downloadedPath: 'C:\\Users\\test\\.dynamic\\updates\\v0.2.0\\dynamicode-v0.2.0-hot.tar.gz',
        },
      });
      snap = host.getSnapshot();
      expect(snap.release.phase).toBe('ready');
      expect(snap.release.downloadProgress).toBe(1);
      expect(snap.release.downloadSpeedBps).toBeNull();
      expect(snap.release.downloadedPath).toContain('dynamicode-v0.2.0-hot.tar.gz');
      expect(() => WorkspaceSnapshotSchema.parse(snap)).not.toThrow();

      // 4. Error phase records error cleanly, then update promotes version & clears stale download/hot metadata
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
      expect(snap.release.availableHotAssetName).toBeUndefined();
      expect(snap.release.availableHotAssetSize).toBeUndefined();
      expect(snap.release.availableHotDownloadUrl).toBeUndefined();
      expect(snap.release.availableHotSha256).toBeUndefined();
      expect(snap.release.updateKind).toBeNull();
      expect(snap.release.downloadedPath).toBeUndefined();
      expect(snap.release.downloadProgress).toBeUndefined();
      expect(snap.release.downloadSpeedBps).toBeNull();
      expect(snap.release.downloadedBytes).toBeNull();
      expect(snap.release.downloadTotalBytes).toBeNull();
      expect(snap.release.activeDownloadSource).toBeNull();
      expect(snap.release.phase).toBeNull();
      expect(snap.release.error).toBeNull();
      expect(() => WorkspaceSnapshotSchema.parse(snap)).not.toThrow();

      // 5. Replay determinism
      expect(host.rebuildFromEventLog()).toEqual(snap);
    } finally {
      host.close();
    }
  });

  it('reconciles stale persisted 0.1.0 ready/0.1.1 download state cleanly to 0.1.2 and preserves cohort on benchmark.updated', async () => {
    const tmpDir = makeTempDir('dynamic-kernel-reconcile-');
    const dbPath = path.join(tmpDir, 'reconcile.db');

    // Simulate an older persisted 0.1.0 workspace that had downloaded 0.1.1 and was stuck in phase: 'ready'
    const host1 = new KernelHost({ config: { dbPath } });
    try {
      await host1.commitEvent({
        type: 'release.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'release',
        entityId: 'release',
        payload: {
          currentVersion: '0.1.0',
          keptVersions: ['0.1.0'],
          availableVersion: '0.1.1',
          availableTag: 'v0.1.1',
          availableUrl: 'https://github.com/A1mL3ssNoob/Dynamicode/releases/tag/v0.1.1',
          availableAssetName: 'Dynamicode_0.1.1_x64-setup.exe',
          availableAssetSize: 40_000_000,
          availableDownloadUrl:
            'https://github.com/A1mL3ssNoob/Dynamicode/releases/download/v0.1.1/Dynamicode_0.1.1_x64-setup.exe',
          availableSha256: 'b'.repeat(64),
          downloadedPath: 'C:\\Users\\test\\.dynamic\\updates\\v0.1.1\\Dynamicode_0.1.1_x64-setup.exe',
          downloadProgress: 1,
          phase: 'ready',
          error: null,
        },
      });
      expect(host1.getSnapshot().release).toMatchObject({
        currentVersion: '0.1.0',
        availableVersion: '0.1.1',
        phase: 'ready',
      });
    } finally {
      host1.close();
    }

    // Reopen on upgraded 0.1.2 binary and commit startup reconciliation release.updated event
    const host2 = new KernelHost({ config: { dbPath } });
    try {
      await host2.commitEvent({
        type: 'release.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'release',
        entityId: 'release',
        payload: {
          currentVersion: '0.1.2',
          keptVersions: ['0.1.2', '0.1.0'],
          availableVersion: null,
          availableTag: undefined,
          availableUrl: undefined,
          availableAssetName: undefined,
          availableAssetSize: undefined,
          availableDownloadUrl: undefined,
          availableSha256: undefined,
          downloadedPath: undefined,
          downloadProgress: undefined,
          phase: null,
          error: null,
        },
      });

      // Also verify benchmark.updated record-merge preserves cohort
      await host2.commitEvent({
        type: 'benchmark.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'benchmark',
        entityId: 'all',
        payload: {
          benchmarks: {
            livebench: {
              id: 'livebench',
              name: 'LiveBench',
              what: '防污染基准',
              src: 'LiveBench',
              unit: '%',
              scores: { 'anthropic/claude-opus-4.5': 71.4 },
              cohort: '2026-12-16',
              verified: true,
            },
          },
        },
      });
      await host2.commitEvent({
        type: 'benchmark.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'benchmark',
        entityId: 'all',
        payload: {
          benchmarks: {
            livebench: {
              cohort: '2026-12-20',
              scores: { 'anthropic/claude-sonnet-4.5': 68.9 },
            },
          },
        },
      });

      const reconciled = host2.getSnapshot();
      expect(() => WorkspaceSnapshotSchema.parse(reconciled)).not.toThrow();
      expect(reconciled.release.currentVersion).toBe('0.1.2');
      expect(reconciled.release.availableVersion).toBeNull();
      expect(reconciled.release.phase).toBeNull();
      expect(reconciled.release.error).toBeNull();
      expect(reconciled.release.availableTag).toBeUndefined();
      expect(reconciled.release.availableUrl).toBeUndefined();
      expect(reconciled.release.availableAssetName).toBeUndefined();
      expect(reconciled.release.availableAssetSize).toBeUndefined();
      expect(reconciled.release.availableDownloadUrl).toBeUndefined();
      expect(reconciled.release.availableSha256).toBeUndefined();
      expect(reconciled.release.downloadedPath).toBeUndefined();
      expect(reconciled.release.downloadProgress).toBeUndefined();

      expect(reconciled.benchmarks.livebench.cohort).toBe('2026-12-20');
      expect(reconciled.benchmarks.livebench.scores).toEqual({
        'anthropic/claude-opus-4.5': 71.4,
        'anthropic/claude-sonnet-4.5': 68.9,
      });

      // Must survive full replay from SQLite event log identically
      expect(host2.rebuildFromEventLog()).toEqual(reconciled);
    } finally {
      host2.close();
    }
  });

  it('recovers automatically from corrupt snapshot cache and checkpoints WAL frames on backupDatabase()', async () => {
    const tmpDir = makeTempDir('dynamic-kernel-corrupt-');
    const dbPath = path.join(tmpDir, 'resilience.db');

    const h1 = new KernelHost({ config: { dbPath } });
    try {
      await h1.commitEvent({
        type: 'project.created',
        actor: USER_ACTOR,
        entityType: 'project',
        entityId: 'p-survive',
        payload: { name: 'Survives Corrupt Cache' },
      });
      // Backup while live connection is open (WAL mode) — must checkpoint WAL frames into backup
      const backupPath = backupDatabase(dbPath, { backupsDir: path.join(tmpDir, 'backups') });
      expect(backupPath).not.toBeNull();

      const backupHost = new KernelHost({ config: { dbPath: backupPath! } });
      try {
        expect(backupHost.getContextStore().getProject('p-survive')?.name).toBe(
          'Survives Corrupt Cache',
        );
      } finally {
        backupHost.close();
      }
    } finally {
      h1.close();
    }

    // Corrupt the cached snapshot directly in SQLite
    const rawDb = new DatabaseSync(dbPath);
    try {
      rawDb
        .prepare("UPDATE snapshots SET state_json = '{not valid json' WHERE id = 'primary'")
        .run();
    } finally {
      rawDb.close();
    }

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h2 = new KernelHost({ config: { dbPath } });
    try {
      expect(warnSpy).toHaveBeenCalled();
      expect(h2.getContextStore().getProject('p-survive')?.name).toBe('Survives Corrupt Cache');
      expect(() => WorkspaceSnapshotSchema.parse(h2.getSnapshot())).not.toThrow();
    } finally {
      warnSpy.mockRestore();
      h2.close();
    }
  });

  it('persists tool ok:false, clears providerSessionId on model switch, upserts schedule runs, reconciles models on visibility/auth, and caps usageLogs at 2000', async () => {
    const host = new KernelHost({ config: { dbPath: ':memory:' } });
    try {
      // 1. Sync models across claude + codex with both authenticated
      await host.commitEvent({
        type: 'catalog.synced',
        actor: SYSTEM_ACTOR,
        entityType: 'catalog',
        entityId: 'catalog',
        payload: {
          vendors: [
            { id: 'anthropic', name: 'Anthropic' },
            { id: 'openai', name: 'OpenAI' },
          ],
          models: [
            {
              id: 'anthropic/claude-sonnet-4.5',
              vendor: 'anthropic',
              name: 'Claude Sonnet 4.5',
              note: '',
            },
            {
              id: 'openai/gpt-5.2-codex',
              vendor: 'openai',
              name: 'GPT-5.2 Codex',
              note: '',
            },
          ],
          cliAccounts: [
            {
              provider: 'claude',
              cliName: 'claude',
              installed: true,
              authenticated: true,
              checkedAt: '2026-12-21T21:00:00.000Z',
            },
            {
              provider: 'codex',
              cliName: 'codex',
              installed: true,
              authenticated: true,
              checkedAt: '2026-12-21T21:00:00.000Z',
            },
          ],
        },
      });
      expect(host.getSnapshot().settings.mainModel).toBe('anthropic/claude-sonnet-4.5');
      expect(host.getSnapshot().bots.main.workStyle.model).toBe('anthropic/claude-sonnet-4.5');

      // Hiding claude agent switches mainModel to codex model
      await host.commitEvent({
        type: 'setting.updated',
        actor: USER_ACTOR,
        entityType: 'setting',
        entityId: 'settings',
        payload: { hiddenAgents: ['claude'] },
      });
      expect(host.getSnapshot().settings.mainModel).toBe('openai/gpt-5.2-codex');
      expect(host.getSnapshot().bots.main.workStyle.model).toBe('openai/gpt-5.2-codex');

      // Hiding the remaining codex model clears mainModel to ''
      await host.commitEvent({
        type: 'setting.updated',
        actor: USER_ACTOR,
        entityType: 'setting',
        entityId: 'settings',
        payload: { hiddenModels: ['openai/gpt-5.2-codex'] },
      });
      expect(host.getSnapshot().settings.mainModel).toBe('');

      // Unhide all, then register device where ONLY codex is authenticated -> selects codex
      await host.commitEvent({
        type: 'setting.updated',
        actor: USER_ACTOR,
        entityType: 'setting',
        entityId: 'settings',
        payload: { hiddenAgents: [], hiddenModels: [] },
      });
      await host.commitEvent({
        type: 'device.registered',
        actor: SYSTEM_ACTOR,
        entityType: 'device',
        entityId: 'w-auth',
        payload: {
          device: {
            id: 'w-auth',
            name: 'w-auth',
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
            capabilities: [],
            tools: ['git'],
            cliProviders: ['claude', 'codex'],
            cliAccounts: [
              {
                provider: 'claude',
                cliName: 'claude',
                installed: true,
                authenticated: false,
                checkedAt: '2026-12-21T21:05:00.000Z',
              },
              {
                provider: 'codex',
                cliName: 'codex',
                installed: true,
                authenticated: true,
                checkedAt: '2026-12-21T21:05:00.000Z',
              },
            ],
            repos: [],
            uptime: '刚刚',
          },
        },
      });
      expect(host.getSnapshot().settings.mainModel).toBe('openai/gpt-5.2-codex');

      // 2. Session providerSessionId persistence, clear on model switch, tool ok:false, session.stopped
      await host.commitEvent({
        type: 'session.created',
        actor: BOT_ACTOR,
        entityType: 'session',
        entityId: 'S-77',
        payload: {
          title: 'Resume Test',
          model: 'anthropic/claude-sonnet-4.5',
          device: 'w-auth',
          cliProvider: 'claude',
          providerSessionId: 'cli-sess-abc',
        },
      });
      expect(host.getSnapshot().sessions.find((s) => s.id === 'S-77')?.providerSessionId).toBe(
        'cli-sess-abc',
      );

      // Effort-only change preserves providerSessionId
      await host.commitEvent({
        type: 'session.model.switched',
        actor: USER_ACTOR,
        entityType: 'session',
        entityId: 'S-77',
        payload: { effort: 'high' },
      });
      expect(host.getSnapshot().sessions.find((s) => s.id === 'S-77')?.providerSessionId).toBe(
        'cli-sess-abc',
      );

      // Switching model clears providerSessionId
      await host.commitEvent({
        type: 'session.model.switched',
        actor: USER_ACTOR,
        entityType: 'session',
        entityId: 'S-77',
        payload: { model: 'openai/gpt-5.2-codex', cliProvider: 'codex' },
      });
      expect(
        host.getSnapshot().sessions.find((s) => s.id === 'S-77')?.providerSessionId,
      ).toBeUndefined();

      // Update providerSessionId via session.updated, then stop cleanly with fail state
      await host.commitEvent({
        type: 'session.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'session',
        entityId: 'S-77',
        payload: { providerSessionId: 'codex-sess-999' },
      });
      expect(host.getSnapshot().sessions.find((s) => s.id === 'S-77')?.providerSessionId).toBe(
        'codex-sess-999',
      );
      await host.commitEvent({
        type: 'session.stopped',
        actor: SYSTEM_ACTOR,
        entityType: 'session',
        entityId: 'S-77',
        payload: { status: 'fail', state: '服务重启中断' },
      });
      expect(host.getSnapshot().sessions.find((s) => s.id === 'S-77')).toMatchObject({
        status: 'fail',
        state: '服务重启中断',
      });

      // Tool transcript entry with ok: false persists through update & replay
      await host.commitEvent({
        type: 'transcript.entry.appended',
        actor: BOT_ACTOR,
        entityType: 'transcript',
        entityId: 'S-77',
        payload: {
          id: 'tr-tool-fail',
          k: 'tool',
          verb: 'Run',
          arg: 'pnpm test',
          running: true,
        },
      });
      await host.commitEvent({
        type: 'transcript.entry.updated',
        actor: BOT_ACTOR,
        entityType: 'transcript',
        entityId: 'S-77',
        payload: {
          itemId: 'tr-tool-fail',
          running: false,
          ok: false,
          meta: 'exit 1',
        },
      });
      expect(host.getSnapshot().transcripts['S-77'][0]).toMatchObject({
        id: 'tr-tool-fail',
        k: 'tool',
        running: false,
        ok: false,
        meta: 'exit 1',
      });

      // 3. Schedule run upsert transitions 'run' -> 'ok' in place without duplicating
      await host.commitEvent({
        type: 'schedule.created',
        actor: USER_ACTOR,
        entityType: 'schedule',
        entityId: 'sch-upsert',
        payload: { name: '巡检', prompt: '检查健康' },
      });
      await host.commitEvent({
        type: 'schedule.run.recorded',
        actor: SYSTEM_ACTOR,
        entityType: 'schedule',
        entityId: 'sch-upsert',
        payload: { id: 'run-1', st: 'run', sum: '执行中…' },
      });
      await host.commitEvent({
        type: 'schedule.run.recorded',
        actor: SYSTEM_ACTOR,
        entityType: 'schedule',
        entityId: 'sch-upsert',
        payload: { id: 'run-1', st: 'ok', sum: '全部通过' },
      });
      const sch = host.getSnapshot().schedules.find((s) => s.id === 'sch-upsert');
      expect(sch?.runs).toHaveLength(1);
      expect(sch?.runs[0]).toMatchObject({ id: 'run-1', st: 'ok', sum: '全部通过' });

      const snap = host.getSnapshot();
      expect(() => WorkspaceSnapshotSchema.parse(snap)).not.toThrow();
      expect(host.rebuildFromEventLog()).toEqual(snap);

      // 4. Verify usageLogs 2000-entry cap via pure rebuildProjection
      const bulkEvents: CanonicalEvent[] = Array.from({ length: 2005 }, (_, i) => ({
        id: `evt-u-${i}`,
        seq: i + 1,
        ts: '2026-12-21T21:10:00.000Z',
        type: 'usage.logged',
        actor: SYSTEM_ACTOR,
        entityType: 'usage',
        entityId: `req-${i}`,
        payload: { session: 'S-77', model: 'openai/gpt-5.2-codex', input: 100, cache: 0, output: 20 },
      }));
      const capped = rebuildProjection(snap, bulkEvents);
      expect(capped.usageLogs).toHaveLength(2000);
      expect(capped.usageLogs[0].id).toBe('req-2004');
    } finally {
      host.close();
    }
  });

  it('projects v0.1.6 attachments, chat preview fallbacks, project.localPath, and session.cwd deterministically', async () => {
    const host = new KernelHost({ config: { dbPath: ':memory:' } });
    try {
      const imgAttachment: MessageAttachment = {
        id: 'att-img-1',
        kind: 'image',
        name: 'mockup.png',
        mimeType: 'image/png',
        size: 12345,
        url: '/api/attachments/att-img-1',
        path: 'D:\\Dynamic\\tmp\\mockup.png',
      };
      const fileAttachment: MessageAttachment = {
        id: 'att-file-1',
        kind: 'file',
        name: 'spec.pdf',
        mimeType: 'application/pdf',
        size: 54321,
        url: '/api/attachments/att-file-1',
        path: 'D:\\Dynamic\\tmp\\spec.pdf',
      };

      // 1. project.created & project.updated with localPath + clearing via null
      await host.commitEvent({
        type: 'project.created',
        actor: USER_ACTOR,
        entityType: 'project',
        entityId: 'p-local',
        payload: {
          name: 'Local Repo Project',
          repo: 'A1mL3ssNoob/Dynamicode',
          localPath: 'D:\\Dynamic',
        },
      });
      expect(host.getSnapshot().projects.find((p) => p.id === 'p-local')).toMatchObject({
        repo: 'A1mL3ssNoob/Dynamicode',
        localPath: 'D:\\Dynamic',
      });

      await host.commitEvent({
        type: 'project.updated',
        actor: USER_ACTOR,
        entityType: 'project',
        entityId: 'p-local',
        payload: { localPath: 'D:\\Dynamic-v2' },
      });
      expect(host.getSnapshot().projects.find((p) => p.id === 'p-local')?.localPath).toBe(
        'D:\\Dynamic-v2',
      );

      await host.commitEvent({
        type: 'project.updated',
        actor: USER_ACTOR,
        entityType: 'project',
        entityId: 'p-local',
        payload: { localPath: null },
      });
      expect(host.getSnapshot().projects.find((p) => p.id === 'p-local')?.localPath).toBeNull();

      // 2. chat.message.created: image-only empty text -> '[图片]', file-only -> '[附件] spec.pdf'
      await host.commitEvent({
        type: 'chat.message.created',
        actor: USER_ACTOR,
        entityType: 'chat',
        entityId: 'main',
        payload: { k: 'user', text: '   ', attachments: [imgAttachment] },
      });
      expect(host.getSnapshot().channels.find((c) => c.id === 'main')?.preview).toBe('[图片]');
      const imgMsg = host.getSnapshot().chatMessages.main.at(-1);
      expect(imgMsg).toMatchObject({ k: 'user', attachments: [imgAttachment] });

      await host.commitEvent({
        type: 'chat.message.created',
        actor: USER_ACTOR,
        entityType: 'chat',
        entityId: 'main',
        payload: {
          message: {
            id: 'm-file-only',
            k: 'user',
            time: '12:00',
            text: '',
            attachments: [fileAttachment],
          },
        },
      });
      expect(host.getSnapshot().channels.find((c) => c.id === 'main')?.preview).toBe(
        '[附件] spec.pdf',
      );
      const fileMsg = host.getSnapshot().chatMessages.main.at(-1);
      expect(fileMsg).toMatchObject({ id: 'm-file-only', k: 'user', attachments: [fileAttachment] });

      // Non-empty text with attachments keeps text as preview
      await host.commitEvent({
        type: 'chat.message.created',
        actor: USER_ACTOR,
        entityType: 'chat',
        entityId: 'main',
        payload: { k: 'user', text: '看看这张设计稿', attachments: [imgAttachment] },
      });
      expect(host.getSnapshot().channels.find((c) => c.id === 'main')?.preview).toBe(
        '看看这张设计稿',
      );

      // 3. session.created & session.updated with cwd + transcript.entry.appended with attachments
      await host.commitEvent({
        type: 'session.created',
        actor: BOT_ACTOR,
        entityType: 'session',
        entityId: 'S-90',
        payload: {
          title: 'Multimodal Session',
          model: 'anthropic/claude-sonnet-4.5',
          device: 'local',
          cwd: 'D:\\Dynamic',
        },
      });
      expect(host.getSnapshot().sessions.find((s) => s.id === 'S-90')?.cwd).toBe('D:\\Dynamic');

      await host.commitEvent({
        type: 'session.updated',
        actor: USER_ACTOR,
        entityType: 'session',
        entityId: 'S-90',
        payload: { cwd: 'D:\\Dynamic\\apps\\web' },
      });
      expect(host.getSnapshot().sessions.find((s) => s.id === 'S-90')?.cwd).toBe(
        'D:\\Dynamic\\apps\\web',
      );

      await host.commitEvent({
        type: 'transcript.entry.appended',
        actor: USER_ACTOR,
        entityType: 'transcript',
        entityId: 'S-90',
        payload: {
          id: 'tr-user-att',
          k: 'user',
          text: '请实现这个界面',
          attachments: [imgAttachment, fileAttachment],
        },
      });
      expect(host.getSnapshot().transcripts['S-90'][0]).toMatchObject({
        id: 'tr-user-att',
        k: 'user',
        text: '请实现这个界面',
        attachments: [imgAttachment, fileAttachment],
      });

      const snap = host.getSnapshot();
      expect(() => WorkspaceSnapshotSchema.parse(snap)).not.toThrow();
      expect(host.rebuildFromEventLog()).toEqual(snap);
    } finally {
      host.close();
    }
  });

  it('sanitizes legacy 28-model v0.1.8 Antigravity snapshots, replays old catalog.synced events cleanly, and reconciles base-name mainModel', async () => {
    const makeAgy = (
      name: string,
      note = 'Antigravity ACP 实装模型',
      extra: Partial<ModelDefinition> = {},
    ): ModelDefinition => ({
      id: `antigravity/${name}`,
      vendor: 'antigravity',
      name,
      note,
      cliModelId: name,
      ...extra,
    });

    const legacy28Models: ModelDefinition[] = [
      // Gemini Neon (5)
      makeAgy('Gemini Neon (High)'),
      makeAgy('Gemini Neon (XHigh)'),
      makeAgy('Gemini Neon (Medium)'),
      makeAgy('Gemini Neon (Low)'),
      makeAgy('Gemini Neon', '1M 上下文', { contextWindow: 1_000_000 }),
      // Gemini Carbon (5)
      makeAgy('Gemini Carbon (High)'),
      makeAgy('Gemini Carbon (XHigh)'),
      makeAgy('Gemini Carbon (Medium)'),
      makeAgy('Gemini Carbon (Low)'),
      makeAgy('Gemini Carbon'),
      // Gemini Helium (4)
      makeAgy('Gemini Helium (High)'),
      makeAgy('Gemini Helium (Medium)'),
      makeAgy('Gemini Helium (Low)'),
      makeAgy('Gemini Helium'),
      // Gemini Hydrogen (4)
      makeAgy('Gemini Hydrogen (High)'),
      makeAgy('Gemini Hydrogen (Medium)'),
      makeAgy('Gemini Hydrogen (Low)'),
      makeAgy('Gemini Hydrogen'),
      // Orchestrator non-effort parenthesized names (2 — MUST be preserved!)
      makeAgy('Orchestrator (Neon)'),
      makeAgy('Orchestrator (Carbon)'),
      // Claude Opus 5.5 (4: base + Low/Med/High)
      makeAgy('Claude Opus 5.5 (Low)'),
      makeAgy('Claude Opus 5.5 (Med)'),
      makeAgy('Claude Opus 5.5 (High)'),
      makeAgy('Claude Opus 5.5'),
      // Claude Sonnet 5.5 (4: effort-suffixed ONLY, no base entry)
      makeAgy('Claude Sonnet 5.5 (Low)'),
      makeAgy('Claude Sonnet 5.5 (Med)', '200K 上下文', { contextWindow: 200_000 }),
      makeAgy('Claude Sonnet 5.5 (High)'),
      makeAgy('Claude Sonnet 5.5 (XHigh)'),
    ];
    expect(legacy28Models).toHaveLength(28);

    const expected8Names = [
      'Gemini Neon',
      'Gemini Carbon',
      'Gemini Helium',
      'Gemini Hydrogen',
      'Orchestrator (Neon)',
      'Orchestrator (Carbon)',
      'Claude Opus 5.5',
      'Claude Sonnet 5.5',
    ];

    // 1. Persisted v0.1.8 SQLite snapshot migration at 0ms boot
    const tmpDir = makeTempDir('dynamic-kernel-agy-28-');
    const dbPath = path.join(tmpDir, 'v018.db');
    const baseHost = new KernelHost({ config: { dbPath } });
    const legacySnap = baseHost.getSnapshot();
    baseHost.close();

    legacySnap.vendors = [{ id: 'antigravity', name: 'Antigravity' }];
    legacySnap.models = structuredClone(legacy28Models);
    legacySnap.modelPrices = {
      'antigravity/Gemini Neon (High)': {
        modelId: 'antigravity/Gemini Neon (High)',
        inputPerM: 2,
        cacheReadPerM: 0.2,
        outputPerM: 12,
      },
    };
    legacySnap.cliAccounts = [
      {
        provider: 'antigravity',
        cliName: 'agy',
        installed: true,
        authenticated: true,
        checkedAt: '2026-12-22T00:00:00.000Z',
      },
    ];
    legacySnap.settings.accounts.antigravity = true;
    legacySnap.settings.mainModel = 'antigravity/Gemini Neon (High)';
    legacySnap.settings.mainEffort = 'medium';
    legacySnap.bots.main.workStyle.model = 'antigravity/Gemini Neon (High)';
    legacySnap.settings.hiddenModels = [
      'antigravity/Gemini Carbon (Low)',
      'antigravity/Gemini Carbon (High)',
    ];
    legacySnap.routingRules.backend.manualModel = 'antigravity/Claude Opus 5.5 (High)';
    legacySnap.threads.push({
      id: 'T-9',
      title: 'Legacy Thread',
      channel: 'main',
      status: 'done',
      model: 'antigravity/Claude Sonnet 5.5 (High)',
      device: 'local',
      progress: 1,
      tokens: '1K',
      cache: '0%',
      started: '10:00',
      sessions: ['S-9'],
    });
    legacySnap.sessions.push({
      id: 'S-9',
      thread: 'T-9',
      title: 'Legacy Session',
      model: 'antigravity/Claude Sonnet 5.5 (High)',
      device: 'local',
      status: 'done',
      time: '10:00',
      state: '已完成',
      cliProvider: 'antigravity',
    });

    const store = new EventStore({ dbPath });
    try {
      store.saveSnapshot(0, legacySnap);
      const loaded = store.loadSnapshot();
      expect(loaded).not.toBeNull();
      const s = loaded!.state;
      expect(s.models.map((m) => m.name)).toEqual(expected8Names);
      expect(s.models.some((m) => m.note === 'Antigravity ACP 实装模型')).toBe(false);
      expect(s.models.find((m) => m.name === 'Gemini Neon')).toMatchObject({
        id: 'antigravity/Gemini Neon',
        note: '1M 上下文',
        supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
      });
      expect(s.models.find((m) => m.name === 'Claude Sonnet 5.5')).toMatchObject({
        id: 'antigravity/Claude Sonnet 5.5 (Med)',
        name: 'Claude Sonnet 5.5',
        note: '200K 上下文',
        supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
      });
      expect(s.settings.mainModel).toBe('antigravity/Gemini Neon');
      expect(s.settings.mainEffort).toBe('high');
      expect(s.bots.main.workStyle.model).toBe('antigravity/Gemini Neon');
      expect(s.settings.hiddenModels).toEqual(['antigravity/Gemini Carbon']);
      expect(s.routingRules.backend.manualModel).toBe('antigravity/Claude Opus 5.5');
      expect(s.threads[0].model).toBe('antigravity/Claude Sonnet 5.5 (Med)');
      expect(s.sessions[0].model).toBe('antigravity/Claude Sonnet 5.5 (Med)');
      expect(s.sessions[0].effort).toBe('high');
      expect(s.modelPrices['antigravity/Gemini Neon']).toMatchObject({
        modelId: 'antigravity/Gemini Neon',
        inputPerM: 2,
      });
      expect(s.modelPrices['antigravity/Gemini Neon (High)']).toBeUndefined();
    } finally {
      store.close();
    }

    // 2. Replaying an old v0.1.8 catalog.synced event from events ledger produces clean 8 models
    const replayHost = new KernelHost({ config: { dbPath: ':memory:' } });
    try {
      await replayHost.commitEvent({
        type: 'setting.updated',
        actor: USER_ACTOR,
        entityType: 'setting',
        entityId: 'settings',
        payload: { mainModel: 'antigravity/Gemini Neon (High)' },
      });
      await replayHost.commitEvent({
        type: 'catalog.synced',
        actor: SYSTEM_ACTOR,
        entityType: 'catalog',
        entityId: 'catalog',
        payload: {
          vendors: [{ id: 'antigravity', name: 'Antigravity' }],
          models: legacy28Models,
          cliAccounts: [
            {
              provider: 'antigravity',
              cliName: 'agy',
              installed: true,
              authenticated: true,
              checkedAt: '2026-12-22T01:00:00.000Z',
            },
          ],
        },
      });
      const liveAfterOldCatalog = replayHost.getSnapshot();
      expect(liveAfterOldCatalog.models.map((m) => m.name)).toEqual(expected8Names);
      expect(liveAfterOldCatalog.models.some((m) => m.note === 'Antigravity ACP 实装模型')).toBe(
        false,
      );
      expect(liveAfterOldCatalog.settings.mainModel).toBe('antigravity/Gemini Neon');
      expect(liveAfterOldCatalog.settings.mainEffort).toBe('high');
      expect(replayHost.rebuildFromEventLog()).toEqual(liveAfterOldCatalog);

      // 3. Reconcile base-name matching when live catalog.synced arrives with already-clean models
      //    and Anthropic listed first — must stay on user's Antigravity Gemini Neon instead of switching vendors!
      await replayHost.commitEvent({
        type: 'setting.updated',
        actor: USER_ACTOR,
        entityType: 'setting',
        entityId: 'settings',
        payload: { mainModel: 'antigravity/Gemini Neon (XHigh)', mainEffort: 'low' },
      });
      await replayHost.commitEvent({
        type: 'catalog.synced',
        actor: SYSTEM_ACTOR,
        entityType: 'catalog',
        entityId: 'catalog',
        payload: {
          vendors: [
            { id: 'anthropic', name: 'Anthropic' },
            { id: 'antigravity', name: 'Antigravity' },
          ],
          models: [
            {
              id: 'anthropic/claude-sonnet-4.5',
              vendor: 'anthropic',
              name: 'Claude Sonnet 4.5',
              note: '',
            },
            {
              id: 'antigravity/Gemini Neon',
              vendor: 'antigravity',
              name: 'Gemini Neon',
              note: '',
              supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
            },
          ],
          cliAccounts: [
            {
              provider: 'claude',
              cliName: 'claude',
              installed: true,
              authenticated: true,
              checkedAt: '2026-12-22T01:05:00.000Z',
            },
            {
              provider: 'antigravity',
              cliName: 'agy',
              installed: true,
              authenticated: true,
              checkedAt: '2026-12-22T01:05:00.000Z',
            },
          ],
        },
      });
      const afterCleanSync = replayHost.getSnapshot();
      expect(afterCleanSync.settings.mainModel).toBe('antigravity/Gemini Neon');
      expect(afterCleanSync.settings.mainEffort).toBe('xhigh');
      expect(afterCleanSync.bots.main.workStyle.model).toBe('antigravity/Gemini Neon');
    } finally {
      replayHost.close();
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
        codex: false,
        antigravity: false,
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

  it('keeps the chosen main and review models when their provider is missing for one sync', async () => {
    const dbPath = path.join(makeTempDir('dynamic-preferred-'), 'dynamic.db');
    const claude = { id: 'anthropic/claude-opus-5.6', vendor: 'anthropic', name: 'Claude Opus', note: '' };
    const gemini = { id: 'antigravity/gemini-4-neon', vendor: 'antigravity', name: 'Gemini', note: '' };
    const sync = (host: KernelHost, antigravity: boolean) =>
      host.commitEvent({
        type: 'catalog.synced',
        actor: SYSTEM_ACTOR,
        entityType: 'catalog',
        entityId: 'catalog',
        payload: {
          vendors: [
            { id: 'anthropic', name: 'Anthropic' },
            { id: 'antigravity', name: 'Antigravity' },
          ],
          models: antigravity ? [claude, gemini] : [claude],
          modelPrices: {},
          cliAccounts: [
            { provider: 'claude', cliName: 'claude', installed: true, authenticated: true, checkedAt: '2026-12-22T00:00:00.000Z' },
            { provider: 'antigravity', cliName: 'agy', installed: true, authenticated: antigravity, checkedAt: '2026-12-22T00:00:00.000Z' },
          ],
        },
      });
    const expectModels = (host: KernelHost, id: string) => {
      const { settings } = host.getSnapshot();
      expect(settings.mainModel).toBe(id);
      expect(settings.review.model).toBe(id);
    };

    let host = new KernelHost({ config: { dbPath } });
    try {
      await sync(host, true);
      await host.commitEvent({
        type: 'setting.updated',
        actor: USER_ACTOR,
        entityType: 'setting',
        entityId: 'settings',
        payload: { mainModel: gemini.id, review: { model: gemini.id } },
      });
      expectModels(host, gemini.id);

      await sync(host, false);
      expectModels(host, claude.id);
      await sync(host, true);
      expectModels(host, gemini.id);
      expect(host.rebuildFromEventLog()).toEqual(host.getSnapshot());

      await sync(host, false);
    } finally {
      host.close();
    }

    // A snapshot from v0.1.10 or older has the fallback saved and no record of the choice.
    const db = new DatabaseSync(dbPath);
    const row = db.prepare('SELECT rowid AS id, * FROM snapshots ORDER BY seq DESC LIMIT 1').get() as Record<string, unknown>;
    const column = Object.keys(row).find((k) => String(row[k]).startsWith('{'))!;
    const state = JSON.parse(String(row[column]));
    delete state.settings.preferredModels;
    db.prepare(`UPDATE snapshots SET ${column} = ? WHERE rowid = ?`).run(JSON.stringify(state), row.id as number);
    db.close();

    host = new KernelHost({ config: { dbPath } });
    try {
      expectModels(host, claude.id);
      await sync(host, true);
      expectModels(host, gemini.id);
    } finally {
      host.close();
    }
  });

  it('truthfully syncs cliAccounts & settings.accounts from live online devices (authenticated-only when cliAccounts present)', async () => {
    const host = new KernelHost({ config: { dbPath: ':memory:' } });
    try {
      expect(host.getSnapshot().settings.accounts).toEqual({
        claude: false,
        codex: false,
        antigravity: false,
        github: false,
      });

      // Register worker reporting cliAccounts where claude + antigravity are authenticated, codex is installed-but-NOT-logged-in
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
            capabilities: ['Node 24', 'Claude Code', 'Codex CLI', 'Antigravity', 'GitHub CLI'],
            tools: ['node', 'git', 'gh'],
            cliProviders: ['claude', 'codex', 'antigravity'],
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
                provider: 'antigravity',
                cliName: 'agy',
                installed: true,
                authenticated: true,
                accountLabel: 'agy-user',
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

      // codex is installed but authenticated=false -> codex MUST be false!
      expect(host.getSnapshot().settings.accounts).toEqual({
        claude: true,
        codex: false,
        antigravity: true,
        github: true,
      });
      expect(host.getSnapshot().cliAccounts).toHaveLength(4);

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
        codex: false,
        antigravity: true,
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
        codex: false,
        antigravity: false,
        github: false,
      });
      expect(host.getSnapshot().cliAccounts).toEqual([]);

      expect(host.rebuildFromEventLog()).toEqual(host.getSnapshot());
    } finally {
      host.close();
    }
  });

  it('projects Wave 2 fields (effort, hiddenAgents/hiddenModels, diskVolumes, redacted thinking, benchmark.score.set) deterministically', async () => {
    const host = new KernelHost({ config: { dbPath: ':memory:' } });
    try {
      // Settings: mainEffort, hiddenAgents, hiddenModels, sanitized accounts
      await host.commitEvent({
        type: 'setting.updated',
        actor: USER_ACTOR,
        entityType: 'setting',
        entityId: 'settings',
        payload: {
          mainEffort: 'xhigh',
          hiddenAgents: ['codex'],
          hiddenModels: ['anthropic/claude-haiku-4.5'],
          accounts: {
            claude: true,
            codex: false,
            antigravity: true,
            github: true,
            chatgpt: true,
            gemini: true,
          },
        },
      });
      expect(host.getSnapshot().settings.accounts).toEqual({
        claude: true,
        codex: false,
        antigravity: true,
        github: true,
      });

      // Route effort
      await host.commitEvent({
        type: 'route.updated',
        actor: USER_ACTOR,
        entityType: 'route',
        entityId: 'backend',
        payload: { effort: 'max', manualModel: 'anthropic/claude-opus-4.5' },
      });

      // Session effort + redacted thinking transcript item
      await host.commitEvent({
        type: 'session.created',
        actor: BOT_ACTOR,
        entityType: 'session',
        entityId: 'S-10',
        payload: {
          title: '深度推理会话',
          model: 'anthropic/claude-opus-4.5',
          device: 'win-desk',
          cliProvider: 'antigravity',
          effort: 'high',
        },
      });
      await host.commitEvent({
        type: 'session.updated',
        actor: USER_ACTOR,
        entityType: 'session',
        entityId: 'S-10',
        payload: { effort: 'max' },
      });
      await host.commitEvent({
        type: 'transcript.entry.appended',
        actor: BOT_ACTOR,
        entityType: 'transcript',
        entityId: 'S-10',
        payload: {
          id: 'tr-think-redacted',
          k: 'think',
          secs: 4,
          text: '',
          redacted: true,
        },
      });

      // Schedule effort
      await host.commitEvent({
        type: 'schedule.created',
        actor: USER_ACTOR,
        entityType: 'schedule',
        entityId: 'sch-effort',
        payload: {
          name: '夜间深度审查',
          prompt: '检查性能回退',
          effort: 'medium',
        },
      });
      await host.commitEvent({
        type: 'schedule.updated',
        actor: USER_ACTOR,
        entityType: 'schedule',
        entityId: 'sch-effort',
        payload: { effort: 'xhigh' },
      });

      // Device diskVolumes on register + status update
      await host.commitEvent({
        type: 'device.registered',
        actor: SYSTEM_ACTOR,
        entityType: 'device',
        entityId: 'win-desk',
        payload: {
          device: {
            id: 'win-desk',
            name: 'win-desk',
            role: 'Worker',
            icon: 'monitor',
            os: 'windows',
            osVersion: 'Windows 11',
            arch: 'x64',
            status: 'online',
            tailscaleIp: '100.64.0.21',
            latency: '2 ms',
            cpu: 20,
            mem: [12, 32],
            disk: [850, 3000],
            diskVolumes: [
              { mount: 'C:', label: 'System', usedGb: 250, totalGb: 1000 },
              { mount: 'D:', label: 'Data', usedGb: 600, totalGb: 2000 },
            ],
            capabilities: ['Node 24', 'Antigravity'],
            tools: ['node', 'git'],
            cliProviders: ['antigravity'],
            repos: [],
            uptime: '刚刚',
          },
        },
      });
      await host.commitEvent({
        type: 'device.status.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'device',
        entityId: 'win-desk',
        payload: {
          disk: [860, 3000],
          diskVolumes: [
            { mount: 'C:', label: 'System', usedGb: 260, totalGb: 1000 },
            { mount: 'D:', label: 'Data', usedGb: 600, totalGb: 2000 },
          ],
        },
      });

      // benchmark.score.set: set manual score, then verify, then clear with null
      await host.commitEvent({
        type: 'benchmark.score.set',
        actor: USER_ACTOR,
        entityType: 'benchmark',
        entityId: 'code',
        payload: {
          domain: 'code',
          modelId: 'anthropic/claude-opus-4.5',
          score: 84.5,
          fetchedAt: '2026-12-21T17:35:00.000Z',
        },
      });

      const snapWithScore = host.getSnapshot();
      expect(() => WorkspaceSnapshotSchema.parse(snapWithScore)).not.toThrow();
      expect(snapWithScore.settings.mainEffort).toBe('xhigh');
      expect(snapWithScore.settings.hiddenAgents).toEqual(['codex']);
      expect(snapWithScore.settings.hiddenModels).toEqual(['anthropic/claude-haiku-4.5']);
      // win-desk only reported cliProviders: ['antigravity'] & tools: ['node', 'git']
      expect(snapWithScore.settings.accounts).toEqual({
        claude: false,
        codex: false,
        antigravity: true,
        github: false,
      });
      expect(snapWithScore.routingRules.backend.effort).toBe('max');
      expect(snapWithScore.sessions.find((s) => s.id === 'S-10')?.effort).toBe('max');
      expect(snapWithScore.transcripts['S-10'][0]).toMatchObject({
        k: 'think',
        redacted: true,
      });
      expect(snapWithScore.schedules.find((s) => s.id === 'sch-effort')?.effort).toBe('xhigh');
      expect(snapWithScore.devices.find((d) => d.id === 'win-desk')?.diskVolumes).toEqual([
        { mount: 'C:', label: 'System', usedGb: 260, totalGb: 1000 },
        { mount: 'D:', label: 'Data', usedGb: 600, totalGb: 2000 },
      ]);
      expect(snapWithScore.benchmarks.code).toMatchObject({
        id: 'code',
        src: '手动录入',
        fetchedAt: '2026-12-21T17:35:00.000Z',
        scores: { 'anthropic/claude-opus-4.5': 84.5 },
      });
      expect(snapWithScore.settings.benchmarks.updatedAt).toBe('2026-12-21T17:35:00.000Z');

      // Clear the manual score via score: null
      await host.commitEvent({
        type: 'benchmark.score.set',
        actor: USER_ACTOR,
        entityType: 'benchmark',
        entityId: 'code',
        payload: {
          domain: 'code',
          modelId: 'anthropic/claude-opus-4.5',
          score: null,
          fetchedAt: '2026-12-21T17:36:00.000Z',
        },
      });
      const snapAfterClear = host.getSnapshot();
      expect(snapAfterClear.benchmarks.code.scores['anthropic/claude-opus-4.5']).toBeUndefined();
      expect(snapAfterClear.settings.benchmarks.updatedAt).toBe('2026-12-21T17:36:00.000Z');
      expect(host.rebuildFromEventLog()).toEqual(snapAfterClear);
    } finally {
      host.close();
    }
  });

  it('hydrates legacy v0.1.0 SQLite snapshots dropping chatgpt/gemini and applying Wave 2 defaults', () => {
    const tmpDir = makeTempDir('dynamic-kernel-legacy-');
    const dbPath = path.join(tmpDir, 'legacy.db');

    // Create a host, capture a valid snapshot, then rewrite it as a legacy v0.1.0 JSON blob directly in SQLite
    const initialHost = new KernelHost({ config: { dbPath } });
    const legacyRaw = structuredClone(initialHost.getSnapshot()) as unknown as Record<string, unknown>;
    initialHost.close();

    const legacySettings = legacyRaw.settings as Record<string, unknown>;
    delete legacySettings.mainEffort;
    delete legacySettings.hiddenAgents;
    delete legacySettings.hiddenModels;
    legacySettings.sandbox = { enabled: true };
    legacySettings.accounts = {
      claude: true,
      chatgpt: true,
      gemini: true,
      github: false,
    };
    legacyRaw.mode = 'prototype';
    legacyRaw.cliAccounts = [
      {
        provider: 'gemini',
        cliName: 'gemini',
        installed: true,
        authenticated: true,
        checkedAt: '2026-12-20T00:00:00.000Z',
      },
      {
        provider: 'claude',
        cliName: 'claude',
        installed: true,
        authenticated: true,
        checkedAt: '2026-12-20T00:00:00.000Z',
      },
    ];

    const migrated = WorkspaceSnapshotSchema.parse(migrateLegacySnapshot(legacyRaw));
    expect(migrated.mode).toBe('empty');
    expect(migrated.settings.mainEffort).toBe('high');
    expect(migrated.settings.hiddenAgents).toEqual([]);
    expect(migrated.settings.hiddenModels).toEqual([]);
    expect(migrated.settings.accounts).toEqual({
      claude: true,
      codex: false,
      antigravity: false,
      github: false,
    });
    expect('sandbox' in (migrated.settings as unknown as Record<string, unknown>)).toBe(false);
    expect(migrated.cliAccounts).toHaveLength(1);
    expect(migrated.cliAccounts?.[0].provider).toBe('claude');

    // Also verify EventStore.loadSnapshot() transparently migrates legacy JSON written to SQLite
    const store = new EventStore({ dbPath });
    try {
      store.saveSnapshot(0, legacyRaw as unknown as typeof migrated);
      const loaded = store.loadSnapshot();
      expect(loaded).not.toBeNull();
      expect(loaded!.state.settings.accounts).toEqual({
        claude: true,
        codex: false,
        antigravity: false,
        github: false,
      });
      expect(loaded!.state.settings.mainEffort).toBe('high');
      expect(loaded!.state.settings.hiddenAgents).toEqual([]);
      expect(loaded!.state.settings.hiddenModels).toEqual([]);
    } finally {
      store.close();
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
