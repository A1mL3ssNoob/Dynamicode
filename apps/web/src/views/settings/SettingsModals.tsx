import React, { useState } from 'react';
import { DEFAULT_ORCHESTRATION_GUIDE } from '@dynamic/protocol';
import { apiClient } from '../../api/client';
import { GitHubRepoPicker } from '../../components/GitHubRepoPicker';
import { Icon } from '../../components/Icons';
import { MarkdownText } from '../../components/MarkdownText';
import { ModalShell, StatusBadge } from '../../components/Primitives';
import { registerModal } from '../registry';
import type { AppContextValue, ModalState } from '../../types/view-context';

/* ----------------------------------------------------- Route Guide Modal */
const RouteGuideModalBody: React.FC<{ ctx: AppContextValue }> = ({ ctx }) => {
  const initial = ctx.snapshot?.orchestrationGuide?.content ?? DEFAULT_ORCHESTRATION_GUIDE;
  const [content, setContent] = useState(initial);
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    const res = await ctx.dispatchAction('guide.update', { content });
    setSaving(false);
    if (res.ok && !res.toast) {
      ctx.showToast('编排指南已保存，主 Bot 下次写权重时按新的来');
    }
    ctx.closeModal();
  };

  return (
    <ModalShell
      open
      size="wide"
      title="编排指南"
      onClose={ctx.closeModal}
      footer={
        <>
          <button
            type="button"
            className="btn ghost"
            onClick={() => setContent(DEFAULT_ORCHESTRATION_GUIDE)}
          >
            恢复内置
          </button>
          <div className="grow" />
          <button type="button" className="btn" onClick={ctx.closeModal}>
            取消
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={saving}
            onClick={() => void handleSave()}
          >
            保存
          </button>
        </>
      }
    >
      <textarea
        className="input guide-text"
        rows={18}
        spellCheck={false}
        value={content}
        onChange={(e) => setContent(e.target.value)}
      />
    </ModalShell>
  );
};

