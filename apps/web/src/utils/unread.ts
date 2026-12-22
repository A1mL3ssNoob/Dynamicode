import { useSyncExternalStore } from 'react';
import type { WorkspaceSnapshot } from '@dynamic/protocol';
import type { RouteState } from '../types/view-context';

/** The channel whose conversation is on screen. What is being read never shows as unread. */
export function getOpenChannelId(route: RouteState, snapshot: WorkspaceSnapshot): string | null {
  if (route.a !== 'chat') return null;
  const requested = snapshot.channels.find((c) => c.id === route.b);
  return (requested ?? snapshot.channels[0])?.id ?? null;
}

const subscribeVisibility = (onChange: () => void): (() => void) => {
  document.addEventListener('visibilitychange', onChange);
  return () => document.removeEventListener('visibilitychange', onChange);
};

/** False while the window is minimized: news arriving then has not been read yet. */
export function useWindowVisible(): boolean {
  return useSyncExternalStore(subscribeVisibility, () => document.visibilityState === 'visible');
}
