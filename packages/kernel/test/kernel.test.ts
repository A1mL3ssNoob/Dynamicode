import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  WorkspaceSnapshotSchema,
  type CanonicalEvent,
  type EventActor,
  type HandoffPacket,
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
const SYSTEM_ACTOR: EventActor = { kind: 'system', id: 'kernel', name: 'Kernel' };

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

  it('respects DYNAMIC_HOME, DYNAMIC_PORT, DYNAMIC_SERVICE_NAME, and DYNAMIC_SEED_MODE env vars', () => {
    const fakeHome = path.resolve(os.tmpdir(), 'dynamic-env-home');
    const cfg = resolveKernelConfig(
      {},
      {
        DYNAMIC_CHANNEL: 'dev',
        DYNAMIC_HOME: '~/custom-dynamic-dev',
        DYNAMIC_PORT: '6180',
        DYNAMIC_SERVICE_NAME: 'my-ade-dev',
        DYNAMIC_SEED_MODE: 'prototype',
      },
      fakeHome,
    );

    expect(cfg.homeDir).toBe(path.join(fakeHome, 'custom-dynamic-dev'));
    expect(cfg.dbPath).toBe(path.join(fakeHome, 'custom-dynamic-dev', 'dynamic.db'));
    expect(cfg.port).toBe(6180);
    expect(cfg.serviceName).toBe('my-ade-dev');
    expect(cfg.seedMode).toBe('prototype');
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

      // Encrypted secrets vault in kv_meta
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
  it('applies mutations across all domains and reproduces identical state after dropping snapshot and replaying', async () => {
    const host = new KernelHost({
      config: { dbPath: ':memory:', seedMode: 'prototype' },
    });

    try {
      // 1. Project & Channel & Bot & Chat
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
        payload: { repo: 'you/ai-lab', ds: 'ds-ade' },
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
          model: 'opus',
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

      // 2. Thread, Session, Transcript, Model/Device Switch
      await host.commitEvent({
        type: 'thread.created',
        actor: BOT_ACTOR,
        entityType: 'thread',
        entityId: 'T-143',
        payload: {
          title: '微内核基准测试',
          channel: 'lab-ch',
          project: 'lab',
          model: 'opus',
          device: 'mac-mini',
          brief: {
            taskId: 'T-143',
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
        entityId: 'S-205',
        payload: {
          thread: 'T-143',
          title: 'S-205 基准测试',
          model: 'opus',
          device: 'mac-mini',
          cliProvider: 'claude',
          sandbox: 'workspace-write',
        },
      });
      await host.commitEvent({
        type: 'transcript.entry.appended',
        actor: BOT_ACTOR,
        entityType: 'transcript',
        entityId: 'S-205',
        payload: { id: 'tr-205-1', k: 'assistant', text: '正在初始化' },
      });
      await host.commitEvent({
        type: 'transcript.entry.updated',
        actor: BOT_ACTOR,
        entityType: 'transcript',
        entityId: 'S-205',
        payload: { itemId: 'tr-205-1', appendText: '…完成！' },
      });
      await host.commitEvent({
        type: 'session.paused',
        actor: USER_ACTOR,
        entityType: 'session',
        entityId: 'S-205',
        payload: {},
      });
      await host.commitEvent({
        type: 'session.resumed',
        actor: USER_ACTOR,
        entityType: 'session',
        entityId: 'S-205',
        payload: {},
      });
      await host.commitEvent({
        type: 'session.model.switched',
        actor: USER_ACTOR,
        entityType: 'session',
        entityId: 'S-205',
        payload: { model: 'codex', cliProvider: 'codex' },
      });
      await host.commitEvent({
        type: 'session.device.switched',
        actor: USER_ACTOR,
        entityType: 'session',
        entityId: 'S-205',
        payload: { device: 'win-desk' },
      });
      await host.commitEvent({
        type: 'thread.timeline.appended',
        actor: BOT_ACTOR,
        entityType: 'thread',
        entityId: 'T-143',
        payload: { icon: 'terminal', title: '基准完成：1000 条事件回放 12ms', session: 'S-205' },
      });

      // 3. Approval resolution syncing chat/thread/session/issue/review
      await host.commitEvent({
        type: 'approval.resolved',
        actor: USER_ACTOR,
        entityType: 'approval',
        entityId: 'ap-128',
        payload: { decision: 'approve', note: 'LGTM' },
      });

      // 4. Issue, Triage, Schedule
      await host.commitEvent({
        type: 'issue.created',
        actor: USER_ACTOR,
        entityType: 'issue',
        entityId: 'DYN-131',
        payload: {
          title: '补充 SQLite 回放压测',
          project: 'lab',
          pri: 2,
          subs: ['生成 1000 事件', '校验一致性'],
        },
      });
      await host.commitEvent({
        type: 'issue.updated',
        actor: USER_ACTOR,
        entityType: 'issue',
        entityId: 'DYN-131',
        payload: {
          status: 'progress',
          toggleSubtaskIndex: 0,
          addSubtask: '写报告',
          comment: '已完成初版脚本',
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

      // 5. CI, Review, Proto, Design System
      await host.commitEvent({
        type: 'ci.run.started',
        actor: SYSTEM_ACTOR,
        entityType: 'ci',
        entityId: '215',
        payload: {
          pr: 215,
          provider: 'GitHub Actions',
          checks: [{ name: 'test', status: 'run', dur: '—' }],
        },
      });
      await host.commitEvent({
        type: 'ci.run.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'ci',
        entityId: '215',
        payload: {
          pr: 215,
          result: 'ok',
          dur: '42s',
          checks: [{ name: 'test', status: 'ok', dur: '42s' }],
        },
      });
      await host.commitEvent({
        type: 'review.comment.action',
        actor: USER_ACTOR,
        entityType: 'review',
        entityId: '129',
        payload: { commentId: 'f-129-1', action: 'fix' },
      });
      await host.commitEvent({
        type: 'proto.page.updated',
        actor: USER_ACTOR,
        entityType: 'proto',
        entityId: 'orders',
        payload: { fixIssueId: 'd1' },
      });
      await host.commitEvent({
        type: 'proto.page.confirmed',
        actor: USER_ACTOR,
        entityType: 'proto',
        entityId: 'login',
        payload: {},
      });
      await host.commitEvent({
        type: 'design-system.created',
        actor: USER_ACTOR,
        entityType: 'design-system',
        entityId: 'ds-lab',
        payload: { duplicateFromId: 'ds-ade', name: 'Lab 规范' },
      });
      await host.commitEvent({
        type: 'design-system.updated',
        actor: USER_ACTOR,
        entityType: 'design-system',
        entityId: 'ds-lab',
        payload: { tokens: { radius: 10 } },
      });

      // 6. Device, Integration, Usage, Benchmark, Route, Guide, Release, Settings
      await host.commitEvent({
        type: 'device.status.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'device',
        entityId: 'win-book',
        payload: { status: 'online', cpu: 22, latency: '11 ms' },
      });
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
          session: 'S-205',
          model: 'opus',
          input: 10000,
          cache: 8000,
          output: 1200,
          ttft: 0.9,
          tps: 55,
          dur: 22.7,
        },
      });
      await host.commitEvent({
        type: 'benchmark.refreshed',
        actor: BOT_ACTOR,
        entityType: 'benchmark',
        entityId: 'swe',
        payload: { scores: { opus: 82.4 }, updatedAt: '11:00' },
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
        payload: { action: 'update' },
      });
      await host.commitEvent({
        type: 'release.rolled-back',
        actor: USER_ACTOR,
        entityType: 'release',
        entityId: 'release',
        payload: { targetVersion: '0.9.3' },
      });
      await host.commitEvent({
        type: 'setting.updated',
        actor: USER_ACTOR,
        entityType: 'setting',
        entityId: 'settings',
        payload: { theme: 'dark', notify: { urgent: false } },
      });

      const liveState = host.getSnapshot();

      // Verify schema compliance & key projected outcomes
      expect(() => WorkspaceSnapshotSchema.parse(liveState)).not.toThrow();
      expect(liveState.projects.find((p) => p.id === 'lab')?.repo).toBe('you/ai-lab');
      expect(liveState.bots['lab-ch'].memories).toHaveLength(1);
      expect(liveState.transcripts['S-205'][0]).toMatchObject({
        k: 'assistant',
        text: '正在初始化…完成！',
      });
      expect(liveState.sessions.find((s) => s.id === 'S-205')?.model).toBe('codex');
      expect(liveState.sessions.find((s) => s.id === 'S-205')?.device).toBe('win-desk');

      // Approval ap-128 synced across thread, session, issue, review
      expect(liveState.approvals['ap-128'].state).toBe('approved');
      expect(liveState.threads.find((t) => t.id === 'T-139')?.status).toBe('done');
      expect(liveState.sessions.find((s) => s.id === 'S-201')?.status).toBe('done');
      expect(liveState.issues.find((i) => i.id === 'DYN-129')?.status).toBe('done');
      const dyn131 = liveState.issues.find((i) => i.id === 'DYN-131');
      expect(dyn131?.desc).toBeUndefined();
      expect(dyn131?.comments).toHaveLength(1);
      expect(dyn131?.comments?.[0]).toMatchObject({
        author: '你',
        text: '已完成初版脚本',
      });
      expect(liveState.reviews['128'].state).toBe('merged');

      // Proto drift fixed & login confirmed
      expect(liveState.protoPages.find((p) => p.id === 'orders')?.state).toBe('done');
      expect(liveState.protoPages.find((p) => p.id === 'login')?.state).toBe('done');
      expect(liveState.designSystems.find((d) => d.id === 'ds-lab')?.tokens.radius).toBe(10);

      // Release rolled back & auto-update paused per docs/04
      expect(liveState.release.currentVersion).toBe('0.9.3');
      expect(liveState.settings.release.auto).toBe(false);
      expect(liveState.settings.theme).toBe('dark');
      expect(liveState.settings.notify.urgent).toBe(false);

      // Drop cached snapshot & rebuild strictly from append-only events table
      const rebuiltState = host.rebuildFromEventLog();
      expect(rebuiltState).toEqual(liveState);
      expect(rebuiltState.lastEventSeq).toBe(host.eventStore.getHeadSeq());
    } finally {
      host.close();
    }
  });

  it('never mutates input state in pure applyEvent()', () => {
    const host = new KernelHost({ config: { dbPath: ':memory:', seedMode: 'empty' } });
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
    const host = new KernelHost({ config: { dbPath: ':memory:', seedMode: 'empty' } });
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
      expect(issue?.comments?.[0]).toMatchObject({
        author: '你',
        text: '第一条评论',
      });
      expect(issue?.comments?.[1]).toMatchObject({
        author: '审核 Bot',
        text: '第二条结构化评论',
      });
      expect(host.rebuildFromEventLog()).toEqual(snap);
    } finally {
      host.close();
    }
  });

  it('truthfully syncs settings.accounts from live online devices without faking uninstalled CLIs', async () => {
    const host = new KernelHost({ config: { dbPath: ':memory:', seedMode: 'empty' } });
    try {
      // Clean empty workspace starts with all accounts false
      expect(host.getSnapshot().settings.accounts).toEqual({
        claude: false,
        chatgpt: false,
        gemini: false,
        github: false,
      });

      // Register a Windows worker with only claude + gh installed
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
            capabilities: ['Node 24', 'Claude Code', 'GitHub CLI'],
            tools: ['node', 'git', 'gh'],
            cliProviders: ['claude'],
            repos: [],
            uptime: '刚刚',
          },
        },
      });

      expect(host.getSnapshot().settings.accounts).toEqual({
        claude: true,
        chatgpt: false,
        gemini: false,
        github: true,
      });

      // User explicitly toggles claude off; a plain CPU heartbeat must respect that toggle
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

      // Device gains codex CLI -> chatgpt flips to true while explicit claude:false is preserved
      await host.commitEvent({
        type: 'device.status.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'device',
        entityId: 'win-local',
        payload: { cliProviders: ['claude', 'codex'] },
      });
      expect(host.getSnapshot().settings.accounts).toEqual({
        claude: false,
        chatgpt: true,
        gemini: false,
        github: true,
      });

      // Device goes offline -> all accounts flip back to false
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

      // Device comes back online -> installed CLIs flip back to true
      await host.commitEvent({
        type: 'device.status.updated',
        actor: SYSTEM_ACTOR,
        entityType: 'device',
        entityId: 'win-local',
        payload: { status: 'online' },
      });
      expect(host.getSnapshot().settings.accounts).toEqual({
        claude: true,
        chatgpt: true,
        gemini: false,
        github: true,
      });

      // Replay determinism check
      expect(host.rebuildFromEventLog()).toEqual(host.getSnapshot());
    } finally {
      host.close();
    }
  });
});

