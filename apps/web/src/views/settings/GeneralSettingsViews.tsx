import React, { useState } from 'react';
import type {
  ApprovalLevel,
  CliAccountProvider,
  CliAccountStatus,
  WorkspaceSnapshot,
} from '@dynamic/protocol';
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
import { useApp } from '../../store/AppContext';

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
                    <div className="r">
                      <span className="lbl">仓库</span>
                      <span className={`muted ${p.repo ? 'mono' : ''}`}>
                        {p.repo || '未关联'}
                      </span>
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
    setMobileListOpen,
    mobileListOpen,
  } = useApp();

  const [confirmReset, setConfirmReset] = useState(false);
  const [wsBusy, setWsBusy] = useState(false);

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
                  onChange={(next) => {
                    setTheme(next);
                    void dispatchAction('settings.update', { theme: next });
                  }}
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
                    清除当前项目、频道、会话与历史记录，保留已连接的设备与原生 CLI 账号检测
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
 * 12. 账号与原生 CLI (#/settings/account)
 * ========================================================================== */
interface NativeCliRowSpec {
  accountKey: keyof WorkspaceSnapshot['settings']['accounts'];
  provider: CliAccountProvider;
  vendorId?: string;
  name: string;
  cliName: string;
  deviceProvider?: 'claude' | 'codex' | 'gemini';
  tool?: string;
  loginCmd: string;
  installHint: string;
}

const NATIVE_CLI_SPECS: NativeCliRowSpec[] = [
  {
    accountKey: 'claude',
    provider: 'claude',
    vendorId: 'anthropic',
    name: 'Claude Code',
    cliName: 'claude',
    deviceProvider: 'claude',
    loginCmd: 'claude auth login',
    installHint: 'npm install -g @anthropic-ai/claude-code',
  },
  {
    accountKey: 'chatgpt',
    provider: 'codex',
    vendorId: 'openai',
    name: 'OpenAI Codex',
    cliName: 'codex',
    deviceProvider: 'codex',
    loginCmd: 'codex login',
    installHint: 'npm install -g @openai/codex',
  },
  {
    accountKey: 'gemini',
    provider: 'gemini',
    vendorId: 'google',
    name: 'Google Gemini',
    cliName: 'gemini',
    deviceProvider: 'gemini',
    loginCmd: 'gemini auth login',
    installHint: 'npm install -g @google/gemini-cli',
  },
  {
    accountKey: 'github',
    provider: 'github',
    name: 'GitHub',
    cliName: 'gh',
    tool: 'gh',
    loginCmd: 'gh auth login',
    installHint: 'winget install GitHub.cli / brew install gh',
  },
];

function resolveCliAccountStatus(
  snapshot: WorkspaceSnapshot,
  spec: NativeCliRowSpec,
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
        .filter((d) =>
          spec.deviceProvider
            ? d.cliProviders.includes(spec.deviceProvider)
            : spec.tool
              ? d.tools.includes(spec.tool)
              : false,
        )
        .map((d) => d.name),
    ]),
  );

  // Prefer an authenticated record, otherwise an installed record, otherwise first record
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
  const acc = snapshot.settings.accounts;

  const handleRescan = async () => {
    if (rescanning) return;
    setRescanning(true);
    const targetDevice =
      snapshot.devices.find((d) => d.status === 'online')?.id ?? 'auto';
    const res = await dispatchAction('device.rescan', { id: targetDevice });
    setRescanning(false);
    if (res.ok && !res.toast) {
      showToast('已重新检测本机原生 CLI 账号与可用模型');
    }
  };

  const toggleAccount = async (
    key: keyof WorkspaceSnapshot['settings']['accounts'],
    next: boolean,
  ) => {
    const res = await dispatchAction('settings.update', {
      accounts: { [key]: next },
    });
    if (res.ok && !res.toast) {
      showToast(next ? '已启用该原生 CLI 账号' : '已停用该原生 CLI 账号');
    }
  };

  return (
    <>
      <MainHeader
        showBack={canBack}
        onBack={() => goBack()}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={<span className="head-title">账号与原生 CLI</span>}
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
                  正在检测…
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
          {/* BYOS Native CLI Principle Banner */}
          <div className="section">
            <div className="card pad">
              <div className="row" style={{ gap: 10, marginBottom: 6 }}>
                <span className="tag add" style={{ fontWeight: 600 }}>
                  BYOS 原生订阅
                </span>
                <span style={{ fontWeight: 600 }}>
                  使用本机官方 CLI 登录，绝不反代
                </span>
              </div>
              <p className="muted" style={{ margin: 0, fontSize: 13.5, lineHeight: 1.6 }}>
                Dynamicode 直接调用你本机已安装并登录的官方命令行工具（<span className="mono">claude</span>、<span className="mono">codex</span>、<span className="mono">gemini</span>、<span className="mono">gh</span>），不经第三方中转、不抓包、不读取或转发你的登录凭证。只有检测到「已登录」的 CLI 才会同步对应厂商的真实模型。
              </p>
            </div>
          </div>

          {/* Native CLI Subscription & Auth Rows */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">本机官方 CLI 与实测登录状态</span>
            </div>
            <div className="rows">
              {NATIVE_CLI_SPECS.map((spec) => {
                const status = resolveCliAccountStatus(snapshot, spec);
                const enabled = acc[spec.accountKey];
                const syncedModelsCount = spec.vendorId
                  ? snapshot.models.filter((m) => m.vendor === spec.vendorId).length
                  : 0;

                return (
                  <div
                    key={spec.accountKey}
                    className="r"
                    style={{ paddingTop: 12, paddingBottom: 12 }}
                  >
                    <div className="col grow" style={{ gap: 6 }}>
                      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                        <span className="lbl" style={{ flex: 'none', fontWeight: 600 }}>
                          {spec.name}
                        </span>
                        <span className="mono muted" style={{ fontSize: 12.5 }}>
                          {spec.cliName}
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
                          {spec.vendorId && (
                            <span className="tag add" style={{ fontSize: 12 }}>
                              已同步 {syncedModelsCount} 个真实模型
                            </span>
                          )}
                        </div>
                      ) : status.installed ? (
                        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                          <span className="muted" style={{ fontSize: 12.5 }}>
                            {status.hosts.length > 0
                              ? `已在 ${status.hosts.join(', ')} 检测到，请先在终端完成官方登录：`
                              : '已安装，请先在终端完成官方登录：'}
                          </span>
                          <button
                            type="button"
                            className="text-btn mono"
                            style={{ fontSize: 12 }}
                            data-tip="复制官方登录命令"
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
                            安装提示：
                          </span>
                          <button
                            type="button"
                            className="text-btn mono"
                            style={{ fontSize: 12 }}
                            data-tip="复制安装命令"
                            onClick={() => {
                              navigator.clipboard?.writeText(spec.installHint).catch(() => {});
                              showToast(`已复制安装命令：${spec.installHint}`);
                            }}
                          >
                            {spec.installHint}
                            <Icon name="copy" size="xs" />
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="row" style={{ gap: 10 }}>
                      {status.authenticated ? (
                        <>
                          <StatusBadge status="done" label="已登录" />
                          <ToggleSwitch
                            checked={enabled}
                            ariaLabel={`切换 ${spec.name}`}
                            onChange={(next) =>
                              void toggleAccount(spec.accountKey, next)
                            }
                          />
                        </>
                      ) : status.installed ? (
                        <>
                          <StatusBadge status="wait" label="已安装 · 未登录" />
                          <ToggleSwitch
                            checked={false}
                            disabled
                            ariaLabel={`${spec.name}（未登录）`}
                            onChange={() => {}}
                          />
                        </>
                      ) : (
                        <>
                          <StatusBadge status="idle" label="未安装" />
                          <ToggleSwitch
                            checked={false}
                            disabled
                            ariaLabel={`${spec.name}（未安装）`}
                            onChange={() => {}}
                          />
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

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
