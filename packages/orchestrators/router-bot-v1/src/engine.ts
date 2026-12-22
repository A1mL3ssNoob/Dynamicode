import crypto from 'node:crypto';
import {
  buildHandoffPacket,
  calculateUsageCost,
  formatTokenCount,
  type ModelGatewayRegistry,
} from '@dynamic/model-gateway';
import type {
  CanonicalEvent,
  CliStreamChunk,
  EventActor,
  IssuePriority,
  KernelContext,
  MessageAttachment,
  OrchestratorEngine,
  Project,
  ReasoningEffort,
  WorkerJob,
  WorkspaceSnapshot,
} from '@dynamic/protocol';
import { createStageHandoff, resolveChannelContext } from './context-handoff.js';
import { projectWorkerStream } from './egress-filter.js';
import type {
  DispatchThreadCategory,
  ParsedDispatchThreadDirective,
} from './intent-router.js';
import {
  resolveModelEffort,
  rewriteRoutingRuleFromGuide,
  selectModelForTask,
  selectWorkerDevice,
} from './planner-scheduler.js';
import { PolicyGate } from './policy-gate.js';
import { buildWorkerPrompt, workerRules } from './worker-prompt.js';
import { DiffReviewAgent, type DiffReviewRequest, type DiffReviewResult } from './review-agent.js';
import {
  ScheduleRunner,
  type ScheduleExecutor,
  type ScheduleTickSummary,
} from './schedule-runner.js';

export interface RouterBotV1Options {
  gatewayRegistry?: ModelGatewayRegistry;
  reviewAgent?: DiffReviewAgent;
  scheduleRunner?: ScheduleRunner;
  /** Whether to dispatch `cli.turn` jobs automatically via `ctx.dispatchJob` (default: true) */
  autoDispatchJobs?: boolean;
}

export interface DispatchStructuredThreadInput {
  channelId: string;
  userText: string;
  attachments?: MessageAttachment[];
  directive: ParsedDispatchThreadDirective;
  nowTime?: string;
  actor?: EventActor;
  projectId?: string;
  /** Override whether to immediately dispatch a `cli.turn` job to the selected Worker */
  autoDispatch?: boolean;
}

export interface DispatchStructuredThreadResult {
  threadId: string;
  sessionId: string;
  issueId: string;
  model: string;
  modelName: string;
  effort?: ReasoningEffort;
  device: string;
  projectId: string | null;
}

function labelsForDirectiveCategory(category: DispatchThreadCategory): string[] {
  switch (category) {
    case 'frontend':
      return ['fe', 'feat'];
    case 'design':
      return ['design', 'fe'];
    case 'ops':
      return ['bug'];
    case 'review':
      return ['be'];
    case 'research':
      return ['feat'];
    case 'backend':
    case 'general':
    default:
      return ['be', 'feat'];
  }
}

function priorityForDirectiveCategory(category: DispatchThreadCategory): IssuePriority {
  if (category === 'ops') return 1;
  if (category === 'research') return 3;
  return 2;
}

const BOT_ACTOR: EventActor = {
  kind: 'bot',
  id: 'router-bot-v1',
  name: '主 Bot',
};

const REVIEWER_ACTOR: EventActor = {
  kind: 'reviewer',
  id: 'diff-review-agent',
  name: '独立审查 Agent',
};

const SCHEDULER_ACTOR: EventActor = {
  kind: 'scheduler',
  id: 'schedule-runner',
  name: '定时调度引擎',
};

