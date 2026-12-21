import React, { useState } from 'react';
import type { AskCard, CiRunAttempt, Thread, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon, type IconName } from '../../components/Icons';
import { useApp } from '../../store/AppContext';
import {
  ASK_KIND_META,
  getAskResolvedText,
  getCiOf,
  getCiRun,
  getMergeGate,
  getProjectById,
  getReviewOf,
  getReviewSevCount,
  getReviewVerdict,
  getThreadById,
  getTimelineFor,
  isAskPending,
  patchChatUiState,
  REVIEW_RISK_META,
  REVIEW_SCOPE_LABEL,
  REVIEW_VERDICT_META,
  useChatUiState,
} from './chatHelpers';

/* ----------------------------------------------------- CI & Review chips */

function renderCiStatusIcon(status: string): React.ReactNode {
  if (status === 'run') return <span className="spinner" />;
  const map: Record<string, IconName> = {
    ok: 'okCircle',
    fail: 'xCircle',
    wait: 'clock',
    skip: 'minus',
  };
  return <Icon name={map[status] ?? 'minus'} size="xs" />;
}

export const CiChip: React.FC<{ pr: number; snapshot: WorkspaceSnapshot }> = ({ pr, snapshot }) => {
  const { openModal } = useApp();
  const ci = getCiOf(pr, snapshot);
  const run = getCiRun(pr, undefined, snapshot);
  if (!ci || !run) return null;

  const doneCount = run.checks.filter((c) => c.status === 'ok').length;
  const failCount = run.checks.filter((c) => c.status === 'fail').length;
  const total = run.checks.length;
  const label =
    run.result === 'ok'
      ? `CI ${total} 项全过`
      : run.result === 'fail'
        ? `CI 没过 ${failCount} 项`
        : `CI 运行中 ${doneCount}/${total}`;

  return (
    <button
      type="button"
      className={`ci-chip ${run.result}`}
      data-tip={`${ci.provider} · 第 ${run.n} 次`}
      onClick={() => openModal('ciRun', { id: pr, n: run.n })}
    >
      {renderCiStatusIcon(run.result)}
      {label}
    </button>
  );
};

export const ReviewChip: React.FC<{ pr: number; snapshot: WorkspaceSnapshot }> = ({
  pr,
  snapshot,
}) => {
  const { navigate, getModelName } = useApp();
  const rv = getReviewOf(pr, snapshot);
  if (!rv) return null;
  const verdict = getReviewVerdict(rv, snapshot);
  if (!verdict) return null;
  const meta = REVIEW_VERDICT_META[verdict];
  const extra =
    verdict === 'block' ? ` · ${getReviewSevCount(rv, ['open']).split('、')[0]}` : '';
  const scopeLabel = REVIEW_SCOPE_LABEL[snapshot.settings.review.scope] ?? '只看 diff';

  return (
    <button
      type="button"
      className={`ci-chip ${meta.cls}`}
      data-tip={`${getModelName(rv.model)} · ${scopeLabel}`}
      onClick={() => navigate(`#/review/${pr}`)}
    >
      {meta.icon ? <Icon name={meta.icon} size="xs" /> : <span className="spinner" />}
      审查 · {meta.label}
      {extra}
    </button>
  );
};

export const CiChecksList: React.FC<{ run: CiRunAttempt }> = ({ run }) => (
  <div className="ci-checks">
    {run.checks.map((chk) => (
      <div
        key={chk.name}
        className={`ci-check ${chk.status === 'fail' ? 'bad' : chk.status}`}
      >
        <span className="ci-ic">{renderCiStatusIcon(chk.status)}</span>
        <span className="grow ellipsis">
          {chk.name}
          {chk.note ? <span className="muted"> · {chk.note}</span> : null}
        </span>
        <span className="muted num">
          {chk.status === 'skip'
            ? '跳过'
            : chk.status === 'wait'
              ? '排队'
              : chk.status === 'run'
                ? '运行中'
                : chk.dur}
        </span>
      </div>
    ))}
  </div>
);

