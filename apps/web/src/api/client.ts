import type {
  HealthResponse,
  WorkspaceSnapshot,
  WsClientMessage,
  WsServerMessage,
} from '@dynamic/protocol';
import type {
  CommandResult,
  ConnectionStatus,
  DesktopModePatch,
  DesktopRuntimeConfig,
} from '../types/view-context';

export type { DesktopModePatch, DesktopRuntimeConfig };
export type WsEnvelope = WsServerMessage | { type: string; [key: string]: unknown };

const HUB_URL_STORAGE_KEY = 'dade-hub-url';
const DEFAULT_TAURI_HUB_URL = 'http://127.0.0.1:5173';
const NETWORK_ERROR_MESSAGE =
  '无法连接到 Dynamicode 引擎（请稍候自动重连，或点左下角状态点检查/重启引擎）';

interface TauriInternals {
  invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

let resolvedApiBase = '';
let initialized = false;
let initPromise: Promise<string> | null = null;
let cachedDesktopConfig: DesktopRuntimeConfig | null = null;
const hubUrlListeners = new Set<(url: string) => void>();
const desktopConfigListeners = new Set<(cfg: DesktopRuntimeConfig | null) => void>();

function normalizeBaseUrl(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/\/+$/, '');
}

function getTauriInternals(): TauriInternals | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
}

export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    '__TAURI_INTERNALS__' in window ||
    window.location.protocol === 'tauri:' ||
    window.location.hostname === 'tauri.localhost'
  );
}

function readStoredHubUrl(): string {
  try {
    return normalizeBaseUrl(window.localStorage.getItem(HUB_URL_STORAGE_KEY));
  } catch {
    return '';
  }
}

function normalizeDesktopConfig(raw: Partial<DesktopRuntimeConfig> | null | undefined): DesktopRuntimeConfig {
  const port = typeof raw?.port === 'number' && raw.port > 0 ? raw.port : 5173;
  const mode = raw?.mode === 'remote' ? 'remote' : 'standalone';
  const remoteHubUrl = normalizeBaseUrl(raw?.remoteHubUrl);
  const fallbackHubUrl =
    mode === 'remote' && remoteHubUrl ? remoteHubUrl : `http://127.0.0.1:${port}`;
  return {
    hubUrl: normalizeBaseUrl(raw?.hubUrl) || fallbackHubUrl,
    port,
    homeDir: raw?.homeDir ?? '~/.dynamic',
    channel: raw?.channel ?? 'stable',
    version: raw?.version ?? '0.1.0',
    buildTag: raw?.buildTag ?? null,
    mode,
    allowRemote: Boolean(raw?.allowRemote),
    remoteHubUrl,
    workerToken: raw?.workerToken ?? '',
    connectWorkerInRemote: raw?.connectWorkerInRemote ?? true,
    daemonManaged: Boolean(raw?.daemonManaged),
    daemonRunning: Boolean(raw?.daemonRunning),
    daemonError: raw?.daemonError ?? null,
  };
}

function emitHubUrlChange(url: string): void {
  for (const fn of hubUrlListeners) {
    fn(url);
  }
}

function emitDesktopConfigChange(cfg: DesktopRuntimeConfig | null): void {
  for (const fn of desktopConfigListeners) {
    fn(cfg);
  }
}

export function getDesktopRuntimeConfig(): DesktopRuntimeConfig | null {
  return cachedDesktopConfig;
}

export async function fetchDesktopRuntimeConfig(): Promise<DesktopRuntimeConfig | null> {
  if (!isTauriRuntime()) return null;
  try {
    const raw = await getTauriInternals()?.invoke?.<Partial<DesktopRuntimeConfig>>(
      'get_runtime_config',
    );
    const cfg = normalizeDesktopConfig(raw);
    cachedDesktopConfig = cfg;
    emitDesktopConfigChange(cfg);
    return cfg;
  } catch {
    return cachedDesktopConfig;
  }
}

