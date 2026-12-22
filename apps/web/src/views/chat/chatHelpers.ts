import { useSyncExternalStore } from 'react';
import type { LiveStreams } from '../../store/liveStreams';
import { formatToolDisplay } from '../../utils/toolFormat';
import type {
  AskCard,
  AskKind,
  BotColor,
  BotConfig,
  BotMemoryKind,
  BotReportStyle,
  BotTone,
  Channel,
  CiRun,
  CiRunAttempt,
  Project,
  ReviewItem,
  ReviewVerdict,
  ScheduleItem,
  Session,
  Thread,
  TimelineItem,
  WorkspaceSnapshot,
} from '@dynamic/protocol';
import type { IconName } from '../../components/Icons';

/* ---------------------------------------------------------- constants */

export const BOT_COLORS: BotColor[] = ['blue', 'green', 'purple', 'orange', 'pink', 'gray'];

export const REPORT_OPTIONS: Array<[BotReportStyle, string]> = [
  ['result', '只报结果'],
  ['key', '关键节点'],
  ['step', '每一步'],
];

export const TONE_OPTIONS: Array<[BotTone, string]> = [
  ['brief', '简洁'],
  ['detail', '详细'],
];

export const MEM_KIND_LABEL: Record<BotMemoryKind, string> = {
  pref: '偏好',
  proj: '项目',
  decide: '决定',
};

export const ASK_KIND_META: Record<AskKind, { icon: IconName; label: string; verb: string }> = {
  merge: { icon: 'shield', label: '批准', verb: '批准' },
  login: { icon: 'login', label: '登录', verb: '登录' },
  secret: { icon: 'key', label: '密钥', verb: '提供密钥' },
  decide: { icon: 'flag', label: '决策', verb: '做决定' },
};

export const REVIEW_SCOPE_LABEL: Record<string, string> = {
  diff: '只看 diff',
  'diff+sig': '看 diff 和被改函数的签名',
  'diff+callers': '看 diff 和调用方',
};

export const REVIEW_RISK_META: Record<string, [string, string]> = {
  low: ['低风险', 'ok'],
  mid: ['中风险', 'warn'],
  high: ['高风险', 'bad'],
};

export const REVIEW_VERDICT_META: Record<
  ReviewVerdict,
  { icon: IconName | null; label: string; cls: string }
> = {
  ok: { icon: 'okCircle', label: '可以合并', cls: 'ok' },
  block: { icon: 'xCircle', label: '不建议合并', cls: 'fail' },
  fixing: { icon: null, label: '修复中', cls: 'run' },
  run: { icon: null, label: '审查中', cls: 'run' },
};

const SCHEDULE_FREQ_LABEL: Record<string, string> = {
  daily: '每天',
  weekdays: '工作日',
  weekly: '每周',
  every: '每隔一段时间',
  once: '只一次',
};

const SCHEDULE_EVERY_LABEL: Record<string, string> = {
  '15m': '15 分钟',
  '30m': '30 分钟',
  '1h': '1 小时',
  '2h': '2 小时',
  '6h': '6 小时',
};

export const SCHEDULE_NOTIFY_HINT: Record<string, string> = {
  found: '有发现才告诉你',
  always: '每次跑完都告诉你',
  change: '有变化才告诉你',
  fail: '只在失败时告诉我',
};

/* ----------------------------------------------- ephemeral UI store */

export interface ChatUiState {
  askOpenId: string | null;
  jumpToId: string | null;
  locatedId: string | null;
  loginOpening: Record<string, boolean>;
  threadFilter: 'run' | 'all';
  showArchivedChat: boolean;
  showArchivedThreads: boolean;
  renamingChannelId: string | null;
  typingChannelId: string | null;
  botMemTab: 'all' | BotMemoryKind;
}

const chatUiListeners = new Set<() => void>();

let chatUiState: ChatUiState = {
  askOpenId: null,
  jumpToId: null,
  locatedId: null,
  loginOpening: {},
  threadFilter: 'run',
  showArchivedChat: false,
  showArchivedThreads: false,
  renamingChannelId: null,
  typingChannelId: null,
  botMemTab: 'all',
};

