import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { CliDetectionResult } from '@dynamic/model-gateway';
import type { DeviceNode, WorkspaceSnapshot } from '@dynamic/protocol';
import { createHubServer, type HubServerInstance } from '../src/server.js';

const MOCK_CLIS: CliDetectionResult[] = [
  {
    name: 'claude',
    installed: false,
    authHint: 'run claude',
    providerKind: 'claude',
    platform: process.platform,
  },
  {
    name: 'codex',
    installed: false,
    authHint: 'run codex login',
    providerKind: 'codex',
    platform: process.platform,
  },
  {
    name: 'gemini',
    installed: false,
    authHint: 'run gemini',
    providerKind: 'gemini',
    platform: process.platform,
  },
  {
    name: 'git',
    installed: true,
    version: '2.47.0',
    authHint: 'git credential',
    platform: process.platform,
  },
];

async function postJson<T = Record<string, unknown>>(
  baseUrl: string,
  route: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

async function getJson<T = Record<string, unknown>>(
  baseUrl: string,
  route: string,
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${route}`);
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

function waitForWsOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.OPEN) {
      resolve();
      return;
    }
    ws.once('open', () => resolve());
    ws.once('error', (err) => reject(err));
  });
}

function createMessageCollector(ws: WebSocket): {
  messages: Array<Record<string, unknown>>;
  waitFor: (
    predicate: (msg: Record<string, unknown>) => boolean,
    timeoutMs?: number,
  ) => Promise<Record<string, unknown>>;
} {
  const messages: Array<Record<string, unknown>> = [];
  const waiters: Array<{
    predicate: (msg: Record<string, unknown>) => boolean;
    resolve: (msg: Record<string, unknown>) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  ws.on('message', (raw) => {
    const text = typeof raw === 'string' ? raw : raw.toString('utf8');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    messages.push(parsed);
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const w = waiters[i];
      if (w.predicate(parsed)) {
        clearTimeout(w.timer);
        waiters.splice(i, 1);
        w.resolve(parsed);
      }
    }
  });

  const waitFor = (
    predicate: (msg: Record<string, unknown>) => boolean,
    timeoutMs = 5000,
  ): Promise<Record<string, unknown>> => {
    const existing = messages.find(predicate);
    if (existing) return Promise.resolve(existing);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.findIndex((w) => w.resolve === resolve);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for WebSocket message after ${timeoutMs}ms`));
      }, timeoutMs);
      waiters.push({ predicate, resolve, reject, timer });
    });
  };

  return { messages, waitFor };
}

