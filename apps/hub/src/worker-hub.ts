import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { WebSocket } from 'ws';
import type { KernelHost } from '@dynamic/kernel';
import {
  resolveProviderForModel,
  type ModelGatewayRegistry,
  type TurnObserver,
} from '@dynamic/model-gateway';
import {
  CliTurnAttachmentSchema,
  type CliTurnRequest,
  WsClientMessageSchema,
  type CliAccountStatus,
  type CliProviderKind,
  type CliStreamChunk,
  type CliTurnAttachment,
  type DeviceNode,
  type EventActor,
  type ReasoningEffort,
  type SandboxMode,
  type WorkerJob,
  type WorkerJobResult,
  type WsClientMessage,
  type WsServerMessage,
} from '@dynamic/protocol';

const WORKER_ACTOR: EventActor = {
  kind: 'worker',
  id: 'worker-hub',
  name: 'Worker Hub',
};

const DEFAULT_JOB_TIMEOUT_MS = 180_000;
const DEFAULT_EXEC_TIMEOUT_MS = 30_000;
const DEFAULT_INACTIVITY_THRESHOLD_MS = 30_000;

export interface ConnectedWorkerInfo {
  deviceId: string;
  name: string;
  os: DeviceNode['os'];
  arch: string;
  connectedAt: string;
  lastHeartbeatAt: string;
  cliProviders: CliProviderKind[];
}

export interface TerminalDataRelayEvent {
  ptyId: string;
  deviceId: string;
  data: string;
}

export interface TerminalExitRelayEvent {
  ptyId: string;
  deviceId: string;
  exitCode: number;
}

export interface DeviceTelemetryEvent {
  deviceId: string;
  cpu: number;
  mem: [number, number];
  disk: [number, number];
  diskVolumes?: DeviceNode['diskVolumes'];
  latency?: number;
  ts: string;
}

export interface WorkerHubOptions {
  kernel: KernelHost;
  gatewayRegistry: ModelGatewayRegistry;
  workerToken?: string;
  defaultCwd?: string;
  defaultJobTimeoutMs?: number;
  /** Minimum timeoutMs above which timeout acts as a sliding inactivity timer (default: 30_000) */
  inactivityTimeoutThresholdMs?: number;
  /** Watches model turns run by a Worker (local ones go through `gatewayRegistry`) */
  turnObserver?: TurnObserver;
  onTerminalData?: (event: TerminalDataRelayEvent) => void;
  onTerminalExit?: (event: TerminalExitRelayEvent) => void;
  onDeviceTelemetry?: (event: DeviceTelemetryEvent) => void;
  onWorkerRegistered?: (device: DeviceNode) => void | Promise<void>;
}

interface PendingJobEntry {
  jobId: string;
  deviceId: string;
  sessionId?: string;
  chunks: CliStreamChunk[];
  onChunk?: (chunk: CliStreamChunk) => void;
  resolve: (result: WorkerJobResult) => void;
  timer: ReturnType<typeof setTimeout>;
  maxWallTimer?: ReturnType<typeof setTimeout>;
  resetIdleTimer?: () => void;
  clearTimers: () => void;
}

interface ConnectedWorkerSocket {
  deviceId: string;
  socket: WebSocket;
  device: DeviceNode;
  connectedAt: string;
  lastHeartbeatAt: string;
  isLoopback: boolean;
}

const MAX_ATTACHMENT_INLINE_BYTES = 10 * 1024 * 1024;