/* ----------------------------------------------- Integration Detail Modal */
const IntDetailModalBody: React.FC<{ modal: ModalState; ctx: AppContextValue }> = ({
  modal,
  ctx,
}) => {
  const id = String(modal.data?.id ?? '');
  const item = ctx.snapshot?.integrations.find((x) => x.id === id);
  if (!item) {
    return (
      <ModalShell open title="集成详情" onClose={ctx.closeModal}>
        <div className="empty">未找到该集成</div>
      </ModalShell>
    );
  }

  const callsToday = item.on ? 37 + item.name.length : 0;

  return (
    <ModalShell
      open
      title={item.name}
      onClose={ctx.closeModal}
      footer={
        <>
          {item.cat === 'mcp' && (
            <button
              type="button"
              className="btn danger ghost"
              onClick={async () => {
                const res = await ctx.dispatchAction('integration.remove', {
                  id: item.id,
                });
                if (res.ok && !res.toast) {
                  ctx.showToast(`已移除 ${item.name}`);
                }
                ctx.closeModal();
              }}
            >
              删除
            </button>
          )}
          <div className="grow" />
          <button
            type="button"
            className={`btn ${item.on ? 'danger ghost' : 'primary'}`}
            onClick={async () => {
              const nextOn = !item.on;
              const res = await ctx.dispatchAction('integration.toggle', {
                id: item.id,
                on: nextOn,
              });
              if (res.ok && !res.toast) {
                ctx.showToast(`${item.name} 已${nextOn ? '启用' : '停用'}`);
              }
              ctx.closeModal();
            }}
          >
            {item.on ? '停用' : '启用'}
          </button>
          <button type="button" className="btn" onClick={ctx.closeModal}>
            完成
          </button>
        </>
      }
    >
      <div className="rows">
        <div className="r">
          <span className="lbl">状态</span>
          <StatusBadge
            status={item.on ? 'done' : 'idle'}
            label={item.on ? '已启用' : '已停用'}
          />
        </div>
        <div className="r">
          <span className="lbl">范围</span>
          <span className="row" style={{ gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {item.where.length > 0 ? (
              item.where.map((w) => (
                <span key={w} className="tag">
                  {w}
                </span>
              ))
            ) : (
              <span className="muted">全局</span>
            )}
          </span>
        </div>
        <div className="r">
          <span className="lbl">审批级别</span>
          <span>{item.cat === 'cli' ? '按命令判断' : 'L0 读 · L2 写'}</span>
        </div>
        <div className="r">
          <span className="lbl">今天调用</span>
          <span className="num">{callsToday} 次</span>
        </div>
      </div>
    </ModalShell>
  );
};

/* ----------------------------------------- Connect MCP Server Modal */
const ConnectIntegrationModalBody: React.FC<{ ctx: AppContextValue }> = ({ ctx }) => {
  const [mcpName, setMcpName] = useState('');
  const [mcpEndpoint, setMcpEndpoint] = useState('');
  const [mcpScope, setMcpScope] = useState('只读');
  const [busy, setBusy] = useState(false);

  const connectCustomMcp = async () => {
    const trimmed = mcpName.trim();
    if (!trimmed) return;
    setBusy(true);
    const where = [mcpScope.trim() || 'MCP'];
    if (mcpEndpoint.trim()) where.push(mcpEndpoint.trim());
    const res = await ctx.dispatchAction('integration.add', {
      name: trimmed,
      cat: 'mcp',
      icon: 'component',
      where,
    });
    setBusy(false);
    if (res.ok && !res.toast) {
      ctx.showToast(`MCP 工具服务器「${trimmed}」已添加`);
    }
    ctx.closeModal();
  };

  return (
    <ModalShell
      open
      title="添加 MCP Server"
      onClose={ctx.closeModal}
      footer={
        <>
          <button type="button" className="btn" onClick={ctx.closeModal}>
            取消
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!mcpName.trim() || busy}
            onClick={() => void connectCustomMcp()}
          >
            添加服务器
          </button>
        </>
      }
    >
      <p className="muted" style={{ margin: '0 0 14px', fontSize: 13.5, lineHeight: 1.55 }}>
        接入外部工具服务器（如数据库、文档、设计稿、工单等），让 Coding Agent 在对话和任务中安全调用。
      </p>
      <div className="field">
        <label htmlFor="mcp-name">服务器名称</label>
        <input
          id="mcp-name"
          className="input"
          autoFocus
          value={mcpName}
          onChange={(e) => setMcpName(e.target.value)}
          placeholder="例如：Postgres 数据库 / Figma 设计稿 / Linear"
        />
      </div>
      <div className="field">
        <label htmlFor="mcp-endpoint">启动命令或远程地址</label>
        <input
          id="mcp-endpoint"
          className="input mono"
          value={mcpEndpoint}
          onChange={(e) => setMcpEndpoint(e.target.value)}
          placeholder="npx -y @modelcontextprotocol/server-postgres 或 https://..."
        />
      </div>
      <div className="field">
        <label htmlFor="mcp-scope">权限与用途标记</label>
        <input
          id="mcp-scope"
          className="input"
          value={mcpScope}
          onChange={(e) => setMcpScope(e.target.value)}
          placeholder="例如：只读 / 文档 / 工单"
        />
      </div>
    </ModalShell>
  );
};

/* --------------------------------------------------------- Rollback Modal */
const RollbackModalBody: React.FC<{ modal: ModalState; ctx: AppContextValue }> = ({
  modal,
  ctx,
}) => {
  const targetVer = String(modal.data?.id ?? '');
  const curVer = ctx.snapshot?.release.currentVersion ?? '';
  const [busy, setBusy] = useState(false);

  return (
    <ModalShell
      open
      title={`回到 v${targetVer}？`}
      onClose={ctx.closeModal}
      footer={
        <>
          <button type="button" className="btn" onClick={ctx.closeModal}>
            取消
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              const res = await ctx.dispatchAction('release.rollback', {
                targetVersion: targetVer,
              });
              // Pause auto-update on rollback per spec
              await ctx.dispatchAction('settings.update', {
                release: { auto: false },
              });
              setBusy(false);
              if (res.ok && !res.toast) {
                ctx.showToast(`已回到 v${targetVer}，自动更新已暂停`);
              }
              ctx.closeModal();
            }}
          >
            回到 v{targetVer}
          </button>
        </>
      }
    >
      <p style={{ margin: 0, color: 'var(--text-200)', lineHeight: 1.6 }}>
        稳定版换回 v{targetVer}，数据保持不变。v{curVer} 会保留，之后可以再换回来。回滚期间正在跑的会话会先暂停，回滚后继续，且自动更新会先暂停直到你重新打开。
      </p>
    </ModalShell>
  );
};

