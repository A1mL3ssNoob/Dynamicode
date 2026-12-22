import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CliAccountStatusSchema,
  type CliAccountStatus,
  type CliProviderKind,
} from '@dynamic/protocol';

export const KNOWN_CLIS = [
  'claude',
  'codex',
  'antigravity',
  'opencode',
  'gh',
  'git',
  'docker',
  'adb',
  'xcrun',
  'tailscale',
] as const;

export type KnownCliName = (typeof KNOWN_CLIS)[number];
export type CodingAgentProvider = 'claude' | 'codex' | 'antigravity';
export type DetectableAuthProvider = 'claude' | 'codex' | 'antigravity' | 'github';

export interface CliDetectionResult {
  name: string;
  installed: boolean;
  binaryPath?: string;
  version?: string;
  authHint: string;
  providerKind?: CliProviderKind;
  platform: NodeJS.Platform;
}

export interface CliDetectOptions {
  timeoutMs?: number;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Bypass the 5-minute TTL detection cache */
  forceRefresh?: boolean;
}

export interface CodingAgentUpdateOptions extends CliDetectOptions {
  /** Override update command timeout in ms (default: 120_000) */
  updateTimeoutMs?: number;
}

export interface CodingAgentUpdateResult {
  ok: boolean;
  provider: CodingAgentProvider;
  command: string;
  previousVersion?: string;
  newVersion?: string;
  stdout: string;
  stderr: string;
  error?: string;
  accountStatus?: CliAccountStatus;
}

interface CliSpec {
  binaryAlias?: string;
  providerKind?: CliProviderKind;
  versionArgs: string[];
  authHint: string;
  configPaths?: (home: string) => string[];
  configuredHint?: string;
  windowsFallbackPaths?: (home: string) => string[];
}

const CLI_SPECS: Record<string, CliSpec> = {
  claude: {
    providerKind: 'claude',
    versionArgs: ['--version'],
    authHint: '运行 `claude` 并按提示登录官方 Claude 订阅账号',
    configPaths: (home) => [path.join(home, '.claude'), path.join(home, '.claude.json')],
    configuredHint: '已检测到本地 Claude 配置目录（使用本机官方订阅鉴权）',
  },
  codex: {
    providerKind: 'codex',
    versionArgs: ['--version'],
    authHint: '运行 `codex login` 登录官方 ChatGPT/OpenAI 订阅账号',
    configPaths: (home) => [path.join(home, '.codex')],
    configuredHint: '已检测到本地 Codex 配置目录（使用本机官方订阅鉴权）',
  },
  antigravity: {
    binaryAlias: 'agy',
    providerKind: 'antigravity',
    versionArgs: ['--version'],
    authHint: '运行 `agy login` 登录官方 Antigravity 账号',
    configPaths: (home) => [path.join(home, '.mirasim', 'agents', 'antigravity')],
    configuredHint: '已检测到本地 Antigravity CLI 目录（使用本机官方账号鉴权）',
    windowsFallbackPaths: (home) => [
      path.join(home, '.mirasim', 'agents', 'antigravity', 'current', 'bin', 'agy.EXE'),
      path.join(home, '.mirasim', 'agents', 'antigravity', 'current', 'bin', 'agy.exe'),
    ],
  },
  agy: {
    binaryAlias: 'agy',
    providerKind: 'antigravity',
    versionArgs: ['--version'],
    authHint: '运行 `agy login` 登录官方 Antigravity 账号',
    configPaths: (home) => [path.join(home, '.mirasim', 'agents', 'antigravity')],
    configuredHint: '已检测到本地 Antigravity CLI 目录（使用本机官方账号鉴权）',
    windowsFallbackPaths: (home) => [
      path.join(home, '.mirasim', 'agents', 'antigravity', 'current', 'bin', 'agy.EXE'),
      path.join(home, '.mirasim', 'agents', 'antigravity', 'current', 'bin', 'agy.exe'),
    ],
  },
  opencode: {
    providerKind: 'acp',
    versionArgs: ['--version'],
    authHint: '运行 `opencode auth login` 配置官方模型提供方（通过标准 ACP 协议通信）',
    configPaths: (home) => [
      path.join(home, '.config', 'opencode'),
      path.join(home, '.local', 'share', 'opencode'),
    ],
    configuredHint: '已检测到本地 OpenCode 配置目录（支持标准 ACP 协议）',
  },
  gh: {
    versionArgs: ['--version'],
    authHint: '运行 `gh auth login` 登录 GitHub CLI',
    configPaths: (home) => [
      path.join(home, '.config', 'gh', 'hosts.yml'),
      path.join(home, 'AppData', 'Roaming', 'GitHub CLI', 'hosts.yml'),
    ],
    configuredHint: '已检测到本地 GitHub CLI 认证配置',
  },
  git: {
    versionArgs: ['--version'],
    authHint: '使用本机 Git 凭证助手（git credential）',
  },
  docker: {
    versionArgs: ['--version'],
    authHint: '确保 Docker Desktop / Docker Engine 守护进程已启动',
  },
  adb: {
    versionArgs: ['version'],
    authHint: '开启 Android 设备 USB 调试后运行 `adb devices` 确认授权',
  },
  xcrun: {
    versionArgs: ['--version'],
    authHint: '仅 macOS 可用，需安装 Xcode Command Line Tools (`xcode-select --install`)',
  },
  tailscale: {
    versionArgs: ['version'],
    authHint: '运行 `tailscale up` 登录 Tailscale 组网',
  },
};

