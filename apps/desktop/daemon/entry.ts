#!/usr/bin/env bun
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHubServer, HUB_VERSION, type HubServerInstance } from '../../hub/dist/server.js';
import { WorkerDaemon, resolveWorkerConfigFromEnv } from '../../worker/dist/client.js';
import {
  EMBEDDED_WEB_ASSETS,
  EMBEDDED_WEB_BUILD_HASH,
} from './embedded-web-assets.generated.js';

type DaemonMode = 'standalone' | 'hub' | 'worker';

interface DaemonArgs {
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

function expandHome(raw: string): string {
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

function resolveDefaultWorkerCwd(explicitCwd?: string): string {
  if (explicitCwd && explicitCwd.trim()) {
    return expandHome(explicitCwd);
  }
  const cwd = process.cwd();
  if (isAppInstallDirectory(cwd)) {
    return os.homedir();
  }
  return cwd;
}

function resolveStaticDir(homeDir: string, explicitStaticDir?: string): string {
  if (explicitStaticDir) {
    const resolved = expandHome(explicitStaticDir);
    if (fs.existsSync(path.join(resolved, 'index.html'))) {
      return resolved;
    }
  }

  const assetEntries = Object.entries(EMBEDDED_WEB_ASSETS);
  if (assetEntries.length > 0 && EMBEDDED_WEB_BUILD_HASH) {
    const targetDir = path.join(homeDir, 'web-dist');
    const hashFile = path.join(targetDir, '.build-hash');
    const indexHtml = path.join(targetDir, 'index.html');
    const currentHash = fs.existsSync(hashFile) ? fs.readFileSync(hashFile, 'utf8').trim() : '';

    if (currentHash !== EMBEDDED_WEB_BUILD_HASH || !fs.existsSync(indexHtml)) {
      fs.mkdirSync(homeDir, { recursive: true });
      const suffix = `${process.pid}-${Date.now()}`;
      const tmpDir = path.join(homeDir, `web-dist.tmp-${suffix}`);
      const backupDir = path.join(homeDir, `web-dist.old-${suffix}`);

      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.mkdirSync(tmpDir, { recursive: true });
      try {
        for (const [relPath, b64] of assetEntries) {
          const destPath = path.join(tmpDir, ...relPath.split('/'));
          fs.mkdirSync(path.dirname(destPath), { recursive: true });
          fs.writeFileSync(destPath, Buffer.from(b64, 'base64'));
        }
        fs.writeFileSync(path.join(tmpDir, '.build-hash'), EMBEDDED_WEB_BUILD_HASH, 'utf8');

        const hadExisting = fs.existsSync(targetDir);
        if (hadExisting) {
          fs.rmSync(backupDir, { recursive: true, force: true });
          fs.renameSync(targetDir, backupDir);
        }
        try {
          fs.renameSync(tmpDir, targetDir);
        } catch (swapErr) {
          if (hadExisting && fs.existsSync(backupDir) && !fs.existsSync(targetDir)) {
            try {
              fs.renameSync(backupDir, targetDir);
            } catch {}
          }
          throw swapErr;
        }
        if (hadExisting) {
          fs.rmSync(backupDir, { recursive: true, force: true });
        }
      } catch (err) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
        throw err;
      }
    }
    return targetDir;
  }

  return path.resolve(process.cwd(), 'apps/web/dist');
}

function toWorkerWsUrl(rawUrl: string): string {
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

function parseArgs(argv: string[]): DaemonArgs {
  const envChannel = process.env.DYNAMIC_CHANNEL?.trim() === 'dev' ? 'dev' : 'stable';
  const envModeRaw = process.env.DYNAMIC_DAEMON_MODE?.trim();
  const envMode: DaemonMode =
    envModeRaw === 'hub' || envModeRaw === 'worker' ? envModeRaw : 'standalone';

  const parsed: DaemonArgs = {
    mode: envMode,
    host: process.env.DYNAMIC_HOST?.trim() || '127.0.0.1',
    hubUrl: process.env.DYNAMIC_HUB_URL?.trim() || undefined,
    token: process.env.DYNAMIC_WORKER_TOKEN?.trim() || undefined,
    home: process.env.DYNAMIC_HOME?.trim() || undefined,
    staticDir: process.env.DYNAMIC_STATIC_DIR?.trim() || undefined,
    channel: envChannel,
  };

  const envPort = process.env.DYNAMIC_PORT ? Number.parseInt(process.env.DYNAMIC_PORT, 10) : NaN;
  if (Number.isFinite(envPort) && envPort > 0) {
    parsed.port = envPort;
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      parsed.help = true;
    } else if (arg === '-v' || arg === '--version') {
      parsed.version = true;
    } else if (arg === '--mode' && argv[i + 1]) {
      const m = argv[++i].trim();
      if (m === 'standalone' || m === 'hub' || m === 'worker') {
        parsed.mode = m;
      } else {
        throw new Error(`Invalid --mode "${m}". Expected standalone | hub | worker.`);
      }
    } else if (arg === '--host' && argv[i + 1]) {
      parsed.host = argv[++i].trim();
    } else if (arg === '--port' && argv[i + 1]) {
      const port = Number.parseInt(argv[++i], 10);
      if (!Number.isFinite(port) || port <= 0 || port > 65535) {
        throw new Error('Invalid --port value');
      }
      parsed.port = port;
    } else if (arg === '--hub-url' && argv[i + 1]) {
      parsed.hubUrl = argv[++i].trim();
    } else if (arg === '--token' && argv[i + 1]) {
      parsed.token = argv[++i].trim();
    } else if (arg === '--home' && argv[i + 1]) {
      parsed.home = argv[++i].trim();
    } else if (arg === '--static-dir' && argv[i + 1]) {
      parsed.staticDir = argv[++i].trim();
    } else if (arg === '--channel' && argv[i + 1]) {
      const ch = argv[++i].trim();
      parsed.channel = ch === 'dev' ? 'dev' : 'stable';
    }
  }

  return parsed;
}

function printHelp(): void {
  console.log(`dynamicode-daemon v${HUB_VERSION} — Bundled Dynamicode Hub + Worker Engine

Usage:
  dynamicode-daemon [options]

Options:
  --mode <mode>          standalone (default) | hub | worker
  --host <ip>            Hub bind host (default: 127.0.0.1; use 0.0.0.0 for LAN/Tailscale)
  --port <num>           Hub port (default: 5173 stable, 5174 dev)
  --hub-url <url>        Remote Hub URL for worker mode (http(s):// or ws(s)://)
  --token <secret>       Optional shared worker auth token (env: DYNAMIC_WORKER_TOKEN)
  --home <dir>           Data directory (default: ~/.dynamic or ~/.dynamic-dev)
  --static-dir <dir>     Override static Web UI directory (env: DYNAMIC_STATIC_DIR)
  --channel <ch>         stable | dev (default: stable)
  -v, --version          Print version
  -h, --help             Show this help message
`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }
  if (args.version) {
    console.log(HUB_VERSION);
    return;
  }

  const port = args.port ?? (args.channel === 'dev' ? 5174 : 5173);
  const homeDir = args.home
    ? expandHome(args.home)
    : path.join(os.homedir(), args.channel === 'dev' ? '.dynamic-dev' : '.dynamic');

  const env: Record<string, string | undefined> = {
    ...process.env,
    DYNAMIC_CHANNEL: args.channel,
    DYNAMIC_HOME: homeDir,
    DYNAMIC_PORT: String(port),
    ...(args.token ? { DYNAMIC_WORKER_TOKEN: args.token } : {}),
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
    const staticDir = resolveStaticDir(homeDir, args.staticDir);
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
    console.log(
      `[dynamicode-daemon] Hub listening at ${hubServer.url} (mode=${args.mode}, channel=${args.channel}, home=${homeDir}, staticDir=${staticDir})`,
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

void main().catch((err) => {
  console.error('[dynamicode-daemon] Fatal error:', err);
  process.exit(1);
});
