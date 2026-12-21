import type {
  CliProviderAdapter,
  CliProviderCapabilities,
  CliStreamChunk,
  CliTurnRequest,
  CliTurnResult,
  ModelPrice,
  PlanStep,
} from '@dynamic/protocol';
import { detectCli } from '../cli-detector.js';
import {
  buildUsageSummary,
  composePromptWithContext,
  createLineSplitter,
  mapModelAliasToCliModel,
  spawnCliProcess,
  summarizeToolArgs,
} from './process-utils.js';

export interface CodexCliDriverOptions {
  binaryName?: string;
  prices?: Record<string, ModelPrice>;
}

export interface ParsedCodexEvent {
  chunks: CliStreamChunk[];
  providerSessionId?: string;
  assistantText?: string;
  usage?: {
    input: number;
    cache: number;
    output: number;
  };
  errorMessage?: string;
}

/**
 * Pure parser for official OpenAI Codex CLI `codex exec --json` JSONL stream events.
 */
export function parseCodexStreamEvent(raw: unknown): ParsedCodexEvent {
  const result: ParsedCodexEvent = { chunks: [] };
  if (!raw || typeof raw !== 'object') return result;

  const event = raw as Record<string, unknown>;
  const type = typeof event.type === 'string' ? event.type : '';

  if (type === 'thread.started' && typeof event.thread_id === 'string') {
    result.providerSessionId = event.thread_id;
    return result;
  }

  if (
    (type === 'item.started' || type === 'item.updated' || type === 'item.completed') &&
    event.item &&
    typeof event.item === 'object'
  ) {
    const item = event.item as Record<string, unknown>;
    const itemType = typeof item.type === 'string' ? item.type : '';
    const callId = typeof item.id === 'string' && item.id ? item.id : `codex-${Date.now()}`;

    if (itemType === 'reasoning' && typeof item.text === 'string' && item.text.trim().length > 0) {
      result.chunks.push({ kind: 'thinking', text: item.text });
      return result;
    }

    if (itemType === 'agent_message' && typeof item.text === 'string') {
      if (type === 'item.completed' || type === 'item.updated') {
        result.chunks.push({ kind: 'text', text: item.text, delta: false });
        result.assistantText = item.text;
      }
      return result;
    }

    if (itemType === 'command_execution') {
      const command = typeof item.command === 'string' ? item.command : '';
      const out = typeof item.aggregated_output === 'string' ? item.aggregated_output : undefined;
      const exitCode = typeof item.exit_code === 'number' ? item.exit_code : undefined;

      if (type === 'item.started') {
        result.chunks.push({ kind: 'tool_start', callId, verb: 'Run', arg: command });
      } else if (type === 'item.updated' && out) {
        result.chunks.push({ kind: 'tool_output', callId, out: out.slice(0, 4000) });
      } else if (type === 'item.completed') {
        result.chunks.push({
          kind: 'tool_end',
          callId,
          meta: exitCode !== undefined ? `exit ${exitCode}` : undefined,
          out: out?.slice(0, 4000),
          ok: exitCode === undefined ? item.status !== 'failed' : exitCode === 0,
        });
      }
      return result;
    }

    if (itemType === 'file_change') {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const firstPath =
        changes[0] && typeof changes[0] === 'object' && 'path' in changes[0]
          ? String((changes[0] as { path?: unknown }).path ?? '')
          : 'workspace';
      if (type === 'item.started') {
        result.chunks.push({ kind: 'tool_start', callId, verb: 'Edit', arg: firstPath });
      } else if (type === 'item.completed') {
        result.chunks.push({
          kind: 'tool_end',
          callId,
          meta: `${changes.length || 1} file(s)`,
          ok: item.status !== 'failed',
        });
      }
      return result;
    }

    if (itemType === 'mcp_tool_call') {
      const toolName =
        typeof item.tool === 'string'
          ? item.tool
          : typeof item.name === 'string'
            ? item.name
            : 'MCP';
      if (type === 'item.started') {
        result.chunks.push({
          kind: 'tool_start',
          callId,
          verb: toolName,
          arg: summarizeToolArgs(item.arguments),
        });
      } else if (type === 'item.completed') {
        result.chunks.push({
          kind: 'tool_end',
          callId,
          out: typeof item.result === 'string' ? item.result.slice(0, 4000) : undefined,
          ok: item.status !== 'failed',
        });
      }
      return result;
    }

    if (itemType === 'todo_list' && Array.isArray(item.items)) {
      const planItems: PlanStep[] = item.items
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((x) => ({
          text: String(x.text ?? ''),
          status: x.completed === true ? 'done' : x.in_progress === true ? 'run' : 'todo',
        }));
      if (planItems.length > 0) {
        result.chunks.push({ kind: 'plan', items: planItems });
      }
      return result;
    }
  }

  if (type === 'turn.completed' && event.usage && typeof event.usage === 'object') {
    const u = event.usage as Record<string, unknown>;
    const input = Number(u.input_tokens ?? 0);
    const cache = Number(u.cached_input_tokens ?? 0);
    const output = Number(u.output_tokens ?? 0);
    result.usage = { input, cache, output };
    return result;
  }

  if (type === 'turn.failed' || type === 'error') {
    const errObj =
      event.error && typeof event.error === 'object'
        ? (event.error as Record<string, unknown>)
        : undefined;
    const msg =
      (typeof event.message === 'string' && event.message) ||
      (typeof errObj?.message === 'string' && errObj.message) ||
      'Codex CLI turn failed';
    result.errorMessage = msg;
    result.chunks.push({ kind: 'error', message: msg, code: 'CODEX_TURN_ERROR' });
  }

  return result;
}

