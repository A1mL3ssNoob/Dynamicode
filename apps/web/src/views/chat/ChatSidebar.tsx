import React, { useEffect, useRef, useState } from 'react';
import type { Channel, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import { Avatar } from '../../components/Primitives';
import { useApp } from '../../store/AppContext';
import { getOpenChannelId } from '../../utils/unread';
import {
  getBotConfig,
  getChannelProject,
  patchChatUiState,
  useChatUiState,
} from './chatHelpers';

export interface ChatSidebarProps {
  activeChannelId: string;
  snapshot: WorkspaceSnapshot;
}

const ChannelRow: React.FC<{
  channel: Channel;
  active: boolean;
  snapshot: WorkspaceSnapshot;
}> = ({ channel, active, snapshot }) => {
  const { route, navigate, openMenu, dispatchAction, showToast } = useApp();
  const ui = useChatUiState();
  const unread = getOpenChannelId(route, snapshot) === channel.id ? 0 : channel.unread;
  const isRenaming = ui.renamingChannelId === channel.id;
  const [renameVal, setRenameVal] = useState(channel.name);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isRenaming) {
      setRenameVal(channel.name);
      window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 0);
    }
  }, [isRenaming, channel.name]);

  const bot = getBotConfig(channel.id, snapshot);
  const displayName =
    channel.kind === 'bot' ? snapshot.bots[channel.id]?.name || channel.name : channel.name;

  const commitRename = async (save: boolean) => {
    patchChatUiState({ renamingChannelId: null });
    const next = renameVal.trim();
    if (save && next && next !== channel.name) {
      const res = await dispatchAction('channel.update', { id: channel.id, name: next });
      if (res.ok && !res.toast) {
        showToast(`已重命名为「${next}」`);
      }
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      className={`item tall sess-item ${active ? 'on' : ''}`}
      style={{ paddingLeft: 10 }}
      onClick={() => {
        if (!isRenaming) navigate(`#/chat/${channel.id}`);
      }}
      onKeyDown={(e) => {
        if (!isRenaming && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          navigate(`#/chat/${channel.id}`);
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu('chMenu', { x: e.clientX, y: e.clientY }, { id: channel.id });
      }}
    >
      <Avatar kind={channel.kind} name={displayName} color={bot.color} />
      <div className="col grow" style={{ gap: 1 }}>
        <div className="row">
          {isRenaming ? (
            <input
              ref={inputRef}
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
            <span
              className="grow ellipsis"
              style={{
                fontWeight: unread ? 600 : 500,
                color: 'var(--text-0)',
              }}
            >
              {displayName}
              {channel.muted ? (
                <span className="faint" style={{ marginLeft: 4, fontSize: 12 }}>
                  (静音)
                </span>
              ) : null}
            </span>
          )}
          <span className="tail num">{channel.time}</span>
        </div>
        <div className="row">
          <span className="grow ellipsis muted">{channel.preview}</span>
          {unread > 0 && <span className="badge-n">{unread}</span>}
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
            openMenu('chMenu', e.currentTarget, { id: channel.id });
          }}
        >
          <Icon name="more" size="sm" />
        </button>
      )}
    </div>
  );
};

