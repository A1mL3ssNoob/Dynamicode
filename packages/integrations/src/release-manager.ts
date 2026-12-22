import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream, unlinkSync } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from 'zod';
import type { AppSettings, ReleaseEntry, ReleaseState } from '@dynamic/protocol';

export const DEFAULT_RELEASE_REPO = 'A1mL3ssNoob/Dynamicode';

export const DEFAULT_GITHUB_DOWNLOAD_MIRRORS = [
  'https://hk.gh-proxy.com/',
  'https://cdn.gh-proxy.org/',
  'https://edgeone.gh-proxy.org/',
  'https://gh-proxy.com/',
  'https://gh-proxy.org/',
] as const;

const DEFAULT_CONCURRENCY = 6;
const DEFAULT_CHUNK_SIZE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MIN_CHUNKED_BYTES = 4 * 1024 * 1024;
const DEFAULT_PROBE_TIMEOUT_MS = 3_500;
const PROBE_RANGE_BYTES = 65_536;
const CHUNK_TIMEOUT_MS = 25_000;
const MAX_CHUNK_RETRIES = 2;

/**
 * Extract a concise human-readable host label from a download URL
 * (e.g. `hk.gh-proxy.com` or `github.com`).
 */
export function extractSourceLabel(url: string): string {
  try {
    const parsed = new URL(url.trim());
    return parsed.hostname || url;
  } catch {
    return url;
  }
}

function parseContentRangeTotal(headerValue: string | null | undefined): number | null {
  if (!headerValue) return null;
  const match = /bytes\s+\d+-\d+\/(\d+)/i.exec(headerValue);
  if (!match) return null;
  const total = Number.parseInt(match[1], 10);
  return Number.isFinite(total) && total > 0 ? total : null;
}

export interface RankedDownloadCandidate {
  url: string;
  isOfficialDirect: boolean;
  sourceLabel: string;
  supportsRange: boolean;
  totalBytes: number | null;
  speedBytesPerSec: number;
  probed: boolean;
}

export interface RankCandidatesOptions {
  enableMirrorRacing?: boolean;
  probeTimeoutMs?: number;
}

async function readResponseBytesBounded(
  response: FetchLikeResponse,
  maxBytes: number,
): Promise<number> {
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    let total = 0;
    try {
      while (total < maxBytes) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) total += value.byteLength;
      }
      await reader.cancel().catch(() => undefined);
    } finally {
      reader.releaseLock();
    }
    return total;
  }
  if (typeof response.arrayBuffer === 'function') {
    const ab = await response.arrayBuffer();
    return Math.min(ab.byteLength, maxBytes);
  }
  return 0;
}

/**
 * Probe mirror candidates in parallel using lightweight `Range: bytes=0-65535` requests
 * (no `Authorization` header), rank responding mirrors fastest-first, and always keep
 * the official GitHub direct URL as the guaranteed final fallback.
 */
export async function rankDownloadCandidates(
  candidates: readonly string[],
  originalUrl: string,
  fetchImpl: FetchLike,
  options: RankCandidatesOptions = {},
): Promise<RankedDownloadCandidate[]> {
  const deduped: string[] = [];
  for (const url of candidates) {
    if (url && !deduped.includes(url)) deduped.push(url);
  }

  const mirrorUrls = deduped.filter((u) => u !== originalUrl);
  const hasDirect = deduped.includes(originalUrl);
  const enableRacing = options.enableMirrorRacing !== false;
  const probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;

  if (!enableRacing || mirrorUrls.length < 2) {
    return deduped.map((url) => ({
      url,
      isOfficialDirect: url === originalUrl,
      sourceLabel: extractSourceLabel(url),
      supportsRange: false,
      totalBytes: null,
      speedBytesPerSec: 0,
      probed: false,
    }));
  }

  const probeResults = await Promise.all(
    mirrorUrls.map(async (url): Promise<RankedDownloadCandidate | null> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), probeTimeoutMs);
      const startedAt = Date.now();
      try {
        // SECURITY: never attach Authorization headers to mirror probes.
        const res = await fetchImpl(url, {
          headers: {
            Accept: 'application/octet-stream, */*',
            'User-Agent': 'Dynamicode-Updater',
            Range: `bytes=0-${PROBE_RANGE_BYTES - 1}`,
          },
          signal: controller.signal,
        });
        if (!res.ok || (res.status !== 200 && res.status !== 206)) {
          return null;
        }
        const readBytes = await readResponseBytesBounded(res, PROBE_RANGE_BYTES);
        const elapsedSec = Math.max(0.001, (Date.now() - startedAt) / 1000);
        const rangeTotal =
          res.status === 206
            ? parseContentRangeTotal(res.headers?.get('content-range'))
            : null;
        const lenHeader = res.headers?.get('content-length');
        const parsedLen = lenHeader ? Number.parseInt(lenHeader, 10) : Number.NaN;
        const totalBytes =
          rangeTotal ?? (Number.isFinite(parsedLen) && parsedLen > 0 ? parsedLen : null);
        const supportsRange = res.status === 206 && rangeTotal !== null;

        return {
          url,
          isOfficialDirect: false,
          sourceLabel: extractSourceLabel(url),
          supportsRange,
          totalBytes,
          speedBytesPerSec: readBytes > 0 ? readBytes / elapsedSec : 0,
          probed: true,
        };
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    }),
  );

  const rankedMirrors = probeResults
    .filter((r): r is RankedDownloadCandidate => r !== null)
    .sort((a, b) => b.speedBytesPerSec - a.speedBytesPerSec);

  const out: RankedDownloadCandidate[] = [...rankedMirrors];
  if (hasDirect) {
    out.push({
      url: originalUrl,
      isOfficialDirect: true,
      sourceLabel: extractSourceLabel(originalUrl),
      supportsRange: false,
      totalBytes: null,
      speedBytesPerSec: 0,
      probed: false,
    });
  }
  return out;
}

const MIRRORABLE_GITHUB_HOSTS = new Set(['github.com', 'objects.githubusercontent.com']);

/**
 * Build an ordered list of download candidate URLs with mirror acceleration and
 * automatic fallback to the official GitHub URL.
 *
 * - Only applies mirrors to `https://github.com/` or `https://objects.githubusercontent.com/`.
 * - `'direct'` / `'none'` / `'off'`: returns `[originalUrl]`.
 * - `undefined` / `''` / `'auto'`: tries `DEFAULT_GITHUB_DOWNLOAD_MIRRORS` then `originalUrl`.
 * - Custom HTTPS mirror: supports `{url}` placeholder or prepends with trailing `/`,
 *   always falling back to `originalUrl`. Rejects non-HTTPS or invalid URLs.
 */
export function buildMirrorDownloadUrls(
  originalUrl: string,
  mirrorSetting?: string,
): string[] {
  const trimmedOrig = originalUrl.trim();
  if (!trimmedOrig) return [originalUrl];

  let parsedOrig: URL;
  try {
    parsedOrig = new URL(trimmedOrig);
  } catch {
    return [trimmedOrig];
  }

  if (
    parsedOrig.protocol !== 'https:' ||
    !MIRRORABLE_GITHUB_HOSTS.has(parsedOrig.hostname.toLowerCase())
  ) {
    return [trimmedOrig];
  }

  const rawSetting = mirrorSetting?.trim() ?? '';
  const lowerSetting = rawSetting.toLowerCase();

  if (lowerSetting === 'direct' || lowerSetting === 'none' || lowerSetting === 'off') {
    return [trimmedOrig];
  }

  if (!rawSetting || lowerSetting === 'auto') {
    const out: string[] = [];
    for (const prefix of DEFAULT_GITHUB_DOWNLOAD_MIRRORS) {
      const candidate = `${prefix}${trimmedOrig}`;
      if (!out.includes(candidate)) out.push(candidate);
    }
    if (!out.includes(trimmedOrig)) out.push(trimmedOrig);
    return out;
  }

  // Custom mirror URL — strictly require HTTPS.
  let wrappedCustom: string;
  if (rawSetting.includes('{url}')) {
    wrappedCustom = rawSetting.replace('{url}', trimmedOrig);
  } else {
    try {
      const parsedMirror = new URL(rawSetting);
      if (parsedMirror.protocol !== 'https:') {
        return [trimmedOrig];
      }
    } catch {
      return [trimmedOrig];
    }
    const normalized = rawSetting.endsWith('/') ? rawSetting : `${rawSetting}/`;
    wrappedCustom = `${normalized}${trimmedOrig}`;
  }

  try {
    const parsedWrapped = new URL(wrappedCustom);
    if (parsedWrapped.protocol !== 'https:') {
      return [trimmedOrig];
    }
  } catch {
    return [trimmedOrig];
  }

  return wrappedCustom === trimmedOrig ? [trimmedOrig] : [wrappedCustom, trimmedOrig];
}

