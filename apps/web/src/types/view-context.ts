import type React from 'react';
import type {
  ModelDefinition,
  SessionViewMode,
  Vendor,
  WorkspaceSnapshot,
} from '@dynamic/protocol';

export type {
  ModelDefinition,
  SessionViewMode,
  Vendor,
  WorkspaceSnapshot,
};

export type ThemeMode = 'light' | 'dark' | 'system';
export type BoardViewMode = 'list' | 'board';
export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'offline';
export type RailSection = 'chat' | 'tasks' | 'sessions' | 'review' | 'proto' | 'settings';
export type DesktopMode = 'standalone' | 'remote';

export interface DesktopRuntimeConfig {
  hubUrl: string;
  port: number;
  homeDir: string;
  channel: string;
  version: string;
  mode: DesktopMode;
  allowRemote: boolean;
  remoteHubUrl: string;
  workerToken: string;
  connectWorkerInRemote: boolean;
  daemonManaged: boolean;
  daemonRunning: boolean;
  daemonError?: string | null;
}

export interface DesktopModePatch {
  mode?: DesktopMode;
  port?: number;
  allowRemote?: boolean;
  remoteHubUrl?: string;
  workerToken?: string;
  connectWorkerInRemote?: boolean;
}

export type StatusKind =
  | 'run'
  | 'wait'
  | 'done'
  | 'fail'
  | 'idle'
  | 'pause'
  | 'online'
  | 'sleep'
  | 'offline';

export type VendorDescriptor = Vendor;
export type ModelDescriptor = ModelDefinition;

export interface RankModelEntry {
  modelId: string;
  modelName: string;
  score: number;
  cost: number;
  layer: number; // 1 = Pareto frontier, >1 = dominated
  dominatedBy?: string;
}

export interface RankModelData {
  cap: RankModelEntry[];
  par: RankModelEntry[];
  best: RankModelEntry;
  pick: RankModelEntry;
}

export interface RouteState {
  /** Primary route segment: chat | task | bot | tasks | sessions | review | proto | settings | devices | integrations | usage */
  a: string;
  /** Secondary route segment (e.g. channelId, taskId, sessionId, prNumber, settingsCategory) */
  b?: string;
  /** Tertiary route segment (e.g. issueId, pageId, benchmarkDomain, routeType) */
  c?: string;
  /** Raw hash string (e.g. "#/chat/main") */
  hash: string;
}

export interface RightPanelState {
  chat: boolean;
  task: boolean;
  proto: boolean;
  design: boolean;
  usage: boolean;
  integrations: boolean;
  review: boolean;
  [key: string]: boolean;
}

export interface ProtoCanvasState {
  compare: boolean;
  dev: boolean;
  node: string | null;
  focus: 'need' | 'all';
  zoom: number;
  busy: string | null;
  confirmed: string[];
  coding: boolean;
}

export interface PopoverAnchor {
  x: number;
  y: number;
  top?: number;
  right?: number;
}

export interface PopoverMenuState {
  kind: string;
  anchor: PopoverAnchor;
  data?: Record<string, unknown>;
  /** Optional custom render function for component-driven popovers */
  render?: (close: () => void) => React.ReactNode;
}

export interface ModalState {
  type: string;
  data?: Record<string, unknown>;
}

export interface ToastAction {
  label: string;
  go?: string;
  onClick?: () => void;
}

export interface ToastState {
  id: string;
  text: string;
  action?: ToastAction;
  fresh?: boolean;
}

export interface StreamingChunkState {
  thinking: string;
  text: string;
  activeTool?: string;
}

export interface CommandResult<T = unknown> {
  ok: boolean;
  snapshot?: WorkspaceSnapshot;
  data?: T;
  toast?: string;
  error?: string;
}

export interface ViewRenderProps {
  route: RouteState;
  snapshot: WorkspaceSnapshot;
}

export interface ViewLayoutSlots {
  rail: RailSection;
  list?: React.ReactNode;
  main: React.ReactNode;
  right?: React.ReactNode;
}

export type ViewComponent = React.FC<ViewRenderProps>;

export interface RegisteredView {
  id: string;
  rail: RailSection;
  title: string;
  render: (props: ViewRenderProps) => ViewLayoutSlots;
}

export interface AppContextValue {
  // Server-synced state
  snapshot: WorkspaceSnapshot | null;
  loading: boolean;
  error: string | null;
  connectionStatus: ConnectionStatus;
  refreshSnapshot: () => Promise<void>;
  dispatchAction: <T = unknown>(
    type: string,
    payload?: Record<string, unknown>,
  ) => Promise<CommandResult<T>>;
  seedWorkspace: () => Promise<void>;
  resetWorkspace: () => Promise<void>;

  // Navigation & history stack
  route: RouteState;
  navigate: (hash: string) => void;
  goBack: (fallback?: string) => void;
  goForward: () => void;
  canBack: boolean;
  canForward: boolean;

  // Theme & appearance
  theme: ThemeMode;
  effectiveTheme: 'light' | 'dark';
  setTheme: (theme: ThemeMode) => void;

  // Right panel per view
  rightPanel: RightPanelState;
  toggleRightPanel: (view: string) => void;
  setRightPanel: (view: string, open: boolean) => void;

  // Menus, modals, toast
  menu: PopoverMenuState | null;
  openMenu: (
    kind: string,
    anchorElOrPoint: HTMLElement | PopoverAnchor,
    data?: Record<string, unknown>,
    render?: (close: () => void) => React.ReactNode,
  ) => void;
  closeMenu: () => void;

  modal: ModalState | null;
  openModal: (type: string, data?: Record<string, unknown>) => void;
  closeModal: () => void;

  toast: ToastState | null;
  showToast: (text: string, action?: ToastAction) => void;
  dismissToast: () => void;

  // Ephemeral UI state
  drafts: Record<string, string>;
  setDraft: (key: string, value: string) => void;
  openKeys: Record<string, boolean>;
  toggleOpenKey: (key: string, defaultOpen?: boolean) => void;
  setOpenKey: (key: string, open: boolean) => void;
  sessionViewOverrides: Record<string, SessionViewMode>;
  setSessionViewOverride: (sessionId: string, mode: SessionViewMode) => void;
  protoCanvasState: ProtoCanvasState;
  updateProtoCanvasState: (patch: Partial<ProtoCanvasState>) => void;
  boardView: BoardViewMode;
  setBoardView: (view: BoardViewMode) => void;

  // Mobile PWA drawer
  mobileListOpen: boolean;
  setMobileListOpen: (open: boolean) => void;

  // Live incremental CLI stream state per session (updated from ws:session.chunk)
  streamingChunks: Record<string, StreamingChunkState>;

  // Desktop runtime mode & daemon management (Tauri v2)
  desktopConfig: DesktopRuntimeConfig | null;
  refreshDesktopConfig: () => Promise<DesktopRuntimeConfig | null>;
  updateDesktopMode: (patch: DesktopModePatch) => Promise<DesktopRuntimeConfig | null>;
  restartDesktopDaemon: () => Promise<DesktopRuntimeConfig | null>;

  // Model/vendor helpers
  vendors: VendorDescriptor[];
  models: ModelDescriptor[];
  getModelName: (id: string) => string;
}
