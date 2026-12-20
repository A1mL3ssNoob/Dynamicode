import type {
  CliProviderAdapter,
  CliProviderCapabilities,
  CliStreamChunk,
  CliTurnRequest,
  CliTurnResult,
  ModelPrice,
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

export interface GeminiCliDriverOptions {
  binaryName?: string;
  prices?: Record<string, ModelPrice>;
}

export interface ParsedGeminiEvent {
  chunks: CliStreamChunk[];
  providerSessionId?: string;
  assistantText?: string;
  delta?: boolean;
  usage?: {
    input: number;
    cache: number;
    output: number;
  };
  errorMessage?: string;
}

/**
 * Pure parser for official Google Gemini CLI `--output-format stream-json` NDJSON events.
 */
export function parseGeminiStreamEvent(raw: unknown): ParsedGeminiEvent {
  const result: ParsedGeminiEvent = { chunks: [] };
  if (!raw || typeof raw !== 'object') return result;

  const event = raw as Record<string, unknown>;
  const type = typeof event.type === 'string' ? event.type : '';

  if (typeof event.session_id === 'string' && event.session_id) {
    result.providerSessionId = event.session_id;
  }

  if (type === 'init') {
    return result;
  }

  if (type === 'thought' || type === 'thinking') {
    const text =
      typeof event.content === 'string'
        ? event.content
        : typeof event.text === 'string'
          ? event.text
          : '';
    if (text) {
      result.chunks.push({ kind: 'thinking', text });
    }
    return result;
  }

  if (type === 'message') {
    const role = typeof event.role === 'string' ? event.role : 'assistant';
    if (role !== 'user') {
      const content =
        typeof event.content === 'string'
          ? event.content
          : typeof event.text === 'string'
            ? event.text
            : '';
      if (content) {
        const isDelta = event.delta === true;
        result.chunks.push({ kind: 'text', text: content, delta: isDelta });
        result.assistantText = content;
        result.delta = isDelta;
      }
    }
    return result;
  }

  if (type === 'tool_use') {
    const callId =
      typeof event.tool_id === 'string'
        ? event.tool_id
        : typeof event.id === 'string'
          ? event.id
          : `gemini-tool-${Date.now()}`;
    const verb =
      typeof event.tool_name === 'string'
        ? event.tool_name
        : typeof event.name === 'string'
          ? event.name
          : 'Tool';
    result.chunks.push({
      kind: 'tool_start',
      callId,
      verb,
      arg: summarizeToolArgs(event.parameters ?? event.args ?? event.input),
    });
    return result;
  }

  if (type === 'tool_result') {
    const callId =
      typeof event.tool_id === 'string'
        ? event.tool_id
        : typeof event.id === 'string'
          ? event.id
          : 'gemini-tool';
    const out =
      typeof event.output === 'string'
        ? event.output
        : typeof event.result === 'string'
          ? event.result
          : '';
    const ok = event.status !== 'error' && event.is_error !== true;
    result.chunks.push({
      kind: 'tool_end',
      callId,
      out: out.slice(0, 4000),
      ok,
    });
    return result;
  }

  if (type === 'error') {
    const msg =
      typeof event.message === 'string'
        ? event.message
        : typeof event.error === 'string'
          ? event.error
          : 'Gemini CLI error';
    result.errorMessage = msg;
    result.chunks.push({ kind: 'error', message: msg, code: 'GEMINI_ERROR' });
    return result;
  }

  if (type === 'result') {
    const stats =
      event.stats && typeof event.stats === 'object'
        ? (event.stats as Record<string, unknown>)
        : undefined;
    if (stats) {
      const input = Number(stats.input_tokens ?? stats.total_tokens ?? 0);
      const cache = Number(stats.cached ?? stats.cached_tokens ?? 0);
      const output = Number(stats.output_tokens ?? 0);
      if (input > 0 || output > 0) {
        result.usage = { input, cache, output };
      }
    }
    if (event.status === 'error') {
      const msg =
        typeof event.error === 'string' ? event.error : 'Gemini CLI returned error status';
      result.errorMessage = msg;
      result.chunks.push({ kind: 'error', message: msg, code: 'GEMINI_RESULT_ERROR' });
    }
  }

  return result;
}

export function buildGeminiCliArgs(req: CliTurnRequest): string[] {
  const prompt = composePromptWithContext(req, { includeSystemPrompt: true });
  const args: string[] = ['-p', prompt, '--output-format', 'stream-json'];

  const mappedModel = mapModelAliasToCliModel('gemini', req.model);
  if (mappedModel) {
    args.push('--model', mappedModel);
  }
  if (req.sandbox === 'workspace-write' || req.sandbox === 'read-only') {
    args.push('--sandbox');
  }
  if (req.resumeSessionId) {
    args.push('--resume', req.resumeSessionId);
  }

  return args;
}

/**
 * Official Google Gemini BYOS CLI adapter.
 * Spawns local `gemini -p <prompt> --output-format stream-json` with clean plain stdout fallback.
 */
export class GeminiCliDriver implements CliProviderAdapter {
  readonly provider = 'gemini' as const;
  private readonly binaryName: string;
  private readonly prices?: Record<string, ModelPrice>;

  constructor(options: GeminiCliDriverOptions = {}) {
    this.binaryName = options.binaryName ?? 'gemini';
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

    const args = buildGeminiCliArgs(req);
    const startMs = Date.now();
    let firstTokenMs: number | undefined;
    let providerSessionId: string | undefined;
    let streamedText = '';
    let errorMessage: string | undefined;
    let usageRaw: ParsedGeminiEvent['usage'];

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
          const parsed = parseGeminiStreamEvent(parsedJson);
          if (parsed.providerSessionId) {
            providerSessionId = parsed.providerSessionId;
          }
          if (parsed.usage) {
            usageRaw = parsed.usage;
          }
          if (parsed.errorMessage) {
            errorMessage = parsed.errorMessage;
          }
          for (const chunk of parsed.chunks) {
            if (!firstTokenMs && (chunk.kind === 'text' || chunk.kind === 'thinking')) {
              firstTokenMs = Date.now();
            }
            if (chunk.kind === 'text') {
              streamedText = chunk.delta ? streamedText + chunk.text : chunk.text;
            }
            onChunk(chunk);
          }
        } catch {
          // Clean stdout streaming fallback for non-JSON output
          if (!firstTokenMs) firstTokenMs = Date.now();
          streamedText += `${line}\n`;
          onChunk({ kind: 'text', text: `${line}\n`, delta: true });
        }
      };

      const splitter = createLineSplitter(handleLine);
      spawned.child.stdout?.on('data', (buf: Buffer) => splitter.push(buf));
      spawned.child.stderr?.on('data', (buf: Buffer) => {
        stderrChunks.push(buf.toString('utf8'));
      });
      spawned.child.stdin?.end();

      spawned.child.on('error', (err) => {
        spawned.dispose();
        const msg = `启动 gemini CLI 失败: ${err.message}`;
        onChunk({ kind: 'error', message: msg, code: 'SPAWN_ERROR' });
        resolve({ ok: false, text: streamedText, error: msg });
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
          resolve({ ok: false, text: streamedText, providerSessionId, exitCode, usage, error: msg });
          return;
        }

        if (spawned.wasTimedOut()) {
          const msg = `gemini CLI 执行超时 (${req.timeoutMs}ms)`;
          onChunk({ kind: 'error', message: msg, code: 'TIMEOUT' });
          onChunk({ kind: 'done', providerSessionId, exitCode });
          resolve({ ok: false, text: streamedText, providerSessionId, exitCode, usage, error: msg });
          return;
        }

        if (exitCode !== 0 && !errorMessage) {
          const stderrText = stderrChunks.join('').trim();
          errorMessage = stderrText || `gemini CLI exited with code ${exitCode}`;
          onChunk({ kind: 'error', message: errorMessage, code: 'NON_ZERO_EXIT' });
        }

        onChunk({ kind: 'done', providerSessionId, exitCode });
        resolve({
          ok: exitCode === 0 && !errorMessage,
          text: streamedText,
          providerSessionId,
          exitCode,
          usage,
          error: errorMessage,
        });
      });
    });
  }
}
