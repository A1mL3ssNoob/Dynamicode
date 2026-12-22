import crypto from 'node:crypto';
import { stripTaskResult } from './task-result.js';
import type {
  ChatMessage,
  CliStreamChunk,
  TimelineItem,
  TranscriptItem,
} from '@dynamic/protocol';

export interface EgressProjectionResult {
  /** Raw developer-view transcript items (goes ONLY to `sessions` / `transcripts`) */
  transcriptItems: TranscriptItem[];
  /** Clean plain-language milestones (goes to Thread `timelines`) */
  timelineItems: TimelineItem[];
  /** Compact high-signal messages/cards (goes to Main Bot chat — NEVER raw tool/think/diff logs) */
  chatMessages: ChatMessage[];
  /** Aggregated stats for the projected stream */
  stats: {
    toolCallsCount: number;
    editedFiles: string[];
    hasError: boolean;
    finalAssistantText: string;
  };
}

export interface ProjectStreamOptions {
  threadId: string;
  sessionId: string;
  time?: string;
  includeChatSummary?: boolean;
  /** How a task ended, once checked. Replaces the worker's own words in chat */
  outcome?: { ok: boolean; summary?: string; files?: string[] };
}

const SHELL_TOOL_VERBS = new Set(['run', 'bash', 'shell', 'exec', 'cmd', 'terminal', 'powershell']);
const READ_TOOL_VERBS = new Set(['read', 'grep', 'glob', 'find', 'search', 'list', 'ls', 'cat']);
const EDIT_TOOL_VERBS = new Set(['edit', 'write', 'patch', 'create', 'delete', 'rename']);

