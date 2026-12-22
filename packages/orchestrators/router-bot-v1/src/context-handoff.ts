import {
  buildHandoffPacket,
  calculateSwitchCost,
  prepareHandoffContext,
  type BuildHandoffPacketInput,
  type HandoffMode,
  type PreparedHandoffContext,
  type SwitchCostBreakdown,
} from '@dynamic/model-gateway';
import { stripTaskResult } from './task-result.js';
import { workerRules } from './worker-prompt.js';
import type {
  BotConfig,
  BotMemoryItem,
  DesignSystem,
  HandoffArtifact,
  HandoffFailedAttempt,
  HandoffPacket,
  HandoffTurn,
  Project,
  Thread,
  TranscriptItem,
  WorkspaceSnapshot,
} from '@dynamic/protocol';

export interface ResolvedChannelContext {
  channelId: string;
  channelName: string;
  project: Project | null;
  repo: string | null;
  localPath: string | null;
  designSystem: DesignSystem | null;
  botId: string;
  botName: string;
  rules: string[];
  presetRules: string[];
  memories: BotMemoryItem[];
  relatedThreadIds: string[];
  excludedProjectIds: string[];
  excludedChannelIds: string[];
  isolated: boolean;
  /** What the main bot may rely on for the whole conversation */
  systemPrompt: string;
  /**
   * Projects, devices and threads right now. Goes into every turn's prompt: a running CLI session
   * keeps the system prompt it started with, so state placed there would never change again.
   */
  liveContext: string;
}

export interface ResolveChannelContextInput {
  snapshot: WorkspaceSnapshot;
  channelId: string;
  overrideProjectId?: string;
  activeThreadId?: string;
}

export interface CreateStageHandoffInput {
  snapshot: WorkspaceSnapshot;
  threadId: string;
  fromSessionId?: string;
  fromModelId: string;
  toModelId: string;
  currentPhase: string;
  nextObjective: string;
  extraArtifacts?: HandoffArtifact[];
  extraLockedDecisions?: string[];
  extraFailedAttempts?: HandoffFailedAttempt[];
  openQuestions?: string[];
  modeOverride?: HandoffMode;
  evictedPrefixTokensA?: number;
}

export interface StageHandoffResult {
  packet: HandoffPacket;
  preparedContext: PreparedHandoffContext;
  switchCost: SwitchCostBreakdown;
  transcriptItem: Extract<TranscriptItem, { k: 'handoff' }>;
}

const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{12,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b(?:api[_-]?key|secret|token|password|passwd)\s*[:=]\s*['"]?[^\s'"；;，,]+['"]?/gi,
];

const LOCAL_PATH_PATTERNS: RegExp[] = [
  /^[A-Za-z]:[\\/]/, // Absolute Windows path (e.g. D:\Dynamic, C:/work)
  /^\\\\/, // Windows UNC path (e.g. \\server\share\repo)
  /^\//, // POSIX absolute path (e.g. /Users/dev/project)
  /^~[\\/]/, // Home-relative path (e.g. ~/projects/app)
];

/**
 * Distinguish a real local filesystem directory path from a GitHub `owner/repo` slug.
 * Returns true ONLY for absolute Windows paths, UNC paths, POSIX absolute paths, or home paths.
 * NEVER treats `owner/repo` (e.g. `A1mL3ssNoob/Dynamicode`) as a local path.
 */
export function looksLikeLocalPath(p?: string | null): boolean {
  if (typeof p !== 'string') return false;
  const trimmed = p.trim();
  if (!trimmed) return false;
  return LOCAL_PATH_PATTERNS.some((re) => re.test(trimmed));
}

/**
 * Redact accidental inline secrets so credentials never bleed across prompts or channels.
 */
export function redactInlineSecrets(text: string): string {
  let out = text;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[REDACTED_SECRET]');
  }
  return out;
}

function getModelDisplayName(snapshot: WorkspaceSnapshot, modelId: string): string {
  return snapshot.models.find((m) => m.id === modelId)?.name ?? modelId;
}

/**
 * Resolve channel context boundary per docs/00 §2.3:
 * - Only loads the active project's memory, rules, presets, design system, repo, and threads.
 * - Strictly excludes other projects' memories, threads, design systems, and secrets.
 */