const DEFAULT_TIMEOUT_MS = 2500;
const CLI_DETECT_CACHE_TTL_MS = 5 * 60_000;

const cliDetectCache = new Map<string, { result: CliDetectionResult; expiresAt: number }>();
const cliDetectInFlight = new Map<string, Promise<CliDetectionResult>>();

function getCliCacheKey(name: string): string {
  const pathEnv = process.env.PATH ?? process.env.Path ?? '';
  return `${name}\0${pathEnv}`;
}

/**
 * Clear cached `detectCli` results (either for a single CLI name or the entire cache).
 */
export function invalidateCliCache(name?: string): void {
  if (!name) {
    cliDetectCache.clear();
    return;
  }
  const prefix = `${name}\0`;
  for (const key of Array.from(cliDetectCache.keys())) {
    if (key.startsWith(prefix)) {
      cliDetectCache.delete(key);
    }
  }
}

function runExecFileSafe(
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
          maxBuffer: 1024 * 1024,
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
      child.on('error', () => {
        resolve({ ok: false, stdout: '', stderr: '' });
      });
    } catch {
      resolve({ ok: false, stdout: '', stderr: '' });
    }
  });
}

function pickPreferredWindowsBinary(candidates: string[]): string | undefined {
  const cleaned = candidates
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (cleaned.length === 0) return undefined;

  const rank = (filePath: string): number => {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.exe') return 0;
    if (ext === '.cmd') return 1;
    if (ext === '.bat') return 2;
    if (ext === '.com') return 3;
    if (ext === '.ps1') return 4;
    return 5;
  };

  return cleaned.slice().sort((a, b) => rank(a) - rank(b))[0];
}

