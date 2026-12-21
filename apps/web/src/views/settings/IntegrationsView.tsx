import React from 'react';
import type { IntegrationItem, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import {
  MainHeader,
  PanelToggleBtn,
  RightPanelHeader,
  ToggleSwitch,
} from '../../components/Primitives';
import { useApp } from '../../store/AppContext';

export interface IntegrationsViewProps {
  snapshot: WorkspaceSnapshot;
  category?: string;
}

type IntegrationTabId = 'all' | 'code-ci' | 'db-monitor' | 'mcp' | 'other';

const INT_TABS: Array<{ id: IntegrationTabId; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'code-ci', label: '代码与 CI' },
  { id: 'db-monitor', label: '数据库与监控' },
  { id: 'mcp', label: 'MCP 服务器' },
  { id: 'other', label: '其他' },
];

const APPROVAL_LEVELS = [
  { l: 'L0', name: '自动执行', text: '只读查询、隔离 worktree 里的本地提交' },
  { l: 'L1', name: '做完告诉我', text: '推送 agent/* 分支、创建 Draft PR' },
  { l: 'L2', name: '先问我', text: '合并到 main、强推、删除分支、对外发布' },
];

function isDbOrMonitor(item: IntegrationItem): boolean {
  const id = item.id.toLowerCase();
  const text = `${item.name} ${item.where.join(' ')}`.toLowerCase();
  return (
    id.includes('postgres') ||
    id.includes('sentry') ||
    id.includes('supabase') ||
    id.includes('datadog') ||
    /postgres|sentry|supabase|datadog|数据库|监控|报错/.test(text)
  );
}

function primaryGroupOf(item: IntegrationItem): Exclude<IntegrationTabId, 'all'> {
  if (item.cat === 'ci' || item.cat === 'cli' || item.id === 'gh-hook') return 'code-ci';
  if (isDbOrMonitor(item)) return 'db-monitor';
  if (item.cat === 'mcp') return 'mcp';
  return 'other';
}

function resolveTab(raw?: string): IntegrationTabId {
  if (!raw) return 'all';
  if (raw === 'code-ci' || raw === 'ci' || raw === 'cli') return 'code-ci';
  if (raw === 'db-monitor') return 'db-monitor';
  if (raw === 'mcp') return 'mcp';
  if (raw === 'other' || raw === 'hook') return 'other';
  return 'all';
}

export const IntegrationsRightPanel: React.FC = () => {
  const { navigate, toggleRightPanel } = useApp();

  return (
    <>
      <RightPanelHeader
        title="审批级别"
        onClose={() => toggleRightPanel('integrations')}
      />
      <div className="right-body scroll col" style={{ gap: 10 }}>
        {APPROVAL_LEVELS.map((lv) => (
          <div key={lv.l} className="card pad">
            <div className="row" style={{ marginBottom: 4 }}>
              <span
                className={`tag ${lv.l === 'L2' ? 'del' : lv.l === 'L1' ? 'mod' : ''}`}
                style={{ fontWeight: 600 }}
              >
                {lv.l}
              </span>
              <span style={{ fontWeight: 600 }}>{lv.name}</span>
            </div>
            <div className="muted">{lv.text}</div>
          </div>
        ))}
        <button
          type="button"
          className="btn block"
          onClick={() => navigate('#/settings/approval')}
        >
          编辑审批策略
        </button>
      </div>
    </>
  );
};