export function resolveChannelContext(input: ResolveChannelContextInput): ResolvedChannelContext {
  const { snapshot, channelId, overrideProjectId, activeThreadId } = input;
  const channel = snapshot.channels.find((c) => c.id === channelId);
  const bot: BotConfig | undefined = snapshot.bots[channelId] ?? snapshot.bots.main;

  const targetProjectId = overrideProjectId ?? channel?.project;
  const project = targetProjectId
    ? (snapshot.projects.find((p) => p.id === targetProjectId) ?? null)
    : null;

  const explicitLocalPath = project?.localPath?.trim();
  const localPath =
    (explicitLocalPath && explicitLocalPath.length > 0 ? explicitLocalPath : null) ??
    (looksLikeLocalPath(project?.repo) ? (project?.repo?.trim() ?? null) : null);

  const designSystem =
    project?.ds
      ? (snapshot.designSystems.find((ds) => ds.id === project.ds) ?? null)
      : null;

  const isolateOtherProjects = bot?.context.isolateOtherProjects ?? true;

  // Excluded projects & channels (for auditability & isolation verification)
  const excludedProjectIds = snapshot.projects
    .filter((p) => !project || p.id !== project.id)
    .map((p) => p.id);

  const excludedChannelIds = snapshot.channels
    .filter((c) => {
      if (c.id === channelId) return false;
      // If we are inside a project boundary, strictly exclude channels of other projects
      if (project && c.project && c.project !== project.id) return true;
      // Even without a project, never pull another channel's private bot memories
      return true;
    })
    .map((c) => c.id);

  // Collect rules ONLY from the current channel's bot + its attached presets
  const includeRules = bot?.context.alwaysIncludeRules ?? true;
  const rules = includeRules
    ? (bot?.rules ?? []).map((r) => redactInlineSecrets(r))
    : [];

  const presetRules: string[] = [];
  if (includeRules && bot) {
    for (const presetId of bot.presets) {
      const preset = snapshot.botPresets.find((p) => p.id === presetId);
      if (preset) {
        for (const r of preset.rules) {
          presetRules.push(redactInlineSecrets(r));
        }
      }
    }
  }

  // Collect memories ONLY from this channel's bot (and if in main channel with a project override,
  // additionally allow only project-matching channels' non-secret project memories, NEVER other projects)
  const includePrefs = bot?.context.alwaysIncludePrefsAndDecisions ?? true;
  const includeProjMem = bot?.context.fetchProjectMemoryOnDemand ?? true;

  const rawMemories: BotMemoryItem[] = [];
  if (bot) {
    for (const mem of bot.memories) {
      if ((mem.kind === 'pref' || mem.kind === 'decide') && includePrefs) {
        rawMemories.push({ ...mem, text: redactInlineSecrets(mem.text) });
      } else if (mem.kind === 'proj' && includeProjMem) {
        rawMemories.push({ ...mem, text: redactInlineSecrets(mem.text) });
      }
    }
  }

  // If invoked from Main Bot (`main`) for a specific inferred project, load ONLY that project's
  // channel project memories (strictly excluding every other project's channels/memories).
  if (channelId === 'main' && project && includeProjMem) {
    const sameProjectChannels = snapshot.channels.filter(
      (c) => c.id !== 'main' && c.project === project.id,
    );
    for (const ch of sameProjectChannels) {
      const chBot = snapshot.bots[ch.id];
      if (!chBot) continue;
      for (const mem of chBot.memories) {
        if (mem.kind === 'proj' && !rawMemories.some((m) => m.id === mem.id)) {
          rawMemories.push({ ...mem, text: redactInlineSecrets(mem.text) });
        }
      }
    }
  }

  // Load ONLY threads belonging to this project (or the explicitly requested threadId if no project)
  const relatedThreads: Thread[] = snapshot.threads.filter((t) => {
    if (t.archived) return false;
    if (project) return t.project === project.id;
    if (activeThreadId) return t.id === activeThreadId;
    return t.channel === channelId;
  });

  // Build isolated system prompt (strictly bounded to current project & channel)
  const promptLines: string[] = [
    `身份：${bot?.name ?? '主 Bot'}，频道：${channel?.name ?? channelId}。`,
  ];

  if (project) {
    promptLines.push(
      `当前项目边界：${project.name} (id=${project.id})${project.repo ? `，仓库：${project.repo}` : '，无代码仓库'}。`,
    );
    if (localPath) {
      promptLines.push(`本地工作目录：${localPath}`);
    }
    if (isolateOtherProjects) {
      promptLines.push('严格隔离约束：仅使用当前项目的上下文、记忆与代码，严禁引用或泄露其他项目的数据、线程或密钥。');
    }
  }

  if (designSystem) {
    promptLines.push(
      `设计规范：${designSystem.name} ${designSystem.ver}（主色 ${designSystem.tokens.primary}，圆角 ${designSystem.tokens.radius}px，字体 ${designSystem.tokens.font}）。`,
    );
  }

  const allRules = [...rules, ...presetRules];
  if (allRules.length > 0) {
    promptLines.push('遵守规则：');
    for (const r of allRules) {
      promptLines.push(`- ${r}`);
    }
  }

  if (rawMemories.length > 0) {
    promptLines.push('项目与偏好记忆：');
    for (const mem of rawMemories) {
      promptLines.push(`- [${mem.kind}] ${mem.text}`);
    }
  }

  // Live workspace awareness (respecting channel project isolation boundary)
  const liveLines: string[] = [];
  const canSeeGlobalWorkspace = channelId === 'main' || !isolateOtherProjects;

  if (canSeeGlobalWorkspace && snapshot.projects.length > 0) {
    const listedProjects = snapshot.projects.slice(0, 10);
    liveLines.push(`工作区已配置项目（${listedProjects.length}/${snapshot.projects.length}）：`);
    for (const p of listedProjects) {
      const pLocal =
        p.localPath?.trim() || (looksLikeLocalPath(p.repo) ? p.repo?.trim() : '') || '';
      const details: string[] = [`id=${p.id}`];
      if (pLocal) details.push(`本地目录: ${pLocal}`);
      if (p.repo && p.repo.trim() !== pLocal) details.push(`仓库: ${p.repo.trim()}`);
      liveLines.push(`- ${p.name}（${details.join('，')}）`);
    }
  }

  const onlineDevices = snapshot.devices.filter((d) => d.status === 'online');
  if (onlineDevices.length > 0) {
    liveLines.push('在线执行设备：');
    for (const dev of onlineDevices) {
      const loggedInProviders =
        Array.isArray(dev.cliAccounts) && dev.cliAccounts.length > 0
          ? dev.cliAccounts
              .filter((acc) => acc.authenticated)
              .map((acc) => acc.provider)
          : dev.cliProviders;
      const providersText =
        loggedInProviders.length > 0 ? loggedInProviders.join(', ') : '未登录 Agent';
      liveLines.push(`- ${dev.name}（${dev.os}，已登录: ${providersText}）`);
    }
  }

  const threadPool = canSeeGlobalWorkspace
    ? snapshot.threads.filter((t) => !t.archived)
    : relatedThreads;
  if (threadPool.length > 0) {
    const active = (t: Thread): number => (t.status === 'run' || t.status === 'wait' ? 0 : 1);
    const newest = (t: Thread): number => Number(/\d+$/.exec(t.id)?.[0] ?? 0);
    const recentThreads = [...threadPool]
      .sort((a, b) => active(a) - active(b) || newest(b) - newest(a))
      .slice(0, LIVE_THREAD_LIMIT);
    liveLines.push(canSeeGlobalWorkspace ? '当前活跃/近期线程：' : '当前项目活跃/近期线程：');
    for (const t of recentThreads) liveLines.push(...describeThread(snapshot, t));
  }

  return {
    channelId,
    channelName: channel?.name ?? channelId,
    project,
    repo: project?.repo ?? null,
    localPath,
    designSystem,
    botId: bot?.id ?? channelId,
    botName: bot?.name ?? '主 Bot',
    rules,
    presetRules,
    memories: rawMemories,
    relatedThreadIds: relatedThreads.map((t) => t.id),
    excludedProjectIds,
    excludedChannelIds,
    isolated: isolateOtherProjects,
    systemPrompt: promptLines.join('\n'),
    liveContext: liveLines.join('\n'),
  };
}