export function buildCodexCliArgs(
  req: CliTurnRequest,
  useStdinPrompt = false,
): { args: string[]; stdinPrompt?: string } {
  const fullPrompt = composePromptWithContext(req, { includeSystemPrompt: true });
  const args: string[] = ['exec', '--json', '--cd', req.cwd];

  const mappedModel = mapModelAliasToCliModel('codex', req.model);
  if (mappedModel) {
    args.push('--model', mappedModel);
  }
  if (req.effort && req.effort !== 'none') {
    const codexEffort = req.effort === 'max' ? 'xhigh' : req.effort;
    args.push('-c', `model_reasoning_effort=${codexEffort}`);
  }
  if (req.sandbox !== 'none') {
    args.push('--sandbox', req.sandbox);
  }

  if (useStdinPrompt || fullPrompt.length > 6000) {
    args.push('-');
    return { args, stdinPrompt: fullPrompt };
  }

  args.push(fullPrompt);
  return { args };
}

/**
 * Official OpenAI Codex BYOS CLI adapter.
 * Spawns local `codex exec --json` as a child process and streams structured CliStreamChunks.
 */
export class CodexCliDriver implements CliProviderAdapter {
  readonly provider = 'codex' as const;
  private readonly binaryName: string;
  private readonly prices?: Record<string, ModelPrice>;

  constructor(options: CodexCliDriverOptions = {}) {
    this.binaryName = options.binaryName ?? 'codex';
    this.prices = options.prices;
  }

