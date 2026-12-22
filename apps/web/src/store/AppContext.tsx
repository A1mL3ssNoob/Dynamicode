import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  createEmptySeedState,
  type CliStreamChunk,
  type DiskVolume,
  type ReasoningEffort,
} from '@dynamic/protocol';
import {
  apiClient,
  fetchDesktopRuntimeConfig,
  getDesktopRuntimeConfig,
  HubRealtimeClient,
  initApiBase,
  isTauriRuntime,
  restartDesktopDaemon as invokeRestartDesktopDaemon,
  setDesktopMode as invokeSetDesktopMode,
  subscribeDesktopConfigChange,
  subscribeHubUrlChange,
  type WsEnvelope,
} from '../api/client';
import { trace } from '../utils/trace';
import type {
  AppContextValue,
  BoardViewMode,
  ClientTurnPhase,
  ClientTurnState,
  CommandResult,
  ConnectionStatus,
  DesktopModePatch,
  DesktopRuntimeConfig,
  LiveToolStep,
  ModalState,
  ModelDescriptor,
  OptimisticTurnInput,
  PopoverAnchor,
  PopoverMenuState,
  ProtoCanvasState,
  RightPanelState,
  RouteState,
  SessionViewMode,
  StreamingChunkState,
  ThemeMode,
  ToastAction,
  ToastState,
  VendorDescriptor,
  WorkspaceSnapshot,
  WsSocketState,
} from '../types/view-context';

export type {
  ClientTurnPhase,
  ClientTurnState,
  LiveToolStep,
  OptimisticTurnInput,
  StreamingChunkState,
  WsSocketState,
};

/** First-paint cache only: the engine's settings own the theme. */
const THEME_STORAGE_KEY = 'dade-theme';
/** Set once a theme chosen before the engine stored it has been handed over. */
const THEME_SYNCED_KEY = 'dade-theme-synced';

export function parseHashRoute(hash: string): RouteState {
  const clean = (hash || '#/chat').replace(/^#\/?/, '');
  const parts = clean.split('/').filter((s) => s.length > 0).map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });
  return {
    a: parts[0] || 'chat',
    b: parts[1],
    c: parts[2],
    hash: hash || '#/chat',
  };
}

const asTheme = (value: string | null): ThemeMode | null =>
  value === 'light' || value === 'dark' || value === 'system' ? value : null;

const readUrlTheme = (): ThemeMode | null =>
  asTheme(new URLSearchParams(window.location.search).get('theme'));

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage restriction
  }
}

function readInitialTheme(): ThemeMode {
  return readUrlTheme() ?? asTheme(readStorage(THEME_STORAGE_KEY)) ?? 'light';
}