export interface UpdateGateDecision {
  allowed: boolean;
  shouldPauseActiveSessions: boolean;
  waitingSessions: number;
  reason: string;
}

export interface ReleaseAssetInfo {
  name: string;
  size: number;
  downloadUrl: string;
  digest?: string | null;
  version?: string;
}

export interface ReleaseCheckResult {
  online: boolean;
  repo: string;
  updateAvailable: boolean;
  hasUpdate: boolean;
  currentVersion: string;
  availableVersion: string | null;
  latestVersion: string | null;
  availableTag?: string;
  availableUrl?: string;
  availableAssetName?: string;
  availableAssetSize?: number;
  availableDownloadUrl?: string;
  availableSha256?: string;
  availableHotAssetName?: string;
  availableHotAssetSize?: number;
  availableHotDownloadUrl?: string;
  availableHotSha256?: string;
  notes: string[];
  releases: ReleaseEntry[];
  latestEntry?: ReleaseEntry;
  lastCheckedAt: string;
  error?: string;
}

export interface DownloadProgressMeta {
  speedBytesPerSec: number;
  sourceLabel: string;
}

export interface DownloadUpdateOptions {
  downloadUrl?: string;
  updatesDir: string;
  tag?: string;
  assetName?: string;
  expectedSha256?: string;
  expectedSize?: number;
  downloadMirror?: string;
  concurrency?: number;
  chunkSizeBytes?: number;
  enableMirrorRacing?: boolean;
  probeTimeoutMs?: number;
  token?: string;
  timeoutMs?: number;
  onProgress?: (
    progress: number,
    receivedBytes: number,
    totalBytes: number | null,
    meta?: DownloadProgressMeta,
  ) => void;
}

export interface DownloadUpdateResult {
  downloadedPath: string;
  sha256: string;
  bytes: number;
  verified: boolean;
  usedUrl?: string;
  usedMirror?: boolean;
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

export interface FetchLikeHeaders {
  get(name: string): string | null;
}

export interface FetchLikeResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers?: FetchLikeHeaders;
  body?: ReadableStream<Uint8Array> | null;
  json(): Promise<unknown>;
  text?(): Promise<string>;
  arrayBuffer?(): Promise<ArrayBuffer>;
}

export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<FetchLikeResponse>;

export interface ReleaseManagerOptions {
  initialState: ReleaseState;
  repo?: string;
  runningVersion?: string;
  currentBuildTag?: string;
  maxKeptVersions?: number;
  fetchImpl?: FetchLike;
  requestTimeoutMs?: number;
  downloadTimeoutMs?: number;
  platform?: NodeJS.Platform;
  arch?: string;
}

export interface CheckForUpdatesOptions {
  repo?: string;
  token?: string;
  currentBuildTag?: string;
  platform?: NodeJS.Platform;
  arch?: string;
}

const GitHubReleaseAssetSchema = z
  .object({
    name: z.string(),
    size: z.number().int().nonnegative().optional(),
    browser_download_url: z.string().optional(),
    digest: z.string().nullable().optional(),
  })
  .passthrough();

const GitHubReleaseSchema = z
  .object({
    tag_name: z.string().min(1),
    name: z.string().nullable().optional(),
    html_url: z.string().optional(),
    draft: z.boolean().default(false),
    prerelease: z.boolean().default(false),
    published_at: z.string().nullable().optional(),
    body: z.string().nullable().optional(),
    assets: z.array(GitHubReleaseAssetSchema).optional(),
  })
  .passthrough();

type GitHubReleaseRaw = z.infer<typeof GitHubReleaseSchema>;
type GitHubReleaseAssetRaw = z.infer<typeof GitHubReleaseAssetSchema>;

const DEFAULT_MAX_KEPT = 3;
const DEFAULT_FETCH_TIMEOUT_MS = 10_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 300_000;

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function isSemverLike(version: string): boolean {
  return /^v?\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version.trim());
}

function parseSemver(version: string): ParsedSemver {
  const cleaned = version.trim().replace(/^v/i, '').split('+', 1)[0];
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

const NON_PRERELEASE_ASSET_TOKENS = new Set([
  'setup',
  'x64',
  'x86',
  'x86_64',
  'amd64',
  'arm64',
  'aarch64',
  'universal',
  'win',
  'win32',
  'windows',
  'mac',
  'macos',
  'darwin',
  'linux',
  'en',
  'us',
  'installer',
  'portable',
  'appimage',
  'msi',
  'dmg',
  'deb',
  'exe',
]);

/**
 * Extract a semantic version from an installer asset filename such as
 * `Dynamicode_0.1.1_x64-setup.exe` or `Dynamicode_0.1.1-beta.2_aarch64.dmg`.
 */
export function extractSemverFromAssetName(filename: string): string | null {
  const base = basename(filename.trim()).replace(
    /\.(exe|msi|dmg|appimage|deb|rpm|tar\.gz|zip)$/i,
    '',
  );
  const match = /(?:^|[_\-\s])v?(\d+\.\d+\.\d+)(.*)$/i.exec(base);
  if (!match) return null;

  const core = match[1];
  const tail = match[2] ?? '';
  if (!tail.startsWith('-')) {
    return core;
  }

  // Keep prerelease segments before any architecture/platform/installer suffix.
  const preTokens: string[] = [];
  const rawSegments = tail.slice(1).split('_')[0].split('-');
  for (const seg of rawSegments) {
    if (!seg) break;
    const lower = seg.toLowerCase();
    if (NON_PRERELEASE_ASSET_TOKENS.has(lower)) break;
    if (!/^[0-9A-Za-z.]+$/.test(seg)) break;
    preTokens.push(seg);
  }

  return preTokens.length > 0 ? `${core}-${preTokens.join('-')}` : core;
}

function compareSemverCore(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  return pa.patch - pb.patch;
}

/**
 * Determine whether a candidate GitHub Release tag (and optional matched installer asset version)
 * is newer than the currently installed version and optional build tag
 * (e.g. `v0.1.0-ci.12` > `v0.1.0-ci.11`, or prerelease `pr-3` carrying `0.1.1` > `0.1.0`).
 *
 * Guarantees an equal or older semver NEVER returns `true`.
 */
export function isReleaseNewer(
  candidateTag: string,
  currentVersion: string,
  currentBuildTag?: string,
  candidateAssetVersion?: string,
): boolean {
  if (
    candidateAssetVersion &&
    isSemverLike(candidateAssetVersion) &&
    compareSemver(candidateAssetVersion, currentVersion) > 0
  ) {
    return true;
  }

  const trimmedTag = candidateTag.trim();
  const normalizedCandidate = trimmedTag.replace(/^v/i, '');
  const trimmedBuild = currentBuildTag?.trim();

  if (trimmedBuild) {
    if (
      trimmedTag === trimmedBuild ||
      normalizedCandidate === trimmedBuild.replace(/^v/i, '')
    ) {
      return false;
    }
    if (isSemverLike(trimmedTag) && isSemverLike(trimmedBuild)) {
      if (compareSemverCore(normalizedCandidate, currentVersion) < 0) {
        return false;
      }
      return compareSemver(trimmedTag, trimmedBuild) > 0;
    }
    if (isSemverLike(trimmedTag)) {
      return compareSemver(normalizedCandidate, currentVersion) > 0;
    }
    if (candidateAssetVersion && isSemverLike(candidateAssetVersion)) {
      return compareSemver(candidateAssetVersion, currentVersion) > 0;
    }
    return false;
  }

  if (isSemverLike(trimmedTag)) {
    return compareSemver(normalizedCandidate, currentVersion) > 0;
  }
  return false;
}

/**
 * Build tag of the code that is actually running. The tag belongs to the installed shell, so it
 * says nothing once a hot bundle runs on top of it; '' means "no tag, compare versions only".
 */
export function resolveRunningBuildTag(
  env: Record<string, string | undefined>,
  shellBuildTag?: string,
): string {
  if (env.DYNAMIC_RUNNING_VERSION?.trim()) return '';
  return shellBuildTag?.trim() || env.DYNAMIC_BUILD_TAG?.trim() || '';
}

/**
 * Sanitize a release tag or filename segment for safe local filesystem storage.
 */
export function sanitizeTag(tag: string): string {
  const cleaned = tag
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'latest';
}

function sanitizeAssetFilename(name: string): string {
  const base = basename(name.trim());
  const cleaned = base.replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').replace(/\.{2,}/g, '.');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'update-installer.bin';
  }
  return cleaned;
}

