import React, { useState } from 'react';
import type { MessageAttachment, ReasoningEffort, WorkspaceSnapshot } from '@dynamic/protocol';
import { DynamicLogo, Icon } from '../../components/Icons';
import {
  EffortPicker,
  MainHeader,
  ModalShell,
  PopoverMenuItem,
  SelectButton,
  VendorModelPicker,
} from '../../components/Primitives';
import { formatElapsed, useElapsedMs } from '../../components/TurnStatusPill';
import { useApp } from '../../store/AppContext';
import type { AppContextValue, ModalState } from '../../types/view-context';
import { ChatComposer } from '../chat/ChatComposer';
import { getProjectById } from '../chat/chatHelpers';
import { basenameOfPath, pickLocalDirectory } from '../chat/MessageAttachments';
import {
  clampEffort,
  getVisibleModels,
  NEW_SESSION_QUICK_PROMPTS,
  patchSessionUiState,
  useSessionUiState,
} from './sessionHelpers';

function timeGreeting(): string {
  const h = new Date().getHours();
  if (h < 6) return '夜深了';
  if (h < 12) return '早上好';
  if (h < 18) return '下午好';
  return '晚上好';
}

export interface NewSessionViewProps {
  snapshot: WorkspaceSnapshot;
}

/**
 * Direct session launcher page (`#/sessions/new`), bypassing Main Bot.
 * Lets developer pick Project, Device, and Model via `<VendorModelPicker />`.
 */