function getSystemDark(): boolean {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Server-synced snapshot & connection
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('connecting');
  const [desktopConfig, setDesktopConfig] = useState<DesktopRuntimeConfig | null>(() =>
    getDesktopRuntimeConfig(),
  );
  const [streamingChunks, setStreamingChunks] = useState<Record<string, StreamingChunkState>>({});
  const [turnStates, setTurnStates] = useState<Record<string, ClientTurnState>>({});
  const completedTurnTimersRef = useRef<Map<string, number>>(new Map());

  useEffect(() => trace('connection', { state: connectionStatus }), [connectionStatus]);

  const wsState: WsSocketState =
    connectionStatus === 'connected'
      ? 'open'
      : connectionStatus === 'offline'
        ? 'closed'
        : connectionStatus;

  const clearCompletedTimer = useCallback((key: string) => {
    const t = completedTurnTimersRef.current.get(key);
    if (t !== undefined) {
      window.clearTimeout(t);
      completedTurnTimersRef.current.delete(key);
    }
  }, []);

  const startOptimisticTurn = useCallback(
    (key: string, info: OptimisticTurnInput) => {
      const now = Date.now();
      const chKey = info.channelId ? `channel:${info.channelId}` : null;
      clearCompletedTimer(key);
      clearCompletedTimer(info.sessionId);
      if (chKey) clearCompletedTimer(chKey);

      const entry: ClientTurnState = {
        sessionId: info.sessionId,
        channelId: info.channelId,
        phase: 'sending',
        model: info.model,
        effort: info.effort,
        startedAt: now,
        updatedAt: now,
        optimisticPrompt: info.prompt,
      };
      setTurnStates((prev) => {
        const next: Record<string, ClientTurnState> = { ...prev, [key]: entry };
        if (info.sessionId) next[info.sessionId] = entry;
        if (chKey) next[chKey] = entry;
        return next;
      });
    },
    [clearCompletedTimer],
  );

  const failOptimisticTurn = useCallback(
    (key: string, errorMsg: string) => {
      const now = Date.now();
      clearCompletedTimer(key);
      setTurnStates((prev) => {
        const existing = prev[key];
        const entry: ClientTurnState = existing
          ? { ...existing, phase: 'failed', error: errorMsg, updatedAt: now }
          : {
              sessionId: key,
              phase: 'failed',
              error: errorMsg,
              startedAt: now,
              updatedAt: now,
            };
        const next: Record<string, ClientTurnState> = { ...prev, [key]: entry };
        if (entry.sessionId) next[entry.sessionId] = entry;
        if (entry.channelId) next[`channel:${entry.channelId}`] = entry;
        return next;
      });
    },
    [clearCompletedTimer],
  );

  const clearTurnState = useCallback(
    (key: string) => {
      clearCompletedTimer(key);
      setTurnStates((prev) => {
        const target = prev[key];
        if (!target) return prev;
        const next = { ...prev };
        delete next[key];
        if (target.sessionId && next[target.sessionId]?.startedAt === target.startedAt) {
          clearCompletedTimer(target.sessionId);
          delete next[target.sessionId];
        }
        const chKey = target.channelId ? `channel:${target.channelId}` : null;
        if (chKey && next[chKey]?.startedAt === target.startedAt) {
          clearCompletedTimer(chKey);
          delete next[chKey];
        }
        return next;
      });
    },
    [clearCompletedTimer],
  );

  useEffect(() => {
    const timers = completedTurnTimersRef.current;
    return () => {
      for (const id of timers.values()) {
        window.clearTimeout(id);
      }
      timers.clear();
    };
  }, []);

  // Routing & in-app history stack (matches Prototype NAV stack + Alt+Left/Right + mouse side buttons)
  const [route, setRoute] = useState<RouteState>(() => parseHashRoute(window.location.hash || '#/chat'));
  const navStackRef = useRef<string[]>([window.location.hash || '#/chat']);
  const navIndexRef = useRef<number>(0);
  const navMovingRef = useRef<boolean>(false);
  const [navFlags, setNavFlags] = useState({ canBack: false, canForward: false });

  const syncNavFlags = useCallback(() => {
    setNavFlags({
      canBack: navIndexRef.current > 0,
      canForward: navIndexRef.current < navStackRef.current.length - 1,
    });
  }, []);

  // Theme & appearance
  const [theme, setThemeState] = useState<ThemeMode>(readInitialTheme);
  const [systemDark, setSystemDark] = useState<boolean>(getSystemDark);
  const effectiveTheme: 'light' | 'dark' =
    theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;

  // Ephemeral UI state
  const [rightPanel, setRightPanelState] = useState<RightPanelState>(() => {
    const qs = new URLSearchParams(window.location.search);
    return {
      chat: qs.get('panel') !== '0',
      task: true,
      proto: true,
      design: true,
      usage: false,
      integrations: true,
      review: true,
    };
  });
  const [menu, setMenu] = useState<PopoverMenuState | null>(null);
  const [modal, setModal] = useState<ModalState | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [openKeys, setOpenKeys] = useState<Record<string, boolean>>({});
  const [sessionViewOverrides, setSessionViewOverrides] = useState<Record<string, SessionViewMode>>({});
  const [protoCanvasState, setProtoCanvasState] = useState<ProtoCanvasState>(() => {
    const qs = new URLSearchParams(window.location.search);
    return {
      compare: true,
      dev: qs.has('protoDev'),
      node: null,
      focus: qs.get('focus') === 'all' ? 'all' : 'need',
      zoom: 1,
      busy: null,
      confirmed: [],
      coding: false,
    };
  });
  const [boardView, setBoardView] = useState<BoardViewMode>(() =>
    new URLSearchParams(window.location.search).has('board') ? 'board' : 'list',
  );
  const [mobileListOpen, setMobileListOpen] = useState<boolean>(false);

  // Toast helpers
  const showToast = useCallback((text: string, action?: ToastAction) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToast({ id, text, action, fresh: true });
    trace('toast', { text });
    toastTimerRef.current = window.setTimeout(() => {
      setToast((cur) => (cur?.id === id ? null : cur));
    }, 3400);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast(null);
  }, []);

  // Theme application
  useEffect(() => {
    document.documentElement.dataset.theme = effectiveTheme;
  }, [effectiveTheme]);

  useEffect(() => {
    const fontSetting = snapshot?.settings?.font;
    document.body.classList.toggle('serif-msgs', fontSetting === 'serif');
  }, [snapshot?.settings?.font]);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Navigation & history
  const navigate = useCallback((hash: string) => {
    const target = hash.startsWith('#') ? hash : `#/${hash.replace(/^\/+/, '')}`;
    setMenu(null);
    setMobileListOpen(false);
    if (window.location.hash === target) {
      setRoute(parseHashRoute(target));
    } else {
      window.location.hash = target;
    }
  }, []);

  const stepNav = useCallback(
    (delta: -1 | 1, fallback?: string) => {
      const nextIdx = navIndexRef.current + delta;
      if (nextIdx < 0 || nextIdx >= navStackRef.current.length) {
        if (fallback) navigate(fallback);
        return;
      }
      navIndexRef.current = nextIdx;
      navMovingRef.current = true;
      setMenu(null);
      setModal(null);
      const target = navStackRef.current[nextIdx];
      syncNavFlags();
      if (window.location.hash === target) {
        navMovingRef.current = false;
        setRoute(parseHashRoute(target));
      } else {
        window.location.hash = target;
      }
    },
    [navigate, syncNavFlags],
  );

  const goBack = useCallback((fallback?: string) => stepNav(-1, fallback), [stepNav]);
  const goForward = useCallback(() => stepNav(1), [stepNav]);

  useEffect(() => {
    const onHashChange = () => {
      const hash = window.location.hash || '#/chat';
      setMenu(null);
      setRoute(parseHashRoute(hash));
      if (navMovingRef.current) {
        navMovingRef.current = false;
        syncNavFlags();
        return;
      }
      const stack = navStackRef.current;
      const idx = navIndexRef.current;
      if (stack[idx] === hash) return;
      if (idx > 0 && stack[idx - 1] === hash) {
        navIndexRef.current = idx - 1;
      } else {
        navStackRef.current = [...stack.slice(0, idx + 1), hash];
        navIndexRef.current = navStackRef.current.length - 1;
      }
      syncNavFlags();
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [syncNavFlags]);

  // Data fetching & WebSocket sync (with smooth sidecar warmup retries on boot)
  const offlineFallbackNotifiedRef = useRef<boolean>(false);

  const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

  const fetchSnapshotWithWarmup = useCallback(
    async (maxAttempts: number, delayMs: number, shouldStop?: () => boolean): Promise<boolean> => {
      await initApiBase();
      let lastError = '无法连接到 Dynamicode 引擎';

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (shouldStop?.()) return false;
        try {
          const data = await apiClient.fetchSnapshot();
          if (shouldStop?.()) return false;
          setSnapshot(data);
          setError(null);
          offlineFallbackNotifiedRef.current = false;
          setLoading(false);
          return true;
        } catch (err) {
          lastError = err instanceof Error ? err.message : '无法连接到 Dynamicode 引擎';
          if (attempt < maxAttempts) {
            await sleep(delayMs);
          }
        }
      }

      if (shouldStop?.()) return false;
      setError(lastError);
      setConnectionStatus('offline');
      // Fall back immediately to a clean empty workspace when Hub isn't reachable
      // so the desktop/web app is immediately interactive instead of an error screen.
      setSnapshot((prev) => prev ?? createEmptySeedState());
      setLoading(false);
      if (!offlineFallbackNotifiedRef.current) {
        offlineFallbackNotifiedRef.current = true;
        const cfg = getDesktopRuntimeConfig();
        if (isTauriRuntime()) {
          showToast(
            cfg?.mode === 'remote'
              ? '暂未连接到远程主节点，可点左下角状态点检查地址或切回本机运行'
              : '正在等待本地引擎就绪，可点左下角状态点查看或重启引擎',
          );
        } else {
          showToast('未检测到本地 Hub，已进入本地空白工作区（运行 pnpm start 自动同步）');
        }
      }
      return false;
    },
    [showToast],
  );

  const refreshSnapshot = useCallback(async () => {
    await fetchSnapshotWithWarmup(1, 0);
  }, [fetchSnapshotWithWarmup]);

  const refreshDesktopConfig = useCallback(async () => {
    const cfg = await fetchDesktopRuntimeConfig();
    if (cfg) setDesktopConfig(cfg);
    return cfg;
  }, []);

  const updateDesktopMode = useCallback(
    async (patch: DesktopModePatch) => {
      try {
        const cfg = await invokeSetDesktopMode(patch);
        if (cfg) setDesktopConfig(cfg);
        return cfg;
      } catch (err) {
        showToast(err instanceof Error ? err.message : '切换运行模式失败');
        return null;
      }
    },
    [showToast],
  );

  const restartDesktopDaemon = useCallback(async () => {
    try {
      const cfg = await invokeRestartDesktopDaemon();
      if (cfg) setDesktopConfig(cfg);
      showToast('本地引擎已重启');
      return cfg;
    } catch (err) {
      showToast(err instanceof Error ? err.message : '重启本地引擎失败');
      return null;
    }
  }, [showToast]);

  useEffect(() => {
    let cancelled = false;
    let rt: HubRealtimeClient | null = null;
    const unsubDesktop = subscribeDesktopConfigChange((cfg) => {
      if (!cancelled) setDesktopConfig(cfg);
    });
    let unsubHubUrl: (() => void) | null = null;

    void initApiBase().then(async () => {
      if (cancelled) return;
      setDesktopConfig(getDesktopRuntimeConfig());

      // Retry smoothly during sidecar warmup (up to 8 attempts x 250ms in Tauri; 3 x 200ms in web)
      const attempts = isTauriRuntime() ? 8 : 3;
      const delay = isTauriRuntime() ? 250 : 200;
      await fetchSnapshotWithWarmup(attempts, delay, () => cancelled);
      if (cancelled) return;

      rt = new HubRealtimeClient({
        onStatus: setConnectionStatus,
        onSnapshot: (snap) => {
          setSnapshot(snap);
          setLoading(false);
          setError(null);
          offlineFallbackNotifiedRef.current = false;
        },
        onMessage: (env: WsEnvelope) => {
          if (env.type === 'ws:device.telemetry') {
            const raw = env as {
              deviceId?: string;
              cpu?: number;
              mem?: [number, number];
              disk?: [number, number];
              diskVolumes?: DiskVolume[];
              latency?: number;
            };
            if (!raw.deviceId) return;
            const targetId = raw.deviceId;
            setSnapshot((prev) => {
              if (!prev) return prev;
              const idx = prev.devices.findIndex((d) => d.id === targetId);
              if (idx < 0) return prev;
              const nextDevices = prev.devices.slice();
              const existing = nextDevices[idx];
              nextDevices[idx] = {
                ...existing,
                cpu: typeof raw.cpu === 'number' ? raw.cpu : existing.cpu,
                mem: raw.mem ?? existing.mem,
                disk: raw.disk ?? existing.disk,
                diskVolumes: raw.diskVolumes ?? existing.diskVolumes,
                latency:
                  typeof raw.latency === 'number'
                    ? `${Math.round(raw.latency)} ms`
                    : existing.latency,
              };
              return { ...prev, devices: nextDevices };
            });
            return;
          }

          if (env.type === 'ws:turn.status') {
            const raw = env as {
              sessionId?: string;
              channelId?: string;
              phase?: ClientTurnPhase;
              detail?: string;
              model?: string;
              effort?: ReasoningEffort;
              toolName?: string;
              startedAt?: string | number;
              updatedAt?: string | number;
              error?: string;
            };
            if (!raw.sessionId || !raw.phase) return;
            const sid = raw.sessionId;
            const chKey = raw.channelId ? `channel:${raw.channelId}` : null;
            const parsedStart =
              typeof raw.startedAt === 'number'
                ? raw.startedAt
                : Date.parse(raw.startedAt ?? '') || Date.now();
            const parsedUpdate =
              typeof raw.updatedAt === 'number'
                ? raw.updatedAt
                : Date.parse(raw.updatedAt ?? '') || Date.now();

            clearCompletedTimer(sid);
            if (chKey) clearCompletedTimer(chKey);

            setTurnStates((prev) => {
              const existing = prev[sid] ?? (chKey ? prev[chKey] : undefined);
              const keepStart =
                existing &&
                existing.startedAt < parsedStart &&
                parsedStart - existing.startedAt < 15_000
                  ? existing.startedAt
                  : parsedStart;

              const entry: ClientTurnState = {
                sessionId: sid,
                channelId: raw.channelId ?? existing?.channelId,
                phase: raw.phase!,
                detail: raw.detail,
                model: raw.model ?? existing?.model,
                effort: raw.effort ?? existing?.effort,
                toolName: raw.toolName,
                startedAt: keepStart,
                updatedAt: parsedUpdate,
                error: raw.error,
                optimisticPrompt: existing?.optimisticPrompt,
              };
              const next: Record<string, ClientTurnState> = { ...prev, [sid]: entry };
              const resolvedChKey = entry.channelId ? `channel:${entry.channelId}` : null;
              if (resolvedChKey) next[resolvedChKey] = entry;
              return next;
            });

            if (raw.phase === 'completed') {
              const timerId = window.setTimeout(() => {
                completedTurnTimersRef.current.delete(sid);
                setTurnStates((prev) => {
                  const cur = prev[sid];
                  if (!cur || cur.phase !== 'completed') return prev;
                  const next = { ...prev };
                  delete next[sid];
                  const resolvedChKey = cur.channelId ? `channel:${cur.channelId}` : null;
                  if (resolvedChKey && next[resolvedChKey]?.phase === 'completed') {
                    delete next[resolvedChKey];
                  }
                  return next;
                });
              }, 1200);
              completedTurnTimersRef.current.set(sid, timerId);
            }
            return;
          }

          if (env.type === 'ws:session.chunk') {
            const sessionId =
              'sessionId' in env && typeof env.sessionId === 'string' ? env.sessionId : null;
            const chunk =
              'chunk' in env && env.chunk && typeof env.chunk === 'object'
                ? (env.chunk as CliStreamChunk)
                : null;
            if (!sessionId || !chunk) return;

            // Keep live turn updatedAt/phase fresh while chunks stream in
            setTurnStates((prev) => {
              const existing = prev[sessionId];
              if (!existing) return prev;
              if (chunk.kind === 'done' || chunk.kind === 'error') return prev;
              const now = Date.now();
              const nextPhase: ClientTurnPhase =
                chunk.kind === 'thinking'
                  ? 'thinking'
                  : chunk.kind === 'text'
                    ? 'streaming'
                    : chunk.kind === 'tool_start'
                      ? 'tool_calling'
                      : chunk.kind === 'tool_end'
                        ? 'thinking'
                        : existing.phase;
              const toolName =
                chunk.kind === 'tool_start'
                  ? `${chunk.verb} ${chunk.arg}`.trim()
                  : chunk.kind === 'tool_end'
                    ? undefined
                    : existing.toolName;
              const updated: ClientTurnState = {
                ...existing,
                phase: nextPhase,
                toolName,
                updatedAt: now,
              };
              const next: Record<string, ClientTurnState> = { ...prev, [sessionId]: updated };
              if (updated.channelId) next[`channel:${updated.channelId}`] = updated;
              return next;
            });

            setStreamingChunks((prev) => {
              if (chunk.kind === 'done' || chunk.kind === 'error') {
                if (!(sessionId in prev)) return prev;
                const next = { ...prev };
                delete next[sessionId];
                return next;
              }

              const cur: StreamingChunkState = prev[sessionId] ?? {
                thinking: '',
                text: '',
                tools: [],
              };
              if (chunk.kind === 'thinking') {
                const nextThinking =
                  cur.thinking.length > 0 && chunk.text.startsWith(cur.thinking)
                    ? chunk.text
                    : cur.thinking + chunk.text;
                return {
                  ...prev,
                  [sessionId]: { ...cur, thinking: nextThinking },
                };
              }
              if (chunk.kind === 'text') {
                return {
                  ...prev,
                  [sessionId]: {
                    ...cur,
                    text: chunk.delta === false ? chunk.text : cur.text + chunk.text,
                  },
                };
              }
              if (chunk.kind === 'tool_start') {
                const label = [chunk.verb, chunk.arg].filter(Boolean).join(' ');
                const idx = cur.tools.findIndex((t) => t.callId === chunk.callId);
                const step: LiveToolStep = {
                  callId: chunk.callId,
                  verb: chunk.verb,
                  arg: chunk.arg,
                  running: true,
                };
                const nextTools =
                  idx >= 0
                    ? cur.tools.map((t, i) => (i === idx ? { ...t, ...step } : t))
                    : [...cur.tools, step];
                return {
                  ...prev,
                  [sessionId]: { ...cur, activeTool: label || undefined, tools: nextTools },
                };
              }
              if (chunk.kind === 'tool_output') {
                const idx = cur.tools.findIndex((t) => t.callId === chunk.callId);
                if (idx < 0) return prev;
                const nextTools = cur.tools.map((t, i) =>
                  i === idx ? { ...t, out: (t.out ?? '') + chunk.out } : t,
                );
                return {
                  ...prev,
                  [sessionId]: { ...cur, tools: nextTools },
                };
              }
              if (chunk.kind === 'tool_end') {
                const nextTools = cur.tools.map((t) =>
                  t.callId === chunk.callId
                    ? { ...t, running: false, ok: chunk.ok, out: chunk.out ?? t.out }
                    : t,
                );
                const lastRunning = [...nextTools].reverse().find((t) => t.running);
                const nextActiveTool = lastRunning
                  ? [lastRunning.verb, lastRunning.arg].filter(Boolean).join(' ')
                  : undefined;
                return {
                  ...prev,
                  [sessionId]: { ...cur, activeTool: nextActiveTool, tools: nextTools },
                };
              }
              return prev;
            });
            return;
          }

          if (env.type === 'ws:event') {
            const eventObj =
              'event' in env && env.event && typeof env.event === 'object'
                ? (env.event as {
                    type?: string;
                    entityId?: string;
                    payload?: Record<string, unknown>;
                  })
                : null;
            if (
              eventObj &&
              (eventObj.type === 'transcript.entry.appended' ||
                eventObj.type === 'session.updated')
            ) {
              const sid =
                typeof eventObj.payload?.sessionId === 'string'
                  ? eventObj.payload.sessionId
                  : eventObj.entityId;
              if (sid) {
                setStreamingChunks((prev) => {
                  if (!(sid in prev)) return prev;
                  const next = { ...prev };
                  delete next[sid];
                  return next;
                });
              }
            }
            if ('snapshot' in env && env.snapshot) {
              setSnapshot(env.snapshot as WorkspaceSnapshot);
            } else {
              void refreshSnapshot();
            }
          } else if (env.type === 'ws:error' && 'message' in env && typeof env.message === 'string') {
            showToast(env.message);
          }
        },
      });
      rt.connect();

      unsubHubUrl = subscribeHubUrlChange(() => {
        offlineFallbackNotifiedRef.current = false;
        rt?.reconnectNow();
        void fetchSnapshotWithWarmup(isTauriRuntime() ? 8 : 2, 250, () => cancelled);
      });
    });

    return () => {
      cancelled = true;
      unsubDesktop();
      unsubHubUrl?.();
      rt?.disconnect();
    };
  }, [clearCompletedTimer, fetchSnapshotWithWarmup, refreshSnapshot, showToast]);

  // Actions via Hub REST API
  const dispatchAction = useCallback(
    async <T = unknown>(
      type: string,
      payload: Record<string, unknown> = {},
    ): Promise<CommandResult<T>> => {
      try {
        const res = await apiClient.sendCommand<T>(type, payload);
        if (res.snapshot) {
          setSnapshot(res.snapshot);
        } else if (res.ok) {
          // Ensure consistency if server returns ok without inline snapshot
          void refreshSnapshot();
        }
        if (res.toast) {
          showToast(res.toast);
        }
        if (!res.ok && res.error) {
          showToast(res.error);
        }
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : '操作失败';
        showToast(msg);
        return { ok: false, error: msg };
      }
    },
    [refreshSnapshot, showToast],
  );

  const setTheme = useCallback(
    (next: ThemeMode) => {
      setThemeState(next);
      writeStorage(THEME_STORAGE_KEY, next);
      setMenu(null);
      void dispatchAction('settings.update', { theme: next });
    },
    [dispatchAction],
  );

  // Follow the engine's theme. `error` is set while the snapshot is only the offline placeholder.
  const engineTheme = loading || error ? undefined : snapshot?.settings.theme;
  useEffect(() => {
    if (!engineTheme || readUrlTheme()) return;
    const local = asTheme(readStorage(THEME_STORAGE_KEY));
    if (!readStorage(THEME_SYNCED_KEY)) {
      if (local && local !== engineTheme) {
        void dispatchAction('settings.update', { theme: local }).then((res) => {
          if (res.ok) writeStorage(THEME_SYNCED_KEY, '1');
        });
        return;
      }
      writeStorage(THEME_SYNCED_KEY, '1');
    }
    setThemeState(engineTheme);
    writeStorage(THEME_STORAGE_KEY, engineTheme);
  }, [engineTheme, dispatchAction]);

  const resetWorkspace = useCallback(async () => {
    try {
      const snap = await apiClient.resetWorkspace();
      setSnapshot(snap);
      showToast('已清空工作区数据');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '清空工作区失败');
    }
  }, [showToast]);

  // Menus & Modals
  const openMenu = useCallback(
    (
      kind: string,
      anchorElOrPoint: HTMLElement | PopoverAnchor,
      data?: Record<string, unknown>,
      render?: (close: () => void) => React.ReactNode,
    ) => {
      let anchor: PopoverAnchor;
      if (anchorElOrPoint instanceof HTMLElement) {
        const r = anchorElOrPoint.getBoundingClientRect();
        anchor = { x: r.left, y: r.bottom + 6, top: r.top, right: r.right };
      } else {
        anchor = anchorElOrPoint;
      }
      setMenu({ kind, anchor, data, render });
    },
    [],
  );

  const closeMenu = useCallback(() => setMenu(null), []);

  const openModal = useCallback((type: string, data?: Record<string, unknown>) => {
    setMenu(null);
    setModal({ type, data });
  }, []);

  const closeModal = useCallback(() => setModal(null), []);

  // Right panels & ephemeral helpers
  const toggleRightPanel = useCallback((view: string) => {
    setRightPanelState((prev) => ({ ...prev, [view]: !prev[view] }));
  }, []);

  const setRightPanel = useCallback((view: string, open: boolean) => {
    setRightPanelState((prev) => ({ ...prev, [view]: open }));
  }, []);

  const setDraft = useCallback((key: string, value: string) => {
    setDrafts((prev) => (prev[key] === value ? prev : { ...prev, [key]: value }));
  }, []);

  const toggleOpenKey = useCallback((key: string, defaultOpen = false) => {
    setOpenKeys((prev) => {
      const cur = prev[key] ?? defaultOpen;
      return { ...prev, [key]: !cur };
    });
  }, []);

  const setOpenKey = useCallback((key: string, open: boolean) => {
    setOpenKeys((prev) => ({ ...prev, [key]: open }));
  }, []);

  const setSessionViewOverride = useCallback((sessionId: string, mode: SessionViewMode) => {
    setSessionViewOverrides((prev) => ({ ...prev, [sessionId]: mode }));
  }, []);

  const updateProtoCanvasState = useCallback((patch: Partial<ProtoCanvasState>) => {
    setProtoCanvasState((prev) => ({ ...prev, ...patch }));
  }, []);

  // Global keyboard shortcuts & mouse side buttons
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openModal('palette');
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === '/') {
        e.preventDefault();
        openModal('keys');
        return;
      }
      if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        stepNav(e.key === 'ArrowLeft' ? -1 : 1);
        return;
      }
      if (e.key === 'Escape') {
        if (menu) {
          e.preventDefault();
          setMenu(null);
        } else if (modal) {
          e.preventDefault();
          setModal(null);
        } else if (mobileListOpen) {
          setMobileListOpen(false);
        }
        return;
      }
      // Single-key shortcut 'C' on tasks page (only when not typing)
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !modal) {
        if (target?.matches?.('input, textarea, [contenteditable="true"]')) return;
        if (e.key.toLowerCase() === 'c' && route.a === 'tasks') {
          e.preventDefault();
          openModal('newIssue');
        }
      }
    };

    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault();
        stepNav(e.button === 3 ? -1 : 1);
      }
    };

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mouseup', onMouseUp);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mouseup', onMouseUp);
    };
  }, [menu, modal, mobileListOpen, openModal, route.a, stepNav]);

  // Only real authenticated CLI vendors & models from snapshot — never fictional defaults
  const vendors = snapshot?.vendors ?? [];
  const models = snapshot?.models ?? [];

  const getModelName = useCallback(
    (id: string) => {
      // Old records can name a model by an id the catalog no longer uses
      const bare = id.split('/').pop() ?? id;
      return (
        models.find((m) => m.id === id) ?? models.find((m) => m.id.split('/').pop() === bare)
      )?.name ?? bare;
    },
    [models],
  );

  const value = useMemo<AppContextValue>(
    () => ({
      snapshot,
      loading,
      error,
      connectionStatus,
      wsState,
      refreshSnapshot,
      dispatchAction,
      resetWorkspace,
      route,
      navigate,
      goBack,
      goForward,
      canBack: navFlags.canBack,
      canForward: navFlags.canForward,
      theme,
      effectiveTheme,
      setTheme,
      rightPanel,
      toggleRightPanel,
      setRightPanel,
      menu,
      openMenu,
      closeMenu,
      modal,
      openModal,
      closeModal,
      toast,
      showToast,
      dismissToast,
      drafts,
      setDraft,
      openKeys,
      toggleOpenKey,
      setOpenKey,
      sessionViewOverrides,
      setSessionViewOverride,
      protoCanvasState,
      updateProtoCanvasState,
      boardView,
      setBoardView,
      mobileListOpen,
      setMobileListOpen,
      streamingChunks,
      turnStates,
      startOptimisticTurn,
      failOptimisticTurn,
      clearTurnState,
      desktopConfig,
      refreshDesktopConfig,
      updateDesktopMode,
      restartDesktopDaemon,
      vendors,
      models,
      getModelName,
    }),
    [
      snapshot,
      loading,
      error,
      connectionStatus,
      wsState,
      refreshSnapshot,
      dispatchAction,
      resetWorkspace,
      route,
      navigate,
      goBack,
      goForward,
      navFlags.canBack,
      navFlags.canForward,
      theme,
      effectiveTheme,
      setTheme,
      rightPanel,
      toggleRightPanel,
      setRightPanel,
      menu,
      openMenu,
      closeMenu,
      modal,
      openModal,
      closeModal,
      toast,
      showToast,
      dismissToast,
      drafts,
      setDraft,
      openKeys,
      toggleOpenKey,
      setOpenKey,
      sessionViewOverrides,
      setSessionViewOverride,
      protoCanvasState,
      updateProtoCanvasState,
      boardView,
      mobileListOpen,
      streamingChunks,
      turnStates,
      startOptimisticTurn,
      failOptimisticTurn,
      clearTurnState,
      desktopConfig,
      refreshDesktopConfig,
      updateDesktopMode,
      restartDesktopDaemon,
      vendors,
      models,
      getModelName,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};

/* ----------------------------------------------------- convenience hooks */
export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside <AppProvider>');
  return ctx;
}

export function useSnapshot(): WorkspaceSnapshot | null {
  return useApp().snapshot;
}

export function useRoute(): RouteState {
  return useApp().route;
}

export function useNavigation() {
  const { route, navigate, goBack, goForward, canBack, canForward } = useApp();
  return { route, navigate, goBack, goForward, canBack, canForward };
}

export function useToast() {
  const { toast, showToast, dismissToast } = useApp();
  return { toast, showToast, dismissToast };
}

export function useModal() {
  const { modal, openModal, closeModal } = useApp();
  return { modal, openModal, closeModal };
}

export function useMenu() {
  const { menu, openMenu, closeMenu } = useApp();
  return { menu, openMenu, closeMenu };
}
