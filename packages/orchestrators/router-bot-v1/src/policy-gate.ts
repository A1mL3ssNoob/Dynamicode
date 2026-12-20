import crypto from 'node:crypto';
import {
  ApprovalPolicy,
  evaluateApprovalAction,
  evaluateMergeGate,
  type ApprovalEvaluation,
  type MergeGateResult,
} from '@dynamic/integrations';
import {
  AskCardSchema,
  type AppSettings,
  type AskCard,
  type AskKind,
  type AskOption,
  type CiRun,
  type ReviewItem,
} from '@dynamic/protocol';

export type GatedActionKind =
  | 'read'
  | 'commit'
  | 'push'
  | 'draft'
  | 'merge'
  | 'force'
  | 'delete'
  | 'release'
  | 'login'
  | 'secret'
  | 'decide'
  | string;

export interface AskCardActionButton {
  id: string;
  label: string;
  variant: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  disabledReason?: string;
}

export interface PolicyInterceptInput {
  action: GatedActionKind;
  taskId: string;
  sessionId: string;
  settings: AppSettings;
  title?: string;
  doing?: string;
  why?: string;
  after?: string;
  detail?: string;
  pr?: number;
  ciRun?: CiRun | null;
  review?: ReviewItem | null;
  where?: string;
  secretKey?: string;
  projectId?: string;
  options?: AskOption[];
  recommendedOptionId?: string;
  time?: string;
}

export interface PolicyInterceptResult {
  allowed: boolean;
  requiresAsk: boolean;
  evaluation: ApprovalEvaluation;
  mergeGate?: MergeGateResult;
  askCard?: AskCard;
  actions: AskCardActionButton[];
}

export interface MergeGateCheckResult extends MergeGateResult {
  blockedReason: string | null;
  actions: AskCardActionButton[];
}

const HUMAN_ONLY_ACTIONS = new Set(['login', 'secret', 'decide']);

