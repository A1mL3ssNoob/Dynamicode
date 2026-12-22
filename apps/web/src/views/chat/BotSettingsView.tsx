import React, { useEffect, useState } from 'react';
import type { BotMemoryKind, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import { MainHeader, SelectButton } from '../../components/Primitives';
import { useApp } from '../../store/AppContext';
import {
  BOT_COLORS,
  getBotConfig,
  getBotTokensK,
  getChannelById,
  getChannelProject,
  getThreadProject,
  MEM_KIND_LABEL,
  patchChatUiState,
  REPORT_OPTIONS,
  TONE_OPTIONS,
  useChatUiState,
} from './chatHelpers';

export interface BotSettingsViewProps {
  channelId: string | undefined;
  snapshot: WorkspaceSnapshot;
}

export const BotSettingsView: React.FC<BotSettingsViewProps> = ({ channelId, snapshot }) => {
  const {
    navigate,
    goBack,
    openMenu,
    openModal,
    dispatchAction,
    showToast,
    getModelName,
    mobileListOpen,
    setMobileListOpen,
  } = useApp();
  const ui = useChatUiState();

  const channel =
    getChannelById(channelId, snapshot) ??
    getChannelById('main', snapshot) ??
    snapshot.channels[0];

  const bot = getBotConfig(channel?.id ?? 'main', snapshot);
  const isMain = channel?.kind === 'bot';

  const [botName, setBotName] = useState(bot.name);
  const [chName, setChName] = useState(channel?.name ?? '');
  const [newRule, setNewRule] = useState('');
  const [newMemory, setNewMemory] = useState('');

  useEffect(() => {
    setBotName(bot.name);
  }, [bot.id, bot.name]);

  useEffect(() => {
    setChName(channel?.name ?? '');
  }, [channel?.id, channel?.name]);

  if (!channel) {
    return (
      <>
        <MainHeader
          bordered
          showBack
          onBack={() => goBack('#/chat/main')}
          left={<span className="head-title">Bot 设置</span>}
        />
        <div className="main-body scroll">
          <div className="empty">未找到频道</div>
        </div>
      </>
    );
  }

  const tokensK = getBotTokensK(bot, snapshot);
  const project = getChannelProject(channel, snapshot);
  const mainModelId = snapshot.settings.mainModel || snapshot.models[0]?.id || '';
  const mainModelName = mainModelId ? getModelName(mainModelId) : '未配置（请先登录 Coding Agent）';

  // Build context boundary rows matching Prototype/app/views/channels.js `ctxRows()`
  const prefAndDecideCount = bot.memories.filter((m) => m.kind !== 'proj').length;
  const alwaysDesc = [
    bot.presets.length ? `预设 ${bot.presets.length}` : '',
    bot.rules.length ? `规则 ${bot.rules.length}` : '',
    prefAndDecideCount ? `偏好和决定 ${prefAndDecideCount}` : '',
    `${tokensK}K tokens`,
  ]
    .filter(Boolean)
    .join(' · ');

  const contextRows: Array<[string, string]> = (() => {
    if (isMain) {
      return [
        ['每次都带', alwaysDesc],
        ['用到再取', `${snapshot.projects.length} 个项目的记忆和线程`],
      ];
    }
    const threadCount = snapshot.threads.filter(
      (t) => !t.archived && getThreadProject(t, snapshot)?.id === project?.id && Boolean(project),
    ).length;
    const projMemCount = bot.memories.filter((m) => m.kind === 'proj').length;
    const onDemandDesc =
      [
        projMemCount ? `项目记忆 ${projMemCount} 条` : '',
        project && threadCount ? `线程 ${threadCount} 个` : '',
        project?.repo ? `仓库 ${project.repo}` : '',
      ]
        .filter(Boolean)
        .join(' · ') || '还没有';
    return [
      ['每次都带', alwaysDesc],
      ['用到再取', onDemandDesc],
      ['带不进来', project ? '其他项目的记忆、线程和密钥' : '各项目的记忆、线程和密钥'],
    ];
  })();

  const memTab = ui.botMemTab;
  const filteredMemories = bot.memories.filter((m) => memTab === 'all' || m.kind === memTab);

  const commitBotName = async () => {
    const trimmed = botName.trim();
    if (!trimmed) {
      setBotName(bot.name);
      return;
    }
    if (trimmed !== bot.name) {
      await dispatchAction('bot.update', { id: channel.id, name: trimmed });
    }
  };

  const commitChannelName = async () => {
    const trimmed = chName.trim();
    if (!trimmed) {
      setChName(channel.name);
      return;
    }
    if (trimmed !== channel.name) {
      await dispatchAction('channel.update', { id: channel.id, name: trimmed });
    }
  };

  const handleAddRule = async () => {
    const text = newRule.trim();
    if (!text) return;
    setNewRule('');
    await dispatchAction('bot.update', {
      id: channel.id,
      rules: [...bot.rules, text],
    });
  };

  const handleDeleteRule = async (idx: number) => {
    const nextRules = bot.rules.filter((_, i) => i !== idx);
    await dispatchAction('bot.update', { id: channel.id, rules: nextRules });
  };

  const handleRemovePreset = async (presetId: string) => {
    const nextPresets = bot.presets.filter((k) => k !== presetId);
    const label = snapshot.botPresets.find((p) => p.id === presetId)?.label ?? presetId;
    const res = await dispatchAction('bot.update', { id: channel.id, presets: nextPresets });
    if (res.ok && !res.toast) {
      showToast(`已去掉预设「${label}」`);
    }
  };

  const handleAddMemory = async () => {
    const text = newMemory.trim();
    if (!text) return;
    const kind: BotMemoryKind = memTab === 'all' ? 'pref' : memTab;
    setNewMemory('');
    await dispatchAction('bot.memory.add', {
      id: channel.id,
      kind,
      text,
      meta: '你 · 刚刚',
    });
  };

  const handleDeleteMemory = async (memoryId: string, text: string) => {
    const res = await dispatchAction('bot.memory.remove', { id: channel.id, memoryId });
    if (res.ok && !res.toast) {
      showToast(`已忘掉：${text}`);
    }
  };

  const handleArchiveToggle = async () => {
    const nextArchived = !channel.archived;
    const res = await dispatchAction('channel.update', {
      id: channel.id,
      archived: nextArchived,
    });
    if (res.ok && !res.toast) {
      showToast(nextArchived ? `已归档「${channel.name}」` : `「${channel.name}」已移出归档`);
    }
  };

  return (
    <>
      <MainHeader
        bordered
        showBack
        onBack={() => goBack(`#/chat/${channel.id}`)}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={
          <>
            <span className={`av sm c-${bot.color}`}>
              {isMain ? <Icon name="bot" /> : bot.name.slice(0, 1)}
            </span>
            <span className="head-title ellipsis">{bot.name}</span>
          </>
        }
        right={
          <span
            className="muted num"
            data-tip="规则和常驻记忆，每次请求都会带上"
          >
            每次带 {tokensK}K tokens
          </span>
        }
      />

      <div className="main-body scroll" data-scroll={`bot-${channel.id}`}>
        <div className="page narrow" style={{ paddingTop: 8 }}>
          {/* 1. 身份 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">身份</span>
            </div>
            <div className="rows">
              <div className="r">
                <span className="lbl">名字</span>
                <input
                  className="input inline-input"
                  value={botName}
                  onChange={(e) => setBotName(e.target.value)}
                  onBlur={() => void commitBotName()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.currentTarget.blur();
                    }
                  }}
                />
              </div>

              <div className="r">
                <span className="lbl">颜色</span>
                <div className="swatches">
                  {BOT_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={`swatch c-${color} ${bot.color === color ? 'on' : ''}`}
                      aria-label={color}
                      onClick={() => void dispatchAction('bot.update', { id: channel.id, color })}
                    />
                  ))}
                </div>
              </div>

              {isMain ? (
                <div className="r">
                  <span className="lbl">负责</span>
                  <span className="muted">
                    {snapshot.projects.length > 0
                      ? `全部 ${snapshot.projects.length} 个项目，按需分派给各频道和线程`
                      : '当前工作区还没有项目，可随时新建项目或直接对话'}
                  </span>
                </div>
              ) : (
                <>
                  <div className="r">
                    <span className="lbl">频道名称</span>
                    <input
                      className="input inline-input"
                      value={chName}
                      onChange={(e) => setChName(e.target.value)}
                      onBlur={() => void commitChannelName()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                    />
                  </div>
                  <div className="r">
                    <span className="lbl">所属项目</span>
                    <SelectButton
                      boxed
                      label={project ? project.name : '不属于项目'}
                      onClick={(e) => openMenu('chProj', e.currentTarget, { id: channel.id })}
                    />
                  </div>
                </>
              )}
            </div>
          </div>

          {/* 2. 工作方式 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">工作方式</span>
            </div>
            <div className="rows">
              <div className="r">
                <span className="lbl">汇报</span>
                <div className="seg">
                  {REPORT_OPTIONS.map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={bot.workStyle.report === val ? 'on' : ''}
                      onClick={() =>
                        void dispatchAction('bot.update', { id: channel.id, report: val })
                      }
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="r">
                <span className="lbl">语气</span>
                <div className="seg">
                  {TONE_OPTIONS.map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={bot.workStyle.tone === val ? 'on' : ''}
                      onClick={() =>
                        void dispatchAction('bot.update', { id: channel.id, tone: val })
                      }
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div
                role="button"
                tabIndex={0}
                className="r click"
                onClick={() => navigate('#/settings/route')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    navigate('#/settings/route');
                  }
                }}
              >
                <span className="lbl grow">模型</span>
                <span className="muted">
                  {isMain
                    ? mainModelName
                    : mainModelId
                      ? `和主 Bot 一样，${mainModelName}`
                      : mainModelName}
                </span>
                <Icon name="right" size="xs" />
              </div>
            </div>
          </div>

          {/* 3. 上下文 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">上下文</span>
            </div>
            <div className="rows">
              {contextRows.map(([k, v]) => (
                <div key={k} className="r">
                  <span className="lbl ctx-k">{k}</span>
                  <span className="grow ctx-v">{v}</span>
                </div>
              ))}
            </div>
          </div>

          {/* 4. 预设 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">预设</span>
              <div className="grow" />
              <button
                type="button"
                className="btn"
                onClick={(e) => openMenu('botPreset', e.currentTarget, { id: channel.id })}
              >
                <Icon name="plus" size="sm" />
                添加预设
              </button>
            </div>
            {bot.presets.length > 0 && (
              <div className="rows">
                {bot.presets.map((presetId) => {
                  const preset = snapshot.botPresets.find((p) => p.id === presetId);
                  if (!preset) return null;
                  return (
                    <div key={preset.id} className="r preset-r">
                      <div className="col grow" style={{ gap: 4 }}>
                        <span className="lbl" style={{ fontWeight: 600 }}>
                          {preset.label}
                        </span>
                        <span className="muted">{preset.rules.join(' · ')}</span>
                      </div>
                      <button
                        type="button"
                        className="icon-btn sm"
                        data-tip="去掉"
                        aria-label={`去掉预设${preset.label}`}
                        onClick={() => void handleRemovePreset(preset.id)}
                      >
                        <Icon name="x" size="xs" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 5. 规则 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">规则</span>
              <span className="muted">{bot.rules.length} 条 · 每次都会读</span>
            </div>
            <div className="rows">
              {bot.rules.map((rule, idx) => (
                <div key={`${idx}-${rule}`} className="r">
                  <span className="lbl grow">{rule}</span>
                  <button
                    type="button"
                    className="icon-btn sm"
                    data-tip="删除"
                    aria-label="删除规则"
                    onClick={() => void handleDeleteRule(idx)}
                  >
                    <Icon name="x" size="xs" />
                  </button>
                </div>
              ))}
              <div className="r">
                <input
                  id={`rule-${channel.id}`}
                  className="input inline-input grow"
                  placeholder="加一条它一直要遵守的规则"
                  value={newRule}
                  onChange={(e) => setNewRule(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void handleAddRule();
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={!newRule.trim()}
                  onClick={() => void handleAddRule()}
                >
                  添加
                </button>
              </div>
            </div>
          </div>

          {/* 6. 记忆 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">记忆</span>
              <div className="grow" />
              <div className="seg">
                {(
                  [
                    ['all', '全部'],
                    ['pref', '偏好'],
                    ['proj', '项目'],
                    ['decide', '决定'],
                  ] as const
                ).map(([k, label]) => {
                  const count =
                    k === 'all'
                      ? bot.memories.length
                      : bot.memories.filter((m) => m.kind === k).length;
                  return (
                    <button
                      key={k}
                      type="button"
                      className={memTab === k ? 'on' : ''}
                      onClick={() => patchChatUiState({ botMemTab: k })}
                    >
                      {label} {count}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="rows">
              {filteredMemories.length > 0 ? (
                filteredMemories.map((mem) => (
                  <div key={mem.id} className="r">
                    <span className={`tag mem-${mem.kind}`}>{MEM_KIND_LABEL[mem.kind]}</span>
                    <span className="lbl grow">{mem.text}</span>
                    <span className="muted">{mem.meta}</span>
                    <button
                      type="button"
                      className="icon-btn sm"
                      data-tip="忘掉这条"
                      aria-label="忘掉这条记忆"
                      onClick={() => void handleDeleteMemory(mem.id, mem.text)}
                    >
                      <Icon name="x" size="xs" />
                    </button>
                  </div>
                ))
              ) : (
                <div className="r">
                  <span className="lbl muted">
                    还没有记住什么。你在对话里说「记住…」，或者在这里加。
                  </span>
                </div>
              )}

              <div className="r">
                <input
                  id={`mem-${channel.id}`}
                  className="input inline-input grow"
                  placeholder="让它记住…"
                  value={newMemory}
                  onChange={(e) => setNewMemory(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void handleAddMemory();
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={!newMemory.trim()}
                  onClick={() => void handleAddMemory()}
                >
                  记住
                </button>
              </div>
            </div>
          </div>

          {/* 7. 归档/删除 (non-main channels) */}
          {!isMain && (
            <div className="section">
              <div className="rows">
                <div className="r">
                  <span className="lbl grow">
                    {channel.archived ? '这个频道已归档' : '不再用这个频道'}
                  </span>
                  <button type="button" className="btn" onClick={() => void handleArchiveToggle()}>
                    {channel.archived ? '移出归档' : '归档'}
                  </button>
                  <button
                    type="button"
                    className="btn ghost danger"
                    onClick={() => openModal('delChannel', { id: channel.id })}
                  >
                    删除频道
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
};