/**
 * Parse a `SHA256SUMS.txt` file into a map of filename -> lowercase 64-char hex digest.
 * Supports `<hash>  <path>`, `<hash> *<path>`, and stores both full path and basename keys.
 */
export function parseSha256Sums(content: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rawLine of content.replace(/\r\n/g, '\n').split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line);
    if (!match) continue;
    const digest = match[1].toLowerCase();
    const rawName = match[2].trim().replace(/^\.\//, '');
    if (!rawName) continue;
    map.set(rawName, digest);
    map.set(rawName.toLowerCase(), digest);
    const base = basename(rawName);
    map.set(base, digest);
    map.set(base.toLowerCase(), digest);
  }
  return map;
}

function matchesArchTokens(filenameLower: string, arch: string): number {
  const normArch = arch.toLowerCase();
  const isArm64 = normArch === 'arm64' || normArch === 'aarch64';
  const isX64 = normArch === 'x64' || normArch === 'x86_64' || normArch === 'amd64';

  const hasArm64 = filenameLower.includes('arm64') || filenameLower.includes('aarch64');
  const hasX64 =
    filenameLower.includes('x64') ||
    filenameLower.includes('x86_64') ||
    filenameLower.includes('amd64');
  const hasUniversal = filenameLower.includes('universal');

  if (isArm64) {
    if (hasArm64) return 3;
    if (hasUniversal) return 2;
    if (!hasX64) return 1;
    return 0;
  }
  if (isX64) {
    if (hasX64) return 3;
    if (hasUniversal) return 2;
    if (!hasArm64) return 1;
    return 0;
  }
  return 1;
}

/**
 * Select the best matching installer asset for the given platform and CPU architecture.
 *
 * - `win32`: prefer `*-setup.exe`, fallback `*.msi`
 * - `darwin`: prefer `*.dmg` (matching `arm64`/`aarch64` vs `x64`/`x86_64`)
 * - `linux`: prefer `*.AppImage`, fallback `*.deb`
 */
export function selectPlatformReleaseAsset(
  assets: readonly GitHubReleaseAssetRaw[],
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): ReleaseAssetInfo | undefined {
  const downloadable = assets.filter(
    (a): a is GitHubReleaseAssetRaw & { browser_download_url: string } =>
      typeof a.browser_download_url === 'string' && a.browser_download_url.length > 0,
  );

  const pickBest = (
    candidates: Array<GitHubReleaseAssetRaw & { browser_download_url: string }>,
  ): ReleaseAssetInfo | undefined => {
    if (candidates.length === 0) return undefined;
    const scored = candidates
      .map((asset) => ({
        asset,
        score: matchesArchTokens(asset.name.toLowerCase(), arch),
        version: extractSemverFromAssetName(asset.name),
      }))
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (a.version && b.version) {
          const verCmp = compareSemver(b.version, a.version);
          if (verCmp !== 0) return verCmp;
        } else if (b.version && !a.version) {
          return 1;
        } else if (a.version && !b.version) {
          return -1;
        }
        return b.asset.name.localeCompare(a.asset.name);
      });
    const chosen = scored[0];
    return {
      name: chosen.asset.name,
      size: chosen.asset.size ?? 0,
      downloadUrl: chosen.asset.browser_download_url,
      digest: chosen.asset.digest,
      ...(chosen.version ? { version: chosen.version } : {}),
    };
  };

  if (platform === 'win32') {
    const setupExes = downloadable.filter((a) => a.name.toLowerCase().endsWith('-setup.exe'));
    if (setupExes.length > 0) return pickBest(setupExes);
    const msis = downloadable.filter((a) => a.name.toLowerCase().endsWith('.msi'));
    return pickBest(msis);
  }

  if (platform === 'darwin') {
    const dmgs = downloadable.filter((a) => a.name.toLowerCase().endsWith('.dmg'));
    return pickBest(dmgs);
  }

  if (platform === 'linux') {
    const appImages = downloadable.filter((a) => a.name.toLowerCase().endsWith('.appimage'));
    if (appImages.length > 0) return pickBest(appImages);
    const debs = downloadable.filter((a) => a.name.toLowerCase().endsWith('.deb'));
    return pickBest(debs);
  }

  return undefined;
}

/**
 * Select the best matching incremental hot-update bundle asset
 * (`dynamicode-v*-hot.tar.gz` or `*-hot.tar.gz`), picking the highest semver.
 */
