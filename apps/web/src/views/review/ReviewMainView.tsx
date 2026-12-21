import React, { useEffect, useState } from 'react';
import type { ReviewComment, ReviewItem, ReviewSeverity, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import { MarkdownText } from '../../components/MarkdownText';
import { MainHeader, PanelToggleBtn } from '../../components/Primitives';
import { useApp } from '../../store/AppContext';
import {
  computeReviewVerdict,
  FINDING_STATE_LABEL,
  getCiForPr,
  getLatestCiRun,
  getMergeGate,
  getReviewApproval,
  isBlockingSeverity,
  RISK_META,
  SCOPE_LABEL,
  SEV_META,
  sevSummary,
  VERDICT_META,
} from './helpers';

const SEV_ORDER: Record<ReviewSeverity, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

function useElapsedText(active: boolean): string {
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    if (!active) {
      setElapsedMs(0);
      return;
    }
    const start = Date.now();
    setElapsedMs(0);
    const id = window.setInterval(() => {
      setElapsedMs(Date.now() - start);
    }, 100);
    return () => window.clearInterval(id);
  }, [active]);

  return `${(elapsedMs / 1000).toFixed(1)}s`;
}

interface ReviewActionState {
  phase: 'idle' | 'reviewing' | 'fixing' | 'approving' | 'dispatched' | 'error';
  findingId?: string;
  label?: string;
  sessionId?: string;
  threadId?: string;
  error?: string;
  retry?: () => void;
}

export interface ReviewMainViewProps {
  review: ReviewItem | undefined;
  snapshot: WorkspaceSnapshot;
}

