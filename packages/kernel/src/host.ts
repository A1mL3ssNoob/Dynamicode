import {
  createInitialWorkspaceState,
  type ApprovalLevel,
  type AskCard,
  type BotConfig,
  type CanonicalEvent,
  type Channel,
  type ContextStore,
  type EventActor,
  type HandoffPacket,
  type IntegrationInvocation,
  type IntegrationInvocationResult,
  type IntegrationItem,
  type IntegrationsGateway,
  type Issue,
  type KernelContext,
  type NewCanonicalEvent,
  type OrchestratorEngine,
  type Project,
  type Session,
  type Thread,
  type UiEmission,
  type WorkerJob,
  type WorkerJobResult,
  type WorkspaceSnapshot,
} from '@dynamic/protocol';
import {
  ensureKernelDirectories,
  resolveKernelConfig,
  type KernelConfig,
  type KernelConfigOverrides,
  type SeedMode,
} from './config.js';
import { KernelEventBus } from './event-bus.js';
import { EventStore } from './event-store.js';
import { applyEvent, pickPreferredModels, rebuildProjection } from './projection.js';

const INITIAL_SEED_MODE_META_KEY = 'initial_seed_mode';

export type JobDispatcher = (
  deviceId: string | 'auto',
  job: WorkerJob,
) => Promise<WorkerJobResult>;

export interface CommitEventOptions {
  /**
   * Whether to dispatch the committed event to the active `OrchestratorEngine`.
   * Defaults to `true` for external commits; internal orchestrator commits via
   * `contextStore.appendEvent()` default to `false` to prevent recursive loops.
   */
  dispatch?: boolean;
}

export interface RegisterOrchestratorOptions {
  /** Whether to immediately activate this orchestrator engine. */
  activate?: boolean;
}

export interface OrchestratorInfo {
  id: string;
  version: string;
  active: boolean;
}

export interface KernelContextStore extends ContextStore {
  getThread(threadId: string): Thread | undefined;
  listThreads(filter?: {
    channel?: string;
    project?: string;
    includeArchived?: boolean;
  }): Thread[];
  getSession(sessionId: string): Session | undefined;
  listSessions(filter?: {
    thread?: string;
    includeArchived?: boolean;
  }): Session[];
  getChannel(channelId: string): Channel | undefined;
  listChannels(filter?: {
    project?: string;
    includeArchived?: boolean;
  }): Channel[];
  getProject(projectId: string): Project | undefined;
  listProjects(): Project[];
  getBot(botId: string): BotConfig | undefined;
  getAsk(askId: string): AskCard | undefined;
  listIssues(filter?: { project?: string; status?: Issue['status'] }): Issue[];
}

export interface KernelHostOptions {
  config?: KernelConfigOverrides;
  env?: Record<string, string | undefined>;
  eventStore?: EventStore;
  eventBus?: KernelEventBus;
  integrations?: IntegrationsGateway;
  jobDispatcher?: JobDispatcher;
  onOrchestratorError?: (
    error: unknown,
    event: CanonicalEvent,
    engineId: string,
  ) => void;
}

function buildSeedState(): WorkspaceSnapshot {
  return createInitialWorkspaceState();
}

const DEFAULT_SYSTEM_ACTOR: EventActor = {
  kind: 'system',
  id: 'kernel',
  name: 'Dynamicode Kernel',
};

/**
 * Microkernel runtime host managing:
 * - Append-only SQLite `EventStore`
 * - Deterministic in-memory & snapshotted `WorkspaceSnapshot` projection
 * - Typed in-process `KernelEventBus`
 * - Hot-swappable `OrchestratorEngine` registry
 */
export class KernelHost {
  readonly config: KernelConfig;
  readonly eventStore: EventStore;
  readonly eventBus: KernelEventBus;

  private readonly ownsEventStore: boolean;
  private readonly orchestrators = new Map<string, OrchestratorEngine>();
  private activeOrchestratorId: string | null = null;
  private state: WorkspaceSnapshot;
  private integrationsGateway: IntegrationsGateway;
  private jobDispatcher: JobDispatcher;
  private readonly onOrchestratorError?: KernelHostOptions['onOrchestratorError'];
  private readonly contextStoreImpl: KernelContextStore;
  private readonly kernelContextImpl: KernelContext;

