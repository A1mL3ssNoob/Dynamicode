import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, type IconName } from './Icons';
import { ModalShell } from './Primitives';
import { useApp } from '../store/AppContext';
import { exportTrace } from '../utils/trace';

interface PaletteEntry {
  id: string;
  group: string;
  label: string;
  icon: IconName;
  sub?: string;
  hash?: string;
  action?: () => void;
}

export const CommandPalette: React.FC = () => {
  const {
    snapshot,
    modal,
    closeModal,
    navigate,
    openModal,
    theme,
    setTheme,
    getModelName,
    showToast,
  } = useApp();

  const open = modal?.type === 'palette';
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  const items = useMemo<PaletteEntry[]>(() => {
    const pages: PaletteEntry[] = [
      { id: 'pg-chat', group: '页面', label: '对话', icon: 'chat', hash: '#/chat' },
      { id: 'pg-tasks', group: '页面', label: '任务', icon: 'kanban', hash: '#/tasks' },
      { id: 'pg-inbox', group: '页面', label: '需求收件箱', icon: 'inbox', hash: '#/tasks/inbox' },
      { id: 'pg-sched', group: '页面', label: '定时任务', icon: 'clock', hash: '#/tasks/schedule' },
      { id: 'pg-sessions', group: '页面', label: '会话', icon: 'sessions', hash: '#/sessions' },
      { id: 'pg-new-sess', group: '页面', label: '新建会话', icon: 'plus', hash: '#/sessions/new' },
      { id: 'pg-review', group: '页面', label: '审查', icon: 'review', hash: '#/review' },
      { id: 'pg-proto', group: '页面', label: '原型', icon: 'proto', hash: '#/proto' },
      { id: 'pg-ds', group: '页面', label: '设计规范', icon: 'palette', hash: '#/proto/ds' },
      { id: 'pg-devices', group: '页面', label: '设备', icon: 'monitor', hash: '#/devices' },
      { id: 'pg-ints', group: '页面', label: '集成', icon: 'blocks', hash: '#/integrations' },
      { id: 'pg-usage-log', group: '页面', label: '请求日志', icon: 'list', hash: '#/usage/log' },
      { id: 'pg-usage-quota', group: '页面', label: '订阅额度', icon: 'gauge', hash: '#/usage/quota' },
      { id: 'pg-settings', group: '页面', label: '设置', icon: 'settings', hash: '#/settings' },
      { id: 'pg-route', group: '页面', label: '模型与路由', icon: 'route', hash: '#/settings/route' },
      { id: 'pg-bench', group: '页面', label: '模型评测', icon: 'target', hash: '#/settings/bench' },
      { id: 'pg-release', group: '页面', label: '版本与更新', icon: 'refresh', hash: '#/settings/release' },
    ];

    const channels: PaletteEntry[] = (snapshot?.channels ?? [])
      .filter((c) => !c.archived)
      .map((c) => ({
        id: `ch-${c.id}`,
        group: '对话',
        label: c.name,
        icon: c.kind === 'bot' ? 'bot' : 'hash',
        hash: `#/chat/${encodeURIComponent(c.id)}`,
      }));

    const threads: PaletteEntry[] = (snapshot?.threads ?? [])
      .filter((t) => !t.archived)
      .map((t) => ({
        id: `th-${t.id}`,
        group: '线程',
        label: `${t.id} ${t.title}`,
        icon: 'fork',
        sub: t.model ? getModelName(t.model) : undefined,
        hash: `#/task/${encodeURIComponent(t.id)}`,
      }));

    const sessions: PaletteEntry[] = (snapshot?.sessions ?? [])
      .filter((s) => !s.archived)
      .map((s) => ({
        id: `sess-${s.id}`,
        group: '会话',
        label: s.title,
        icon: 'sessions',
        sub: getModelName(s.model),
        hash: `#/sessions/${encodeURIComponent(s.id)}`,
      }));

    const reviews: PaletteEntry[] = Object.values(snapshot?.reviews ?? {}).map((r) => ({
      id: `rv-${r.pr}`,
      group: '审查',
      label: `PR #${r.pr} ${r.title}`,
      icon: 'review',
      sub: r.state === 'merged' ? '已合并' : r.verdict === 'block' ? '不建议合并' : '可以合并',
      hash: `#/review/${r.pr}`,
    }));

    const issues: PaletteEntry[] = (snapshot?.issues ?? []).map((x) => ({
      id: `iss-${x.id}`,
      group: '任务',
      label: x.title,
      icon: 'kanban',
      sub: x.id,
      hash: `#/tasks/i/${encodeURIComponent(x.id)}`,
    }));

    const protoPages: PaletteEntry[] = (snapshot?.protoPages ?? []).map((p) => ({
      id: `proto-${p.id}`,
      group: '原型页面',
      label: p.name,
      icon: 'proto',
      sub: p.ver,
      hash: `#/proto/p/${encodeURIComponent(p.id)}`,
    }));

    const devices: PaletteEntry[] = (snapshot?.devices ?? []).map((d) => ({
      id: `dev-${d.id}`,
      group: '设备',
      label: d.name,
      icon: (d.icon as IconName) || 'monitor',
      sub: d.role,
      hash: `#/devices/${encodeURIComponent(d.id)}`,
    }));

    const actions: PaletteEntry[] = [
      {
        id: 'act-ch',
        group: '操作',
        label: '新建频道',
        icon: 'hash',
        action: () => openModal('newChannel'),
      },
      {
        id: 'act-proj',
        group: '操作',
        label: '新建项目',
        icon: 'folder',
        action: () => openModal('newProject', { from: 'chat' }),
      },
      {
        id: 'act-sched',
        group: '操作',
        label: '新建定时任务',
        icon: 'clock',
        action: () => openModal('newSchedule'),
      },
      {
        id: 'act-sess',
        group: '操作',
        label: '新建会话',
        icon: 'plus',
        hash: '#/sessions/new',
      },
      {
        id: 'act-issue',
        group: '操作',
        label: '新建任务',
        icon: 'plus',
        action: () => openModal('newIssue'),
      },
      {
        id: 'act-theme',
        group: '操作',
        label: theme === 'dark' ? '切换到浅色模式' : '切换到深色模式',
        icon: theme === 'dark' ? 'sun' : 'moon',
        action: () => setTheme(theme === 'dark' ? 'light' : 'dark'),
      },
      {
        id: 'act-trace',
        group: '操作',
        label: '导出使用轨迹',
        icon: 'download',
        action: () => void exportTrace().then(showToast),
      },
      {
        id: 'act-keys',
        group: '操作',
        label: '查看快捷键',
        icon: 'keyboard',
        sub: 'Ctrl /',
        action: () => openModal('keys'),
      },
    ];

    const all = [
      ...pages,
      ...threads,
      ...sessions,
      ...channels,
      ...reviews,
      ...issues,
      ...protoPages,
      ...devices,
      ...actions,
    ];

    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter((item) =>
      `${item.label} ${item.sub ?? ''} ${item.group}`.toLowerCase().includes(q),
    );
  }, [snapshot, query, theme, setTheme, openModal, getModelName, showToast]);

  const clampedIndex = Math.min(activeIndex, Math.max(0, items.length - 1));

  const execute = (entry: PaletteEntry | undefined) => {
    if (!entry) return;
    closeModal();
    if (entry.hash) {
      navigate(entry.hash);
    } else if (entry.action) {
      entry.action();
    }
  };

  if (!open) return null;

  let lastGroup = '';

  return (
    <ModalShell open={open} onClose={closeModal} size="palette">
      <div className="palette-input">
        <Icon name="search" />
        <input
          ref={inputRef}
          value={query}
          placeholder="搜索页面、频道、线程、任务、会话、审查、原型或操作"
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActiveIndex((i) => Math.min(items.length - 1, i + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActiveIndex((i) => Math.max(0, i - 1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              execute(items[clampedIndex]);
            }
          }}
        />
        <span className="kbd">Esc</span>
      </div>
      <div className="palette-list">
        {items.length === 0 ? (
          <div className="empty">没有找到</div>
        ) : (
          items.map((item, idx) => {
            const showGroup = item.group !== lastGroup;
            lastGroup = item.group;
            return (
              <React.Fragment key={item.id}>
                {showGroup && <div className="menu-label">{item.group}</div>}
                <button
                  type="button"
                  className={`menu-item ${idx === clampedIndex ? 'kb' : ''}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => execute(item)}
                >
                  <span className="muted" style={{ display: 'grid' }}>
                    <Icon name={item.icon} size="sm" />
                  </span>
                  <span className="grow ellipsis">{item.label}</span>
                  {item.sub && <span className="sub">{item.sub}</span>}
                </button>
              </React.Fragment>
            );
          })
        )}
      </div>
    </ModalShell>
  );
};
