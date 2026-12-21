import React, { useState } from 'react';
import type { WorkspaceSnapshot } from '@dynamic/protocol';
import { DynamicLogo, Icon } from '../../components/Icons';
import {
  MainHeader,
  ModalShell,
  PopoverMenuItem,
  SelectButton,
  VendorModelPicker,
} from '../../components/Primitives';
import { useApp } from '../../store/AppContext';
import type { AppContextValue, ModalState } from '../../types/view-context';
import { ChatComposer } from '../chat/ChatComposer';
import { getProjectById } from '../chat/chatHelpers';
import {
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

  const selectedProj = ui.newSessionProject
    ? getProjectById(ui.newSessionProject, snapshot)
    : snapshot.projects[0];
  const onlineDevices = snapshot.devices.filter((d) => d.status !== 'offline');
  const selectedDev =
    onlineDevices.find((d) => d.id === ui.newSessionDevice) ??
    onlineDevices[0] ??
    snapshot.devices[0];
  const selectedModelId = ui.newSessionModel || models[0]?.id || 'sonnet';

  const handleLaunch = async (prompt: string) => {
    if (submitting) return;
    setSubmitting(true);
    const res = await dispatchAction<{ id?: string; sessionId?: string }>('session.create', {
      prompt,
      model: selectedModelId,
      device: selectedDev?.id ?? 'local',
      project: selectedProj?.id,
    });
    setSubmitting(false);
    if (res.ok) {
      const sid = res.data?.id ?? res.data?.sessionId;
      if (sid) navigate(`#/sessions/${sid}`);
      else navigate('#/sessions');
      if (!res.toast) showToast('已启动新会话');
    }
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
    openMenu('nsModel', el, undefined, (close) => (
      <VendorModelPicker
        value={selectedModelId}
        vendors={vendors}
        models={models}
        onSelect={(modelId) => {
          patchSessionUiState({ newSessionModel: modelId });
          close();
        }}
      />
    ));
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

        <ChatComposer
          draftKey="newsess"
          inputId="cmp-newsess"
          rows={2}
          disabled={submitting}
          placeholder="描述要做的事，会直接开一个会话"
          onSend={handleLaunch}
          barLeft={
            <>
              <button
                type="button"
                className="tool"
                data-tip="添加"
                aria-label="添加附件"
                onClick={(e) => openMenu('attach', e.currentTarget)}
              >
                <Icon name="plus" size="sm" />
              </button>
              <SelectButton
                label={selectedProj?.name ?? '不绑定项目'}
                onClick={(e) => openProjectPicker(e.currentTarget)}
              />
            </>
          }
          barRight={
            <>
              <SelectButton
                label={selectedDev?.name ?? '本机'}
                onClick={(e) => openDevicePicker(e.currentTarget)}
              />
              <SelectButton
                label={getModelName(selectedModelId)}
                onClick={(e) => openModelPicker(e.currentTarget)}
              />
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
  const [modelId, setModelId] = useState(
    String(modal.data?.model ?? ui.newSessionModel ?? 'sonnet'),
  );
  const [submitting, setSubmitting] = useState(false);

  if (!snapshot) return null;

  const selectedProj = projectId ? getProjectById(projectId, snapshot) : undefined;
  const onlineDevices = snapshot.devices.filter((d) => d.status !== 'offline');
  const selectedDev = onlineDevices.find((d) => d.id === deviceId) ?? onlineDevices[0];

  const handleSubmit = async () => {
    const trimmed = prompt.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    const res = await dispatchAction<{ id?: string; sessionId?: string }>('session.create', {
      prompt: trimmed,
      model: modelId,
      device: selectedDev?.id ?? deviceId,
      project: selectedProj?.id,
    });
    setSubmitting(false);
    if (res.ok) {
      closeModal();
      const sid = res.data?.id ?? res.data?.sessionId;
      navigate(sid ? `#/sessions/${sid}` : '#/sessions');
      if (!res.toast) showToast('已启动新会话');
    }
  };

  return (
    <ModalShell
      open
      title="今天想做什么？"
      onClose={closeModal}
      footer={
        <>
          <button type="button" className="btn" onClick={closeModal}>
            取消
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!prompt.trim() || submitting}
            onClick={() => void handleSubmit()}
          >
            直接开启会话
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="ns-modal-prompt">任务描述（绕过主 Bot 直接启动 CLI 会话）</label>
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
          label={getModelName(modelId)}
          onClick={(e) =>
            openMenu('nsModalModel', e.currentTarget, undefined, (close) => (
              <VendorModelPicker
                value={modelId}
                vendors={vendors}
                models={models}
                onSelect={(nextModel) => {
                  setModelId(nextModel);
                  close();
                }}
              />
            ))
          }
        />
      </div>
    </ModalShell>
  );
};
