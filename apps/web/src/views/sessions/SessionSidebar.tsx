import React, { useEffect, useRef, useState } from 'react';
import type { Session, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import { StatusBadge } from '../../components/Primitives';
import { useApp } from '../../store/AppContext';
import { getWaitLabel } from '../chat/chatHelpers';
import {
  groupSessions,
  isSessionUnread,
  patchSessionUiState,
  useSessionUiState,
} from './sessionHelpers';

const SessionRow: React.FC<{
  session: Session;
  active: boolean;
  snapshot: WorkspaceSnapshot;
}> = ({ session, active, snapshot }) => {
  const { navigate, openMenu, dispatchAction, showToast, getModelName } = useApp();
  const ui = useSessionUiState();
  const isRenaming = ui.renamingSessionId === session.id;
  const [renameVal, setRenameVal] = useState(session.title);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isRenaming) {
      setRenameVal(session.title);
      window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 0);
    }
  }, [isRenaming, session.title]);

  const unread = isSessionUnread(session, ui);
  const isPaused = session.status === 'pause';
  const wait = session.status !== 'done' ? getWaitLabel(session.id, snapshot) : '';
  const statusKind = isPaused ? 'pause' : wait ? 'wait' : session.status;
  const statusLabel = isPaused ? '已暂停' : wait || session.state;

  const commitRename = async (save: boolean) => {
    patchSessionUiState({ renamingSessionId: null });
    const trimmed = renameVal.trim();
    if (save && trimmed && trimmed !== session.title) {
      const res = await dispatchAction('session.update', { id: session.id, title: trimmed });
      if (res.ok && !res.toast) {
        showToast('已重命名');
      }
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      className={`item tall sess-item ${active ? 'on' : ''}`}
      onClick={() => {
        if (!isRenaming) navigate(`#/sessions/${session.id}`);
      }}
      onKeyDown={(e) => {
        if (!isRenaming && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          navigate(`#/sessions/${session.id}`);
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu('sessCtx', { x: e.clientX, y: e.clientY }, { id: session.id });
      }}
    >
      <span className={`unread-dot ${unread ? 'on' : ''}`} />
      <div className="col grow" style={{ gap: 2 }}>
        <div className="row">
          {isRenaming ? (
            <input
              ref={inputRef}
              id="rename-input"
              className="rename-input"
              spellCheck={false}
              value={renameVal}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setRenameVal(e.target.value)}
              onBlur={() => void commitRename(true)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void commitRename(true);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  void commitRename(false);
                }
              }}
            />
          ) : (
            <span className={`grow ellipsis sess-title ${unread ? 'b' : ''}`}>
              {session.title}
            </span>
          )}
          <span className="tail num">{session.time}</span>
        </div>
        <div className="row">
          <StatusBadge status={statusKind} label={statusLabel} />
          <span className="grow" />
          <span className="muted ellipsis sess-model">
            {session.model ? getModelName(session.model) : '未配置模型'}
          </span>
        </div>
      </div>

      {!isRenaming && (
        <button
          type="button"
          className="item-more"
          data-tip="更多"
          aria-label="更多操作"
          onClick={(e) => {
            e.stopPropagation();
            openMenu('sessCtx', e.currentTarget, { id: session.id });
          }}
        >
          <Icon name="more" size="sm" />
        </button>
      )}
    </div>
  );
};

export interface SessionSidebarProps {
  activeSessionId: string | null;
  snapshot: WorkspaceSnapshot;
}

/**
 * Left session list sorted strictly by importance:
 * Pinned → Unread → Read → Archived (collapsed by default).
 */
export const SessionSidebar: React.FC<SessionSidebarProps> = ({
  activeSessionId,
  snapshot,
}) => {
  const { navigate } = useApp();
  const ui = useSessionUiState();
  const groups = groupSessions(snapshot, ui);

  const renderSection = (label: string, items: Session[], showCount = false) => {
    if (items.length === 0) return null;
    return (
      <>
        <div className="list-section">
          {label}
          {showCount && <span className="count">{items.length}</span>}
        </div>
        {items.map((s) => (
          <SessionRow
            key={s.id}
            session={s}
            active={s.id === activeSessionId}
            snapshot={snapshot}
          />
        ))}
      </>
    );
  };

  return (
    <>
      <div className="list-head">
        <div className="list-title">会话</div>
        <button
          type="button"
          className="icon-btn"
          data-tip="新建会话"
          aria-label="新建会话"
          onClick={() => navigate('#/sessions/new')}
        >
          <Icon name="plus" />
        </button>
      </div>

      <div className="list-body scroll" data-scroll="sess-list">
        {renderSection('置顶', groups.pinned)}
        {renderSection('未读', groups.unread, true)}
        {renderSection('已读', groups.read)}

        {groups.archived.length > 0 && (
          <>
            <button
              type="button"
              className="list-section toggle"
              onClick={() =>
                patchSessionUiState({ showArchivedSessions: !ui.showArchivedSessions })
              }
            >
              已归档 {groups.archived.length}
              <Icon name={ui.showArchivedSessions ? 'up' : 'down'} size="xs" />
            </button>
            {ui.showArchivedSessions &&
              groups.archived.map((s) => (
                <SessionRow
                  key={s.id}
                  session={s}
                  active={s.id === activeSessionId}
                  snapshot={snapshot}
                />
              ))}
          </>
        )}
      </div>
    </>
  );
};
