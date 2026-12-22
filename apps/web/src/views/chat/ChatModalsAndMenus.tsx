import React, { useState } from 'react';
import type { BotMemoryKind } from '@dynamic/protocol';
import { GitHubRepoPicker } from '../../components/GitHubRepoPicker';
import { Icon } from '../../components/Icons';
import {
  ModalShell,
  PopoverMenuItem,
  SelectButton,
} from '../../components/Primitives';
import type { AppContextValue, ModalState, PopoverMenuState } from '../../types/view-context';
import { registerMenu, registerModal } from '../registry';
import {
  getBotConfig,
  getChannelById,
  getProjectById,
  MEM_KIND_LABEL,
  patchChatUiState,
} from './chatHelpers';
import { basenameOfPath, pickLocalDirectory } from './MessageAttachments';

/* ----------------------------------------------------------- modals */

const NewChannelModal: React.FC<{ modal: ModalState; ctx: AppContextValue }> = ({ modal, ctx }) => {
  const { snapshot, closeModal, dispatchAction, navigate, openModal, showToast, route } = ctx;
  const routeChannel = snapshot ? getChannelById(route.b, snapshot) : undefined;
  const initialProject =
    modal.data?.id !== undefined
      ? String(modal.data.id)
      : (routeChannel?.project ?? '');

  const [name, setName] = useState(String(modal.data?.name ?? ''));
  const [projectId, setProjectId] = useState<string>(initialProject);
  const [submitting, setSubmitting] = useState(false);

  if (!snapshot) return null;

  const selectedProj = projectId ? getProjectById(projectId, snapshot) : undefined;

  const handleCreate = async () => {
    const trimmed = name.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    const res = await dispatchAction<{ id?: string; channelId?: string }>('channel.create', {
      name: trimmed,
      project: projectId || undefined,
    });
    setSubmitting(false);
    if (res.ok) {
      closeModal();
      const newId = res.data?.id ?? res.data?.channelId;
      if (newId) navigate(`#/chat/${newId}`);
      if (!res.toast) showToast(`已新建频道「${trimmed}」`);
    }
  };

  return (
    <ModalShell
      open
      title="新建频道"
      onClose={closeModal}
      footer={
        <>
          <button type="button" className="btn" onClick={closeModal}>
            取消
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!name.trim() || submitting}
            onClick={() => void handleCreate()}
          >
            创建
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="ch-name">频道名称</label>
        <input
          id="ch-name"
          className="input"
          autoFocus
          placeholder="例如：会员小程序"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleCreate();
            }
          }}
        />
      </div>
      <div className="field">
        <label>属于</label>
        <div className="row" style={{ gap: 8 }}>
          <SelectButton
            boxed
            label={selectedProj ? selectedProj.name : '不属于项目'}
            onClick={(e) => {
              ctx.openMenu('chNewProjInline', e.currentTarget, undefined, (close) => (
                <>
                  {(snapshot?.projects ?? []).map((p) => (
                    <PopoverMenuItem
                      key={p.id}
                      label={p.name}
                      checked={projectId === p.id}
                      onClick={() => {
                        setProjectId(p.id);
                        close();
                      }}
                    />
                  ))}
                  <PopoverMenuItem
                    label="不属于项目"
                    checked={!projectId}
                    onClick={() => {
                      setProjectId('');
                      close();
                    }}
                  />
                  <div className="menu-sep" />
                  <PopoverMenuItem
                    icon="plus"
                    label="新项目…"
                    onClick={() => {
                      close();
                      openModal('newProject', { from: 'chat', name });
                    }}
                  />
                </>
              ));
            }}
          />
        </div>
      </div>
    </ModalShell>
  );
};

