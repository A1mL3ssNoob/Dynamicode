#!/usr/bin/env node
import { WorkerDaemon, resolveWorkerConfigFromEnv, type WorkerDaemonOptions } from './client.js';

interface ParsedCliArgs {
  help?: boolean;
  hubUrl?: string;
  port?: number;
  token?: string;
  workerId?: string;
  workerName?: string;
  repos: string[];
  cwd?: string;
}

function parseCliArgs(argv: string[]): ParsedCliArgs {
  const parsed: ParsedCliArgs = { repos: [] };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      parsed.help = true;
    } else if (arg === '--hub-url' && argv[i + 1]) {
      parsed.hubUrl = argv[++i];
    } else if (arg === '--port' && argv[i + 1]) {
      const port = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(port) && port > 0) parsed.port = port;
    } else if (arg === '--token' && argv[i + 1]) {
      parsed.token = argv[++i];
    } else if (arg === '--id' && argv[i + 1]) {
      parsed.workerId = argv[++i];
    } else if (arg === '--name' && argv[i + 1]) {
      parsed.workerName = argv[++i];
    } else if (arg === '--repo' && argv[i + 1]) {
      parsed.repos.push(argv[++i]);
    } else if (arg === '--cwd' && argv[i + 1]) {
      parsed.cwd = argv[++i];
    }
  }

  return parsed;
}

function printHelp(): void {
  console.log(`dynamic-worker — Dynamicode Cross-Platform Execution Worker Daemon

Usage:
  dynamic-worker [options]

Options:
  --hub-url <ws-url>   Hub WebSocket endpoint (env: DYNAMIC_HUB_URL)
  --port <port>        Hub port when --hub-url is omitted (env: DYNAMIC_PORT, default: 5173)
  --token <token>      Worker auth token (env: DYNAMIC_WORKER_TOKEN)
  --id <worker-id>     Explicit worker ID (env: DYNAMIC_WORKER_ID)
  --name <label>       Display name for this node (env: DYNAMIC_WORKER_NAME)
  --repo <path>        Register a local repo directory (repeatable; env: DYNAMIC_WORKER_REPOS)
  --cwd <path>         Default working directory (env: DYNAMIC_WORKER_CWD)
  -h, --help           Show this help text
`);
}

async function main(): Promise<void> {
  const cliArgs = parseCliArgs(process.argv.slice(2));
  if (cliArgs.help) {
    printHelp();
    return;
  }

  const envCfg = resolveWorkerConfigFromEnv(process.env);
  const hubUrl =
    cliArgs.hubUrl ??
    (cliArgs.port ? `ws://127.0.0.1:${cliArgs.port}/ws/worker` : envCfg.hubUrl);

  const options: WorkerDaemonOptions = {
    hubUrl,
    token: cliArgs.token ?? envCfg.token,
    workerId: cliArgs.workerId ?? envCfg.workerId,
    workerName: cliArgs.workerName ?? envCfg.workerName,
    repos: cliArgs.repos.length > 0 ? cliArgs.repos : envCfg.repos,
    defaultCwd: cliArgs.cwd ?? envCfg.defaultCwd,
    logger: {
      info: (msg) => console.log(msg),
      warn: (msg) => console.warn(msg),
      error: (msg) => console.error(msg),
    },
  };

  const daemon = new WorkerDaemon(options);
  const discovered = await daemon.start();

  console.log(
    `[worker] Started "${discovered.device.name}" (id=${discovered.device.id}, os=${discovered.device.os}/${discovered.device.arch}, tailscale=${discovered.tailscaleIp ?? 'none'})`,
  );
  const authedAccounts = discovered.cliAccounts
    .filter((a) => a.authenticated)
    .map((a) => `${a.provider}${a.accountLabel ? `(${a.accountLabel})` : ''}${a.planTier ? `[${a.planTier}]` : ''}`);
  console.log(
    `[worker] Hub=${daemon.hubUrl} | AuthenticatedCLIs=[${authedAccounts.join(', ') || 'none'}] | Tools=[${discovered.device.tools.join(', ')}]`,
  );

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[worker] Received ${signal}, shutting down gracefully...`);
    await daemon.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

void main().catch((err) => {
  console.error('[worker] Fatal startup error:', err);
  process.exit(1);
});
