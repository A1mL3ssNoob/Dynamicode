import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { DiffLine } from '@dynamic/protocol';
import {
  assertValidRepoRelativePath,
  normalizeLineEndings,
  normalizeToPosix,
} from '../path-utils.js';

export interface GitExecResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  error?: string;
}

export interface GitStatusEntry {
  path: string;
  indexStatus: string;
  worktreeStatus: string;
  origPath?: string;
}

export interface GitStatusResult {
  ok: boolean;
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  clean: boolean;
  staged: GitStatusEntry[];
  unstaged: GitStatusEntry[];
  untracked: string[];
  entries: GitStatusEntry[];
  error?: string;
}

export interface GitDiffOptions {
  staged?: boolean;
  baseRef?: string;
  targetRef?: string;
  paths?: string[];
  contextLines?: number;
  maxDiffBytes?: number;
}

export interface GitDiffFileStat {
  path: string;
  add: number;
  del: number;
}

export interface GitDiffResult {
  ok: boolean;
  raw: string;
  truncated: boolean;
  files: GitDiffFileStat[];
  totalAdd: number;
  totalDel: number;
  diffLines: DiffLine[];
  error?: string;
}

export interface GitWorktreeCreateOptions {
  baseRef?: string;
  createBranch?: boolean;
  detach?: boolean;
}

export interface GitWorktreeCreateResult {
  ok: boolean;
  path: string;
  branch: string;
  headCommit?: string;
  stdout: string;
  stderr: string;
  error?: string;
}

export interface GitWorktreeRemoveResult {
  ok: boolean;
  path: string;
  stdout: string;
  stderr: string;
  error?: string;
}

export interface GitCommitOptions {
  stageAll?: boolean;
  paths?: string[];
  allowEmpty?: boolean;
  authorName?: string;
  authorEmail?: string;
}

export interface GitCommitResult {
  ok: boolean;
  commitHash?: string;
  shortHash?: string;
  summary?: string;
  stdout: string;
  stderr: string;
  error?: string;
}

const DEFAULT_GIT_TIMEOUT_MS = 30_000;