export function getChatUiState(): ChatUiState {
  return chatUiState;
}

export function patchChatUiState(patch: Partial<ChatUiState>): void {
  chatUiState = { ...chatUiState, ...patch };
  chatUiListeners.forEach((fn) => fn());
}

export function useChatUiState(): ChatUiState {
  return useSyncExternalStore(
    (cb) => {
      chatUiListeners.add(cb);
      return () => chatUiListeners.delete(cb);
    },
    getChatUiState,
    getChatUiState,
  );
}

/* --------------------------------------------------- domain helpers */

export function nowHHMM(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function getChannelById(id: string | undefined, snapshot: WorkspaceSnapshot): Channel | undefined {
  if (!id) return undefined;
  return snapshot.channels.find((c) => c.id === id);
}

export function getProjectById(
  id: string | null | undefined,
  snapshot: WorkspaceSnapshot,
): Project | undefined {
  if (!id) return undefined;
  return snapshot.projects.find((p) => p.id === id);
}

export function getPullRequestUrl(thread: Thread, snapshot: WorkspaceSnapshot): string | undefined {
  const repo = snapshot.projects.find((p) => p.id === thread.project)?.repo;
  return thread.pr && repo && /^[\w.-]+\/[\w.-]+$/.test(repo)
    ? `https://github.com/${repo}/pull/${thread.pr}`
    : undefined;
}

export function getThreadById(id: string | undefined, snapshot: WorkspaceSnapshot): Thread | undefined {
  if (!id) return undefined;
  return snapshot.threads.find((t) => t.id === id);
}

export function getSessionById(id: string | undefined, snapshot: WorkspaceSnapshot): Session | undefined {
  if (!id) return undefined;
  return snapshot.sessions.find((s) => s.id === id);
}

export function getAskById(id: string | undefined, snapshot: WorkspaceSnapshot): AskCard | undefined {
  if (!id) return undefined;
  return snapshot.asks.find((a) => a.id === id);
}

export function getChannelProject(
  channel: Channel | undefined,
  snapshot: WorkspaceSnapshot,
): Project | undefined {
  return channel?.project ? getProjectById(channel.project, snapshot) : undefined;
}

export function getThreadProject(
  thread: Thread | undefined,
  snapshot: WorkspaceSnapshot,
): Project | undefined {
  if (!thread) return undefined;
  if (thread.project) return getProjectById(thread.project, snapshot);
  return getChannelProject(getChannelById(thread.channel, snapshot), snapshot);
}

export function getThreadSessions(threadId: string, snapshot: WorkspaceSnapshot): Session[] {
  return snapshot.sessions.filter((s) => s.thread === threadId);
}

export function getActiveSession(threadId: string, snapshot: WorkspaceSnapshot): Session | undefined {
  const ss = getThreadSessions(threadId, snapshot);
  return ss.find((s) => s.status !== 'done') ?? ss[ss.length - 1];
}

/* --------------------------------------------------- asks & approvals */

export function isAskPending(ask: AskCard, snapshot: WorkspaceSnapshot): boolean {
  const rec = snapshot.approvals[ask.id];
  if (!rec) return true;
  return rec.state === 'pending';
}

export function getAskResolvedText(ask: AskCard, snapshot: WorkspaceSnapshot): string {
  const rec = snapshot.approvals[ask.id];
  if (!rec || rec.state === 'pending') return '';
  if (rec.note) return rec.note;
  const at = rec.time ? ` ${rec.time}` : '';
  if (ask.kind === 'merge') {
    if (rec.state === 'approved') return `你在${at}批准了合并`;
    if (rec.state === 'rejected') return `你在${at}拒绝了合并`;
  }
  if (ask.kind === 'login') {
    if (rec.state === 'skipped') return '你跳过了登录，AI 会先做不需要登录的部分';
    return `你在${at}登录了，线程已继续`;
  }
  if (ask.kind === 'secret') {
    return `你在${at}提供了 ${ask.key ?? '密钥'}，已存入密钥库`;
  }
  if (ask.kind === 'decide') {
    const opt = ask.options?.find((o) => o.id === rec.choice);
    return opt ? `你选了「${opt.label}」` : `你在${at}做了决定`;
  }
  return `已处理`;
}

export function getPendingAsks(snapshot: WorkspaceSnapshot): AskCard[] {
  // A thread the user stopped or archived no longer waits for them
  const idle = new Set(
    snapshot.threads.filter((t) => t.archived || t.status === 'pause').map((t) => t.id),
  );
  return snapshot.asks.filter((a) => isAskPending(a, snapshot) && !(a.task && idle.has(a.task)));
}

export function getAsksOf(entityId: string, snapshot: WorkspaceSnapshot): AskCard[] {
  return getPendingAsks(snapshot).filter((a) => a.task === entityId || a.session === entityId);
}

export function getWaitLabel(entityId: string, snapshot: WorkspaceSnapshot): string {
  const list = getAsksOf(entityId, snapshot);
  if (list.length > 1) return `等你处理 ${list.length} 件事`;
  if (list.length === 1) {
    const meta = ASK_KIND_META[list[0].kind];
    return `等你${meta?.verb ?? '处理'}`;
  }
  return '';
}

/* ----------------------------------------------------- CI & Review */

export function getCiOf(pr: number | undefined, snapshot: WorkspaceSnapshot): CiRun | undefined {
  if (!pr) return undefined;
  return snapshot.ciRuns[String(pr)];
}

export function getCiRun(
  pr: number | undefined,
  runNum: number | undefined,
  snapshot: WorkspaceSnapshot,
): CiRunAttempt | undefined {
  const ci = getCiOf(pr, snapshot);
  if (!ci || ci.runs.length === 0) return undefined;
  if (runNum) return ci.runs.find((r) => r.n === runNum) ?? ci.runs[ci.runs.length - 1];
  return ci.runs[ci.runs.length - 1];
}

export function getCiState(
  pr: number | undefined,
  snapshot: WorkspaceSnapshot,
): 'ok' | 'fail' | 'run' | null {
  return getCiRun(pr, undefined, snapshot)?.result ?? null;
}

export function getReviewOf(
  pr: number | undefined,
  snapshot: WorkspaceSnapshot,
): ReviewItem | undefined {
  if (!pr) return undefined;
  return snapshot.reviews[String(pr)];
}

export function isBlockingSeverity(sev: string, snapshot: WorkspaceSnapshot): boolean {
  const level = snapshot.settings.review.block;
  if (level === 'P0') return sev === 'P0';
  if (level === 'P2') return sev === 'P0' || sev === 'P1' || sev === 'P2';
  return sev === 'P0' || sev === 'P1';
}

export function getReviewVerdict(
  review: ReviewItem | undefined,
  snapshot: WorkspaceSnapshot,
): ReviewVerdict | null {
  if (!review) return null;
  if (review.state === 'run') return 'run';
  const hard = review.findings.filter((f) => isBlockingSeverity(f.sev, snapshot));
  if (hard.some((f) => f.state === 'open')) return 'block';
  if (hard.some((f) => f.state === 'fixing')) return 'fixing';
  return 'ok';
}

export function isReviewOk(pr: number | undefined, snapshot: WorkspaceSnapshot): boolean {
  if (!pr || !snapshot.settings.review.required) return true;
  const rv = getReviewOf(pr, snapshot);
  if (!rv) return true;
  return getReviewVerdict(rv, snapshot) === 'ok';
}

export function getReviewSevCount(
  review: ReviewItem,
  states: Array<'open' | 'fixing' | 'fixed' | 'ignored'> = ['open', 'fixing'],
): string {
  const counts: Record<string, number> = {};
  for (const f of review.findings) {
    if (states.includes(f.state)) {
      counts[f.sev] = (counts[f.sev] ?? 0) + 1;
    }
  }
  return Object.entries(counts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([sev, n]) => `${n} 条 ${sev}`)
    .join('、');
}

export function getMergeGate(
  ask: AskCard,
  snapshot: WorkspaceSnapshot,
): { ok: boolean; label: string } {
  const ciOk = !ask.ci || !snapshot.settings.ci.required || getCiState(ask.ci, snapshot) === 'ok';
  const rvOk = isReviewOk(ask.review, snapshot);
  if (ciOk && rvOk) return { ok: true, label: '批准合并' };
  if (!ciOk && !rvOk) return { ok: false, label: '等 CI 和审查' };
  if (!ciOk) return { ok: false, label: '等 CI 通过' };
  return { ok: false, label: '等审查通过' };
}

/* ----------------------------------------------------- Thread display */

/** Still working, or waiting for the user before it can go on */
export function isThreadLive(thread: Thread): boolean {
  return thread.status === 'run' || thread.status === 'wait';
}

/** Why a thread failed, in plain words. Older records hold internal wording. */
export function plainFailure(raw: string): string {
  const text = raw.replace(/^(执行受阻|没跑完)[：:]\s*/, '').trim();
  const ms = /超时[（(](\d+)ms[）)]/.exec(text);
  const secs = ms ? Math.round(Number(ms[1]) / 1000) : /已静默 (\d+)s/.exec(text)?.[1];
  return `没跑完：${secs ? `${secs} 秒没有响应` : text}`;
}

export function getTimelineFor(
  thread: Thread | undefined,
  snapshot: WorkspaceSnapshot,
  getModelName: (id: string) => string,
): TimelineItem[] {
  if (!thread) return [];
  const stored = snapshot.timelines[thread.id];
  if (stored && stored.length > 0) return stored;

  const items: TimelineItem[] = [];
  const ss = getThreadSessions(thread.id, snapshot);
  for (const s of ss) {
    items.push({
      id: `gen-open-${s.id}`,
      time: s.time,
      icon: 'fork',
      title: `开了会话 ${s.id}，交给 ${s.device} 上的 ${getModelName(s.model)}`,
      session: s.id,
    });
    const tr = snapshot.transcripts[s.id] ?? [];
    const said = tr.filter((x) => x.k === 'assistant');
    said.forEach((x, idx) => {
      if (x.k === 'assistant') {
        items.push({
          id: `gen-said-${s.id}-${idx}`,
          time: s.time,
          icon: 'bot',
          title: x.text,
          session: s.id,
        });
      }
    });
    if (s.status === 'done' && said.length === 0) {
      items.push({
        id: `gen-done-${s.id}`,
        time: s.time,
        icon: 'check',
        title: s.state,
        session: s.id,
      });
    }
  }
  return items;
}

export function getThreadQuote(thread: Thread, snapshot: WorkspaceSnapshot): string {
  const brief = snapshot.dispatchBriefs[thread.id];
  if (brief?.quote) return brief.quote;
  const firstSid = thread.sessions[0];
  if (firstSid) {
    const tr = snapshot.transcripts[firstSid] ?? [];
    const firstUser = tr.find((x) => x.k === 'user');
    if (firstUser && firstUser.k === 'user') return firstUser.text;
  }
  return thread.title;
}

export function getThreadWho(
  thread: Thread,
  snapshot: WorkspaceSnapshot,
  getModelName: (id: string) => string,
): string {
  if (thread.sessions.length === 0) return '主 Bot';
  const active = getActiveSession(thread.id, snapshot);
  const modelId = active?.model || thread.model;
  return modelId ? getModelName(modelId) : '未配置模型';
}

const STEP_WORDS: Record<string, string> = {
  Read: '正在看',
  Edit: '正在改',
  Write: '正在写',
  Search: '正在找',
  Grep: '正在找',
  Glob: '正在找',
  List: '正在看',
  Run: '正在运行',
  Fetch: '正在看网页',
};

/** What the worker is busy with this second, from the live stream of its running session. */
export function getThreadStep(
  thread: Thread,
  snapshot: WorkspaceSnapshot,
  streams: LiveStreams,
): string | undefined {
  if (thread.status !== 'run') return undefined;
  const session = getThreadSessions(thread.id, snapshot).find((s) => s.status === 'run');
  const live = session && streams[session.id];
  if (!live || live.settled) return undefined;
  const tool = live.tools[live.tools.length - 1];
  if (!tool) return '正在思考';
  const { verb, arg } = formatToolDisplay(tool.verb, tool.arg);
  // A folder path says nothing in one short line; the file name does
  const isFile = ['Read', 'Edit', 'Write', 'List'].includes(verb);
  const target = isFile ? arg.split(/[\\/]/).filter(Boolean).pop() : arg;
  return [STEP_WORDS[verb] ?? '正在用', STEP_WORDS[verb] ? '' : verb, target]
    .filter(Boolean)
    .join(' ');
}

export function getThreadNow(
  threadId: string,
  snapshot: WorkspaceSnapshot,
  getModelName: (id: string) => string,
  streams: LiveStreams,
): string {
  const t = getThreadById(threadId, snapshot);
  if (!t) return '';
  const w = getWaitLabel(threadId, snapshot);
  if (w) return w;
  if (t.status === 'pause') return '已停止';
  if (t.status === 'done') return t.pr ? `已合并 PR #${t.pr}` : '已完成';
  const tl = getTimelineFor(t, snapshot, getModelName).filter((x) => !x.ask);
  if (t.status === 'fail') {
    const why = tl.filter((x) => x.bad).pop()?.title;
    return why ? plainFailure(why) : '没跑完';
  }
  const last = tl[tl.length - 1];
  return getThreadStep(t, snapshot, streams) ?? last?.title ?? '';
}

export function getThreadDot(
  threadId: string,
  snapshot: WorkspaceSnapshot,
): 'run' | 'wait' | 'done' | 'pause' | 'fail' {
  const t = getThreadById(threadId, snapshot);
  if (!t || t.status === 'pause') return 'pause';
  if (t.status === 'fail') return 'fail';
  if (getWaitLabel(threadId, snapshot)) return 'wait';
  if (t.status === 'done') return 'done';
  return 'run';
}

/* ----------------------------------------------------- Bot helpers */

export function getBotConfig(channelId: string, snapshot: WorkspaceSnapshot): BotConfig {
  const existing = snapshot.bots[channelId];
  if (existing) return existing;
  const ch = getChannelById(channelId, snapshot);
  return {
    id: channelId,
    name: `${ch?.name ?? channelId} Bot`,
    color: 'gray',
    workStyle: { report: 'key', tone: 'brief', model: 'auto' },
    context: {
      alwaysIncludeRules: true,
      alwaysIncludePrefsAndDecisions: true,
      fetchProjectMemoryOnDemand: true,
      isolateOtherProjects: true,
    },
    presets: [],
    rules: [],
    memories: [],
  };
}

export function getPresetRules(bot: BotConfig, snapshot: WorkspaceSnapshot): string[] {
  return (bot.presets ?? []).flatMap((pid) => {
    const preset = snapshot.botPresets.find((p) => p.id === pid);
    return preset ? preset.rules : [];
  });
}

export function getBotTokensK(bot: BotConfig, snapshot: WorkspaceSnapshot): number {
  const alwaysMemories = bot.memories.filter((m) => m.kind !== 'proj').map((m) => m.text);
  const allText = [...getPresetRules(bot, snapshot), ...bot.rules, ...alwaysMemories].join('');
  return Math.round((allText.length * 1.6 + 220) / 100) / 10;
}

/* -------------------------------------------------- Schedule helpers */

export function formatScheduleFreq(sc: ScheduleItem): string {
  if (sc.freq === 'every') {
    const ev = sc.every ?? '1h';
    const label = SCHEDULE_EVERY_LABEL[ev] ?? ev.replace('m', ' 分钟').replace('h', ' 小时');
    return `每 ${label}`;
  }
  if (sc.freq === 'weekly') return `每周${sc.day ?? '一'} ${sc.time}`;
  if (sc.freq === 'once') return `${sc.time} 一次`;
  return `${SCHEDULE_FREQ_LABEL[sc.freq] ?? sc.freq} ${sc.time}`;
}

export function formatScheduleNextRun(sc: ScheduleItem): string {
  if (!sc.on) return '已暂停';
  if (sc.freq === 'every') {
    const ev = sc.every ?? '1h';
    const label = SCHEDULE_EVERY_LABEL[ev] ?? ev.replace('m', ' 分钟').replace('h', ' 小时');
    return `${label}后`;
  }
  if (sc.freq === 'weekly') return `周${sc.day ?? '一'} ${sc.time}`;
  return `${sc.time > nowHHMM() ? '今天' : '明天'} ${sc.time}`;
}