export const IntegrationsView: React.FC<IntegrationsViewProps> = ({
  snapshot,
  category,
}) => {
  const {
    canBack,
    goBack,
    navigate,
    openModal,
    dispatchAction,
    showToast,
    rightPanel,
    toggleRightPanel,
    setMobileListOpen,
    mobileListOpen,
  } = useApp();

  const activeTab = resolveTab(category);

  const handleToggle = async (item: IntegrationItem, nextOn: boolean) => {
    const res = await dispatchAction('integration.toggle', {
      id: item.id,
      on: nextOn,
    });
    if (res.ok && !res.toast) {
      showToast(`${item.name} 已${nextOn ? '启用' : '停用'}`);
    }
  };

  const groupsToRender: Array<{ id: string; title: string; items: IntegrationItem[] }> = (() => {
    const all = snapshot.integrations;
    if (activeTab === 'all') {
      return [
        { id: 'code-ci', title: '代码与 CI', items: all.filter((i) => primaryGroupOf(i) === 'code-ci') },
        { id: 'db-monitor', title: '数据库与监控', items: all.filter((i) => primaryGroupOf(i) === 'db-monitor') },
        { id: 'mcp', title: 'MCP 服务器', items: all.filter((i) => primaryGroupOf(i) === 'mcp') },
        { id: 'other', title: '其他', items: all.filter((i) => primaryGroupOf(i) === 'other') },
      ].filter((g) => g.items.length > 0);
    }
    if (activeTab === 'mcp') {
      return [{ id: 'mcp', title: 'MCP 服务器', items: all.filter((i) => i.cat === 'mcp') }];
    }
    if (activeTab === 'code-ci') {
      const ciProviders = all.filter((i) => i.cat === 'ci');
      const codeTools = all.filter((i) => i.cat === 'cli' || i.id === 'gh-hook');
      return [
        { id: 'ci-providers', title: 'CI 提供商', items: ciProviders },
        { id: 'code-cli', title: '本地 CLI 与代码钩子', items: codeTools },
      ].filter((g) => g.items.length > 0);
    }
    const label = INT_TABS.find((t) => t.id === activeTab)?.label ?? '集成';
    return [{ id: activeTab, title: label, items: all.filter((i) => primaryGroupOf(i) === activeTab) }];
  })();

  return (
    <>
      <MainHeader
        showBack={canBack}
        onBack={() => goBack()}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={
          <div className="seg head-seg">
            {INT_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={t.id === activeTab ? 'on' : ''}
                onClick={() => navigate(`#/settings/integrations/${t.id}`)}
              >
                {t.label}
              </button>
            ))}
          </div>
        }
        right={
          <>
            <button
              type="button"
              className="btn"
              onClick={() => openModal('connectInt')}
            >
              <Icon name="plus" size="sm" />
              添加集成 / MCP Server
            </button>
            <PanelToggleBtn
              open={Boolean(rightPanel.integrations)}
              onToggle={() => toggleRightPanel('integrations')}
            />
          </>
        }
      />

      <div className="main-body scroll">
        <div className="page" style={{ paddingTop: 0 }}>
          {groupsToRender.length === 0 ? (
            <div className="empty">
              <div className="serif">该分类暂无集成</div>
              <p>点击右上角「添加集成 / MCP Server」连接新工具。</p>
            </div>
          ) : (
            groupsToRender.map((g) => (
              <div key={g.id} className="section">
                <div className="section-head">
                  <span className="section-title">{g.title}</span>
                  <span className="muted">
                    {g.items.filter((i) => i.on).length} / {g.items.length} 已启用
                  </span>
                </div>
                <div className="rows">
                  {g.items.map((item) => (
                    <div
                      key={item.id}
                      className="r click"
                      onClick={() => openModal('intDetail', { id: item.id })}
                    >
                      <div className="tile" style={{ width: 34, height: 34 }}>
                        <Icon name={item.icon} size="sm" />
                      </div>
                      <span
                        style={{ width: 156, fontWeight: 500 }}
                        className="ellipsis"
                      >
                        {item.name}
                      </span>
                      <span
                        className="grow row"
                        style={{ gap: 6, flexWrap: 'nowrap', overflow: 'hidden' }}
                      >
                        {item.where.map((w) => (
                          <span key={w} className="tag">
                            {w}
                          </span>
                        ))}
                      </span>
                      <div onClick={(e) => e.stopPropagation()}>
                        <ToggleSwitch
                          checked={item.on}
                          ariaLabel={`切换 ${item.name}`}
                          onChange={(next) => void handleToggle(item, next)}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </>
  );
};