/**
 * Resolves the Hub base URL once on startup:
 *   - In Tauri v2 desktop runtime: `desktop-mode.json` via `get_runtime_config` IPC is the
 *     single source of truth (never overridden by stale browser `localStorage`), defaulting
 *     to `http://127.0.0.1:5173`.
 *   - In browser/PWA: `localStorage.getItem('dade-hub-url')` -> `VITE_HUB_URL` -> `''` (same-origin).
 */
export async function initApiBase(): Promise<string> {
  if (initialized) return resolvedApiBase;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    if (isTauriRuntime()) {
      const cfg = await fetchDesktopRuntimeConfig();
      resolvedApiBase = cfg?.hubUrl || DEFAULT_TAURI_HUB_URL;
      initialized = true;
      return resolvedApiBase;
    }

    const stored = readStoredHubUrl();
    if (stored) {
      resolvedApiBase = stored;
      initialized = true;
      return resolvedApiBase;
    }

    const fromEnv = normalizeBaseUrl(import.meta.env.VITE_HUB_URL);
    if (fromEnv) {
      resolvedApiBase = fromEnv;
      initialized = true;
      return resolvedApiBase;
    }

    resolvedApiBase = '';
    initialized = true;
    return resolvedApiBase;
  })();

  return initPromise;
}

export function getHubBaseUrl(): string {
  if (initialized) return resolvedApiBase;
  if (isTauriRuntime()) {
    return cachedDesktopConfig?.hubUrl || DEFAULT_TAURI_HUB_URL;
  }
  const stored = readStoredHubUrl();
  if (stored) return stored;
  const fromEnv = normalizeBaseUrl(import.meta.env.VITE_HUB_URL);
  if (fromEnv) return fromEnv;
  return '';
}

