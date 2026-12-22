import type {
  CliProviderAdapter,
  CliProviderCapabilities,
  CliProviderKind,
  CliSteerInput,
  CliStreamChunk,
  CliTurnRequest,
  CliTurnResult,
  ModelDefinition,
  ModelPrice,
} from '@dynamic/protocol';
import { AcpCliDriver } from './acp-cli.js';
import { AntigravityCliDriver } from './antigravity-cli.js';
import { ClaudeCliDriver } from './claude-cli.js';
import { CodexCliDriver } from './codex-cli.js';
import { SandboxCliDriver } from './sandbox-driver.js';

export interface ManageableCliProviderAdapter extends CliProviderAdapter {
  updatePrices?: (prices: Record<string, ModelPrice>) => void;
  prewarm?: () => Promise<boolean>;
  /** Find the executable without launching it. Used on the turn path instead of `probe`. */
  locate?: () => Promise<string | undefined>;
  dispose?: () => void;
}

export interface ModelGatewayRegistryOptions {
  /** Explicit opt-in Sandbox/Demo mode. Defaults to false (NEVER silently fakes real CLIs). */
  sandboxMode?: boolean;
  /** Optional model pricing table for cost estimation */
  prices?: Record<string, ModelPrice>;
  /** Optional custom driver overrides */
  drivers?: Partial<Record<CliProviderKind, ManageableCliProviderAdapter>>;
  /** Optional custom sandbox driver instance */
  sandboxDriver?: SandboxCliDriver;
}

const PROVIDER_DISPLAY_CLI: Record<CliProviderKind, string> = {
  claude: 'claude',
  codex: 'codex',
  antigravity: 'agy',
  acp: 'acp (opencode)',
};

/**
 * Resolve which official native CLI provider handles a given model ID.
 */
/** Sees one model turn from start to end without being able to change it. */
export type TurnObserver = (
  request: Omit<Partial<CliTurnRequest>, 'sessionId' | 'model' | 'prompt'> &
    Pick<CliTurnRequest, 'sessionId' | 'model' | 'prompt'>,
) => {
  onChunk: (chunk: CliStreamChunk) => void;
  onEnd: (result: { ok: boolean; error?: string }) => void;
};

export function resolveProviderForModel(
  modelId: string,
  models?: ModelDefinition[],
): CliProviderKind {
  const lowered = modelId.trim().toLowerCase();

  const known = models?.find((m) => m.id.toLowerCase() === lowered);
  if (known) {
    if (known.vendor === 'antigravity' || known.vendor === 'google') return 'antigravity';
    if (known.vendor === 'anthropic') return 'claude';
    if (known.vendor === 'openai') return 'codex';
  }

  if (
    lowered.startsWith('antigravity/') ||
    lowered.startsWith('google/') ||
    lowered.startsWith('gemini') ||
    lowered === 'agy'
  ) {
    return 'antigravity';
  }

  if (
    lowered.startsWith('anthropic/') ||
    lowered === 'opus' ||
    lowered === 'sonnet' ||
    lowered === 'haiku' ||
    lowered.startsWith('claude')
  ) {
    return 'claude';
  }

  if (
    lowered.startsWith('openai/') ||
    lowered === 'codex' ||
    lowered.startsWith('gpt') ||
    lowered.startsWith('o1') ||
    lowered.startsWith('o3') ||
    lowered.startsWith('o4')
  ) {
    return 'codex';
  }

  return 'acp';
}

/**
 * Central registry managing official BYOS native CLI / ACP drivers and explicit opt-in Sandbox mode.
 *
 * Security & Architecture guarantee:
 * - When `sandboxMode` is `false` (the default), missing/uninstalled CLIs ALWAYS return an explicit
 *   actionable error (`CLI <name> 未安装或未登录`) and NEVER silently fall back to SandboxCliDriver.
 */
export class ModelGatewayRegistry {
  private readonly drivers: Map<CliProviderKind, ManageableCliProviderAdapter>;
  private readonly sandboxDriver: SandboxCliDriver;
  private readonly activeControllers = new Map<string, Set<AbortController>>();
  private sandboxMode: boolean;

  constructor(options: ModelGatewayRegistryOptions = {}) {
    this.sandboxMode = options.sandboxMode === true;
    this.sandboxDriver =
      options.sandboxDriver ?? new SandboxCliDriver({ prices: options.prices });

    this.drivers = new Map<CliProviderKind, ManageableCliProviderAdapter>([
      ['claude', options.drivers?.claude ?? new ClaudeCliDriver({ prices: options.prices })],
      ['codex', options.drivers?.codex ?? new CodexCliDriver({ prices: options.prices })],
      [
        'antigravity',
        options.drivers?.antigravity ?? new AntigravityCliDriver({ prices: options.prices }),
      ],
      ['acp', options.drivers?.acp ?? new AcpCliDriver({ prices: options.prices })],
    ]);
  }

  isSandboxMode(): boolean {
    return this.sandboxMode;
  }

  setSandboxMode(enabled: boolean): void {
    this.sandboxMode = enabled;
  }

  registerDriver(driver: ManageableCliProviderAdapter): void {
    this.drivers.set(driver.provider, driver);
  }

  getDriver(provider: CliProviderKind): ManageableCliProviderAdapter | undefined {
    return this.drivers.get(provider);
  }

  /**
   * Push refreshed OpenRouter / catalog pricing tables to all managed drivers.
   */
  updatePrices(prices: Record<string, ModelPrice>): void {
    this.sandboxDriver.updatePrices(prices);
    for (const driver of this.drivers.values()) {
      driver.updatePrices?.(prices);
    }
  }

