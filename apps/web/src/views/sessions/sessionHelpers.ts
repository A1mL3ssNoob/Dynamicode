import { useSyncExternalStore } from 'react';
import type {
  ModelDefinition,
  ReasoningEffort,
  Session,
  SessionViewMode,
  TranscriptItem,
  WorkspaceSnapshot,
} from '@dynamic/protocol';
import { getAsksOf } from '../chat/chatHelpers';
import { formatToolDisplay } from '../../utils/toolFormat';

const DEFAULT_EFFORT_LEVELS: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh'];

const VENDOR_TO_AGENT: Record<string, string> = {
  anthropic: 'claude',
  openai: 'codex',
  google: 'antigravity',
  antigravity: 'antigravity',
};

export function getVisibleModels(snapshot: WorkspaceSnapshot): ModelDefinition[] {
  const hiddenAgents = new Set(snapshot.settings.hiddenAgents ?? []);
  const hiddenModels = new Set(snapshot.settings.hiddenModels ?? []);
  return snapshot.models.filter((m) => {
    if (hiddenModels.has(m.id)) return false;
    const agent =
      (m as ModelDefinition & { cliProvider?: string }).cliProvider ??
      VENDOR_TO_AGENT[m.vendor] ??
      m.vendor;
    return !hiddenAgents.has(agent);
  });
}

export function clampEffort(
  effort: ReasoningEffort | null | undefined,
  supported?: ReasoningEffort[],
): ReasoningEffort {
  const levels = supported && supported.length > 0 ? supported : DEFAULT_EFFORT_LEVELS;
  if (effort && levels.includes(effort)) return effort;
  if (levels.includes('medium')) return 'medium';
  return levels[Math.min(1, levels.length - 1)];
}

/* ---------------------------------------------------------- constants */

export const SESS_VIEW_MODES: Array<[SessionViewMode, string, string]> = [
  ['auto', '自动', '自动：做完的收起，在做的展开'],
  ['io', '只看输入和输出', '只看输入和输出'],
  ['full', '全部展开', '全部展开'],
];

export const NEW_SESSION_QUICK_PROMPTS: Array<{
  icon: 'code' | 'alert' | 'okCircle' | 'refresh';
  label: string;
  prompt: string;
}> = [
  { icon: 'code', label: '开发新功能', prompt: '给订单列表加一个按状态筛选的功能' },
  { icon: 'alert', label: '修一个 bug', prompt: '订单详情页偶尔白屏，查一下原因' },
  { icon: 'okCircle', label: '补测试', prompt: '给订单服务补上分页相关的单元测试' },
  { icon: 'refresh', label: '重构', prompt: '把 OrderList 里的数据请求抽成 hook' },
];

/* ----------------------------------------------- ephemeral UI store */

export interface SessionUiState {
  /** Session ID that was just marked read upon opening — kept in "未读" group until navigating away */
  justReadId: string | null;
  /** Session currently on screen: its news is read as it arrives */
  openId: string | null;
  /** Open session the user marked unread by hand; stays unread until they leave it */
  markedUnreadId: string | null;
  /** Session ID currently being renamed inline in the sidebar */
  renamingSessionId: string | null;
  /** Whether archived sessions section is expanded (collapsed by default) */
  showArchivedSessions: boolean;
  /** Session ID currently awaiting a response after send */
  typingSessionId: string | null;
  /** Direct new-session launcher selections */
  newSessionModel: string;
  newSessionEffort: ReasoningEffort | null;
  newSessionDevice: string;
  newSessionProject: string;
  newSessionCwd: string;
  /** Bumped on view-mode selection so hand-toggled rounds reset cleanly */
  viewEpoch: number;
}

const listeners = new Set<() => void>();

let sessionUiState: SessionUiState = {
  justReadId: null,
  openId: null,
  markedUnreadId: null,
  renamingSessionId: null,
  showArchivedSessions: false,
  typingSessionId: null,
  newSessionModel: '',
  newSessionEffort: null,
  newSessionDevice: '',
  newSessionProject: '',
  newSessionCwd: '',
  viewEpoch: 0,
};

export function getSessionUiState(): SessionUiState {
  return sessionUiState;
}

