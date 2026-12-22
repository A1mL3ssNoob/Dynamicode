import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  Issue,
  IssuePriority,
  IssueStatus,
  ReasoningEffort,
  WorkspaceSnapshot,
} from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import { MarkdownText } from '../../components/MarkdownText';
import {
  EffortPicker,
  MainHeader,
  PopoverMenuItem,
  StatusBadge,
  VendorModelPicker,
} from '../../components/Primitives';
import { useApp } from '../../store/AppContext';
import {
  DEFAULT_ISSUE_LABELS,
  ISSUE_STATUSES,
  LabelChips,
  PRI_NAME,
  PRIORITIES,
  PriorityIcon,
  STATUS_NAME,
  StatusIcon,
  useElapsedText,
  whoName,
  WhoAvatar,
} from './shared';

const PROTO_NEEDS: Record<string, string> = {
  review: '待你确认',
  new: '新页面待确认',
  issue: '不符合规范',
};

interface ActivityEntry {
  who: string;
  what: string;
  when: string;
  markdown?: boolean;
}

interface DispatchRunState {
  phase: 'idle' | 'dispatching' | 'dispatched' | 'error';
  sessionId?: string;
  threadId?: string;
  error?: string;
}

export interface IssueDetailViewProps {
  issue: Issue;
  snapshot: WorkspaceSnapshot;
}

