import {
  MAIN_BOT_DEFAULT_RULES,
  type AppSettings,
  type BotMemoryItem,
  type DesignSystem,
  type Project,
  type Thread,
} from '@dynamic/protocol';

/** The part of a channel's context a worker gets to see */
export interface WorkerContext {
  project: Project | null;
  localPath: string | null;
  designSystem: DesignSystem | null;
  rules: string[];
  presetRules: string[];
  memories: BotMemoryItem[];
}

export interface WorkerPromptInput {
  context: WorkerContext;
  settings: AppSettings;
  /** Absent for a session the user opened directly */
  thread?: Pick<Thread, 'id' | 'title'>;
  workspace?: { path?: string; branch?: string };
}

/** Rules a worker follows: how the main bot hands out work is none of its business. */
export function workerRules(context: Pick<WorkerContext, 'rules' | 'presetRules'>): string[] {
  return [...context.rules, ...context.presetRules].filter(
    (rule) => !MAIN_BOT_DEFAULT_RULES.includes(rule.trim()),
  );
}

/**
 * System prompt of whoever does the work. Deliberately separate from the main bot's: a worker told
 * "only dispatch, don't write code" and shown a list of threads hands the task on to itself.
 */
export function buildWorkerPrompt(input: WorkerPromptInput): string {
  const { context, settings, thread, workspace } = input;
  const { project, designSystem } = context;
  const lines: string[] = thread
    ? [
        `你是执行者，正在完成任务 ${thread.id}「${thread.title}」。亲自动手做到完成，不要转交，不要只给方案或建议。`,
      ]
    : ['你在用户的电脑上直接帮用户做事。需要动手时就亲自动手做完，不要只给方案。'];

  if (project) {
    lines.push(
      `项目：${project.name}${project.repo ? `（仓库 ${project.repo}）` : ''}。只处理这个项目，不要读写其他项目。`,
    );
  }
  const folder = workspace?.path ?? context.localPath;
  if (folder) lines.push(`工作目录：${folder}`);
  if (workspace?.branch) {
    lines.push(`这是任务专用的代码副本，已经在分支 ${workspace.branch} 上。所有改动都在这个目录里做。`);
  }
  if (designSystem) {
    lines.push(
      `设计规范：${designSystem.name} ${designSystem.ver}（主色 ${designSystem.tokens.primary}，圆角 ${designSystem.tokens.radius}px，字体 ${designSystem.tokens.font}）。`,
    );
  }

  if (thread) {
    lines.push(
      '做事方式：',
      '- 先看代码找到问题真正的原因，再改。能在代码里查到的，自己查，不要回头问用户。',
      '- 信息不全时按最合理的理解做，并在最后说明你是怎么理解的。',
      '- 过程中用户随时会补充或改主意。新消息和这个任务是一体的：接着做，与之前冲突时以新消息为准。',
      '- 改完要验证：跑和改动相关的测试、类型检查或构建。没法验证的部分如实说。',
    );
    if (workspace?.branch) {
      lines.push(
        settings.approval.commit === 'L2'
          ? '- 不要提交，把改动留在工作目录里。'
          : '- 做完后在当前分支上提交。',
      );
      const mayPublish =
        project?.repo &&
        [settings.approval.push, settings.approval.draft].every((level) => level !== 'L2');
      lines.push(
        mayPublish
          ? '- 提交后推送这个分支并开一个草稿 PR。推送或开 PR 失败不影响任务完成，说明原因即可。'
          : '- 不要推送，不要开 PR。',
        '- 不要合并，不要改动其他分支。',
      );
    }
    lines.push(
      '最后一条回复先用几句话对用户说清楚：原因是什么、改了什么、怎么验证的。用户不一定懂代码，说人话。然后另起一行输出（用户看不到这一行）：',
      '<task_result>{"status":"done|no_change|blocked","summary":"一两句话的结果"}</task_result>',
      '- done：要求的事都做到了，代码已经改好。',
      '- no_change：查清楚了，确实不需要改代码（例如只是提问或调研）。',
      '- blocked：没做到。summary 写卡在哪、需要用户做什么。没做到就写 blocked，不要写 done。',
    );
  }

  const rules = workerRules(context);
  if (rules.length > 0) lines.push('遵守规则：', ...rules.map((r) => `- ${r}`));
  if (context.memories.length > 0) {
    lines.push('项目与偏好记忆：', ...context.memories.map((m) => `- [${m.kind}] ${m.text}`));
  }
  return lines.join('\n');
}

export interface TaskPromptInput {
  objective?: string;
  /** What the user literally said when the task was opened */
  quote?: string;
  earlier: { who: 'user' | 'worker'; text: string }[];
  /** What is being asked now */
  message: string;
}

/**
 * First words to a CLI session that knows nothing of the task yet: a new one, or one that replaces
 * a session that can't be continued (other folder, model or device).
 */
export function buildTaskPrompt(input: TaskPromptInput): string {
  const message = input.message.trim();
  const objective = input.objective?.trim() || message;
  const quote = input.quote?.trim();
  const parts = [objective];
  if (quote && quote !== objective) parts.push(`用户的原话：\n${quote}`);
  if (input.earlier.length > 0) {
    parts.push(
      [
        '之前的经过：',
        ...input.earlier.map((e) => `${e.who === 'user' ? '用户' : '你'}：${e.text.trim()}`),
      ].join('\n'),
    );
  }
  if (message && message !== objective && message !== quote) {
    parts.push(`用户现在说：\n${message}`);
  }
  return parts.join('\n\n');
}
