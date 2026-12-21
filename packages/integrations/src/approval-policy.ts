import { z } from 'zod';
import type {
  AppSettings,
  ApprovalLevel,
  CiRun,
  CiRunAttempt,
  ReviewItem,
  ReviewSeverity,
  ReviewVerdict,
} from '@dynamic/protocol';

export const ApprovalActionSchema = z.enum([
  'read',
  'commit',
  'push',
  'draft',
  'merge',
  'force',
  'delete',
  'release',
]);
export type ApprovalAction = z.infer<typeof ApprovalActionSchema>;

export interface ApprovalEvaluation {
  action: ApprovalAction | string;
  level: ApprovalLevel;
  allowed: boolean;
  requiresAsk: boolean;
  reason: string;
}

export type MergeGateButtonLabel =
  | '批准合并'
  | '等 CI 通过'
  | '等审查通过'
  | '等 CI 和审查';

export interface MergeGateResult {
  canMerge: boolean;
  buttonLabel: MergeGateButtonLabel;
  ciPassed: boolean;
  reviewPassed: boolean;
  ciResult: CiRunAttempt['result'] | null;
  reviewVerdict: ReviewVerdict | null;
}

const ACTION_ALIASES: Record<string, ApprovalAction> = {
  read: 'read',
  'a.read': 'read',
  'auth.status': 'read',
  'pr.list': 'read',
  'pr.view': 'read',
  'pr.diff': 'read',
  'pr.checks': 'read',
  'run.log_failed': 'read',
  'tools/list': 'read',
  'resources/list': 'read',
  commit: 'commit',
  'a.commit': 'commit',
  'git.commit': 'commit',
  push: 'push',
  'a.push': 'push',
  'git.push': 'push',
  draft: 'draft',
  'a.draft': 'draft',
  'pr.draft': 'draft',
  'pr.create_draft': 'draft',
  'pr.create': 'draft',
  merge: 'merge',
  'a.merge': 'merge',
  'pr.merge': 'merge',
  force: 'force',
  'a.force': 'force',
  'git.force_push': 'force',
  delete: 'delete',
  'a.delete': 'delete',
  'branch.delete': 'delete',
  'repo.delete': 'delete',
  release: 'release',
  'a.release': 'release',
  'release.publish': 'release',
  'pr.comment': 'release',
};

const ACTION_LABELS: Record<ApprovalAction, string> = {
  read: '读取 Issue、PR 或 CI 日志',
  commit: '隔离 worktree 内的本地提交',
  push: '推送 agent/* 分支',
  draft: '创建 Draft PR',
  merge: '合并到主分支',
  force: '强制推送',
  delete: '删除分支或仓库',
  release: '发布版本或对外操作',
};

const BLOCKING_SEVERITIES: Record<AppSettings['review']['block'], readonly ReviewSeverity[]> = {
  P0: ['P0'],
  P1: ['P0', 'P1'],
  P2: ['P0', 'P1', 'P2'],
};

/**
 * Normalize an arbitrary action string (including Prototype `a.*` keys or tool verbs)
 * into a canonical ApprovalAction if recognized.
 */
export function normalizeApprovalAction(action: string): ApprovalAction | null {
  const key = action.trim().toLowerCase();
  if (key in ACTION_ALIASES) {
    return ACTION_ALIASES[key];
  }
  return null;
}

/**
 * Evaluate a requested action against the current AppSettings approval policy (`a.*`).
 *
 * - L0: allowed automatically (silent)
 * - L1: allowed with async user notification
 * - L2: blocked until explicit human approval (`requiresAsk: true`)
 *
 * Unknown actions fail safe to L2.
 */
export function evaluateApprovalAction(
  action: ApprovalAction | string,
  settings: AppSettings,
): ApprovalEvaluation {
  const canonical = normalizeApprovalAction(action);

  if (!canonical) {
    return {
      action,
      level: 'L2',
      allowed: false,
      requiresAsk: true,
      reason: `未知操作 "${action}"，按安全默认规则升级为 L2，需人工审批确认`,
    };
  }

  let level: ApprovalLevel = settings.approval[canonical];
  let elevatedByReleaseAsk = false;

  // Per docs/04 §6: turning on "发版前再问我一次" (rel.ask) enforces L2 on release.
  if (canonical === 'release' && settings.release.ask && level !== 'L2') {
    level = 'L2';
    elevatedByReleaseAsk = true;
  }

  const label = ACTION_LABELS[canonical];

  if (level === 'L0') {
    return {
      action: canonical,
      level: 'L0',
      allowed: true,
      requiresAsk: false,
      reason: `L0 · 自动执行：${label}`,
    };
  }

  if (level === 'L1') {
    return {
      action: canonical,
      level: 'L1',
      allowed: true,
      requiresAsk: false,
      reason: `L1 · 允许执行并异步告知：${label}`,
    };
  }

  return {
    action: canonical,
    level: 'L2',
    allowed: false,
    requiresAsk: true,
    reason: elevatedByReleaseAsk
      ? `L2 · 已开启「发版前再问我一次」，${label}需人工审批`
      : `L2 · 高风险操作，${label}需人工审批后放行`,
  };
}