export function patchSessionUiState(patch: Partial<SessionUiState>): void {
  sessionUiState = { ...sessionUiState, ...patch };
  listeners.forEach((fn) => fn());
}

export function useSessionUiState(): SessionUiState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getSessionUiState,
    getSessionUiState,
  );
}

/* ------------------------------------------------- sorting & grouping */

export function sessionImportanceRank(s: Session, snapshot: WorkspaceSnapshot): number {
  if (s.status === 'wait' || getAsksOf(s.id, snapshot).length > 0) return 0;
  if (s.status === 'run') return 1;
  return 2;
}

export interface SessionGroups {
  pinned: Session[];
  unread: Session[];
  read: Session[];
  archived: Session[];
}

type ReadingState = Pick<SessionUiState, 'justReadId' | 'openId' | 'markedUnreadId'>;

export function isSessionUnread(s: Session, ui: ReadingState): boolean {
  return Boolean(s.unread) && (s.id !== ui.openId || s.id === ui.markedUnreadId);
}

export function groupSessions(snapshot: WorkspaceSnapshot, ui: ReadingState): SessionGroups {
  const all = snapshot.sessions;
  const order = (a: Session, b: Session) =>
    sessionImportanceRank(a, snapshot) - sessionImportanceRank(b, snapshot) ||
    all.indexOf(a) - all.indexOf(b);

  const isUnreadish = (s: Session) => isSessionUnread(s, ui) || s.id === ui.justReadId;
  const live = all.filter((s) => !s.archived);

  return {
    pinned: live.filter((s) => s.pinned).sort(order),
    unread: live.filter((s) => !s.pinned && isUnreadish(s)).sort(order),
    read: live.filter((s) => !s.pinned && !isUnreadish(s)).sort(order),
    archived: all.filter((s) => s.archived),
  };
}

export function getDefaultSessionId(
  snapshot: WorkspaceSnapshot,
  ui: ReadingState,
): string | undefined {
  // Stay on the open session: another one turning unread must not switch the view
  if (snapshot.sessions.some((s) => s.id === ui.openId && !s.archived)) return ui.openId!;
  const g = groupSessions(snapshot, ui);
  return (g.unread[0] ?? g.pinned[0] ?? g.read[0] ?? g.archived[0])?.id;
}

/* ---------------------------------------------- transcript turn groups */

export interface TranscriptEntry {
  item: TranscriptItem;
  index: number;
}

export interface TranscriptRound {
  roundIndex: number;
  userEntry: TranscriptEntry | null;
  userOrdinal: number | null;
  briefEntry: TranscriptEntry | null;
  workSteps: TranscriptEntry[];
  outputs: TranscriptEntry[];
  isLiveRunning: boolean;
}

export type TranscriptBlock =
  | { kind: 'handoff'; entry: TranscriptEntry }
  | { kind: 'round'; round: TranscriptRound };

/**
 * Splits a transcript into chronological blocks where `handoff` dividers are ALWAYS standalone
 * milestone entries at their exact chronological position (never folded into `.tr-proc` and never
 * reordered above preceding assistant replies).
 */
