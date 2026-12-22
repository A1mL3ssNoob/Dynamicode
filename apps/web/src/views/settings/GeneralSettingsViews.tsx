import React, { useState } from 'react';
import type {
  ApprovalLevel,
  CliAccountStatus,
  WorkspaceSnapshot,
} from '@dynamic/protocol';
import { GitHubRepoPicker } from '../../components/GitHubRepoPicker';
import { Icon } from '../../components/Icons';
import {
  MainHeader,
  PopoverMenuItem,
  SegmentedControl,
  SelectButton,
  StatusBadge,
  ToggleSwitch,
  VendorModelPicker,
} from '../../components/Primitives';
import { apiClient } from '../../api/client';
import { useApp } from '../../store/AppContext';
import { exportTrace } from '../../utils/trace';
import { formatElapsed, useElapsedSeconds } from './useElapsedSeconds';

/* ==========================================================================
 * 1. 项目 (#/settings/projects)
 * ========================================================================== */
export const ProjectsView: React.FC<{ snapshot: WorkspaceSnapshot }> = ({
  snapshot,
}) => {
  const {
    canBack,
    goBack,
    navigate,
    openMenu,
    openModal,
    dispatchAction,
    showToast,
    setMobileListOpen,
    mobileListOpen,
  } = useApp();

  const [editingPathId, setEditingPathId] = useState<string | null>(null);
  const [pathDraft, setPathDraft] = useState('');
  const [savingPathId, setSavingPathId] = useState<string | null>(null);
  const [pickingPathId, setPickingPathId] = useState<string | null>(null);
  const [editingRepoId, setEditingRepoId] = useState<string | null>(null);
  const [savingRepoId, setSavingRepoId] = useState<string | null>(null);

  const saveProjectRepo = async (projectId: string, rawRepo: string) => {
    const nextRepo = rawRepo.trim() || null;
    setSavingRepoId(projectId);
    const res = await dispatchAction('project.update', {
      id: projectId,
      repo: nextRepo,
    });
    setSavingRepoId(null);
    if (res.ok) {
      setEditingRepoId((cur) => (cur === projectId ? null : cur));
      if (!res.toast) {
        showToast(nextRepo ? `已关联仓库：${nextRepo}` : '已解除仓库关联');
      }
    } else {
      showToast(res.error || '更新关联仓库失败');
    }
  };

  const saveLocalPath = async (
    projectId: string,
    rawPath: string,
    autoDetectedRepo?: string,
  ) => {
    const nextPath = rawPath.trim() || null;
    setSavingPathId(projectId);
    const payload: Record<string, unknown> = {
      id: projectId,
      localPath: nextPath,
    };
    if (autoDetectedRepo) {
      payload.repo = autoDetectedRepo;
    }
    const res = await dispatchAction('project.update', payload);
    setSavingPathId(null);
    if (res.ok) {
      setEditingPathId((cur) => (cur === projectId ? null : cur));
      if (!res.toast) {
        if (nextPath && autoDetectedRepo) {
          showToast(`已绑定本地目录并自动关联仓库：${autoDetectedRepo}`);
        } else {
          showToast(nextPath ? `已绑定本地目录：${nextPath}` : '已解除本地目录绑定');
        }
      }
    } else {
      showToast(res.error || '更新本地目录失败');
    }
  };

  const pickLocalDir = async (
    projectId: string,
    currentPath?: string | null,
    currentRepo?: string | null,
  ) => {
    if (pickingPathId) return;
    setPickingPathId(projectId);
    try {
      const res = await apiClient.post<{
        ok: boolean;
        path?: string | null;
        cancelled?: boolean;
        detectedRepo?: string;
        error?: string;
      }>(
        '/api/fs/pick-dir',
        currentPath ? { initialDir: currentPath } : {},
      );
      if (!res.ok) {
        showToast(res.error || '无法打开文件夹选择器，请点击「编辑」手动输入路径');
        return;
      }
      if (res.cancelled || !res.path) return;
      const autoRepo =
        !currentRepo && res.detectedRepo?.trim()
          ? res.detectedRepo.trim()
          : undefined;
      await saveLocalPath(projectId, res.path, autoRepo);
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : '无法打开文件夹选择器，请点击「编辑」手动输入路径',
      );
    } finally {
      setPickingPathId(null);
    }
  };

  const openDsMenu = (
    el: HTMLElement,
    projectId: string,
    currentDs: string | null,
  ) => {
    openMenu(`projDs-${projectId}`, el, undefined, (close) => (
      <>
        <PopoverMenuItem
          label="未绑定"
          checked={!currentDs}
          onClick={() => {
            close();
            void dispatchAction('project.update', { id: projectId, ds: null }).then(
              (res) => {
                if (res.ok && !res.toast) showToast('已解除设计规范绑定');
              },
            );
          }}
        />
        {snapshot.designSystems.length > 0 ? (
          <>
            <div className="menu-sep" />
            {snapshot.designSystems.map((ds) => (
              <PopoverMenuItem
                key={ds.id}
                label={ds.name}
                sub={`${ds.ver} · ${ds.platform}`}
                checked={currentDs === ds.id}
                onClick={() => {
                  close();
                  void dispatchAction('project.update', {
                    id: projectId,
                    ds: ds.id,
                  }).then((res) => {
                    if (res.ok && !res.toast) showToast(`已绑定「${ds.name}」`);
                  });
                }}
              />
            ))}
          </>
        ) : (
          <div className="menu-label">暂无可用设计规范</div>
        )}
        <div className="menu-sep" />
        <PopoverMenuItem
          icon="plus"
          label="新建设计规范"
          onClick={() => {
            close();
            openModal('newDs');
          }}
        />
      </>
    ));
  };

  return (
    <>
      <MainHeader
        showBack={canBack}
        onBack={() => goBack()}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={<span className="head-title">项目</span>}
        right={
          <button
            type="button"
            className="btn"
            onClick={() => openModal('settingsNewProject')}
          >
            <Icon name="plus" size="sm" />
            新建项目
          </button>
        }
      />

      <div className="main-body scroll">
        <div className="page narrow" style={{ paddingTop: 0 }}>
          {snapshot.projects.length === 0 ? (
            <div className="empty">
              <div className="serif">还没有项目</div>
              <p>新建一个项目来管理代码仓库、设计规范和任务。</p>
              <button
                type="button"
                className="btn primary"
                onClick={() => openModal('settingsNewProject')}
              >
                <Icon name="plus" size="sm" />
                新建项目
              </button>
            </div>
          ) : (
            snapshot.projects.map((p) => {
              const boundDs = p.ds
                ? snapshot.designSystems.find((d) => d.id === p.ds)
                : null;
              const openCount = snapshot.issues.filter(
                (i) =>
                  i.project === p.id &&
                  i.status !== 'done' &&
                  i.status !== 'canceled',
              ).length;

              return (
                <div key={p.id} className="section">
                  <div className="section-head">
                    <span className="section-title">{p.name}</span>
                  </div>
                  <div className="rows">
                    <div className="r">
                      <span className="lbl">设计规范</span>
                      <SelectButton
                        boxed
                        label={boundDs ? boundDs.name : '未绑定'}
                        onClick={(e) => openDsMenu(e.currentTarget, p.id, p.ds)}
                      />
                    </div>
                    <div className="r" style={{ gap: 12, alignItems: 'center' }}>
                      <span className="lbl" style={{ flexShrink: 0 }}>
                        仓库
                      </span>
                      <span
                        className={`grow ${p.repo ? 'mono' : 'muted'}`}
                        style={{
                          minWidth: 0,
                          fontSize: 13,
                          overflowWrap: 'anywhere',
                        }}
                      >
                        {p.repo || '未关联'}
                      </span>
                      <button
                        type="button"
                        className="btn ghost"
                        style={{ flexShrink: 0 }}
                        disabled={savingRepoId === p.id}
                        onClick={() =>
                          setEditingRepoId((cur) => (cur === p.id ? null : p.id))
                        }
                      >
                        {editingRepoId === p.id
                          ? '收起'
                          : p.repo
                            ? '更换仓库'
                            : '绑定仓库'}
                      </button>
                    </div>
                    {editingRepoId === p.id && (
                      <div className="r" style={{ paddingTop: 10, paddingBottom: 12 }}>
                        <div className="grow" style={{ minWidth: 0 }}>
                          <GitHubRepoPicker
                            autoFocus
                            value={p.repo ?? ''}
                            onChange={(next) => void saveProjectRepo(p.id, next)}
                          />
                        </div>
                      </div>
                    )}
                    <div className="r" style={{ gap: 12, alignItems: 'center' }}>
                      <span className="lbl" style={{ flexShrink: 0 }}>
                        本地目录
                      </span>
                      {editingPathId === p.id ? (
                        <div className="row grow" style={{ gap: 8, minWidth: 0 }}>
                          <input
                            className="input mono grow"
                            autoFocus
                            disabled={savingPathId === p.id}
                            value={pathDraft}
                            onChange={(e) => setPathDraft(e.target.value)}
                            placeholder="例如：D:\Dynamic"
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                void saveLocalPath(p.id, pathDraft);
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                setEditingPathId(null);
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="btn primary"
                            disabled={savingPathId === p.id}
                            onClick={() => void saveLocalPath(p.id, pathDraft)}
                          >
                            保存
                          </button>
                          <button
                            type="button"
                            className="btn ghost"
                            disabled={savingPathId === p.id}
                            onClick={() => setEditingPathId(null)}
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <>
                          <span
                            className={`grow ${p.localPath ? 'mono' : 'muted'}`}
                            style={{
                              minWidth: 0,
                              fontSize: 13,
                              overflowWrap: 'anywhere',
                            }}
                          >
                            {p.localPath || '未绑定本地目录'}
                          </span>
                          <div
                            className="row"
                            style={{ gap: 6, flexShrink: 0, flexWrap: 'nowrap' }}
                          >
                            <button
                              type="button"
                              className="btn"
                              disabled={
                                pickingPathId === p.id || savingPathId === p.id
                              }
                              onClick={() =>
                                void pickLocalDir(p.id, p.localPath, p.repo)
                              }
                            >
                              {pickingPathId === p.id ? (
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
                            <button
                              type="button"
                              className="btn ghost"
                              disabled={savingPathId === p.id}
                              onClick={() => {
                                setEditingPathId(p.id);
                                setPathDraft(p.localPath ?? '');
                              }}
                            >
                              编辑
                            </button>
                            {p.localPath && (
                              <button
                                type="button"
                                className="btn ghost"
                                disabled={savingPathId === p.id}
                                onClick={() => void saveLocalPath(p.id, '')}
                              >
                                清除
                              </button>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                    <div className="r">
                      <span className="lbl">未完成任务</span>
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() =>
                          navigate(`#/tasks/project/${encodeURIComponent(p.id)}`)
                        }
                      >
                        <span className="num">{openCount} 个未完成</span>
                        <Icon name="right" size="xs" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </>
  );
};

/* ==========================================================================
 * 4. 上下文与交接 (#/settings/handoff)
 * ========================================================================== */
const HANDOFF_MODE_OPTIONS: Array<{
  value: 'packet' | 'replay' | 'anchor';
  label: string;
  desc: string;
}> = [
  {
    value: 'packet',
    label: '结构化交接包（模式 B）',
    desc: '推荐：把目标、已完成摘要、文件指针、已定决策和失败尝试压缩成标准交接包，换模型节省 90%+ Token。',
  },
  {
    value: 'replay',
    label: '全量重放（模式 A）',
    desc: '把完整对话和工具记录原样重放给新模型，保留全部细节但输入开销大。',
  },
  {
    value: 'anchor',
    label: '主 Bot 锚定 / 隔离上下文（模式 C）',
    desc: '新模型只收当前子目标与必要文件指针，隔离历史噪音，适合独立子任务。',
  },
];

const PACKET_LIMITS: Array<{ value: '2K' | '3.5K' | '5K'; label: string }> = [
  { value: '2K', label: '2K tokens' },
  { value: '3.5K', label: '3.5K tokens' },
  { value: '5K', label: '5K tokens' },
];

export const HandoffView: React.FC<{ snapshot: WorkspaceSnapshot }> = ({
  snapshot,
}) => {
  const {
    canBack,
    goBack,
    openMenu,
    openModal,
    dispatchAction,
    showToast,
    setMobileListOpen,
    mobileListOpen,
  } = useApp();

  const currentMode = snapshot.settings.handoffMode;
  const currentModeMeta =
    HANDOFF_MODE_OPTIONS.find((o) => o.value === currentMode) ??
    HANDOFF_MODE_OPTIONS[0];
  const recentPackets = Object.values(snapshot.handoffs);

  const openModeMenu = (el: HTMLElement) => {
    openMenu('handoffMode', el, undefined, (close) => (
      <>
        {HANDOFF_MODE_OPTIONS.map((opt) => (
          <PopoverMenuItem
            key={opt.value}
            label={opt.label}
            checked={currentMode === opt.value}
            onClick={() => {
              close();
              void dispatchAction('settings.update', {
                handoffMode: opt.value,
              }).then((res) => {
                if (res.ok && !res.toast) showToast('已保存交接模式');
              });
            }}
          />
        ))}
      </>
    ));
  };

  const openLimitMenu = (el: HTMLElement) => {
    openMenu('packetLimit', el, undefined, (close) => (
      <>
        {PACKET_LIMITS.map((opt) => (
          <PopoverMenuItem
            key={opt.value}
            label={opt.label}
            checked={snapshot.settings.packetLimit === opt.value}
            onClick={() => {
              close();
              void dispatchAction('settings.update', {
                packetLimit: opt.value,
              }).then((res) => {
                if (res.ok && !res.toast) showToast('已保存交接包上限');
              });
            }}
          />
        ))}
      </>
    ));
  };

  return (
    <>
      <MainHeader
        showBack={canBack}
        onBack={() => goBack()}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={<span className="head-title">上下文与交接</span>}
      />

      <div className="main-body scroll">
        <div className="page narrow" style={{ paddingTop: 0 }}>
          <div className="section">
            <div className="section-head">
              <span className="section-title">换模型交接策略</span>
            </div>
            <div className="rows">
              <div className="r">
                <div className="col grow">
                  <span className="lbl">换模型时怎么交接</span>
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    {currentModeMeta.desc}
                  </span>
                </div>
                <SelectButton
                  boxed
                  label={currentModeMeta.label}
                  onClick={(e) => openModeMenu(e.currentTarget)}
                />
              </div>
              <div className="r">
                <span className="lbl">交接包 Token 上限</span>
                <SelectButton
                  boxed
                  label={`${snapshot.settings.packetLimit} tokens`}
                  onClick={(e) => openLimitMenu(e.currentTarget)}
                />
              </div>
              <div className="r">
                <span className="lbl">额度快用完时自动换模型</span>
                <ToggleSwitch
                  checked={snapshot.settings.autoSwitch}
                  ariaLabel="额度快用完时自动换模型"
                  onChange={(next) =>
                    void dispatchAction('settings.update', { autoSwitch: next })
                  }
                />
              </div>
              <div className="r">
                <span className="lbl">换模型前先问我</span>
                <ToggleSwitch
                  checked={snapshot.settings.askSwitch}
                  ariaLabel="换模型前先问我"
                  onChange={(next) =>
                    void dispatchAction('settings.update', { askSwitch: next })
                  }
                />
              </div>
            </div>
          </div>

          <div className="section">
            <div className="section-head">
              <span className="section-title">最近的交接包</span>
            </div>
            <div className="rows">
              {recentPackets.length > 0 ? (
                recentPackets.map((pkt) => (
                  <div
                    key={pkt.id}
                    className="r click"
                    onClick={() => openModal('handoff', { id: pkt.taskId })}
                  >
                    <span className="tag mono">{pkt.taskId}</span>
                    <span className="lbl ellipsis">{pkt.header}</span>
                    <Icon name="right" size="xs" />
                  </div>
                ))
              ) : (
                <div className="r">
                  <span className="lbl muted">
                    暂无交接包记录 · 线程在不同模型间交接时会记录在这里
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

/* ==========================================================================
 * 7. 审批与闸门 (#/settings/approval)
 * ========================================================================== */
type ApprovalTabId = 'ops' | 'ci' | 'review';

const LEVEL_OPTIONS: Array<{ value: ApprovalLevel; label: string }> = [
  { value: 'L0', label: 'L0 · 自动执行' },
  { value: 'L1', label: 'L1 · 做完告诉我' },
  { value: 'L2', label: 'L2 · 先问我' },
];

const RETRY_OPTIONS = [
  { value: 1, label: '1 次' },
  { value: 2, label: '2 次' },
  { value: 3, label: '3 次' },
];

const CI_AFTER_OPTIONS: Array<{ value: 'ask' | 'draft'; label: string }> = [
  { value: 'ask', label: '停下来问我' },
  { value: 'draft', label: '留成草稿 PR，不再打扰' },
];

const REVIEW_SCOPE_OPTIONS: Array<{
  value: 'diff' | 'diff+sig' | 'diff+callers';
  label: string;
}> = [
  { value: 'diff', label: '只看 diff' },
  { value: 'diff+sig', label: 'diff 和被改函数的签名' },
  { value: 'diff+callers', label: 'diff 和调用方' },
];

const REVIEW_BLOCK_OPTIONS: Array<{ value: 'P0' | 'P1' | 'P2'; label: string }> = [
  { value: 'P0', label: 'P0' },
  { value: 'P1', label: 'P0 或 P1' },
  { value: 'P2', label: 'P0 到 P2' },
];

const REVIEW_AFTER_OPTIONS: Array<{ value: 'ask' | 'fix'; label: string }> = [
  { value: 'ask', label: '先问我' },
  { value: 'fix', label: '自动交给线程修' },
];

export const ApprovalView: React.FC<{
  snapshot: WorkspaceSnapshot;
  subTab?: string;
}> = ({ snapshot, subTab }) => {
  const {
    canBack,
    goBack,
    navigate,
    openMenu,
    dispatchAction,
    showToast,
    vendors,
    models,
    getModelName,
    setMobileListOpen,
    mobileListOpen,
  } = useApp();

  const activeTab: ApprovalTabId =
    subTab === 'ci' || subTab === 'review' ? subTab : 'ops';

  const ap = snapshot.settings.approval;
  const ci = snapshot.settings.ci;
  const rv = snapshot.settings.review;

  const levelLabel = (v: ApprovalLevel) =>
    LEVEL_OPTIONS.find((o) => o.value === v)?.label ?? v;

  const openLevelMenu = (
    el: HTMLElement,
    field: keyof WorkspaceSnapshot['settings']['approval'],
    cur: ApprovalLevel,
  ) => {
    openMenu(`ap-${field}`, el, undefined, (close) => (
      <>
        {LEVEL_OPTIONS.map((opt) => (
          <PopoverMenuItem
            key={opt.value}
            label={opt.label}
            checked={cur === opt.value}
            onClick={() => {
              close();
              void dispatchAction('settings.update', {
                approval: { [field]: opt.value },
              }).then((res) => {
                if (res.ok && !res.toast) showToast('已保存审批级别');
              });
            }}
          />
        ))}
      </>
    ));
  };

  const openReviewModelMenu = (el: HTMLElement) => {
    openMenu('reviewModel', el, undefined, (close) => (
      <VendorModelPicker
        value={rv.model === 'other' ? 'all' : rv.model}
        vendors={vendors}
        models={models}
        headerLabel="代码审查模型（独立干净上下文）"
        showAllOption
        allOptionLabel="自动：和写代码的不同"
        onSelect={(m) => {
          close();
          const target = m === 'all' ? 'other' : m;
          void dispatchAction('settings.update', {
            review: { model: target },
          }).then((res) => {
            if (res.ok && !res.toast) showToast('已更新代码审查模型');
          });
        }}
      />
    ));
  };

  return (
    <>
      <MainHeader
        showBack={canBack}
        onBack={() => goBack()}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={
          <div className="seg head-seg">
            <button
              type="button"
              className={activeTab === 'ops' ? 'on' : ''}
              onClick={() => navigate('#/settings/approval/ops')}
            >
              操作审批
            </button>
            <button
              type="button"
              className={activeTab === 'ci' ? 'on' : ''}
              onClick={() => navigate('#/settings/approval/ci')}
            >
              CI 规则
            </button>
            <button
              type="button"
              className={activeTab === 'review' ? 'on' : ''}
              onClick={() => navigate('#/settings/approval/review')}
            >
              代码审查规则
            </button>
          </div>
        }
      />

      <div className="main-body scroll">
        <div className="page narrow" style={{ paddingTop: 0 }}>
          {activeTab === 'ops' && (
            <>
              <div className="section">
                <div className="section-head">
                  <span className="section-title">读取与本地</span>
                </div>
                <div className="rows">
                  <div className="r">
                    <span className="lbl">读 Issue、PR 和 CI 日志</span>
                    <SelectButton
                      boxed
                      label={levelLabel(ap.read)}
                      onClick={(e) => openLevelMenu(e.currentTarget, 'read', ap.read)}
                    />
                  </div>
                  <div className="r">
                    <span className="lbl">隔离 worktree 里的本地提交</span>
                    <SelectButton
                      boxed
                      label={levelLabel(ap.commit)}
                      onClick={(e) =>
                        openLevelMenu(e.currentTarget, 'commit', ap.commit)
                      }
                    />
                  </div>
                </div>
              </div>

              <div className="section">
                <div className="section-head">
                  <span className="section-title">推送</span>
                </div>
                <div className="rows">
                  <div className="r">
                    <span className="lbl">推送 agent/* 分支</span>
                    <SelectButton
                      boxed
                      label={levelLabel(ap.push)}
                      onClick={(e) => openLevelMenu(e.currentTarget, 'push', ap.push)}
                    />
                  </div>
                  <div className="r">
                    <span className="lbl">创建 Draft PR</span>
                    <SelectButton
                      boxed
                      label={levelLabel(ap.draft)}
                      onClick={(e) => openLevelMenu(e.currentTarget, 'draft', ap.draft)}
                    />
                  </div>
                </div>
              </div>

              <div className="section">
                <div className="section-head">
                  <span className="section-title">高风险</span>
                </div>
                <div className="rows">
                  <div className="r">
                    <span className="lbl">合并到 main</span>
                    <SelectButton
                      boxed
                      label={levelLabel(ap.merge)}
                      onClick={(e) => openLevelMenu(e.currentTarget, 'merge', ap.merge)}
                    />
                  </div>
                  <div className="r">
                    <span className="lbl">强制推送</span>
                    <SelectButton
                      boxed
                      label={levelLabel(ap.force)}
                      onClick={(e) => openLevelMenu(e.currentTarget, 'force', ap.force)}
                    />
                  </div>
                  <div className="r">
                    <span className="lbl">删除分支或仓库</span>
                    <SelectButton
                      boxed
                      label={levelLabel(ap.delete)}
                      onClick={(e) =>
                        openLevelMenu(e.currentTarget, 'delete', ap.delete)
                      }
                    />
                  </div>
                  <div className="r">
                    <span className="lbl">发布版本、对外评论</span>
                    <SelectButton
                      boxed
                      label={levelLabel(ap.release)}
                      onClick={(e) =>
                        openLevelMenu(e.currentTarget, 'release', ap.release)
                      }
                    />
                  </div>
                </div>
              </div>
            </>
          )}

          {activeTab === 'ci' && (
            <div className="section">
              <div className="section-head">
                <span className="section-title">CI 合并闸门</span>
              </div>
              <div className="rows">
                <div className="r">
                  <span className="lbl">合并前 CI 必须全部通过 (ci.required)</span>
                  <ToggleSwitch
                    checked={ci.required}
                    ariaLabel="合并前 CI 必须全部通过"
                    onChange={(next) =>
                      void dispatchAction('settings.update', {
                        ci: { required: next },
                      })
                    }
                  />
                </div>
                <div className="r">
                  <span className="lbl">CI 没过时自动修复 (ci.autofix)</span>
                  <ToggleSwitch
                    checked={ci.autofix}
                    ariaLabel="CI 没过时自动修复"
                    onChange={(next) =>
                      void dispatchAction('settings.update', {
                        ci: { autofix: next },
                      })
                    }
                  />
                </div>
                <div className="r">
                  <span className="lbl">自动修复最多试 (ci.retries)</span>
                  <SelectButton
                    boxed
                    label={`${ci.retries} 次`}
                    onClick={(e) =>
                      openMenu('ciRetries', e.currentTarget, undefined, (close) => (
                        <>
                          {RETRY_OPTIONS.map((opt) => (
                            <PopoverMenuItem
                              key={opt.value}
                              label={opt.label}
                              checked={ci.retries === opt.value}
                              onClick={() => {
                                close();
                                void dispatchAction('settings.update', {
                                  ci: { retries: opt.value },
                                });
                              }}
                            />
                          ))}
                        </>
                      ))
                    }
                  />
                </div>
                <div className="r">
                  <span className="lbl">修完还是没过 (ci.after)</span>
                  <SelectButton
                    boxed
                    label={
                      CI_AFTER_OPTIONS.find((o) => o.value === ci.after)?.label ??
                      ci.after
                    }
                    onClick={(e) =>
                      openMenu('ciAfter', e.currentTarget, undefined, (close) => (
                        <>
                          {CI_AFTER_OPTIONS.map((opt) => (
                            <PopoverMenuItem
                              key={opt.value}
                              label={opt.label}
                              checked={ci.after === opt.value}
                              onClick={() => {
                                close();
                                void dispatchAction('settings.update', {
                                  ci: { after: opt.value },
                                });
                              }}
                            />
                          ))}
                        </>
                      ))
                    }
                  />
                </div>
              </div>
            </div>
          )}

          {activeTab === 'review' && (
            <div className="section">
              <div className="section-head">
                <span className="section-title">独立代码审查闸门</span>
              </div>
              <div className="rows">
                <div className="r">
                  <span className="lbl">每个 PR 自动审查 (review.auto)</span>
                  <ToggleSwitch
                    checked={rv.auto}
                    ariaLabel="每个 PR 自动审查"
                    onChange={(next) =>
                      void dispatchAction('settings.update', {
                        review: { auto: next },
                      })
                    }
                  />
                </div>
                <div className="r">
                  <span className="lbl">合并前审查必须通过 (review.required)</span>
                  <ToggleSwitch
                    checked={rv.required}
                    ariaLabel="合并前审查必须通过"
                    onChange={(next) =>
                      void dispatchAction('settings.update', {
                        review: { required: next },
                      })
                    }
                  />
                </div>
                <div className="r">
                  <span className="lbl">审查用的模型 (review.model)</span>
                  <SelectButton
                    boxed
                    label={
                      !rv.model || rv.model === 'other'
                        ? '自动：和写代码的不同'
                        : getModelName(rv.model)
                    }
                    onClick={(e) => openReviewModelMenu(e.currentTarget)}
                  />
                </div>
                <div className="r">
                  <span className="lbl">有这些级别就不建议合并 (review.block)</span>
                  <SelectButton
                    boxed
                    label={
                      REVIEW_BLOCK_OPTIONS.find((o) => o.value === rv.block)
                        ?.label ?? rv.block
                    }
                    onClick={(e) =>
                      openMenu('rvBlock', e.currentTarget, undefined, (close) => (
                        <>
                          {REVIEW_BLOCK_OPTIONS.map((opt) => (
                            <PopoverMenuItem
                              key={opt.value}
                              label={opt.label}
                              checked={rv.block === opt.value}
                              onClick={() => {
                                close();
                                void dispatchAction('settings.update', {
                                  review: { block: opt.value },
                                });
                              }}
                            />
                          ))}
                        </>
                      ))
                    }
                  />
                </div>
                <div className="r">
                  <span className="lbl">看哪些代码 (review.scope)</span>
                  <SelectButton
                    boxed
                    label={
                      REVIEW_SCOPE_OPTIONS.find((o) => o.value === rv.scope)
                        ?.label ?? rv.scope
                    }
                    onClick={(e) =>
                      openMenu('rvScope', e.currentTarget, undefined, (close) => (
                        <>
                          {REVIEW_SCOPE_OPTIONS.map((opt) => (
                            <PopoverMenuItem
                              key={opt.value}
                              label={opt.label}
                              checked={rv.scope === opt.value}
                              onClick={() => {
                                close();
                                void dispatchAction('settings.update', {
                                  review: { scope: opt.value },
                                });
                              }}
                            />
                          ))}
                        </>
                      ))
                    }
                  />
                </div>
                <div className="r">
                  <span className="lbl">审查没通过时 (review.after)</span>
                  <SelectButton
                    boxed
                    label={
                      REVIEW_AFTER_OPTIONS.find((o) => o.value === rv.after)
                        ?.label ?? rv.after
                    }
                    onClick={(e) =>
                      openMenu('rvAfter', e.currentTarget, undefined, (close) => (
                        <>
                          {REVIEW_AFTER_OPTIONS.map((opt) => (
                            <PopoverMenuItem
                              key={opt.value}
                              label={opt.label}
                              checked={rv.after === opt.value}
                              onClick={() => {
                                close();
                                void dispatchAction('settings.update', {
                                  review: { after: opt.value },
                                });
                              }}
                            />
                          ))}
                        </>
                      ))
                    }
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
};

/* ==========================================================================
 * 10. 通知 (#/settings/notifications)
 * ========================================================================== */
const QUIET_OPTIONS = ['关闭', '22:00 – 08:00', '23:00 – 08:00', '00:00 – 09:00'];

export const NotificationsView: React.FC<{ snapshot: WorkspaceSnapshot }> = ({
  snapshot,
}) => {
  const {
    canBack,
    goBack,
    openMenu,
    dispatchAction,
    setMobileListOpen,
    mobileListOpen,
  } = useApp();

  const n = snapshot.settings.notify;

  const setNotify = (patch: Partial<typeof n>) =>
    void dispatchAction('settings.update', { notify: patch });

  return (
    <>
      <MainHeader
        showBack={canBack}
        onBack={() => goBack()}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={<span className="head-title">通知</span>}
      />

      <div className="main-body scroll">
        <div className="page narrow" style={{ paddingTop: 0 }}>
          <div className="section">
            <div className="section-head">
              <span className="section-title">渠道</span>
            </div>
            <div className="rows">
              <div className="r">
                <span className="lbl">桌面通知</span>
                <ToggleSwitch
                  checked={n.system}
                  ariaLabel="桌面通知"
                  onChange={(next) => setNotify({ system: next })}
                />
              </div>
              <div className="r">
                <span className="lbl">手机 App / PWA 推送</span>
                <ToggleSwitch
                  checked={n.mobile}
                  ariaLabel="手机 App 推送"
                  onChange={(next) => setNotify({ mobile: next })}
                />
              </div>
            </div>
          </div>

          <div className="section">
            <div className="section-head">
              <span className="section-title">什么时候通知我</span>
            </div>
            <div className="rows">
              <div className="r">
                <span className="lbl">需要我批准</span>
                <ToggleSwitch
                  checked={n.approve}
                  ariaLabel="需要我批准"
                  onChange={(next) => setNotify({ approve: next })}
                />
              </div>
              <div className="r">
                <span className="lbl">任务完成</span>
                <ToggleSwitch
                  checked={n.done}
                  ariaLabel="任务完成"
                  onChange={(next) => setNotify({ done: next })}
                />
              </div>
              <div className="r">
                <span className="lbl">任务失败</span>
                <ToggleSwitch
                  checked={n.fail}
                  ariaLabel="任务失败"
                  onChange={(next) => setNotify({ fail: next })}
                />
              </div>
              <div className="r">
                <span className="lbl">每条新消息</span>
                <ToggleSwitch
                  checked={n.every}
                  ariaLabel="每条新消息"
                  onChange={(next) => setNotify({ every: next })}
                />
              </div>
            </div>
          </div>

          <div className="section">
            <div className="section-head">
              <span className="section-title">免打扰</span>
            </div>
            <div className="rows">
              <div className="r">
                <span className="lbl">免打扰时间段</span>
                <SelectButton
                  boxed
                  label={n.quiet}
                  onClick={(e) =>
                    openMenu('quiet', e.currentTarget, undefined, (close) => (
                      <>
                        {QUIET_OPTIONS.map((q) => (
                          <PopoverMenuItem
                            key={q}
                            label={q}
                            checked={n.quiet === q}
                            onClick={() => {
                              close();
                              setNotify({ quiet: q });
                            }}
                          />
                        ))}
                      </>
                    ))
                  }
                />
              </div>
              <div className="r">
                <span className="lbl">紧急审批仍然通知</span>
                <ToggleSwitch
                  checked={n.urgent}
                  ariaLabel="紧急审批仍然通知"
                  onChange={(next) => setNotify({ urgent: next })}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

/* ==========================================================================
 * 11. 外观与工作区 (#/settings/appearance)
 * ========================================================================== */
const SHORTCUTS: Array<[string, string]> = [
  ['搜索与跳转', 'Ctrl K'],
  ['返回', 'Alt ←'],
  ['前进', 'Alt →'],
  ['发送', 'Enter'],
  ['换行', 'Shift Enter'],
  ['关闭弹窗', 'Esc'],
];

export const AppearanceView: React.FC<{ snapshot: WorkspaceSnapshot }> = ({
  snapshot,
}) => {
  const {
    canBack,
    goBack,
    theme,
    setTheme,
    openMenu,
    dispatchAction,
    resetWorkspace,
    showToast,
    setMobileListOpen,
    mobileListOpen,
  } = useApp();

  const [confirmReset, setConfirmReset] = useState(false);
  const [wsBusy, setWsBusy] = useState(false);
  const [exporting, setExporting] = useState(false);

  const handleExportTrace = async () => {
    setExporting(true);
    showToast(await exportTrace());
    setExporting(false);
  };

  const handleReset = async () => {
    setWsBusy(true);
    setConfirmReset(false);
    await resetWorkspace();
    setWsBusy(false);
  };

  return (
    <>
      <MainHeader
        showBack={canBack}
        onBack={() => goBack()}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={<span className="head-title">外观与工作区</span>}
      />

      <div className="main-body scroll">
        <div className="page narrow" style={{ paddingTop: 0 }}>
          <div className="section">
            <div className="section-head">
              <span className="section-title">主题与显示</span>
            </div>
            <div className="rows">
              <div className="r">
                <span className="lbl">颜色主题</span>
                <SegmentedControl
                  value={theme}
                  options={[
                    { value: 'light', label: '浅色' },
                    { value: 'dark', label: '深色' },
                    { value: 'system', label: '跟随系统' },
                  ]}
                  onChange={setTheme}
                />
              </div>
              <div className="r">
                <span className="lbl">回复字体</span>
                <SegmentedControl
                  value={snapshot.settings.font}
                  options={[
                    { value: 'sans', label: '无衬线' },
                    { value: 'serif', label: '衬线' },
                  ]}
                  onChange={(next) =>
                    void dispatchAction('settings.update', { font: next })
                  }
                />
              </div>
              <div className="r">
                <span className="lbl">默认会话显示模式</span>
                <SegmentedControl
                  value={snapshot.settings.sessView}
                  options={[
                    { value: 'auto', label: '自动' },
                    { value: 'io', label: '只看输入和输出' },
                    { value: 'full', label: '全部展开' },
                  ]}
                  onChange={(next) =>
                    void dispatchAction('settings.update', { sessView: next })
                  }
                />
              </div>
              <div className="r">
                <span className="lbl">界面语言</span>
                <SelectButton
                  boxed
                  label={snapshot.settings.lang}
                  onClick={(e) =>
                    openMenu('lang', e.currentTarget, undefined, (close) => (
                      <>
                        {(['简体中文', 'English'] as const).map((lang) => (
                          <PopoverMenuItem
                            key={lang}
                            label={lang}
                            checked={snapshot.settings.lang === lang}
                            onClick={() => {
                              close();
                              void dispatchAction('settings.update', { lang });
                            }}
                          />
                        ))}
                      </>
                    ))
                  }
                />
              </div>
            </div>
          </div>

          {/* 使用轨迹 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">使用轨迹</span>
            </div>
            <div className="rows">
              <div className="r">
                <span className="lbl">记录操作和对话，只存在本机</span>
                <ToggleSwitch
                  checked={snapshot.settings.trace !== false}
                  onChange={(next) => void dispatchAction('settings.update', { trace: next })}
                />
              </div>
              <div className="r">
                <span className="lbl">最近 14 天的轨迹</span>
                <button
                  type="button"
                  className="btn"
                  disabled={exporting}
                  onClick={() => void handleExportTrace()}
                >
                  {exporting ? '导出中…' : '导出'}
                </button>
              </div>
            </div>
          </div>

          {/* 工作区数据管理 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">工作区数据管理</span>
              <span className="tag">
                当前：{snapshot.mode === 'live' ? '活跃工作区' : '空白工作区'}
              </span>
            </div>
            <div className="rows">
              <div className="r">
                <div className="col grow">
                  <span className="lbl">清空工作区数据</span>
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    清除当前项目、频道、会话与历史记录，保留已连接的设备与 Coding Agent 账号检测
                  </span>
                </div>
                {confirmReset ? (
                  <div className="row" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="btn ghost"
                      onClick={() => setConfirmReset(false)}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="btn danger-fill"
                      disabled={wsBusy}
                      onClick={() => void handleReset()}
                    >
                      {wsBusy ? '清空中…' : '确认清空'}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="btn danger"
                    disabled={wsBusy}
                    onClick={() => setConfirmReset(true)}
                  >
                    <Icon name="trash" size="sm" />
                    清空工作区数据
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* 快捷键 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">快捷键</span>
            </div>
            <div className="rows">
              {SHORTCUTS.map(([label, keys]) => (
                <div key={label} className="r">
                  <span className="lbl">{label}</span>
                  <span className="row" style={{ gap: 4 }}>
                    {keys.split(' ').map((k) => (
                      <span key={k} className="kbd">
                        {k}
                      </span>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

/* ==========================================================================
 * 12. Coding Agent (#/settings/account)
 * ========================================================================== */
type CodingAgentProvider = 'claude' | 'antigravity' | 'codex';

interface CodingAgentRowSpec {
  accountKey: 'claude' | 'antigravity' | 'codex';
  provider: CodingAgentProvider;
  vendorIds: string[];
  name: string;
  cliName: string;
  loginCmd: string;
  installHint: string;
}

const CODING_AGENT_SPECS: CodingAgentRowSpec[] = [
  {
    accountKey: 'claude',
    provider: 'claude',
    vendorIds: ['anthropic'],
    name: 'Claude Code',
    cliName: 'claude',
    loginCmd: 'claude auth login',
    installHint: 'npm install -g @anthropic-ai/claude-code',
  },
  {
    accountKey: 'antigravity',
    provider: 'antigravity',
    vendorIds: ['antigravity', 'google'],
    name: 'Antigravity',
    cliName: 'agy / antigravity',
    loginCmd: 'agy login',
    installHint: '安装 Antigravity 桌面客户端或 agy 命令行工具',
  },
  {
    accountKey: 'codex',
    provider: 'codex',
    vendorIds: ['openai'],
    name: 'Codex',
    cliName: 'codex',
    loginCmd: 'codex login',
    installHint: 'npm install -g @openai/codex',
  },
];

interface AgentUpdateResult {
  ok: boolean;
  previousVersion?: string;
  newVersion?: string;
  stdout?: string;
  stderr?: string;
  message?: string;
  error?: string;
}

function resolveCodingAgentStatus(
  snapshot: WorkspaceSnapshot,
  spec: CodingAgentRowSpec,
): {
  installed: boolean;
  authenticated: boolean;
  accountLabel?: string;
  planTier?: string;
  version?: string;
  hosts: string[];
  error?: string;
} {
  const onlineDevices = snapshot.devices.filter((d) => d.status !== 'offline');
  const allStatuses: Array<{ status: CliAccountStatus; host?: string }> = [];

  for (const s of snapshot.cliAccounts ?? []) {
    if (s.provider === spec.provider) {
      allStatuses.push({ status: s });
    }
  }
  for (const d of onlineDevices) {
    for (const s of d.cliAccounts ?? []) {
      if (s.provider === spec.provider) {
        allStatuses.push({ status: s, host: d.name });
      }
    }
  }

  const hosts = Array.from(
    new Set([
      ...allStatuses
        .filter((x) => x.status.installed && x.host)
        .map((x) => x.host as string),
      ...onlineDevices
        .filter((d) => d.cliProviders.includes(spec.provider))
        .map((d) => d.name),
    ]),
  );

  const best =
    allStatuses.find((x) => x.status.authenticated)?.status ??
    allStatuses.find((x) => x.status.installed)?.status ??
    allStatuses[0]?.status;

  const installed = Boolean(best?.installed || hosts.length > 0);
  const authenticated = Boolean(best?.authenticated);

  return {
    installed,
    authenticated,
    accountLabel: best?.accountLabel,
    planTier: best?.planTier,
    version: best?.version,
    hosts,
    error: best?.error,
  };
}

export const AccountView: React.FC<{ snapshot: WorkspaceSnapshot }> = ({
  snapshot,
}) => {
  const {
    canBack,
    goBack,
    navigate,
    dispatchAction,
    showToast,
    setMobileListOpen,
    mobileListOpen,
  } = useApp();

  const [rescanning, setRescanning] = useState(false);
  const [rescanError, setRescanError] = useState<string | null>(null);
  const [updatingAgent, setUpdatingAgent] = useState<string | null>(null);
  const [updateLogs, setUpdateLogs] = useState<Record<string, AgentUpdateResult>>({});
  const [expandedModels, setExpandedModels] = useState<Record<string, boolean>>({});
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const rescanElapsed = useElapsedSeconds(rescanning);
  const updateElapsed = useElapsedSeconds(updatingAgent !== null);

  const acc = snapshot.settings.accounts;
  const hiddenAgents = new Set(snapshot.settings.hiddenAgents ?? []);
  const hiddenModels = new Set(snapshot.settings.hiddenModels ?? []);

  const visibleSpecs = CODING_AGENT_SPECS.filter(
    (spec) => !hiddenAgents.has(spec.provider),
  );
  const hiddenSpecs = CODING_AGENT_SPECS.filter((spec) =>
    hiddenAgents.has(spec.provider),
  );

  const handleRescan = async () => {
    if (rescanning) return;
    setRescanning(true);
    setRescanError(null);
    const targetDevice =
      snapshot.devices.find((d) => d.status === 'online')?.id ?? 'auto';
    const res = await dispatchAction('device.rescan', { id: targetDevice });
    setRescanning(false);
    if (!res.ok) {
      setRescanError(res.error || '检测本机 Coding Agent 失败，请重试');
      return;
    }
    if (!res.toast) {
      showToast('已重新检测本机 Coding Agent 账号与可用模型');
    }
  };

  const handleUpdateAgent = async (provider: CodingAgentProvider) => {
    if (updatingAgent) return;
    setUpdatingAgent(provider);
    const res = await dispatchAction<AgentUpdateResult>('agent.update', {
      provider,
    });
    setUpdatingAgent(null);
    const log: AgentUpdateResult = {
      ok: res.ok,
      previousVersion: res.data?.previousVersion,
      newVersion: res.data?.newVersion,
      stdout: res.data?.stdout,
      stderr: res.data?.stderr,
      message: res.data?.message ?? res.toast,
      error: res.data?.error ?? res.error,
    };
    setUpdateLogs((prev) => ({ ...prev, [provider]: log }));
  };

  const handleAgentVisibility = async (
    provider: CodingAgentProvider,
    hidden: boolean,
  ) => {
    const res = await dispatchAction('agent.visibility', { provider, hidden });
    if (res.ok && !res.toast) {
      const name =
        CODING_AGENT_SPECS.find((s) => s.provider === provider)?.name ?? provider;
      showToast(hidden ? `已隐藏 ${name} 及其模型` : `已恢复显示 ${name}`);
    }
  };

  const handleModelVisibility = async (modelId: string, hidden: boolean) => {
    await dispatchAction('model.visibility', { modelId, hidden });
  };

  const toggleAccount = async (
    key: CodingAgentRowSpec['accountKey'],
    next: boolean,
  ) => {
    const res = await dispatchAction('settings.update', {
      accounts: { [key]: next },
    });
    if (res.ok && !res.toast) {
      showToast(next ? '已启用该 Coding Agent' : '已停用该 Coding Agent');
    }
  };

  const modelsForAgent = (spec: CodingAgentRowSpec) =>
    snapshot.models.filter((m) => spec.vendorIds.includes(m.vendor));

  return (
    <>
      <MainHeader
        showBack={canBack}
        onBack={() => goBack()}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={<span className="head-title">Coding Agent</span>}
        right={
          <>
            <button
              type="button"
              className="btn primary"
              disabled={rescanning}
              onClick={() => void handleRescan()}
            >
              {rescanning ? (
                <>
                  <span className="spinner" />
                  正在检测本机 Coding Agent… {formatElapsed(rescanElapsed)}
                </>
              ) : (
                <>
                  <Icon name="refresh" size="sm" />
                  重新检测账号与可用模型
                </>
              )}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => navigate('#/settings/usage/quota')}
            >
              <Icon name="gauge" size="sm" />
              查看用量
            </button>
          </>
        }
      />

      <div className="main-body scroll">
        <div className="page narrow" style={{ paddingTop: 0 }}>
          {rescanError && (
            <div
              className="card row"
              style={{
                padding: '10px 14px',
                marginBottom: 12,
                color: 'var(--danger)',
                boxShadow: '0 0 0 1px color-mix(in srgb, var(--danger) 35%, transparent)',
              }}
            >
              <Icon name="alert" size="sm" />
              <span className="grow">{rescanError}</span>
              <button
                type="button"
                className="btn"
                disabled={rescanning}
                onClick={() => void handleRescan()}
              >
                重试
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="关闭错误提示"
                onClick={() => setRescanError(null)}
              >
                <Icon name="x" size="xs" />
              </button>
            </div>
          )}

          {/* BYOS Coding Agent Principle Banner */}
          <div className="section">
            <div className="card pad">
              <div className="row" style={{ gap: 10, marginBottom: 6 }}>
                <span className="tag add" style={{ fontWeight: 600 }}>
                  本机直连
                </span>
                <span style={{ fontWeight: 600 }}>
                  使用你本机已登录的官方 Coding Agent，绝不反代
                </span>
              </div>
              <p className="muted" style={{ margin: 0, fontSize: 13.5, lineHeight: 1.6 }}>
                Dynamicode 直接调用本机已安装并登录的 Coding Agent（Claude Code、Antigravity、Codex），不经第三方中转、不读取或转发你的凭证。你可以随时更新版本、隐藏不用的 Agent 或单独控制单个模型的显示。
              </p>
            </div>
          </div>

          {/* Visible Coding Agent Cards */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">已配置的 Coding Agent</span>
            </div>

            {visibleSpecs.length === 0 ? (
              <div className="card pad">
                <div className="empty" style={{ padding: '20px 12px' }}>
                  <div className="serif">所有 Coding Agent 均已隐藏</div>
                  <p>在下方「已隐藏的 Coding Agent」中恢复任意一个即可使用。</p>
                </div>
              </div>
            ) : (
              <div className="col" style={{ gap: 12 }}>
                {visibleSpecs.map((spec) => {
                  const status = resolveCodingAgentStatus(snapshot, spec);
                  const enabled = acc[spec.accountKey];
                  const agentModels = modelsForAgent(spec);
                  const visibleModelCount = agentModels.filter(
                    (m) => !hiddenModels.has(m.id),
                  ).length;
                  const isUpdating = updatingAgent === spec.provider;
                  const updateLog = updateLogs[spec.provider];
                  const modelsOpen = Boolean(expandedModels[spec.provider]);

                  return (
                    <div key={spec.provider} className="card pad">
                      <div className="row" style={{ alignItems: 'flex-start', gap: 12 }}>
                        <div className="col grow" style={{ gap: 6, minWidth: 0 }}>
                          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 15.5, fontWeight: 600 }}>
                              {spec.name}
                            </span>
                            {status.version && (
                              <span className="tag mono" style={{ fontSize: 12 }}>
                                {status.version}
                              </span>
                            )}
                            {status.authenticated && status.planTier && (
                              <span className="tag blue mono" style={{ fontSize: 12 }}>
                                {status.planTier}
                              </span>
                            )}
                            {status.authenticated ? (
                              <StatusBadge status="done" label="已登录" />
                            ) : status.installed ? (
                              <StatusBadge status="wait" label="已安装 · 未登录" />
                            ) : (
                              <StatusBadge status="idle" label="未安装" />
                            )}
                          </div>

                          {status.authenticated ? (
                            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                              {status.accountLabel && (
                                <span style={{ fontSize: 13.5, fontWeight: 500 }}>
                                  {status.accountLabel}
                                </span>
                              )}
                              {status.hosts.length > 0 && (
                                <span className="muted" style={{ fontSize: 12.5 }}>
                                  · {status.hosts.join(', ')}
                                </span>
                              )}
                              <span className="tag add" style={{ fontSize: 12 }}>
                                可用模型 {visibleModelCount} / {agentModels.length}
                              </span>
                            </div>
                          ) : status.installed ? (
                            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                              <span className="muted" style={{ fontSize: 12.5 }}>
                                {status.hosts.length > 0
                                  ? `已在 ${status.hosts.join(', ')} 检测到，请先完成官方登录：`
                                  : '已安装，请先在终端完成官方登录：'}
                              </span>
                              <button
                                type="button"
                                className="text-btn mono"
                                style={{ fontSize: 12 }}
                                data-tip="复制登录命令"
                                onClick={() => {
                                  navigator.clipboard?.writeText(spec.loginCmd).catch(() => {});
                                  showToast(`已复制登录命令：${spec.loginCmd}`);
                                }}
                              >
                                $ {spec.loginCmd}
                                <Icon name="copy" size="xs" />
                              </button>
                            </div>
                          ) : (
                            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                              <span className="muted" style={{ fontSize: 12.5 }}>
                                安装方式：
                              </span>
                              <button
                                type="button"
                                className="text-btn mono"
                                style={{ fontSize: 12 }}
                                data-tip="复制安装命令"
                                onClick={() => {
                                  navigator.clipboard?.writeText(spec.installHint).catch(() => {});
                                  showToast(`已复制：${spec.installHint}`);
                                }}
                              >
                                {spec.installHint}
                                <Icon name="copy" size="xs" />
                              </button>
                            </div>
                          )}
                        </div>

                        <div
                          className="row"
                          style={{ gap: 8, flexShrink: 0, flexWrap: 'nowrap' }}
                        >
                          <button
                            type="button"
                            className="btn"
                            disabled={isUpdating || !status.installed}
                            onClick={() => void handleUpdateAgent(spec.provider)}
                          >
                            {isUpdating ? (
                              <>
                                <span className="spinner" />
                                正在执行 {spec.cliName.split(' ')[0]} update… {formatElapsed(updateElapsed)}
                              </>
                            ) : (
                              <>
                                <Icon name="refresh" size="sm" />
                                更新
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            className="btn ghost"
                            onClick={() =>
                              void handleAgentVisibility(spec.provider, true)
                            }
                          >
                            隐藏
                          </button>
                          <ToggleSwitch
                            checked={status.authenticated ? enabled : false}
                            disabled={!status.authenticated}
                            ariaLabel={`切换 ${spec.name}`}
                            onChange={(next) =>
                              void toggleAccount(spec.accountKey, next)
                            }
                          />
                        </div>
                      </div>

                      {/* Real upgrade result / command output */}
                      {updateLog && (
                        <div className="agent-update-log">
                          <div className="row" style={{ marginBottom: 4 }}>
                            <strong
                              style={{
                                color: updateLog.ok ? 'var(--ok)' : 'var(--danger)',
                              }}
                            >
                              {updateLog.previousVersion && updateLog.newVersion
                                ? `版本变更：${updateLog.previousVersion} → ${updateLog.newVersion}`
                                : updateLog.message ||
                                  (updateLog.ok ? '更新检查完成' : '更新失败')}
                            </strong>
                            <div className="grow" />
                            {!updateLog.ok && (
                              <button
                                type="button"
                                className="text-btn"
                                style={{ fontSize: 12, marginRight: 8 }}
                                disabled={isUpdating}
                                onClick={() => void handleUpdateAgent(spec.provider)}
                              >
                                重试
                              </button>
                            )}
                            <button
                              type="button"
                              className="text-btn"
                              style={{ fontSize: 12 }}
                              onClick={() =>
                                setUpdateLogs((prev) => {
                                  const next = { ...prev };
                                  delete next[spec.provider];
                                  return next;
                                })
                              }
                            >
                              收起
                            </button>
                          </div>
                          {updateLog.stdout && <div>{updateLog.stdout}</div>}
                          {updateLog.stderr && (
                            <div style={{ color: 'var(--danger)' }}>
                              {updateLog.stderr}
                            </div>
                          )}
                          {!updateLog.stdout && !updateLog.stderr && updateLog.error && (
                            <div style={{ color: 'var(--danger)' }}>
                              {updateLog.error}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Per-model visibility controls */}
                      {agentModels.length > 0 && (
                        <div
                          style={{
                            marginTop: 12,
                            paddingTop: 10,
                            borderTop: '0.5px solid var(--border)',
                          }}
                        >
                          <button
                            type="button"
                            className="text-btn"
                            style={{ fontSize: 13 }}
                            onClick={() =>
                              setExpandedModels((prev) => ({
                                ...prev,
                                [spec.provider]: !prev[spec.provider],
                              }))
                            }
                          >
                            <Icon name={modelsOpen ? 'down' : 'right'} size="xs" />
                            管理已同步模型显示（显示 {visibleModelCount} / {agentModels.length}）
                          </button>

                          {modelsOpen && (
                            <div className="rows" style={{ marginTop: 10 }}>
                              {agentModels.map((m) => {
                                const isVisible = !hiddenModels.has(m.id);
                                return (
                                  <div key={m.id} className="r" style={{ minHeight: 44 }}>
                                    <span
                                      className="lbl ellipsis"
                                      style={{
                                        opacity: isVisible ? 1 : 0.55,
                                      }}
                                    >
                                      {m.name}
                                      {m.cliModelId && (
                                        <span
                                          className="muted mono"
                                          style={{ marginLeft: 8, fontSize: 12 }}
                                        >
                                          {m.cliModelId}
                                        </span>
                                      )}
                                    </span>
                                    <span className="muted" style={{ fontSize: 12.5 }}>
                                      {isVisible ? '显示' : '已隐藏'}
                                    </span>
                                    <ToggleSwitch
                                      checked={isVisible}
                                      ariaLabel={`显示或隐藏模型 ${m.name}`}
                                      onChange={(next) =>
                                        void handleModelVisibility(m.id, !next)
                                      }
                                    />
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Collapsible Hidden Coding Agents Section */}
          {hiddenSpecs.length > 0 && (
            <div className="section">
              <div className="section-head">
                <button
                  type="button"
                  className="text-btn"
                  style={{ fontSize: 15, fontWeight: 600 }}
                  onClick={() => setHiddenOpen((v) => !v)}
                >
                  <Icon name={hiddenOpen ? 'down' : 'right'} size="xs" />
                  已隐藏的 Coding Agent ({hiddenSpecs.length})
                </button>
              </div>
              {hiddenOpen && (
                <div className="rows">
                  {hiddenSpecs.map((spec) => (
                    <div key={spec.provider} className="r">
                      <span className="lbl muted">{spec.name}</span>
                      <button
                        type="button"
                        className="btn"
                        onClick={() =>
                          void handleAgentVisibility(spec.provider, false)
                        }
                      >
                        恢复显示
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Quota Alerts */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">额度保护</span>
            </div>
            <div className="rows">
              <div className="r">
                <span className="lbl">用到 80% 时提醒我</span>
                <ToggleSwitch
                  checked={snapshot.settings.quota.warn}
                  ariaLabel="用到 80% 时提醒我"
                  onChange={(next) =>
                    void dispatchAction('settings.update', {
                      quota: { warn: next },
                    })
                  }
                />
              </div>
              <div className="r">
                <span className="lbl">用完时暂停新任务</span>
                <ToggleSwitch
                  checked={snapshot.settings.quota.pause}
                  ariaLabel="用完时暂停新任务"
                  onChange={(next) =>
                    void dispatchAction('settings.update', {
                      quota: { pause: next },
                    })
                  }
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};
