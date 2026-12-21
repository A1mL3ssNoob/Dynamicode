import React, { useEffect } from 'react';
import type { ProtoPage, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import {
  MainHeader,
  PanelToggleBtn,
  RightPanelHeader,
  StatusBadge,
} from '../../components/Primitives';
import { useApp } from '../../store/AppContext';
import { buildComponentTree, ProtoScreen } from './ScreenRenderer';
import {
  getDesignSystem,
  getPendingQueue,
  getProjectPages,
  pageNeedsAttention,
  PROTO_NEEDS_LABEL,
  setHotTarget,
  setSelectedProtoProject,
  useProtoLocalStore,
} from './protoState';

export interface ProtoFocusProps {
  page: ProtoPage;
  snapshot: WorkspaceSnapshot;
}

/* ----------------------------------------------------- Single Page Main */
export const ProtoFocusMain: React.FC<ProtoFocusProps> = ({ page, snapshot }) => {
  const {
    protoCanvasState,
    updateProtoCanvasState,
    rightPanel,
    toggleRightPanel,
    setRightPanel,
    navigate,
    goBack,
    mobileListOpen,
    setMobileListOpen,
  } = useApp();
  const local = useProtoLocalStore();

  useEffect(() => {
    setSelectedProtoProject(page.project);
    setHotTarget(null);
  }, [page.id, page.project]);

  const queue = getPendingQueue(snapshot, page.project);
  const allPages = getProjectPages(snapshot, page.project);
  const inQueueIdx = queue.findIndex((x) => x.id === page.id);
  const navList = inQueueIdx >= 0 ? queue : allPages;
  const currentIdx = navList.findIndex((x) => x.id === page.id);
  const navLabel =
    inQueueIdx >= 0
      ? `待处理 ${currentIdx + 1} / ${navList.length}`
      : `${currentIdx + 1} / ${navList.length}`;

  const canCompare = Boolean(page.prev && page.prev.length > 0);
  const proj = snapshot.projects.find((p) => p.id === page.project);
  const isWeb = proj?.frame === 'web';
  const needs = pageNeedsAttention(page);
  const isBusy = protoCanvasState.busy === page.id;

  const stepPage = (delta: -1 | 1) => {
    const next = navList[currentIdx + delta];
    if (next) navigate(`#/proto/p/${encodeURIComponent(next.id)}`);
  };

  return (
    <>
      <MainHeader
        showBack
        onBack={() => goBack('#/proto')}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={
          <>
            <span className="head-title">{page.name}</span>
            <span className="muted">{page.ver}</span>
            {needs && (
              <span className={`cv-state ${page.state}`}>{PROTO_NEEDS_LABEL[page.state]}</span>
            )}
            {canCompare && (
              <div className="seg" style={{ marginLeft: 8 }}>
                <button
                  type="button"
                  className={protoCanvasState.compare ? 'on' : ''}
                  onClick={() => updateProtoCanvasState({ compare: true })}
                >
                  对比上一版
                </button>
                <button
                  type="button"
                  className={!protoCanvasState.compare ? 'on' : ''}
                  onClick={() => updateProtoCanvasState({ compare: false })}
                >
                  只看新版
                </button>
              </div>
            )}
          </>
        }
        right={
          <>
            <div className="pager">
              <button
                type="button"
                className="icon-btn"
                data-tip="上一个"
                disabled={currentIdx <= 0}
                onClick={() => stepPage(-1)}
              >
                <Icon name="left" size="sm" />
              </button>
              <span className="muted num">{navLabel}</span>
              <button
                type="button"
                className="icon-btn"
                data-tip="下一个"
                disabled={currentIdx >= navList.length - 1}
                onClick={() => stepPage(1)}
              >
                <Icon name="right" size="sm" />
              </button>
            </div>
            <button
              type="button"
              className={`icon-btn ${protoCanvasState.dev ? 'on' : ''}`}
              data-tip={protoCanvasState.dev ? '回到简洁视图' : '开发者视图'}
              onClick={() => {
                const nextDev = !protoCanvasState.dev;
                updateProtoCanvasState({ dev: nextDev });
                if (!rightPanel.proto) setRightPanel('proto', true);
              }}
            >
              <Icon name="code" />
            </button>
            <PanelToggleBtn
              open={Boolean(rightPanel.proto)}
              onToggle={() => toggleRightPanel('proto')}
            />
          </>
        }
      />

      <div className={`stage ${isWeb ? 'web' : 'mobile'}`}>
        {canCompare && protoCanvasState.compare && (
          <div className="phone-wrap">
            <div className="phone-label">
              {page.history[1]?.ver ?? '上一版'} · 线上版本
            </div>
            <ProtoScreen
              page={page}
              snapshot={snapshot}
              which="prev"
              hotTarget={local.hotTarget}
              onHoverTarget={setHotTarget}
            />
          </div>
        )}
        <div className="phone-wrap">
          <div className="phone-label">
            {isBusy ? (
              <>
                <span className="spinner" />
                正在生成
              </>
            ) : (
              `${page.ver} · ${page.state === 'done' ? '定稿' : '新方案'}`
            )}
          </div>
          <ProtoScreen
            page={page}
            snapshot={snapshot}
            which="cur"
            marks={needs}
            busy={isBusy}
            hotTarget={local.hotTarget}
            onHoverTarget={setHotTarget}
          />
        </div>
      </div>
    </>
  );
};

/* ---------------------------------------------------- Single Page Right */
export const ProtoFocusRight: React.FC<ProtoFocusProps> = ({ page, snapshot }) => {
  const {
    protoCanvasState,
    updateProtoCanvasState,
    rightPanel,
    toggleRightPanel,
    drafts,
    setDraft,
    navigate,
    dispatchAction,
    showToast,
  } = useApp();
  const local = useProtoLocalStore();

  if (!rightPanel.proto) {
    return <span className="dyn-right-collapsed" style={{ display: 'none' }} />;
  }

  const proj = snapshot.projects.find((p) => p.id === page.project);
  const ds = getDesignSystem(snapshot, proj?.ds);
  const draftKey = `proto-${page.id}`;
  const draftText = drafts[draftKey] ?? '';

  const dsLink = (
    <button
      type="button"
      className="text-btn"
      onClick={() => navigate(proj?.ds ? `#/proto/ds/${encodeURIComponent(proj.ds)}` : '#/proto/ds')}
    >
      <Icon name="palette" size="xs" />
      {ds ? `${ds.name} ${ds.ver}` : '未设置规范'}
    </button>
  );

  const advanceAfterHandled = (msg: string) => {
    const remaining = getPendingQueue(snapshot, page.project).filter((x) => x.id !== page.id);
    if (remaining.length > 0) {
      showToast(msg);
      navigate(`#/proto/p/${encodeURIComponent(remaining[0].id)}`);
    } else {
      showToast(`${msg}，待处理的页面都看完了`);
      navigate('#/proto');
    }
  };

  const handleConfirm = async () => {
    const nextConfirmed = protoCanvasState.confirmed.includes(page.id)
      ? protoCanvasState.confirmed
      : [...protoCanvasState.confirmed, page.id];
    updateProtoCanvasState({ confirmed: nextConfirmed, coding: false });
    await dispatchAction('proto.page.confirm', { id: page.id });
    advanceAfterHandled(`已确认「${page.name}」`);
  };

  const handleRegen = async () => {
    updateProtoCanvasState({ busy: page.id });
    try {
      const res = await dispatchAction('proto.page.regen', { id: page.id });
      if (res.ok && !res.toast) {
        showToast('已重新生成，改动要点和刚才一致');
      }
    } finally {
      updateProtoCanvasState({ busy: null });
    }
  };

  const handleFixOne = async (issueId: string) => {
    const remainingIssues = (page.issues ?? []).filter((d) => d.id !== issueId);
    const res = await dispatchAction('proto.page.fix', { id: page.id, issueId });
    if (remainingIssues.length === 0) {
      advanceAfterHandled(`「${page.name}」已符合规范`);
    } else if (res.ok && !res.toast) {
      showToast('已修复这一处');
    }
  };

  const handleFixAll = async () => {
    await dispatchAction('proto.page.fix', { id: page.id, all: true });
    advanceAfterHandled(`「${page.name}」已全部修复`);
  };

  const handleRevise = async () => {
    const instruction = draftText.trim();
    if (!instruction) return;
    setDraft(draftKey, '');
    updateProtoCanvasState({ busy: page.id });
    try {
      const res = await dispatchAction('proto.page.revise', {
        id: page.id,
        instruction,
      });
      if (res.ok && !res.toast) {
        showToast(`已按你的要求更新「${page.name}」`);
      }
    } finally {
      updateProtoCanvasState({ busy: null });
    }
  };

  const handleHandoffToDev = async () => {
    updateProtoCanvasState({ coding: true });
    const res = await dispatchAction<{ threadId?: string }>('proto.handoff.coding', {
      project: page.project,
      pageIds: [page.id],
    });
    if (res.ok && !res.toast) {
      const tid = res.data?.threadId ?? page.task;
      showToast(
        `已将「${page.name}」规范交给开发实现`,
        tid ? { label: '查看线程', go: `#/task/${encodeURIComponent(tid)}` } : undefined,
      );
    }
  };

  const renderDevPanel = () => {
    const tree = buildComponentTree(page);
    const selected =
      tree.find((n) => n.key === protoCanvasState.node) ??
      tree.find((n) => Boolean(n.tag)) ??
      tree[1] ??
      tree[0];
    const props =
      selected?.props ??
      (selected?.label
        ? [{ prop: 'text', oldVal: selected.label, newVal: selected.label }]
        : []);

    const tagLabel = { add: '新增', mod: '修改', del: '删除' };

    return (
      <>
        <div className="col">
          {tree.map((node) => (
            <div
              key={node.key}
              className={`tree-node ${node.key === selected?.key ? 'on' : ''}`}
              style={{ paddingLeft: 8 + node.depth * 16 }}
              onClick={() => updateProtoCanvasState({ node: node.key })}
              onMouseEnter={() => node.target && setHotTarget(node.target)}
              onMouseLeave={() => node.target && setHotTarget(null)}
            >
              <span className="faint">
                <Icon name={node.depth === 0 ? 'down' : 'component'} size="xs" />
              </span>
              <span
                style={
                  node.tag === 'del'
                    ? { textDecoration: 'line-through', color: 'var(--danger)' }
                    : undefined
                }
              >
                {node.name}
              </span>
              {node.tag && <span className={`tag ${node.tag}`}>{tagLabel[node.tag]}</span>}
            </div>
          ))}
        </div>
        <div className="divider" style={{ margin: '12px 0' }} />
        <div className="card-title mono" style={{ marginBottom: 6 }}>
          {selected?.name}
        </div>
        {props.length > 0 ? (
          props.map((p, idx) => (
            <div key={`${p.prop}-${idx}`} className="prop-row">
              <span className="muted">{p.prop}</span>
              <span>
                {p.oldVal !== p.newVal && <span className="old">{p.oldVal}</span>}
                {p.newVal}
              </span>
            </div>
          ))
        ) : (
          <div className="muted">没有属性变化</div>
        )}
      </>
    );
  };

  let panelTitle = '已定稿';
  let panelBody: React.ReactNode = null;

  if (protoCanvasState.dev) {
    panelTitle = '组件树';
    panelBody = renderDevPanel();
  } else if (page.state === 'review' || page.state === 'new') {
    const changes = page.changes ?? [];
    panelTitle =
      page.state === 'new'
        ? `确认新页面的 ${changes.length} 个要点`
        : `确认 ${changes.length} 处改动`;
    panelBody = (
      <>
        <div className="col" style={{ gap: 2 }}>
          {changes.map((ch) => (
            <div
              key={`${ch.marker}-${ch.target}`}
              className={`change ${ch.target && local.hotTarget === ch.target ? 'hot' : ''}`}
              onMouseEnter={() => ch.target && setHotTarget(ch.target)}
              onMouseLeave={() => setHotTarget(null)}
            >
              <span className="n">{ch.marker}</span>
              <span className="grow">{ch.text}</span>
            </div>
          ))}
        </div>
        <div className="panel-meta">
          <StatusBadge status="done" label="符合设计规范" />
          <div className="grow" />
          {dsLink}
        </div>
      </>
    );
  } else if (page.state === 'issue') {
    const issues = page.issues ?? [];
    panelTitle = `修复 ${issues.length} 处不符合规范`;
    panelBody = (
      <>
        <div className="col" style={{ gap: 8 }}>
          {issues.map((iss, idx) => (
            <div
              key={iss.id}
              className="issue-row"
              style={
                iss.target && local.hotTarget === iss.target
                  ? { boxShadow: '0 0 0 1.5px var(--danger)' }
                  : undefined
              }
              onMouseEnter={() => iss.target && setHotTarget(iss.target)}
              onMouseLeave={() => setHotTarget(null)}
            >
              <span className="n bad">{idx + 1}</span>
              <span className="grow">{iss.text}</span>
              <button
                type="button"
                className="btn"
                onClick={(e) => {
                  e.stopPropagation();
                  void handleFixOne(iss.id);
                }}
              >
                修复
              </button>
            </div>
          ))}
        </div>
        <div className="panel-meta">{dsLink}</div>
      </>
    );
  } else if (page.state === 'gen') {
    panelTitle = '正在生成';
    panelBody = (
      <div className="empty" style={{ padding: '40px 0' }}>
        <span className="spinner" style={{ width: 22, height: 22, display: 'inline-block' }} />
        <p style={{ marginTop: 14 }}>
          {page.by ?? 'AI'} 正在按「{ds?.name ?? '项目规范'}」生成，好了会通知你。
        </p>
      </div>
    );
  } else {
    panelTitle = '已定稿';
    panelBody = (
      <>
        <div className="col">
          {page.history.map((h, idx) => (
            <div key={`${h.ver}-${idx}`} className={`hist ${idx === 0 ? 'on' : ''}`}>
              <span className="v">{h.ver}</span>
              <span className="grow">{h.note}</span>
              <span className="muted">{h.time}</span>
            </div>
          ))}
        </div>
        <div className="panel-meta">{dsLink}</div>
      </>
    );
  }

  const showFooter = page.state !== 'gen';

  return (
    <>
      <RightPanelHeader title={panelTitle} onClose={() => toggleRightPanel('proto')} />
      <div className="right-body scroll">{panelBody}</div>
      {showFooter && (
        <div className="right-foot">
          <div className="composer-wrap">
            <div className="composer">
              <textarea
                rows={2}
                value={draftText}
                placeholder={page.state === 'done' ? '要改这一页？告诉 AI' : '哪里要改，直接说'}
                onChange={(e) => setDraft(draftKey, e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleRevise();
                  }
                }}
              />
              <div className="bar">
                <div className="grow" />
                <button
                  type="button"
                  className={`send ${draftText.trim() ? '' : 'off'}`}
                  aria-label="发送修改要求"
                  onClick={() => void handleRevise()}
                >
                  <Icon name="arrowUp" size="sm" />
                </button>
              </div>
            </div>
          </div>

          {page.state === 'issue' && (
            <div className="row foot-btns">
              <button
                type="button"
                className="btn primary grow"
                onClick={() => void handleFixAll()}
              >
                全部修复
              </button>
            </div>
          )}

          {(page.state === 'review' || page.state === 'new') && (
            <div className="row foot-btns">
              <button
                type="button"
                className="btn"
                onClick={() => void handleRegen()}
              >
                <Icon name="refresh" size="sm" />
                重新生成
              </button>
              <button
                type="button"
                className="btn primary grow"
                onClick={() => void handleConfirm()}
              >
                确认这一页
              </button>
            </div>
          )}

          {page.state === 'done' && (
            <div className="row foot-btns">
              <button
                type="button"
                className="btn primary grow"
                onClick={() => void handleHandoffToDev()}
              >
                <Icon name="code" size="sm" />
                交给开发实现
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
};
