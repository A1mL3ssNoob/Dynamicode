import { execFile } from 'node:child_process';
import { z } from 'zod';
import type {
  CiCheck,
  CiCheckStatus,
  CiRun,
  CiRunResult,
  DiffLine,
  ReviewFileStat,
} from '@dynamic/protocol';

export type GitHubCliUnavailableReason =
  | 'missing_cli'
  | 'unauthenticated'
  | 'not_github_repo'
  | 'timeout'
  | 'command_failed'
  | 'parse_error';

export interface GitHubCliResult<T = unknown> {
  available: boolean;
  reason?: GitHubCliUnavailableReason;
  error?: string;
  data?: T;
}

export interface CommandExecutionInput {
  command: string;
  args: string[];
  cwd?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export interface CommandExecutionOutput {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  errorCode?: string;
  timedOut?: boolean;
  message?: string;
}

export type CommandRunner = (input: CommandExecutionInput) => Promise<CommandExecutionOutput>;

export interface GitHubCliAdapterOptions {
  cwd?: string;
  ghBinary?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  runner?: CommandRunner;
}

export const GhAuthorSchema = z
  .object({
    login: z.string().optional(),
    name: z.string().optional(),
  })
  .passthrough();

export const GhPullRequestSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  state: z.string().optional(),
  isDraft: z.boolean().optional(),
  url: z.string().optional(),
  headRefName: z.string().optional(),
  baseRefName: z.string().optional(),
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
  changedFiles: z.number().int().nonnegative().optional(),
  mergeable: z.string().optional(),
  body: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  author: GhAuthorSchema.optional(),
});
export type GhPullRequest = z.infer<typeof GhPullRequestSchema>;

export const GhCheckRawSchema = z
  .object({
    name: z.string(),
    state: z.string().optional(),
    bucket: z.string().optional(),
    conclusion: z.string().optional(),
    startedAt: z.string().nullable().optional(),
    completedAt: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    link: z.string().nullable().optional(),
    workflow: z.string().nullable().optional(),
  })
  .passthrough();
export type GhCheckRaw = z.infer<typeof GhCheckRawSchema>;

export interface GhAuthStatus {
  authenticated: boolean;
  host?: string;
  account?: string;
  rawOutput: string;
}

export interface ParsedDiffFile {
  path: string;
  add: number;
  del: number;
  lines: DiffLine[];
}

export interface ParsedPrDiff {
  files: ReviewFileStat[];
  fileDiffs: ParsedDiffFile[];
  totalAdd: number;
  totalDel: number;
  raw: string;
}

export interface CreateDraftPrParams {
  title: string;
  body?: string;
  base?: string;
  head?: string;
  cwd?: string;
}

export interface MergePrOptions {
  method?: 'merge' | 'squash' | 'rebase';
  deleteBranch?: boolean;
  cwd?: string;
}

export interface ListPrOptions {
  state?: 'open' | 'closed' | 'merged' | 'all';
  limit?: number;
  cwd?: string;
}

const DEFAULT_TIMEOUT_MS = 15_000;

export function createDefaultCommandRunner(): CommandRunner {
  return (input: CommandExecutionInput): Promise<CommandExecutionOutput> =>
    new Promise((resolve) => {
      execFile(
        input.command,
        input.args,
        {
          cwd: input.cwd,
          timeout: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          env: input.env ?? process.env,
          maxBuffer: 16 * 1024 * 1024,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          if (!error) {
            resolve({
              exitCode: 0,
              stdout: String(stdout ?? ''),
              stderr: String(stderr ?? ''),
            });
            return;
          }

          const errObj = error as NodeJS.ErrnoException & {
            code?: string | number;
            killed?: boolean;
            signal?: string | null;
          };
          const exitCode = typeof errObj.code === 'number' ? errObj.code : null;
          const errorCode = typeof errObj.code === 'string' ? errObj.code : undefined;
          const timedOut = Boolean(errObj.killed && errObj.signal === 'SIGTERM');

          resolve({
            exitCode,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
            errorCode,
            timedOut,
            message: errObj.message,
          });
        },
      );
    });
}

