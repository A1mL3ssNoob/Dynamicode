import React from 'react';
import type { ReviewItem, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import { useApp } from '../../store/AppContext';
import {
  computeReviewVerdict,
  getLatestCiRun,
  getReviewApproval,
  getReviewsNeedingYou,
  getVisibleReviews,
  RISK_META,
  sevSummary,
  VERDICT_META,
} from './helpers';

export interface ReviewSidebarProps {
  activePr: number | null;
  snapshot: WorkspaceSnapshot;
}

export const ReviewSidebar: React.FC<ReviewSidebarProps> = ({ activePr, snapshot }) => {
  const { navigate } = useApp();

  const all = getVisibleReviews(snapshot);
  const need = getReviewsNeedingYou(snapshot);
  const needSet = new Set(need.map((r) => r.pr));
  const busy = all.filter((r) => {
    if (needSet.has(r.pr) || r.state === 'merged') return false;
    const v = computeReviewVerdict(r, snapshot);
    return v === 'run' || v === 'fixing';
  });
  const busySet = new Set(busy.map((r) => r.pr));
  const rest = all.filter((r) => !needSet.has(r.pr) && !busySet.has(r.pr));

  const projectName = (r: ReviewItem) =>
    snapshot.projects.find((p) => p.id === r.project)?.name ?? r.repo;

  const renderItem = (r: ReviewItem) => {
    const v = computeReviewVerdict(r, snapshot);
    const merged = r.state === 'merged';
    const appr = getReviewApproval(r.pr, snapshot);
    const openCounts = sevSummary(r, ['open']);
    const firstOpenCount = openCounts.split('、')[0];

    const line = merged
      ? '已合并'
      : v === 'block'
        ? `不建议合并${firstOpenCount ? ` · ${firstOpenCount}` : ''}`
        : v === 'ok'
          ? appr
            ? '可以合并 · 等你批准'
            : '可以合并'
          : VERDICT_META[v].label;

    const lineCls = merged
      ? 'done'
      : v === 'block'
        ? 'bad'
        : v === 'ok' && appr
          ? 'wait'
          : v === 'ok'
            ? 'done'
            : 'run';

    const ciLatest = getLatestCiRun(r.pr, snapshot);
    const riskInfo = r.risk ? RISK_META[r.risk] : null;
    const activeCount = r.findings.filter((f) => f.state === 'open' || f.state === 'fixing').length;

    return (
      <button
        key={r.pr}
        type="button"
        className={`item tall ${r.pr === activePr ? 'on' : ''}`}
        onClick={() => navigate(`#/review/${r.pr}`)}
      >
        <div className="col grow" style={{ gap: 2 }}>
          <div className="row" style={{ gap: 6 }}>
            <span className="grow ellipsis" style={{ fontWeight: 500, color: 'var(--text-0)' }}>
              #{r.pr} {r.title}
            </span>
            {ciLatest && (
              <span
                className={`rv-ci-dot ${ciLatest.result}`}
                data-tip={`CI: ${
                  ciLatest.result === 'ok'
                    ? '通过'
                    : ciLatest.result === 'fail'
                      ? '未通过'
                      : '运行中'
                }`}
              />
            )}
            <span className="tail num">{r.time}</span>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <span className={`rv-line ${lineCls} grow ellipsis`}>
              {v === 'run' || v === 'fixing' ? (
                <span className="spinner" />
              ) : (
                <span className="th-dot" />
              )}
              {line}
            </span>
            {riskInfo && !merged && (
              <span
                className={`tag rv-risk ${riskInfo[1]}`}
                style={{ height: 18, fontSize: 11, padding: '0 5px' }}
              >
                {riskInfo[0]}
              </span>
            )}
            {activeCount > 0 && v !== 'block' && !merged && (
              <span className="muted num" style={{ fontSize: 12 }}>
                {activeCount} 条
              </span>
            )}
            <span className="muted ellipsis" style={{ fontSize: 12.5 }}>
              {projectName(r)}
            </span>
          </div>
        </div>
      </button>
    );
  };

  const renderSection = (label: string, items: ReviewItem[]) =>
    items.length > 0 ? (
      <React.Fragment key={label}>
        <div className="list-section">
          {label} <span className="count">{items.length}</span>
        </div>
        {items.map(renderItem)}
      </React.Fragment>
    ) : null;

  return (
    <>
      <div className="list-head">
        <div className="list-title">审查</div>
        <button
          type="button"
          className="icon-btn"
          data-tip="审查规则"
          onClick={() => navigate('#/settings/approval')}
        >
          <Icon name="settings" />
        </button>
      </div>
      <div className="list-body scroll">
        {renderSection('需要你', need)}
        {renderSection('进行中', busy)}
        {renderSection('已处理', rest)}
        {all.length === 0 && <div className="empty">还没有审查记录</div>}
      </div>
    </>
  );
};
