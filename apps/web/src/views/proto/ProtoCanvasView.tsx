import React from 'react';
import type { ProtoPage, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import { MainHeader } from '../../components/Primitives';
import { useApp } from '../../store/AppContext';
import { ProtoThumb } from './ScreenRenderer';
import {
  getDesignSystem,
  getPendingQueue,
  getProjectPages,
  pageNeedsAttention,
  PROTO_NEEDS_LABEL,
  resolveCurrentProject,
  useProtoLocalStore,
} from './protoState';

const ZOOM_STEPS = [0.5, 0.67, 0.8, 1, 1.25, 1.5];

export interface ProtoCanvasViewProps {
  snapshot: WorkspaceSnapshot;
}

export const ProtoCanvasView: React.FC<ProtoCanvasViewProps> = ({ snapshot }) => {
  const {
    protoCanvasState,
    updateProtoCanvasState,
    navigate,
    openModal,
    dispatchAction,
    showToast,
    mobileListOpen,
    setMobileListOpen,
  } = useApp();
  const local = useProtoLocalStore();

  const proj = resolveCurrentProject(snapshot, local.projectId);
  const projId = proj?.id ?? '';
  const pages = projId ? getProjectPages(snapshot, projId) : [];
  const queue = projId ? getPendingQueue(snapshot, projId) : [];
  const ds = getDesignSystem(snapshot, proj?.ds);
  const zoom = protoCanvasState.zoom;

  const confirmedInProj = protoCanvasState.confirmed.filter((id) =>
    pages.some((p) => p.id === id),
  );

  const handleStepZoom = (delta: -1 | 0 | 1) => {
    if (delta === 0) {
      updateProtoCanvasState({ zoom: 1 });
      return;
    }
    let idx = ZOOM_STEPS.indexOf(zoom);
    if (idx < 0) idx = 3;
    const nextIdx = Math.max(0, Math.min(ZOOM_STEPS.length - 1, idx + delta));
    updateProtoCanvasState({ zoom: ZOOM_STEPS[nextIdx] });
  };

  const handleStartCoding = async () => {
    const pageIds =
      confirmedInProj.length > 0
        ? confirmedInProj
        : pages.filter((p) => p.state === 'done').map((p) => p.id);
    updateProtoCanvasState({ coding: true });
    const res = await dispatchAction<{ threadId?: string }>('proto.handoff.coding', {
      project: projId,
      pageIds,
    });
    if (res.ok && !res.toast) {
      const tid = res.data?.threadId;
      showToast(
        `已将 ${pageIds.length} 个已确认页面交给开发实现`,
        tid ? { label: '查看线程', go: `#/task/${encodeURIComponent(tid)}` } : undefined,
      );
    }
  };

  const handleGenerateFirst = async () => {
    const res = await dispatchAction('proto.page.generate', { project: projId });
    if (res.ok && !res.toast) {
      showToast('已让主 Bot 规划第一批页面，生成后会出现在这里');
    }
  };

  const renderAttentionBar = () => {
    if (queue.length > 0) {
      const reviewCount = queue.filter((p) => p.state !== 'issue').length;
      const issueCount = queue.length - reviewCount;
      const parts = [
        reviewCount > 0 ? `${reviewCount} 个待确认` : null,
        issueCount > 0 ? `${issueCount} 个不符合规范` : null,
      ]
        .filter(Boolean)
        .join('，');
      return (
        <div className="attn">
          <span className="attn-ic">
            <Icon name="target" size="sm" />
          </span>
          <span className="attn-t">
            <b>{queue.length} 个页面等你处理</b>：{parts}
          </span>
          <div className="grow" />
          <button
            type="button"
            className="btn primary"
            onClick={() => navigate(`#/proto/p/${encodeURIComponent(queue[0].id)}`)}
          >
            开始处理
          </button>
        </div>
      );
    }

    if (confirmedInProj.length > 0 && !protoCanvasState.coding) {
      return (
        <div className="attn ok">
          <span className="attn-ic">
            <Icon name="check" size="sm" />
          </span>
          <span className="attn-t">
            <b>都处理完了</b>：{confirmedInProj.length} 个页面已确认，可以交给开发实现
          </span>
          <div className="grow" />
          <button
            type="button"
            className="btn primary"
            onClick={() => void handleStartCoding()}
          >
            交给开发实现
          </button>
        </div>
      );
    }

    return (
      <div className="attn calm">
        <span className="attn-ic">
          <Icon name="check" size="sm" />
        </span>
        <span className="attn-t">没有需要你处理的页面</span>
      </div>
    );
  };

  const renderCard = (p: ProtoPage) => {
    const need = pageNeedsAttention(p);
    const dim = protoCanvasState.focus === 'need' && !need && queue.length > 0;
    return (
      <button
        key={p.id}
        type="button"
        className={`cv-card ${need ? `need ${p.state}` : ''} ${dim ? 'dim' : ''}`.trim()}
        onClick={() => navigate(`#/proto/p/${encodeURIComponent(p.id)}`)}
      >
        <div className="cv-frame">
          <ProtoThumb page={p} snapshot={snapshot} />
        </div>
        <div className="cv-cap">
          <span className="nm">{p.name}</span>
          <span className="muted">{p.ver}</span>
        </div>
        {need ? (
          <span className={`cv-state ${p.state}`}>{PROTO_NEEDS_LABEL[p.state]}</span>
        ) : p.state === 'gen' ? (
          <span className="cv-state gen">
            <span className="spinner" />
            {p.by ?? 'AI'} 正在生成
          </span>
        ) : null}
      </button>
    );
  };

  const features = proj?.features ?? [];
  const featureRows = features
    .map((f) => ({
      feat: f,
      items: pages.filter((p) => p.feature === f.id),
    }))
    .filter((row) => row.items.length > 0);

  // Also include any pages whose feature id is not listed in proj.features
  const knownFeatIds = new Set(features.map((f) => f.id));
  const orphanPages = pages.filter((p) => !knownFeatIds.has(p.feature));

  return (
    <>
      <MainHeader
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={
          <>
            <span className="head-title">全部页面</span>
            {queue.length > 0 && (
              <div className="seg" style={{ marginLeft: 8 }}>
                <button
                  type="button"
                  className={protoCanvasState.focus === 'need' ? 'on' : ''}
                  onClick={() => updateProtoCanvasState({ focus: 'need' })}
                >
                  突出待处理
                </button>
                <button
                  type="button"
                  className={protoCanvasState.focus === 'all' ? 'on' : ''}
                  onClick={() => updateProtoCanvasState({ focus: 'all' })}
                >
                  全部同等显示
                </button>
              </div>
            )}
          </>
        }
        right={
          <div className="row" style={{ gap: 8 }}>
            <div className="zoom">
              <button
                type="button"
                className="icon-btn"
                data-tip="缩小"
                onClick={() => handleStepZoom(-1)}
              >
                <Icon name="zoomOut" size="sm" />
              </button>
              <button
                type="button"
                className="zoom-v num"
                data-tip="恢复 100%"
                onClick={() => handleStepZoom(0)}
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                className="icon-btn"
                data-tip="放大"
                onClick={() => handleStepZoom(1)}
              >
                <Icon name="zoomIn" size="sm" />
              </button>
            </div>
            {proj && (
              <button
                type="button"
                className="btn primary"
                onClick={() => openModal('newProtoPage', { project: projId })}
              >
                <Icon name="plus" size="sm" />
                新建页面
              </button>
            )}
          </div>
        }
      />

      {pages.length > 0 && renderAttentionBar()}

      <div className="canvas-wrap scroll">
        <div className="canvas" style={{ zoom }}>
          {featureRows.length > 0 || orphanPages.length > 0 ? (
            <>
              {featureRows.map(({ feat, items }) => (
                <section key={feat.id} className="cv-row" id={`cv-${feat.id}`}>
                  <div className="cv-row-head">
                    {feat.name}
                    <span className="muted">{items.length} 页</span>
                  </div>
                  <div className="cv-pages">{items.map(renderCard)}</div>
                </section>
              ))}
              {orphanPages.length > 0 && (
                <section className="cv-row" id="cv-other">
                  <div className="cv-row-head">
                    其他页面
                    <span className="muted">{orphanPages.length} 页</span>
                  </div>
                  <div className="cv-pages">{orphanPages.map(renderCard)}</div>
                </section>
              )}
            </>
          ) : !proj ? (
            <div className="empty" style={{ paddingTop: '14vh' }}>
              <div className="serif" style={{ fontSize: 22 }}>
                还没有项目与原型
              </div>
              <p>先创建一个项目再生成原型页面，或先配置一套设计规范。</p>
              <div className="row" style={{ justifyContent: 'center', gap: 8 }}>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => openModal('newProject', { from: 'proto' })}
                >
                  <Icon name="plus" size="sm" />
                  新建项目
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => openModal('newDs')}
                >
                  <Icon name="palette" size="sm" />
                  新建设计规范
                </button>
              </div>
            </div>
          ) : (
            <div className="empty" style={{ paddingTop: '12vh' }}>
              <div className="serif" style={{ fontSize: 22 }}>
                {proj.name} 还没有原型
              </div>
              <p>
                告诉主 Bot 要做哪些页面，它会按「{ds?.name ?? '默认规范'}」生成第一批。
              </p>
              <div className="row" style={{ justifyContent: 'center', gap: 8 }}>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => void handleGenerateFirst()}
                >
                  生成第一批页面
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => navigate('#/proto/ds')}
                >
                  <Icon name="palette" size="sm" />
                  设计规范库
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
};
