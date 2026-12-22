import React from 'react';
import type { Thread, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import { RightPanelHeader } from '../../components/Primitives';
import { useApp } from '../../store/AppContext';
import { AskCardView } from './AskCardView';
import {
  getPendingAsks,
  getThreadDot,
  getThreadNow,
  getThreadWho,
  getWaitLabel,
  isThreadLive,
  patchChatUiState,
  useChatUiState,
} from './chatHelpers';

const ThreadRow: React.FC<{ thread: Thread; snapshot: WorkspaceSnapshot }> = ({
  thread,
  snapshot,
}) => {
  const { navigate, getModelName, openMenu, streamingChunks } = useApp();
  const dot = getThreadDot(thread.id, snapshot);
  const nowText = getThreadNow(thread.id, snapshot, getModelName, streamingChunks);
  const who = getThreadWho(thread, snapshot, getModelName);

  return (
    <div
      role="button"
      tabIndex={0}
      className="th-row"
      onClick={() => navigate(`#/task/${thread.id}`)}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          navigate(`#/task/${thread.id}`);
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu('threadMenu', { x: e.clientX, y: e.clientY }, { id: thread.id });
      }}
    >
      <span className={`th-dot ${dot}`} />
      <span className="col grow" style={{ gap: 1 }}>
        <span className="row">
          <span className="th-title ellipsis grow">
            {thread.id} {thread.title}
          </span>
          <span className="th-model">{who}</span>
        </span>
        <span className={`th-now ellipsis ${dot}`}>{nowText}</span>
      </span>
      <button
        type="button"
        className="item-more"
        data-tip="更多"
        aria-label="更多操作"
        onClick={(e) => {
          e.stopPropagation();
          openMenu('threadMenu', e.currentTarget, { id: thread.id });
        }}
      >
        <Icon name="more" size="sm" />
      </button>
    </div>
  );
};

export interface ChatRightPanelProps {
  snapshot: WorkspaceSnapshot;
}

/**
 * Right panel for chat view:
 * 1. Top "需要你" accordion (fixed card structure, only 1 expanded at a time)
 * 2. Bottom "线程" list with filter (进行中/全部), waiting-for-you sorted first, plain-language status.
 */
