import React, { useEffect, useRef } from 'react';
import type {
  MessageAttachment,
  ReasoningEffort,
  SessionViewMode,
  WorkspaceSnapshot,
} from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import {
  EffortPicker,
  MainHeader,
  SelectButton,
  StatusBadge,
} from '../../components/Primitives';
import { isTurnActive } from '../../components/TurnStatusPill';
import { useApp } from '../../store/AppContext';
import type { ClientTurnState } from '../../types/view-context';
import { useSmartAutoScroll } from '../../utils/useSmartAutoScroll';
import { ChatComposer } from '../chat/ChatComposer';
import {
  getSessionById,
  getThreadById,
  getWaitLabel,
  patchChatUiState,
  useChatUiState,
} from '../chat/chatHelpers';
import { JumpScrubber } from './JumpScrubber';
import {
  clampEffort,
  getDefaultSessionId,
  getSessionUiState,
  patchSessionUiState,
  SESS_VIEW_MODES,
  useSessionUiState,
} from './sessionHelpers';
import { TranscriptView } from './TranscriptView';

const fallbackSessionStartMs = new Map<string, number>();

function getFallbackStartMs(sessionId: string): number {
  let ts = fallbackSessionStartMs.get(sessionId);
  if (!ts) {
    ts = Date.now();
    fallbackSessionStartMs.set(sessionId, ts);
  }
  return ts;
}

export interface SessionDetailViewProps {
  sessionId: string | undefined;
  snapshot: WorkspaceSnapshot;
}