  constructor(options: KernelHostOptions = {}) {
    this.config = resolveKernelConfig(options.config, options.env);
    this.eventBus = options.eventBus ?? new KernelEventBus();
    this.onOrchestratorError = options.onOrchestratorError;

    if (options.eventStore) {
      this.eventStore = options.eventStore;
      this.ownsEventStore = false;
    } else {
      ensureKernelDirectories(this.config);
      this.eventStore = new EventStore({
        dbPath: this.config.dbPath,
        backupsDir: this.config.backupsDir,
      });
      this.ownsEventStore = true;
    }

    this.state = this.bootstrapState();

    this.integrationsGateway =
      options.integrations ?? this.createDefaultIntegrationsGateway();

    this.jobDispatcher =
      options.jobDispatcher ??
      (async (deviceId, job) => ({
        jobId: job.id,
        deviceId: deviceId === 'auto' ? 'unassigned' : deviceId,
        ok: false,
        error: 'No worker job dispatcher configured on KernelHost',
      }));

    this.contextStoreImpl = this.createContextStore();
    this.kernelContextImpl = this.createKernelContext();
  }

  private ensureInitialSeedMeta(): SeedMode {
    const stored = this.eventStore.getMeta(INITIAL_SEED_MODE_META_KEY);
    if (stored !== 'empty') {
      this.eventStore.setMeta(INITIAL_SEED_MODE_META_KEY, 'empty');
    }
    return 'empty';
  }

  /**
   * Snapshots written before `preferredModels` existed may already have had the user's model
   * choice overwritten by a fallback. The event log still has the original choice.
   */
  private recoverPreferredModels(
    untilSeq: number,
  ): NonNullable<WorkspaceSnapshot['settings']['preferredModels']> {
    const resets = this.eventStore.listByEntity('workspace', 'workspace');
    const resetSeq = resets.reduce(
      (max, ev) => (ev.type === 'workspace.reset' && ev.seq <= untilSeq ? Math.max(max, ev.seq) : max),
      0,
    );
    let preferred: NonNullable<WorkspaceSnapshot['settings']['preferredModels']> = {};
    for (const ev of this.eventStore.listByEntity('setting', 'settings')) {
      if (ev.type !== 'setting.updated' || ev.seq <= resetSeq || ev.seq > untilSeq) continue;
      const payload = ev.payload as Record<string, unknown>;
      const patch =
        payload.patch && typeof payload.patch === 'object'
          ? (payload.patch as Record<string, unknown>)
          : payload;
      preferred = { ...preferred, ...pickPreferredModels(patch) };
    }
    return preferred;
  }

  private bootstrapState(): WorkspaceSnapshot {
    this.ensureInitialSeedMeta();
    let cached = null;
    try {
      cached = this.eventStore.loadSnapshot();
    } catch (err) {
      console.warn(
        `[Dynamicode Kernel] Failed to parse cached snapshot; dropping corrupt cache and rebuilding from event log:`,
        err instanceof Error ? err.message : String(err),
      );
      this.eventStore.deleteSnapshot();
    }

    if (cached) {
      if (cached.state.settings.preferredModels === undefined) {
        const recovered = this.recoverPreferredModels(cached.seq);
        if (Object.keys(recovered).length > 0) cached.state.settings.preferredModels = recovered;
      }
      const trailing = this.eventStore.listSince(cached.seq);
      if (trailing.length === 0) {
        return cached.state;
      }
      const caughtUp = rebuildProjection(cached.state, trailing);
      this.eventStore.saveSnapshot(caughtUp.lastEventSeq, caughtUp);
      return caughtUp;
    }

    const base = buildSeedState();
    const allEvents = this.eventStore.listAll();
    const rebuilt = rebuildProjection(base, allEvents);
    this.eventStore.saveSnapshot(rebuilt.lastEventSeq, rebuilt);
    return rebuilt;
  }

  /**
   * Returns a cloned snapshot of the current projected workspace state.
   */
  getSnapshot(): WorkspaceSnapshot {
    return structuredClone(this.state);
  }

