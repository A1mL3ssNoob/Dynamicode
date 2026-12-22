import path from 'node:path';
import {
  ModelGatewayRegistry,
  resolveProviderForModel,
  SandboxCliDriver,
  type ModelGatewayRegistryOptions,
} from '@dynamic/model-gateway';
import {
  CliTurnRequestSchema,
  type CliProviderCapabilities,
  type CliProviderKind,
  type CliSteerInput,
  type CliStreamChunk,
  type CliTurnRequest,
  type CliTurnResult,
} from '@dynamic/protocol';

export interface WorkerCliRunnerOptions {
  /** Optional model gateway driver/pricing configuration for real native CLI execution */
  gatewayOptions?: Omit<ModelGatewayRegistryOptions, 'sandboxMode'>;
  /** Delay between chunks when explicit opt-in sandboxMode is requested (default: 15ms) */
  sandboxStepDelayMs?: number;
}

export interface RunCliTurnOptions {
  /**
   * Explicit opt-in sandbox flag from the job payload.
   * Defaults strictly to `false`: real BYOS native CLI / ACP drivers are ALWAYS used
   * unless `sandboxMode: true` is explicitly requested!
   */
  sandboxMode?: boolean;
  onChunk: (chunk: CliStreamChunk) => void;
  signal?: AbortSignal;
}

/**
 * Worker-side AI CLI Turn Runner.
 *
 * Strictly enforces T3 Code BYOS native CLI / ACP execution (`claude`, `codex`, `antigravity`, `acp`)
 * via `@dynamic/model-gateway`'s `ModelGatewayRegistry`.
 * - ZERO reverse-proxying, ZERO credential spoofing.
 * - Sandbox mode is completely isolated and ONLY invoked when `sandboxMode: true` is explicitly
 *   requested in the job payload.
 */
export class WorkerCliRunner {
  private readonly nativeRegistry: ModelGatewayRegistry;
  private readonly sandboxRegistry: ModelGatewayRegistry;
  private readonly activeJobControllers = new Map<string, AbortController>();
  private readonly sessionJobs = new Map<string, Set<string>>();

  constructor(options: WorkerCliRunnerOptions = {}) {
    this.nativeRegistry = new ModelGatewayRegistry({
      ...options.gatewayOptions,
      sandboxMode: false,
    });

    this.sandboxRegistry = new ModelGatewayRegistry({
      prices: options.gatewayOptions?.prices,
      sandboxMode: true,
      sandboxDriver:
        options.gatewayOptions?.sandboxDriver ??
        new SandboxCliDriver({
          stepDelayMs: options.sandboxStepDelayMs ?? 15,
          prices: options.gatewayOptions?.prices,
        }),
    });
  }

  async probeProviders(): Promise<Record<CliProviderKind, CliProviderCapabilities>> {
    return this.nativeRegistry.probeAll();
  }

  /**
   * Pre-warm a native provider's persistent background harness (e.g. `agy acp --stdio --disable-telemetry`)
   * so the first interactive turn avoids cold-start latency.
   */
  async prewarmProvider(provider: CliProviderKind): Promise<boolean> {
    return this.nativeRegistry.prewarmProvider(provider);
  }

  async runTurn(
    jobId: string,
    rawRequest: CliTurnRequest | (Omit<CliTurnRequest, 'provider' | 'sandbox'> & {
      provider?: CliProviderKind;
      sandbox?: CliTurnRequest['sandbox'];
    }),
    options: RunCliTurnOptions,
  ): Promise<CliTurnResult> {
    const provider = rawRequest.provider ?? resolveProviderForModel(rawRequest.model);
    const parsedRequest = CliTurnRequestSchema.parse({
      ...rawRequest,
      provider,
      sandbox: rawRequest.sandbox ?? 'workspace-write',
      cwd: path.resolve(rawRequest.cwd),
    });

    const controller = new AbortController();
    this.activeJobControllers.set(jobId, controller);

    let jobSet = this.sessionJobs.get(parsedRequest.sessionId);
    if (!jobSet) {
      jobSet = new Set<string>();
      this.sessionJobs.set(parsedRequest.sessionId, jobSet);
    }
    jobSet.add(jobId);

    const onExternalAbort = (): void => {
      controller.abort();
    };
    if (options.signal) {
      if (options.signal.aborted) {
        controller.abort();
      } else {
        options.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    try {
      const registry = options.sandboxMode === true ? this.sandboxRegistry : this.nativeRegistry;
      return await registry.runTurn(parsedRequest, options.onChunk, controller.signal);
    } finally {
      if (options.signal) {
        options.signal.removeEventListener('abort', onExternalAbort);
      }
      if (this.activeJobControllers.get(jobId) === controller) {
        this.activeJobControllers.delete(jobId);
      }
      const set = this.sessionJobs.get(parsedRequest.sessionId);
      if (set) {
        set.delete(jobId);
        if (set.size === 0) {
          this.sessionJobs.delete(parsedRequest.sessionId);
        }
      }
    }
  }

  steerSession(sessionId: string, input: CliSteerInput): Promise<boolean> {
    return this.nativeRegistry.steerSession(sessionId, input);
  }

  abortJob(jobId: string): boolean {
    const controller = this.activeJobControllers.get(jobId);
    if (!controller) return false;
    controller.abort();
    this.activeJobControllers.delete(jobId);
    return true;
  }

  abortSession(sessionId: string): boolean {
    const jobs = this.sessionJobs.get(sessionId);
    let abortedAny = false;
    if (jobs) {
      for (const jobId of Array.from(jobs)) {
        if (this.abortJob(jobId)) {
          abortedAny = true;
        }
      }
    }
    const nativeAborted = this.nativeRegistry.abortSession(sessionId);
    const sandboxAborted = this.sandboxRegistry.abortSession(sessionId);
    return abortedAny || nativeAborted || sandboxAborted;
  }

  abortAll(): void {
    for (const jobId of Array.from(this.activeJobControllers.keys())) {
      this.abortJob(jobId);
    }
  }

  /**
   * Abort all active turns and tear down warm pooled CLI processes across both registries.
   */
  dispose(): void {
    this.abortAll();
    this.nativeRegistry.dispose();
    this.sandboxRegistry.dispose();
  }
}