export function selectHotUpdateAsset(
  assets: readonly GitHubReleaseAssetRaw[],
): ReleaseAssetInfo | undefined {
  const candidates = assets.filter(
    (a): a is GitHubReleaseAssetRaw & { browser_download_url: string } => {
      if (typeof a.browser_download_url !== 'string' || a.browser_download_url.length === 0) {
        return false;
      }
      const lower = a.name.toLowerCase();
      return /^dynamicode-v.+-hot\.tar\.gz$/.test(lower) || lower.endsWith('-hot.tar.gz');
    },
  );

  if (candidates.length === 0) return undefined;

  const scored = candidates
    .map((asset) => {
      const lower = asset.name.toLowerCase();
      const canonicalBonus = /^dynamicode-v.+-hot\.tar\.gz$/.test(lower) ? 1 : 0;
      const version = extractSemverFromAssetName(asset.name);
      return { asset, canonicalBonus, version };
    })
    .sort((a, b) => {
      if (a.version && b.version) {
        const cmp = compareSemver(b.version, a.version);
        if (cmp !== 0) return cmp;
      } else if (b.version && !a.version) {
        return 1;
      } else if (a.version && !b.version) {
        return -1;
      }
      if (b.canonicalBonus !== a.canonicalBonus) {
        return b.canonicalBonus - a.canonicalBonus;
      }
      return b.asset.name.localeCompare(a.asset.name);
    });

  const chosen = scored[0];
  return {
    name: chosen.asset.name,
    size: chosen.asset.size ?? 0,
    downloadUrl: chosen.asset.browser_download_url,
    digest: chosen.asset.digest,
    ...(chosen.version ? { version: chosen.version } : {}),
  };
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
 * Timing-safe comparison of an already computed SHA-256 hex digest against an expected digest.
 */
export function verifySha256Digest(
  actualHex: string,
  expectedHex: string,
): ChecksumVerificationResult {
  const actual = normalizeSha256Hex(actualHex);
  const expected = normalizeSha256Hex(expectedHex);
  const actualBuf = Buffer.from(actual, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  const valid =
    actualBuf.length === expectedBuf.length && timingSafeEqual(actualBuf, expectedBuf);
  return { valid, expected, actual };
}

/**
 * Timing-safe SHA-256 checksum verification for in-memory data.
 */
export function verifySha256(
  input: string | Uint8Array | Buffer,
  expectedHex: string,
): ChecksumVerificationResult {
  return verifySha256Digest(computeSha256(input), expectedHex);
}

/**
 * Timing-safe SHA-256 checksum verification for a file on disk.
 */
export async function verifyFileSha256(
  filePath: string,
  expectedHex: string,
): Promise<ChecksumVerificationResult> {
  const actual = await computeFileSha256(filePath);
  return verifySha256Digest(actual, expectedHex);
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

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

/** Plain-text change list: the list items, or every prose line when there is no list. */
export function parseReleaseNotes(body: string | null | undefined): string[] {
  if (!body) return [];
  const lines = body
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^(#|>|```|-{3,}$)/.test(line));
  const bullet = /^(?:[-*•+]|\d+\.)\s+/;
  const items = lines.filter((line) => bullet.test(line));
  return (items.length > 0 ? items : lines)
    .map((line) => stripInlineMarkdown(line.replace(bullet, '')))
    .filter(Boolean);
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

function resolveReleaseEffectiveVersion(
  rel: GitHubReleaseRaw,
  matchedAsset?: ReleaseAssetInfo,
): string {
  const tagVer = isSemverLike(rel.tag_name) ? rel.tag_name.replace(/^v/i, '') : null;
  const assetVer = matchedAsset?.version ?? null;
  if (tagVer && assetVer) {
    return compareSemver(assetVer, tagVer) > 0 ? assetVer : tagVer;
  }
  if (assetVer) return assetVer;
  if (tagVer) return tagVer;
  return rel.tag_name.replace(/^v/i, '');
}

function toReleaseEntry(rel: GitHubReleaseRaw, matchedAsset?: ReleaseAssetInfo): ReleaseEntry {
  const ver = resolveReleaseEffectiveVersion(rel, matchedAsset);
  const notes = parseReleaseNotes(rel.body);
  const body = rel.body?.replace(/^\uFEFF/, '').trim();
  return {
    ver,
    date: rel.published_at ? rel.published_at.slice(0, 10) : '刚刚',
    prs: parseReleasePrs(rel.body),
    notes: notes.length > 0 ? notes : rel.name ? [rel.name] : [],
    ...(body ? { body } : {}),
  };
}

function isFormalTag(tag: string): boolean {
  return /^v?\d+\.\d+\.\d+$/.test(tag.trim());
}

function compareResolvedReleasesDesc(
  a: { rel: GitHubReleaseRaw; effectiveVer: string },
  b: { rel: GitHubReleaseRaw; effectiveVer: string },
): number {
  const aSem = isSemverLike(a.effectiveVer);
  const bSem = isSemverLike(b.effectiveVer);
  if (aSem && bSem) {
    const cmp = compareSemver(b.effectiveVer, a.effectiveVer);
    if (cmp !== 0) return cmp;
  }
  // `v0.1.11`, `v0.1.11-ci.29` and `pr-3` can all carry 0.1.11: the formal release wins.
  const formal = Number(isFormalTag(b.rel.tag_name)) - Number(isFormalTag(a.rel.tag_name));
  if (formal !== 0) return formal;
  const ta = a.rel.published_at ? Date.parse(a.rel.published_at) : 0;
  const tb = b.rel.published_at ? Date.parse(b.rel.published_at) : 0;
  return tb - ta;
}

async function writeChunkToStream(
  stream: ReturnType<typeof createWriteStream>,
  chunk: Uint8Array,
): Promise<void> {
  if (stream.write(chunk)) return;
  await new Promise<void>((resolve, reject) => {
    const onDrain = () => {
      stream.off('error', onError);
      resolve();
    };
    const onError = (err: Error) => {
      stream.off('drain', onDrain);
      reject(err);
    };
    stream.once('drain', onDrain);
    stream.once('error', onError);
  });
}

async function closeWriteStream(stream: ReturnType<typeof createWriteStream>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    stream.once('error', reject);
    stream.end(() => {
      stream.off('error', reject);
      resolve();
    });
  });
}

async function readFullResponseBuffer(response: FetchLikeResponse): Promise<Buffer> {
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const parts: Buffer[] = [];
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          parts.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
        }
      }
    } finally {
      reader.releaseLock();
    }
    return parts.length === 1 ? parts[0] : Buffer.concat(parts);
  }
  if (typeof response.arrayBuffer === 'function') {
    return Buffer.from(await response.arrayBuffer());
  }
  throw new Error('下载响应缺少可读字节流 (body / arrayBuffer)');
}

class RollingSpeedTracker {
  private readonly samples: Array<{ at: number; bytes: number }> = [];
  private readonly startedAt = Date.now();
  private totalBytes = 0;

  record(bytes: number): number {
    const now = Date.now();
    this.totalBytes += bytes;
    this.samples.push({ at: now, bytes });
    const cutoff = now - 2_000;
    while (this.samples.length > 1 && this.samples[0].at < cutoff) {
      this.samples.shift();
    }
    if (this.samples.length >= 2) {
      const spanSec = Math.max(0.05, (now - this.samples[0].at) / 1000);
      const windowBytes = this.samples.reduce((sum, s) => sum + s.bytes, 0);
      return Math.round(windowBytes / spanSec);
    }
    const totalSec = Math.max(0.05, (now - this.startedAt) / 1000);
    return Math.round(this.totalBytes / totalSec);
  }
}

/**
 * Self-Update & Rollback Manager (docs/04-dogfooding-and-release.md).
 *
 * Performs real GitHub Releases checks, platform installer asset matching,
 * `SHA256SUMS.txt` checksum retrieval, streaming installer download with SHA-256
 * verification, idle-session gating, and versioned rollback.
 */
export class ReleaseManager {
  private state: ReleaseState;
  private readonly repo: string;
  private readonly currentBuildTag?: string;
  private readonly maxKeptVersions: number;
  private readonly fetchImpl?: FetchLike;
  private readonly requestTimeoutMs: number;
  private readonly downloadTimeoutMs: number;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private downloadInFlight: Promise<DownloadUpdateResult> | null = null;

  constructor(options: ReleaseManagerOptions) {
    this.state = structuredClone(options.initialState);
    this.repo =
      options.repo ??
      this.state.repo ??
      process.env.DYNAMIC_RELEASE_REPO ??
      DEFAULT_RELEASE_REPO;
    this.state.repo = this.repo;
    this.currentBuildTag = options.currentBuildTag ?? process.env.DYNAMIC_BUILD_TAG;
    this.maxKeptVersions = Math.max(1, options.maxKeptVersions ?? DEFAULT_MAX_KEPT);
    this.fetchImpl =
      options.fetchImpl ?? (typeof fetch === 'function' ? (fetch as FetchLike) : undefined);
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
    this.downloadTimeoutMs = options.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;

    if (options.runningVersion) {
      this.reconcileRunningVersion(options.runningVersion, this.currentBuildTag);
    }
  }