describe('Workspace Seed & Reset', () => {
  it('boots cleanly in empty mode by default when seedMode is omitted', () => {
    const host = new KernelHost({
      config: { dbPath: ':memory:' },
    });

    try {
      const snap = host.getSnapshot();
      expect(host.config.seedMode).toBe('empty');
      expect(snap.mode).toBe('empty');
      expect(snap.projects).toHaveLength(0);
      expect(snap.threads).toHaveLength(0);
      expect(snap.issues).toHaveLength(0);
      expect(snap.triage).toHaveLength(0);
      expect(snap.schedules).toHaveLength(0);
      expect(snap.protoPages).toHaveLength(0);
      expect(snap.designSystems).toHaveLength(0);
      expect(snap.devices).toHaveLength(0);
      expect(Object.keys(snap.reviews)).toHaveLength(0);
      expect(() => WorkspaceSnapshotSchema.parse(snap)).not.toThrow();
    } finally {
      host.close();
    }
  });

  it('supports prototype seed, reset to empty, further mutations, and deterministic replay across resets', async () => {
    const host = new KernelHost({
      config: { dbPath: ':memory:', seedMode: 'prototype' },
    });

    const emissions: UiEmission[] = [];
    host.eventBus.onUiEmission((e) => emissions.push(e));

    try {
      expect(host.getSnapshot().mode).toBe('prototype');
      expect(host.getSnapshot().projects.length).toBeGreaterThan(0);

      await host.resetWorkspace('empty');
      expect(host.getSnapshot().mode).toBe('empty');
      expect(host.getSnapshot().projects).toHaveLength(0);
      expect(host.getSnapshot().threads).toHaveLength(0);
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

      // Replaying from original prototype seed through workspace.reset -> project.created must match identically!
      const replayed = host.rebuildFromEventLog();
      expect(replayed).toEqual(liveAfterReset);
    } finally {
      host.close();
    }
  });
});