export async function resolveBinaryPath(
  name: string,
  options: CliDetectOptions = {},
): Promise<string | undefined> {
  const platform = options.platform ?? process.platform;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  if (!name.trim()) return undefined;

  if (path.isAbsolute(name)) {
    return fs.existsSync(name) ? name : undefined;
  }

  const spec = CLI_SPECS[name];
  const lookupName = spec?.binaryAlias ?? name;

  if (platform === 'win32') {
    const res = await runExecFileSafe('where.exe', [lookupName], timeoutMs, options.env);
    if (res.ok && res.stdout.trim()) {
      const lines = res.stdout.split(/\r?\n/);
      const found = pickPreferredWindowsBinary(lines);
      if (found) return found;
    }

    if (spec?.windowsFallbackPaths) {
      const home = options.env?.USERPROFILE ?? os.homedir();
      for (const candidate of spec.windowsFallbackPaths(home)) {
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
    }
    return undefined;
  }

  const res = await runExecFileSafe('which', [lookupName], timeoutMs, options.env);
  if (!res.ok || !res.stdout.trim()) return undefined;
  const first = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  return first;
}

export function extractVersionString(rawOutput: string): string | undefined {
  const lines = rawOutput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return undefined;

  for (const line of lines) {
    const semver = line.match(/\b\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?\b/);
    if (semver) {
      return semver[0];
    }
  }
  return lines[0].slice(0, 80);
}

async function runBinarySafe(
  binaryPath: string,
  args: string[],
  timeoutMs: number,
  platform: NodeJS.Platform,
  env?: NodeJS.ProcessEnv,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  const ext = path.extname(binaryPath).toLowerCase();
  if (platform === 'win32' && (ext === '.cmd' || ext === '.bat')) {
    const comspec = env?.ComSpec ?? process.env.ComSpec ?? 'cmd.exe';
    return runExecFileSafe(comspec, ['/d', '/s', '/c', binaryPath, ...args], timeoutMs, env);
  }
  return runExecFileSafe(binaryPath, args, timeoutMs, env);
}

async function probeVersion(
  binaryPath: string,
  versionArgs: string[],
  timeoutMs: number,
  platform: NodeJS.Platform,
  env?: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  const res = await runBinarySafe(binaryPath, versionArgs, timeoutMs, platform, env);
  const combined = `${res.stdout}\n${res.stderr}`.trim();
  return combined ? extractVersionString(combined) : undefined;
}

function buildAuthHint(name: string, installed: boolean): string {
  const spec = CLI_SPECS[name];
  if (!spec) {
    return installed ? `已安装 ${name}` : `未检测到 ${name}，请先在系统 PATH 中安装`;
  }
  if (!installed) {
    return spec.authHint;
  }
  if (spec.configPaths && spec.configuredHint) {
    try {
      const home = os.homedir();
      const hasConfig = spec.configPaths(home).some((p) => fs.existsSync(p));
      if (hasConfig) {
        return spec.configuredHint;
      }
    } catch {
      // Ignore fs/homedir inspection errors safely
    }
  }
  return spec.authHint;
}

/**
 * Find a CLI's executable without launching it. Launching a large CLI just to read its version
 * can take seconds on a cold disk, so turns use this instead of `detectCli`.
 */
export async function locateCli(name: string): Promise<string | undefined> {
  const cached = cliDetectCache.get(getCliCacheKey(name));
  if (cached?.result.binaryPath && fs.existsSync(cached.result.binaryPath)) {
    return cached.result.binaryPath;
  }
  return resolveBinaryPath(name);
}

export async function detectCli(
  name: string,
  options: CliDetectOptions = {},
): Promise<CliDetectionResult> {
  const canUseCache =
    options.env === undefined && options.platform === undefined && options.forceRefresh !== true;
  if (!canUseCache) return runCliDetection(name, options, false);

  const cacheKey = getCliCacheKey(name);
  const cached = cliDetectCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { ...cached.result };
  }

  let pending = cliDetectInFlight.get(cacheKey);
  if (!pending) {
    pending = runCliDetection(name, options, true).finally(() => {
      cliDetectInFlight.delete(cacheKey);
    });
    cliDetectInFlight.set(cacheKey, pending);
  }
  return { ...(await pending) };
}

async function runCliDetection(
  name: string,
  options: CliDetectOptions,
  canUseCache: boolean,
): Promise<CliDetectionResult> {
  const platform = options.platform ?? process.platform;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const spec = CLI_SPECS[name];
  const cacheKey = canUseCache ? getCliCacheKey(name) : '';

  const cacheAndReturn = (result: CliDetectionResult): CliDetectionResult => {
    if (canUseCache) {
      cliDetectCache.set(cacheKey, {
        result: { ...result },
        expiresAt: Date.now() + CLI_DETECT_CACHE_TTL_MS,
      });
    }
    return result;
  };

  if (name === 'xcrun' && platform !== 'darwin') {
    return cacheAndReturn({
      name,
      installed: false,
      authHint: spec.authHint,
      providerKind: spec.providerKind,
      platform,
    });
  }

  const binaryPath = await resolveBinaryPath(name, options);
  if (!binaryPath) {
    return cacheAndReturn({
      name,
      installed: false,
      authHint: buildAuthHint(name, false),
      providerKind: spec?.providerKind,
      platform,
    });
  }

  const versionArgs = spec?.versionArgs ?? ['--version'];
  const version = await probeVersion(binaryPath, versionArgs, timeoutMs, platform, options.env);

  return cacheAndReturn({
    name,
    installed: true,
    binaryPath,
    version,
    authHint: buildAuthHint(name, true),
    providerKind: spec?.providerKind,
    platform,
  });
}

