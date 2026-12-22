import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { EventStore, KernelHost } from '@dynamic/kernel';
import type { CliDetectionResult } from '@dynamic/model-gateway';
import {
  DYNAMICODE_VERSION,
  type CliAccountStatus,
  type DeviceNode,
  type WorkspaceSnapshot,
} from '@dynamic/protocol';
import {
  createHubServer,
  parseGitHubSlugFromRemoteUrl,
  type HubServerInstance,
} from '../src/server.js';
import { createAgentTurnTracer } from '../src/trace-agent.js';
import { TraceRecorder } from '../src/trace.js';

const MOCK_CLIS: CliDetectionResult[] = [
  {
    name: 'claude',
    installed: true,
    version: '2.1.353',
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
    name: 'antigravity',
    installed: false,
    authHint: 'run agy login',
    providerKind: 'antigravity',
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

const CLAUDE_AUTH_ACCOUNTS: CliAccountStatus[] = [
  {
    provider: 'claude',
    cliName: 'claude',
    installed: true,
    authenticated: true,
    accountLabel: 'dev@example.com',
    planTier: 'max_5x',
    version: '2.1.353',
    checkedAt: '2026-12-21T00:00:00.000Z',
  },
  {
    provider: 'codex',
    cliName: 'codex',
    installed: false,
    authenticated: false,
    checkedAt: '2026-12-21T00:00:00.000Z',
  },
  {
    provider: 'antigravity',
    cliName: 'agy',
    installed: false,
    authenticated: false,
    checkedAt: '2026-12-21T00:00:00.000Z',
  },
];

const MOCK_OPENROUTER_PAYLOAD = {
  data: [
    {
      id: 'anthropic/claude-opus-4.6',
      name: 'Anthropic: Claude Opus 4.6',
      created: 1760000000,
      context_length: 200000,
      pricing: { prompt: '0.000005', completion: '0.000025', input_cache_read: '0.0000005' },
    },
    {
      id: 'anthropic/claude-sonnet-4.5',
      name: 'Anthropic: Claude Sonnet 4.5',
      created: 1759000000,
      context_length: 200000,
      pricing: { prompt: '0.000003', completion: '0.000015', input_cache_read: '0.0000003' },
    },
    {
      id: 'openai/gpt-5',
      name: 'OpenAI: GPT-5',
      created: 1760000000,
      context_length: 200000,
      pricing: { prompt: '0.000002', completion: '0.000010' },
    },
    {
      id: 'google/gemini-2.5-pro',
      name: 'Google: Gemini 2.5 Pro',
      created: 1760000000,
      context_length: 1000000,
      pricing: { prompt: '0.00000125', completion: '0.000010' },
    },
  ],
};

const MOCK_SWEBENCH_PAYLOAD = {
  leaderboards: [
    {
      name: 'Verified',
      results: [
        { name: 'Agent + Claude Opus 4.6', model_display: 'Claude Opus 4.6', resolved: 75.6, checked: true },
      ],
    },
  ],
};

function createMockLiveFetch(options: { failBenchmarks?: boolean } = {}): typeof fetch {
  return (async (input: string | URL) => {
    const url = String(input);
    if (url.includes('openrouter.ai')) {
      if (options.failBenchmarks) {
        return {
          ok: false,
          status: 503,
          statusText: 'Service Unavailable',
          json: async () => ({}),
          text: async () => '{}',
        } as Response;
      }
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => MOCK_OPENROUTER_PAYLOAD,
        text: async () => JSON.stringify(MOCK_OPENROUTER_PAYLOAD),
      } as Response;
    }
    if (url.includes('swe-bench')) {
      if (options.failBenchmarks) {
        return {
          ok: false,
          status: 502,
          statusText: 'Bad Gateway',
          json: async () => ({}),
          text: async () => '{}',
        } as Response;
      }
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => MOCK_SWEBENCH_PAYLOAD,
        text: async () => JSON.stringify(MOCK_SWEBENCH_PAYLOAD),
      } as Response;
    }
    return {
      ok: false,
      status: 404,
      statusText: 'Not Found',
      json: async () => ({}),
      text: async () => '{}',
    } as Response;
  }) as typeof fetch;
}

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
      scheduleTickIntervalMs: 0,
      releaseCheckIntervalMs: 0,
      autoDispatchJobs: false,
      disableLiveCatalogFetch: true,
      detectedClisOverride: MOCK_CLIS,
      detectedCliAccountsOverride: CLAUDE_AUTH_ACCOUNTS,
      fetchImpl: createMockLiveFetch(),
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

  it('boots cleanly with 0 fake models/benchmarks/demo data and removes /api/workspace/seed', async () => {
    const hub = await startTestHub();

    const health = await getJson<{ ok: boolean; mode: string }>(hub.url, '/api/health');
    expect(health.status).toBe(200);
    expect(health.data.ok).toBe(true);
    expect(health.data.mode).toBe('empty');

    const snapRes = await getJson<{ snapshot: WorkspaceSnapshot }>(hub.url, '/api/snapshot');
    expect(snapRes.status).toBe(200);
    const snap = snapRes.data.snapshot;
    expect(snap.mode).toBe('empty');
    expect(snap.models).toHaveLength(0);
    expect(snap.vendors).toHaveLength(0);
    expect(Object.keys(snap.benchmarks)).toHaveLength(0);
    expect(snap.projects).toHaveLength(0);
    expect(snap.issues).toHaveLength(0);
    expect(snap.threads).toHaveLength(0);
    expect(snap.sessions).toHaveLength(0);
    expect(Object.keys(snap.reviews)).toHaveLength(0);
    expect(snap.protoPages).toHaveLength(0);
    expect(snap.channels.some((c) => c.id === 'main')).toBe(true);

    // /api/workspace/seed has been completely removed
    const seedRes = await postJson(hub.url, '/api/workspace/seed');
    expect(seedRes.status).toBe(404);

    // Without authenticated models, benchmark.refresh & schedule.run fail honestly
    const benchNoCli = await postJson<{ ok: boolean; error?: string }>(hub.url, '/api/commands', {
      type: 'benchmark.refresh',
      payload: {},
    });
    expect(benchNoCli.data.ok).toBe(false);
    expect(benchNoCli.data.error).toContain('尚未登录任何 Coding Agent');
  });

  it('serves /api/health, /api/snapshot, /api/events, /api/clis, static SPA fallback, and Tauri/localhost CORS', async () => {
    const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dynamic-hub-spa-'));
    tempDirs.push(staticDir);
    fs.writeFileSync(
      path.join(staticDir, 'index.html'),
      '<!doctype html><html><body>Dynamicode SPA</body></html>',
    );

    const hub = await startTestHub({ staticDir });

    const health = await getJson<{
      ok: boolean;
      status: string;
      port: number;
      activeOrchestrator: string;
      detectedClis: CliDetectionResult[];
    }>(hub.url, '/api/health');
    expect(health.status).toBe(200);
    expect(health.data.ok).toBe(true);
    expect(health.data.port).toBe(hub.port);
    expect(health.data.activeOrchestrator).toContain('router-bot-v1');
    expect(health.data.detectedClis).toHaveLength(MOCK_CLIS.length);

    const clisRes = await getJson<{ ok: boolean; clis: CliDetectionResult[] }>(hub.url, '/api/clis');
    expect(clisRes.status).toBe(200);
    expect(clisRes.data.clis.some((c) => c.name === 'git' && c.installed)).toBe(true);

    const eventsRes = await getJson<{ events: unknown[]; headSeq: number }>(
      hub.url,
      '/api/events?since=0',
    );
    expect(eventsRes.status).toBe(200);
    expect(Array.isArray(eventsRes.data.events)).toBe(true);

    const spaRes = await fetch(`${hub.url}/settings/route`);
    expect(spaRes.status).toBe(200);
    expect(await spaRes.text()).toContain('Dynamicode SPA');

    // CORS preflight + GET + POST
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
    expect(preflight.headers.get('access-control-allow-private-network')).toBe('true');
    expect(preflight.headers.get('vary')).toContain('Origin');

    for (const origin of [
      'http://tauri.localhost',
      'https://tauri.localhost',
      'tauri://localhost',
      'http://localhost:5175',
      'http://127.0.0.1:5175',
    ]) {
      const getRes = await fetch(`${hub.url}/api/snapshot`, { headers: { Origin: origin } });
      expect(getRes.status).toBe(200);
      expect(getRes.headers.get('access-control-allow-origin')).toBe(origin);
    }

    const postRes = await fetch(`${hub.url}/api/commands`, {
      method: 'POST',
      headers: { Origin: 'http://tauri.localhost', 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'settings.update', payload: { font: 'sans' } }),
    });
    expect(postRes.status).toBe(200);
    expect(postRes.headers.get('access-control-allow-origin')).toBe('http://tauri.localhost');
  });

  it('syncs ONLY authenticated CLI provider models via catalog.synced and fetches REAL benchmarks with honest error handling', async () => {
    const hub = await startTestHub();

    const syncSummary = await hub.syncLiveCatalog(true);
    expect(syncSummary.authenticatedProviders).toEqual(['claude']);
    expect(syncSummary.modelsCount).toBe(2);

    const snap = hub.kernel.getSnapshot();
    expect(snap.vendors.map((v) => v.id)).toEqual(['anthropic']);
    expect(snap.models.every((m) => m.vendor === 'anthropic')).toBe(true);
    expect(snap.models.some((m) => m.id === 'anthropic/claude-opus-4.6')).toBe(true);
    expect(snap.models.some((m) => m.vendor === 'openai' || m.vendor === 'google')).toBe(false);
    expect(snap.settings.accounts.claude).toBe(true);
    expect(snap.settings.accounts.codex).toBe(false);
    expect(snap.settings.accounts.antigravity).toBe(false);
    expect(snap.settings.mainModel).toBe('anthropic/claude-opus-4.6');

    // Real benchmark refresh matches verified SWE-bench score & leaves unmatched models blank
    const benchOk = await postJson<{
      ok: boolean;
      snapshot: WorkspaceSnapshot;
      data: { sourcesSucceeded: string[] };
    }>(hub.url, '/api/commands', {
      type: 'benchmark.refresh',
      payload: {},
    });
    expect(benchOk.status).toBe(200);
    expect(benchOk.data.ok).toBe(true);
    expect(benchOk.data.data.sourcesSucceeded).toContain('SWE-bench Official');
    expect(benchOk.data.snapshot.benchmarks.swe?.scores['anthropic/claude-opus-4.6']).toBe(75.6);
    expect(benchOk.data.snapshot.benchmarks.swe?.scores['anthropic/claude-sonnet-4.5']).toBeUndefined();
    expect(benchOk.data.snapshot.benchmarks.swe?.verified).toBe(true);

    // Honest failure when all external benchmark sources fail
    const offlineHub = await startTestHub({
      fetchImpl: createMockLiveFetch({ failBenchmarks: true }),
    });
    await offlineHub.kernel.commitEvent(
      {
        type: 'catalog.synced',
        actor: { kind: 'system', id: 'test' },
        entityType: 'catalog',
        entityId: 'catalog',
        payload: {
          vendors: [{ id: 'anthropic', name: 'Anthropic' }],
          models: [
            { id: 'anthropic/claude-opus-4.6', vendor: 'anthropic', name: 'Claude Opus 4.6', note: 'test' },
          ],
          modelPrices: {},
          cliAccounts: CLAUDE_AUTH_ACCOUNTS,
        },
      },
      { dispatch: false },
    );

    const benchFail = await postJson<{ ok: boolean; error?: string }>(
      offlineHub.url,
      '/api/commands',
      { type: 'benchmark.refresh', payload: {} },
    );
    expect(benchFail.data.ok).toBe(false);
    expect(benchFail.data.error).toContain('拉取真实评测失败');
  });

  it(
    'enforces dual merge gate, stores ask secrets in encrypted vault, and keeps ci.rerun honest',
    async () => {
      const hub = await startTestHub();
      await hub.syncLiveCatalog(true);

      // Stub GitHub CLI adapter so the test stays deterministic and never stalls on Windows CI `gh.exe` / network latency
      hub.integrationsGateway.github.getPullRequestChecks = async (prNumber) => ({
        available: false,
        reason: 'command_failed',
        error: `no pull request found for #${prNumber}`,
      });

    // Seed a review + blocking finding + failing CI + secret ask via canonical events
    await hub.kernel.commitEvent(
      {
        type: 'review.started',
        actor: { kind: 'system', id: 'test' },
        entityType: 'review',
        entityId: '42',
        payload: { pr: 42, title: 'Fix billing query', thread: 'T-1' },
      },
      { dispatch: false },
    );
    await hub.kernel.commitEvent(
      {
        type: 'review.completed',
        actor: { kind: 'reviewer', id: 'test' },
        entityType: 'review',
        entityId: '42',
        payload: {
          pr: 42,
          verdict: 'block',
          risk: 'high',
          summary: 'Found P0 issue',
          findings: [
            {
              id: 'f-1',
              sev: 'P0',
              file: 'src/query.ts',
              line: 12,
              title: 'SQL injection',
              body: 'Concatenated SQL',
              code: [{ line: '12', sign: '+', code: 'db.query(`SELECT ${x}`)' }],
              fix: 'Use parameterized query',
              state: 'open',
            },
          ],
        },
      },
      { dispatch: false },
    );

    // Merge approval MUST be blocked when P0 review finding is open
    const blockedApprove = await postJson<{ ok: boolean; error?: string }>(
      hub.url,
      '/api/commands',
      { type: 'approval.approve', payload: { pr: 42 } },
    );
    expect(blockedApprove.data.ok).toBe(false);

    // Ignore finding + mark CI ok -> merge approval succeeds
    await postJson(hub.url, '/api/commands', {
      type: 'review.comment.action',
      payload: { pr: 42, findingId: 'f-1', action: 'ignore' },
    });
    await hub.kernel.commitEvent(
      {
        type: 'ci.run.started',
        actor: { kind: 'system', id: 'test' },
        entityType: 'ci',
        entityId: '42',
        payload: {
          pr: 42,
          result: 'ok',
          checks: [{ name: 'test', status: 'ok', dur: '10s' }],
        },
      },
      { dispatch: false },
    );
    const allowedApprove = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      { type: 'approval.approve', payload: { pr: 42 } },
    );
    expect(allowedApprove.data.ok).toBe(true);
    expect(allowedApprove.data.snapshot.reviews['42']?.state).toBe('merged');

    // Secret Ask resolution stores secret ONLY in AES-256-GCM vault, never plain events
    await hub.kernel.commitEvent(
      {
        type: 'ask.created',
        actor: { kind: 'bot', id: 'router-bot-v1' },
        entityType: 'ask',
        entityId: 'ask-sec-1',
        payload: {
          ask: {
            id: 'ask-sec-1',
            kind: 'secret',
            task: 'T-1',
            session: 'S-1',
            time: '12:00',
            title: '需要 REDIS_URL',
            doing: '连接缓存',
            why: '测试需要 Redis 连接串',
            after: '继续运行',
            detail: '提供 REDIS_URL',
            key: 'REDIS_URL',
            project: 'billing',
          },
        },
      },
      { dispatch: false },
    );
    const secretVal = 'redis://default:vault-secret-999@10.0.0.5:6379';
    const askRes = await postJson<{
      ok: boolean;
      data: { storedSecretKey: string };
    }>(hub.url, '/api/commands', {
      type: 'ask.resolve',
      payload: { id: 'ask-sec-1', decision: 'secret', secretValue: secretVal },
    });
    expect(askRes.data.ok).toBe(true);
    expect(hub.kernel.eventStore.getSecret(askRes.data.data.storedSecretKey)).toBe(secretVal);
    expect(JSON.stringify(hub.kernel.eventStore.listAll())).not.toContain(secretVal);

    // ci.rerun against a non-existent/unlinked PR returns honest error (never fakes a green pass!)
    const ciRes = await postJson<{ ok: boolean; error?: string }>(hub.url, '/api/commands', {
      type: 'ci.rerun',
      payload: { pr: 999999 },
    });
    expect(ciRes.data.ok).toBe(false);
    expect(ciRes.data.error).toContain('无法获取真实 GitHub CI 状态');
    },
    15_000,
  );

  it('broadcasts live /ws events & snapshot resets', async () => {
    const hub = await startTestHub();
    const ws = new WebSocket(hub.wsUrl);
    const collector = createMessageCollector(ws);
    await waitForWsOpen(ws);

    const initialMsg = await collector.waitFor((m) => m.type === 'ws:snapshot');
    expect((initialMsg.snapshot as WorkspaceSnapshot).mode).toBe('empty');

    ws.send(JSON.stringify({ type: 'ws:ping', ts: new Date().toISOString() }));
    const pong = await collector.waitFor((m) => m.type === 'ws:pong');
    expect(pong.type).toBe('ws:pong');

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

    const resetRes = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/workspace/reset',
    );
    expect(resetRes.data.ok).toBe(true);
    expect(resetRes.data.snapshot.channels.some((c) => c.name === '实时测试频道')).toBe(false);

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
      tools: ['zsh', 'git', 'claude', 'xcrun'],
      cliProviders: ['claude'],
      cliAccounts: CLAUDE_AUTH_ACCOUNTS,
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
      JSON.stringify({ type: 'ws:worker.register', device: testDevice, token: 'wrong-token' }),
    );
    expect(await badClosePromise).toBe(4001);

    // 2. Connect Web client + authorized Worker
    const webWs = new WebSocket(hub.wsUrl);
    const webCollector = createMessageCollector(webWs);
    await waitForWsOpen(webWs);
    await webCollector.waitFor((m) => m.type === 'ws:snapshot');

    const workerWs = new WebSocket(hub.workerWsUrl);
    await waitForWsOpen(workerWs);
    workerWs.send(
      JSON.stringify({
        type: 'ws:worker.register',
        device: testDevice,
        token: 'secret-worker-token',
      }),
    );

    await webCollector.waitFor(
      (m) =>
        m.type === 'ws:event' &&
        (m.event as { type?: string; entityId?: string }).type === 'device.registered' &&
        (m.event as { entityId?: string }).entityId === 'worker-mac-test',
    );
    expect(hub.getConnectedWorkers().some((w) => w.deviceId === 'worker-mac-test')).toBe(true);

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
      payload: { deviceId: 'worker-mac-test', command: 'echo hello-worker' },
    });
    expect(execRes.data.ok).toBe(true);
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

    // Heartbeat emits transient ws:device.telemetry without spamming SQLite event seq
    const seqBeforeHeartbeat = hub.kernel.eventStore.getHeadSeq();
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
    const telemetryMsg = await webCollector.waitFor(
      (m) => m.type === 'ws:device.telemetry' && m.deviceId === 'worker-mac-test',
    );
    expect(telemetryMsg.cpu).toBe(42);
    expect(telemetryMsg.latency).toBe(7);
    expect(hub.kernel.eventStore.getHeadSeq()).toBe(seqBeforeHeartbeat);

    // /api/snapshot overlays live in-memory telemetry without SQLite writes
    const snapAfterHb = await getJson<{ snapshot: WorkspaceSnapshot }>(hub.url, '/api/snapshot');
    expect(
      snapAfterHb.data.snapshot.devices.find((d) => d.id === 'worker-mac-test')?.cpu,
    ).toBe(42);

    // Terminal exit relay: Worker -> Hub -> Web client
    workerWs.send(
      JSON.stringify({
        type: 'ws:terminal.exit',
        ptyId: 'pty-1',
        deviceId: 'worker-mac-test',
        exitCode: 0,
      }),
    );
    const termExitMsg = await webCollector.waitFor(
      (m) => m.type === 'ws:terminal.exit' && m.ptyId === 'pty-1',
    );
    expect(termExitMsg.exitCode).toBe(0);

    workerWs.close();
    await webCollector.waitFor(
      (m) =>
        m.type === 'ws:event' &&
        (m.event as { type?: string; entityId?: string; payload?: { status?: string } }).type ===
          'device.status.updated' &&
        (m.event as { entityId?: string }).entityId === 'worker-mac-test' &&
        (m.event as { payload?: { status?: string } }).payload?.status === 'offline',
    );
    expect(hub.kernel.getSnapshot().devices.find((d) => d.id === 'worker-mac-test')?.status).toBe(
      'offline',
    );

    webWs.close();
  });

  it('exercises full end-to-end user flow from clean empty workspace with live authenticated local Worker', async () => {
    const hub = await createHubServer({
      port: 0,
      inMemory: true,
      scheduleTickIntervalMs: 0,
      autoDispatchJobs: true,
      disableLiveCatalogFetch: false,
      detectedClisOverride: MOCK_CLIS,
      detectedCliAccountsOverride: CLAUDE_AUTH_ACCOUNTS,
      fetchImpl: createMockLiveFetch(),
    });
    servers.push(hub);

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
      cliAccounts: CLAUDE_AUTH_ACCOUNTS,
      repos: [],
      tailscaleIp: '100.64.0.10',
    };

    const workerWs = new WebSocket(hub.workerWsUrl);
    await waitForWsOpen(workerWs);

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
              data: { stdout: `win-ok:${job.payload.command ?? ''}`, stderr: '', exitCode: 0 },
              durationMs: 5,
            },
          }),
        );
        return;
      }
      if (job.kind.startsWith('workspace.')) {
        workerWs.send(
          JSON.stringify({
            type: 'ws:worker.result',
            result: {
              jobId: job.id,
              deviceId: localDevice.id,
              ok: true,
              data: { path: 'C:/work/copy' },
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
        const promptText = job.payload.prompt ?? '';
        let replyText = `已完成处理：${promptText}`;
        if (promptText.endsWith('【用户消息】\n你好')) {
          replyText = '你好！我是实时模型回复，可以直接帮你想思路或拆任务。';
        } else if (promptText.includes('用户登录接口') && job.sessionId === 'main') {
          replyText =
            '收到，我为你创建一个后台执行线程来落地登录接口和单元测试。\n<dispatch_thread>{"title":"实现用户登录接口并补充单元测试","category":"backend","prompt":"实现用户登录接口并补充单元测试","summary":["实现登录 API 接口","补充完整单元测试"]}</dispatch_thread>';
        }
        workerWs.send(
          JSON.stringify({
            type: 'ws:worker.chunk',
            jobId: job.id,
            sessionId: job.sessionId,
            chunk: { kind: 'text', text: replyText },
          }),
        );
        workerWs.send(
          JSON.stringify({
            type: 'ws:worker.result',
            result: {
              jobId: job.id,
              deviceId: localDevice.id,
              ok: true,
              data: { text: replyText },
              durationMs: 15,
            },
          }),
        );
      }
    });

    workerWs.send(JSON.stringify({ type: 'ws:worker.register', device: localDevice }));

    // Wait for registration, defaultDevice binding, AND automatic catalog.synced
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 3000;
      const check = () => {
        const snap = hub.kernel.getSnapshot();
        if (
          snap.devices.some((d) => d.id === localDevice.id && d.status === 'online') &&
          snap.settings.defaultDevice === localDevice.id &&
          snap.models.length > 0
        ) {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error('Timed out waiting for local worker registration & catalog sync'));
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

    // 1. 100% real model-driven Main Bot chat (ZERO canned replies, ZERO regex auto-threads)
    const hi = await cmd<{ sessionId: string }>('chat.send', {
      channelId: 'main',
      text: '你好',
      awaitTurn: true,
    });
    expect(hi.ok).toBe(true);
    expect(hi.data?.sessionId).toBe('main');
    expect(hi.snapshot.threads).toHaveLength(0);
    const mainChatAfterHi = hi.snapshot.chatMessages.main ?? [];
    const lastBotAfterHi = [...mainChatAfterHi].reverse().find((m) => m.k === 'bot');
    expect(lastBotAfterHi?.k === 'bot' && lastBotAfterHi.text).toBe(
      '你好！我是实时模型回复，可以直接帮你想思路或拆任务。',
    );

    // Explicit `<dispatch_thread>` from the real model strips the tag from chat and opens a Thread + Session
    const firstDemand = await cmd<{ sessionId: string }>('chat.send', {
      channelId: 'main',
      text: '帮我实现一个用户登录接口并补充单元测试',
      awaitTurn: true,
    });
    expect(firstDemand.ok).toBe(true);
    expect(firstDemand.snapshot.threads).toHaveLength(1);
    expect(firstDemand.snapshot.threads[0].device).toBe(localDevice.id);
    expect(firstDemand.snapshot.threads[0].status).toBe('done');
    const mainChatAfterDemand = firstDemand.snapshot.chatMessages.main ?? [];
    expect(
      mainChatAfterDemand.some((m) => m.k === 'bot' && m.text.includes('<dispatch_thread>')),
    ).toBe(false);
    expect(
      mainChatAfterDemand.some((m) => m.k === 'bot' && m.text.includes('后台执行线程')),
    ).toBe(true);
    const execSess = firstDemand.snapshot.sessions.find(
      (s) => s.id === firstDemand.snapshot.threads[0].sessions[0],
    );
    expect(execSess?.status).toBe('done');

    // 2. Project, Channel, Bot CRUD
    const proj = await cmd<{ id: string; channelId: string }>('project.create', {
      name: '账单系统',
      repo: 'me/billing',
    });
    expect(proj.ok).toBe(true);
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
    const cmtRes = await cmd('issue.comment', { id: iss.data!.id, text: '先从月度账单开始' });
    const commentedIssue = cmtRes.snapshot.issues.find((i) => i.id === iss.data!.id);
    expect(commentedIssue?.desc).toBe('原始任务描述内容');
    expect(commentedIssue?.comments?.[0]?.text).toBe('先从月度账单开始');
    const issRun = await cmd<{ threadId: string; sessionId: string }>('issue.run', {
      id: iss.data!.id,
      awaitTurn: true,
    });
    expect(issRun.ok).toBe(true);
    expect((await cmd('issue.delete', { id: iss.data!.id })).ok).toBe(true);

    // 4. Triage + Schedule (real schedule.run opens Thread + Session!)
    const tr1 = await cmd<{ id: string }>('triage.create', { raw: '给账单系统增加发票抬头管理' });
    expect((await cmd('triage.accept', { id: tr1.data!.id, status: 'todo' })).ok).toBe(true);

    const sch = await cmd<{ id: string }>('schedule.create', {
      raw: '每天早上 9 点检查账单对账异常',
    });
    expect(sch.ok).toBe(true);
    const schRun = await cmd<{ threadId: string; sessionId: string }>('schedule.run', {
      id: sch.data!.id,
      awaitTurn: true,
    });
    expect(schRun.ok).toBe(true);
    expect(schRun.data?.threadId).toBeTruthy();
    expect(schRun.data?.sessionId).toBeTruthy();

    // 5. Design System & Multi-page Proto Workbench
    const ds = await cmd<{ id: string }>('design-system.create', {
      name: '账单规范',
      bindProject: proj.data!.id,
    });
    expect(ds.ok).toBe(true);
    const pg1 = await cmd<{ id: string }>('proto.page.generate', {
      projectId: proj.data!.id,
      title: '账单列表页',
      feature: '账单管理',
      prompt: '支持按月筛选',
    });
    const pg2 = await cmd<{ id: string }>('proto.page.generate', {
      projectId: proj.data!.id,
      title: '发票设置页',
      feature: '发票中心',
      prompt: '填写抬头与税号',
    });
    expect(pg2.snapshot.protoPages.filter((p) => p.project === proj.data!.id)).toHaveLength(2);
    expect((await cmd('proto.page.confirm', { id: pg1.data!.id })).ok).toBe(true);

    // 6. Session lifecycle + live claude turn + graceful missing codex CLI error
    const s1 = await cmd<{ id: string }>('session.create', {
      prompt: '检查数据库连接池配置',
      model: 'anthropic/claude-sonnet-4.5',
      project: proj.data!.id,
      awaitTurn: true,
    });
    expect(s1.ok).toBe(true);
    expect(
      s1.snapshot.transcripts[s1.data!.id].some(
        (it) => it.k === 'assistant' && it.text.includes('已完成处理'),
      ),
    ).toBe(true);

    expect((await cmd('session.switchModel', { id: s1.data!.id, model: 'codex' })).ok).toBe(true);
    const missingCli = await cmd<{ ok: boolean; error?: string }>('session.send', {
      id: s1.data!.id,
      text: '用 codex 重构这段代码',
      awaitTurn: true,
    });
    expect(missingCli.ok).toBe(true);
    expect(missingCli.toast).toContain('CLI codex 未安装或未登录');

    // 7. device.rescan preserves powershell + syncs catalog; device.exec routes to Worker
    const rescanRes = await cmd('device.rescan', { id: 'local' });
    expect(rescanRes.ok).toBe(true);
    expect(rescanRes.snapshot.devices.find((d) => d.id === localDevice.id)?.tools).toContain(
      'powershell',
    );
    const execRes = await cmd<{ stdout: string; deviceId: string }>('device.exec', {
      deviceId: 'local',
      command: 'git status',
    });
    expect(execRes.ok).toBe(true);
    expect(execRes.data?.stdout).toBe('win-ok:git status');

    // 8. /api/workspace/reset preserves live connected Worker + re-syncs real authenticated catalog
    const resetEmpty = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/workspace/reset',
    );
    expect(resetEmpty.status).toBe(200);
    expect(resetEmpty.data.snapshot.projects).toHaveLength(0);
    expect(
      resetEmpty.data.snapshot.devices.some((d) => d.id === localDevice.id && d.status === 'online'),
    ).toBe(true);
    expect(resetEmpty.data.snapshot.models.some((m) => m.id === 'anthropic/claude-opus-4.6')).toBe(
      true,
    );
    expect(resetEmpty.data.snapshot.settings.accounts.claude).toBe(true);
    expect(resetEmpty.data.snapshot.settings.accounts.codex).toBe(false);

    workerWs.close();
  });

  it('handles Wave 3 commands: agent.update, agent/model visibility, benchmark.score.set, effort forwarding, diskVolumes, integration.remove, and empty-thinking suppression', async () => {
    const dispatchedJobs: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    const hub = await startTestHub({
      autoDispatchJobs: true,
      updateAgentCli: async (provider) => ({
        ok: true,
        provider,
        command: provider === 'claude' ? 'claude update' : 'agy update',
        previousVersion: '2.1.352',
        newVersion: '2.1.353',
        stdout: 'Updated successfully',
        stderr: '',
      }),
    });

    await hub.syncLiveCatalog(true);

    // Health reports current DYNAMICODE_VERSION + runtime identity
    const health = await getJson<{ version: string; pid: number; channel: string }>(
      hub.url,
      '/api/health',
    );
    expect(health.data.version).toBe(DYNAMICODE_VERSION);
    expect(health.data.pid).toBe(process.pid);
    expect(health.data.channel).toBeTruthy();

    // Connect Worker with multi-disk diskVolumes and inspect effort + thinking chunks
    const workerDevice: DeviceNode = {
      id: 'worker-w3',
      name: 'Workstation',
      role: 'Worker',
      icon: 'monitor',
      os: 'windows',
      osVersion: 'Windows 11',
      arch: 'x64',
      status: 'online',
      cpu: 10,
      mem: [12, 64],
      disk: [1250, 3072],
      diskVolumes: [
        { mount: 'C:', label: 'System', usedGb: 450, totalGb: 1024 },
        { mount: 'D:', label: 'Data', usedGb: 800, totalGb: 2048 },
      ],
      uptime: '2h',
      latency: '3ms',
      capabilities: ['Git'],
      tools: ['powershell', 'git', 'claude'],
      cliProviders: ['claude'],
      cliAccounts: CLAUDE_AUTH_ACCOUNTS,
      repos: [],
      tailscaleIp: '100.64.0.22',
    };

    const workerWs = new WebSocket(hub.workerWsUrl);
    await waitForWsOpen(workerWs);

    workerWs.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      if (msg.type !== 'ws:worker.job') return;
      const job = msg.job as {
        id: string;
        kind: string;
        sessionId?: string;
        payload: Record<string, unknown>;
      };
      dispatchedJobs.push({ kind: job.kind, payload: job.payload });
      if (job.kind === 'cli.turn') {
        // Send an empty thinking chunk (MUST be suppressed), a redacted thinking chunk (MUST be kept),
        // a real thinking chunk, and a final text chunk
        workerWs.send(
          JSON.stringify({
            type: 'ws:worker.chunk',
            jobId: job.id,
            sessionId: job.sessionId,
            chunk: { kind: 'thinking', text: '   ' },
          }),
        );
        workerWs.send(
          JSON.stringify({
            type: 'ws:worker.chunk',
            jobId: job.id,
            sessionId: job.sessionId,
            chunk: { kind: 'thinking', text: '', redacted: true },
          }),
        );
        workerWs.send(
          JSON.stringify({
            type: 'ws:worker.chunk',
            jobId: job.id,
            sessionId: job.sessionId,
            chunk: { kind: 'text', text: 'Done with effort' },
          }),
        );
        workerWs.send(
          JSON.stringify({
            type: 'ws:worker.result',
            result: {
              jobId: job.id,
              deviceId: workerDevice.id,
              ok: true,
              data: { text: 'Done with effort' },
              durationMs: 10,
            },
          }),
        );
      }
    });

    workerWs.send(JSON.stringify({ type: 'ws:worker.register', device: workerDevice }));
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 3000;
      const check = () => {
        const dev = hub.kernel.getSnapshot().devices.find((d) => d.id === workerDevice.id);
        if (dev?.diskVolumes?.length === 2) {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error('Timed out waiting for diskVolumes registration'));
          return;
        }
        setTimeout(check, 20);
      };
      check();
    });

    // Heartbeat updates live diskVolumes cleanly via overlaid snapshot without SQLite spam
    workerWs.send(
      JSON.stringify({
        type: 'ws:worker.heartbeat',
        deviceId: workerDevice.id,
        cpu: 25,
        mem: [14, 64],
        disk: [1260, 3072],
        diskVolumes: [
          { mount: 'C:', label: 'System', usedGb: 460, totalGb: 1024 },
          { mount: 'D:', label: 'Data', usedGb: 800, totalGb: 2048 },
        ],
      }),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    const snapWithDisk = await getJson<{ snapshot: WorkspaceSnapshot }>(hub.url, '/api/snapshot');
    expect(
      snapWithDisk.data.snapshot.devices.find((d) => d.id === workerDevice.id)?.diskVolumes?.[0]
        ?.usedGb,
    ).toBe(460);

    // 1. agent.update
    const updRes = await postJson<{
      ok: boolean;
      data: { provider: string; newVersion: string };
    }>(hub.url, '/api/commands', {
      type: 'agent.update',
      payload: { provider: 'claude' },
    });
    expect(updRes.data.ok).toBe(true);
    expect(updRes.data.data.newVersion).toBe('2.1.353');

    // 2. agent.visibility & model.visibility
    const hideAgent = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      { type: 'agent.visibility', payload: { provider: 'codex', hidden: true } },
    );
    expect(hideAgent.data.snapshot.settings.hiddenAgents).toContain('codex');

    const hideModel = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      {
        type: 'model.visibility',
        payload: { modelId: 'anthropic/claude-sonnet-4.5', hidden: true },
      },
    );
    expect(hideModel.data.snapshot.settings.hiddenModels).toContain('anthropic/claude-sonnet-4.5');

    // 3. benchmark.score.set (set + preserve across benchmark.refresh + clear with null)
    const setScore = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      {
        type: 'benchmark.score.set',
        payload: {
          modelId: 'anthropic/claude-opus-4.6',
          domain: 'custom-code',
          score: 88.5,
        },
      },
    );
    expect(setScore.data.ok).toBe(true);
    expect(
      setScore.data.snapshot.benchmarks['custom-code']?.scores['anthropic/claude-opus-4.6'],
    ).toBe(88.5);

    const refreshAfterManual = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      { type: 'benchmark.refresh', payload: { useMainBot: false } },
    );
    expect(refreshAfterManual.data.ok).toBe(true);
    expect(
      refreshAfterManual.data.snapshot.benchmarks['custom-code']?.scores[
        'anthropic/claude-opus-4.6'
      ],
    ).toBe(88.5);

    const clearScore = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      {
        type: 'benchmark.score.set',
        payload: {
          modelId: 'anthropic/claude-opus-4.6',
          domain: 'custom-code',
          score: null,
        },
      },
    );
    expect(
      clearScore.data.snapshot.benchmarks['custom-code']?.scores['anthropic/claude-opus-4.6'],
    ).toBeUndefined();

    // 4. Effort forwarding + empty thinking suppression + redacted thinking preservation
    await postJson(hub.url, '/api/commands', {
      type: 'route.update',
      payload: { id: 'backend', effort: 'max' },
    });
    expect(hub.kernel.getSnapshot().routingRules.backend.effort).toBe('max');

    const sessRes = await postJson<{
      ok: boolean;
      data: { id: string };
      snapshot: WorkspaceSnapshot;
    }>(hub.url, '/api/commands', {
      type: 'session.create',
      payload: {
        prompt: '测试思考强度传递',
        model: 'anthropic/claude-opus-4.6',
        effort: 'high',
        awaitTurn: true,
      },
    });
    expect(sessRes.data.ok).toBe(true);
    const sid = sessRes.data.data.id;
    expect(dispatchedJobs[dispatchedJobs.length - 1]?.payload.effort).toBe('high');

    // Verify empty non-redacted thinking chunk was suppressed while redacted thinking was preserved
    const tr = sessRes.data.snapshot.transcripts[sid];
    const thinkItems = tr.filter((it) => it.k === 'think');
    expect(thinkItems).toHaveLength(1);
    expect(thinkItems[0].k === 'think' && thinkItems[0].redacted).toBe(true);

    // Effort-only session.switchModel updates effort cleanly without adding a handoff divider
    const beforeHandoffs = tr.filter((it) => it.k === 'handoff').length;
    const effortOnly = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      {
        type: 'session.switchModel',
        payload: {
          sessionId: sid,
          modelId: 'anthropic/claude-opus-4.6',
          effort: 'medium',
        },
      },
    );
    expect(effortOnly.data.ok).toBe(true);
    expect(effortOnly.data.snapshot.sessions.find((s) => s.id === sid)?.effort).toBe('medium');
    expect(
      effortOnly.data.snapshot.transcripts[sid].filter((it) => it.k === 'handoff').length,
    ).toBe(beforeHandoffs);

    // 5. integration.add + integration.remove
    const addInt = await postJson<{ ok: boolean; data: { id: string } }>(
      hub.url,
      '/api/commands',
      { type: 'integration.add', payload: { name: 'Custom MCP', cat: 'mcp', desc: 'Test MCP' } },
    );
    expect(addInt.data.ok).toBe(true);
    const rmInt = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      { type: 'integration.remove', payload: { id: addInt.data.data.id } },
    );
    expect(rmInt.data.ok).toBe(true);
    expect(rmInt.data.snapshot.integrations.some((i) => i.id === addInt.data.data.id)).toBe(false);

    workerWs.close();
  });

  it('performs real GitHub Releases check, enforces idle-session gate, downloads installer into updatesDir, and verifies SHA-256', async () => {
    const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dynamicode-hub-updates-'));
    tempDirs.push(tempHome);

    const assetName =
      process.platform === 'win32'
        ? 'Dynamicode_0.2.0_x64-setup.exe'
        : process.platform === 'darwin'
          ? `Dynamicode_0.2.0_${process.arch === 'arm64' ? 'aarch64' : 'x64'}.dmg`
          : 'Dynamicode_0.2.0_amd64.AppImage';

    const installerBytes = Buffer.from('DYNAMICODE-REAL-INSTALLER-PAYLOAD-0.2.0', 'utf8');
    const expectedSha = crypto.createHash('sha256').update(installerBytes).digest('hex');
    const directAssetUrl = `https://github.com/A1mL3ssNoob/Dynamicode/releases/download/v0.2.0/${assetName}`;
    const directSumsUrl =
      'https://github.com/A1mL3ssNoob/Dynamicode/releases/download/v0.2.0/SHA256SUMS.txt';
    const fetchedDownloadUrls: string[] = [];

    const releaseFetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.includes('api.github.com/repos/A1mL3ssNoob/Dynamicode/releases')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => [
            {
              tag_name: 'v0.2.0',
              name: 'Dynamicode v0.2.0',
              html_url: 'https://github.com/A1mL3ssNoob/Dynamicode/releases/tag/v0.2.0',
              draft: false,
              prerelease: false,
              published_at: '2026-12-21T16:00:00Z',
              body: '- Added real GitHub Releases self-updater\n- Improved live streaming',
              assets: [
                {
                  name: assetName,
                  size: installerBytes.length,
                  browser_download_url: directAssetUrl,
                },
                {
                  name: 'SHA256SUMS.txt',
                  size: 128,
                  browser_download_url: directSumsUrl,
                },
              ],
            },
          ],
        } as unknown as Response;
      }
      if (url.endsWith('/SHA256SUMS.txt')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          text: async () => `${expectedSha}  ${assetName}\n`,
          json: async () => ({}),
        } as unknown as Response;
      }
      if (url.endsWith(`/${assetName}`)) {
        fetchedDownloadUrls.push(url);
        // Simulate hk.gh-proxy.com returning 502 so mirror racing / failover picks another healthy mirror!
        if (url.startsWith('https://hk.gh-proxy.com/')) {
          return {
            ok: false,
            status: 502,
            statusText: 'Bad Gateway',
            json: async () => ({}),
          } as unknown as Response;
        }
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: new Headers({ 'content-length': String(installerBytes.length) }),
          arrayBuffer: async () =>
            installerBytes.buffer.slice(
              installerBytes.byteOffset,
              installerBytes.byteOffset + installerBytes.byteLength,
            ),
          json: async () => ({}),
        } as unknown as Response;
      }
      return {
        ok: false,
        status: 404,
        statusText: 'Not Found',
        json: async () => ({}),
      } as unknown as Response;
    }) as typeof fetch;

    const hub = await startTestHub({
      config: { homeDir: tempHome },
      fetchImpl: releaseFetch,
    });

    // 1. release.check discovers v0.2.0 + platform asset + SHA-256
    const checkRes = await postJson<{
      ok: boolean;
      snapshot: WorkspaceSnapshot;
      toast?: string;
    }>(hub.url, '/api/commands', {
      type: 'release.check',
      payload: {},
    });
    expect(checkRes.status).toBe(200);
    expect(checkRes.data.ok).toBe(true);
    expect(checkRes.data.snapshot.release.availableVersion).toBe('0.2.0');
    expect(checkRes.data.snapshot.release.availableTag).toBe('v0.2.0');
    expect(checkRes.data.snapshot.release.availableAssetName).toBe(assetName);
    expect(checkRes.data.snapshot.release.availableSha256).toBe(expectedSha);

    // 2. Idle-session gating blocks release.update while a session is actively running
    await hub.kernel.commitEvent(
      {
        type: 'session.created',
        actor: { kind: 'user', id: 'u1' },
        entityType: 'session',
        entityId: 'S-active',
        payload: {
          session: {
            id: 'S-active',
            title: 'Active Coding Session',
            model: 'anthropic/claude-opus-4.6',
            device: 'local',
            status: 'run',
            time: '16:00',
            state: '运行中',
          },
        },
      },
      { dispatch: false },
    );

    const gatedRes = await postJson<{
      ok: boolean;
      error?: string;
      data?: { waiting?: boolean; runningSessions?: number };
    }>(hub.url, '/api/commands', {
      type: 'release.update',
      payload: { force: false },
    });
    expect(gatedRes.status).toBe(200);
    expect(gatedRes.data.ok).toBe(false);
    expect(gatedRes.data.error).toContain('当前有会话正在运行');
    expect(gatedRes.data.data?.waiting).toBe(true);

    // 3. Force update uses default `downloadMirror: 'auto'` (mirror racing + failover past 502 hk.gh-proxy.com), verifies SHA-256, sets phase='ready' & updateKind='full'
    const dlRes = await postJson<{
      ok: boolean;
      snapshot: WorkspaceSnapshot;
      data?: {
        downloadedPath: string;
        sha256: string;
        verified: boolean;
        usedMirror?: boolean;
        usedUrl?: string;
        updateKind?: 'hot' | 'full';
      };
    }>(hub.url, '/api/commands', {
      type: 'release.update',
      payload: { force: true },
    });
    expect(dlRes.status).toBe(200);
    expect(dlRes.data.ok).toBe(true);
    expect(dlRes.data.data?.verified).toBe(true);
    expect(dlRes.data.data?.sha256).toBe(expectedSha);
    expect(dlRes.data.data?.usedMirror).toBe(true);
    expect(dlRes.data.data?.usedUrl).not.toContain('hk.gh-proxy.com');
    expect(dlRes.data.data?.updateKind).toBe('full');
    expect(fetchedDownloadUrls.some((u) => u.startsWith('https://hk.gh-proxy.com/'))).toBe(true);
    expect(dlRes.data.snapshot.release.phase).toBe('ready');
    expect(dlRes.data.snapshot.release.updateKind).toBe('full');
    expect(dlRes.data.snapshot.release.downloadProgress).toBe(1);
    const downloadedPath = dlRes.data.snapshot.release.downloadedPath!;
    expect(downloadedPath).toContain(path.join(tempHome, 'updates'));
    expect(fs.existsSync(downloadedPath)).toBe(true);
    expect(fs.readFileSync(downloadedPath)).toEqual(installerBytes);
  });

  it('heals stale persisted release state on startup (0.1.0 + 0.1.1 ready -> 0.1.4 clean), exposes visible Main Bot benchmark research session, and streams ordered ws:turn.status events', async () => {
    // 1. Startup version reconciliation on a pre-populated persisted KernelHost
    const store = new EventStore({ dbPath: ':memory:' });
    const preKernel = new KernelHost({ eventStore: store });
    await preKernel.commitEvent(
      {
        type: 'release.updated',
        actor: { kind: 'system', id: 'test' },
        entityType: 'release',
        entityId: 'release',
        payload: {
          currentVersion: '0.1.0',
          availableVersion: '0.1.1',
          availableTag: 'v0.1.1',
          phase: 'ready',
          downloadProgress: 1,
          downloadedPath: '/tmp/stale-0.1.1-setup.exe',
        },
      },
      { dispatch: false },
    );

    const hub = await startTestHub({
      kernel: preKernel,
      autoDispatchJobs: true,
    });

    const reconciledSnap = hub.kernel.getSnapshot();
    expect(reconciledSnap.release.currentVersion).toBe(DYNAMICODE_VERSION);
    expect(reconciledSnap.release.availableVersion).toBeNull();
    expect(reconciledSnap.release.phase).toBeNull();
    expect(reconciledSnap.release.downloadedPath).toBeUndefined();

    // Sync authenticated Claude models + connect Web client + connect Worker
    await hub.syncLiveCatalog(true);

    const webWs = new WebSocket(hub.wsUrl);
    const webCollector = createMessageCollector(webWs);
    await waitForWsOpen(webWs);
    await webCollector.waitFor((m) => m.type === 'ws:snapshot');

    const workerDevice: DeviceNode = {
      id: 'worker-v012',
      name: 'V012 Desktop',
      role: 'Worker',
      icon: 'monitor',
      os: 'windows',
      osVersion: 'Windows 11',
      arch: 'x64',
      status: 'online',
      cpu: 10,
      mem: [8, 32],
      disk: [100, 512],
      uptime: '1h',
      latency: '2ms',
      capabilities: ['Git'],
      tools: ['powershell', 'git', 'claude'],
      cliProviders: ['claude'],
      cliAccounts: CLAUDE_AUTH_ACCOUNTS,
      repos: [],
      tailscaleIp: '100.64.0.55',
    };

    const workerWs = new WebSocket(hub.workerWsUrl);
    await waitForWsOpen(workerWs);

    workerWs.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      if (msg.type !== 'ws:worker.job') return;
      const job = msg.job as {
        id: string;
        kind: string;
        sessionId?: string;
        payload: { prompt?: string };
      };
      if (job.kind !== 'cli.turn') return;

      const isResearch =
        (job.payload.prompt ?? '').includes('官方公开排行榜') ||
        (job.payload.prompt ?? '').includes('权威') ||
        (job.payload.prompt ?? '').includes('sourceUrl');
      const replyText = isResearch
        ? JSON.stringify({
            scores: [
              {
                modelId: 'anthropic/claude-sonnet-4.5',
                domain: 'reason',
                score: 84.2,
                sourceName: 'Official GPQA',
                sourceUrl: 'https://www.anthropic.com/news',
              },
            ],
          })
        : 'Real streaming answer';

      workerWs.send(
        JSON.stringify({
          type: 'ws:worker.chunk',
          jobId: job.id,
          sessionId: job.sessionId,
          chunk: { kind: 'thinking', text: 'Inspecting workspace files' },
        }),
      );
      workerWs.send(
        JSON.stringify({
          type: 'ws:worker.chunk',
          jobId: job.id,
          sessionId: job.sessionId,
          chunk: { kind: 'tool_start', callId: 'c1', verb: 'Read', arg: 'README.md' },
        }),
      );
      workerWs.send(
        JSON.stringify({
          type: 'ws:worker.chunk',
          jobId: job.id,
          sessionId: job.sessionId,
          chunk: { kind: 'tool_end', callId: 'c1', ok: true, out: '# Dynamicode' },
        }),
      );
      workerWs.send(
        JSON.stringify({
          type: 'ws:worker.chunk',
          jobId: job.id,
          sessionId: job.sessionId,
          chunk: { kind: 'text', text: replyText },
        }),
      );
      workerWs.send(
        JSON.stringify({
          type: 'ws:worker.result',
          result: {
            jobId: job.id,
            deviceId: workerDevice.id,
            ok: true,
            data: { text: replyText },
            durationMs: 18,
          },
        }),
      );
    });

    workerWs.send(JSON.stringify({ type: 'ws:worker.register', device: workerDevice }));
    await webCollector.waitFor(
      (m) =>
        m.type === 'ws:event' &&
        (m.event as { type?: string; entityId?: string }).type === 'device.registered' &&
        (m.event as { entityId?: string }).entityId === workerDevice.id,
    );

    // 2. Visible Main Bot benchmark research session (`useMainBot: true`, `awaitTurn: true`)
    const benchResearchRes = await postJson<{
      ok: boolean;
      snapshot: WorkspaceSnapshot;
      data?: { sessionId?: string; startedMainBot?: boolean };
    }>(hub.url, '/api/commands', {
      type: 'benchmark.refresh',
      payload: { useMainBot: true, awaitTurn: true },
    });
    expect(benchResearchRes.status).toBe(200);
    expect(benchResearchRes.data.ok).toBe(true);
    expect(benchResearchRes.data.data?.startedMainBot).toBe(true);
    const researchSid = benchResearchRes.data.data?.sessionId;
    expect(researchSid).toBeTruthy();

    const researchSess = benchResearchRes.data.snapshot.sessions.find((s) => s.id === researchSid);
    expect(researchSess?.title).toBe('主 Bot 联网补全模型评测');
    expect(researchSess?.sandbox).toBe('workspace-write');
    expect(researchSess?.status).toBe('done');
    expect(
      benchResearchRes.data.snapshot.transcripts[researchSid!]?.some((t) => t.k === 'user'),
    ).toBe(true);
    expect(
      benchResearchRes.data.snapshot.benchmarks['mainbot-reason']?.scores[
        'anthropic/claude-sonnet-4.5'
      ],
    ).toBe(84.2);

    // Also verify default non-blocking `useMainBot: true` returns immediately with sessionId
    const asyncBenchRes = await postJson<{
      ok: boolean;
      data?: { sessionId?: string; startedMainBot?: boolean };
    }>(hub.url, '/api/commands', {
      type: 'benchmark.refresh',
      payload: { useMainBot: true },
    });
    expect(asyncBenchRes.status).toBe(200);
    expect(asyncBenchRes.data.ok).toBe(true);
    expect(asyncBenchRes.data.data?.startedMainBot).toBe(true);
    expect(asyncBenchRes.data.data?.sessionId).toBeTruthy();
    await webCollector.waitFor(
      (m) =>
        m.type === 'ws:turn.status' &&
        m.sessionId === asyncBenchRes.data.data?.sessionId &&
        m.phase === 'completed',
    );

    // 3. Ordered real-time ws:turn.status events on session.create
    const sessRes = await postJson<{
      ok: boolean;
      data: { id: string; sessionId: string };
    }>(hub.url, '/api/commands', {
      type: 'session.create',
      payload: {
        prompt: '验证实时状态机阶段',
        model: 'anthropic/claude-opus-4.6',
        effort: 'high',
        awaitTurn: true,
      },
    });
    expect(sessRes.data.ok).toBe(true);
    const sid = sessRes.data.data.sessionId;

    await webCollector.waitFor(
      (m) =>
        m.type === 'ws:turn.status' &&
        m.sessionId === sid &&
        m.phase === 'completed',
    );

    // Finishing is news: the session is unread until someone opens it
    expect(hub.kernel.getSnapshot().sessions.find((s) => s.id === sid)?.unread).toBe(true);

    const turnPhases = webCollector.messages
      .filter((m) => m.type === 'ws:turn.status' && m.sessionId === sid)
      .map((m) => m.phase);

    expect(turnPhases).toEqual([
      'queued',
      'connecting',
      'waiting_model',
      'thinking',
      'tool_calling',
      'waiting_model',
      'streaming',
      'completed',
    ]);

    workerWs.close();
    webWs.close();
    preKernel.close();
    store.close();
  });

  it('records a usage trace without secrets, survives restarts, and exports one file', async () => {
    const traceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dynamicode-trace-'));
    tempDirs.push(traceDir);
    const opts = { traceDir, traceExportDir: traceDir };
    const first = await startTestHub(opts);
    const post = <T,>(hub: HubServerInstance, url: string, body: unknown) =>
      postJson<T>(hub.url, url, body);

    await post(first, '/api/trace', {
      entries: [
        { t: '2026-12-22T00:00:00.000Z', kind: 'deadclick', data: { on: 'button "发送"' } },
        { t: '2026-12-22T00:00:01.000Z', kind: 'click', data: { on: 'x'.repeat(5000), apiToken: 'hunter2' } },
        { nonsense: true },
      ],
    });
    await post(first, '/api/commands', {
      type: 'settings.update',
      payload: { theme: 'dark', note: `ghp_${'a'.repeat(36)} me@example.com ${os.homedir()}` },
    });
    await post(first, '/api/commands', { type: 'no.such.command', payload: {} });
    await first.close();

    const second = await startTestHub(opts);
    const exported = await post<{ ok: boolean; path: string }>(second, '/api/trace/export', {});
    expect(exported.data.ok).toBe(true);
    const text = gunzipSync(fs.readFileSync(exported.data.path)).toString('utf8');
    const entries = text.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    const kinds = entries.map((e) => e.kind);
    expect(kinds[0]).toBe('export');
    expect(kinds.filter((k) => k === 'start')).toHaveLength(2);
    expect(kinds).toEqual(expect.arrayContaining(['deadclick', 'click', 'command', 'event', 'stop']));
    expect(entries.find((e) => e.kind === 'command' && e.type === 'no.such.command')?.ok).toBe(false);
    expect(text).not.toMatch(/hunter2|ghp_|example\.com|x{600}/);
    expect(text).not.toContain(JSON.stringify(os.homedir()).slice(1, -1));

    // Turning it off stops recording at once
    await post(second, '/api/commands', { type: 'settings.update', payload: { trace: false } });
    await post(second, '/api/trace', { entries: [{ kind: 'after-off' }] });
    await second.close();
    const raw = fs.readdirSync(traceDir).filter((f) => f.endsWith('.jsonl'));
    expect(raw.map((f) => fs.readFileSync(path.join(traceDir, f), 'utf8')).join('')).not.toContain('after-off');
  });

  it('traces each agent turn in full and stores a repeated system prompt once', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dynamicode-trace-agent-'));
    tempDirs.push(dir);
    const recorder = new TraceRecorder(dir);
    const observe = createAgentTurnTracer(recorder);
    const longReply = '长'.repeat(3000);
    for (let i = 0; i < 2; i += 1) {
      const turn = observe({ sessionId: 'main', model: 'm', prompt: `第 ${i} 句`, systemPrompt: '你是主 Bot' });
      turn.onChunk({ kind: 'thinking', text: '先' });
      turn.onChunk({ kind: 'thinking', text: '想想' });
      turn.onChunk({ kind: 'tool_start', callId: 'c1', verb: 'read', arg: 'a.ts' });
      turn.onChunk({ kind: 'tool_end', callId: 'c1', ok: false, out: 'not found' });
      turn.onChunk({ kind: 'text', text: longReply, delta: true });
      turn.onEnd({ ok: true });
    }
    recorder.flush();
    const entries = fs
      .readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(entries.map((e) => e.kind)).toEqual([
      'agent.system',
      'agent.start',
      'agent.end',
      'agent.start',
      'agent.end',
    ]);
    expect(entries[1]).toMatchObject({ prompt: '第 0 句', system: entries[0].system });
    expect(entries[2].turn).toBe(entries[1].turn);
    expect(entries[2].steps).toMatchObject([
      { think: '先想想' },
      { tool: 'read', arg: 'a.ts', out: 'not found', ok: false },
      { say: longReply },
    ]);
  });

  it('resets WorkerHub sliding inactivity timeout on every ws:worker.chunk and broadcasts ws:session.chunk live', async () => {
    const hub = await startTestHub({
      workerInactivityTimeoutThresholdMs: 100,
    });

    const webWs = new WebSocket(hub.wsUrl);
    const webCollector = createMessageCollector(webWs);
    await waitForWsOpen(webWs);
    await webCollector.waitFor((m) => m.type === 'ws:snapshot');

    const workerDevice: DeviceNode = {
      id: 'worker-idle-test',
      name: 'Idle Timeout Worker',
      role: 'Worker',
      icon: 'monitor',
      os: 'windows',
      osVersion: 'Windows 11',
      arch: 'x64',
      status: 'online',
      cpu: 5,
      mem: [8, 32],
      disk: [100, 512],
      uptime: '1h',
      latency: '2ms',
      capabilities: ['Git'],
      tools: ['powershell', 'git', 'claude'],
      cliProviders: ['claude'],
      cliAccounts: CLAUDE_AUTH_ACCOUNTS,
      repos: [],
      tailscaleIp: '100.64.0.88',
    };

    const workerWs = new WebSocket(hub.workerWsUrl);
    await waitForWsOpen(workerWs);

    workerWs.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      if (msg.type !== 'ws:worker.job') return;
      const job = msg.job as {
        id: string;
        sessionId?: string;
        payload: { prompt?: string };
      };
      if (job.payload.prompt === 'stream-past-idle-timeout') {
        // Send 3 chunks spaced 70ms apart, then result at 260ms — total > 160ms idle timeout!
        setTimeout(() => {
          workerWs.send(
            JSON.stringify({
              type: 'ws:worker.chunk',
              jobId: job.id,
              sessionId: job.sessionId,
              chunk: { kind: 'thinking', text: 'Step 1' },
            }),
          );
        }, 70);
        setTimeout(() => {
          workerWs.send(
            JSON.stringify({
              type: 'ws:worker.chunk',
              jobId: job.id,
              sessionId: job.sessionId,
              chunk: { kind: 'text', text: 'Part 1 ' },
            }),
          );
        }, 140);
        setTimeout(() => {
          workerWs.send(
            JSON.stringify({
              type: 'ws:worker.chunk',
              jobId: job.id,
              sessionId: job.sessionId,
              chunk: { kind: 'text', text: 'Part 2' },
            }),
          );
        }, 210);
        setTimeout(() => {
          workerWs.send(
            JSON.stringify({
              type: 'ws:worker.result',
              result: {
                jobId: job.id,
                deviceId: workerDevice.id,
                ok: true,
                data: { text: 'Part 1 Part 2' },
                durationMs: 260,
              },
            }),
          );
        }, 260);
      }
      // For 'silent-hang', send nothing to verify inactivity timeout still fires cleanly
    });

    workerWs.send(JSON.stringify({ type: 'ws:worker.register', device: workerDevice }));
    await webCollector.waitFor(
      (m) =>
        m.type === 'ws:event' &&
        (m.event as { type?: string; entityId?: string }).type === 'device.registered' &&
        (m.event as { entityId?: string }).entityId === workerDevice.id,
    );

    const streamedChunks: unknown[] = [];
    const aliveRes = await hub.workerHub.dispatchJob(
      workerDevice.id,
      {
        id: 'job-idle-alive',
        kind: 'cli.turn',
        sessionId: 'S-idle-alive',
        timeoutMs: 160,
        payload: { prompt: 'stream-past-idle-timeout', provider: 'claude' },
      },
      {
        onChunk: (chunk) => streamedChunks.push(chunk),
      },
    );
    expect(aliveRes.ok).toBe(true);
    expect(streamedChunks).toHaveLength(3);

    await webCollector.waitFor(
      (m) =>
        m.type === 'ws:session.chunk' &&
        m.sessionId === 'S-idle-alive' &&
        (m.chunk as { text?: string })?.text === 'Part 2',
    );
    const wsChunks = webCollector.messages.filter(
      (m) => m.type === 'ws:session.chunk' && m.sessionId === 'S-idle-alive',
    );
    expect(wsChunks).toHaveLength(3);

    // Silent job with no chunks still times out after inactivity window
    const silentRes = await hub.workerHub.dispatchJob(workerDevice.id, {
      id: 'job-idle-silent',
      kind: 'cli.turn',
      sessionId: 'S-idle-silent',
      timeoutMs: 140,
      payload: { prompt: 'silent-hang', provider: 'claude' },
    });
    expect(silentRes.ok).toBe(false);
    expect(silentRes.error).toMatch(/秒没有响应/);

    workerWs.close();
    webWs.close();
  });

  it('v0.1.5: recovers zombie run/downloading/online states on startup and blocks untrusted cross-origin mutations with 403', async () => {
    const store = new EventStore({ dbPath: ':memory:' });
    const preKernel = new KernelHost({ eventStore: store });

    // Seed zombie states left behind by an abrupt crash
    await preKernel.commitEvent(
      {
        type: 'thread.created',
        actor: { kind: 'system', id: 'test' },
        entityType: 'thread',
        entityId: 'T-zombie',
        payload: {
          thread: {
            id: 'T-zombie',
            title: 'Zombie Thread',
            channel: 'main',
            status: 'run',
            model: 'anthropic/claude-opus-4.6',
            device: 'dev-zombie',
            progress: 0.4,
            tokens: '1K',
            cache: '0%',
            started: '10:00',
            sessions: ['S-zombie'],
          },
        },
      },
      { dispatch: false },
    );
    await preKernel.commitEvent(
      {
        type: 'session.created',
        actor: { kind: 'system', id: 'test' },
        entityType: 'session',
        entityId: 'S-zombie',
        payload: {
          session: {
            id: 'S-zombie',
            thread: 'T-zombie',
            title: 'Zombie Session',
            model: 'anthropic/claude-opus-4.6',
            device: 'dev-zombie',
            status: 'run',
            time: '10:00',
            state: '执行中',
          },
        },
      },
      { dispatch: false },
    );
    await preKernel.commitEvent(
      {
        type: 'review.started',
        actor: { kind: 'system', id: 'test' },
        entityType: 'review',
        entityId: '99',
        payload: { pr: 99, title: 'Zombie Review', thread: 'T-zombie' },
      },
      { dispatch: false },
    );
    await preKernel.commitEvent(
      {
        type: 'schedule.created',
        actor: { kind: 'system', id: 'test' },
        entityType: 'schedule',
        entityId: 'sch-zombie',
        payload: {
          schedule: {
            id: 'sch-zombie',
            name: 'Zombie Cron',
            prompt: 'check',
            freq: 'daily',
            time: '09:00',
            channel: 'main',
            model: 'anthropic/claude-opus-4.6',
            device: 'dev-zombie',
            notify: 'found',
            until: 'never',
            on: true,
            runs: [{ id: 'run-z1', time: '09:00', st: 'run', sum: 'running' }],
          },
        },
      },
      { dispatch: false },
    );
    await preKernel.commitEvent(
      {
        type: 'device.registered',
        actor: { kind: 'worker', id: 'dev-zombie' },
        entityType: 'device',
        entityId: 'dev-zombie',
        payload: {
          device: {
            id: 'dev-zombie',
            name: 'Zombie Box',
            role: 'Worker',
            icon: 'monitor',
            os: 'windows',
            osVersion: 'Windows 11',
            arch: 'x64',
            status: 'online',
            cpu: 10,
            mem: [8, 32],
            disk: [100, 512],
            uptime: '1h',
            latency: '2ms',
            capabilities: [],
            tools: [],
            cliProviders: [],
            repos: [],
          },
        },
      },
      { dispatch: false },
    );
    await preKernel.commitEvent(
      {
        type: 'release.updated',
        actor: { kind: 'system', id: 'test' },
        entityType: 'release',
        entityId: 'release',
        payload: {
          phase: 'downloading',
          downloadProgress: 0.45,
          downloadedPath: '/tmp/incomplete.exe',
        },
      },
      { dispatch: false },
    );

    let shutdownHookCalls = 0;
    const hub = await startTestHub({
      kernel: preKernel,
      onShutdownRequested: async () => {
        shutdownHookCalls += 1;
        await hub.close();
      },
    });
    const recovered = hub.kernel.getSnapshot();

    expect(recovered.sessions.find((s) => s.id === 'S-zombie')?.status).toBe('fail');
    expect(recovered.sessions.find((s) => s.id === 'S-zombie')?.state).toBe('服务重启中断');
    expect(recovered.threads.find((t) => t.id === 'T-zombie')?.status).toBe('fail');
    expect(recovered.reviews['99']?.state).toBe('done');
    expect(
      recovered.schedules.find((s) => s.id === 'sch-zombie')?.runs.find((r) => r.id === 'run-z1')
        ?.st,
    ).toBe('fail');
    expect(recovered.devices.find((d) => d.id === 'dev-zombie')?.status).toBe('offline');
    expect(recovered.release.phase).toBeNull();
    expect(recovered.release.downloadProgress).toBeUndefined();
    expect(recovered.release.downloadedPath).toBeUndefined();

    // Untrusted cross-origin POST /api/commands is rejected with 403 and no ACAO header
    const evilPost = await fetch(`${hub.url}/api/commands`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ type: 'settings.update', payload: { font: 'mono' } }),
    });
    expect(evilPost.status).toBe(403);
    expect(evilPost.headers.get('access-control-allow-origin')).toBeNull();
    expect(evilPost.headers.get('access-control-allow-private-network')).toBeNull();

    // Untrusted OPTIONS preflight also rejected with 403
    const evilPreflight = await fetch(`${hub.url}/api/commands`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://evil.example.com',
        'Access-Control-Request-Method': 'POST',
      },
    });
    expect(evilPreflight.status).toBe(403);
    expect(evilPreflight.headers.get('access-control-allow-origin')).toBeNull();

    // Loopback POST /api/admin/shutdown responds 200 and shuts down cleanly
    const shutdownRes = await postJson<{ ok: boolean; shuttingDown: boolean; pid: number }>(
      hub.url,
      '/api/admin/shutdown',
    );
    expect(shutdownRes.status).toBe(200);
    expect(shutdownRes.data.ok).toBe(true);
    expect(shutdownRes.data.shuttingDown).toBe(true);
    expect(shutdownRes.data.pid).toBe(process.pid);

    await new Promise<void>((resolve) => setTimeout(resolve, 60));
    expect(shutdownHookCalls).toBe(1);
    preKernel.close();
    store.close();
  });

  it('v0.1.5: replays mid-turn status & chunks on WS connect, preserves partial chunks on cancelJob, and respects pause/delete abort reasons', async () => {
    const hub = await startTestHub({ autoDispatchJobs: true });
    await hub.syncLiveCatalog(true);

    const workerDevice: DeviceNode = {
      id: 'worker-v015-ctrl',
      name: 'V015 Control Worker',
      role: 'Worker',
      icon: 'monitor',
      os: 'windows',
      osVersion: 'Windows 11',
      arch: 'x64',
      status: 'online',
      cpu: 10,
      mem: [8, 32],
      disk: [100, 512],
      uptime: '1h',
      latency: '2ms',
      capabilities: ['Git'],
      tools: ['powershell', 'git', 'claude'],
      cliProviders: ['claude'],
      cliAccounts: CLAUDE_AUTH_ACCOUNTS,
      repos: [],
      tailscaleIp: '100.64.0.77',
    };

    // Unregistered worker sending a non-register frame gets UNAUTHORIZED
    const unauthWs = new WebSocket(hub.workerWsUrl);
    const unauthCollector = createMessageCollector(unauthWs);
    await waitForWsOpen(unauthWs);
    unauthWs.send(
      JSON.stringify({
        type: 'ws:worker.heartbeat',
        deviceId: 'spoofed',
        cpu: 1,
        mem: [1, 8],
        disk: [1, 100],
      }),
    );
    const errMsg = await unauthCollector.waitFor((m) => m.type === 'ws:error');
    expect(errMsg.code).toBe('UNAUTHORIZED');
    unauthWs.close();

    // Connect registered Worker that streams chunks and holds the turn open until released/cancelled
    const workerWs = new WebSocket(hub.workerWsUrl);
    await waitForWsOpen(workerWs);

    const activeJobs = new Map<string, { sessionId?: string }>();
    workerWs.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      if (msg.type === 'ws:worker.job') {
        const job = msg.job as { id: string; sessionId?: string; payload: { prompt?: string } };
        activeJobs.set(job.id, { sessionId: job.sessionId });
        workerWs.send(
          JSON.stringify({
            type: 'ws:worker.chunk',
            jobId: job.id,
            sessionId: job.sessionId,
            chunk: { kind: 'thinking', text: 'Analyzing partial state' },
          }),
        );
        workerWs.send(
          JSON.stringify({
            type: 'ws:worker.chunk',
            jobId: job.id,
            sessionId: job.sessionId,
            chunk: { kind: 'tool_start', callId: 'tc-1', verb: 'Read', arg: 'src/app.ts' },
          }),
        );
        workerWs.send(
          JSON.stringify({
            type: 'ws:worker.chunk',
            jobId: job.id,
            sessionId: job.sessionId,
            chunk: { kind: 'text', text: 'Partial streamed answer' },
          }),
        );
      }
    });

    workerWs.send(JSON.stringify({ type: 'ws:worker.register', device: workerDevice }));
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 3000;
      const check = () => {
        if (hub.getConnectedWorkers().some((w) => w.deviceId === workerDevice.id)) {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error('Worker did not register in time'));
          return;
        }
        setTimeout(check, 20);
      };
      check();
    });

    // 1. Partial chunks preserved on workerHub.cancelJob
    const cancelJobPromise = hub.workerHub.dispatchJob(workerDevice.id, {
      id: 'job-cancel-partial',
      kind: 'cli.turn',
      sessionId: 'S-cancel-partial',
      payload: { prompt: 'hold-open', provider: 'claude' },
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 60));
    expect(hub.workerHub.cancelJob('job-cancel-partial')).toBe(true);
    const cancelledRes = await cancelJobPromise;
    expect(cancelledRes.ok).toBe(false);
    expect(Array.isArray((cancelledRes.data as { chunks?: unknown[] })?.chunks)).toBe(true);
    expect((cancelledRes.data as { chunks?: unknown[] }).chunks?.length).toBe(3);

    // 2. Start a streaming session -> connect a fresh Web `/ws` mid-turn -> verify replay frames!
    const sPause = await postJson<{ ok: boolean; data: { sessionId: string } }>(
      hub.url,
      '/api/commands',
      {
        type: 'session.create',
        payload: {
          prompt: 'long-turn-for-replay-and-pause',
          model: 'anthropic/claude-opus-4.6',
        },
      },
    );
    expect(sPause.data.ok).toBe(true);
    const pauseSid = sPause.data.data.sessionId;
    await new Promise<void>((resolve) => setTimeout(resolve, 80));

    const lateWebWs = new WebSocket(hub.wsUrl);
    const lateCollector = createMessageCollector(lateWebWs);
    await waitForWsOpen(lateWebWs);
    await lateCollector.waitFor((m) => m.type === 'ws:snapshot');
    const replayedStatus = await lateCollector.waitFor(
      (m) => m.type === 'ws:turn.status' && m.sessionId === pauseSid,
    );
    expect(replayedStatus.phase).toBe('streaming');
    const replayedText = await lateCollector.waitFor(
      (m) =>
        m.type === 'ws:session.chunk' &&
        m.sessionId === pauseSid &&
        (m.chunk as { kind?: string; text?: string })?.kind === 'text',
    );
    expect((replayedText.chunk as { text?: string }).text).toBe('Partial streamed answer');
    lateWebWs.close();

    // 3. `session.pause` flushes partial chunks & keeps `status === 'pause'` (NEVER overwritten to 'done'!)
    const pauseRes = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      { type: 'session.pause', payload: { id: pauseSid } },
    );
    expect(pauseRes.data.ok).toBe(true);
    await new Promise<void>((resolve) => setTimeout(resolve, 60));
    const snapAfterPause = hub.kernel.getSnapshot();
    expect(snapAfterPause.sessions.find((s) => s.id === pauseSid)?.status).toBe('pause');
    expect(
      snapAfterPause.transcripts[pauseSid]?.some(
        (it) => it.k === 'assistant' && it.text.includes('Partial streamed answer'),
      ),
    ).toBe(true);

    // 4. `session.delete` mid-turn does NOT resurrect transcripts or session state
    const sDel = await postJson<{ ok: boolean; data: { sessionId: string } }>(
      hub.url,
      '/api/commands',
      {
        type: 'session.create',
        payload: {
          prompt: 'long-turn-for-delete',
          model: 'anthropic/claude-opus-4.6',
        },
      },
    );
    const delSid = sDel.data.data.sessionId;
    await new Promise<void>((resolve) => setTimeout(resolve, 60));

    const delRes = await postJson<{ ok: boolean }>(hub.url, '/api/commands', {
      type: 'session.delete',
      payload: { id: delSid },
    });
    expect(delRes.data.ok).toBe(true);
    await new Promise<void>((resolve) => setTimeout(resolve, 60));
    const snapAfterDel = hub.kernel.getSnapshot();
    expect(snapAfterDel.sessions.some((s) => s.id === delSid)).toBe(false);
    expect(snapAfterDel.transcripts[delSid]).toBeUndefined();

    workerWs.close();
  });

  it('v0.1.6: supports /api/attachments upload/serve, image-only chat/session turns, project.localPath/session.cwd routing (never GitHub slug), and syncLiveCatalog(false) 30s dedup', async () => {
    const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dynamicode-hub-v016-'));
    tempDirs.push(tempHome);

    let openRouterFetchCount = 0;
    const baseFetch = createMockLiveFetch();
    const countingFetch = (async (input: string | URL, init?: RequestInit) => {
      if (String(input).includes('openrouter.ai')) {
        openRouterFetchCount += 1;
      }
      return baseFetch(input, init);
    }) as typeof fetch;

    const hub = await startTestHub({
      config: { homeDir: tempHome },
      autoDispatchJobs: true,
      fetchImpl: countingFetch,
    });

    // 1. syncLiveCatalog(false) 30s deduplication
    const s1 = await hub.syncLiveCatalog(false);
    expect(s1.modelsCount).toBe(2);
    expect(openRouterFetchCount).toBe(1);
    const s2 = await hub.syncLiveCatalog(false);
    expect(s2.modelsCount).toBe(2);
    expect(openRouterFetchCount).toBe(1); // deduplicated!
    await hub.syncLiveCatalog(true);
    expect(openRouterFetchCount).toBe(2); // forceRefresh bypasses dedup

    // 2. POST /api/attachments + GET /api/attachments/:id + traversal protection
    const tinyPngBytes = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
      'hex',
    );
    const uploadRes = await postJson<{
      ok: boolean;
      attachment: {
        id: string;
        kind: 'image' | 'file';
        name: string;
        mimeType: string;
        size: number;
        url: string;
        path: string;
      };
    }>(hub.url, '/api/attachments', {
      name: 'screenshot.png',
      mimeType: 'image/png',
      dataBase64: `data:image/png;base64,${tinyPngBytes.toString('base64')}`,
    });
    expect(uploadRes.status).toBe(200);
    expect(uploadRes.data.ok).toBe(true);
    const att = uploadRes.data.attachment;
    expect(att.kind).toBe('image');
    expect(att.mimeType).toBe('image/png');
    expect(att.size).toBe(tinyPngBytes.length);
    expect(att.url).toBe(`/api/attachments/${att.id}`);
    expect(fs.existsSync(att.path)).toBe(true);

    const fetchedAtt = await fetch(`${hub.url}${att.url}`);
    expect(fetchedAtt.status).toBe(200);
    expect(fetchedAtt.headers.get('content-type')).toBe('image/png');
    expect(fetchedAtt.headers.get('cache-control')).toContain('immutable');
    const fetchedBuf = Buffer.from(await fetchedAtt.arrayBuffer());
    expect(fetchedBuf.equals(tinyPngBytes)).toBe(true);

    // Path traversal / invalid IDs rejected cleanly
    const badAtt = await fetch(`${hub.url}/api/attachments/..%2Fsecret.txt`);
    expect(badAtt.status).toBe(400);
    const missingAtt = await fetch(`${hub.url}/api/attachments/att-doesnotexist.png`);
    expect(missingAtt.status).toBe(404);

    // Connect Worker to capture dispatched WorkerJobs (repoPath + attachments)
    const workerDevice: DeviceNode = {
      id: 'worker-v016',
      name: 'V016 Worker',
      role: 'Worker',
      icon: 'monitor',
      os: 'windows',
      osVersion: 'Windows 11',
      arch: 'x64',
      status: 'online',
      cpu: 10,
      mem: [8, 32],
      disk: [100, 512],
      uptime: '1h',
      latency: '2ms',
      capabilities: ['Git'],
      tools: ['powershell', 'git', 'claude'],
      cliProviders: ['claude'],
      cliAccounts: CLAUDE_AUTH_ACCOUNTS,
      repos: [],
      tailscaleIp: '100.64.0.91',
    };

    const capturedJobs: Array<{
      repoPath?: string;
      sessionId?: string;
      payload: Record<string, unknown>;
    }> = [];

    const workerWs = new WebSocket(hub.workerWsUrl);
    await waitForWsOpen(workerWs);
    workerWs.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      if (msg.type !== 'ws:worker.job') return;
      const job = msg.job as {
        id: string;
        kind: string;
        sessionId?: string;
        repoPath?: string;
        payload: Record<string, unknown>;
      };
      if (job.kind !== 'cli.turn') return;
      capturedJobs.push({
        repoPath: job.repoPath,
        sessionId: job.sessionId,
        payload: job.payload,
      });
      workerWs.send(
        JSON.stringify({
          type: 'ws:worker.chunk',
          jobId: job.id,
          sessionId: job.sessionId,
          chunk: { kind: 'text', text: '收到图片与工作目录上下文' },
        }),
      );
      workerWs.send(
        JSON.stringify({
          type: 'ws:worker.result',
          result: {
            jobId: job.id,
            deviceId: workerDevice.id,
            ok: true,
            data: { text: '收到图片与工作目录上下文' },
            durationMs: 10,
          },
        }),
      );
    });
    workerWs.send(JSON.stringify({ type: 'ws:worker.register', device: workerDevice }));
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 3000;
      const check = () => {
        if (hub.getConnectedWorkers().some((w) => w.deviceId === workerDevice.id)) {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error('Worker did not register in time'));
          return;
        }
        setTimeout(check, 20);
      };
      check();
    });

    // 3. Image-only chat.send (empty text + image attachment)
    const imgChatRes = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      {
        type: 'chat.send',
        payload: { channelId: 'main', text: '', attachments: [att], awaitTurn: true },
      },
    );
    expect(imgChatRes.data.ok).toBe(true);
    const userChatMsg = imgChatRes.data.snapshot.chatMessages.main?.find((m) => m.k === 'user');
    expect(userChatMsg?.k === 'user' && userChatMsg.attachments?.[0]?.id).toBe(att.id);
    expect(capturedJobs[capturedJobs.length - 1]?.payload.attachments).toHaveLength(1);

    // 4. Project with ONLY GitHub slug (`repo: 'A1mL3ssNoob/Dynamicode'`, no `localPath`)
    // MUST NEVER pass GitHub slug as `WorkerJob.repoPath`!
    const slugProjRes = await postJson<{
      ok: boolean;
      data: { id: string; channelId: string };
    }>(hub.url, '/api/commands', {
      type: 'project.create',
      payload: { name: 'Remote Only', repo: 'A1mL3ssNoob/Dynamicode' },
    });
    expect(slugProjRes.data.ok).toBe(true);
    const slugSess = await postJson<{ ok: boolean; data: { sessionId: string } }>(
      hub.url,
      '/api/commands',
      {
        type: 'session.create',
        payload: {
          prompt: '',
          attachments: [att],
          project: slugProjRes.data.data.id,
          model: 'anthropic/claude-opus-4.6',
          awaitTurn: true,
        },
      },
    );
    expect(slugSess.data.ok).toBe(true);
    const slugJob = capturedJobs[capturedJobs.length - 1];
    expect(slugJob?.repoPath).toBeUndefined();
    expect(slugJob?.payload.attachments).toHaveLength(1);
    const createdSlugSess = hub.kernel
      .getSnapshot()
      .sessions.find((s) => s.id === slugSess.data.data.sessionId);
    expect(createdSlugSess?.title).toContain('图片对话');

    // 5. Image-only session.send preserves attachment & forwards to Worker
    const imgSendRes = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      {
        type: 'session.send',
        payload: {
          id: slugSess.data.data.sessionId,
          text: '',
          attachments: [att],
          awaitTurn: true,
        },
      },
    );
    expect(imgSendRes.data.ok).toBe(true);
    expect(capturedJobs[capturedJobs.length - 1]?.payload.attachments).toHaveLength(1);

    // 6. Project with explicit `localPath` passes `localPath` as `WorkerJob.repoPath`,
    // and explicit `session.cwd` overrides project `localPath`!
    const localProjRes = await postJson<{
      ok: boolean;
      snapshot: WorkspaceSnapshot;
      data: { id: string; channelId: string };
    }>(hub.url, '/api/commands', {
      type: 'project.create',
      payload: {
        name: 'Dynamicode Local',
        repo: 'A1mL3ssNoob/Dynamicode',
        localPath: 'D:\\Dynamic',
      },
    });
    expect(localProjRes.data.ok).toBe(true);
    expect(
      localProjRes.data.snapshot.projects.find((p) => p.id === localProjRes.data.data.id)
        ?.localPath,
    ).toBe('D:\\Dynamic');

    await postJson(hub.url, '/api/commands', {
      type: 'session.create',
      payload: {
        prompt: '检查项目目录',
        project: localProjRes.data.data.id,
        model: 'anthropic/claude-opus-4.6',
        awaitTurn: true,
      },
    });
    expect(capturedJobs[capturedJobs.length - 1]?.repoPath).toBe('D:\\Dynamic');

    await postJson(hub.url, '/api/commands', {
      type: 'session.create',
      payload: {
        prompt: '使用自定义会话目录',
        project: localProjRes.data.data.id,
        cwd: 'D:\\CustomWorkspace',
        model: 'anthropic/claude-opus-4.6',
        awaitTurn: true,
      },
    });
    expect(capturedJobs[capturedJobs.length - 1]?.repoPath).toBe('D:\\CustomWorkspace');

    workerWs.close();
  });

  it('v0.1.9: supports incremental hot-update extraction + active.json activation, minShellVersion fallback to full installer, download telemetry, and runningVersionOverride', async () => {
    const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dynamicode-hub-hot-'));
    const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dynamicode-hot-stage-'));
    const stageIncompatibleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dynamicode-hot-incompat-'));
    tempDirs.push(tempHome, stageDir, stageIncompatibleDir);

    const buildHotTarGz = (dir: string, version: string, minShellVersion: string): Buffer => {
      fs.mkdirSync(path.join(dir, 'web-dist'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'manifest.json'),
        JSON.stringify({
          version,
          minShellVersion,
          runtimeEntry: 'hot-runtime.mjs',
          webDir: 'web-dist',
          createdAt: '2026-12-22T03:30:00.000Z',
        }),
      );
      fs.writeFileSync(
        path.join(dir, 'hot-runtime.mjs'),
        `export const HOT_VERSION = '${version}';\n`,
      );
      fs.writeFileSync(
        path.join(dir, 'web-dist', 'index.html'),
        `<!doctype html><html><body>Dynamicode Hot ${version}</body></html>`,
      );
      const outTar = path.join(dir, `dynamicode-v${version}-hot.tar.gz`);
      execFileSync(
        'tar',
        ['-czf', outTar, '-C', dir, 'manifest.json', 'hot-runtime.mjs', 'web-dist'],
        { windowsHide: true },
      );
      return fs.readFileSync(outTar);
    };

    const hotTarBytes = buildHotTarGz(stageDir, '0.2.0', '0.1.9');
    const hotSha = crypto.createHash('sha256').update(hotTarBytes).digest('hex');

    const incompatTarBytes = buildHotTarGz(stageIncompatibleDir, '0.3.0', '0.3.0');
    const incompatSha = crypto.createHash('sha256').update(incompatTarBytes).digest('hex');

    const fullAssetName =
      process.platform === 'win32'
        ? 'Dynamicode_0.2.0_x64-setup.exe'
        : process.platform === 'darwin'
          ? `Dynamicode_0.2.0_${process.arch === 'arm64' ? 'aarch64' : 'x64'}.dmg`
          : 'Dynamicode_0.2.0_amd64.AppImage';
    const fullBytes = Buffer.from('DYNAMICODE-FULL-INSTALLER-0.2.0', 'utf8');
    const fullSha = crypto.createHash('sha256').update(fullBytes).digest('hex');

    let serveIncompatibleHot = false;

    const hotFetch = (async (input: string | URL) => {
      const url = String(input);
      const activeHotName = serveIncompatibleHot
        ? 'dynamicode-v0.3.0-hot.tar.gz'
        : 'dynamicode-v0.2.0-hot.tar.gz';
      const activeHotBytes = serveIncompatibleHot ? incompatTarBytes : hotTarBytes;
      const activeHotSha = serveIncompatibleHot ? incompatSha : hotSha;
      const activeTag = serveIncompatibleHot ? 'v0.3.0' : 'v0.2.0';

      if (url.includes('api.github.com/repos/A1mL3ssNoob/Dynamicode/releases')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => [
            {
              tag_name: activeTag,
              name: `Dynamicode ${activeTag}`,
              html_url: `https://github.com/A1mL3ssNoob/Dynamicode/releases/tag/${activeTag}`,
              draft: false,
              prerelease: false,
              published_at: '2026-12-22T03:30:00Z',
              body: '- Incremental hot-update bundle',
              assets: [
                {
                  name: fullAssetName,
                  size: fullBytes.length,
                  browser_download_url: `https://github.com/A1mL3ssNoob/Dynamicode/releases/download/${activeTag}/${fullAssetName}`,
                },
                {
                  name: activeHotName,
                  size: activeHotBytes.length,
                  browser_download_url: `https://github.com/A1mL3ssNoob/Dynamicode/releases/download/${activeTag}/${activeHotName}`,
                },
                {
                  name: 'SHA256SUMS.txt',
                  size: 256,
                  browser_download_url: `https://github.com/A1mL3ssNoob/Dynamicode/releases/download/${activeTag}/SHA256SUMS.txt`,
                },
              ],
            },
          ],
        } as unknown as Response;
      }
      if (url.endsWith('/SHA256SUMS.txt')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          text: async () => `${fullSha}  ${fullAssetName}\n${activeHotSha}  ${activeHotName}\n`,
          json: async () => ({}),
        } as unknown as Response;
      }
      if (url.endsWith(`/${activeHotName}`)) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: new Headers({ 'content-length': String(activeHotBytes.length) }),
          arrayBuffer: async () =>
            activeHotBytes.buffer.slice(
              activeHotBytes.byteOffset,
              activeHotBytes.byteOffset + activeHotBytes.byteLength,
            ),
          json: async () => ({}),
        } as unknown as Response;
      }
      if (url.endsWith(`/${fullAssetName}`)) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: new Headers({ 'content-length': String(fullBytes.length) }),
          arrayBuffer: async () =>
            fullBytes.buffer.slice(
              fullBytes.byteOffset,
              fullBytes.byteOffset + fullBytes.byteLength,
            ),
          json: async () => ({}),
        } as unknown as Response;
      }
      return {
        ok: false,
        status: 404,
        statusText: 'Not Found',
        json: async () => ({}),
      } as unknown as Response;
    }) as typeof fetch;

    const hub = await startTestHub({
      config: { homeDir: tempHome },
      env: { DYNAMIC_SHELL_VERSION: '0.1.9' },
      fetchImpl: hotFetch,
    });

    // 1. release.check persists hot-update bundle metadata alongside full installer metadata
    const checkRes = await postJson<{ ok: boolean; snapshot: WorkspaceSnapshot }>(
      hub.url,
      '/api/commands',
      { type: 'release.check', payload: {} },
    );
    expect(checkRes.data.ok).toBe(true);
    expect(checkRes.data.snapshot.release.availableHotAssetName).toBe(
      'dynamicode-v0.2.0-hot.tar.gz',
    );
    expect(checkRes.data.snapshot.release.availableHotAssetSize).toBe(hotTarBytes.length);
    expect(checkRes.data.snapshot.release.availableHotSha256).toBe(hotSha);

    // 2. release.update (default mode: 'auto') downloads hot bundle, extracts & writes active.json,
    //    and records downloadSpeedBps / activeDownloadSource telemetry during download!
    const hotUpdateRes = await postJson<{
      ok: boolean;
      snapshot: WorkspaceSnapshot;
      events: Array<{ type: string; payload?: Record<string, unknown> }>;
      data?: { updateKind?: string; version?: string; hotDir?: string; verified?: boolean };
    }>(hub.url, '/api/commands', {
      type: 'release.update',
      payload: { force: true },
    });
    expect(hotUpdateRes.data.ok).toBe(true);
    expect(hotUpdateRes.data.data?.updateKind).toBe('hot');
    expect(hotUpdateRes.data.data?.version).toBe('0.2.0');
    expect(hotUpdateRes.data.data?.verified).toBe(true);
    expect(hotUpdateRes.data.snapshot.release.phase).toBe('ready');
    expect(hotUpdateRes.data.snapshot.release.updateKind).toBe('hot');

    // Verify downloading progress event emitted speed + source label telemetry
    const telemetryEvent = hotUpdateRes.data.events.find(
      (ev) =>
        ev.type === 'release.updated' &&
        ev.payload?.phase === 'downloading' &&
        typeof ev.payload?.activeDownloadSource === 'string',
    );
    expect(telemetryEvent).toBeTruthy();
    expect(typeof telemetryEvent?.payload?.downloadSpeedBps).toBe('number');

    const activeJsonPath = path.join(tempHome, 'hot-updates', 'active.json');
    expect(fs.existsSync(activeJsonPath)).toBe(true);
    const activeJson = JSON.parse(fs.readFileSync(activeJsonPath, 'utf8')) as {
      version: string;
      dir: string;
      minShellVersion: string;
      runtimeEntry: string;
      webDir: string;
    };
    expect(activeJson.version).toBe('0.2.0');
    expect(activeJson.minShellVersion).toBe('0.1.9');
    expect(fs.existsSync(path.join(activeJson.dir, activeJson.runtimeEntry))).toBe(true);
    expect(fs.existsSync(path.join(activeJson.dir, activeJson.webDir, 'index.html'))).toBe(true);

    // 3. Explicit mode: 'full' downloads the full installer instead of hot bundle
    const fullUpdateRes = await postJson<{
      ok: boolean;
      data?: { updateKind?: string; downloadedPath?: string };
    }>(hub.url, '/api/commands', {
      type: 'release.update',
      payload: { force: true, mode: 'full' },
    });
    expect(fullUpdateRes.data.ok).toBe(true);
    expect(fullUpdateRes.data.data?.updateKind).toBe('full');
    expect(fs.readFileSync(fullUpdateRes.data.data!.downloadedPath!)).toEqual(fullBytes);

    // 4. Incompatible hot bundle (`minShellVersion: '0.3.0'` > `shellVersion: '0.1.9'`) automatically falls through to full installer!
    serveIncompatibleHot = true;
    await postJson(hub.url, '/api/commands', { type: 'release.check', payload: {} });
    const fallbackRes = await postJson<{
      ok: boolean;
      data?: { updateKind?: string; downloadedPath?: string };
    }>(hub.url, '/api/commands', {
      type: 'release.update',
      payload: { force: true, mode: 'auto' },
    });
    expect(fallbackRes.data.ok).toBe(true);
    expect(fallbackRes.data.data?.updateKind).toBe('full');
    expect(fs.readFileSync(fallbackRes.data.data!.downloadedPath!)).toEqual(fullBytes);

    // 5. runningVersionOverride accurately reports hot-updated version in /api/health & ReleaseState
    const hotBootHub = await startTestHub({
      runningVersionOverride: '0.2.0',
    });
    const hotHealth = await getJson<{ version: string }>(hotBootHub.url, '/api/health');
    expect(hotHealth.data.version).toBe('0.2.0');
    expect(hotBootHub.kernel.getSnapshot().release.currentVersion).toBe('0.2.0');

    // 6. GET /api/github/repos caches 60s, supports ?refresh=1, and parseGitHubSlugFromRemoteUrl parses HTTPS/SSH
    expect(parseGitHubSlugFromRemoteUrl('https://github.com/A1mL3ssNoob/Dynamicode.git')).toBe(
      'A1mL3ssNoob/Dynamicode',
    );
    expect(parseGitHubSlugFromRemoteUrl('git@github.com:A1mL3ssNoob/Dynamicode.git')).toBe(
      'A1mL3ssNoob/Dynamicode',
    );
    expect(parseGitHubSlugFromRemoteUrl('ssh://git@github.com/owner/my-repo')).toBe(
      'owner/my-repo',
    );
    expect(parseGitHubSlugFromRemoteUrl('https://gitlab.com/owner/other.git')).toBeUndefined();

    let repoListCalls = 0;
    const reposHub = await startTestHub({
      listGitHubReposOverride: async () => {
        repoListCalls += 1;
        return {
          ok: true,
          repos: [
            {
              fullName: 'A1mL3ssNoob/Dynamicode',
              description: 'Dynamicode ADE',
              isPrivate: false,
              updatedAt: '2026-12-22T03:00:00Z',
            },
          ],
        };
      },
    });
    const r1 = await getJson<{
      ok: boolean;
      repos: Array<{ fullName: string; isPrivate: boolean }>;
    }>(reposHub.url, '/api/github/repos');
    expect(r1.status).toBe(200);
    expect(r1.data.ok).toBe(true);
    expect(r1.data.repos[0]?.fullName).toBe('A1mL3ssNoob/Dynamicode');
    expect(repoListCalls).toBe(1);

    await getJson(reposHub.url, '/api/github/repos');
    expect(repoListCalls).toBe(1); // served from 60s cache

    await getJson(reposHub.url, '/api/github/repos?refresh=1');
    expect(repoListCalls).toBe(2); // bypassed cache

    // 7. chat.send ALWAYS sends MAIN_BOT_SYSTEM_PROMPT + workspace context and invalidates stale pre-startup providerSessionId
    const promptHub = await startTestHub({ autoDispatchJobs: true });
    await promptHub.syncLiveCatalog(true);

    // Pre-seed a project + an existing 'main' session carrying a stale persisted providerSessionId
    await promptHub.kernel.commitEvent(
      {
        type: 'project.created',
        actor: { kind: 'user', id: 'u1' },
        entityType: 'project',
        entityId: 'proj-dyn',
        payload: {
          id: 'proj-dyn',
          name: 'Dynamicode',
          repo: 'A1mL3ssNoob/Dynamicode',
          localPath: 'D:\\Dynamic',
          frame: 'desktop',
        },
      },
      { dispatch: false },
    );
    await promptHub.kernel.commitEvent(
      {
        type: 'session.created',
        actor: { kind: 'bot', id: 'main' },
        entityType: 'session',
        entityId: 'main',
        payload: {
          session: {
            id: 'main',
            title: '主 Bot',
            model: 'anthropic/claude-opus-4.6',
            device: 'worker-prompt-test',
            status: 'done',
            time: '03:00',
            state: '已完成',
            cliProvider: 'claude',
            providerSessionId: 'stale-pre-v019-session',
          },
          transcript: [],
        },
      },
      { dispatch: false },
    );

    const promptWorkerDevice: DeviceNode = {
      id: 'worker-prompt-test',
      name: 'Prompt Test Worker',
      role: 'Worker',
      icon: 'monitor',
      os: 'windows',
      osVersion: 'Windows 11',
      arch: 'x64',
      status: 'online',
      cpu: 10,
      mem: [8, 32],
      disk: [100, 512],
      uptime: '1h',
      latency: '2ms',
      capabilities: ['Git'],
      tools: ['powershell', 'git', 'claude'],
      cliProviders: ['claude'],
      cliAccounts: CLAUDE_AUTH_ACCOUNTS,
      repos: [],
      tailscaleIp: '100.64.0.95',
    };
    const promptCaptured: Array<{ systemPrompt?: string; resumeSessionId?: string }> = [];
    const promptWorkerWs = new WebSocket(promptHub.workerWsUrl);
    await waitForWsOpen(promptWorkerWs);
    promptWorkerWs.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      if (msg.type !== 'ws:worker.job') return;
      const job = msg.job as {
        id: string;
        kind: string;
        sessionId?: string;
        payload: { systemPrompt?: string; resumeSessionId?: string };
      };
      if (job.kind !== 'cli.turn') return;
      promptCaptured.push({
        systemPrompt: job.payload.systemPrompt,
        resumeSessionId: job.payload.resumeSessionId,
      });
      promptWorkerWs.send(
        JSON.stringify({
          type: 'ws:worker.result',
          result: {
            jobId: job.id,
            deviceId: promptWorkerDevice.id,
            ok: true,
            data: { text: '收到，我是 Dynamicode 主 Bot。', providerSessionId: 'fresh-v019-sid' },
            durationMs: 8,
          },
        }),
      );
    });
    promptWorkerWs.send(JSON.stringify({ type: 'ws:worker.register', device: promptWorkerDevice }));
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 3000;
      const check = () => {
        if (promptHub.getConnectedWorkers().some((w) => w.deviceId === promptWorkerDevice.id)) {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error('Prompt worker did not register in time'));
          return;
        }
        setTimeout(check, 20);
      };
      check();
    });

    // Turn 1: stale pre-startup providerSessionId is invalidated; full MAIN_BOT_SYSTEM_PROMPT + workspace context sent!
    const t1 = await postJson<{ ok: boolean }>(promptHub.url, '/api/commands', {
      type: 'chat.send',
      payload: { channelId: 'main', text: '你是谁？有哪些项目？', awaitTurn: true },
    });
    expect(t1.data.ok).toBe(true);
    expect(promptCaptured).toHaveLength(1);
    expect(promptCaptured[0]?.resumeSessionId).toBeUndefined();
    expect(promptCaptured[0]?.systemPrompt).toContain('<dispatch_thread>');
    expect(promptCaptured[0]?.systemPrompt).toContain('Dynamicode');

    // Turn 2: reuses fresh providerSessionId AND STILL passes systemPrompt (never dropped!)
    const t2 = await postJson<{ ok: boolean }>(promptHub.url, '/api/commands', {
      type: 'chat.send',
      payload: { channelId: 'main', text: '继续', awaitTurn: true },
    });
    expect(t2.data.ok).toBe(true);
    expect(promptCaptured).toHaveLength(2);
    expect(promptCaptured[1]?.resumeSessionId).toBe('fresh-v019-sid');
    expect(promptCaptured[1]?.systemPrompt).toContain('<dispatch_thread>');

    promptWorkerWs.close();
  });

  it('v0.1.10: syncLiveCatalog(false) re-syncs within 30s dedup window when a newly registered Worker expands authenticated providers (claude -> claude + antigravity)', async () => {
    let fetchCalls = 0;
    let agyDiscoveryCalls = 0;
    const baseFetch = createMockLiveFetch();
    const countingFetch = (async (input: string | URL, init?: RequestInit) => {
      if (String(input).includes('openrouter.ai')) {
        fetchCalls += 1;
      }
      return baseFetch(input, init);
    }) as typeof fetch;

    const hub = await startTestHub({
      disableLiveCatalogFetch: false,
      detectedCliAccountsOverride: CLAUDE_AUTH_ACCOUNTS,
      fetchImpl: countingFetch,
      discoverAntigravityModels: async () => {
        agyDiscoveryCalls += 1;
        return {
          authenticated: true,
          rawConfigOptions: [],
          models: [
            {
              id: 'gemini-neon',
              name: 'Gemini Neon',
              supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
            },
          ],
        };
      },
    });

    // Wait for initial startup sync with only ['claude'] authenticated
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 3000;
      const check = () => {
        if (hub.kernel.getSnapshot().models.length > 0) {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error('Timed out waiting for startup catalog sync'));
          return;
        }
        setTimeout(check, 20);
      };
      check();
    });

    expect(fetchCalls).toBe(1);
    expect(agyDiscoveryCalls).toBe(0);
    expect(hub.kernel.getSnapshot().models.some((m) => m.vendor === 'antigravity')).toBe(false);

    // Calling syncLiveCatalog(false) again with the SAME auth set hits the 30s dedup cache
    await hub.syncLiveCatalog(false);
    expect(fetchCalls).toBe(1);

    // Connect a Web client so we also verify `catalog.synced` broadcasts as `ws:event`
    const webWs = new WebSocket(hub.wsUrl);
    const webCollector = createMessageCollector(webWs);
    await waitForWsOpen(webWs);
    await webCollector.waitFor((m) => m.type === 'ws:snapshot');

    // Now a Worker registers reporting BOTH claude AND antigravity authenticated within the 30s window!
    const expandedAccounts: CliAccountStatus[] = [
      CLAUDE_AUTH_ACCOUNTS[0],
      CLAUDE_AUTH_ACCOUNTS[1],
      {
        provider: 'antigravity',
        cliName: 'agy',
        installed: true,
        authenticated: true,
        accountLabel: 'dev@google.com',
        version: '1.6.1',
        checkedAt: '2026-12-22T04:00:00.000Z',
      },
    ];
    const workerDevice: DeviceNode = {
      id: 'worker-agy-expand',
      name: 'AGY Worker',
      role: 'Worker',
      icon: 'monitor',
      os: 'windows',
      osVersion: 'Windows 11',
      arch: 'x64',
      status: 'online',
      cpu: 10,
      mem: [8, 32],
      disk: [100, 512],
      uptime: '1h',
      latency: '2ms',
      capabilities: ['Git'],
      tools: ['powershell', 'git', 'claude', 'agy'],
      cliProviders: ['claude', 'antigravity'],
      cliAccounts: expandedAccounts,
      repos: [],
      tailscaleIp: '100.64.0.99',
    };

    const workerWs = new WebSocket(hub.workerWsUrl);
    await waitForWsOpen(workerWs);
    workerWs.send(JSON.stringify({ type: 'ws:worker.register', device: workerDevice }));

    await webCollector.waitFor(
      (m) =>
        m.type === 'ws:event' &&
        (m.event as { type?: string })?.type === 'catalog.synced',
    );

    expect(fetchCalls).toBe(2);
    expect(agyDiscoveryCalls).toBe(1);
    const snap = hub.kernel.getSnapshot();
    expect(snap.models.some((m) => m.id === 'antigravity/gemini-neon')).toBe(true);
    expect(snap.settings.accounts.antigravity).toBe(true);

    workerWs.close();
    webWs.close();
  });

  it('v0.1.13: a thread can be stopped, retried, archived and deleted, whatever state it got stuck in', async () => {
    const hub = await startTestHub({ autoDispatchJobs: true });
    await hub.syncLiveCatalog(true);
    const device: DeviceNode = {
      id: 'worker-threads',
      name: 'Threads Worker',
      role: 'Worker',
      icon: 'monitor',
      os: 'windows',
      osVersion: 'Windows 11',
      arch: 'x64',
      status: 'online',
      cpu: 10,
      mem: [8, 32],
      disk: [100, 512],
      uptime: '1h',
      latency: '2ms',
      capabilities: ['Git'],
      tools: ['git', 'claude'],
      cliProviders: ['claude'],
      cliAccounts: CLAUDE_AUTH_ACCOUNTS,
      repos: [],
      tailscaleIp: '100.64.0.88',
    };
    const until = async (what: string, ok: () => boolean) => {
      const deadline = Date.now() + 3000;
      while (!ok()) {
        if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
        await new Promise((r) => setTimeout(r, 15));
      }
    };

    // Answers the Main Bot, holds every thread job open
    const workerWs = new WebSocket(hub.workerWsUrl);
    await waitForWsOpen(workerWs);
    const held: Array<{ id: string; sessionId: string; model?: string; prompt?: string }> = [];
    const cancelled: string[] = [];
    const reply = (jobId: string, text: string) =>
      workerWs.send(
        JSON.stringify({
          type: 'ws:worker.result',
          result: { jobId, deviceId: device.id, ok: true, data: { text }, durationMs: 5 },
        }),
      );
    workerWs.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'ws:worker.cancel') cancelled.push(msg.jobId);
      if (msg.type !== 'ws:worker.job') return;
      const { id, sessionId, payload } = msg.job;
      if (sessionId === 'main') {
        reply(
          id,
          '好。\n<dispatch_thread>{"title":"改按钮","category":"front","prompt":"把按钮改小","summary":["改按钮"]}</dispatch_thread>',
        );
      } else {
        held.push({ id, sessionId, model: payload.model, prompt: payload.prompt });
      }
    });
    workerWs.send(JSON.stringify({ type: 'ws:worker.register', device }));
    await until('worker online', () =>
      hub.kernel.getSnapshot().devices.some((d) => d.id === device.id && d.status === 'online'),
    );

    const cmd = async (type: string, payload: Record<string, unknown>) =>
      (
        await postJson<{ ok: boolean; error?: string; snapshot: WorkspaceSnapshot }>(
          hub.url,
          '/api/commands',
          { type, payload },
        )
      ).data;
    const thread = (id: string) => hub.kernel.getSnapshot().threads.find((t) => t.id === id);

    // 1. Stop a thread the Main Bot opened: the job ends, and its result does not turn it into a failure
    await cmd('chat.send', { channelId: 'main', text: '按钮改小一点' });
    await until('thread job', () => held.length === 1);
    const first = hub.kernel.getSnapshot().threads[0];
    expect(first.status).toBe('run');
    expect((await cmd('thread.stop', { id: first.id })).ok).toBe(true);
    await until('job cancelled', () => cancelled.includes(held[0].id));
    await new Promise((r) => setTimeout(r, 60));
    expect(thread(first.id)?.status).toBe('pause');
    expect(
      hub.kernel.getSnapshot().sessions.find((s) => s.id === first.sessions[0])?.state,
    ).toBe('已停止');
    expect(
      (hub.kernel.getSnapshot().chatMessages.main ?? []).some(
        (m) => m.k === 'bot' && m.text.includes('执行遇到问题'),
      ),
    ).toBe(false);

    // 2. A thread left failed by an old build, on a model that no longer exists: retry moves it to a real one
    const actor = { kind: 'system' as const, id: 'test', name: 'test' };
    await hub.kernel.commitEvent({
      type: 'thread.created',
      actor,
      entityType: 'thread',
      entityId: 'T-90',
      payload: {
        thread: {
          id: 'T-90',
          title: '这么快',
          status: 'fail',
          model: 'google/gone',
          device: 'old-pc',
          sessions: ['S-90'],
        },
        brief: { taskId: 'T-90', quote: '这么快', reason: '', summary: [] },
      },
    });
    await hub.kernel.commitEvent({
      type: 'session.created',
      actor,
      entityType: 'session',
      entityId: 'S-90',
      payload: {
        session: { id: 'S-90', thread: 'T-90', model: 'google/gone', device: 'old-pc', status: 'fail' },
      },
    });
    expect((await cmd('thread.retry', { id: 'T-90' })).ok).toBe(true);
    await until('retry job', () => held.length === 2);
    expect(held[1]).toMatchObject({ sessionId: 'S-90', prompt: '这么快' });
    expect(hub.kernel.getSnapshot().models.some((m) => m.id === held[1].model)).toBe(true);
    expect(thread('T-90')).toMatchObject({ status: 'run', device: device.id });
    expect((await cmd('thread.retry', { id: 'T-90' })).ok).toBe(false);

    // 3. Archiving stops it first and can be undone
    await cmd('thread.archive', { id: 'T-90' });
    await until('archived job cancelled', () => cancelled.includes(held[1].id));
    expect(thread('T-90')).toMatchObject({ archived: true, status: 'pause' });
    await cmd('thread.archive', { id: 'T-90', archived: false });
    expect(thread('T-90')?.archived).toBe(false);

    // 4. Deleting takes its sessions along and gives the task back to the board
    await cmd('thread.delete', { id: first.id });
    await cmd('thread.delete', { id: 'T-90' });
    const end = hub.kernel.getSnapshot();
    expect(end.threads).toHaveLength(0);
    expect(end.sessions.some((s) => s.thread)).toBe(false);
    expect(end.timelines[first.id]).toBeUndefined();
    expect(end.issues[0]).toMatchObject({ title: '改按钮', status: 'todo' });
    expect(end.issues[0].thread).toBeUndefined();

    workerWs.close();
  });

  it('v0.1.14: speak any time — additions reach the running thread, new things get their own, done needs proof', async () => {
    const hub = await startTestHub({ autoDispatchJobs: true });
    await hub.syncLiveCatalog(true);
    const device: DeviceNode = {
      id: 'worker-any-time',
      name: 'Any Time Worker',
      role: 'Worker',
      icon: 'monitor',
      os: 'windows',
      osVersion: 'Windows 11',
      arch: 'x64',
      status: 'online',
      cpu: 10,
      mem: [8, 32],
      disk: [100, 512],
      uptime: '1h',
      latency: '2ms',
      capabilities: ['Git'],
      tools: ['git', 'claude'],
      cliProviders: ['claude'],
      cliAccounts: CLAUDE_AUTH_ACCOUNTS,
      repos: [],
      tailscaleIp: '100.64.0.89',
    };
    const until = async (what: string, ok: () => boolean) => {
      const deadline = Date.now() + 4000;
      while (!ok()) {
        if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
        await new Promise((r) => setTimeout(r, 10));
      }
    };

    interface Job {
      id: string;
      kind: string;
      sessionId: string;
      repoPath?: string;
      payload: Record<string, unknown>;
    }
    const workerWs = new WebSocket(hub.workerWsUrl);
    await waitForWsOpen(workerWs);
    const main: Job[] = [];
    const turns: Job[] = [];
    const steers: Job[] = [];
    const cancelled: string[] = [];
    let takesSteer = true;
    const files = new Map<string, string[]>();
    const send = (o: unknown) => workerWs.send(JSON.stringify(o));
    const finish = (job: Job, ok: boolean, data?: unknown) =>
      send({
        type: 'ws:worker.result',
        result: { jobId: job.id, deviceId: device.id, ok, data, durationMs: 5 },
      });
    const chunk = (job: Job, c: Record<string, unknown>) =>
      send({ type: 'ws:worker.chunk', jobId: job.id, sessionId: job.sessionId, chunk: c });
    const answer = (job: Job, text: string) => {
      chunk(job, { kind: 'text', text });
      finish(job, true, { text, providerSessionId: `cli-${job.sessionId}` });
    };
    workerWs.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'ws:worker.cancel') cancelled.push(msg.jobId);
      if (msg.type !== 'ws:worker.job') return;
      const job = msg.job as Job;
      if (job.kind === 'workspace.prepare') {
        const path = `/copies/${job.payload.branch as string}`;
        files.set(path, []);
        finish(job, true, { path, branch: job.payload.branch, baseCommit: 'abc', isolated: true });
      } else if (job.kind === 'workspace.changes') {
        const now = files.get(job.repoPath ?? '') ?? [];
        finish(job, true, { files: now, revision: now.join() });
      } else if (job.kind === 'cli.steer') {
        steers.push(job);
        finish(job, takesSteer);
      } else if (job.kind === 'cli.turn') {
        (job.sessionId === 'main' ? main : turns).push(job);
      } else finish(job, true, {});
    });
    send({ type: 'ws:worker.register', device });
    await until('worker online', () =>
      hub.kernel.getSnapshot().devices.some((d) => d.id === device.id && d.status === 'online'),
    );
    const cmd = async (type: string, payload: Record<string, unknown>) =>
      (
        await postJson<{ ok: boolean; error?: string; data?: { id?: string } }>(
          hub.url,
          '/api/commands',
          { type, payload },
        )
      ).data;
    const thread = (id: string) => hub.kernel.getSnapshot().threads.find((t) => t.id === id)!;
    const chat = () => hub.kernel.getSnapshot().chatMessages.main ?? [];
    const project = await cmd('project.create', { name: '商城', repo: 'me/shop' });

    // 1. Two unrelated things in one message: two threads, each quoting its own part
    const shot = {
      id: 'a1',
      kind: 'image',
      name: 'x.png',
      mimeType: 'image/png',
      size: 3,
      url: '/api/uploads/x.png',
    };
    await cmd('chat.send', {
      channelId: 'main',
      text: '发消息后会闪一下。还有滚动不会跟到底。',
      attachments: [shot],
    });
    await until('main turn', () => main.length === 1);
    expect(main[0].payload.prompt).toContain('【当前状态】');
    expect(main[0].payload.prompt).toContain('商城');
    answer(
      main[0],
      [
        '两件事分开处理。',
        `<dispatch_thread>{"title":"修闪动","category":"frontend","projectId":"${project.data!.id}","quote":"发消息后会闪一下。","prompt":"修复闪动"}</dispatch_thread>`,
        '<dispatch_thread>{"title":"修滚动","category":"frontend","quote":"我编的","prompt":"修复滚动"}</dispatch_thread>',
      ].join('\n'),
    );
    await until('both threads work', () => turns.length === 2);
    const snap = hub.kernel.getSnapshot();
    const flash = snap.threads.find((t) => t.title === '修闪动')!;
    const scroll = snap.threads.find((t) => t.title === '修滚动')!;
    expect(snap.dispatchBriefs[flash.id].quote).toBe('发消息后会闪一下。');
    expect(snap.dispatchBriefs[scroll.id].quote).toBe('发消息后会闪一下。还有滚动不会跟到底。');
    const flashTurn = turns.find((t) => t.sessionId === flash.sessions[0])!;
    const scrollTurn = turns.find((t) => t.sessionId === scroll.sessions[0])!;
    expect(flashTurn.repoPath).toBe(`/copies/${flash.branch}`);
    expect(scrollTurn.repoPath).not.toBe(flashTurn.repoPath);
    expect(flashTurn.payload.systemPrompt).toContain('亲自动手');
    expect(flashTurn.payload.systemPrompt).not.toContain('只调度');
    expect(flashTurn.payload.prompt).toContain('发消息后会闪一下。');
    expect(flashTurn.payload.attachments).toHaveLength(1);

    // 2. An addition goes into the thread that is working on it, without stopping it
    chunk(flashTurn, { kind: 'text', text: '在看代码' });
    chunk(flashTurn, { kind: 'tool_start', callId: 'c1', verb: 'Read', arg: 'a.ts' });
    await cmd('chat.send', { channelId: 'main', text: '闪动只在切页面时有' });
    await until('second main turn', () => main.length === 2);
    expect(main[1].payload.prompt).toContain(`${flash.id}「修闪动」进行中`);
    answer(
      main[1],
      `转过去了。<thread_message>{"threadId":"${flash.id}","text":"闪动只在切页面时有"}</thread_message>`,
    );
    await until('steered', () => steers.length === 1);
    expect(steers[0]).toMatchObject({
      sessionId: flash.sessions[0],
      payload: { prompt: '闪动只在切页面时有' },
    });
    expect(turns).toHaveLength(2);
    expect(cancelled).toHaveLength(0);
    expect(chat().some((m) => m.k === 'fork' && m.task === flash.id)).toBe(true);
    expect(chat().some((m) => m.k === 'bot' && m.text.includes('<'))).toBe(false);

    // 3. "Done" with nothing changed is sent back once, then believed when files did change
    chunk(flashTurn, { kind: 'tool_end', callId: 'c1', ok: true });
    answer(flashTurn, '改好了。<task_result>{"status":"done","summary":"不再闪动"}</task_result>');
    await until('sent back', () => turns.length === 3);
    expect(turns[2].payload).toMatchObject({ resumeSessionId: `cli-${flash.sessions[0]}` });
    expect(thread(flash.id).status).toBe('run');
    files.set(turns[2].repoPath!, ['a.ts']);
    answer(turns[2], '真的改了。<task_result>{"status":"done","summary":"不再闪动"}</task_result>');
    await until('flash done', () => thread(flash.id).status === 'done');
    expect(chat().some((m) => m.k === 'bot' && m.text.startsWith(`${flash.id}：不再闪动`))).toBe(true);
    // The transcript keeps the order things happened in, and never shows the tag
    const said = hub.kernel
      .getSnapshot()
      .transcripts[flash.sessions[0]].flatMap((i) =>
        i.k === 'user' || i.k === 'assistant' ? [i.text] : [],
      );
    expect(said).toEqual([
      '发消息后会闪一下。',
      '在看代码',
      '闪动只在切页面时有',
      '改好了。',
      '真的改了。',
    ]);

    // 4. Still nothing after being sent back: not done, and it says why
    answer(scrollTurn, '改好了。<task_result>{"status":"done","summary":"好了"}</task_result>');
    await until('scroll sent back', () => turns.length === 4);
    answer(turns[3], '好了。');
    await until('scroll failed', () => thread(scroll.id).status === 'fail');
    expect(
      chat().some((m) => m.k === 'bot' && m.text === `${scroll.id} 没做完：没有改动任何代码`),
    ).toBe(true);

    // 5. Speaking to a thread that is over starts it again in the same conversation
    await cmd('thread.followUp', { id: scroll.id, text: '再试试' });
    await until('scroll again', () => turns.length === 5);
    expect(turns[4].payload).toMatchObject({
      prompt: '再试试',
      resumeSessionId: `cli-${scroll.sessions[0]}`,
    });
    // What can't be injected waits its turn, together, and nothing is cut off
    takesSteer = false;
    await cmd('thread.followUp', { id: scroll.id, text: '还有一点' });
    await cmd('thread.followUp', { id: scroll.id, text: '再加一点' });
    await until('both refused', () => steers.length >= 2);
    files.set(turns[4].repoPath!, ['b.ts']);
    answer(turns[4], '好。<task_result>{"status":"done","summary":"好了"}</task_result>');
    await until('waiting words handled', () => turns.length === 6);
    expect(turns[5].payload.prompt).toBe('还有一点\n\n再加一点');
    expect(cancelled).toHaveLength(0);
    answer(
      turns[5],
      '缺权限。<task_result>{"status":"blocked","summary":"需要你先登录仓库"}</task_result>',
    );
    await until('blocked', () => thread(scroll.id).status === 'fail');
    expect(
      hub.kernel.getSnapshot().sessions.find((s) => s.id === scroll.sessions[0])?.state,
    ).toBe('需要你先登录仓库');

    // 6. Words for the main bot while it is already answering wait for an answer of their own
    await cmd('chat.send', { channelId: 'main', text: '进度怎样' });
    await until('third main turn', () => main.length === 3);
    chunk(main[2], { kind: 'text', text: '都在' });
    await cmd('chat.send', { channelId: 'main', text: '另外按钮太大' });
    await new Promise((r) => setTimeout(r, 50));
    expect(main).toHaveLength(3);
    finish(main[2], true, { text: '都在做。' });
    await until('fourth main turn', () => main.length === 4);
    expect(main[3].payload.prompt).toContain('另外按钮太大');
    // A tag that can't be read is asked for again instead of dropping what the user wanted
    answer(main[3], '好的。<dispatch_thread>{"title":坏}</dispatch_thread>');
    await until('asked again', () => main.length === 5);
    answer(main[4], '<dispatch_thread>{"title":"改按钮","prompt":"按钮改小"}</dispatch_thread>');
    await until('button thread', () => turns.length === 7);
    expect(chat().some((m) => m.k === 'bot' && m.text.includes('<dispatch'))).toBe(false);

    workerWs.close();
  });
});
