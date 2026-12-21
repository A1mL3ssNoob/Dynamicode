import React from 'react';
import { registerModal, registerView, type RegisteredView } from '../registry';
import { TasksSidebar } from './TasksSidebar';
import { InboxView } from './InboxView';
import { IssueBoardView } from './IssueBoardView';
import { IssueDetailView } from './IssueDetailView';
import { ScheduleDetailView, ScheduleListView } from './ScheduleView';
import { DeleteScheduleModal, NewIssueModal, NewScheduleModal } from './TaskModals';

const tasksView: RegisteredView = {
  id: 'tasks',
  rail: 'tasks',
  title: '任务',
  render({ route, snapshot }) {
    const sub = route.b;
    const id = route.c;

    // #/tasks/inbox
    if (sub === 'inbox') {
      return {
        rail: 'tasks',
        list: <TasksSidebar active="inbox" snapshot={snapshot} />,
        main: <InboxView snapshot={snapshot} />,
      };
    }

    // #/tasks/schedule or #/tasks/schedules (and detail #/tasks/schedule/<id>)
    if (sub === 'schedule' || sub === 'schedules') {
      const sc = id ? snapshot.schedules.find((x) => x.id === id) : undefined;
      return {
        rail: 'tasks',
        list: <TasksSidebar active="schedule" snapshot={snapshot} />,
        main: sc ? (
          <ScheduleDetailView schedule={sc} snapshot={snapshot} />
        ) : (
          <ScheduleListView snapshot={snapshot} />
        ),
      };
    }

    // #/tasks/i/<id> or #/tasks/issue/<id>
    if (sub === 'i' || sub === 'issue') {
      const issue = id ? snapshot.issues.find((x) => x.id === id) : undefined;
      if (issue) {
        return {
          rail: 'tasks',
          list: <TasksSidebar active={null} snapshot={snapshot} />,
          main: <IssueDetailView issue={issue} snapshot={snapshot} />,
        };
      }
    }

    // #/tasks/mine | #/tasks/ai
    if (sub === 'mine' || sub === 'ai') {
      return {
        rail: 'tasks',
        list: <TasksSidebar active={sub} snapshot={snapshot} />,
        main: <IssueBoardView scope={sub} snapshot={snapshot} />,
      };
    }

    // #/tasks/proj/<id> or #/tasks/project/<id>
    if ((sub === 'proj' || sub === 'project') && id) {
      return {
        rail: 'tasks',
        list: <TasksSidebar active={`proj-${id}`} snapshot={snapshot} />,
        main: <IssueBoardView scope="proj" projectId={id} snapshot={snapshot} />,
      };
    }

    // Default #/tasks (all tasks)
    return {
      rail: 'tasks',
      list: <TasksSidebar active="all" snapshot={snapshot} />,
      main: <IssueBoardView scope="all" snapshot={snapshot} />,
    };
  },
};

registerView('tasks', tasksView);
registerModal('newIssue', (modal, ctx) => <NewIssueModal modal={modal} ctx={ctx} />);
registerModal('newSchedule', (modal, ctx) => <NewScheduleModal modal={modal} ctx={ctx} />);
registerModal('delSchedule', (modal, ctx) => <DeleteScheduleModal modal={modal} ctx={ctx} />);

export default tasksView;
