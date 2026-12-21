import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CliProviderKind } from '@dynamic/protocol';

export const KNOWN_CLIS = [
  'claude',
  'codex',
  'gemini',
  'opencode',
  'gh',
  'git',
  'docker',
  'adb',
  'xcrun',
  'tailscale',
] as const;

export type KnownCliName = (typeof KNOWN_CLIS)[number];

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
}

interface CliSpec {
  providerKind?: CliProviderKind;
  versionArgs: string[];
  authHint: string;
  configPaths?: (home: string) => string[];
  configuredHint?: string;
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
  gemini: {
    providerKind: 'gemini',
    versionArgs: ['--version'],
    authHint: '运行 `gemini` 并按提示登录 Google 账号',
    configPaths: (home) => [path.join(home, '.gemini')],
    configuredHint: '已检测到本地 Gemini 配置目录（使用本机官方账号鉴权）',
  },
  opencode: {
    providerKind: 'acp',
    versionArgs: ['--version'],
    authHint: '运行 `opencode auth login` 配置官方模型提供方（通过标准 ACP 协议通信）',
    configPaths: (home) => [path.join(home, '.config', 'opencode'), path.join(home, '.local', 'share', 'opencode')],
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
          maxBuffer: 256 * 1024,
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

  if (platform === 'win32') {
    const res = await runExecFileSafe('where.exe', [name], timeoutMs, options.env);
    if (!res.ok || !res.stdout.trim()) return undefined;
    const lines = res.stdout.split(/\r?\n/);
    return pickPreferredWindowsBinary(lines);
  }

  const res = await runExecFileSafe('which', [name], timeoutMs, options.env);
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

async function probeVersion(
  binaryPath: string,
  versionArgs: string[],
  timeoutMs: number,
  platform: NodeJS.Platform,
  env?: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  const ext = path.extname(binaryPath).toLowerCase();
  if (platform === 'win32' && (ext === '.cmd' || ext === '.bat')) {
    const comspec = env?.ComSpec ?? process.env.ComSpec ?? 'cmd.exe';
    const res = await runExecFileSafe(
      comspec,
      ['/d', '/s', '/c', binaryPath, ...versionArgs],
      timeoutMs,
      env,
    );
    const combined = `${res.stdout}\n${res.stderr}`.trim();
    return combined ? extractVersionString(combined) : undefined;
  }

  const res = await runExecFileSafe(binaryPath, versionArgs, timeoutMs, env);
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

export async function detectCli(
  name: string,
  options: CliDetectOptions = {},
): Promise<CliDetectionResult> {
  const platform = options.platform ?? process.platform;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const spec = CLI_SPECS[name];

  if (name === 'xcrun' && platform !== 'darwin') {
    return {
      name,
      installed: false,
      authHint: spec.authHint,
      providerKind: spec.providerKind,
      platform,
    };
  }

  const binaryPath = await resolveBinaryPath(name, options);
  if (!binaryPath) {
    return {
      name,
      installed: false,
      authHint: buildAuthHint(name, false),
      providerKind: spec?.providerKind,
      platform,
    };
  }

  const versionArgs = spec?.versionArgs ?? ['--version'];
  const version = await probeVersion(binaryPath, versionArgs, timeoutMs, platform, options.env);

  return {
    name,
    installed: true,
    binaryPath,
    version,
    authHint: buildAuthHint(name, true),
    providerKind: spec?.providerKind,
    platform,
  };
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
  const providers: KnownCliName[] = ['claude', 'codex', 'gemini', 'opencode'];
  return Promise.all(providers.map((name) => detectCli(name, options)));
}
