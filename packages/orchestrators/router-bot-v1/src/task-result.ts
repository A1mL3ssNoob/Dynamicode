import { z } from 'zod';

/**
 * How a worker reports the end of its task. A turn that merely ended says nothing about whether the
 * work was done, so the worker states it and Dynamicode checks the claim against the files.
 */
export const TaskResultSchema = z.object({
  status: z.enum(['done', 'no_change', 'blocked']),
  summary: z.string(),
});
export type TaskResult = z.infer<typeof TaskResultSchema>;

const RESULT_TAG = /<task_result>\s*([\s\S]*?)\s*<\/task_result>/gi;

/**
 * JSON written by a model: may sit in a code fence and may hold real line breaks inside strings,
 * which JSON.parse rejects. Returns undefined when it still can't be read.
 */
export function parseModelJson(raw: string): unknown {
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(raw.trim());
  const text = (fenced ? fenced[1] : raw).trim();
  try {
    return JSON.parse(text);
  } catch {
    let inString = false;
    let out = '';
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inString && ch === '\\') {
        out += ch + (text[++i] ?? '');
        continue;
      }
      if (ch === '"') inString = !inString;
      if (inString && ch === '\n') out += '\\n';
      else if (inString && ch === '\r') continue;
      else if (inString && ch === '\t') out += '\\t';
      else out += ch;
    }
    try {
      return JSON.parse(out);
    } catch {
      return undefined;
    }
  }
}

/** Takes the report out of what the worker said; the last one counts. */
export function parseTaskResult(text: string): { text: string; result?: TaskResult } {
  let result: TaskResult | undefined;
  for (const match of text.matchAll(RESULT_TAG)) {
    const parsed = TaskResultSchema.safeParse(parseModelJson(match[1]));
    if (parsed.success) result = parsed.data;
  }
  return { text: stripTaskResult(text), ...(result ? { result } : {}) };
}

export function stripTaskResult(text: string): string {
  return text.replace(RESULT_TAG, '').trim();
}
