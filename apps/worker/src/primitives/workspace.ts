import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { branchExists, gitWorktreeCreate, gitWorktreeRemove, runGit } from './git.js';

/**
 * Gives a task its own copy of the code: a git worktree on its own branch, so several tasks can
 * change the same project at once without touching each other or the folder the user works in.
 */

export interface PrepareWorkspaceInput {
  taskId: string;
  branch?: string;
  /** GitHub `owner/name` or a clone URL, used when the project has no folder on this device */
  repo?: string;
  localPath?: string;
  /** Reopen the copy this task already had instead of starting a new one */
  reopen?: boolean;
  /** Dynamicode's data folder; copies live below it */
  home?: string;
}

export interface PreparedWorkspace {
  ok: boolean;
  /** Folder to work in */
  path?: string;
  branch?: string;
  /** Commit the task started from; what the task changed is measured against it */
  baseCommit?: string;
  isolated?: boolean;
  error?: string;
}

export interface WorkspaceChanges {
  ok: boolean;
  files: string[];
  /** Changes whenever the content of the folder does */
  revision?: string;
  error?: string;
}

const CLONE_TIMEOUT_MS = 10 * 60_000;

function workspacesRoot(home?: string): string {
  return path.join(home?.trim() || path.join(os.homedir(), '.dynamic'), 'workspaces');
}

function folderName(raw: string): string {
  return raw.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|-+$/g, '') || 'project';
}

function cloneUrl(repo: string): string | undefined {
  if (/^(https?:\/\/|git@|ssh:\/\/|file:\/\/)/.test(repo)) return repo;
  return /^[\w.-]+\/[\w.-]+$/.test(repo) ? `https://github.com/${repo}.git` : undefined;
}

async function isDirectory(target: string): Promise<boolean> {
  return fs.stat(target).then(
    (s) => s.isDirectory(),
    () => false,
  );
}

const cloning = new Map<string, Promise<PreparedWorkspace>>();

/** One clone per repository, shared by every task on it and brought up to date for each new one. */
async function ensureClone(repo: string, root: string): Promise<PreparedWorkspace> {
  const url = cloneUrl(repo);
  if (!url) return { ok: false, error: `不认识的仓库地址：${repo}` };
  const dir = path.join(root, 'repos', folderName(repo.replace(/^\w+:\/\//, '')));
  const running = cloning.get(dir);
  if (running) return running;

  const run = (async (): Promise<PreparedWorkspace> => {
    if (await isDirectory(path.join(dir, '.git'))) {
      // Offline is fine: the copy from last time still works
      await runGit(dir, ['fetch', '--prune', 'origin'], { timeoutMs: CLONE_TIMEOUT_MS });
    } else {
      await fs.mkdir(path.dirname(dir), { recursive: true });
      const res = await runGit(path.dirname(dir), ['clone', url, dir], {
        timeoutMs: CLONE_TIMEOUT_MS,
      });
      if (!res.ok) return { ok: false, error: `拉取 ${repo} 失败：${lastLine(res.error)}` };
    }
    return { ok: true, path: dir };
  })();
  cloning.set(dir, run);
  try {
    return await run;
  } finally {
    cloning.delete(dir);
  }
}

function lastLine(text: string | undefined): string {
  return (text ?? '').trim().split('\n').pop()?.trim() || '未知原因';
}

export async function prepareWorkspace(input: PrepareWorkspaceInput): Promise<PreparedWorkspace> {
  const root = workspacesRoot(input.home);
  let source = input.localPath?.trim() ? path.resolve(input.localPath) : undefined;
  let base = 'HEAD';

  if (source && !(await isDirectory(source))) {
    return { ok: false, error: `找不到项目目录：${source}` };
  }
  if (!source) {
    if (!input.repo?.trim()) return { ok: false, error: '项目没有代码目录，也没有仓库地址' };
    const clone = await ensureClone(input.repo.trim(), root);
    if (!clone.ok || !clone.path) return clone;
    source = clone.path;
    base = 'origin/HEAD';
  }

  const head = await runGit(source, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]);
  if (!head.ok) {
    // A plain folder, or a repository without a commit: nothing to branch from, so work in place
    return { ok: true, path: source, isolated: false };
  }
  const baseCommit = head.stdout.trim();

  await runGit(source, ['worktree', 'prune']);

  // Task numbers start over when the user resets the app, so a name can already hold older work
  const wanted = input.branch?.trim() || `agent/${folderName(input.taskId).toLowerCase()}`;
  const folderFor = (name: string): string =>
    path.join(
      root,
      'tasks',
      `${folderName(path.basename(source))}-${folderName(name.replace(/^agent\//, ''))}`,
    );
  let branch = wanted;
  if (!input.reopen) {
    for (
      let n = 2;
      (await branchExists(source, branch)) || (await isDirectory(folderFor(branch)));
      n++
    ) {
      branch = `${wanted}-${n}`;
    }
  }
  const target = folderFor(branch);
  const tree = await gitWorktreeCreate(source, branch, target, { baseRef: baseCommit });
  if (!tree.ok) return { ok: false, error: `准备工作目录失败：${lastLine(tree.error)}` };
  const fork = await runGit(tree.path, ['merge-base', 'HEAD', baseCommit]);
  return {
    ok: true,
    path: tree.path,
    branch,
    baseCommit: fork.ok ? fork.stdout.trim() : baseCommit,
    isolated: true,
  };
}

/** Every file that differs from where the task started, committed or not. */
export async function listWorkspaceChanges(
  cwd: string,
  baseCommit?: string,
): Promise<WorkspaceChanges> {
  const tracked = await runGit(cwd, [
    '-c',
    'core.quotepath=off',
    'diff',
    '--name-only',
    baseCommit ?? 'HEAD',
  ]);
  if (!tracked.ok) return { ok: false, files: [], error: tracked.error };
  const fresh = await runGit(cwd, [
    '-c',
    'core.quotepath=off',
    'ls-files',
    '--others',
    '--exclude-standard',
  ]);
  const names = (out: string): string[] =>
    out
      .split('\n')
      .map((f) => f.trim())
      .filter(Boolean);
  const untracked = fresh.ok ? names(fresh.stdout) : [];
  const files = [...names(tracked.stdout), ...untracked];

  const hash = createHash('sha1');
  hash.update((await runGit(cwd, ['diff', baseCommit ?? 'HEAD'])).stdout);
  for (const name of untracked) {
    const stat = await fs.stat(path.join(cwd, name)).catch(() => undefined);
    hash.update(`${name}:${stat?.size ?? 0}:${stat?.mtimeMs ?? 0}\n`);
  }
  return { ok: true, files: Array.from(new Set(files)), revision: hash.digest('hex') };
}

/** Deletes a task's copy, never its branch. Git refuses while it holds uncommitted work. */
export async function removeWorkspace(
  target: string,
  home?: string,
): Promise<{ ok: boolean; error?: string }> {
  const tasks = path.join(workspacesRoot(home), 'tasks') + path.sep;
  const dir = path.resolve(target);
  if (!dir.startsWith(tasks)) return { ok: false, error: '不是任务的工作目录' };
  const common = await runGit(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!common.ok) return { ok: false, error: common.error };
  const res = await gitWorktreeRemove(common.stdout.trim(), dir);
  return { ok: res.ok, ...(res.error ? { error: res.error } : {}) };
}
