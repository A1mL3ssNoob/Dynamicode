import crypto from 'node:crypto';
import type { TurnObserver } from '@dynamic/model-gateway';
import type { CliStreamChunk } from '@dynamic/protocol';
import type { TraceRecorder } from './trace.js';

/** Long enough for whole prompts and replies: judging a prompt needs all of it. */
const FULL_TEXT = { maxString: 100_000, maxItems: 2_000 };
const MAX_TOOL_OUTPUT = 4_000;

interface Step {
  /** Milliseconds since the prompt was sent */
  ms: number;
  think?: string;
  say?: string;
  tool?: string;
  arg?: string;
  out?: string;
  ok?: boolean;
  plan?: unknown;
  diff?: string;
  error?: string;
}

const clip = (text: string): string =>
  text.length > MAX_TOOL_OUTPUT ? `${text.slice(0, MAX_TOOL_OUTPUT)}…(共 ${text.length} 字)` : text;

/**
 * Records every model turn in full: system prompt, what was sent, and each thought, tool call and
 * reply in order. This is what shows whether the prompts make the agents behave as intended.
 */
export function createAgentTurnTracer(trace: TraceRecorder): TurnObserver {
  const writtenSystemPrompts = new Set<string>();

  return (request) => {
    const turn = crypto.randomUUID().slice(0, 8);
    const startedAt = Date.now();
    const steps: Step[] = [];
    const toolSteps = new Map<string, Step>();
    let usage: unknown;
    let newProviderSession = false;

    // The system prompt repeats on every turn: store each version once a day and refer to it
    const { systemPrompt, prompt, attachments, ...settings } = request;
    let system: string | undefined;
    if (systemPrompt) {
      system = crypto.createHash('sha256').update(systemPrompt).digest('hex').slice(0, 10);
      const key = `${new Date().toDateString()} ${system}`;
      if (trace.enabled && !writtenSystemPrompts.has(key)) {
        writtenSystemPrompts.add(key);
        trace.write('hub', 'agent.system', { system, text: systemPrompt }, { limits: FULL_TEXT });
      }
    }
    trace.write(
      'hub',
      'agent.start',
      { turn, ...settings, system, prompt, attachments: attachments?.map((a) => a.name) },
      { limits: FULL_TEXT },
    );

    const add = (step: Omit<Step, 'ms'>): Step => {
      const full = { ms: Date.now() - startedAt, ...step };
      steps.push(full);
      return full;
    };
    const onChunk = (chunk: CliStreamChunk): void => {
      const last = steps.at(-1);
      switch (chunk.kind) {
        case 'status':
          newProviderSession = true;
          break;
        case 'thinking':
          if (last?.think !== undefined) last.think += chunk.text;
          else add({ think: chunk.text });
          break;
        case 'text':
          if (last?.say !== undefined) last.say += chunk.text;
          else add({ say: chunk.text });
          break;
        case 'tool_start':
          toolSteps.set(chunk.callId, add({ tool: chunk.verb, arg: chunk.arg }));
          break;
        case 'tool_output':
        case 'tool_end': {
          const step = toolSteps.get(chunk.callId);
          if (!step) break;
          if (chunk.out) step.out = clip(chunk.kind === 'tool_end' ? chunk.out : `${step.out ?? ''}${chunk.out}`);
          if (chunk.kind === 'tool_end') step.ok = chunk.ok;
          break;
        }
        case 'plan':
          add({ plan: chunk.items });
          break;
        case 'diff':
          add({ diff: chunk.file });
          break;
        case 'usage':
          usage = chunk;
          break;
        case 'error':
          add({ error: chunk.message });
          break;
        case 'done':
          break;
      }
    };

    return {
      onChunk,
      onEnd: (result) => {
        trace.write(
          'hub',
          'agent.end',
          {
            turn,
            sessionId: request.sessionId,
            ok: result.ok,
            ...(result.error ? { error: result.error } : {}),
            ms: Date.now() - startedAt,
            ...(newProviderSession ? { newProviderSession } : {}),
            usage,
            steps,
          },
          { limits: FULL_TEXT },
        );
      },
    };
  };
}
