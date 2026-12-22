import React, { useMemo } from 'react';
import { DynamicLogo, Icon, type IconName } from './Icons';
import {
  HeaderToast,
  PopoverMenu,
  PopoverMenuItem,
  TooltipLayer,
} from './Primitives';
import { GlobalModals } from './GlobalModals';
import { useApp } from '../store/AppContext';
import { getRegisteredMenu } from '../views/registry';
import type { RailSection } from '../types/view-context';
import { getOpenChannelId } from '../utils/unread';

interface RailItem {
  id: RailSection;
  label: string;
  icon: IconName;
  hash: string;
}

/**
 * Exact 5-item left icon rail per Prototype/README.md & docs/00-design-principles.md §5.3:
 * 对话、任务、会话、审查、原型 (+ bottom 设置 & 账号).
 */
const RAIL_ITEMS: RailItem[] = [
  { id: 'chat', label: '对话', icon: 'chat', hash: '#/chat' },
  { id: 'tasks', label: '任务', icon: 'kanban', hash: '#/tasks' },
  { id: 'sessions', label: '会话', icon: 'sessions', hash: '#/sessions' },
  { id: 'review', label: '审查', icon: 'review', hash: '#/review' },
  { id: 'proto', label: '原型', icon: 'proto', hash: '#/proto' },
];

