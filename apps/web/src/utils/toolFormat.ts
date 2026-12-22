export interface FormattedToolDisplay {
  verb: string;
  arg: string;
  fullArg: string;
}

const KNOWN_TOOL_VERBS: Record<string, string> = {
  websearch: 'Search',
  web_search: 'Search',
  search_web: 'Search',
  search: 'Search',
  webfetch: 'Fetch',
  web_fetch: 'Fetch',
  fetch: 'Fetch',
  bash: 'Run',
  run_command: 'Run',
  shell: 'Run',
  exec: 'Run',
  terminal: 'Run',
  run: 'Run',
  read_file: 'Read',
  read: 'Read',
  view_file: 'Read',
  edit_file: 'Edit',
  edit: 'Edit',
  multiedit: 'Edit',
  patch: 'Edit',
  write_file: 'Write',
  write: 'Write',
  create_file: 'Write',
  grep_search: 'Grep',
  grep: 'Grep',
  ripgrep: 'Grep',
  find_by_name: 'Glob',
  glob: 'Glob',
  list_dir: 'List',
  ls: 'List',
  todowrite: 'Plan',
  task: 'Agent',
};

function unescapeString(input: string): string {
  // `C:\tasks` holds a folder, not a tab
  if (/\b[A-Za-z]:\\/.test(input)) return input.replace(/\\"/g, '"');
  return input
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, ' ')
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'")
    .replace(/\\\\/g, '\\');
}

function stripJsonWrapper(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        const priorityKeys = [
          'command',
          'cmd',
          'query',
          'q',
          'path',
          'file_path',
          'filePath',
          'url',
          'pattern',
          'prompt',
          'description',
        ];
        for (const k of priorityKeys) {
          const val = obj[k];
          if (typeof val === 'string' && val.trim()) {
            return val.trim();
          }
        }
        const pairs = Object.entries(obj)
          .filter(([, v]) => v !== undefined && v !== null && v !== '')
          .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
        if (pairs.length > 0) return pairs.join(', ');
      }
      if (Array.isArray(parsed)) {
        return parsed
          .map((item) => (typeof item === 'string' ? item : JSON.stringify(item)))
          .join(', ');
      }
    } catch {
      // Fall through to gentle punctuation cleanup for truncated JSON snippets
      const inner = trimmed
        .replace(/^\{+|\}+$/g, '')
        .replace(/^\[+|\]+$/g, '')
        .replace(/"([a-zA-Z0-9_]+)"\s*:\s*/g, '$1: ')
        .trim();
      return inner;
    }
  }
  return trimmed;
}

function normalizeKnownVerb(rawVerb: string): string | null {
  const trimmed = rawVerb.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower in KNOWN_TOOL_VERBS) return KNOWN_TOOL_VERBS[lower];
  if (lower.startsWith('mcp__')) return 'MCP';
  return null;
}

function inferConciseVerb(text: string): string {
  const lower = text.toLowerCase();
  if (/\b(search|query|find|lookup|google|web)\b|搜索|查找/.test(lower)) return 'Search';
  if (/\b(fetch|curl|http|url|browse)\b|抓取|打开网页/.test(lower)) return 'Fetch';
  if (/\b(read|open|cat|view|inspect)\b|读取|查看/.test(lower)) return 'Read';
  if (/\b(edit|patch|replace|update|modify)\b|修改|编辑/.test(lower)) return 'Edit';
  if (/\b(write|create|save)\b|写入|创建/.test(lower)) return 'Write';
  if (/\b(grep|rg)\b/.test(lower)) return 'Grep';
  if (/\b(glob|list|ls|dir)\b/.test(lower)) return 'Glob';
  if (/\b(run|exec|bash|cmd|shell|pnpm|npm|git|node|test|build)\b|执行|运行/.test(lower)) {
    return 'Run';
  }
  return 'Tool';
}

function collapseSingleLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Normalizes tool verb + argument for clean single-line transcript tool headers.
 * Handles known CLI tool names, MCP prefixes, legacy verbose ACP titles,
 * escaped quotes/newlines, and raw JSON argument objects.
 */
export function formatToolDisplay(verb: string, arg = ''): FormattedToolDisplay {
  const rawVerb = (verb ?? '').trim();
  const rawArg = (arg ?? '').trim();

  const known = normalizeKnownVerb(rawVerb);
  let finalVerb: string;
  let combinedArg = rawArg;

  if (known) {
    finalVerb = known;
  } else if (
    rawVerb.length > 24 ||
    /[\s"'`\n\r]/.test(rawVerb)
  ) {
    // Legacy verbose ACP/CLI titles like `Searching "foo bar"` or multiline text
    const colonMatch = rawVerb.match(/^([A-Za-z_][A-Za-z0-9_-]{1,20})\s*[:：]\s*(.+)$/s);
    if (colonMatch) {
      finalVerb = normalizeKnownVerb(colonMatch[1]) ?? colonMatch[1];
      combinedArg = [colonMatch[2], rawArg].filter(Boolean).join(' ');
    } else {
      finalVerb = inferConciseVerb(rawVerb);
      combinedArg = [rawVerb, rawArg].filter(Boolean).join(' ');
    }
  } else {
    finalVerb = rawVerb || 'Tool';
  }

  // JSON brings its own escaping, so it is opened first
  const json = /^\s*[{[]\s*\\"/.test(combinedArg)
    ? combinedArg.replace(/\\"/g, '"')
    : combinedArg;
  const fullArg = unescapeString(stripJsonWrapper(json)).trim();
  const singleLineArg = collapseSingleLine(fullArg);

  return {
    verb: finalVerb,
    arg: singleLineArg,
    fullArg,
  };
}
