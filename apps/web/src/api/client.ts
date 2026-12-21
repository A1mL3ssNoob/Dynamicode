import type {
  HealthResponse,
  WorkspaceSnapshot,
  WsClientMessage,
  WsServerMessage,
} from '@dynamic/protocol';
import type { CommandResult, ConnectionStatus } from '../types/view-context';

export type WsEnvelope = WsServerMessage | { type: string; [key: string]: unknown };

const HUB_URL_STORAGE_KEY = 'dade-hub-url';
const DEFAULT_TAURI_HUB_URL = 'http://127.0.0.1:5173';

interface TauriRuntimeConfig {
  hubUrl?: string;
  port?: number;
  homeDir?: string;
  channel?: string;
  version?: string;
}

interface TauriInternals {
  invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

let resolvedApiBase: string = '';
let initialized = false;
let initPromise: Promise<string> | null = null;
const hubUrlListeners = new Set<(url: string) => void>();

function normalizeBaseUrl(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/\/+$/, '');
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

/**
 * Resolves the Hub base URL once on startup:
 *   1. User override in `localStorage.getItem('dade-hub-url')`
 *   2. Build-time `import.meta.env.VITE_HUB_URL`
 *   3. In Tauri v2 desktop runtime: `get_runtime_config` IPC (fallback `http://127.0.0.1:5173`)
 *   4. In browser/PWA: `''` (same-origin `/api/*` & `/ws`)
 */
export async function initApiBase(): Promise<string> {
  if (initialized) return resolvedApiBase;
  if (initPromise) return initPromise;

  initPromise = (async () => {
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

    if (isTauriRuntime()) {
      try {
        const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals })
          .__TAURI_INTERNALS__;
        const cfg = await internals?.invoke?.<TauriRuntimeConfig>('get_runtime_config');
        const fromTauri = normalizeBaseUrl(cfg?.hubUrl);
        resolvedApiBase = fromTauri || DEFAULT_TAURI_HUB_URL;
      } catch {
        resolvedApiBase = DEFAULT_TAURI_HUB_URL;
      }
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
  const stored = readStoredHubUrl();
  if (stored) return stored;
  const fromEnv = normalizeBaseUrl(import.meta.env.VITE_HUB_URL);
  if (fromEnv) return fromEnv;
  if (isTauriRuntime()) return DEFAULT_TAURI_HUB_URL;
  return '';
}

export function setHubBaseUrl(url: string): string {
  const normalized = normalizeBaseUrl(url);
  try {
    if (normalized) {
      window.localStorage.setItem(HUB_URL_STORAGE_KEY, normalized);
    } else {
      window.localStorage.removeItem(HUB_URL_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }

  if (normalized) {
    resolvedApiBase = normalized;
    initialized = true;
  } else {
    const fromEnv = normalizeBaseUrl(import.meta.env.VITE_HUB_URL);
    resolvedApiBase = fromEnv || (isTauriRuntime() ? DEFAULT_TAURI_HUB_URL : '');
    initialized = true;
  }

  for (const fn of hubUrlListeners) {
    fn(resolvedApiBase);
  }
  return resolvedApiBase;
}

export function subscribeHubUrlChange(listener: (url: string) => void): () => void {
  hubUrlListeners.add(listener);
  return () => {
    hubUrlListeners.delete(listener);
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

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${getApiBase()}${path}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    let message = `HTTP ${res.status}`;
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

  async seedWorkspace(): Promise<WorkspaceSnapshot> {
    try {
      const data = await requestJson<WorkspaceSnapshot | { snapshot: WorkspaceSnapshot }>(
        '/api/workspace/seed',
        { method: 'POST' },
      );
      return unwrapSnapshot(data);
    } catch {
      const data = await requestJson<WorkspaceSnapshot | { snapshot: WorkspaceSnapshot }>(
        '/api/workspace/reset',
        {
          method: 'POST',
          body: JSON.stringify({ mode: 'prototype' }),
        },
      );
      return unwrapSnapshot(data);
    }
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