export const ChatRightPanel: React.FC<ChatRightPanelProps> = ({ snapshot }) => {
  const { toggleRightPanel, openKeys, toggleOpenKey } = useApp();
  const ui = useChatUiState();

  const pendingAsks = getPendingAsks(snapshot);
  const openAskId = pendingAsks.some((a) => a.id === ui.askOpenId)
    ? ui.askOpenId
    : pendingAsks[0]?.id ?? null;

  const liveThreads = snapshot.threads
    .filter((t) => t.status !== 'done' && !t.archived)
    .sort((a, b) => {
      const aw = getWaitLabel(a.id, snapshot) ? 1 : 0;
      const bw = getWaitLabel(b.id, snapshot) ? 1 : 0;
      return bw - aw;
    });

  const runningCount = liveThreads.filter(isThreadLive).length;
  const failedCount = liveThreads.filter((t) => t.status === 'fail').length;
  const countText = [
    runningCount > 0 ? `${runningCount} 个在跑` : '',
    failedCount > 0 ? `${failedCount} 个没跑完` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const archivedThreads = snapshot.threads.filter((t) => t.archived);

  const doneThreads = snapshot.threads.filter((t) => t.status === 'done' && !t.archived);
  const showDoneInline = ui.threadFilter === 'all' || !!openKeys['th-done'];

  return (
    <>
      <RightPanelHeader title="进展" onClose={() => toggleRightPanel('chat')} />
      <div className="right-body scroll">
        <div className="needs-head">
          <span>需要你</span>
          {pendingAsks.length > 0 && <span className="need-n">{pendingAsks.length}</span>}
        </div>

        <div className="col" style={{ gap: 8 }}>
          {pendingAsks.length > 0 ? (
            pendingAsks.map((ask) => (
              <AskCardView
                key={ask.id}
                ask={ask}
                snapshot={snapshot}
                where="panel"
                collapsed={ask.id !== openAskId}
                onExpand={() => patchChatUiState({ askOpenId: ask.id })}
              />
            ))
          ) : (
            <div className="needs-empty">
              <Icon name="okCircle" size="sm" />
              现在没有要你处理的事
            </div>
          )}
        </div>

        <div className="needs-head" style={{ marginTop: 22 }}>
          <span>线程</span>
          <span className="muted" style={{ fontWeight: 400 }}>
            {countText}
          </span>
          <div className="grow" />
          <div className="seg">
            <button
              type="button"
              className={ui.threadFilter === 'run' ? 'on' : ''}
              style={{ height: 24, padding: '0 8px', fontSize: 12.5 }}
              onClick={() => patchChatUiState({ threadFilter: 'run' })}
            >
              进行中
            </button>
            <button
              type="button"
              className={ui.threadFilter === 'all' ? 'on' : ''}
              style={{ height: 24, padding: '0 8px', fontSize: 12.5 }}
              onClick={() => patchChatUiState({ threadFilter: 'all' })}
            >
              全部
            </button>
          </div>
        </div>

        <div className="threads">
          {liveThreads.length > 0 ? (
            liveThreads.map((t) => <ThreadRow key={t.id} thread={t} snapshot={snapshot} />)
          ) : (
            <div className="needs-empty">没有在跑的线程</div>
          )}

          {doneThreads.length > 0 && ui.threadFilter === 'run' && (
            <button
              type="button"
              className="th-more"
              onClick={() => toggleOpenKey('th-done', false)}
            >
              已完成 {doneThreads.length}
              <Icon name={openKeys['th-done'] ? 'up' : 'down'} size="xs" />
            </button>
          )}

          {doneThreads.length > 0 &&
            showDoneInline &&
            doneThreads.map((t) => <ThreadRow key={t.id} thread={t} snapshot={snapshot} />)}

          {archivedThreads.length > 0 && ui.threadFilter === 'all' && (
            <>
              <button
                type="button"
                className="th-more"
                onClick={() => patchChatUiState({ showArchivedThreads: !ui.showArchivedThreads })}
              >
                已归档 {archivedThreads.length}
                <Icon name={ui.showArchivedThreads ? 'up' : 'down'} size="xs" />
              </button>
              {ui.showArchivedThreads &&
                archivedThreads.map((t) => (
                  <ThreadRow key={t.id} thread={t} snapshot={snapshot} />
                ))}
            </>
          )}
        </div>
      </div>
    </>
  );
};

/**
 * Compact thread strip rendered directly above the chat composer when the right panel is collapsed.
 */
export const ThreadStrip: React.FC<{ snapshot: WorkspaceSnapshot }> = ({ snapshot }) => {
  const { navigate, toggleRightPanel, getModelName, streamingChunks } = useApp();
  const asksCount = getPendingAsks(snapshot).length;
  const live = snapshot.threads
    .filter((t) => isThreadLive(t) && !t.archived)
    .sort((a, b) => (getWaitLabel(b.id, snapshot) ? 1 : 0) - (getWaitLabel(a.id, snapshot) ? 1 : 0));

  if (asksCount === 0 && live.length === 0) return null;

  return (
    <div className="th-strip">
      {asksCount > 0 && (
        <button
          type="button"
          className="th-chip need"
          onClick={() => toggleRightPanel('chat')}
        >
          <Icon name="target" size="xs" />
          需要你 {asksCount}
        </button>
      )}
      {live.slice(0, 4).map((t) => {
        const nowText = getThreadNow(t.id, snapshot, getModelName, streamingChunks);
        const dot = getThreadDot(t.id, snapshot);
        return (
          <button
            key={t.id}
            type="button"
            className="th-chip"
            data-tip={nowText}
            onClick={() => navigate(`#/task/${t.id}`)}
          >
            <span className={`th-dot ${dot}`} />
            {t.id}
            <span className="muted ellipsis">{nowText}</span>
          </button>
        );
      })}
      {live.length > 4 && (
        <button
          type="button"
          className="th-chip"
          onClick={() => toggleRightPanel('chat')}
        >
          +{live.length - 4}
        </button>
      )}
    </div>
  );
};