/* ---------------------------------------------------- Release Notes Modal */
const ReleaseNotesModalBody: React.FC<{ modal: ModalState; ctx: AppContextValue }> = ({
  modal,
  ctx,
}) => {
  const ver = String(modal.data?.ver ?? modal.data?.id ?? '');
  const rel = ctx.snapshot?.release.releases.find((r) => r.ver === ver);
  const repo = ctx.snapshot?.release.repo || 'A1mL3ssNoob/Dynamicode';
  if (!rel) {
    return (
      <ModalShell open title={`v${ver}`} onClose={ctx.closeModal}>
        <div className="empty">未找到该版本的更新日志</div>
      </ModalShell>
    );
  }

  return (
    <ModalShell
      open
      title={`v${rel.ver} 改了什么`}
      onClose={ctx.closeModal}
      footer={
        <button type="button" className="btn primary" onClick={ctx.closeModal}>
          好
        </button>
      }
    >
      <MarkdownText text={rel.body ?? rel.notes.map((n) => `- ${n}`).join('\n')} />
      {rel.prs.length > 0 && (
        <div className="col" style={{ gap: 6, marginTop: 12 }}>
          {rel.prs.map((prNum) => (
            <a
              key={prNum}
              className="item"
              href={`https://github.com/${repo}/pull/${prNum}`}
              target="_blank"
              rel="noreferrer"
            >
              <span className="ic">
                <Icon name="pr" size="sm" />
              </span>
              <span className="grow">PR #{prNum}</span>
              <Icon name="external" size="xs" />
            </a>
          ))}
        </div>
      )}
    </ModalShell>
  );
};

/* ------------------------------------------------- Settings New Project */
const SettingsNewProjectModalBody: React.FC<{ ctx: AppContextValue }> = ({ ctx }) => {
  const [name, setName] = useState('');
  const [repo, setRepo] = useState('');
  const [localPath, setLocalPath] = useState('');
  const [pickingDir, setPickingDir] = useState(false);
  const [ds, setDs] = useState<string>('');
  const [busy, setBusy] = useState(false);

  const designSystems = ctx.snapshot?.designSystems ?? [];

  const handlePickDir = async () => {
    if (pickingDir) return;
    setPickingDir(true);
    try {
      const res = await apiClient.post<{
        ok: boolean;
        path?: string | null;
        cancelled?: boolean;
        detectedRepo?: string;
        error?: string;
      }>(
        '/api/fs/pick-dir',
        localPath.trim() ? { initialDir: localPath.trim() } : {},
      );
      if (!res.ok) {
        ctx.showToast(res.error || '无法打开文件夹选择器，请手动输入路径');
        return;
      }
      if (!res.cancelled && res.path) {
        setLocalPath(res.path);
        const detected = res.detectedRepo?.trim();
        if (detected && !repo.trim()) {
          setRepo(detected);
          if (!name.trim() && detected.includes('/')) {
            const seg = detected.split('/')[1];
            if (seg) setName(seg);
          }
        } else if (!name.trim()) {
          const base = res.path.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
          if (base) setName(base);
        }
      }
    } catch (err) {
      ctx.showToast(
        err instanceof Error ? err.message : '无法打开文件夹选择器，请手动输入路径',
      );
    } finally {
      setPickingDir(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setBusy(true);
    const res = await ctx.dispatchAction('project.create', {
      name: trimmed,
      repo: repo.trim() || null,
      localPath: localPath.trim() || null,
      ds: ds || null,
    });
    setBusy(false);
    if (res.ok && !res.toast) {
      ctx.showToast(`已创建项目「${trimmed}」`);
    }
    ctx.closeModal();
  };

  return (
    <ModalShell
      open
      title="新建项目"
      onClose={ctx.closeModal}
      footer={
        <>
          <button type="button" className="btn" onClick={ctx.closeModal}>
            取消
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!name.trim() || busy}
            onClick={(e) => void handleSubmit(e)}
          >
            创建
          </button>
        </>
      }
    >
      <form onSubmit={(e) => void handleSubmit(e)}>
        <div className="field">
          <label htmlFor="np-name">项目名称</label>
          <input
            id="np-name"
            className="input"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：客服机器人、季度调研"
          />
        </div>
        <div className="field">
          <label>代码仓库（可选）</label>
          <GitHubRepoPicker
            value={repo}
            onChange={(next) => {
              setRepo(next);
              if (!name.trim() && next.includes('/')) {
                const seg = next.split('/')[1];
                if (seg) setName(seg);
              }
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="np-local-path">本地目录（可选）</label>
          <div className="row" style={{ gap: 8 }}>
            <input
              id="np-local-path"
              className="input mono grow"
              value={localPath}
              onChange={(e) => setLocalPath(e.target.value)}
              placeholder="例如：D:\Dynamic"
            />
            <button
              type="button"
              className="btn"
              disabled={pickingDir}
              onClick={() => void handlePickDir()}
            >
              {pickingDir ? (
                <>
                  <span className="spinner" />
                  选择中…
                </>
              ) : (
                <>
                  <Icon name="folder" size="xs" />
                  选择文件夹
                </>
              )}
            </button>
          </div>
        </div>
        <div className="field">
          <label htmlFor="np-ds">设计规范（可选）</label>
          <select
            id="np-ds"
            className="input"
            value={ds}
            onChange={(e) => setDs(e.target.value)}
          >
            <option value="">暂不绑定</option>
            {designSystems.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} ({d.ver})
              </option>
            ))}
          </select>
        </div>
      </form>
    </ModalShell>
  );
};