export async function detectAllClis(
  options: CliDetectOptions = {},
): Promise<Record<KnownCliName, CliDetectionResult>> {
  const results = await Promise.all(
    KNOWN_CLIS.map(async (cli) => [cli, await detectCli(cli, options)] as const),
  );
  return Object.fromEntries(results) as Record<KnownCliName, CliDetectionResult>;
}

export async function detectProviderClis(
  options: CliDetectOptions = {},
): Promise<CliDetectionResult[]> {
  const providers: KnownCliName[] = ['claude', 'codex', 'antigravity', 'opencode'];
  return Promise.all(providers.map((name) => detectCli(name, options)));
}

export interface ParsedAuthProbe {
  authenticated: boolean;
  accountLabel?: string;
  planTier?: string;
  error?: string;
}

/**
 * Pure parser for `claude auth status` JSON output.
 */
export function parseClaudeAuthStatusOutput(stdout: string, stderr = ''): ParsedAuthProbe {
  const raw = stdout.trim();
  if (!raw) {
    return {
      authenticated: false,
      error: stderr.trim() || 'claude auth status 未返回有效信息',
    };
  }

  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) {
    return {
      authenticated: false,
      error: raw.slice(0, 160),
    };
  }

  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
    const loggedIn = Boolean(parsed.loggedIn);
    const email =
      typeof parsed.email === 'string' && parsed.email.trim() ? parsed.email.trim() : undefined;
    const orgName =
      typeof parsed.orgName === 'string' && parsed.orgName.trim()
        ? parsed.orgName.trim()
        : undefined;
    const planTier =
      (typeof parsed.planTier === 'string' && parsed.planTier.trim()
        ? parsed.planTier.trim()
        : undefined) ??
      (typeof parsed.subscriptionType === 'string' && parsed.subscriptionType.trim()
        ? parsed.subscriptionType.trim()
        : undefined);

    return {
      authenticated: loggedIn,
      accountLabel: email ?? orgName,
      planTier,
      error: loggedIn ? undefined : 'Claude CLI 尚未登录（请运行 claude 登录）',
    };
  } catch (err) {
    return {
      authenticated: false,
      error: err instanceof Error ? err.message : '解析 claude auth status 失败',
    };
  }
}

/**
 * Pure parser for `gh auth status` output.
 */
