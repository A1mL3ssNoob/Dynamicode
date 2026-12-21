import type { CliStreamChunk, PlanStep } from '@dynamic/protocol';

export interface NormalizedToolActivity {
  verb: string;
  arg: string;
}

export interface NormalizeToolInput {
  rawName?: string;
  kind?: string;
  title?: string;
  input?: unknown;
  locations?: unknown;
}

const SUBAGENT_TOOL_CALL_RE = /^[0-9a-f-]{36}:/i;

/**
 * Detect forwarded child subagent updates (e.g. `<uuid>:<toolCallId>`) so they do not
 * leak into the parent turn's tool list.
 */
export function isForwardedSubagentToolCall(toolCallId?: string): boolean {
  if (!toolCallId) return false;
  return SUBAGENT_TOOL_CALL_RE.test(toolCallId.trim());
}

/**
 * Unescape JSON-escaped quotes/backslashes, collapse newlines/whitespace into a single line,
 * and truncate cleanly.
 */
export function cleanSingleLineArg(raw: string, maxLen = 160): string {
  const unescaped = raw
    .replace(/\\r\\n|\\n|\\r|\\t/g, ' ')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (unescaped.length <= maxLen) return unescaped;
  return `${unescaped.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

/**
 * Map any provider tool name or ACP kind to a concise, standardized single-word verb.
 * NEVER places multi-line queries or verbose titles into `verb`.
 */
export function normalizeToolVerb(rawName?: string, kind?: string): string {
  const probe = `${rawName ?? ''} ${kind ?? ''}`.trim().toLowerCase();
  if (!probe) return 'Tool';

  if (/\b(web_?search|search_?web|google_?search|browse|bing)\b/.test(probe)) return 'Search';
  if (/\b(web_?fetch|fetch_?url|read_?url|read_?url_?content|http_?fetch|fetch)\b/.test(probe)) {
    return 'Fetch';
  }
  if (/\b(grep|grep_?search|ripgrep|rg|search_?code|code_?search|find_?in_?files)\b/.test(probe)) {
    return 'Grep';
  }
  if (/\b(glob|find_?by_?name|list_?dir|find_?files|list_?files|ls)\b/.test(probe)) {
    return 'Glob';
  }
  if (/\b(read_?file|view_?file|view_?file_?outline|view_?code_?item|open_?file|read|cat)\b/.test(probe)) {
    return 'Read';
  }
  if (/\b(write_?file|write_?to_?file|create_?file|write)\b/.test(probe)) {
    return 'Write';
  }
  if (/\b(edit|replace_?file_?content|multi_?replace|str_?replace|apply_?patch|patch|file_?change)\b/.test(probe)) {
    return 'Edit';
  }
  if (/\b(run_?command|command_?execution|command_?status|send_?command|bash|shell|exec|terminal|execute)\b/.test(probe)) {
    return 'Run';
  }
  if (/\b(mcp|mcp_?tool_?call)\b/.test(probe) || probe.startsWith('mcp__')) {
    return 'MCP';
  }
  if (/\bsearch\b/.test(probe)) return 'Search';

  return 'Tool';
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function isEmptyRecord(val: unknown): boolean {
  return isPlainRecord(val) && Object.keys(val).length === 0;
}

function firstNonEmptyString(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val;
    }
  }
  return undefined;
}

function extractLocationPath(locations: unknown): string | undefined {
  if (!Array.isArray(locations) || locations.length === 0) return undefined;
  const first = locations[0];
  if (typeof first === 'string' && first.trim()) return first;
  if (isPlainRecord(first)) {
    return firstNonEmptyString(first, ['path', 'Path', 'filePath', 'file_path', 'uri', 'Uri']);
  }
  return undefined;
}

function tryParseJsonObject(raw: string): Record<string, unknown> | undefined {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isPlainRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Extract a clean single-line argument from tool input (supporting Antigravity PascalCase,
 * Claude/Codex camelCase/snake_case, ACP locations, and MCP server/tool fields).
 * NEVER falls back to raw `JSON.stringify(obj)`.
 */
export function extractToolArg(
  input: unknown,
  locations?: unknown,
  titleFallback?: string,
): string {
  if (typeof input === 'string') {
    const parsedObj = tryParseJsonObject(input);
    if (parsedObj) {
      return extractToolArg(parsedObj, locations, titleFallback);
    }
    const cleaned = cleanSingleLineArg(input);
    if (cleaned) return cleaned;
  }

  if (isPlainRecord(input)) {
    // 1. Command execution fields (Antigravity PascalCase + standard camelCase/snake_case)
    const cmd = firstNonEmptyString(input, [
      'CommandLine',
      'commandLine',
      'command_line',
      'command',
      'Command',
      'cmd',
    ]);
    if (cmd) return cleanSingleLineArg(cmd);

    // 2. File / directory path fields
    const filePath = firstNonEmptyString(input, [
      'TargetFile',
      'AbsolutePath',
      'DirectoryPath',
      'SearchPath',
      'SearchDirectory',
      'file_path',
      'filePath',
      'path',
      'Path',
      'file',
      'filename',
      'uri',
    ]);
    if (filePath) return cleanSingleLineArg(filePath);

    // 3. ACP locations[0].path
    const locPath = extractLocationPath(locations ?? input.locations);
    if (locPath) return cleanSingleLineArg(locPath);

    // 4. Search / grep / glob query fields
    const query = firstNonEmptyString(input, [
      'Query',
      'query',
      'SearchTerm',
      'searchTerm',
      'Pattern',
      'pattern',
      'regex',
      'glob',
    ]);
    if (query) return cleanSingleLineArg(query);

    // 5. URL fields
    const url = firstNonEmptyString(input, ['Url', 'url', 'URL', 'href', 'uri']);
    if (url) return cleanSingleLineArg(url);

    // 6. MCP ServerName / ToolName / Arguments
    const serverName = firstNonEmptyString(input, ['ServerName', 'serverName', 'server_name']);
    const toolName = firstNonEmptyString(input, ['ToolName', 'toolName', 'tool_name', 'tool']);
    if (serverName || toolName) {
      const label = [serverName, toolName].filter(Boolean).join('/');
      const nestedArgs = input.Arguments ?? input.arguments ?? input.args;
      const nested = nestedArgs ? extractToolArg(nestedArgs) : '';
      return cleanSingleLineArg(nested ? `${label} ${nested}` : label);
    }

    // 7. Generic single readable string field fallback (NO raw JSON.stringify!)
    const readable = firstNonEmptyString(input, [
      'title',
      'Title',
      'name',
      'Name',
      'model',
      'Model',
      'description',
      'Description',
      'prompt',
      'Prompt',
      'text',
      'Text',
      'message',
      'Message',
    ]);
    if (readable) return cleanSingleLineArg(readable);
  }

  // Fallback to ACP locations if input had no recognized keys
  const locFallback = extractLocationPath(locations);
  if (locFallback) return cleanSingleLineArg(locFallback);

  // Fallback to cleaned title only if it adds detail beyond a bare verb word
  if (titleFallback && titleFallback.trim().length > 0) {
    const cleanedTitle = cleanSingleLineArg(titleFallback);
    const strippedVerb = normalizeToolVerb(cleanedTitle).toLowerCase();
    if (cleanedTitle.toLowerCase() !== strippedVerb && !/^[a-z_]+$/i.test(cleanedTitle)) {
      return cleanedTitle;
    }
  }

  return '';
}

/**
 * Normalize raw provider tool metadata into clean `{ verb, arg }`.
 */
export function normalizeToolActivity(params: NormalizeToolInput): NormalizedToolActivity {
  const inputObj = isPlainRecord(params.input) ? params.input : undefined;
  const hasMcpFields = Boolean(
    inputObj &&
      (inputObj.ServerName || inputObj.serverName || inputObj.ToolName || inputObj.toolName),
  );

  let verb = normalizeToolVerb(params.rawName, params.kind);
  if (verb === 'Tool' && hasMcpFields) {
    verb = 'MCP';
  }
  if (verb === 'Tool' && params.title) {
    // Infer verb from short title prefix without putting multi-line title into verb
    const shortHint = params.title.split(/[\r\n:]/)[0]?.slice(0, 40) ?? '';
    const inferred = normalizeToolVerb(shortHint, params.kind);
    if (inferred !== 'Tool') {
      verb = inferred;
    }
  }

  const arg = extractToolArg(params.input, params.locations, params.title);
  return { verb, arg };
}

/**
 * Detect Antigravity `update_steps` tool calls so they can be translated into `plan` chunks.
 */
export function isUpdateStepsTool(rawName?: string, title?: string): boolean {
  const probe = `${rawName ?? ''} ${title ?? ''}`.toLowerCase();
  return /\bupdate_?steps\b/.test(probe);
}

/**
 * Translate Antigravity `update_steps` payload into `PlanStep[]`.
 */
export function extractPlanStepsFromUpdateSteps(input: unknown): PlanStep[] {
  const obj = typeof input === 'string' ? tryParseJsonObject(input) : isPlainRecord(input) ? input : undefined;
  if (!obj) return [];

  const rawList =
    (Array.isArray(obj.steps) ? obj.steps : undefined) ??
    (Array.isArray(obj.Steps) ? obj.Steps : undefined) ??
    (Array.isArray(obj.items) ? obj.items : undefined) ??
    (Array.isArray(obj.todo_list) ? obj.todo_list : undefined);

  if (!rawList) return [];

  return rawList
    .filter((item): item is Record<string, unknown> => isPlainRecord(item))
    .map((item): PlanStep => {
      const text =
        firstNonEmptyString(item, ['step', 'Step', 'text', 'Text', 'content', 'Content', 'title', 'Title']) ??
        '';
      const rawStatus = String(item.status ?? item.Status ?? 'todo').toLowerCase();
      const status: PlanStep['status'] =
        rawStatus === 'done' || rawStatus === 'completed' || rawStatus === 'complete'
          ? 'done'
          : rawStatus === 'run' ||
              rawStatus === 'running' ||
              rawStatus === 'in_progress' ||
              rawStatus === 'in-progress'
            ? 'run'
            : 'todo';
      return { text: cleanSingleLineArg(text, 200), status };
    })
    .filter((s) => s.text.length > 0);
}

/**
 * Extract numeric exitCode from tool rawOutput (handling object or JSON-string output).
 * Used to detect non-zero exit codes on `run_command` even when ACP status is `completed`.
 */
export function extractToolExitCode(rawOutput: unknown): number | undefined {
  const obj =
    typeof rawOutput === 'string'
      ? tryParseJsonObject(rawOutput)
      : isPlainRecord(rawOutput)
        ? rawOutput
        : undefined;
  if (!obj) return undefined;

  for (const key of ['exitCode', 'exit_code', 'ExitCode', 'code']) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val;
    }
  }
  return undefined;
}

function formatToolOutputText(rawOutput: unknown, fallbackText: string): string {
  if (typeof rawOutput === 'string') return rawOutput;
  if (isPlainRecord(rawOutput)) {
    const direct = firstNonEmptyString(rawOutput, [
      'output',
      'Output',
      'stdout',
      'Stdout',
      'stderr',
      'Stderr',
      'content',
      'Content',
      'text',
      'Text',
      'result',
      'Result',
      'message',
      'Message',
    ]);
    if (direct) return direct;
  }
  return fallbackText;
}

interface TrackedAcpToolState {
  callId: string;
  rawName?: string;
  kind?: string;
  title?: string;
  input?: unknown;
  locations?: unknown;
  emittedStart: boolean;
  isPlanTool: boolean;
}

/**
 * Stateful per-turn ACP tool call tracker that merges `tool_call` + `tool_call_update`
 * without letting empty `{}` payloads overwrite earlier real arguments, filters out
 * forwarded subagent updates (`<uuid>:<id>`), translates `update_steps` into `plan` chunks,
 * and marks non-zero `exitCode` outputs as `ok: false`.
 */
export function createAcpToolStateTracker(): {
  handleToolCall: (update: Record<string, unknown>, fallbackText?: string) => CliStreamChunk[];
  handleToolCallUpdate: (update: Record<string, unknown>, fallbackText?: string) => CliStreamChunk[];
  reset: () => void;
} {
  const states = new Map<string, TrackedAcpToolState>();

  const mergeState = (update: Record<string, unknown>): TrackedAcpToolState | undefined => {
    const callId =
      (typeof update.toolCallId === 'string' && update.toolCallId) ||
      (typeof update.tool_use_id === 'string' && update.tool_use_id) ||
      (typeof update.id === 'string' && update.id) ||
      '';
    if (!callId || isForwardedSubagentToolCall(callId)) {
      return undefined;
    }

    const existing = states.get(callId) ?? {
      callId,
      emittedStart: false,
      isPlanTool: false,
    };

    const nextName =
      (typeof update.tool_name === 'string' && update.tool_name) ||
      (typeof update.name === 'string' && update.name) ||
      undefined;
    if (nextName) existing.rawName = nextName;

    if (typeof update.kind === 'string' && update.kind) {
      existing.kind = update.kind;
    }
    if (typeof update.title === 'string' && update.title.trim()) {
      existing.title = update.title;
    }

    const incomingInput = update.rawInput ?? update.input ?? update.args;
    if (incomingInput !== undefined && incomingInput !== null && !isEmptyRecord(incomingInput)) {
      if (isPlainRecord(existing.input) && isPlainRecord(incomingInput)) {
        existing.input = { ...existing.input, ...incomingInput };
      } else {
        existing.input = incomingInput;
      }
    }

    if (Array.isArray(update.locations) && update.locations.length > 0) {
      existing.locations = update.locations;
    }

    if (isUpdateStepsTool(existing.rawName, existing.title)) {
      existing.isPlanTool = true;
    }

    states.set(callId, existing);
    return existing;
  };

  return {
    handleToolCall(update: Record<string, unknown>): CliStreamChunk[] {
      const st = mergeState(update);
      if (!st) return [];

      if (st.isPlanTool) {
        const steps = extractPlanStepsFromUpdateSteps(st.input);
        return steps.length > 0 ? [{ kind: 'plan', items: steps }] : [];
      }

      const normalized = normalizeToolActivity({
        rawName: st.rawName,
        kind: st.kind,
        title: st.title,
        input: st.input,
        locations: st.locations,
      });
      st.emittedStart = true;
      return [
        {
          kind: 'tool_start',
          callId: st.callId,
          verb: normalized.verb,
          arg: normalized.arg,
        },
      ];
    },

    handleToolCallUpdate(update: Record<string, unknown>, fallbackText = ''): CliStreamChunk[] {
      const st = mergeState(update);
      if (!st) return [];

      if (st.isPlanTool) {
        const steps = extractPlanStepsFromUpdateSteps(st.input ?? update.rawOutput);
        return steps.length > 0 ? [{ kind: 'plan', items: steps }] : [];
      }

      const chunks: CliStreamChunk[] = [];
      const normalized = normalizeToolActivity({
        rawName: st.rawName,
        kind: st.kind,
        title: st.title,
        input: st.input,
        locations: st.locations,
      });

      if (!st.emittedStart) {
        st.emittedStart = true;
        chunks.push({
          kind: 'tool_start',
          callId: st.callId,
          verb: normalized.verb,
          arg: normalized.arg,
        });
      } else if (normalized.arg) {
        // Emit refined tool_start if we gained a real argument after an initially empty tool_call
        const incomingInput = update.rawInput ?? update.input ?? update.args;
        if (incomingInput !== undefined && !isEmptyRecord(incomingInput)) {
          chunks.push({
            kind: 'tool_start',
            callId: st.callId,
            verb: normalized.verb,
            arg: normalized.arg,
          });
        }
      }

      const status = typeof update.status === 'string' ? update.status.toLowerCase() : '';
      const outText = formatToolOutputText(update.rawOutput, fallbackText);
      const exitCode = extractToolExitCode(update.rawOutput);

      if (
        status === 'completed' ||
        status === 'failed' ||
        status === 'error' ||
        status === 'cancelled'
      ) {
        const ok =
          status === 'completed' &&
          update.is_error !== true &&
          (exitCode === undefined || exitCode === 0);
        chunks.push({
          kind: 'tool_end',
          callId: st.callId,
          meta: exitCode !== undefined ? `exit ${exitCode}` : undefined,
          out: outText ? outText.slice(0, 4000) : undefined,
          ok,
        });
        states.delete(st.callId);
      } else if (outText) {
        chunks.push({
          kind: 'tool_output',
          callId: st.callId,
          out: outText.slice(0, 4000),
        });
      }

      return chunks;
    },

    reset(): void {
      states.clear();
    },
  };
}