export function setHubBaseUrl(url: string): string {
  const normalized = normalizeBaseUrl(url);
  if (!isTauriRuntime()) {
    try {
      if (normalized) {
        window.localStorage.setItem(HUB_URL_STORAGE_KEY, normalized);
      } else {
        window.localStorage.removeItem(HUB_URL_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }

  if (normalized) {
    resolvedApiBase = normalized;
    initialized = true;
  } else {
    const fromEnv = normalizeBaseUrl(import.meta.env.VITE_HUB_URL);
    resolvedApiBase = fromEnv || (isTauriRuntime() ? DEFAULT_TAURI_HUB_URL : '');
    initialized = true;
  }

  emitHubUrlChange(resolvedApiBase);
  return resolvedApiBase;
}

/**
 * Updates Tauri desktop mode (`standalone` vs `remote` mesh), persists `~/.dynamic/desktop-mode.json`,
 * restarts the bundled sidecar accordingly, updates the active Hub URL, and notifies WS/store listeners.
 */
export async function setDesktopMode(
  patch: DesktopModePatch,
): Promise<DesktopRuntimeConfig | null> {
  if (!isTauriRuntime()) {
    if (patch.mode === 'remote') {
      setHubBaseUrl(patch.remoteHubUrl ?? '');
    } else if (patch.mode === 'standalone') {
      setHubBaseUrl('');
    }
    return null;
  }

  const invoke = getTauriInternals()?.invoke;
  if (!invoke) {
    throw new Error('桌面引擎接口不可用');
  }

  const raw = await invoke<Partial<DesktopRuntimeConfig>>('set_desktop_mode', { patch });
  const cfg = normalizeDesktopConfig(raw);
  cachedDesktopConfig = cfg;
  resolvedApiBase = cfg.hubUrl || DEFAULT_TAURI_HUB_URL;
  initialized = true;
  emitDesktopConfigChange(cfg);
  emitHubUrlChange(resolvedApiBase);
  return cfg;
}

/**
 * Restarts the managed Tauri sidecar daemon cleanly and refreshes runtime status.
 */
export async function restartDesktopDaemon(): Promise<DesktopRuntimeConfig | null> {
  if (!isTauriRuntime()) return null;
  const invoke = getTauriInternals()?.invoke;
  if (!invoke) {
    throw new Error('桌面引擎接口不可用');
  }

  const raw = await invoke<Partial<DesktopRuntimeConfig>>('restart_daemon');
  const cfg = normalizeDesktopConfig(raw);
  cachedDesktopConfig = cfg;
  resolvedApiBase = cfg.hubUrl || DEFAULT_TAURI_HUB_URL;
  initialized = true;
  emitDesktopConfigChange(cfg);
  emitHubUrlChange(resolvedApiBase);
  return cfg;
}

/**
 * Invokes Tauri v2 `apply_downloaded_update` to stop the managed sidecar,
 * launch the SHA-256 verified platform installer, and exit the old desktop app.
 */
export async function applyDownloadedUpdate(
  installerPath: string,
  silent = false,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  if (!isTauriRuntime()) {
    return {
      ok: false,
      error: '仅桌面客户端支持自动启动安装程序，请手动打开已下载的安装包。',
    };
  }
  const invoke = getTauriInternals()?.invoke;
  if (!invoke) {
    return { ok: false, error: '桌面更新接口不可用' };
  }
  try {
    const message = await invoke<string>('apply_downloaded_update', {
      installerPath,
      silent,
    });
    return { ok: true, message };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function subscribeHubUrlChange(listener: (url: string) => void): () => void {
  hubUrlListeners.add(listener);
  return () => {
    hubUrlListeners.delete(listener);
  };
}

export function subscribeDesktopConfigChange(
  listener: (cfg: DesktopRuntimeConfig | null) => void,
): () => void {
  desktopConfigListeners.add(listener);
  return () => {
    desktopConfigListeners.delete(listener);
  };
}

function getApiBase(): string {
  return getHubBaseUrl();
}

function getWsUrl(): string {
  const base = getHubBaseUrl();
  if (base) {
    return `${base.replace(/^http/, 'ws')}/ws`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

function isNetworkFailure(err: unknown): boolean {
  if (err instanceof TypeError) return true;
  if (err instanceof Error) {
    return /failed to fetch|networkerror|load failed|fetch failed|econnrefused|err_connection/i.test(
      err.message,
    );
  }
  return false;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${getApiBase()}${path}`;
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
  } catch (err) {
    if (isNetworkFailure(err)) {
      throw new Error(NETWORK_ERROR_MESSAGE);
    }
    throw err;
  }

  if (!res.ok) {
    let message = `请求失败（HTTP ${res.status}）`;
    try {
      const body = (await res.json()) as { error?: string; message?: string };
      if (body.error) message = body.error;
      else if (body.message) message = body.message;
    } catch {
      // ignore non-json error body
    }
    throw new Error(message);
  }

  return (await res.json()) as T;
}

function unwrapSnapshot(
  data: WorkspaceSnapshot | { snapshot: WorkspaceSnapshot },
): WorkspaceSnapshot {
  return 'snapshot' in data && data.snapshot ? data.snapshot : (data as WorkspaceSnapshot);
}

export const apiClient = {
  get<T = unknown>(path: string): Promise<T> {
    return requestJson<T>(path, { method: 'GET' });
  },

  post<T = unknown>(path: string, body?: unknown): Promise<T> {
    return requestJson<T>(path, {
      method: 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  },

  patch<T = unknown>(path: string, body?: unknown): Promise<T> {
    return requestJson<T>(path, {
      method: 'PATCH',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  },

  delete<T = unknown>(path: string): Promise<T> {
    return requestJson<T>(path, { method: 'DELETE' });
  },

  async checkHealth(): Promise<HealthResponse> {
    return requestJson<HealthResponse>('/api/health');
  },

  async fetchSnapshot(): Promise<WorkspaceSnapshot> {
    const data = await requestJson<WorkspaceSnapshot | { snapshot: WorkspaceSnapshot }>(
      '/api/snapshot',
    );
    return unwrapSnapshot(data);
  },

  async sendCommand<T = unknown>(
    type: string,
    payload: Record<string, unknown> = {},
  ): Promise<CommandResult<T>> {
    return requestJson<CommandResult<T>>('/api/commands', {
      method: 'POST',
      body: JSON.stringify({ type, payload }),
    });
  },

  async sendTrace(entries: unknown[]): Promise<void> {
    await requestJson('/api/trace', {
      method: 'POST',
      body: JSON.stringify({ entries }),
      keepalive: true,
    });
  },

  async exportTrace(): Promise<{ ok: boolean; path?: string; error?: string }> {
    return requestJson('/api/trace/export', { method: 'POST', body: '{}' });
  },

  async resetWorkspace(): Promise<WorkspaceSnapshot> {
    const data = await requestJson<WorkspaceSnapshot | { snapshot: WorkspaceSnapshot }>(
      '/api/workspace/reset',
      {
        method: 'POST',
        body: JSON.stringify({ mode: 'empty' }),
      },
    );
    return unwrapSnapshot(data);
  },
};

export interface RealtimeClientCallbacks {
  onStatus: (status: ConnectionStatus) => void;
  onSnapshot: (snapshot: WorkspaceSnapshot) => void;
  onMessage?: (envelope: WsEnvelope) => void;
}

/**
 * WebSocket real-time client for `/ws` with exponential backoff auto-reconnect.
 */
export class HubRealtimeClient {
  private ws: WebSocket | null = null;
  private closed = false;
  private attempt = 0;
  private timer: number | null = null;
  private readonly callbacks: RealtimeClientCallbacks;

  constructor(callbacks: RealtimeClientCallbacks) {
    this.callbacks = callbacks;
  }

  connect(): void {
    if (this.closed) return;
    this.clearTimer();
    this.callbacks.onStatus(this.attempt === 0 ? 'connecting' : 'reconnecting');

    let socket: WebSocket;
    try {
      socket = new WebSocket(getWsUrl());
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;

    socket.onopen = () => {
      if (this.closed) {
        socket.close();
        return;
      }
      this.attempt = 0;
      this.callbacks.onStatus('connected');
      this.send({ type: 'ws:subscribe' });
    };

    socket.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      try {
        const msg = JSON.parse(event.data) as WsEnvelope;
        if (msg.type === 'ws:snapshot' && 'snapshot' in msg && msg.snapshot) {
          this.callbacks.onSnapshot(msg.snapshot as WorkspaceSnapshot);
        } else {
          this.callbacks.onMessage?.(msg);
        }
      } catch {
        // ignore malformed frames
      }
    };

    socket.onclose = () => {
      if (this.closed) return;
      this.ws = null;
      this.scheduleReconnect();
    };

    socket.onerror = () => {
      // onclose fires immediately after onerror
    };
  }

  reconnectNow(): void {
    if (this.closed) return;
    this.attempt = 0;
    this.clearTimer();
    if (this.ws) {
      const prev = this.ws;
      this.ws = null;
      prev.onclose = null;
      prev.close();
    }
    this.connect();
  }

  send(envelope: WsClientMessage): boolean {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(envelope));
      return true;
    }
    return false;
  }

  disconnect(): void {
    this.closed = true;
    this.clearTimer();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.callbacks.onStatus('offline');
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    this.attempt += 1;
    this.callbacks.onStatus(this.attempt >= 4 ? 'offline' : 'reconnecting');
    const baseDelay = Math.min(15000, 500 * Math.pow(2, Math.min(this.attempt - 1, 5)));
    const jitter = Math.round(Math.random() * 250);
    this.timer = window.setTimeout(() => {
      this.connect();
    }, baseDelay + jitter);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