describe('Hot-Swappable OrchestratorEngine & EventBus', () => {
  it('registers multiple engines, hot-swaps active engine, delivers events without recursive loops, and persists handoffs', async () => {
    const bus = new KernelEventBus();
    const host = new KernelHost({
      config: { dbPath: ':memory:', seedMode: 'empty' },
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
          // Appending via contextStore should persist & project WITHOUT re-triggering onEvent recursively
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
      expect(uiEvents.some((e) => e.kind === 'toast' && e.text === 'v1 handled message')).toBe(true);
      expect(host.getSnapshot().chatMessages.main.at(-1)).toMatchObject({
        k: 'bot',
        text: 'v1 reply',
      });

      // Hot-swap to v2 at runtime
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
      const h1 = new KernelHost({ config: { dbPath, seedMode: 'empty' } });
      await h1.commitEvent({
        type: 'project.created',
        actor: USER_ACTOR,
        entityType: 'project',
        entityId: 'p-disk',
        payload: { name: 'Disk Persisted' },
      });
      // Append an event directly to store without updating snapshot to test boot catch-up
      h1.eventStore.append({
        type: 'project.updated',
        actor: USER_ACTOR,
        entityType: 'project',
        entityId: 'p-disk',
        payload: { repo: 'you/disk-persisted' },
      });
      h1.close();

      const h2 = new KernelHost({ config: { dbPath, seedMode: 'empty' } });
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