export const ReviewMainView: React.FC<ReviewMainViewProps> = ({ review: rv, snapshot }) => {
  const {
    rightPanel,
    toggleRightPanel,
    navigate,
    openModal,
    dispatchAction,
    showToast,
    getModelName,
    mobileListOpen,
    setMobileListOpen,
  } = useApp();

  const [actionState, setActionState] = useState<ReviewActionState>({ phase: 'idle' });
  const isReviewLive =
    actionState.phase === 'reviewing' || (rv ? computeReviewVerdict(rv, snapshot) === 'run' : false);
  const isActionBusy =
    actionState.phase === 'reviewing' ||
    actionState.phase === 'fixing' ||
    actionState.phase === 'approving';
  const elapsed = useElapsedText(isReviewLive || isActionBusy);

  useEffect(() => {
    setActionState({ phase: 'idle' });
  }, [rv?.pr]);

  if (!rv) {
    return (
      <>
        <MainHeader
          bordered
          showMobileListToggle
          onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
          left={<span className="head-title">审查</span>}
        />
        <div className="main-body scroll">
          <div className="empty" style={{ paddingTop: '14vh' }}>
            <div className="serif">暂无代码审查</div>
            <p>当线程提交 PR 后，独立审查 Agent 会自动只读 diff 并输出风险评估与审查意见。</p>
            <div className="row" style={{ justifyContent: 'center', gap: 8 }}>
              <button
                type="button"
                className="btn primary"
                onClick={() => navigate('#/chat')}
              >
                <Icon name="chat" size="sm" />
                去对话发起任务
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => navigate('#/settings/approval')}
              >
                <Icon name="settings" size="sm" />
                配置审查规则
              </button>
            </div>
          </div>
        </div>
      </>
    );
  }

  const verdict = computeReviewVerdict(rv, snapshot);
  const merged = rv.state === 'merged';
  const appr = getReviewApproval(rv.pr, snapshot);
  const gate = appr ? getMergeGate(appr, snapshot) : null;
  const ci = getCiForPr(rv.pr, snapshot);
  const ciLatest = getLatestCiRun(rv.pr, snapshot);
  const scopeLabel = SCOPE_LABEL[snapshot.settings?.review?.scope ?? 'diff'] ?? '只看 diff';
  const blockSetting = snapshot.settings?.review?.block ?? 'P1';

  const sortedFindings = rv.findings.slice().sort((a, b) => {
    const liveA = a.state === 'open' || a.state === 'fixing' ? 0 : 1;
    const liveB = b.state === 'open' || b.state === 'fixing' ? 0 : 1;
    return liveA - liveB || SEV_ORDER[a.sev] - SEV_ORDER[b.sev];
  });

  const linkedThread = snapshot.threads.find((t) => t.id === rv.thread);
  const linkedSessionId =
    linkedThread?.sessions && linkedThread.sessions.length > 0
      ? linkedThread.sessions[linkedThread.sessions.length - 1]
      : undefined;

  const handleFindingAction = async (
    f: ReviewComment,
    action: 'fix' | 'ignore' | 'reopen',
  ) => {
    if (isActionBusy) return;
    if (action === 'fix') {
      setActionState({
        phase: 'fixing',
        findingId: f.id,
        label: `正在将「${f.title}」派发给线程修复…`,
      });
    }
    const res = await dispatchAction<{ sessionId?: string; threadId?: string }>(
      'review.comment.action',
      {
        pr: rv.pr,
        findingId: f.id,
        action,
      },
    );
    if (!res.ok) {
      setActionState({
        phase: 'error',
        findingId: f.id,
        error: res.error || '操作失败，请重试',
        retry: () => void handleFindingAction(f, action),
      });
      return;
    }
    if (action === 'fix') {
      const sid = res.data?.sessionId ?? linkedSessionId;
      const tid = res.data?.threadId ?? rv.thread;
      setActionState({
        phase: 'dispatched',
        label: `已将「${f.title}」交给 ${tid || '编码线程'} 修复`,
        sessionId: sid,
        threadId: tid,
      });
      if (!res.toast) {
        showToast(
          `已交给 ${rv.thread}，修好后自动重新审查`,
          sid ? { label: '查看修复会话', go: `#/sessions/${encodeURIComponent(sid)}` } : undefined,
        );
      }
    } else {
      setActionState({ phase: 'idle' });
      if (action === 'ignore' && !res.toast) {
        showToast(
          isBlockingSeverity(f.sev, blockSetting)
            ? '已忽略，这条不再挡着合并'
            : '已忽略',
        );
      }
    }
  };

  const handleFixAll = async () => {
    if (isActionBusy) return;
    const openCount = rv.findings.filter((f) => f.state === 'open').length;
    setActionState({
      phase: 'fixing',
      label: `正在将 ${openCount} 条审查意见派发给线程修复…`,
    });
    const res = await dispatchAction<{ sessionId?: string; threadId?: string }>('review.fixAll', {
      pr: rv.pr,
    });
    if (!res.ok) {
      setActionState({
        phase: 'error',
        error: res.error || '批量派发修复失败，请重试',
        retry: () => void handleFixAll(),
      });
      return;
    }
    const sid = res.data?.sessionId ?? linkedSessionId;
    const tid = res.data?.threadId ?? rv.thread;
    setActionState({
      phase: 'dispatched',
      label: `已将 ${openCount} 条意见交给 ${tid || '编码线程'} 修复`,
      sessionId: sid,
      threadId: tid,
    });
    if (!res.toast) {
      showToast(
        `${openCount} 条意见已交给 ${rv.thread}，修好后自动重新审查`,
        sid ? { label: '查看修复会话', go: `#/sessions/${encodeURIComponent(sid)}` } : undefined,
      );
    }
  };

  const handleRerun = async () => {
    if (isActionBusy) return;
    setActionState({
      phase: 'reviewing',
      label: 'Diff Review Agent 审查中…',
    });
    const res = await dispatchAction<{ sessionId?: string; threadId?: string }>('review.rerun', {
      pr: rv.pr,
    });
    if (!res.ok) {
      setActionState({
        phase: 'error',
        error: res.error || '重新审查失败，请重试',
        retry: () => void handleRerun(),
      });
      return;
    }
    const sid = res.data?.sessionId;
    if (sid) {
      setActionState({
        phase: 'dispatched',
        label: `PR #${rv.pr} 独立审查已完成`,
        sessionId: sid,
        threadId: res.data?.threadId ?? rv.thread,
      });
    } else {
      setActionState({ phase: 'idle' });
    }
    if (!res.toast) {
      showToast(`PR #${rv.pr} 已完成重新审查`);
    }
  };

  const handleApproveMerge = async () => {
    if (!appr || isActionBusy) return;
    setActionState({
      phase: 'approving',
      label: '正在批准并合并 PR…',
    });
    const res = await dispatchAction('approval.approve', { id: appr.id, pr: rv.pr });
    if (!res.ok) {
      setActionState({
        phase: 'error',
        error: res.error || '批准合并失败，请重试',
        retry: () => void handleApproveMerge(),
      });
      return;
    }
    setActionState({ phase: 'idle' });
    if (!res.toast) {
      showToast(`已批准合并 PR #${rv.pr}`);
    }
  };

  const renderCiChip = () => {
    if (!ci || !ciLatest) return null;
    const okCount = ciLatest.checks.filter((c) => c.status === 'ok').length;
    const failCount = ciLatest.checks.filter((c) => c.status === 'fail').length;
    const total = ciLatest.checks.length;
    const label =
      ciLatest.result === 'ok'
        ? `CI ${total} 项全过`
        : ciLatest.result === 'fail'
          ? `CI 没过 ${failCount} 项`
          : `CI 运行中 ${okCount}/${total}`;
    return (
      <button
        type="button"
        className={`ci-chip ${ciLatest.result}`}
        data-tip={`${ci.provider} · 第 ${ciLatest.n} 次`}
        onClick={() => openModal('ciRun', { id: rv.pr, n: ciLatest.n })}
      >
        {ciLatest.result === 'run' ? (
          <span className="spinner" />
        ) : (
          <Icon name={ciLatest.result === 'ok' ? 'okCircle' : 'xCircle'} size="xs" />
        )}
        {label}
      </button>
    );
  };

  const renderReviewChip = () => {
    const vm = VERDICT_META[verdict];
    const openSummary = verdict === 'block' ? sevSummary(rv, ['open']).split('、')[0] : '';
    return (
      <span
        className={`ci-chip ${vm.cls}`}
        data-tip={`${getModelName(rv.model)} · ${scopeLabel}`}
      >
        {vm.icon ? <Icon name={vm.icon} size="xs" /> : <span className="spinner" />}
        审查 · {vm.label}
        {openSummary ? ` · ${openSummary}` : ''}
      </span>
    );
  };

  const renderVerdictCard = () => {
    if (verdict === 'run' || actionState.phase === 'reviewing') {
      return (
        <div className="card rv-verdict run">
          <div className="rv-v-head">
            <span className="spinner" />
            <span className="rv-v-title">
              Diff Review Agent 审查中… <span className="num muted">{elapsed}</span>
            </span>
            <div className="grow" />
            <span className="tag">{getModelName(rv.model)} · 独立上下文</span>
          </div>
          <div className="rv-sum">
            {getModelName(rv.model)} 正在只读 diff：{rv.files.length} 个文件 +{rv.add} −{rv.del}
          </div>
        </div>
      );
    }

    const vm = VERDICT_META[verdict];
    const [riskLabel, riskCls] = RISK_META[rv.risk ?? 'low'];

    return (
      <div className={`card rv-verdict ${vm.cls}`}>
        <div className="rv-v-head" style={{ flexWrap: 'wrap' }}>
          {vm.icon ? <Icon name={vm.icon} size="sm" /> : <span className="spinner" />}
          <span className="rv-v-title">{merged ? '已合并' : vm.label}</span>
          <span className={`tag rv-risk ${riskCls}`}>{riskLabel}</span>
          <span className="tag outline" style={{ fontSize: 12.5 }}>
            {getModelName(rv.model)}
            {rv.tokens ? ` · ${rv.tokens}` : ''}
          </span>
          <div className="grow" />
          <span className="muted">
            第 {rv.round} 次审查 · {rv.time}
          </span>
        </div>

        <MarkdownText text={rv.summary} className="rv-sum" />

        <div className="rv-gate">
          {renderCiChip()}
          {renderReviewChip()}
        </div>

        {!merged && (
          <div className="rv-acts">
            {verdict === 'block' ? (
              <>
                <button
                  type="button"
                  className="btn primary"
                  disabled={isActionBusy}
                  onClick={() => void handleFixAll()}
                >
                  {actionState.phase === 'fixing' && !actionState.findingId ? (
                    <>
                      <span className="spinner" />
                      派发修复中… {elapsed}
                    </>
                  ) : (
                    '全部交给线程修'
                  )}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={isActionBusy}
                  onClick={() => void handleRerun()}
                >
                  重新审查
                </button>
              </>
            ) : appr && gate ? (
              <>
                <button
                  type="button"
                  className="btn primary"
                  disabled={!gate.ok || isActionBusy}
                  onClick={() => void handleApproveMerge()}
                >
                  {actionState.phase === 'approving' ? (
                    <>
                      <span className="spinner" />
                      合并中… {elapsed}
                    </>
                  ) : gate.ok ? (
                    '批准合并'
                  ) : (
                    gate.label
                  )}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={isActionBusy}
                  onClick={() => void handleRerun()}
                >
                  重新审查
                </button>
                <div className="grow" />
                <button
                  type="button"
                  className="btn ghost danger"
                  disabled={isActionBusy}
                  onClick={() => openModal('reject', { id: appr.id })}
                >
                  拒绝
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn"
                disabled={isActionBusy}
                onClick={() => void handleRerun()}
              >
                重新审查
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <MainHeader
        bordered
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={
          <span className="head-title ellipsis">
            PR #{rv.pr} {rv.title}
          </span>
        }
        right={
          <>
            <button
              type="button"
              className="btn"
              onClick={() => showToast(`已在浏览器打开 PR #${rv.pr}`)}
            >
              <Icon name="external" size="sm" />
              在 GitHub 打开
            </button>
            <PanelToggleBtn
              open={Boolean(rightPanel.review)}
              onToggle={() => toggleRightPanel('review')}
            />
          </>
        }
      />

      <div className="main-body scroll">
        <div className="page narrow" style={{ paddingTop: 20 }}>
          {renderVerdictCard()}

          {(actionState.phase === 'error' ||
            actionState.phase === 'fixing' ||
            actionState.phase === 'approving' ||
            actionState.phase === 'dispatched') && (
            <div
              className="card"
              style={{
                padding: '10px 14px',
                marginTop: -14,
                marginBottom: 20,
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                background:
                  actionState.phase === 'error'
                    ? 'var(--danger-soft)'
                    : actionState.phase === 'dispatched'
                      ? 'var(--ok-soft)'
                      : 'var(--bg-200)',
                boxShadow:
                  actionState.phase === 'error'
                    ? 'inset 0 0 0 1px color-mix(in srgb, var(--danger) 35%, transparent)'
                    : actionState.phase === 'dispatched'
                      ? 'inset 0 0 0 1px color-mix(in srgb, var(--ok) 35%, transparent)'
                      : 'inset 0 0 0 0.5px var(--border-strong)',
              }}
            >
              {(actionState.phase === 'fixing' || actionState.phase === 'approving') && (
                <>
                  <span className="spinner" />
                  <span className="grow">
                    {actionState.label} <span className="num muted">{elapsed}</span>
                  </span>
                </>
              )}
              {actionState.phase === 'error' && (
                <>
                  <Icon name="xCircle" size="sm" style={{ color: 'var(--danger)' }} />
                  <span className="grow" style={{ color: 'var(--danger)' }}>
                    {actionState.error}
                  </span>
                  {actionState.retry && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => actionState.retry?.()}
                    >
                      重试
                    </button>
                  )}
                </>
              )}
              {actionState.phase === 'dispatched' && (
                <>
                  <Icon name="okCircle" size="sm" style={{ color: 'var(--ok)' }} />
                  <span className="grow" style={{ fontWeight: 500 }}>
                    {actionState.label}
                  </span>
                  {(actionState.sessionId || actionState.threadId) && (
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() =>
                        navigate(
                          actionState.sessionId
                            ? `#/sessions/${encodeURIComponent(actionState.sessionId)}`
                            : `#/task/${encodeURIComponent(actionState.threadId!)}`,
                        )
                      }
                    >
                      {actionState.sessionId ? '查看修复会话 →' : `查看线程 ${actionState.threadId} →`}
                    </button>
                  )}
                </>
              )}
            </div>
          )}

          {verdict !== 'run' && actionState.phase !== 'reviewing' && (
            <div className="section">
              <div className="section-head">
                <span className="section-title">意见</span>
                <span className="muted">
                  {sortedFindings.length > 0 ? `${sortedFindings.length} 条` : ''}
                </span>
              </div>

              {sortedFindings.length > 0 ? (
                <div className="col" style={{ gap: 12 }}>
                  {sortedFindings.map((f) => {
                    const [sevLabel, sevCls] = SEV_META[f.sev];
                    const settled = f.state !== 'open' && f.state !== 'fixing';
                    return (
                      <div
                        key={f.id}
                        className={`card rv-f ${settled ? 'settled' : ''}`}
                      >
                        <div className="rv-f-head">
                          <span className={`sev ${sevCls}`}>{sevLabel}</span>
                          <span className="card-title grow">{f.title}</span>
                        </div>
                        <button
                          type="button"
                          className="rv-file mono"
                          onClick={() =>
                            showToast(`已在编辑器里打开 ${f.file}:${f.line}`)
                          }
                        >
                          {f.file}:{f.line}
                        </button>
                        <MarkdownText text={f.body} className="rv-body" />
                        {f.code.length > 0 && (
                          <div className="diff">
                            {f.code.map((ln, idx) => (
                              <div
                                key={`${ln.line}-${idx}`}
                                className={`diff-line ${
                                  ln.sign === '+' ? 'add' : ln.sign === '-' ? 'del' : ''
                                }`}
                              >
                                <span className="ln">{ln.line}</span>
                                <span className="sg">{ln.sign.trim()}</span>
                                <span>{ln.code}</span>
                              </div>
                            ))}
                          </div>
                        )}
                        <div className="rv-fix">
                          <span className="muted">建议</span>
                          <MarkdownText text={f.fix} className="grow" />
                        </div>
                        <div className="rv-acts">
                          {f.state === 'open' ? (
                            <>
                              <button
                                type="button"
                                className="btn"
                                disabled={isActionBusy}
                                onClick={() => void handleFindingAction(f, 'fix')}
                              >
                                {actionState.phase === 'fixing' &&
                                actionState.findingId === f.id ? (
                                  <>
                                    <span className="spinner" />
                                    派发中… {elapsed}
                                  </>
                                ) : (
                                  '交给线程修'
                                )}
                              </button>
                              <button
                                type="button"
                                className="btn ghost"
                                disabled={isActionBusy}
                                onClick={() => void handleFindingAction(f, 'ignore')}
                              >
                                忽略
                              </button>
                            </>
                          ) : f.state === 'fixing' ? (
                            <span className="row muted" style={{ gap: 8 }}>
                              <span className="spinner" />
                              <span>{rv.thread} 正在修</span>
                              {(linkedSessionId || rv.thread) && (
                                <button
                                  type="button"
                                  className="text-btn"
                                  onClick={() =>
                                    navigate(
                                      linkedSessionId
                                        ? `#/sessions/${encodeURIComponent(linkedSessionId)}`
                                        : `#/task/${encodeURIComponent(rv.thread)}`,
                                    )
                                  }
                                >
                                  {linkedSessionId ? '查看会话 →' : '查看线程 →'}
                                </button>
                              )}
                            </span>
                          ) : (
                            <>
                              <span className="muted">{FINDING_STATE_LABEL[f.state]}</span>
                              {f.state === 'ignored' && (
                                <button
                                  type="button"
                                  className="text-btn"
                                  onClick={() => void handleFindingAction(f, 'reopen')}
                                >
                                  撤销
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="card pad muted">没有意见</div>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
};