  async probe(): Promise<CliProviderCapabilities> {
    const detected = await detectCli(this.binaryName);
    return {
      provider: this.provider,
      installed: detected.installed,
      version: detected.version,
      binaryPath: detected.binaryPath,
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
    const caps = await this.probe();
    if (!caps.installed || !caps.binaryPath) {
      const error = `CLI ${this.binaryName} 未安装或未登录`;
      onChunk({ kind: 'error', message: error, code: 'CLI_UNAVAILABLE' });
      return { ok: false, text: '', error };
    }

    const { args, stdinPrompt } = buildCodexCliArgs(req);
    const startMs = Date.now();
    let firstTokenMs: number | undefined;
    let providerSessionId: string | undefined;
    let finalText = '';
    let errorMessage: string | undefined;
    let usageRaw: ParsedCodexEvent['usage'];

    const spawned = spawnCliProcess(caps.binaryPath, args, {
      cwd: req.cwd,
      env: req.env,
      signal,
      timeoutMs: req.timeoutMs,
    });

    const stderrChunks: string[] = [];

    return new Promise<CliTurnResult>((resolve) => {
      const handleLine = (line: string): void => {
        const trimmed = line.trim();
        if (!trimmed) return;
        try {
          const parsedJson: unknown = JSON.parse(trimmed);
          const parsed = parseCodexStreamEvent(parsedJson);
          if (parsed.providerSessionId) {
            providerSessionId = parsed.providerSessionId;
          }
          if (parsed.usage) {
            usageRaw = parsed.usage;
          }
          if (parsed.errorMessage) {
            errorMessage = parsed.errorMessage;
          }
          if (parsed.assistantText) {
            finalText = parsed.assistantText;
          }
          for (const chunk of parsed.chunks) {
            if (!firstTokenMs && (chunk.kind === 'text' || chunk.kind === 'thinking')) {
              firstTokenMs = Date.now();
            }
            onChunk(chunk);
          }
        } catch {
          if (!firstTokenMs) firstTokenMs = Date.now();
          finalText += `${trimmed}\n`;
          onChunk({ kind: 'text', text: `${trimmed}\n`, delta: true });
        }
      };

      const splitter = createLineSplitter(handleLine);
      spawned.child.stdout?.on('data', (buf: Buffer) => splitter.push(buf));
      spawned.child.stderr?.on('data', (buf: Buffer) => {
        stderrChunks.push(buf.toString('utf8'));
      });

      if (stdinPrompt !== undefined) {
        spawned.child.stdin?.write(stdinPrompt, 'utf8');
      }
      spawned.child.stdin?.end();

      spawned.child.on('error', (err) => {
        spawned.dispose();
        const msg = `启动 codex CLI 失败: ${err.message}`;
        onChunk({ kind: 'error', message: msg, code: 'SPAWN_ERROR' });
        resolve({ ok: false, text: finalText, error: msg });
      });

      spawned.child.on('close', (code) => {
        splitter.flush();
        spawned.dispose();
        const endMs = Date.now();
        const exitCode = typeof code === 'number' ? code : 1;

        const usage = usageRaw
          ? buildUsageSummary({
              startMs,
              firstTokenMs,
              endMs,
              input: usageRaw.input,
              cache: usageRaw.cache,
              output: usageRaw.output,
              price: this.prices?.[req.model],
            })
          : undefined;

        if (usage) {
          onChunk({
            kind: 'usage',
            input: usage.input,
            cache: usage.cache,
            output: usage.output,
            ttft: usage.ttft,
            tps: usage.tps,
            cost: usage.cost,
          });
        }

        if (spawned.wasAborted()) {
          const msg = '任务已取消';
          onChunk({ kind: 'error', message: msg, code: 'ABORTED' });
          onChunk({ kind: 'done', providerSessionId, exitCode });
          resolve({ ok: false, text: finalText, providerSessionId, exitCode, usage, error: msg });
          return;
        }

        if (spawned.wasTimedOut()) {
          const msg = `codex CLI 执行超时 (${req.timeoutMs}ms)`;
          onChunk({ kind: 'error', message: msg, code: 'TIMEOUT' });
          onChunk({ kind: 'done', providerSessionId, exitCode });
          resolve({ ok: false, text: finalText, providerSessionId, exitCode, usage, error: msg });
          return;
        }

        if (exitCode !== 0 && !errorMessage) {
          const stderrText = stderrChunks.join('').trim();
          errorMessage = stderrText || `codex CLI exited with code ${exitCode}`;
          onChunk({ kind: 'error', message: errorMessage, code: 'NON_ZERO_EXIT' });
        }

        onChunk({ kind: 'done', providerSessionId, exitCode });
        resolve({
          ok: exitCode === 0 && !errorMessage,
          text: finalText,
          providerSessionId,
          exitCode,
          usage,
          error: errorMessage,
        });
      });
    });
  }
}
