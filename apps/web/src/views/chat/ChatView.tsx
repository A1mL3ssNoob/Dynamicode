import React, { useEffect, useRef, useState } from 'react';
import type { ChatMessage, MessageAttachment, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import { MarkdownText } from '../../components/MarkdownText';
import {
  Avatar,
  MainHeader,
  Meter,
  PanelToggleBtn,
  StatusBadge,
  ToggleSwitch,
} from '../../components/Primitives';
import { isTurnActive, TurnStatusPill } from '../../components/TurnStatusPill';
import { useApp } from '../../store/AppContext';
import type { ClientTurnState } from '../../types/view-context';
import { useSmartAutoScroll } from '../../utils/useSmartAutoScroll';
import { CiChip, ReviewChip } from './AskCardView';
import { ChatComposer } from './ChatComposer';
import { ThreadStrip } from './ChatRightPanel';
import { LiveThinkingBlock, LiveToolsList } from './LiveStreamBlocks';
import { MessageAttachments } from './MessageAttachments';
import {
  formatScheduleFreq,
  formatScheduleNextRun,
  getAskById,
  getBotConfig,
  getChannelById,
  getChannelProject,
  getMergeGate,
  getThreadById,
  getThreadDot,
  getThreadNow,
  getThreadProject,
  getThreadWho,
  patchChatUiState,
  SCHEDULE_NOTIFY_HINT,
  useChatUiState,
} from './chatHelpers';

/* ----------------------------------------------------- message renderers */

const TaskMessageCard: React.FC<{
  msg: Extract<ChatMessage, { k: 'task' }>;
  snapshot: WorkspaceSnapshot;
}> = ({ msg, snapshot }) => {
  const { navigate, getModelName } = useApp();
  const thread = getThreadById(msg.task, snapshot);
  if (!thread) return null;

  const approval128 = snapshot.approvals['ap-128'];

  return (
    <div className="card task-card">
      <div className="tc-head">
        <div className="tile">
          <Icon name={thread.status === 'done' ? 'okCircle' : 'fileCode'} />
        </div>
        <div className="col grow">
          <span className="card-title ellipsis">
            {thread.id} {thread.title}
          </span>
          <span className="muted ellipsis">
            {getThreadWho(thread, snapshot, getModelName)} ·{' '}
            {getThreadNow(thread.id, snapshot, getModelName)}
          </span>
        </div>
        <StatusBadge status={thread.status} />
      </div>

      <div className="steps">
        {msg.steps.map((step, idx) => {
          let st = step.status;
          if (thread.status === 'done') st = 'done';
          if (thread.id === 'T-139' && approval128?.state === 'rejected' && st === 'wait') {
            st = 'run';
          }
          return (
            <div key={idx} className={`step ${st}`}>
              <span className="si">
                {st === 'done' ? (
                  <Icon name="check" size="sm" />
                ) : st === 'run' ? (
                  <span className="spinner" />
                ) : st === 'wait' ? (
                  <span style={{ color: 'var(--warn)' }}>
                    <Icon name="clock" size="sm" />
                  </span>
                ) : null}
              </span>
              {step.text}
            </div>
          );
        })}
      </div>

      <div className="tc-foot">
        {thread.id === 'T-139' ? (
          <>
            <button
              type="button"
              className="btn"
              onClick={() => navigate('#/proto/p/login')}
            >
              <Icon name="eye" size="sm" />
              查看原型
            </button>
            <button
              type="button"
              className="btn ghost"
              onClick={() => navigate(`#/task/${thread.id}`)}
            >
              查看线程
              <Icon name="right" size="xs" />
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn"
            onClick={() => navigate(`#/task/${thread.id}`)}
          >
            <Icon name="fork" size="sm" />
            查看线程
          </button>
        )}
        <div className="grow" />
        <div style={{ width: 120 }}>
          <Meter
            progress={thread.progress}
            variant={
              thread.status === 'run'
                ? 'accent'
                : thread.status === 'done'
                  ? 'done'
                  : 'default'
            }
          />
        </div>
      </div>
    </div>
  );
};

const ApprovalMessageCard: React.FC<{
  msg: Extract<ChatMessage, { k: 'approval' }>;
  snapshot: WorkspaceSnapshot;
}> = ({ msg, snapshot }) => {
  const { navigate, openModal, dispatchAction, showToast } = useApp();
  const record = snapshot.approvals[msg.approvalId];
  const ask = getAskById(msg.approvalId, snapshot);

  if (record?.state === 'approved') {
    return (
      <div className="resolved">
        <Icon name="okCircle" size="sm" />
        你在 {record.time ?? '刚刚'} 批准了合并，PR #{ask?.ci ?? 128} 已合并到 main
      </div>
    );
  }
  if (record?.state === 'rejected') {
    return (
      <div className="resolved no">
        <Icon name="xCircle" size="sm" />
        你在 {record.time ?? '刚刚'} 拒绝了合并，{msg.task} 回到修改中
      </div>
    );
  }

  const gate = ask ? getMergeGate(ask, snapshot) : { ok: true, label: '批准合并' };
  const prNum = ask?.ci ?? (msg.approvalId === 'ap-128' ? 128 : undefined);
  const rvNum = ask?.review ?? (msg.approvalId === 'ap-128' ? 128 : undefined);

  return (
    <div className="card approval">
      <div className="ap-head">
        <span style={{ color: 'var(--warn)', display: 'grid' }}>
          <Icon name="shield" />
        </span>
        <span className="card-title grow">{msg.title}</span>
        <span className="tag">L2 · 需要你批准</span>
      </div>
      <div className="ap-body">{msg.body}</div>
      <div className="ap-foot" style={{ flexWrap: 'wrap' }}>
        {prNum ? <CiChip pr={prNum} snapshot={snapshot} /> : null}
        {rvNum ? <ReviewChip pr={rvNum} snapshot={snapshot} /> : null}
        {gate.ok ? (
          <button
            type="button"
            className="btn primary"
            onClick={async () => {
              const res = await dispatchAction('approval.approve', { id: msg.approvalId });
              if (res.ok && !res.toast) {
                showToast(`PR #${prNum ?? ''} 已合并到 main`, {
                  label: '查看线程',
                  go: `#/task/${msg.task}`,
                });
              }
            }}
          >
            批准合并
          </button>
        ) : (
          <button
            type="button"
            className="btn primary"
            disabled
            data-tip="CI 和审查都通过后才能合并"
          >
            {gate.label}
          </button>
        )}
        <button
          type="button"
          className="btn"
          onClick={() => navigate('#/proto/p/login')}
        >
          先看改动
        </button>
        <div className="grow" />
        <button
          type="button"
          className="btn ghost danger"
          onClick={() => openModal('reject', { id: msg.approvalId })}
        >
          拒绝
        </button>
      </div>
    </div>
  );
};

const DispatchMessageCard: React.FC<{
  msg: Extract<ChatMessage, { k: 'dispatch' }>;
  snapshot: WorkspaceSnapshot;
}> = ({ msg, snapshot }) => {
  const { navigate, openKeys, toggleOpenKey, getModelName } = useApp();
  const thread = getThreadById(msg.task, snapshot);
  const brief = snapshot.dispatchBriefs[msg.task];
  const openKey = `dp-${msg.task}`;
  const isOpen = !!openKeys[openKey];

  const dot = getThreadDot(msg.task, snapshot);
  const nowText = getThreadNow(msg.task, snapshot, getModelName);
  const project = getThreadProject(thread, snapshot);

  const workerDesc =
    thread && thread.sessions.length > 0
      ? [thread.model ? getModelName(thread.model) : '', thread.device]
          .filter(Boolean)
          .join(' · ')
      : '主 Bot 直接处理';
  const metaLine = [project?.name, workerDesc, brief?.reason].filter(Boolean).join(' · ');

  return (
    <div className="dispatch">
      <div className="dp-head">
        <span className="dp-ic">
          <Icon name="fork" size="sm" />
        </span>
        <div className="col grow" style={{ gap: 1 }}>
          <span className="dp-title ellipsis">
            新线程 {msg.task} {thread?.title ?? ''}
          </span>
          <span className="muted ellipsis">{metaLine}</span>
        </div>
        <button
          type="button"
          className="btn"
          onClick={() => navigate(`#/task/${msg.task}`)}
        >
          打开
        </button>
      </div>

      <div className="dp-quote">{msg.quote}</div>

      {isOpen && brief?.summary && brief.summary.length > 0 && (
        <ul className="dp-brief">
          {brief.summary.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}

      <div className="dp-foot">
        <button
          type="button"
          className="text-btn"
          onClick={() => toggleOpenKey(openKey, false)}
        >
          <Icon name={isOpen ? 'up' : 'down'} size="xs" />
          交接摘要
        </button>
        <div className="grow" />
        <span className={`th-dot ${dot}`} />
        <span className={`th-now ellipsis ${dot}`}>{nowText}</span>
      </div>
    </div>
  );
};

const ScheduleMessageCard: React.FC<{
  msg: Extract<ChatMessage, { k: 'schedule' }>;
  snapshot: WorkspaceSnapshot;
}> = ({ msg, snapshot }) => {
  const { navigate, dispatchAction } = useApp();
  const sc = snapshot.schedules.find((s) => s.id === msg.scheduleId);
  if (!sc) return null;

  return (
    <div className="card sc-card">
      <div className="row" style={{ gap: 10 }}>
        <div className="tile" style={{ width: 34, height: 34 }}>
          <Icon name="clock" size="sm" />
        </div>
        <div className="col grow" style={{ gap: 2, minWidth: 0 }}>
          <span className="card-title ellipsis">定时任务 · {sc.name}</span>
          <span className="muted ellipsis">
            {formatScheduleFreq(sc)} · 下次 {formatScheduleNextRun(sc)} ·{' '}
            {SCHEDULE_NOTIFY_HINT[sc.notify] ?? sc.notify}
          </span>
        </div>
        <button
          type="button"
          className="btn"
          onClick={() => navigate(`#/tasks/schedule/${sc.id}`)}
        >
          设置
        </button>
        <ToggleSwitch
          checked={sc.on}
          ariaLabel="启用定时任务"
          onChange={(next) => {
            void dispatchAction('schedule.update', { id: sc.id, on: next });
          }}
        />
      </div>
    </div>
  );
};

/* ------------------------------------------------------------- ChatView */

export interface ChatViewProps {
  channelId: string;
  snapshot: WorkspaceSnapshot;
}

export const ChatView: React.FC<ChatViewProps> = ({ channelId, snapshot }) => {
  const {
    navigate,
    goBack,
    canBack,
    openMenu,
    rightPanel,
    toggleRightPanel,
    dispatchAction,
    streamingChunks,
    turnStates,
    wsState,
    startOptimisticTurn,
    failOptimisticTurn,
    clearTurnState,
    getModelName,
    mobileListOpen,
    setMobileListOpen,
  } = useApp();
  const ui = useChatUiState();
  const scrollRef = useRef<HTMLDivElement>(null);
  const markedReadRef = useRef<string | null>(null);
  const [dispatchedSessionByChannel, setDispatchedSessionByChannel] = useState<
    Record<string, string>
  >({});

  const channel = getChannelById(channelId, snapshot) ?? snapshot.channels[0];
  const activeId = channel?.id ?? 'main';
  const bot = getBotConfig(activeId, snapshot);
  const botDisplayName = snapshot.bots[activeId]?.name || channel?.name || '主 Bot';
  const headerDisplayName =
    channel?.kind === 'bot' ? botDisplayName : (channel?.name ?? '对话');
  const project = getChannelProject(channel, snapshot);
  const messages = snapshot.chatMessages[activeId] ?? [];

  const turnKey = `channel:${activeId}`;
  const rawChannelTurn = turnStates[turnKey];
  const linkedSessionId =
    (rawChannelTurn && rawChannelTurn.sessionId && !rawChannelTurn.sessionId.startsWith('channel:')
      ? rawChannelTurn.sessionId
      : undefined) ?? dispatchedSessionByChannel[activeId];
  const channelTurnState: ClientTurnState | undefined = rawChannelTurn
    ? {
        ...rawChannelTurn,
        model: rawChannelTurn.model ? getModelName(rawChannelTurn.model) : undefined,
      }
    : undefined;
  const wsDisconnected = wsState === 'reconnecting' || wsState === 'closed';
  const turnPhaseKey = channelTurnState
    ? `${channelTurnState.phase}:${channelTurnState.updatedAt}`
    : '';
  const chatLiveStream =
    (linkedSessionId ? streamingChunks[linkedSessionId] : undefined) ??
    (activeId === 'main' ? streamingChunks['main'] : undefined);
  const chatLiveTools = chatLiveStream?.tools ?? [];
  const hasChatLiveStream = Boolean(
    chatLiveStream &&
      (chatLiveStream.thinking.trim().length > 0 ||
        chatLiveTools.length > 0 ||
        chatLiveStream.text.trim().length > 0),
  );
  const chatLiveStreamLen =
    (chatLiveStream?.text?.length ?? 0) +
    (chatLiveStream?.thinking?.length ?? 0) +
    chatLiveTools.length * 16 +
    chatLiveTools.reduce((acc, t) => acc + (t.out?.length ?? 0) + (t.running ? 1 : 0), 0);

  // Mark channel as read when opened
  useEffect(() => {
    if (channel && channel.unread > 0 && markedReadRef.current !== channel.id) {
      markedReadRef.current = channel.id;
      void dispatchAction('channel.update', { id: channel.id, unread: 0 });
    }
  }, [channel, dispatchAction]);

  const scrollTriggerKey = `${messages.length}:${ui.typingChannelId ?? ''}:${turnPhaseKey}:${chatLiveStreamLen}`;
  const { showScrollToBottom, scrollToBottom, pinToBottom } = useSmartAutoScroll(
    scrollRef,
    scrollTriggerKey,
    activeId,
  );

  const handleSend = async (text: string, attachments?: MessageAttachment[]) => {
    pinToBottom();
    const optimisticLabel =
      text ||
      (attachments && attachments.length > 0
        ? attachments.some((a) => a.kind === 'image')
          ? '[图片]'
          : `[附件] ${attachments[0].name}`
        : '');
    startOptimisticTurn(turnKey, {
      sessionId: turnKey,
      channelId: activeId,
      prompt: optimisticLabel,
      model: snapshot.settings.mainModel || undefined,
      effort: snapshot.settings.mainEffort,
    });
    patchChatUiState({ typingChannelId: activeId });
    try {
      const res = await dispatchAction<{ sessionId?: string; threadId?: string }>('chat.send', {
        channelId: activeId,
        text,
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
      });
      if (!res.ok) {
        failOptimisticTurn(turnKey, res.error || '发送失败，请检查引擎连接');
      } else if (res.data?.sessionId) {
        const sid = res.data.sessionId;
        setDispatchedSessionByChannel((prev) => ({ ...prev, [activeId]: sid }));
      } else {
        // Synchronous direct answer / schedule creation already committed to snapshot
        clearTurnState(turnKey);
      }
    } finally {
      patchChatUiState({ typingChannelId: null });
    }
  };

  // Immediate 0ms optimistic user bubble if newly sent prompt hasn't landed in chatMessages yet
  const lastChatMsg = messages[messages.length - 1];
  const showOptimisticUser = Boolean(
    channelTurnState?.optimisticPrompt &&
      isTurnActive(channelTurnState.phase) &&
      !(
        lastChatMsg &&
        lastChatMsg.k === 'user' &&
        lastChatMsg.text.trim() === channelTurnState.optimisticPrompt.trim()
      ),
  );

  if (!channel) {
    return (
      <>
        <MainHeader left={<span className="head-title">对话</span>} />
        <div className="main-body scroll">
          <div className="empty">还没有任何频道</div>
        </div>
      </>
    );
  }

  return (
    <>
      <MainHeader
        showBack={canBack}
        onBack={() => goBack()}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={
          <>
            <button
              type="button"
              className="head-title-btn"
              onClick={(e) => openMenu('chatTitle', e.currentTarget, { id: channel.id })}
            >
              <Avatar kind={channel.kind} name={headerDisplayName} color={bot.color} small />
              <span className="head-title">{headerDisplayName}</span>
              <Icon name="down" size="xs" />
            </button>
            {project && (
              <button
                type="button"
                className="tag outline"
                style={{ cursor: 'pointer' }}
                data-tip="点击修改所属项目"
                onClick={(e) => openMenu('chProj', e.currentTarget, { id: channel.id })}
              >
                <Icon name="folder" size="xs" />
                {project.name}
              </button>
            )}
          </>
        }
        right={
          <>
            <button
              type="button"
              className="icon-btn"
              data-tip="Bot 设置"
              aria-label="Bot 设置"
              onClick={() => navigate(`#/bot/${channel.id}`)}
            >
              <Icon name="settings" />
            </button>
            <PanelToggleBtn
              open={!!rightPanel.chat}
              onToggle={() => toggleRightPanel('chat')}
            />
          </>
        }
      />

      <div
        style={{
          position: 'relative',
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <div
          ref={scrollRef}
          className="main-body scroll thread"
          data-scroll={`th-${activeId}`}
        >
          <div className="thread-inner">
          {messages.map((msg) => {
            switch (msg.k) {
              case 'day':
                return (
                  <div key={msg.id} className="day">
                    {msg.text}
                  </div>
                );
              case 'user':
                return (
                  <div key={msg.id} className="msg-user">
                    <MessageAttachments attachments={msg.attachments} />
                    {msg.text}
                  </div>
                );
              case 'bot':
                return (
                  <div key={msg.id} className="msg-bot">
                    <div className="msg-meta">
                      <Avatar
                        kind={channel.kind === 'bot' ? 'bot' : 'ch'}
                        name={botDisplayName}
                        color={bot.color}
                        small
                      />
                      <b>{botDisplayName}</b>
                      <span className="faint num">{msg.time}</span>
                    </div>
                    <div className="msg-text">
                      <MarkdownText text={msg.text} />
                    </div>
                  </div>
                );
              case 'task':
                return <TaskMessageCard key={msg.id} msg={msg} snapshot={snapshot} />;
              case 'approval':
                return <ApprovalMessageCard key={msg.id} msg={msg} snapshot={snapshot} />;
              case 'dispatch':
                return <DispatchMessageCard key={msg.id} msg={msg} snapshot={snapshot} />;
              case 'schedule':
                return <ScheduleMessageCard key={msg.id} msg={msg} snapshot={snapshot} />;
              case 'fork':
                return (
                  <button
                    key={msg.id}
                    type="button"
                    className="fork"
                    onClick={() => navigate(`#/task/${msg.task}`)}
                  >
                    <Icon name="fork" size="sm" />
                    {msg.text}
                    <Icon name="right" size="xs" />
                  </button>
                );
              default:
                return null;
            }
          })}

          {showOptimisticUser && channelTurnState?.optimisticPrompt && (
            <div className="msg-user" style={{ opacity: 0.78 }}>
              {channelTurnState.optimisticPrompt}
            </div>
          )}

          {hasChatLiveStream && chatLiveStream && (
            <div className="msg-bot">
              <div className="msg-meta">
                <Avatar
                  kind={channel.kind === 'bot' ? 'bot' : 'ch'}
                  name={botDisplayName}
                  color={bot.color}
                  small
                />
                <b>{botDisplayName}</b>
              </div>
              {chatLiveStream.thinking && (
                <LiveThinkingBlock
                  text={chatLiveStream.thinking}
                  hasTextStarted={Boolean(chatLiveStream.text.trim())}
                />
              )}
              {chatLiveTools.length > 0 && <LiveToolsList tools={chatLiveTools} />}
              {chatLiveStream.text && (
                <div className="msg-text">
                  <MarkdownText text={chatLiveStream.text} streaming />
                </div>
              )}
            </div>
          )}

          {channelTurnState && (
            <div className="col" style={{ gap: 6 }}>
              <TurnStatusPill
                turn={channelTurnState}
                wsDisconnected={wsDisconnected}
                hasActiveToolStep={Boolean(chatLiveTools.some((t) => t.running))}
                hasStreamingText={Boolean(chatLiveStream?.text?.trim())}
                onRetry={(retryText) => void handleSend(retryText)}
                onDismiss={() => clearTurnState(turnKey)}
              />
              {linkedSessionId && isTurnActive(channelTurnState.phase) && (
                <div className="row" style={{ paddingLeft: 4 }}>
                  <button
                    type="button"
                    className="text-btn"
                    style={{ fontSize: 13 }}
                    onClick={() => navigate(`#/sessions/${linkedSessionId}`)}
                  >
                    <Icon name="sessions" size="xs" />
                    查看实时会话 {linkedSessionId}
                    <Icon name="arrowRight" size="xs" />
                  </button>
                </div>
              )}
            </div>
          )}

          {ui.typingChannelId === activeId && !channelTurnState && (
            <div className="msg-bot">
              <div className="msg-meta">
                <Avatar
                  kind={channel.kind === 'bot' ? 'bot' : 'ch'}
                  name={botDisplayName}
                  color={bot.color}
                  small
                />
                <b>{botDisplayName}</b>
              </div>
              <div className="typing">
                <i />
                <i />
                <i />
              </div>
            </div>
          )}
          </div>
        </div>

        {showScrollToBottom && (
          <button
            type="button"
            className="scroll-bottom-btn"
            onClick={() => scrollToBottom('smooth')}
          >
            回到底部
            <Icon name="down" size="xs" />
          </button>
        )}
      </div>

      {!rightPanel.chat && <ThreadStrip snapshot={snapshot} />}

      {/* Per docs/00 §3.1: NO model selector in the chat composer! */}
      <ChatComposer
        draftKey={`chat-${activeId}`}
        placeholder={
          channel.kind === 'bot'
            ? `给 ${botDisplayName} 发消息`
            : `在「${channel.name}」里发消息`
        }
        isRunning={Boolean(channelTurnState && isTurnActive(channelTurnState.phase))}
        onStop={
          linkedSessionId
            ? () => void dispatchAction('session.stop', { id: linkedSessionId })
            : () => clearTurnState(turnKey)
        }
        onSend={handleSend}
        renderBarLeft={({ openImagePicker, openFilePicker }) => (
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
        )}
      />
    </>
  );
};
