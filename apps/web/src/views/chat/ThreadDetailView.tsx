import React, { useEffect, useRef } from 'react';
import type { MessageAttachment, Thread, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon, type IconName } from '../../components/Icons';
import {
  MainHeader,
  PanelToggleBtn,
  RightPanelHeader,
  StatusBadge,
} from '../../components/Primitives';
import { useApp } from '../../store/AppContext';
import { formatToolDisplay } from '../../utils/toolFormat';
import {
  AskCardView,
  CiSideCard,
  CiTimelineSub,
  ReviewSideCard,
  ReviewTimelineSub,
} from './AskCardView';
import { ChatComposer } from './ChatComposer';
import {
  ASK_KIND_META,
  getActiveSession,
  getAskById,
  getAsksOf,
  getMergeGate,
  getThreadById,
  getThreadQuote,
  getThreadSessions,
  getTimelineFor,
  getWaitLabel,
  isAskPending,
  patchChatUiState,
  plainFailure,
  useChatUiState,
} from './chatHelpers';
import { archiveThread, retryThread } from './ThreadActions';

function renderCodeWithOk(code: string): React.ReactNode {
  return code.split('\n').map((line, idx) => {
    const hasCheck = line.startsWith('✓') || line.startsWith('<ok>✓</ok>');
    const clean = line.replace(/<\/?ok>/g, '');
    return (
      <React.Fragment key={idx}>
        {idx > 0 ? '\n' : null}
        {hasCheck ? (
          <>
            <span className="ok">✓</span>
            {clean.slice(1)}
          </>
        ) : (
          clean
        )}
      </React.Fragment>
    );
  });
}

export interface ThreadDetailProps {
  threadId: string | undefined;
  snapshot: WorkspaceSnapshot;
}