function shortNow(time?: string): string {
  if (time) return time;
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function nextId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(3).toString('hex')}`;
}

/**
 * Returns true if a CLI stream chunk is low-level execution noise
 * that MUST NEVER be sent verbatim into Main Bot chat.
 */
export function isNoisyChunk(chunk: CliStreamChunk): boolean {
  return (
    chunk.kind === 'status' ||
    chunk.kind === 'thinking' ||
    chunk.kind === 'tool_start' ||
    chunk.kind === 'tool_output' ||
    chunk.kind === 'tool_end' ||
    chunk.kind === 'diff' ||
    chunk.kind === 'usage'
  );
}

/**
 * Convert a single raw `CliStreamChunk` into a developer transcript entry (or null for control/usage chunks).
 */
export function chunkToTranscriptItem(
  chunk: CliStreamChunk,
  activeTools?: Map<string, { verb: string; arg: string; out: string }>,
): TranscriptItem | null {
  switch (chunk.kind) {
    case 'thinking': {
      const trimmed = chunk.text.trim();
      if (chunk.redacted === true) {
        return {
          id: nextId('tr-think'),
          k: 'think',
          secs: chunk.secs ?? 1,
          text: trimmed,
          redacted: true,
        };
      }
      if (!trimmed) {
        return null;
      }
      return {
        id: nextId('tr-think'),
        k: 'think',
        secs: chunk.secs ?? 1,
        text: chunk.text,
      };
    }
    case 'plan':
      return {
        id: nextId('tr-plan'),
        k: 'plan',
        items: chunk.items,
      };
    case 'tool_start': {
      activeTools?.set(chunk.callId, { verb: chunk.verb, arg: chunk.arg, out: '' });
      if (SHELL_TOOL_VERBS.has(chunk.verb.toLowerCase())) {
        return {
          id: `tr-cmd-${chunk.callId}`,
          k: 'cmd',
          command: chunk.arg,
          running: true,
        };
      }
      return {
        id: `tr-tool-${chunk.callId}`,
        k: 'tool',
        verb: chunk.verb,
        arg: chunk.arg,
        running: true,
      };
    }
    case 'tool_output': {
      const existing = activeTools?.get(chunk.callId);
      if (existing) {
        existing.out = existing.out ? `${existing.out}\n${chunk.out}` : chunk.out;
      }
      return null;
    }
    case 'tool_end': {
      const started = activeTools?.get(chunk.callId);
      activeTools?.delete(chunk.callId);
      const verb = started?.verb ?? 'Tool';
      const arg = started?.arg ?? chunk.callId;
      const out = chunk.out ?? started?.out;
      if (SHELL_TOOL_VERBS.has(verb.toLowerCase())) {
        return {
          id: `tr-cmd-${chunk.callId}`,
          k: 'cmd',
          command: arg,
          exitCode: chunk.ok ? 0 : 1,
          ...(out ? { out } : {}),
          running: false,
        };
      }
      return {
        id: `tr-tool-${chunk.callId}`,
        k: 'tool',
        verb,
        arg,
        ...(chunk.meta ? { meta: chunk.meta } : {}),
        ...(out ? { out } : {}),
        ...(chunk.diff ? { diff: chunk.diff } : {}),
        ...(chunk.ok === false ? { ok: false } : {}),
        running: false,
      };
    }
    case 'diff':
      return {
        id: nextId('tr-diff'),
        k: 'diff',
        file: chunk.file,
        ...(chunk.meta ? { meta: chunk.meta } : {}),
        lines: chunk.lines,
      };
    case 'text':
      return {
        id: nextId('tr-asst'),
        k: 'assistant',
        text: chunk.text,
      };
    case 'error':
      return {
        id: nextId('tr-err'),
        k: 'assistant',
        text: `执行出错：${chunk.message}`,
      };
    case 'status':
    case 'usage':
    case 'done':
      return null;
  }
}

/**
 * Strip raw tool logs, stack traces, shell dumps, or fenced diff blocks from a summary string
 * before projecting to Main Bot chat.
 */
export function sanitizeChatText(rawText: string): string {
  const withoutFences = rawText.replace(/```[\s\S]*?```/g, '').trim();
  const lines = withoutFences
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.length > 0 &&
        !/^(?:diff --git|@@\s*-\d+|\+\+\+\s|---\s|\$\s+(?:pnpm|npm|git|node|cat|grep))/.test(l),
    );
  const joined = lines.join(' ').replace(/\s+/g, ' ').trim();
  if (!joined) return '本轮执行已完成。';
  return joined.length > 220 ? `${joined.slice(0, 220)}…` : joined;
}

/**
 * Project a sequence of raw Worker/CLI stream chunks into:
 * 1) Full raw Developer Session transcript entries (`transcriptItems`),
 * 2) Clean, noise-free plain-language Thread timeline milestones (`timelineItems`),
 * 3) Compact Main Bot chat summary messages (`chatMessages`) — strictly NEVER spamming raw tool calls.
 */
export function projectWorkerStream(
  chunks: CliStreamChunk[],
  options: ProjectStreamOptions,
): EgressProjectionResult {
  const time = shortNow(options.time);
  const transcriptItems: TranscriptItem[] = [];
  const timelineItems: TimelineItem[] = [];
  const chatMessages: ChatMessage[] = [];

  const activeTools = new Map<string, { verb: string; arg: string; out: string }>();
  const transcriptIndexById = new Map<string, number>();

  let readToolCount = 0;
  let totalToolCalls = 0;
  const editedFiles = new Set<string>();
  let testPassed = false;
  let testFailed = false;
  let testCommandSnippet: string | undefined;
  let hasError = false;
  let errorMessage = '';
  // What was said since the last tool call: earlier remarks are progress talk, not the answer
  let lastWords = '';
  let wordsEnded = false;

  for (const chunk of chunks) {
    // 1. Developer Session Transcript (keeps full detail, coalescing tool_start + tool_end by id)
    const entry = chunkToTranscriptItem(chunk, activeTools);
    if (entry) {
      if (entry.k === 'assistant' && chunk.kind === 'text' && chunk.delta) {
        const last = transcriptItems[transcriptItems.length - 1];
        if (last && last.k === 'assistant') {
          last.text += entry.text;
        } else {
          transcriptItems.push(entry);
        }
      } else {
        const existingIdx = transcriptIndexById.get(entry.id);
        if (existingIdx !== undefined) {
          transcriptItems[existingIdx] = entry;
        } else {
          transcriptIndexById.set(entry.id, transcriptItems.length);
          transcriptItems.push(entry);
        }
      }
    }

    // 2. Collect high-level semantic milestones (discarding raw tool stdout / thinking noise)
    if (chunk.kind === 'tool_start') {
      wordsEnded = true;
      totalToolCalls += 1;
      const verbLower = chunk.verb.toLowerCase();
      if (READ_TOOL_VERBS.has(verbLower)) {
        readToolCount += 1;
      } else if (EDIT_TOOL_VERBS.has(verbLower)) {
        editedFiles.add(chunk.arg);
      }
    } else if (chunk.kind === 'tool_end') {
      const idx = transcriptIndexById.get(`tr-cmd-${chunk.callId}`);
      const cmdItem = idx !== undefined ? transcriptItems[idx] : undefined;
      if (cmdItem && cmdItem.k === 'cmd') {
        const isTest = /\b(test|vitest|jest|pytest|spec)\b/i.test(cmdItem.command);
        if (isTest) {
          if (chunk.ok) {
            testPassed = true;
          } else {
            testFailed = true;
          }
          testCommandSnippet = `$ ${cmdItem.command}${cmdItem.out ? `\n${cmdItem.out.split('\n').slice(0, 4).join('\n')}` : ''}`;
        }
      }
    } else if (chunk.kind === 'diff') {
      editedFiles.add(chunk.file);
    } else if (chunk.kind === 'text') {
      if (wordsEnded && chunk.text.trim()) {
        lastWords = '';
        wordsEnded = false;
      }
      lastWords += chunk.text;
    } else if (chunk.kind === 'error') {
      hasError = true;
      errorMessage = chunk.message;
    }
  }

  // Emit clean, noise-free Thread timeline milestones (coalesced!)
  if (readToolCount > 0) {
    timelineItems.push({
      id: nextId('tl-read'),
      time,
      icon: 'search',
      title: '已检索相关代码与项目上下文',
      tools: readToolCount,
      session: options.sessionId,
    });
  }

  // What really changed in the task's folder beats what the tool calls suggest
  if (options.outcome?.files) {
    editedFiles.clear();
    for (const file of options.outcome.files) editedFiles.add(file);
  }

  if (editedFiles.size > 0) {
    const fileList = Array.from(editedFiles);
    const shortPreview =
      fileList.length <= 2
        ? fileList.join('、')
        : `${fileList.slice(0, 2).join('、')} 等 ${fileList.length} 个文件`;
    timelineItems.push({
      id: nextId('tl-edit'),
      time,
      icon: 'edit',
      title: `已修改 ${shortPreview}`,
      session: options.sessionId,
    });
  }

  if (testPassed && !testFailed) {
    timelineItems.push({
      id: nextId('tl-test-ok'),
      time,
      icon: 'terminal',
      title: '自动化测试已通过',
      ...(testCommandSnippet ? { code: testCommandSnippet } : {}),
      session: options.sessionId,
    });
  } else if (testFailed) {
    timelineItems.push({
      id: nextId('tl-test-fail'),
      time,
      icon: 'xCircle',
      title: '自动化测试未通过，需要排查修复',
      ...(testCommandSnippet ? { code: testCommandSnippet } : {}),
      bad: true,
      session: options.sessionId,
    });
  }

  if (hasError) {
    timelineItems.push({
      id: nextId('tl-err'),
      time,
      icon: 'xCircle',
      title: `没跑完：${errorMessage}`,
      bad: true,
      session: options.sessionId,
    });
  }

  if (options.outcome && !options.outcome.ok && !hasError) {
    timelineItems.push({
      id: nextId('tl-err'),
      time,
      icon: 'xCircle',
      title: `没做完：${options.outcome.summary ?? '没有说明原因'}`,
      bad: true,
      session: options.sessionId,
    });
  }

  const finalAssistantText = stripTaskResult(lastWords);
  const summary = options.outcome?.summary || finalAssistantText;

  // Emit compact, noise-free Main Bot chat summary ONLY when there is a meaningful outcome
  if (options.includeChatSummary !== false) {
    if (hasError) {
      chatMessages.push({
        id: nextId('m-bot'),
        k: 'bot',
        time,
        text: `${options.threadId} 执行遇到问题：${errorMessage}`,
      });
    } else if (options.outcome && !options.outcome.ok) {
      chatMessages.push({
        id: nextId('m-bot'),
        k: 'bot',
        time,
        text: `${options.threadId} 没做完：${sanitizeChatText(summary)}`,
      });
    } else if (summary) {
      const cleanSummary = sanitizeChatText(summary);
      const suffix =
        editedFiles.size > 0
          ? `（共改动 ${editedFiles.size} 个文件${testPassed && !testFailed ? '，测试通过' : ''}）`
          : '';
      chatMessages.push({
        id: nextId('m-bot'),
        k: 'bot',
        time,
        text: `${options.threadId}：${cleanSummary}${suffix}`,
      });
    }
  }

  return {
    transcriptItems: transcriptItems.flatMap((item) => {
      if (item.k !== 'assistant' || !item.text.includes('<task_result>')) return [item];
      const text = stripTaskResult(item.text);
      return text ? [{ ...item, text }] : [];
    }),
    timelineItems,
    chatMessages,
    stats: {
      toolCallsCount: totalToolCalls,
      editedFiles: Array.from(editedFiles),
      hasError,
      finalAssistantText,
    },
  };
}