  /**
   * Drops the cached projection snapshot and deterministically rebuilds the
   * entire `WorkspaceSnapshot` from the initial clean state and append-only `events` ledger.
   */
  rebuildFromEventLog(): WorkspaceSnapshot {
    this.eventStore.deleteSnapshot();
    this.ensureInitialSeedMeta();
    const base = buildSeedState();
    const allEvents = this.eventStore.listAll();
    const rebuilt = rebuildProjection(base, allEvents);
    this.state = rebuilt;
    this.eventStore.saveSnapshot(rebuilt.lastEventSeq, rebuilt);
    const cloned = this.getSnapshot();
    this.eventBus.emitSnapshot(cloned);
    return cloned;
  }

  /**
   * Registers an `OrchestratorEngine`. Multiple engines can be registered
   * simultaneously and hot-swapped via `setActiveOrchestrator()`.
   */
  registerOrchestrator(
    engine: OrchestratorEngine,
    options: RegisterOrchestratorOptions = {},
  ): void {
    this.orchestrators.set(engine.id, engine);
    if (
      options.activate === true ||
      (this.activeOrchestratorId === null && options.activate !== false)
    ) {
      this.activeOrchestratorId = engine.id;
    }
  }

  unregisterOrchestrator(id: string): boolean {
    const removed = this.orchestrators.delete(id);
    if (removed && this.activeOrchestratorId === id) {
      const next = this.orchestrators.keys().next();
      this.activeOrchestratorId = next.done ? null : next.value;
    }
    return removed;
  }

  setActiveOrchestrator(id: string | null): void {
    if (id === null) {
      this.activeOrchestratorId = null;
      return;
    }
    if (!this.orchestrators.has(id)) {
      throw new Error(`Orchestrator "${id}" is not registered on KernelHost.`);
    }
    this.activeOrchestratorId = id;
  }

  getActiveOrchestrator(): OrchestratorEngine | null {
    if (!this.activeOrchestratorId) return null;
    return this.orchestrators.get(this.activeOrchestratorId) ?? null;
  }

  listOrchestrators(): OrchestratorInfo[] {
    return Array.from(this.orchestrators.values()).map((engine) => ({
      id: engine.id,
      version: engine.version,
      active: engine.id === this.activeOrchestratorId,
    }));
  }

  setJobDispatcher(dispatcher: JobDispatcher): void {
    this.jobDispatcher = dispatcher;
  }

  setIntegrationsGateway(gateway: IntegrationsGateway): void {
    this.integrationsGateway = gateway;
  }

  getContextStore(): KernelContextStore {
    return this.contextStoreImpl;
  }

  getKernelContext(): KernelContext {
    return this.kernelContextImpl;
  }

  /**
   * Commits a canonical event:
   * 1. Appends to SQLite `events` ledger
   * 2. Deterministically updates in-memory projection
   * 3. Saves rebuildable projection snapshot
   * 4. Broadcasts on `KernelEventBus`
   * 5. Optionally dispatches to the active `OrchestratorEngine`
   */
  async commitEvent(
    newEvent: NewCanonicalEvent,
    options: CommitEventOptions = {},
  ): Promise<CanonicalEvent> {
    const committed = this.eventStore.append(newEvent);
    this.state = applyEvent(this.state, committed);
    this.eventStore.saveSnapshot(committed.seq, this.state);
    this.eventBus.emitEvent(committed);

    const shouldDispatch = options.dispatch !== false;
    if (shouldDispatch) {
      const active = this.getActiveOrchestrator();
      if (active) {
        try {
          await active.onEvent(committed, this.kernelContextImpl);
        } catch (err) {
          if (this.onOrchestratorError) {
            this.onOrchestratorError(err, committed, active.id);
          } else {
            throw err;
          }
        }
      }
    }

    return committed;
  }

  /**
   * Resets the workspace state to a clean empty workspace (`mode: 'empty'`) via
   * a canonical `workspace.reset` event, preserving the append-only audit trail
   * and notifying UI subscribers to refresh.
   */
  async resetWorkspace(
    actorOrMode?: EventActor | SeedMode,
    maybeActor?: EventActor,
  ): Promise<CanonicalEvent> {
    const actor: EventActor =
      actorOrMode && typeof actorOrMode === 'object'
        ? actorOrMode
        : (maybeActor ?? DEFAULT_SYSTEM_ACTOR);
    const event = await this.commitEvent(
      {
        type: 'workspace.reset',
        actor,
        entityType: 'workspace',
        entityId: 'workspace',
        payload: { mode: 'empty' },
      },
      { dispatch: false },
    );
    const snapshot = this.getSnapshot();
    this.eventBus.emitSnapshot(snapshot);
    this.eventBus.emitUi({ kind: 'snapshot.refresh' });
    return event;
  }

