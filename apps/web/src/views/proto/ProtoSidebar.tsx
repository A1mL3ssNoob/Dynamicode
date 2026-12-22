import React from 'react';
import type { WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import { PopoverMenuItem } from '../../components/Primitives';
import { useApp } from '../../store/AppContext';
import {
  getDesignSystem,
  getPendingQueue,
  getProjectPages,
  getTokensForProject,
  pageNeedsAttention,
  PROTO_NEEDS_LABEL,
  resolveCurrentProject,
  setSelectedProtoProject,
  useProtoLocalStore,
} from './protoState';

export interface ProtoSidebarProps {
  active: 'canvas' | 'ds' | string;
  snapshot: WorkspaceSnapshot;
}

export const ProtoSidebar: React.FC<ProtoSidebarProps> = ({ active, snapshot }) => {
  const { route, navigate, openMenu, openModal } = useApp();
  const local = useProtoLocalStore();

  const currentProj = resolveCurrentProject(snapshot, local.projectId);
  const projId = currentProj?.id ?? '';
  const tokens = getTokensForProject(snapshot, projId);
  const pages = projId ? getProjectPages(snapshot, projId) : [];
  const pendingCount = projId ? getPendingQueue(snapshot, projId).length : 0;

  const openProjectSwitcher = (el: HTMLElement) => {
    openMenu('projSwitch', el, undefined, (close) => (
      <>
        <div className="menu-label">项目</div>
        {snapshot.projects.length > 0 ? (
          snapshot.projects.map((p) => {
            const ds = getDesignSystem(snapshot, p.ds);
            return (
              <PopoverMenuItem
                key={p.id}
                label={p.name}
                sub={ds?.name ?? '未设置规范'}
                checked={p.id === projId}
                onClick={() => {
                  close();
                  setSelectedProtoProject(p.id);
                  if (route.b === 'p' || route.b === 'page') {
                    navigate('#/proto');
                  }
                }}
              />
            );
          })
        ) : (
          <div className="muted" style={{ padding: '6px 10px', fontSize: 13 }}>
            还没有项目
          </div>
        )}
        <div className="menu-sep" />
        <PopoverMenuItem
          icon="plus"
          label="新建项目"
          onClick={() => {
            close();
            openModal('newProject', { from: 'proto' });
          }}
        />
        <PopoverMenuItem
          icon="settings"
          label="管理项目"
          onClick={() => {
            close();
            navigate('#/settings/projects');
          }}
        />
      </>
    ));
  };

  const jumpToFeature = (featureId: string) => {
    const scrollToEl = () => {
      const sec = document.getElementById(`cv-${featureId}`);
      const sc = document.querySelector<HTMLElement>('.canvas-wrap');
      if (sec && sc) {
        sc.scrollTo({ top: Math.max(0, sec.offsetTop - 12), behavior: 'smooth' });
      }
    };
    if (route.b && route.b !== 'canvas') {
      navigate('#/proto');
      window.setTimeout(scrollToEl, 60);
    } else {
      scrollToEl();
    }
  };

  const features = currentProj?.features ?? [];

  return (
    <>
      <div className="list-head proj-head">
        <button
          type="button"
          className="proj-switch"
          onClick={(e) => openProjectSwitcher(e.currentTarget)}
        >
          <span className="proj-badge" style={{ background: tokens.primary }}>
            {(currentProj?.name ?? '项').slice(0, 1)}
          </span>
          <span className="grow ellipsis">{currentProj?.name ?? '暂无项目'}</span>
          <Icon name="down" size="xs" />
        </button>
        {currentProj && (
          <button
            type="button"
            className="icon-btn"
            data-tip="新建页面"
            onClick={() => openModal('newProtoPage', { project: projId })}
          >
            <Icon name="plus" size="sm" />
          </button>
        )}
      </div>

      <div className="list-body scroll">
        <button
          type="button"
          className={`item ${active === 'canvas' ? 'on' : ''}`}
          onClick={() => navigate('#/proto')}
        >
          <span className="ic">
            <Icon name="grid" size="sm" />
          </span>
          <span className="grow">全部页面画布</span>
          {pendingCount > 0 ? (
            <span className="need-n">{pendingCount}</span>
          ) : (
            <span className="tail">{pages.length}</span>
          )}
        </button>

        <button
          type="button"
          className={`item ${active === 'ds' ? 'on' : ''}`}
          onClick={() => navigate('#/proto/ds')}
        >
          <span className="ic">
            <Icon name="palette" size="sm" />
          </span>
          <span className="grow">设计规范库</span>
          <span className="tail">{snapshot.designSystems.length}</span>
        </button>

        {features.length > 0 && (
          <>
            <div className="list-section">
              <span className="grow">功能流程</span>
              {currentProj && (
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 24, height: 24 }}
                  data-tip="新建页面"
                  onClick={() => openModal('newProtoPage', { project: projId })}
                >
                  <Icon name="plus" size="xs" />
                </button>
              )}
            </div>
            {features.map((feat) => {
              const featPages = pages.filter((p) => p.feature === feat.id);
              const needPages = featPages.filter(pageNeedsAttention);
              const hasIssue = needPages.some((p) => p.state === 'issue');
              return (
                <div key={feat.id} style={{ marginBottom: 2 }}>
                  <button
                    type="button"
                    className="item"
                    onClick={() => jumpToFeature(feat.id)}
                  >
                    <span className="ic">
                      <Icon name="layers" size="sm" />
                    </span>
                    <span className="grow ellipsis">{feat.name}</span>
                    {needPages.length > 0 ? (
                      <span
                        className="need-n"
                        style={hasIssue ? { background: 'var(--danger)' } : undefined}
                      >
                        {needPages.length}
                      </span>
                    ) : (
                      <span className="tail">{featPages.length}</span>
                    )}
                  </button>
                  {featPages.map((pg) => (
                    <button
                      key={pg.id}
                      type="button"
                      className={`proto-page-item ${active === `page-${pg.id}` ? 'on' : ''}`}
                      onClick={() => navigate(`#/proto/p/${encodeURIComponent(pg.id)}`)}
                    >
                      <span className={`proto-state-dot ${pg.state}`} />
                      <span className="grow ellipsis">{pg.name}</span>
                      {PROTO_NEEDS_LABEL[pg.state] && (
                        <span
                          style={{
                            fontSize: 11,
                            color: pg.state === 'issue' ? 'var(--danger)' : '#ff9500',
                            fontWeight: 600,
                            flex: 'none',
                          }}
                        >
                          {pg.state === 'issue' ? '规范' : pg.state === 'new' ? '新页' : '待确认'}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              );
            })}
          </>
        )}
      </div>
    </>
  );
};
