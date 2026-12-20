import React, { useState } from 'react';
import type { WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import {
  MainHeader,
  PopoverMenuItem,
  SelectButton,
  StatusBadge,
  ToggleSwitch,
} from '../../components/Primitives';
import { useApp } from '../../store/AppContext';

export interface ReleaseViewProps {
  snapshot: WorkspaceSnapshot;
}

const CHANNEL_LABELS: Record<'stable' | 'beta', string> = {
  stable: '稳定版',
  beta: '每次合并都更新',
};

export const ReleaseView: React.FC<ReleaseViewProps> = ({ snapshot }) => {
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

  const [waitingIdleNotice, setWaitingIdleNotice] = useState(false);
  const [updatingPhase, setUpdatingPhase] = useState<'downloading' | 'installing' | null>(null);
  const [checking, setChecking] = useState(false);

  const rel = snapshot.release;
  const curEntry = rel.releases.find((r) => r.ver === rel.currentVersion);
  const availEntry = rel.availableVersion
    ? rel.releases.find((r) => r.ver === rel.availableVersion)
    : undefined;
  const runningSessions = snapshot.sessions.filter(
    (s) => s.status === 'run' && s.id !== 'main',
  ).length;
  const effectivePhase = updatingPhase ?? rel.phase;

  const history = rel.releases.filter((r) => rel.keptVersions.includes(r.ver));

  const runUpdateNow = async (force: boolean) => {
    if (!availEntry) return;
    if (!force && snapshot.settings.release.idle && runningSessions > 0) {
      setWaitingIdleNotice(true);
      showToast(`当前有 ${runningSessions} 个会话运行中，将在空闲后自动更新`);
      return;
    }
    setWaitingIdleNotice(false);
    setUpdatingPhase('downloading');
    const res = await dispatchAction('release.update', {
      targetVersion: availEntry.ver,
      force,
    });
    if (res.ok) {
      setUpdatingPhase('installing');
      window.setTimeout(() => {
        setUpdatingPhase(null);
        if (!res.toast) {
          showToast(`已更新到 v${availEntry.ver}`);
        }
      }, 600);
    } else {
      setUpdatingPhase(null);
    }
  };

  const handleCheckUpdate = async () => {
    setChecking(true);
    const res = await dispatchAction('release.check', {});
    setChecking(false);
    if (res.ok && !res.toast) {
      showToast(availEntry ? `发现新版本 v${availEntry.ver}` : '已是最新版本');
    }
  };

  const openChannelMenu = (el: HTMLElement) => {
    openMenu('relChannel', el, undefined, (close) => (
      <>
        {(['stable', 'beta'] as const).map((ch) => (
          <PopoverMenuItem
            key={ch}
            label={CHANNEL_LABELS[ch]}
            checked={snapshot.settings.release.channel === ch}
            onClick={() => {
              close();
              void dispatchAction('settings.update', { release: { channel: ch } });
            }}
          />
        ))}
      </>
    ));
  };

  const devUrl = `http://127.0.0.1:${rel.devBuild.port}`;

  return (
    <>
      <MainHeader
        showBack={canBack}
        onBack={() => goBack()}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={<span className="head-title">版本与更新</span>}
      />

      <div className="main-body scroll">
        <div className="page narrow" style={{ paddingTop: 0 }}>
          {/* 正在用 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">正在用</span>
            </div>
            <div className="rows">
              <div className="r">
                <span className="lbl">稳定版</span>
                <span className="grow" />
                <span className="mono">v{rel.currentVersion}</span>
                {curEntry && <span className="muted">{curEntry.date}</span>}
              </div>

              {!availEntry ? (
                <div className="r">
                  <span className="lbl grow">已是最新</span>
                  <button
                    type="button"
                    className="btn"
                    disabled={checking}
                    onClick={() => void handleCheckUpdate()}
                  >
                    {checking ? '检查中…' : '检查更新'}
                  </button>
                </div>
              ) : effectivePhase ? (
                <div className="r">
                  <span className="spinner" />
                  <span className="lbl grow">
                    {effectivePhase === 'downloading'
                      ? `正在下载 v${availEntry.ver}`
                      : `正在安装 v${availEntry.ver}，完成后自动重启`}
                  </span>
                </div>
              ) : (
                <div className="r rel-new">
                  <div className="col grow" style={{ gap: 6 }}>
                    <span className="lbl" style={{ fontWeight: 600 }}>
                      新版本 v{availEntry.ver}
                      <span className="muted" style={{ fontWeight: 400 }}>
                        {' '}
                        · {availEntry.date}
                      </span>
                    </span>
                    <ul className="rel-notes">
                      {availEntry.notes.map((n, i) => (
                        <li key={i}>{n}</li>
                      ))}
                    </ul>
                    <span className="muted">
                      {!snapshot.settings.release.auto
                        ? '自动更新已关'
                        : snapshot.settings.release.idle && runningSessions > 0
                          ? `${runningSessions} 个会话在跑，它们结束后自动更新`
                          : '马上就会自动更新'}
                    </span>
                    {waitingIdleNotice && runningSessions > 0 && (
                      <div
                        className="row"
                        style={{
                          marginTop: 6,
                          padding: '8px 10px',
                          borderRadius: 'var(--r-md)',
                          background: 'var(--warn-soft)',
                          color: 'var(--warn)',
                          fontSize: 13.5,
                        }}
                      >
                        <Icon name="clock" size="sm" />
                        <span className="grow">
                          已排队等待 {runningSessions} 个运行中的会话结束再更新。
                        </span>
                        <button
                          type="button"
                          className="btn danger"
                          onClick={() => void runUpdateNow(true)}
                        >
                          强制立即更新
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="col" style={{ gap: 8, alignItems: 'stretch' }}>
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() => void runUpdateNow(false)}
                    >
                      立即更新
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => openModal('relNotes', { ver: availEntry.ver })}
                    >
                      看改了什么
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 开发版 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">开发版</span>
            </div>
            <div className="rows">
              <div className="r">
                <span className="lbl">状态</span>
                <span className="grow" />
                <StatusBadge
                  status={rel.devBuild.status}
                  label={rel.devBuild.status === 'online' ? '运行中' : '未运行'}
                />
                <span className="mono muted">v{rel.devBuild.ver}</span>
              </div>
              <div className="r">
                <span className="lbl">端口 (DYNAMIC_PORT)</span>
                <span className="grow" />
                <span className="muted">
                  {rel.devBuild.device} · 端口 <span className="mono">{rel.devBuild.port}</span>
                </span>
              </div>
              <div className="r">
                <span className="lbl">数据目录 (DYNAMIC_HOME)</span>
                <span className="grow" />
                <span className="mono muted">{rel.devBuild.dataDir}</span>
              </div>
              <div className="r">
                <span className="lbl grow">
                  和稳定版完全隔离：数据目录、端口、Hub 实例互不共用
                </span>
                <a
                  className="btn"
                  href={devUrl}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => {
                    if (rel.devBuild.status !== 'online') {
                      e.preventDefault();
                      showToast(`开发版未运行（端口 ${rel.devBuild.port}）`);
                    } else {
                      showToast(`已在新窗口打开开发版 · 端口 ${rel.devBuild.port}`);
                    }
                  }}
                >
                  <Icon name="external" size="sm" />
                  打开开发版
                </a>
              </div>
            </div>
          </div>

          {/* 更新策略 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">更新</span>
            </div>
            <div className="rows">
              <div className="r">
                <span className="lbl">自动更新 (rel.auto)</span>
                <ToggleSwitch
                  checked={snapshot.settings.release.auto}
                  ariaLabel="自动更新"
                  onChange={(next) =>
                    void dispatchAction('settings.update', { release: { auto: next } })
                  }
                />
              </div>
              <div className="r">
                <span className="lbl">只在没有会话运行时更新 (rel.idle)</span>
                <ToggleSwitch
                  checked={snapshot.settings.release.idle}
                  ariaLabel="只在没有会话运行时更新"
                  onChange={(next) =>
                    void dispatchAction('settings.update', { release: { idle: next } })
                  }
                />
              </div>
              <div className="r">
                <span className="lbl">更新频道 (rel.channel)</span>
                <SelectButton
                  boxed
                  label={CHANNEL_LABELS[snapshot.settings.release.channel]}
                  onClick={(e) => openChannelMenu(e.currentTarget)}
                />
              </div>
            </div>
          </div>

          {/* 发版 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">发版</span>
            </div>
            <div className="rows">
              <div className="r">
                <span className="lbl">合并到 main 后自动发版 (rel.autoRelease)</span>
                <ToggleSwitch
                  checked={snapshot.settings.release.autoRelease}
                  ariaLabel="合并到 main 后自动发版"
                  onChange={(next) =>
                    void dispatchAction('settings.update', {
                      release: { autoRelease: next },
                    })
                  }
                />
              </div>
              <div className="r">
                <span className="lbl">发版前再问我一次 (rel.ask)</span>
                <ToggleSwitch
                  checked={snapshot.settings.release.ask}
                  ariaLabel="发版前再问我一次"
                  onChange={(next) =>
                    void dispatchAction('settings.update', { release: { ask: next } })
                  }
                />
              </div>
              <div className="r">
                <span className="lbl">发到</span>
                <span className="grow" />
                <span className="muted">GitHub Releases</span>
              </div>
            </div>
          </div>

          {/* 之前的版本 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">之前的版本</span>
            </div>
            <div className="rows">
              {history.length === 0 ? (
                <div className="r">
                  <span className="lbl muted">暂无可回滚的历史版本</span>
                </div>
              ) : (
                history.map((r) => (
                  <div key={r.ver} className="r">
                    <span className="mono" style={{ width: 56 }}>
                      v{r.ver}
                    </span>
                    <span className="grow ellipsis muted">
                      {r.notes.join('；')}
                    </span>
                    <span className="muted">{r.date}</span>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => openModal('rollback', { id: r.ver })}
                    >
                      回到这个版本
                    </button>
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
