import React, { useRef, useState } from 'react';
import { ModalShell } from '../../components/Primitives';
import type { AppContextValue, ModalState } from '../../types/view-context';

type DsSourceKind = 'blank' | 'copy' | 'figma' | 'code';

const DS_FROM_OPTIONS: Array<[DsSourceKind, string]> = [
  ['blank', '空白'],
  ['copy', '复制现有'],
  ['figma', '从 Figma 导入'],
  ['code', '从代码提取'],
];

export const NewDsModal: React.FC<{
  modal: ModalState;
  ctx: AppContextValue;
}> = ({ modal, ctx }) => {
  const { snapshot, closeModal, dispatchAction, navigate, showToast } = ctx;
  const designSystems = snapshot?.designSystems ?? [];
  const projects = snapshot?.projects ?? [];

  const [name, setName] = useState(typeof modal.data?.name === 'string' ? modal.data.name : '');
  const [from, setFrom] = useState<DsSourceKind>(
    designSystems.length > 0 ? 'copy' : 'blank',
  );
  const [baseId, setBaseId] = useState(designSystems[0]?.id ?? '');
  const [figmaUrl, setFigmaUrl] = useState('');
  const [sourceProject, setSourceProject] = useState(projects[0]?.id ?? '');
  const [bindProject, setBindProject] = useState<string>('__none');
  const nameRef = useRef<HTMLInputElement>(null);

  const handleCreate = async () => {
    const trimmed = name.trim() || '未命名规范';
    const res = await dispatchAction<{ id?: string }>('design-system.create', {
      name: trimmed,
      from,
      baseId: from === 'copy' ? baseId : undefined,
      figmaUrl: from === 'figma' ? figmaUrl.trim() : undefined,
      sourceProject: from === 'code' ? sourceProject : undefined,
      bindProject: bindProject !== '__none' ? bindProject : undefined,
    });
    closeModal();
    if (res.data?.id) {
      navigate(`#/proto/ds/${encodeURIComponent(res.data.id)}`);
    } else {
      navigate('#/proto/ds');
    }
    if (res.ok && !res.toast) {
      showToast(
        from === 'figma'
          ? '正在从 Figma 导入，完成后会更新'
          : from === 'code'
            ? '正在从代码里提取 token，完成后会更新'
            : `已创建「${trimmed}」`,
      );
    }
  };

  return (
    <ModalShell
      open
      title="新建设计规范"
      onClose={closeModal}
      footer={
        <>
          <button type="button" className="btn" onClick={closeModal}>
            取消
          </button>
          <button type="button" className="btn primary" onClick={() => void handleCreate()}>
            创建
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="ds-name">名称</label>
        <input
          ref={nameRef}
          id="ds-name"
          className="input"
          autoFocus
          placeholder="例如：会员中心规范"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>

      <div className="field">
        <label>从哪里开始</label>
        <div className="seg wrap">
          {DS_FROM_OPTIONS.map(([k, label]) => {
            const disabled =
              (k === 'copy' && designSystems.length === 0) ||
              (k === 'code' && projects.length === 0);
            return (
              <button
                key={k}
                type="button"
                disabled={disabled}
                className={from === k ? 'on' : ''}
                onClick={() => setFrom(k)}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {from === 'copy' && designSystems.length > 0 && (
        <div className="field">
          <label>复制哪一套</label>
          <div className="seg wrap">
            {designSystems.map((d) => (
              <button
                key={d.id}
                type="button"
                className={baseId === d.id ? 'on' : ''}
                onClick={() => setBaseId(d.id)}
              >
                {d.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {from === 'figma' && (
        <div className="field">
          <label htmlFor="ds-figma">Figma 文件链接</label>
          <input
            id="ds-figma"
            className="input"
            placeholder="https://figma.com/design/…"
            value={figmaUrl}
            onChange={(e) => setFigmaUrl(e.target.value)}
          />
        </div>
      )}

      {from === 'code' && projects.length > 0 && (
        <div className="field">
          <label>从哪个项目的代码里提取</label>
          <div className="seg wrap">
            {projects.map((p) => (
              <button
                key={p.id}
                type="button"
                className={sourceProject === p.id ? 'on' : ''}
                onClick={() => setSourceProject(p.id)}
              >
                {p.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {projects.length > 0 && (
        <div className="field">
          <label>用于哪个项目</label>
          <div className="seg wrap">
            {projects.map((p) => (
              <button
                key={p.id}
                type="button"
                className={bindProject === p.id ? 'on' : ''}
                onClick={() => setBindProject(p.id)}
              >
                {p.name}
              </button>
            ))}
            <button
              type="button"
              className={bindProject === '__none' ? 'on' : ''}
              onClick={() => setBindProject('__none')}
            >
              暂不绑定
            </button>
          </div>
        </div>
      )}
    </ModalShell>
  );
};

/* --------------------------------------------------- New Proto Page Modal */
export const NewProtoPageModal: React.FC<{
  modal: ModalState;
  ctx: AppContextValue;
}> = ({ modal, ctx }) => {
  const { snapshot, closeModal, dispatchAction, navigate, showToast } = ctx;
  const projects = snapshot?.projects ?? [];
  const requestedProj =
    typeof modal.data?.project === 'string' && modal.data.project
      ? modal.data.project
      : projects[0]?.id ?? '';
  const project = projects.find((p) => p.id === requestedProj) ?? projects[0];
  const existingFeatures = project?.features ?? [];

  const [title, setTitle] = useState(
    typeof modal.data?.title === 'string' ? modal.data.title : '',
  );
  const [feature, setFeature] = useState(existingFeatures[0]?.name ?? '核心流程');
  const [prompt, setPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  const handleCreate = async () => {
    if (!project) {
      closeModal();
      return;
    }
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      titleRef.current?.focus();
      return;
    }
    const trimmedFeature = feature.trim() || '核心流程';
    const trimmedPrompt = prompt.trim();
    setSubmitting(true);
    try {
      const res = await dispatchAction<{ id?: string }>('proto.page.generate', {
        project: project.id,
        projectId: project.id,
        title: trimmedTitle,
        name: trimmedTitle,
        feature: trimmedFeature,
        prompt: trimmedPrompt || undefined,
      });
      closeModal();
      if (res.data?.id) {
        navigate(`#/proto/p/${encodeURIComponent(res.data.id)}`);
      }
      if (res.ok && !res.toast) {
        showToast(`已生成原型页「${trimmedTitle}」`);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalShell
      open
      title="新建原型页面"
      onClose={closeModal}
      footer={
        <>
          <button type="button" className="btn" onClick={closeModal}>
            取消
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={submitting || !project}
            onClick={() => void handleCreate()}
          >
            {submitting ? <span className="spinner" /> : null}
            生成页面
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="pp-title">页面名称</label>
        <input
          ref={titleRef}
          id="pp-title"
          className="input"
          autoFocus
          placeholder="例如：商品详情页、结算确认页"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleCreate();
            }
          }}
        />
      </div>

      <div className="field">
        <label htmlFor="pp-feature">所属功能流程</label>
        {existingFeatures.length > 0 && (
          <div className="seg wrap" style={{ marginBottom: 6 }}>
            {existingFeatures.map((f) => (
              <button
                key={f.id}
                type="button"
                className={feature === f.name ? 'on' : ''}
                onClick={() => setFeature(f.name)}
              >
                {f.name}
              </button>
            ))}
          </div>
        )}
        <input
          id="pp-feature"
          className="input"
          placeholder="选择上方流程或输入新流程名"
          value={feature}
          onChange={(e) => setFeature(e.target.value)}
        />
      </div>

      <div className="field">
        <label htmlFor="pp-prompt">页面内容说明（可选）</label>
        <textarea
          id="pp-prompt"
          className="input"
          rows={3}
          placeholder="描述这个页面包含哪些信息、操作按钮或交互状态"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
      </div>
    </ModalShell>
  );
};