export function parseGhAuthStatusOutput(
  stdout: string,
  stderr: string,
  ok: boolean,
): ParsedAuthProbe {
  const combined = `${stdout}\n${stderr}`.trim();
  const match = combined.match(/Logged in to [^\s]+ account\s+([^\s(]+)/i);
  const accountLabel = match?.[1]?.trim();

  if (ok && (accountLabel || /Logged in to/i.test(combined))) {
    return {
      authenticated: true,
      accountLabel,
    };
  }

  return {
    authenticated: false,
    accountLabel,
    error: combined
      ? combined.split(/\r?\n/)[0].slice(0, 160)
      : 'GitHub CLI 未登录（请运行 gh auth login）',
  };
}

/**
 * Pure parser for `codex login status` / `codex auth status` output.
 */
export function parseCodexAuthStatusOutput(
  stdout: string,
  stderr: string,
  ok: boolean,
): ParsedAuthProbe {
  const combined = `${stdout}\n${stderr}`.trim();
  if (!combined) {
    return {
      authenticated: false,
      error: 'Codex CLI 未登录（请运行 codex login）',
    };
  }

  const start = combined.indexOf('{');
  const end = combined.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(combined.slice(start, end + 1)) as Record<string, unknown>;
      const loggedIn = Boolean(parsed.loggedIn ?? parsed.authenticated);
      const email =
        typeof parsed.email === 'string' && parsed.email.trim()
          ? parsed.email.trim()
          : typeof parsed.account === 'string' && parsed.account.trim()
            ? parsed.account.trim()
            : undefined;
      const planTier =
        typeof parsed.plan === 'string' && parsed.plan.trim()
          ? parsed.plan.trim()
          : typeof parsed.planTier === 'string' && parsed.planTier.trim()
            ? parsed.planTier.trim()
            : undefined;
      return {
        authenticated: loggedIn,
        accountLabel: email,
        planTier,
        error: loggedIn ? undefined : 'Codex CLI 未登录（请运行 codex login）',
      };
    } catch {
      // Fall through to text parsing
    }
  }

  const lower = combined.toLowerCase();
  const explicitlyNotLoggedIn =
    lower.includes('not logged in') ||
    lower.includes('unauthenticated') ||
    lower.includes('logged out') ||
    lower.includes('no credentials');
  const explicitlyLoggedIn =
    !explicitlyNotLoggedIn &&
    (lower.includes('logged in') || lower.includes('authenticated'));

  const emailMatch = combined.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  const authenticated = ok && explicitlyLoggedIn;

  return {
    authenticated,
    accountLabel: emailMatch?.[0],
    error: authenticated ? undefined : combined.split(/\r?\n/)[0].slice(0, 160),
  };
}

/**
 * Pure parser for `agy login --status` output.
 * Official `agy login --status` exits 0 when signed in and 1 otherwise.
 */
export function parseAntigravityAuthStatusOutput(
  stdout: string,
  stderr: string,
  ok: boolean,
): ParsedAuthProbe {
  const combined = `${stdout}\n${stderr}`.trim();

  const start = combined.indexOf('{');
  const end = combined.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(combined.slice(start, end + 1)) as Record<string, unknown>;
      const loggedIn = Boolean(parsed.loggedIn ?? parsed.authenticated ?? parsed.signedIn ?? ok);
      const email =
        typeof parsed.email === 'string' && parsed.email.trim()
          ? parsed.email.trim()
          : typeof parsed.account === 'string' && parsed.account.trim()
            ? parsed.account.trim()
            : undefined;
      const planTier =
        typeof parsed.plan === 'string' && parsed.plan.trim()
          ? parsed.plan.trim()
          : typeof parsed.tier === 'string' && parsed.tier.trim()
            ? parsed.tier.trim()
            : undefined;
      return {
        authenticated: loggedIn,
        accountLabel: email,
        planTier,
        error: loggedIn ? undefined : 'Antigravity CLI 未登录（请运行 agy login）',
      };
    } catch {
      // Fall through to text parsing
    }
  }

  const lower = combined.toLowerCase();
  const explicitlyNotSignedIn =
    lower.includes('not signed in') ||
    lower.includes('not logged in') ||
    lower.includes('please sign in') ||
    lower.includes('unauthenticated');

  const emailMatch = combined.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  const signedInAsMatch = combined.match(/(?:signed in|logged in)\s+(?:as\s+)?([^\s(,;]+)/i);
  const accountLabel = emailMatch?.[0] ?? signedInAsMatch?.[1];
  const authenticated = ok && !explicitlyNotSignedIn;

  return {
    authenticated,
    accountLabel,
    error: authenticated
      ? undefined
      : combined
        ? combined.split(/\r?\n/)[0].slice(0, 160)
        : 'Antigravity CLI 未登录（请运行 agy login）',
  };
}

async function probeClaudeAccount(
  options: CliDetectOptions,
  checkedAt: string,
): Promise<CliAccountStatus> {
  const platform = options.platform ?? process.platform;
  const detected = await detectCli('claude', options);
  if (!detected.installed || !detected.binaryPath) {
    return CliAccountStatusSchema.parse({
      provider: 'claude',
      cliName: 'claude',
      installed: false,
      authenticated: false,
      checkedAt,
    });
  }

  const authTimeout = Math.min(5000, Math.max(options.timeoutMs ?? 0, 4500));
  const res = await runBinarySafe(
    detected.binaryPath,
    ['auth', 'status'],
    authTimeout,
    platform,
    options.env,
  );
  const parsed = parseClaudeAuthStatusOutput(res.stdout, res.stderr);

  return CliAccountStatusSchema.parse({
    provider: 'claude',
    cliName: 'claude',
    installed: true,
    authenticated: parsed.authenticated,
    accountLabel: parsed.accountLabel,
    planTier: parsed.planTier,
    version: detected.version,
    binaryPath: detected.binaryPath,
    checkedAt,
    error: parsed.error,
  });
}

