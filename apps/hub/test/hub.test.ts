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
});