function isLoopbackAddress(addr?: string): boolean {
  if (!addr) return true;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

async function enrichJobAttachmentsForRemoteWorker(job: WorkerJob): Promise<WorkerJob> {
  if (job.kind !== 'cli.turn' && job.kind !== 'cli.steer') return job;
  const payload = asRecord(job.payload);
  if (!Array.isArray(payload.attachments) || payload.attachments.length === 0) {
    return job;
  }
  const parsed = CliTurnAttachmentSchema.array().safeParse(payload.attachments);
  if (!parsed.success || parsed.data.length === 0) return job;

  let enrichedAny = false;
  const enriched: CliTurnAttachment[] = [];
  for (const att of parsed.data) {
    if (att.kind === 'image' && !att.dataBase64 && att.path) {
      try {
        const stat = await fs.promises.stat(att.path);
        if (stat.isFile() && stat.size > 0 && stat.size <= MAX_ATTACHMENT_INLINE_BYTES) {
          const buf = await fs.promises.readFile(att.path);
          enriched.push({ ...att, dataBase64: buf.toString('base64') });
          enrichedAny = true;
          continue;
        }
      } catch {
        // Keep original attachment metadata if disk read fails
      }
    }
    enriched.push(att);
  }

  if (!enrichedAny) return job;
  return {
    ...job,
    payload: {
      ...payload,
      attachments: enriched,
    },
  };
}

export interface DispatchJobHooks {
  onChunk?: (chunk: CliStreamChunk) => void;
  signal?: AbortSignal;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readString(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

function parseLatencyMs(raw?: string): number | undefined {
  if (!raw) return undefined;
  const match = /(\d+(?:\.\d+)?)/.exec(raw);
  if (!match) return undefined;
  const num = Number.parseFloat(match[1]);
  return Number.isFinite(num) && num >= 0 ? num : undefined;
}

function partialChunkData(chunks: CliStreamChunk[]): { data?: { chunks: CliStreamChunk[] } } {
  return chunks.length > 0 ? { data: { chunks: [...chunks] } } : {};
}

function runLocalShell(
  command: string,
  cwd: string,
  timeoutMs: number,
): Promise<{ ok: boolean; stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const bin = isWin ? 'powershell.exe' : '/bin/sh';
    const args = isWin
      ? ['-NoProfile', '-NonInteractive', '-Command', command]
      : ['-c', command];

    execFile(
      bin,
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        const outText = typeof stdout === 'string' ? stdout : String(stdout ?? '');
        const errText = typeof stderr === 'string' ? stderr : String(stderr ?? '');
        if (!err) {
          resolve({ ok: true, stdout: outText, stderr: errText, exitCode: 0 });
          return;
        }
        const code =
          typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number'
            ? ((err as unknown as { code: number }).code)
            : 1;
        resolve({
          ok: false,
          stdout: outText,
          stderr: errText || err.message,
          exitCode: code,
        });
      },
    );
  });
}

function runLocalGit(
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
          stderr: typeof stderr === 'string' ? stderr : String(stderr ?? ''),
        });
      },
    );
  });
}

/**
 * Worker WebSocket Registry & RPC Bridge on `/ws/worker`.
 *
 * - Authenticates & registers cross-platform Worker daemons (`ws:worker.register`).
 * - Syncs live telemetry heartbeats & online/offline status into `KernelHost`.
 * - Routes `WorkerJob` RPCs to online remote Workers, or executes locally on the Hub
 *   host via `ModelGatewayRegistry` / local shell (strictly honoring BYOS native CLI rules;
 *   never silently falling back to Sandbox unless `settings.sandbox.enabled` is true).
 * - Relays interactive terminal streams (`ws:terminal.data`) between Web clients and Workers.
 */
export class WorkerHub {
  private readonly kernel: KernelHost;
  private readonly gatewayRegistry: ModelGatewayRegistry;
  private readonly turnObserver?: TurnObserver;
  private readonly workerToken?: string;
  private readonly defaultCwd: string;
  private readonly defaultJobTimeoutMs: number;
  private readonly inactivityTimeoutThresholdMs: number;
  private readonly onTerminalData?: (event: TerminalDataRelayEvent) => void;
  private readonly onTerminalExit?: (event: TerminalExitRelayEvent) => void;
  private readonly onDeviceTelemetry?: (event: DeviceTelemetryEvent) => void;
  private readonly onWorkerRegistered?: (device: DeviceNode) => void | Promise<void>;

  private readonly workers = new Map<string, ConnectedWorkerSocket>();
  private readonly socketToDeviceId = new Map<WebSocket, string>();
  private readonly socketIsLoopback = new WeakMap<WebSocket, boolean>();
  private readonly pendingJobs = new Map<string, PendingJobEntry>();

  constructor(options: WorkerHubOptions) {
    this.kernel = options.kernel;
    this.gatewayRegistry = options.gatewayRegistry;
    this.turnObserver = options.turnObserver;
    this.workerToken = options.workerToken?.trim() || undefined;
    this.defaultCwd = options.defaultCwd ?? process.cwd();
    this.defaultJobTimeoutMs = options.defaultJobTimeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
    this.inactivityTimeoutThresholdMs =
      options.inactivityTimeoutThresholdMs ?? DEFAULT_INACTIVITY_THRESHOLD_MS;
    this.onTerminalData = options.onTerminalData;
    this.onTerminalExit = options.onTerminalExit;
    this.onDeviceTelemetry = options.onDeviceTelemetry;
    this.onWorkerRegistered = options.onWorkerRegistered;
  }

  /**
   * Attach a newly accepted `/ws/worker` WebSocket connection.
   */
  handleConnection(socket: WebSocket, remoteAddress?: string): void {
    this.socketIsLoopback.set(socket, isLoopbackAddress(remoteAddress));
    socket.on('message', (raw) => {
      void this.handleRawMessage(socket, raw);
    });

    socket.on('close', () => {
      void this.handleDisconnect(socket);
    });

    socket.on('error', () => {
      // close event handles cleanup
    });
  }

  listConnectedWorkers(): ConnectedWorkerInfo[] {
    return Array.from(this.workers.values()).map((entry) => ({
      deviceId: entry.deviceId,
      name: entry.device.name,
      os: entry.device.os,
      arch: entry.device.arch,
      connectedAt: entry.connectedAt,
      lastHeartbeatAt: entry.lastHeartbeatAt,
      cliProviders: [...entry.device.cliProviders],
    }));
  }

