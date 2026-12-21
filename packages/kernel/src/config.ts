import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';

export const KernelChannelSchema = z.enum(['stable', 'dev']);
export type KernelChannel = z.infer<typeof KernelChannelSchema>;

export const SeedModeSchema = z.enum(['empty']);
export type SeedMode = z.infer<typeof SeedModeSchema>;

export interface KernelConfig {
  readonly channel: KernelChannel;
  readonly homeDir: string;
  readonly dbPath: string;
  readonly backupsDir: string;
  readonly port: number;
  readonly serviceName: string;
  readonly seedMode: SeedMode;
}

export interface KernelConfigOverrides {
  channel?: KernelChannel;
  homeDir?: string;
  dbPath?: string;
  backupsDir?: string;
  port?: number;
  serviceName?: string;
  seedMode?: SeedMode;
}

export interface BackupDatabaseOptions {
  backupsDir?: string;
  label?: string;
  keepLast?: number;
}

const DEFAULT_PORTS: Record<KernelChannel, number> = {
  stable: 5173,
  dev: 5174,
};

const DEFAULT_SERVICE_NAMES: Record<KernelChannel, string> = {
  stable: 'dynamic',
  dev: 'dynamic-dev',
};

const DEFAULT_HOME_BASENAMES: Record<KernelChannel, string> = {
  stable: '.dynamic',
  dev: '.dynamic-dev',
};

/**
 * Expands a leading `~` or `~/` (or `~\` on Windows) to the user's home directory.
 */
export function expandHomePath(rawPath: string, userHomeDir: string = os.homedir()): string {
  if (rawPath === '~') {
    return userHomeDir;
  }
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return path.join(userHomeDir, rawPath.slice(2));
  }
  return rawPath;
}

function parseChannel(raw: string | undefined): KernelChannel {
  if (!raw) return 'stable';
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'dev' || normalized === 'development') {
    return 'dev';
  }
  if (normalized === 'stable' || normalized === 'prod' || normalized === 'production') {
    return 'stable';
  }
  throw new Error(`Invalid DYNAMIC_CHANNEL value: "${raw}". Expected "stable" or "dev".`);
}

function parseSeedMode(raw: string | undefined): SeedMode {
  if (!raw || raw.trim() === '') return 'empty';
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'empty') {
    return normalized;
  }
  throw new Error(`Invalid DYNAMIC_SEED_MODE value: "${raw}". Expected "empty".`);
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid DYNAMIC_PORT value: "${raw}". Expected an integer between 1 and 65535.`);
  }
  return parsed;
}

/**
 * Resolves side-by-side Stable/Dev parameterized runtime configuration
 * from explicit overrides and environment variables (`DYNAMIC_*`).
 */
export function resolveKernelConfig(
  overrides: KernelConfigOverrides = {},
  env: Record<string, string | undefined> = process.env,
  userHomeDir: string = os.homedir(),
): KernelConfig {
  const channel: KernelChannel = overrides.channel ?? parseChannel(env.DYNAMIC_CHANNEL);

  const rawHome =
    overrides.homeDir ??
    env.DYNAMIC_HOME ??
    path.join(userHomeDir, DEFAULT_HOME_BASENAMES[channel]);
  const homeDir = path.resolve(expandHomePath(rawHome, userHomeDir));

  const rawDbPath = overrides.dbPath ?? env.DYNAMIC_DB_PATH;
  const dbPath =
    rawDbPath === ':memory:'
      ? ':memory:'
      : rawDbPath
        ? path.resolve(expandHomePath(rawDbPath, userHomeDir))
        : path.join(homeDir, 'dynamic.db');

  const backupsDir = overrides.backupsDir
    ? path.resolve(expandHomePath(overrides.backupsDir, userHomeDir))
    : path.join(homeDir, 'backups');

  const port = overrides.port ?? parsePort(env.DYNAMIC_PORT, DEFAULT_PORTS[channel]);
  const serviceName =
    overrides.serviceName ??
    (env.DYNAMIC_SERVICE_NAME && env.DYNAMIC_SERVICE_NAME.trim() !== ''
      ? env.DYNAMIC_SERVICE_NAME.trim()
      : DEFAULT_SERVICE_NAMES[channel]);

  const seedMode: SeedMode = overrides.seedMode ?? parseSeedMode(env.DYNAMIC_SEED_MODE);

  return {
    channel,
    homeDir,
    dbPath,
    backupsDir,
    port,
    serviceName,
    seedMode,
  };
}

/**
 * Ensures the runtime data directory (and parent directory of the SQLite database)
 * exist on disk. No-op for `:memory:` databases unless homeDir creation is requested.
 */
export function ensureKernelDirectories(config: KernelConfig): void {
  if (config.dbPath === ':memory:') {
    return;
  }
  fs.mkdirSync(config.homeDir, { recursive: true });
  fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
  fs.mkdirSync(config.backupsDir, { recursive: true });
}

function formatBackupTimestamp(date: Date): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
    '-',
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
    pad(date.getUTCSeconds()),
    '-',
    pad(date.getUTCMilliseconds(), 3),
  ].join('');
}

/**
 * Creates a timestamped pre-migration backup of the SQLite database file.
 * Returns the backup file path, or `null` if the database is in-memory or does not exist yet.
 */
export function backupDatabase(
  dbPath: string,
  options: BackupDatabaseOptions = {},
): string | null {
  if (dbPath === ':memory:' || !fs.existsSync(dbPath)) {
    return null;
  }

  const backupsDir = options.backupsDir ?? path.join(path.dirname(dbPath), 'backups');
  fs.mkdirSync(backupsDir, { recursive: true });

  const baseName = path.basename(dbPath, path.extname(dbPath));
  const safeLabel = options.label
    ? `.${options.label.replace(/[^a-zA-Z0-9_-]/g, '_')}`
    : '';
  const stamp = formatBackupTimestamp(new Date());
  const backupFileName = `${baseName}${safeLabel}.${stamp}.bak.db`;
  const backupPath = path.join(backupsDir, backupFileName);

  // Checkpoint WAL frames into the main database file before copying so the
  // backup is self-contained and never loses uncheckpointed WAL transactions.
  let checkpointDb: DatabaseSync | null = null;
  try {
    checkpointDb = new DatabaseSync(dbPath);
    checkpointDb.exec('PRAGMA busy_timeout = 5000;');
    checkpointDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // Best-effort checkpoint; still proceed with file copy if locked/read-only
  } finally {
    try {
      checkpointDb?.close();
    } catch {
      // Ignore close errors
    }
  }

  fs.copyFileSync(dbPath, backupPath);

  const keepLast = options.keepLast ?? 10;
  if (keepLast > 0) {
    const prefix = `${baseName}${safeLabel}.`;
    const matching = fs
      .readdirSync(backupsDir)
      .filter((name) => name.startsWith(prefix) && name.endsWith('.bak.db'))
      .sort();
    if (matching.length > keepLast) {
      const toRemove = matching.slice(0, matching.length - keepLast);
      for (const oldFile of toRemove) {
        try {
          fs.unlinkSync(path.join(backupsDir, oldFile));
        } catch {
          // Ignore cleanup race errors
        }
      }
    }
  }

  return backupPath;
}