export function runGit(
  cwd: string,
  args: string[],
  options: { timeoutMs?: number; env?: NodeJS.ProcessEnv; maxBuffer?: number } = {},
): Promise<GitExecResult> {
  return new Promise((resolve) => {
    try {
      execFile(
        'git',
        args,
        {
          cwd: path.resolve(cwd),
          timeout: options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
          windowsHide: true,
          maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024,
          env: {
            ...process.env,
            GIT_TERMINAL_PROMPT: '0',
            ...options.env,
          },
        },
        (error, stdout, stderr) => {
          const outStr = normalizeLineEndings(String(stdout ?? ''), 'lf');
          const errStr = normalizeLineEndings(String(stderr ?? ''), 'lf');
          if (!error) {
            resolve({ ok: true, exitCode: 0, stdout: outStr, stderr: errStr });
            return;
          }
          const exitCode =
            typeof (error as NodeJS.ErrnoException & { code?: unknown }).code === 'number'
              ? ((error as unknown as { code: number }).code)
              : 1;
          resolve({
            ok: false,
            exitCode,
            stdout: outStr,
            stderr: errStr,
            error: errStr.trim() || error.message,
          });
        },
      );
    } catch (err) {
      resolve({
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: '',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

function parseUnifiedDiffLines(rawDiff: string, maxLines = 400): DiffLine[] {
  const lines: DiffLine[] = [];
  let newLineNum = 0;
  let oldLineNum = 0;

  for (const rawLine of rawDiff.split('\n')) {
    if (lines.length >= maxLines) break;
    const hunkMatch = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(rawLine);
    if (hunkMatch) {
      oldLineNum = Number(hunkMatch[1]);
      newLineNum = Number(hunkMatch[2]);
      continue;
    }
    if (
      rawLine.startsWith('diff --git ') ||
      rawLine.startsWith('index ') ||
      rawLine.startsWith('--- ') ||
      rawLine.startsWith('+++ ') ||
      rawLine.startsWith('\\ No newline')
    ) {
      continue;
    }
    if (rawLine.startsWith('+')) {
      lines.push({ kind: 'add', line: newLineNum, code: rawLine.slice(1) });
      newLineNum++;
    } else if (rawLine.startsWith('-')) {
      lines.push({ kind: 'del', line: oldLineNum, code: rawLine.slice(1) });
      oldLineNum++;
    } else if (rawLine.startsWith(' ')) {
      lines.push({ kind: 'ctx', line: newLineNum, code: rawLine.slice(1) });
      oldLineNum++;
      newLineNum++;
    }
  }

  return lines;
}

/**
 * Query structured `git status` for a local repository.
 */
export async function gitStatus(repoRoot: string): Promise<GitStatusResult> {
  const res = await runGit(repoRoot, ['status', '--porcelain=v1', '-b']);
  if (!res.ok) {
    return {
      ok: false,
      branch: '',
      ahead: 0,
      behind: 0,
      clean: false,
      staged: [],
      unstaged: [],
      untracked: [],
      entries: [],
      error: res.error,
    };
  }

  const lines = res.stdout.split('\n').filter((line) => line.length > 0);
  let branch = 'HEAD';
  let upstream: string | undefined;
  let ahead = 0;
  let behind = 0;
  const staged: GitStatusEntry[] = [];
  const unstaged: GitStatusEntry[] = [];
  const untracked: string[] = [];
  const entries: GitStatusEntry[] = [];

  for (const line of lines) {
    if (line.startsWith('## ')) {
      const header = line.slice(3).trim();
      const noCommitsMatch = /^No commits yet on (.+)$/.exec(header);
      if (noCommitsMatch) {
        branch = noCommitsMatch[1];
        continue;
      }
      const [branchPart, trackingBracket] = header.split(' [');
      const [localBranch, remoteBranch] = branchPart.split('...');
      branch = localBranch.trim();
      if (remoteBranch) upstream = remoteBranch.trim();
      if (trackingBracket) {
        const aheadMatch = /ahead (\d+)/.exec(trackingBracket);
        const behindMatch = /behind (\d+)/.exec(trackingBracket);
        if (aheadMatch) ahead = Number(aheadMatch[1]);
        if (behindMatch) behind = Number(behindMatch[1]);
      }
      continue;
    }

    const indexStatus = line[0] ?? ' ';
    const worktreeStatus = line[1] ?? ' ';
    const rest = line.slice(3);

    if (indexStatus === '?' && worktreeStatus === '?') {
      const posixFile = normalizeToPosix(rest);
      untracked.push(posixFile);
      entries.push({ path: posixFile, indexStatus, worktreeStatus });
      continue;
    }

    let filePath = rest;
    let origPath: string | undefined;
    if (rest.includes(' -> ')) {
      const parts = rest.split(' -> ');
      origPath = normalizeToPosix(parts[0]);
      filePath = normalizeToPosix(parts[1]);
    } else {
      filePath = normalizeToPosix(rest);
    }

    const entry: GitStatusEntry = {
      path: filePath,
      indexStatus,
      worktreeStatus,
      ...(origPath ? { origPath } : {}),
    };
    entries.push(entry);

    if (indexStatus !== ' ' && indexStatus !== '?') {
      staged.push(entry);
    }
    if (worktreeStatus !== ' ' && worktreeStatus !== '?') {
      unstaged.push(entry);
    }
  }

  return {
    ok: true,
    branch,
    upstream,
    ahead,
    behind,
    clean: entries.length === 0,
    staged,
    unstaged,
    untracked,
    entries,
  };
}

/**
 * Compute structured `git diff` (raw patch, per-file line stats, and `DiffLine[]`).
 */
export async function gitDiff(
  repoRoot: string,
  options: GitDiffOptions = {},
): Promise<GitDiffResult> {
  const safePaths = (options.paths ?? []).map((p) => assertValidRepoRelativePath(p));
  const commonArgs: string[] = [];

  if (options.staged) {
    commonArgs.push('--cached');
  }
  if (options.baseRef && options.targetRef) {
    commonArgs.push(`${options.baseRef}...${options.targetRef}`);
  } else if (options.baseRef) {
    commonArgs.push(options.baseRef);
  }

  const diffArgs = ['diff', '--no-color'];
  if (options.contextLines !== undefined) {
    diffArgs.push(`-U${Math.max(0, Math.floor(options.contextLines))}`);
  }
  diffArgs.push(...commonArgs);
  if (safePaths.length > 0) {
    diffArgs.push('--', ...safePaths);
  }

  const statArgs = ['diff', '--numstat', ...commonArgs];
  if (safePaths.length > 0) {
    statArgs.push('--', ...safePaths);
  }

  const [diffRes, statRes] = await Promise.all([
    runGit(repoRoot, diffArgs),
    runGit(repoRoot, statArgs),
  ]);

  if (!diffRes.ok) {
    return {
      ok: false,
      raw: '',
      truncated: false,
      files: [],
      totalAdd: 0,
      totalDel: 0,
      diffLines: [],
      error: diffRes.error,
    };
  }

  const files: GitDiffFileStat[] = [];
  let totalAdd = 0;
  let totalDel = 0;

  if (statRes.ok) {
    for (const line of statRes.stdout.split('\n')) {
      if (!line.trim()) continue;
      const parts = line.split('\t');
      if (parts.length < 3) continue;
      const add = parts[0] === '-' ? 0 : Number.parseInt(parts[0], 10) || 0;
      const del = parts[1] === '-' ? 0 : Number.parseInt(parts[1], 10) || 0;
      const filePath = normalizeToPosix(parts.slice(2).join('\t'));
      files.push({ path: filePath, add, del });
      totalAdd += add;
      totalDel += del;
    }
  }

  const maxDiffBytes = options.maxDiffBytes ?? 512 * 1024;
  const truncated = Buffer.byteLength(diffRes.stdout, 'utf8') > maxDiffBytes;
  const raw = truncated ? diffRes.stdout.slice(0, maxDiffBytes) : diffRes.stdout;

  return {
    ok: true,
    raw,
    truncated,
    files,
    totalAdd,
    totalDel,
    diffLines: parseUnifiedDiffLines(raw),
  };
}

export async function branchExists(repoRoot: string, branch: string): Promise<boolean> {
  const res = await runGit(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
  return res.ok;
}

/**
 * Create an isolated git worktree for a branch in `targetDir`.
 */
export async function gitWorktreeCreate(
  repoRoot: string,
  branch: string,
  targetDir: string,
  options: GitWorktreeCreateOptions = {},
): Promise<GitWorktreeCreateResult> {
  if (!branch.trim()) {
    return {
      ok: false,
      path: targetDir,
      branch,
      stdout: '',
      stderr: '',
      error: 'Branch name must not be empty',
    };
  }
  if (!targetDir.trim()) {
    return {
      ok: false,
      path: targetDir,
      branch,
      stdout: '',
      stderr: '',
      error: 'Target worktree directory must not be empty',
    };
  }

  const resolvedTarget = path.isAbsolute(targetDir)
    ? path.resolve(targetDir)
    : path.resolve(repoRoot, targetDir);

  await fs.mkdir(path.dirname(resolvedTarget), { recursive: true });

  const exists = await branchExists(repoRoot, branch);
  const shouldCreateBranch =
    options.createBranch !== undefined ? options.createBranch : !exists;

  const args = ['worktree', 'add'];
  if (options.detach) {
    args.push('--detach', resolvedTarget);
    if (options.baseRef) args.push(options.baseRef);
  } else if (shouldCreateBranch) {
    args.push('-b', branch, resolvedTarget);
    if (options.baseRef) args.push(options.baseRef);
  } else {
    args.push(resolvedTarget, branch);
  }

  const res = await runGit(repoRoot, args);
  if (!res.ok) {
    return {
      ok: false,
      path: resolvedTarget,
      branch,
      stdout: res.stdout,
      stderr: res.stderr,
      error: res.error,
    };
  }

  const revRes = await runGit(resolvedTarget, ['rev-parse', 'HEAD']);
  return {
    ok: true,
    path: resolvedTarget,
    branch,
    headCommit: revRes.ok ? revRes.stdout.trim() : undefined,
    stdout: res.stdout,
    stderr: res.stderr,
  };
}

/**
 * Remove a previously created git worktree cleanly.
 */
export async function gitWorktreeRemove(
  repoRoot: string,
  targetDir: string,
  options: { force?: boolean } = {},
): Promise<GitWorktreeRemoveResult> {
  const resolvedTarget = path.isAbsolute(targetDir)
    ? path.resolve(targetDir)
    : path.resolve(repoRoot, targetDir);

  const args = ['worktree', 'remove'];
  if (options.force) {
    args.push('--force');
  }
  args.push(resolvedTarget);

  const res = await runGit(repoRoot, args);
  if (!res.ok) {
    return {
      ok: false,
      path: resolvedTarget,
      stdout: res.stdout,
      stderr: res.stderr,
      error: res.error,
    };
  }

  await runGit(repoRoot, ['worktree', 'prune']);
  return {
    ok: true,
    path: resolvedTarget,
    stdout: res.stdout,
    stderr: res.stderr,
  };
}

/**
 * Stage requested paths (or all changes) and create a local git commit.
 */
export async function gitCommit(
  cwd: string,
  message: string,
  options: GitCommitOptions = {},
): Promise<GitCommitResult> {
  const trimmedMsg = message.trim();
  if (!trimmedMsg) {
    return {
      ok: false,
      stdout: '',
      stderr: '',
      error: 'Commit message must not be empty',
    };
  }

  if (options.paths && options.paths.length > 0) {
    const safePaths = options.paths.map((p) => assertValidRepoRelativePath(p));
    const addRes = await runGit(cwd, ['add', '--', ...safePaths]);
    if (!addRes.ok) {
      return {
        ok: false,
        stdout: addRes.stdout,
        stderr: addRes.stderr,
        error: addRes.error,
      };
    }
  } else if (options.stageAll) {
    const addRes = await runGit(cwd, ['add', '-A']);
    if (!addRes.ok) {
      return {
        ok: false,
        stdout: addRes.stdout,
        stderr: addRes.stderr,
        error: addRes.error,
      };
    }
  }

  const commitArgs: string[] = [];
  if (options.authorName) {
    commitArgs.push('-c', `user.name=${options.authorName}`);
  }
  if (options.authorEmail) {
    commitArgs.push('-c', `user.email=${options.authorEmail}`);
  }
  commitArgs.push('commit', '-m', trimmedMsg);
  if (options.allowEmpty) {
    commitArgs.push('--allow-empty');
  }

  const commitRes = await runGit(cwd, commitArgs);
  if (!commitRes.ok) {
    return {
      ok: false,
      stdout: commitRes.stdout,
      stderr: commitRes.stderr,
      error: commitRes.error,
    };
  }

  const hashRes = await runGit(cwd, ['rev-parse', 'HEAD']);
  const commitHash = hashRes.ok ? hashRes.stdout.trim() : undefined;

  return {
    ok: true,
    commitHash,
    shortHash: commitHash ? commitHash.slice(0, 7) : undefined,
    summary: commitRes.stdout.split('\n')[0]?.trim(),
    stdout: commitRes.stdout,
    stderr: commitRes.stderr,
  };
}