async function probeGhAccount(
  options: CliDetectOptions,
  checkedAt: string,
): Promise<CliAccountStatus> {
  const platform = options.platform ?? process.platform;
  const detected = await detectCli('gh', options);
  if (!detected.installed || !detected.binaryPath) {
    return CliAccountStatusSchema.parse({
      provider: 'github',
      cliName: 'gh',
      installed: false,
      authenticated: false,
      checkedAt,
    });
  }

  const authTimeout = Math.min(5000, Math.max(options.timeoutMs ?? 0, 4500));
  const res = await runBinarySafe(
    detected.binaryPath,
    ['auth', 'status'],
    authTimeout,
    platform,
    options.env,
  );
  const parsed = parseGhAuthStatusOutput(res.stdout, res.stderr, res.ok);

  return CliAccountStatusSchema.parse({
    provider: 'github',
    cliName: 'gh',
    installed: true,
    authenticated: parsed.authenticated,
    accountLabel: parsed.accountLabel,
    version: detected.version,
    binaryPath: detected.binaryPath,
    checkedAt,
    error: parsed.error,
  });
}

async function probeCodexAccount(
  options: CliDetectOptions,
  checkedAt: string,
): Promise<CliAccountStatus> {
  const platform = options.platform ?? process.platform;
  const detected = await detectCli('codex', options);
  if (!detected.installed || !detected.binaryPath) {
    return CliAccountStatusSchema.parse({
      provider: 'codex',
      cliName: 'codex',
      installed: false,
      authenticated: false,
      checkedAt,
    });
  }

  const authTimeout = Math.min(5000, Math.max(options.timeoutMs ?? 0, 4000));
  let res = await runBinarySafe(
    detected.binaryPath,
    ['login', 'status'],
    authTimeout,
    platform,
    options.env,
  );
  if (!res.ok && /unknown|unrecognized|invalid/i.test(`${res.stdout}\n${res.stderr}`)) {
    res = await runBinarySafe(
      detected.binaryPath,
      ['auth', 'status'],
      authTimeout,
      platform,
      options.env,
    );
  }
  const parsed = parseCodexAuthStatusOutput(res.stdout, res.stderr, res.ok);

  return CliAccountStatusSchema.parse({
    provider: 'codex',
    cliName: 'codex',
    installed: true,
    authenticated: parsed.authenticated,
    accountLabel: parsed.accountLabel,
    planTier: parsed.planTier,
    version: detected.version,
    binaryPath: detected.binaryPath,
    checkedAt,
    error: parsed.error,
  });
}

async function probeAntigravityAccount(
  options: CliDetectOptions,
  checkedAt: string,
): Promise<CliAccountStatus> {
  const platform = options.platform ?? process.platform;
  const detected = await detectCli('antigravity', options);
  if (!detected.installed || !detected.binaryPath) {
    return CliAccountStatusSchema.parse({
      provider: 'antigravity',
      cliName: 'agy',
      installed: false,
      authenticated: false,
      checkedAt,
    });
  }

  const authTimeout =
    typeof options.timeoutMs === 'number' ? Math.max(1000, options.timeoutMs) : 25_000;
  const res = await runBinarySafe(
    detected.binaryPath,
    ['login', '--status'],
    authTimeout,
    platform,
    options.env,
  );
  const parsed = parseAntigravityAuthStatusOutput(res.stdout, res.stderr, res.ok);

  return CliAccountStatusSchema.parse({
    provider: 'antigravity',
    cliName: 'agy',
    installed: true,
    authenticated: parsed.authenticated,
    accountLabel: parsed.accountLabel,
    planTier: parsed.planTier,
    version: detected.version,
    binaryPath: detected.binaryPath,
    checkedAt,
    error: parsed.error,
  });
}

