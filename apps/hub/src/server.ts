import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  createIntegrationsGateway,
  DEFAULT_RELEASE_REPO,
  type DefaultIntegrationsGateway,
  type FetchLike,
  resolveRunningBuildTag,
} from '@dynamic/integrations';
import {
  EventStore,
  KernelHost,
  resolveKernelConfig,
  type KernelConfig,
  type KernelConfigOverrides,
} from '@dynamic/kernel';
import {
  detectAllClis,
  detectCliAccounts,
  fetchLiveModelsForProviders,
  ModelGatewayRegistry,
  resolveProviderForModel,
  type CliDetectionResult,
  type CodingAgentProvider,
  type CodingAgentUpdateResult,
  type FetchLiveCatalogOptions,
  type ModelCliProvider,
} from '@dynamic/model-gateway';
import {
  DYNAMICODE_VERSION,
  WsClientMessageSchema,
  type CliAccountStatus,
  type CliProviderKind,
  type EventActor,
  type ModelDefinition,
  type WorkspaceSnapshot,
  type WsServerMessage,
} from '@dynamic/protocol';
import {
  createRouterBotV1Engine,
  type RouterBotV1Engine,
  type ScheduleExecutor,
} from '@dynamic/router-bot-v1';
import { CommandHandler, type LiveCatalogSyncSummary } from './command-handler.js';
import { createAgentTurnTracer } from './trace-agent.js';
import { defaultTraceExportDir, revealFile, TraceRecorder } from './trace.js';
import { WorkerHub, type ConnectedWorkerInfo } from './worker-hub.js';

export const HUB_VERSION = DYNAMICODE_VERSION;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_STATIC_DIR = path.resolve(__dirname, '../../web/dist');

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_ATTACHMENT_BODY_BYTES = 16 * 1024 * 1024;
const MAX_ATTACHMENT_DECODED_BYTES = 10 * 1024 * 1024;
const CATALOG_RETRY_DELAYS_MS = [5_000, 20_000, 60_000];
const CATALOG_SYNC_DEDUP_TTL_MS = 30_000;
const SAFE_ATTACHMENT_ID_RE = /^[a-zA-Z0-9._-]+$/;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.zip': 'application/zip',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'application/json': 'json',
  'text/csv': 'csv',
  'application/zip': 'zip',
};

const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  csv: 'text/csv',
  zip: 'application/zip',
};

function resolveAttachmentExtension(mimeType: string, name?: string): string {
  const normalizedMime = mimeType.toLowerCase().split(';')[0]?.trim() ?? '';
  if (MIME_TO_EXT[normalizedMime]) {
    return MIME_TO_EXT[normalizedMime];
  }
  if (name) {
    const ext = path.extname(name).replace(/^\./, '').toLowerCase();
    if (/^[a-z0-9]{1,8}$/.test(ext)) {
      return ext;
    }
  }
  return 'bin';
}

function execFileCapture(
  file: string,
  args: string[],
  timeoutMs = 120_000,
  windowsHide = false,
): Promise<{ ok: boolean; stdout: string; stderr: string; code: number | null; notFound?: boolean }> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, windowsHide },
      (err, stdout, stderr) => {
        const outStr = typeof stdout === 'string' ? stdout : String(stdout ?? '');
        const errStr = typeof stderr === 'string' ? stderr : String(stderr ?? '');
        if (!err) {
          resolve({ ok: true, stdout: outStr, stderr: errStr, code: 0 });
          return;
        }
        const errno = err as NodeJS.ErrnoException & { code?: number | string };
        if (errno.code === 'ENOENT') {
          resolve({ ok: false, stdout: outStr, stderr: errStr, code: null, notFound: true });
          return;
        }
        resolve({
          ok: false,
          stdout: outStr,
          stderr: errStr || err.message,
          code: typeof errno.code === 'number' ? errno.code : 1,
        });
      },
    );
  });
}

