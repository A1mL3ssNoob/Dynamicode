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
import {
  applyDownloadedUpdate,
  isTauriRuntime,
  restartDesktopDaemon,
} from '../../api/client';
import { useApp } from '../../store/AppContext';

export interface ReleaseViewProps {
  snapshot: WorkspaceSnapshot;
}

const CHANNEL_LABELS: Record<'stable' | 'beta', string> = {
  stable: '稳定版',
  beta: '每次合并都更新（含预发布）',
};

const MIRROR_PRESETS: Array<{ value: string; label: string; sub?: string }> = [
  {
    value: 'auto',
    label: '自动竞速镜像（推荐，6路并发省流量）',
    sub: '并行测速选最快镜像，6路分块下载，失败自动回退 GitHub',
  },
  { value: 'https://hk.gh-proxy.com/', label: 'hk.gh-proxy.com' },
  { value: 'https://cdn.gh-proxy.org/', label: 'cdn.gh-proxy.org' },
  { value: 'https://edgeone.gh-proxy.org/', label: 'edgeone.gh-proxy.org' },
  { value: 'https://gh-proxy.com/', label: 'gh-proxy.com' },
  { value: 'https://gh-proxy.org/', label: 'gh-proxy.org' },
  { value: 'direct', label: 'GitHub 官方直连' },
];

export function resolveBrowserDownloadUrl(
  originalUrl: string,
  mirror?: string,
): string {
  if (
    !originalUrl.startsWith('https://github.com/') &&
    !originalUrl.startsWith('https://objects.githubusercontent.com/')
  ) {
    return originalUrl;
  }
  const trimmed = (mirror ?? '').trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'direct' || lower === 'none' || lower === 'off') {
    return originalUrl;
  }
  if (!trimmed || lower === 'auto') {
    return `https://hk.gh-proxy.com/${originalUrl}`;
  }
  if (!trimmed.startsWith('https://')) {
    return originalUrl;
  }
  if (trimmed.includes('{url}')) {
    return trimmed.replace('{url}', originalUrl);
  }
  const prefix = trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
  return `${prefix}${originalUrl}`;
}

function isMirrorActive(mirror?: string): boolean {
  const trimmed = (mirror ?? '').trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'direct' || lower === 'none' || lower === 'off') return false;
  if (!trimmed || lower === 'auto') return true;
  return trimmed.startsWith('https://');
}

function isValidHttpsMirror(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('https://')) return false;
  try {
    const sample = trimmed.includes('{url}')
      ? trimmed.replace('{url}', 'https://github.com/example/repo')
      : trimmed;
    const u = new URL(sample);
    return u.protocol === 'https:' && Boolean(u.hostname);
  } catch {
    return false;
  }
}

function getMirrorLabel(mirror?: string): string {
  const normalized = (mirror ?? '').trim() || 'auto';
  const preset = MIRROR_PRESETS.find((p) => p.value === normalized);
  if (preset) return preset.label;
  try {
    const host = new URL(
      normalized.includes('{url}')
        ? normalized.replace('{url}', 'https://github.com/example')
        : normalized,
    ).host;
    return host ? `自定义 (${host})` : normalized;
  } catch {
    return normalized;
  }
}

function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
}