/**
 * Probe real authentication status for a single official CLI provider.
 */
export async function detectCliAuth(
  provider: DetectableAuthProvider,
  options: CliDetectOptions = {},
): Promise<CliAccountStatus> {
  const checkedAt = new Date().toISOString();
  switch (provider) {
    case 'claude':
      return probeClaudeAccount(options, checkedAt);
    case 'codex':
      return probeCodexAccount(options, checkedAt);
    case 'antigravity':
      return probeAntigravityAccount(options, checkedAt);
    case 'github':
      return probeGhAccount(options, checkedAt);
  }
}

/**
 * Probe real local authentication status for official CLIs (`claude`, `codex`, `antigravity`, `gh`).
 * Never throws; always returns honest, live-probed CliAccountStatus entries.
 */
export async function detectCliAccounts(
  options: CliDetectOptions = {},
): Promise<CliAccountStatus[]> {
  // The bundled Hub and Worker both ask at startup: share one probe instead of launching twice.
  if (Object.keys(options).length > 0) return probeAllAccounts(options);
  accountsInFlight ??= probeAllAccounts(options).finally(() => {
    accountsInFlight = undefined;
  });
  return structuredClone(await accountsInFlight);
}

let accountsInFlight: Promise<CliAccountStatus[]> | undefined;

async function probeAllAccounts(options: CliDetectOptions): Promise<CliAccountStatus[]> {
  const checkedAt = new Date().toISOString();
  return Promise.all([
    probeClaudeAccount(options, checkedAt),
    probeCodexAccount(options, checkedAt),
    probeAntigravityAccount(options, checkedAt),
    probeGhAccount(options, checkedAt),
  ]);
}

/**
 * Run the official in-app CLI update command for a supported Coding Agent CLI
 * (`claude update`, `npm update -g @openai/codex`, `agy update`) with a 120s timeout,
 * then re-probe `detectCliAuth(provider)` to return real previous vs new version.
 */
export async function updateCodingAgentCli(
  provider: CodingAgentProvider,
  options: CodingAgentUpdateOptions = {},
): Promise<CodingAgentUpdateResult> {
  const platform = options.platform ?? process.platform;
  const updateTimeoutMs = options.updateTimeoutMs ?? 120_000;
  const before = await detectCliAuth(provider, options);
  const previousVersion = before.version;

  let binaryToRun: string | undefined;
  let args: string[];
  let command: string;

  if (provider === 'claude') {
    command = 'claude update';
    binaryToRun = before.binaryPath ?? (await resolveBinaryPath('claude', options));
    args = ['update'];
  } else if (provider === 'antigravity') {
    command = 'agy update';
    binaryToRun = before.binaryPath ?? (await resolveBinaryPath('antigravity', options));
    args = ['update'];
  } else {
    command = 'npm update -g @openai/codex';
    binaryToRun = await resolveBinaryPath('npm', options);
    args = ['update', '-g', '@openai/codex'];
  }

  if (!binaryToRun) {
    const label = provider === 'codex' ? 'npm' : provider === 'antigravity' ? 'agy' : 'claude';
    return {
      ok: false,
      provider,
      command,
      previousVersion,
      newVersion: previousVersion,
      stdout: '',
      stderr: '',
      error: `未找到 ${label} 可执行文件，请先在系统 PATH 中安装`,
      accountStatus: before,
    };
  }

  const run = await runBinarySafe(binaryToRun, args, updateTimeoutMs, platform, options.env);
  invalidateCliCache(provider);
  if (provider === 'antigravity') {
    invalidateCliCache('agy');
  }
  const after = await detectCliAuth(provider, { ...options, forceRefresh: true });

  return {
    ok: run.ok,
    provider,
    command,
    previousVersion,
    newVersion: after.version,
    stdout: run.stdout.trim(),
    stderr: run.stderr.trim(),
    error: run.ok
      ? undefined
      : (run.stderr.trim() || run.stdout.trim() || `${command} 执行失败`),
    accountStatus: after,
  };
}