async function pickNativeDirectory(
  initialDir?: string,
): Promise<{ ok: boolean; path: string | null; cancelled: boolean; error?: string }> {
  const safeInitial =
    initialDir && initialDir.trim() && fs.existsSync(initialDir.trim())
      ? initialDir.trim()
      : undefined;

  try {
    if (process.platform === 'win32') {
      const escapedInit = safeInitial ? safeInitial.replace(/'/g, "''") : '';
      const script = [
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
        'Add-Type -AssemblyName System.Windows.Forms',
        '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
        '$dlg.Description = "Select Project Folder"',
        '$dlg.ShowNewFolderButton = $true',
        ...(escapedInit ? [`$dlg.SelectedPath = '${escapedInit}'`] : []),
        '$res = $dlg.ShowDialog()',
        'if ($res -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }',
      ].join('; ');
      const r = await execFileCapture('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-STA',
        '-Command',
        script,
      ]);
      if (!r.ok) {
        return { ok: false, path: null, cancelled: false, error: r.stderr || '无法打开文件夹选择器' };
      }
      const picked = r.stdout.trim();
      return { ok: true, path: picked || null, cancelled: !picked };
    }

    if (process.platform === 'darwin') {
      const escapedInit = safeInitial ? safeInitial.replace(/\\/g, '\\\\').replace(/"/g, '\\"') : '';
      const osaExpr = escapedInit
        ? `POSIX path of (choose folder default location (POSIX file "${escapedInit}"))`
        : 'POSIX path of (choose folder)';
      const r = await execFileCapture('osascript', ['-e', osaExpr]);
      if (!r.ok) {
        if (/User canceled|-128/i.test(r.stderr)) {
          return { ok: true, path: null, cancelled: true };
        }
        return { ok: false, path: null, cancelled: false, error: r.stderr || '无法打开文件夹选择器' };
      }
      const picked = r.stdout.trim().replace(/\/+$/, '') || r.stdout.trim();
      return { ok: true, path: picked || null, cancelled: !picked };
    }

    // Linux: try zenity, then kdialog
    const zenityArgs = ['--file-selection', '--directory'];
    if (safeInitial) {
      zenityArgs.push(`--filename=${safeInitial.endsWith('/') ? safeInitial : `${safeInitial}/`}`);
    }
    const z = await execFileCapture('zenity', zenityArgs);
    if (!z.notFound) {
      if (z.ok) {
        const picked = z.stdout.trim();
        return { ok: true, path: picked || null, cancelled: !picked };
      }
      if (z.code === 1) {
        return { ok: true, path: null, cancelled: true };
      }
    }

    const kArgs = ['--getexistingdirectory', ...(safeInitial ? [safeInitial] : [])];
    const k = await execFileCapture('kdialog', kArgs);
    if (!k.notFound) {
      if (k.ok) {
        const picked = k.stdout.trim();
        return { ok: true, path: picked || null, cancelled: !picked };
      }
      if (k.code === 1) {
        return { ok: true, path: null, cancelled: true };
      }
    }

    return {
      ok: false,
      path: null,
      cancelled: false,
      error: '系统未安装 zenity 或 kdialog，请手动输入目录路径',
    };
  } catch (err) {
    return {
      ok: false,
      path: null,
      cancelled: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface GitHubRepoItem {
  fullName: string;
  description?: string;
  isPrivate: boolean;
  updatedAt?: string;
}

export function parseGitHubSlugFromRemoteUrl(remoteUrl: string): string | undefined {
  const trimmed = remoteUrl.trim();
  if (!trimmed) return undefined;
  // HTTPS / HTTP: https://github.com/owner/repo(.git)?
  const httpsMatch = /^https?:\/\/(?:[^@/\s]+@)?github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(
    trimmed,
  );
  if (httpsMatch?.[1]) return httpsMatch[1];
  // SSH SCP-like: git@github.com:owner/repo(.git)?
  const scpMatch = /^git@github\.com:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(
    trimmed,
  );
  if (scpMatch?.[1]) return scpMatch[1];
  // SSH URL: ssh://git@github.com/owner/repo(.git)?
  const sshUrlMatch = /^ssh:\/\/(?:[^@/\s]+@)?github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(
    trimmed,
  );
  if (sshUrlMatch?.[1]) return sshUrlMatch[1];
  return undefined;
}

async function detectGitHubRepoInDirectory(dirPath: string): Promise<string | undefined> {
  try {
    const res = await execFileCapture(
      'git',
      ['-C', dirPath, 'remote', 'get-url', 'origin'],
      2_000,
      true,
    );
    if (!res.ok) return undefined;
    return parseGitHubSlugFromRemoteUrl(res.stdout);
  } catch {
    return undefined;
  }
}

const GITHUB_REPOS_CACHE_TTL_MS = 60_000;

export interface HubServerOptions {
  /** Override host bind address (defaults to `'127.0.0.1'`) */
  host?: string;
  /** Override HTTP/WS listen port (use `0` for ephemeral OS-assigned port in tests) */
  port?: number;
  /** Kernel configuration overrides (`channel`, `homeDir`, `port`, `seedMode`, `dbPath`) */
  config?: KernelConfigOverrides;
  /** Optional environment variable map */
  env?: Record<string, string | undefined>;
  /** Optional pre-configured KernelHost (e.g. `:memory:` EventStore for tests) */
  kernel?: KernelHost;
  /** Usage trace folder. Defaults to `<home>/trace`; off for injected or in-memory kernels. */
  traceDir?: string;
  /** Where an exported trace is saved. Defaults to the user's Downloads folder. */
  traceExportDir?: string;
  /** Optional `:memory:` shortcut for tests (creates an in-memory EventStore) */
  inMemory?: boolean;
  /** Optional pre-configured ModelGatewayRegistry */
  gatewayRegistry?: ModelGatewayRegistry;
  /** Optional shared Worker authentication token (defaults to `env.DYNAMIC_WORKER_TOKEN`) */
  workerToken?: string;
  /** Optional WorkerHub inactivity timeout threshold in ms (defaults to `30_000`) */
  workerInactivityTimeoutThresholdMs?: number;
  /** Static SPA build directory (defaults to `apps/web/dist`) */
  staticDir?: string;
  /** Schedule background tick interval in ms (defaults to `60_000`; `0` disables) */
  scheduleTickIntervalMs?: number;
  /** Optional custom schedule executor */
  scheduleExecutor?: ScheduleExecutor;
  /** Background GitHub Releases check interval in ms (defaults to 30 min; `0` disables) */
  releaseCheckIntervalMs?: number;
  /** Whether to auto-dispatch `cli.turn` jobs from RouterBot on chat messages (defaults to `true`) */
  autoDispatchJobs?: boolean;
  /** Optional pre-detected CLI list override (speeds up unit tests) */
  detectedClisOverride?: CliDetectionResult[];
  /** Optional pre-detected CLI auth accounts override (for unit tests) */
  detectedCliAccountsOverride?: CliAccountStatus[];
  /** Optional injectable `fetch` for live OpenRouter / SWE-bench requests */
  fetchImpl?: typeof fetch;
  /** Optional injectable Antigravity ACP discovery callback (for deterministic unit tests) */
  discoverAntigravityModels?: FetchLiveCatalogOptions['discoverAntigravityModels'];
  /** Disable automatic background live catalog fetch on startup / register (for offline unit tests) */
  disableLiveCatalogFetch?: boolean;
  /** Optional injectable Coding Agent updater override (for unit tests) */
  updateAgentCli?: (provider: CodingAgentProvider) => Promise<CodingAgentUpdateResult>;
  /** Optional hook invoked on loopback `POST /api/admin/shutdown` instead of only calling `close()` */
  onShutdownRequested?: () => void | Promise<void>;
  /** Optional runtime version override (used by incremental hot-update bundles) */
  runningVersionOverride?: string;
  /** Optional injectable GitHub repos fetcher override (for unit tests) */
  listGitHubReposOverride?: () => Promise<{ ok: boolean; repos: GitHubRepoItem[]; error?: string }>;
}

export interface HubServerInstance {
  readonly httpServer: http.Server;
  readonly kernel: KernelHost;
  readonly config: KernelConfig;
  readonly workerHub: WorkerHub;
  readonly commandHandler: CommandHandler;
  readonly gatewayRegistry: ModelGatewayRegistry;
  readonly integrationsGateway: DefaultIntegrationsGateway;
  readonly routerBot: RouterBotV1Engine;
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly wsUrl: string;
  readonly workerWsUrl: string;
  getDetectedClis(forceRefresh?: boolean): Promise<CliDetectionResult[]>;
  syncLiveCatalog(forceRefresh?: boolean): Promise<LiveCatalogSyncSummary>;
  getConnectedWorkers(): ConnectedWorkerInfo[];
  broadcastToWeb(message: WsServerMessage): void;
  readonly trace: TraceRecorder;
  close(): Promise<void>;
}

const CATALOG_ACTOR: EventActor = {
  kind: 'system',
  id: 'hub-catalog',
  name: 'Dynamicode Catalog',
};

const AI_MODEL_PROVIDERS = new Set<string>(['claude', 'codex', 'antigravity']);

const ALLOWED_CORS_ORIGIN_PATTERNS: RegExp[] = [
  /^https?:\/\/tauri\.localhost$/i,
  /^tauri:\/\/localhost$/i,
  /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i,
  /^https?:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net(?::\d+)?$/i,
  /^https?:\/\/100\.(?:6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\.\d{1,3}\.\d{1,3}(?::\d+)?$/i,
];

const STATE_MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isLoopbackRemoteAddress(addr?: string): boolean {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

export function isAllowedCorsOrigin(origin: string): boolean {
  return ALLOWED_CORS_ORIGIN_PATTERNS.some((pattern) => pattern.test(origin));
}

export function applyCorsHeaders(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  res.setHeader('Vary', 'Origin');
  if (origin && isAllowedCorsOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Max-Age', '86400');
    if (req.headers['access-control-request-private-network'] === 'true') {
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
  }
}

function sendJson(
  req: IncomingMessage,
  res: ServerResponse,
  statusCode: number,
  body: unknown,
): void {
  applyCorsHeaders(req, res);
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readJsonBody(
  req: IncomingMessage,
  maxBytes = MAX_BODY_BYTES,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;

    req.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          resolve(parsed as Record<string, unknown>);
        } else {
          reject(new Error('JSON body must be an object'));
        }
      } catch {
        reject(new Error('Invalid JSON request body'));
      }
    });

    req.on('error', (err) => {
      reject(err);
    });
  });
}

function resolveSafeStaticFile(staticDir: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const rel = decoded.replace(/^\/+/, '');
  const resolvedRoot = path.resolve(staticDir);
  const candidate = path.resolve(resolvedRoot, rel || 'index.html');
  if (candidate !== resolvedRoot && !candidate.startsWith(resolvedRoot + path.sep)) {
    return null;
  }
  return candidate;
}

function serveStaticFile(
  res: ServerResponse,
  filePath: string,
  isImmutableAsset: boolean,
  isHead = false,
): void {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  const cacheControl = isImmutableAsset
    ? 'public, max-age=31536000, immutable'
    : ext === '.html'
      ? 'no-cache'
      : 'public, max-age=300';

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(isHead ? undefined : 'Not Found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': data.length,
      'Cache-Control': cacheControl,
    });
    res.end(isHead ? undefined : data);
  });
}