  /**
   * Pre-warm a provider's persistent background harness (e.g. shared `agy acp --stdio` server)
   * so the user's first turn has zero cold-start latency.
   */
  async prewarmProvider(provider: CliProviderKind): Promise<boolean> {
    if (this.sandboxMode) return true;
    const driver = this.drivers.get(provider);
    if (!driver?.prewarm) return false;
    try {
      return await driver.prewarm();
    } catch {
      return false;
    }
  }

  /**
   * Tear down all warm pooled CLI processes and abort any lingering active turns
   * (call on Hub/Worker shutdown or in test cleanup).
   */
  dispose(): void {
    for (const controllers of this.activeControllers.values()) {
      for (const controller of controllers) {
        controller.abort();
      }
    }
    this.activeControllers.clear();
    this.sandboxDriver.dispose();
    for (const driver of this.drivers.values()) {
      driver.dispose?.();
    }
  }

  resolveDriver(
    request: Pick<CliTurnRequest, 'provider' | 'model'>,
    models?: ModelDefinition[],
  ): {
    provider: CliProviderKind;
    driver: CliProviderAdapter;
  } {
    const provider = request.provider ?? resolveProviderForModel(request.model, models);
    if (this.sandboxMode) {
      return { provider, driver: this.sandboxDriver };
    }
    const driver = this.drivers.get(provider);
    if (!driver) {
      throw new Error(`未注册模型驱动: ${provider}`);
    }
    return { provider, driver };
  }

  async probeProvider(provider: CliProviderKind): Promise<CliProviderCapabilities> {
    const driver = this.drivers.get(provider);
    if (!driver) {
      return {
        provider,
        installed: false,
        supportsStreaming: false,
        supportsResume: false,
        supportsAcp: provider === 'acp',
        defaultSandbox: 'workspace-write',
      };
    }
    return driver.probe();
  }

  async probeAll(): Promise<Record<CliProviderKind, CliProviderCapabilities>> {
    const kinds: CliProviderKind[] = ['claude', 'codex', 'antigravity', 'acp'];
    const entries = await Promise.all(
      kinds.map(async (k) => [k, await this.probeProvider(k)] as const),
    );
    return Object.fromEntries(entries) as Record<CliProviderKind, CliProviderCapabilities>;
  }

  abortSession(sessionId: string): boolean {
    const controllers = this.activeControllers.get(sessionId);
    if (!controllers || controllers.size === 0) return false;
    for (const controller of Array.from(controllers)) {
      controller.abort();
    }
    this.activeControllers.delete(sessionId);
    return true;
  }

  /** Passes a message to the turn running for this session. False when nothing took it. */
  async steerSession(sessionId: string, input: CliSteerInput): Promise<boolean> {
    if (this.sandboxMode || !this.activeControllers.has(sessionId)) return false;
    for (const driver of this.drivers.values()) {
      if (await driver.steer?.(sessionId, input)) return true;
    }
    return false;
  }

  turnObserver?: TurnObserver;

  async runTurn(
    request: CliTurnRequest,
    onChunk: (chunk: CliStreamChunk) => void,
    signal?: AbortSignal,
  ): Promise<CliTurnResult> {
    const turn = this.turnObserver?.(request);
    if (!turn) return this.runDriverTurn(request, onChunk, signal);
    try {
      const result = await this.runDriverTurn(
        request,
        (chunk) => {
          turn.onChunk(chunk);
          onChunk(chunk);
        },
        signal,
      );
      turn.onEnd(result);
      return result;
    } catch (err) {
      turn.onEnd({ ok: false, error: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  }

  private async runDriverTurn(
    request: CliTurnRequest,
    onChunk: (chunk: CliStreamChunk) => void,
    signal?: AbortSignal,
  ): Promise<CliTurnResult> {
    const provider = request.provider ?? resolveProviderForModel(request.model);

    // Track per-turn controller in a Set so concurrent turns on the same sessionId never overwrite/leak
    const internalController = new AbortController();
    let set = this.activeControllers.get(request.sessionId);
    if (!set) {
      set = new Set<AbortController>();
      this.activeControllers.set(request.sessionId, set);
    }
    set.add(internalController);

    const onExternalAbort = (): void => {
      internalController.abort();
    };
    if (signal) {
      if (signal.aborted) {
        internalController.abort();
      } else {
        signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    try {
      if (this.sandboxMode) {
        return await this.sandboxDriver.runTurn(
          { ...request, provider },
          onChunk,
          internalController.signal,
        );
      }

      const driver = this.drivers.get(provider);
      const cliLabel = PROVIDER_DISPLAY_CLI[provider];
      if (!driver) {
        const error = `CLI ${cliLabel} 未安装或未登录`;
        onChunk({ kind: 'error', message: error, code: 'CLI_UNAVAILABLE' });
        return { ok: false, text: '', error };
      }

      const installed = driver.locate
        ? Boolean(await driver.locate())
        : (await driver.probe()).installed;
      if (!installed) {
        const error = `CLI ${cliLabel} 未安装或未登录`;
        onChunk({ kind: 'error', message: error, code: 'CLI_UNAVAILABLE' });
        return { ok: false, text: '', error };
      }

      return await driver.runTurn({ ...request, provider }, onChunk, internalController.signal);
    } finally {
      if (signal) {
        signal.removeEventListener('abort', onExternalAbort);
      }
      const existing = this.activeControllers.get(request.sessionId);
      if (existing) {
        existing.delete(internalController);
        if (existing.size === 0) {
          this.activeControllers.delete(request.sessionId);
        }
      }
    }
  }
}
