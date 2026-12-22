#!/usr/bin/env node
import { resolveKernelConfig } from '@dynamic/kernel';
import { createHubServer, HUB_VERSION } from './server.js';

function printHelp(): void {
  console.log(`Dynamicode Hub Control Plane v${HUB_VERSION}

Usage:
  dynamic-hub [options]

Environment Variables:
  DYNAMIC_CHANNEL        stable | dev (default: stable)
  DYNAMIC_HOME           Data directory (default: ~/.dynamic or ~/.dynamic-dev)
  DYNAMIC_PORT           HTTP/WS port (default: 5173 or 5174)
  DYNAMIC_WORKER_TOKEN   Optional shared secret for /ws/worker auth

Options:
  -h, --help             Show this help message
  -v, --version          Print version
`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    return;
  }
  if (args.includes('-v') || args.includes('--version')) {
    console.log(HUB_VERSION);
    return;
  }

  const config = resolveKernelConfig({}, process.env);
  const host = process.env.DYNAMIC_HOST?.trim() || '127.0.0.1';
  let shutdownFn: ((signal: string) => Promise<void>) | null = null;
  const server = await createHubServer({
    host,
    port: config.port,
    env: process.env,
    onShutdownRequested: () => {
      if (shutdownFn) {
        void shutdownFn('ADMIN_SHUTDOWN');
      } else {
        void server.close().finally(() => process.exit(0));
      }
    },
  });

  server.trace.captureProcess();

  const clis = await server.getDetectedClis();
  const installedClis = clis.filter((c) => c.installed);
  const cliSummary =
    installedClis.length > 0
      ? installedClis
          .map((c) => `${c.name}${c.version ? ` (${c.version})` : ''}`)
          .join(', ')
      : 'none detected (install & sign in to claude / antigravity (agy) / codex / gh)';

  console.log(`
┌──────────────────────────────────────────────────────────┐
│  Dynamicode Hub Control Plane v${HUB_VERSION.padEnd(26)}│
├──────────────────────────────────────────────────────────┤
│  Web UI / API : ${server.url.padEnd(40)}│
│  WebSocket    : ${server.wsUrl.padEnd(40)}│
│  Worker WS    : ${server.workerWsUrl.padEnd(40)}│
│  Channel      : ${server.config.channel.padEnd(40)}│
│  Data Home    : ${server.config.homeDir.slice(0, 40).padEnd(40)}│
│  Orchestrator : ${(server.routerBot.id + '@' + server.routerBot.version).padEnd(40)}│
└──────────────────────────────────────────────────────────┘
Detected CLIs: ${cliSummary}
`);

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[hub] Received ${signal}, shutting down gracefully...`);
    try {
      await server.close();
      process.exit(0);
    } catch (err) {
      console.error('[hub] Error during shutdown:', err);
      process.exit(1);
    }
  };
  shutdownFn = shutdown;

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

void main().catch((err) => {
  console.error('[hub] Fatal startup error:', err);
  process.exit(1);
});