function classifyGhFailure(out: CommandExecutionOutput): {
  available: boolean;
  reason: GitHubCliUnavailableReason;
  error: string;
} {
  if (out.errorCode === 'ENOENT') {
    return {
      available: false,
      reason: 'missing_cli',
      error: '未找到本地 GitHub CLI (`gh`)，请先安装并加入 PATH。',
    };
  }

  if (out.timedOut) {
    return {
      available: false,
      reason: 'timeout',
      error: '执行 `gh` 命令超时。',
    };
  }

  const combined = `${out.stderr}\n${out.stdout}\n${out.message ?? ''}`.trim();
  const lower = combined.toLowerCase();

  if (
    lower.includes('not logged into any github hosts') ||
    lower.includes('gh auth login') ||
    lower.includes('authentication failed') ||
    lower.includes('to get started with github cli, please run') ||
    lower.includes('no oauth token') ||
    lower.includes('bad credentials')
  ) {
    return {
      available: false,
      reason: 'unauthenticated',
      error: 'GitHub CLI 尚未登录，请先运行 `gh auth login`。',
    };
  }

  if (
    lower.includes('not a git repository') ||
    lower.includes('could not resolve to a repository') ||
    lower.includes('none of the git remotes configured for this directory') ||
    lower.includes('no git remotes found') ||
    lower.includes('failed to run git')
  ) {
    return {
      available: false,
      reason: 'not_github_repo',
      error: '当前目录不是有效的 GitHub 仓库。',
    };
  }

  return {
    available: true,
    reason: 'command_failed',
    error: combined || `gh 命令退出失败 (code=${String(out.exitCode)})`,
  };
}

function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

function mapSingleCheckStatus(raw: GhCheckRaw): CiCheckStatus {
  const bucket = (raw.bucket ?? '').toLowerCase();
  if (bucket === 'pass') return 'ok';
  if (bucket === 'fail') return 'fail';
  if (bucket === 'skipping') return 'skip';
  if (bucket === 'cancel') return 'fail';
  if (bucket === 'pending') {
    const st = (raw.state ?? '').toUpperCase();
    if (st === 'QUEUED' || st === 'WAITING' || st === 'PENDING') return 'wait';
    return 'run';
  }

  const state = (raw.conclusion || raw.state || '').toUpperCase();
  switch (state) {
    case 'SUCCESS':
    case 'PASS':
    case 'COMPLETED':
      return 'ok';
    case 'FAILURE':
    case 'FAIL':
    case 'ERROR':
    case 'TIMED_OUT':
    case 'STARTUP_FAILURE':
    case 'ACTION_REQUIRED':
    case 'CANCELLED':
      return 'fail';
    case 'IN_PROGRESS':
      return 'run';
    case 'QUEUED':
    case 'WAITING':
    case 'PENDING':
    case 'EXPECTED':
      return 'wait';
    case 'SKIPPED':
    case 'NEUTRAL':
    case 'STALE':
      return 'skip';
    default:
      return 'wait';
  }
}

/**
 * Convert raw `gh pr checks --json ...` entries into a `@dynamic/protocol` `CiRun`.
 */
