import { registerView, registerViews, type RegisteredView } from './registry';

interface ViewModuleExports {
  default?: RegisteredView;
  views?: Record<string, RegisteredView>;
}

/**
 * Auto-discovers and loads every feature view entrypoint under
 * `apps/web/src/views/<feature>/index.tsx`.
 *
 * Kept in its own module (separate from `registry.ts`) so Vite/Rollup's hoisted
 * eager glob imports NEVER create a circular ESM TDZ with `registry.ts`.
 */
const modules = import.meta.glob<ViewModuleExports>('./*/index.tsx', { eager: true });

let discovered = false;

export function loadFeatureViews(): void {
  if (discovered) return;
  discovered = true;
  for (const mod of Object.values(modules)) {
    if (mod?.views && typeof mod.views === 'object') {
      registerViews(mod.views);
    }
    if (
      mod?.default &&
      typeof mod.default === 'object' &&
      'id' in mod.default &&
      'render' in mod.default
    ) {
      registerView(mod.default.id, mod.default);
    }
  }
}