export const IssueDetailView: React.FC<IssueDetailViewProps> = ({ issue, snapshot }) => {
  const {
    navigate,
    goBack,
    openMenu,
    openModal,
    dispatchAction,
    showToast,
    drafts,
    setDraft,
    vendors,
    models,
    mobileListOpen,
    setMobileListOpen,
  } = useApp();

  const [title, setTitle] = useState(issue.title);
  const [desc, setDesc] = useState(issue.desc ?? '');
  const [newSub, setNewSub] = useState('');
  const [runEffort, setRunEffort] = useState<ReasoningEffort>('medium');
  const [runState, setRunState] = useState<DispatchRunState>({ phase: 'idle' });
  const [commentSending, setCommentSending] = useState(false);
  const [commentError, setCommentError] = useState<{ text: string; msg: string } | null>(null);
  const descRef = useRef<HTMLTextAreaElement>(null);

  const dispatchElapsed = useElapsedText(runState.phase === 'dispatching');

  const assignedModelDef =
    issue.who && issue.who !== 'me' ? models.find((m) => m.id === issue.who) : undefined;

  useEffect(() => {
    setTitle(issue.title);
    setDesc(issue.desc ?? '');
    setRunState({ phase: 'idle' });
    setCommentError(null);
  }, [issue.id, issue.title, issue.desc]);

  useLayoutEffect(() => {
    const el = descRef.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${Math.max(40, el.scrollHeight)}px`;
  }, [desc, issue.id]);

  const labelDefs =
    Object.keys(snapshot.issueLabels ?? {}).length > 0
      ? snapshot.issueLabels
      : DEFAULT_ISSUE_LABELS;

  const project = snapshot.projects.find((p) => p.id === issue.project) ?? {
    id: issue.project,
    name: issue.project === 'default' ? '默认项目' : issue.project,
  };
  const thread = issue.thread ? snapshot.threads.find((t) => t.id === issue.thread) : undefined;
  const linkedSession = thread?.sessions?.length
    ? snapshot.sessions.find((s) => s.id === thread.sessions[thread.sessions.length - 1])
    : undefined;
  const protoPage = issue.proto
    ? snapshot.protoPages.find((p) => p.id === issue.proto)
    : undefined;

  const subs = issue.subs ?? [];
  const doneCount = subs.filter((s) => s.done).length;

  const baseActivity: ActivityEntry[] = [
    {
      who: issue.from === '你' ? '我' : '主 Bot',
      what: issue.from === '你' ? '创建了任务' : `从「${issue.from}」整理出这个任务`,
      when: issue.created,
    },
    ...(issue.who && issue.who !== 'me'
      ? [
          {
            who: whoName(issue.who, models),
            what: thread
              ? `开始执行，线程 ${thread.id}${linkedSession ? ` · 会话 ${linkedSession.id}` : ''}`
              : '被指派',
            when: issue.created,
          },
        ]
      : []),
    ...(issue.status === 'review'
      ? [{ who: whoName(issue.who, models), what: '做完了，等你审查', when: issue.updated }]
      : []),
    ...(issue.comments ?? []).map((c) => ({
      who: c.author || '我',
      what: c.text,
      when: c.time,
      markdown: true,
    })),
  ];

  const commentKey = `cmt-${issue.id}`;
  const commentDraft = drafts[commentKey] ?? '';

  const commitTitle = () => {
    const next = title.trim();
    if (!next) {
      setTitle(issue.title);
      return;
    }
    if (next !== issue.title) {
      void dispatchAction('issue.update', { id: issue.id, title: next });
    }
  };

  const commitDesc = () => {
    if (desc !== (issue.desc ?? '')) {
      void dispatchAction('issue.update', { id: issue.id, desc });
    }
  };

  const toggleSub = (idx: number) => {
    const nextSubs = subs.map((s, i) => (i === idx ? { ...s, done: !s.done } : s));
    void dispatchAction('issue.update', { id: issue.id, subs: nextSubs });
  };

  const addSub = () => {
    const text = newSub.trim();
    if (!text) return;
    setNewSub('');
    const nextSubs = [...subs, { text, done: false }];
    void dispatchAction('issue.update', { id: issue.id, subs: nextSubs });
  };

  const submitComment = async (overrideText?: string) => {
    const text = (overrideText ?? commentDraft).trim();
    if (!text || commentSending) return;
    setCommentSending(true);
    setCommentError(null);
    if (overrideText === undefined) setDraft(commentKey, '');
    try {
      const res = await dispatchAction('issue.comment', { id: issue.id, text });
      if (!res.ok) {
        setCommentError({ text, msg: res.error || '发送评论失败，请重试' });
      }
    } finally {
      setCommentSending(false);
    }
  };

  const handleRunIssue = async () => {
    if (runState.phase === 'dispatching') return;
    const defaultModel = models.some((m) => m.id === 'sonnet')
      ? 'sonnet'
      : (models[0]?.id ?? 'sonnet');
    const model = issue.who && issue.who !== 'me' ? issue.who : defaultModel;
    setRunState({ phase: 'dispatching' });
    const res = await dispatchAction<{ threadId?: string; sessionId?: string }>('issue.run', {
      id: issue.id,
      model,
      effort: runEffort,
    });
    if (!res.ok) {
      setRunState({
        phase: 'error',
        error: res.error || '派发给 Agent 失败，请检查 Coding Agent 连接状态后重试',
      });
      return;
    }
    const tid = res.data?.threadId;
    const sid = res.data?.sessionId;
    setRunState({ phase: 'dispatched', sessionId: sid, threadId: tid });
    if (!res.toast) {
      showToast(
        `${whoName(model, models)} 开始执行 ${issue.id}`,
        sid
          ? { label: '查看实时会话', go: `#/sessions/${encodeURIComponent(sid)}` }
          : tid
            ? { label: '查看线程', go: `#/task/${encodeURIComponent(tid)}` }
            : undefined,
      );
    }
  };

  const openStatusMenu = (anchor: HTMLElement) => {
    openMenu('issueStatus', anchor, { id: issue.id }, (close) => (
      <>
        {ISSUE_STATUSES.map(([st, label]) => (
          <button
            key={st}
            type="button"
            className="menu-item"
            onClick={() => {
              close();
              if (issue.status !== st) {
                void dispatchAction('issue.update', { id: issue.id, status: st as IssueStatus });
              }
            }}
          >
            <StatusIcon status={st} />
            <span className="grow">{label}</span>
            {issue.status === st && (
              <span className="check">
                <Icon name="check" size="sm" />
              </span>
            )}
          </button>
        ))}
      </>
    ));
  };

  const openPriMenu = (anchor: HTMLElement) => {
    openMenu('issuePri', anchor, { id: issue.id }, (close) => (
      <>
        {PRIORITIES.map(([p, label]) => (
          <button
            key={p}
            type="button"
            className="menu-item"
            onClick={() => {
              close();
              void dispatchAction('issue.update', { id: issue.id, pri: p as IssuePriority });
            }}
          >
            <PriorityIcon pri={p} />
            <span className="grow">{label}</span>
            {issue.pri === p && (
              <span className="check">
                <Icon name="check" size="sm" />
              </span>
            )}
          </button>
        ))}
      </>
    ));
  };

  const openWhoMenu = (anchor: HTMLElement) => {
    openMenu('issueWho', anchor, { id: issue.id }, (close) => (
      <>
        <PopoverMenuItem
          label="未指派"
          checked={!issue.who}
          onClick={() => {
            close();
            void dispatchAction('issue.update', { id: issue.id, who: null });
          }}
        />
        <PopoverMenuItem
          label="我"
          checked={issue.who === 'me'}
          onClick={() => {
            close();
            void dispatchAction('issue.update', { id: issue.id, who: 'me' });
          }}
        />
        <div className="menu-label">交给 AI</div>
        <VendorModelPicker
          value={issue.who && issue.who !== 'me' ? issue.who : ''}
          vendors={vendors}
          models={models}
          onSelect={(modelId) => {
            close();
            void dispatchAction('issue.update', { id: issue.id, who: modelId });
          }}
        />
      </>
    ));
  };

  const openLabelMenu = (anchor: HTMLElement) => {
    openMenu('issueLabel', anchor, { id: issue.id }, (close) => (
      <>
        {Object.values(labelDefs).map((def) => {
          const active = issue.labels.includes(def.id);
          return (
            <button
              key={def.id}
              type="button"
              className="menu-item"
              onClick={() => {
                const nextLabels = active
                  ? issue.labels.filter((x) => x !== def.id)
                  : [...issue.labels, def.id];
                void dispatchAction('issue.update', { id: issue.id, labels: nextLabels });
                close();
              }}
            >
              <i className="lbl-dot" style={{ background: def.color }} />
              <span className="grow">{def.name}</span>
              {active && (
                <span className="check">
                  <Icon name="check" size="sm" />
                </span>
              )}
            </button>
          );
        })}
      </>
    ));
  };

  const openProjMenu = (anchor: HTMLElement) => {
    openMenu('issueProj', anchor, { id: issue.id }, (close) => (
      <>
        {snapshot.projects.length > 0 ? (
          snapshot.projects.map((p) => (
            <PopoverMenuItem
              key={p.id}
              label={p.name}
              checked={issue.project === p.id}
              onClick={() => {
                close();
                void dispatchAction('issue.update', { id: issue.id, project: p.id });
              }}
            />
          ))
        ) : (
          <PopoverMenuItem
            icon="plus"
            label="新建项目"
            onClick={() => {
              close();
              openModal('newProject', { from: 'tasks' });
            }}
          />
        )}
      </>
    ));
  };

  const openMoreMenu = (anchor: HTMLElement) => {
    openMenu('issueMore', anchor, { id: issue.id }, (close) => (
      <>
        {!thread && issue.status !== 'done' && issue.status !== 'canceled' && (
          <PopoverMenuItem
            icon="play"
            label="交给 AI 执行"
            onClick={() => {
              close();
              void handleRunIssue();
            }}
          />
        )}
        <PopoverMenuItem
          icon="copy"
          label="复制 ID"
          onClick={() => {
            close();
            navigator.clipboard?.writeText(issue.id).catch(() => {});
            showToast(`已复制 ${issue.id}`);
          }}
        />
        <div className="menu-sep" />
        <PopoverMenuItem
          icon="trash"
          label="删除"
          danger
          onClick={async () => {
            close();
            await dispatchAction('issue.delete', { id: issue.id });
            navigate('#/tasks');
          }}
        />
      </>
    ));
  };

  const hasPendingAsk =
    thread &&
    snapshot.asks.some((a) => {
      if (a.task !== thread.id) return false;
      const ap = snapshot.approvals[a.id];
      return !ap || ap.state === 'pending';
    });

  return (
    <>
      <MainHeader
        bordered
        showBack
        onBack={() => goBack('#/tasks')}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={
          <>
            <button
              type="button"
              className="text-btn"
              onClick={() => navigate(`#/tasks/proj/${encodeURIComponent(project.id)}`)}
            >
              {project.name}
            </button>
            <span className="muted">›</span>
            <span className="num muted">{issue.id}</span>
          </>
        }
        right={
          <>
            <button
              type="button"
              className="icon-btn"
              data-tip="复制 ID"
              onClick={() => {
                navigator.clipboard?.writeText(issue.id).catch(() => {});
                showToast(`已复制 ${issue.id}`);
              }}
            >
              <Icon name="copy" />
            </button>
            <button
              type="button"
              className="icon-btn"
              data-tip="更多"
              onClick={(e) => openMoreMenu(e.currentTarget)}
            >
              <Icon name="more" />
            </button>
          </>
        }
      />

      <div className="main-body scroll">
        <div className="issue-page">
          <div className="issue-main">
            {runState.phase !== 'idle' && (
              <div
                className="card"
                style={{
                  padding: '10px 14px',
                  marginBottom: 10,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  background:
                    runState.phase === 'error'
                      ? 'var(--danger-soft)'
                      : runState.phase === 'dispatched'
                        ? 'var(--ok-soft)'
                        : 'var(--bg-200)',
                  boxShadow:
                    runState.phase === 'error'
                      ? 'inset 0 0 0 1px color-mix(in srgb, var(--danger) 35%, transparent)'
                      : runState.phase === 'dispatched'
                        ? 'inset 0 0 0 1px color-mix(in srgb, var(--ok) 35%, transparent)'
                        : 'inset 0 0 0 0.5px var(--border-strong)',
                }}
              >
                {runState.phase === 'dispatching' && (
                  <>
                    <span className="spinner" />
                    <span className="grow">
                      正在创建会话并派发给 Agent…{' '}
                      <span className="num muted">{dispatchElapsed}</span>
                    </span>
                  </>
                )}
                {runState.phase === 'error' && (
                  <>
                    <Icon name="xCircle" size="sm" style={{ color: 'var(--danger)' }} />
                    <span className="grow" style={{ color: 'var(--danger)' }}>
                      {runState.error}
                    </span>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void handleRunIssue()}
                    >
                      重试
                    </button>
                  </>
                )}
                {runState.phase === 'dispatched' && (
                  <>
                    <Icon name="okCircle" size="sm" style={{ color: 'var(--ok)' }} />
                    <span className="grow" style={{ fontWeight: 500 }}>
                      已派发执行
                      {runState.sessionId ? `（${runState.sessionId}）` : ''}
                    </span>
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() =>
                        navigate(
                          runState.sessionId
                            ? `#/sessions/${encodeURIComponent(runState.sessionId)}`
                            : runState.threadId
                              ? `#/task/${encodeURIComponent(runState.threadId)}`
                              : '#/sessions',
                        )
                      }
                    >
                      查看实时会话 →
                    </button>
                  </>
                )}
              </div>
            )}

            <input
              className="issue-title"
              value={title}
              spellCheck={false}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.currentTarget.blur();
                }
              }}
            />
            <textarea
              ref={descRef}
              className="issue-desc"
              rows={1}
              placeholder="补充描述"
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              onBlur={commitDesc}
            />

            <div className="issue-sec">
              <div className="issue-sec-h">
                子任务
                {subs.length > 0 && (
                  <span className="muted">
                    {doneCount} / {subs.length}
                  </span>
                )}
              </div>
              {subs.map((s, idx) => (
                <button
                  key={`${s.text}-${idx}`}
                  type="button"
                  className={`sub-row ${s.done ? 'done' : ''}`}
                  onClick={() => toggleSub(idx)}
                >
                  <StatusIcon status={s.done ? 'done' : 'todo'} />
                  <span>{s.text}</span>
                </button>
              ))}
              <input
                className="sub-add"
                placeholder="添加子任务，回车确认"
                value={newSub}
                onChange={(e) => setNewSub(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    addSub();
                  }
                }}
              />
            </div>

            {(thread || linkedSession || issue.pr || protoPage) && (
              <div className="issue-sec">
                <div className="issue-sec-h">关联</div>
                <div className="links">
                  {thread && (
                    <button
                      type="button"
                      className="link-card"
                      onClick={() => navigate(`#/task/${encodeURIComponent(thread.id)}`)}
                    >
                      <Icon name="fork" size="sm" />
                      <span className="grow ellipsis">
                        线程 {thread.id} {thread.title}
                      </span>
                      <StatusBadge
                        status={hasPendingAsk ? 'wait' : thread.status}
                        label={hasPendingAsk ? '需要你' : undefined}
                      />
                    </button>
                  )}
                  {linkedSession && (
                    <button
                      type="button"
                      className="link-card"
                      onClick={() =>
                        navigate(`#/sessions/${encodeURIComponent(linkedSession.id)}`)
                      }
                    >
                      <Icon name="sessions" size="sm" />
                      <span className="grow ellipsis">
                        会话 {linkedSession.id} · {linkedSession.title}
                      </span>
                      <span className="muted">{whoName(linkedSession.model, models)}</span>
                    </button>
                  )}
                  {issue.pr && (
                    <button
                      type="button"
                      className="link-card"
                      onClick={() => {
                        if (snapshot.reviews[String(issue.pr)]) {
                          navigate(`#/review/${issue.pr}`);
                        } else {
                          showToast(`已在浏览器打开 PR #${issue.pr}`);
                        }
                      }}
                    >
                      <Icon name="pr" size="sm" />
                      <span className="grow">PR #{issue.pr}</span>
                      <Icon name="external" size="xs" />
                    </button>
                  )}
                  {protoPage && (
                    <button
                      type="button"
                      className="link-card"
                      onClick={() => navigate(`#/proto/p/${encodeURIComponent(protoPage.id)}`)}
                    >
                      <Icon name="proto" size="sm" />
                      <span className="grow">原型 · {protoPage.name}</span>
                      {PROTO_NEEDS[protoPage.state] && (
                        <span className={`cv-state ${protoPage.state}`}>
                          {PROTO_NEEDS[protoPage.state]}
                        </span>
                      )}
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="issue-sec">
              <div className="issue-sec-h">动态</div>
              <div className="acts">
                {baseActivity.map((act, idx) =>
                  act.markdown ? (
                    <div key={idx} className="col" style={{ gap: 4 }}>
                      <div className="act-row">
                        <span className="act-dot" />
                        <b>{act.who}</b>
                        <span className="muted">评论</span>
                        <span className="muted">{act.when}</span>
                      </div>
                      <div style={{ paddingLeft: 19 }}>
                        <MarkdownText text={act.what} />
                      </div>
                    </div>
                  ) : (
                    <div key={idx} className="act-row">
                      <span className="act-dot" />
                      <b>{act.who}</b>
                      <span>{act.what}</span>
                      <span className="muted">{act.when}</span>
                    </div>
                  ),
                )}
              </div>
              {commentError && (
                <div
                  className="row"
                  style={{
                    marginTop: 8,
                    padding: '8px 12px',
                    borderRadius: 'var(--r-md)',
                    background: 'var(--danger-soft)',
                    color: 'var(--danger)',
                    fontSize: 13.5,
                  }}
                >
                  <Icon name="xCircle" size="sm" />
                  <span className="grow">{commentError.msg}</span>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void submitComment(commentError.text)}
                  >
                    重试
                  </button>
                </div>
              )}
              <div style={{ marginTop: 12 }}>
                <div className="composer-wrap">
                  <div className="composer">
                    <textarea
                      rows={1}
                      value={commentDraft}
                      disabled={commentSending}
                      placeholder="写评论，或者 @ 一个模型让它处理"
                      onChange={(e) => setDraft(commentKey, e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          void submitComment();
                        }
                      }}
                    />
                    <div className="bar">
                      <div className="grow" />
                      <button
                        type="button"
                        disabled={commentSending || !commentDraft.trim()}
                        className={`send ${commentDraft.trim() && !commentSending ? '' : 'off'}`}
                        aria-label="发送评论"
                        onClick={() => void submitComment()}
                      >
                        {commentSending ? <span className="spinner" /> : <Icon name="arrowUp" size="sm" />}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="issue-side">
            <div className="prop">
              <span className="muted">状态</span>
              <button
                type="button"
                className="prop-btn"
                onClick={(e) => openStatusMenu(e.currentTarget)}
              >
                <StatusIcon status={issue.status} />
                {STATUS_NAME[issue.status]}
              </button>
            </div>
            <div className="prop">
              <span className="muted">优先级</span>
              <button
                type="button"
                className="prop-btn"
                onClick={(e) => openPriMenu(e.currentTarget)}
              >
                <PriorityIcon pri={issue.pri} />
                {PRI_NAME[issue.pri]}
              </button>
            </div>
            <div className="prop">
              <span className="muted">负责人</span>
              <button
                type="button"
                className="prop-btn"
                onClick={(e) => openWhoMenu(e.currentTarget)}
              >
                <WhoAvatar who={issue.who} models={models} />
                {whoName(issue.who, models)}
              </button>
            </div>
            <div className="prop">
              <span className="muted">标签</span>
              <button
                type="button"
                className="prop-btn wrap"
                onClick={(e) => openLabelMenu(e.currentTarget)}
              >
                {issue.labels.length > 0 ? (
                  <LabelChips labels={issue.labels} labelDefs={labelDefs} />
                ) : (
                  <span className="muted">添加标签</span>
                )}
              </button>
            </div>
            <div className="prop">
              <span className="muted">项目</span>
              <button
                type="button"
                className="prop-btn"
                onClick={(e) => openProjMenu(e.currentTarget)}
              >
                <Icon name="folder" size="xs" />
                {project.name}
              </button>
            </div>
            <div className="prop">
              <span className="muted">来源</span>
              <span className="prop-v">{issue.from}</span>
            </div>
            <div className="prop">
              <span className="muted">创建于</span>
              <span className="prop-v">{issue.created}</span>
            </div>

            {(!thread || thread.status === 'done') &&
              issue.status !== 'done' &&
              issue.status !== 'canceled' && (
                <div className="prop" style={{ marginTop: 4 }}>
                  <span className="muted">思考深度</span>
                  <EffortPicker
                    compact
                    value={runEffort}
                    supported={assignedModelDef?.supportedEfforts}
                    onChange={setRunEffort}
                  />
                </div>
              )}

            <div className="side-cta col" style={{ gap: 8 }}>
              {runState.phase === 'dispatched' && (runState.sessionId || runState.threadId) ? (
                <button
                  type="button"
                  className="btn primary block"
                  onClick={() =>
                    navigate(
                      runState.sessionId
                        ? `#/sessions/${encodeURIComponent(runState.sessionId)}`
                        : `#/task/${encodeURIComponent(runState.threadId!)}`,
                    )
                  }
                >
                  <Icon name="sessions" size="sm" />
                  已派发执行 · 查看实时会话 →
                </button>
              ) : thread && thread.status !== 'done' ? (
                <>
                  {linkedSession && (
                    <button
                      type="button"
                      className="btn primary block"
                      onClick={() =>
                        navigate(`#/sessions/${encodeURIComponent(linkedSession.id)}`)
                      }
                    >
                      <Icon name="sessions" size="sm" />
                      查看实时会话 {linkedSession.id} →
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn block"
                    onClick={() => navigate(`#/task/${encodeURIComponent(thread.id)}`)}
                  >
                    <Icon name="fork" size="sm" />
                    查看线程 {thread.id}
                  </button>
                </>
              ) : issue.status === 'done' || issue.status === 'canceled' ? null : (
                <button
                  type="button"
                  className="btn primary block"
                  disabled={runState.phase === 'dispatching'}
                  onClick={() => void handleRunIssue()}
                >
                  {runState.phase === 'dispatching' ? (
                    <>
                      <span className="spinner" />
                      正在派发… {dispatchElapsed}
                    </>
                  ) : (
                    <>
                      <Icon name="play" size="sm" />
                      交给 AI 执行
                    </>
                  )}
                </button>
              )}
              {runState.phase === 'error' && (
                <button
                  type="button"
                  className="btn danger block"
                  onClick={() => void handleRunIssue()}
                >
                  重试派发
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
};
