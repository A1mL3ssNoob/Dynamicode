import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CanonicalEventSchema,
  NewCanonicalEventSchema,
  WorkspaceSnapshotSchema,
  createEmptySeedState,
  upgradeRoutingWeights,
  type CanonicalEvent,
  type EntityType,
  type NewCanonicalEvent,
  type WorkspaceSnapshot,
} from '@dynamic/protocol';
import { backupDatabase } from './config.js';
import { sanitizeAntigravityModelsInSnapshot } from './catalog-sanitize.js';

export const EVENT_STORE_SCHEMA_VERSION = 1;

export interface StoredSnapshot {
  id: string;
  seq: number;
  state: WorkspaceSnapshot;
  updatedAt: string;
}

export interface EventStoreOptions {
  /** SQLite file path or `:memory:` for in-memory database. */
  dbPath: string;
  /** Optional directory for automatic pre-migration backups. */
  backupsDir?: string;
  /** Optional 32-byte key (or passphrase) used to encrypt local secrets in `kv_meta`. */
  vaultKey?: string;
}

interface RawEventRow {
  seq: number;
  id: string;
  ts: string;
  type: string;
  actor_json: string;
  entity_type: string;
  entity_id: string;
  payload_json: string;
}

interface RawSnapshotRow {
  id: string;
  seq: number;
  state_json: string;
  updated_at: string;
}

interface RawMetaRow {
  key: string;
  value: string;
}

const VAULT_PREFIX = 'secret:';
const VAULT_KEY_META = 'vault_local_key';

const VALID_CLI_PROVIDERS = new Set(['claude', 'codex', 'antigravity', 'acp']);
const VALID_CLI_ACCOUNT_PROVIDERS = new Set([
  'claude',
  'codex',
  'antigravity',
  'github',
  'acp',
]);

/**
 * Normalizes legacy persisted WorkspaceSnapshot JSON (e.g. v0.1.0 SQLite snapshots)
 * so existing user databases hydrate cleanly against the current `@dynamic/protocol` schema:
 * - Drops legacy `gemini` / `chatgpt` account keys, ensuring `{ claude, codex, antigravity, github }`
 * - Defaults `mainEffort: 'high'`, `hiddenAgents: []`, `hiddenModels: []`
 * - Drops deprecated `settings.sandbox`, legacy `'prototype'` mode, and removed `'gemini'` providers
 */
export function migrateLegacySnapshot(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return raw;
  }
  const snap = structuredClone(raw) as Record<string, unknown>;

  if (snap.mode === 'prototype') {
    snap.mode = 'empty';
  }

  if (snap.settings && typeof snap.settings === 'object' && !Array.isArray(snap.settings)) {
    const settings = snap.settings as Record<string, unknown>;
    delete settings.sandbox;

    if (settings.mainEffort === undefined) {
      settings.mainEffort = 'high';
    }
    if (!Array.isArray(settings.hiddenAgents)) {
      settings.hiddenAgents = [];
    }
    if (!Array.isArray(settings.hiddenModels)) {
      settings.hiddenModels = [];
    }

    const rawAccounts =
      settings.accounts && typeof settings.accounts === 'object' && !Array.isArray(settings.accounts)
        ? (settings.accounts as Record<string, unknown>)
        : {};
    settings.accounts = {
      claude: Boolean(rawAccounts.claude),
      codex: Boolean(rawAccounts.codex),
      antigravity: Boolean(rawAccounts.antigravity),
      github: Boolean(rawAccounts.github),
    };
  }

  if (Array.isArray(snap.cliAccounts)) {
    snap.cliAccounts = snap.cliAccounts.filter(
      (acc) =>
        acc &&
        typeof acc === 'object' &&
        VALID_CLI_ACCOUNT_PROVIDERS.has(String((acc as Record<string, unknown>).provider)),
    );
  }

  if (Array.isArray(snap.devices)) {
    for (const dev of snap.devices) {
      if (!dev || typeof dev !== 'object') continue;
      const rec = dev as Record<string, unknown>;
      if (Array.isArray(rec.cliProviders)) {
        rec.cliProviders = rec.cliProviders.filter((p) => VALID_CLI_PROVIDERS.has(String(p)));
      }
      if (Array.isArray(rec.cliAccounts)) {
        rec.cliAccounts = rec.cliAccounts.filter(
          (acc) =>
            acc &&
            typeof acc === 'object' &&
            VALID_CLI_ACCOUNT_PROVIDERS.has(String((acc as Record<string, unknown>).provider)),
        );
      }
    }
  }

  if (Array.isArray(snap.sessions)) {
    for (const sess of snap.sessions) {
      if (!sess || typeof sess !== 'object') continue;
      const rec = sess as Record<string, unknown>;
      if (rec.cliProvider !== undefined && !VALID_CLI_PROVIDERS.has(String(rec.cliProvider))) {
        delete rec.cliProvider;
      }
    }
  }

  sanitizeAntigravityModelsInSnapshot(snap);

  // Which benchmark belongs to which domain is app data, not user data: always the current list
  const { benchmarkDomains, benchmarkSources } = createEmptySeedState();
  snap.benchmarkDomains = benchmarkDomains;
  snap.benchmarkSources = benchmarkSources;

  if (snap.routingRules && typeof snap.routingRules === 'object') {
    for (const [id, rule] of Object.entries(snap.routingRules as Record<string, unknown>)) {
      if (!rule || typeof rule !== 'object') continue;
      const rec = rule as { weights?: Record<string, number> };
      rec.weights = upgradeRoutingWeights(id, rec.weights ?? {});
    }
  }

  return snap;
}