const LIVE_THREAD_LIMIT = 12;

const THREAD_STATUS_TEXT: Record<Thread['status'], string> = {
  run: '进行中',
  wait: '等用户确认',
  pause: '已停止',
  done: '已完成',
  fail: '没做完',
};

function clip(text: string, max: number): string {
  const flat = redactInlineSecrets(text).replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** Enough about a thread to tell whether a new message is about the same thing. */
function describeThread(snapshot: WorkspaceSnapshot, thread: Thread): string[] {
  const project = snapshot.projects.find((p) => p.id === thread.project);
  const lines = [
    `- ${thread.id}「${thread.title}」${THREAD_STATUS_TEXT[thread.status]}${project ? `，项目 ${project.name}` : ''}`,
  ];
  const quote = snapshot.dispatchBriefs[thread.id]?.quote;
  if (quote) lines.push(`  用户要求：${clip(quote, 160)}`);

  const items = thread.sessions.flatMap((sid) => snapshot.transcripts[sid] ?? []);
  const said = items.flatMap((i) => (i.k === 'user' && i.text.trim() ? [i.text] : []));
  if (said.length > 1) lines.push(`  后来补充：${clip(said[said.length - 1], 120)}`);
  if (thread.status !== 'run') {
    const last = items.flatMap((i) => (i.k === 'assistant' ? [stripTaskResult(i.text)] : [])).pop();
    if (last) lines.push(`  结果：${clip(last, 160)}`);
  }
  return lines;
}

function extractArtifactsFromTranscript(
  items: TranscriptItem[],
  branch?: string,
): HandoffArtifact[] {
  const seen = new Set<string>();
  const artifacts: HandoffArtifact[] = [];

  for (const item of items) {
    if (item.k === 'diff') {
      if (!seen.has(item.file)) {
        seen.add(item.file);
        artifacts.push({
          path: item.file,
          role: 'diff',
          ...(branch ? { gitRef: branch } : {}),
          ...(item.meta ? { note: item.meta } : {}),
        });
      }
    } else if (item.k === 'tool' && (item.verb === 'Edit' || item.verb === 'Write')) {
      if (!seen.has(item.arg)) {
        seen.add(item.arg);
        artifacts.push({
          path: item.arg,
          role: 'code',
          ...(branch ? { gitRef: branch } : {}),
          ...(item.meta ? { note: item.meta } : {}),
        });
      }
    }
  }
  return artifacts;
}

function extractFailedAttemptsFromTranscript(items: TranscriptItem[]): HandoffFailedAttempt[] {
  const failures: HandoffFailedAttempt[] = [];
  for (const item of items) {
    if (item.k === 'cmd' && typeof item.exitCode === 'number' && item.exitCode !== 0) {
      failures.push({
        approach: item.command,
        reason: item.out ? item.out.split('\n')[0].slice(0, 120) : `退出码 ${item.exitCode}`,
      });
    }
  }
  return failures;
}

function extractVerbatimTurns(items: TranscriptItem[]): HandoffTurn[] {
  const turns: HandoffTurn[] = [];
  for (const item of items) {
    if (item.k === 'user') {
      turns.push({ role: 'user', text: redactInlineSecrets(item.text), ts: item.ts });
    } else if (item.k === 'assistant') {
      turns.push({ role: 'assistant', text: redactInlineSecrets(item.text), ts: item.ts });
    }
  }
  return turns;
}

/**
 * Build and Zod-validate a structured HandoffPacket via `@dynamic/model-gateway`
 * whenever switching models across stages or opening a new session from a thread.
 */
export function createStageHandoff(input: CreateStageHandoffInput): StageHandoffResult {
  const { snapshot, threadId, fromModelId, toModelId } = input;
  const thread = snapshot.threads.find((t) => t.id === threadId);
  const brief = snapshot.dispatchBriefs[threadId];
  const timeline = snapshot.timelines[threadId] ?? [];

  const sourceSessionId =
    input.fromSessionId ??
    (thread && thread.sessions.length > 0
      ? thread.sessions[thread.sessions.length - 1]
      : undefined);

  const transcript = sourceSessionId ? (snapshot.transcripts[sourceSessionId] ?? []) : [];

  // Pull isolated channel context so locked rules/decisions carry forward without leaking other projects
  const channelCtx = resolveChannelContext({
    snapshot,
    channelId: thread?.channel ?? 'main',
    overrideProjectId: thread?.project,
    activeThreadId: threadId,
  });

  const artifacts: HandoffArtifact[] = [
    ...extractArtifactsFromTranscript(transcript, thread?.branch),
    ...(input.extraArtifacts ?? []),
  ];

  // Attach any prototype pages bound to this thread
  for (const page of snapshot.protoPages) {
    if (page.task === threadId && (!thread?.project || page.project === thread.project)) {
      artifacts.push({
        path: `proto://${page.project}/${page.id}@${page.ver}`,
        role: 'prototype-spec',
        note: `${page.name} (${page.state})`,
      });
    }
  }

  const completedSummary = timeline
    .filter((tl) => tl.title && !tl.bad && !tl.running)
    .map((tl) => tl.title!)
    .slice(-6);

  const lockedDecisions = [
    ...workerRules(channelCtx),
    ...(input.extraLockedDecisions ?? []),
  ];

  const failedAttempts: HandoffFailedAttempt[] = [
    ...extractFailedAttemptsFromTranscript(transcript),
    ...(input.extraFailedAttempts ?? []),
  ];

  // Also include failed CI checks from this thread's PR if present
  if (thread?.pr) {
    const ci = snapshot.ciRuns[String(thread.pr)];
    if (ci) {
      for (const attempt of ci.runs) {
        if (attempt.result === 'fail') {
          const failedChecks = attempt.checks
            .filter((c) => c.status === 'fail')
            .map((c) => c.name)
            .join(', ');
          failedAttempts.push({
            approach: `PR #${thread.pr} CI #${attempt.n}`,
            reason: failedChecks || 'CI 检查失败',
          });
        }
      }
    }
  }

  const fullTranscriptTurns = extractVerbatimTurns(transcript);
  const recentVerbatimTurns = fullTranscriptTurns.slice(-4);
  const taskGoal = brief?.quote ?? thread?.title ?? input.nextObjective;

  const fromModelLabel = getModelDisplayName(snapshot, fromModelId);
  const toModelLabel = getModelDisplayName(snapshot, toModelId);

  const packetInput: BuildHandoffPacketInput = {
    taskId: threadId,
    fromModel: fromModelId,
    toModel: toModelId,
    fromModelLabel,
    toModelLabel,
    taskGoal,
    currentPhase: input.currentPhase,
    completedSummary,
    artifacts,
    lockedDecisions,
    failedAttempts,
    openQuestions: input.openQuestions ?? [],
    nextObjective: input.nextObjective,
    recentVerbatimTurns,
    packetLimit: snapshot.settings.packetLimit,
  };

  const built = buildHandoffPacket(packetInput);
  const mode: HandoffMode = input.modeOverride ?? snapshot.settings.handoffMode;
  const preparedContext = prepareHandoffContext({
    ...packetInput,
    mode,
    fullTranscriptTurns,
  });

  const targetPrice = snapshot.modelPrices[toModelId] ?? {
    modelId: toModelId,
    inputPerM: 3,
    cacheReadPerM: 0.3,
    outputPerM: 15,
  };
  const sourcePrice = snapshot.modelPrices[fromModelId];

  const switchCost = calculateSwitchCost({
    packetGenCostUsd: 0,
    injectedTokens: preparedContext.injectedTokens,
    targetModelPrice: targetPrice,
    evictedPrefixTokensA: input.evictedPrefixTokensA,
    sourceModelPrice: sourcePrice,
    fullReplayTokens: preparedContext.fullReplayTokens,
  });

  const tokenLabel = built.packet.tokensEstimate ?? `${built.estimatedTokens}`;
  const transcriptItem: Extract<TranscriptItem, { k: 'handoff' }> = {
    id: `tr-ho-${built.packet.id}`,
    k: 'handoff',
    text: `从 ${sourceSessionId ? `${sourceSessionId}（${fromModelLabel}）` : fromModelLabel} 接手 · 交接包 ${tokenLabel} tokens`,
    fromModel: fromModelId,
    toModel: toModelId,
    packetTokens: tokenLabel,
    packetId: built.packet.id,
  };

  return {
    packet: built.packet,
    preparedContext,
    switchCost,
    transcriptItem,
  };
}
