import React, { useState } from 'react';
import { DEFAULT_ORCHESTRATION_GUIDE } from '@dynamic/protocol';
import { Icon, type IconName } from '../../components/Icons';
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

/* ----------------------------------------- Connect Integration / MCP Modal */
interface SuggestedInt {
  name: string;
  icon: IconName;
  desc: string;
  cat: 'cli' | 'mcp' | 'hook' | 'ci';
  where: string[];
}

const SUGGESTED_INTEGRATIONS: SuggestedInt[] = [
  { name: 'App Store Connect', icon: 'phone', desc: 'TestFlight 与上架', cat: 'mcp', where: ['审核状态', 'TestFlight'] },
  { name: 'Google Play Console', icon: 'phone', desc: '内测与上架', cat: 'mcp', where: ['内测发布'] },
  { name: 'Supabase', icon: 'package', desc: '数据库 · 只读', cat: 'mcp', where: ['数据库', '只读'] },
  { name: 'Cloudflare', icon: 'zap', desc: '部署与 DNS 回调', cat: 'hook', where: ['部署回调'] },
  { name: 'Datadog', icon: 'alert', desc: '日志与告警监控', cat: 'mcp', where: ['监控', '告警'] },
];

const ConnectIntegrationModalBody: React.FC<{ ctx: AppContextValue }> = ({ ctx }) => {
  const [mode, setMode] = useState<'list' | 'mcp'>('list');
  const [mcpName, setMcpName] = useState('');
  const [mcpEndpoint, setMcpEndpoint] = useState('');
  const [mcpScope, setMcpScope] = useState('只读');
  const [busy, setBusy] = useState(false);

  const connectPreset = async (preset: SuggestedInt) => {
    setBusy(true);
    const res = await ctx.dispatchAction('integration.add', {
      name: preset.name,
      cat: preset.cat,
      icon: preset.icon,
      where: preset.where,
    });
    setBusy(false);
    if (res.ok && !res.toast) {
      ctx.showToast(`${preset.name} 已连接`);
    }
    ctx.closeModal();
  };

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
      ctx.showToast(`MCP 服务器「${trimmed}」已添加`);
    }
    ctx.closeModal();
  };

  return (
    <ModalShell
      open
      title={mode === 'mcp' ? '添加自定义 MCP Server' : '添加集成 / MCP Server'}
      onClose={ctx.closeModal}
      footer={
        mode === 'mcp' ? (
          <>
            <button type="button" className="btn ghost" onClick={() => setMode('list')}>
              返回列表
            </button>
            <div className="grow" />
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
        ) : undefined
      }
    >
      {mode === 'list' ? (
        <div className="rows">
          {SUGGESTED_INTEGRATIONS.map((item) => (
            <div key={item.name} className="r">
              <div className="tile" style={{ width: 34, height: 34 }}>
                <Icon name={item.icon} size="sm" />
              </div>
              <span className="lbl">{item.name}</span>
              <span className="muted">{item.desc}</span>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void connectPreset(item)}
              >
                连接
              </button>
            </div>
          ))}
          <div className="r">
            <div className="tile" style={{ width: 34, height: 34 }}>
              <Icon name="component" size="sm" />
            </div>
            <span className="lbl">自定义 MCP Server</span>
            <span className="muted">填写命令或 SSE/HTTP 地址</span>
            <button type="button" className="btn primary" onClick={() => setMode('mcp')}>
              配置
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="field">
            <label htmlFor="mcp-name">服务器名称</label>
            <input
              id="mcp-name"
              className="input"
              autoFocus
              value={mcpName}
              onChange={(e) => setMcpName(e.target.value)}
              placeholder="例如：Linear MCP / 内部监控"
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
            <label htmlFor="mcp-scope">权限标记</label>
            <input
              id="mcp-scope"
              className="input"
              value={mcpScope}
              onChange={(e) => setMcpScope(e.target.value)}
              placeholder="例如：只读 / 工单"
            />
          </div>
        </>
      )}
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
      <ul className="rel-notes">
        {rel.notes.map((n, idx) => (
          <li key={idx}>{n}</li>
        ))}
      </ul>
      {rel.prs.length > 0 && (
        <div className="col" style={{ gap: 6, marginTop: 12 }}>
          {rel.prs.map((prNum) => (
            <button
              key={prNum}
              type="button"
              className="item"
              onClick={() => ctx.showToast(`已在浏览器打开 PR #${prNum}`)}
            >
              <span className="ic">
                <Icon name="pr" size="sm" />
              </span>
              <span className="grow">PR #{prNum}</span>
              <Icon name="external" size="xs" />
            </button>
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
  const [ds, setDs] = useState<string>('');
  const [busy, setBusy] = useState(false);

  const designSystems = ctx.snapshot?.designSystems ?? [];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setBusy(true);
    const res = await ctx.dispatchAction('project.create', {
      name: trimmed,
      repo: repo.trim() || null,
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
          <label htmlFor="np-repo">代码仓库（可选）</label>
          <input
            id="np-repo"
            className="input mono"
            value={repo}
            onChange={(e) => setRepo(e.target.value)}
            placeholder="例如：you/my-app（非代码项目留空即可）"
          />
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