async function recoverInterruptedRuntimeState(kernel: KernelHost): Promise<void> {
  const snap = kernel.getSnapshot();
  const recoveryActor: EventActor = {
    kind: 'system',
    id: 'hub-recovery',
    name: 'Dynamicode Recovery',
  };

  for (const session of snap.sessions) {
    if (session.status === 'run') {
      await kernel.commitEvent(
        {
          type: 'session.stopped',
          actor: recoveryActor,
          entityType: 'session',
          entityId: session.id,
          payload: { status: 'fail', state: '服务重启中断' },
        },
        { dispatch: false },
      );
    }
  }

  for (const thread of snap.threads) {
    if (thread.status === 'run') {
      await kernel.commitEvent(
        {
          type: 'thread.updated',
          actor: recoveryActor,
          entityType: 'thread',
          entityId: thread.id,
          payload: { status: 'fail' },
        },
        { dispatch: false },
      );
    }
  }

  for (const [key, review] of Object.entries(snap.reviews)) {
    if (review.state === 'run') {
      await kernel.commitEvent(
        {
          type: 'review.completed',
          actor: recoveryActor,
          entityType: 'review',
          entityId: key,
          payload: {
            pr: review.pr,
            verdict: review.verdict ?? 'warn',
            summary: review.summary || '服务重启中断了进行中的审查',
          },
        },
        { dispatch: false },
      );
    }
  }

  for (const schedule of snap.schedules) {
    for (const run of schedule.runs) {
      if (run.st === 'run') {
        await kernel.commitEvent(
          {
            type: 'schedule.run.recorded',
            actor: recoveryActor,
            entityType: 'schedule',
            entityId: schedule.id,
            payload: {
              run: {
                id: run.id,
                time: run.time,
                st: 'fail',
                sum: '服务重启中断',
                ...(run.thread ? { thread: run.thread } : {}),
              },
            },
          },
          { dispatch: false },
        );
      }
    }
  }

  for (const device of snap.devices) {
    if (device.status === 'online') {
      await kernel.commitEvent(
        {
          type: 'device.status.updated',
          actor: recoveryActor,
          entityType: 'device',
          entityId: device.id,
          payload: { status: 'offline' },
        },
        { dispatch: false },
      );
    }
  }

  if (
    snap.release.phase === 'checking' ||
    snap.release.phase === 'downloading' ||
    snap.release.phase === 'installing'
  ) {
    await kernel.commitEvent(
      {
        type: 'release.updated',
        actor: recoveryActor,
        entityType: 'release',
        entityId: 'release',
        payload: {
          phase: null,
          downloadProgress: null,
          downloadedPath: null,
        },
      },
      { dispatch: false },
    );
  }
}

/**
 * Creates and starts the Dynamicode Hub Control Plane server (HTTP REST + `/ws` + `/ws/worker` + SPA).
 */
