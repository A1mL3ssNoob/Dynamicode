import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHubServer, HUB_VERSION, type HubServerInstance } from '../../hub/dist/server.js';
import { WorkerDaemon, resolveWorkerConfigFromEnv } from '../../worker/dist/client.js';

export type DaemonMode = 'standalone' | 'hub' | 'worker';

export interface DaemonArgs {
  help?: boolean;
  version?: boolean;
  mode: DaemonMode;
  host: string;
  port?: number;
  hubUrl?: string;
  token?: string;
  home?: string;
  staticDir?: string;
  channel: 'stable' | 'dev';
}

export interface StartDaemonOptions {
  args: DaemonArgs;
  homeDir: string;
  port: number;
  staticDir: string;
  env: Record<string, string | undefined>;
  runningVersionOverride?: string;
  shellVersion?: string;
}

export function expandHome(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function isAppInstallDirectory(dir: string): boolean {
  if (fs.existsSync(path.join(dir, '.git'))) {
    return false;
  }
  const installMarkers = [
    'dynamic-ade.exe',
    'Dynamicode.exe',
    'dynamicode-daemon.exe',
    'dynamicode-daemon',
    'uninstall.exe',
  ];
  for (const marker of installMarkers) {
    if (fs.existsSync(path.join(dir, marker))) {
      return true;
    }
  }
  const normalized = dir.replace(/\\/g, '/').toLowerCase();
  return (
    normalized.includes('/appdata/local/dynamicode') ||
    normalized.includes('/program files/dynamicode') ||
    normalized.includes('/applications/dynamicode.app') ||
    normalized === '/usr/bin' ||
    normalized === '/usr/local/bin' ||
    normalized === '/'
  );
}

export function resolveDefaultWorkerCwd(explicitCwd?: string): string {
  if (explicitCwd && explicitCwd.trim()) {
    return expandHome(explicitCwd);
  }
  const cwd = process.cwd();
  if (isAppInstallDirectory(cwd)) {
    return os.homedir();
  }
  return cwd;
}

export function toWorkerWsUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('--hub-url is required in worker mode');
  }
  let normalized = trimmed;
  if (/^https:\/\//i.test(normalized)) {
    normalized = `wss://${normalized.slice('https://'.length)}`;
  } else if (/^http:\/\//i.test(normalized)) {
    normalized = `ws://${normalized.slice('http://'.length)}`;
  } else if (!/^wss?:\/\//i.test(normalized)) {
    normalized = `ws://${normalized}`;
  }
  if (!normalized.endsWith('/ws/worker')) {
    normalized = `${normalized}/ws/worker`;
  }
  return normalized;
}

export async function startDynamicodeDaemon(options: StartDaemonOptions): Promise<void> {
  const { args, homeDir, port, staticDir, runningVersionOverride } = options;
  const shellVersion = options.shellVersion ?? HUB_VERSION;
  const effectiveVersion = runningVersionOverride ?? HUB_VERSION;

  const env: Record<string, string | undefined> = {
    ...options.env,
    DYNAMIC_SHELL_VERSION: shellVersion,
    ...(runningVersionOverride ? { DYNAMIC_RUNNING_VERSION: runningVersionOverride } : {}),
  };

  let hubServer: HubServerInstance | null = null;
  let workerDaemon: WorkerDaemon | null = null;
  let shuttingDown = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[dynamicode-daemon] Received ${signal}, shutting down gracefully...`);
    try {
      if (workerDaemon) {
        await workerDaemon.stop();
      }
      if (hubServer) {
        await hubServer.close();
      }
      process.exit(0);
    } catch (err) {
      console.error('[dynamicode-daemon] Shutdown error:', err);
      process.exit(1);
    }
  };

  if (args.mode === 'standalone' || args.mode === 'hub') {
    hubServer = await createHubServer({
      host: args.host,
      port,
      staticDir,
      config: {
        channel: args.channel,
        homeDir,
        port,
      },
      workerToken: args.token || undefined,
      env,
      onShutdownRequested: () => {
        void shutdown('ADMIN_SHUTDOWN');
      },
    });
    hubServer.trace.captureProcess();
    console.log(
      `[dynamicode-daemon] Hub v${effectiveVersion} (shell v${shellVersion}) listening at ${hubServer.url} (mode=${args.mode}, channel=${args.channel}, home=${homeDir}, staticDir=${staticDir})`,
    );
  }

  if (args.mode === 'standalone' || args.mode === 'worker') {
    const workerEnv = resolveWorkerConfigFromEnv(env);
    const workerHubWsUrl =
      args.mode === 'standalone' && hubServer
        ? `ws://127.0.0.1:${hubServer.port}/ws/worker`
        : toWorkerWsUrl(args.hubUrl ?? workerEnv.hubUrl);
    const defaultCwd = resolveDefaultWorkerCwd(workerEnv.defaultCwd);

    workerDaemon = new WorkerDaemon({
      hubUrl: workerHubWsUrl,
      token: args.token ?? workerEnv.token,
      workerId: workerEnv.workerId,
      workerName: workerEnv.workerName,
      repos: workerEnv.repos,
      defaultCwd,
      home: homeDir,
      logger: {
        info: (msg) => console.log(`[dynamicode-worker] ${msg}`),
        warn: (msg) => console.warn(`[dynamicode-worker] ${msg}`),
        error: (msg) => console.error(`[dynamicode-worker] ${msg}`),
      },
    });

    const discovered = await workerDaemon.start();
    console.log(
      `[dynamicode-daemon] Worker "${discovered.device.name}" connected to ${workerHubWsUrl} (os=${discovered.device.os}/${discovered.device.arch}, cwd=${defaultCwd}, clis=[${discovered.device.cliProviders.join(', ') || 'none'}])`,
    );
  }

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}
