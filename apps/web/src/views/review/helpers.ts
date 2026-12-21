import type {
  AskCard,
  CiCheckStatus,
  CiRun,
  CiRunAttempt,
  ReviewFindingState,
  ReviewItem,
  ReviewRisk,
  ReviewSeverity,
  ReviewVerdict,
  WorkspaceSnapshot,
} from '@dynamic/protocol';
import type { IconName } from '../../components/Icons';

export const SEV_META: Record<ReviewSeverity, [string, string]> = {
  P0: ['P0 阻断', 'p0'],
  P1: ['P1 必须修', 'p1'],
  P2: ['P2 建议修', 'p2'],
  P3: ['P3 可选', 'p3'],
};

export const RISK_META: Record<ReviewRisk, [string, string]> = {
  low: ['低风险', 'ok'],
  mid: ['中风险', 'warn'],
  high: ['高风险', 'bad'],
};

export const FINDING_STATE_LABEL: Record<ReviewFindingState, string> = {
  open: '待处理',
  fixing: '线程正在修',
  fixed: '已修复',
  ignored: '已忽略',
};

export const SCOPE_LABEL: Record<string, string> = {
  diff: '只看 diff',
  'diff+sig': '看 diff 和被改函数的签名',
  'diff+callers': '看 diff 和调用方',
};

export const BLOCK_LEVEL_LABEL: Record<string, string> = {
  P0: 'P0 阻断',
  P1: 'P0 或 P1',
  P2: 'P0 – P2',
};

export const REVIEW_AFTER_LABEL: Record<string, string> = {
  ask: '先告诉我，由我决定',
  fix: '自动交给线程修',
};

export const VERDICT_META: Record<
  ReviewVerdict,
  { icon: IconName | null; label: string; cls: string }
> = {
  ok: { icon: 'okCircle', label: '可以合并', cls: 'ok' },
  block: { icon: 'xCircle', label: '不建议合并', cls: 'fail' },
  fixing: { icon: null, label: '修复中', cls: 'run' },
  run: { icon: null, label: '审查中', cls: 'run' },
};

export const CI_CHECK_META: Record<CiCheckStatus, { icon: IconName | null; cls: string }> = {
  ok: { icon: 'okCircle', cls: 'ok' },
  fail: { icon: 'xCircle', cls: 'bad' },
  run: { icon: null, cls: 'run' },
  wait: { icon: 'clock', cls: 'wait' },
  skip: { icon: 'minus', cls: 'skip' },
};

export function isBlockingSeverity(
  sev: ReviewSeverity,
  blockSetting: 'P0' | 'P1' | 'P2' = 'P1',
): boolean {
  if (blockSetting === 'P0') return sev === 'P0';
  if (blockSetting === 'P2') return sev === 'P0' || sev === 'P1' || sev === 'P2';
  return sev === 'P0' || sev === 'P1';
}

export function computeReviewVerdict(
  r: ReviewItem,
  snapshot: WorkspaceSnapshot,
): ReviewVerdict {
  if (r.state === 'run') return 'run';
  const blockLevel = snapshot.settings?.review?.block ?? 'P1';
  const hard = r.findings.filter((f) => isBlockingSeverity(f.sev, blockLevel));
  if (hard.some((f) => f.state === 'open')) return 'block';
  if (hard.some((f) => f.state === 'fixing')) return 'fixing';
  return 'ok';
}

export function isReviewVisible(r: ReviewItem, snapshot: WorkspaceSnapshot): boolean {
  if (r.state !== 'run') return true;
  const thread = snapshot.threads.find((t) => t.id === r.thread);
  return thread?.pr === r.pr;
}

export function getVisibleReviews(snapshot: WorkspaceSnapshot): ReviewItem[] {
  return Object.values(snapshot.reviews ?? {})
    .filter((r) => isReviewVisible(r, snapshot))
    .sort((a, b) => b.pr - a.pr);
}

export function isAskPending(ask: AskCard, snapshot: WorkspaceSnapshot): boolean {
  const ap = snapshot.approvals?.[ask.id];
  return !ap || ap.state === 'pending';
}

export function getReviewApproval(
  pr: number,
  snapshot: WorkspaceSnapshot,
): AskCard | undefined {
  return snapshot.asks.find(
    (a) => a.kind === 'merge' && a.review === pr && isAskPending(a, snapshot),
  );
}

export function getReviewsNeedingYou(snapshot: WorkspaceSnapshot): ReviewItem[] {
  return getVisibleReviews(snapshot).filter((r) => {
    if (r.state === 'merged') return false;
    const v = computeReviewVerdict(r, snapshot);
    return v === 'block' || (v === 'ok' && Boolean(getReviewApproval(r.pr, snapshot)));
  });
}

export function sevSummary(
  r: ReviewItem,
  states: ReviewFindingState[] = ['open', 'fixing'],
): string {
  const counts: Partial<Record<ReviewSeverity, number>> = {};
  for (const f of r.findings) {
    if (states.includes(f.state)) {
      counts[f.sev] = (counts[f.sev] ?? 0) + 1;
    }
  }
  return (['P0', 'P1', 'P2', 'P3'] as ReviewSeverity[])
    .filter((sev) => (counts[sev] ?? 0) > 0)
    .map((sev) => `${counts[sev]} 条 ${sev}`)
    .join('、');
}

export function getCiForPr(pr: number, snapshot: WorkspaceSnapshot): CiRun | undefined {
  return snapshot.ciRuns?.[String(pr)];
}

export function getLatestCiRun(pr: number, snapshot: WorkspaceSnapshot): CiRunAttempt | undefined {
  const ci = getCiForPr(pr, snapshot);
  if (!ci || ci.runs.length === 0) return undefined;
  return ci.runs[ci.runs.length - 1];
}

export function getMergeGate(
  ask: AskCard,
  snapshot: WorkspaceSnapshot,
): { ok: boolean; label: string } {
  const ciRequired = snapshot.settings?.ci?.required ?? true;
  const rvRequired = snapshot.settings?.review?.required ?? true;

  const ciLatest = ask.ci ? getLatestCiRun(ask.ci, snapshot) : undefined;
  const ciOk = !ask.ci || !ciRequired || ciLatest?.result === 'ok';

  const rvItem = ask.review ? snapshot.reviews?.[String(ask.review)] : undefined;
  const rvOk =
    !ask.review ||
    !rvRequired ||
    (rvItem ? computeReviewVerdict(rvItem, snapshot) === 'ok' : true);

  if (ciOk && rvOk) return { ok: true, label: '批准合并' };
  if (!ciOk && !rvOk) return { ok: false, label: '等 CI 和审查' };
  if (!ciOk) return { ok: false, label: '等 CI 通过' };
  return { ok: false, label: '等审查通过' };
}