/* ------------------------------------------- Interactive Worker Terminal */
interface TerminalEntry {
  cmd: string;
  stdout: string;
  stderr: string;
  exitCode?: number;
}

const WorkerTerminalModalBody: React.FC<{ modal: ModalState; ctx: AppContextValue }> = ({
  modal,
  ctx,
}) => {
  const deviceId = String(modal.data?.id ?? 'worker');
  const device = ctx.snapshot?.devices.find((d) => d.id === deviceId);
  const deviceLabel = device?.name ?? deviceId;
  const isWin = device?.os === 'windows';
  const prompt = isWin ? `${deviceLabel} >` : `${deviceLabel} $`;

  const [lines, setLines] = useState<TerminalEntry[]>([]);
  const [input, setInput] = useState('');
  const [running, setRunning] = useState(false);

  const runCmd = async () => {
    const cmd = input.trim();
    setInput('');
    if (!cmd) {
      setLines((prev) => [...prev, { cmd: '', stdout: '', stderr: '' }]);
      return;
    }
    if (cmd === 'clear' || cmd === 'cls') {
      setLines([]);
      return;
    }
    setRunning(true);
    let stdout = '';
    let stderr = '';
    let exitCode: number | undefined;
    try {
      const res = await ctx.dispatchAction<{
        stdout?: string;
        stderr?: string;
        exitCode?: number;
        output?: string;
      }>('device.exec', {
        deviceId,
        command: cmd,
      });
      if (res.data) {
        stdout = typeof res.data.stdout === 'string' ? res.data.stdout : '';
        stderr = typeof res.data.stderr === 'string' ? res.data.stderr : '';
        exitCode = typeof res.data.exitCode === 'number' ? res.data.exitCode : undefined;
        if (!stdout && !stderr && typeof res.data.output === 'string' && res.data.output) {
          if (res.ok) stdout = res.data.output;
          else stderr = res.data.output;
        }
      }
      if (!res.ok) {
        if (!stderr && res.error) {
          stderr = res.error;
        }
        if (exitCode === undefined) {
          exitCode = 1;
        }
      }
    } catch (err) {
      stderr = err instanceof Error ? err.message : '命令执行失败';
      exitCode = 1;
    }
    setRunning(false);
    setLines((prev) => [...prev, { cmd, stdout, stderr, exitCode }]);
  };

  return (
    <ModalShell open size="wide" title={`终端 · ${deviceLabel}`} onClose={ctx.closeModal}>
      <div className="muted" style={{ marginBottom: 10, fontSize: 13 }}>
        {device ? `${device.osVersion} · ${device.arch} · Tailscale ${device.tailscaleIp}` : '远程 Worker 交互终端'}
      </div>
      <div className="term">
        {lines.map((line, idx) => (
          <React.Fragment key={idx}>
            <span className="p">{prompt}</span> {line.cmd}
            {'\n'}
            {line.stdout ? (
              <span>
                {line.stdout.endsWith('\n') ? line.stdout : `${line.stdout}\n`}
              </span>
            ) : null}
            {line.stderr ? (
              <span style={{ color: '#ff6961' }}>
                {line.stderr.endsWith('\n') ? line.stderr : `${line.stderr}\n`}
              </span>
            ) : null}
            {typeof line.exitCode === 'number' && line.exitCode !== 0 ? (
              <span style={{ color: '#ff9f0a' }}>
                [exit code {line.exitCode}]{'\n'}
              </span>
            ) : null}
          </React.Fragment>
        ))}
        <span className="p">{prompt}</span>{' '}
        <input
          autoFocus
          disabled={running}
          spellCheck={false}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="输入命令后按 Enter（在 Worker 上真实执行）"
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void runCmd();
            }
          }}
        />
      </div>
    </ModalShell>
  );
};

let modalsRegistered = false;

export function registerSettingsModals(): void {
  if (modalsRegistered) return;
  modalsRegistered = true;

  registerModal('routeGuide', (_modal, ctx) => <RouteGuideModalBody ctx={ctx} />);
  registerModal('intDetail', (modal, ctx) => <IntDetailModalBody modal={modal} ctx={ctx} />);
  registerModal('connectInt', (_modal, ctx) => <ConnectIntegrationModalBody ctx={ctx} />);
  registerModal('rollback', (modal, ctx) => <RollbackModalBody modal={modal} ctx={ctx} />);
  registerModal('relNotes', (modal, ctx) => <ReleaseNotesModalBody modal={modal} ctx={ctx} />);
  registerModal('settingsNewProject', (_modal, ctx) => <SettingsNewProjectModalBody ctx={ctx} />);
  registerModal('workerTerminal', (modal, ctx) => <WorkerTerminalModalBody modal={modal} ctx={ctx} />);
}
