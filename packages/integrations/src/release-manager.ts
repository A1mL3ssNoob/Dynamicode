import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { z } from 'zod';
import type { AppSettings, ReleaseEntry, ReleaseState } from '@dynamic/protocol';

export interface UpdateGateDecision {
  allowed: boolean;
  shouldPauseActiveSessions: boolean;
  waitingSessions: number;
  reason: string;
}

export interface ReleaseCheckResult {
  online: boolean;
  updateAvailable: boolean;
  currentVersion: string;
  availableVersion: string | null;
  latestEntry?: ReleaseEntry;
  error?: string;
}

export interface ApplyUpdateResult {
  ok: boolean;
  previousVersion: string;
  currentVersion: string;
  state: ReleaseState;
  error?: string;
}

export interface RollbackResult {
  ok: boolean;
  previousVersion: string;
  currentVersion: string;
  autoUpdatePaused: boolean;
  state: ReleaseState;
  settings: AppSettings;
  error?: string;
}

export interface ChecksumVerificationResult {
  valid: boolean;
  expected: string;
  actual: string;
}

export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<{
  ok: boolean;
  status: number;
  statusText: string;
  json(): Promise<unknown>;
}>;

export interface ReleaseManagerOptions {
  initialState: ReleaseState;
  repo?: string;
  maxKeptVersions?: number;
  fetchImpl?: FetchLike;
  requestTimeoutMs?: number;
}

const GitHubReleaseAssetSchema = z
  .object({
    name: z.string(),
    browser_download_url: z.string().optional(),
    digest: z.string().nullable().optional(),
  })
  .passthrough();

const GitHubReleaseSchema = z
  .object({
    tag_name: z.string().min(1),
    name: z.string().nullable().optional(),
    draft: z.boolean().default(false),
    prerelease: z.boolean().default(false),
    published_at: z.string().nullable().optional(),
    body: z.string().nullable().optional(),
    assets: z.array(GitHubReleaseAssetSchema).optional(),
  })
  .passthrough();

const DEFAULT_MAX_KEPT = 3;
const DEFAULT_FETCH_TIMEOUT_MS = 10_000;

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function parseSemver(version: string): ParsedSemver {
  const cleaned = version.trim().replace(/^v/i, '');
  const [core, pre] = cleaned.split('-', 2);
  const parts = core.split('.').map((p) => Number.parseInt(p, 10));
  return {
    major: Number.isFinite(parts[0]) ? parts[0] : 0,
    minor: Number.isFinite(parts[1]) ? parts[1] : 0,
    patch: Number.isFinite(parts[2]) ? parts[2] : 0,
    prerelease: pre ? pre.split('.') : [],
  };
}

/**
 * Compare two semantic version strings (supports leading `v` and prerelease tags).
 * Returns >0 if a > b, <0 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);

  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  // Release without prerelease has higher precedence than prerelease.
  if (pa.prerelease.length === 0 && pb.prerelease.length > 0) return 1;
  if (pa.prerelease.length > 0 && pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const ia = pa.prerelease[i];
    const ib = pb.prerelease[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    const na = Number(ia);
    const nb = Number(ib);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) {
      if (na !== nb) return na - nb;
    } else if (ia !== ib) {
      return ia.localeCompare(ib);
    }
  }
  return 0;
}

/**
 * Compute lowercase hex SHA-256 digest of a buffer or UTF-8 string.
 */