export const NewSessionView: React.FC<NewSessionViewProps> = ({ snapshot }) => {
  const {
    navigate,
    goBack,
    canBack,
    openMenu,
    openModal,
    setDraft,
    dispatchAction,
    showToast,
    vendors,
    models,
    getModelName,
    mobileListOpen,
    setMobileListOpen,
  } = useApp();
  const ui = useSessionUiState();
  const [submitting, setSubmitting] = useState(false);
  const [submitStartedAt, setSubmitStartedAt] = useState<number | undefined>(undefined);
  const [createError, setCreateError] = useState<string | null>(null);
  const [lastPrompt, setLastPrompt] = useState<string>('');
  const [lastAttachments, setLastAttachments] = useState<MessageAttachment[] | undefined>(
    undefined,
  );
  const submitElapsedMs = useElapsedMs(submitting, submitStartedAt);

  const selectedProj = ui.newSessionProject
    ? getProjectById(ui.newSessionProject, snapshot)
    : snapshot.projects[0];
  const effectiveCwd = ui.newSessionCwd || selectedProj?.localPath || '';
  const onlineDevices = snapshot.devices.filter((d) => d.status !== 'offline');
  const selectedDev =
    onlineDevices.find((d) => d.id === ui.newSessionDevice) ??
    onlineDevices[0] ??
    snapshot.devices[0];
  const availableModels = getVisibleModels(snapshot);
  const hasModels = availableModels.length > 0;
  const fallbackModelId =
    (snapshot.settings.mainModel &&
      availableModels.some((m) => m.id === snapshot.settings.mainModel)
      ? snapshot.settings.mainModel
      : availableModels[0]?.id) || '';
  const selectedModelId =
    ui.newSessionModel && availableModels.some((m) => m.id === ui.newSessionModel)
      ? ui.newSessionModel
      : fallbackModelId;
  const selectedModel = availableModels.find((m) => m.id === selectedModelId);
  const activeEffort = clampEffort(
    ui.newSessionEffort ?? snapshot.settings.mainEffort ?? 'medium',
    selectedModel?.supportedEfforts,
  );

  const handleLaunch = async (prompt: string, attachments?: MessageAttachment[]) => {
    if (submitting || !hasModels || !selectedModelId) return;
    setCreateError(null);
    setLastPrompt(prompt);
    setLastAttachments(attachments);
    setSubmitStartedAt(Date.now());
    setSubmitting(true);
    try {
      const res = await dispatchAction<{ id?: string; sessionId?: string }>('session.create', {
        prompt,
        model: selectedModelId,
        effort: activeEffort,
        device: selectedDev?.id ?? 'local',
        project: selectedProj?.id,
        ...(effectiveCwd ? { cwd: effectiveCwd } : {}),
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
      });
      if (res.ok) {
        const sid = res.data?.id ?? res.data?.sessionId;
        if (sid) navigate(`#/sessions/${sid}`);
        else navigate('#/sessions');
        if (!res.toast) showToast('已启动新会话');
      } else {
        setCreateError(res.error || '创建会话失败，请检查引擎连接或 Coding Agent 状态');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const openCwdPicker = (el: HTMLElement) => {
    openMenu('nsCwd', el, undefined, (close) => (
      <>
        {effectiveCwd && (
          <>
            <div className="menu-label mono ellipsis" title={effectiveCwd}>
              {effectiveCwd}
            </div>
            <div className="menu-sep" />
          </>
        )}
        <PopoverMenuItem
          icon="folder"
          label="选择本地文件夹…"
          onClick={async () => {
            close();
            try {
              const res = await pickLocalDirectory(effectiveCwd || undefined);
              if (res.ok && res.path) {
                patchSessionUiState({ newSessionCwd: res.path });
              } else if (!res.cancelled && res.error) {
                showToast(res.error);
              }
            } catch (err) {
              showToast(err instanceof Error ? err.message : '打开文件夹选择器失败');
            }
          }}
        />
        <PopoverMenuItem
          icon="minus"
          label="使用默认目录"
          checked={!ui.newSessionCwd}
          onClick={() => {
            patchSessionUiState({ newSessionCwd: '' });
            close();
          }}
        />
      </>
    ));
  };

  const openProjectPicker = (el: HTMLElement) => {
    openMenu('nsProj', el, undefined, (close) => (
      <>
        {snapshot.projects.map((p) => (
          <PopoverMenuItem
            key={p.id}
            label={p.name}
            checked={selectedProj?.id === p.id}
            onClick={() => {
              patchSessionUiState({ newSessionProject: p.id });
              close();
            }}
          />
        ))}
        <PopoverMenuItem
          label="不绑定项目"
          checked={!selectedProj}
          onClick={() => {
            patchSessionUiState({ newSessionProject: '' });
            close();
          }}
        />
        <div className="menu-sep" />
        <PopoverMenuItem
          icon="plus"
          label="新建项目…"
          onClick={() => {
            close();
            openModal('newProject', { from: 'sessions' });
          }}
        />
      </>
    ));
  };

  const openDevicePicker = (el: HTMLElement) => {
    openMenu('nsDev', el, undefined, (close) => (
      <>
        {onlineDevices.length > 0 ? (
          onlineDevices.map((d) => (
            <PopoverMenuItem
              key={d.id}
              icon={d.icon}
              label={d.name}
              checked={selectedDev?.id === d.id}
              onClick={() => {
                patchSessionUiState({ newSessionDevice: d.id });
                close();
              }}
            />
          ))
        ) : (
          <PopoverMenuItem
            icon="laptop"
            label="本机 (local)"
            checked
            onClick={() => {
              patchSessionUiState({ newSessionDevice: 'local' });
              close();
            }}
          />
        )}
      </>
    ));
  };

  const openModelPicker = (el: HTMLElement) => {
    openMenu('nsModel', el, undefined, (close) =>
      hasModels ? (
        <VendorModelPicker
          value={selectedModelId}
          vendors={vendors}
          models={availableModels}
          onSelect={(modelId) => {
            const nextModel = availableModels.find((m) => m.id === modelId);
            const nextEffort = clampEffort(activeEffort, nextModel?.supportedEfforts);
            patchSessionUiState({
              newSessionModel: modelId,
              newSessionEffort: nextEffort,
            });
            close();
          }}
        />
      ) : (
        <>
          <div className="menu-label">暂无可用模型</div>
          <PopoverMenuItem
            icon="user"
            label="请先登录至少一个 Coding Agent"
            onClick={() => {
              close();
              navigate('#/settings/account');
            }}
          />
        </>
      ),
    );
  };

  return (
    <>
      <MainHeader
        showBack={canBack}
        onBack={() => goBack('#/sessions')}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
      />
      <div className="greet">
        <h1>
          <span
            className="logo"
            style={{ margin: 0, width: 40, height: 40, borderRadius: 11 }}
          >
            <DynamicLogo />
          </span>
          {timeGreeting()}，今天想做什么？
        </h1>

        {!hasModels && (
          <div
            className="card row"
            style={{
              maxWidth: 760,
              width: '100%',
              padding: '10px 14px',
              gap: 10,
            }}
          >
            <span style={{ color: 'var(--warn)', display: 'grid' }}>
              <Icon name="alert" size="sm" />
            </span>
            <span className="grow" style={{ fontSize: 14 }}>
              尚未检测到已登录的 Coding Agent，请先前往「设置 → Coding Agent」登录。
            </span>
            <button
              type="button"
              className="btn primary"
              onClick={() => navigate('#/settings/account')}
            >
              前往设置
            </button>
          </div>
        )}

        {submitting && (
          <div
            className="turn-pill"
            style={{ maxWidth: 760, width: '100%' }}
            role="status"
            aria-live="polite"
          >
            <div className="turn-pill-row">
              <span className="turn-pill-dot active" />
              <span className="turn-pill-stage">正在创建会话并启动模型…</span>
              <span className="inline-elapsed num">{formatElapsed(submitElapsedMs)}</span>
              {selectedModelId && (
                <span className="turn-pill-chip">{getModelName(selectedModelId)}</span>
              )}
            </div>
          </div>
        )}

        {createError && !submitting && (
          <div
            className="turn-pill turn-pill-err"
            style={{ maxWidth: 760, width: '100%' }}
            role="alert"
          >
            <div className="turn-pill-row">
              <span className="turn-pill-dot err" />
              <span className="turn-pill-stage">启动会话失败</span>
              <div className="grow" />
              {(lastPrompt || (lastAttachments && lastAttachments.length > 0)) && (
                <button
                  type="button"
                  className="btn"
                  style={{ height: 26, padding: '0 10px', fontSize: 12.5 }}
                  onClick={() => void handleLaunch(lastPrompt, lastAttachments)}
                >
                  <Icon name="refresh" size="xs" />
                  重试
                </button>
              )}
              <button
                type="button"
                className="icon-btn"
                style={{ width: 26, height: 26 }}
                aria-label="关闭"
                onClick={() => setCreateError(null)}
              >
                <Icon name="x" size="xs" />
              </button>
            </div>
            <div className="turn-pill-sub err">{createError}</div>
          </div>
        )}

        <ChatComposer
          draftKey="newsess"
          inputId="cmp-newsess"
          rows={2}
          disabled={submitting || !hasModels || !selectedModelId}
          placeholder={
            hasModels
              ? '描述要做的事，会直接开一个会话'
              : '请先前往「设置 → Coding Agent」登录'
          }
          onSend={handleLaunch}
          renderBarLeft={({ openImagePicker, openFilePicker }) => (
            <>
              <button
                type="button"
                className="tool"
                data-tip="添加图片或文件"
                aria-label="添加附件"
                onClick={(e) =>
                  openMenu('attach', e.currentTarget, {
                    onPickImages: openImagePicker,
                    onPickFiles: openFilePicker,
                  })
                }
              >
                <Icon name="plus" size="sm" />
              </button>
              <SelectButton
                label={selectedProj?.name ?? '不绑定项目'}
                onClick={(e) => openProjectPicker(e.currentTarget)}
              />
              <SelectButton
                leadingIcon="folder"
                label={effectiveCwd ? basenameOfPath(effectiveCwd) : '默认目录'}
                data-tip={effectiveCwd ? `工作目录：${effectiveCwd}` : '工作目录：默认目录'}
                onClick={(e) => openCwdPicker(e.currentTarget)}
              />
            </>
          )}
          barRight={
            <>
              <SelectButton
                label={selectedDev?.name ?? '本机'}
                onClick={(e) => openDevicePicker(e.currentTarget)}
              />
              <SelectButton
                label={
                  selectedModelId
                    ? getModelName(selectedModelId)
                    : '未检测到可用模型'
                }
                onClick={(e) => openModelPicker(e.currentTarget)}
              />
              {hasModels && (
                <EffortPicker
                  value={activeEffort}
                  supported={selectedModel?.supportedEfforts}
                  onChange={(next) => patchSessionUiState({ newSessionEffort: next })}
                  compact
                  disabled={!hasModels}
                />
              )}
            </>
          }
        />

        <div className="quick">
          {NEW_SESSION_QUICK_PROMPTS.map((q) => (
            <button
              key={q.label}
              type="button"
              className="btn"
              onClick={() => {
                setDraft('newsess', q.prompt);
                window.setTimeout(() => {
                  const el = document.getElementById('cmp-newsess') as HTMLTextAreaElement | null;
                  if (el) {
                    el.focus();
                    el.selectionStart = el.value.length;
                    el.selectionEnd = el.value.length;
                  }
                }, 0);
              }}
            >
              <Icon name={q.icon} size="sm" />
              {q.label}
            </button>
          ))}
        </div>
      </div>
    </>
  );
};

/**
 * Modal version of direct session launcher (`openModal('newSession')`).
 */
export const NewSessionModal: React.FC<{ modal: ModalState; ctx: AppContextValue }> = ({
  modal,
  ctx,
}) => {
  const { snapshot, closeModal, dispatchAction, navigate, openMenu, showToast, vendors, models, getModelName } = ctx;
  const ui = useSessionUiState();
  const [prompt, setPrompt] = useState(String(modal.data?.prompt ?? ''));
  const [projectId, setProjectId] = useState(
    String(modal.data?.project ?? ui.newSessionProject ?? snapshot?.projects[0]?.id ?? ''),
  );
  const [deviceId, setDeviceId] = useState(
    String(modal.data?.device ?? (ui.newSessionDevice || snapshot?.devices[0]?.id || 'local')),
  );
  const availableModels = snapshot ? getVisibleModels(snapshot) : [];
  const hasModels = availableModels.length > 0;
  const fallbackModalModel =
    (snapshot?.settings.mainModel &&
      availableModels.some((m) => m.id === snapshot.settings.mainModel)
      ? snapshot.settings.mainModel
      : availableModels[0]?.id) || '';
  const initialModalModel = String(
    modal.data?.model ??
      (ui.newSessionModel && availableModels.some((m) => m.id === ui.newSessionModel)
        ? ui.newSessionModel
        : fallbackModalModel),
  );
  const [modelId, setModelId] = useState(initialModalModel);
  const [effort, setEffort] = useState<ReasoningEffort>(
    (modal.data?.effort as ReasoningEffort | undefined) ??
      ui.newSessionEffort ??
      snapshot?.settings.mainEffort ??
      'medium',
  );
  const [submitting, setSubmitting] = useState(false);
  const [submitStartedAt, setSubmitStartedAt] = useState<number | undefined>(undefined);
  const [modalError, setModalError] = useState<string | null>(null);
  const modalElapsedMs = useElapsedMs(submitting, submitStartedAt);

  if (!snapshot) return null;

  const activeModelId =
    modelId && availableModels.some((m) => m.id === modelId) ? modelId : fallbackModalModel;
  const activeModel = availableModels.find((m) => m.id === activeModelId);
  const activeEffort = clampEffort(effort, activeModel?.supportedEfforts);

  const selectedProj = projectId ? getProjectById(projectId, snapshot) : undefined;
  const onlineDevices = snapshot.devices.filter((d) => d.status !== 'offline');
  const selectedDev = onlineDevices.find((d) => d.id === deviceId) ?? onlineDevices[0];

  const handleSubmit = async () => {
    const trimmed = prompt.trim();
    if (!trimmed || submitting || !hasModels || !activeModelId) return;
    setModalError(null);
    setSubmitStartedAt(Date.now());
    setSubmitting(true);
    try {
      const res = await dispatchAction<{ id?: string; sessionId?: string }>('session.create', {
        prompt: trimmed,
        model: activeModelId,
        effort: activeEffort,
        device: selectedDev?.id ?? deviceId,
        project: selectedProj?.id,
      });
      if (res.ok) {
        closeModal();
        const sid = res.data?.id ?? res.data?.sessionId;
        navigate(sid ? `#/sessions/${sid}` : '#/sessions');
        if (!res.toast) showToast('已启动新会话');
      } else {
        setModalError(res.error || '创建会话失败，请检查引擎连接或 Coding Agent 状态');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalShell
      open
      title="今天想做什么？"
      onClose={closeModal}
      footer={
        <>
          <button type="button" className="btn" disabled={submitting} onClick={closeModal}>
            取消
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!prompt.trim() || submitting || !hasModels || !activeModelId}
            onClick={() => void handleSubmit()}
          >
            {submitting
              ? `正在创建会话… ${formatElapsed(modalElapsedMs)}`
              : '直接开启会话'}
          </button>
        </>
      }
    >
      {modalError && !submitting && (
        <div className="turn-pill turn-pill-err" style={{ marginBottom: 12 }} role="alert">
          <div className="turn-pill-row">
            <span className="turn-pill-dot err" />
            <span className="turn-pill-stage">启动会话失败</span>
            <div className="grow" />
            <button
              type="button"
              className="btn"
              style={{ height: 26, padding: '0 10px', fontSize: 12.5 }}
              onClick={() => void handleSubmit()}
            >
              <Icon name="refresh" size="xs" />
              重试
            </button>
          </div>
          <div className="turn-pill-sub err">{modalError}</div>
        </div>
      )}
      {!hasModels && (
        <div
          className="card row"
          style={{ padding: '10px 12px', gap: 8, marginBottom: 12 }}
        >
          <span style={{ color: 'var(--warn)', display: 'grid' }}>
            <Icon name="alert" size="sm" />
          </span>
          <span className="grow" style={{ fontSize: 13.5 }}>
            请先登录至少一个 Coding Agent
          </span>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              closeModal();
              navigate('#/settings/account');
            }}
          >
            前往登录
          </button>
        </div>
      )}
      <div className="field">
        <label htmlFor="ns-modal-prompt">任务描述（绕过主 Bot 直接启动会话）</label>
        <textarea
          id="ns-modal-prompt"
          className="input"
          rows={3}
          autoFocus
          placeholder="描述要做的事…"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
      </div>

      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <SelectButton
          boxed
          leadingIcon="folder"
          label={selectedProj?.name ?? '不绑定项目'}
          onClick={(e) =>
            openMenu('nsModalProj', e.currentTarget, undefined, (close) => (
              <>
                {snapshot.projects.map((p) => (
                  <PopoverMenuItem
                    key={p.id}
                    label={p.name}
                    checked={projectId === p.id}
                    onClick={() => {
                      setProjectId(p.id);
                      close();
                    }}
                  />
                ))}
                <PopoverMenuItem
                  label="不绑定项目"
                  checked={!projectId}
                  onClick={() => {
                    setProjectId('');
                    close();
                  }}
                />
              </>
            ))
          }
        />

        <SelectButton
          boxed
          leadingIcon={selectedDev?.icon ?? 'laptop'}
          label={selectedDev?.name ?? (deviceId === 'local' ? '本机' : deviceId)}
          onClick={(e) =>
            openMenu('nsModalDev', e.currentTarget, undefined, (close) => (
              <>
                {onlineDevices.length > 0 ? (
                  onlineDevices.map((d) => (
                    <PopoverMenuItem
                      key={d.id}
                      icon={d.icon}
                      label={d.name}
                      checked={deviceId === d.id}
                      onClick={() => {
                        setDeviceId(d.id);
                        close();
                      }}
                    />
                  ))
                ) : (
                  <PopoverMenuItem
                    icon="laptop"
                    label="本机 (local)"
                    checked
                    onClick={() => {
                      setDeviceId('local');
                      close();
                    }}
                  />
                )}
              </>
            ))
          }
        />

        <SelectButton
          boxed
          label={activeModelId ? getModelName(activeModelId) : '未检测到可用模型'}
          onClick={(e) =>
            openMenu('nsModalModel', e.currentTarget, undefined, (close) =>
              hasModels ? (
                <VendorModelPicker
                  value={activeModelId}
                  vendors={vendors}
                  models={availableModels}
                  onSelect={(nextModel) => {
                    setModelId(nextModel);
                    const nextModelDef = availableModels.find((m) => m.id === nextModel);
                    setEffort(clampEffort(activeEffort, nextModelDef?.supportedEfforts));
                    close();
                  }}
                />
              ) : (
                <PopoverMenuItem
                  icon="user"
                  label="请先登录至少一个 Coding Agent"
                  onClick={() => {
                    close();
                    closeModal();
                    navigate('#/settings/account');
                  }}
                />
              ),
            )
          }
        />

        {hasModels && (
          <EffortPicker
            value={activeEffort}
            supported={activeModel?.supportedEfforts}
            onChange={setEffort}
            compact
          />
        )}
      </div>
    </ModalShell>
  );
};