function formatSpeed(bps?: number | null): string {
  if (!bps || bps <= 0) return '';
  if (bps >= 1024 * 1024) {
    return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  }
  if (bps >= 1024) {
    return `${Math.round(bps / 1024)} KB/s`;
  }
  return `${Math.round(bps)} B/s`;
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
  const [editingCustomMirror, setEditingCustomMirror] = useState(false);
  const [customMirrorDraft, setCustomMirrorDraft] = useState('');
  const [savingMirror, setSavingMirror] = useState(false);

  const rel = snapshot.release;
  const currentMirror = (snapshot.settings.release.downloadMirror ?? '').trim() || 'auto';
  const mirrorActive = isMirrorActive(currentMirror);
  const isCustomMirror = !MIRROR_PRESETS.some((p) => p.value === currentMirror);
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

  const handleApplyHotUpdate = async () => {
    if (!inTauri) {
      showToast('增量热更新已就绪，重启本地引擎后生效');
      return;
    }
    setLaunchingInstaller(true);
    setLocalError(null);
    try {
      await restartDesktopDaemon();
      showToast('热更新已生效，正在刷新界面…');
      window.setTimeout(() => {
        window.location.reload();
      }, 1200);
    } catch (err) {
      setLaunchingInstaller(false);
      setLocalError(err instanceof Error ? err.message : '重启本地引擎应用热更新失败');
    }
  };

  const handleLaunchInstaller = async (installerPath: string) => {
    if (!inTauri) {
      showToast(`安装包已就绪：${installerPath}`);
      return;
    }
    setLaunchingInstaller(true);
    setLocalError(null);
    const res = await applyDownloadedUpdate(installerPath, true);
    if (!res.ok) {
      setLaunchingInstaller(false);
      setLocalError(res.error || '启动静默安装失败');
      return;
    }
    showToast(res.message || '正在后台静默安装，完成后将自动重启 Dynamicode…');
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

  const runUpdateNow = async (force: boolean, mode: 'auto' | 'full' = 'auto') => {
    if (!rel.availableVersion) return;
    if (!force && snapshot.settings.release.idle && runningSessions > 0) {
      setWaitingIdleNotice(true);
      showToast(`有 ${runningSessions} 个会话正在运行，结束后自动更新`);
      return;
    }
    setWaitingIdleNotice(false);
    setLocalError(null);
    setLocalDownloading(true);
    const res = await dispatchAction<{
      downloadedPath?: string;
      updateKind?: 'hot' | 'full';
      error?: string;
    }>('release.update', {
      targetVersion: rel.availableVersion,
      force,
      mode,
    });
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
    const updateKind = res.data?.updateKind ?? nextRel?.updateKind ?? null;
    if (updateKind === 'hot') {
      await handleApplyHotUpdate();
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

  const applyMirrorSetting = async (nextMirror: string, label?: string) => {
    setSavingMirror(true);
    const res = await dispatchAction('settings.update', {
      release: { downloadMirror: nextMirror },
    });
    setSavingMirror(false);
    if (res.ok) {
      setEditingCustomMirror(false);
      if (!res.toast) {
        showToast(`下载加速镜像已设为：${label ?? getMirrorLabel(nextMirror)}`);
      }
    } else {
      showToast(res.error || '保存镜像设置失败');
    }
  };

  const handleSaveCustomMirror = async () => {
    const trimmed = customMirrorDraft.trim();
    if (!isValidHttpsMirror(trimmed)) {
      showToast('请输入有效的 https:// 镜像地址（支持 {url} 占位符）');
      return;
    }
    const normalized =
      trimmed.includes('{url}') || trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
    await applyMirrorSetting(normalized);
  };

  const openMirrorMenu = (el: HTMLElement) => {
    openMenu('relMirror', el, undefined, (close) => (
      <>
        {MIRROR_PRESETS.map((preset) => (
          <PopoverMenuItem
            key={preset.value}
            label={preset.label}
            sub={preset.sub}
            checked={currentMirror === preset.value}
            onClick={() => {
              close();
              void applyMirrorSetting(preset.value, preset.label);
            }}
          />
        ))}
        <div className="menu-sep" />
        <PopoverMenuItem
          icon="edit"
          label="自定义镜像地址…"
          sub={isCustomMirror ? currentMirror : '支持自建 Cloudflare Worker / https:// 前缀'}
          checked={isCustomMirror}
          onClick={() => {
            close();
            setCustomMirrorDraft(isCustomMirror ? currentMirror : '');
            setEditingCustomMirror(true);
          }}
        />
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
                    {rel.updateKind === 'hot'
                      ? `正在重启引擎应用 ${releaseTagLabel || '新版本'} 增量热更新…`
                      : `正在后台静默安装 ${releaseTagLabel || '新版本'}，完成后将自动重启 Dynamicode…`}
                  </span>
                </div>
              ) : isDownloading ? (
                <div className="r" style={{ paddingTop: 12, paddingBottom: 12 }}>
                  <div className="col grow" style={{ gap: 8 }}>
                    <div className="row" style={{ gap: 8 }}>
                      <span className="spinner" />
                      <span className="lbl grow">
                        正在下载{' '}
                        {rel.updateKind === 'hot'
                          ? rel.availableHotAssetName || '增量热更新包'
                          : rel.availableAssetName || releaseTagLabel}{' '}
                        并校验 SHA-256…
                      </span>
                      <span className="num muted" style={{ fontWeight: 600 }}>
                        {progressPct}%
                      </span>
                    </div>
                    <Meter progress={rel.downloadProgress ?? 0.15} variant="accent" />
                    <div
                      className="row"
                      style={{
                        gap: 10,
                        flexWrap: 'wrap',
                        fontSize: 12.5,
                        alignItems: 'center',
                      }}
                    >
                      {formatSpeed(rel.downloadSpeedBps) && (
                        <span className="num" style={{ fontWeight: 600 }}>
                          {formatSpeed(rel.downloadSpeedBps)}
                        </span>
                      )}
                      {rel.downloadedBytes != null && rel.downloadTotalBytes != null && rel.downloadTotalBytes > 0 && (
                        <span className="muted num">
                          {formatBytes(rel.downloadedBytes)} / {formatBytes(rel.downloadTotalBytes)}
                        </span>
                      )}
                      {rel.activeDownloadSource && (
                        <span className="tag mono" style={{ fontSize: 11.5 }}>
                          {rel.activeDownloadSource}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              ) : isReady && rel.downloadedPath ? (
                <div className="r rel-new">
                  <div className="col grow" style={{ gap: 6 }}>
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <span className="lbl" style={{ flex: 'none', fontWeight: 600 }}>
                        {rel.updateKind === 'hot'
                          ? `${releaseTagLabel} 增量热更新已就绪`
                          : `${releaseTagLabel} 安装包已下载就绪`}
                      </span>
                      <span className="tag add">
                        {rel.availableSha256 || rel.availableHotSha256
                          ? 'SHA-256 校验通过'
                          : '下载完成'}
                      </span>
                    </div>
                    <span className="muted mono" style={{ fontSize: 12.5, wordBreak: 'break-all' }}>
                      {rel.downloadedPath}
                    </span>
                    {!inTauri && (rel.availableDownloadUrl || rel.availableUrl) && (
                      <a
                        className="text-btn"
                        style={{ fontSize: 13, alignSelf: 'flex-start' }}
                        href={
                          rel.availableDownloadUrl
                            ? resolveBrowserDownloadUrl(rel.availableDownloadUrl, currentMirror)
                            : rel.availableUrl
                        }
                        target="_blank"
                        rel="noreferrer"
                      >
                        {rel.availableDownloadUrl && mirrorActive
                          ? '通过加速镜像浏览器下载安装包'
                          : '直接从 GitHub Releases 下载安装包'}
                        <Icon name="external" size="xs" />
                      </a>
                    )}
                  </div>
                  <div className="col" style={{ gap: 8, alignItems: 'stretch' }}>
                    {inTauri ? (
                      rel.updateKind === 'hot' ? (
                        <button
                          type="button"
                          className="btn primary"
                          onClick={() => void handleApplyHotUpdate()}
                        >
                          立即重启生效
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn primary"
                          onClick={() => void handleLaunchInstaller(rel.downloadedPath as string)}
                        >
                          立即静默安装并重启
                        </button>
                      )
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
                      {rel.availableHotAssetName && (
                        <span className="tag add" style={{ fontSize: 12 }}>
                          增量热更新
                          {rel.availableHotAssetSize
                            ? ` · ${formatBytes(rel.availableHotAssetSize)}`
                            : ''}
                        </span>
                      )}
                      {rel.availableAssetName && (
                        <span className="tag mono" style={{ fontSize: 12 }}>
                          {rel.availableAssetName}
                          {rel.availableAssetSize ? ` · ${formatBytes(rel.availableAssetSize)}` : ''}
                        </span>
                      )}
                      <span
                        className={`tag ${
                          rel.availableSha256 || rel.availableHotSha256 ? 'add' : ''
                        }`}
                        style={{ fontSize: 12 }}
                      >
                        {rel.availableSha256 || rel.availableHotSha256
                          ? 'SHA-256 校验可用'
                          : '未附带 SHA256SUMS'}
                      </span>
                    </div>

                    <span className="muted" style={{ fontSize: 13 }}>
                      {!snapshot.settings.release.auto
                        ? '自动检查更新已关'
                        : snapshot.settings.release.idle && runningSessions > 0
                          ? `有 ${runningSessions} 个会话正在运行，结束后自动更新`
                          : rel.availableHotAssetName
                            ? '优先增量热更新（秒级无感重启），也可按需下载完整安装包'
                            : '点击一键下载、校验 SHA-256 并静默安装自动重启'}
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
                            onClick={() => void runUpdateNow(true, 'auto')}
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
                      onClick={() => void runUpdateNow(false, 'auto')}
                    >
                      一键更新并重启
                    </button>
                    {rel.availableHotAssetName && rel.availableDownloadUrl && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void runUpdateNow(false, 'full')}
                      >
                        下载完整安装包
                      </button>
                    )}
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
                        href={resolveBrowserDownloadUrl(rel.availableDownloadUrl, currentMirror)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <Icon name="download" size="sm" />
                        {mirrorActive ? '镜像下载' : '浏览器下载'}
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
              <div className="r" style={{ alignItems: 'center', gap: 12 }}>
                <div className="col grow" style={{ gap: 2, minWidth: 0 }}>
                  <span className="lbl">下载加速镜像</span>
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    安装前始终用官方 SHA-256 校验，镜像异常自动回退 GitHub 直连
                  </span>
                </div>
                <SelectButton
                  boxed
                  label={getMirrorLabel(currentMirror)}
                  onClick={(e) => openMirrorMenu(e.currentTarget)}
                />
              </div>
              {editingCustomMirror && (
                <div className="r" style={{ gap: 8, alignItems: 'center' }}>
                  <input
                    className="input mono grow"
                    autoFocus
                    disabled={savingMirror}
                    value={customMirrorDraft}
                    onChange={(e) => setCustomMirrorDraft(e.target.value)}
                    placeholder="https://my-gh.example.com/（支持 {url} 占位符）"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void handleSaveCustomMirror();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        setEditingCustomMirror(false);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn primary"
                    disabled={savingMirror}
                    onClick={() => void handleSaveCustomMirror()}
                  >
                    保存
                  </button>
                  <button
                    type="button"
                    className="btn ghost"
                    disabled={savingMirror}
                    onClick={() => setEditingCustomMirror(false)}
                  >
                    取消
                  </button>
                </div>
              )}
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
