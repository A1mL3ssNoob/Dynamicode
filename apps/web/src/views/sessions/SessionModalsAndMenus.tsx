import React from 'react';
import type { SessionViewMode } from '@dynamic/protocol';
import {
  ModalShell,
  PopoverMenuItem,
  STATUS_META,
  VendorModelPicker,
} from '../../components/Primitives';
import type {
  AppContextValue,
  ModalState,
  PopoverMenuState,
  StatusKind,
} from '../../types/view-context';
import { registerMenu, registerModal } from '../registry';
import { getSessionById } from '../chat/chatHelpers';
import { NewSessionModal } from './NewSessionView';
import {
  clampEffort,
  getDefaultSessionId,
  getSessionUiState,
  patchSessionUiState,
  SESS_VIEW_MODES,
} from './sessionHelpers';

/* ----------------------------------------------------------- helpers */

async function archiveSessionWithUndo(sid: string, ctx: AppContextValue): Promise<void> {
  const { snapshot, dispatchAction, showToast } = ctx;
  if (!snapshot) return;
  const s = getSessionById(sid, snapshot);
  if (!s) return;
  const nextArchived = !s.archived;
  const res = await dispatchAction('session.update', {
    id: s.id,
    archived: nextArchived,
    ...(nextArchived ? { pinned: false, unread: false } : {}),
  });
  if (res.ok) {
    if (nextArchived) {
      if (getSessionUiState().justReadId === s.id) {
        patchSessionUiState({ justReadId: null });
      }
      showToast(`已归档「${s.title}」`, {
        label: '撤销',
        onClick: () => {
          void dispatchAction('session.update', { id: s.id, archived: false });
        },
      });
    } else if (!res.toast) {
      showToast('已移出归档');
    }
  }
}

/* ----------------------------------------------------------- modals */

const DelSessionModal: React.FC<{ modal: ModalState; ctx: AppContextValue }> = ({
  modal,
  ctx,
}) => {
  const { snapshot, closeModal, dispatchAction, navigate, route, showToast } = ctx;
  if (!snapshot) return null;
  const s = getSessionById(String(modal.data?.id ?? ''), snapshot);
  if (!s) return null;

  return (
    <ModalShell
      open
      title="删除这个会话？"
      onClose={closeModal}
      footer={
        <>
          <button type="button" className="btn" onClick={closeModal}>
            取消
          </button>
          <button
            type="button"
            className="btn"
            onClick={async () => {
              closeModal();
              await archiveSessionWithUndo(s.id, ctx);
            }}
          >
            改为归档
          </button>
          <button
            type="button"
            className="btn danger-fill"
            onClick={async () => {
              const res = await dispatchAction('session.delete', { id: s.id });
              closeModal();
              if (res.ok) {
                if (route.a === 'sessions' && route.b === s.id) {
                  const next = getDefaultSessionId(
                    {
                      ...snapshot,
                      sessions: snapshot.sessions.filter((x) => x.id !== s.id),
                    },
                    getSessionUiState(),
                  );
                  navigate(next ? `#/sessions/${next}` : '#/sessions/new');
                }
                if (!res.toast) showToast('会话已删除');
              }
            }}
          >
            删除
          </button>
        </>
      }
    >
      <p style={{ margin: 0, color: 'var(--text-200)' }}>
        「{s.title}」的记录会被删除，分支和 PR 不受影响。只想让它别出现在列表里，可以用归档。
      </p>
    </ModalShell>
  );
};

/* ----------------------------------------------------------- menus */

function renderSessCtxMenu(menu: PopoverMenuState, ctx: AppContextValue): React.ReactNode {
  const { snapshot, closeMenu, navigate, openModal, dispatchAction, showToast } = ctx;
  if (!snapshot) return null;
  const s = getSessionById(String(menu.data?.id ?? ''), snapshot);
  if (!s) return null;

  return (
    <>
      <PopoverMenuItem
        icon="edit"
        label="重命名"
        onClick={() => {
          closeMenu();
          patchSessionUiState({ renamingSessionId: s.id });
        }}
      />
      <PopoverMenuItem
        icon="eye"
        label={s.unread ? '标记为已读' : '标记为未读'}
        onClick={async () => {
          closeMenu();
          const nextUnread = !s.unread;
          patchSessionUiState({ justReadId: null, markedUnreadId: nextUnread ? s.id : null });
          const res = await dispatchAction('session.update', {
            id: s.id,
            unread: nextUnread,
          });
          if (res.ok && !res.toast) {
            showToast(nextUnread ? '已标记为未读' : '已标记为已读');
          }
        }}
      />
      <PopoverMenuItem
        icon="pin"
        label={s.pinned ? '取消置顶' : '置顶'}
        onClick={async () => {
          closeMenu();
          const nextPinned = !s.pinned;
          const res = await dispatchAction('session.update', {
            id: s.id,
            pinned: nextPinned,
          });
          if (res.ok && !res.toast) {
            showToast(nextPinned ? '已置顶' : '已取消置顶');
          }
        }}
      />
      <PopoverMenuItem
        icon="archive"
        label={s.archived ? '移出归档' : '归档'}
        onClick={() => {
          closeMenu();
          void archiveSessionWithUndo(s.id, ctx);
        }}
      />
      <div className="menu-sep" />
      <PopoverMenuItem
        icon="copy"
        label="复制会话 ID"
        onClick={() => {
          closeMenu();
          navigator.clipboard?.writeText(s.id).catch(() => {});
          showToast(`已复制 ${s.id}`);
        }}
      />
      <PopoverMenuItem
        icon="package"
        label="查看交接包"
        onClick={() => {
          closeMenu();
          openModal('handoff', { id: s.id });
        }}
      />
      {s.thread && (
        <PopoverMenuItem
          icon="fork"
          label={`查看所属线程 ${s.thread}`}
          onClick={() => {
            closeMenu();
            navigate(`#/task/${s.thread}`);
          }}
        />
      )}
      <div className="menu-sep" />
      <PopoverMenuItem
        icon="trash"
        label="删除"
        danger
        onClick={() => {
          closeMenu();
          openModal('delSession', { id: s.id });
        }}
      />
    </>
  );
}