const NewProjectModal: React.FC<{ modal: ModalState; ctx: AppContextValue }> = ({ modal, ctx }) => {
  const { snapshot, closeModal, dispatchAction, navigate, showToast } = ctx;
  const [name, setName] = useState(String(modal.data?.name ?? ''));
  const [withLocalPath, setWithLocalPath] = useState(false);
  const [localPath, setLocalPath] = useState('');
  const [pickingDir, setPickingDir] = useState(false);
  const [withRepo, setWithRepo] = useState(false);
  const [repo, setRepo] = useState('');
  const [withDs, setWithDs] = useState(false);
  const [dsId, setDsId] = useState(snapshot?.designSystems[0]?.id ?? '');
  const [submitting, setSubmitting] = useState(false);

  const handlePickLocalDir = async () => {
    if (pickingDir) return;
    setPickingDir(true);
    try {
      const res = await pickLocalDirectory(localPath.trim() || undefined);
      if (res.ok && res.path) {
        setLocalPath(res.path);
        if (res.detectedRepo && !repo.trim()) {
          setWithRepo(true);
          setRepo(res.detectedRepo);
        }
        if (!name.trim()) {
          const suggested =
            basenameOfPath(res.path) ||
            (res.detectedRepo?.includes('/') ? res.detectedRepo.split('/')[1] : res.detectedRepo) ||
            '';
          if (suggested) setName(suggested);
        }
      } else if (!res.cancelled && res.error) {
        showToast(res.error);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '打开文件夹选择器失败');
    } finally {
      setPickingDir(false);
    }
  };

  const handleCreate = async () => {
    const trimmed = name.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    const res = await dispatchAction<{ id?: string; channelId?: string }>('project.create', {
      name: trimmed,
      localPath: withLocalPath && localPath.trim() ? localPath.trim() : null,
      repo: withRepo && repo.trim() ? repo.trim() : null,
      ds: withDs && dsId ? dsId : null,
      frame: 'web',
    });
    setSubmitting(false);
    if (res.ok) {
      closeModal();
      const chId = res.data?.channelId;
      if (modal.data?.from === 'chat' && chId) {
        navigate(`#/chat/${chId}`);
      } else if (modal.data?.from === 'proto') {
        navigate('#/proto');
      }
      if (!res.toast) showToast(`已创建项目「${trimmed}」和它的频道`);
    }
  };

  return (
    <ModalShell
      open
      title="新建项目"
      onClose={closeModal}
      footer={
        <>
          <button type="button" className="btn" onClick={closeModal}>
            取消
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!name.trim() || submitting}
            onClick={() => void handleCreate()}
          >
            创建
          </button>
        </>
      }
    >
      {/* Zero upfront choices: only name required; localPath, repo & design system are optional add-ons */}
      <div className="field">
        <label htmlFor="proj-name">项目名称</label>
        <input
          id="proj-name"
          className="input"
          autoFocus
          placeholder="例如：会员小程序、竞品调研"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleCreate();
            }
          }}
        />
      </div>

      {withLocalPath && (
        <div className="field">
          <label htmlFor="proj-local-path">本地目录</label>
          <div className="row" style={{ gap: 8 }}>
            <input
              id="proj-local-path"
              className="input mono grow"
              placeholder="例如：D:\Dynamic"
              value={localPath}
              onChange={(e) => setLocalPath(e.target.value)}
            />
            <button
              type="button"
              className="btn"
              disabled={pickingDir}
              onClick={() => void handlePickLocalDir()}
            >
              <Icon name="folder" size="sm" />
              {pickingDir ? '选择中…' : '选择文件夹'}
            </button>
          </div>
        </div>
      )}

      {withRepo && (
        <div className="field">
          <label>GitHub 仓库</label>
          <GitHubRepoPicker
            value={repo}
            onChange={(next) => {
              setRepo(next);
              if (!name.trim() && next.includes('/')) {
                setName(next.split('/')[1]);
              }
            }}
          />
        </div>
      )}

      {withDs && (snapshot?.designSystems.length ?? 0) > 0 && (
        <div className="field">
          <label>设计规范</label>
          <div className="seg wrap">
            {snapshot!.designSystems.map((d) => (
              <button
                key={d.id}
                type="button"
                className={dsId === d.id ? 'on' : ''}
                onClick={() => setDsId(d.id)}
              >
                {d.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {(!withLocalPath || !withRepo || (!withDs && (snapshot?.designSystems.length ?? 0) > 0)) && (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {!withLocalPath && (
            <button
              type="button"
              className="btn ghost add-opt"
              onClick={() => setWithLocalPath(true)}
            >
              <Icon name="folder" size="sm" />
              关联本地目录
            </button>
          )}
          {!withRepo && (
            <button
              type="button"
              className="btn ghost add-opt"
              onClick={() => setWithRepo(true)}
            >
              <Icon name="pr" size="sm" />
              关联 GitHub 仓库
            </button>
          )}
          {!withDs && (snapshot?.designSystems.length ?? 0) > 0 && (
            <button
              type="button"
              className="btn ghost add-opt"
              onClick={() => setWithDs(true)}
            >
              <Icon name="palette" size="sm" />
              使用设计规范
            </button>
          )}
        </div>
      )}
    </ModalShell>
  );
};

const DelChannelModal: React.FC<{ modal: ModalState; ctx: AppContextValue }> = ({ modal, ctx }) => {
  const { snapshot, closeModal, dispatchAction, navigate, showToast } = ctx;
  if (!snapshot) return null;
  const ch = getChannelById(String(modal.data?.id ?? ''), snapshot);
  if (!ch) return null;

  return (
    <ModalShell
      open
      title={`删除「${ch.name}」？`}
      onClose={closeModal}
      footer={
        <>
          <button type="button" className="btn" onClick={closeModal}>
            取消
          </button>
          <button
            type="button"
            className="btn danger-fill"
            onClick={async () => {
              const res = await dispatchAction('channel.delete', { id: ch.id });
              closeModal();
              if (res.ok) {
                navigate('#/chat/main');
                if (!res.toast) showToast(`已删除频道「${ch.name}」`);
              }
            }}
          >
            删除频道
          </button>
        </>
      }
    >
      <p style={{ margin: 0, color: 'var(--text-200)' }}>
        频道里的聊天记录和这个 Bot 的规则、记忆会删除。从这里开出的线程、会话和任务都保留。
      </p>
    </ModalShell>
  );
};

const MoveChannelModal: React.FC<{ modal: ModalState; ctx: AppContextValue }> = ({
  modal,
  ctx,
}) => {
  const { snapshot, closeModal, dispatchAction, showToast } = ctx;
  const ch = snapshot ? getChannelById(String(modal.data?.id ?? ''), snapshot) : undefined;
  const [projectId, setProjectId] = useState<string>(ch?.project ?? '');
  if (!ch || !snapshot) return null;

  const handleSave = async () => {
    const res = await dispatchAction('channel.update', {
      id: ch.id,
      project: projectId || null,
    });
    closeModal();
    if (res.ok && !res.toast) {
      const target = getProjectById(projectId, snapshot);
      showToast(
        target ? `「${ch.name}」移到了「${target.name}」` : `「${ch.name}」不再属于任何项目`,
      );
    }
  };

  return (
    <ModalShell
      open
      title={`移动「${ch.name}」到其他项目`}
      onClose={closeModal}
      footer={
        <>
          <button type="button" className="btn" onClick={closeModal}>
            取消
          </button>
          <button type="button" className="btn primary" onClick={() => void handleSave()}>
            确定
          </button>
        </>
      }
    >
      <div className="rows">
        {snapshot.projects.map((p) => (
          <button
            key={p.id}
            type="button"
            className="r click"
            style={{ width: '100%', textAlign: 'left' }}
            onClick={() => setProjectId(p.id)}
          >
            <Icon name="folder" size="sm" />
            <span className="lbl">{p.name}</span>
            {projectId === p.id && <Icon name="check" size="sm" />}
          </button>
        ))}
        <button
          type="button"
          className="r click"
          style={{ width: '100%', textAlign: 'left' }}
          onClick={() => setProjectId('')}
        >
          <Icon name="minus" size="sm" />
          <span className="lbl muted">不属于项目</span>
          {!projectId && <Icon name="check" size="sm" />}
        </button>
      </div>
    </ModalShell>
  );
};

const AddRuleModal: React.FC<{ modal: ModalState; ctx: AppContextValue }> = ({ modal, ctx }) => {
  const { snapshot, closeModal, dispatchAction } = ctx;
  const botId = String(modal.data?.id ?? 'main');
  const bot = snapshot ? getBotConfig(botId, snapshot) : null;
  const [text, setText] = useState('');

  const handleSave = async () => {
    const trimmed = text.trim();
    if (!trimmed || !bot) return;
    await dispatchAction('bot.update', { id: botId, rules: [...bot.rules, trimmed] });
    closeModal();
  };

  return (
    <ModalShell
      open
      title="添加规则"
      onClose={closeModal}
      footer={
        <>
          <button type="button" className="btn" onClick={closeModal}>
            取消
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!text.trim()}
            onClick={() => void handleSave()}
          >
            添加
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="add-rule-input">规则内容（每次请求都会带上）</label>
        <input
          id="add-rule-input"
          className="input"
          autoFocus
          placeholder="例如：合并到 main 前一定要先让我批准"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleSave();
            }
          }}
        />
      </div>
    </ModalShell>
  );
};

const AddMemoryModal: React.FC<{ modal: ModalState; ctx: AppContextValue }> = ({ modal, ctx }) => {
  const { closeModal, dispatchAction } = ctx;
  const botId = String(modal.data?.id ?? 'main');
  const [kind, setKind] = useState<BotMemoryKind>('pref');
  const [text, setText] = useState('');

  const handleSave = async () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    await dispatchAction('bot.memory.add', {
      id: botId,
      kind,
      text: trimmed,
      meta: '你 · 刚刚',
    });
    closeModal();
  };

  return (
    <ModalShell
      open
      title="添加记忆"
      onClose={closeModal}
      footer={
        <>
          <button type="button" className="btn" onClick={closeModal}>
            取消
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!text.trim()}
            onClick={() => void handleSave()}
          >
            记住
          </button>
        </>
      }
    >
      <div className="field">
        <label>类型</label>
        <div className="seg">
          {(['pref', 'proj', 'decide'] as const).map((k) => (
            <button
              key={k}
              type="button"
              className={kind === k ? 'on' : ''}
              onClick={() => setKind(k)}
            >
              {MEM_KIND_LABEL[k]}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <label htmlFor="add-mem-input">要记住什么</label>
        <textarea
          id="add-mem-input"
          className="input"
          rows={3}
          autoFocus
          placeholder="例如：按钮圆角统一 8，只有开关保留胶囊形"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
    </ModalShell>
  );
};

const ReportModal: React.FC<{ ctx: AppContextValue }> = ({ ctx }) => {
  const tests = [
    'LoginScreen renders with tokens',
    'removes RememberMe toggle',
    'social login row a11y labels',
    'code field sends sms once per 60s',
    'login button uses color.primary',
  ];
  return (
    <ModalShell
      open
      title="测试报告"
      onClose={ctx.closeModal}
      footer={
        <button type="button" className="btn primary" onClick={ctx.closeModal}>
          关闭
        </button>
      }
    >
      <div className="rows">
        {tests.map((name) => (
          <div key={name} className="r">
            <span style={{ color: 'var(--ok)', display: 'grid' }}>
              <Icon name="check" size="sm" />
            </span>
            <span className="lbl mono">{name}</span>
            <span className="muted">通过</span>
          </div>
        ))}
        <div className="r">
          <span className="lbl muted">还有 33 项全部通过</span>
        </div>
      </div>
    </ModalShell>
  );
};

/* ----------------------------------------------------------- menus */

function renderChAddMenu(_menu: PopoverMenuState, ctx: AppContextValue): React.ReactNode {
  return (
    <>
      <PopoverMenuItem
        icon="hash"
        label="新建频道"
        onClick={() => {
          ctx.closeMenu();
          ctx.openModal('newChannel');
        }}
      />
      <PopoverMenuItem
        icon="folder"
        label="新建项目"
        onClick={() => {
          ctx.closeMenu();
          ctx.openModal('newProject', { from: 'chat' });
        }}
      />
    </>
  );
}

function renderChMenu(menu: PopoverMenuState, ctx: AppContextValue): React.ReactNode {
  const { snapshot, closeMenu, navigate, openModal, dispatchAction, showToast, route } = ctx;
  if (!snapshot) return null;
  const ch = getChannelById(String(menu.data?.id ?? ''), snapshot);
  if (!ch) return null;

  const toggleMute = async () => {
    closeMenu();
    const nextMuted = !ch.muted;
    const res = await dispatchAction('channel.update', { id: ch.id, muted: nextMuted });
    if (res.ok && !res.toast) {
      showToast(
        nextMuted
          ? `已静音「${ch.name}」，需要你处理的事仍会通知你`
          : `已取消静音「${ch.name}」`,
      );
    }
  };

  if (ch.kind === 'bot') {
    return (
      <>
        <PopoverMenuItem
          icon="bot"
          label="Bot 设置"
          onClick={() => {
            closeMenu();
            navigate(`#/bot/${ch.id}`);
          }}
        />
        <PopoverMenuItem
          icon="bell"
          label={ch.muted ? '取消静音' : '静音'}
          onClick={() => void toggleMute()}
        />
      </>
    );
  }

  return (
    <>
      <PopoverMenuItem
        icon="bot"
        label="Bot 设置"
        onClick={() => {
          closeMenu();
          navigate(`#/bot/${ch.id}`);
        }}
      />
      <PopoverMenuItem
        icon="edit"
        label="重命名"
        onClick={() => {
          closeMenu();
          patchChatUiState({ renamingChannelId: ch.id });
        }}
      />
      <PopoverMenuItem
        icon="folder"
        label="移到其他项目"
        onClick={() => {
          closeMenu();
          openModal('moveChannel', { id: ch.id });
        }}
      />
      <PopoverMenuItem
        icon="bell"
        label={ch.muted ? '取消静音' : '静音'}
        onClick={() => void toggleMute()}
      />
      <div className="menu-sep" />
      <PopoverMenuItem
        icon="archive"
        label={ch.archived ? '移出归档' : '归档'}
        onClick={async () => {
          closeMenu();
          const nextArch = !ch.archived;
          const res = await dispatchAction('channel.update', { id: ch.id, archived: nextArch });
          if (res.ok) {
            if (!res.toast) {
              showToast(
                nextArch ? `已归档「${ch.name}」` : `「${ch.name}」已移出归档`,
              );
            }
            if (nextArch && route.a === 'chat' && route.b === ch.id) {
              navigate('#/chat/main');
            }
          }
        }}
      />
      <PopoverMenuItem
        icon="trash"
        label="删除频道"
        danger
        onClick={() => {
          closeMenu();
          openModal('delChannel', { id: ch.id });
        }}
      />
    </>
  );
}

function renderProjMenu(menu: PopoverMenuState, ctx: AppContextValue): React.ReactNode {
  const { closeMenu, openModal, navigate } = ctx;
  const projectId = String(menu.data?.id ?? '');
  return (
    <>
      <PopoverMenuItem
        icon="hash"
        label="在这个项目里新建频道"
        onClick={() => {
          closeMenu();
          openModal('newChannel', { id: projectId });
        }}
      />
      <PopoverMenuItem
        icon="proto"
        label="查看原型"
        onClick={() => {
          closeMenu();
          navigate('#/proto');
        }}
      />
      <PopoverMenuItem
        icon="kanban"
        label="查看任务"
        onClick={() => {
          closeMenu();
          navigate(`#/tasks/project/${projectId}`);
        }}
      />
      <PopoverMenuItem
        icon="settings"
        label="项目设置"
        onClick={() => {
          closeMenu();
          navigate('#/settings/projects');
        }}
      />
    </>
  );
}

function renderChatTitleMenu(menu: PopoverMenuState, ctx: AppContextValue): React.ReactNode {
  const { snapshot, closeMenu, navigate, openModal, dispatchAction, showToast, route } = ctx;
  if (!snapshot) return null;
  const ch = getChannelById(String(menu.data?.id ?? 'main'), snapshot);
  if (!ch) return null;

  return (
    <>
      <PopoverMenuItem
        icon="bot"
        label="Bot 设置"
        onClick={() => {
          closeMenu();
          navigate(`#/bot/${ch.id}`);
        }}
      />
      <PopoverMenuItem
        icon="bell"
        label={ch.muted ? '取消静音' : '静音'}
        onClick={async () => {
          closeMenu();
          const nextMuted = !ch.muted;
          const res = await dispatchAction('channel.update', { id: ch.id, muted: nextMuted });
          if (res.ok && !res.toast) {
            showToast(
              nextMuted ? '已静音，需要你处理的事仍会通知你' : '已取消静音',
            );
          }
        }}
      />
      <PopoverMenuItem
        icon="download"
        label="导出记录"
        onClick={() => {
          closeMenu();
          const botName = snapshot.bots[ch.id]?.name || ch.name;
          const title = ch.kind === 'bot' ? botName : ch.name;
          const msgs = snapshot.chatMessages[ch.id] ?? [];
          const lines: string[] = [
            `# ${title}`,
            '',
            `> 导出时间：${new Date().toLocaleString()}`,
            '',
          ];
          for (const msg of msgs) {
            switch (msg.k) {
              case 'day':
                lines.push(`## ${msg.text}`, '');
                break;
              case 'user':
                lines.push(`**你** (${msg.time})`, '', msg.text, '');
                break;
              case 'bot':
                lines.push(`**${botName}** (${msg.time})`, '', msg.text, '');
                break;
              case 'dispatch':
                lines.push(`> [新线程 ${msg.task}] ${msg.quote}`, '');
                break;
              case 'task':
                lines.push(
                  `> [任务进度 ${msg.task}]`,
                  ...msg.steps.map((s) => `> - [${s.status === 'done' ? 'x' : ' '}] ${s.text}`),
                  '',
                );
                break;
              case 'approval':
                lines.push(`> [需要批准] ${msg.title} — ${msg.body}`, '');
                break;
              case 'fork':
                lines.push(`> [转交线程 ${msg.task}] ${msg.text}`, '');
                break;
              case 'schedule': {
                const sc = snapshot.schedules.find((s) => s.id === msg.scheduleId);
                lines.push(`> [定时任务] ${sc ? sc.name : msg.scheduleId}`, '');
                break;
              }
              default:
                break;
            }
          }
          const markdown = lines.join('\n');
          const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `chat-${ch.id}.md`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          URL.revokeObjectURL(url);
          showToast(`已导出 chat-${ch.id}.md`);
        }}
      />
      {ch.id !== 'main' && (
        <>
          <div className="menu-sep" />
          <PopoverMenuItem
            icon="archive"
            label={ch.archived ? '移出归档' : '归档'}
            onClick={async () => {
              closeMenu();
              const nextArch = !ch.archived;
              const res = await dispatchAction('channel.update', {
                id: ch.id,
                archived: nextArch,
              });
              if (res.ok) {
                if (!res.toast) {
                  showToast(nextArch ? `已归档「${ch.name}」` : `「${ch.name}」已移出归档`);
                }
                if (nextArch && route.a === 'chat' && route.b === ch.id) {
                  navigate('#/chat/main');
                }
              }
            }}
          />
          <PopoverMenuItem
            icon="trash"
            label="删除频道"
            danger
            onClick={() => {
              closeMenu();
              openModal('delChannel', { id: ch.id });
            }}
          />
        </>
      )}
    </>
  );
}

function renderChProjMenu(menu: PopoverMenuState, ctx: AppContextValue): React.ReactNode {
  const { snapshot, closeMenu, dispatchAction, showToast } = ctx;
  if (!snapshot) return null;
  const ch = getChannelById(String(menu.data?.id ?? ''), snapshot);
  if (!ch) return null;

  const pickProject = async (projId: string | null) => {
    closeMenu();
    const res = await dispatchAction('channel.update', { id: ch.id, project: projId });
    if (res.ok && !res.toast) {
      const target = getProjectById(projId, snapshot);
      showToast(
        target ? `「${ch.name}」移到了「${target.name}」` : `「${ch.name}」不再属于任何项目`,
      );
    }
  };

  return (
    <>
      {snapshot.projects.map((p) => (
        <PopoverMenuItem
          key={p.id}
          label={p.name}
          checked={ch.project === p.id}
          onClick={() => void pickProject(p.id)}
        />
      ))}
      <PopoverMenuItem
        label="不属于项目"
        checked={!ch.project}
        onClick={() => void pickProject(null)}
      />
    </>
  );
}

function renderBotPresetMenu(menu: PopoverMenuState, ctx: AppContextValue): React.ReactNode {
  const { snapshot, closeMenu, dispatchAction, showToast } = ctx;
  const botId = String(menu.data?.id ?? 'main');
  if (!snapshot) return null;
  const bot = getBotConfig(botId, snapshot);

  return (
    <>
      {snapshot.botPresets.map((preset) => {
        const active = bot.presets.includes(preset.id);
        return (
          <PopoverMenuItem
            key={preset.id}
            label={preset.label}
            sub={`${preset.rules.length} 条规则`}
            checked={active}
            onClick={async () => {
              closeMenu();
              const nextPresets = active
                ? bot.presets.filter((p) => p !== preset.id)
                : [...bot.presets, preset.id];
              const res = await dispatchAction('bot.update', {
                id: botId,
                presets: nextPresets,
              });
              if (res.ok && !res.toast) {
                showToast(
                  active ? `已去掉预设「${preset.label}」` : `已加上预设「${preset.label}」`,
                );
              }
            }}
          />
        );
      })}
    </>
  );
}

function renderAttachMenu(menu: PopoverMenuState, ctx: AppContextValue): React.ReactNode {
  const onPickImages = menu.data?.onPickImages as (() => void) | undefined;
  const onPickFiles = menu.data?.onPickFiles as (() => void) | undefined;

  return (
    <>
      <PopoverMenuItem
        icon="image"
        label="添加图片"
        onClick={() => {
          ctx.closeMenu();
          onPickImages?.();
        }}
      />
      <PopoverMenuItem
        icon="clip"
        label="上传文件"
        onClick={() => {
          ctx.closeMenu();
          onPickFiles?.();
        }}
      />
    </>
  );
}

let registered = false;

export function registerChatModalsAndMenus(): void {
  if (registered) return;
  registered = true;

  // Modals
  registerModal('newChannel', (modal, ctx) => <NewChannelModal modal={modal} ctx={ctx} />);
  registerModal('newProject', (modal, ctx) => <NewProjectModal modal={modal} ctx={ctx} />);
  registerModal('delChannel', (modal, ctx) => <DelChannelModal modal={modal} ctx={ctx} />);
  registerModal('moveChannel', (modal, ctx) => <MoveChannelModal modal={modal} ctx={ctx} />);
  registerModal('addRule', (modal, ctx) => <AddRuleModal modal={modal} ctx={ctx} />);
  registerModal('addMemory', (modal, ctx) => <AddMemoryModal modal={modal} ctx={ctx} />);
  registerModal('report', (_modal, ctx) => <ReportModal ctx={ctx} />);

  // Menus (support both canonical names and Prototype aliases)
  registerMenu('chAddMenu', renderChAddMenu);
  registerMenu('chatAdd', renderChAddMenu);
  registerMenu('chMenu', renderChMenu);
  registerMenu('chCtx', renderChMenu);
  registerMenu('projMenu', renderProjMenu);
  registerMenu('projCtx', renderProjMenu);
  registerMenu('chatTitle', renderChatTitleMenu);
  registerMenu('chProj', renderChProjMenu);
  registerMenu('botPreset', renderBotPresetMenu);
  registerMenu('attach', renderAttachMenu);
}