export function mapGhChecksToCiRun(
  prNumber: number,
  rawChecks: GhCheckRaw[],
  options?: {
    runNumber?: number;
    time?: string;
    failedLog?: string;
    provider?: string;
  },
): CiRun {
  let minStart = Number.POSITIVE_INFINITY;
  let maxEnd = 0;

  const checks: CiCheck[] = rawChecks.map((raw) => {
    const status = mapSingleCheckStatus(raw);
    let dur = status === 'skip' ? '—' : '';

    if (raw.startedAt && raw.completedAt) {
      const s = Date.parse(raw.startedAt);
      const e = Date.parse(raw.completedAt);
      if (Number.isFinite(s) && Number.isFinite(e) && e >= s) {
        dur = formatDurationMs(e - s);
        if (s < minStart) minStart = s;
        if (e > maxEnd) maxEnd = e;
      }
    }

    const note = raw.description?.trim() || undefined;
    return {
      name: raw.name,
      status,
      dur,
      ...(note ? { note } : {}),
    };
  });

  const result: CiRunResult = checks.some((c) => c.status === 'fail')
    ? 'fail'
    : checks.some((c) => c.status === 'run' || c.status === 'wait')
      ? 'run'
      : 'ok';

  const totalDur =
    Number.isFinite(minStart) && maxEnd >= minStart ? formatDurationMs(maxEnd - minStart) : '';

  const now = new Date();
  const defaultTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  return {
    pr: prNumber,
    provider: options?.provider ?? 'GitHub Actions',
    runs: [
      {
        n: options?.runNumber ?? 1,
        time: options?.time ?? defaultTime,
        result,
        dur: totalDur,
        checks,
        ...(options?.failedLog ? { log: options.failedLog } : {}),
      },
    ],
  };
}

/**
 * Parse a unified git/PR diff string into structured file stats (`ReviewFileStat`) and `DiffLine` arrays.
 */
export function parseUnifiedDiff(diffText: string): ParsedPrDiff {
  const fileDiffs: ParsedDiffFile[] = [];
  const rawLines = diffText.replace(/\r\n/g, '\n').split('\n');

  let current: ParsedDiffFile | null = null;
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;

  for (const line of rawLines) {
    if (line.startsWith('diff --git ')) {
      if (current) fileDiffs.push(current);
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      const path = match ? match[2] : line.slice('diff --git '.length).trim();
      current = { path, add: 0, del: 0, lines: [] };
      inHunk = false;
      continue;
    }

    if (!current) continue;

    if (line.startsWith('+++ b/')) {
      current.path = line.slice('+++ b/'.length);
      continue;
    }
    if (line.startsWith('--- ') || line.startsWith('index ') || line.startsWith('new file ') || line.startsWith('deleted file ')) {
      continue;
    }

    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      oldLine = Number.parseInt(hunk[1], 10);
      newLine = Number.parseInt(hunk[2], 10);
      inHunk = true;
      continue;
    }

    if (!inHunk) continue;

    if (line.startsWith('+') && !line.startsWith('+++')) {
      current.add += 1;
      current.lines.push({ kind: 'add', line: newLine, code: line.slice(1) });
      newLine += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      current.del += 1;
      current.lines.push({ kind: 'del', line: oldLine, code: line.slice(1) });
      oldLine += 1;
    } else if (line.startsWith(' ')) {
      current.lines.push({ kind: 'ctx', line: newLine, code: line.slice(1) });
      oldLine += 1;
      newLine += 1;
    }
  }

  if (current) fileDiffs.push(current);

  const files: ReviewFileStat[] = fileDiffs.map((f) => ({
    path: f.path,
    add: f.add,
    del: f.del,
  }));

  const totalAdd = files.reduce((sum, f) => sum + f.add, 0);
  const totalDel = files.reduce((sum, f) => sum + f.del, 0);

  return {
    files,
    fileDiffs,
    totalAdd,
    totalDel,
    raw: diffText,
  };
}

/**
 * L1 Native GitHub CLI (`gh`) Adapter.
 *
 * Wraps the local official `gh` binary without spawning an interactive shell,
 * returning structured `{ available, reason?, error?, data? }` results on all errors.
 */
export class GitHubCliAdapter {
  private readonly cwd?: string;
  private readonly ghBinary: string;
  private readonly timeoutMs: number;
  private readonly env?: NodeJS.ProcessEnv;
  private readonly runner: CommandRunner;

  constructor(options: GitHubCliAdapterOptions = {}) {
    this.cwd = options.cwd;
    this.ghBinary = options.ghBinary ?? 'gh';
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.env = options.env;
    this.runner = options.runner ?? createDefaultCommandRunner();
  }

