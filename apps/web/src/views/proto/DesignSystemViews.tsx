import React, { useEffect, useState } from 'react';
import type { DesignSystem, DesignTokens, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import {
  MainHeader,
  PanelToggleBtn,
  PopoverMenuItem,
  RightPanelHeader,
  SelectButton,
} from '../../components/Primitives';
import { useApp } from '../../store/AppContext';

function exportDesignSystemJson(ds: DesignSystem, showToast: (msg: string) => void): void {
  const json = JSON.stringify(
    {
      name: ds.name,
      version: ds.ver,
      platform: ds.platform,
      tokens: ds.tokens,
      components: ds.comps,
    },
    null,
    2,
  );
  try {
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${ds.id}-tokens.json`;
    a.click();
    URL.revokeObjectURL(url);
  } catch {
    navigator.clipboard?.writeText(json).catch(() => {});
  }
  showToast(`已导出 ${ds.name} tokens.json`);
}

function getBoundProjects(snapshot: WorkspaceSnapshot, dsId: string) {
  return snapshot.projects.filter((p) => p.ds === dsId);
}

/* ----------------------------------------------------- Design Systems Lib */
export interface DsLibraryViewProps {
  snapshot: WorkspaceSnapshot;
}

export const DsLibraryView: React.FC<DsLibraryViewProps> = ({ snapshot }) => {
  const {
    navigate,
    openModal,
    openMenu,
    dispatchAction,
    showToast,
    mobileListOpen,
    setMobileListOpen,
  } = useApp();

  const openDsContextMenu = (ds: DesignSystem, e: React.MouseEvent) => {
    e.preventDefault();
    const used = getBoundProjects(snapshot, ds.id);
    openMenu('dsCtx', { x: e.clientX, y: e.clientY }, { id: ds.id }, (close) => (
      <>
        <PopoverMenuItem
          icon="external"
          label="打开"
          onClick={() => {
            close();
            navigate(`#/proto/ds/${encodeURIComponent(ds.id)}`);
          }}
        />
        <PopoverMenuItem
          icon="copy"
          label="复制一份"
          onClick={async () => {
            close();
            const res = await dispatchAction<{ id?: string }>('design-system.duplicate', {
              id: ds.id,
            });
            if (res.data?.id) {
              navigate(`#/proto/ds/${encodeURIComponent(res.data.id)}`);
            }
            if (res.ok && !res.toast) {
              showToast('已复制一份，可以在副本上改');
            }
          }}
        />
        <PopoverMenuItem
          icon="download"
          label="导出 tokens"
          onClick={() => {
            close();
            exportDesignSystemJson(ds, showToast);
          }}
        />
        <div className="menu-sep" />
        <PopoverMenuItem
          icon="trash"
          label="删除"
          danger
          onClick={() => {
            close();
            if (used.length > 0) {
              showToast(`还有项目在用「${ds.name}」，先换掉再删除`);
              return;
            }
            void dispatchAction('design-system.delete', { id: ds.id });
          }}
        />
      </>
    ));
  };

  return (
    <>
      <MainHeader
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={<span className="head-title">设计规范</span>}
        right={
          <button
            type="button"
            className="btn primary"
            onClick={() => openModal('newDs')}
          >
            <Icon name="plus" size="sm" />
            新建设计规范
          </button>
        }
      />

      <div className="main-body scroll">
        <div className="page" style={{ maxWidth: 1100, paddingTop: 8 }}>
          {snapshot.designSystems.length > 0 ? (
            <div className="ds-grid">
              {snapshot.designSystems.map((d) => {
                const t = d.tokens;
                const used = getBoundProjects(snapshot, d.id);
                const bandColors = [t.primary, t.text, t.muted, t.field, t.bg, t.danger];
                return (
                  <button
                    key={d.id}
                    type="button"
                    className="ds-card"
                    onClick={() => navigate(`#/proto/ds/${encodeURIComponent(d.id)}`)}
                    onContextMenu={(e) => openDsContextMenu(d, e)}
                  >
                    <div className="ds-band">
                      {bandColors.map((hex, idx) => (
                        <i key={idx} style={{ background: hex }} />
                      ))}
                    </div>
                    <div className="ds-body">
                      <div className="row">
                        <span className="ds-name grow ellipsis">{d.name}</span>
                        <span className="muted">{d.ver}</span>
                      </div>
                      <div className="row ds-meta">
                        <span className="tag">{d.platform}</span>
                        {used.length > 0 ? (
                          used.map((p) => (
                            <span key={p.id} className="tag outline">
                              {p.name}
                            </span>
                          ))
                        ) : (
                          <span className="muted">没有项目在用</span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="empty">
              <div className="serif">还没有设计规范</div>
              <p>新建一套规范或从现有项目提取后，原型会自动套用这些 token。</p>
              <button
                type="button"
                className="btn primary"
                onClick={() => openModal('newDs')}
              >
                <Icon name="plus" size="sm" />
                新建设计规范
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );
};

/* ----------------------------------------------------- DS Detail Main */
export interface DsDetailProps {
  ds: DesignSystem;
  snapshot: WorkspaceSnapshot;
}

const COLOR_FIELDS: Array<{ key: keyof Pick<DesignTokens, 'primary' | 'text' | 'muted' | 'bg' | 'field' | 'danger'>; label: string }> = [
  { key: 'primary', label: '主色' },
  { key: 'text', label: '正文' },
  { key: 'muted', label: '次要文字' },
  { key: 'bg', label: '背景' },
  { key: 'field', label: '输入框' },
  { key: 'danger', label: '危险' },
];

export const DsDetailMain: React.FC<DsDetailProps> = ({ ds, snapshot }) => {
  const {
    goBack,
    navigate,
    openMenu,
    openModal,
    rightPanel,
    toggleRightPanel,
    dispatchAction,
    showToast,
    mobileListOpen,
    setMobileListOpen,
  } = useApp();

  const [tokens, setTokens] = useState<DesignTokens>(ds.tokens);
  const [editingFont, setEditingFont] = useState(ds.tokens.font);

  useEffect(() => {
    setTokens(ds.tokens);
    setEditingFont(ds.tokens.font);
  }, [ds.id, ds.tokens]);

  const used = getBoundProjects(snapshot, ds.id);
  const drifting = snapshot.protoPages.filter(
    (p) => p.state === 'issue' && used.some((u) => u.id === p.project),
  );

  const commitTokens = (patch: Partial<DesignTokens>) => {
    const next = { ...tokens, ...patch };
    setTokens(next);
    void dispatchAction('design-system.update', { id: ds.id, tokens: patch });
  };

  const openBindMenu = (el: HTMLElement) => {
    openMenu('dsBind', el, { id: ds.id }, (close) => (
      <>
        <div className="menu-label">哪些项目用这套规范</div>
        {snapshot.projects.length > 0 ? (
          snapshot.projects.map((p) => {
            const otherDs =
              p.ds && p.ds !== ds.id
                ? snapshot.designSystems.find((x) => x.id === p.ds)?.name
                : undefined;
            return (
              <PopoverMenuItem
                key={p.id}
                label={p.name}
                sub={otherDs ? `现在用 ${otherDs}` : undefined}
                checked={p.ds === ds.id}
                onClick={async () => {
                  close();
                  const nextDs = p.ds === ds.id ? null : ds.id;
                  const res = await dispatchAction('project.update', { id: p.id, ds: nextDs });
                  if (res.ok && !res.toast) {
                    showToast(
                      nextDs
                        ? `${p.name} 改用「${ds.name}」，原型已按新规范显示`
                        : `${p.name} 不再使用「${ds.name}」`,
                    );
                  }
                }}
              />
            );
          })
        ) : (
          <PopoverMenuItem
            icon="plus"
            label="先新建一个项目"
            onClick={() => {
              close();
              openModal('newProject', { from: 'proto' });
            }}
          />
        )}
      </>
    ));
  };

  const handleDuplicate = async () => {
    const res = await dispatchAction<{ id?: string }>('design-system.duplicate', { id: ds.id });
    if (res.data?.id) {
      navigate(`#/proto/ds/${encodeURIComponent(res.data.id)}`);
    }
    if (res.ok && !res.toast) {
      showToast('已复制一份，可以在副本上改');
    }
  };

  const handleDelete = async () => {
    if (used.length > 0) {
      showToast(`还有项目在用「${ds.name}」，先换掉再删除`);
      return;
    }
    await dispatchAction('design-system.delete', { id: ds.id });
    navigate('#/proto/ds');
  };

  const renderCompPreview = (name: string) => {
    if (name === '按钮') {
      return (
        <span
          style={{
            background: tokens.primary,
            color: '#fff',
            borderRadius: tokens.radius,
            padding: '9px 26px',
            fontWeight: 600,
          }}
        >
          确定
        </span>
      );
    }
    if (name === '输入框') {
      return (
        <span
          style={{
            background: tokens.field,
            borderRadius: tokens.radius,
            width: 150,
            height: 38,
            display: 'block',
          }}
        />
      );
    }
    if (name === '卡片' || name === '数据卡片' || name === '海报卡片') {
      return (
        <span
          style={{
            background: tokens.bg,
            borderRadius: tokens.radius + 2,
            width: 120,
            height: 64,
            boxShadow: 'inset 0 0 0 1px rgba(0,0,0,.1)',
            display: 'block',
          }}
        />
      );
    }
    return (
      <span style={{ display: 'flex', flexDirection: 'column', gap: 6, width: 130 }}>
        <i style={{ height: 9, background: tokens.muted, opacity: 0.5, borderRadius: 3 }} />
        <i style={{ height: 9, background: tokens.field, borderRadius: 3 }} />
        <i style={{ height: 9, background: tokens.field, borderRadius: 3 }} />
      </span>
    );
  };

  return (
    <>
      <MainHeader
        showBack
        onBack={() => goBack('#/proto/ds')}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={
          <>
            <span className="head-title">{ds.name}</span>
            <span className="muted">{ds.ver}</span>
          </>
        }
        right={
          <>
            <SelectButton
              boxed
              label={used.length > 0 ? `用于 ${used.map((p) => p.name).join('、')}` : '绑定到项目'}
              onClick={(e) => openBindMenu(e.currentTarget)}
            />
            <button
              type="button"
              className="icon-btn"
              data-tip="复制一份"
              onClick={() => void handleDuplicate()}
            >
              <Icon name="copy" />
            </button>
            <button
              type="button"
              className="icon-btn"
              data-tip="导出 tokens JSON"
              onClick={() => exportDesignSystemJson({ ...ds, tokens }, showToast)}
            >
              <Icon name="download" />
            </button>
            <button
              type="button"
              className="icon-btn"
              data-tip="删除"
              onClick={() => void handleDelete()}
            >
              <Icon name="trash" />
            </button>
            {drifting.length > 0 && (
              <PanelToggleBtn
                open={Boolean(rightPanel.design)}
                onToggle={() => toggleRightPanel('design')}
              />
            )}
          </>
        }
      />

      <div className="main-body scroll">
        <div className="page" style={{ paddingTop: 0 }}>
          {/* Color Tokens */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">颜色</span>
              <span className="muted">点击色块可修改，点击色值复制</span>
            </div>
            <div className="swatches">
              {COLOR_FIELDS.map(({ key, label }) => {
                const hex = tokens[key];
                return (
                  <div key={key} className="swatch-edit">
                    <div className="chip" style={{ background: hex }} title={`修改${label}`}>
                      <input
                        type="color"
                        className="swatch-color-input"
                        value={hex.startsWith('#') && hex.length === 7 ? hex : '#0066cc'}
                        aria-label={`编辑${label}颜色`}
                        onChange={(e) =>
                          commitTokens({ [key]: e.target.value.toUpperCase() } as Partial<DesignTokens>)
                        }
                      />
                    </div>
                    <div className="nm" style={{ fontWeight: 500 }}>
                      {label}
                    </div>
                    <button
                      type="button"
                      className="swatch-hex-btn"
                      onClick={() => {
                        navigator.clipboard?.writeText(hex).catch(() => {});
                        showToast(`已复制 ${hex}`);
                      }}
                    >
                      {hex}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Typography & Radius / Spacing Tokens */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">字体、间距与形状</span>
            </div>
            <div className="rows">
              {(
                [
                  ['标题', 28, 700],
                  ['正文', 16, 400],
                  ['辅助', 14, 400],
                ] as Array<[string, number, number]>
              ).map(([label, size, weight]) => (
                <div key={label} className="r" style={{ minHeight: 60 }}>
                  <span style={{ width: 90 }} className="muted">
                    {label}
                  </span>
                  <span
                    className="grow"
                    style={{
                      fontSize: size,
                      fontWeight: weight,
                      fontFamily: `'${tokens.font}', system-ui`,
                    }}
                  >
                    欢迎回来
                  </span>
                  <span className="muted mono">
                    {tokens.font} · {size} / {weight}
                  </span>
                </div>
              ))}
              <div className="r">
                <span style={{ width: 90 }} className="muted">
                  字体族
                </span>
                <input
                  className="input inline-input"
                  value={editingFont}
                  onChange={(e) => setEditingFont(e.target.value)}
                  onBlur={() => {
                    const next = editingFont.trim();
                    if (next && next !== tokens.font) commitTokens({ font: next });
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.currentTarget.blur();
                    }
                  }}
                />
                <div className="grow" />
                <span className="muted mono">font-family</span>
              </div>
              <div className="r">
                <span style={{ width: 90 }} className="muted">
                  圆角
                </span>
                <span className="row grow" style={{ gap: 12 }}>
                  <i
                    style={{
                      width: 44,
                      height: 30,
                      borderRadius: tokens.radius,
                      boxShadow: `inset 0 0 0 1.5px ${tokens.primary}`,
                      display: 'inline-block',
                      flex: 'none',
                    }}
                  />
                  <input
                    type="range"
                    min={0}
                    max={24}
                    step={2}
                    value={tokens.radius}
                    style={{ width: 140 }}
                    onChange={(e) => commitTokens({ radius: Number(e.target.value) })}
                  />
                </span>
                <span className="muted mono">{tokens.radius}px</span>
              </div>
              <div className="r">
                <span style={{ width: 90 }} className="muted">
                  基础间距
                </span>
                <span className="grow muted">4 / 8 / 12 / 16 / 24 px 栅格</span>
                <span className="muted mono">4px step</span>
              </div>
            </div>
          </div>

          {/* Components */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">组件</span>
              <span className="muted">{ds.comps.length} 个</span>
            </div>
            <div className="grid c3">
              {ds.comps.map((c) => (
                <div key={c.name} className="card" style={{ overflow: 'hidden' }}>
                  <div
                    style={{
                      height: 104,
                      display: 'grid',
                      placeItems: 'center',
                      background: 'var(--bg-200)',
                    }}
                  >
                    {renderCompPreview(c.name)}
                  </div>
                  <div className="row" style={{ padding: '12px 14px' }}>
                    <span className="grow" style={{ fontWeight: 600 }}>
                      {c.name}
                    </span>
                    <span className="muted">用在 {c.count} 处</span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Bound Projects */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">绑定的项目</span>
              <span className="muted">{used.length} 个</span>
            </div>
            <div className="rows">
              {used.length > 0 ? (
                used.map((p) => (
                  <div
                    key={p.id}
                    className="r click"
                    onClick={() => navigate('#/proto')}
                  >
                    <Icon name="folder" size="sm" />
                    <span className="lbl">{p.name}</span>
                    <span className="muted">{p.frame === 'web' ? 'Web' : '移动端'}</span>
                    <Icon name="right" size="xs" />
                  </div>
                ))
              ) : (
                <div className="r">
                  <span className="lbl muted">暂未绑定任何项目，点击右上角「绑定到项目」</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

/* ----------------------------------------------------- DS Detail Right */
export const DsDetailRight: React.FC<DsDetailProps> = ({ ds, snapshot }) => {
  const { rightPanel, toggleRightPanel, navigate, dispatchAction, showToast } = useApp();

  const used = getBoundProjects(snapshot, ds.id);
  const drifting = snapshot.protoPages.filter(
    (p) => p.state === 'issue' && used.some((u) => u.id === p.project),
  );

  if (drifting.length === 0 || !rightPanel.design) {
    return <span className="dyn-right-collapsed" style={{ display: 'none' }} />;
  }

  return (
    <>
      <RightPanelHeader
        title="不符合这套规范的页面"
        onClose={() => toggleRightPanel('design')}
      />
      <div className="right-body scroll col" style={{ gap: 10 }}>
        {drifting.map((p) => (
          <div key={p.id} className="card pad">
            <div style={{ fontWeight: 600, marginBottom: 4 }}>{p.name}</div>
            {(p.issues ?? []).map((iss) => (
              <div key={iss.id} className="muted">
                {iss.text}
              </div>
            ))}
            <div className="row" style={{ marginTop: 10 }}>
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  const res = await dispatchAction('proto.page.fix', {
                    id: p.id,
                    all: true,
                  });
                  if (res.ok && !res.toast) {
                    showToast(`「${p.name}」已全部修复`);
                  }
                }}
              >
                全部修复
              </button>
              <button
                type="button"
                className="btn ghost"
                onClick={() => navigate(`#/proto/p/${encodeURIComponent(p.id)}`)}
              >
                查看页面
              </button>
            </div>
          </div>
        ))}
      </div>
    </>
  );
};