  isWorkerConnected(deviceId: string): boolean {
    const entry = this.workers.get(deviceId);
    return Boolean(entry && entry.socket.readyState === 1);
  }

  getConnectedWorker(deviceId: string): ConnectedWorkerInfo | undefined {
    const entry = this.workers.get(deviceId);
    if (!entry) return undefined;
    return {
      deviceId: entry.deviceId,
      name: entry.device.name,
      os: entry.device.os,
      arch: entry.device.arch,
      connectedAt: entry.connectedAt,
      lastHeartbeatAt: entry.lastHeartbeatAt,
      cliProviders: [...entry.device.cliProviders],
    };
  }

  /**
   * Returns a shallow copy of `snapshot` with live in-memory telemetry (`cpu`, `mem`,
   * `disk`, `diskVolumes`, `latency`) overlaid onto connected devices without writing to SQLite.
   */
  overlayLiveTelemetry<T extends { devices: DeviceNode[] }>(snapshot: T): T {
    if (this.workers.size === 0 || snapshot.devices.length === 0) return snapshot;
    let changed = false;
    const devices = snapshot.devices.map((d) => {
      const live = this.workers.get(d.id);
      if (!live || live.socket.readyState !== 1) return d;
      changed = true;
      return {
        ...d,
        status: 'online' as const,
        cpu: live.device.cpu,
        mem: live.device.mem,
        disk: live.device.disk,
        ...(live.device.diskVolumes ? { diskVolumes: live.device.diskVolumes } : {}),
        ...(live.device.latency ? { latency: live.device.latency } : {}),
      };
    });
    return changed ? { ...snapshot, devices } : snapshot;
  }

  /**
   * Collect live `CliAccountStatus[]` reported by currently connected online Workers.
   * Deduplicates by provider, preferring `authenticated === true`, then `installed === true`.
   */
  collectConnectedCliAccounts(): CliAccountStatus[] {
    const byProvider = new Map<string, CliAccountStatus>();
    for (const entry of this.workers.values()) {
      if (entry.socket.readyState !== 1) continue;
      for (const acc of entry.device.cliAccounts ?? []) {
        const existing = byProvider.get(acc.provider);
        if (
          !existing ||
          (acc.authenticated && !existing.authenticated) ||
          (!existing.installed && acc.installed)
        ) {
          byProvider.set(acc.provider, structuredClone(acc));
        }
      }
    }
    return Array.from(byProvider.values());
  }

  /**
   * Re-commits `device.registered` and default-device bindings for every live connected Worker
   * socket (used after `/api/workspace/reset` so connected Workers stay online in
   * `snapshot.devices` and truthful `settings.accounts` stay synced).
   */
  async reannounceConnectedWorkers(): Promise<void> {
    for (const entry of this.workers.values()) {
      if (entry.socket.readyState !== 1) continue;
      const liveDevice: DeviceNode = {
        ...entry.device,
        status: 'online',
      };
      entry.device = liveDevice;
      await this.announceWorkerDevice(liveDevice);
    }
  }

  private async announceWorkerDevice(device: DeviceNode): Promise<void> {
    await this.kernel.commitEvent(
      {
        type: 'device.registered',
        actor: {
          kind: 'worker',
          id: device.id,
          name: device.name,
        },
        entityType: 'device',
        entityId: device.id,
        payload: { device },
      },
      { dispatch: false },
    );

    // Auto-bind default routing devices when starting from an empty workspace
    const snap = this.kernel.getSnapshot();
    const settingsPatch: Record<string, unknown> = {};
    if (!snap.settings.defaultDevice || snap.settings.defaultDevice === 'local') {
      settingsPatch.defaultDevice = device.id;
    }
    if (
      !snap.settings.xcodeDevice &&
      (device.os === 'macos' || device.tools.some((t) => /xcode|xcrun/i.test(t)))
    ) {
      settingsPatch.xcodeDevice = device.id;
    }
    if (
      !snap.settings.androidDevice &&
      device.tools.some((t) => /adb|android/i.test(t))
    ) {
      settingsPatch.androidDevice = device.id;
    }
    if (Object.keys(settingsPatch).length > 0) {
      await this.kernel.commitEvent(
        {
          type: 'setting.updated',
          actor: WORKER_ACTOR,
          entityType: 'setting',
          entityId: 'settings',
          payload: { patch: settingsPatch },
        },
        { dispatch: false },
      );
    }
    const mainSession = snap.sessions.find((s) => s.id === 'main');
    if (mainSession && mainSession.device === 'local') {
      await this.kernel.commitEvent(
        {
          type: 'session.updated',
          actor: WORKER_ACTOR,
          entityType: 'session',
          entityId: 'main',
          payload: { device: device.id },
        },
        { dispatch: false },
      );
    }
  }

