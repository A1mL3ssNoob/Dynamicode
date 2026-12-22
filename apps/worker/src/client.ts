import path from 'node:path';
import { z } from 'zod';
import {
  CliTurnAttachmentSchema,
  HandoffPacketSchema,
  ReasoningEffortSchema,
  SandboxModeSchema,
  WorkerJobKindSchema,
  WorkerJobResultSchema,
  WsClientMessageSchema,
  type CliProviderKind,
  type CliStreamChunk,
  type DeviceNode,
  type WorkerJob,
  type WorkerJobResult,
  type WsClientMessage,
} from '@dynamic/protocol';
import {
  discoverNodeCapabilities,
  sampleDiskVolumes,
  sampleSystemMetrics,
  type CapabilitiesDiscoveryOptions,
  type DiscoveredCapabilities,
} from './capabilities.js';
import {
  WorkerCliRunner,
  type WorkerCliRunnerOptions,
} from './primitives/cli-runner.js';
import {
  execRun,
  TerminalSessionManager,
} from './primitives/exec.js';
import {
  fsGlob,
  fsPatch,
  fsRead,
  type FsPatchInput,
  type FsReadRange,
} from './primitives/fs.js';
import {
  gitCommit,
  gitDiff,
  gitStatus,
  gitWorktreeCreate,
  gitWorktreeRemove,
} from './primitives/git.js';
import { listWorkspaceChanges, prepareWorkspace, removeWorkspace } from './primitives/workspace.js';

export type WorkerConnectionState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'stopped';

export interface WorkerWebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'close', listener: (event: { code?: number; reason?: string }) => void): void;
  addEventListener(type: 'error', listener: (event: unknown) => void): void;
}

export type WorkerTransportFactory = (url: string) => WorkerWebSocketLike;

export interface WorkerLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export const ExtendedWorkerJobKindSchema = z.union([
  WorkerJobKindSchema,
  z.enum([
    'fs.glob',
    'git.commit',
    'git.worktreeRemove',
    'terminal.open',
    'terminal.input',
    'terminal.resize',
    'terminal.close',
    'job.abort',
  ]),
]);
export type ExtendedWorkerJobKind = z.infer<typeof ExtendedWorkerJobKindSchema>;

export const IncomingWorkerJobSchema = z.object({
  id: z.string().min(1),
  kind: ExtendedWorkerJobKindSchema,
  sessionId: z.string().optional(),
  threadId: z.string().optional(),
  repoPath: z.string().optional(),
  sandbox: SandboxModeSchema.default('workspace-write'),
  payload: z.record(z.string(), z.unknown()).default({}),
  timeoutMs: z.number().int().positive().optional(),
});
export type IncomingWorkerJob = z.infer<typeof IncomingWorkerJobSchema>;

export interface WorkerEnvConfig {
  hubUrl: string;
  token?: string;
  workerId?: string;
  workerName?: string;
  repos?: string[];
  defaultCwd: string;
}

export interface WorkerDaemonOptions {
  hubUrl?: string;
  token?: string;
  workerId?: string;
  workerName?: string;
  repos?: string[];
  defaultCwd?: string;
  reconnectInitialDelayMs?: number;
  reconnectMaxDelayMs?: number;
  heartbeatIntervalMs?: number;
  transportFactory?: WorkerTransportFactory;
  cliRunner?: WorkerCliRunner;
  cliRunnerOptions?: WorkerCliRunnerOptions;
  capabilitiesOptions?: CapabilitiesDiscoveryOptions;
  /** Pre-warm authenticated persistent providers (e.g. antigravity ACP) on start(). Defaults to true unless skipCliAccounts is set. */
  prewarmProviders?: boolean;
  logger?: WorkerLogger;
  onStateChange?: (state: WorkerConnectionState) => void;
  env?: NodeJS.ProcessEnv;
  /** Dynamicode's data folder, where tasks get their own copy of the code */
  home?: string;
}

export interface ExecuteJobHooks {
  onChunk?: (chunk: CliStreamChunk) => void;
  signal?: AbortSignal;
}

const WS_OPEN_READY_STATE = 1;

const NOOP_LOGGER: WorkerLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

/**
 * Resolve Worker daemon connection and isolation settings from environment variables
 * (`DYNAMIC_HUB_URL`, `DYNAMIC_PORT`, `DYNAMIC_WORKER_TOKEN`, `DYNAMIC_WORKER_ID`,
 * `DYNAMIC_WORKER_NAME`, `DYNAMIC_WORKER_REPOS`, `DYNAMIC_WORKER_CWD`).
 */
