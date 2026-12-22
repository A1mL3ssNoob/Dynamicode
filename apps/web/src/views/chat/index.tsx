import React, { useLayoutEffect, useRef } from 'react';
import { useApp } from '../../store/AppContext';
import type { RegisteredView, ViewRenderProps } from '../registry';
import { registerViews } from '../registry';
import { BotSettingsView } from './BotSettingsView';
import { registerChatModalsAndMenus } from './ChatModalsAndMenus';
import { ChatRightPanel } from './ChatRightPanel';
import { ChatSidebar } from './ChatSidebar';
import { ChatView } from './ChatView';
import { getChannelById } from './chatHelpers';
import { registerThreadActions } from './ThreadActions';
import { ThreadDetailMain, ThreadDetailRight } from './ThreadDetailView';

registerChatModalsAndMenus();
registerThreadActions();

/**
 * Collapses the host `<aside className="right">` cleanly when the view's right panel is closed,
 * without touching AppShell or violating Rules of Hooks.
 */
const CollapsibleRightSlot: React.FC<{
  panelKey: string;
  children: React.ReactNode;
}> = ({ panelKey, children }) => {
  const { rightPanel } = useApp();
  const isOpen = !!rightPanel[panelKey];
  const markerRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const aside = markerRef.current?.closest('aside.right') as HTMLElement | null;
    if (!aside) return;
    aside.style.display = isOpen ? '' : 'none';
    return () => {
      aside.style.display = '';
    };
  }, [isOpen]);

  return (
    <>
      <span ref={markerRef} style={{ display: 'none' }} />
      {isOpen ? children : null}
    </>
  );
};

const ChatRightSlot: React.FC<ViewRenderProps> = ({ snapshot }) => (
  <CollapsibleRightSlot panelKey="chat">
    <ChatRightPanel snapshot={snapshot} />
  </CollapsibleRightSlot>
);

const TaskRightSlot: React.FC<ViewRenderProps> = ({ route, snapshot }) => (
  <CollapsibleRightSlot panelKey="task">
    <ThreadDetailRight threadId={route.b} snapshot={snapshot} />
  </CollapsibleRightSlot>
);

export const chatView: RegisteredView = {
  id: 'chat',
  rail: 'chat',
  title: '对话',
  render: ({ route, snapshot }) => {
    const activeId =
      route.b && getChannelById(route.b, snapshot) ? route.b : (snapshot.channels[0]?.id ?? 'main');
    return {
      rail: 'chat',
      list: <ChatSidebar activeChannelId={activeId} snapshot={snapshot} />,
      main: <ChatView channelId={activeId} snapshot={snapshot} />,
      right: <ChatRightSlot route={route} snapshot={snapshot} />,
    };
  },
};

export const taskView: RegisteredView = {
  id: 'task',
  rail: 'chat',
  title: '线程',
  render: ({ route, snapshot }) => ({
    rail: 'chat',
    list: <ChatSidebar activeChannelId="main" snapshot={snapshot} />,
    main: <ThreadDetailMain threadId={route.b} snapshot={snapshot} />,
    right: <TaskRightSlot route={route} snapshot={snapshot} />,
  }),
};

export const botView: RegisteredView = {
  id: 'bot',
  rail: 'chat',
  title: 'Bot 设置',
  render: ({ route, snapshot }) => {
    const activeId =
      route.b && getChannelById(route.b, snapshot) ? route.b : (snapshot.channels[0]?.id ?? 'main');
    return {
      rail: 'chat',
      list: <ChatSidebar activeChannelId={activeId} snapshot={snapshot} />,
      main: <BotSettingsView channelId={activeId} snapshot={snapshot} />,
    };
  },
};

export const views: Record<string, RegisteredView> = {
  chat: chatView,
  task: taskView,
  bot: botView,
};

registerViews(views);
export default chatView;
