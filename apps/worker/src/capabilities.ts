import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  detectAllClis,
  detectCliAccounts,
  KNOWN_CLIS,
  type CliDetectionResult,
  type KnownCliName,
} from '@dynamic/model-gateway';
import {
  DeviceNodeSchema,
  type CliAccountStatus,
  type CliProviderKind,
  type DeviceIcon,
  type DeviceNode,
  type DeviceOs,
  type DeviceRole,
  type DiskVolume,
} from '@dynamic/protocol';

export interface DiskAggregate {
  diskGb: [number, number];
  diskVolumes: DiskVolume[];
}

export interface SystemMetrics {
  cpu: number;
  mem: [number, number];
  disk: [number, number];
  diskVolumes?: DiskVolume[];
  uptime: string;
}

export interface CapabilitiesDiscoveryOptions {
  workerId?: string;
  workerName?: string;
  role?: DeviceRole;
  icon?: DeviceIcon;
  repos?: string[];
  defaultCwd?: string;
  latency?: string;
  cliTimeoutMs?: number;
  tailscaleTimeoutMs?: number;
  diskTimeoutMs?: number;
  skipTailscale?: boolean;
  skipCliAccounts?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface DiscoveredCapabilities {
  device: DeviceNode;
  clis: Record<KnownCliName, CliDetectionResult>;
  cliAccounts: CliAccountStatus[];
  tailscaleIp?: string;
  hostname: string;
}

const BYTES_PER_GB = 1024 ** 3;
const KB_PER_GB = 1024 ** 2;

export interface CpuTickSnapshot {
  busy: number;
  total: number;
}

let cachedDiskAggregate: DiskAggregate | null = null;
let previousCpuSnapshot: CpuTickSnapshot | null = null;

/**
 * Compute CPU usage percentage (0..100) from two consecutive `os.cpus()` tick snapshots.
 */
export function computeCpuPercentFromDeltas(
  prev: CpuTickSnapshot,
  curr: CpuTickSnapshot,
): number {
  const totalDelta = curr.total - prev.total;
  if (totalDelta <= 0) return 0;
  const busyDelta = Math.max(0, curr.busy - prev.busy);
  return Math.min(100, Math.max(0, Math.round((busyDelta / totalDelta) * 100)));
}

/**
 * Reset the cached CPU delta baseline (primarily for deterministic unit tests).
 */
export function resetCpuSampleBaseline(baseline: CpuTickSnapshot | null = null): void {
  previousCpuSnapshot = baseline;
}

function readCpuTickSnapshot(): CpuTickSnapshot | null {
  const cpus = os.cpus();
  if (!cpus || cpus.length === 0) return null;
  let busy = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times;
    const coreTotal = t.user + t.nice + t.sys + t.idle + t.irq;
    busy += coreTotal - t.idle;
    total += coreTotal;
  }
  return { busy, total };
}

/**
 * Map Node's `process.platform` to Dynamic's canonical `DeviceOs`.
 */
export function detectDeviceOs(platform: NodeJS.Platform = process.platform): DeviceOs {
  if (platform === 'darwin') return 'macos';
  if (platform === 'win32') return 'windows';
  return 'linux';
}

/**
 * Build a deterministic, URL-safe worker ID slug from a hostname or label.
 */
export function sanitizeWorkerId(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'worker-local';
}