export function resolveWorkerConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): WorkerEnvConfig {
  const rawPort = env.DYNAMIC_PORT ? Number.parseInt(env.DYNAMIC_PORT, 10) : 5173;
  const port = Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 5173;
  const hubUrl = env.DYNAMIC_HUB_URL?.trim() || `ws://127.0.0.1:${port}/ws/worker`;

  const repos = env.DYNAMIC_WORKER_REPOS
    ? env.DYNAMIC_WORKER_REPOS.split(/[,;]+/)
        .map((r) => r.trim())
        .filter(Boolean)
    : undefined;

  return {
    hubUrl,
    token: env.DYNAMIC_WORKER_TOKEN?.trim() || undefined,
    workerId: env.DYNAMIC_WORKER_ID?.trim() || undefined,
    workerName: env.DYNAMIC_WORKER_NAME?.trim() || undefined,
    repos,
    defaultCwd: env.DYNAMIC_WORKER_CWD?.trim() || process.cwd(),
  };
}

function defaultWebSocketFactory(url: string): WorkerWebSocketLike {
  const WsCtor = globalThis.WebSocket;
  if (typeof WsCtor !== 'function') {
    throw new Error('Global WebSocket is unavailable in this Node.js runtime (Node.js 22+ required)');
  }
  return new WsCtor(url) as unknown as WorkerWebSocketLike;
}

