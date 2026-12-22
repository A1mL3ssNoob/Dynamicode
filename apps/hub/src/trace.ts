import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

/**
 * Usage trace: one JSON line per thing the user did and what the app did in response.
 * It is written only to this machine and leaves it only when the user exports and sends it.
 */
export interface TraceEntry {
  /** ISO time */
  t: string;
  /** Where it was observed */
  src: 'ui' | 'hub';
  kind: string;
  [field: string]: unknown;
}

const KEEP_DAYS = 14;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const FLUSH_MS = 500;
const MAX_DEPTH = 6;

export interface TraceLimits {
  maxString: number;
  maxItems: number;
}
const DEFAULT_LIMITS: TraceLimits = { maxString: 500, maxItems: 20 };

const SECRET_KEY_RE = /token(?!s)|secret|passw|api[-_]?key|authorization|cookie|credential|private[-_]?key|base64/i;
const SECRET_VALUE_RE =
  /\b(?:sk|pk|rk)-[\w-]{16,}|\bgh[opsur]_\w{20,}|\bgithub_pat_\w{20,}|\bxox[a-z]-[\w-]{10,}|\bAIza[\w-]{30,}|\bAKIA[A-Z0-9]{16}|\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*|\bBearer\s+[\w.~+/-]{12,}=*|(?<=[?&][\w-]*(?:token|key|secret)=)[^&\s"']+/gi;

const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.-]+/g;

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const HOME_RE = new RegExp(escapeRe(os.homedir()).replace(/\\\\|\//g, '[\\\\/]+'), 'gi');

function cleanString(value: string, max: number): string {
  // Cut first: a pasted log can be megabytes. The margin keeps a secret on the edge matchable.
  const text = value
    .slice(0, max + 400)
    .replace(SECRET_VALUE_RE, '[已隐藏]')
    .replace(EMAIL_RE, '[邮箱]')
    .replace(HOME_RE, '~');
  return value.length > max ? `${text.slice(0, max)}…(共 ${value.length} 字)` : text;
}

/** Drops secrets and email addresses, shortens long values, and replaces the home directory (which holds the user name). */
export function sanitizeForTrace(value: unknown, limits = DEFAULT_LIMITS, depth = 0): unknown {
  if (typeof value === 'string') return cleanString(value, limits.maxString);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '…';
  if (value instanceof Error) return cleanString(value.stack ?? value.message, 2_000);
  if (Array.isArray(value)) {
    const items = value.slice(0, limits.maxItems).map((v) => sanitizeForTrace(v, limits, depth + 1));
    return value.length > limits.maxItems ? [...items, `…(共 ${value.length} 项)`] : items;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => [
      key,
      typeof v === 'string' && v && SECRET_KEY_RE.test(key)
        ? '[已隐藏]'
        : sanitizeForTrace(v, limits, depth + 1),
    ]),
  );
}

const pad = (n: number): string => String(n).padStart(2, '0');
const localDay = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export class TraceRecorder {
  enabled = true;
  private queue: string[] = [];
  private timer: NodeJS.Timeout | null = null;
  private file = '';
  private fileBytes = 0;

  /** `dir: null` records nothing (in-memory test hubs). */
  constructor(private readonly dir: string | null) {}

  write(
    src: TraceEntry['src'],
    kind: string,
    data: Record<string, unknown> = {},
    options: { at?: string; limits?: TraceLimits } = {},
  ): void {
    if (!this.dir || !this.enabled) return;
    const clean = sanitizeForTrace(data, options.limits) as Record<string, unknown>;
    this.queue.push(JSON.stringify({ ...clean, t: options.at ?? new Date().toISOString(), src, kind }));
    this.timer ??= setTimeout(() => this.flush(), FLUSH_MS);
    this.timer.unref?.();
  }

  /** Synchronous so that the last lines before a crash or exit are kept. */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.dir || this.queue.length === 0) return;
    const lines = `${this.queue.join('\n')}\n`;
    this.queue = [];
    try {
      const file = path.join(this.dir, `${localDay(new Date())}.jsonl`);
      if (file !== this.file) {
        fs.mkdirSync(this.dir, { recursive: true });
        this.file = file;
        this.fileBytes = fs.existsSync(file) ? fs.statSync(file).size : 0;
        this.prune();
      }
      if (this.fileBytes > MAX_FILE_BYTES) return;
      fs.appendFileSync(file, lines);
      this.fileBytes += Buffer.byteLength(lines);
      if (this.fileBytes > MAX_FILE_BYTES) {
        // Say so in the file, or the rest of the day would look like nothing happened
        fs.appendFileSync(file, `${JSON.stringify({ t: new Date().toISOString(), src: 'hub', kind: 'full' })}\n`);
      }
    } catch {
      // Tracing must never break the app (disk full, folder locked)
    }
  }

  private listFiles(): string[] {
    if (!this.dir || !fs.existsSync(this.dir)) return [];
    return fs
      .readdirSync(this.dir)
      .filter((name) => /^\d{4}-\d\d-\d\d\.jsonl$/.test(name))
      .sort();
  }

  private prune(): void {
    for (const name of this.listFiles().slice(0, -KEEP_DAYS)) {
      fs.rmSync(path.join(this.dir!, name), { force: true });
    }
  }

  /** Packs all kept days into one file the user can send. `context` becomes its first line. */
  export(destDir: string, context: Record<string, unknown>): string {
    this.flush();
    const files = this.listFiles();
    if (files.length === 0) throw new Error('还没有使用轨迹');
    const now = new Date();
    const head = { ...(sanitizeForTrace(context) as object), t: now.toISOString(), src: 'hub', kind: 'export' };
    const body = files.map((name) => fs.readFileSync(path.join(this.dir!, name)));
    const stamp = `${localDay(now)}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const out = path.join(destDir, `dynamicode-trace-${stamp}.jsonl.gz`);
    fs.writeFileSync(out, gzipSync(Buffer.concat([Buffer.from(`${JSON.stringify(head)}\n`), ...body])));
    return out;
  }

  /** Also records this process's warnings, errors and crashes. Call once, from an entry point. */
  captureProcess(): void {
    for (const level of ['warn', 'error'] as const) {
      const original = console[level].bind(console);
      console[level] = (...args: unknown[]) => {
        this.write('hub', `log.${level}`, { args });
        original(...args);
      };
    }
    process.on('uncaughtExceptionMonitor', (err) => {
      this.write('hub', 'crash', { error: err });
      this.flush();
    });
  }
}

export function defaultTraceExportDir(fallback: string): string {
  const downloads = path.join(os.homedir(), 'Downloads');
  return fs.existsSync(downloads) ? downloads : fallback;
}

/** Opens the folder with the file selected. Best effort. */
export function revealFile(file: string): void {
  const [cmd, args] =
    process.platform === 'win32'
      ? ['explorer.exe', [`/select,${file}`]]
      : process.platform === 'darwin'
        ? ['open', ['-R', file]]
        : ['xdg-open', [path.dirname(file)]];
  execFile(cmd as string, args as string[], () => {});
}
