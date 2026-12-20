import { EventEmitter } from 'node:events';
import type {
  CanonicalEvent,
  CanonicalEventType,
  CliStreamChunk,
  UiEmission,
  WorkspaceSnapshot,
} from '@dynamic/protocol';

export interface SessionChunkNotification {
  sessionId: string;
  chunk: CliStreamChunk;
}

export type Unsubscribe = () => void;

export interface KernelEventBusOptions {
  onError?: (err: unknown, topic: string) => void;
}

/**
 * Typed in-process Pub/Sub EventBus connecting the KernelHost to WebSocket hubs,
 * Orchestrator engines, and background runners (schedules, watchers).
 */
export class KernelEventBus {
  private readonly emitter = new EventEmitter();
  private readonly onError?: (err: unknown, topic: string) => void;

  constructor(options: KernelEventBusOptions = {}) {
    this.emitter.setMaxListeners(0);
    this.onError = options.onError;
  }

  private safeInvoke<T>(topic: string, listener: (payload: T) => void, payload: T): void {
    try {
      listener(payload);
    } catch (err) {
      if (this.onError) {
        this.onError(err, topic);
      }
    }
  }

  onEvent(listener: (event: CanonicalEvent) => void): Unsubscribe {
    const wrapped = (event: CanonicalEvent) => this.safeInvoke('event', listener, event);
    this.emitter.on('event', wrapped);
    return () => {
      this.emitter.off('event', wrapped);
    };
  }

  onEventType(
    type: CanonicalEventType,
    listener: (event: CanonicalEvent) => void,
  ): Unsubscribe {
    const topic = `event:${type}`;
    const wrapped = (event: CanonicalEvent) => this.safeInvoke(topic, listener, event);
    this.emitter.on(topic, wrapped);
    return () => {
      this.emitter.off(topic, wrapped);
    };
  }

  onUiEmission(listener: (emission: UiEmission) => void): Unsubscribe {
    const wrapped = (emission: UiEmission) => this.safeInvoke('ui', listener, emission);
    this.emitter.on('ui', wrapped);
    return () => {
      this.emitter.off('ui', wrapped);
    };
  }

  onSessionChunk(listener: (payload: SessionChunkNotification) => void): Unsubscribe {
    const wrapped = (payload: SessionChunkNotification) =>
      this.safeInvoke('chunk', listener, payload);
    this.emitter.on('chunk', wrapped);
    return () => {
      this.emitter.off('chunk', wrapped);
    };
  }

  onSnapshot(listener: (snapshot: WorkspaceSnapshot) => void): Unsubscribe {
    const wrapped = (snapshot: WorkspaceSnapshot) =>
      this.safeInvoke('snapshot', listener, snapshot);
    this.emitter.on('snapshot', wrapped);
    return () => {
      this.emitter.off('snapshot', wrapped);
    };
  }

  emitEvent(event: CanonicalEvent): void {
    this.emitter.emit('event', event);
    this.emitter.emit(`event:${event.type}`, event);
  }

  emitUi(emission: UiEmission): void {
    this.emitter.emit('ui', emission);
    if (emission.kind === 'session.chunk') {
      this.emitter.emit('chunk', {
        sessionId: emission.sessionId,
        chunk: emission.chunk,
      } satisfies SessionChunkNotification);
    }
  }

  emitSessionChunk(sessionId: string, chunk: CliStreamChunk): void {
    this.emitUi({
      kind: 'session.chunk',
      sessionId,
      chunk,
    });
  }

  emitSnapshot(snapshot: WorkspaceSnapshot): void {
    this.emitter.emit('snapshot', snapshot);
  }

  clear(): void {
    this.emitter.removeAllListeners();
  }
}
