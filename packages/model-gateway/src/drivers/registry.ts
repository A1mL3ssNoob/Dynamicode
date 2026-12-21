import type {
  CliProviderAdapter,
  CliProviderCapabilities,
  CliProviderKind,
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

export interface ModelGatewayRegistryOptions {
  /** Explicit opt-in Sandbox/Demo mode. Defaults to false (NEVER silently fakes real CLIs). */
  sandboxMode?: boolean;
  /** Optional model pricing table for cost estimation */
  prices?: Record<string, ModelPrice>;
  /** Optional custom driver overrides */
  drivers?: Partial<Record<CliProviderKind, CliProviderAdapter>>;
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
  private readonly drivers: Map<CliProviderKind, CliProviderAdapter>;
  private readonly sandboxDriver: SandboxCliDriver;
  private readonly activeControllers = new Map<string, AbortController>();
  private sandboxMode: boolean;

  constructor(options: ModelGatewayRegistryOptions = {}) {
    this.sandboxMode = options.sandboxMode === true;
    this.sandboxDriver =
      options.sandboxDriver ?? new SandboxCliDriver({ prices: options.prices });

    this.drivers = new Map<CliProviderKind, CliProviderAdapter>([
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

  registerDriver(driver: CliProviderAdapter): void {
    this.drivers.set(driver.provider, driver);
  }

  getDriver(provider: CliProviderKind): CliProviderAdapter | undefined {
    return this.drivers.get(provider);
  }

  resolveDriver(request: Pick<CliTurnRequest, 'provider' | 'model'>, models?: ModelDefinition[]): {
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
    const controller = this.activeControllers.get(sessionId);
    if (!controller) return false;
    controller.abort();
    this.activeControllers.delete(sessionId);
    return true;
  }

  async runTurn(
    request: CliTurnRequest,
    onChunk: (chunk: CliStreamChunk) => void,
    signal?: AbortSignal,
  ): Promise<CliTurnResult> {
    const provider = request.provider ?? resolveProviderForModel(request.model);

    // Combine external AbortSignal with internal session abort controller
    const internalController = new AbortController();
    this.activeControllers.set(request.sessionId, internalController);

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
      // Explicit opt-in Sandbox / Demo mode
      if (this.sandboxMode) {
        return await this.sandboxDriver.runTurn(
          { ...request, provider },
          onChunk,
          internalController.signal,
        );
      }

      // Real native CLI / ACP path — NEVER silently fake when unavailable
      const driver = this.drivers.get(provider);
      const cliLabel = PROVIDER_DISPLAY_CLI[provider];
      if (!driver) {
        const error = `CLI ${cliLabel} 未安装或未登录`;
        onChunk({ kind: 'error', message: error, code: 'CLI_UNAVAILABLE' });
        return { ok: false, text: '', error };
      }

      const caps = await driver.probe();
      if (!caps.installed) {
        const error = `CLI ${cliLabel} 未安装或未登录`;
        onChunk({ kind: 'error', message: error, code: 'CLI_UNAVAILABLE' });
        return { ok: false, text: '', error };
      }

      return await driver.runTurn({ ...request, provider }, onChunk, internalController.signal);
    } finally {
      if (signal) {
        signal.removeEventListener('abort', onExternalAbort);
      }
      if (this.activeControllers.get(request.sessionId) === internalController) {
        this.activeControllers.delete(request.sessionId);
      }
    }
  }
}
