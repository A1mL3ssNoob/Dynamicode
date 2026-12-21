import React from 'react';
import type { WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon, type IconName } from '../../components/Icons';
import { useApp } from '../../store/AppContext';

export interface TasksSidebarProps {
  active: string | null;
  snapshot: WorkspaceSnapshot;
}

export const TasksSidebar: React.FC<TasksSidebarProps> = ({ active, snapshot }) => {
  const { navigate, openModal } = useApp();

  const openIssues = snapshot.issues.filter(
    (i) => i.status !== 'done' && i.status !== 'canceled',
  );
  const mineCount = openIssues.filter((i) => i.who === 'me').length;
  const allCount = openIssues.length;
  const aiCount = openIssues.filter((i) => i.who && i.who !== 'me').length;
  const activeSchedules = snapshot.schedules.filter((x) => x.on).length;

  const renderItem = (
    key: string,
    href: string,
    icon: IconName,
    label: string,
    count: number,
    strong = false,
  ) => (
    <button
      key={key}
      type="button"
      className={`item ${active === key ? 'on' : ''}`}
      onClick={() => navigate(href)}
    >
      <span className="ic">
        <Icon name={icon} size="sm" />
      </span>
      <span className="grow ellipsis">{label}</span>
      {count > 0 && <span className={strong ? 'need-n' : 'tail'}>{count}</span>}
    </button>
  );

  return (
    <>
      <div className="list-head">
        <div className="list-title">任务</div>
        <button
          type="button"
          className="icon-btn"
          data-tip="新建任务 C"
          onClick={() => openModal('newIssue')}
        >
          <Icon name="edit" />
        </button>
      </div>
      <div className="list-body scroll">
        {renderItem('inbox', '#/tasks/inbox', 'inbox', '收件箱', snapshot.triage.length, true)}
        {renderItem('mine', '#/tasks/mine', 'user', '我的任务', mineCount)}
        {renderItem('all', '#/tasks', 'kanban', '全部任务', allCount)}
        {renderItem('ai', '#/tasks/ai', 'sparkles', 'AI 正在做', aiCount)}
        {renderItem('schedule', '#/tasks/schedule', 'clock', '定时任务', activeSchedules)}

        <div className="list-section">项目</div>
        {snapshot.projects.length > 0 ? (
          snapshot.projects.map((p) => {
            const projCount = openIssues.filter((i) => i.project === p.id).length;
            return renderItem(
              `proj-${p.id}`,
              `#/tasks/proj/${encodeURIComponent(p.id)}`,
              'folder',
              p.name,
              projCount,
            );
          })
        ) : (
          <button
            type="button"
            className="item"
            onClick={() => openModal('newProject', { from: 'tasks' })}
          >
            <span className="ic">
              <Icon name="plus" size="sm" />
            </span>
            <span className="grow muted">新建项目</span>
          </button>
        )}
      </div>
    </>
  );
};