  private async execGh(args: string[], cwd?: string): Promise<CommandExecutionOutput> {
    return this.runner({
      command: this.ghBinary,
      args,
      cwd: cwd ?? this.cwd,
      timeoutMs: this.timeoutMs,
      env: this.env,
    });
  }

  /**
   * Run `gh auth status` and parse authentication details.
   */
  async checkAuthStatus(cwd?: string): Promise<GitHubCliResult<GhAuthStatus>> {
    const out = await this.execGh(['auth', 'status'], cwd);
    const combined = `${out.stdout}\n${out.stderr}`.trim();

    if (out.exitCode !== 0) {
      const failure = classifyGhFailure(out);
      return {
        available: failure.available,
        reason: failure.reason,
        error: failure.error,
      };
    }

    const hostMatch = /Logged in to ([^\s]+)\s+account\s+([^\s(]+)/i.exec(combined);
    const altAccountMatch = /Logged in to ([^\s]+) as ([^\s(]+)/i.exec(combined);
    const host = hostMatch?.[1] ?? altAccountMatch?.[1];
    const account = hostMatch?.[2] ?? altAccountMatch?.[2];

    return {
      available: true,
      data: {
        authenticated: true,
        ...(host ? { host } : {}),
        ...(account ? { account } : {}),
        rawOutput: combined,
      },
    };
  }

  /**
   * Run `gh pr list --json ...`.
   */
  async listPullRequests(options: ListPrOptions = {}): Promise<GitHubCliResult<GhPullRequest[]>> {
    const fields =
      'number,title,state,isDraft,url,headRefName,baseRefName,additions,deletions,changedFiles,createdAt,updatedAt,author';
    const args = ['pr', 'list', '--json', fields];
    if (options.state) args.push('--state', options.state);
    if (options.limit) args.push('--limit', String(options.limit));

    const out = await this.execGh(args, options.cwd);
    if (out.exitCode !== 0) {
      const failure = classifyGhFailure(out);
      return { available: failure.available, reason: failure.reason, error: failure.error };
    }

    try {
      const parsed = z.array(GhPullRequestSchema).parse(JSON.parse(out.stdout || '[]'));
      return { available: true, data: parsed };
    } catch (err) {
      return {
        available: true,
        reason: 'parse_error',
        error: `解析 gh pr list 输出失败: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  /**
   * Run `gh pr view <num> --json ...`.
   */
  async viewPullRequest(
    prNumber: number,
    options?: { cwd?: string },
  ): Promise<GitHubCliResult<GhPullRequest>> {
    const fields =
      'number,title,state,isDraft,url,headRefName,baseRefName,additions,deletions,changedFiles,mergeable,body,createdAt,updatedAt,author';
    const out = await this.execGh(['pr', 'view', String(prNumber), '--json', fields], options?.cwd);
    if (out.exitCode !== 0) {
      const failure = classifyGhFailure(out);
      return { available: failure.available, reason: failure.reason, error: failure.error };
    }

    try {
      const parsed = GhPullRequestSchema.parse(JSON.parse(out.stdout));
      return { available: true, data: parsed };
    } catch (err) {
      return {
        available: true,
        reason: 'parse_error',
        error: `解析 gh pr view 输出失败: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  /**
   * Run `gh pr diff <num>` and parse into file stats & diff lines.
   */
  async getPullRequestDiff(
    prNumber: number,
    options?: { cwd?: string },
  ): Promise<GitHubCliResult<ParsedPrDiff>> {
    const out = await this.execGh(['pr', 'diff', String(prNumber)], options?.cwd);
    if (out.exitCode !== 0) {
      const failure = classifyGhFailure(out);
      return { available: failure.available, reason: failure.reason, error: failure.error };
    }

    return {
      available: true,
      data: parseUnifiedDiff(out.stdout),
    };
  }

  /**
   * Run `gh pr checks <num> --json ...` and map directly into a `@dynamic/protocol` `CiRun`.
   */
  async getPullRequestChecks(
    prNumber: number,
    options?: { cwd?: string; runNumber?: number; failedLog?: string },
  ): Promise<GitHubCliResult<CiRun>> {
    const fields = 'name,state,bucket,startedAt,completedAt,description,link,workflow';
    const out = await this.execGh(
      ['pr', 'checks', String(prNumber), '--json', fields],
      options?.cwd,
    );

    // Note: `gh pr checks` returns exit code 8 when checks are pending or failing in some versions,
    // while still writing valid JSON to stdout. Only fail if stdout is empty or unparseable.
    const trimmedStdout = out.stdout.trim();
    if (out.exitCode !== 0 && !trimmedStdout.startsWith('[')) {
      const failure = classifyGhFailure(out);
      return { available: failure.available, reason: failure.reason, error: failure.error };
    }

    try {
      const rawChecks = z.array(GhCheckRawSchema).parse(JSON.parse(trimmedStdout || '[]'));
      const ciRun = mapGhChecksToCiRun(prNumber, rawChecks, {
        runNumber: options?.runNumber,
        failedLog: options?.failedLog,
      });
      return { available: true, data: ciRun };
    } catch (err) {
      return {
        available: true,
        reason: 'parse_error',
        error: `解析 gh pr checks 输出失败: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  /**
   * Run `gh run view <id> --log-failed`.
   */
  async getRunFailedLog(
    runId: string | number,
    options?: { cwd?: string },
  ): Promise<GitHubCliResult<string>> {
    const out = await this.execGh(['run', 'view', String(runId), '--log-failed'], options?.cwd);
    if (out.exitCode !== 0) {
      const failure = classifyGhFailure(out);
      return { available: failure.available, reason: failure.reason, error: failure.error };
    }

    return {
      available: true,
      data: out.stdout,
    };
  }

  /**
   * Run `gh pr create --draft`.
   */
  async createDraftPullRequest(
    params: CreateDraftPrParams,
  ): Promise<GitHubCliResult<{ url: string; prNumber?: number }>> {
    const args = ['pr', 'create', '--draft', '--title', params.title];
    if (params.body !== undefined) {
      args.push('--body', params.body);
    } else {
      args.push('--body', '');
    }
    if (params.base) args.push('--base', params.base);
    if (params.head) args.push('--head', params.head);

    const out = await this.execGh(args, params.cwd);
    if (out.exitCode !== 0) {
      const failure = classifyGhFailure(out);
      return { available: failure.available, reason: failure.reason, error: failure.error };
    }

    const url = out.stdout.trim().split(/\r?\n/).pop()?.trim() ?? '';
    const numMatch = /\/pull\/(\d+)/.exec(url);
    const prNumber = numMatch ? Number.parseInt(numMatch[1], 10) : undefined;

    return {
      available: true,
      data: {
        url,
        ...(prNumber ? { prNumber } : {}),
      },
    };
  }

  /**
   * Run `gh pr merge <num>`.
   */
  async mergePullRequest(
    prNumber: number,
    options: MergePrOptions = {},
  ): Promise<GitHubCliResult<{ merged: boolean; output: string }>> {
    const args = ['pr', 'merge', String(prNumber)];
    if (options.method === 'squash') args.push('--squash');
    else if (options.method === 'rebase') args.push('--rebase');
    else if (options.method === 'merge') args.push('--merge');
    if (options.deleteBranch) args.push('--delete-branch');

    const out = await this.execGh(args, options.cwd);
    if (out.exitCode !== 0) {
      const failure = classifyGhFailure(out);
      return { available: failure.available, reason: failure.reason, error: failure.error };
    }

    return {
      available: true,
      data: {
        merged: true,
        output: `${out.stdout}\n${out.stderr}`.trim(),
      },
    };
  }
}