function shortTime(isoTs?: string): string {
  if (isoTs) {
    const match = /T(\d{2}:\d{2})/.exec(isoTs);
    if (match) return match[1];
  }
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

interface ExtractedTurnUsage {
  input: number;
  cache: number;
  output: number;
  ttft: number;
  tps: number;
  dur: number;
  cost?: number;
}

function readNonNegativeNum(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function extractUsageFromWorkerResult(
  data: unknown,
  chunks: CliStreamChunk[],
  durationMs?: number,
): ExtractedTurnUsage | null {
  if (data && typeof data === 'object') {
    const rec = data as Record<string, unknown>;
    if (rec.usage && typeof rec.usage === 'object') {
      const u = rec.usage as Record<string, unknown>;
      const input = readNonNegativeNum(u.input);
      const output = readNonNegativeNum(u.output);
      const cache = readNonNegativeNum(u.cache) ?? 0;
      if (input !== undefined || output !== undefined || cache > 0) {
        return {
          input: Math.floor(input ?? 0),
          cache: Math.floor(cache),
          output: Math.floor(output ?? 0),
          ttft: readNonNegativeNum(u.ttft) ?? 0,
          tps: readNonNegativeNum(u.tps) ?? 0,
          dur:
            readNonNegativeNum(u.dur) ??
            (durationMs !== undefined ? Math.round((durationMs / 1000) * 100) / 100 : 0),
          cost: readNonNegativeNum(u.cost),
        };
      }
    }
  }

  for (let i = chunks.length - 1; i >= 0; i -= 1) {
    const c = chunks[i];
    if (c.kind === 'usage') {
      return {
        input: Math.max(0, Math.floor(c.input)),
        cache: Math.max(0, Math.floor(c.cache)),
        output: Math.max(0, Math.floor(c.output)),
        ttft: readNonNegativeNum(c.ttft) ?? 0,
        tps: readNonNegativeNum(c.tps) ?? 0,
        dur: durationMs !== undefined ? Math.round((durationMs / 1000) * 100) / 100 : 0,
        cost: readNonNegativeNum(c.cost),
      };
    }
  }

  return null;
}

function extractChunksFromWorkerResult(data: unknown): CliStreamChunk[] {
  if (!data || typeof data !== 'object') return [];
  const rec = data as Record<string, unknown>;
  if (Array.isArray(rec.chunks)) {
    return rec.chunks as CliStreamChunk[];
  }
  if (typeof rec.text === 'string' && rec.text.trim()) {
    return [{ kind: 'text', text: rec.text }];
  }
  return [];
}

/**
 * Pluggable `OrchestratorEngine` implementation (`router-bot-v1`) per docs/03 §4.2.
 *
 * Wires the 5 orthogonal micro-modules:
 * 1. Ingress & Intent Router (`intent-router.ts`)
 * 2. Context & Handoff Manager (`context-handoff.ts`)
 * 3. Planner & Node Scheduler (`planner-scheduler.ts`)
 * 4. Policy & Approval Gate (`policy-gate.ts`)
 * 5. Output Projection & Noise Filter (`egress-filter.ts`)
 * plus 2 dedicated engines:
 * 6. Independent Diff-Only Review Agent (`review-agent.ts`)
 * 7. Cron / Interval Schedule Runner (`schedule-runner.ts`)
 */
export class RouterBotV1Engine implements OrchestratorEngine {
  readonly id = 'router-bot-v1';
  readonly version = '1.0.0';

  private readonly reviewAgent: DiffReviewAgent;
  private readonly scheduleRunner: ScheduleRunner;
  private readonly autoDispatchJobs: boolean;

  constructor(options: RouterBotV1Options = {}) {
    this.reviewAgent =
      options.reviewAgent ??
      new DiffReviewAgent({ gatewayRegistry: options.gatewayRegistry });
    this.scheduleRunner = options.scheduleRunner ?? new ScheduleRunner();
    this.autoDispatchJobs = options.autoDispatchJobs ?? true;
  }

  getReviewAgent(): DiffReviewAgent {
    return this.reviewAgent;
  }

  getScheduleRunner(): ScheduleRunner {
    return this.scheduleRunner;
  }

  async onEvent(event: CanonicalEvent, ctx: KernelContext): Promise<void> {
    switch (event.type) {
      case 'chat.message.created':
        await this.handleChatMessage(event, ctx);
        break;
      case 'session.model.switched':
        await this.handleSessionModelSwitched(event, ctx);
        break;
      case 'review.started':
        await this.handleReviewStarted(event, ctx);
        break;
      case 'ci.run.updated':
        await this.handleCiUpdated(event, ctx);
        break;
      case 'approval.resolved':
        await this.handleApprovalResolved(event, ctx);
        break;
      case 'route.updated':
        await this.handleRouteUpdated(event, ctx);
        break;
      default:
        break;
    }
  }

  private async handleChatMessage(_event: CanonicalEvent, _ctx: KernelContext): Promise<void> {
    // Intentionally a no-op for raw user chat messages:
    // ZERO canned replies and ZERO regex auto-thread creation.
    // Hub's `chat.send` ALWAYS invokes the real Main Bot LLM, which decides whether
    // to reply directly or emit a structured `<dispatch_thread>` directive handled via
    // `dispatchStructuredThread(...)`.
  }

  /**
   * Dispatch a real model-driven background Thread + linked Issue + Session + HandoffPacket + Dispatch Card
   * from a validated `<dispatch_thread>` directive emitted by the Main Bot LLM.
   */
  async dispatchStructuredThread(
    ctx: KernelContext,
    input: DispatchStructuredThreadInput,
  ): Promise<DispatchStructuredThreadResult> {
    const snapshot = ctx.contextStore.getSnapshot();
    const nowTime = input.nowTime ?? shortTime();
    const channel = snapshot.channels.find((c) => c.id === input.channelId);
    const findProject = (ref?: string): Project | undefined =>
      ref ? snapshot.projects.find((p) => p.id === ref || p.name === ref) : undefined;
    const project =
      findProject(input.projectId) ??
      findProject(input.directive.projectId) ??
      findProject(channel?.project) ??
      snapshot.projects[0] ??
      null;
    // Only the user's own words may be shown as theirs
    const quoted = input.directive.quote?.trim();
    const userText = quoted && input.userText.includes(quoted) ? quoted : input.userText.trim();

    const threadId = `T-${snapshot.counters.nextThread}`;
    const sessionId = `S-${snapshot.counters.nextSession}`;
    const issueId = `DYN-${snapshot.counters.nextIssue}`;

    const modelPick = selectModelForTask({
      snapshot,
      ruleId: input.directive.ruleId,
    });

    const devicePick = selectWorkerDevice(snapshot, {
      prompt: input.directive.prompt,
      project,
      cliProvider: modelPick.cliProvider,
    });

    const channelContext = resolveChannelContext({
      snapshot,
      channelId: input.channelId,
      overrideProjectId: project?.id,
      activeThreadId: threadId,
    });

    const summaryItems =
      input.directive.summary.length > 0
        ? input.directive.summary
        : [`目标：${input.directive.prompt}`];

    const brief = {
      taskId: threadId,
      quote: userText,
      reason: modelPick.rationale,
      summary: summaryItems,
    };

    const branch = project?.repo
      ? `agent/${threadId.toLowerCase()}-${input.directive.category}`
      : undefined;

    // 1. Create Thread with real LLM title, DispatchBrief & initial milestone
    await ctx.contextStore.appendEvent({
      type: 'thread.created',
      actor: BOT_ACTOR,
      entityType: 'thread',
      entityId: threadId,
      payload: {
        thread: {
          id: threadId,
          title: input.directive.title,
          channel: input.channelId,
          ...(project ? { project: project.id } : {}),
          status: 'run',
          model: modelPick.modelId || snapshot.settings.mainModel || 'unassigned',
          device: devicePick.deviceId,
          progress: 0.05,
          tokens: '0',
          cache: '0%',
          started: nowTime,
          ...(branch ? { branch } : {}),
          sessions: [sessionId],
        },
        brief,
        timeline: [
          {
            id: `tl-${threadId}-1`,
            time: nowTime,
            icon: 'fork',
            title: modelPick.modelName
              ? `开了会话 ${sessionId}，交给 ${devicePick.deviceId} 上的 ${modelPick.modelName}`
              : `开了会话 ${sessionId}，等待模型就绪`,
            session: sessionId,
          },
        ],
      },
    });

    // 2. Create linked Task Issue on the task board
    await ctx.contextStore.appendEvent({
      type: 'issue.created',
      actor: BOT_ACTOR,
      entityType: 'issue',
      entityId: issueId,
      payload: {
        issue: {
          id: issueId,
          title: input.directive.title,
          project: project?.id ?? snapshot.projects[0]?.id ?? 'default',
          status: 'progress',
          pri: priorityForDirectiveCategory(input.directive.category),
          who: modelPick.modelId || null,
          labels: labelsForDirectiveCategory(input.directive.category),
          created: nowTime,
          updated: nowTime,
          from: input.actor?.name ?? '你',
          thread: threadId,
          desc: input.directive.prompt,
          subs: summaryItems.map((text) => ({ text, done: false })),
        },
      },
    });

    // 3. Build structured HandoffPacket from Main Bot -> target execution model
    const mainModelId = snapshot.settings.mainModel || 'main';
    const mainModelName =
      snapshot.models.find((m) => m.id === mainModelId)?.name ?? '主 Bot';
    const builtHandoff = buildHandoffPacket({
      taskId: threadId,
      fromModel: mainModelId,
      toModel: modelPick.modelId || undefined,
      fromModelLabel: mainModelName,
      toModelLabel: modelPick.modelName || '执行 Agent',
      taskGoal: input.directive.title,
      currentPhase: '主 Bot 派单进入后台执行',
      completedSummary: [],
      artifacts: [],
      lockedDecisions: workerRules(channelContext),
      failedAttempts: [],
      openQuestions: [],
      nextObjective: input.directive.prompt,
      recentVerbatimTurns: [{ role: 'user', text: userText }],
      packetLimit: snapshot.settings.packetLimit,
    });

    await ctx.contextStore.saveHandoff(builtHandoff.packet);
    await ctx.contextStore.appendEvent({
      type: 'handoff.created',
      actor: BOT_ACTOR,
      entityType: 'handoff',
      entityId: threadId,
      payload: { packet: builtHandoff.packet },
    });

    // 4. Create initial Session with verbatim quote + brief reference + effort
    await ctx.contextStore.appendEvent({
      type: 'session.created',
      actor: BOT_ACTOR,
      entityType: 'session',
      entityId: sessionId,
      payload: {
        session: {
          id: sessionId,
          thread: threadId,
          title: `${sessionId} ${input.directive.title}`,
          model: modelPick.modelId || snapshot.settings.mainModel || 'unassigned',
          device: devicePick.deviceId,
          status: 'run',
          time: nowTime,
          state: '开始执行',
          ...(modelPick.cliProvider ? { cliProvider: modelPick.cliProvider } : {}),
          sandbox: 'workspace-write',
          ...(modelPick.effort ? { effort: modelPick.effort } : {}),
          ...(channelContext.localPath ? { cwd: channelContext.localPath } : {}),
        },
        transcript: [
          {
            id: `tr-${sessionId}-1`,
            k: 'user',
            via: true,
            text: userText,
            ...(input.attachments?.length ? { attachments: input.attachments } : {}),
          },
          {
            id: `tr-${sessionId}-2`,
            k: 'brief',
            task: threadId,
          },
        ],
      },
    });

    // 5. Emit Dispatch Card in chat
    await ctx.contextStore.appendEvent({
      type: 'chat.message.created',
      actor: BOT_ACTOR,
      entityType: 'chat',
      entityId: input.channelId,
      payload: {
        channelId: input.channelId,
        k: 'dispatch',
        task: threadId,
        quote: userText,
        time: nowTime,
      },
    });

    // 6. Dispatch real Worker job when enabled and model + online device are ready
    const shouldDispatch = input.autoDispatch ?? this.autoDispatchJobs;
    if (shouldDispatch && modelPick.modelId && devicePick.online) {
      await this.dispatchSessionTurn({
        ctx,
        snapshot: ctx.contextStore.getSnapshot(),
        channelId: input.channelId,
        projectId: project?.id ?? null,
        threadId,
        sessionId,
        modelId: modelPick.modelId,
        effort: modelPick.effort,
        deviceId: devicePick.deviceId,
        prompt: input.directive.prompt,
        time: nowTime,
      });
    }

    return {
      threadId,
      sessionId,
      issueId,
      model: modelPick.modelId,
      modelName: modelPick.modelName,
      effort: modelPick.effort,
      device: devicePick.deviceId,
      projectId: project?.id ?? null,
    };
  }

  private async dispatchSessionTurn(params: {
    ctx: KernelContext;
    snapshot: WorkspaceSnapshot;
    channelId: string;
    projectId: string | null;
    threadId: string;
    sessionId: string;
    modelId: string;
    effort?: ReasoningEffort;
    deviceId: string;
    prompt: string;
    time: string;
  }): Promise<void> {
    const channelContext = resolveChannelContext({
      snapshot: params.snapshot,
      channelId: params.channelId,
      overrideProjectId: params.projectId ?? undefined,
      activeThreadId: params.threadId,
    });

    const modelDef = params.snapshot.models.find((m) => m.id === params.modelId);
    const resolvedEffort = resolveModelEffort(
      params.effort ?? params.snapshot.settings.mainEffort ?? 'high',
      modelDef?.supportedEfforts,
    );

    const job: WorkerJob = {
      id: `job-${params.sessionId}-${crypto.randomBytes(3).toString('hex')}`,
      kind: 'cli.turn',
      sessionId: params.sessionId,
      threadId: params.threadId,
      repoPath: channelContext.localPath ?? undefined,
      sandbox: 'workspace-write',
      payload: {
        model: params.modelId,
        effort: resolvedEffort,
        prompt: params.prompt,
        systemPrompt: buildWorkerPrompt({
          context: channelContext,
          settings: params.snapshot.settings,
          thread: params.snapshot.threads.find((t) => t.id === params.threadId),
        }),
      },
    };

    const result = await params.ctx.dispatchJob(params.deviceId, job);
    const chunks = extractChunksFromWorkerResult(result.data);
    if (!result.ok && result.error && chunks.length === 0) {
      chunks.push({ kind: 'error', message: result.error });
    }

    // The user stopped, archived or deleted the thread meanwhile: a late result must not change that
    const current = params.ctx.contextStore
      .getSnapshot()
      .threads.find((t) => t.id === params.threadId);
    if (!current || current.archived || current.status === 'pause') return;

    let hasError = !result.ok;
    let errorMessage = result.error ?? '';

    if (chunks.length > 0) {
      const projected = projectWorkerStream(chunks, {
        threadId: params.threadId,
        sessionId: params.sessionId,
        time: params.time,
      });

      if (projected.stats.hasError) {
        hasError = true;
        if (!errorMessage) {
          const errChunk = chunks.find((c) => c.kind === 'error');
          if (errChunk && errChunk.kind === 'error') {
            errorMessage = errChunk.message;
          }
        }
      }

      // 1) Raw developer entries -> session transcript ONLY
      for (const item of projected.transcriptItems) {
        await params.ctx.contextStore.appendEvent({
          type: 'transcript.entry.appended',
          actor: BOT_ACTOR,
          entityType: 'transcript',
          entityId: params.sessionId,
          payload: { sessionId: params.sessionId, item },
        });
      }

      // 2) Clean plain-language milestones -> thread timeline
      for (const tl of projected.timelineItems) {
        await params.ctx.contextStore.appendEvent({
          type: 'thread.timeline.appended',
          actor: BOT_ACTOR,
          entityType: 'thread',
          entityId: params.threadId,
          payload: { threadId: params.threadId, item: tl },
        });
      }

      // 3) Compact noise-free summary -> chat (NEVER raw tool/think/diff logs)
      for (const msg of projected.chatMessages) {
        await params.ctx.contextStore.appendEvent({
          type: 'chat.message.created',
          actor: BOT_ACTOR,
          entityType: 'chat',
          entityId: params.channelId,
          payload: { channelId: params.channelId, message: msg },
        });
      }
    }

    const turnOk = !hasError;
    const latestSnapshot = params.ctx.contextStore.getSnapshot();
    const usage = extractUsageFromWorkerResult(result.data, chunks, result.durationMs);
    let formattedTokens: string | undefined;
    let formattedCache: string | undefined;

    if (usage) {
      const modelPrice = latestSnapshot.modelPrices[params.modelId];
      const computedCost =
        usage.cost ??
        (turnOk
          ? calculateUsageCost(usage.input, usage.cache, usage.output, modelPrice)
          : 0);

      formattedTokens = formatTokenCount(usage.input + usage.output);
      if (usage.input > 0) {
        const pct = Math.max(0, Math.min(100, Math.round((usage.cache / usage.input) * 100)));
        formattedCache = `${pct}%`;
      }

      await params.ctx.contextStore.appendEvent({
        type: 'usage.logged',
        actor: BOT_ACTOR,
        entityType: 'usage',
        entityId: `req-${crypto.randomBytes(3).toString('hex')}`,
        payload: {
          session: params.sessionId,
          model: params.modelId,
          input: usage.input,
          cache: usage.cache,
          output: usage.output,
          ok: turnOk,
          err: turnOk ? '' : errorMessage || '执行失败',
          ttft: usage.ttft,
          tps: usage.tps,
          dur: usage.dur,
          cost: computedCost,
        },
      });
    }

    // Transition session out of `run` into terminal `done` / `fail`
    await params.ctx.contextStore.appendEvent({
      type: 'session.updated',
      actor: BOT_ACTOR,
      entityType: 'session',
      entityId: params.sessionId,
      payload: {
        status: turnOk ? 'done' : 'fail',
        state: turnOk ? '已完成' : '执行失败',
        time: params.time,
        ...(formattedTokens ? { tokens: formattedTokens } : {}),
      },
    });

    // Transition thread out of `run` (preserving `wait` if an AskCard paused it)
    const latestThread = latestSnapshot.threads.find((t) => t.id === params.threadId);
    const shouldUpdateThreadStatus = latestThread?.status !== 'wait';
    await params.ctx.contextStore.appendEvent({
      type: 'thread.updated',
      actor: BOT_ACTOR,
      entityType: 'thread',
      entityId: params.threadId,
      payload: {
        ...(shouldUpdateThreadStatus ? { status: turnOk ? 'done' : 'fail' } : {}),
        progress: turnOk ? 1 : (latestThread?.progress ?? 0.05),
        ...(formattedTokens ? { tokens: formattedTokens } : {}),
        ...(formattedCache ? { cache: formattedCache } : {}),
      },
    });
  }

  private async handleSessionModelSwitched(
    event: CanonicalEvent,
    ctx: KernelContext,
  ): Promise<void> {
    const payload = asRecord(event.payload);
    if (payload.handoff) return; // Already packaged

    const snapshot = ctx.contextStore.getSnapshot();
    const session = snapshot.sessions.find((s) => s.id === event.entityId);
    if (!session || !session.thread) return;

    const fromModelId =
      typeof payload.previousModel === 'string'
        ? payload.previousModel
        : snapshot.settings.mainModel;
    const toModelId = typeof payload.model === 'string' ? payload.model : session.model;

    const handoff = createStageHandoff({
      snapshot,
      threadId: session.thread,
      fromSessionId: session.id,
      fromModelId,
      toModelId,
      currentPhase: typeof payload.phase === 'string' ? payload.phase : '跨模型阶段交接',
      nextObjective:
        typeof payload.nextObjective === 'string'
          ? payload.nextObjective
          : `继续推进线程 ${session.thread}`,
    });

    await ctx.contextStore.saveHandoff(handoff.packet);
    await ctx.contextStore.appendEvent({
      type: 'handoff.created',
      actor: BOT_ACTOR,
      entityType: 'handoff',
      entityId: session.thread,
      payload: { packet: handoff.packet },
    });

    await ctx.contextStore.appendEvent({
      type: 'transcript.entry.appended',
      actor: BOT_ACTOR,
      entityType: 'transcript',
      entityId: session.id,
      payload: {
        sessionId: session.id,
        item: handoff.transcriptItem,
      },
    });
  }

  /**
   * Run an independent diff-only review and emit `review.completed` + thread timeline updates.
   */
  async runDiffReview(
    req: DiffReviewRequest,
    ctx: KernelContext,
  ): Promise<DiffReviewResult> {
    const result = await this.reviewAgent.reviewDiff(req);
    const snapshot = ctx.contextStore.getSnapshot();

    await ctx.contextStore.appendEvent({
      type: 'review.completed',
      actor: REVIEWER_ACTOR,
      entityType: 'review',
      entityId: String(req.pr),
      payload: {
        pr: req.pr,
        verdict: result.reviewItem.verdict,
        risk: result.reviewItem.risk,
        summary: result.reviewItem.summary,
        dur: result.reviewItem.dur,
        tokens: result.reviewItem.tokens,
        findings: result.findings,
      },
    });

    await ctx.contextStore.appendEvent({
      type: 'thread.timeline.appended',
      actor: REVIEWER_ACTOR,
      entityType: 'thread',
      entityId: req.threadId,
      payload: {
        threadId: req.threadId,
        item: {
          id: `tl-rev-${req.pr}-${crypto.randomBytes(2).toString('hex')}`,
          time: result.reviewItem.time,
          icon: 'review',
          title: `审查：${result.reviewItem.summary}`,
          review: req.pr,
          ...(result.verdict === 'block' ? { bad: true } : {}),
        },
      },
    });

    // If review approved, check if CI is also green so we can surface the L2 merge AskCard
    const ciRun = snapshot.ciRuns[String(req.pr)];
    await this.maybeCreateMergeAskCard(req.pr, req.threadId, ciRun, result.reviewItem, ctx);

    return result;
  }

  private async handleReviewStarted(event: CanonicalEvent, ctx: KernelContext): Promise<void> {
    const payload = asRecord(event.payload);
    if (typeof payload.diff !== 'string' || !payload.diff.trim()) return;

    const snapshot = ctx.contextStore.getSnapshot();
    const pr = typeof payload.pr === 'number' ? payload.pr : Number(event.entityId);
    if (!Number.isFinite(pr) || pr <= 0) return;

    const existing = snapshot.reviews[String(pr)];
    const threadId =
      typeof payload.threadId === 'string'
        ? payload.threadId
        : (existing?.thread ?? `T-${pr}`);

    await this.runDiffReview(
      {
        pr,
        title: typeof payload.title === 'string' ? payload.title : (existing?.title ?? `PR #${pr}`),
        threadId,
        projectId:
          typeof payload.project === 'string' ? payload.project : (existing?.project ?? ''),
        repo: typeof payload.repo === 'string' ? payload.repo : (existing?.repo ?? ''),
        branch: typeof payload.branch === 'string' ? payload.branch : (existing?.branch ?? ''),
        diff: payload.diff,
        changedSignatures: Array.isArray(payload.changedSignatures)
          ? (payload.changedSignatures as string[])
          : undefined,
        reviewSettings: snapshot.settings.review,
        round: existing?.round ?? 1,
        useModelDriver: payload.useModelDriver === true,
      },
      ctx,
    );
  }

  private async handleCiUpdated(event: CanonicalEvent, ctx: KernelContext): Promise<void> {
    const payload = asRecord(event.payload);
    const pr = typeof payload.pr === 'number' ? payload.pr : Number(event.entityId);
    if (!Number.isFinite(pr) || pr <= 0) return;

    const snapshot = ctx.contextStore.getSnapshot();
    const ciRun = snapshot.ciRuns[String(pr)];
    const review = snapshot.reviews[String(pr)];
    const thread = snapshot.threads.find((t) => t.pr === pr);
    if (!thread) return;

    await this.maybeCreateMergeAskCard(pr, thread.id, ciRun, review, ctx);
  }

  private async maybeCreateMergeAskCard(
    pr: number,
    threadId: string,
    ciRun: WorkspaceSnapshot['ciRuns'][string] | undefined,
    review: WorkspaceSnapshot['reviews'][string] | undefined,
    ctx: KernelContext,
  ): Promise<void> {
    const snapshot = ctx.contextStore.getSnapshot();
    const gate = new PolicyGate(snapshot.settings);
    const mergeGate = gate.checkMergeGate(ciRun, review, snapshot.settings);
    if (!mergeGate.canMerge) return;

    const alreadyPending = snapshot.asks.some((a) => {
      if (a.kind !== 'merge' || (a.pr !== pr && a.ci !== pr)) return false;
      const rec = snapshot.approvals[a.id];
      return !rec || rec.state === 'pending';
    });
    if (alreadyPending) return;

    const thread = snapshot.threads.find((t) => t.id === threadId);
    const sessionId = thread?.sessions[thread.sessions.length - 1] ?? 'main';
    const intercept = gate.evaluateAndBuildAskCard({
      action: 'merge',
      taskId: threadId,
      sessionId,
      settings: snapshot.settings,
      pr,
      ciRun,
      review,
    });

    if (!intercept.askCard) return;

    await ctx.contextStore.appendEvent({
      type: 'ask.created',
      actor: BOT_ACTOR,
      entityType: 'ask',
      entityId: intercept.askCard.id,
      payload: { ask: intercept.askCard },
    });

    const channelId = thread?.channel ?? 'main';
    await ctx.contextStore.appendEvent({
      type: 'chat.message.created',
      actor: BOT_ACTOR,
      entityType: 'chat',
      entityId: channelId,
      payload: {
        channelId,
        k: 'approval',
        approvalId: intercept.askCard.id,
        task: threadId,
        title: intercept.askCard.title,
        body: intercept.askCard.doing,
        time: intercept.askCard.time,
      },
    });
  }

  private async handleApprovalResolved(event: CanonicalEvent, ctx: KernelContext): Promise<void> {
    const payload = asRecord(event.payload);
    const decision = String(payload.state ?? payload.decision ?? '');
    if (decision !== 'approved' && decision !== 'approve') return;

    const snapshot = ctx.contextStore.getSnapshot();
    const askId = typeof payload.askId === 'string' ? payload.askId : event.entityId;
    const ask = snapshot.asks.find((a) => a.id === askId || a.id === event.entityId);
    if (!ask || ask.kind !== 'merge') return;

    const pr = ask.pr ?? ask.ci;
    if (!pr) return;

    const gate = new PolicyGate(snapshot.settings);
    const verification = gate.canExecuteMergeApproval(
      snapshot.ciRuns[String(pr)],
      snapshot.reviews[String(pr)],
      snapshot.settings,
    );

    if (!verification.ok) {
      await ctx.emitUI({
        kind: 'toast',
        text: verification.gate.blockedReason ?? 'CI 或审查未通过，已拦截合并',
      });
      return;
    }

    const mergeRes = await ctx.integrations.invokeTool({
      integrationId: 'github',
      action: 'pr.merge',
      args: { prNumber: pr, approved: true },
    });

    if (mergeRes.ok) {
      await ctx.contextStore.appendEvent({
        type: 'review.merged',
        actor: BOT_ACTOR,
        entityType: 'review',
        entityId: String(pr),
        payload: { pr },
      });
    }
  }

  private async handleRouteUpdated(event: CanonicalEvent, ctx: KernelContext): Promise<void> {
    const payload = asRecord(event.payload);
    if (payload.rewriteByGuide !== true) return;

    const snapshot = ctx.contextStore.getSnapshot();
    const ruleId = typeof payload.ruleId === 'string' ? payload.ruleId : event.entityId;
    if (!snapshot.routingRules[ruleId]) return;

    const rewritten = rewriteRoutingRuleFromGuide({
      snapshot,
      ruleId,
      instruction: typeof payload.instruction === 'string' ? payload.instruction : undefined,
    });

    await ctx.contextStore.appendEvent({
      type: 'route.updated',
      actor: BOT_ACTOR,
      entityType: 'route',
      entityId: ruleId,
      payload: {
        ruleId,
        strategy: rewritten.rule.strategy,
        tolerancePct: rewritten.rule.tolerancePct,
        weights: rewritten.rule.weights,
        typicalTokensK: rewritten.rule.typicalTokensK,
      },
    });

    await ctx.emitUI({
      kind: 'toast',
      text: rewritten.summary,
    });
  }

  /**
   * Evaluate all due schedules at `now`, record runs, enforce notify policy & `stopWhenAchieved`,
   * and open a Thread whenever follow-up action is required.
   */
  async runScheduleTick(
    ctx: KernelContext,
    now: Date,
    executor: ScheduleExecutor,
  ): Promise<ScheduleTickSummary> {
    const snapshot = ctx.contextStore.getSnapshot();
    const tick = await this.scheduleRunner.evaluateTick(snapshot.schedules, now, executor);

    for (const outcome of tick.outcomes) {
      const schedule = snapshot.schedules.find((s) => s.id === outcome.scheduleId);
      if (!schedule) continue;

      let openedThreadId = outcome.run.thread;

      if (outcome.shouldOpenThread && !openedThreadId) {
        const latestSnapshot = ctx.contextStore.getSnapshot();
        openedThreadId = `T-${latestSnapshot.counters.nextThread}`;
        await ctx.contextStore.appendEvent({
          type: 'thread.created',
          actor: SCHEDULER_ACTOR,
          entityType: 'thread',
          entityId: openedThreadId,
          payload: {
            thread: {
              id: openedThreadId,
              title: `${schedule.name}（定时触发）`,
              channel: schedule.channel,
              status: 'run',
              model: schedule.model,
              device: schedule.device,
              progress: 0.1,
              tokens: '0',
              cache: '0%',
              started: outcome.run.time,
              sessions: [],
            },
          },
        });
        outcome.run.thread = openedThreadId;
      }

      await ctx.contextStore.appendEvent({
        type: 'schedule.run.recorded',
        actor: SCHEDULER_ACTOR,
        entityType: 'schedule',
        entityId: schedule.id,
        payload: { run: outcome.run },
      });

      if (outcome.shouldDisable) {
        await ctx.contextStore.appendEvent({
          type: 'schedule.updated',
          actor: SCHEDULER_ACTOR,
          entityType: 'schedule',
          entityId: schedule.id,
          payload: { on: false },
        });
      }

      if (outcome.shouldNotify) {
        await ctx.contextStore.appendEvent({
          type: 'chat.message.created',
          actor: SCHEDULER_ACTOR,
          entityType: 'chat',
          entityId: schedule.channel,
          payload: {
            channelId: schedule.channel,
            k: 'bot',
            time: outcome.run.time,
            text: `定时任务「${schedule.name}」：${outcome.run.sum}${openedThreadId ? `（已开线程 ${openedThreadId}）` : ''}`,
          },
        });
      }
    }

    return tick;
  }
}

export function createRouterBotV1Engine(options?: RouterBotV1Options): RouterBotV1Engine {
  return new RouterBotV1Engine(options);
}
