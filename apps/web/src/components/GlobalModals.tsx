import React, { useEffect, useState } from 'react';
import { Icon } from './Icons';
import { ModalShell, StatusBadge } from './Primitives';
import { CommandPalette } from './CommandPalette';
import { ShortcutModal } from './ShortcutModal';
import { useApp } from '../store/AppContext';
import { getRegisteredModal } from '../views/registry';
import { getHubBaseUrl, isTauriRuntime, setHubBaseUrl } from '../api/client';

export const GlobalModals: React.FC = () => {
  const ctx = useApp();
  const { modal, closeModal, snapshot, dispatchAction, showToast } = ctx;

  const [rejectText, setRejectText] = useState('');
  const [termLines, setTermLines] = useState<Array<{ cmd?: string; out?: string }>>([]);
  const [termInput, setTermInput] = useState('');
  const [ciRunNum, setCiRunNum] = useState<number | null>(null);
  const [hubUrlInput, setHubUrlInput] = useState('');

  useEffect(() => {
    if (modal?.type === 'hubConfig') {
      setHubUrlInput(getHubBaseUrl());
    }
  }, [modal?.type]);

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
      const storedPacket =
        snapshot?.handoffs?.[id] ??
        snapshot?.handoffs?.[threadId] ??
        Object.values(snapshot?.handoffs ?? {})[0];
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
          title={`交接包 · ${threadId || id}`}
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
      return (
        <ModalShell
          open
          title="配置 Hub 地址"
          onClose={closeModal}
          footer={
            <>
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  const next = setHubBaseUrl('');
                  setHubUrlInput(next);
                  showToast('已恢复默认 Hub 地址');
                  closeModal();
                }}
              >
                恢复默认
              </button>
              <div className="grow" />
              <button type="button" className="btn" onClick={closeModal}>
                取消
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  const next = setHubBaseUrl(hubUrlInput);
                  showToast(next ? `正在连接 ${next}` : '已切回同源 Hub');
                  closeModal();
                }}
              >
                保存并连接
              </button>
            </>
          }
        >
          <div className="rows" style={{ marginBottom: 14 }}>
            <div className="r">
              <span className="lbl">当前状态</span>
              <StatusBadge status={statusKind} label={statusLabel} />
            </div>
            <div className="r">
              <span className="lbl">运行环境</span>
              <span className="muted">{isTauriRuntime() ? '桌面客户端 (Tauri v2)' : 'Web / PWA'}</span>
            </div>
          </div>
          <div className="field">
            <label htmlFor="hub-url-input">Hub 服务地址</label>
            <input
              id="hub-url-input"
              className="input mono"
              autoFocus
              value={hubUrlInput}
              onChange={(e) => setHubUrlInput(e.target.value)}
              placeholder="http://127.0.0.1:5173 或 http://mac-mini:5173"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const next = setHubBaseUrl(hubUrlInput);
                  showToast(next ? `正在连接 ${next}` : '已切回同源 Hub');
                  closeModal();
                }
              }}
            />
          </div>
        </ModalShell>
      );
    }

    default:
      return null;
  }
};
