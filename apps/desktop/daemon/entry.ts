#!/usr/bin/env bun
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { HUB_VERSION } from '../../hub/dist/server.js';
import {
  EMBEDDED_WEB_ASSETS,
  EMBEDDED_WEB_BUILD_HASH,
} from './embedded-web-assets.generated.js';
import {
  expandHome,
  startDynamicodeDaemon,
  type DaemonArgs,
  type DaemonMode,
  type StartDaemonOptions,
} from './runtime-core.js';

interface HotUpdateActivePointer {
  version: string;
  dir: string;
  minShellVersion?: string;
  runtimeEntry?: string;
  webDir?: string;
}

interface ResolvedHotUpdate {
  version: string;
  runtimeFile: string;
  webDistDir: string;
  activePath: string;
}

function parseSemverCore(raw: string): [number, number, number] | null {
  const cleaned = raw.trim().replace(/^[vV]/, '').split(/[-+]/)[0] ?? '';
  const parts = cleaned.split('.');
  if (parts.length === 0 || !parts[0]) return null;
  const major = Number.parseInt(parts[0], 10);
  const minor = Number.parseInt(parts[1] ?? '0', 10);
  const patch = Number.parseInt(parts[2] ?? '0', 10);
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) {
    return null;
  }
  return [major, minor, patch];
}

function compareSemver(a: string, b: string): number {
  const pa = parseSemverCore(a);
  const pb = parseSemverCore(b);
  if (!pa || !pb) {
    return a.trim().localeCompare(b.trim());
  }
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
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

function resolveActiveHotUpdate(
  homeDir: string,
  shellVersion: string,
  cleanupStale = true,
): ResolvedHotUpdate | null {
  const hotUpdatesDir = path.join(homeDir, 'hot-updates');
  const activePath = path.join(hotUpdatesDir, 'active.json');
  if (!fs.existsSync(activePath)) {
    return null;
  }

  let active: HotUpdateActivePointer;
  try {
    active = JSON.parse(fs.readFileSync(activePath, 'utf8')) as HotUpdateActivePointer;
  } catch (err) {
    console.warn('[dynamicode-daemon] Ignoring invalid hot-updates/active.json:', err);
    return null;
  }

  if (!active || typeof active.version !== 'string' || typeof active.dir !== 'string') {
    return null;
  }

  // If the full installed shell is already >= active hot-update version, clean up stale pointer.
  if (compareSemver(active.version, shellVersion) <= 0) {
    if (cleanupStale) {
      console.log(
        `[dynamicode-daemon] Clearing stale hot-update v${active.version} (embedded shell is v${shellVersion})`,
      );
      try {
        fs.rmSync(activePath, { force: true });
      } catch {}
    }
    return null;
  }

  const minShell = active.minShellVersion || '0.1.9';
  if (compareSemver(shellVersion, minShell) < 0) {
    console.warn(
      `[dynamicode-daemon] Skipping hot-update v${active.version}: requires shell >= v${minShell}, current is v${shellVersion}`,
    );
    return null;
  }

  // Security boundary: enforce active.dir resolves strictly inside <homeDir>/hot-updates/.
  let canonicalRoot: string;
  let canonicalDir: string;
  try {
    canonicalRoot = fs.realpathSync(hotUpdatesDir);
    const candidateDir = path.isAbsolute(active.dir)
      ? active.dir
      : path.resolve(canonicalRoot, active.dir);
    canonicalDir = fs.realpathSync(candidateDir);
  } catch {
    return null;
  }

  const normalizedRoot = process.platform === 'win32' ? canonicalRoot.toLowerCase() : canonicalRoot;
  const normalizedDir = process.platform === 'win32' ? canonicalDir.toLowerCase() : canonicalDir;
  if (
    normalizedDir !== normalizedRoot &&
    !normalizedDir.startsWith(normalizedRoot + path.sep)
  ) {
    console.warn(
      `[dynamicode-daemon] Refusing hot-update outside ${canonicalRoot}: ${canonicalDir}`,
    );
    return null;
  }

  const runtimeFile = path.join(canonicalDir, active.runtimeEntry || 'hot-runtime.mjs');
  const webDistDir = path.join(canonicalDir, active.webDir || 'web-dist');
  if (!fs.existsSync(runtimeFile) || !fs.existsSync(path.join(webDistDir, 'index.html'))) {
    console.warn(
      `[dynamicode-daemon] Incomplete hot-update v${active.version} at ${canonicalDir}; falling back to embedded runtime`,
    );
    return null;
  }

  return {
    version: active.version,
    runtimeFile,
    webDistDir,
    activePath,
  };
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

  const port = args.port ?? (args.channel === 'dev' ? 5174 : 5173);
  const homeDir = args.home
    ? expandHome(args.home)
    : path.join(os.homedir(), args.channel === 'dev' ? '.dynamic-dev' : '.dynamic');

  if (args.version) {
    const activeHot = resolveActiveHotUpdate(homeDir, HUB_VERSION, false);
    console.log(activeHot ? activeHot.version : HUB_VERSION);
    return;
  }

  const env: Record<string, string | undefined> = {
    ...process.env,
    DYNAMIC_CHANNEL: args.channel,
    DYNAMIC_HOME: homeDir,
    DYNAMIC_PORT: String(port),
    DYNAMIC_SHELL_VERSION: HUB_VERSION,
    ...(args.token ? { DYNAMIC_WORKER_TOKEN: args.token } : {}),
  };

  const hot = resolveActiveHotUpdate(homeDir, HUB_VERSION, true);
  if (hot) {
    try {
      console.log(
        `[dynamicode-daemon] Loading hot-update v${hot.version} from ${hot.runtimeFile} (shell v${HUB_VERSION})`,
      );
      const hotUrl = pathToFileURL(hot.runtimeFile).href;
      const hotMod = (await import(hotUrl)) as {
        startDynamicodeDaemon?: (opts: StartDaemonOptions) => Promise<void>;
      };
      if (typeof hotMod?.startDynamicodeDaemon !== 'function') {
        throw new Error('hot-runtime.mjs does not export startDynamicodeDaemon');
      }
      const staticDir = args.staticDir
        ? resolveStaticDir(homeDir, args.staticDir)
        : hot.webDistDir;
      await hotMod.startDynamicodeDaemon({
        args,
        homeDir,
        port,
        staticDir,
        env,
        runningVersionOverride: hot.version,
        shellVersion: HUB_VERSION,
      });
      return;
    } catch (err) {
      console.error(
        `[dynamicode-daemon] Hot-update v${hot.version} failed to boot; rolling back to embedded v${HUB_VERSION}:`,
        err,
      );
      try {
        fs.renameSync(
          hot.activePath,
          path.join(path.dirname(hot.activePath), 'active.failed.json'),
        );
      } catch {
        try {
          fs.rmSync(hot.activePath, { force: true });
        } catch {}
      }
    }
  }

  const staticDir = resolveStaticDir(homeDir, args.staticDir);
  await startDynamicodeDaemon({
    args,
    homeDir,
    port,
    staticDir,
    env,
    shellVersion: HUB_VERSION,
  });
}

void main().catch((err) => {
  console.error('[dynamicode-daemon] Fatal error:', err);
  process.exit(1);
});
