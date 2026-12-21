import React, { useEffect, useState } from 'react';
import { Icon } from './Icons';
import { ModalShell, StatusBadge, ToggleSwitch } from './Primitives';
import { CommandPalette } from './CommandPalette';
import { ShortcutModal } from './ShortcutModal';
import { useApp } from '../store/AppContext';
import { getRegisteredModal } from '../views/registry';
import { getHubBaseUrl, isTauriRuntime, setHubBaseUrl } from '../api/client';
import type { DesktopMode } from '../types/view-context';

export const GlobalModals: React.FC = () => {
  const ctx = useApp();
  const { modal, closeModal, snapshot, dispatchAction, showToast } = ctx;

  const [rejectText, setRejectText] = useState('');
  const [termLines, setTermLines] = useState<Array<{ cmd?: string; out?: string }>>([]);
  const [termInput, setTermInput] = useState('');
  const [ciRunNum, setCiRunNum] = useState<number | null>(null);

  // Desktop / Hub mode modal state
  const [hubMode, setHubMode] = useState<DesktopMode>('standalone');
  const [allowRemote, setAllowRemote] = useState(false);
  const [remoteHubUrl, setRemoteHubUrl] = useState('');
  const [workerToken, setWorkerToken] = useState('');
  const [connectWorkerInRemote, setConnectWorkerInRemote] = useState(true);
  const [modeBusy, setModeBusy] = useState(false);

  useEffect(() => {
    if (modal?.type === 'hubConfig') {
      const cfg = ctx.desktopConfig;
      if (isTauriRuntime() && cfg) {
        setHubMode(cfg.mode);
        setAllowRemote(cfg.allowRemote);
        setRemoteHubUrl(cfg.remoteHubUrl);
        setWorkerToken(cfg.workerToken);
        setConnectWorkerInRemote(cfg.connectWorkerInRemote);
      } else {
        const cur = getHubBaseUrl();
        setHubMode(cur ? 'remote' : 'standalone');
        setAllowRemote(false);
        setRemoteHubUrl(cur);
        setWorkerToken('');
        setConnectWorkerInRemote(true);
      }
      if (isTauriRuntime()) {
        void ctx.refreshDesktopConfig();
      }
    }
  }, [modal?.type, ctx.desktopConfig]);

  if (!modal) return null;

  // Built-in palette & shortcut modals
  if (modal.type === 'palette') return <CommandPalette />;
  if (modal.type === 'keys') return <ShortcutModal />;

  // Custom modal registered by a Wave 2 feature view
  const customRenderer = getRegisteredModal(modal.type);
  if (customRenderer) {
    return <>{customRenderer(modal, ctx)}</>;
  }

  // Built-in shared modals matching Prototype/app/core.js & views/ci.js
  switch (modal.type) {
    case 'ciRun': {
      const prId = String(modal.data?.id ?? '');
      const ci = snapshot?.ciRuns?.[prId];
      if (!ci || ci.runs.length === 0) {
        return (
          <ModalShell open title={`PR #${prId} · CI`} onClose={closeModal}>
            <div className="empty">暂无 CI 运行记录</div>
          </ModalShell>
        );
      }
      const activeN = ciRunNum ?? Number(modal.data?.n || ci.runs[ci.runs.length - 1].n);
      const run = ci.runs.find((r) => r.n === activeN) ?? ci.runs[ci.runs.length - 1];
      return (
        <ModalShell
          open
          title={`PR #${prId} · CI`}
          onClose={() => {
            setCiRunNum(null);
            closeModal();
          }}
          footer={
            <>
              <button
                type="button"
                className="btn"
                onClick={() => showToast(`已在浏览器打开 PR #${prId}`)}
              >
                <Icon name="external" size="sm" />
                在 GitHub 打开
              </button>
              <div className="grow" />
              {run.result === 'fail' && (
                <button
                  type="button"
                  className="btn"
                  onClick={async () => {
                    await dispatchAction('ci.rerun', { pr: Number(prId) });
                    setCiRunNum(null);
                    closeModal();
                  }}
                >
                  重新运行
                </button>
              )}
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  setCiRunNum(null);
                  closeModal();
                }}
              >
                好
              </button>
            </>
          }
        >
          <div className="seg" style={{ marginBottom: 12 }}>
            {ci.runs.map((x) => (
              <button
                key={x.n}
                type="button"
                className={x.n === run.n ? 'on' : ''}
                onClick={() => setCiRunNum(x.n)}
              >
                {x.result === 'run' ? (
                  <span className="spinner" />
                ) : (
                  <Icon
                    name={x.result === 'ok' ? 'okCircle' : x.result === 'fail' ? 'xCircle' : 'clock'}
                    size="xs"
                  />
                )}
                第 {x.n} 次 · {x.time}
              </button>
            ))}
          </div>
          <div className="ci-checks">
            {run.checks.map((chk) => (
              <div
                key={chk.name}
                className={`ci-check ${chk.status === 'fail' ? 'bad' : chk.status}`}
              >
                <span className="ci-ic">
                  {chk.status === 'run' ? (
                    <span className="spinner" />
                  ) : (
                    <Icon
                      name={
                        chk.status === 'ok'
                          ? 'okCircle'
                          : chk.status === 'fail'
                            ? 'xCircle'
                            : chk.status === 'wait'
                              ? 'clock'
                              : 'minus'
                      }
                      size="xs"
                    />
                  )}
                </span>
                <span className="grow ellipsis">
                  {chk.name}
                  {chk.note ? <span className="muted"> · {chk.note}</span> : null}
                </span>
                <span className="muted num">
                  {chk.status === 'skip'
                    ? '跳过'
                    : chk.status === 'wait'
                      ? '排队'
                      : chk.status === 'run'
                        ? '运行中'
                        : chk.dur}
                </span>
              </div>
            ))}
          </div>
          {run.log && (
            <div
              className="code"
              style={{ marginTop: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}
            >
              {run.log}
            </div>
          )}
        </ModalShell>
      );
    }

    case 'handoff': {
      const id = String(modal.data?.id ?? '');
      const sess = snapshot?.sessions?.find((s) => s.id === id);
      const threadId = sess?.thread ?? id;
      const handoffMap = snapshot?.handoffs ?? {};
      const handoffList = Object.values(handoffMap);
      const storedPacket =
        handoffMap[id] ??
        handoffList.find(
          (h) =>
            h.id === id ||
            (h as { sessionId?: string }).sessionId === id ||
            h.taskId === id,
        ) ??
        (threadId ? handoffMap[threadId] : undefined) ??
        (threadId ? handoffList.find((h) => h.taskId === threadId) : undefined);
      const packet = modal.data?.packet ?? storedPacket ?? {
        taskGoal: '结构化交接包',
        sessionId: id,
        note: '上下文由 Hub 生成的结构化交接包接续。',
      };
      const head =
        (typeof modal.data?.head === 'string' ? modal.data.head : undefined) ??
        storedPacket?.header;
      const jsonText = JSON.stringify(packet, null, 2);
      return (
        <ModalShell
          open
          size="wide"
          title={`交接包 · ${storedPacket?.taskId || threadId || id}`}
          onClose={closeModal}
          footer={
            <>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  navigator.clipboard?.writeText(jsonText).catch(() => {});
                  showToast('已复制交接包 JSON');
                }}
              >
                <Icon name="copy" size="sm" />
                复制 JSON
              </button>
              <button type="button" className="btn primary" onClick={closeModal}>
                好的
              </button>
            </>
          }
        >
          {head && (
            <div className="muted" style={{ marginBottom: 10 }}>
              {head}
            </div>
          )}
          <div className="code" style={{ whiteSpace: 'pre-wrap' }}>
            {jsonText}
          </div>
        </ModalShell>
      );
    }

    case 'reject': {
      const approvalId = String(modal.data?.id ?? '');
      return (
        <ModalShell
          open
          title="拒绝合并"
          onClose={() => {
            setRejectText('');
            closeModal();
          }}
          footer={
            <>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setRejectText('');
                  closeModal();
                }}
              >
                取消
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={async () => {
                  await dispatchAction('approval.reject', {
                    id: approvalId,
                    reason: rejectText.trim(),
                  });
                  setRejectText('');
                  closeModal();
                }}
              >
                拒绝并退回修改
              </button>
            </>
          }
        >
          <div className="field">
            <label htmlFor="rej-text">告诉 Bot 要改什么</label>
            <textarea
              id="rej-text"
              className="input"
              rows={3}
              autoFocus
              value={rejectText}
              onChange={(e) => setRejectText(e.target.value)}
              placeholder="例如：验证码按钮倒计时要显示秒数"
            />
          </div>
        </ModalShell>
      );
    }

    case 'stop': {
      const sid = String(modal.data?.id ?? '');
      const sess = snapshot?.sessions?.find((s) => s.id === sid);
      return (
        <ModalShell
          open
          title="结束这个会话？"
          onClose={closeModal}
          footer={
            <>
              <button type="button" className="btn" onClick={closeModal}>
                取消
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={async () => {
                  await dispatchAction('session.stop', { id: sid });
                  closeModal();
                }}
              >
                结束会话
              </button>
            </>
          }
        >
          <p style={{ margin: 0, color: 'var(--text-200)' }}>
            {sess?.title ?? sid} 正在运行的命令会被中止，worktree 和分支会保留。
          </p>
        </ModalShell>
      );
    }

    case 'addDevice': {
      const installCmd = 'curl -fsSL https://hub.dynamic.local/install.sh | sh';
      return (
        <ModalShell
          open
          title="接入新设备"
          onClose={closeModal}
          footer={
            <>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  navigator.clipboard?.writeText(installCmd).catch(() => {});
                  showToast('已复制接入命令');
                }}
              >
                <Icon name="copy" size="sm" />
                复制命令
              </button>
              <button type="button" className="btn primary" onClick={closeModal}>
                完成
              </button>
            </>
          }
        >
          <p style={{ margin: '0 0 12px', color: 'var(--text-200)' }}>
            在新设备上运行这条命令。它会加入你的 Tailscale 网络，并作为 Worker 注册到 Dynamicode Hub。
          </p>
          <div className="code">{installCmd}</div>
        </ModalShell>
      );
    }

    case 'terminal': {
      const deviceId = String(modal.data?.id ?? 'worker');
      return (
        <ModalShell
          open
          size="wide"
          title={`终端 · ${deviceId}`}
          onClose={() => {
            setTermLines([]);
            setTermInput('');
            closeModal();
          }}
        >
          <div className="term">
            <span className="p">{deviceId}</span> ~ % git worktree list{'\n'}
            /Users/dev/app            a41c9e2 [main]{'\n'}
            /Users/dev/wt/t-139       8c2d1f0 [agent/t-139-login]{'\n'}
            {termLines.map((line, idx) => (
              <React.Fragment key={idx}>
                <span className="p">{deviceId}</span> ~ % {line.cmd}
                {'\n'}
                {line.out ? `${line.out}\n` : ''}
              </React.Fragment>
            ))}
            <span className="p">{deviceId}</span> ~ %{' '}
            <input
              autoFocus
              spellCheck={false}
              value={termInput}
              onChange={(e) => setTermInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const cmd = termInput.trim();
                  const canned: Record<string, string> = {
                    ls: 'app  wt  .claude',
                    pwd: '/Users/dev',
                    whoami: 'dev',
                    'git status': 'On branch main\nnothing to commit, working tree clean',
                  };
                  const out = cmd
                    ? (canned[cmd] ?? `已发送至 ${deviceId} Worker：${cmd}`)
                    : '';
                  setTermLines((prev) => [...prev, { cmd: termInput, out }]);
                  setTermInput('');
                }
              }}
            />
          </div>
        </ModalShell>
      );
    }

    case 'hubConfig': {
      const inTauri = isTauriRuntime();
      const cfg = ctx.desktopConfig;
      const statusKind =
        ctx.connectionStatus === 'connected'
          ? 'online'
          : ctx.connectionStatus === 'offline'
            ? 'offline'
            : 'run';
      const statusLabel =
        ctx.connectionStatus === 'connected'
          ? '已连接'
          : ctx.connectionStatus === 'offline'
            ? '离线（本地空白）'
            : '连接中…';

      const port = cfg?.port ?? 5173;
      const localHubDevice = snapshot?.devices?.find((d) => d.status === 'online');
      const advertisedHost =
        localHubDevice?.tailscaleIp && localHubDevice.tailscaleIp !== '127.0.0.1'
          ? localHubDevice.tailscaleIp
          : '本机局域网IP或Tailscale地址';
      const shareAddress = `http://${advertisedHost}:${port}`;

      const handleSaveMode = async () => {
        if (hubMode === 'remote' && !remoteHubUrl.trim()) {
          showToast('请输入主节点地址，例如 http://mac-mini.ts.net:5173');
          return;
        }
        setModeBusy(true);
        try {
          if (inTauri) {
            const updated = await ctx.updateDesktopMode({
              mode: hubMode,
              allowRemote,
              remoteHubUrl: remoteHubUrl.trim(),
              workerToken: workerToken.trim(),
              connectWorkerInRemote,
            });
            if (updated) {
              showToast(
                updated.mode === 'standalone'
                  ? updated.allowRemote
                    ? '已切到本机独立运行，并允许其他设备接入'
                    : '已切到本机独立运行（完全体）'
                  : `正在连接到主节点 ${updated.hubUrl}`,
              );
              closeModal();
            }
          } else {
            const next = setHubBaseUrl(hubMode === 'remote' ? remoteHubUrl.trim() : '');
            showToast(next ? `正在连接 ${next}` : '已切回同源本机 Hub');
            closeModal();
          }
        } finally {
          setModeBusy(false);
        }
      };

      const handleRestartDaemon = async () => {
        setModeBusy(true);
        try {
          await ctx.restartDesktopDaemon();
        } finally {
          setModeBusy(false);
        }
      };

      const modeCardStyle = (active: boolean): React.CSSProperties => ({
        padding: '14px 16px',
        cursor: 'pointer',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        boxShadow: active
          ? '0 0 0 1.5px var(--accent)'
          : '0 0 0 0.5px var(--border-strong)',
      });

      return (
        <ModalShell
          open
          size="wide"
          title="运行模式与多机连接"
          onClose={() => {
            if (!modeBusy) closeModal();
          }}
          footer={
            <>
              {inTauri ? (
                <button
                  type="button"
                  className="btn"
                  disabled={modeBusy}
                  onClick={() => void handleRestartDaemon()}
                >
                  <Icon name="refresh" size="sm" />
                  重启本地引擎
                </button>
              ) : (
                <button
                  type="button"
                  className="btn ghost"
                  disabled={modeBusy}
                  onClick={() => {
                    setHubBaseUrl('');
                    setHubMode('standalone');
                    setRemoteHubUrl('');
                    showToast('已恢复同源默认地址');
                    closeModal();
                  }}
                >
                  恢复默认
                </button>
              )}
              <div className="grow" />
              <button
                type="button"
                className="btn"
                disabled={modeBusy}
                onClick={closeModal}
              >
                取消
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={modeBusy}
                onClick={() => void handleSaveMode()}
              >
                {modeBusy ? <span className="spinner" /> : null}
                保存并应用
              </button>
            </>
          }
        >
          <div className="rows" style={{ marginBottom: 14 }}>
            <div className="r">
              <span className="lbl">当前连接状态</span>
              <StatusBadge status={statusKind} label={statusLabel} />
            </div>
            <div className="r">
              <span className="lbl">当前地址</span>
              <span className="muted mono">{getHubBaseUrl() || window.location.origin}</span>
            </div>
            {inTauri && cfg?.daemonError && (
              <div className="r">
                <span className="lbl" style={{ color: 'var(--danger)' }}>
                  本地引擎提示
                </span>
                <span style={{ color: 'var(--danger)', fontSize: 13 }}>{cfg.daemonError}</span>
              </div>
            )}
          </div>

          <div className="col" style={{ gap: 12 }}>
            {/* 模式一：本机独立运行 */}
            <div
              className="card"
              style={modeCardStyle(hubMode === 'standalone')}
              onClick={() => setHubMode('standalone')}
            >
              <div className="row">
                <span
                  className="dot"
                  style={{
                    width: 14,
                    height: 14,
                    boxShadow:
                      hubMode === 'standalone'
                        ? 'inset 0 0 0 4px var(--accent)'
                        : 'inset 0 0 0 1.5px var(--border-strong)',
                    background: 'var(--bg-0)',
                  }}
                />
                <span className="card-title grow">本机独立运行（默认 · 完全体）</span>
                <span className="tag blue">推荐</span>
              </div>
              <div className="muted" style={{ fontSize: 13.5, lineHeight: 1.55, paddingLeft: 22 }}>
                自动在本机运行内置 Hub 与本机执行节点，单机即可完整使用全部功能，无需手动配置组网。
              </div>

              {hubMode === 'standalone' && inTauri && (
                <div
                  className="col"
                  style={{
                    gap: 10,
                    marginTop: 4,
                    paddingTop: 10,
                    paddingLeft: 22,
                    borderTop: '0.5px solid var(--border)',
                  }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="row">
                    <span className="grow" style={{ fontSize: 14 }}>
                      允许其他设备接入本机（作为多机协同主节点）
                    </span>
                    <ToggleSwitch
                      checked={allowRemote}
                      onChange={setAllowRemote}
                      ariaLabel="允许其他设备接入本机"
                    />
                  </div>
                  {allowRemote && (
                    <div className="col" style={{ gap: 10 }}>
                      <div className="row" style={{ gap: 8 }}>
                        <span className="muted" style={{ fontSize: 13, flex: 'none' }}>
                          其他设备接入地址
                        </span>
                        <span className="mono grow ellipsis" style={{ fontSize: 13 }}>
                          {shareAddress}
                        </span>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            navigator.clipboard?.writeText(shareAddress).catch(() => {});
                            showToast('已复制接入地址');
                          }}
                        >
                          <Icon name="copy" size="sm" />
                          复制
                        </button>
                      </div>
                      <div className="field" style={{ marginBottom: 0 }}>
                        <label htmlFor="hub-worker-token">接入令牌（可选，留空则不校验）</label>
                        <input
                          id="hub-worker-token"
                          className="input mono"
                          value={workerToken}
                          onChange={(e) => setWorkerToken(e.target.value)}
                          placeholder="设置一个共享口令，防止局域网陌生设备接入"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 模式二：连接到其他设备的主节点 */}
            <div
              className="card"
              style={modeCardStyle(hubMode === 'remote')}
              onClick={() => setHubMode('remote')}
            >
              <div className="row">
                <span
                  className="dot"
                  style={{
                    width: 14,
                    height: 14,
                    boxShadow:
                      hubMode === 'remote'
                        ? 'inset 0 0 0 4px var(--accent)'
                        : 'inset 0 0 0 1.5px var(--border-strong)',
                    background: 'var(--bg-0)',
                  }}
                />
                <span className="card-title grow">连接到其他设备的主节点（多机协同）</span>
              </div>
              <div className="muted" style={{ fontSize: 13.5, lineHeight: 1.55, paddingLeft: 22 }}>
                连接到另一台已开启「允许其他设备接入」的 Dynamicode 设备，共享对话、任务与多机算力。
              </div>

              {hubMode === 'remote' && (
                <div
                  className="col"
                  style={{
                    gap: 10,
                    marginTop: 4,
                    paddingTop: 10,
                    paddingLeft: 22,
                    borderTop: '0.5px solid var(--border)',
                  }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="field" style={{ marginBottom: 0 }}>
                    <label htmlFor="hub-remote-url">主节点地址</label>
                    <input
                      id="hub-remote-url"
                      className="input mono"
                      autoFocus
                      value={remoteHubUrl}
                      onChange={(e) => setRemoteHubUrl(e.target.value)}
                      placeholder="http://mac-mini.ts.net:5173 或 http://192.168.1.10:5173"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleSaveMode();
                      }}
                    />
                  </div>
                  {inTauri && (
                    <>
                      <div className="field" style={{ marginBottom: 0 }}>
                        <label htmlFor="hub-remote-token">接入令牌（若主节点已设置）</label>
                        <input
                          id="hub-remote-token"
                          className="input mono"
                          value={workerToken}
                          onChange={(e) => setWorkerToken(e.target.value)}
                          placeholder="选填"
                        />
                      </div>
                      <div className="row" style={{ marginTop: 2 }}>
                        <span className="grow" style={{ fontSize: 14 }}>
                          同时将本机作为执行节点加入协同网络
                        </span>
                        <ToggleSwitch
                          checked={connectWorkerInRemote}
                          onChange={setConnectWorkerInRemote}
                          ariaLabel="同时将本机作为执行节点加入协同网络"
                        />
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </ModalShell>
      );
    }

    default:
      return null;
  }
};