function formatUptime(seconds: number): string {
  const totalSec = Math.max(0, Math.floor(seconds));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);

  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${Math.max(1, mins)}m`;
}

function roundTo1(value: number): number {
  return Math.round(value * 10) / 10;
}

function estimateCpuPercent(): number {
  try {
    const cpus = os.cpus();
    if (!cpus || cpus.length === 0) return 0;

    // On POSIX, 1-minute load average gives a quick low-cost utilization estimate
    if (process.platform !== 'win32') {
      const [load1] = os.loadavg();
      if (Number.isFinite(load1) && load1 >= 0) {
        return Math.min(100, Math.max(0, Math.round((load1 / cpus.length) * 100)));
      }
    }

    // Windows / fallback: compute delta ticks since previous sample instead of cumulative boot average
    const curr = readCpuTickSnapshot();
    if (!curr || curr.total <= 0) return 0;

    if (previousCpuSnapshot && curr.total > previousCpuSnapshot.total) {
      const pct = computeCpuPercentFromDeltas(previousCpuSnapshot, curr);
      previousCpuSnapshot = curr;
      return pct;
    }

    previousCpuSnapshot = curr;
    return Math.min(100, Math.max(0, Math.round((curr.busy / curr.total) * 100)));
  } catch {
    return 0;
  }
}

function sampleSingleDiskFallback(targetPath: string): DiskAggregate {
  try {
    if (typeof fs.statfsSync === 'function') {
      const stat = fs.statfsSync(targetPath);
      const blockSize = Number(stat.bsize || 4096);
      const totalBytes = Number(stat.blocks) * blockSize;
      const freeBytes = Number(stat.bavail ?? stat.bfree) * blockSize;
      if (Number.isFinite(totalBytes) && totalBytes > 0) {
        const totalGb = Math.max(0.1, roundTo1(totalBytes / BYTES_PER_GB));
        const usedGb = Math.min(totalGb, Math.max(0, roundTo1((totalBytes - freeBytes) / BYTES_PER_GB)));
        const parsedRoot = path.parse(path.resolve(targetPath)).root;
        const mount =
          process.platform === 'win32'
            ? parsedRoot.replace(/[\\/]+$/, '') || 'C:'
            : parsedRoot || '/';
        return {
          diskGb: [usedGb, totalGb],
          diskVolumes: [{ mount, usedGb, totalGb }],
        };
      }
    }
  } catch {
    // Ignore disk stat failures safely
  }
  return {
    diskGb: [0, 1],
    diskVolumes: [],
  };
}

interface RawWindowsDiskEntry {
  DeviceID?: unknown;
  VolumeName?: unknown;
  Size?: unknown;
  FreeSpace?: unknown;
}

/**
 * Parse PowerShell `Get-CimInstance Win32_LogicalDisk ... | ConvertTo-Json -Compress` output
 * (handling both single-object and array JSON responses) into aggregated GB totals + per-drive volumes.
 */
export function parseWindowsLogicalDisksJson(rawJson: string): DiskAggregate | null {
  const cleaned = rawJson.replace(/^\uFEFF/, '').trim();
  if (!cleaned) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return null;
  }

  const items: RawWindowsDiskEntry[] = Array.isArray(parsed)
    ? (parsed as RawWindowsDiskEntry[])
    : parsed && typeof parsed === 'object'
      ? [parsed as RawWindowsDiskEntry]
      : [];

  const volumes: DiskVolume[] = [];
  const seenMounts = new Set<string>();
  let totalBytes = 0;
  let usedBytes = 0;

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const mount = typeof item.DeviceID === 'string' ? item.DeviceID.trim().toUpperCase() : '';
    if (!mount || seenMounts.has(mount)) continue;

    const size = Number(item.Size);
    if (!Number.isFinite(size) || size <= 0) continue;

    const rawFree = Number(item.FreeSpace);
    const free = Number.isFinite(rawFree) ? Math.min(size, Math.max(0, rawFree)) : 0;
    const used = Math.max(0, size - free);

    const label =
      typeof item.VolumeName === 'string' && item.VolumeName.trim().length > 0
        ? item.VolumeName.trim()
        : undefined;

    const totalGb = Math.max(0.1, roundTo1(size / BYTES_PER_GB));
    const usedGb = Math.min(totalGb, Math.max(0, roundTo1(used / BYTES_PER_GB)));

    seenMounts.add(mount);
    totalBytes += size;
    usedBytes += used;
    volumes.push({
      mount,
      ...(label ? { label } : {}),
      usedGb,
      totalGb,
    });
  }

  if (volumes.length === 0 || totalBytes <= 0) {
    return null;
  }

  volumes.sort((a, b) => a.mount.localeCompare(b.mount, undefined, { sensitivity: 'base' }));

  const aggTotalGb = Math.max(0.1, roundTo1(totalBytes / BYTES_PER_GB));
  const aggUsedGb = Math.min(aggTotalGb, Math.max(0, roundTo1(usedBytes / BYTES_PER_GB)));

  return {
    diskGb: [aggUsedGb, aggTotalGb],
    diskVolumes: volumes,
  };
}

const VIRTUAL_FS_SOURCES = new Set([
  'tmpfs',
  'devtmpfs',
  'devfs',
  'overlay',
  'overlayfs',
  'squashfs',
  'udev',
  'none',
  'proc',
  'sysfs',
  'cgroup',
  'cgroup2',
  'mqueue',
  'hugetlbfs',
  'debugfs',
  'tracefs',
  'fusectl',
  'configfs',
  'securityfs',
  'pstore',
  'bpf',
  'ramfs',
  'efivarfs',
  'autofs',
  'nsfs',
  'shm',
]);

function isVirtualPosixFilesystem(source: string, mount: string): boolean {
  const srcLower = source.toLowerCase();
  if (VIRTUAL_FS_SOURCES.has(srcLower)) return true;
  if (
    srcLower.startsWith('map ') ||
    srcLower.startsWith('/dev/loop') ||
    srcLower.startsWith('/dev/zram') ||
    srcLower.startsWith('tmpfs') ||
    srcLower.startsWith('overlay')
  ) {
    return true;
  }

  if (
    mount === '/dev' ||
    mount.startsWith('/dev/') ||
    mount === '/proc' ||
    mount.startsWith('/proc/') ||
    mount === '/sys' ||
    mount.startsWith('/sys/') ||
    mount === '/run' ||
    mount.startsWith('/run/') ||
    mount.startsWith('/snap/') ||
    mount === '/boot/efi' ||
    mount.startsWith('/private/var/vm') ||
    mount === '/System/Volumes/VM' ||
    mount === '/System/Volumes/Preboot' ||
    mount === '/System/Volumes/Update' ||
    mount.startsWith('/System/Volumes/Update/') ||
    mount === '/System/Volumes/xarts' ||
    mount === '/System/Volumes/iSCPreboot' ||
    mount === '/System/Volumes/Hardware'
  ) {
    return true;
  }

  return false;
}

function inferPosixMountLabel(mount: string): string | undefined {
  if (mount === '/') return undefined;
  if (mount.startsWith('/Volumes/')) {
    const rest = mount.slice('/Volumes/'.length).trim();
    return rest || undefined;
  }
  if (mount.startsWith('/mnt/')) {
    const rest = mount.slice('/mnt/'.length).trim();
    return rest || undefined;
  }
  if (mount.startsWith('/media/')) {
    const parts = mount.slice('/media/'.length).split('/').filter(Boolean);
    return parts[parts.length - 1];
  }
  return undefined;
}

/**
 * Parse `df -kP` / `df -kPl` output on macOS and Linux, filtering out virtual/pseudo/loop/snap
 * mounts and deduplicating shared device sources (including macOS APFS container siblings).
 */
export function parsePosixDfOutput(
  rawOutput: string,
  platform: NodeJS.Platform = process.platform,
): DiskAggregate | null {
  const lines = rawOutput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return null;

  interface ParsedMountRow {
    source: string;
    totalKb: number;
    usedKb: number;
    availKb: number;
    mount: string;
  }

  const parsedRows: ParsedMountRow[] = [];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    // Handle macOS "map auto_home" lines cleanly by matching from the numeric columns
    const match = /^(.+?)\s+(\d+)\s+(\d+)\s+(\d+)\s+\d+%\s+(.+)$/.exec(line);
    if (!match) continue;

    const source = match[1].trim();
    const totalKb = Number.parseInt(match[2], 10);
    const usedKb = Number.parseInt(match[3], 10);
    const availKb = Number.parseInt(match[4], 10);
    const mount = match[5].trim();

    if (!Number.isFinite(totalKb) || totalKb <= 0) continue;
    if (isVirtualPosixFilesystem(source, mount)) continue;

    parsedRows.push({
      source,
      totalKb,
      usedKb: Number.isFinite(usedKb) ? Math.max(0, usedKb) : 0,
      availKb: Number.isFinite(availKb) ? Math.max(0, availKb) : 0,
      mount,
    });
  }

  if (parsedRows.length === 0) return null;

  // Prefer `/` first so deduplication keeps the canonical root mount on shared devices/APFS containers
  parsedRows.sort((a, b) => {
    if (a.mount === '/') return -1;
    if (b.mount === '/') return 1;
    return a.mount.localeCompare(b.mount);
  });

  const seenSources = new Set<string>();
  const seenApfsContainers = new Set<string>();
  const volumes: DiskVolume[] = [];
  let totalKbSum = 0;
  let usedKbSum = 0;

  for (const row of parsedRows) {
    if (seenSources.has(row.source)) continue;

    // On macOS, APFS volumes in the same container (e.g. /dev/disk3s1s1 at `/` and
    // /dev/disk3s5 at `/System/Volumes/Data`) report the same container size; avoid double-counting.
    if (platform === 'darwin') {
      const apfsMatch = /^(\/dev\/disk\d+)s\d+/.exec(row.source);
      if (apfsMatch) {
        const container = apfsMatch[1];
        if (seenApfsContainers.has(container) && row.mount.startsWith('/System/Volumes/')) {
          continue;
        }
        seenApfsContainers.add(container);
      }
    }

    seenSources.add(row.source);

    // On APFS macOS, `totalKb - availKb` better reflects real container usage than the read-only sealed root snapshot alone
    const effectiveUsedKb =
      platform === 'darwin' && row.mount === '/' && row.totalKb > row.availKb
        ? Math.max(row.usedKb, row.totalKb - row.availKb)
        : row.usedKb;

    const totalGb = Math.max(0.1, roundTo1(row.totalKb / KB_PER_GB));
    const usedGb = Math.min(totalGb, Math.max(0, roundTo1(effectiveUsedKb / KB_PER_GB)));
    const label = inferPosixMountLabel(row.mount);

    totalKbSum += row.totalKb;
    usedKbSum += Math.min(row.totalKb, effectiveUsedKb);

    volumes.push({
      mount: row.mount,
      ...(label ? { label } : {}),
      usedGb,
      totalGb,
    });
  }

  if (volumes.length === 0 || totalKbSum <= 0) return null;

  const aggTotalGb = Math.max(0.1, roundTo1(totalKbSum / KB_PER_GB));
  const aggUsedGb = Math.min(aggTotalGb, Math.max(0, roundTo1(usedKbSum / KB_PER_GB)));

  return {
    diskGb: [aggUsedGb, aggTotalGb],
    diskVolumes: volumes,
  };
}

function execFileSafe(
  command: string,
  args: string[],
  timeoutMs: number,
  env?: NodeJS.ProcessEnv,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    try {
      const child = execFile(
        command,
        args,
        {
          timeout: timeoutMs,
          windowsHide: true,
          maxBuffer: 512 * 1024,
          env: env ?? process.env,
        },
        (error, stdout, stderr) => {
          resolve({
            ok: !error,
            stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
            stderr: typeof stderr === 'string' ? stderr : String(stderr ?? ''),
          });
        },
      );
      child.on('error', () => resolve({ ok: false, stdout: '', stderr: '' }));
    } catch {
      resolve({ ok: false, stdout: '', stderr: '' });
    }
  });
}

/**
 * Sample all local fixed disks across Windows, macOS, and Linux, returning summed GB usage
 * and per-drive `DiskVolume[]`. Falls back safely to `fs.statfsSync` if shell probing fails.
 */
export async function sampleDiskVolumes(
  diskProbePath: string = process.cwd(),
  options: { timeoutMs?: number; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {},
): Promise<DiskAggregate> {
  const platform = options.platform ?? process.platform;
  const timeoutMs = options.timeoutMs ?? 4000;
  let result: DiskAggregate | null = null;

  if (platform === 'win32') {
    const psCmd =
      'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Select-Object DeviceID,VolumeName,Size,FreeSpace | ConvertTo-Json -Compress';
    const res = await execFileSafe(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', psCmd],
      timeoutMs,
      options.env,
    );
    if (res.ok && res.stdout.trim()) {
      result = parseWindowsLogicalDisksJson(res.stdout);
    }
  } else {
    const dfArgs = platform === 'darwin' ? ['-kPl'] : ['-kP'];
    const res = await execFileSafe('df', dfArgs, timeoutMs, options.env);
    if (res.ok && res.stdout.trim()) {
      result = parsePosixDfOutput(res.stdout, platform);
    }
  }

  const finalAggregate = result ?? sampleSingleDiskFallback(diskProbePath);
  cachedDiskAggregate = finalAggregate;
  return finalAggregate;
}

/**
 * Sample current host CPU, memory, disk, and uptime metrics synchronously.
 * Uses the most recent multi-disk aggregate when available, falling back to `fs.statfsSync`.
 */
export function sampleSystemMetrics(diskProbePath: string = process.cwd()): SystemMetrics {
  const totalMemGb = Math.max(0.1, roundTo1(os.totalmem() / BYTES_PER_GB));
  const usedMemGb = Math.min(
    totalMemGb,
    Math.max(0, roundTo1((os.totalmem() - os.freemem()) / BYTES_PER_GB)),
  );
  const diskAgg = cachedDiskAggregate ?? sampleSingleDiskFallback(diskProbePath);

  return {
    cpu: estimateCpuPercent(),
    mem: [usedMemGb, totalMemGb],
    disk: diskAgg.diskGb,
    diskVolumes: diskAgg.diskVolumes,
    uptime: formatUptime(os.uptime()),
  };
}

/**
 * Sample current host CPU, memory, multi-disk totals + per-drive volumes, and uptime asynchronously.
 */
export async function sampleSystemMetricsAsync(
  diskProbePath: string = process.cwd(),
  options: { timeoutMs?: number; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {},
): Promise<SystemMetrics> {
  const totalMemGb = Math.max(0.1, roundTo1(os.totalmem() / BYTES_PER_GB));
  const usedMemGb = Math.min(
    totalMemGb,
    Math.max(0, roundTo1((os.totalmem() - os.freemem()) / BYTES_PER_GB)),
  );
  const diskAgg = await sampleDiskVolumes(diskProbePath, options);

  return {
    cpu: estimateCpuPercent(),
    mem: [usedMemGb, totalMemGb],
    disk: diskAgg.diskGb,
    diskVolumes: diskAgg.diskVolumes,
    uptime: formatUptime(os.uptime()),
  };
}

const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/**
 * Safely query Tailscale IPv4 address using `tailscale ip -4` or `tailscale status --json`.
 * Returns `undefined` when Tailscale is not installed, stopped, or unavailable.
 */
export async function detectTailscaleIp(
  timeoutMs = 2000,
  env?: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  try {
    const ipRes = await execFileSafe('tailscale', ['ip', '-4'], timeoutMs, env);
    if (ipRes.ok && ipRes.stdout.trim()) {
      const firstLine = ipRes.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => IPV4_RE.test(line));
      if (firstLine) return firstLine;
    }

    const statusRes = await execFileSafe('tailscale', ['status', '--json'], timeoutMs, env);
    if (statusRes.ok && statusRes.stdout.trim()) {
      const parsed = JSON.parse(statusRes.stdout) as {
        TailscaleIPs?: unknown;
        Self?: { TailscaleIPs?: unknown };
      };
      const ips = Array.isArray(parsed.TailscaleIPs)
        ? parsed.TailscaleIPs
        : Array.isArray(parsed.Self?.TailscaleIPs)
          ? parsed.Self.TailscaleIPs
          : [];
      const ipv4 = ips.find((ip): ip is string => typeof ip === 'string' && IPV4_RE.test(ip.trim()));
      if (ipv4) return ipv4.trim();
    }
  } catch {
    // Safely optional
  }
  return undefined;
}

/**
 * Parse configured local repositories from explicit options or `DYNAMIC_WORKER_REPOS`.
 */
export function discoverLocalRepos(
  configuredRepos?: string[],
  env: NodeJS.ProcessEnv = process.env,
  fallbackCwd?: string,
): string[] {
  const rawList: string[] = [];

  if (configuredRepos && configuredRepos.length > 0) {
    rawList.push(...configuredRepos);
  } else if (env.DYNAMIC_WORKER_REPOS) {
    // Split on comma or semicolon (avoid splitting Windows drive colon `C:\`)
    const entries = env.DYNAMIC_WORKER_REPOS.split(/[,;]+/)
      .map((entry) => entry.trim())
      .filter(Boolean);
    rawList.push(...entries);
  } else if (fallbackCwd) {
    rawList.push(fallbackCwd);
  }

  const deduped = new Set<string>();
  for (const repo of rawList) {
    const resolved = path.resolve(repo);
    deduped.add(resolved);
  }
  return Array.from(deduped);
}

function defaultIconForOs(deviceOs: DeviceOs): DeviceIcon {
  if (deviceOs === 'macos') return 'server';
  if (deviceOs === 'windows') return 'monitor';
  return 'server';
}

function emptyCliMap(): Record<KnownCliName, CliDetectionResult> {
  const platform = process.platform;
  const entries = KNOWN_CLIS.map((name) => [
    name,
    {
      name,
      installed: false,
      authHint: '',
      platform,
    } satisfies CliDetectionResult,
  ]);
  return Object.fromEntries(entries) as Record<KnownCliName, CliDetectionResult>;
}

/**
 * Discover complete local worker capabilities, installed native AI CLIs & tools,
 * optional Tailscale IP, multi-disk host metrics, and configured repos.
 * Never throws on missing optional tooling.
 */
export async function discoverNodeCapabilities(
  options: CapabilitiesDiscoveryOptions = {},
): Promise<DiscoveredCapabilities> {
  const env = options.env ?? process.env;
  const deviceOs = detectDeviceOs();
  const hostname = os.hostname() || 'localhost';
  const defaultCwd = options.defaultCwd ?? env.DYNAMIC_WORKER_CWD ?? process.cwd();

  const [clis, cliAccounts, tailscaleIp, diskAggregate] = await Promise.all([
    detectAllClis({ timeoutMs: options.cliTimeoutMs ?? 2000, env }).catch(() => emptyCliMap()),
    options.skipCliAccounts
      ? Promise.resolve<CliAccountStatus[]>([])
      : // Each provider has its own default timeout: a cold start must not be reported as logged out.
        detectCliAccounts({
          ...(options.cliTimeoutMs !== undefined ? { timeoutMs: options.cliTimeoutMs } : {}),
          ...(options.env ? { env: options.env } : {}),
        }).catch(
          (): CliAccountStatus[] => [],
        ),
    options.skipTailscale
      ? Promise.resolve(undefined)
      : detectTailscaleIp(options.tailscaleTimeoutMs ?? 1500, env).catch(() => undefined),
    sampleDiskVolumes(defaultCwd, { timeoutMs: options.diskTimeoutMs ?? 4000, env }).catch(() =>
      sampleSingleDiskFallback(defaultCwd),
    ),
  ]);

  const installedTools: string[] = [];
  const cliProvidersSet = new Set<CliProviderKind>();
  const accountByProvider = new Map(cliAccounts.map((acc) => [acc.provider, acc]));

  for (const result of Object.values(clis)) {
    if (result.installed) {
      installedTools.push(result.name);
      if (result.providerKind) {
        const account = accountByProvider.get(result.providerKind);
        if (account) {
          if (account.authenticated) {
            cliProvidersSet.add(result.providerKind);
          }
        } else if (options.skipCliAccounts || result.providerKind === 'acp') {
          cliProvidersSet.add(result.providerKind);
        }
      }
    }
  }

  for (const account of cliAccounts) {
    if (
      account.installed &&
      account.authenticated &&
      (account.provider === 'claude' ||
        account.provider === 'codex' ||
        account.provider === 'antigravity' ||
        account.provider === 'acp')
    ) {
      cliProvidersSet.add(account.provider);
    }
  }

  // Add native shell tool tag
  if (deviceOs === 'windows') {
    installedTools.push('powershell');
  } else if (deviceOs === 'macos') {
    installedTools.push('zsh');
  } else {
    installedTools.push('bash');
  }

  const cliProviders = Array.from(cliProvidersSet);
  const capabilities = new Set<string>([
    'fs',
    'git',
    'exec',
    'terminal',
    `os:${deviceOs}`,
    `arch:${os.arch()}`,
  ]);

  if (clis.xcrun?.installed) {
    capabilities.add('xcode');
    capabilities.add('ios');
  }
  if (clis.docker?.installed) {
    capabilities.add('docker');
  }
  if (clis.adb?.installed) {
    capabilities.add('android');
  }
  if (clis.gh?.installed) {
    capabilities.add('github');
  }
  if (tailscaleIp) {
    capabilities.add('tailscale');
  }
  for (const provider of cliProviders) {
    capabilities.add(`cli:${provider}`);
  }

  const metrics = sampleSystemMetrics(defaultCwd);
  const repos = discoverLocalRepos(options.repos, env, defaultCwd);

  const workerId = sanitizeWorkerId(
    options.workerId ?? env.DYNAMIC_WORKER_ID ?? hostname,
  );
  const workerName = options.workerName ?? env.DYNAMIC_WORKER_NAME ?? hostname;

  const device = DeviceNodeSchema.parse({
    id: workerId,
    name: workerName,
    role: options.role ?? 'Worker',
    icon: options.icon ?? defaultIconForOs(deviceOs),
    os: deviceOs,
    osVersion: os.release(),
    arch: os.arch(),
    status: 'online',
    tailscaleIp: tailscaleIp ?? '127.0.0.1',
    latency: options.latency ?? '1ms',
    cpu: metrics.cpu,
    mem: metrics.mem,
    disk: diskAggregate.diskGb,
    diskVolumes: diskAggregate.diskVolumes,
    capabilities: Array.from(capabilities),
    tools: Array.from(new Set(installedTools)),
    cliProviders,
    cliAccounts,
    repos,
    uptime: metrics.uptime,
  });

  return {
    device,
    clis,
    cliAccounts,
    tailscaleIp,
    hostname,
  };
}