export const ChatSidebar: React.FC<ChatSidebarProps> = ({ activeChannelId, snapshot }) => {
  const { openModal, openMenu } = useApp();
  const ui = useChatUiState();

  const liveChannels = snapshot.channels.filter((c) => !c.archived);
  const mainChannel = liveChannels.find((c) => c.kind === 'bot');
  const projectGroups = snapshot.projects.map((p) => ({
    project: p,
    channels: liveChannels.filter((c) => c.project === p.id),
  }));
  const looseChannels = liveChannels.filter(
    (c) => c.kind !== 'bot' && !getChannelProject(c, snapshot),
  );
  const archivedChannels = snapshot.channels.filter((c) => c.archived);

  return (
    <>
      <div className="list-head">
        <div className="list-title">对话</div>
        <button
          type="button"
          className="icon-btn"
          data-tip="搜索 Ctrl K"
          aria-label="搜索"
          onClick={() => openModal('palette')}
        >
          <Icon name="search" />
        </button>
        <button
          type="button"
          className="icon-btn"
          data-tip="新建频道或项目"
          aria-label="新建频道或项目"
          onClick={(e) => openMenu('chAddMenu', e.currentTarget)}
        >
          <Icon name="plus" />
        </button>
      </div>

      <div className="list-body scroll" data-scroll="chat-list">
        {mainChannel && (
          <ChannelRow
            channel={mainChannel}
            active={mainChannel.id === activeChannelId}
            snapshot={snapshot}
          />
        )}

        {projectGroups.map(({ project, channels }) => (
          <React.Fragment key={project.id}>
            <div
              className="list-section ch-sec"
              onContextMenu={(e) => {
                e.preventDefault();
                openMenu('projMenu', { x: e.clientX, y: e.clientY }, { id: project.id });
              }}
            >
              <span className="grow ellipsis">{project.name}</span>
              <button
                type="button"
                className="icon-btn sm"
                data-tip="在这里新建频道"
                aria-label={`在${project.name}新建频道`}
                onClick={() => openModal('newChannel', { id: project.id })}
              >
                <Icon name="plus" size="xs" />
              </button>
              <button
                type="button"
                className="icon-btn sm"
                data-tip="项目"
                aria-label={`${project.name}项目菜单`}
                onClick={(e) => openMenu('projMenu', e.currentTarget, { id: project.id })}
              >
                <Icon name="more" size="xs" />
              </button>
            </div>
            {channels.map((ch) => (
              <ChannelRow
                key={ch.id}
                channel={ch}
                active={ch.id === activeChannelId}
                snapshot={snapshot}
              />
            ))}
          </React.Fragment>
        ))}

        {looseChannels.length > 0 && (
          <>
            <div className="list-section ch-sec">
              <span className="grow ellipsis">不属于项目</span>
              <button
                type="button"
                className="icon-btn sm"
                data-tip="在这里新建频道"
                aria-label="新建独立频道"
                onClick={() => openModal('newChannel', { id: '' })}
              >
                <Icon name="plus" size="xs" />
              </button>
            </div>
            {looseChannels.map((ch) => (
              <ChannelRow
                key={ch.id}
                channel={ch}
                active={ch.id === activeChannelId}
                snapshot={snapshot}
              />
            ))}
          </>
        )}

        {projectGroups.length === 0 &&
          looseChannels.length === 0 &&
          archivedChannels.length === 0 && (
            <div style={{ padding: '20px 10px 8px' }}>
              <div className="muted" style={{ fontSize: 13, lineHeight: 1.55, marginBottom: 10 }}>
                还没有项目或频道。直接和主 Bot 对话，或按项目新建频道隔离上下文。
              </div>
              <div className="row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn grow"
                  style={{ height: 30, fontSize: 13 }}
                  onClick={() => openModal('newProject', { from: 'chat' })}
                >
                  <Icon name="folder" size="xs" />
                  新建项目
                </button>
                <button
                  type="button"
                  className="btn grow"
                  style={{ height: 30, fontSize: 13 }}
                  onClick={() => openModal('newChannel')}
                >
                  <Icon name="hash" size="xs" />
                  新建频道
                </button>
              </div>
            </div>
          )}

        {archivedChannels.length > 0 && (
          <>
            <button
              type="button"
              className="list-section toggle"
              onClick={() => patchChatUiState({ showArchivedChat: !ui.showArchivedChat })}
            >
              已归档 {archivedChannels.length}
              <Icon name={ui.showArchivedChat ? 'up' : 'down'} size="xs" />
            </button>
            {ui.showArchivedChat &&
              archivedChannels.map((ch) => (
                <ChannelRow
                  key={ch.id}
                  channel={ch}
                  active={ch.id === activeChannelId}
                  snapshot={snapshot}
                />
              ))}
          </>
        )}
      </div>
    </>
  );
};
