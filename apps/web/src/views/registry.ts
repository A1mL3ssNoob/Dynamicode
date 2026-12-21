import type React from 'react';
import type {
  AppContextValue,
  ModalState,
  PopoverMenuState,
  RailSection,
  RegisteredView,
  ViewRenderProps,
} from '../types/view-context';

export type CustomModalRenderer = (
  modal: ModalState,
  ctx: AppContextValue,
) => React.ReactNode;

export type CustomMenuRenderer = (
  menu: PopoverMenuState,
  ctx: AppContextValue,
) => React.ReactNode;

const viewRegistry = new Map<string, RegisteredView>();
const modalRegistry = new Map<string, CustomModalRenderer>();
const menuRegistry = new Map<string, CustomMenuRenderer>();

/**
 * Register a route view handler (e.g. 'chat', 'task', 'bot', 'tasks', 'sessions', 'review', 'proto', 'settings').
 */
export function registerView(routeKey: string, view: RegisteredView): void {
  viewRegistry.set(routeKey, view);
}

/**
 * Register multiple route view handlers at once.
 */
export function registerViews(views: Record<string, RegisteredView>): void {
  for (const [key, view] of Object.entries(views)) {
    viewRegistry.set(key, view);
  }
}

export function getRegisteredView(routeKey: string): RegisteredView | undefined {
  return viewRegistry.get(routeKey);
}

export function listRegisteredViews(): RegisteredView[] {
  return Array.from(viewRegistry.values());
}

/**
 * Register a custom modal renderer by modal type (e.g. 'newChannel', 'newIssue', 'routeGuide').
 */
export function registerModal(type: string, renderer: CustomModalRenderer): void {
  modalRegistry.set(type, renderer);
}

export function getRegisteredModal(type: string): CustomModalRenderer | undefined {
  return modalRegistry.get(type);
}

/**
 * Register a custom popover menu renderer by menu kind.
 */
export function registerMenu(kind: string, renderer: CustomMenuRenderer): void {
  menuRegistry.set(kind, renderer);
}

export function getRegisteredMenu(kind: string): CustomMenuRenderer | undefined {
  return menuRegistry.get(kind);
}

/**
 * Canonical rail mapping for all route segments.
 */
export const ROUTE_RAIL_MAP: Record<string, RailSection> = {
  chat: 'chat',
  task: 'chat',
  bot: 'chat',
  tasks: 'tasks',
  sessions: 'sessions',
  review: 'review',
  proto: 'proto',
  settings: 'settings',
  devices: 'settings',
  integrations: 'settings',
  usage: 'settings',
};

export const ROUTE_TITLES: Record<string, string> = {
  chat: '对话',
  task: '线程',
  bot: 'Bot 设置',
  tasks: '任务',
  sessions: '会话',
  review: '审查',
  proto: '原型',
  settings: '设置',
  devices: '设备',
  integrations: '集成',
  usage: '用量',
};

/**
 * Auto-discovers and loads any Wave 2 view entrypoints dropped into
 * `apps/web/src/views/<feature>/index.tsx` without requiring edits to shell files.
 *
 * Supported module shapes in `apps/web/src/views/<feature>/index.tsx`:
 *   1. Top-level side-effect calls to `registerView(...)` / `registerModal(...)` / `registerMenu(...)`
 *   2. Named export `export const views: Record<string, RegisteredView>`
 *   3. Default export `export default view: RegisteredView`
 */
interface ViewModuleExports {
  default?: RegisteredView;
  views?: Record<string, RegisteredView>;
}

let discovered = false;

export function loadFeatureViews(): void {
  if (discovered) return;
  discovered = true;
  const modules = import.meta.glob<ViewModuleExports>('./*/index.tsx', { eager: true });
  for (const mod of Object.values(modules)) {
    if (mod?.views && typeof mod.views === 'object') {
      registerViews(mod.views);
    }
    if (mod?.default && typeof mod.default === 'object' && 'id' in mod.default && 'render' in mod.default) {
      registerView(mod.default.id, mod.default);
    }
  }
}

export type { RegisteredView, ViewRenderProps };