export const ThreadDetailMain: React.FC<ThreadDetailProps> = ({ threadId, snapshot }) => {
  const ctx = useApp();
  const {
    navigate,
    goBack,
    openMenu,
    openModal,
    openKeys,
    toggleOpenKey,
    rightPanel,
    toggleRightPanel,
    dispatchAction,
    showToast,
    getModelName,
    mobileListOpen,
    setMobileListOpen,
  } = ctx;
  const ui = useChatUiState();
  const scrollRef = useRef<HTMLDivElement>(null);

  const thread: Thread | undefined = getThreadById(threadId, snapshot);

  const timeline = getTimelineFor(thread, snapshot, getModelName);

  // Jump & flash target ask anchor if navigated via "在线程中查看"
  useEffect(() => {
    if (!ui.jumpToId) return;
    const targetId = ui.jumpToId;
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
  }, [ui.jumpToId, thread?.id]);

  // Clear located highlight when leaving thread
  useEffect(() => {
    return () => {
      patchChatUiState({ locatedId: null });
    };
  }, [thread?.id]);

  if (!thread) {
    return (
      <>
        <MainHeader
          bordered
          showBack
          onBack={() => goBack('#/chat/main')}
          left={<span className="head-title">线程</span>}
        />
        <div className="main-body scroll">
          <div className="empty">
            <div className="serif">这个线程不在了</div>
            <button
              type="button"
              className="btn primary"
              onClick={() => navigate('#/chat/main')}
            >
              回到主 Bot 对话
            </button>
          </div>
        </div>
      </>
    );
  }

  const brief = snapshot.dispatchBriefs[thread.id];
  const briefOpenKey = `tb-${thread.id}`;
  const briefOpen = !!openKeys[briefOpenKey];

  const pendingMergeAsk = snapshot.asks.find(
    (a) => a.kind === 'merge' && a.task === thread.id && isAskPending(a, snapshot),
  );
  const mergeGate = pendingMergeAsk ? getMergeGate(pendingMergeAsk, snapshot) : null;
  const wait = getWaitLabel(thread.id, snapshot);
  const badgeStatus = thread.status === 'pause' ? 'pause' : wait ? 'wait' : thread.status;
  const badgeLabel = thread.status === 'pause' ? '已停止' : wait || undefined;

  const handleFollowUp = async (text: string, attachments?: MessageAttachment[]) => {
    const activeSess = getActiveSession(thread.id, snapshot);
    const res = await dispatchAction('thread.followUp', {
      threadId: thread.id,
      text,
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
    });
    if (!res.ok) {
      if (!res.toast) {
        showToast(res.error || '发送补充说明失败，请检查引擎连接');
      }
      return;
    }
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
    if (!res.toast) {
      showToast(
        activeSess
          ? `已转给 ${activeSess.id}，做完手头这一步就按你说的改`
          : '主 Bot 收到了，会接着处理',
      );
    }
  };

  return (
    <>
      <MainHeader
        bordered
        showBack
        onBack={() => goBack('#/chat/main')}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={
          <>
            <span className="head-title ellipsis">
              {thread.id} {thread.title}
            </span>
            <StatusBadge status={badgeStatus} label={badgeLabel} />
            {thread.archived && <span className="tag">已归档</span>}
          </>
        }
        right={
          <>
            {thread.pr && (
              <button
                type="button"
                className="btn"
                onClick={() => showToast(`已在浏览器打开 PR #${thread.pr}`)}
              >
                <Icon name="pr" size="sm" />
                PR #{thread.pr}
              </button>
            )}
            {pendingMergeAsk && mergeGate && (
              <button
                type="button"
                className="btn primary"
                disabled={!mergeGate.ok}
                data-tip={mergeGate.ok ? undefined : 'CI 和审查都通过后才能合并'}
                onClick={async () => {
                  const res = await dispatchAction('approval.approve', {
                    id: pendingMergeAsk.id,
                  });
                  if (res.ok && !res.toast) {
                    showToast(`PR #${thread.pr ?? ''} 已合并到 main`);
                  }
                }}
              >
                {mergeGate.ok ? '批准合并' : mergeGate.label}
              </button>
            )}
            {thread.status === 'fail' && thread.sessions.length > 0 && (
              <button type="button" className="btn" onClick={() => void retryThread(thread.id, ctx)}>
                <Icon name="refresh" size="sm" />
                重试
              </button>
            )}
            {(thread.status === 'fail' || thread.archived) && (
              <button
                type="button"
                className="btn"
                onClick={() => void archiveThread(thread.id, !thread.archived, ctx)}
              >
                <Icon name="archive" size="sm" />
                {thread.archived ? '移出归档' : '归档'}
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              data-tip="更多"
              aria-label="更多操作"
              onClick={(e) => openMenu('threadMenu', e.currentTarget, { id: thread.id })}
            >
              <Icon name="more" />
            </button>
            <PanelToggleBtn
              open={!!rightPanel.task}
              onToggle={() => toggleRightPanel('task')}
            />
          </>
        }
      />

      <div
        ref={scrollRef}
        className="main-body scroll"
        data-scroll={`task-${thread.id}`}
      >
        <div className="timeline">
          {/* Origin: verbatim user request + expandable Main Bot handoff brief */}
          <div className="tl-item">
            <div className="tl-time num">{thread.started}</div>
            <div className="tl-ic">
              <Icon name="user" size="xs" />
            </div>
            <div className="tl-body">
              <div className="dp-quote th-quote">{getThreadQuote(thread, snapshot)}</div>
              {brief?.summary && brief.summary.length > 0 && (
                <>
                  <div className="th-brief-row">
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() => toggleOpenKey(briefOpenKey, false)}
                    >
                      <Icon name={briefOpen ? 'up' : 'down'} size="xs" />
                      主 Bot 的交接摘要
                    </button>
                    {brief.reason && <span className="muted ellipsis">{brief.reason}</span>}
                  </div>
                  {briefOpen && (
                    <ul className="dp-brief">
                      {brief.summary.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Plain-language timeline steps */}
          {timeline.map((item) => {
            if (item.ask) {
              const ask = getAskById(item.ask, snapshot);
              if (!ask) return null;
              const pending = isAskPending(ask, snapshot);
              const meta = ASK_KIND_META[ask.kind];
              return (
                <div key={item.id} className="tl-item">
                  <div className="tl-time num">{item.time}</div>
                  <div className={`tl-ic ${pending ? 'wait' : 'ok'}`}>
                    <Icon name={pending ? meta.icon : 'check'} size="xs" />
                  </div>
                  <div className="tl-body">
                    <div
                      id={`anchor-${ask.id}`}
                      className={`ask-anchor ${ui.locatedId === ask.id ? 'located' : ''}`}
                    >
                      <AskCardView ask={ask} snapshot={snapshot} where="thread" />
                    </div>
                  </div>
                </div>
              );
            }

            const toolsKey = `tl-tools-${item.id}`;
            const toolsOpen = !!openKeys[toolsKey];

            return (
              <div key={item.id} className="tl-item">
                <div className="tl-time num">{item.time}</div>
                <div className={`tl-ic ${item.bad ? 'bad' : ''}`}>
                  {item.running ? (
                    <span className="spinner" />
                  ) : (
                    <Icon name={(item.icon as IconName) || 'check'} size="xs" />
                  )}
                </div>
                <div className="tl-body">
                  <div className="tl-title row">
                    <span className="grow">
                      {item.title?.startsWith('执行受阻') ? plainFailure(item.title) : item.title}
                    </span>
                    {item.session && (
                      <button
                        type="button"
                        className="tl-sess"
                        data-tip="看会话原文"
                        onClick={() => navigate(`#/sessions/${item.session}`)}
                      >
                        {item.session}
                      </button>
                    )}
                  </div>

                  {typeof item.tools === 'number' && item.tools > 0 && (() => {
                    const sessTranscript = item.session
                      ? (snapshot.transcripts[item.session] ?? [])
                      : [];
                    const realToolLines = sessTranscript
                      .filter((tr) => tr.k === 'tool' || tr.k === 'cmd')
                      .map((tr) => {
                        if (tr.k === 'tool') {
                          const fmt = formatToolDisplay(tr.verb, tr.arg);
                          return fmt.arg ? `${fmt.verb} ${fmt.arg}` : fmt.verb;
                        }
                        const fmt = formatToolDisplay('Run', tr.command);
                        return fmt.arg ? `${fmt.verb} ${fmt.arg}` : fmt.verb;
                      });
                    const displayedLines = realToolLines.slice(0, 12);
                    const hiddenCount = Math.max(0, realToolLines.length - displayedLines.length);

                    return (
                      <div className="tl-sub">
                        <button
                          type="button"
                          className="collapse-btn"
                          onClick={() => toggleOpenKey(toolsKey, false)}
                        >
                          {item.tools} 次工具调用
                          <Icon name={toolsOpen ? 'up' : 'down'} size="xs" />
                        </button>
                        {toolsOpen && (
                          <div className="code" style={{ marginTop: 8 }}>
                            {displayedLines.length > 0 ? (
                              <>
                                {displayedLines.join('\n')}
                                {hiddenCount > 0 && (
                                  <>
                                    {'\n'}
                                    <span className="c">… 还有 {hiddenCount} 条</span>
                                  </>
                                )}
                              </>
                            ) : (
                              <span className="c">暂无详细工具日志</span>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {item.link && (
                    <div className="tl-sub">
                      <button
                        type="button"
                        className="text-btn"
                        onClick={() => navigate(item.link!.href)}
                      >
                        {item.link.label}
                        <Icon name="right" size="xs" />
                      </button>
                    </div>
                  )}

                  {item.code && (
                    <div className="tl-sub">
                      <div className="code">{renderCodeWithOk(item.code)}</div>
                    </div>
                  )}

                  {item.ci && (
                    <CiTimelineSub
                      pr={item.ci.pr}
                      runNum={item.ci.run}
                      snapshot={snapshot}
                    />
                  )}

                  {item.review && (
                    <ReviewTimelineSub pr={item.review} snapshot={snapshot} />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <ChatComposer
        draftKey={`thr-${thread.id}`}
        placeholder={
          thread.status === 'done'
            ? '对结果有意见？说给主 Bot，它会接着处理'
            : '补充或修改要求，主 Bot 会转给这个线程'
        }
        onSend={handleFollowUp}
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

export const ThreadDetailRight: React.FC<ThreadDetailProps> = ({ threadId, snapshot }) => {
  const { navigate, openModal, toggleRightPanel, showToast, getModelName } = useApp();

  const thread = getThreadById(threadId, snapshot);

  if (!thread) return null;

  const sessions = getThreadSessions(thread.id, snapshot);
  const handoff = snapshot.handoffs[thread.id];

  return (
    <>
      <RightPanelHeader title="详情" onClose={() => toggleRightPanel('task')} />
      <div className="right-body scroll col" style={{ gap: 12 }}>
        {/* Sessions in this thread */}
        <div className="card" style={{ padding: '8px 8px' }}>
          <div className="row" style={{ padding: '6px 10px 4px' }}>
            <span className="card-title grow">会话</span>
            <span className="muted num">{sessions.length}</span>
          </div>
          {sessions.length > 0 ? (
            sessions.map((s) => {
              const dotCls =
                s.status === 'done' || s.status === 'fail'
                  ? s.status
                  : getAsksOf(s.id, snapshot).length > 0
                    ? 'wait'
                    : 'run';
              return (
                <button
                  key={s.id}
                  type="button"
                  className="item"
                  onClick={() => navigate(`#/sessions/${s.id}`)}
                >
                  <span className={`th-dot ${dotCls}`} />
                  <span className="grow ellipsis">{s.title}</span>
                  <span className="muted">{getModelName(s.model)}</span>
                </button>
              );
            })
          ) : (
            <div
              className="muted"
              style={{ padding: '2px 10px 10px', fontSize: 13.5, lineHeight: 1.55 }}
            >
              {thread.direct ?? '主 Bot 直接处理，没有开会话'}
            </div>
          )}
        </div>

        {/* CI Summary Card */}
        <CiSideCard thread={thread} snapshot={snapshot} />

        {/* Review Summary Card */}
        <ReviewSideCard thread={thread} snapshot={snapshot} />

        {/* Artifacts */}
        {(thread.id === 'T-139' || thread.pr) && (
          <div className="card" style={{ padding: '8px 8px' }}>
            <div className="card-title" style={{ padding: '6px 10px 4px' }}>
              产物
            </div>
            {thread.id === 'T-139' && (
              <button
                type="button"
                className="item"
                onClick={() => navigate('#/proto/p/login')}
              >
                <span className="ic">
                  <Icon name="proto" size="sm" />
                </span>
                <span className="grow ellipsis">登录页 v4 原型</span>
              </button>
            )}
            {thread.pr && (
              <button
                type="button"
                className="item"
                onClick={() => showToast(`已在浏览器打开 PR #${thread.pr}`)}
              >
                <span className="ic">
                  <Icon name="pr" size="sm" />
                </span>
                <span className="grow ellipsis">PR #{thread.pr}</span>
                <Icon name="external" size="xs" />
              </button>
            )}
            {thread.id === 'T-139' && (
              <button
                type="button"
                className="item"
                onClick={() => openModal('report')}
              >
                <span className="ic">
                  <Icon name="okCircle" size="sm" />
                </span>
                <span className="grow ellipsis">测试报告 · 38 / 38</span>
              </button>
            )}
          </div>
        )}

        {/* Handoff packet card */}
        {sessions.length > 0 && handoff && (
          <div className="card pad">
            <div className="row" style={{ marginBottom: 6 }}>
              <span className="card-title grow">交接包</span>
              <button
                type="button"
                className="text-btn"
                onClick={() => openModal('handoff', { id: thread.id })}
              >
                查看
                <Icon name="right" size="xs" />
              </button>
            </div>
            <div className="kv">
              <span className="k">已定决策</span>
              <span>{handoff.lockedDecisions.length} 条</span>
            </div>
            <div className="kv">
              <span className="k">已证伪方案</span>
              <span>{handoff.failedAttempts.length} 条</span>
            </div>
            <div className="kv">
              <span className="k">事实指针</span>
              <span>{handoff.artifacts.length} 个</span>
            </div>
          </div>
        )}

        {/* Stats */}
        <div className="grid c2">
          <div className="card stat" style={{ minHeight: 92 }}>
            <span className="k">Tokens</span>
            <span className="v num">{thread.tokens}</span>
          </div>
          <div className="card stat" style={{ minHeight: 92 }}>
            <span className="k">缓存命中</span>
            <span className="v num">{thread.cache}</span>
          </div>
        </div>
      </div>
    </>
  );
};
