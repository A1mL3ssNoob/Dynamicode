import React from 'react';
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

  const handleFindingAction = async (
    f: ReviewComment,
    action: 'fix' | 'ignore' | 'reopen',
  ) => {
    const res = await dispatchAction('review.comment.action', {
      pr: rv.pr,
      findingId: f.id,
      action,
    });
    if (res.ok && !res.toast) {
      if (action === 'fix') {
        showToast(`已交给 ${rv.thread}，修好后自动重新审查`);
      } else if (action === 'ignore') {
        showToast(
          isBlockingSeverity(f.sev, blockSetting)
            ? '已忽略，这条不再挡着合并'
            : '已忽略',
        );
      }
    }
  };

  const handleFixAll = async () => {
    const openCount = rv.findings.filter((f) => f.state === 'open').length;
    const res = await dispatchAction('review.fixAll', { pr: rv.pr });
    if (res.ok && !res.toast) {
      showToast(`${openCount} 条意见已交给 ${rv.thread}，修好后自动重新审查`);
    }
  };

  const handleRerun = async () => {
    const res = await dispatchAction('review.rerun', { pr: rv.pr });
    if (res.ok && !res.toast) {
      showToast(`PR #${rv.pr} 已触发重新审查`);
    }
  };

  const handleApproveMerge = async () => {
    if (!appr) return;
    const res = await dispatchAction('approval.approve', { id: appr.id, pr: rv.pr });
    if (res.ok && !res.toast) {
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
    if (verdict === 'run') {
      return (
        <div className="card rv-verdict run">
          <div className="rv-v-head">
            <span className="spinner" />
            <span className="rv-v-title">正在审查</span>
            <div className="grow" />
            <span className="tag">{getModelName(rv.model)} · 独立上下文</span>
          </div>
          <div className="rv-sum">
            {getModelName(rv.model)} 在读 diff：{rv.files.length} 个文件 +{rv.add} −{rv.del}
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
                  onClick={() => void handleFixAll()}
                >
                  全部交给线程修
                </button>
                <button
                  type="button"
                  className="btn"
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
                  disabled={!gate.ok}
                  onClick={() => void handleApproveMerge()}
                >
                  {gate.ok ? '批准合并' : gate.label}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleRerun()}
                >
                  重新审查
                </button>
                <div className="grow" />
                <button
                  type="button"
                  className="btn ghost danger"
                  onClick={() => openModal('reject', { id: appr.id })}
                >
                  拒绝
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn"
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

          {verdict !== 'run' && (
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
                                onClick={() => void handleFindingAction(f, 'fix')}
                              >
                                交给线程修
                              </button>
                              <button
                                type="button"
                                className="btn ghost"
                                onClick={() => void handleFindingAction(f, 'ignore')}
                              >
                                忽略
                              </button>
                            </>
                          ) : f.state === 'fixing' ? (
                            <span className="row muted" style={{ gap: 6 }}>
                              <span className="spinner" />
                              {rv.thread} 正在修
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