  /**
   * Dispatch a `WorkerJob` to a connected remote Worker or fall back to local host execution.
   */
  async dispatchJob(
    deviceId: string | 'auto',
    job: WorkerJob,
    hooks?: DispatchJobHooks,
  ): Promise<WorkerJobResult> {
    const targetWorker = this.resolveTargetWorker(deviceId);
    if (targetWorker) {
      return job.kind === 'cli.turn' && this.turnObserver
        ? this.dispatchObservedTurn(this.turnObserver, targetWorker, job, hooks)
        : this.dispatchToRemoteWorker(targetWorker, job, hooks);
    }

    const resolvedDeviceId =
      deviceId === 'auto'
        ? (this.kernel.getSnapshot().settings.defaultDevice || 'local')
        : deviceId;

    return this.executeLocalFallback(resolvedDeviceId, job, hooks);
  }

  private async dispatchObservedTurn(
    observe: TurnObserver,
    worker: Parameters<WorkerHub['dispatchToRemoteWorker']>[0],
    job: WorkerJob,
    hooks?: DispatchJobHooks,
  ): Promise<WorkerJobResult> {
    const payload = asRecord(job.payload);
    const turn = observe({
      ...(payload as Partial<CliTurnRequest>),
      sessionId: job.sessionId ?? job.id,
      threadId: job.threadId,
      model: readString(payload, 'model') ?? '',
      prompt: readString(payload, 'prompt') ?? '',
      cwd: readString(payload, 'cwd') ?? job.repoPath,
      sandbox: job.sandbox,
    });
    try {
      const result = await this.dispatchToRemoteWorker(worker, job, {
        ...hooks,
        onChunk: (chunk) => {
          turn.onChunk(chunk);
          hooks?.onChunk?.(chunk);
        },
      });
      turn.onEnd(result);
      return result;
    } catch (err) {
      turn.onEnd({ ok: false, error: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  }

  /**
   * Cancel an active job (remote Worker or local `ModelGatewayRegistry` session).
   */
  cancelJob(jobId?: string, sessionId?: string): boolean {
    let cancelled = false;

    if (jobId) {
      const pending = this.pendingJobs.get(jobId);
      if (pending) {
        const worker = this.workers.get(pending.deviceId);
        if (worker && worker.socket.readyState === 1) {
          this.sendToSocket(worker.socket, {
            type: 'ws:worker.cancel',
            jobId,
          });
        }
        pending.clearTimers();
        this.pendingJobs.delete(jobId);
        pending.resolve({
          jobId,
          deviceId: pending.deviceId,
          ok: false,
          error: '任务已取消',
          ...partialChunkData(pending.chunks),
        });
        cancelled = true;
      }
    }

    if (sessionId) {
      for (const [id, pending] of this.pendingJobs) {
        if (pending.sessionId === sessionId) {
          const worker = this.workers.get(pending.deviceId);
          if (worker && worker.socket.readyState === 1) {
            this.sendToSocket(worker.socket, {
              type: 'ws:worker.cancel',
              jobId: id,
            });
          }
          pending.clearTimers();
          this.pendingJobs.delete(id);
          pending.resolve({
            jobId: id,
            deviceId: pending.deviceId,
            ok: false,
            error: '会话已停止',
            ...partialChunkData(pending.chunks),
          });
          cancelled = true;
        }
      }
      if (this.gatewayRegistry.abortSession(sessionId)) {
        cancelled = true;
      }
    }

    return cancelled;
  }

  /**
   * Open an interactive terminal on a connected remote Worker.
   */
  async openTerminal(
    deviceId: string,
    ptyId: string,
    options: { cwd?: string; cols?: number; rows?: number } = {},
  ): Promise<WorkerJobResult> {
    const worker = this.resolveTargetWorker(deviceId);
    if (!worker) {
      return {
        jobId: `pty-open-${ptyId}`,
        deviceId,
        ok: false,
        error: `设备 ${deviceId} 未在线连接，无法打开远程终端`,
      };
    }

    const job = {
      id: `job-pty-open-${crypto.randomBytes(3).toString('hex')}`,
      kind: 'pty.spawn' as const,
      sandbox: 'workspace-write' as SandboxMode,
      payload: {
        ptyId,
        ...(options.cwd ? { cwd: options.cwd } : {}),
        ...(options.cols ? { cols: options.cols } : {}),
        ...(options.rows ? { rows: options.rows } : {}),
      },
      timeoutMs: 10_000,
    };

    return this.dispatchToRemoteWorker(worker, job);
  }

  /**
   * Forward interactive terminal input to a connected Worker.
   */
  sendTerminalInput(deviceId: string, ptyId: string, data: string): boolean {
    const worker = this.resolveTargetWorker(deviceId);
    if (!worker || worker.socket.readyState !== 1) {
      return false;
    }
    this.sendToSocket(worker.socket, {
      type: 'ws:terminal.data',
      ptyId,
      deviceId: worker.deviceId,
      data,
    });
    return true;
  }

  /**
   * Resize a remote interactive terminal on a connected Worker.
   */
  async resizeTerminal(
    deviceId: string,
    ptyId: string,
    cols: number,
    rows: number,
  ): Promise<boolean> {
    const worker = this.resolveTargetWorker(deviceId);
    if (!worker || worker.socket.readyState !== 1) {
      return false;
    }
    const res = await this.dispatchToRemoteWorker(worker, {
      id: `job-pty-resize-${crypto.randomBytes(3).toString('hex')}`,
      kind: 'pty.resize',
      sandbox: 'workspace-write',
      payload: { ptyId, cols, rows },
      timeoutMs: 5_000,
    });
    return res.ok;
  }

  /**
   * Close a remote interactive terminal on a connected Worker.
   */
  closeTerminal(deviceId: string, ptyId: string): boolean {
    const worker = this.resolveTargetWorker(deviceId);
    if (!worker || worker.socket.readyState !== 1) {
      return false;
    }
    this.sendToSocket(worker.socket, {
      type: 'ws:terminal.exit',
      ptyId,
      deviceId: worker.deviceId,
      exitCode: 0,
    });
    return true;
  }

  close(): void {
    for (const [, pending] of this.pendingJobs) {
      pending.clearTimers();
      pending.resolve({
        jobId: pending.jobId,
        deviceId: pending.deviceId,
        ok: false,
        error: 'Hub server closing',
        ...partialChunkData(pending.chunks),
      });
    }
    this.pendingJobs.clear();

    for (const entry of this.workers.values()) {
      try {
        entry.socket.close(1001, 'Hub shutting down');
      } catch {
        // ignore close errors
      }
    }
    this.workers.clear();
    this.socketToDeviceId.clear();
  }

  private resolveTargetWorker(deviceId: string | 'auto'): ConnectedWorkerSocket | null {
    if (deviceId !== 'auto') {
      const exact = this.workers.get(deviceId);
      if (exact && exact.socket.readyState === 1) {
        return exact;
      }
      // If targeting generic 'local' and an embedded/local worker is connected, route to it
      if (deviceId !== 'local') {
        return null;
      }
    }

    const defaultId = this.kernel.getSnapshot().settings.defaultDevice;
    if (defaultId) {
      const preferred = this.workers.get(defaultId);
      if (preferred && preferred.socket.readyState === 1) {
        return preferred;
      }
    }

    for (const entry of this.workers.values()) {
      if (entry.socket.readyState === 1) {
        return entry;
      }
    }
    return null;
  }

  private async dispatchToRemoteWorker(
    worker: ConnectedWorkerSocket,
    job: WorkerJob,
    hooks?: DispatchJobHooks,
  ): Promise<WorkerJobResult> {
    const outboundJob = worker.isLoopback
      ? job
      : await enrichJobAttachmentsForRemoteWorker(job);
    const timeoutMs = outboundJob.timeoutMs ?? this.defaultJobTimeoutMs;
    const useIdleTimeout = timeoutMs >= this.inactivityTimeoutThresholdMs;

    return new Promise<WorkerJobResult>((resolve) => {
      const failOnTimeout = (reason: string) => {
        const entry = this.pendingJobs.get(outboundJob.id);
        if (!entry) return;
        entry.clearTimers();
        this.pendingJobs.delete(outboundJob.id);
        if (worker.socket.readyState === 1) {
          this.sendToSocket(worker.socket, {
            type: 'ws:worker.cancel',
            jobId: outboundJob.id,
          });
        }
        resolve({
          jobId: outboundJob.id,
          deviceId: worker.deviceId,
          ok: false,
          error: reason,
          ...partialChunkData(entry.chunks),
        });
      };

      const armIdleTimer = (): ReturnType<typeof setTimeout> => {
        const t = setTimeout(() => {
          failOnTimeout(
            useIdleTimeout
              ? `${Math.round(timeoutMs / 1000)} 秒没有响应`
              : `${Math.round(timeoutMs / 1000)} 秒内没有完成`,
          );
        }, timeoutMs);
        t.unref?.();
        return t;
      };

      const maxWallMs = Math.max(timeoutMs * 4, 900_000);
      let maxWallTimer: ReturnType<typeof setTimeout> | undefined;
      if (useIdleTimeout) {
        maxWallTimer = setTimeout(() => {
          failOnTimeout(`超过最长运行时间（${Math.round(maxWallMs / 60_000)} 分钟）`);
        }, maxWallMs);
        maxWallTimer.unref?.();
      }

      let abortCleanup: (() => void) | undefined;

      const pending: PendingJobEntry = {
        jobId: outboundJob.id,
        deviceId: worker.deviceId,
        sessionId: outboundJob.sessionId,
        chunks: [],
        onChunk: hooks?.onChunk,
        resolve,
        timer: armIdleTimer(),
        maxWallTimer,
        clearTimers: () => {
          clearTimeout(pending.timer);
          if (pending.maxWallTimer) {
            clearTimeout(pending.maxWallTimer);
            pending.maxWallTimer = undefined;
          }
          if (abortCleanup) {
            abortCleanup();
            abortCleanup = undefined;
          }
        },
      };

      if (useIdleTimeout) {
        pending.resetIdleTimer = () => {
          clearTimeout(pending.timer);
          pending.timer = armIdleTimer();
        };
      }

      this.pendingJobs.set(outboundJob.id, pending);

      if (hooks?.signal) {
        const signal = hooks.signal;
        const onAbort = () => {
          this.cancelJob(outboundJob.id);
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
        abortCleanup = () => {
          signal.removeEventListener('abort', onAbort);
        };
      }

      this.sendToSocket(worker.socket, {
        type: 'ws:worker.job',
        job: outboundJob,
      });
    });
  }

  private async executeLocalFallback(
    deviceId: string,
    job: WorkerJob,
    hooks?: DispatchJobHooks,
  ): Promise<WorkerJobResult> {
    const started = Date.now();
    const payload = asRecord(job.payload);
    const cwd = readString(payload, 'cwd') ?? job.repoPath ?? this.defaultCwd;

    if (job.kind === 'cli.turn') {
      const snapshot = this.kernel.getSnapshot();

      const model = readString(payload, 'model') ?? snapshot.settings.mainModel;
      const prompt = readString(payload, 'prompt') ?? '';
      const sessionId = job.sessionId ?? readString(payload, 'sessionId') ?? `S-local-${job.id}`;
      const provider =
        (readString(payload, 'provider') as CliProviderKind | undefined) ??
        resolveProviderForModel(model, snapshot.models);

      const effort = readString(payload, 'effort') as ReasoningEffort | undefined;
      const parsedAtts = Array.isArray(payload.attachments)
        ? CliTurnAttachmentSchema.array().safeParse(payload.attachments)
        : null;
      const attachments =
        parsedAtts && parsedAtts.success && parsedAtts.data.length > 0
          ? parsedAtts.data
          : undefined;
      const chunks: CliStreamChunk[] = [];
      const result = await this.gatewayRegistry.runTurn(
        {
          sessionId,
          threadId: job.threadId,
          provider,
          model,
          ...(effort ? { effort } : {}),
          prompt,
          ...(attachments ? { attachments } : {}),
          cwd,
          sandbox: job.sandbox ?? 'workspace-write',
          systemPrompt: readString(payload, 'systemPrompt'),
          resumeSessionId: readString(payload, 'resumeSessionId'),
          timeoutMs: job.timeoutMs ?? this.defaultJobTimeoutMs,
        },
        (chunk) => {
          chunks.push(chunk);
          hooks?.onChunk?.(chunk);
          this.kernel.eventBus.emitSessionChunk(sessionId, chunk);
        },
        hooks?.signal,
      );

      return {
        jobId: job.id,
        deviceId,
        ok: result.ok,
        data: {
          chunks,
          text: result.text,
          providerSessionId: result.providerSessionId,
          exitCode: result.exitCode,
          usage: result.usage,
        },
        ...(result.error ? { error: result.error } : {}),
        durationMs: Date.now() - started,
      };
    }

    if (job.kind === 'cli.steer') {
      const attachments = CliTurnAttachmentSchema.array().safeParse(payload.attachments);
      const taken = await this.gatewayRegistry.steerSession(job.sessionId ?? '', {
        prompt: readString(payload, 'prompt') ?? '',
        ...(attachments.success ? { attachments: attachments.data } : {}),
      });
      return {
        jobId: job.id,
        deviceId,
        ok: taken,
        ...(taken ? {} : { error: '没有正在进行的执行可以接收这条消息' }),
        durationMs: Date.now() - started,
      };
    }

    // Copies of the code are the Worker's business; without one the task runs where it is
    if (job.kind.startsWith('workspace.')) {
      return { jobId: job.id, deviceId, ok: false, data: { unsupported: true } };
    }

    if (job.kind === 'exec.run') {
      const command = readString(payload, 'command');
      if (!command) {
        return {
          jobId: job.id,
          deviceId,
          ok: false,
          error: 'exec.run 需要 command 参数',
          durationMs: Date.now() - started,
        };
      }
      const res = await runLocalShell(
        command,
        cwd,
        job.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS,
      );
      const output = [res.stdout, res.stderr].filter(Boolean).join(res.stdout && res.stderr ? '\n' : '');
      return {
        jobId: job.id,
        deviceId,
        ok: res.ok,
        data: {
          stdout: res.stdout,
          stderr: res.stderr,
          exitCode: res.exitCode,
          output,
        },
        ...(res.ok ? {} : { error: res.stderr || `命令退出码 ${res.exitCode}` }),
        durationMs: Date.now() - started,
      };
    }

    if (job.kind === 'git.status') {
      const res = await runLocalGit(['status', '--short', '--branch'], cwd, 10_000);
      return {
        jobId: job.id,
        deviceId,
        ok: res.ok,
        data: { stdout: res.stdout, stderr: res.stderr },
        ...(res.ok ? {} : { error: res.stderr }),
        durationMs: Date.now() - started,
      };
    }

    if (job.kind === 'git.diff' || job.kind === 'review.diff') {
      const res = await runLocalGit(['diff'], cwd, 15_000);
      return {
        jobId: job.id,
        deviceId,
        ok: res.ok,
        data: { diff: res.stdout, stderr: res.stderr },
        ...(res.ok ? {} : { error: res.stderr }),
        durationMs: Date.now() - started,
      };
    }

    return {
      jobId: job.id,
      deviceId,
      ok: false,
      error: `设备 ${deviceId} 未连接远程 Worker，且不支持本地回退执行 ${job.kind}`,
      durationMs: Date.now() - started,
    };
  }

  private async handleRawMessage(socket: WebSocket, raw: unknown): Promise<void> {
    const text =
      typeof raw === 'string'
        ? raw
        : Buffer.isBuffer(raw)
          ? raw.toString('utf8')
          : Array.isArray(raw)
            ? Buffer.concat(raw).toString('utf8')
            : String(raw ?? '');

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(text);
    } catch {
      this.sendToSocket(socket, {
        type: 'ws:error',
        message: 'Invalid JSON message',
        code: 'INVALID_JSON',
      });
      return;
    }

    const parsed = WsClientMessageSchema.safeParse(parsedJson);
    if (!parsed.success) {
      this.sendToSocket(socket, {
        type: 'ws:error',
        message: `Invalid worker WS message: ${parsed.error.message}`,
        code: 'INVALID_MESSAGE',
      });
      return;
    }

    await this.handleWorkerMessage(socket, parsed.data);
  }

  private async handleWorkerMessage(
    socket: WebSocket,
    msg: WsClientMessage,
  ): Promise<void> {
    if (
      msg.type !== 'ws:worker.register' &&
      msg.type !== 'ws:ping' &&
      !this.socketToDeviceId.has(socket)
    ) {
      this.sendToSocket(socket, {
        type: 'ws:error',
        message: 'Worker must register before sending messages',
        code: 'UNAUTHORIZED',
      });
      return;
    }

    switch (msg.type) {
      case 'ws:worker.register': {
        if (this.workerToken && msg.token !== this.workerToken) {
          this.sendToSocket(socket, {
            type: 'ws:error',
            message: 'Worker token authentication failed',
            code: 'UNAUTHORIZED',
          });
          socket.close(4001, 'Unauthorized');
          return;
        }

        const nowIso = new Date().toISOString();
        const device: DeviceNode = {
          ...msg.device,
          status: 'online',
        };

        // Close any stale socket for the same deviceId
        const existing = this.workers.get(device.id);
        if (existing && existing.socket !== socket) {
          this.socketToDeviceId.delete(existing.socket);
          try {
            existing.socket.close(1000, 'Replaced by newer connection');
          } catch {
            // ignore
          }
        }

        this.workers.set(device.id, {
          deviceId: device.id,
          socket,
          device,
          connectedAt: nowIso,
          lastHeartbeatAt: nowIso,
          isLoopback: this.socketIsLoopback.get(socket) ?? true,
        });
        this.socketToDeviceId.set(socket, device.id);

        await this.announceWorkerDevice(device);
        await this.onWorkerRegistered?.(device);
        return;
      }

      case 'ws:worker.heartbeat': {
        const nowIso = new Date().toISOString();
        const registeredId = this.socketToDeviceId.get(socket);
        const targetId = registeredId ?? msg.deviceId;
        const entry = this.workers.get(targetId);
        const snapDevice = this.kernel
          .getSnapshot()
          .devices.find((d) => d.id === targetId);
        const prevStatus = snapDevice?.status;

        if (entry) {
          entry.lastHeartbeatAt = nowIso;
          entry.device = {
            ...entry.device,
            status: 'online',
            cpu: msg.cpu,
            mem: msg.mem,
            disk: msg.disk,
            ...(msg.diskVolumes ? { diskVolumes: msg.diskVolumes } : {}),
            ...(msg.latency ? { latency: msg.latency } : {}),
          };
        }

        const latencyMs = parseLatencyMs(msg.latency);
        this.onDeviceTelemetry?.({
          deviceId: targetId,
          cpu: msg.cpu,
          mem: msg.mem,
          disk: msg.disk,
          ...(msg.diskVolumes ? { diskVolumes: msg.diskVolumes } : {}),
          ...(latencyMs !== undefined ? { latency: latencyMs } : {}),
          ts: nowIso,
        });

        // Only write a durable SQLite event if status or durable capabilities actually changed
        const capabilitiesChanged =
          entry &&
          snapDevice &&
          (JSON.stringify(entry.device.cliProviders) !== JSON.stringify(snapDevice.cliProviders) ||
            JSON.stringify(entry.device.cliAccounts ?? []) !==
              JSON.stringify(snapDevice.cliAccounts ?? []) ||
            JSON.stringify(entry.device.tools) !== JSON.stringify(snapDevice.tools) ||
            JSON.stringify(entry.device.repos) !== JSON.stringify(snapDevice.repos));

        if (!snapDevice || prevStatus !== 'online' || capabilitiesChanged) {
          await this.kernel.commitEvent(
            {
              type: 'device.status.updated',
              actor: {
                kind: 'worker',
                id: targetId,
                name: entry?.device.name ?? targetId,
              },
              entityType: 'device',
              entityId: targetId,
              payload: {
                status: 'online',
                cpu: msg.cpu,
                mem: msg.mem,
                disk: msg.disk,
                ...(msg.diskVolumes ? { diskVolumes: msg.diskVolumes } : {}),
                ...(msg.latency ? { latency: msg.latency } : {}),
                ...(entry
                  ? {
                      cliProviders: entry.device.cliProviders,
                      cliAccounts: entry.device.cliAccounts,
                      tools: entry.device.tools,
                      repos: entry.device.repos,
                    }
                  : {}),
              },
            },
            { dispatch: false },
          );
        }
        return;
      }

      case 'ws:worker.chunk': {
        const pending = this.pendingJobs.get(msg.jobId);
        if (pending) {
          pending.resetIdleTimer?.();
          pending.chunks.push(msg.chunk);
          pending.onChunk?.(msg.chunk);
        }
        const sessionId = msg.sessionId ?? pending?.sessionId;
        if (sessionId) {
          this.kernel.eventBus.emitSessionChunk(sessionId, msg.chunk);
        }
        return;
      }

      case 'ws:worker.result': {
        const pending = this.pendingJobs.get(msg.result.jobId);
        if (!pending) return;

        pending.clearTimers();
        this.pendingJobs.delete(msg.result.jobId);

        // Preserve accumulated streamed chunks on `data` if worker didn't bundle them
        let data = msg.result.data;
        if (pending.chunks.length > 0) {
          if (data && typeof data === 'object' && !Array.isArray(data)) {
            const rec = data as Record<string, unknown>;
            if (!Array.isArray(rec.chunks)) {
              data = { ...rec, chunks: pending.chunks };
            }
          } else if (data === undefined) {
            data = { chunks: pending.chunks };
          }
        }

        pending.resolve({
          ...msg.result,
          data,
        });
        return;
      }

      case 'ws:terminal.data': {
        this.onTerminalData?.({
          ptyId: msg.ptyId,
          deviceId: msg.deviceId,
          data: msg.data,
        });
        return;
      }

      case 'ws:terminal.exit': {
        this.onTerminalExit?.({
          ptyId: msg.ptyId,
          deviceId: msg.deviceId,
          exitCode: msg.exitCode,
        });
        return;
      }

      case 'ws:ping': {
        this.sendToSocket(socket, {
          type: 'ws:pong',
          ts: new Date().toISOString(),
        });
        return;
      }

      default:
        return;
    }
  }

  private async handleDisconnect(socket: WebSocket): Promise<void> {
    const deviceId = this.socketToDeviceId.get(socket);
    if (!deviceId) return;
    this.socketToDeviceId.delete(socket);

    const current = this.workers.get(deviceId);
    if (current && current.socket === socket) {
      this.workers.delete(deviceId);

      // Fail all in-flight jobs for this worker cleanly
      for (const [jobId, pending] of this.pendingJobs) {
        if (pending.deviceId === deviceId) {
          pending.clearTimers();
          this.pendingJobs.delete(jobId);
          pending.resolve({
            jobId,
            deviceId,
            ok: false,
            error: `Worker ${deviceId} 连接已断开`,
            ...partialChunkData(pending.chunks),
          });
        }
      }

      try {
        await this.kernel.commitEvent(
          {
            type: 'device.status.updated',
            actor: WORKER_ACTOR,
            entityType: 'device',
            entityId: deviceId,
            payload: { status: 'offline' },
          },
          { dispatch: false },
        );
      } catch {
        // Ignore if kernel is already closed during shutdown
      }
    }
  }

  private sendToSocket(socket: WebSocket, msg: WsServerMessage): void {
    if (socket.readyState !== 1) return;
    try {
      socket.send(JSON.stringify(msg));
    } catch {
      // Ignore transient send failures
    }
  }
}