function readString(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

function readOptionalNumber(obj: Record<string, unknown>, key: string): number | undefined {
  const val = obj[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function readOptionalBoolean(obj: Record<string, unknown>, key: string): boolean | undefined {
  const val = obj[key];
  return typeof val === 'boolean' ? val : undefined;
}

function readStringArray(obj: Record<string, unknown>, key: string): string[] | undefined {
  const val = obj[key];
  if (!Array.isArray(val)) return undefined;
  return val.filter((item): item is string => typeof item === 'string');
}

function readStringRecord(
  obj: Record<string, unknown>,
  key: string,
): Record<string, string> | undefined {
  const val = obj[key];
  if (!val || typeof val !== 'object' || Array.isArray(val)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

/**
 * Cross-platform Dynamicode Execution Worker Daemon.
 *
 * - Connects to Hub WebSocket (`/ws/worker`) using Node.js 24 built-in `WebSocket` (or a pluggable transport).
 * - Automatically reconnects with exponential backoff (`1s` -> `30s`) and sends periodic host heartbeats.
 * - Registers host capabilities, native CLIs, tools, repos, and optional Tailscale IP on connect.
 * - Executes incoming `ws:worker.job` RPCs (`fs.*`, `git.*`, `exec.run`, `cli.turn`, `terminal.*`/`pty.*`, `job.abort`)
 *   and streams chunks (`ws:worker.chunk` / `ws:terminal.data`) and results (`ws:worker.result`).
 * - Can also be embedded in-process via `executeJob(...)`.
 */
export class WorkerDaemon {
  readonly hubUrl: string;
  private readonly token?: string;
  private readonly defaultCwd: string;
  private readonly home?: string;
  private readonly reconnectInitialDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly transportFactory: WorkerTransportFactory;
  private readonly cliRunner: WorkerCliRunner;
  private readonly terminalManager: TerminalSessionManager;
  private readonly capabilitiesOptions: CapabilitiesDiscoveryOptions;
  private readonly prewarmProviders: boolean;
  private readonly logger: WorkerLogger;
  private readonly onStateChange?: (state: WorkerConnectionState) => void;

  private state: WorkerConnectionState = 'idle';
  private socket: WorkerWebSocketLike | null = null;
  private device: DeviceNode | null = null;
  private discovered: DiscoveredCapabilities | null = null;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lastPongAt = 0;
  private startPromise: Promise<DiscoveredCapabilities> | null = null;
  private stopped = false;
  private readonly activeJobs = new Map<string, AbortController>();

  constructor(options: WorkerDaemonOptions = {}) {
    const envCfg = resolveWorkerConfigFromEnv(options.env);
    this.hubUrl = options.hubUrl ?? envCfg.hubUrl;
    this.token = options.token ?? envCfg.token;
    this.defaultCwd = path.resolve(options.defaultCwd ?? envCfg.defaultCwd);
    this.home = options.home ?? (options.env ?? process.env).DYNAMIC_HOME;
    this.reconnectInitialDelayMs = Math.max(50, options.reconnectInitialDelayMs ?? 1000);
    this.reconnectMaxDelayMs = Math.max(
      this.reconnectInitialDelayMs,
      options.reconnectMaxDelayMs ?? 30_000,
    );
    this.heartbeatIntervalMs = Math.max(50, options.heartbeatIntervalMs ?? 15_000);
    this.transportFactory = options.transportFactory ?? defaultWebSocketFactory;
    this.cliRunner = options.cliRunner ?? new WorkerCliRunner(options.cliRunnerOptions);
    this.logger = options.logger ?? NOOP_LOGGER;
    this.onStateChange = options.onStateChange;

    this.capabilitiesOptions = {
      ...options.capabilitiesOptions,
      workerId: options.workerId ?? options.capabilitiesOptions?.workerId ?? envCfg.workerId,
      workerName: options.workerName ?? options.capabilitiesOptions?.workerName ?? envCfg.workerName,
      repos: options.repos ?? options.capabilitiesOptions?.repos ?? envCfg.repos,
      defaultCwd: this.defaultCwd,
      env: options.env ?? options.capabilitiesOptions?.env,
    };
    this.prewarmProviders =
      options.prewarmProviders ?? options.capabilitiesOptions?.skipCliAccounts !== true;

    this.terminalManager = new TerminalSessionManager({
      onData: (ptyId, data) => {
        const deviceId = this.getDeviceId();
        this.sendMessage({
          type: 'ws:terminal.data',
          ptyId,
          deviceId,
          data,
        });
      },
      onExit: (ptyId, exitCode) => {
        const deviceId = this.getDeviceId();
        this.sendMessage({
          type: 'ws:terminal.data',
          ptyId,
          deviceId,
          data: `\r\n[process exited with code ${exitCode}]\r\n`,
        });
        this.sendMessage({
          type: 'ws:terminal.exit',
          ptyId,
          deviceId,
          exitCode,
        });
      },
    });
  }

  getState(): WorkerConnectionState {
    return this.state;
  }

  getDevice(): DeviceNode | null {
    return this.device;
  }

  getDiscoveredCapabilities(): DiscoveredCapabilities | null {
    return this.discovered;
  }

  getDeviceId(): string {
    return this.device?.id ?? this.capabilitiesOptions.workerId ?? 'worker-local';
  }

  private setState(next: WorkerConnectionState): void {
    if (this.state === next) return;
    this.state = next;
    this.onStateChange?.(next);
  }

  /**
   * Discover (or re-discover) host capabilities and update the cached `DeviceNode`.
   */
  async refreshCapabilities(): Promise<DiscoveredCapabilities> {
    const discovered = await discoverNodeCapabilities(this.capabilitiesOptions);
    this.discovered = discovered;
    this.device = discovered.device;
    return discovered;
  }

  /**
   * Start the Worker daemon: probe local capabilities and connect to Hub WebSocket.
   * Guarded against duplicate `start()` calls when already connecting/connected/reconnecting.
   */
  async start(): Promise<DiscoveredCapabilities> {
    if (
      !this.stopped &&
      (this.state === 'connecting' || this.state === 'connected' || this.state === 'reconnecting')
    ) {
      if (this.discovered) return this.discovered;
      if (this.startPromise) return this.startPromise;
    }
    if (this.startPromise) {
      return this.startPromise;
    }

    this.stopped = false;
    this.reconnectAttempt = 0;

    const pending = (async () => {
      const discovered = await this.refreshCapabilities();
      if (!this.stopped) {
        if (
          this.prewarmProviders &&
          discovered.device.cliAccounts?.some(
            (acc) => acc.provider === 'antigravity' && acc.authenticated,
          )
        ) {
          void this.cliRunner.prewarmProvider('antigravity').catch(() => {});
        }
        this.connect();
      }
      return discovered;
    })();
    this.startPromise = pending;

    try {
      return await pending;
    } finally {
      if (this.startPromise === pending) {
        this.startPromise = null;
      }
    }
  }

  private abortAllActiveJobs(): void {
    for (const [jobId, controller] of this.activeJobs) {
      controller.abort();
      this.activeJobs.delete(jobId);
    }
    this.cliRunner.abortAll();
  }

  /**
   * Gracefully stop the Worker daemon, aborting active jobs, disposing pooled CLI
   * processes, and closing terminals & socket.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    this.startPromise = null;
    this.setState('stopped');

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.clearHeartbeat();

    this.abortAllActiveJobs();
    this.cliRunner.dispose();
    this.terminalManager.closeAll();

    if (this.socket) {
      const sock = this.socket;
      this.socket = null;
      try {
        sock.close(1000, 'worker shutdown');
      } catch {
        // Ignore close errors
      }
    }
  }

  /**
   * Compute exponential backoff delay (`1s -> 2s -> 4s -> ... -> 30s` max).
   */
  computeReconnectDelayMs(attempt: number): number {
    const factor = Math.pow(2, Math.max(0, attempt));
    return Math.min(this.reconnectMaxDelayMs, this.reconnectInitialDelayMs * factor);
  }

  private connect(): void {
    if (this.stopped) return;
    this.setState(this.reconnectAttempt === 0 ? 'connecting' : 'reconnecting');

    let ws: WorkerWebSocketLike;
    try {
      ws = this.transportFactory(this.hubUrl);
    } catch (err) {
      this.logger.error(
        `[worker] Failed to create WebSocket connection to ${this.hubUrl}: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.scheduleReconnect();
      return;
    }

    this.socket = ws;

    ws.addEventListener('open', () => {
      if (this.stopped || this.socket !== ws) return;
      this.reconnectAttempt = 0;
      this.lastPongAt = Date.now();
      this.setState('connected');
      this.logger.info(`[worker] Connected to Hub at ${this.hubUrl} as ${this.getDeviceId()}`);
      this.sendRegister();
      this.startHeartbeat();
    });

    ws.addEventListener('message', (event) => {
      if (this.stopped || this.socket !== ws) return;
      void this.handleRawMessage(event.data);
    });

    ws.addEventListener('error', (event) => {
      if (this.stopped || this.socket !== ws) return;
      this.logger.warn(`[worker] WebSocket error: ${String(event)}`);
    });

    ws.addEventListener('close', (event) => {
      const isCurrentSocket = this.socket === ws;
      if (isCurrentSocket) {
        this.socket = null;
        this.clearHeartbeat();
        // Abort any orphaned in-flight jobs so detached CLI/exec processes do not leak after disconnect
        this.abortAllActiveJobs();
      }
      if (this.stopped || !isCurrentSocket) return;
      this.logger.warn(
        `[worker] Disconnected from Hub (code=${event?.code ?? 'unknown'}). Scheduling reconnect...`,
      );
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delayMs = this.computeReconnectDelayMs(this.reconnectAttempt);
    this.reconnectAttempt += 1;
    this.setState('reconnecting');

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) {
        this.connect();
      }
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private startHeartbeat(): void {
    this.clearHeartbeat();
    this.lastPongAt = Date.now();
    this.heartbeatTimer = setInterval(() => {
      if (this.stopped || !this.socket) return;

      const staleThresholdMs = this.heartbeatIntervalMs * 2.5;
      if (this.lastPongAt > 0 && Date.now() - this.lastPongAt > staleThresholdMs) {
        this.logger.warn(
          `[worker] Hub liveness timeout (no pong/activity for >${Math.round(staleThresholdMs)}ms). Forcing reconnect...`,
        );
        const staleSocket = this.socket;
        this.socket = null;
        this.clearHeartbeat();
        this.abortAllActiveJobs();
        try {
          staleSocket.close(4000, 'pong timeout');
        } catch {
          // Ignore close errors on stale socket
        }
        this.scheduleReconnect();
        return;
      }

      this.sendHeartbeat();
      this.sendMessage({
        type: 'ws:ping',
        ts: new Date().toISOString(),
      });
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref?.();
  }

  sendHeartbeat(): boolean {
    if (!this.device) return false;
    const metrics = sampleSystemMetrics(this.defaultCwd);
    this.device = {
      ...this.device,
      cpu: metrics.cpu,
      mem: metrics.mem,
      disk: metrics.disk,
      diskVolumes: metrics.diskVolumes ?? this.device.diskVolumes,
      uptime: metrics.uptime,
    };

    // Refresh multi-disk volumes asynchronously in background for subsequent heartbeats
    void sampleDiskVolumes(this.defaultCwd, { env: this.capabilitiesOptions.env })
      .then((agg) => {
        if (this.device) {
          this.device = {
            ...this.device,
            disk: agg.diskGb,
            diskVolumes: agg.diskVolumes,
          };
        }
      })
      .catch(() => {});

    return this.sendMessage({
      type: 'ws:worker.heartbeat',
      deviceId: this.device.id,
      cpu: metrics.cpu,
      mem: metrics.mem,
      disk: metrics.disk,
      ...(this.device.diskVolumes ? { diskVolumes: this.device.diskVolumes } : {}),
      latency: this.device.latency,
    });
  }

  private sendRegister(): boolean {
    if (!this.device) return false;
    return this.sendMessage({
      type: 'ws:worker.register',
      device: this.device,
      ...(this.token ? { token: this.token } : {}),
    });
  }

  private sendMessage(message: WsClientMessage): boolean {
    if (!this.socket || this.socket.readyState !== WS_OPEN_READY_STATE) {
      return false;
    }
    try {
      const validated = WsClientMessageSchema.parse(message);
      this.socket.send(JSON.stringify(validated));
      return true;
    } catch (err) {
      this.logger.warn(
        `[worker] Failed to send WebSocket message (${message.type}): ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  private async handleRawMessage(rawData: unknown): Promise<void> {
    this.lastPongAt = Date.now();

    let text: string;
    if (typeof rawData === 'string') {
      text = rawData;
    } else if (rawData instanceof ArrayBuffer) {
      text = Buffer.from(rawData).toString('utf8');
    } else if (Buffer.isBuffer(rawData)) {
      text = rawData.toString('utf8');
    } else if (ArrayBuffer.isView(rawData)) {
      text = Buffer.from(rawData.buffer, rawData.byteOffset, rawData.byteLength).toString('utf8');
    } else {
      text = String(rawData ?? '');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.logger.warn('[worker] Ignoring malformed JSON frame from Hub');
      return;
    }

    if (!parsed || typeof parsed !== 'object' || !('type' in parsed)) {
      return;
    }

    const msg = parsed as Record<string, unknown>;
    const msgType = msg.type;

    if (msgType === 'ws:worker.job') {
      const jobCheck = IncomingWorkerJobSchema.safeParse(msg.job);
      if (!jobCheck.success) {
        const fallbackId =
          msg.job && typeof msg.job === 'object' && 'id' in msg.job && typeof (msg.job as { id: unknown }).id === 'string'
            ? (msg.job as { id: string }).id
            : 'unknown-job';
        this.sendMessage({
          type: 'ws:worker.result',
          result: {
            jobId: fallbackId,
            deviceId: this.getDeviceId(),
            ok: false,
            error: `Invalid worker job payload: ${jobCheck.error.message}`,
            durationMs: 0,
          },
        });
        return;
      }

      void this.dispatchAndReply(jobCheck.data);
      return;
    }

    if (msgType === 'ws:worker.cancel') {
      const jobId = typeof msg.jobId === 'string' ? msg.jobId : '';
      if (jobId) {
        this.abortJob(jobId);
      }
      return;
    }

    if (msgType === 'ws:terminal.data') {
      const ptyId = typeof msg.ptyId === 'string' ? msg.ptyId : '';
      const data = typeof msg.data === 'string' ? msg.data : '';
      if (ptyId) {
        this.terminalManager.write(ptyId, data);
      }
      return;
    }

    if (msgType === 'ws:terminal.exit') {
      const ptyId = typeof msg.ptyId === 'string' ? msg.ptyId : '';
      if (ptyId) {
        this.terminalManager.close(ptyId);
      }
      return;
    }

    if (msgType === 'ws:pong') {
      this.lastPongAt = Date.now();
      if (typeof msg.ts === 'string' && this.device) {
        const sentMs = Date.parse(msg.ts);
        if (Number.isFinite(sentMs)) {
          const rttMs = Math.max(0, Date.now() - sentMs);
          this.device = { ...this.device, latency: `${rttMs}ms` };
        }
      }
      return;
    }

    if (msgType === 'ws:error') {
      const errText = typeof msg.message === 'string' ? msg.message : 'Unknown Hub error';
      this.logger.warn(`[worker] Hub error: ${errText}`);
    }
  }

  private async dispatchAndReply(job: IncomingWorkerJob): Promise<void> {
    const result = await this.executeJob(job, {
      onChunk: (chunk) => {
        const sessionId =
          job.sessionId ??
          (typeof job.payload.sessionId === 'string' ? job.payload.sessionId : undefined);
        this.sendMessage({
          type: 'ws:worker.chunk',
          jobId: job.id,
          ...(sessionId ? { sessionId } : {}),
          chunk,
        });
      },
    });

    this.sendMessage({
      type: 'ws:worker.result',
      result,
    });
  }

  /**
   * Abort an in-flight job by `jobId` (or session by `sessionId`).
   */
  abortJob(jobId: string, sessionId?: string): boolean {
    let aborted = false;
    const controller = this.activeJobs.get(jobId);
    if (controller) {
      controller.abort();
      this.activeJobs.delete(jobId);
      aborted = true;
    }
    if (this.cliRunner.abortJob(jobId)) {
      aborted = true;
    }
    if (sessionId && this.cliRunner.abortSession(sessionId)) {
      aborted = true;
    }
    return aborted;
  }

  /**
   * Execute a WorkerJob directly (usable both from WebSocket RPC dispatch and in-process Hub embedding).
   */
  async executeJob(
    rawJob: WorkerJob | IncomingWorkerJob,
    hooks: ExecuteJobHooks = {},
  ): Promise<WorkerJobResult> {
    const startMs = Date.now();
    const deviceId = this.getDeviceId();
    const parsed = IncomingWorkerJobSchema.safeParse(rawJob);

    if (!parsed.success) {
      return WorkerJobResultSchema.parse({
        jobId: typeof rawJob?.id === 'string' && rawJob.id ? rawJob.id : 'invalid',
        deviceId,
        ok: false,
        error: `Invalid worker job: ${parsed.error.message}`,
        durationMs: Date.now() - startMs,
      });
    }

    const job = parsed.data;
    const controller = new AbortController();
    this.activeJobs.set(job.id, controller);

    const onExternalAbort = (): void => controller.abort();
    if (hooks.signal) {
      if (hooks.signal.aborted) {
        controller.abort();
      } else {
        hooks.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    try {
      const repoRoot = path.resolve(job.repoPath ?? this.defaultCwd);
      const p = job.payload;

      switch (job.kind) {
        case 'fs.read': {
          const filePath = readString(p, 'path');
          if (!filePath) {
            throw new Error('fs.read requires payload.path');
          }
          const rangeObj =
            p.range && typeof p.range === 'object'
              ? (p.range as FsReadRange)
              : {
                  startLine: readOptionalNumber(p, 'startLine'),
                  endLine: readOptionalNumber(p, 'endLine'),
                };
          const data = await fsRead(repoRoot, filePath, rangeObj);
          return this.okResult(job.id, data, startMs);
        }

        case 'fs.patch': {
          const filePath = readString(p, 'path');
          if (!filePath) {
            throw new Error('fs.patch requires payload.path');
          }
          let patchInput: FsPatchInput;
          if (p.patch !== undefined) {
            patchInput = p.patch as FsPatchInput;
          } else if (typeof p.mode === 'string') {
            patchInput = p as unknown as FsPatchInput;
          } else if (typeof p.content === 'string') {
            patchInput = {
              mode: 'replace',
              content: p.content,
              createIfMissing: readOptionalBoolean(p, 'createIfMissing'),
            };
          } else {
            throw new Error('fs.patch requires payload.patch or payload.content');
          }
          const data = await fsPatch(repoRoot, filePath, patchInput);
          return this.okResult(job.id, data, startMs);
        }

        case 'fs.glob': {
          const pattern = readString(p, 'pattern') ?? '**/*';
          const matches = await fsGlob(repoRoot, pattern, {
            ignore: readStringArray(p, 'ignore'),
            includeDotfiles: readOptionalBoolean(p, 'includeDotfiles'),
            maxResults: readOptionalNumber(p, 'maxResults'),
          });
          return this.okResult(job.id, { pattern, matches }, startMs);
        }

        case 'git.status': {
          const data = await gitStatus(repoRoot);
          return this.finishResult(job.id, data.ok, data, data.error, startMs);
        }

        case 'git.diff':
        case 'review.diff': {
          const data = await gitDiff(repoRoot, {
            staged: readOptionalBoolean(p, 'staged'),
            baseRef: readString(p, 'baseRef'),
            targetRef: readString(p, 'targetRef'),
            paths: readStringArray(p, 'paths'),
            contextLines: readOptionalNumber(p, 'contextLines'),
            maxDiffBytes: readOptionalNumber(p, 'maxDiffBytes'),
          });
          return this.finishResult(job.id, data.ok, data, data.error, startMs);
        }

        case 'git.worktreeCreate': {
          const branch = readString(p, 'branch');
          const targetDir = readString(p, 'targetDir');
          if (!branch || !targetDir) {
            throw new Error('git.worktreeCreate requires payload.branch and payload.targetDir');
          }
          const data = await gitWorktreeCreate(repoRoot, branch, targetDir, {
            baseRef: readString(p, 'baseRef'),
            createBranch: readOptionalBoolean(p, 'createBranch'),
            detach: readOptionalBoolean(p, 'detach'),
          });
          return this.finishResult(job.id, data.ok, data, data.error, startMs);
        }

        case 'git.worktreeRemove': {
          const targetDir = readString(p, 'targetDir');
          if (!targetDir) {
            throw new Error('git.worktreeRemove requires payload.targetDir');
          }
          const data = await gitWorktreeRemove(repoRoot, targetDir, {
            force: readOptionalBoolean(p, 'force'),
          });
          return this.finishResult(job.id, data.ok, data, data.error, startMs);
        }

        case 'git.commit': {
          const message = readString(p, 'message');
          if (!message) {
            throw new Error('git.commit requires payload.message');
          }
          const commitCwd = readString(p, 'cwd') ? path.resolve(readString(p, 'cwd')!) : repoRoot;
          const data = await gitCommit(commitCwd, message, {
            stageAll: readOptionalBoolean(p, 'stageAll'),
            paths: readStringArray(p, 'paths'),
            allowEmpty: readOptionalBoolean(p, 'allowEmpty'),
            authorName: readString(p, 'authorName'),
            authorEmail: readString(p, 'authorEmail'),
          });
          return this.finishResult(job.id, data.ok, data, data.error, startMs);
        }

        case 'exec.run': {
          const command = readString(p, 'command');
          if (!command) {
            throw new Error('exec.run requires payload.command');
          }
          const args = readStringArray(p, 'args');
          const shellOpt =
            typeof p.shell === 'boolean' || typeof p.shell === 'string'
              ? p.shell
              : undefined;
          const streamChunks = readOptionalBoolean(p, 'streamChunks') === true;
          const execCallId = `exec-${job.id}`;

          if (streamChunks && hooks.onChunk) {
            hooks.onChunk({
              kind: 'tool_start',
              callId: execCallId,
              verb: 'exec',
              arg: args ? `${command} ${args.join(' ')}` : command,
            });
          }

          const data = await execRun({
            command,
            args,
            cwd: readString(p, 'cwd'),
            repoRoot: job.repoPath ? repoRoot : undefined,
            env: readStringRecord(p, 'env'),
            shell: shellOpt,
            timeoutMs: readOptionalNumber(p, 'timeoutMs') ?? job.timeoutMs,
            maxOutputBytes: readOptionalNumber(p, 'maxOutputBytes'),
            signal: controller.signal,
            onData: streamChunks
              ? (chunk) => {
                  hooks.onChunk?.({
                    kind: 'tool_output',
                    callId: execCallId,
                    out: chunk.data,
                  });
                }
              : undefined,
          });

          if (streamChunks && hooks.onChunk) {
            hooks.onChunk({
              kind: 'tool_end',
              callId: execCallId,
              ok: data.ok,
              meta: `exit=${data.exitCode ?? 'null'} (${data.durationMs}ms)`,
            });
          }

          return this.finishResult(job.id, data.ok, data, data.error, startMs);
        }

        case 'cli.steer': {
          const sessionId = readString(p, 'sessionId') ?? job.sessionId;
          if (!sessionId) throw new Error('cli.steer requires a sessionId');
          const taken = await this.cliRunner.steerSession(sessionId, {
            prompt: typeof p.prompt === 'string' ? p.prompt : '',
            ...(Array.isArray(p.attachments)
              ? { attachments: z.array(CliTurnAttachmentSchema).parse(p.attachments) }
              : {}),
          });
          return this.finishResult(
            job.id,
            taken,
            undefined,
            taken ? undefined : '没有正在进行的执行可以接收这条消息',
            startMs,
          );
        }

        case 'workspace.prepare': {
          const data = await prepareWorkspace({
            taskId: readString(p, 'taskId') ?? job.threadId ?? job.id,
            branch: readString(p, 'branch'),
            repo: readString(p, 'repo'),
            localPath: job.repoPath,
            reopen: readOptionalBoolean(p, 'reopen'),
            home: this.home,
          });
          return this.finishResult(job.id, data.ok, data, data.error, startMs);
        }

        case 'workspace.changes': {
          const data = await listWorkspaceChanges(repoRoot, readString(p, 'baseCommit'));
          return this.finishResult(job.id, data.ok, data, data.error, startMs);
        }

        case 'workspace.remove': {
          const data = await removeWorkspace(repoRoot, this.home);
          return this.finishResult(job.id, data.ok, data, data.error, startMs);
        }

        case 'cli.turn': {
          const sessionId = readString(p, 'sessionId') ?? job.sessionId ?? job.id;
          const model = readString(p, 'model');
          const attachments = Array.isArray(p.attachments)
            ? z.array(CliTurnAttachmentSchema).parse(p.attachments)
            : undefined;
          const prompt =
            typeof p.prompt === 'string'
              ? p.prompt
              : attachments && attachments.length > 0
                ? ''
                : undefined;
          if (!model || prompt === undefined) {
            throw new Error('cli.turn requires payload.model and payload.prompt');
          }

          const provider = readString(p, 'provider') as CliProviderKind | undefined;
          const cwd = readString(p, 'cwd') ?? repoRoot;
          const sandbox = (readString(p, 'sandbox') ?? job.sandbox ?? 'workspace-write') as WorkerJob['sandbox'];
          const effortRaw = readString(p, 'effort');
          const effort = effortRaw ? ReasoningEffortSchema.parse(effortRaw) : undefined;
          const handoffPacket =
            p.handoffPacket !== undefined
              ? HandoffPacketSchema.parse(p.handoffPacket)
              : undefined;

          // CRITICAL: sandboxMode is ONLY enabled when explicitly requested (`sandboxMode: true`).
          const explicitSandboxMode = p.sandboxMode === true;

          const turnResult = await this.cliRunner.runTurn(
            job.id,
            {
              sessionId,
              threadId: readString(p, 'threadId') ?? job.threadId,
              provider,
              model,
              prompt,
              ...(attachments && attachments.length > 0 ? { attachments } : {}),
              cwd,
              sandbox,
              effort,
              systemPrompt: readString(p, 'systemPrompt'),
              handoffPacket,
              resumeSessionId: readString(p, 'resumeSessionId'),
              env: readStringRecord(p, 'env'),
              timeoutMs: readOptionalNumber(p, 'timeoutMs') ?? job.timeoutMs,
            },
            {
              sandboxMode: explicitSandboxMode,
              onChunk: (chunk) => {
                hooks.onChunk?.(chunk);
              },
              signal: controller.signal,
            },
          );

          return this.finishResult(job.id, turnResult.ok, turnResult, turnResult.error, startMs);
        }

        case 'pty.spawn':
        case 'terminal.open': {
          const info = this.terminalManager.open({
            ptyId: readString(p, 'ptyId'),
            cwd: readString(p, 'cwd'),
            repoRoot: job.repoPath ? repoRoot : undefined,
            shell: readString(p, 'shell'),
            cols: readOptionalNumber(p, 'cols'),
            rows: readOptionalNumber(p, 'rows'),
            env: readStringRecord(p, 'env'),
          });
          return this.okResult(job.id, info, startMs);
        }

        case 'pty.input':
        case 'terminal.input': {
          const ptyId = readString(p, 'ptyId');
          const data = typeof p.data === 'string' ? p.data : '';
          if (!ptyId) {
            throw new Error(`${job.kind} requires payload.ptyId`);
          }
          const written = this.terminalManager.write(ptyId, data);
          if (!written) {
            return this.finishResult(
              job.id,
              false,
              { ptyId, written: false },
              `Terminal session not found or closed: ${ptyId}`,
              startMs,
            );
          }
          return this.okResult(job.id, { ptyId, written: true }, startMs);
        }

        case 'pty.resize':
        case 'terminal.resize': {
          const ptyId = readString(p, 'ptyId');
          const cols = readOptionalNumber(p, 'cols');
          const rows = readOptionalNumber(p, 'rows');
          if (!ptyId || cols === undefined || rows === undefined) {
            throw new Error(`${job.kind} requires payload.ptyId, payload.cols, payload.rows`);
          }
          const resized = this.terminalManager.resize(ptyId, cols, rows);
          return this.finishResult(
            job.id,
            resized,
            { ptyId, cols, rows, resized },
            resized ? undefined : `Terminal session not found: ${ptyId}`,
            startMs,
          );
        }

        case 'pty.kill':
        case 'terminal.close': {
          const ptyId = readString(p, 'ptyId');
          if (!ptyId) {
            throw new Error(`${job.kind} requires payload.ptyId`);
          }
          const closed = this.terminalManager.close(ptyId);
          return this.okResult(job.id, { ptyId, closed }, startMs);
        }

        case 'job.abort': {
          const targetJobId = readString(p, 'targetJobId') ?? readString(p, 'jobId') ?? '';
          const targetSessionId = readString(p, 'sessionId');
          const aborted = this.abortJob(targetJobId, targetSessionId);
          return this.okResult(
            job.id,
            { targetJobId: targetJobId || undefined, sessionId: targetSessionId, aborted },
            startMs,
          );
        }

        default: {
          const exhaustive: never = job.kind;
          return this.finishResult(
            job.id,
            false,
            undefined,
            `Unsupported worker job kind: ${String(exhaustive)}`,
            startMs,
          );
        }
      }
    } catch (err) {
      return this.finishResult(
        job.id,
        false,
        undefined,
        err instanceof Error ? err.message : String(err),
        startMs,
      );
    } finally {
      if (hooks.signal) {
        hooks.signal.removeEventListener('abort', onExternalAbort);
      }
      if (this.activeJobs.get(job.id) === controller) {
        this.activeJobs.delete(job.id);
      }
    }
  }

  private okResult(jobId: string, data: unknown, startMs: number): WorkerJobResult {
    return WorkerJobResultSchema.parse({
      jobId,
      deviceId: this.getDeviceId(),
      ok: true,
      data,
      durationMs: Math.max(0, Date.now() - startMs),
    });
  }

  private finishResult(
    jobId: string,
    ok: boolean,
    data: unknown,
    error: string | undefined,
    startMs: number,
  ): WorkerJobResult {
    return WorkerJobResultSchema.parse({
      jobId,
      deviceId: this.getDeviceId(),
      ok,
      ...(data !== undefined ? { data } : {}),
      ...(error ? { error } : {}),
      durationMs: Math.max(0, Date.now() - startMs),
    });
  }
}