export interface AppShellProps {
  activeRail: RailSection;
  list?: React.ReactNode;
  main: React.ReactNode;
  right?: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({
  activeRail,
  list,
  main,
  right,
}) => {
  const ctx = useApp();
  const {
    snapshot,
    connectionStatus,
    navigate,
    theme,
    setTheme,
    menu,
    openMenu,
    closeMenu,
    openModal,
    toast,
    dismissToast,
    resetWorkspace,
    mobileListOpen,
    setMobileListOpen,
  } = ctx;

  // Corner red badges matching Prototype/app/core.js `rail()`
  const badges = useMemo(() => {
    const openChannelId = snapshot ? getOpenChannelId(ctx.route, snapshot) : null;
    const chatUnread = (snapshot?.channels ?? []).reduce(
      (sum, c) => sum + (c.archived || c.id === openChannelId ? 0 : c.unread || 0),
      0,
    );
    // Sessions waiting for the user already have a card in chat; on the sessions page the list
    // itself shows what is unread
    const sessionUnread =
      ctx.route.a === 'sessions'
        ? 0
        : (snapshot?.sessions ?? []).filter(
            (s) => s.unread && !s.archived && s.status !== 'wait',
          ).length;
    const triageCount = snapshot?.triage?.length ?? 0;

    const reviews = Object.values(snapshot?.reviews ?? {});
    const blockLevel = snapshot?.settings?.review?.block ?? 'P1';
    const blockingSevs =
      blockLevel === 'P0' ? ['P0'] : blockLevel === 'P2' ? ['P0', 'P1', 'P2'] : ['P0', 'P1'];
    const pendingApproveReviews = new Set(
      (snapshot?.asks ?? [])
        .filter((a) => {
          if (a.kind !== 'merge' || !a.review) return false;
          const ap = snapshot?.approvals?.[a.id];
          return !ap || ap.state === 'pending';
        })
        .map((a) => a.review),
    );
    const reviewNeedCount = reviews.filter((r) => {
      if (r.state === 'merged' || r.state === 'run') return false;
      const hasBlocking = r.findings.some(
        (f) => blockingSevs.includes(f.sev) && f.state === 'open',
      );
      if (hasBlocking) return true;
      return pendingApproveReviews.has(r.pr);
    }).length;

    const release = snapshot?.release;
    const hasUpdate = Boolean(
      release?.availableVersion &&
        (release.availableVersion !== release.currentVersion ||
          (release.availableTag &&
            ctx.desktopConfig?.buildTag &&
            release.availableTag !== ctx.desktopConfig.buildTag)),
    );

    return {
      chat: chatUnread,
      sessions: sessionUnread,
      tasks: triageCount,
      review: reviewNeedCount,
      hasUpdate,
    };
  }, [snapshot, ctx.route, ctx.desktopConfig?.buildTag]);

  const handleToastAction = () => {
    const act = toast?.action;
    dismissToast();
    if (act?.onClick) act.onClick();
    else if (act?.go) navigate(act.go);
  };

  const openAccountMenu = (el: HTMLElement) => {
    openMenu('me', el, undefined, (close) => (
      <>
        <div className="menu-label">本机账号 · Owner</div>
        <PopoverMenuItem
          icon="user"
          label="账号与订阅"
          onClick={() => {
            close();
            navigate('#/settings/account');
          }}
        />
        <PopoverMenuItem
          icon={theme === 'dark' ? 'sun' : 'moon'}
          label={theme === 'dark' ? '切到浅色' : '切到深色'}
          onClick={() => {
            setTheme(theme === 'dark' ? 'light' : 'dark');
            close();
          }}
        />
        <PopoverMenuItem
          icon="keyboard"
          label="快捷键"
          sub="Ctrl /"
          onClick={() => {
            close();
            openModal('keys');
          }}
        />
        <PopoverMenuItem
          icon="server"
          label="运行模式与多机连接"
          onClick={() => {
            close();
            openModal('hubConfig');
          }}
        />
        <div className="menu-sep" />
        <PopoverMenuItem
          icon="trash"
          label="清空工作区数据"
          danger
          onClick={() => {
            close();
            void resetWorkspace();
          }}
        />
      </>
    ));
  };

  // Resolve active popover menu content
  const menuContent = (() => {
    if (!menu) return null;
    if (menu.render) return menu.render(closeMenu);
    const custom = getRegisteredMenu(menu.kind);
    if (custom) return custom(menu, ctx);
    return null;
  })();

  const connLabel =
    connectionStatus === 'connected'
      ? ctx.desktopConfig?.mode === 'remote'
        ? '已连接远程主节点'
        : '本机引擎已连接'
      : connectionStatus === 'connecting'
        ? '正在连接 Dynamicode 引擎…'
        : connectionStatus === 'reconnecting'
          ? '正在重连 Dynamicode 引擎…'
          : 'Dynamicode 引擎离线';

  return (
    <>
      <div className="app">
        <nav className="rail" aria-label="主导航">
          <button
            type="button"
            className="logo"
            data-tip="Dynamicode"
            onClick={() => navigate('#/chat')}
          >
            <DynamicLogo />
          </button>

          {RAIL_ITEMS.map((item) => {
            const count =
              item.id === 'chat'
                ? badges.chat
                : item.id === 'sessions'
                  ? badges.sessions
                  : item.id === 'tasks'
                    ? badges.tasks
                    : item.id === 'review'
                      ? badges.review
                      : 0;
            return (
              <button
                key={item.id}
                type="button"
                className={`rail-btn ${activeRail === item.id ? 'on' : ''}`}
                data-tip={item.label}
                aria-label={item.label}
                onClick={() => navigate(item.hash)}
              >
                <Icon name={item.icon} size="lg" />
                {count > 0 && <span className="dot-badge">{count}</span>}
              </button>
            );
          })}

          <div className="rail-spacer" />

          <button
            type="button"
            className={`conn-dot ${connectionStatus}`}
            data-tip={`${connLabel}（点击配置）`}
            aria-label={connLabel}
            onClick={() => openModal('hubConfig')}
          />

          <button
            type="button"
            className={`rail-btn ${activeRail === 'settings' ? 'on' : ''}`}
            data-tip={badges.hasUpdate ? '发现新版本 · 点击更新' : '设置'}
            aria-label={badges.hasUpdate ? '设置（发现新版本）' : '设置'}
            onClick={() => navigate(badges.hasUpdate ? '#/settings/release' : '#/settings')}
          >
            <Icon name="settings" size="lg" />
            {badges.hasUpdate && (
              <span
                className="dot-badge"
                data-tip="发现新版本 · 点击更新"
                style={{
                  top: 3,
                  right: 3,
                  width: 9,
                  minWidth: 9,
                  height: 9,
                  padding: 0,
                  background: 'var(--accent)',
                }}
              />
            )}
          </button>

          <button
            type="button"
            className="me"
            data-tip="账号"
            aria-label="账号"
            onClick={(e) => openAccountMenu(e.currentTarget)}
          >
            我
          </button>
        </nav>

        {list && mobileListOpen && (
          <div className="mobile-scrim" onClick={() => setMobileListOpen(false)} />
        )}

        {list && (
          <aside className={`list ${mobileListOpen ? 'mobile-open' : ''}`}>
            {list}
          </aside>
        )}

        <main className="main">{main}</main>

        {right && <aside className="right enter">{right}</aside>}
      </div>

      <HeaderToast toast={toast} onAction={handleToastAction} />

      <PopoverMenu open={Boolean(menu && menuContent)} anchor={menu?.anchor ?? null} onClose={closeMenu}>
        {menuContent}
      </PopoverMenu>

      <GlobalModals />
      <TooltipLayer />
    </>
  );
};
