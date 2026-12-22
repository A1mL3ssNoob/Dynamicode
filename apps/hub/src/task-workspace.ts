import crypto from 'node:crypto';
import type { Session, Thread, WorkerJob, WorkerJobResult } from '@dynamic/protocol';
import type { TaskResult } from '@dynamic/router-bot-v1';

type RunJob = (deviceId: string, job: WorkerJob) => Promise<WorkerJobResult>;

export interface TaskWorkspace {
  /** Undefined when the task has no code to work on */
  path?: string;
  branch?: string;
  baseCommit?: string;
}

export interface WorkspaceState {
  files: string[];
  /** Changes whenever the content of the folder does */
  revision: string;
}

const PREPARE_TIMEOUT_MS = 11 * 60_000;

function jobId(kind: string): string {
  return `job-${kind}-${crypto.randomBytes(4).toString('hex')}`;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/** The task's own copy of the code on the device that runs it, created on first use. */
export async function openTaskWorkspace(
  run: RunJob,
  input: {
    thread: Thread;
    session: Session;
    repo?: string | null;
    localPath?: string | null;
  },
): Promise<TaskWorkspace | { error: string }> {
  const { thread, session, repo, localPath } = input;
  if (session.cwd && session.baseCommit) {
    const seen = await readWorkspace(run, session.device, session.cwd, session.baseCommit);
    if (seen) return { path: session.cwd, branch: thread.branch, baseCommit: session.baseCommit };
  }
  if (!localPath && !repo) return { path: session.cwd };

  const result = await run(session.device, {
    id: jobId('prepare'),
    kind: 'workspace.prepare',
    threadId: thread.id,
    ...(localPath ? { repoPath: localPath } : {}),
    sandbox: 'workspace-write',
    timeoutMs: PREPARE_TIMEOUT_MS,
    payload: {
      taskId: thread.id,
      ...(thread.branch ? { branch: thread.branch } : {}),
      ...(repo ? { repo } : {}),
      ...(session.baseCommit ? { reopen: true } : {}),
    },
  });
  const data = record(result.data);
  if (data.unsupported === true) return { path: session.cwd ?? localPath ?? undefined };
  if (!result.ok) return { error: result.error ?? '准备代码失败' };
  return {
    path: text(data.path),
    branch: text(data.branch),
    baseCommit: text(data.baseCommit),
  };
}

export async function readWorkspace(
  run: RunJob,
  deviceId: string,
  path: string,
  baseCommit: string,
): Promise<WorkspaceState | undefined> {
  const result = await run(deviceId, {
    id: jobId('changes'),
    kind: 'workspace.changes',
    repoPath: path,
    sandbox: 'read-only',
    timeoutMs: 29_000,
    payload: { baseCommit },
  });
  const data = record(result.data);
  if (!result.ok || !Array.isArray(data.files)) return undefined;
  return { files: data.files as string[], revision: text(data.revision) ?? '' };
}

/** Removes the copy but keeps its branch. Uncommitted work makes git refuse, and then it stays. */
export async function removeTaskWorkspace(run: RunJob, session: Session): Promise<void> {
  if (!session.cwd || !session.baseCommit) return;
  await run(session.device, {
    id: jobId('remove'),
    kind: 'workspace.remove',
    repoPath: session.cwd,
    sandbox: 'workspace-write',
    timeoutMs: 120_000,
    payload: {},
  });
}

export interface TaskOutcome {
  ok: boolean;
  summary?: string;
  /** Everything the task changed so far */
  files?: string[];
  /** Shown as the state of the session */
  state: string;
}

/**
 * Whether a task that ended is really done. "Done" with nothing changed is not believed: the first
 * time the worker is sent back to work (`undefined`), the second time the task counts as not done.
 */
export function judgeTask(input: {
  result?: TaskResult;
  before?: WorkspaceState;
  after?: WorkspaceState;
  nudged: boolean;
}): TaskOutcome | undefined {
  const { result, before, after, nudged } = input;
  if (result?.status === 'blocked') {
    return { ok: false, summary: result.summary, state: result.summary || '没做完' };
  }
  if (result?.status === 'no_change') {
    return { ok: true, summary: result.summary, state: '已完成' };
  }
  const changedNow = !after || !before || after.revision !== before.revision;
  if (changedNow && (!after || after.files.length > 0)) {
    return { ok: true, summary: result?.summary, state: '已完成' };
  }
  if (!nudged) return undefined;
  if (result && after && after.files.length > 0) {
    return { ok: true, summary: result.summary, state: '已完成' };
  }
  return { ok: false, summary: '没有改动任何代码', state: '没有改动任何代码' };
}

export function nudgePrompt(path: string): string {
  return [
    `${path} 里没有任何新的改动。`,
    '还没动手的话，现在就动手做完；改到了别处的话，把改动做到这个目录里；确实不需要改代码的话，用 no_change 说明原因。',
    '最后照样输出 <task_result>。',
  ].join('\n');
}