  /**
   * Reconcile persisted ReleaseState with the actual running binary version.
   *
   * - Always updates `currentVersion` to `runningVersion`.
   * - Ensures `runningVersion` is present in `keptVersions` (prepended, capped to `maxKeptVersions`).
   * - Clears stale `available*` / `downloadedPath` / `phase` state (and best-effort removes the
   *   stale downloaded installer file on disk) whenever the pending update is NOT strictly newer
   *   than `runningVersion`.
   *
   * Returns `true` if any field changed so callers (e.g. Hub on startup) can persist it.
   */
  reconcileRunningVersion(runningVersion: string, currentBuildTag?: string): boolean {
    const normalizedRunning = runningVersion.trim().replace(/^v/i, '');
    if (!normalizedRunning) return false;

    const effectiveBuildTag = currentBuildTag ?? this.currentBuildTag;
    let changed = false;

    const previousVersion = this.state.currentVersion;
    if (previousVersion !== normalizedRunning) {
      this.state.currentVersion = normalizedRunning;
      changed = true;
    }

    if (!this.state.keptVersions.includes(normalizedRunning)) {
      const nextKept = [
        normalizedRunning,
        ...(previousVersion && previousVersion !== normalizedRunning ? [previousVersion] : []),
        ...this.state.keptVersions,
      ];
      const deduped: string[] = [];
      for (const ver of nextKept) {
        if (ver && !deduped.includes(ver)) {
          deduped.push(ver);
        }
        if (deduped.length >= this.maxKeptVersions) break;
      }
      this.state.keptVersions = deduped;
      changed = true;
    }

    const hasPendingUpdateState =
      this.state.availableVersion !== null ||
      this.state.availableTag !== undefined ||
      this.state.availableUrl !== undefined ||
      this.state.availableAssetName !== undefined ||
      this.state.availableAssetSize !== undefined ||
      this.state.availableDownloadUrl !== undefined ||
      this.state.availableSha256 !== undefined ||
      this.state.availableHotAssetName !== undefined ||
      this.state.availableHotAssetSize !== undefined ||
      this.state.availableHotDownloadUrl !== undefined ||
      this.state.availableHotSha256 !== undefined ||
      this.state.downloadedPath !== undefined ||
      this.state.downloadProgress !== undefined ||
      this.state.phase === 'ready' ||
      this.state.phase === 'downloading' ||
      this.state.phase === 'installing';

    if (hasPendingUpdateState) {
      const candidateTag = this.state.availableTag ?? this.state.availableVersion ?? '';
      const assetVersion =
        (this.state.availableAssetName
          ? extractSemverFromAssetName(this.state.availableAssetName)
          : null) ??
        (this.state.availableHotAssetName
          ? extractSemverFromAssetName(this.state.availableHotAssetName)
          : null) ??
        (this.state.downloadedPath
          ? extractSemverFromAssetName(this.state.downloadedPath)
          : null) ??
        (this.state.availableVersion && isSemverLike(this.state.availableVersion)
          ? this.state.availableVersion
          : null) ??
        undefined;

      const stillNewer =
        Boolean(candidateTag || assetVersion) &&
        isReleaseNewer(candidateTag, normalizedRunning, effectiveBuildTag, assetVersion);

      if (!stillNewer) {
        if (this.state.downloadedPath) {
          try {
            unlinkSync(this.state.downloadedPath);
          } catch {
            // Best-effort cleanup; ignore missing file or permission errors.
          }
        }
        this.clearAvailableMetadata();
        this.clearDownloadTelemetry();
        this.state.downloadedPath = undefined;
        this.state.downloadProgress = undefined;
        this.state.updateKind = null;
        this.state.phase = null;
        this.state.error = null;
        changed = true;
      }
    }

    return changed;
  }

  private clearAvailableMetadata(): void {
    this.state.availableVersion = null;
    this.state.availableTag = undefined;
    this.state.availableUrl = undefined;
    this.state.availableAssetName = undefined;
    this.state.availableAssetSize = undefined;
    this.state.availableDownloadUrl = undefined;
    this.state.availableSha256 = undefined;
    this.state.availableHotAssetName = undefined;
    this.state.availableHotAssetSize = undefined;
    this.state.availableHotDownloadUrl = undefined;
    this.state.availableHotSha256 = undefined;
  }

