import { useSyncExternalStore } from 'react';
import type {
  Session,
  SessionViewMode,
  TranscriptItem,
  WorkspaceSnapshot,
} from '@dynamic/protocol';
import { getAsksOf } from '../chat/chatHelpers';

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
  /** Session ID currently being renamed inline in the sidebar */
  renamingSessionId: string | null;
  /** Whether archived sessions section is expanded (collapsed by default) */
  showArchivedSessions: boolean;
  /** Session ID currently awaiting a response after send */
  typingSessionId: string | null;
  /** Direct new-session launcher selections */
  newSessionModel: string;
  newSessionDevice: string;
  newSessionProject: string;
  /** Bumped on view-mode selection so hand-toggled rounds reset cleanly */
  viewEpoch: number;
}

const listeners = new Set<() => void>();

let sessionUiState: SessionUiState = {
  justReadId: null,
  renamingSessionId: null,
  showArchivedSessions: false,
  typingSessionId: null,
  newSessionModel: 'sonnet',
  newSessionDevice: 'win-desk',
  newSessionProject: 'shop',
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

export function groupSessions(
  snapshot: WorkspaceSnapshot,
  justReadId: string | null,
): SessionGroups {
  const all = snapshot.sessions;
  const order = (a: Session, b: Session) =>
    sessionImportanceRank(a, snapshot) - sessionImportanceRank(b, snapshot) ||
    all.indexOf(a) - all.indexOf(b);

  const isUnreadish = (s: Session) => Boolean(s.unread) || s.id === justReadId;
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
  justReadId: string | null,
): string | undefined {
  const g = groupSessions(snapshot, justReadId);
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

export function groupTranscriptIntoRounds(
  items: TranscriptItem[],
  session: Session | undefined,
): TranscriptRound[] {
  const raw: Array<{ input: TranscriptEntry | null; rest: TranscriptEntry[] }> = [];
  items.forEach((item, index) => {
    if (item.k === 'user' || raw.length === 0) {
      raw.push({ input: item.k === 'user' ? { item, index } : null, rest: [] });
    }
    if (item.k !== 'user') {
      raw[raw.length - 1].rest.push({ item, index });
    }
  });

  let userCounter = 0;
  return raw.map((r, ri) => {
    const userOrdinal = r.input ? userCounter++ : null;
    const briefEntry = r.rest.find((e) => e.item.k === 'brief') ?? null;
    const body = r.rest.filter((e) => e.item.k !== 'brief');

    // Final assistant reply and any "ask" cards are NEVER folded.
    const lastAssistant = [...body].reverse().find((e) => e.item.k === 'assistant');
    const isOutput = (e: TranscriptEntry) =>
      e.item.k === 'ask' || (lastAssistant !== undefined && e.index === lastAssistant.index);

    const workSteps = body.filter((e) => !isOutput(e));
    const outputs = body.filter(isOutput);

    const isLiveRunning =
      ri === raw.length - 1 &&
      session?.status !== 'done' &&
      workSteps.some(
        (e) =>
          (e.item.k === 'tool' && e.item.running) || (e.item.k === 'cmd' && e.item.running),
      );

    return {
      roundIndex: ri,
      userEntry: r.input,
      userOrdinal,
      briefEntry,
      workSteps,
      outputs,
      isLiveRunning,
    };
  });
}

export interface WorkSummaryInfo {
  parts: string[];
  activeLabel: string | null;
}

export function summarizeWorkSteps(
  steps: TranscriptEntry[],
  isLive: boolean,
): WorkSummaryInfo {
  const thinkCount = steps.filter((e) => e.item.k === 'think').length;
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
      activeLabel = `${runningEntry.item.verb} ${runningEntry.item.arg}`;
    } else if (runningEntry?.item.k === 'cmd') {
      activeLabel = runningEntry.item.command;
    }
  }

  return { parts, activeLabel };
}