describe('@dynamic/hub integration', () => {
  const servers: HubServerInstance[] = [];
  const tempDirs: string[] = [];

  async function startTestHub(
    overrides: Parameters<typeof createHubServer>[0] = {},
  ): Promise<HubServerInstance> {
    const server = await createHubServer({
      port: 0,
      inMemory: true,
      config: { seedMode: 'prototype' },
      scheduleTickIntervalMs: 0,
      autoDispatchJobs: false,
      detectedClisOverride: MOCK_CLIS,
      ...overrides,
    });
    servers.push(server);
    return server;
  }

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop()!;
      await s.close();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('boots cleanly with default empty workspace mode (no demo data) unless prototype seed is requested', async () => {
    const hub = await createHubServer({
      port: 0,
      inMemory: true,
      scheduleTickIntervalMs: 0,
      autoDispatchJobs: false,
      detectedClisOverride: MOCK_CLIS,
    });
    servers.push(hub);

    const health = await getJson<{ ok: boolean; mode: string }>(hub.url, '/api/health');
    expect(health.status).toBe(200);
    expect(health.data.ok).toBe(true);
    expect(health.data.mode).toBe('empty');

    const snapRes = await getJson<{ snapshot: WorkspaceSnapshot }>(hub.url, '/api/snapshot');
    expect(snapRes.status).toBe(200);
    const snap = snapRes.data.snapshot;
    expect(snap.mode).toBe('empty');
    expect(snap.projects).toHaveLength(0);
    expect(snap.issues).toHaveLength(0);
    expect(snap.threads).toHaveLength(0);
    expect(Object.keys(snap.reviews)).toHaveLength(0);
    expect(snap.protoPages).toHaveLength(0);
    expect(snap.channels.some((c) => c.id === 'main')).toBe(true);
  });

  it('serves /api/health, /api/snapshot, /api/events, /api/clis, and static SPA fallback', async () => {
    const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dynamic-hub-spa-'));
    tempDirs.push(staticDir);
    fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><html><body>Dynamic SPA</body></html>');

    const hub = await startTestHub({ staticDir });

    const health = await getJson<{
      ok: boolean;
      status: string;
      port: number;
      headSeq: number;
      activeOrchestrator: string;
      connectedWorkers: unknown[];
      detectedClis: CliDetectionResult[];
    }>(hub.url, '/api/health');

    expect(health.status).toBe(200);
    expect(health.data.ok).toBe(true);
    expect(health.data.status).toBe('ok');
    expect(health.data.port).toBe(hub.port);
    expect(health.data.activeOrchestrator).toContain('router-bot-v1');
    expect(health.data.detectedClis).toHaveLength(MOCK_CLIS.length);

    const snapRes = await getJson<{ snapshot: WorkspaceSnapshot; headSeq: number }>(
      hub.url,
      '/api/snapshot',
    );
    expect(snapRes.status).toBe(200);
    expect(snapRes.data.snapshot.mode).toBe('prototype');
    expect(snapRes.data.snapshot.projects.length).toBeGreaterThan(0);

    const clisRes = await getJson<{ ok: boolean; clis: CliDetectionResult[] }>(
      hub.url,
      '/api/clis',
    );
    expect(clisRes.status).toBe(200);
    expect(clisRes.data.ok).toBe(true);
    expect(clisRes.data.clis.some((c) => c.name === 'git' && c.installed)).toBe(true);

    const eventsRes = await getJson<{ events: unknown[]; headSeq: number }>(
      hub.url,
      '/api/events?since=0',
    );
    expect(eventsRes.status).toBe(200);
    expect(Array.isArray(eventsRes.data.events)).toBe(true);

    // Static SPA fallback for non-/api routes
    const spaRes = await fetch(`${hub.url}/settings/route`);
    expect(spaRes.status).toBe(200);
    expect(await spaRes.text()).toContain('Dynamic SPA');
  });

  it('serves CORS headers for Tauri v2 desktop and local dev origins on OPTIONS and /api/* requests', async () => {
    const hub = await startTestHub();

    const preflight = await fetch(`${hub.url}/api/snapshot`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://tauri.localhost',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'Content-Type',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('http://tauri.localhost');
    expect(preflight.headers.get('access-control-allow-methods')).toContain('POST');
    expect(preflight.headers.get('access-control-allow-headers')).toContain('Content-Type');
    expect(preflight.headers.get('access-control-allow-private-network')).toBe('true');
    expect(preflight.headers.get('vary')).toContain('Origin');

    for (const origin of [
      'http://tauri.localhost',
      'https://tauri.localhost',
      'tauri://localhost',
      'http://localhost:5175',
      'http://127.0.0.1:5175',
    ]) {
      const getRes = await fetch(`${hub.url}/api/snapshot`, {
        headers: { Origin: origin },
      });
      expect(getRes.status).toBe(200);
      expect(getRes.headers.get('access-control-allow-origin')).toBe(origin);
      expect(getRes.headers.get('vary')).toContain('Origin');
    }

    const postRes = await fetch(`${hub.url}/api/commands`, {
      method: 'POST',
      headers: {
        Origin: 'http://tauri.localhost',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ type: 'settings.update', payload: { font: 'sans' } }),
    });
    expect(postRes.status).toBe(200);
    expect(postRes.headers.get('access-control-allow-origin')).toBe('http://tauri.localhost');
  });

  it('orchestrates chat.send via Main Bot (small talk vs new work thread dispatch) and stores secrets in encrypted vault', async () => {
    const hub = await startTestHub();
    const beforeThreads = hub.kernel.getSnapshot().threads.length;

    // 1. Small talk -> direct bot reply, no new thread
    const smallTalk = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      {
        type: 'chat.send',
        payload: { channelId: 'main', text: '你好' },
      },
    );
    expect(smallTalk.status).toBe(200);
    expect(smallTalk.data.ok).toBe(true);
    expect(smallTalk.data.snapshot.threads.length).toBe(beforeThreads);
    const mainMsgs = smallTalk.data.snapshot.chatMessages.main;
    expect(mainMsgs[mainMsgs.length - 1]?.k).toBe('bot');

    // 2. Concrete work demand -> creates Thread + Session + Issue + dispatch card
    const demand = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      {
        type: 'chat.send',
        payload: {
          channelId: 'main',
          text: '给支付系统增加交易流水按月分组并支持导出 CSV 接口',
        },
      },
    );
    expect(demand.data.ok).toBe(true);
    expect(demand.data.snapshot.threads.length).toBe(beforeThreads + 1);
    const newestThread = demand.data.snapshot.threads[0];
    expect(newestThread.sessions.length).toBe(1);

    // 3. Secret Ask resolution -> stored ONLY in EventStore AES-256-GCM vault, never plain events
    const secretAsk = demand.data.snapshot.asks.find((a) => a.kind === 'secret');
    expect(secretAsk).toBeDefined();
    const secretVal = 'redis://default:super-secret-value-991@10.0.0.5:6379';
    const askRes = await postJson<{
      ok: boolean;
      data: { storedSecretKey: string };
      events: Array<{ payload: Record<string, unknown> }>;
    }>(hub.url, '/api/commands', {
      type: 'ask.resolve',
      payload: {
        id: secretAsk!.id,
        decision: 'secret',
        secretValue: secretVal,
      },
    });
    expect(askRes.data.ok).toBe(true);
    expect(hub.kernel.eventStore.getSecret(askRes.data.data.storedSecretKey)).toBe(secretVal);

    const allEventsSerialized = JSON.stringify(hub.kernel.eventStore.listAll());
    expect(allEventsSerialized).not.toContain(secretVal);
  });

  it('handles tasks, triage, schedules, review dual merge gate, benchmarks, routing, settings, sandbox sessions, and release rollback', async () => {
    const hub = await startTestHub();

    // 1. Task creation + status move + run
    const createdIssue = await postJson<{
      ok: boolean;
      data: { id: string };
      snapshot: WorkspaceSnapshot;
    }>(hub.url, '/api/commands', {
      type: 'issue.create',
      payload: {
        title: '补齐 Hub 端到端集成测试',
        project: hub.kernel.getSnapshot().projects[0]?.id ?? 'default',
        pri: 2,
      },
    });
    expect(createdIssue.data.ok).toBe(true);
    const issueId = createdIssue.data.data.id;

    const movedIssue = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      {
        type: 'issue.update',
        payload: { id: issueId, status: 'progress' },
      },
    );
    expect(movedIssue.data.snapshot.issues.find((i) => i.id === issueId)?.status).toBe('progress');

    // 2. Schedule creation using natural language parser
    const createdSchedule = await postJson<{
      ok: boolean;
      data: { id: string };
      snapshot: WorkspaceSnapshot;
    }>(hub.url, '/api/commands', {
      type: 'schedule.create',
      payload: {
        raw: '每周五晚上 8 点检查依赖安全漏洞并汇总报告',
      },
    });
    expect(createdSchedule.data.ok).toBe(true);
    const sched = createdSchedule.data.snapshot.schedules.find(
      (s) => s.id === createdSchedule.data.data.id,
    );
    expect(sched?.freq).toBe('weekly');
    expect(sched?.day).toBe('周五');
    expect(sched?.time).toBe('20:00');

    // 3. Review comment action & Dual Merge Gate enforcement
    const snap = hub.kernel.getSnapshot();
    const blockedReview = Object.values(snap.reviews).find(
      (r) => r.findings.some((f) => f.state === 'open' && (f.sev === 'P0' || f.sev === 'P1')),
    );
    expect(blockedReview).toBeDefined();

    // Attempting to approve a PR with open blocking review findings MUST be blocked
    const blockedApprove = await postJson<{ ok: boolean; error?: string }>(
      hub.url,
      '/api/commands',
      {
        type: 'approval.approve',
        payload: { pr: blockedReview!.pr },
      },
    );
    expect(blockedApprove.data.ok).toBe(false);
    expect(blockedApprove.data.error).toBeTruthy();

    // Ignore all open findings on that PR + mark CI ok, then verify merge gate allows approval
    for (const f of blockedReview!.findings) {
      if (f.state === 'open') {
        await postJson(hub.url, '/api/commands', {
          type: 'review.comment.action',
          payload: { pr: blockedReview!.pr, findingId: f.id, action: 'ignore' },
        });
      }
    }
    await hub.kernel.commitEvent(
      {
        type: 'ci.run.started',
        actor: { kind: 'system', id: 'test' },
        entityType: 'ci',
        entityId: String(blockedReview!.pr),
        payload: {
          pr: blockedReview!.pr,
          result: 'ok',
          checks: [{ name: 'test', status: 'ok', dur: '12s' }],
        },
      },
      { dispatch: false },
    );

    const allowedApprove = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      {
        type: 'approval.approve',
        payload: { pr: blockedReview!.pr },
      },
    );
    expect(allowedApprove.data.ok).toBe(true);
    expect(allowedApprove.data.snapshot.reviews[String(blockedReview!.pr)]?.state).toBe('merged');

    // 4. Benchmark refresh & Route update & Rewrite weights
    const benchRes = await postJson<{
      ok: boolean;
      message: string;
      data: { summary: string; changes: unknown[] };
    }>(hub.url, '/api/commands', {
      type: 'benchmark.refresh',
      payload: {},
    });
    expect(benchRes.data.ok).toBe(true);
    expect(benchRes.data.data.summary).toContain('评测已更新');

    const routeUpd = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      {
        type: 'route.update',
        payload: { id: 'backend', strategy: 'balanced', tolerancePct: 12 },
      },
    );
    expect(routeUpd.data.snapshot.routingRules.backend.strategy).toBe('balanced');
    expect(routeUpd.data.snapshot.routingRules.backend.tolerancePct).toBe(12);

    const rewriteRes = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      {
        type: 'route.rewriteWeights',
        payload: { id: 'backend' },
      },
    );
    expect(rewriteRes.data.ok).toBe(true);
    const weightSum = Object.values(rewriteRes.data.snapshot.routingRules.backend.weights).reduce(
      (a, b) => a + b,
      0,
    );
    expect(weightSum).toBe(100);

    // 5. Settings update + Explicit Sandbox mode session turn & model switch handoff
    const settingsRes = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      {
        type: 'settings.update',
        payload: { font: 'serif', sandbox: { enabled: true } },
      },
    );
    expect(settingsRes.data.ok).toBe(true);
    expect(settingsRes.data.snapshot.settings.font).toBe('serif');

    const sessCreate = await postJson<{
      ok: boolean;
      data: { id: string };
      snapshot: WorkspaceSnapshot;
    }>(hub.url, '/api/commands', {
      type: 'session.create',
      payload: {
        prompt: '检查分页查询性能',
        model: 'sonnet',
        device: 'win-desk',
        awaitTurn: true,
      },
    });
    expect(sessCreate.data.ok).toBe(true);
    const sid = sessCreate.data.data.id;
    expect(sessCreate.data.snapshot.transcripts[sid].length).toBeGreaterThan(1);

    const switchRes = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      {
        type: 'session.switchModel',
        payload: { id: sid, model: 'codex' },
      },
    );
    expect(switchRes.data.ok).toBe(true);
    expect(
      switchRes.data.snapshot.transcripts[sid].some((item) => item.k === 'handoff'),
    ).toBe(true);

    // 6. Release rollback pauses auto-update
    const currentRel = hub.kernel.getSnapshot().release;
    expect(currentRel.keptVersions.length).toBeGreaterThan(0);
    const rollbackRes = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      {
        type: 'release.rollback',
        payload: { targetVersion: currentRel.keptVersions[0] },
      },
    );
    expect(rollbackRes.data.ok).toBe(true);
    expect(rollbackRes.data.snapshot.release.currentVersion).toBe(currentRel.keptVersions[0]);
    expect(rollbackRes.data.snapshot.settings.release.auto).toBe(false);
  });

  it('supports /api/workspace/reset (empty), /api/workspace/seed (prototype), and live /ws broadcasts', async () => {
    const hub = await startTestHub();

    const ws = new WebSocket(hub.wsUrl);
    const collector = createMessageCollector(ws);
    await waitForWsOpen(ws);

    // Initial ws:snapshot arrives automatically on connect
    const initialMsg = await collector.waitFor((m) => m.type === 'ws:snapshot');
    expect((initialMsg.snapshot as WorkspaceSnapshot).mode).toBe('prototype');

    // Ping/pong works
    ws.send(JSON.stringify({ type: 'ws:ping', ts: new Date().toISOString() }));
    const pong = await collector.waitFor((m) => m.type === 'ws:pong');
    expect(pong.type).toBe('ws:pong');

    // Command execution broadcasts ws:event in real time
    await postJson(hub.url, '/api/commands', {
      type: 'channel.create',
      payload: { name: '实时测试频道' },
    });
    const evMsg = await collector.waitFor(
      (m) =>
        m.type === 'ws:event' &&
        (m.event as { type?: string })?.type === 'channel.created',
    );
    expect((evMsg.event as { payload?: { name?: string } }).payload?.name).toBe('实时测试频道');

    // Reset to empty broadcasts ws:snapshot with empty mode
    const resetRes = await postJson<{ ok: boolean; mode: string; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/workspace/reset',
      { mode: 'empty' },
    );
    expect(resetRes.data.ok).toBe(true);
    expect(resetRes.data.snapshot.mode).toBe('empty');
    expect(resetRes.data.snapshot.projects).toHaveLength(0);

    const emptySnapWs = await collector.waitFor(
      (m) =>
        m.type === 'ws:snapshot' &&
        (m.snapshot as WorkspaceSnapshot).mode === 'empty',
    );
    expect((emptySnapWs.snapshot as WorkspaceSnapshot).mode).toBe('empty');

    // Seed back to prototype
    const seedRes = await postJson<{ ok: boolean; mode: string; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/workspace/seed',
    );
    expect(seedRes.data.ok).toBe(true);
    expect(seedRes.data.snapshot.mode).toBe('prototype');
    expect(seedRes.data.snapshot.projects.length).toBeGreaterThan(0);

    ws.close();
  });

  it('registers live Worker over /ws/worker, validates token, dispatches jobs, relays terminal data, and marks offline on disconnect', async () => {
    const hub = await startTestHub({ workerToken: 'secret-worker-token' });

    const testDevice: DeviceNode = {
      id: 'worker-mac-test',
      name: 'Mac Studio Test',
      role: 'Worker',
      icon: 'laptop',
      os: 'macos',
      osVersion: 'macOS 15.2',
      arch: 'arm64',
      status: 'online',
      cpu: 18,
      mem: [16, 64],
      disk: [220, 1000],
      uptime: '4h',
      latency: '9ms',
      capabilities: ['Xcode', 'Docker'],
      tools: ['git', 'claude', 'xcrun'],
      cliProviders: ['claude'],
      repos: ['you/app'],
      tailscaleIp: '100.64.0.99',
    };

    // 1. Rejects wrong token
    const badWorker = new WebSocket(hub.workerWsUrl);
    const badClosePromise = new Promise<number>((resolve) => {
      badWorker.once('close', (code) => resolve(code));
    });
    await waitForWsOpen(badWorker);
    badWorker.send(
      JSON.stringify({
        type: 'ws:worker.register',
        device: testDevice,
        token: 'wrong-token',
      }),
    );
    expect(await badClosePromise).toBe(4001);

    // 2. Connect Web client to verify terminal relay too
    const webWs = new WebSocket(hub.wsUrl);
    const webCollector = createMessageCollector(webWs);
    await waitForWsOpen(webWs);
    await webCollector.waitFor((m) => m.type === 'ws:snapshot');

    // 3. Connect authorized Worker
    const workerWs = new WebSocket(hub.workerWsUrl);
    const workerCollector = createMessageCollector(workerWs);
    await waitForWsOpen(workerWs);

    workerWs.send(
      JSON.stringify({
        type: 'ws:worker.register',
        device: testDevice,
        token: 'secret-worker-token',
      }),
    );

    // Wait for registration event on Web WS
    await webCollector.waitFor(
      (m) =>
        m.type === 'ws:event' &&
        (m.event as { type?: string; entityId?: string }).type === 'device.registered' &&
        (m.event as { entityId?: string }).entityId === 'worker-mac-test',
    );
    expect(hub.getConnectedWorkers().some((w) => w.deviceId === 'worker-mac-test')).toBe(true);

    // Worker responds to dispatched exec.run job
    workerWs.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      if (msg.type === 'ws:worker.job') {
        const job = msg.job as { id: string; payload: { command?: string } };
        workerWs.send(
          JSON.stringify({
            type: 'ws:worker.result',
            result: {
              jobId: job.id,
              deviceId: 'worker-mac-test',
              ok: true,
              data: {
                stdout: `remote-executed:${job.payload.command ?? ''}`,
                stderr: '',
                exitCode: 0,
              },
              durationMs: 12,
            },
          }),
        );
      }
    });

    const execRes = await postJson<{
      ok: boolean;
      data: { stdout: string; deviceId: string };
    }>(hub.url, '/api/commands', {
      type: 'device.exec',
      payload: {
        deviceId: 'worker-mac-test',
        command: 'echo hello-worker',
      },
    });
    expect(execRes.data.ok).toBe(true);
    expect(execRes.data.data.deviceId).toBe('worker-mac-test');
    expect(execRes.data.data.stdout).toBe('remote-executed:echo hello-worker');

    // Terminal relay: Worker -> Hub -> Web client
    workerWs.send(
      JSON.stringify({
        type: 'ws:terminal.data',
        ptyId: 'pty-1',
        deviceId: 'worker-mac-test',
        data: 'hello from remote pty\r\n',
      }),
    );
    const termMsg = await webCollector.waitFor(
      (m) => m.type === 'ws:terminal.data' && m.ptyId === 'pty-1',
    );
    expect(termMsg.data).toBe('hello from remote pty\r\n');

    // Heartbeat updates CPU telemetry
    workerWs.send(
      JSON.stringify({
        type: 'ws:worker.heartbeat',
        deviceId: 'worker-mac-test',
        cpu: 42,
        mem: [20, 64],
        disk: [225, 1000],
        latency: '7ms',
      }),
    );
    await webCollector.waitFor(
      (m) =>
        m.type === 'ws:event' &&
        (m.event as { type?: string; entityId?: string }).type === 'device.status.updated' &&
        (m.event as { entityId?: string }).entityId === 'worker-mac-test',
    );
    expect(
      hub.kernel.getSnapshot().devices.find((d) => d.id === 'worker-mac-test')?.cpu,
    ).toBe(42);

    // Disconnect marks device offline
    expect(workerCollector.messages.length).toBeGreaterThanOrEqual(1);
    workerWs.close();
    await webCollector.waitFor(
      (m) =>
        m.type === 'ws:event' &&
        (m.event as { type?: string; entityId?: string; payload?: { status?: string } }).type ===
          'device.status.updated' &&
        (m.event as { entityId?: string }).entityId === 'worker-mac-test' &&
        (m.event as { payload?: { status?: string } }).payload?.status === 'offline',
    );
    expect(
      hub.kernel.getSnapshot().devices.find((d) => d.id === 'worker-mac-test')?.status,
    ).toBe('offline');

    webWs.close();
  });

  it('exercises full end-to-end user flow from default empty workspace with a live connected local Worker', async () => {
    const hub = await createHubServer({
      port: 0,
      inMemory: true,
      scheduleTickIntervalMs: 0,
      autoDispatchJobs: true,
      detectedClisOverride: MOCK_CLIS,
    });
    servers.push(hub);

    // Connect a live local Worker (simulating standalone desktop sidecar)
    const localDevice: DeviceNode = {
      id: 'worker-local-win',
      name: 'My Desktop',
      role: 'Worker',
      icon: 'monitor',
      os: 'windows',
      osVersion: 'Windows 11',
      arch: 'x64',
      status: 'online',
      cpu: 12,
      mem: [8, 32],
      disk: [120, 512],
      uptime: '1h',
      latency: '2ms',
      capabilities: ['Git', 'Node.js'],
      tools: ['powershell', 'git', 'claude'],
      cliProviders: ['claude'],
      repos: [],
      tailscaleIp: '100.64.0.10',
    };

    const workerWs = new WebSocket(hub.workerWsUrl);
    await waitForWsOpen(workerWs);

    // Worker handles both cli.turn (succeeding for claude, failing gracefully for uninstalled codex) and exec.run
    workerWs.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      if (msg.type !== 'ws:worker.job') return;
      const job = msg.job as {
        id: string;
        kind: string;
        sessionId?: string;
        payload: { command?: string; provider?: string; model?: string; prompt?: string };
      };
      if (job.kind === 'exec.run') {
        workerWs.send(
          JSON.stringify({
            type: 'ws:worker.result',
            result: {
              jobId: job.id,
              deviceId: localDevice.id,
              ok: true,
              data: {
                stdout: `win-ok:${job.payload.command ?? ''}`,
                stderr: '',
                exitCode: 0,
              },
              durationMs: 5,
            },
          }),
        );
        return;
      }
      if (job.kind === 'cli.turn') {
        if (job.payload.provider === 'codex' || job.payload.model === 'codex') {
          workerWs.send(
            JSON.stringify({
              type: 'ws:worker.result',
              result: {
                jobId: job.id,
                deviceId: localDevice.id,
                ok: false,
                error: 'CLI codex 未安装或未登录',
                durationMs: 4,
              },
            }),
          );
          return;
        }
        workerWs.send(
          JSON.stringify({
            type: 'ws:worker.chunk',
            jobId: job.id,
            sessionId: job.sessionId,
            chunk: { kind: 'text', text: `已完成处理：${job.payload.prompt ?? ''}` },
          }),
        );
        workerWs.send(
          JSON.stringify({
            type: 'ws:worker.result',
            result: {
              jobId: job.id,
              deviceId: localDevice.id,
              ok: true,
              data: {
                text: `已完成处理：${job.payload.prompt ?? ''}`,
              },
              durationMs: 15,
            },
          }),
        );
      }
    });

    workerWs.send(JSON.stringify({ type: 'ws:worker.register', device: localDevice }));

    // Wait for registration & auto-binding of defaultDevice on empty workspace
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 3000;
      const check = () => {
        const snap = hub.kernel.getSnapshot();
        if (
          snap.devices.some((d) => d.id === localDevice.id && d.status === 'online') &&
          snap.settings.defaultDevice === localDevice.id
        ) {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error('Timed out waiting for local worker registration'));
          return;
        }
        setTimeout(check, 20);
      };
      check();
    });

    const cmd = async <T = Record<string, unknown>>(
      type: string,
      payload: Record<string, unknown> = {},
    ) => {
      const res = await postJson<{
        ok: boolean;
        snapshot: WorkspaceSnapshot;
        data?: T;
        toast?: string;
        error?: string;
      }>(hub.url, '/api/commands', { type, payload });
      expect(res.status).toBe(200);
      return res.data;
    };

    // 1. Chat small talk & new demand on completely empty projects: []
    const hi = await cmd('chat.send', { channelId: 'main', text: '你好' });
    expect(hi.ok).toBe(true);
    expect(hi.snapshot.threads).toHaveLength(0);

    const firstDemand = await cmd('chat.send', {
      channelId: 'main',
      text: '帮我实现一个用户登录接口并补充单元测试',
    });
    expect(firstDemand.ok).toBe(true);
    expect(firstDemand.snapshot.threads).toHaveLength(1);
    expect(firstDemand.snapshot.threads[0].device).toBe(localDevice.id);
    expect(firstDemand.snapshot.issues).toHaveLength(1);

    // Wait for non-blocking background turn triggered by chat.send to transition thread & session to done
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 3000;
      const check = () => {
        const snap = hub.kernel.getSnapshot();
        const th = snap.threads[0];
        const sess = snap.sessions.find((s) => s.id === th?.sessions[0]);
        if (th?.status === 'done' && sess?.status === 'done') {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error(`Background chat.send turn did not complete (thread=${th?.status}, sess=${sess?.status})`));
          return;
        }
        setTimeout(check, 20);
      };
      check();
    });

    // 2. Project, Channel, Bot CRUD
    const proj = await cmd<{ id: string; channelId: string }>('project.create', {
      name: '账单系统',
      repo: 'me/billing',
    });
    expect(proj.ok).toBe(true);
    expect(proj.data?.id).toBeTruthy();
    expect(proj.data?.channelId).toBeTruthy();
    expect((await cmd('project.update', { id: proj.data!.id, frame: 'web' })).ok).toBe(true);

    const ch = await cmd<{ id: string }>('channel.create', {
      name: '需求讨论',
      project: proj.data!.id,
    });
    expect(ch.ok).toBe(true);
    expect((await cmd('channel.update', { id: ch.data!.id, muted: true })).ok).toBe(true);
    expect((await cmd('bot.update', { id: ch.data!.id, name: '账单助手' })).ok).toBe(true);
    const memAdd = await cmd('bot.memory.add', {
      id: ch.data!.id,
      kind: 'pref',
      text: '默认使用 TypeScript 严格模式',
    });
    expect(memAdd.ok).toBe(true);
    const memId = memAdd.snapshot.bots[ch.data!.id].memories[0].id;
    expect((await cmd('bot.memory.remove', { id: ch.data!.id, memoryId: memId })).ok).toBe(true);
    expect((await cmd('channel.delete', { id: ch.data!.id })).ok).toBe(true);

    // 3. Issue CRUD + structured comments (keeps desc clean) + run
    const iss = await cmd<{ id: string }>('issue.create', {
      title: '支持导出 PDF 账单',
      desc: '原始任务描述内容',
      project: proj.data!.id,
      pri: 2,
    });
    expect(iss.ok).toBe(true);
    expect((await cmd('issue.update', { id: iss.data!.id, status: 'progress' })).ok).toBe(true);
    const cmtRes = await cmd('issue.comment', { id: iss.data!.id, text: '先从月度账单开始' });
    expect(cmtRes.ok).toBe(true);
    const commentedIssue = cmtRes.snapshot.issues.find((i) => i.id === iss.data!.id);
    expect(commentedIssue?.desc).toBe('原始任务描述内容');
    expect(commentedIssue?.comments).toHaveLength(1);
    expect(commentedIssue?.comments?.[0]?.text).toBe('先从月度账单开始');
    const issRun = await cmd<{ threadId: string; sessionId: string }>('issue.run', {
      id: iss.data!.id,
      awaitTurn: true,
    });
    expect(issRun.ok).toBe(true);
    expect(issRun.data?.threadId).toBeTruthy();
    expect((await cmd('issue.delete', { id: iss.data!.id })).ok).toBe(true);

    // 4. Triage create -> accept & dismiss
    const tr1 = await cmd<{ id: string }>('triage.create', { raw: '给账单系统增加发票抬头管理' });
    expect(tr1.ok).toBe(true);
    expect((await cmd('triage.accept', { id: tr1.data!.id, status: 'todo' })).ok).toBe(true);
    const tr2 = await cmd<{ id: string }>('triage.create', { raw: '临时想法忽略' });
    expect((await cmd('triage.dismiss', { id: tr2.data!.id })).ok).toBe(true);

    // 5. Schedule CRUD + run
    const sch = await cmd<{ id: string }>('schedule.create', { raw: '每天早上 9 点检查账单对账异常' });
    expect(sch.ok).toBe(true);
    expect(sch.snapshot.schedules[0].device).toBe(localDevice.id);
    expect((await cmd('schedule.update', { id: sch.data!.id, on: false })).ok).toBe(true);
    expect((await cmd('schedule.run', { id: sch.data!.id })).ok).toBe(true);
    const schDup = await cmd<{ id: string }>('schedule.duplicate', { id: sch.data!.id });
    expect(schDup.ok).toBe(true);
    expect((await cmd('schedule.delete', { id: schDup.data!.id })).ok).toBe(true);

    // 6. Design System & Proto Workbench
    const ds = await cmd<{ id: string }>('design-system.create', {
      name: '账单规范',
      bindProject: proj.data!.id,
    });
    expect(ds.ok).toBe(true);
    expect((await cmd('design-system.update', { id: ds.data!.id, ver: 'v1.1' })).ok).toBe(true);
    const dsDup = await cmd<{ id: string }>('design-system.duplicate', { id: ds.data!.id });
    expect((await cmd('design-system.delete', { id: dsDup.data!.id })).ok).toBe(true);

    const pg = await cmd<{ id: string }>('proto.page.generate', {
      projectId: proj.data!.id,
      title: '账单列表页',
      feature: '账单管理',
      prompt: '支持按月筛选和导出按钮',
    });
    expect(pg.ok).toBe(true);
    const pg2 = await cmd<{ id: string }>('proto.page.generate', {
      projectId: proj.data!.id,
      title: '发票设置页',
      feature: '发票中心',
      prompt: '填写抬头与税号',
    });
    expect(pg2.ok).toBe(true);
    expect(
      pg2.snapshot.protoPages.filter((p) => p.project === proj.data!.id).length,
    ).toBe(2);
    expect(
      pg2.snapshot.projects.find((p) => p.id === proj.data!.id)?.features.map((f) => f.name),
    ).toEqual(expect.arrayContaining(['账单管理', '发票中心']));
    expect(
      (await cmd('proto.page.revise', { id: pg.data!.id, instruction: '增加筛选栏' })).ok,
    ).toBe(true);
    expect((await cmd('proto.page.confirm', { id: pg.data!.id })).ok).toBe(true);

    // 7. Session lifecycle (including live claude turn + graceful missing codex CLI error, NO HTTP 500)
    const s1 = await cmd<{ id: string }>('session.create', {
      prompt: '检查数据库连接池配置',
      model: 'sonnet',
      project: proj.data!.id,
      awaitTurn: true,
    });
    expect(s1.ok).toBe(true);
    expect(
      s1.snapshot.transcripts[s1.data!.id].some(
        (it) => it.k === 'assistant' && it.text.includes('已完成处理'),
      ),
    ).toBe(true);

    expect((await cmd('session.pause', { id: s1.data!.id })).ok).toBe(true);
    expect((await cmd('session.resume', { id: s1.data!.id })).ok).toBe(true);
    expect((await cmd('session.switchModel', { id: s1.data!.id, model: 'codex' })).ok).toBe(true);

    // Sending to uninstalled codex CLI returns HTTP 200 with clear actionable feedback in toast & transcript
    const missingCli = await cmd<{ ok: boolean; error?: string }>('session.send', {
      id: s1.data!.id,
      text: '用 codex 重构这段代码',
      awaitTurn: true,
    });
    expect(missingCli.ok).toBe(true);
    expect(missingCli.toast).toContain('CLI codex 未安装或未登录');
    expect(
      missingCli.snapshot.transcripts[s1.data!.id].some(
        (it) => it.k === 'assistant' && it.text.includes('CLI codex 未安装或未登录'),
      ),
    ).toBe(true);

    expect((await cmd('session.switchDevice', { id: s1.data!.id, device: localDevice.id })).ok).toBe(true);
    expect((await cmd('session.stop', { id: s1.data!.id })).ok).toBe(true);
    expect((await cmd('session.delete', { id: s1.data!.id })).ok).toBe(true);

    // 8. Device rescan (preserves non-CLI shell tools like powershell) & exec against live connected local Worker
    const rescanRes = await cmd('device.rescan', { id: 'local' });
    expect(rescanRes.ok).toBe(true);
    const rescannedDev = rescanRes.snapshot.devices.find((d) => d.id === localDevice.id);
    expect(rescannedDev?.tools).toContain('powershell');
    const execRes = await cmd<{ stdout: string; deviceId: string }>('device.exec', {
      deviceId: 'local',
      command: 'git status',
    });
    expect(execRes.ok).toBe(true);
    expect(execRes.data?.deviceId).toBe(localDevice.id);
    expect(execRes.data?.stdout).toBe('win-ok:git status');

    // 9. Settings, Benchmarks, Routing, Guide, Integrations
    expect((await cmd('settings.update', { theme: 'dark' })).ok).toBe(true);
    expect((await cmd('benchmark.refresh', {})).ok).toBe(true);
    expect((await cmd('route.update', { id: 'backend', strategy: 'balanced' })).ok).toBe(true);
    expect((await cmd('route.rewriteWeights', { id: 'backend' })).ok).toBe(true);
    expect((await cmd('guide.update', { content: '自定义编排指南' })).ok).toBe(true);
    const firstIntId = hub.kernel.getSnapshot().integrations[0]?.id;
    if (firstIntId) {
      expect((await cmd('integration.toggle', { id: firstIntId, on: true })).ok).toBe(true);
    }
    expect((await cmd('integration.add', { name: 'Linear MCP', cat: 'mcp' })).ok).toBe(true);

    // Verify full persistence via /api/snapshot & /api/events
    const finalSnap = await getJson<{ snapshot: WorkspaceSnapshot; headSeq: number }>(
      hub.url,
      '/api/snapshot',
    );
    expect(finalSnap.status).toBe(200);
    expect(finalSnap.data.headSeq).toBeGreaterThan(25);
    expect(finalSnap.data.snapshot.projects.some((p) => p.name === '账单系统')).toBe(true);
    expect(finalSnap.data.snapshot.settings.theme).toBe('dark');

    // 10. Workspace reset & seed MUST preserve live connected Worker in snapshot.devices & truthful accounts
    const resetEmpty = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/workspace/reset',
      { mode: 'empty' },
    );
    expect(resetEmpty.status).toBe(200);
    expect(resetEmpty.data.snapshot.devices.some((d) => d.id === localDevice.id && d.status === 'online')).toBe(true);
    expect(resetEmpty.data.snapshot.settings.defaultDevice).toBe(localDevice.id);
    expect(resetEmpty.data.snapshot.settings.accounts.claude).toBe(true);
    expect(resetEmpty.data.snapshot.settings.accounts.chatgpt).toBe(false);

    const seedProto = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/workspace/seed',
    );
    expect(seedProto.status).toBe(200);
    expect(seedProto.data.snapshot.devices.some((d) => d.id === localDevice.id && d.status === 'online')).toBe(true);

    workerWs.close();
  });
});