function renderSessViewMenu(menu: PopoverMenuState, ctx: AppContextValue): React.ReactNode {
  const {
    snapshot,
    closeMenu,
    sessionViewOverrides,
    setSessionViewOverride,
    dispatchAction,
    showToast,
  } = ctx;
  if (!snapshot) return null;
  const sid = String(menu.data?.id ?? '');
  const s = getSessionById(sid, snapshot);
  const currentMode: SessionViewMode =
    sessionViewOverrides[sid] ?? s?.viewMode ?? snapshot?.settings.sessView ?? 'auto';

  return (
    <>
      {SESS_VIEW_MODES.map(([mode, _short, menuLabel]) => (
        <PopoverMenuItem
          key={mode}
          label={menuLabel}
          checked={currentMode === mode}
          onClick={() => {
            closeMenu();
            setSessionViewOverride(sid, mode);
            patchSessionUiState({ viewEpoch: getSessionUiState().viewEpoch + 1 });
            void dispatchAction('session.update', { id: sid, viewMode: mode });
          }}
        />
      ))}
      <div className="menu-sep" />
      <PopoverMenuItem
        label="把当前方式设为所有会话的默认"
        onClick={async () => {
          closeMenu();
          const res = await dispatchAction('settings.update', { sessView: currentMode });
          const shortLabel = SESS_VIEW_MODES.find(([m]) => m === currentMode)?.[1] ?? currentMode;
          if (res.ok && !res.toast) {
            showToast(`所有会话默认「${shortLabel}」`);
          }
        }}
      />
    </>
  );
}

function renderSessModelMenu(menu: PopoverMenuState, ctx: AppContextValue): React.ReactNode {
  const { snapshot, closeMenu, navigate, dispatchAction, showToast, vendors, getModelName } = ctx;
  if (!snapshot) return null;
  const sid = String(menu.data?.id ?? '');
  const s = getSessionById(sid, snapshot);
  if (!s) return null;

  if (snapshot.models.length === 0) {
    return (
      <>
        <div className="menu-label">暂无可用模型</div>
        <PopoverMenuItem
          icon="user"
          label="请先登录至少一个 Coding Agent"
          onClick={() => {
            closeMenu();
            navigate('#/settings/account');
          }}
        />
      </>
    );
  }

  return (
    <VendorModelPicker
      value={s.model}
      vendors={vendors}
      models={snapshot.models}
      headerLabel="切换后用交接包接续上下文"
      onSelect={async (modelId) => {
        closeMenu();
        if (modelId === s.model) return;
        const nextModel = snapshot.models.find((m) => m.id === modelId);
        const nextEffort = clampEffort(
          s.effort ?? snapshot.settings.mainEffort ?? 'medium',
          nextModel?.supportedEfforts,
        );
        const res = await dispatchAction('session.switchModel', {
          id: s.id,
          sessionId: s.id,
          model: modelId,
          modelId,
          effort: nextEffort,
        });
        if (res.ok && !res.toast) {
          showToast(`已切换到 ${getModelName(modelId)}，上下文用交接包接续`);
        }
      }}
    />
  );
}

function renderSessDeviceMenu(menu: PopoverMenuState, ctx: AppContextValue): React.ReactNode {
  const { snapshot, closeMenu, dispatchAction, showToast } = ctx;
  if (!snapshot) return null;
  const sid = String(menu.data?.id ?? '');
  const s = getSessionById(sid, snapshot);
  if (!s) return null;

  if (snapshot.devices.length === 0) {
    return (
      <PopoverMenuItem
        icon="laptop"
        label="本机 (local)"
        checked={s.device === 'local'}
        onClick={() => closeMenu()}
      />
    );
  }

  return (
    <>
      {snapshot.devices.map((d) => {
        const statusLabel = STATUS_META[d.status as StatusKind]?.[1] ?? d.status;
        return (
          <PopoverMenuItem
            key={d.id}
            icon={d.icon}
            label={d.name}
            sub={statusLabel}
            checked={s.device === d.id}
            disabled={d.status === 'offline'}
            onClick={async () => {
              closeMenu();
              if (d.id === s.device) return;
              const res = await dispatchAction('session.switchDevice', {
                id: s.id,
                device: d.id,
              });
              if (res.ok && !res.toast) {
                showToast(`会话会在 ${d.name} 上继续`);
              }
            }}
          />
        );
      })}
    </>
  );
}

let registered = false;

export function registerSessionModalsAndMenus(): void {
  if (registered) return;
  registered = true;

  registerModal('newSession', (modal, ctx) => <NewSessionModal modal={modal} ctx={ctx} />);
  registerModal('delSession', (modal, ctx) => <DelSessionModal modal={modal} ctx={ctx} />);

  registerMenu('sessCtx', renderSessCtxMenu);
  registerMenu('sessView', renderSessViewMenu);
  registerMenu('sessModel', renderSessModelMenu);
  registerMenu('sessDevice', renderSessDeviceMenu);
}