/**
 * Append-only SQLite Event Ledger backed by Node.js 24 native `node:sqlite` (`DatabaseSync`).
 *
 * Tables:
 * - `events`: immutable canonical event log (source of truth)
 * - `snapshots`: rebuildable projection cache
 * - `kv_meta`: schema version, workspace seed mode, and encrypted local secrets vault
 */
export class EventStore {
  readonly dbPath: string;
  private readonly db: DatabaseSync;
  private readonly backupsDir?: string;
  private vaultSecretKey: Buffer | null = null;
  private closed = false;

  constructor(options: EventStoreOptions | string) {
    const resolved: EventStoreOptions =
      typeof options === 'string' ? { dbPath: options } : options;
    this.dbPath = resolved.dbPath;
    this.backupsDir = resolved.backupsDir;

    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }

    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA busy_timeout = 5000;');

    if (this.dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA synchronous = NORMAL;');
    }
    this.db.exec('PRAGMA foreign_keys = ON;');

    this.initializeSchema();

    if (resolved.vaultKey) {
      this.vaultSecretKey = crypto.createHash('sha256').update(resolved.vaultKey).digest();
    }
  }

  private initializeSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kv_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    const currentVersionRaw = this.getMeta('schema_version');
    const currentVersion = currentVersionRaw ? Number(currentVersionRaw) : 0;

    if (currentVersion > 0 && currentVersion < EVENT_STORE_SCHEMA_VERSION) {
      this.checkpointWal();
      backupDatabase(this.dbPath, {
        backupsDir: this.backupsDir,
        label: `pre-v${EVENT_STORE_SCHEMA_VERSION}`,
      });
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT UNIQUE NOT NULL,
        ts TEXT NOT NULL,
        type TEXT NOT NULL,
        actor_json TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_events_entity
        ON events(entity_type, entity_id);

      CREATE INDEX IF NOT EXISTS idx_events_type
        ON events(type);

      CREATE TABLE IF NOT EXISTS snapshots (
        id TEXT PRIMARY KEY,
        seq INTEGER NOT NULL,
        state_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    if (currentVersion !== EVENT_STORE_SCHEMA_VERSION) {
      this.setMeta('schema_version', String(EVENT_STORE_SCHEMA_VERSION));
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error('EventStore is closed');
    }
  }

  private rowToEvent(row: RawEventRow): CanonicalEvent {
    const parsed = {
      seq: Number(row.seq),
      id: row.id,
      ts: row.ts,
      type: row.type,
      actor: JSON.parse(row.actor_json),
      entityType: row.entity_type,
      entityId: row.entity_id,
      payload: JSON.parse(row.payload_json),
    };
    return CanonicalEventSchema.parse(parsed);
  }

  /**
   * Appends a new canonical event to the immutable event log and returns the
   * persisted `CanonicalEvent` with its assigned monotonic `seq`.
   */
  append(newEvent: NewCanonicalEvent): CanonicalEvent {
    this.assertOpen();
    const validated = NewCanonicalEventSchema.parse(newEvent);
    const id = validated.id ?? `evt_${crypto.randomUUID()}`;
    const ts = validated.ts ?? new Date().toISOString();

    const stmt = this.db.prepare(`
      INSERT INTO events (id, ts, type, actor_json, entity_type, entity_id, payload_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    const actorJson = JSON.stringify(validated.actor);
    const payloadJson = JSON.stringify(validated.payload);

    const result = stmt.run(
      id,
      ts,
      validated.type,
      actorJson,
      validated.entityType,
      validated.entityId,
      payloadJson,
    );

    const seq = Number(result.lastInsertRowid);
    return CanonicalEventSchema.parse({
      id,
      seq,
      ts,
      type: validated.type,
      actor: JSON.parse(actorJson),
      entityType: validated.entityType,
      entityId: validated.entityId,
      payload: JSON.parse(payloadJson),
    });
  }

  /**
   * Lists canonical events strictly after `seq`, ordered by `seq ASC`.
   */
  listSince(seq: number, limit?: number): CanonicalEvent[] {
    this.assertOpen();
    if (limit !== undefined) {
      const stmt = this.db.prepare(`
        SELECT seq, id, ts, type, actor_json, entity_type, entity_id, payload_json
        FROM events
        WHERE seq > ?
        ORDER BY seq ASC
        LIMIT ?
      `);
      const rows = stmt.all(seq, limit) as unknown as RawEventRow[];
      return rows.map((row) => this.rowToEvent(row));
    }

    const stmt = this.db.prepare(`
      SELECT seq, id, ts, type, actor_json, entity_type, entity_id, payload_json
      FROM events
      WHERE seq > ?
      ORDER BY seq ASC
    `);
    const rows = stmt.all(seq) as unknown as RawEventRow[];
    return rows.map((row) => this.rowToEvent(row));
  }

  /**
   * Lists every event in the append-only ledger ordered by `seq ASC`.
   */
  listAll(): CanonicalEvent[] {
    return this.listSince(0);
  }

  /**
   * Lists all events targeting a specific entity ordered by `seq ASC`.
   */
  listByEntity(entityType: EntityType, entityId: string): CanonicalEvent[] {
    this.assertOpen();
    const stmt = this.db.prepare(`
      SELECT seq, id, ts, type, actor_json, entity_type, entity_id, payload_json
      FROM events
      WHERE entity_type = ? AND entity_id = ?
      ORDER BY seq ASC
    `);
    const rows = stmt.all(entityType, entityId) as unknown as RawEventRow[];
    return rows.map((row) => this.rowToEvent(row));
  }

  /**
   * Returns the latest sequence number in `events`, or `0` if empty.
   */
  getHeadSeq(): number {
    this.assertOpen();
    const stmt = this.db.prepare('SELECT MAX(seq) AS head_seq FROM events');
    const row = stmt.get() as { head_seq: number | null } | undefined;
    return row?.head_seq ? Number(row.head_seq) : 0;
  }

  /**
   * Clears all events and cached snapshots (primarily for testing or hard purge).
   */
  clearAll(): void {
    this.assertOpen();
    this.db.exec('DELETE FROM events;');
    this.db.exec('DELETE FROM snapshots;');
    this.db.exec("DELETE FROM sqlite_sequence WHERE name = 'events';");
  }

  /**
   * Saves a rebuildable projection snapshot at sequence `seq`.
   */
  saveSnapshot(seq: number, state: WorkspaceSnapshot, id = 'primary'): void {
    this.assertOpen();
    const updatedAt = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO snapshots (id, seq, state_json, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        seq = excluded.seq,
        state_json = excluded.state_json,
        updated_at = excluded.updated_at
    `);
    stmt.run(id, seq, JSON.stringify(state), updatedAt);
  }

  /**
   * Loads the cached projection snapshot, or `null` if none exists.
   */
  loadSnapshot(id = 'primary'): StoredSnapshot | null {
    this.assertOpen();
    const stmt = this.db.prepare(`
      SELECT id, seq, state_json, updated_at
      FROM snapshots
      WHERE id = ?
    `);
    const row = stmt.get(id) as RawSnapshotRow | undefined;
    if (!row) {
      return null;
    }
    const rawJson: unknown = JSON.parse(row.state_json);
    const state = WorkspaceSnapshotSchema.parse(migrateLegacySnapshot(rawJson));
    return {
      id: row.id,
      seq: Number(row.seq),
      state,
      updatedAt: row.updated_at,
    };
  }

  /**
   * Drops the cached projection snapshot so the next boot or rebuild replays from `events`.
   */
  deleteSnapshot(id = 'primary'): void {
    this.assertOpen();
    const stmt = this.db.prepare('DELETE FROM snapshots WHERE id = ?');
    stmt.run(id);
  }

  getMeta(key: string): string | null {
    this.assertOpen();
    const stmt = this.db.prepare('SELECT value FROM kv_meta WHERE key = ?');
    const row = stmt.get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  setMeta(key: string, value: string): void {
    this.assertOpen();
    const stmt = this.db.prepare(`
      INSERT INTO kv_meta (key, value)
      VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);
    stmt.run(key, value);
  }

  deleteMeta(key: string): void {
    this.assertOpen();
    const stmt = this.db.prepare('DELETE FROM kv_meta WHERE key = ?');
    stmt.run(key);
  }

  private getOrCreateVaultKey(): Buffer {
    if (this.vaultSecretKey) {
      return this.vaultSecretKey;
    }
    let storedHex = this.getMeta(VAULT_KEY_META);
    if (!storedHex) {
      storedHex = crypto.randomBytes(32).toString('hex');
      this.setMeta(VAULT_KEY_META, storedHex);
    }
    this.vaultSecretKey = Buffer.from(storedHex, 'hex');
    return this.vaultSecretKey;
  }

  /**
   * Encrypts and stores a local secret value in `kv_meta` using AES-256-GCM.
   * Secret values are never written to events, logs, or handoff packets.
   */
  setSecret(key: string, plaintext: string): void {
    this.assertOpen();
    const encKey = this.getOrCreateVaultKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const payload = JSON.stringify({
      v: 1,
      iv: iv.toString('base64'),
      tag: authTag.toString('base64'),
      data: ciphertext.toString('base64'),
    });
    this.setMeta(`${VAULT_PREFIX}${key}`, payload);
  }

  /**
   * Decrypts and returns a stored local secret, or `null` if not found.
   */
  getSecret(key: string): string | null {
    this.assertOpen();
    const raw = this.getMeta(`${VAULT_PREFIX}${key}`);
    if (!raw) return null;
    const encKey = this.getOrCreateVaultKey();
    const parsed = JSON.parse(raw) as { v: number; iv: string; tag: string; data: string };
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      encKey,
      Buffer.from(parsed.iv, 'base64'),
    );
    decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(parsed.data, 'base64')),
      decipher.final(),
    ]);
    return plaintext.toString('utf8');
  }

  listSecretKeys(): string[] {
    this.assertOpen();
    const stmt = this.db.prepare('SELECT key, value FROM kv_meta WHERE key LIKE ? ORDER BY key ASC');
    const rows = stmt.all(`${VAULT_PREFIX}%`) as unknown as RawMetaRow[];
    return rows.map((row) => row.key.slice(VAULT_PREFIX.length));
  }

  deleteSecret(key: string): void {
    this.assertOpen();
    this.deleteMeta(`${VAULT_PREFIX}${key}`);
  }

  /**
   * Flushes and truncates the SQLite WAL file into the main database file.
   * No-op for `:memory:` databases.
   */
  checkpointWal(): void {
    this.assertOpen();
    if (this.dbPath === ':memory:') {
      return;
    }
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }
}
