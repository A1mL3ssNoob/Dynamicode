import React from 'react';
import type { RegisteredView } from '../registry';
import { registerView } from '../registry';
import { getSessionById } from '../chat/chatHelpers';
import { NewSessionView } from './NewSessionView';
import { SessionDetailView } from './SessionDetailView';
import { getDefaultSessionId, getSessionUiState } from './sessionHelpers';
import { registerSessionModalsAndMenus } from './SessionModalsAndMenus';
import { SessionSidebar } from './SessionSidebar';

registerSessionModalsAndMenus();

export const sessionsView: RegisteredView = {
  id: 'sessions',
  rail: 'sessions',
  title: '会话',
  render: ({ route, snapshot }) => {
    const isNew = route.b === 'new';
    const activeSid = isNew
      ? null
      : route.b && getSessionById(route.b, snapshot)
        ? route.b
        : (getDefaultSessionId(snapshot, getSessionUiState().justReadId) ?? null);

    return {
      rail: 'sessions',
      list: <SessionSidebar activeSessionId={activeSid} snapshot={snapshot} />,
      main: isNew ? (
        <NewSessionView snapshot={snapshot} />
      ) : (
        <SessionDetailView sessionId={activeSid ?? undefined} snapshot={snapshot} />
      ),
    };
  },
};

registerView('sessions', sessionsView);
export default sessionsView;