export const SessionDetailView: React.FC<SessionDetailViewProps> = ({
  sessionId,
  snapshot,
}) => {
  const {
    navigate,
    goBack,
    canBack,
    openMenu,
    openModal,
    dispatchAction,
    showToast,
    sessionViewOverrides,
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
  const ui = useSessionUiState();
  const chatUi = useChatUiState();
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastOpenedIdRef = useRef<string | null>(null);

  const resolvedId =
    sessionId && getSessionById(sessionId, snapshot)
      ? sessionId
      : getDefaultSessionId(snapshot, ui.justReadId);
  const session = getSessionById(resolvedId, snapshot);

  // Opening an unread session marks it read, but keeps it in the "未读" group until navigating away!
  useEffect(() => {
    if (!session) return;
    if (lastOpenedIdRef.current !== session.id) {
      lastOpenedIdRef.current = session.id;
      const curJustRead = getSessionUiState().justReadId;
      if (curJustRead && curJustRead !== session.id) {
        patchSessionUiState({ justReadId: null });
      }
      if (session.unread) {
        patchSessionUiState({ justReadId: session.id });
        void dispatchAction('session.update', { id: session.id, unread: false });
      }
    }
  }, [session, dispatchAction]);

  // Clear justReadId & locatedId when navigating away from sessions view
  useEffect(() => {
    return () => {
      patchSessionUiState({ justReadId: null });
      patchChatUiState({ locatedId: null });
    };
  }, []);

  const transcript = session ? (snapshot.transcripts[session.id] ?? []) : [];

  // Jump & flash target ask card if navigated from ThreadDetailView ("会话原文")
  useEffect(() => {
    if (!chatUi.jumpToId || !session) return;
    const targetId = chatUi.jumpToId;
    const el = document.getElementById(`anchor-${targetId}`);
    const sc = scrollRef.current;
    patchChatUiState({ locatedId: targetId, jumpToId: null });
    if (el && sc) {
      const top =
        sc.scrollTop +
        el.getBoundingClientRect().top -
        sc.getBoundingClientRect().top -
        sc.clientHeight * 0.3;
      sc.scrollTop = Math.max(0, top);
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
    }
  }, [chatUi.jumpToId, session]);

  const liveStream = session ? streamingChunks?.[session.id] : undefined;
  const liveStreamLen =
    (liveStream?.text?.length ?? 0) +
    (liveStream?.thinking?.length ?? 0) +
    (liveStream?.tools?.length ?? 0) * 16 +
    (liveStream?.tools?.reduce((acc, t) => acc + (t.out?.length ?? 0) + (t.running ? 1 : 0), 0) ?? 0);

  const trackedTurn = session ? turnStates[session.id] : undefined;
  const turnPhaseKey = trackedTurn ? `${trackedTurn.phase}:${trackedTurn.updatedAt}` : '';
  const scrollTriggerKey = `${transcript.length}:${ui.typingSessionId ?? ''}:${liveStreamLen}:${turnPhaseKey}`;

  const { showScrollToBottom, scrollToBottom, pinToBottom } = useSmartAutoScroll(
    scrollRef,
    chatUi.jumpToId ? '' : scrollTriggerKey,
    session?.id ?? '',
  );

  if (!session) {
    return (
      <>
        <MainHeader
          bordered
          showBack={canBack}
          onBack={() => goBack('#/chat')}
          showMobileListToggle
          onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
          left={<span className="head-title">会话</span>}
        />
        <div className="main-body scroll">
          <div className="empty">
            <div className="serif">还没有会话</div>
            <p>点左上角 + 直接开启一个新会话</p>
            <button
              type="button"
              className="btn primary"
              onClick={() => navigate('#/sessions/new')}
            >
              <Icon name="plus" size="sm" />
              新建会话
            </button>
          </div>
        </div>
      </>
    );
  }

  const isPaused = session.status === 'pause';
  const wait = session.status !== 'done' ? getWaitLabel(session.id, snapshot) : '';
  const statusKind = isPaused ? 'pause' : wait ? 'wait' : session.status;
  const statusLabel = isPaused
    ? '已暂停'
    : wait ||
      (session.status === 'run'
        ? '运行中'
        : session.status === 'wait'
          ? '等你处理'
          : '已结束');

  const parentThread = session.thread ? getThreadById(session.thread, snapshot) : undefined;
  const currentModel = snapshot.models.find((m) => m.id === session.model);
  const currentEffort = clampEffort(
    session.effort ?? snapshot.settings.mainEffort ?? 'medium',
    currentModel?.supportedEfforts,
  );
  const viewMode: SessionViewMode =
    sessionViewOverrides[session.id] ??
    session.viewMode ??
    snapshot.settings.sessView ??
    'auto';
  const viewModeLabel =
    SESS_VIEW_MODES.find(([k]) => k === viewMode)?.[1] ?? SESS_VIEW_MODES[0][1];

  const handleEffortChange = async (effort: ReasoningEffort) => {
    if (effort === currentEffort) return;
    await dispatchAction('session.switchModel', {
      id: session.id,
      sessionId: session.id,
      model: session.model,
      modelId: session.model,
      effort,
    });
  };

  const handlePauseToggle = async () => {
    const action = isPaused ? 'session.resume' : 'session.pause';
    const res = await dispatchAction(action, { id: session.id });
    if (res.ok && !res.toast) {
      showToast(isPaused ? '会话继续运行' : '会话已暂停');
    }
  };

  const handleUnarchive = async () => {
    const res = await dispatchAction('session.update', { id: session.id, archived: false });
    if (res.ok && !res.toast) {
      showToast('已移出归档');
    }
  };

  const wsDisconnected = wsState === 'reconnecting' || wsState === 'closed';
  const isRunningActiveSession =
    session.status === 'run' &&
    session.id !== 'main' &&
    session.state !== '待命中' &&
    session.state !== '调度中';

  const effectiveTurnState: ClientTurnState | undefined = trackedTurn
    ? {
        ...trackedTurn,
        model: trackedTurn.model ? getModelName(trackedTurn.model) : undefined,
      }
    : isRunningActiveSession
      ? {
          sessionId: session.id,
          phase: 'waiting_model',
          detail: session.state || '会话执行中，等待模型响应…',
          model: session.model ? getModelName(session.model) : undefined,
          effort: currentEffort,
          startedAt: getFallbackStartMs(session.id),
          updatedAt: getFallbackStartMs(session.id),
        }
      : undefined;

  const handleSend = async (text: string, attachments?: MessageAttachment[]) => {
    pinToBottom();
    const optimisticLabel =
      text ||
      (attachments && attachments.length > 0
        ? attachments.some((a) => a.kind === 'image')
          ? '[图片]'
          : `[附件] ${attachments[0].name}`
        : '');
    startOptimisticTurn(session.id, {
      sessionId: session.id,
      prompt: optimisticLabel,
      model: session.model,
      effort: currentEffort,
    });
    patchSessionUiState({ typingSessionId: session.id });
    try {
      const res = await dispatchAction('session.send', {
        id: session.id,
        text,
        effort: currentEffort,
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
      });
      if (!res.ok) {
        failOptimisticTurn(session.id, res.error || '发送失败，请检查引擎连接');
      }
    } finally {
      patchSessionUiState({ typingSessionId: null });
    }
  };

  const handleStopTurn = () => {
    void dispatchAction('session.stop', { id: session.id });
  };

  return (
    <>
      <MainHeader
        bordered
        showBack={canBack}
        onBack={() => goBack('#/chat')}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={
          <>
            <span className="head-title ellipsis" style={{ maxWidth: 340 }}>
              {session.title}
            </span>
            <StatusBadge status={statusKind} label={statusLabel} />
            {session.archived && <span className="tag">已归档</span>}
            {session.thread && (
              <button
                type="button"
                className="tag outline"
                data-tip="这个会话属于的线程"
                style={{ cursor: 'pointer' }}
                onClick={() => navigate(`#/task/${session.thread}`)}
              >
                <Icon name="fork" size="xs" />
                {session.thread} {parentThread?.title ?? ''}
              </button>
            )}
            <button
              type="button"
              className="tag outline"
              style={{ cursor: 'pointer' }}
              onClick={() => navigate(`#/devices/${session.device}`)}
            >
              <Icon
                name={
                  snapshot.devices.find((d) => d.id === session.device)?.icon ??
                  (session.device === 'local' ? 'laptop' : 'server')
                }
                size="xs"
              />
              {session.device === 'local' ? '本机' : session.device}
            </button>
          </>
        }
        right={
          <>
            {session.model && (
              <EffortPicker
                value={currentEffort}
                supported={currentModel?.supportedEfforts}
                onChange={(effort) => void handleEffortChange(effort)}
                compact
              />
            )}
            <SelectButton
              label={viewModeLabel}
              data-tip="这个会话显示多少过程"
              onClick={(e) => openMenu('sessView', e.currentTarget, { id: session.id })}
            />
            {session.archived && (
              <button
                type="button"
                className="btn"
                onClick={() => void handleUnarchive()}
              >
                移出归档
              </button>
            )}
            {session.status !== 'done' && (
              <>
                <button
                  type="button"
                  className="icon-btn"
                  data-tip={isPaused ? '继续' : '暂停'}
                  aria-label={isPaused ? '继续会话' : '暂停会话'}
                  onClick={() => void handlePauseToggle()}
                >
                  <Icon name={isPaused ? 'play' : 'pause'} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  data-tip="结束会话"
                  aria-label="结束会话"
                  onClick={() => openModal('stop', { id: session.id })}
                >
                  <Icon name="stop" />
                </button>
              </>
            )}
            <button
              type="button"
              className="icon-btn"
              data-tip="更多"
              aria-label="更多操作"
              onClick={(e) => openMenu('sessCtx', e.currentTarget, { id: session.id })}
            >
              <Icon name="more" />
            </button>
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
          className="main-body scroll"
          data-scroll={`tr-${session.id}`}
        >
          <TranscriptView
            session={session}
            items={transcript}
            mode={viewMode}
            paused={isPaused}
            typing={ui.typingSessionId === session.id && !isTurnActive(effectiveTurnState?.phase)}
            snapshot={snapshot}
            turnState={effectiveTurnState}
            wsDisconnected={wsDisconnected}
            onRetryTurn={(retryText) => void handleSend(retryText)}
            onDismissTurn={() => clearTurnState(session.id)}
          />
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

      <JumpScrubber sessionId={session.id} items={transcript} scrollRef={scrollRef} />

      {isPaused && (
        <div
          style={{
            maxWidth: 820,
            margin: '0 auto 10px',
            padding: '0 28px',
            width: '100%',
          }}
        >
          <div className="card row" style={{ padding: '10px 14px' }}>
            <span style={{ color: 'var(--text-300)', display: 'grid' }}>
              <Icon name="pause" size="sm" />
            </span>
            <span className="grow">会话已暂停，正在执行的命令已挂起。</span>
            <button
              type="button"
              className="btn primary"
              onClick={() => void handlePauseToggle()}
            >
              继续
            </button>
          </div>
        </div>
      )}

      <div style={{ padding: '0 4px' }}>
        <ChatComposer
          draftKey={`sess-${session.id}`}
          placeholder={
            session.status === 'done'
              ? '会话已结束，发消息会重新打开'
              : '继续这个会话'
          }
          isRunning={isTurnActive(effectiveTurnState?.phase)}
          onStop={handleStopTurn}
          onSend={handleSend}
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
                boxed
                label={
                  session.model
                    ? getModelName(session.model)
                    : snapshot.models.length > 0
                      ? '选择模型'
                      : '未配置模型'
                }
                onClick={(e) => openMenu('sessModel', e.currentTarget, { id: session.id })}
              />
              <SelectButton
                boxed
                label={session.device === 'local' ? '本机' : session.device}
                onClick={(e) => openMenu('sessDevice', e.currentTarget, { id: session.id })}
              />
            </>
          )}
        />
      </div>
    </>
  );
};