  close(): void {
    this.eventBus.clear();
    if (this.ownsEventStore) {
      this.eventStore.close();
    }
  }

  private createDefaultIntegrationsGateway(): IntegrationsGateway {
    return {
      list: (): IntegrationItem[] => structuredClone(this.state.integrations),
      checkApprovalLevel: (action: string): ApprovalLevel => {
        const policy = this.state.settings.approval;
        if (action in policy) {
          return policy[action as keyof typeof policy];
        }
        return 'L2';
      },
      invokeTool: async (
        req: IntegrationInvocation,
      ): Promise<IntegrationInvocationResult> => ({
        ok: false,
        error: `Integration gateway has no executor bound for ${req.integrationId}.${req.action}`,
      }),
    };
  }

  private createContextStore(): KernelContextStore {
    return {
      getSnapshot: () => this.getSnapshot(),
      appendEvent: async (event: NewCanonicalEvent) =>
        this.commitEvent(event, { dispatch: false }),
      listEvents: async (sinceSeq = 0, limit?: number) =>
        this.eventStore.listSince(sinceSeq, limit),
      getHandoff: (taskId: string): HandoffPacket | undefined => {
        const packet = this.state.handoffs[taskId];
        return packet ? structuredClone(packet) : undefined;
      },
      saveHandoff: async (packet: HandoffPacket): Promise<void> => {
        await this.commitEvent(
          {
            type: 'handoff.created',
            actor: DEFAULT_SYSTEM_ACTOR,
            entityType: 'handoff',
            entityId: packet.taskId,
            payload: { packet },
          },
          { dispatch: false },
        );
      },
      getThread: (threadId: string) => {
        const found = this.state.threads.find((t) => t.id === threadId);
        return found ? structuredClone(found) : undefined;
      },
      listThreads: (filter = {}) =>
        structuredClone(
          this.state.threads.filter((t) => {
            if (!filter.includeArchived && t.archived) return false;
            if (filter.channel && t.channel !== filter.channel) return false;
            if (filter.project && t.project !== filter.project) return false;
            return true;
          }),
        ),
      getSession: (sessionId: string) => {
        const found = this.state.sessions.find((s) => s.id === sessionId);
        return found ? structuredClone(found) : undefined;
      },
      listSessions: (filter = {}) =>
        structuredClone(
          this.state.sessions.filter((s) => {
            if (!filter.includeArchived && s.archived) return false;
            if (filter.thread && s.thread !== filter.thread) return false;
            return true;
          }),
        ),
      getChannel: (channelId: string) => {
        const found = this.state.channels.find((c) => c.id === channelId);
        return found ? structuredClone(found) : undefined;
      },
      listChannels: (filter = {}) =>
        structuredClone(
          this.state.channels.filter((c) => {
            if (!filter.includeArchived && c.archived) return false;
            if (filter.project && c.project !== filter.project) return false;
            return true;
          }),
        ),
      getProject: (projectId: string) => {
        const found = this.state.projects.find((p) => p.id === projectId);
        return found ? structuredClone(found) : undefined;
      },
      listProjects: () => structuredClone(this.state.projects),
      getBot: (botId: string) => {
        const found = this.state.bots[botId];
        return found ? structuredClone(found) : undefined;
      },
      getAsk: (askId: string) => {
        const found = this.state.asks.find((a) => a.id === askId);
        return found ? structuredClone(found) : undefined;
      },
      listIssues: (filter = {}) =>
        structuredClone(
          this.state.issues.filter((i) => {
            if (filter.project && i.project !== filter.project) return false;
            if (filter.status && i.status !== filter.status) return false;
            return true;
          }),
        ),
    };
  }

  private createKernelContext(): KernelContext {
    const self = this;
    return {
      emitUI: async (emission: UiEmission) => {
        self.eventBus.emitUi(emission);
      },
      dispatchJob: async (deviceId: string | 'auto', job: WorkerJob) =>
        self.jobDispatcher(deviceId, job),
      contextStore: this.contextStoreImpl,
      get integrations(): IntegrationsGateway {
        return self.integrationsGateway;
      },
    };
  }
}