export async function createHubServer(
  options: HubServerOptions = {},
): Promise<HubServerInstance> {
  const env = options.env ?? process.env;
  const host = options.host ?? '127.0.0.1';
  const resolvedConfig = resolveKernelConfig(
    {
      ...(options.config ?? {}),
      ...(options.port !== undefined && options.port > 0 ? { port: options.port } : {}),
    },
    env,
  );
  const listenPort = options.port !== undefined ? options.port : resolvedConfig.port;

  let ownsKernel = false;
  let ownedStore: EventStore | null = null;
  let kernel: KernelHost;

  if (options.kernel) {
    kernel = options.kernel;
  } else if (options.inMemory) {
    ownedStore = new EventStore({ dbPath: ':memory:' });
    kernel = new KernelHost({
      config: options.config,
      env,
      eventStore: ownedStore,
    });
    ownsKernel = true;
  } else {
    kernel = new KernelHost({
      config: options.config,
      env,
    });
    ownsKernel = true;
  }

  // Recover any zombie `'run'` / `'online'` / in-progress states from an abrupt prior exit
  await recoverInterruptedRuntimeState(kernel);

  const initialSnapshot = kernel.getSnapshot();

  const gatewayRegistry =
    options.gatewayRegistry ??
    new ModelGatewayRegistry({
      prices: initialSnapshot.modelPrices,
    });

  const effectiveVersion =
    options.runningVersionOverride?.trim() ||
    env.DYNAMIC_RUNNING_VERSION?.trim() ||
    HUB_VERSION;

  const integrationsGateway: DefaultIntegrationsGateway = createIntegrationsGateway({
    settings: initialSnapshot.settings,
    integrations: initialSnapshot.integrations,
    releaseState: initialSnapshot.release,
    releaseManager: {
      repo:
        env.DYNAMIC_RELEASE_REPO ||
        initialSnapshot.release.repo ||
        DEFAULT_RELEASE_REPO,
      runningVersion: effectiveVersion,
      currentBuildTag: resolveRunningBuildTag(env),
      ...(options.fetchImpl
        ? { fetchImpl: options.fetchImpl as unknown as FetchLike }
        : {}),
    },
  });
  kernel.setIntegrationsGateway(integrationsGateway);

  // Startup Version Reconciliation: if persisted SQLite release state had an older
  // currentVersion or stale availableVersion/phase/downloadedPath, immediately heal it!
  const reconciledRelease = integrationsGateway.releaseManager.getState();
  if (JSON.stringify(initialSnapshot.release) !== JSON.stringify(reconciledRelease)) {
    await kernel.commitEvent(
      {
        type: 'release.updated',
        actor: CATALOG_ACTOR,
        entityType: 'release',
        entityId: 'release',
        payload: {
          currentVersion: reconciledRelease.currentVersion,
          availableVersion: reconciledRelease.availableVersion,
          availableTag: reconciledRelease.availableTag ?? null,
          availableUrl: reconciledRelease.availableUrl ?? null,
          availableAssetName: reconciledRelease.availableAssetName ?? null,
          availableAssetSize: reconciledRelease.availableAssetSize ?? null,
          availableDownloadUrl: reconciledRelease.availableDownloadUrl ?? null,
          availableSha256: reconciledRelease.availableSha256 ?? null,
          availableHotAssetName: reconciledRelease.availableHotAssetName ?? null,
          availableHotAssetSize: reconciledRelease.availableHotAssetSize ?? null,
          availableHotDownloadUrl: reconciledRelease.availableHotDownloadUrl ?? null,
          availableHotSha256: reconciledRelease.availableHotSha256 ?? null,
          updateKind: reconciledRelease.updateKind ?? null,
          downloadedPath: reconciledRelease.downloadedPath ?? null,
          downloadProgress: reconciledRelease.downloadProgress ?? null,
          downloadSpeedBps: reconciledRelease.downloadSpeedBps ?? null,
          downloadedBytes: reconciledRelease.downloadedBytes ?? null,
          downloadTotalBytes: reconciledRelease.downloadTotalBytes ?? null,
          activeDownloadSource: reconciledRelease.activeDownloadSource ?? null,
          phase: reconciledRelease.phase,
          error: reconciledRelease.error ?? null,
          keptVersions: reconciledRelease.keptVersions,
        },
      },
      { dispatch: false },
    );
  }

  const trace = new TraceRecorder(
    options.traceDir ??
      (options.kernel || options.inMemory ? null : path.join(kernel.config.homeDir, 'trace')),
  );
  trace.enabled = initialSnapshot.settings.trace !== false;
  const traceContext = () => {
    const snap = kernel.getSnapshot();
    return {
      version: effectiveVersion,
      platform: `${process.platform} ${process.arch}`,
      settings: snap.settings,
      cliAccounts: snap.cliAccounts,
      models: snap.models.map((m) => m.id).join(' '),
      counts: {
        channels: snap.channels.length,
        sessions: snap.sessions.length,
        threads: snap.threads.length,
        devices: snap.devices.length,
      },
    };
  };
  trace.write('hub', 'start', traceContext());
  const observeTurn = createAgentTurnTracer(trace);
  gatewayRegistry.turnObserver = observeTurn;

  const webClients = new Set<WebSocket>();

  const broadcastToWeb = (message: WsServerMessage): void => {
    if (webClients.size === 0) return;
    const encoded = JSON.stringify(message);
    for (const client of webClients) {
      if (client.readyState === 1) {
        try {
          client.send(encoded);
        } catch {
          // ignore broken socket
        }
      }
    }
  };

  let closed = false;
  let catalogSyncInFlight: Promise<LiveCatalogSyncSummary> | null = null;
  let lastCatalogSyncAt = 0;
  let lastCatalogSyncSummary: LiveCatalogSyncSummary | null = null;

  // Providers that worked before. If one is missing after a sync it is usually a slow CLI start
  // rather than a logout, so check again shortly instead of leaving its models out until restart.
  const providersOf = (snapshot: WorkspaceSnapshot): string[] =>
    [
      ...snapshot.models.map((m) => m.id),
      snapshot.settings.preferredModels?.main,
      snapshot.settings.preferredModels?.review,
    ]
      .filter((id): id is string => Boolean(id))
      .map((id) => resolveProviderForModel(id, snapshot.models));
  const knownProviders = new Set<string>(providersOf(initialSnapshot));
  let catalogRetryAttempt = 0;
  let catalogRetryTimer: NodeJS.Timeout | null = null;

  const scheduleCatalogRetryIfDegraded = (
    cliAccounts: CliAccountStatus[],
    models: ModelDefinition[],
  ): void => {
    const present = new Set(models.map((m) => resolveProviderForModel(m.id, models)));
    const degraded = cliAccounts.some(
      (a) =>
        a.installed &&
        knownProviders.has(a.provider) &&
        (!a.authenticated ||
          !present.has(a.provider as CliProviderKind) ||
          (a.provider === 'antigravity' && !models.some((m) => m.source === 'antigravity-acp'))),
    );
    for (const provider of present) knownProviders.add(provider);
    if (!degraded) {
      catalogRetryAttempt = 0;
      return;
    }
    const delayMs = CATALOG_RETRY_DELAYS_MS[catalogRetryAttempt];
    if (delayMs === undefined || catalogRetryTimer) return;
    catalogRetryAttempt += 1;
    catalogRetryTimer = setTimeout(() => {
      catalogRetryTimer = null;
      if (!closed) void syncLiveCatalog(true).catch(() => {});
    }, delayMs);
    catalogRetryTimer.unref?.();
  };

  const syncLiveCatalog = async (forceRefresh = false): Promise<LiveCatalogSyncSummary> => {
    if (catalogSyncInFlight && !forceRefresh) {
      return catalogSyncInFlight;
    }

    // Deduplicate back-to-back non-forced syncs (e.g. startup + embedded Worker connecting 1s later)
    if (
      !forceRefresh &&
      lastCatalogSyncSummary &&
      Date.now() - lastCatalogSyncAt < CATALOG_SYNC_DEDUP_TTL_MS
    ) {
      const workerAccounts = workerHub.collectConnectedCliAccounts();
      const workerAuth = Array.from(
        new Set(
          workerAccounts
            .filter((a) => a.authenticated === true && AI_MODEL_PROVIDERS.has(a.provider))
            .map((a) => a.provider),
        ),
      ).sort();
      const prevAuth = [...lastCatalogSyncSummary.authenticatedProviders].sort();
      const sameAuthSet =
        workerAccounts.length === 0 || JSON.stringify(workerAuth) === JSON.stringify(prevAuth);
      if (sameAuthSet && lastCatalogSyncSummary.modelsCount > 0) {
        return lastCatalogSyncSummary;
      }
    }

    const run = (async (): Promise<LiveCatalogSyncSummary> => {
      if (closed) {
        return {
          cliAccounts: [],
          authenticatedProviders: [],
          modelsCount: 0,
          warnings: [],
        };
      }

      let cliAccounts: CliAccountStatus[];
      const workerAccounts = workerHub.collectConnectedCliAccounts();

      if (!forceRefresh && workerAccounts.length > 0) {
        cliAccounts = workerAccounts;
      } else if (options.detectedCliAccountsOverride) {
        cliAccounts = structuredClone(options.detectedCliAccountsOverride);
      } else {
        cliAccounts = await detectCliAccounts();
      }

      const authenticatedProviders = Array.from(
        new Set(
          cliAccounts
            .filter((a) => a.authenticated === true && AI_MODEL_PROVIDERS.has(a.provider))
            .map((a) => a.provider as ModelCliProvider),
        ),
      );

      const catalog = await fetchLiveModelsForProviders(authenticatedProviders, {
        fetchImpl: options.fetchImpl,
        ...(options.discoverAntigravityModels
          ? { discoverAntigravityModels: options.discoverAntigravityModels }
          : {}),
      });

      if (!closed) {
        if (Object.keys(catalog.modelPrices).length > 0) {
          gatewayRegistry.updatePrices(catalog.modelPrices);
        }
        await kernel.commitEvent(
          {
            type: 'catalog.synced',
            actor: CATALOG_ACTOR,
            entityType: 'catalog',
            entityId: 'catalog',
            payload: {
              vendors: catalog.vendors,
              models: catalog.models,
              modelPrices: catalog.modelPrices,
              cliAccounts,
              fetchedAt: catalog.fetchedAt,
            },
          },
          { dispatch: false },
        );
        if (options.disableLiveCatalogFetch !== true) {
          scheduleCatalogRetryIfDegraded(cliAccounts, catalog.models);
        }
      }

      const summary: LiveCatalogSyncSummary = {
        cliAccounts,
        authenticatedProviders,
        modelsCount: catalog.models.length,
        warnings: catalog.warnings,
      };
      if (!closed) {
        lastCatalogSyncAt = Date.now();
        lastCatalogSyncSummary = summary;
      }
      return summary;
    })();

    catalogSyncInFlight = run;
    try {
      return await run;
    } finally {
      if (catalogSyncInFlight === run) {
        catalogSyncInFlight = null;
      }
    }
  };

  const workerToken = options.workerToken ?? env.DYNAMIC_WORKER_TOKEN;
  const workerHub = new WorkerHub({
    kernel,
    gatewayRegistry,
    turnObserver: observeTurn,
    workerToken,
    ...(options.workerInactivityTimeoutThresholdMs !== undefined
      ? { inactivityTimeoutThresholdMs: options.workerInactivityTimeoutThresholdMs }
      : {}),
    onTerminalData: (ev) => {
      broadcastToWeb({
        type: 'ws:terminal.data',
        ptyId: ev.ptyId,
        deviceId: ev.deviceId,
        data: ev.data,
      });
    },
    onTerminalExit: (ev) => {
      broadcastToWeb({
        type: 'ws:terminal.exit',
        ptyId: ev.ptyId,
        deviceId: ev.deviceId,
        exitCode: ev.exitCode,
      });
    },
    onDeviceTelemetry: (ev) => {
      broadcastToWeb({
        type: 'ws:device.telemetry',
        deviceId: ev.deviceId,
        cpu: ev.cpu,
        mem: ev.mem,
        disk: ev.disk,
        ...(ev.diskVolumes ? { diskVolumes: ev.diskVolumes } : {}),
        ...(ev.latency !== undefined ? { latency: ev.latency } : {}),
        ts: ev.ts,
      });
    },
    onWorkerRegistered: async () => {
      if (options.disableLiveCatalogFetch === true) return;
      try {
        await syncLiveCatalog(false);
      } catch {
        // Keep worker registration resilient if catalog network fetch fails
      }
    },
  });

  kernel.setJobDispatcher((deviceId, job) => workerHub.dispatchJob(deviceId, job));

  // Keep RouterBot's synchronous orchestration fast (Thread/Session/Issue/Dispatch Card);
  // CommandHandler dispatches the long-running CLI turn asynchronously so HTTP returns
  // immediately and Web clients receive real-time `ws:session.chunk` streaming!
  const routerBot: RouterBotV1Engine = createRouterBotV1Engine({
    gatewayRegistry,
    autoDispatchJobs: false,
  });
  kernel.registerOrchestrator(routerBot, { activate: true });

  const commandHandler = new CommandHandler({
    kernel,
    workerHub,
    gatewayRegistry,
    integrationsGateway,
    routerBot,
    autoDispatchJobs: options.autoDispatchJobs ?? true,
    fetchImpl: options.fetchImpl,
    syncLiveCatalog,
    updateAgentCli: options.updateAgentCli,
    broadcast: (message) => {
      if (message.type === 'ws:turn.status') {
        const { type: _type, ...status } = message;
        trace.write('hub', 'turn', status);
      }
      broadcastToWeb(message);
    },
    env,
  });

  // Subscribe Kernel EventBus -> Web `/ws` realtime broadcast
  const unsubEvent = kernel.eventBus.onEvent((event) => {
    if (event.type === 'setting.updated') {
      const enabled = kernel.getSnapshot().settings.trace !== false;
      if (!enabled) trace.write('hub', 'trace.off');
      trace.enabled = enabled;
    }
    trace.write('hub', 'event', {
      type: event.type,
      id: event.entityId,
      by: event.actor.kind,
      payload: event.payload,
    });
    broadcastToWeb({ type: 'ws:event', event });
  });
  const unsubSnapshot = kernel.eventBus.onSnapshot((snapshot) => {
    broadcastToWeb({ type: 'ws:snapshot', snapshot });
  });
  const unsubChunk = kernel.eventBus.onSessionChunk(({ sessionId, chunk }) => {
    broadcastToWeb({ type: 'ws:session.chunk', sessionId, chunk });
  });
  const unsubUi = kernel.eventBus.onUiEmission((emission) => {
    if (emission.kind === 'snapshot.refresh') {
      broadcastToWeb({ type: 'ws:snapshot', snapshot: kernel.getSnapshot() });
    }
  });

  // Cached CLI detection with in-flight deduplication
  let cachedClis: CliDetectionResult[] | null = options.detectedClisOverride ?? null;
  let cachedClisAt = options.detectedClisOverride ? Date.now() : 0;
  let detectedClisInFlight: Promise<CliDetectionResult[]> | null = null;

  const getDetectedClis = async (forceRefresh = false): Promise<CliDetectionResult[]> => {
    if (options.detectedClisOverride && !forceRefresh) {
      return options.detectedClisOverride;
    }
    const stale = Date.now() - cachedClisAt > 30_000;
    if (!cachedClis || forceRefresh || stale) {
      if (detectedClisInFlight && !forceRefresh) {
        return detectedClisInFlight;
      }
      const run = (async () => {
        const record = await detectAllClis();
        cachedClis = Object.values(record);
        cachedClisAt = Date.now();
        return cachedClis;
      })();
      detectedClisInFlight = run;
      try {
        return await run;
      } finally {
        if (detectedClisInFlight === run) {
          detectedClisInFlight = null;
        }
      }
    }
    return cachedClis;
  };

  // Cached GitHub repository list (60s TTL, bypassed with ?refresh=1)
  let cachedGitHubRepos: GitHubRepoItem[] | null = null;
  let cachedGitHubReposAt = 0;
  let gitHubReposInFlight: Promise<{ ok: boolean; repos: GitHubRepoItem[]; error?: string }> | null =
    null;

  const listGitHubRepos = async (
    forceRefresh = false,
  ): Promise<{ ok: boolean; repos: GitHubRepoItem[]; error?: string }> => {
    if (
      !forceRefresh &&
      cachedGitHubRepos &&
      Date.now() - cachedGitHubReposAt < GITHUB_REPOS_CACHE_TTL_MS
    ) {
      return { ok: true, repos: cachedGitHubRepos };
    }
    if (gitHubReposInFlight && !forceRefresh) {
      return gitHubReposInFlight;
    }

    const run = (async (): Promise<{ ok: boolean; repos: GitHubRepoItem[]; error?: string }> => {
      if (options.listGitHubReposOverride) {
        const res = await options.listGitHubReposOverride();
        if (res.ok) {
          cachedGitHubRepos = res.repos;
          cachedGitHubReposAt = Date.now();
        }
        return res;
      }

      const r = await execFileCapture(
        'gh',
        ['repo', 'list', '--limit', '60', '--json', 'nameWithOwner,description,isPrivate,updatedAt'],
        10_000,
        true,
      );
      if (!r.ok) {
        const errText = r.notFound
          ? '未检测到 GitHub CLI (gh)，请先安装并运行 gh auth login'
          : (r.stderr.trim() || '读取 GitHub 仓库列表失败，请确认 gh 已登录');
        return { ok: false, repos: [], error: errText };
      }

      try {
        const raw = JSON.parse(r.stdout || '[]');
        if (!Array.isArray(raw)) {
          return { ok: false, repos: [], error: 'gh repo list 返回格式无效' };
        }
        const repos: GitHubRepoItem[] = [];
        for (const item of raw) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          const fullName = typeof rec.nameWithOwner === 'string' ? rec.nameWithOwner.trim() : '';
          if (!fullName) continue;
          const description =
            typeof rec.description === 'string' && rec.description.trim()
              ? rec.description.trim()
              : undefined;
          const isPrivate = rec.isPrivate === true;
          const updatedAt =
            typeof rec.updatedAt === 'string' && rec.updatedAt.trim()
              ? rec.updatedAt.trim()
              : undefined;
          repos.push({
            fullName,
            ...(description ? { description } : {}),
            isPrivate,
            ...(updatedAt ? { updatedAt } : {}),
          });
        }
        cachedGitHubRepos = repos;
        cachedGitHubReposAt = Date.now();
        return { ok: true, repos };
      } catch {
        return { ok: false, repos: [], error: '解析 gh repo list 输出失败' };
      }
    })();

    gitHubReposInFlight = run;
    try {
      return await run;
    } finally {
      if (gitHubReposInFlight === run) {
        gitHubReposInFlight = null;
      }
    }
  };

  const staticDir = options.staticDir ?? DEFAULT_STATIC_DIR;
  const startedAtMs = Date.now();

  const handleHttpRequest = async (
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> => {
    const origin = req.headers.origin;
    const method = (req.method || 'GET').toUpperCase();

    applyCorsHeaders(req, res);

    // Block untrusted cross-origin preflights and state-mutating requests
    if (origin && !isAllowedCorsOrigin(origin)) {
      if (method === 'OPTIONS') {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden Origin');
        return;
      }
      if (STATE_MUTATING_METHODS.has(method)) {
        sendJson(req, res, 403, {
          ok: false,
          error: 'Cross-origin request blocked',
        });
        return;
      }
    }

    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    } catch {
      sendJson(req, res, 400, { ok: false, error: 'Malformed request URL' });
      return;
    }
    const pathname = parsedUrl.pathname;

    if (pathname.startsWith('/api/') && pathname !== '/api/commands') {
      const requestedAt = Date.now();
      res.once('finish', () => {
        const ms = Date.now() - requestedAt;
        if (res.statusCode >= 400 || ms > 1_000) {
          trace.write('hub', 'http', { method, path: pathname, status: res.statusCode, ms });
        }
      });
    }

    // ---- REST API Routes ----
    if (pathname === '/api/health' && method === 'GET') {
      const snap = kernel.getSnapshot();
      const headSeq = kernel.eventStore.getHeadSeq();
      const clis = await getDetectedClis();
      const activeOrch = kernel.getActiveOrchestrator();
      const actualPort = getBoundPort();
      sendJson(req, res, 200, {
        ok: true,
        status: 'ok',
        version: effectiveVersion,
        channel: kernel.config.channel,
        mode: snap.mode,
        host,
        port: actualPort,
        pid: process.pid,
        home: kernel.config.homeDir,
        dataDir: kernel.config.homeDir,
        uptimeSec: Math.round((Date.now() - startedAtMs) / 1000),
        headSeq,
        lastEventSeq: snap.lastEventSeq,
        activeOrchestrator: activeOrch ? `${activeOrch.id}@${activeOrch.version}` : null,
        connectedWorkers: workerHub.listConnectedWorkers(),
        detectedClis: clis,
      });
      return;
    }

    if (pathname === '/api/admin/shutdown' && method === 'POST') {
      if (!isLoopbackRemoteAddress(req.socket.remoteAddress)) {
        sendJson(req, res, 403, {
          ok: false,
          error: 'Shutdown is only permitted from loopback addresses',
        });
        return;
      }
      res.once('finish', () => {
        setImmediate(() => {
          void (options.onShutdownRequested ? options.onShutdownRequested() : close());
        });
      });
      sendJson(req, res, 200, { ok: true, shuttingDown: true, pid: process.pid });
      return;
    }

    if (pathname === '/api/snapshot' && method === 'GET') {
      const snapshot = workerHub.overlayLiveTelemetry(kernel.getSnapshot());
      const headSeq = kernel.eventStore.getHeadSeq();
      sendJson(req, res, 200, { snapshot, headSeq });
      return;
    }

    if (pathname === '/api/events' && method === 'GET') {
      const sinceRaw = parsedUrl.searchParams.get('since');
      const limitRaw = parsedUrl.searchParams.get('limit');
      const since = sinceRaw ? Math.max(0, Number.parseInt(sinceRaw, 10) || 0) : 0;
      const limit = limitRaw ? Math.max(1, Math.min(1000, Number.parseInt(limitRaw, 10) || 200)) : undefined;
      const events = kernel.eventStore.listSince(since, limit);
      const headSeq = kernel.eventStore.getHeadSeq();
      sendJson(req, res, 200, { events, headSeq });
      return;
    }

    if (pathname === '/api/commands' && method === 'POST') {
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(req, res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : 'Invalid request body',
        });
        return;
      }

      const type = typeof body.type === 'string' ? body.type : '';
      if (!type) {
        sendJson(req, res, 400, { ok: false, error: 'Missing command "type"' });
        return;
      }

      const payload =
        body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
          ? (body.payload as Record<string, unknown>)
          : {};

      const commandStartedAt = Date.now();
      const result = await commandHandler.execute({ type, payload });
      trace.write('hub', 'command', {
        type,
        payload,
        ok: result.ok,
        ms: Date.now() - commandStartedAt,
        ...(result.error ? { error: result.error } : {}),
      });
      sendJson(req, res, 200, result);
      return;
    }

    if (pathname === '/api/trace' && method === 'POST') {
      const body = await readJsonBody(req).catch(() => ({}) as Record<string, unknown>);
      for (const raw of Array.isArray(body.entries) ? body.entries : []) {
        const entry = raw as { t?: unknown; kind?: unknown; data?: unknown } | null;
        if (typeof entry?.kind !== 'string') continue;
        const data = entry.data && typeof entry.data === 'object' ? entry.data : {};
        trace.write(
          'ui',
          entry.kind,
          data as Record<string, unknown>,
          typeof entry.t === 'string' ? { at: entry.t.slice(0, 30) } : {},
        );
      }
      sendJson(req, res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/trace/export' && method === 'POST') {
      try {
        const dir = options.traceExportDir ?? defaultTraceExportDir(kernel.config.homeDir);
        const file = trace.export(dir, traceContext());
        if (!options.traceExportDir && isLoopbackRemoteAddress(req.socket.remoteAddress)) {
          revealFile(file);
        }
        sendJson(req, res, 200, { ok: true, path: file });
      } catch (err) {
        sendJson(req, res, 200, {
          ok: false,
          error: err instanceof Error ? err.message : '导出失败',
        });
      }
      return;
    }

    if (pathname === '/api/attachments' && method === 'POST') {
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req, MAX_ATTACHMENT_BODY_BYTES);
      } catch (err) {
        sendJson(req, res, 413, {
          ok: false,
          error: err instanceof Error ? err.message : 'Request body too large',
        });
        return;
      }

      const rawData = typeof body.dataBase64 === 'string' ? body.dataBase64.trim() : '';
      if (!rawData) {
        sendJson(req, res, 400, { ok: false, error: 'Missing dataBase64' });
        return;
      }

      let dataUriMime: string | undefined;
      let base64Body = rawData;
      const dataUriMatch = /^data:([^;,]+);base64,(.*)$/is.exec(rawData);
      if (dataUriMatch) {
        dataUriMime = dataUriMatch[1].trim().toLowerCase();
        base64Body = dataUriMatch[2].trim();
      }

      const rawName = typeof body.name === 'string' ? body.name.trim() : '';
      const providedMime =
        typeof body.mimeType === 'string' && body.mimeType.trim()
          ? body.mimeType.trim().toLowerCase()
          : dataUriMime;
      const extFromName = rawName ? path.extname(rawName).replace(/^\./, '').toLowerCase() : '';
      const mimeType =
        providedMime || EXT_TO_MIME[extFromName] || 'application/octet-stream';

      const buf = Buffer.from(base64Body, 'base64');
      if (buf.length === 0) {
        sendJson(req, res, 400, { ok: false, error: 'Empty or invalid base64 payload' });
        return;
      }
      if (buf.length > MAX_ATTACHMENT_DECODED_BYTES) {
        sendJson(req, res, 413, {
          ok: false,
          error: `附件超过 10 MiB 大小限制（当前 ${(buf.length / (1024 * 1024)).toFixed(1)} MiB）`,
        });
        return;
      }

      const ext = resolveAttachmentExtension(mimeType, rawName);
      const id = `att-${crypto.randomBytes(6).toString('hex')}`;
      const fileId = `${id}.${ext}`;
      const kind: 'image' | 'file' = mimeType.startsWith('image/') ? 'image' : 'file';
      const safeName = rawName || fileId;

      const attachmentsDir = path.join(kernel.config.homeDir, 'attachments');
      await fs.promises.mkdir(attachmentsDir, { recursive: true });
      const destPath = path.join(attachmentsDir, fileId);
      const tmpPath = `${destPath}.tmp-${process.pid}-${Date.now()}`;
      try {
        await fs.promises.writeFile(tmpPath, buf);
        await fs.promises.rename(tmpPath, destPath);
      } catch (err) {
        await fs.promises.unlink(tmpPath).catch(() => {});
        sendJson(req, res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to store attachment',
        });
        return;
      }

      sendJson(req, res, 200, {
        ok: true,
        attachment: {
          id: fileId,
          kind,
          name: safeName,
          mimeType,
          size: buf.length,
          url: `/api/attachments/${fileId}`,
          path: destPath,
        },
      });
      return;
    }

    if (
      pathname.startsWith('/api/attachments/') &&
      (method === 'GET' || method === 'HEAD')
    ) {
      const fileId = pathname.slice('/api/attachments/'.length);
      if (
        !fileId ||
        fileId.includes('..') ||
        fileId === '.' ||
        !SAFE_ATTACHMENT_ID_RE.test(fileId)
      ) {
        sendJson(req, res, 400, { ok: false, error: 'Invalid attachment id' });
        return;
      }

      const attachmentsRoot = path.resolve(kernel.config.homeDir, 'attachments');
      const targetPath = path.resolve(attachmentsRoot, fileId);
      if (!targetPath.startsWith(attachmentsRoot + path.sep)) {
        sendJson(req, res, 400, { ok: false, error: 'Invalid attachment path' });
        return;
      }

      if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) {
        sendJson(req, res, 404, { ok: false, error: 'Attachment not found' });
        return;
      }

      serveStaticFile(res, targetPath, true, method === 'HEAD');
      return;
    }

    if (pathname === '/api/fs/pick-dir' && method === 'POST') {
      let body: Record<string, unknown> = {};
      try {
        body = await readJsonBody(req);
      } catch {
        // Optional body
      }
      const initialDir =
        typeof body.initialDir === 'string' && body.initialDir.trim()
          ? body.initialDir.trim()
          : undefined;
      const picked = await pickNativeDirectory(initialDir);
      const detectedRepo =
        picked.ok && picked.path ? await detectGitHubRepoInDirectory(picked.path) : undefined;
      sendJson(req, res, 200, {
        ...picked,
        ...(detectedRepo ? { detectedRepo } : {}),
      });
      return;
    }

    if (pathname === '/api/workspace/reset' && method === 'POST') {
      await commandHandler.abortAllActiveTurns({ reason: 'stop', clearProviderSessions: true });
      lastCatalogSyncAt = 0;
      lastCatalogSyncSummary = null;
      await kernel.resetWorkspace();
      await workerHub.reannounceConnectedWorkers();
      if (options.disableLiveCatalogFetch !== true) {
        try {
          await syncLiveCatalog(false);
        } catch {
          // Keep workspace reset resilient if offline
        }
      }
      const snapshot = workerHub.overlayLiveTelemetry(kernel.getSnapshot());
      const headSeq = kernel.eventStore.getHeadSeq();
      integrationsGateway.updateSettings(snapshot.settings);
      broadcastToWeb({ type: 'ws:snapshot', snapshot });
      sendJson(req, res, 200, { ok: true, mode: snapshot.mode, snapshot, headSeq });
      return;
    }

    if (pathname === '/api/clis' && method === 'GET') {
      const refresh = parsedUrl.searchParams.get('refresh') === '1';
      const clis = await getDetectedClis(refresh);
      sendJson(req, res, 200, {
        ok: true,
        platform: process.platform,
        clis,
        updatedAt: new Date(cachedClisAt || Date.now()).toISOString(),
      });
      return;
    }

    if (pathname === '/api/github/repos' && method === 'GET') {
      const refresh = parsedUrl.searchParams.get('refresh') === '1';
      const result = await listGitHubRepos(refresh);
      sendJson(req, res, 200, result);
      return;
    }

    if (pathname === '/api/github/status' && method === 'GET') {
      const auth = await integrationsGateway.github.checkAuthStatus();
      const prRaw = parsedUrl.searchParams.get('pr');
      const prNum = prRaw ? Number.parseInt(prRaw, 10) : NaN;
      const prChecks =
        Number.isInteger(prNum) && prNum > 0
          ? await integrationsGateway.github.getPullRequestChecks(prNum)
          : undefined;
      sendJson(req, res, 200, {
        ok: true,
        auth,
        ...(prChecks ? { prChecks } : {}),
      });
      return;
    }

    if (pathname.startsWith('/api/')) {
      sendJson(req, res, 404, { ok: false, error: `Unknown API route: ${method} ${pathname}` });
      return;
    }

    // ---- Static SPA Hosting (apps/web/dist) ----
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    const isHead = method === 'HEAD';
    if (fs.existsSync(staticDir)) {
      const safePath = resolveSafeStaticFile(staticDir, pathname);
      if (safePath && fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
        const isAsset = pathname.startsWith('/assets/');
        serveStaticFile(res, safePath, isAsset, isHead);
        return;
      }

      const indexFile = path.join(staticDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        serveStaticFile(res, indexFile, false, isHead);
        return;
      }
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(
      isHead
        ? undefined
        : 'Dynamicode Hub is running. Build apps/web (`pnpm --filter @dynamic/web build`) to serve the Web UI.',
    );
  };

  const httpServer = http.createServer((req, res) => {
    void handleHttpRequest(req, res).catch((err) => {
      if (!res.headersSent) {
        sendJson(req, res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : 'Internal Server Error',
        });
      }
    });
  });

  // WebSocket Servers (noServer mode routed via HTTP upgrade)
  const webWss = new WebSocketServer({ noServer: true });
  const workerWss = new WebSocketServer({ noServer: true });
  const webClientAlive = new WeakMap<WebSocket, boolean>();

  webWss.on('connection', (socket) => {
    webClients.add(socket);
    webClientAlive.set(socket, true);
    socket.on('pong', () => {
      webClientAlive.set(socket, true);
    });

    // Send initial workspace snapshot (with live telemetry overlay) + active mid-turn replay frames
    try {
      socket.send(
        JSON.stringify({
          type: 'ws:snapshot',
          snapshot: workerHub.overlayLiveTelemetry(kernel.getSnapshot()),
        } satisfies WsServerMessage),
      );
      const replayFrames = commandHandler.getActiveTurnReplayFrames();
      for (const frame of replayFrames) {
        if (socket.readyState === 1) {
          socket.send(JSON.stringify(frame));
        }
      }
    } catch {
      // ignore
    }

    socket.on('message', (raw) => {
      const text =
        typeof raw === 'string'
          ? raw
          : Buffer.isBuffer(raw)
            ? raw.toString('utf8')
            : String(raw ?? '');

      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return;
      }

      if (!json || typeof json !== 'object' || !('type' in json)) return;
      const obj = json as Record<string, unknown>;

      // Handle extended terminal open/close frames for web terminal relay
      if (obj.type === 'ws:terminal.open') {
        const deviceId = typeof obj.deviceId === 'string' ? obj.deviceId : 'auto';
        const ptyId = typeof obj.ptyId === 'string' ? obj.ptyId : 'pty-default';
        void workerHub.openTerminal(deviceId, ptyId, {
          cwd: typeof obj.cwd === 'string' ? obj.cwd : undefined,
          cols: typeof obj.cols === 'number' ? obj.cols : undefined,
          rows: typeof obj.rows === 'number' ? obj.rows : undefined,
        });
        return;
      }
      if (obj.type === 'ws:terminal.close') {
        const deviceId = typeof obj.deviceId === 'string' ? obj.deviceId : 'auto';
        const ptyId = typeof obj.ptyId === 'string' ? obj.ptyId : 'pty-default';
        workerHub.closeTerminal(deviceId, ptyId);
        return;
      }

      const parsed = WsClientMessageSchema.safeParse(json);
      if (!parsed.success) return;
      const msg = parsed.data;

      if (msg.type === 'ws:ping') {
        if (socket.readyState === 1) {
          socket.send(
            JSON.stringify({
              type: 'ws:pong',
              ts: new Date().toISOString(),
            } satisfies WsServerMessage),
          );
        }
        return;
      }

      if (msg.type === 'ws:subscribe') {
        if (typeof msg.sinceSeq === 'number' && msg.sinceSeq > 0) {
          const missed = kernel.eventStore.listSince(msg.sinceSeq);
          for (const ev of missed) {
            if (socket.readyState === 1) {
              socket.send(JSON.stringify({ type: 'ws:event', event: ev } satisfies WsServerMessage));
            }
          }
        }
        return;
      }

      if (msg.type === 'ws:terminal.data') {
        workerHub.sendTerminalInput(msg.deviceId, msg.ptyId, msg.data);
        return;
      }

      if (msg.type === 'ws:terminal.resize') {
        void workerHub.resizeTerminal(msg.deviceId, msg.ptyId, msg.cols, msg.rows);
      }
    });

    socket.on('close', () => {
      webClients.delete(socket);
    });

    socket.on('error', () => {
      webClients.delete(socket);
    });
  });

  workerWss.on('connection', (socket, req) => {
    workerHub.handleConnection(socket, req.socket.remoteAddress);
  });

  // 25s server WS ping/pong heartbeat reaping dead unresponsive Web sockets
  const wsHeartbeatTimer = setInterval(() => {
    for (const client of webClients) {
      if (webClientAlive.get(client) === false) {
        webClients.delete(client);
        try {
          client.terminate();
        } catch {
          // ignore
        }
        continue;
      }
      webClientAlive.set(client, false);
      try {
        client.ping();
      } catch {
        webClients.delete(client);
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }
    }
  }, 25_000);
  wsHeartbeatTimer.unref?.();

  httpServer.on('upgrade', (req, socket, head) => {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    } catch {
      socket.destroy();
      return;
    }
    if (parsedUrl.pathname === '/ws') {
      webWss.handleUpgrade(req, socket, head, (ws) => {
        webWss.emit('connection', ws, req);
      });
      return;
    }
    if (parsedUrl.pathname === '/ws/worker') {
      workerWss.handleUpgrade(req, socket, head, (ws) => {
        workerWss.emit('connection', ws, req);
      });
      return;
    }
    socket.destroy();
  });

  // Start HTTP Server
  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      httpServer.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      httpServer.off('error', onError);
      resolve();
    };
    httpServer.once('error', onError);
    httpServer.once('listening', onListening);
    httpServer.listen(listenPort, host);
  });

  const getBoundPort = (): number => {
    const addr = httpServer.address();
    if (addr && typeof addr === 'object') {
      return addr.port;
    }
    return listenPort;
  };

  // Background Schedule Ticker
  const scheduleIntervalMs = options.scheduleTickIntervalMs ?? 60_000;
  const scheduleExecutor: ScheduleExecutor =
    options.scheduleExecutor ??
    ((schedule) => ({
      status: 'ok',
      summary: `按计划执行完成：${schedule.name}`,
      hasFinding: false,
      changed: false,
      goalAchieved: false,
      requiresAction: false,
    }));

  let scheduleTimer: ReturnType<typeof setInterval> | null = null;
  let scheduleTickRunning = false;
  if (scheduleIntervalMs > 0) {
    scheduleTimer = setInterval(() => {
      if (scheduleTickRunning) return;
      scheduleTickRunning = true;
      void routerBot
        .runScheduleTick(kernel.getKernelContext(), new Date(), scheduleExecutor)
        .catch(() => {
          // Keep background ticker resilient
        })
        .finally(() => {
          scheduleTickRunning = false;
        });
    }, scheduleIntervalMs);
    scheduleTimer.unref?.();
  }

  // Background GitHub Releases auto-check (lights up subtle rail update dot over /ws)
  const releaseIntervalMs = options.releaseCheckIntervalMs ?? 30 * 60 * 1000;
  let releaseStartupTimer: ReturnType<typeof setTimeout> | null = null;
  let releaseIntervalTimer: ReturnType<typeof setInterval> | null = null;
  let releaseCheckRunning = false;

  const runBackgroundReleaseCheck = async (): Promise<void> => {
    if (closed || releaseCheckRunning) return;
    const snap = kernel.getSnapshot();
    if (!snap.settings.release.auto) return;
    if (
      snap.release.phase === 'downloading' ||
      snap.release.phase === 'installing' ||
      snap.release.phase === 'ready'
    ) {
      return;
    }
    releaseCheckRunning = true;
    try {
      await commandHandler.execute({
        type: 'release.check',
        payload: {},
      });
    } catch {
      // Non-fatal background check failure
    } finally {
      releaseCheckRunning = false;
    }
  };

  if (releaseIntervalMs > 0 && options.disableLiveCatalogFetch !== true) {
    releaseStartupTimer = setTimeout(() => {
      releaseStartupTimer = null;
      void runBackgroundReleaseCheck();
    }, 8_000);
    releaseStartupTimer.unref?.();

    releaseIntervalTimer = setInterval(() => {
      void runBackgroundReleaseCheck();
    }, releaseIntervalMs);
    releaseIntervalTimer.unref?.();
  }

  // Initial live CLI account & model catalog sync on Hub startup (non-blocking)
  if (options.disableLiveCatalogFetch !== true) {
    // Start the main Bot's CLI first: its cold start is what the user's first message waits for.
    const mainModel =
      initialSnapshot.settings.preferredModels?.main ?? initialSnapshot.settings.mainModel;
    if (mainModel) {
      void gatewayRegistry.prewarmProvider(
        resolveProviderForModel(mainModel, initialSnapshot.models),
      );
    }
    void syncLiveCatalog(false).catch((err) => {
      console.warn(
        '[dynamicode-hub] Initial live catalog sync failed:',
        err instanceof Error ? err.message : String(err),
      );
    });
  }

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;

    clearInterval(wsHeartbeatTimer);
    if (scheduleTimer) {
      clearInterval(scheduleTimer);
      scheduleTimer = null;
    }
    if (releaseStartupTimer) {
      clearTimeout(releaseStartupTimer);
      releaseStartupTimer = null;
    }
    if (catalogRetryTimer) {
      clearTimeout(catalogRetryTimer);
      catalogRetryTimer = null;
    }
    if (releaseIntervalTimer) {
      clearInterval(releaseIntervalTimer);
      releaseIntervalTimer = null;
    }

    // Abort active turns & await settlement (up to 2.5s) while Kernel is still open
    await commandHandler.dispose();
    gatewayRegistry.dispose();

    unsubEvent();
    unsubSnapshot();
    unsubChunk();
    unsubUi();

    for (const client of webClients) {
      try {
        client.terminate();
      } catch {
        // ignore
      }
    }
    webClients.clear();

    workerHub.close();

    for (const client of webWss.clients) {
      try {
        client.terminate();
      } catch {
        // ignore
      }
    }
    for (const client of workerWss.clients) {
      try {
        client.terminate();
      } catch {
        // ignore
      }
    }

    await Promise.all([
      new Promise<void>((resolve) => webWss.close(() => resolve())),
      new Promise<void>((resolve) => workerWss.close(() => resolve())),
    ]);

    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
      httpServer.closeAllConnections?.();
    });

    await integrationsGateway.mcp.disconnectAll();

    trace.write('hub', 'stop');
    trace.flush();

    if (ownsKernel) {
      kernel.close();
    }
    if (ownedStore) {
      ownedStore.close();
    }
  };

  const boundPort = getBoundPort();
  const baseHttpUrl = `http://${host}:${boundPort}`;
  const baseWsUrl = `ws://${host}:${boundPort}`;

  return {
    httpServer,
    kernel,
    config: kernel.config,
    workerHub,
    commandHandler,
    gatewayRegistry,
    integrationsGateway,
    routerBot,
    host,
    port: boundPort,
    url: baseHttpUrl,
    wsUrl: `${baseWsUrl}/ws`,
    workerWsUrl: `${baseWsUrl}/ws/worker`,
    getDetectedClis,
    syncLiveCatalog,
    getConnectedWorkers: () => workerHub.listConnectedWorkers(),
    broadcastToWeb,
    trace,
    close,
  };
}