  private clearDownloadTelemetry(): void {
    this.state.downloadSpeedBps = null;
    this.state.downloadedBytes = null;
    this.state.downloadTotalBytes = null;
    this.state.activeDownloadSource = null;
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

  private async fetchExpectedSha256(
    assets: readonly GitHubReleaseAssetRaw[],
    matchedAsset: ReleaseAssetInfo | undefined,
    headers: Record<string, string>,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    if (!matchedAsset) return undefined;

    const sumsAsset = assets.find(
      (a) =>
        a.name.toLowerCase() === 'sha256sums.txt' &&
        typeof a.browser_download_url === 'string' &&
        a.browser_download_url.length > 0,
    );

    if (sumsAsset?.browser_download_url && this.fetchImpl) {
      try {
        const res = await this.fetchImpl(sumsAsset.browser_download_url, {
          headers: {
            ...headers,
            Accept: 'application/octet-stream, text/plain, */*',
          },
          signal,
        });
        if (res.ok && typeof res.text === 'function') {
          const text = await res.text();
          const sums = parseSha256Sums(text);
          const found =
            sums.get(matchedAsset.name) ?? sums.get(matchedAsset.name.toLowerCase());
          if (found) return found;
        }
      } catch {
        // Fall through to asset digest / mirror fallback if direct SHA256SUMS.txt fetch fails.
      }
    }

    if (matchedAsset.digest) {
      const normalized = normalizeSha256Hex(matchedAsset.digest);
      if (/^[a-f0-9]{64}$/.test(normalized)) {
        return normalized;
      }
    }

    if (sumsAsset?.browser_download_url && this.fetchImpl) {
      const mirrorCandidates = buildMirrorDownloadUrls(sumsAsset.browser_download_url, 'auto');
      const mirrorUrl =
        mirrorCandidates.length > 1 ? mirrorCandidates[0] : undefined;
      if (mirrorUrl && mirrorUrl !== sumsAsset.browser_download_url) {
        try {
          const mirrorHeaders: Record<string, string> = {
            Accept: 'application/octet-stream, text/plain, */*',
            'User-Agent': headers['User-Agent'] ?? 'Dynamicode-Updater',
          };
          const res = await this.fetchImpl(mirrorUrl, {
            headers: mirrorHeaders,
            signal,
          });
          if (res.ok && typeof res.text === 'function') {
            const text = await res.text();
            const sums = parseSha256Sums(text);
            const found =
              sums.get(matchedAsset.name) ?? sums.get(matchedAsset.name.toLowerCase());
            if (found) return found;
          }
        } catch {
          // Ignore mirror fallback errors and return undefined.
        }
      }
    }

    return undefined;
  }

  /**
   * Check GitHub Releases for a newer version matching `settings.release.channel`,
   * matching the current platform's installer asset and `SHA256SUMS.txt` checksum.
   * Never fakes "up to date" on network/rate-limit errors.
   */
  async checkForUpdates(
    settings: AppSettings,
    options?: CheckForUpdatesOptions,
  ): Promise<ReleaseCheckResult> {
    const repo = options?.repo ?? this.repo;
    const nowIso = new Date().toISOString();
    const buildTag = options?.currentBuildTag ?? this.currentBuildTag;
    const platform = options?.platform ?? this.platform;
    const arch = options?.arch ?? this.arch;

    this.state.repo = repo;
    this.state.phase = 'checking';
    this.state.error = null;

    if (!repo || !this.fetchImpl) {
      const error = !repo ? '未配置 GitHub 仓库' : '当前运行环境不支持 fetch';
      this.state.lastCheckedAt = nowIso;
      this.state.phase = 'error';
      this.state.error = error;
      return {
        online: false,
        repo,
        updateAvailable: false,
        hasUpdate: false,
        currentVersion: this.state.currentVersion,
        availableVersion: this.state.availableVersion,
        latestVersion: this.state.availableVersion,
        notes: [],
        releases: structuredClone(this.state.releases),
        lastCheckedAt: nowIso,
        error,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);

    try {
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Dynamicode-Updater',
      };
      if (options?.token) {
        headers.Authorization = `Bearer ${options.token}`;
      }

      const response = await this.fetchImpl(
        `https://api.github.com/repos/${repo}/releases?per_page=15`,
        {
          headers,
          signal: controller.signal,
        },
      );

      if (!response.ok) {
        const rateHint =
          response.status === 403 || response.status === 429 ? '（可能触发 GitHub API 速率限制）' : '';
        const error = `GitHub Releases 请求失败: HTTP ${response.status} ${response.statusText}${rateHint}`;
        this.state.lastCheckedAt = nowIso;
        this.state.phase = 'error';
        this.state.error = error;
        return {
          online: false,
          repo,
          updateAvailable: false,
          hasUpdate: false,
          currentVersion: this.state.currentVersion,
          availableVersion: this.state.availableVersion,
          latestVersion: this.state.availableVersion,
          notes: [],
          releases: structuredClone(this.state.releases),
          lastCheckedAt: nowIso,
          error,
        };
      }

      const raw = await response.json();
      const parsed = z.array(GitHubReleaseSchema).parse(raw);

      const eligible = parsed.filter((rel) => {
        if (rel.draft) return false;
        if (settings.release.channel === 'stable' && rel.prerelease) return false;
        return true;
      });

      this.state.lastCheckedAt = nowIso;

      if (eligible.length === 0) {
        this.clearAvailableMetadata();
        this.clearDownloadTelemetry();
        this.state.phase = null;
        this.state.error = null;

        return {
          online: true,
          repo,
          updateAvailable: false,
          hasUpdate: false,
          currentVersion: this.state.currentVersion,
          availableVersion: null,
          latestVersion: null,
          notes: [],
          releases: [],
          lastCheckedAt: nowIso,
        };
      }

      const resolvedCandidates = eligible
        .map((rel) => {
          const matchedAsset = selectPlatformReleaseAsset(rel.assets ?? [], platform, arch);
          const hotAsset = selectHotUpdateAsset(rel.assets ?? []);
          const effectiveVer = resolveReleaseEffectiveVersion(rel, matchedAsset ?? hotAsset);
          return { rel, matchedAsset, hotAsset, effectiveVer };
        })
        .sort(compareResolvedReleasesDesc);

      // One entry per version: candidates are sorted, so the first of each version is the one offered.
      const releases = resolvedCandidates
        .filter((c, i, all) => all.findIndex((o) => o.effectiveVer === c.effectiveVer) === i)
        .map((c) => toReleaseEntry(c.rel, c.matchedAsset ?? c.hotAsset));
      this.state.releases = releases;

      const top = resolvedCandidates[0];
      const latest = top.rel;
      const latestEntry = releases[0];
      const latestVer = top.effectiveVer;
      const matchedAsset = top.matchedAsset;
      const hotAsset = top.hotAsset;
      const isNewer = isReleaseNewer(
        latest.tag_name,
        this.state.currentVersion,
        buildTag,
        matchedAsset?.version ?? hotAsset?.version,
      );

      const [expectedSha256, expectedHotSha256] = await Promise.all([
        this.fetchExpectedSha256(latest.assets ?? [], matchedAsset, headers, controller.signal),
        this.fetchExpectedSha256(latest.assets ?? [], hotAsset, headers, controller.signal),
      ]);

      if (isNewer) {
        const sameTargetAlreadyDownloaded =
          this.state.availableTag === latest.tag_name &&
          (this.state.availableAssetName === matchedAsset?.name ||
            this.state.availableHotAssetName === hotAsset?.name) &&
          Boolean(this.state.downloadedPath);

        this.state.availableVersion = latestVer;
        this.state.availableTag = latest.tag_name;
        this.state.availableUrl =
          latest.html_url ?? `https://github.com/${repo}/releases/tag/${latest.tag_name}`;
        this.state.availableAssetName = matchedAsset?.name;
        this.state.availableAssetSize = matchedAsset?.size;
        this.state.availableDownloadUrl = matchedAsset?.downloadUrl;
        this.state.availableSha256 = expectedSha256;
        this.state.availableHotAssetName = hotAsset?.name;
        this.state.availableHotAssetSize = hotAsset?.size;
        this.state.availableHotDownloadUrl = hotAsset?.downloadUrl;
        this.state.availableHotSha256 = expectedHotSha256;
        if (!sameTargetAlreadyDownloaded) {
          this.state.downloadedPath = undefined;
          this.state.downloadProgress = undefined;
          this.clearDownloadTelemetry();
          this.state.phase = null;
        } else {
          this.state.phase = 'ready';
        }
      } else {
        this.clearAvailableMetadata();
        this.clearDownloadTelemetry();
        this.state.downloadedPath = undefined;
        this.state.downloadProgress = undefined;
        this.state.updateKind = null;
        this.state.phase = null;
      }
      this.state.error = null;

      return {
        online: true,
        repo,
        updateAvailable: isNewer,
        hasUpdate: isNewer,
        currentVersion: this.state.currentVersion,
        availableVersion: isNewer ? latestVer : null,
        latestVersion: latestVer,
        ...(isNewer ? { availableTag: latest.tag_name } : {}),
        ...(isNewer ? { availableUrl: this.state.availableUrl } : {}),
        ...(isNewer && matchedAsset
          ? {
              availableAssetName: matchedAsset.name,
              availableAssetSize: matchedAsset.size,
              availableDownloadUrl: matchedAsset.downloadUrl,
            }
          : {}),
        ...(isNewer && expectedSha256 ? { availableSha256: expectedSha256 } : {}),
        ...(isNewer && hotAsset
          ? {
              availableHotAssetName: hotAsset.name,
              availableHotAssetSize: hotAsset.size,
              availableHotDownloadUrl: hotAsset.downloadUrl,
            }
          : {}),
        ...(isNewer && expectedHotSha256 ? { availableHotSha256: expectedHotSha256 } : {}),
        notes: latestEntry.notes,
        releases,
        latestEntry,
        lastCheckedAt: nowIso,
      };
    } catch (err) {
      const error = `检查更新失败（网络离线或超时）: ${err instanceof Error ? err.message : String(err)}`;
      this.state.lastCheckedAt = nowIso;
      this.state.phase = 'error';
      this.state.error = error;
      return {
        online: false,
        repo,
        updateAvailable: false,
        hasUpdate: false,
        currentVersion: this.state.currentVersion,
        availableVersion: this.state.availableVersion,
        latestVersion: this.state.availableVersion,
        notes: [],
        releases: structuredClone(this.state.releases),
        lastCheckedAt: nowIso,
        error,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Stream-download a release installer into `<updatesDir>/<sanitizedTag>/<assetName>`,
   * report download progress `0..1`, and verify its SHA-256 digest if provided.
   *
   * Deduplicates concurrent calls via an in-flight promise so simultaneous triggers never
   * corrupt `${targetPath}.part`. On SHA-256 mismatch, deletes the downloaded file and
   * throws an explicit integrity error.
   */
  downloadUpdate(options: DownloadUpdateOptions): Promise<DownloadUpdateResult> {
    if (this.downloadInFlight) {
      return this.downloadInFlight;
    }

    const run = this.executeDownloadUpdate(options).finally(() => {
      if (this.downloadInFlight === run) {
        this.downloadInFlight = null;
      }
    });
    this.downloadInFlight = run;
    return run;
  }

  private async executeDownloadUpdate(
    options: DownloadUpdateOptions,
  ): Promise<DownloadUpdateResult> {
    if (!this.fetchImpl) {
      throw new Error('当前运行环境不支持 fetch，无法下载更新包');
    }

    const downloadUrl = options.downloadUrl ?? this.state.availableDownloadUrl;
    if (!downloadUrl) {
      throw new Error('缺少更新包下载地址 (downloadUrl)');
    }

    const rawTag = options.tag ?? this.state.availableTag ?? this.state.availableVersion ?? 'latest';
    const safeTag = sanitizeTag(rawTag);

    let inferredAssetName = options.assetName ?? this.state.availableAssetName;
    if (!inferredAssetName) {
      try {
        inferredAssetName = basename(new URL(downloadUrl).pathname);
      } catch {
        inferredAssetName = 'update-installer.bin';
      }
    }
    const safeAssetName = sanitizeAssetFilename(inferredAssetName);
    const expectedSha256 = options.expectedSha256 ?? this.state.availableSha256;

    const targetDir = join(options.updatesDir, safeTag);
    await mkdir(targetDir, { recursive: true });
    const targetPath = join(targetDir, safeAssetName);
    const partPath = `${targetPath}.part`;

    this.state.phase = 'downloading';
    this.state.downloadProgress = 0;
    this.state.downloadedPath = undefined;
    this.clearDownloadTelemetry();
    this.state.error = null;

    const rawCandidates = buildMirrorDownloadUrls(downloadUrl, options.downloadMirror);
    const rankedCandidates = await rankDownloadCandidates(
      rawCandidates,
      downloadUrl,
      this.fetchImpl,
      {
        enableMirrorRacing: options.enableMirrorRacing,
        probeTimeoutMs: options.probeTimeoutMs,
      },
    );

    const timeoutMs = options.timeoutMs ?? this.downloadTimeoutMs;
    const concurrency = Math.max(
      1,
      Math.min(16, Math.floor(options.concurrency ?? DEFAULT_CONCURRENCY)),
    );
    const chunkSizeBytes = Math.max(
      1024,
      Math.floor(options.chunkSizeBytes ?? DEFAULT_CHUNK_SIZE_BYTES),
    );
    const minChunkedBytes =
      options.chunkSizeBytes !== undefined ? chunkSizeBytes * 2 : DEFAULT_MIN_CHUNKED_BYTES;
    const fallbackSize =
      typeof options.expectedSize === 'number' && options.expectedSize > 0
        ? options.expectedSize
        : typeof this.state.availableAssetSize === 'number' && this.state.availableAssetSize > 0
          ? this.state.availableAssetSize
          : null;

    let lastError: Error | null = null;
    let directSha256Error: Error | null = null;

    const reportProgress = (
      progress: number,
      receivedBytes: number,
      totalBytes: number | null,
      speedBytesPerSec: number,
      sourceLabel: string,
    ): void => {
      this.state.downloadProgress = progress;
      this.state.downloadSpeedBps = speedBytesPerSec;
      this.state.downloadedBytes = receivedBytes;
      this.state.downloadTotalBytes = totalBytes;
      this.state.activeDownloadSource = sourceLabel;
      options.onProgress?.(progress, receivedBytes, totalBytes, {
        speedBytesPerSec,
        sourceLabel,
      });
    };

    const finalizeAndVerify = async (
      receivedBytes: number,
      totalBytes: number | null,
      candidateUrl: string,
      isOfficialDirect: boolean,
      sourceLabel: string,
      speedBytesPerSec: number,
    ): Promise<DownloadUpdateResult> => {
      const sha256 = await computeFileSha256(partPath);
      let verified = false;

      if (expectedSha256) {
        const check = verifySha256Digest(sha256, expectedSha256);
        if (!check.valid) {
          await rm(partPath, { force: true });
          const integrityErr = new Error(
            `更新包 SHA-256 校验失败 (${safeAssetName}): 期望 ${check.expected}，实际 ${check.actual}`,
          );
          if (isOfficialDirect) {
            directSha256Error = integrityErr;
          }
          throw integrityErr;
        }
        verified = true;
      }

      await rm(targetPath, { force: true });
      await rename(partPath, targetPath);

      this.state.downloadedPath = targetPath;
      this.state.phase = 'ready';
      this.state.error = null;
      reportProgress(1, receivedBytes, totalBytes ?? receivedBytes, speedBytesPerSec, sourceLabel);

      return {
        downloadedPath: targetPath,
        sha256,
        bytes: receivedBytes,
        verified,
        usedUrl: candidateUrl,
        usedMirror: !isOfficialDirect,
      };
    };

    const downloadChunkedFromRange = async (
      primaryCandidate: RankedDownloadCandidate,
      candidateIndex: number,
      totalBytes: number,
      initialChunk0?: Buffer,
    ): Promise<DownloadUpdateResult> => {
      const fetchImpl = this.fetchImpl!;
      const pool: RankedDownloadCandidate[] = [
        primaryCandidate,
        ...rankedCandidates.slice(candidateIndex + 1),
      ];
      const directInPool = rankedCandidates.find((c) => c.isOfficialDirect);
      if (directInPool && !pool.some((c) => c.url === directInPool.url)) {
        pool.push(directInPool);
      }

      const chunks: Array<{ start: number; end: number }> = [];
      for (let start = 0; start < totalBytes; start += chunkSizeBytes) {
        const end = Math.min(totalBytes - 1, start + chunkSizeBytes - 1);
        chunks.push({ start, end });
      }

      const fileHandle = await open(partPath, 'w');
      const speedTracker = new RollingSpeedTracker();
      const abortAll = new AbortController();
      let receivedBytes = 0;
      let startQueueIdx = 0;
      let activeSource = primaryCandidate.sourceLabel;

      try {
        if (initialChunk0 && initialChunk0.byteLength === chunks[0].end - chunks[0].start + 1) {
          await fileHandle.write(initialChunk0, 0, initialChunk0.byteLength, 0);
          receivedBytes += initialChunk0.byteLength;
          startQueueIdx = 1;
          const speed = speedTracker.record(initialChunk0.byteLength);
          reportProgress(
            Math.min(1, receivedBytes / totalBytes),
            receivedBytes,
            totalBytes,
            speed,
            activeSource,
          );
        }

        let nextIdx = startQueueIdx;
        let firstWorkerError: Error | null = null;
        const perChunkTimeout = Math.min(timeoutMs, CHUNK_TIMEOUT_MS);

        const fetchSingleChunk = async (start: number, end: number): Promise<{
          buf: Buffer;
          sourceLabel: string;
        }> => {
          const expectedLen = end - start + 1;
          let chunkErr: Error | null = null;

          for (let attempt = 0; attempt <= MAX_CHUNK_RETRIES; attempt += 1) {
            if (abortAll.signal.aborted) {
              throw new Error('分片下载已中止');
            }

            const chosen =
              attempt === MAX_CHUNK_RETRIES && directInPool
                ? directInPool
                : pool[Math.min(attempt, pool.length - 1)];

            const chunkController = new AbortController();
            const onAbortAll = () => chunkController.abort();
            abortAll.signal.addEventListener('abort', onAbortAll, { once: true });
            const chunkTimer = setTimeout(() => chunkController.abort(), perChunkTimeout);

            try {
              const headers: Record<string, string> = {
                Accept: 'application/octet-stream, */*',
                'User-Agent': 'Dynamicode-Updater',
                Range: `bytes=${start}-${end}`,
              };
              // SECURITY: never send GitHub Authorization tokens to third-party mirrors.
              if (options.token && chosen.isOfficialDirect) {
                headers.Authorization = `Bearer ${options.token}`;
              }

              const res = await fetchImpl(chosen.url, {
                headers,
                signal: chunkController.signal,
              });

              if (res.status !== 206) {
                throw new Error(
                  `分片请求未返回 206 (${chosen.sourceLabel}): HTTP ${res.status} ${res.statusText}`,
                );
              }

              const buf = await readFullResponseBuffer(res);
              if (buf.byteLength !== expectedLen) {
                throw new Error(
                  `分片字节长度异常 (${chosen.sourceLabel}): 期望 ${expectedLen}，实际 ${buf.byteLength}`,
                );
              }

              return { buf, sourceLabel: chosen.sourceLabel };
            } catch (err) {
              chunkErr = err instanceof Error ? err : new Error(String(err));
            } finally {
              clearTimeout(chunkTimer);
              abortAll.signal.removeEventListener('abort', onAbortAll);
            }
          }

          throw chunkErr ?? new Error(`分片 ${start}-${end} 下载失败`);
        };

        const workerCount = Math.min(concurrency, Math.max(0, chunks.length - startQueueIdx));
        const workers = Array.from({ length: workerCount }, async () => {
          while (!abortAll.signal.aborted) {
            const myIdx = nextIdx;
            if (myIdx >= chunks.length) break;
            nextIdx += 1;

            const chunk = chunks[myIdx];
            try {
              const { buf, sourceLabel } = await fetchSingleChunk(chunk.start, chunk.end);
              await fileHandle.write(buf, 0, buf.byteLength, chunk.start);
              receivedBytes += buf.byteLength;
              activeSource = sourceLabel;
              const speed = speedTracker.record(buf.byteLength);
              reportProgress(
                Math.min(1, receivedBytes / totalBytes),
                receivedBytes,
                totalBytes,
                speed,
                activeSource,
              );
            } catch (err) {
              if (!firstWorkerError) {
                firstWorkerError = err instanceof Error ? err : new Error(String(err));
                abortAll.abort();
              }
              break;
            }
          }
        });

        await Promise.all(workers);

        if (firstWorkerError) {
          throw firstWorkerError;
        }
      } finally {
        await fileHandle.close().catch(() => undefined);
      }

      const finalSpeed = this.state.downloadSpeedBps ?? 0;
      return finalizeAndVerify(
        receivedBytes,
        totalBytes,
        primaryCandidate.url,
        primaryCandidate.isOfficialDirect,
        activeSource,
        finalSpeed,
      );
    };

    const streamResponseToPartFile = async (
      response: FetchLikeResponse,
      candidate: RankedDownloadCandidate,
      speedTracker: RollingSpeedTracker,
    ): Promise<DownloadUpdateResult> => {
      const headerLenRaw = response.headers?.get('content-length');
      const headerLen = headerLenRaw ? Number.parseInt(headerLenRaw, 10) : Number.NaN;
      const totalBytes =
        Number.isFinite(headerLen) && headerLen > 0
          ? headerLen
          : candidate.totalBytes ?? fallbackSize;

      let writeStream: ReturnType<typeof createWriteStream> | null = createWriteStream(partPath);
      let receivedBytes = 0;

      try {
        if (response.body && typeof response.body.getReader === 'function') {
          const reader = response.body.getReader();
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (!value || value.byteLength === 0) continue;

              await writeChunkToStream(writeStream, value);
              receivedBytes += value.byteLength;
              const speed = speedTracker.record(value.byteLength);
              const progress =
                totalBytes !== null && totalBytes > 0
                  ? Math.min(1, receivedBytes / totalBytes)
                  : 0;
              reportProgress(progress, receivedBytes, totalBytes, speed, candidate.sourceLabel);
            }
          } finally {
            reader.releaseLock();
          }
        } else if (typeof response.arrayBuffer === 'function') {
          const buf = Buffer.from(await response.arrayBuffer());
          await writeChunkToStream(writeStream, buf);
          receivedBytes = buf.byteLength;
          const speed = speedTracker.record(buf.byteLength);
          reportProgress(1, receivedBytes, totalBytes ?? receivedBytes, speed, candidate.sourceLabel);
        } else {
          throw new Error('下载响应缺少可读字节流 (body / arrayBuffer)');
        }

        await closeWriteStream(writeStream);
        writeStream = null;
      } catch (err) {
        if (writeStream) {
          writeStream.destroy();
          writeStream = null;
        }
        throw err;
      }

      const finalSpeed = this.state.downloadSpeedBps ?? 0;
      return finalizeAndVerify(
        receivedBytes,
        totalBytes,
        candidate.url,
        candidate.isOfficialDirect,
        candidate.sourceLabel,
        finalSpeed,
      );
    };

    for (let idx = 0; idx < rankedCandidates.length; idx += 1) {
      const candidate = rankedCandidates[idx];
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        await rm(partPath, { force: true }).catch(() => undefined);
        this.state.downloadProgress = 0;
        this.state.activeDownloadSource = candidate.sourceLabel;

        // 1) Probed Range-capable candidate large enough for concurrent chunking
        if (
          candidate.supportsRange &&
          candidate.totalBytes !== null &&
          candidate.totalBytes >= minChunkedBytes &&
          concurrency > 1
        ) {
          try {
            return await downloadChunkedFromRange(candidate, idx, candidate.totalBytes);
          } catch (chunkErr) {
            await rm(partPath, { force: true }).catch(() => undefined);
            // If this was already official direct and SHA-256 failed, don't retry mirrors.
            if (candidate.isOfficialDirect && directSha256Error) {
              throw directSha256Error;
            }
            // If mirror chunked download failed (e.g. SHA-256 mismatch), fall through to next candidate / official direct.
            lastError = chunkErr instanceof Error ? chunkErr : new Error(String(chunkErr));
            if (!candidate.isOfficialDirect) {
              continue;
            }
            // On official direct, fall back cleanly to single-stream GET below.
          }
        }

        // 2) Single-stream GET (or smart Range chunk-0 upgrade for unprobed large candidates)
        const headers: Record<string, string> = {
          Accept: 'application/octet-stream, */*',
          'User-Agent': 'Dynamicode-Updater',
        };
        // SECURITY: never send GitHub Authorization tokens to third-party mirrors.
        if (options.token && candidate.isOfficialDirect) {
          headers.Authorization = `Bearer ${options.token}`;
        }

        const shouldTrySmartRange =
          !candidate.probed &&
          concurrency > 1 &&
          (fallbackSize === null || fallbackSize >= minChunkedBytes);

        if (shouldTrySmartRange) {
          headers.Range = `bytes=0-${chunkSizeBytes - 1}`;
        }

        const speedTracker = new RollingSpeedTracker();
        const response = await this.fetchImpl(candidate.url, {
          headers,
          signal: controller.signal,
        });

        if (!response.ok) {
          throw new Error(
            `下载更新包失败 (${candidate.url}): HTTP ${response.status} ${response.statusText}`,
          );
        }

        if (shouldTrySmartRange && response.status === 206) {
          const rangeTotal = parseContentRangeTotal(response.headers?.get('content-range'));
          const chunk0 = await readFullResponseBuffer(response);
          if (
            rangeTotal !== null &&
            rangeTotal >= minChunkedBytes &&
            chunk0.byteLength < rangeTotal
          ) {
            return await downloadChunkedFromRange(candidate, idx, rangeTotal, chunk0);
          }
          // Complete small file delivered in a single 206 chunk
          const handle = await open(partPath, 'w');
          try {
            await handle.write(chunk0, 0, chunk0.byteLength, 0);
          } finally {
            await handle.close();
          }
          const speed = speedTracker.record(chunk0.byteLength);
          return await finalizeAndVerify(
            chunk0.byteLength,
            rangeTotal ?? chunk0.byteLength,
            candidate.url,
            candidate.isOfficialDirect,
            candidate.sourceLabel,
            speed,
          );
        }

        return await streamResponseToPartFile(response, candidate, speedTracker);
      } catch (err) {
        await rm(partPath, { force: true }).catch(() => undefined);
        lastError = err instanceof Error ? err : new Error(String(err));
      } finally {
        clearTimeout(timer);
      }
    }

    const finalError = directSha256Error ?? lastError ?? new Error('下载更新包失败');
    this.state.phase = 'error';
    this.state.error = finalError.message;
    this.state.downloadedPath = undefined;
    this.state.downloadProgress = undefined;
    this.clearDownloadTelemetry();
    throw finalError;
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
    this.state.downloadedPath = undefined;
    this.state.downloadProgress = undefined;
    this.clearDownloadTelemetry();
    this.state.updateKind = null;
    this.state.error = null;

    if (
      this.state.availableVersion &&
      compareSemver(nextVersion, this.state.availableVersion) >= 0
    ) {
      this.clearAvailableMetadata();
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
    this.state.downloadedPath = undefined;
    this.state.downloadProgress = undefined;
    this.clearDownloadTelemetry();
    this.state.updateKind = null;
    this.state.error = null;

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

export interface CheckForAppUpdateOptions {
  currentVersion: string;
  channel?: AppSettings['release']['channel'];
  repo?: string;
  token?: string;
  currentBuildTag?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  fetchImpl?: FetchLike;
  requestTimeoutMs?: number;
}

/**
 * Convenience one-shot helper to check GitHub Releases for an application update.
 */
export async function checkForAppUpdate(
  options: CheckForAppUpdateOptions,
): Promise<ReleaseCheckResult> {
  const manager = new ReleaseManager({
    initialState: {
      currentVersion: options.currentVersion,
      availableVersion: null,
      phase: null,
      keptVersions: [],
      releases: [],
      repo: options.repo ?? DEFAULT_RELEASE_REPO,
      devBuild: {
        ver: `${options.currentVersion}-dev`,
        branch: 'main',
        device: 'local',
        port: 5174,
        dataDir: '~/.dynamic-dev',
        status: 'offline',
      },
    },
    repo: options.repo,
    currentBuildTag: options.currentBuildTag,
    platform: options.platform,
    arch: options.arch,
    fetchImpl: options.fetchImpl,
    requestTimeoutMs: options.requestTimeoutMs,
  });

  const minimalSettings = {
    release: {
      auto: true,
      idle: true,
      channel: options.channel ?? 'beta',
      autoRelease: true,
      ask: false,
    },
  } as AppSettings;

  return manager.checkForUpdates(minimalSettings, {
    repo: options.repo,
    token: options.token,
    currentBuildTag: options.currentBuildTag,
    platform: options.platform,
    arch: options.arch,
  });
}
