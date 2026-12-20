import React from 'react';
import type { ReviewItem, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import { RightPanelHeader } from '../../components/Primitives';
import { useApp } from '../../store/AppContext';
import {
  BLOCK_LEVEL_LABEL,
  CI_CHECK_META,
  getCiForPr,
  getLatestCiRun,
  REVIEW_AFTER_LABEL,
  SCOPE_LABEL,
} from './helpers';

export interface ReviewRightPanelProps {
  review: ReviewItem | undefined;
  snapshot: WorkspaceSnapshot;
}

export const ReviewRightPanel: React.FC<ReviewRightPanelProps> = ({ review: rv, snapshot }) => {
  const { rightPanel, toggleRightPanel, navigate, openModal, getModelName } = useApp();

  if (!rv || !rightPanel.review) {
    return <span className="dyn-right-collapsed" style={{ display: 'none' }} />;
  }

  const thread = snapshot.threads.find((t) => t.id === rv.thread);
  const ci = getCiForPr(rv.pr, snapshot);
  const ciLatest = getLatestCiRun(rv.pr, snapshot);
  const rvSettings = snapshot.settings?.review;
  const scopeLabel = SCOPE_LABEL[rvSettings?.scope ?? 'diff'] ?? '只看 diff';
  const blockLabel = BLOCK_LEVEL_LABEL[rvSettings?.block ?? 'P1'] ?? 'P0 或 P1';
  const afterLabel = REVIEW_AFTER_LABEL[rvSettings?.after ?? 'ask'] ?? '先告诉我，由我决定';

  return (
    <>
      <RightPanelHeader title="详情" onClose={() => toggleRightPanel('review')} />
      <div className="right-body scroll col" style={{ gap: 12 }}>
        {/* Diff files summary */}
        <div className="card" style={{ padding: 8 }}>
          <div className="row" style={{ padding: '6px 10px 4px' }}>
            <span className="card-title grow">看了哪些</span>
            <span className="muted num">
              +{rv.add} −{rv.del}
            </span>
          </div>
          {rv.files.map((f) => {
            const isPath = f.path.includes('/');
            const shortName = isPath ? f.path.split('/').pop() : f.path;
            return (
              <div
                key={f.path}
                className="rv-fl"
                data-tip={isPath ? f.path : undefined}
              >
                <span className={`grow ellipsis ${isPath ? 'mono' : ''}`}>
                  {shortName}
                </span>
                <span className="num ok-t">+{f.add}</span>
                <span className="num bad-t">−{f.del}</span>
              </div>
            );
          })}
          <div className="muted" style={{ padding: '6px 10px 8px', fontSize: 13 }}>
            {scopeLabel}，没读仓库其他代码
          </div>
        </div>

        {/* Authorship & linked thread */}
        <div className="card" style={{ padding: 8 }}>
          <div className="card-title" style={{ padding: '6px 10px 4px' }}>
            谁做的
          </div>
          <button
            type="button"
            className="item"
            onClick={() => navigate(`#/task/${encodeURIComponent(rv.thread)}`)}
          >
            <span className="ic">
              <Icon name="fork" size="sm" />
            </span>
            <span className="grow ellipsis">
              {rv.thread} {thread?.title ?? ''}
            </span>
            <Icon name="right" size="xs" />
          </button>
          <div className="kv" style={{ padding: '4px 10px' }}>
            <span className="k">分支</span>
            <span className="mono ellipsis">{rv.branch}</span>
          </div>
          <div className="kv" style={{ padding: '4px 10px' }}>
            <span className="k">写代码</span>
            <span>{rv.author}</span>
          </div>
          <div className="kv" style={{ padding: '4px 10px 8px' }}>
            <span className="k">审查</span>
            <span>{getModelName(rv.model)} · 独立上下文</span>
          </div>
        </div>

        {/* Token cost & duration */}
        {rv.tokens && (
          <div className="grid c2">
            <div className="card stat" style={{ minHeight: 92 }}>
              <span className="k">审查用了</span>
              <span className="v num">{rv.tokens}</span>
            </div>
            <div className="card stat" style={{ minHeight: 92 }}>
              <span className="k">用时</span>
              <span className="v num" style={{ fontSize: 22 }}>
                {rv.dur}
              </span>
            </div>
          </div>
        )}

        {/* CI Check Breakdown */}
        {ci && ciLatest && (
          <div className="card" style={{ padding: 8 }}>
            <div className="row" style={{ padding: '6px 10px 4px' }}>
              <span className="card-title grow">CI 检查</span>
              <span className="muted">{ci.provider}</span>
            </div>
            <div style={{ padding: '0 10px 4px' }}>
              <div className="ci-checks">
                {ciLatest.checks.map((chk) => {
                  const meta = CI_CHECK_META[chk.status];
                  return (
                    <div key={chk.name} className={`ci-check ${meta.cls}`}>
                      <span className="ci-ic">
                        {meta.icon ? (
                          <Icon name={meta.icon} size="xs" />
                        ) : (
                          <span className="spinner" />
                        )}
                      </span>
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
                  );
                })}
              </div>
            </div>
            <div className="row" style={{ padding: '6px 10px' }}>
              <span className="muted grow">
                第 {ciLatest.n} 次{ciLatest.dur ? ` · ${ciLatest.dur}` : ''}
              </span>
              <button
                type="button"
                className="text-btn"
                onClick={() => openModal('ciRun', { id: rv.pr, n: ciLatest.n })}
              >
                全部 {ci.runs.length} 次
                <Icon name="right" size="xs" />
              </button>
            </div>
          </div>
        )}

        {/* Rules summary */}
        <div className="card pad">
          <div className="row" style={{ marginBottom: 6 }}>
            <span className="card-title grow">规则</span>
            <button
              type="button"
              className="text-btn"
              onClick={() => navigate('#/settings/approval')}
            >
              修改
              <Icon name="right" size="xs" />
            </button>
          </div>
          <div className="kv">
            <span className="k">合并前必须通过</span>
            <span>{rvSettings?.required ? '是' : '否'}</span>
          </div>
          <div className="kv">
            <span className="k">不建议合并</span>
            <span>有 {blockLabel}</span>
          </div>
          <div className="kv">
            <span className="k">没通过时</span>
            <span>{afterLabel}</span>
          </div>
        </div>
      </div>
    </>
  );
};