/**
 * Check whether a review finding severity blocks merge under the configured threshold.
 */
export function isBlockingSeverity(
  severity: ReviewSeverity,
  threshold: AppSettings['review']['block'],
): boolean {
  return BLOCKING_SEVERITIES[threshold].includes(severity);
}

/**
 * Compute the effective review verdict from a ReviewItem and configured blocking threshold,
 * matching Prototype `review.js` rules (`reviewVerdict`).
 */
export function computeReviewVerdict(
  review: ReviewItem | null | undefined,
  blockThreshold: AppSettings['review']['block'],
): ReviewVerdict | null {
  if (!review) return null;
  if (review.state === 'run') return 'run';

  const blockingFindings = review.findings.filter((f) =>
    isBlockingSeverity(f.sev, blockThreshold),
  );

  if (blockingFindings.some((f) => f.state === 'open')) {
    return 'block';
  }
  if (blockingFindings.some((f) => f.state === 'fixing')) {
    return 'fixing';
  }

  // If no findings exist, honor an explicit non-ok verdict or pending null verdict.
  if (review.findings.length === 0) {
    if (review.verdict === null) return null;
    return review.verdict;
  }

  // When findings exist and none of the blocking ones are open/fixing:
  // if review hasn't concluded yet (`verdict === null`), stay null; otherwise approved (`ok`).
  if (review.verdict === null) {
    return null;
  }
  return 'ok';
}

/**
 * Determine whether the latest CI run has passed all checks.
 */
export function isCiRunPassed(ciRun: CiRun | null | undefined): {
  passed: boolean;
  result: CiRunAttempt['result'] | null;
} {
  if (!ciRun || ciRun.runs.length === 0) {
    return { passed: false, result: null };
  }
  const latest = ciRun.runs[ciRun.runs.length - 1];
  const allChecksGreen = latest.checks.every(
    (check) => check.status === 'ok' || check.status === 'skip',
  );
  const passed = latest.result === 'ok' && allChecksGreen;
  return { passed, result: latest.result };
}

/**
 * Evaluate the CI + Review dual merge gate (docs/00 §4.1 & Prototype review.js).
 *
 * - CI gate passes when `!settings.ci.required` OR latest CI run passed all checks.
 * - Review gate passes when `!settings.review.required` OR effective review verdict is `'ok'` (approve)
 *   with no open/fixing findings at or above `settings.review.block`.
 * - Returns exact UI button labels:
 *   `'批准合并' | '等 CI 通过' | '等审查通过' | '等 CI 和审查'`.
 */
export function evaluateMergeGate(
  ciRun: CiRun | null | undefined,
  review: ReviewItem | null | undefined,
  settings: AppSettings,
): MergeGateResult {
  const ciStatus = isCiRunPassed(ciRun);
  const ciPassed = !settings.ci.required || ciStatus.passed;

  const verdict = computeReviewVerdict(review, settings.review.block);
  const reviewPassed = !settings.review.required || verdict === 'ok';

  const canMerge = ciPassed && reviewPassed;
  const buttonLabel: MergeGateButtonLabel = canMerge
    ? '批准合并'
    : !ciPassed && !reviewPassed
      ? '等 CI 和审查'
      : !ciPassed
        ? '等 CI 通过'
        : '等审查通过';

  return {
    canMerge,
    buttonLabel,
    ciPassed,
    reviewPassed,
    ciResult: ciStatus.result,
    reviewVerdict: verdict,
  };
}

/**
 * Stateful policy wrapper for evaluating actions and merge gates against settings.
 */
export class ApprovalPolicy {
  private settings: AppSettings;

  constructor(settings: AppSettings) {
    this.settings = settings;
  }

  getSettings(): AppSettings {
    return this.settings;
  }

  updateSettings(settings: AppSettings): void {
    this.settings = settings;
  }

  evaluate(action: ApprovalAction | string, overrideSettings?: AppSettings): ApprovalEvaluation {
    return evaluateApprovalAction(action, overrideSettings ?? this.settings);
  }

  checkLevel(action: ApprovalAction | string, overrideSettings?: AppSettings): ApprovalLevel {
    return this.evaluate(action, overrideSettings).level;
  }

  evaluateMergeGate(
    ciRun: CiRun | null | undefined,
    review: ReviewItem | null | undefined,
    overrideSettings?: AppSettings,
  ): MergeGateResult {
    return evaluateMergeGate(ciRun, review, overrideSettings ?? this.settings);
  }
}
