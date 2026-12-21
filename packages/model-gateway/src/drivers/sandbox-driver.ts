import crypto from 'node:crypto';
import type {
  CliProviderAdapter,
  CliProviderCapabilities,
  CliProviderKind,
  CliStreamChunk,
  CliTurnRequest,
  CliTurnResult,
  ModelPrice,
} from '@dynamic/protocol';
import { calculateUsageCost, estimateTokens } from '../handoff.js';

export interface SandboxCliDriverOptions {
  provider?: CliProviderKind;
  /** Artificial delay in ms between streamed chunks (default: 35ms; set 0 for instant tests) */
  stepDelayMs?: number;
  prices?: Record<string, ModelPrice>;
}

function waitWithAbort(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal?.aborted);
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Explicit opt-in Sandbox / Demo CLI driver.
 * Clearly marked `sandbox = true` — NEVER silently substituted when a real official CLI is missing!
 * Replays realistic, structured multi-step CliStreamChunks for offline demos and tests.
 */
export class SandboxCliDriver implements CliProviderAdapter {
  readonly sandbox = true as const;
  readonly provider: CliProviderKind;
  private readonly stepDelayMs: number;
  private prices?: Record<string, ModelPrice>;

  constructor(options: SandboxCliDriverOptions = {}) {
    this.provider = options.provider ?? 'claude';
    this.stepDelayMs = options.stepDelayMs ?? 35;
    this.prices = options.prices;
  }

  updatePrices(prices: Record<string, ModelPrice>): void {
    this.prices = prices;
  }

  dispose(): void {
    // No external child processes to dispose
  }

  async probe(): Promise<CliProviderCapabilities> {
    return {
      provider: this.provider,
      installed: true,
      version: 'sandbox-1.0.0',
      binaryPath: 'sandbox://opt-in',
      supportsStreaming: true,
      supportsResume: true,
      supportsAcp: false,
      defaultSandbox: 'workspace-write',
    };
  }

  async runTurn(
    req: CliTurnRequest,
    onChunk: (chunk: CliStreamChunk) => void,
    signal?: AbortSignal,
  ): Promise<CliTurnResult> {
    const startMs = Date.now();
    const providerSessionId =
      req.resumeSessionId ?? `sandbox-${req.sessionId}-${crypto.randomBytes(3).toString('hex')}`;
    const callReadId = `sb-read-${crypto.randomBytes(2).toString('hex')}`;
    const callEditId = `sb-edit-${crypto.randomBytes(2).toString('hex')}`;
    const shortPrompt = req.prompt.trim().slice(0, 80) || '执行任务';

    const handoffNote = req.handoffPacket
      ? `（已载入交接包 ${req.handoffPacket.id}，约束 ${req.handoffPacket.lockedDecisions.length} 条）`
      : '';

    const diffLines = [
      { kind: 'ctx' as const, line: 12, code: '  const config = resolveWorkspaceConfig(cwd);' },
      { kind: 'del' as const, line: 13, code: '  const ready = false;' },
      { kind: 'add' as const, line: 13, code: '  const ready = validateWorkspaceState(config);' },
      { kind: 'add' as const, line: 14, code: '  return { ready, updatedAt: Date.now() };' },
    ];

    const assistantReply = [
      `[Sandbox 演示模式 · ${req.model}] 已按请求「${shortPrompt}」完成模拟执行${handoffNote}。`,
      `· 检查了工作目录 \`${req.cwd}\` 中的相关模块并应用了示例改动。`,
      `· 本次响应由显式开启的 SandboxCliDriver 生成，未调用外部网络或真实 CLI。`,
    ].join('\n');

    const inputTokens = Math.max(1200, estimateTokens(req.prompt) * 8 + 1800);
    const cacheTokens = Math.round(inputTokens * 0.72);
    const outputTokens = Math.max(180, estimateTokens(assistantReply) * 3);
    const ttft = 0.28;
    const tps = 96;
    const cost = calculateUsageCost(inputTokens, cacheTokens, outputTokens, this.prices?.[req.model]);

    const steps: CliStreamChunk[] = [
      {
        kind: 'thinking',
        secs: 1.2,
        text: `正在分析请求「${shortPrompt}」${handoffNote}，规划读取文件与最小修改步骤。`,
      },
      {
        kind: 'plan',
        items: [
          { text: '读取目标文件并确认上下文', status: 'done' },
          { text: '应用最小化结构改动并生成 diff', status: 'run' },
          { text: '输出简洁结论与用量统计', status: 'todo' },
        ],
      },
      {
        kind: 'tool_start',
        callId: callReadId,
        verb: 'Read',
        arg: 'src/index.ts',
      },
      {
        kind: 'tool_output',
        callId: callReadId,
        out: '已读取 42 行代码，定位目标函数入口。',
      },
      {
        kind: 'tool_end',
        callId: callReadId,
        meta: '42 lines',
        ok: true,
      },
      {
        kind: 'tool_start',
        callId: callEditId,
        verb: 'Edit',
        arg: 'src/index.ts',
      },
      {
        kind: 'tool_end',
        callId: callEditId,
        meta: '+2 −1',
        diff: diffLines,
        ok: true,
      },
      {
        kind: 'diff',
        file: 'src/index.ts',
        meta: '+2 −1',
        lines: diffLines,
      },
      {
        kind: 'text',
        text: assistantReply,
        delta: false,
      },
      {
        kind: 'usage',
        input: inputTokens,
        cache: cacheTokens,
        output: outputTokens,
        ttft,
        tps,
        cost: Number(cost.toFixed(6)),
      },
    ];

    for (const chunk of steps) {
      const keepGoing = await waitWithAbort(this.stepDelayMs, signal);
      if (!keepGoing) {
        const error = '任务已取消';
        onChunk({ kind: 'error', message: error, code: 'ABORTED' });
        onChunk({ kind: 'done', providerSessionId, exitCode: 130 });
        return {
          ok: false,
          text: '',
          providerSessionId,
          exitCode: 130,
          error,
        };
      }
      onChunk(chunk);
    }

    const dur = Math.max(0.01, (Date.now() - startMs) / 1000);
    onChunk({ kind: 'done', providerSessionId, exitCode: 0 });

    return {
      ok: true,
      text: assistantReply,
      providerSessionId,
      exitCode: 0,
      usage: {
        input: inputTokens,
        cache: cacheTokens,
        output: outputTokens,
        ttft,
        tps,
        dur: Number(dur.toFixed(3)),
        cost: Number(cost.toFixed(6)),
      },
    };
  }
}
