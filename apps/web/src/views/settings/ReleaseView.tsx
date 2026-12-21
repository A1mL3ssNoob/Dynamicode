import React, { useState } from 'react';
import type { WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import {
  MainHeader,
  Meter,
  PopoverMenuItem,
  SelectButton,
  StatusBadge,
  ToggleSwitch,
} from '../../components/Primitives';
import { applyDownloadedUpdate, isTauriRuntime } from '../../api/client';
import { useApp } from '../../store/AppContext';

export interface ReleaseViewProps {
  snapshot: WorkspaceSnapshot;
}

const CHANNEL_LABELS: Record<'stable' | 'beta', string> = {
  stable: '稳定版',
  beta: '每次合并都更新（含预发布）',
};

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
}

function formatCheckedAt(iso?: string): string {
  if (!iso) return '尚未检查';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export const ReleaseView: React.FC<ReleaseViewProps> = ({ snapshot }) => {
  const {
    canBack,
    goBack,
    openMenu,
    openModal,
    dispatchAction,
    showToast,
    desktopConfig,
    setMobileListOpen,
    mobileListOpen,
  } = useApp();

  const [waitingIdleNotice, setWaitingIdleNotice] = useState(false);
  const [localChecking, setLocalChecking] = useState(false);
  const [localDownloading, setLocalDownloading] = useState(false);
  const [launchingInstaller, setLaunchingInstaller] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const rel = snapshot.release;
  const repo = rel.repo || 'A1mL3ssNoob/Dynamicode';
  const repoReleasesUrl = `https://github.com/${repo}/releases`;
  const buildTag = desktopConfig?.buildTag || null;
  const inTauri = isTauriRuntime();

  const curEntry = rel.releases.find((r) => r.ver === rel.currentVersion);
  const availEntry = rel.availableVersion
    ? rel.releases.find((r) => r.ver === rel.availableVersion)
    : undefined;
  const hasUpdate = Boolean(rel.availableVersion);
  const runningSessions = snapshot.sessions.filter(
    (s) => s.status === 'run' && s.id !== 'main',
  ).length;

  const isChecking = localChecking || rel.phase === 'checking';
  const isDownloading = localDownloading || rel.phase === 'downloading';
  const isReady = !isDownloading && rel.phase === 'ready' && Boolean(rel.downloadedPath);
  const isInstalling = launchingInstaller || rel.phase === 'installing';
  const activeError = localError || rel.error || null;

  const history = rel.releases.filter((r) => rel.keptVersions.includes(r.ver));

  const handleLaunchInstaller = async (installerPath: string) => {
    if (!inTauri) {
      showToast(`安装包已就绪：${installerPath}`);
      return;
    }
    setLaunchingInstaller(true);
    setLocalError(null);
    const res = await applyDownloadedUpdate(installerPath, false);
    if (!res.ok) {
      setLaunchingInstaller(false);
      setLocalError(res.error || '启动安装程序失败');
      return;
    }
    showToast(res.message || '正在启动安装程序并重启 Dynamicode…');
  };

  const handleCheckUpdate = async () => {
    if (isChecking) return;
    setLocalChecking(true);
    setLocalError(null);
    const res = await dispatchAction('release.check', {
      ...(buildTag ? { buildTag } : {}),
    });
    setLocalChecking(false);
    if (!res.ok) {
      setLocalError(res.error || '检查 GitHub Releases 更新失败，请检查网络');
      return;
    }
    const nextRel = res.snapshot?.release ?? rel;
    if (nextRel.error) {
      setLocalError(nextRel.error);
      return;
    }
    if (!res.toast) {
      if (nextRel.availableVersion) {
        showToast(
          `发现新版本 ${nextRel.availableTag || `v${nextRel.availableVersion}`}`,
        );
      } else {
        showToast(`当前已是最新版本 v${nextRel.currentVersion}`);
      }
    }
  };

  const runUpdateNow = async (force: boolean) => {
    if (!rel.availableVersion) return;
    if (!force && snapshot.settings.release.idle && runningSessions > 0) {
      setWaitingIdleNotice(true);
      showToast(`有 ${runningSessions} 个会话正在运行，结束后自动更新`);
      return;
    }
    setWaitingIdleNotice(false);
    setLocalError(null);
    setLocalDownloading(true);
    const res = await dispatchAction<{ downloadedPath?: string; error?: string }>(
      'release.update',
      {
        targetVersion: rel.availableVersion,
        force,
      },
    );
    setLocalDownloading(false);
    if (!res.ok) {
      setLocalError(res.error || '下载或校验更新失败');
      return;
    }
    const nextRel = res.snapshot?.release;
    if (nextRel?.error) {
      setLocalError(nextRel.error);
      return;
    }
    const downloadedPath =
      res.data?.downloadedPath || nextRel?.downloadedPath || rel.downloadedPath;
    if (downloadedPath && inTauri) {
      await handleLaunchInstaller(downloadedPath);
    } else if (downloadedPath && !res.toast) {
      showToast('安装包已下载并通过 SHA-256 校验');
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
  const releaseTagLabel =
    rel.availableTag || (rel.availableVersion ? `v${rel.availableVersion}` : '');
  const releasePageUrl =
    rel.availableUrl ||
    (releaseTagLabel ? `${repoReleasesUrl}/tag/${encodeURIComponent(releaseTagLabel)}` : repoReleasesUrl);
  const progressPct = Math.max(
    0,
    Math.min(100, Math.round((rel.downloadProgress ?? 0) * 100)),
  );

  return (
    <>
      <MainHeader
        showBack={canBack}
        onBack={() => goBack()}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={<span className="head-title">版本与更新</span>}
        right={
          <button
            type="button"
            className="btn"
            disabled={isChecking || isDownloading || isInstalling}
            onClick={() => void handleCheckUpdate()}
          >
            {isChecking ? (
              <>
                <span className="spinner" />
                正在检查 GitHub Releases…
              </>
            ) : (
              <>
                <Icon name="refresh" size="sm" />
                检查更新
              </>
            )}
          </button>
        }
      />

      <div className="main-body scroll">
        <div className="page narrow" style={{ paddingTop: 0 }}>
          {activeError && (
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
              <span className="grow">{activeError}</span>
              <button
                type="button"
                className="icon-btn"
                aria-label="关闭错误提示"
                onClick={() => setLocalError(null)}
              >
                <Icon name="x" size="xs" />
              </button>
            </div>
          )}

          {/* 当前版本与 GitHub Releases 更新 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">当前版本</span>
              <span className="muted num" style={{ fontSize: 12.5 }}>
                上次检查：{formatCheckedAt(rel.lastCheckedAt)}
              </span>
            </div>
            <div className="rows">
              <div className="r">
                <span className="lbl">当前安装版本</span>
                <span className="grow" />
                <span className="mono" style={{ fontWeight: 600 }}>
                  v{rel.currentVersion}
                </span>
                {buildTag && (
                  <span className="tag mono" style={{ fontSize: 12 }}>
                    {buildTag}
                  </span>
                )}
                {curEntry?.date && <span className="muted">{curEntry.date}</span>}
              </div>

              <div className="r">
                <span className="lbl">更新来源仓库</span>
                <span className="grow" />
                <a
                  className="text-btn mono"
                  style={{ fontSize: 13 }}
                  href={repoReleasesUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  {repo}
                  <Icon name="external" size="xs" />
                </a>
              </div>

              {isChecking ? (
                <div className="r">
                  <span className="spinner" />
                  <span className="lbl grow">正在检查 GitHub Releases…</span>
                </div>
              ) : isInstalling ? (
                <div className="r">
                  <span className="spinner" />
                  <span className="lbl grow">
                    正在启动 {releaseTagLabel || '新版本'} 安装程序并关闭旧进程…
                  </span>
                </div>
              ) : isDownloading ? (
                <div className="r" style={{ paddingTop: 12, paddingBottom: 12 }}>
                  <div className="col grow" style={{ gap: 8 }}>
                    <div className="row">
                      <span className="spinner" />
                      <span className="lbl grow">
                        正在下载 {rel.availableAssetName || releaseTagLabel} 并校验 SHA-256…
                      </span>
                      <span className="num muted">{progressPct}%</span>
                    </div>
                    <Meter progress={rel.downloadProgress ?? 0.15} variant="accent" />
                  </div>
                </div>
              ) : isReady && rel.downloadedPath ? (
                <div className="r rel-new">
                  <div className="col grow" style={{ gap: 6 }}>
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <span className="lbl" style={{ flex: 'none', fontWeight: 600 }}>
                        {releaseTagLabel} 安装包已下载就绪
                      </span>
                      <span className="tag add">
                        {rel.availableSha256 ? 'SHA-256 校验通过' : '下载完成'}
                      </span>
                    </div>
                    <span className="muted mono" style={{ fontSize: 12.5, wordBreak: 'break-all' }}>
                      {rel.downloadedPath}
                    </span>
                    {!inTauri && (rel.availableDownloadUrl || rel.availableUrl) && (
                      <a
                        className="text-btn"
                        style={{ fontSize: 13, alignSelf: 'flex-start' }}
                        href={rel.availableDownloadUrl || rel.availableUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        直接从 GitHub Releases 下载安装包
                        <Icon name="external" size="xs" />
                      </a>
                    )}
                  </div>
                  <div className="col" style={{ gap: 8, alignItems: 'stretch' }}>
                    {inTauri ? (
                      <button
                        type="button"
                        className="btn primary"
                        onClick={() => void handleLaunchInstaller(rel.downloadedPath as string)}
                      >
                        启动安装并重启
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          navigator.clipboard?.writeText(rel.downloadedPath as string).catch(() => {});
                          showToast('已复制安装包本地路径');
                        }}
                      >
                        <Icon name="copy" size="sm" />
                        复制本地路径
                      </button>
                    )}
                  </div>
                </div>
              ) : !hasUpdate ? (
                <div className="r">
                  <span className="lbl grow">
                    {rel.lastCheckedAt ? '当前已是最新版本' : '点击右上角「检查更新」查询 GitHub Releases'}
                  </span>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void handleCheckUpdate()}
                  >
                    检查更新
                  </button>
                </div>
              ) : (
                <div className="r rel-new">
                  <div className="col grow" style={{ gap: 6 }}>
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <span className="lbl" style={{ flex: 'none', fontWeight: 600 }}>
                        发现新版本 {releaseTagLabel}
                      </span>
                      {availEntry?.date && (
                        <span className="muted" style={{ fontSize: 13 }}>
                          · {availEntry.date}
                        </span>
                      )}
                      <a
                        className="text-btn"
                        style={{ fontSize: 12.5 }}
                        href={releasePageUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        GitHub Release
                        <Icon name="external" size="xs" />
                      </a>
                    </div>

                    {availEntry && availEntry.notes.length > 0 && (
                      <ul className="rel-notes">
                        {availEntry.notes.map((n, i) => (
                          <li key={i}>{n}</li>
                        ))}
                      </ul>
                    )}

                    {/* Platform asset metadata & SHA-256 badge */}
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
                      {rel.availableAssetName && (
                        <span className="tag mono" style={{ fontSize: 12 }}>
                          {rel.availableAssetName}
                          {rel.availableAssetSize ? ` · ${formatBytes(rel.availableAssetSize)}` : ''}
                        </span>
                      )}
                      <span className={`tag ${rel.availableSha256 ? 'add' : ''}`} style={{ fontSize: 12 }}>
                        {rel.availableSha256 ? 'SHA-256 校验可用' : '未附带 SHA256SUMS'}
                      </span>
                    </div>

                    <span className="muted" style={{ fontSize: 13 }}>
                      {!snapshot.settings.release.auto
                        ? '自动检查更新已关'
                        : snapshot.settings.release.idle && runningSessions > 0
                          ? `有 ${runningSessions} 个会话正在运行，结束后自动更新`
                          : '点击右侧按钮下载并校验安装包'}
                    </span>

                    {(waitingIdleNotice || (snapshot.settings.release.idle && runningSessions > 0)) &&
                      runningSessions > 0 && (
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
                            有 {runningSessions} 个会话正在运行，结束后自动更新。
                          </span>
                          <button
                            type="button"
                            className="btn danger"
                            onClick={() => void runUpdateNow(true)}
                          >
                            强制现在更新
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
                      {snapshot.settings.release.idle && runningSessions > 0
                        ? '现在就更新'
                        : '下载并安装更新'}
                    </button>
                    {availEntry && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => openModal('relNotes', { ver: availEntry.ver })}
                      >
                        看改了什么
                      </button>
                    )}
                    {rel.availableDownloadUrl && (
                      <a
                        className="btn ghost"
                        href={rel.availableDownloadUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <Icon name="download" size="sm" />
                        浏览器下载
                      </a>
                    )}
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
                <span className="lbl">自动检查更新 (rel.auto)</span>
                <ToggleSwitch
                  checked={snapshot.settings.release.auto}
                  ariaLabel="自动检查更新"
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
                <a
                  className="text-btn muted"
                  href={repoReleasesUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  GitHub Releases ({repo})
                  <Icon name="external" size="xs" />
                </a>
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
                  <span className="lbl muted">暂无可回滚的本地历史版本</span>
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
