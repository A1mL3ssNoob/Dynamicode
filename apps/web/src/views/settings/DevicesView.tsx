import React, { useState } from 'react';
import type { DeviceNode, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import {
  MainHeader,
  Meter,
  PopoverMenuItem,
  SelectButton,
  StatusBadge,
  ToggleSwitch,
} from '../../components/Primitives';
import { getHubBaseUrl, isTauriRuntime } from '../../api/client';
import { useApp } from '../../store/AppContext';
import { formatElapsed, useElapsedSeconds } from './useElapsedSeconds';

export interface DevicesViewProps {
  snapshot: WorkspaceSnapshot;
  deviceId?: string;
}

const AGENT_BADGES: Array<{ id: string; label: string; provider: 'claude' | 'antigravity' | 'codex' }> = [
  { id: 'claude', label: 'Claude Code', provider: 'claude' },
  { id: 'antigravity', label: 'Antigravity（反重力）', provider: 'antigravity' },
  { id: 'codex', label: 'Codex', provider: 'codex' },
];

function formatDiskPair(usedGb: number, totalGb: number): string {
  if (totalGb >= 1024) {
    return `${(usedGb / 1024).toFixed(2)} / ${(totalGb / 1024).toFixed(2)} TB`;
  }
  return `${Math.round(usedGb)} / ${Math.round(totalGb)} GB`;
}

export const DevicesView: React.FC<DevicesViewProps> = ({ snapshot, deviceId }) => {
  const {
    canBack,
    goBack,
    navigate,
    openMenu,
    openModal,
    dispatchAction,
    showToast,
    getModelName,
    setMobileListOpen,
    mobileListOpen,
    desktopConfig,
    connectionStatus,
  } = useApp();

  const [wakingId, setWakingId] = useState<string | null>(null);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [rescanningId, setRescanningId] = useState<string | null>(null);
  const [generatedCmdFor, setGeneratedCmdFor] = useState<Record<string, string>>({});
  const rescanElapsed = useElapsedSeconds(rescanningId !== null);

  const devices = snapshot.devices;
  const active: DeviceNode | undefined =
    devices.find((d) => d.id === deviceId) ?? devices[0];

  const onlineDevices = devices.filter((d) => d.status !== 'offline');
  const deviceLabel = (id: string) =>
    devices.find((d) => d.id === id)?.name || id || '未指定';

  const openDeviceRuleMenu = (
    el: HTMLElement,
    field: 'defaultDevice' | 'xcodeDevice' | 'androidDevice',
    current: string,
  ) => {
    openMenu(`devRule-${field}`, el, undefined, (close) => (
      <>
        {onlineDevices.length === 0 ? (
          <div className="menu-label">暂无在线设备</div>
        ) : (
          onlineDevices.map((d) => (
            <PopoverMenuItem
              key={d.id}
              label={d.name}
              sub={d.osVersion}
              checked={current === d.id}
              onClick={() => {
                close();
                void dispatchAction('settings.update', { [field]: d.id }).then((res) => {
                  if (res.ok && !res.toast) showToast('已保存设备路由规则');
                });
              }}
            />
          ))
        )}
      </>
    ));
  };

  const openMoreMenu = (el: HTMLElement, dev: DeviceNode) => {
    openMenu('devMore', el, { id: dev.id }, (close) => (
      <>
        <PopoverMenuItem
          icon="refresh"
          label="重启 Worker"
          onClick={() => {
            close();
            void dispatchAction('device.restart', { id: dev.id }).then((res) => {
              if (res.ok && !res.toast) showToast(`${dev.name} 上的 Worker 已重启`);
            });
          }}
        />
        <PopoverMenuItem
          icon="file"
          label="查看日志"
          onClick={() => {
            close();
            openModal('workerTerminal', { id: dev.id });
          }}
        />
        <div className="menu-sep" />
        <PopoverMenuItem
          icon="trash"
          label="移除设备"
          danger
          onClick={() => {
            close();
            void dispatchAction('device.remove', { id: dev.id }).then((res) => {
              if (res.ok && !res.toast) showToast(`已移除设备 ${dev.name}`);
            });
          }}
        />
      </>
    ));
  };

  const handleWake = async (dev: DeviceNode) => {
    setWakingId(dev.id);
    showToast(`正在唤醒 ${dev.name}…`);
    const res = await dispatchAction('device.wake', { id: dev.id });
    setWakingId(null);
    if (res.ok && !res.toast) {
      showToast(`${dev.name} 已上线`);
    }
  };

  const handleGenerateJoinCmd = (dev: DeviceNode) => {
    const token = Math.random().toString(36).slice(2, 10);
    const cmd =
      dev.os === 'windows'
        ? `irm https://hub.dynamic.local/install.ps1 | iex; dynamic-worker join --node ${dev.name} --token ${token}`
        : `curl -fsSL https://hub.dynamic.local/install.sh | sh -s -- --join ${dev.name} --token ${token}`;
    setGeneratedCmdFor((prev) => ({ ...prev, [dev.id]: cmd }));
    showToast(`已为 ${dev.name} 生成一次性接入命令`);
  };

  const handleConnectDevice = async (dev: DeviceNode) => {
    setConnectingId(dev.id);
    showToast('正在等待设备注册…');
    const res = await dispatchAction('device.connect', { id: dev.id });
    setConnectingId(null);
    if (res.ok && !res.toast) {
      showToast(`${dev.name} 已接入`);
    }
  };

  const renderRuntimeModeSection = () => {
    const hubUrl = desktopConfig?.hubUrl || getHubBaseUrl();
    const isRemote = desktopConfig
      ? desktopConfig.mode === 'remote'
      : Boolean(hubUrl && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(hubUrl));
    const allowRemote = Boolean(desktopConfig?.allowRemote);
    const inTauri = isTauriRuntime();
    const statusKind =
      connectionStatus === 'connected'
        ? 'online'
        : connectionStatus === 'offline'
          ? 'offline'
          : 'run';
    const statusText =
      connectionStatus === 'connected'
        ? '引擎运行中'
        : connectionStatus === 'offline'
          ? '未连接'
          : '连接中';

    const desc = isRemote
      ? `主节点：${desktopConfig?.remoteHubUrl || hubUrl || '远程 Hub'}${
          desktopConfig?.connectWorkerInRemote ? ' · 本机同时作为执行节点加入协同' : ''
        }`
      : allowRemote
        ? `本机内置 Hub 与执行节点已就绪，并允许其他设备接入协同（端口 ${desktopConfig?.port ?? 5173}）。`
        : '单机即可完整使用全部功能，无需手动配置组网；需要在多台电脑间协同时随时可一键切换。';

    return (
      <div className="section">
        <div className="section-head">
          <span className="section-title">运行模式与多机协同</span>
          <StatusBadge status={statusKind} label={statusText} />
        </div>
        <div className="rows">
          <div className="r" style={{ paddingTop: 12, paddingBottom: 12 }}>
            <div className="col grow" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <span
                  className={`tag ${isRemote ? 'blue' : 'add'}`}
                  style={{ fontWeight: 600 }}
                >
                  {isRemote ? '多机协同 · 已连接主节点' : '本机独立运行（默认 · 完全体）'}
                </span>
                {!isRemote && allowRemote && (
                  <span className="tag mod">允许其他设备接入</span>
                )}
                {inTauri && desktopConfig?.daemonManaged && (
                  <span className="tag">内置引擎托管</span>
                )}
              </div>
              <span className="muted" style={{ fontSize: 13, lineHeight: 1.5 }}>
                {desc}
              </span>
            </div>
            <button
              type="button"
              className="btn"
              onClick={() => openModal('hubConfig')}
            >
              <Icon name="wifi" size="sm" />
              切换运行模式 / 组网设置
            </button>
          </div>
        </div>
      </div>
    );
  };

  const renderRoutingRulesSection = () => (
    <div className="section">
      <div className="section-head">
        <span className="section-title">默认设备路由规则</span>
      </div>
      <div className="rows">
        <div className="r">
          <span className="lbl">默认设备 (dev.default)</span>
          <SelectButton
            boxed
            label={deviceLabel(snapshot.settings.defaultDevice)}
            onClick={(e) =>
              openDeviceRuleMenu(
                e.currentTarget,
                'defaultDevice',
                snapshot.settings.defaultDevice,
              )
            }
          />
        </div>
        <div className="r">
          <span className="lbl">需要 Xcode 的任务 (dev.xcode)</span>
          <SelectButton
            boxed
            label={deviceLabel(snapshot.settings.xcodeDevice)}
            onClick={(e) =>
              openDeviceRuleMenu(
                e.currentTarget,
                'xcodeDevice',
                snapshot.settings.xcodeDevice,
              )
            }
          />
        </div>
        <div className="r">
          <span className="lbl">需要 Android 的任务 (dev.android)</span>
          <SelectButton
            boxed
            label={deviceLabel(snapshot.settings.androidDevice)}
            onClick={(e) =>
              openDeviceRuleMenu(
                e.currentTarget,
                'androidDevice',
                snapshot.settings.androidDevice,
              )
            }
          />
        </div>
      </div>
    </div>
  );

  const renderTailscaleSection = () => (
    <div className="section">
      <div className="section-head">
        <span className="section-title">Tailscale 组网</span>
      </div>
      <div className="rows">
        <div className="r">
          <span className="lbl">Tailnet 域名</span>
          <span className="muted mono">{snapshot.settings.network.tailscaleDomain}</span>
        </div>
        <div className="r">
          <span className="lbl">MagicDNS</span>
          <ToggleSwitch
            checked={snapshot.settings.network.magicDns}
            ariaLabel="MagicDNS"
            onChange={(next) =>
              void dispatchAction('settings.update', { network: { magicDns: next } })
            }
          />
        </div>
        <div className="r">
          <span className="lbl">有任务时自动唤醒休眠设备</span>
          <ToggleSwitch
            checked={snapshot.settings.network.wakeOnTask}
            ariaLabel="有任务时自动唤醒休眠设备"
            onChange={(next) =>
              void dispatchAction('settings.update', { network: { wakeOnTask: next } })
            }
          />
        </div>
      </div>
    </div>
  );

  if (!active) {
    return (
      <>
        <MainHeader
          bordered
          showBack={canBack}
          onBack={() => goBack()}
          showMobileListToggle
          onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
          left={<span className="head-title">设备</span>}
          right={
            <button
              type="button"
              className="btn primary"
              onClick={() => openModal('addDevice')}
            >
              <Icon name="plus" size="sm" />
              接入新设备
            </button>
          }
        />
        <div className="main-body scroll">
          <div className="page narrow">
            {renderRuntimeModeSection()}
            <div className="empty">
              <div className="serif">还没有接入 Worker 设备</div>
              <p>在本机或远程开发机上运行接入命令，即可将它注册为执行 Worker。</p>
              <button
                type="button"
                className="btn primary"
                onClick={() => openModal('addDevice')}
              >
                生成接入命令
              </button>
            </div>
            {renderRoutingRulesSection()}
            {renderTailscaleSection()}
          </div>
        </div>
      </>
    );
  }

  const runningJobs = snapshot.sessions.filter(
    (s) =>
      s.device === active.id &&
      s.id !== 'main' &&
      (s.status === 'run' || s.status === 'wait'),
  );

  const joinCmd =
    generatedCmdFor[active.id] ??
    `curl -fsSL https://hub.dynamic.local/install.sh | sh -s -- --join ${active.name}`;

  return (
    <>
      <MainHeader
        bordered
        showBack={canBack}
        onBack={() => goBack()}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={
          <div className="seg head-seg">
            {devices.map((d) => (
              <button
                key={d.id}
                type="button"
                className={d.id === active.id ? 'on' : ''}
                onClick={() => navigate(`#/settings/devices/${encodeURIComponent(d.id)}`)}
              >
                <span className={`dot-s ${d.status === 'online' ? 'on' : ''}`} />
                {d.name}
              </button>
            ))}
          </div>
        }
        right={
          <>
            {active.status === 'online' && (
              <button
                type="button"
                className="btn"
                onClick={() => openModal('workerTerminal', { id: active.id })}
              >
                <Icon name="terminal" size="sm" />
                打开终端
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              data-tip="接入设备"
              onClick={() => openModal('addDevice')}
            >
              <Icon name="plus" />
            </button>
            <button
              type="button"
              className="icon-btn"
              data-tip="更多"
              onClick={(e) => openMoreMenu(e.currentTarget, active)}
            >
              <Icon name="more" />
            </button>
          </>
        }
      />

      <div className="main-body scroll">
        {active.status === 'offline' ? (
          <div className="page narrow">
            {renderRuntimeModeSection()}
            <div className="empty" style={{ paddingTop: 28, paddingBottom: 24 }}>
              <div className="serif" style={{ fontSize: 24 }}>
                {active.name} 还没有接入
              </div>
              <p>
                在这台机器（{active.osVersion} · {active.arch}）上运行下面的命令，它会自动加入 Tailscale 网络并注册成 Worker。
              </p>
            </div>
            <div className="code">{joinCmd}</div>
            <div className="row" style={{ justifyContent: 'center', marginTop: 16 }}>
              <button
                type="button"
                className="btn"
                onClick={() => handleGenerateJoinCmd(active)}
              >
                <Icon name="refresh" size="sm" />
                生成接入命令
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  navigator.clipboard?.writeText(joinCmd).catch(() => {});
                  showToast('已复制接入命令');
                }}
              >
                <Icon name="copy" size="sm" />
                复制命令
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={connectingId === active.id}
                onClick={() => void handleConnectDevice(active)}
              >
                {connectingId === active.id ? '正在注册…' : '我已运行'}
              </button>
            </div>
            {renderRoutingRulesSection()}
            {renderTailscaleSection()}
          </div>
        ) : (
          <div className="page">
            {renderRuntimeModeSection()}
            {active.status === 'sleep' && (
              <div className="card row" style={{ padding: '12px 16px', marginTop: 8 }}>
                <span className="muted">
                  <Icon name="moon" size="sm" />
                </span>
                <span className="grow">
                  {active.name} 正在休眠，有任务派给它时会自动唤醒。
                </span>
                <button
                  type="button"
                  className="btn primary"
                  disabled={wakingId === active.id}
                  onClick={() => void handleWake(active)}
                >
                  {wakingId === active.id ? '正在唤醒…' : '唤醒'}
                </button>
              </div>
            )}

            <div className="section">
              <div className="grid c3">
                <div className="card stat">
                  <span className="k">CPU</span>
                  <span className="v num">{active.cpu}%</span>
                  <div style={{ marginTop: 'auto' }}>
                    <Meter
                      progress={active.cpu / 100}
                      variant={active.cpu > 80 ? 'danger' : 'accent'}
                    />
                  </div>
                </div>
                <div className="card stat">
                  <span className="k">内存</span>
                  <span className="v num">
                    {active.mem[0]} / {active.mem[1]} GB
                  </span>
                  <div style={{ marginTop: 'auto' }}>
                    <Meter
                      progress={active.mem[1] > 0 ? active.mem[0] / active.mem[1] : 0}
                      variant={active.mem[1] > 0 && active.mem[0] / active.mem[1] > 0.8 ? 'danger' : 'accent'}
                    />
                  </div>
                </div>
                <div className="card stat">
                  <span className="k">
                    磁盘
                    {active.diskVolumes && active.diskVolumes.length > 1 && (
                      <span className="tag" style={{ fontSize: 11.5, height: 20 }}>
                        {active.diskVolumes.length} 个分区
                      </span>
                    )}
                  </span>
                  <span className="v num">
                    {formatDiskPair(active.disk[0], active.disk[1])}
                  </span>
                  {active.disk[1] >= 1024 && (
                    <span className="muted num" style={{ fontSize: 12 }}>
                      {Math.round(active.disk[0])} / {Math.round(active.disk[1])} GB
                    </span>
                  )}
                  <div style={{ marginTop: 'auto' }}>
                    <Meter
                      progress={active.disk[1] > 0 ? active.disk[0] / active.disk[1] : 0}
                      variant={active.disk[1] > 0 && active.disk[0] / active.disk[1] > 0.8 ? 'danger' : 'accent'}
                    />
                  </div>
                </div>
              </div>
            </div>

            {active.diskVolumes && active.diskVolumes.length > 0 && (
              <div className="section">
                <div className="section-head">
                  <span className="section-title">各磁盘分区</span>
                  <span className="muted num" style={{ fontSize: 13 }}>
                    总计 {formatDiskPair(active.disk[0], active.disk[1])}
                  </span>
                </div>
                <div className="card pad">
                  <div className="disk-volumes-list">
                    {active.diskVolumes.map((vol) => {
                      const ratio = vol.totalGb > 0 ? vol.usedGb / vol.totalGb : 0;
                      const pct = Math.round(ratio * 100);
                      return (
                        <div key={vol.mount} className="disk-volume-row">
                          <div className="disk-volume-head">
                            <span className="row" style={{ gap: 6 }}>
                              <span className="disk-volume-mount">{vol.mount}</span>
                              {vol.label && (
                                <span className="muted" style={{ fontSize: 12.5 }}>
                                  {vol.label}
                                </span>
                              )}
                            </span>
                            <span className="disk-volume-meta">
                              {formatDiskPair(vol.usedGb, vol.totalGb)} · {pct}%
                            </span>
                          </div>
                          <Meter
                            progress={ratio}
                            variant={ratio > 0.85 ? 'danger' : ratio > 0.7 ? 'warn' : 'accent'}
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            <div className="section">
              <div className="section-head">
                <span className="section-title">正在运行</span>
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => navigate('#/sessions')}
                >
                  全部会话
                  <Icon name="right" size="xs" />
                </button>
              </div>
              <div className="rows">
                {runningJobs.length > 0 ? (
                  runningJobs.map((sess) => (
                    <div
                      key={sess.id}
                      className="r click"
                      onClick={() => navigate(`#/sessions/${encodeURIComponent(sess.id)}`)}
                    >
                      {sess.status === 'run' ? (
                        <span className="spinner" />
                      ) : (
                        <span style={{ color: 'var(--warn)' }}>
                          <Icon name="clock" size="sm" />
                        </span>
                      )}
                      <span className="lbl ellipsis">{sess.title}</span>
                      <span className="muted">{getModelName(sess.model)}</span>
                      <span className="muted num" style={{ width: 72, textAlign: 'right' }}>
                        {sess.time}
                      </span>
                      <Icon name="right" size="xs" />
                    </div>
                  ))
                ) : (
                  <div className="r">
                    <span className="lbl muted">现在没有会话在这台设备上运行</span>
                  </div>
                )}
              </div>
            </div>

            {/* Detected Coding Agents */}
            <div className="section">
              <div className="section-head">
                <span className="section-title">检测到的 Coding Agent</span>
                <button
                  type="button"
                  className="text-btn"
                  disabled={rescanningId === active.id}
                  onClick={async () => {
                    if (rescanningId) return;
                    setRescanningId(active.id);
                    const res = await dispatchAction('device.rescan', { id: active.id });
                    setRescanningId(null);
                    if (!res.ok) {
                      showToast(res.error || `采样 ${active.name} 失败，请重试`);
                    } else if (!res.toast) {
                      showToast(`已完成 ${active.name} 硬件、多盘容量与 Coding Agent 采样`);
                    }
                  }}
                >
                  {rescanningId === active.id ? (
                    <>
                      <span className="spinner" />
                      正在采样多盘容量与硬件状态… {formatElapsed(rescanElapsed)}
                    </>
                  ) : (
                    <>
                      <Icon name="refresh" size="xs" />
                      重新扫描
                    </>
                  )}
                </button>
              </div>
              <div className="rows">
                {AGENT_BADGES.map((agent) => {
                  const accountEntry = active.cliAccounts?.find(
                    (a) => a.provider === agent.provider,
                  );
                  const detected =
                    Boolean(accountEntry?.installed) ||
                    active.cliProviders.includes(agent.provider);
                  const authed = Boolean(accountEntry?.authenticated);
                  return (
                    <div key={agent.id} className="r">
                      <span className="lbl" style={{ fontWeight: 500 }}>
                        {agent.label}
                        {accountEntry?.version && (
                          <span className="muted mono" style={{ marginLeft: 8, fontSize: 12 }}>
                            {accountEntry.version}
                          </span>
                        )}
                      </span>
                      <StatusBadge
                        status={authed ? 'done' : detected ? 'wait' : 'idle'}
                        label={authed ? '已登录' : detected ? '已安装' : '未安装'}
                      />
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Capabilities & Tools */}
            <div className="section">
              <div className="section-head">
                <span className="section-title">能力与工具</span>
              </div>
              <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
                {active.capabilities.map((cap) => (
                  <span
                    key={cap}
                    className="tag outline"
                    style={{ height: 30, padding: '0 10px' }}
                  >
                    {cap}
                  </span>
                ))}
                {active.tools
                  .filter(
                    (t) =>
                      !active.capabilities.some((c) =>
                        c.toLowerCase().includes(t.toLowerCase()),
                      ),
                  )
                  .map((tool) => (
                    <span
                      key={tool}
                      className="tag"
                      style={{ height: 30, padding: '0 10px' }}
                    >
                      {tool}
                    </span>
                  ))}
              </div>
            </div>

            {/* Network & System */}
            <div className="section">
              <div className="section-head">
                <span className="section-title">系统与网络</span>
              </div>
              <div className="rows">
                <div className="r">
                  <span className="lbl">角色与状态</span>
                  <span className="row" style={{ gap: 10 }}>
                    <span className="tag">{active.role}</span>
                    <StatusBadge status={active.status} />
                  </span>
                </div>
                <div className="r">
                  <span className="lbl">系统与架构</span>
                  <span className="muted">
                    {active.osVersion} · {active.arch}
                  </span>
                </div>
                <div className="r">
                  <span className="lbl">Tailscale 地址</span>
                  <span className="muted mono">{active.tailscaleIp}</span>
                </div>
                <div className="r">
                  <span className="lbl">延迟</span>
                  <span className="muted">{active.latency}</span>
                </div>
                <div className="r">
                  <span className="lbl">运行时间</span>
                  <span className="muted">{active.uptime}</span>
                </div>
                {active.repos.length > 0 && (
                  <div className="r">
                    <span className="lbl">本地仓库</span>
                    <span className="row" style={{ gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                      {active.repos.map((repo) => (
                        <span key={repo} className="tag mono" style={{ fontSize: 12.5 }}>
                          {repo}
                        </span>
                      ))}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {renderRoutingRulesSection()}
            {renderTailscaleSection()}
          </div>
        )}
      </div>
    </>
  );
};