export function computeSha256(input: string | Uint8Array | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

/**
 * Compute lowercase hex SHA-256 digest of a file on disk using streaming I/O.
 */
export function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function normalizeSha256Hex(expectedHex: string): string {
  return expectedHex.trim().replace(/^sha256:/i, '').toLowerCase();
}

/**
 * Timing-safe SHA-256 checksum verification for in-memory data.
 */
export function verifySha256(
  input: string | Uint8Array | Buffer,
  expectedHex: string,
): ChecksumVerificationResult {
  const actual = computeSha256(input);
  const expected = normalizeSha256Hex(expectedHex);
  const actualBuf = Buffer.from(actual, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  const valid =
    actualBuf.length === expectedBuf.length && timingSafeEqual(actualBuf, expectedBuf);
  return { valid, expected, actual };
}

/**
 * Timing-safe SHA-256 checksum verification for a file on disk.
 */
export async function verifyFileSha256(
  filePath: string,
  expectedHex: string,
): Promise<ChecksumVerificationResult> {
  const actual = await computeFileSha256(filePath);
  const expected = normalizeSha256Hex(expectedHex);
  const actualBuf = Buffer.from(actual, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  const valid =
    actualBuf.length === expectedBuf.length && timingSafeEqual(actualBuf, expectedBuf);
  return { valid, expected, actual };
}

/**
 * Evaluate whether the stable build may apply an update right now (docs/04 §4.2).
 *
 * - Waits until 0 running sessions when `settings.release.idle` is true unless `options.force` is true.
 * - Respects `settings.release.auto` unless `options.force` is true.
 */
export function canUpdateNow(
  activeSessionsCount: number,
  settings: AppSettings,
  options: { force?: boolean } = {},
): UpdateGateDecision {
  const waitingSessions = Math.max(0, Math.floor(activeSessionsCount));

  if (options.force) {
    return {
      allowed: true,
      shouldPauseActiveSessions: waitingSessions > 0,
      waitingSessions,
      reason:
        waitingSessions > 0
          ? `强制立即更新：将先暂停 ${waitingSessions} 个运行中的会话，更新后继续`
          : '强制立即更新',
    };
  }

  if (!settings.release.auto) {
    return {
      allowed: false,
      shouldPauseActiveSessions: false,
      waitingSessions,
      reason: '自动更新已关闭',
    };
  }

  if (settings.release.idle && waitingSessions > 0) {
    return {
      allowed: false,
      shouldPauseActiveSessions: false,
      waitingSessions,
      reason: `${waitingSessions} 个会话在跑，它们结束后自动更新`,
    };
  }

  return {
    allowed: true,
    shouldPauseActiveSessions: waitingSessions > 0,
    waitingSessions,
    reason:
      waitingSessions > 0
        ? `允许更新（未开启空闲等待，将暂停 ${waitingSessions} 个会话）`
        : '当前无运行中的会话，可以立即自动更新',
  };
}

function parseReleaseNotes(body: string | null | undefined): string[] {
  if (!body) return [];
  return body
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^\s*[-*•]\s*/, '').trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
}

function parseReleasePrs(body: string | null | undefined): number[] {
  if (!body) return [];
  const prs = new Set<number>();
  const regex = /#(\d+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(body)) !== null) {
    const n = Number.parseInt(match[1], 10);
    if (Number.isInteger(n) && n > 0) prs.add(n);
  }
  return Array.from(prs);
}

/**
 * Self-Update & Rollback Manager (docs/04-dogfooding-and-release.md).
 */
export class ReleaseManager {
  private state: ReleaseState;
  private readonly repo?: string;
  private readonly maxKeptVersions: number;
  private readonly fetchImpl?: FetchLike;
  private readonly requestTimeoutMs: number;

  constructor(options: ReleaseManagerOptions) {
    this.state = structuredClone(options.initialState);
    this.repo = options.repo;
    this.maxKeptVersions = Math.max(1, options.maxKeptVersions ?? DEFAULT_MAX_KEPT);
    this.fetchImpl = options.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  }

  getState(): ReleaseState {
    return structuredClone(this.state);
  }

  canUpdateNow(
    activeSessionsCount: number,
    settings: AppSettings,
    options: { force?: boolean } = {},
  ): UpdateGateDecision {
    return canUpdateNow(activeSessionsCount, settings, options);
  }

  /**
   * Check GitHub Releases for a newer version matching `settings.release.channel`,
   * degrading gracefully offline without throwing.
   */
  async checkForUpdates(
    settings: AppSettings,
    options?: { repo?: string; token?: string },
  ): Promise<ReleaseCheckResult> {
    const repo = options?.repo ?? this.repo;
    if (!repo || !this.fetchImpl) {
      return {
        online: false,
        updateAvailable: this.state.availableVersion !== null,
        currentVersion: this.state.currentVersion,
        availableVersion: this.state.availableVersion,
        error: !repo ? '未配置 GitHub 仓库，使用本地发版元数据' : '当前运行环境不支持 fetch',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);

    try {
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'dynamic-ade-release-manager',
      };
      if (options?.token) {
        headers.Authorization = `Bearer ${options.token}`;
      }

      const response = await this.fetchImpl(
        `https://api.github.com/repos/${repo}/releases?per_page=10`,
        {
          headers,
          signal: controller.signal,
        },
      );

      if (!response.ok) {
        return {
          online: false,
          updateAvailable: this.state.availableVersion !== null,
          currentVersion: this.state.currentVersion,
          availableVersion: this.state.availableVersion,
          error: `GitHub Releases 请求失败: HTTP ${response.status} ${response.statusText}`,
        };
      }

      const raw = await response.json();
      const parsed = z.array(GitHubReleaseSchema).parse(raw);

      const eligible = parsed.filter((rel) => {
        if (rel.draft) return false;
        if (settings.release.channel === 'stable' && rel.prerelease) return false;
        return true;
      });

      if (eligible.length === 0) {
        this.state.availableVersion = null;
        return {
          online: true,
          updateAvailable: false,
          currentVersion: this.state.currentVersion,
          availableVersion: null,
        };
      }

      eligible.sort((a, b) => compareSemver(b.tag_name, a.tag_name));
      const latest = eligible[0];
      const latestVer = latest.tag_name.replace(/^v/i, '');
      const latestEntry: ReleaseEntry = {
        ver: latestVer,
        date: latest.published_at ? latest.published_at.slice(0, 10) : '刚刚',
        prs: parseReleasePrs(latest.body),
        notes: parseReleaseNotes(latest.body),
      };

      if (!this.state.releases.some((r) => r.ver === latestVer)) {
        this.state.releases = [latestEntry, ...this.state.releases];
      }

      const isNewer = compareSemver(latestVer, this.state.currentVersion) > 0;
      this.state.availableVersion = isNewer ? latestVer : null;

      return {
        online: true,
        updateAvailable: isNewer,
        currentVersion: this.state.currentVersion,
        availableVersion: this.state.availableVersion,
        latestEntry,
      };
    } catch (err) {
      return {
        online: false,
        updateAvailable: this.state.availableVersion !== null,
        currentVersion: this.state.currentVersion,
        availableVersion: this.state.availableVersion,
        error: `离线或网络异常，已降级为本地版本状态: ${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Apply a pending or target version update, keeping the previous version in `keptVersions`.
   */
  applyUpdate(targetVersion?: string): ApplyUpdateResult {
    const nextVersion = targetVersion ?? this.state.availableVersion;
    const previousVersion = this.state.currentVersion;

    if (!nextVersion) {
      return {
        ok: false,
        previousVersion,
        currentVersion: previousVersion,
        state: this.getState(),
        error: '没有可安装的新版本',
      };
    }

    const updatedKept = [
      previousVersion,
      ...this.state.keptVersions.filter((v) => v !== previousVersion && v !== nextVersion),
    ]
      .sort((a, b) => compareSemver(b, a))
      .slice(0, this.maxKeptVersions);

    this.state.keptVersions = updatedKept;
    this.state.currentVersion = nextVersion;
    this.state.phase = null;

    if (
      this.state.availableVersion &&
      compareSemver(nextVersion, this.state.availableVersion) >= 0
    ) {
      this.state.availableVersion = null;
    }

    return {
      ok: true,
      previousVersion,
      currentVersion: nextVersion,
      state: this.getState(),
    };
  }

  /**
   * Roll back to a kept previous version (docs/04 §5.3 & Prototype release.js).
   *
   * On manual rollback (`!options.automatic`), automatically pauses `settings.release.auto`
   * until the user re-enables it.
   */
  rollback(
    targetVersion: string,
    settings: AppSettings,
    options: { automatic?: boolean } = {},
  ): RollbackResult {
    const previousVersion = this.state.currentVersion;
    const nextSettings: AppSettings = structuredClone(settings);

    if (targetVersion === previousVersion) {
      return {
        ok: false,
        previousVersion,
        currentVersion: previousVersion,
        autoUpdatePaused: false,
        state: this.getState(),
        settings: nextSettings,
        error: `当前已经在版本 v${targetVersion}`,
      };
    }

    if (!this.state.keptVersions.includes(targetVersion)) {
      return {
        ok: false,
        previousVersion,
        currentVersion: previousVersion,
        autoUpdatePaused: false,
        state: this.getState(),
        settings: nextSettings,
        error: `版本 v${targetVersion} 不在本地保留列表 (${this.state.keptVersions.join(', ')}) 中`,
      };
    }

    const updatedKept = [
      previousVersion,
      ...this.state.keptVersions.filter((v) => v !== targetVersion && v !== previousVersion),
    ]
      .sort((a, b) => compareSemver(b, a))
      .slice(0, this.maxKeptVersions);

    this.state.keptVersions = updatedKept;
    this.state.currentVersion = targetVersion;
    this.state.phase = null;

    // Determine newest known version so user can see an update is available again later.
    const latestKnown = this.state.releases
      .map((r) => r.ver)
      .sort((a, b) => compareSemver(b, a))[0];
    this.state.availableVersion =
      latestKnown && compareSemver(latestKnown, targetVersion) > 0 ? latestKnown : null;

    const autoUpdatePaused = !options.automatic;
    if (autoUpdatePaused) {
      nextSettings.release.auto = false;
    }

    return {
      ok: true,
      previousVersion,
      currentVersion: targetVersion,
      autoUpdatePaused,
      state: this.getState(),
      settings: nextSettings,
    };
  }
}
