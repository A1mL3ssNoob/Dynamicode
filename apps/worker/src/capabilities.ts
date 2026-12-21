import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  detectAllClis,
  detectCliAccounts,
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
} from '@dynamic/protocol';

export interface SystemMetrics {
  cpu: number;
  mem: [number, number];
  disk: [number, number];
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

    // Fallback / Windows: ratio of busy ticks vs total ticks across cores
    let busy = 0;
    let total = 0;
    for (const cpu of cpus) {
      const t = cpu.times;
      const coreTotal = t.user + t.nice + t.sys + t.idle + t.irq;
      busy += coreTotal - t.idle;
      total += coreTotal;
    }
    if (total <= 0) return 0;
    return Math.min(100, Math.max(0, Math.round((busy / total) * 100)));
  } catch {
    return 0;
  }
}

function sampleDiskGb(targetPath: string): [number, number] {
  try {
    if (typeof fs.statfsSync === 'function') {
      const stat = fs.statfsSync(targetPath);
      const blockSize = Number(stat.bsize || 4096);
      const totalBytes = Number(stat.blocks) * blockSize;
      const freeBytes = Number(stat.bavail ?? stat.bfree) * blockSize;
      if (Number.isFinite(totalBytes) && totalBytes > 0) {
        const gb = 1024 ** 3;
        const totalGb = Math.max(0.1, roundTo1(totalBytes / gb));
        const usedGb = Math.min(totalGb, Math.max(0, roundTo1((totalBytes - freeBytes) / gb)));
        return [usedGb, totalGb];
      }
    }
  } catch {
    // Ignore disk stat failures safely
  }
  return [0, 1];
}

/**
 * Sample current host CPU, memory, disk, and uptime metrics safely.
 */
export function sampleSystemMetrics(diskProbePath: string = process.cwd()): SystemMetrics {
  const gb = 1024 ** 3;
  const totalMemGb = Math.max(0.1, roundTo1(os.totalmem() / gb));
  const usedMemGb = Math.min(totalMemGb, Math.max(0, roundTo1((os.totalmem() - os.freemem()) / gb)));
  const disk = sampleDiskGb(diskProbePath);

  return {
    cpu: estimateCpuPercent(),
    mem: [usedMemGb, totalMemGb],
    disk,
    uptime: formatUptime(os.uptime()),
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
  const make = (name: KnownCliName, providerKind?: CliProviderKind): CliDetectionResult => ({
    name,
    installed: false,
    authHint: '',
    providerKind,
    platform,
  });

  return {
    claude: make('claude', 'claude'),
    codex: make('codex', 'codex'),
    gemini: make('gemini', 'gemini'),
    opencode: make('opencode', 'acp'),
    gh: make('gh'),
    git: make('git'),
    docker: make('docker'),
    adb: make('adb'),
    xcrun: make('xcrun'),
    tailscale: make('tailscale'),
  };
}

/**
 * Discover complete local worker capabilities, installed native AI CLIs & tools,
 * optional Tailscale IP, host metrics, and configured repos.
 * Never throws on missing optional tooling.
 */
export async function discoverNodeCapabilities(
  options: CapabilitiesDiscoveryOptions = {},
): Promise<DiscoveredCapabilities> {
  const env = options.env ?? process.env;
  const deviceOs = detectDeviceOs();
  const hostname = os.hostname() || 'localhost';
  const defaultCwd = options.defaultCwd ?? env.DYNAMIC_WORKER_CWD ?? process.cwd();

  const [clis, cliAccounts, tailscaleIp] = await Promise.all([
    detectAllClis({ timeoutMs: options.cliTimeoutMs ?? 2000, env }).catch(() => emptyCliMap()),
    options.skipCliAccounts
      ? Promise.resolve<CliAccountStatus[]>([])
      : detectCliAccounts({ timeoutMs: options.cliTimeoutMs ?? 3000, env }).catch(
          (): CliAccountStatus[] => [],
        ),
    options.skipTailscale
      ? Promise.resolve(undefined)
      : detectTailscaleIp(options.tailscaleTimeoutMs ?? 1500, env).catch(() => undefined),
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
        account.provider === 'gemini' ||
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
    disk: metrics.disk,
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