export const CiTimelineSub: React.FC<{
  pr: number;
  runNum: number;
  snapshot: WorkspaceSnapshot;
}> = ({ pr, runNum, snapshot }) => {
  const { openKeys, toggleOpenKey, openModal } = useApp();
  const run = getCiRun(pr, runNum, snapshot);
  if (!run) return null;

  const key = `ci-${pr}-${runNum}`;
  const isOpen = openKeys[key] ?? run.result !== 'ok';

  return (
    <div className="tl-sub">
      <button
        type="button"
        className="collapse-btn"
        onClick={() => toggleOpenKey(key, run.result !== 'ok')}
      >
        {run.checks.length} 项检查{run.dur ? ` · ${run.dur}` : ''}
        <Icon name={isOpen ? 'up' : 'down'} size="xs" />
      </button>
      {isOpen && (
        <div style={{ marginTop: 8 }}>
          <CiChecksList run={run} />
          {run.log && (
            <div className="row" style={{ marginTop: 8 }}>
              <button
                type="button"
                className="text-btn"
                onClick={() => openModal('ciRun', { id: pr, n: runNum })}
              >
                看日志
                <Icon name="right" size="xs" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const ReviewTimelineSub: React.FC<{ pr: number; snapshot: WorkspaceSnapshot }> = ({
  pr,
  snapshot,
}) => {
  const rv = getReviewOf(pr, snapshot);
  if (!rv) return null;
  return (
    <div className="tl-sub">
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <ReviewChip pr={pr} snapshot={snapshot} />
        {rv.summary && (
          <span className="muted ellipsis grow" style={{ minWidth: 0 }}>
            {rv.summary}
          </span>
        )}
      </div>
    </div>
  );
};

export const CiSideCard: React.FC<{ thread: Thread; snapshot: WorkspaceSnapshot }> = ({
  thread,
  snapshot,
}) => {
  const { openModal } = useApp();
  if (!thread.pr) return null;
  const ci = getCiOf(thread.pr, snapshot);
  const run = getCiRun(thread.pr, undefined, snapshot);
  if (!ci || !run) return null;

  return (
    <div className="card" style={{ padding: '8px 8px' }}>
      <div className="row" style={{ padding: '6px 10px 4px' }}>
        <span className="card-title grow">CI</span>
        <span className="muted">{ci.provider}</span>
      </div>
      <div style={{ padding: '0 10px 4px' }}>
        <CiChecksList run={run} />
      </div>
      <div className="row" style={{ padding: '6px 10px 6px' }}>
        <span className="muted grow">
          第 {run.n} 次{run.dur ? ` · ${run.dur}` : ''}
        </span>
        <button
          type="button"
          className="text-btn"
          onClick={() => openModal('ciRun', { id: thread.pr, n: run.n })}
        >
          全部 {ci.runs.length} 次
          <Icon name="right" size="xs" />
        </button>
      </div>
    </div>
  );
};

export const ReviewSideCard: React.FC<{ thread: Thread; snapshot: WorkspaceSnapshot }> = ({
  thread,
  snapshot,
}) => {
  const { navigate, getModelName } = useApp();
  const reviews = Object.values(snapshot.reviews)
    .filter((r) => r.thread === thread.id && (r.state !== 'run' || thread.pr === r.pr))
    .sort((a, b) => b.pr - a.pr);
  if (reviews.length === 0) return null;

  return (
    <div className="card" style={{ padding: '8px 8px' }}>
      <div className="row" style={{ padding: '6px 10px 4px' }}>
        <span className="card-title grow">审查</span>
        <span className="muted">{getModelName(reviews[0].model)}</span>
      </div>
      {reviews.map((rv) => {
        const verdict = getReviewVerdict(rv, snapshot) ?? 'ok';
        const meta = REVIEW_VERDICT_META[verdict];
        const iconCls = meta.cls === 'fail' ? 'bad' : meta.cls;
        const riskMeta = rv.risk ? REVIEW_RISK_META[rv.risk] : null;
        return (
          <button
            key={rv.pr}
            type="button"
            className="item"
            onClick={() => navigate(`#/review/${rv.pr}`)}
          >
            <span className={`ci-ic ${iconCls}`}>
              {meta.icon ? <Icon name={meta.icon} size="xs" /> : <span className="spinner" />}
            </span>
            <span className="grow ellipsis">
              PR #{rv.pr} · {rv.state === 'merged' ? '已合并' : meta.label}
            </span>
            {riskMeta && <span className="muted">{riskMeta[0]}</span>}
          </button>
        );
      })}
    </div>
  );
};

/* ----------------------------------------------------------- AskCardView */

export interface AskCardViewProps {
  ask: AskCard;
  snapshot: WorkspaceSnapshot;
  where?: 'panel' | 'thread' | 'session';
  collapsed?: boolean;
  onExpand?: () => void;
}

export const AskCardView: React.FC<AskCardViewProps> = ({
  ask,
  snapshot,
  where = 'panel',
  collapsed = false,
  onExpand,
}) => {
  const {
    navigate,
    openModal,
    dispatchAction,
    openKeys,
    toggleOpenKey,
    showToast,
    getModelName,
  } = useApp();
  const ui = useChatUiState();
  const [secretVal, setSecretVal] = useState('');
  const [busy, setBusy] = useState(false);

  const pending = isAskPending(ask, snapshot);
  const meta = ASK_KIND_META[ask.kind];
  const thread = getThreadById(ask.task, snapshot);

  if (!pending) {
    if (where === 'panel') return null;
    const resolvedText = getAskResolvedText(ask, snapshot);
    const isRejected = snapshot.approvals[ask.id]?.state === 'rejected';
    return (
      <div className={`resolved ${isRejected ? 'no' : ''}`}>
        <Icon name={isRejected ? 'xCircle' : 'okCircle'} size="sm" />
        {resolvedText}
      </div>
    );
  }

  // Collapsed accordion item in the right panel
  if (collapsed) {
    return (
      <button
        type="button"
        className={`ask-card ask-mini ${ask.kind}`}
        onClick={() => {
          if (onExpand) onExpand();
          else patchChatUiState({ askOpenId: ask.id });
        }}
      >
        <div className="ask-head">
          <span className="ask-ic">
            <Icon name={meta.icon} size="sm" />
          </span>
          <span className="ask-kind">{meta.label}</span>
          <span className="ask-task ellipsis">
            {ask.task} {thread?.title ?? ''}
          </span>
          <span className="grow" />
          <span className="muted num">{ask.time}</span>
        </div>
        <div className="ask-mini-title">
          <span className="ellipsis grow">{ask.title}</span>
          <span className="ic">
            <Icon name="down" size="xs" />
          </span>
        </div>
      </button>
    );
  }

  const jumpToThread = () => {
    patchChatUiState({ jumpToId: ask.id });
    navigate(`#/task/${ask.task}`);
  };

  const jumpToSession = () => {
    patchChatUiState({ jumpToId: ask.id });
    navigate(`#/sessions/${ask.session}`);
  };

  const handleApprove = async () => {
    if (busy) return;
    setBusy(true);
    const res = await dispatchAction('approval.approve', { id: ask.id });
    setBusy(false);
    if (res.ok && !res.toast) {
      showToast(`PR #${ask.ci ?? ask.pr ?? ''} 已合并到 main`, {
        label: '查看线程',
        go: `#/task/${ask.task}`,
      });
    }
  };

  const handleLoginOpen = () => {
    patchChatUiState({
      loginOpening: { ...ui.loginOpening, [ask.id]: true },
    });
  };

  const handleLoginDone = async () => {
    if (busy) return;
    setBusy(true);
    const res = await dispatchAction('ask.resolve', { id: ask.id, decision: 'login' });
    setBusy(false);
    if (res.ok) {
      const next = { ...ui.loginOpening };
      delete next[ask.id];
      patchChatUiState({ loginOpening: next });
      if (!res.toast) {
        showToast(`已登录，${ask.task} 继续执行`, {
          label: '查看线程',
          go: `#/task/${ask.task}`,
        });
      }
    }
  };

  const handleLoginSkip = async () => {
    if (busy) return;
    setBusy(true);
    const res = await dispatchAction('ask.resolve', { id: ask.id, decision: 'skip' });
    setBusy(false);
    if (res.ok && !res.toast) {
      showToast('已跳过，AI 会先做不需要登录的部分', {
        label: '查看线程',
        go: `#/task/${ask.task}`,
      });
    }
  };

  const handleSecretSave = async () => {
    const val = secretVal.trim();
    if (!val || busy) return;
    setBusy(true);
    const res = await dispatchAction('ask.resolve', {
      id: ask.id,
      decision: 'secret',
      secretValue: val,
    });
    setBusy(false);
    if (res.ok) {
      setSecretVal('');
      if (!res.toast) {
        showToast(`${ask.key ?? '密钥'} 已保存，${ask.task} 继续执行`, {
          label: '查看线程',
          go: `#/task/${ask.task}`,
        });
      }
    }
  };

  const handleDecide = async (choiceId: string, choiceLabel: string) => {
    if (busy) return;
    setBusy(true);
    const res = await dispatchAction('ask.resolve', {
      id: ask.id,
      decision: 'decide',
      choice: choiceId,
    });
    setBusy(false);
    if (res.ok && !res.toast) {
      showToast(`已转告 ${ask.task}：${choiceLabel}`, {
        label: '查看线程',
        go: `#/task/${ask.task}`,
      });
    }
  };

  const handleDecideTalk = () => {
    navigate(`#/task/${ask.task}`);
    window.setTimeout(() => {
      const el = document.querySelector<HTMLTextAreaElement>('textarea[data-draft^="thr-"]');
      el?.focus();
    }, 40);
  };

  // Render body controls per ask kind
  const renderControls = () => {
    if (ask.kind === 'merge') {
      const gate = getMergeGate(ask, snapshot);
      return (
        <>
          {(ask.ci || ask.review) && (
            <div className="ask-ci" style={{ gap: 6, flexWrap: 'wrap' }}>
              {ask.ci ? <CiChip pr={ask.ci} snapshot={snapshot} /> : null}
              {ask.review ? <ReviewChip pr={ask.review} snapshot={snapshot} /> : null}
            </div>
          )}
          <div className="ask-acts">
            {gate.ok ? (
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={() => void handleApprove()}
              >
                批准合并
              </button>
            ) : (
              <button
                type="button"
                className="btn primary"
                disabled
                data-tip="CI 和审查都通过后才能合并"
              >
                {gate.label}
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={() => navigate('#/proto/p/login')}
            >
              先看改动
            </button>
            <div className="grow" />
            <button
              type="button"
              className="btn ghost danger"
              onClick={() => openModal('reject', { id: ask.id })}
            >
              拒绝
            </button>
          </div>
        </>
      );
    }

    if (ask.kind === 'login') {
      const isOpening = !!ui.loginOpening[ask.id];
      if (isOpening) {
        return (
          <div className="ask-acts">
            <span className="spinner" />
            <span className="grow muted">已在 {ask.where ?? '设备'} 打开登录页</span>
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={() => void handleLoginDone()}
            >
              我登录好了
            </button>
          </div>
        );
      }
      return (
        <div className="ask-acts">
          <button type="button" className="btn primary" onClick={handleLoginOpen}>
            <Icon name="login" size="sm" />
            在 {ask.where ?? '设备'} 上登录
          </button>
          <div className="grow" />
          <button
            type="button"
            className="btn ghost"
            disabled={busy}
            onClick={() => void handleLoginSkip()}
          >
            先跳过
          </button>
        </div>
      );
    }

    if (ask.kind === 'secret') {
      const proj = getProjectById(ask.project, snapshot);
      return (
        <>
          <div className="ask-secret">
            <span className="mono ask-key">{ask.key ?? 'SECRET'}</span>
            <input
              type="password"
              className="input mono"
              placeholder="粘贴值"
              autoComplete="off"
              spellCheck={false}
              value={secretVal}
              onChange={(e) => setSecretVal(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleSecretSave();
                }
              }}
            />
            <button
              type="button"
              className="btn primary"
              disabled={busy || !secretVal.trim()}
              onClick={() => void handleSecretSave()}
            >
              保存
            </button>
          </div>
          <div className="ask-note">
            <Icon name="shield" size="xs" />
            只存进「{proj?.name ?? '当前项目'}」的密钥库
          </div>
        </>
      );
    }

    if (ask.kind === 'decide') {
      return (
        <>
          <div className="ask-opts">
            {(ask.options ?? []).map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`ask-opt ${opt.id === ask.rec ? 'rec' : ''}`}
                disabled={busy}
                onClick={() => void handleDecide(opt.id, opt.label)}
              >
                <span className="grow">
                  <b>{opt.label}</b>
                  <span className="muted">{opt.note}</span>
                </span>
                <Icon name="right" size="xs" />
              </button>
            ))}
          </div>
          <div className="ask-acts">
            <button type="button" className="btn ghost" onClick={handleDecideTalk}>
              都不对，我来说
            </button>
          </div>
        </>
      );
    }

    return null;
  };

  // Context background for "看背景"
  const ctxKey = `ctx-${ask.id}`;
  const ctxOpen = !!openKeys[ctxKey];

  const renderBackground = () => {
    const tl = getTimelineFor(thread, snapshot, getModelName);
    let idx = tl.findIndex((x) => x.ask === ask.id);
    if (idx < 0) idx = tl.length;
    const prev = tl
      .slice(0, idx)
      .filter((x) => !x.ask)
      .slice(-3);

    return (
      <div className="lead-up">
        <p className="ask-detail">{ask.detail || ask.why}</p>
        {prev.map((step) => (
          <div key={step.id} className="lu">
            <span className="lu-k lu-time num">{step.time}</span>
            <span className="lu-t">{step.title}</span>
          </div>
        ))}
      </div>
    );
  };

  const facts: Array<[string, string]> = [
    ['进展', ask.doing],
    ['原因', ask.why],
    ['之后', ask.after],
  ].filter((pair): pair is [string, string] => Boolean(pair[1]));

  return (
    <div className={`ask-card ${ask.kind}`}>
      {where === 'panel' ? (
        <div className="ask-head">
          <span className="ask-ic">
            <Icon name={meta.icon} size="sm" />
          </span>
          <span className="ask-kind">{meta.label}</span>
          <button
            type="button"
            className="ask-task ellipsis"
            data-tip="在线程中查看"
            onClick={jumpToThread}
          >
            {ask.task} {thread?.title ?? ''}
          </button>
          <span className="grow" />
          <span className="muted num">{ask.time}</span>
        </div>
      ) : (
        <div className="ask-head">
          <span className="ask-ic">
            <Icon name={meta.icon} size="sm" />
          </span>
          <span className="ask-kind">需要你{meta.label}</span>
          <span className="grow" />
          <span className="muted num">{ask.time}</span>
        </div>
      )}

      <div className="ask-title">{ask.title}</div>

      {where === 'session' ? (
        <div className="ask-why">{ask.detail || ask.why}</div>
      ) : (
        <div className="ask-sum">
          {facts.map(([k, v]) => (
            <div key={k} className="ask-fact">
              <b>{k}</b>
              <span>{v}</span>
            </div>
          ))}
        </div>
      )}

      {renderControls()}

      {where === 'panel' && (
        <>
          <div className="ask-trace">
            <button
              type="button"
              className="text-btn"
              onClick={() => toggleOpenKey(ctxKey, false)}
            >
              <Icon name={ctxOpen ? 'up' : 'down'} size="xs" />
              {ctxOpen ? '收起背景' : '看背景'}
            </button>
            <div className="grow" />
            <button type="button" className="text-btn" onClick={jumpToThread}>
              在线程中查看
              <Icon name="arrowRight" size="xs" />
            </button>
          </div>
          {ctxOpen && renderBackground()}
        </>
      )}

      {where === 'thread' && (
        <>
          <div className="ask-trace">
            <button
              type="button"
              className="text-btn"
              onClick={() => toggleOpenKey(ctxKey, false)}
            >
              <Icon name={ctxOpen ? 'up' : 'down'} size="xs" />
              {ctxOpen ? '收起细节' : '看细节'}
            </button>
            <div className="grow" />
            {ask.session && (
              <button type="button" className="text-btn" onClick={jumpToSession}>
                <Icon name="sessions" size="xs" />
                会话原文
              </button>
            )}
          </div>
          {ctxOpen && (
            <div className="lead-up">
              <p className="ask-detail">{ask.detail || ask.why}</p>
            </div>
          )}
        </>
      )}
    </div>
  );
};
