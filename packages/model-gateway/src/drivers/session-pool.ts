export interface PoolableRuntime {
  isAlive(): boolean;
  dispose(): void;
}

interface PoolEntry<T extends PoolableRuntime> {
  runtime: T;
  timer?: NodeJS.Timeout;
}

/**
 * Generic idle-evicted warm process/session pool (aligned with T3 Code's ProviderSessionManager).
 * Keeps long-lived CLI harnesses warm across turns and tears them down automatically after `idleTtlMs`
 * or on explicit `evict()` / `disposeAll()`.
 */
export class WarmSessionPool<T extends PoolableRuntime> {
  private readonly entries = new Map<string, PoolEntry<T>>();
  private readonly idleTtlMs: number;

  constructor(idleTtlMs: number) {
    this.idleTtlMs = Math.max(1000, idleTtlMs);
  }

  get size(): number {
    return this.entries.size;
  }

  private scheduleEviction(key: string, entry: PoolEntry<T>): void {
    if (entry.timer) {
      clearTimeout(entry.timer);
    }
    entry.timer = setTimeout(() => {
      this.evict(key);
    }, this.idleTtlMs);
    entry.timer.unref();
  }

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (!entry.runtime.isAlive()) {
      this.evict(key);
      return undefined;
    }
    this.scheduleEviction(key, entry);
    return entry.runtime;
  }

  set(key: string, runtime: T): void {
    const prev = this.entries.get(key);
    if (prev && prev.runtime !== runtime) {
      if (prev.timer) clearTimeout(prev.timer);
      try {
        prev.runtime.dispose();
      } catch {
        // ignore cleanup error
      }
    }
    const entry: PoolEntry<T> = { runtime };
    this.entries.set(key, entry);
    this.scheduleEviction(key, entry);
  }

  touch(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    if (!entry.runtime.isAlive()) {
      this.evict(key);
      return;
    }
    this.scheduleEviction(key, entry);
  }

  evict(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    this.entries.delete(key);
    try {
      entry.runtime.dispose();
    } catch {
      // ignore cleanup error
    }
  }

  evictMatching(predicate: (key: string, runtime: T) => boolean): void {
    for (const [key, entry] of Array.from(this.entries.entries())) {
      if (predicate(key, entry.runtime)) {
        this.evict(key);
      }
    }
  }

  disposeAll(): void {
    for (const key of Array.from(this.entries.keys())) {
      this.evict(key);
    }
  }
}