function shortNow(time?: string): string {
  if (time) return time;
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function mapActionToAskKind(action: string): AskKind {
  const lower = action.trim().toLowerCase();
  if (lower === 'login') return 'login';
  if (lower === 'secret') return 'secret';
  if (lower === 'decide') return 'decide';
  if (lower === 'merge' || lower === 'pr.merge' || lower === 'a.merge') return 'merge';
  // Force/delete/release/unknown L2 confirmations use `decide` unless they are merge
  return 'decide';
}

function defaultAskCopy(action: string, input: PolicyInterceptInput): {
  title: string;
  doing: string;
  why: string;
  after: string;
  detail: string;
} {
  const lower = action.trim().toLowerCase();
  if (lower === 'merge' || lower === 'pr.merge' || lower === 'a.merge') {
    const prLabel = input.pr ? `PR #${input.pr}` : '当前 PR';
    return {
      title: input.title ?? `合并 ${prLabel} 到 main？`,
      doing: input.doing ?? `${prLabel} 的改动已准备好，等待合并确认`,
      why: input.why ?? '合并到主分支属于 L2 不可撤销操作，必须由你批准',
      after: input.after ?? '批准后自动合并并清理临时分支',
      detail: input.detail ?? `任务 ${input.taskId} 请求合并 ${prLabel}`,
    };
  }
  if (lower === 'login') {
    const target = input.where ?? '第三方服务';
    return {
      title: input.title ?? `请登录 ${target}`,
      doing: input.doing ?? `任务 ${input.taskId} 需要访问 ${target}`,
      why: input.why ?? '登录与二次验证只有你能亲自完成',
      after: input.after ?? '登录完成后继续执行剩余步骤',
      detail: input.detail ?? `请在 ${target} 完成登录授权`,
    };
  }
  if (lower === 'secret') {
    const keyName = input.secretKey ?? 'API_KEY';
    return {
      title: input.title ?? `需要填入密钥 ${keyName}`,
      doing: input.doing ?? `任务 ${input.taskId} 缺少运行所需的密钥`,
      why: input.why ?? '密钥不会自动猜测，需要你安全填入当前项目环境',
      after: input.after ?? '填入后自动继续运行测试与构建',
      detail: input.detail ?? `密钥 ${keyName} 仅写入当前项目隔离环境`,
    };
  }
  if (lower === 'force' || lower === 'git.force_push' || lower === 'a.force') {
    return {
      title: input.title ?? '确认执行强制推送（force push）？',
      doing: input.doing ?? `任务 ${input.taskId} 请求覆盖远端分支历史`,
      why: input.why ?? '强制推送会重写远端提交历史，属于 L2 高风险操作',
      after: input.after ?? '确认后推送更新后的分支',
      detail: input.detail ?? `强制推送操作需要你显式确认`,
    };
  }
  if (lower === 'delete' || lower === 'branch.delete' || lower === 'repo.delete' || lower === 'a.delete') {
    return {
      title: input.title ?? '确认执行删除操作？',
      doing: input.doing ?? `任务 ${input.taskId} 请求删除分支或资源`,
      why: input.why ?? '删除操作不可撤销，属于 L2 高风险操作',
      after: input.after ?? '确认后执行删除并回报结果',
      detail: input.detail ?? `删除操作需要你显式确认`,
    };
  }
  if (lower === 'release' || lower === 'release.publish' || lower === 'a.release') {
    return {
      title: input.title ?? '确认发布新版本？',
      doing: input.doing ?? `任务 ${input.taskId} 已完成构建，准备对外发版`,
      why: input.why ?? '发版属于对外可见的 L2 操作，需由你确认',
      after: input.after ?? '确认后发布版本并推送更新通知',
      detail: input.detail ?? `发版前人工确认`,
    };
  }
  return {
    title: input.title ?? `请确认下一步方案`,
    doing: input.doing ?? `任务 ${input.taskId} 遇到需要你拍板的选项`,
    why: input.why ?? '存在多个可行方向，先向你一次问清并给出推荐答案',
    after: input.after ?? '选择后按你确定的方案继续执行',
    detail: input.detail ?? `需要你的决定以继续任务 ${input.taskId}`,
  };
}

/**
 * Policy & Approval Gate wrapping `@dynamic/integrations`'s `ApprovalPolicy` and `evaluateMergeGate`.
 *
 * Enforces:
 * - L0 silent allow, L1 allow + async notify, L2 intercept into structured AskCard
 * - Human-only gates (`login`, `secret`, `decide`) always produce attention-first AskCards
 * - CI + Review dual merge gate before allowing any merge action
 */
export class PolicyGate {
  private readonly policy: ApprovalPolicy;

  constructor(settings: AppSettings) {
    this.policy = new ApprovalPolicy(settings);
  }

  updateSettings(settings: AppSettings): void {
    this.policy.updateSettings(settings);
  }

  getSettings(): AppSettings {
    return this.policy.getSettings();
  }

  /**
   * Check CI + Review dual merge gate (docs/00 §4.1) and return actionable button state.
   */
  checkMergeGate(
    ciRun: CiRun | null | undefined,
    review: ReviewItem | null | undefined,
    overrideSettings?: AppSettings,
  ): MergeGateCheckResult {
    const settings = overrideSettings ?? this.policy.getSettings();
    const gate = evaluateMergeGate(ciRun, review, settings);

    let blockedReason: string | null = null;
    if (!gate.canMerge) {
      if (!gate.ciPassed && !gate.reviewPassed) {
        blockedReason = 'CI 尚未全部通过且代码审查尚未放行，暂不允许合并';
      } else if (!gate.ciPassed) {
        blockedReason = 'CI 尚未全部通过，暂不允许合并';
      } else {
        blockedReason = `代码审查尚未通过（阻断级别：${settings.review.block}），暂不允许合并`;
      }
    }

    const actions: AskCardActionButton[] = [
      {
        id: 'approve',
        label: gate.buttonLabel,
        variant: 'primary',
        disabled: !gate.canMerge,
        ...(blockedReason ? { disabledReason: blockedReason } : {}),
      },
      {
        id: 'reject',
        label: '先不合',
        variant: 'secondary',
      },
    ];

    return {
      ...gate,
      blockedReason,
      actions,
    };
  }

  /**
   * Evaluate any action against the approval policy and build an attention-first `AskCard`
   * (`type · thread -> question -> progress/reason/after -> actions`) whenever interception is required.
   */
  evaluateAndBuildAskCard(input: PolicyInterceptInput): PolicyInterceptResult {
    const lower = input.action.trim().toLowerCase();
    const isHumanOnly = HUMAN_ONLY_ACTIONS.has(lower);

    const evaluation: ApprovalEvaluation = isHumanOnly
      ? {
          action: lower,
          level: 'L2',
          allowed: false,
          requiresAsk: true,
          reason:
            lower === 'login'
              ? 'L2 · 登录/授权必须由用户亲自操作'
              : lower === 'secret'
                ? 'L2 · 密钥输入必须由用户亲自提供'
                : 'L2 · 需求歧义或方案决策需要用户确认',
        }
      : evaluateApprovalAction(input.action, input.settings);

    const isMerge = lower === 'merge' || lower === 'pr.merge' || lower === 'a.merge';
    const mergeGate = isMerge
      ? this.checkMergeGate(input.ciRun, input.review, input.settings)
      : undefined;

    // If L0 or L1 (and not a blocked merge), allow execution without AskCard
    if (!evaluation.requiresAsk && (!mergeGate || mergeGate.canMerge)) {
      return {
        allowed: true,
        requiresAsk: false,
        evaluation,
        ...(mergeGate ? { mergeGate } : {}),
        actions: [],
      };
    }

    const kind = mapActionToAskKind(lower);
    const copy = defaultAskCopy(lower, input);
    const idPrefix = kind === 'merge' ? 'ap' : 'ask';
    const id = `${idPrefix}-${input.pr ?? crypto.randomBytes(3).toString('hex')}`;

    const askCard = AskCardSchema.parse({
      id,
      kind,
      task: input.taskId,
      session: input.sessionId,
      time: shortNow(input.time),
      title: copy.title,
      doing: copy.doing,
      why: copy.why,
      after: copy.after,
      detail: copy.detail,
      ...(input.pr ? { pr: input.pr, ci: input.pr, review: input.pr } : {}),
      ...(input.where ? { where: input.where } : {}),
      ...(input.secretKey ? { key: input.secretKey } : {}),
      ...(input.projectId ? { project: input.projectId } : {}),
      ...(kind === 'decide' && input.options && input.options.length > 0
        ? {
            options: input.options,
            rec: input.recommendedOptionId ?? input.options[0].id,
          }
        : kind === 'decide' && !isHumanOnly
          ? {
              options: [
                { id: 'approve', label: '批准执行', note: '按上述说明放行此高风险操作' },
                { id: 'reject', label: '拒绝并暂停', note: '暂不执行，保持当前状态' },
              ],
              rec: 'reject',
            }
          : {}),
    });

    let actions: AskCardActionButton[];
    if (isMerge && mergeGate) {
      actions = mergeGate.actions;
    } else if (kind === 'login') {
      actions = [
        { id: 'resolved', label: '我已登录', variant: 'primary' },
        { id: 'skip', label: '稍后处理', variant: 'secondary' },
      ];
    } else if (kind === 'secret') {
      actions = [
        { id: 'resolved', label: '保存并继续', variant: 'primary' },
        { id: 'skip', label: '取消', variant: 'secondary' },
      ];
    } else if (askCard.options && askCard.options.length > 0) {
      actions = askCard.options.map((opt) => ({
        id: opt.id,
        label: opt.label,
        variant: opt.id === askCard.rec ? 'primary' : 'secondary',
      }));
    } else {
      actions = [
        { id: 'approve', label: '确认执行', variant: 'primary' },
        { id: 'reject', label: '拒绝', variant: 'danger' },
      ];
    }

    return {
      allowed: false,
      requiresAsk: true,
      evaluation,
      ...(mergeGate ? { mergeGate } : {}),
      askCard,
      actions,
    };
  }

  /**
   * Re-verify dual merge gate right before executing an approved merge.
   */
  canExecuteMergeApproval(
    ciRun: CiRun | null | undefined,
    review: ReviewItem | null | undefined,
    overrideSettings?: AppSettings,
  ): { ok: boolean; gate: MergeGateCheckResult } {
    const gate = this.checkMergeGate(ciRun, review, overrideSettings);
    return {
      ok: gate.canMerge,
      gate,
    };
  }
}
