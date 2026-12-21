import React, { useState } from 'react';
import type { IssuePriority, IssueStatus, TriageItem, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import { MarkdownText } from '../../components/MarkdownText';
import { MainHeader, PopoverMenuItem } from '../../components/Primitives';
import { useApp } from '../../store/AppContext';
import {
  DEFAULT_ISSUE_LABELS,
  draftFromText,
  LabelChips,
  PRI_NAME,
  PRIORITIES,
  PriorityIcon,
  STATUS_NAME,
  StatusIcon,
} from './shared';

interface PendingDraft {
  id: string;
  raw: string;
}

export interface InboxViewProps {
  snapshot: WorkspaceSnapshot;
}

export const InboxView: React.FC<InboxViewProps> = ({ snapshot }) => {
  const {
    drafts,
    setDraft,
    dispatchAction,
    navigate,
    openMenu,
    openModal,
    showToast,
    mobileListOpen,
    setMobileListOpen,
  } = useApp();

  const [pendingItems, setPendingItems] = useState<PendingDraft[]>([]);
  const [titleEdits, setTitleEdits] = useState<Record<string, string>>({});

  const askText = drafts.ask ?? '';
  const labelDefs =
    Object.keys(snapshot.issueLabels ?? {}).length > 0
      ? snapshot.issueLabels
      : DEFAULT_ISSUE_LABELS;

  const projById = (id: string) =>
    snapshot.projects.find((p) => p.id === id) ?? {
      id,
      name: id === 'default' ? '默认项目' : id,
    };

  const issueById = (id: string) => snapshot.issues.find((i) => i.id === id);

  const handleSubmitAsk = async () => {
    const raw = askText.trim();
    if (!raw) return;
    setDraft('ask', '');
    const tempId = `tr-pending-${Date.now()}`;
    setPendingItems((prev) => [{ id: tempId, raw }, ...prev]);
    const draft = draftFromText(raw, snapshot.projects, snapshot.issues);

    try {
      await dispatchAction('triage.create', {
        raw,
        source: '刚刚',
        draft,
      });
    } finally {
      setPendingItems((prev) => prev.filter((x) => x.id !== tempId));
    }
  };

  const openProjectMenu = (t: TriageItem, el: HTMLElement) => {
    openMenu('triProj', el, { id: t.id }, (close) => (
      <>
        {snapshot.projects.length > 0 ? (
          snapshot.projects.map((p) => (
            <PopoverMenuItem
              key={p.id}
              label={p.name}
              checked={t.draft.project === p.id}
              onClick={() => {
                close();
                void dispatchAction('triage.update', {
                  id: t.id,
                  draft: { ...t.draft, project: p.id },
                });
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

  const openPriorityMenu = (t: TriageItem, el: HTMLElement) => {
    openMenu('triPri', el, { id: t.id }, (close) => (
      <>
        {PRIORITIES.map(([k, name]) => (
          <button
            key={k}
            type="button"
            className="menu-item"
            onClick={() => {
              close();
              void dispatchAction('triage.update', {
                id: t.id,
                draft: { ...t.draft, pri: k as IssuePriority },
              });
            }}
          >
            <PriorityIcon pri={k} />
            <span className="grow">{name}</span>
            {t.draft.pri === k && (
              <span className="check">
                <Icon name="check" size="sm" />
              </span>
            )}
          </button>
        ))}
      </>
    ));
  };

  const handleAccept = async (t: TriageItem, status: IssueStatus) => {
    const editedTitle = (titleEdits[t.id] ?? t.draft.title).trim() || t.draft.title;
    const res = await dispatchAction<{ id?: string }>('triage.accept', {
      id: t.id,
      status,
      title: editedTitle,
      draft: { ...t.draft, title: editedTitle },
    });
    const newId = res.data?.id;
    if (res.ok && !res.toast) {
      showToast(
        newId
          ? `已创建 ${newId}，放进${STATUS_NAME[status]}`
          : `已接受，放进${STATUS_NAME[status]}`,
        newId ? { label: '查看', go: `#/tasks/i/${encodeURIComponent(newId)}` } : undefined,
      );
    }
  };

  const handleAcceptAll = async () => {
    const count = snapshot.triage.length;
    if (!count) return;
    const res = await dispatchAction('triage.acceptAll', { status: 'todo' });
    if (res.ok && !res.toast) {
      showToast(`已接受 ${count} 个需求，放进待办`);
    }
  };

  const handleMerge = async (t: TriageItem) => {
    if (!t.draft.dup) return;
    const targetId = t.draft.dup;
    const res = await dispatchAction('triage.merge', {
      id: t.id,
      targetIssueId: targetId,
    });
    if (res.ok && !res.toast) {
      showToast(`已合并到 ${targetId}`, {
        label: '查看',
        go: `#/tasks/i/${encodeURIComponent(targetId)}`,
      });
    }
  };

  const handleIgnore = async (t: TriageItem) => {
    const res = await dispatchAction('triage.dismiss', { id: t.id });
    if (res.ok && !res.toast) {
      showToast('已忽略', {
        label: '撤销',
        onClick: () => {
          void dispatchAction('triage.create', {
            raw: t.raw,
            source: t.source,
            draft: t.draft,
          });
        },
      });
    }
  };

  return (
    <>
      <MainHeader
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={<span className="head-title">收件箱</span>}
        right={
          snapshot.triage.length > 1 ? (
            <button type="button" className="btn" onClick={() => void handleAcceptAll()}>
              全部接受
            </button>
          ) : null
        }
      />
      <div className="main-body scroll">
        <div className="page narrow" style={{ paddingTop: 4 }}>
          <div className="inbox-ask">
            <div className="composer-wrap">
              <div className="composer">
                <textarea
                  rows={2}
                  value={askText}
                  placeholder="提需求：说说你想要什么，AI 会整理成任务放进这里"
                  onChange={(e) => setDraft('ask', e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSubmitAsk();
                    }
                  }}
                />
                <div className="bar">
                  <div className="grow" />
                  <button
                    type="button"
                    className={`send ${askText.trim() ? '' : 'off'}`}
                    aria-label="提交需求"
                    onClick={() => void handleSubmitAsk()}
                  >
                    <Icon name="arrowUp" size="sm" />
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="col" style={{ gap: 14, marginTop: 18 }}>
            {pendingItems.map((p) => (
              <div key={p.id} className="card triage">
                <div className="tri-raw">
                  <span className="who me">我</span>
                  <span className="grow">{p.raw}</span>
                </div>
                <div className="tri-busy">
                  <span className="spinner" />
                  主 Bot 正在整理成任务
                </div>
              </div>
            ))}

            {snapshot.triage.map((t) => {
              const d = t.draft;
              const pr = projById(d.project);
              const dupIssue = d.dup ? issueById(d.dup) : undefined;
              const titleVal = titleEdits[t.id] ?? d.title;

              return (
                <div key={t.id} className="card triage">
                  <div className="tri-raw">
                    <span className="who me">我</span>
                    <span className="grow">「{t.raw}」</span>
                    <span className="muted">{t.source}</span>
                  </div>
                  <div className="tri-draft">
                    <input
                      className="tri-title"
                      value={titleVal}
                      spellCheck={false}
                      onChange={(e) =>
                        setTitleEdits((prev) => ({ ...prev, [t.id]: e.target.value }))
                      }
                      onBlur={() => {
                        const trimmed = titleVal.trim();
                        if (trimmed && trimmed !== d.title) {
                          void dispatchAction('triage.update', {
                            id: t.id,
                            draft: { ...d, title: trimmed },
                          });
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur();
                      }}
                    />
                    <div className="tri-props">
                      <button
                        type="button"
                        className="prop-btn"
                        onClick={(e) => openProjectMenu(t, e.currentTarget)}
                      >
                        <Icon name="folder" size="xs" />
                        {pr.name}
                      </button>
                      <button
                        type="button"
                        className="prop-btn"
                        onClick={(e) => openPriorityMenu(t, e.currentTarget)}
                      >
                        <PriorityIcon pri={d.pri} />
                        {PRI_NAME[d.pri]}
                      </button>
                      <LabelChips labels={d.labels} labelDefs={labelDefs} />
                    </div>
                    <MarkdownText text={d.desc} className="tri-desc" />
                    {d.subs && d.subs.length > 0 && (
                      <div className="tri-subs">
                        {d.subs.map((s, idx) => (
                          <div key={idx}>
                            <StatusIcon status="todo" />
                            <span>{s}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {d.dup && (
                      <div className="tri-dup">
                        <Icon name="alert" size="sm" />
                        <span className="grow">
                          和{' '}
                          <button
                            type="button"
                            className="text-btn"
                            onClick={() => navigate(`#/tasks/i/${encodeURIComponent(d.dup!)}`)}
                          >
                            {d.dup} {dupIssue?.title ?? ''}
                          </button>{' '}
                          可能是同一件事
                        </span>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => void handleMerge(t)}
                        >
                          合并进去
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="tri-foot">
                    <button
                      type="button"
                      className="btn ghost"
                      onClick={() => void handleIgnore(t)}
                    >
                      忽略
                    </button>
                    <div className="grow" />
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void handleAccept(t, 'backlog')}
                    >
                      放进待规划
                    </button>
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() => void handleAccept(t, 'todo')}
                    >
                      接受，放进待办
                    </button>
                  </div>
                </div>
              );
            })}

            {pendingItems.length === 0 && snapshot.triage.length === 0 && (
              <div className="empty">
                <div className="serif">收件箱是空的</div>
                新需求会先在这里，由你决定要不要做
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
};