export function groupTranscriptIntoBlocks(
  items: TranscriptItem[],
  session: Session | undefined,
): TranscriptBlock[] {
  const segments: Array<
    | { kind: 'handoff'; entry: TranscriptEntry }
    | { kind: 'raw'; input: TranscriptEntry | null; rest: TranscriptEntry[] }
  > = [];

  items.forEach((item, index) => {
    if (item.k === 'handoff') {
      segments.push({ kind: 'handoff', entry: { item, index } });
      return;
    }
    const prev = segments[segments.length - 1];
    if (item.k === 'user' || !prev || prev.kind !== 'raw') {
      segments.push({
        kind: 'raw',
        input: item.k === 'user' ? { item, index } : null,
        rest: item.k === 'user' ? [] : [{ item, index }],
      });
      return;
    }
    prev.rest.push({ item, index });
  });

  // Identify the last round segment so `isLiveRunning` marks only the active trailing turn.
  let lastRawSegIdx = -1;
  segments.forEach((seg, idx) => {
    if (seg.kind === 'raw') lastRawSegIdx = idx;
  });

  let userCounter = 0;
  let roundCounter = 0;
  const blocks: TranscriptBlock[] = [];

  segments.forEach((seg, segIdx) => {
    if (seg.kind === 'handoff') {
      blocks.push(seg);
      return;
    }
    const userOrdinal = seg.input ? userCounter++ : null;
    const briefEntry = seg.rest.find((e) => e.item.k === 'brief') ?? null;
    const body = seg.rest.filter((e) => e.item.k !== 'brief');

    // Final assistant reply and any "ask" cards are NEVER folded.
    // Filter out empty, non-redacted thinking entries before counting or building workSteps
    // so simple replies with zero actual thinking never show an empty "工作过程 · 思考" bar.
    const lastAssistant = [...body].reverse().find((e) => e.item.k === 'assistant');
    const isOutput = (e: TranscriptEntry) =>
      e.item.k === 'ask' || (lastAssistant !== undefined && e.index === lastAssistant.index);
    const isEmptyThink = (e: TranscriptEntry) =>
      e.item.k === 'think' && (!e.item.text || !e.item.text.trim()) && !e.item.redacted;

    const workSteps = body.filter((e) => !isOutput(e) && !isEmptyThink(e));
    const outputs = body.filter(isOutput);

    const isLiveRunning =
      segIdx === lastRawSegIdx &&
      session?.status !== 'done' &&
      workSteps.some(
        (e) =>
          (e.item.k === 'tool' && e.item.running) || (e.item.k === 'cmd' && e.item.running),
      );

    blocks.push({
      kind: 'round',
      round: {
        roundIndex: roundCounter++,
        userEntry: seg.input,
        userOrdinal,
        briefEntry,
        workSteps,
        outputs,
        isLiveRunning,
      },
    });
  });

  return blocks;
}

export function groupTranscriptIntoRounds(
  items: TranscriptItem[],
  session: Session | undefined,
): TranscriptRound[] {
  return groupTranscriptIntoBlocks(items, session)
    .filter((b): b is Extract<TranscriptBlock, { kind: 'round' }> => b.kind === 'round')
    .map((b) => b.round);
}

export interface WorkSummaryInfo {
  parts: string[];
  activeLabel: string | null;
}

export function summarizeWorkSteps(
  steps: TranscriptEntry[],
  isLive: boolean,
): WorkSummaryInfo {
  const thinkCount = steps.filter(
    (e) =>
      e.item.k === 'think' &&
      (Boolean(e.item.text && e.item.text.trim()) || Boolean(e.item.redacted)),
  ).length;
  const toolCount = steps.filter((e) => e.item.k === 'tool' || e.item.k === 'cmd').length;
  const editedFiles = new Set<string>();
  for (const { item } of steps) {
    if (item.k === 'tool' && /Edit|Write/i.test(item.verb)) {
      editedFiles.add(item.arg);
    } else if (item.k === 'diff') {
      editedFiles.add(item.file);
    }
  }
  const switchedModel = steps.some((e) => e.item.k === 'handoff');

  const parts = [
    thinkCount > 0 ? `思考 ${thinkCount} 次` : '',
    toolCount > 0 ? `工具 ${toolCount} 次` : '',
    editedFiles.size > 0 ? `改了 ${editedFiles.size} 个文件` : '',
    switchedModel ? '换了模型' : '',
  ].filter(Boolean);

  let activeLabel: string | null = null;
  if (isLive) {
    const runningEntry = [...steps]
      .reverse()
      .find(
        (e) =>
          (e.item.k === 'tool' && e.item.running) || (e.item.k === 'cmd' && e.item.running),
      );
    if (runningEntry?.item.k === 'tool') {
      const formatted = formatToolDisplay(runningEntry.item.verb, runningEntry.item.arg);
      activeLabel = formatted.arg ? `${formatted.verb} ${formatted.arg}` : formatted.verb;
    } else if (runningEntry?.item.k === 'cmd') {
      const formatted = formatToolDisplay('Run', runningEntry.item.command);
      activeLabel = formatted.arg ? `${formatted.verb} ${formatted.arg}` : formatted.verb;
    }
  }

  return { parts, activeLabel };
}
