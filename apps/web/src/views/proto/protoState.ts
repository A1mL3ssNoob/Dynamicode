import { useSyncExternalStore } from 'react';
import type { DesignSystem, DesignTokens, Project, ProtoPage, WorkspaceSnapshot } from '@dynamic/protocol';

export const PROTO_NEEDS_LABEL: Record<string, string> = {
  review: '待你确认',
  new: '新页面待确认',
  issue: '不符合规范',
};

export function pageNeedsAttention(p: ProtoPage): boolean {
  return p.state === 'review' || p.state === 'new' || p.state === 'issue';
}

export const FALLBACK_TOKENS: DesignTokens = {
  primary: '#0066CC',
  text: '#1D1D1F',
  muted: '#6E6E73',
  bg: '#FFFFFF',
  field: '#F5F5F7',
  danger: '#D70015',
  radius: 10,
  font: 'SF Pro',
};

export function getDesignSystem(
  snapshot: WorkspaceSnapshot,
  dsId: string | null | undefined,
): DesignSystem | undefined {
  if (!dsId) return undefined;
  return snapshot.designSystems.find((d) => d.id === dsId);
}

export function getTokensForProject(
  snapshot: WorkspaceSnapshot,
  projectId: string | null | undefined,
): DesignTokens {
  const proj = snapshot.projects.find((p) => p.id === projectId);
  const ds = getDesignSystem(snapshot, proj?.ds);
  return ds?.tokens ?? snapshot.designSystems[0]?.tokens ?? FALLBACK_TOKENS;
}

export function getProjectPages(
  snapshot: WorkspaceSnapshot,
  projectId: string,
): ProtoPage[] {
  const proj = snapshot.projects.find((p) => p.id === projectId);
  const order = (proj?.features ?? []).map((f) => f.id);
  return snapshot.protoPages
    .filter((p) => p.project === projectId)
    .sort((a, b) => {
      const ia = order.indexOf(a.feature);
      const ib = order.indexOf(b.feature);
      return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
    });
}

export function getPendingQueue(
  snapshot: WorkspaceSnapshot,
  projectId: string,
): ProtoPage[] {
  return getProjectPages(snapshot, projectId).filter(pageNeedsAttention);
}

/* ------------------------------------------- Shared ephemeral proto store */
interface ProtoLocalStore {
  projectId: string | null;
  hotTarget: string | null;
}

let state: ProtoLocalStore = {
  projectId: null,
  hotTarget: null,
};

const listeners = new Set<() => void>();

function emit() {
  for (const fn of listeners) fn();
}

export function setSelectedProtoProject(projectId: string): void {
  if (state.projectId === projectId) return;
  state = { ...state, projectId };
  emit();
}

export function setHotTarget(target: string | null): void {
  if (state.hotTarget === target) return;
  state = { ...state, hotTarget: target };
  emit();
}

export function useProtoLocalStore(): ProtoLocalStore {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    () => state,
  );
}

export function resolveCurrentProject(
  snapshot: WorkspaceSnapshot,
  preferredId: string | null,
): Project | undefined {
  if (preferredId) {
    const found = snapshot.projects.find((p) => p.id === preferredId);
    if (found) return found;
  }
  return (
    snapshot.projects.find((p) => snapshot.protoPages.some((pg) => pg.project === p.id)) ??
    snapshot.projects[0]
  );
}
