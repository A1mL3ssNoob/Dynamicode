import React, { useState } from 'react';
import type { CliAccountStatus, IntegrationItem, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import {
  MainHeader,
  PanelToggleBtn,
  RightPanelHeader,
  StatusBadge,
  ToggleSwitch,
} from '../../components/Primitives';
import { useApp } from '../../store/AppContext';

export interface IntegrationsViewProps {
  snapshot: WorkspaceSnapshot;
  category?: string;
}

const APPROVAL_LEVELS = [
  { l: 'L0', name: '自动执行', text: '只读查询、隔离 worktree 里的本地提交' },
  { l: 'L1', name: '做完告诉我', text: '推送 agent/* 分支、创建 Draft PR' },
  { l: 'L2', name: '先问我', text: '合并到 main、强推、删除分支、对外发布' },
];

function resolveGitHubAccount(snapshot: WorkspaceSnapshot): {
  authenticated: boolean;
  installed: boolean;
  accountLabel?: string;
  hosts: string[];
} {
  const onlineDevices = snapshot.devices.filter((d) => d.status !== 'offline');
  const entries: Array<{ status: CliAccountStatus; host?: string }> = [];

  for (const s of snapshot.cliAccounts ?? []) {
    if (s.provider === 'github') entries.push({ status: s });
  }
  for (const d of onlineDevices) {
    for (const s of d.cliAccounts ?? []) {
      if (s.provider === 'github') entries.push({ status: s, host: d.name });
    }
  }

  const best =
    entries.find((e) => e.status.authenticated)?.status ??
    entries.find((e) => e.status.installed)?.status ??
    entries[0]?.status;

  const hosts = Array.from(
    new Set(
      entries
        .filter((e) => e.status.installed && e.host)
        .map((e) => e.host as string),
    ),
  );

  return {
    authenticated: Boolean(best?.authenticated),
    installed: Boolean(best?.installed || hosts.length > 0),
    accountLabel: best?.accountLabel,
    hosts,
  };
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
}) => {
  const {
    canBack,
    goBack,
    openModal,
    dispatchAction,
    showToast,
    rightPanel,
    toggleRightPanel,
    setMobileListOpen,
    mobileListOpen,
  } = useApp();

  const [rescanning, setRescanning] = useState(false);

  const githubAccount = resolveGitHubAccount(snapshot);
  const githubItem = snapshot.integrations.find((i) => i.id === 'github');
  const ghActionsItem = snapshot.integrations.find((i) => i.id === 'gh-actions');
  const mcpItems = snapshot.integrations.filter(
    (i) => i.cat === 'mcp' && i.id !== 'github-mcp' && i.id !== 'sentry' && i.id !== 'postgres',
  );
  // Keep any user-added or enabled MCP servers cleanly
  const customMcpItems = snapshot.integrations.filter(
    (i) =>
      i.cat === 'mcp' &&
      (i.on || i.where.length > 0 || !['github-mcp', 'sentry', 'postgres'].includes(i.id)),
  );
  const visibleMcpServers = customMcpItems.length > 0 ? customMcpItems : mcpItems;

  const handleToggle = async (item: IntegrationItem, nextOn: boolean) => {
    const res = await dispatchAction('integration.toggle', {
      id: item.id,
      on: nextOn,
    });
    if (res.ok && !res.toast) {
      showToast(`${item.name} 已${nextOn ? '启用' : '停用'}`);
    }
  };

  const handleRemoveMcp = async (item: IntegrationItem) => {
    const res = await dispatchAction('integration.remove', { id: item.id });
    if (res.ok && !res.toast) {
      showToast(`已移除 ${item.name}`);
    }
  };

  const handleRescanGitHub = async () => {
    if (rescanning) return;
    setRescanning(true);
    const targetDevice =
      snapshot.devices.find((d) => d.status === 'online')?.id ?? 'auto';
    const res = await dispatchAction('device.rescan', { id: targetDevice });
    setRescanning(false);
    if (res.ok && !res.toast) {
      showToast('已重新检测 GitHub 账号授权状态');
    }
  };

  const githubEnabled = githubAccount.authenticated
    ? Boolean(githubItem ? githubItem.on : snapshot.settings.accounts.github)
    : false;

  const ghActionsEnabled = Boolean(ghActionsItem?.on);

  return (
    <>
      <MainHeader
        showBack={canBack}
        onBack={() => goBack()}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={<span className="head-title">集成</span>}
        right={
          <>
            <button
              type="button"
              className="btn"
              onClick={() => openModal('connectInt')}
            >
              <Icon name="plus" size="sm" />
              添加 MCP Server
            </button>
            <PanelToggleBtn
              open={Boolean(rightPanel.integrations)}
              onToggle={() => toggleRightPanel('integrations')}
            />
          </>
        }
      />

      <div className="main-body scroll">
        <div className="page narrow" style={{ paddingTop: 0 }}>
          {/* 1 & 2. GitHub & GitHub Actions */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">代码仓库与 CI</span>
              <button
                type="button"
                className="text-btn"
                disabled={rescanning}
                onClick={() => void handleRescanGitHub()}
              >
                {rescanning ? (
                  <>
                    <span className="spinner" />
                    检测中…
                  </>
                ) : (
                  <>
                    <Icon name="refresh" size="xs" />
                    重新检测
                  </>
                )}
              </button>
            </div>
            <div className="rows">
              {/* GitHub */}
              <div className="r" style={{ paddingTop: 12, paddingBottom: 12 }}>
                <div className="tile" style={{ width: 36, height: 36 }}>
                  <Icon name="merge" size="sm" />
                </div>
                <div className="col grow" style={{ gap: 4 }}>
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 600 }}>GitHub</span>
                    {githubAccount.authenticated ? (
                      <StatusBadge
                        status="done"
                        label={
                          githubAccount.accountLabel
                            ? `已登录 @${githubAccount.accountLabel.replace(/^@/, '')}`
                            : '已登录'
                        }
                      />
                    ) : (
                      <StatusBadge status="idle" label="未登录" />
                    )}
                  </div>
                  <span className="muted" style={{ fontSize: 13 }}>
                    用于读取仓库代码、PR Diff、CI 状态与合并审批
                  </span>
                  {!githubAccount.authenticated && (
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
                      <span className="muted" style={{ fontSize: 12.5 }}>
                        在本机终端完成 GitHub 账号授权后点击「重新检测」：
                      </span>
                      <button
                        type="button"
                        className="text-btn mono"
                        style={{ fontSize: 12 }}
                        data-tip="复制授权命令"
                        onClick={() => {
                          navigator.clipboard?.writeText('gh auth login').catch(() => {});
                          showToast('已复制 GitHub 授权命令');
                        }}
                      >
                        $ gh auth login
                        <Icon name="copy" size="xs" />
                      </button>
                    </div>
                  )}
                </div>
                {githubAccount.authenticated ? (
                  <ToggleSwitch
                    checked={githubEnabled}
                    ariaLabel="启用 GitHub 集成"
                    onChange={(next) => {
                      if (githubItem) {
                        void handleToggle(githubItem, next);
                      }
                      void dispatchAction('settings.update', {
                        accounts: { github: next },
                      });
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="btn"
                    disabled={rescanning}
                    onClick={() => void handleRescanGitHub()}
                  >
                    重新检测
                  </button>
                )}
              </div>

              {/* GitHub Actions */}
              <div className="r" style={{ paddingTop: 12, paddingBottom: 12 }}>
                <div className="tile" style={{ width: 36, height: 36 }}>
                  <Icon name="ci" size="sm" />
                </div>
                <div className="col grow" style={{ gap: 4 }}>
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 600 }}>GitHub Actions</span>
                    <StatusBadge
                      status={githubAccount.authenticated && ghActionsEnabled ? 'done' : 'idle'}
                      label={
                        !githubAccount.authenticated
                          ? '需先登录 GitHub'
                          : ghActionsEnabled
                            ? '已启用'
                            : '未启用'
                      }
                    />
                  </div>
                  <span className="muted" style={{ fontSize: 13 }}>
                    读取 PR 检查结果与失败日志，供合并闸门和自动修复使用
                  </span>
                </div>
                <ToggleSwitch
                  checked={githubAccount.authenticated && ghActionsEnabled}
                  disabled={!githubAccount.authenticated}
                  ariaLabel="启用 GitHub Actions"
                  onChange={(next) => {
                    if (ghActionsItem) {
                      void handleToggle(ghActionsItem, next);
                    } else {
                      void dispatchAction('integration.toggle', {
                        id: 'gh-actions',
                        on: next,
                      });
                    }
                  }}
                />
              </div>
            </div>
          </div>

          {/* 3. MCP 工具扩展 */}
          <div className="section">
            <div className="section-head">
              <div className="col grow" style={{ gap: 2 }}>
                <span className="section-title">MCP 工具扩展</span>
                <span className="muted" style={{ fontSize: 13 }}>
                  接入外部工具服务器（如数据库、文档、设计稿等），让 Agent 可调用
                </span>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => openModal('connectInt')}
              >
                <Icon name="plus" size="sm" />
                添加 MCP Server
              </button>
            </div>

            <div className="rows">
              {visibleMcpServers.length === 0 ? (
                <div className="r">
                  <span className="lbl muted">
                    尚未添加任何 MCP 工具服务器，点击右上角「添加 MCP Server」接入外部工具
                  </span>
                </div>
              ) : (
                visibleMcpServers.map((item) => (
                  <div
                    key={item.id}
                    className="r click"
                    onClick={() => openModal('intDetail', { id: item.id })}
                  >
                    <div className="tile" style={{ width: 34, height: 34 }}>
                      <Icon name={item.icon || 'component'} size="sm" />
                    </div>
                    <div className="col grow" style={{ gap: 2 }}>
                      <span style={{ fontWeight: 500 }} className="ellipsis">
                        {item.name}
                      </span>
                      {item.desc && (
                        <span className="muted ellipsis" style={{ fontSize: 12.5 }}>
                          {item.desc}
                        </span>
                      )}
                    </div>
                    <span
                      className="row"
                      style={{ gap: 6, flexWrap: 'nowrap', overflow: 'hidden' }}
                    >
                      {item.where.map((w) => (
                        <span key={w} className="tag">
                          {w}
                        </span>
                      ))}
                    </span>
                    <div
                      className="row"
                      style={{ gap: 8 }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <ToggleSwitch
                        checked={item.on}
                        ariaLabel={`切换 ${item.name}`}
                        onChange={(next) => void handleToggle(item, next)}
                      />
                      <button
                        type="button"
                        className="icon-btn"
                        data-tip="删除 MCP Server"
                        aria-label={`删除 ${item.name}`}
                        onClick={() => void handleRemoveMcp(item)}
                      >
                        <Icon name="trash" size="sm" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
};
