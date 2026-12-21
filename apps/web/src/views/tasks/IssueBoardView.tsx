import React, { useMemo, useState } from 'react';
import type { Issue, IssuePriority, IssueStatus, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import {
  MainHeader,
  PopoverMenuItem,
  SelectButton,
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
  whoName,
  WhoAvatar,
} from './shared';

export type TaskScope = 'all' | 'mine' | 'ai' | 'proj';

export interface IssueBoardViewProps {
  scope: TaskScope;
  projectId?: string;
  snapshot: WorkspaceSnapshot;
}

export const IssueBoardView: React.FC<IssueBoardViewProps> = ({
  scope,
  projectId,
  snapshot,
}) => {
  const {
    boardView,
    setBoardView,
    openKeys,
    toggleOpenKey,
    navigate,
    openModal,
    openMenu,
    dispatchAction,
    showToast,
    vendors,
    models,
    mobileListOpen,
    setMobileListOpen,
  } = useApp();

  const [filterPri, setFilterPri] = useState<IssuePriority | null>(null);
  const [filterLabel, setFilterLabel] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropStatus, setDropStatus] = useState<IssueStatus | null>(null);

  const labelDefs =
    Object.keys(snapshot.issueLabels ?? {}).length > 0
      ? snapshot.issueLabels
      : DEFAULT_ISSUE_LABELS;

  const projById = (id: string) =>
    snapshot.projects.find((p) => p.id === id) ?? {
      id,
      name: id === 'default' ? '默认项目' : id,
    };

  const threadById = (id?: string) =>
    id ? snapshot.threads.find((t) => t.id === id) : undefined;

  const filteredIssues = useMemo(() => {
    let xs = snapshot.issues;
    if (scope === 'mine') xs = xs.filter((i) => i.who === 'me');
    if (scope === 'ai')
      xs = xs.filter((i) => i.who && i.who !== 'me' && i.status !== 'done' && i.status !== 'canceled');
    if (scope === 'proj' && projectId) xs = xs.filter((i) => i.project === projectId);
    if (filterPri !== null) xs = xs.filter((i) => i.pri === filterPri);
    if (filterLabel) xs = xs.filter((i) => i.labels.includes(filterLabel));
    return xs;
  }, [snapshot.issues, scope, projectId, filterPri, filterLabel]);

  const title =
    scope === 'mine'
      ? '我的任务'
      : scope === 'ai'
        ? 'AI 正在做'
        : scope === 'proj' && projectId
          ? projById(projectId).name
          : '全部任务';

  const filterSummary = [
    filterPri !== null ? PRI_NAME[filterPri] : null,
    filterLabel ? (labelDefs[filterLabel]?.name ?? filterLabel) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const showProj = scope !== 'proj';

  const updateIssueStatus = async (issue: Issue, nextStatus: IssueStatus) => {
    if (issue.status === nextStatus) return;
    const res = await dispatchAction('issue.update', { id: issue.id, status: nextStatus });
    if (res.ok && !res.toast) {
      showToast(`${issue.id} → ${STATUS_NAME[nextStatus]}`);
    }
  };

  const openStatusMenu = (issue: Issue, anchor: HTMLElement | { x: number; y: number }) => {
    openMenu('issueStatus', anchor, { id: issue.id }, (close) => (
      <>
        {ISSUE_STATUSES.map(([st, label]) => (
          <button
            key={st}
            type="button"
            className="menu-item"
            onClick={() => {
              close();
              void updateIssueStatus(issue, st);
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

  const openPriMenu = (issue: Issue, anchor: HTMLElement | { x: number; y: number }) => {
    openMenu('issuePri', anchor, { id: issue.id }, (close) => (
      <>
        {PRIORITIES.map(([p, label]) => (
          <button
            key={p}
            type="button"
            className="menu-item"
            onClick={() => {
              close();
              void dispatchAction('issue.update', { id: issue.id, pri: p });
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

  const openWhoMenu = (issue: Issue, anchor: HTMLElement | { x: number; y: number }) => {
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

  const openLabelMenu = (issue: Issue, anchor: HTMLElement | { x: number; y: number }) => {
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

  const handleRunIssue = async (issue: Issue) => {
    const defaultModel = models.some((m) => m.id === 'sonnet')
      ? 'sonnet'
      : (models[0]?.id ?? 'sonnet');
    const model = issue.who && issue.who !== 'me' ? issue.who : defaultModel;
    const res = await dispatchAction<{ threadId?: string }>('issue.run', {
      id: issue.id,
      model,
    });
    if (res.ok && !res.toast) {
      const tid = res.data?.threadId;
      showToast(
        `${whoName(model, models)} 开始执行 ${issue.id}`,
        tid ? { label: '查看线程', go: `#/task/${encodeURIComponent(tid)}` } : undefined,
      );
    }
  };

  const openIssueContextMenu = (issue: Issue, e: React.MouseEvent) => {
    e.preventDefault();
    const pt = { x: e.clientX, y: e.clientY };
    openMenu('issueCtx', pt, { id: issue.id }, (close) => (
      <>
        <PopoverMenuItem
          icon="external"
          label="打开"
          onClick={() => {
            close();
            navigate(`#/tasks/i/${encodeURIComponent(issue.id)}`);
          }}
        />
        <PopoverMenuItem
          icon="target"
          label="设置状态…"
          onClick={() => openStatusMenu(issue, pt)}
        />
        <PopoverMenuItem
          icon="flag"
          label="设置优先级…"
          onClick={() => openPriMenu(issue, pt)}
        />
        <PopoverMenuItem
          icon="user"
          label="指派给…"
          onClick={() => openWhoMenu(issue, pt)}
        />
        <PopoverMenuItem
          icon="tag"
          label="标签…"
          onClick={() => openLabelMenu(issue, pt)}
        />
        {!issue.thread && issue.status !== 'done' && issue.status !== 'canceled' && (
          <PopoverMenuItem
            icon="play"
            label="交给 AI 执行"
            onClick={() => {
              close();
              void handleRunIssue(issue);
            }}
          />
        )}
        <div className="menu-sep" />
        <PopoverMenuItem
          icon="copy"
          label="复制 ID"
          onClick={() => {
            close();
            navigator.clipboard?.writeText(issue.id).catch(() => {});
            showToast(`已复制 ${issue.id}`);
          }}
        />
        <PopoverMenuItem
          icon="trash"
          label="删除"
          danger
          onClick={() => {
            close();
            void dispatchAction('issue.delete', { id: issue.id });
          }}
        />
      </>
    ));
  };

  const openFilterMenu = (el: HTMLElement) => {
    openMenu('taskFilter', el, undefined, (close) => (
      <>
        <div className="menu-label">优先级</div>
        {PRIORITIES.map(([k, name]) => (
          <button
            key={k}
            type="button"
            className="menu-item"
            onClick={() => {
              setFilterPri((cur) => (cur === k ? null : k));
              close();
            }}
          >
            <PriorityIcon pri={k} />
            <span className="grow">{name}</span>
            {filterPri === k && (
              <span className="check">
                <Icon name="check" size="sm" />
              </span>
            )}
          </button>
        ))}
        <div className="menu-sep" />
        <div className="menu-label">标签</div>
        {Object.values(labelDefs).map((def) => (
          <button
            key={def.id}
            type="button"
            className="menu-item"
            onClick={() => {
              setFilterLabel((cur) => (cur === def.id ? null : def.id));
              close();
            }}
          >
            <i className="lbl-dot" style={{ background: def.color }} />
            <span className="grow">{def.name}</span>
            {filterLabel === def.id && (
              <span className="check">
                <Icon name="check" size="sm" />
              </span>
            )}
          </button>
        ))}
        {(filterPri !== null || filterLabel) && (
          <>
            <div className="menu-sep" />
            <PopoverMenuItem
              icon="x"
              label="清除筛选"
              onClick={() => {
                setFilterPri(null);
                setFilterLabel(null);
                close();
              }}
            />
          </>
        )}
      </>
    ));
  };

  const handleDragStart = (issueId: string, e: React.DragEvent) => {
    setDraggingId(issueId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', issueId);
  };

  const handleDragEnd = () => {
    setDraggingId(null);
    setDropStatus(null);
  };

  const handleDropOnStatus = (st: IssueStatus, e: React.DragEvent) => {
    e.preventDefault();
    const id = draggingId || e.dataTransfer.getData('text/plain');
    setDraggingId(null);
    setDropStatus(null);
    if (!id) return;
    const issue = snapshot.issues.find((x) => x.id === id);
    if (issue && issue.status !== st) {
      void updateIssueStatus(issue, st);
    }
  };

  const renderListView = () => {
    const groups = ISSUE_STATUSES.map(([st, name]) => {
      const items = filteredIssues
        .filter((i) => i.status === st)
        .sort((a, b) => (a.pri || 9) - (b.pri || 9));
      return { st, name, items };
    }).filter((g) => g.items.length > 0);

    if (groups.length === 0) {
      const hasFilter = filterPri !== null || Boolean(filterLabel);
      return (
        <div className="empty" style={{ paddingTop: '14vh' }}>
          <div className="serif">{hasFilter ? '没有符合筛选条件的任务' : '还没有任务'}</div>
          <p>
            {hasFilter
              ? '调整或清除当前筛选条件即可查看其他任务。'
              : '按 C 或点击下方按钮创建任务，也可以先在收件箱里写下需求。'}
          </p>
          <div className="row" style={{ justifyContent: 'center', gap: 8 }}>
            {hasFilter ? (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setFilterPri(null);
                  setFilterLabel(null);
                }}
              >
                清除筛选
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() =>
                    openModal('newIssue', {
                      project: scope === 'proj' ? projectId : undefined,
                    })
                  }
                >
                  <Icon name="plus" size="sm" />
                  新建任务
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => navigate('#/tasks/inbox')}
                >
                  <Icon name="inbox" size="sm" />
                  去收件箱提需求
                </button>
              </>
            )}
          </div>
        </div>
      );
    }

    return (
      <div className="iss-list">
        {groups.map(({ st, name, items }) => {
          const foldKey = `grp-${st}`;
          const defaultFolded = st === 'done' || st === 'canceled';
          // openKeys stores `true` when toggled from default; match Prototype's `folded = S.open[key] ?? default`
          const folded = openKeys[foldKey] ?? defaultFolded;
          return (
            <div
              key={st}
              className={`iss-group ${dropStatus === st ? 'drop-on' : ''}`}
              onDragOver={(e) => {
                if (!draggingId) return;
                e.preventDefault();
                if (dropStatus !== st) setDropStatus(st);
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setDropStatus((cur) => (cur === st ? null : cur));
                }
              }}
              onDrop={(e) => handleDropOnStatus(st, e)}
            >
              <button
                type="button"
                className="iss-group-head"
                onClick={() => toggleOpenKey(foldKey, defaultFolded)}
              >
                <Icon name={folded ? 'right' : 'down'} size="xs" />
                <StatusIcon status={st} />
                <b>{name}</b>
                <span className="muted">{items.length}</span>
                <span className="grow" />
                <span
                  className="icon-btn sm"
                  role="button"
                  tabIndex={0}
                  data-tip={`在「${name}」里新建`}
                  onClick={(e) => {
                    e.stopPropagation();
                    openModal('newIssue', {
                      status: st,
                      project: scope === 'proj' ? projectId : undefined,
                    });
                  }}
                >
                  <Icon name="plus" size="sm" />
                </span>
              </button>

              {!folded &&
                items.map((issue) => {
                  const th = threadById(issue.thread);
                  const live = th?.status === 'run';
                  return (
                    <div
                      key={issue.id}
                      className={`iss-row ${draggingId === issue.id ? 'dragging' : ''}`}
                      draggable
                      onDragStart={(e) => handleDragStart(issue.id, e)}
                      onDragEnd={handleDragEnd}
                      onClick={() => navigate(`#/tasks/i/${encodeURIComponent(issue.id)}`)}
                      onContextMenu={(e) => openIssueContextMenu(issue, e)}
                    >
                      <button
                        type="button"
                        className="iss-pri"
                        data-tip={`优先级：${PRI_NAME[issue.pri]}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          openPriMenu(issue, e.currentTarget);
                        }}
                      >
                        <PriorityIcon pri={issue.pri} />
                      </button>
                      <span className="iss-id num">{issue.id}</span>
                      <button
                        type="button"
                        className="iss-st"
                        data-tip={STATUS_NAME[issue.status]}
                        onClick={(e) => {
                          e.stopPropagation();
                          openStatusMenu(issue, e.currentTarget);
                        }}
                      >
                        <StatusIcon status={issue.status} />
                      </button>
                      <span className="iss-title ellipsis">{issue.title}</span>
                      <span className="grow" />
                      {live && (
                        <span
                          className="iss-live"
                          data-tip={`${whoName(issue.who, models)} 正在执行 ${issue.thread}`}
                        >
                          <span className="spinner" />
                        </span>
                      )}
                      <span className="iss-labels">
                        <LabelChips labels={issue.labels} labelDefs={labelDefs} />
                      </span>
                      {showProj && (
                        <span className="iss-proj ellipsis">{projById(issue.project).name}</span>
                      )}
                      <span className="iss-date muted">{issue.updated}</span>
                      <WhoAvatar who={issue.who} models={models} />
                    </div>
                  );
                })}
            </div>
          );
        })}
      </div>
    );
  };

  const renderBoardView = () => (
    <div className="board">
      {ISSUE_STATUSES.filter(([st]) => st !== 'canceled').map(([st, name]) => {
        const items = filteredIssues
          .filter((i) => i.status === st)
          .sort((a, b) => (a.pri || 9) - (b.pri || 9));
        return (
          <div
            key={st}
            className={`b-col ${dropStatus === st ? 'drop-on' : ''}`}
            onDragOver={(e) => {
              if (!draggingId) return;
              e.preventDefault();
              if (dropStatus !== st) setDropStatus(st);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setDropStatus((cur) => (cur === st ? null : cur));
              }
            }}
            onDrop={(e) => handleDropOnStatus(st, e)}
          >
            <div className="b-col-head">
              <StatusIcon status={st} />
              <b>{name}</b>
              <span className="muted">{items.length}</span>
              <span className="grow" />
              <button
                type="button"
                className="icon-btn sm"
                data-tip="新建"
                onClick={() =>
                  openModal('newIssue', {
                    status: st,
                    project: scope === 'proj' ? projectId : undefined,
                  })
                }
              >
                <Icon name="plus" size="sm" />
              </button>
            </div>
            <div className="b-cards">
              {items.map((issue) => {
                const th = threadById(issue.thread);
                const live = th?.status === 'run';
                return (
                  <div
                    key={issue.id}
                    className={`b-card ${draggingId === issue.id ? 'dragging' : ''}`}
                    draggable
                    onDragStart={(e) => handleDragStart(issue.id, e)}
                    onDragEnd={handleDragEnd}
                    onClick={() => navigate(`#/tasks/i/${encodeURIComponent(issue.id)}`)}
                    onContextMenu={(e) => openIssueContextMenu(issue, e)}
                  >
                    <div className="row">
                      <span className="iss-id num">{issue.id}</span>
                      <span className="grow" />
                      {live && <span className="spinner" />}
                      <WhoAvatar who={issue.who} models={models} />
                    </div>
                    <div className="b-title">{issue.title}</div>
                    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      <PriorityIcon pri={issue.pri} />
                      <LabelChips labels={issue.labels} labelDefs={labelDefs} />
                      {showProj && <span className="lbl-chip">{projById(issue.project).name}</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <>
      <MainHeader
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={
          <>
            <span className="head-title">{title}</span>
            <div className="seg" style={{ marginLeft: 8 }}>
              <button
                type="button"
                className={boardView === 'list' ? 'on' : ''}
                onClick={() => setBoardView('list')}
              >
                <Icon name="list" size="xs" />
                列表
              </button>
              <button
                type="button"
                className={boardView === 'board' ? 'on' : ''}
                onClick={() => setBoardView('board')}
              >
                <Icon name="kanban" size="xs" />
                看板
              </button>
            </div>
            <SelectButton
              label={filterSummary ? `筛选：${filterSummary}` : '筛选'}
              boxed={Boolean(filterSummary)}
              className={filterSummary ? 'on-filter' : ''}
              onClick={(e) => openFilterMenu(e.currentTarget)}
            />
          </>
        }
        right={
          <button
            type="button"
            className="btn primary"
            data-tip="新建任务 C"
            onClick={() =>
              openModal('newIssue', {
                project: scope === 'proj' ? projectId : undefined,
              })
            }
          >
            <Icon name="plus" size="sm" />
            新建任务
          </button>
        }
      />
      <div className={`main-body scroll ${boardView === 'board' ? 'board-wrap' : ''}`}>
        {boardView === 'board' ? renderBoardView() : renderListView()}
      </div>
    </>
  );
};
