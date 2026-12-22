import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DefaultIntegrationsGateway } from '@dynamic/integrations';
import {
  DEFAULT_RELEASE_REPO,
  evaluateMergeGate,
  resolveRunningBuildTag,
} from '@dynamic/integrations';
import type { KernelHost } from '@dynamic/kernel';
import {
  buildHandoffPacket,
  buildMainBotBenchmarkPrompt,
  detectAllClis,
  fetchLiveBenchmarks,
  mergeMainBotScoresIntoBenchmarks,
  parseMainBotResearchResponse,
  resolveProviderForModel,
  updateCodingAgentCli,
  type CodingAgentProvider,
  type CodingAgentUpdateResult,
  type ModelGatewayRegistry,
} from '@dynamic/model-gateway';
import {
  DEFAULT_ORCHESTRATION_GUIDE,
  MessageAttachmentSchema,
  type CanonicalEvent,
  type CliAccountStatus,
  type CliProviderKind,
  type CliStreamChunk,
  type EventActor,
  type IssuePriority,
  type IssueStatus,
  type MessageAttachment,
  type ModelDefinition,
  type ProtoNode,
  type ProtoPage,
  type ReasoningEffort,
  type SandboxMode,
  type ScheduleItem,
  type Session,
  type Thread,
  type TranscriptItem,
  type TriageItem,
  type TurnPhase,
  type WorkerJob,
  type WorkerJobResult,
  type WorkspaceSnapshot,
  type WsServerMessage,
} from '@dynamic/protocol';
import {
  buildTaskPrompt,
  buildWorkerPrompt,
  createStageHandoff,
  MAIN_BOT_SYSTEM_PROMPT,
  parseMainBotReply,
  parseNaturalSchedule,
  parseTaskResult,
  PolicyGate,
  projectWorkerStream,
  resolveChannelContext,
  resolveModelEffort,
  rewriteRoutingRuleFromGuide,
  selectModelForTask,
  selectWorkerDevice,
  type MainBotAction,
  type ParsedDispatchThreadDirective,
  type RouterBotV1Engine,
} from '@dynamic/router-bot-v1';
import { SessionLanes } from './session-lanes.js';
import {
  judgeTask,
  nudgePrompt,
  openTaskWorkspace,
  readWorkspace,
  removeTaskWorkspace,
  type TaskOutcome,
} from './task-workspace.js';
import type { WorkerHub } from './worker-hub.js';

export interface CommandRequest {
  type: string;
  payload?: Record<string, unknown>;
  actor?: EventActor;
}

export interface CommandResponse<T = unknown> {
  ok: boolean;
  snapshot: WorkspaceSnapshot;
  events: CanonicalEvent[];
  toast?: string;
  message?: string;
  data?: T;
  error?: string;
}

export interface LiveCatalogSyncSummary {
  cliAccounts: CliAccountStatus[];
  authenticatedProviders: string[];
  modelsCount: number;
  warnings: string[];
}

export interface CommandHandlerOptions {
  kernel: KernelHost;
  workerHub: WorkerHub;
  gatewayRegistry: ModelGatewayRegistry;
  integrationsGateway: DefaultIntegrationsGateway;
  routerBot: RouterBotV1Engine;
  /** Whether chat/issue/proto commands should dispatch background `cli.turn` jobs (default: true) */
  autoDispatchJobs?: boolean;
  /** Injectable fetch implementation for live benchmark / catalog requests (useful for tests) */
  fetchImpl?: typeof fetch;
  /** Live CLI account + OpenRouter model catalog synchronization callback */
  syncLiveCatalog?: (forceRefresh?: boolean) => Promise<LiveCatalogSyncSummary>;
  /** Injectable Coding Agent updater override (useful for unit tests) */
  updateAgentCli?: (provider: CodingAgentProvider) => Promise<CodingAgentUpdateResult>;
  /** Broadcast callback to push live WS frames (`ws:turn.status`, etc.) to connected Web clients */
  broadcast?: (message: WsServerMessage) => void;
  /** Optional environment variable map (defaults to `process.env`) */
  env?: Record<string, string | undefined>;
}

const DEFAULT_USER_ACTOR: EventActor = {
  kind: 'user',
  id: 'user-local',
  name: '你',
};

const SYSTEM_ACTOR: EventActor = {
  kind: 'system',
  id: 'hub-command',
  name: 'Dynamicode Hub',
};

function shortNow(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

const VALID_EFFORTS = new Set<string>(['none', 'low', 'medium', 'high', 'xhigh', 'max']);

function parseReasoningEffort(value: unknown): ReasoningEffort | undefined {
  return typeof value === 'string' && VALID_EFFORTS.has(value)
    ? (value as ReasoningEffort)
    : undefined;
}

function parseCodingAgentProvider(value: unknown): CodingAgentProvider | undefined {
  if (value === 'claude' || value === 'codex' || value === 'antigravity') {
    return value;
  }
  return undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === 'string');
}

function parseAttachments(value: unknown): MessageAttachment[] {
  if (!Array.isArray(value) || value.length === 0) return [];
  const parsed = MessageAttachmentSchema.array().safeParse(value);
  return parsed.success ? parsed.data : [];
}

function compareSemverCore(a: string, b: string): number {
  const parse = (raw: string): [number, number, number] => {
    const cleaned = raw.trim().replace(/^v/i, '').split('-')[0] ?? '';
    const parts = cleaned.split('.').map((p) => Number.parseInt(p, 10));
    return [
      Number.isFinite(parts[0]) ? parts[0] : 0,
      Number.isFinite(parts[1]) ? parts[1] : 0,
      Number.isFinite(parts[2]) ? parts[2] : 0,
    ];
  };
  const [aMaj, aMin, aPat] = parse(a);
  const [bMaj, bMin, bPat] = parse(b);
  if (aMaj !== bMaj) return aMaj > bMaj ? 1 : -1;
  if (aMin !== bMin) return aMin > bMin ? 1 : -1;
  if (aPat !== bPat) return aPat > bPat ? 1 : -1;
  return 0;
}

function extractTarGz(archivePath: string, destDir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // Git for Windows ships its own `tar`, which reads `C:\...` as a remote host
    const tar =
      process.platform === 'win32'
        ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
        : 'tar';
    execFile(
      tar,
      ['-xzf', archivePath, '-C', destDir],
      { timeout: 60_000, windowsHide: true },
      (err, _stdout, stderr) => {
        if (err) {
          reject(new Error(stderr?.trim() || err.message || 'tar 解压失败'));
          return;
        }
        resolve();
      },
    );
  });
}

function slugId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(3).toString('hex')}`;
}

function resolveDefaultDeviceId(
  snapshot: WorkspaceSnapshot,
  requested?: string,
): string {
  if (requested && requested.trim()) return requested.trim();
  if (snapshot.settings.defaultDevice && snapshot.settings.defaultDevice.trim()) {
    return snapshot.settings.defaultDevice.trim();
  }
  const online = snapshot.devices.find((d) => d.status === 'online');
  if (online) return online.id;
  return 'local';
}

function filterVisibleWorkspaceModels(snapshot: WorkspaceSnapshot): ModelDefinition[] {
  const hiddenAgents = new Set(snapshot.settings.hiddenAgents ?? []);
  const hiddenModels = new Set(snapshot.settings.hiddenModels ?? []);
  return snapshot.models.filter((m) => {
    if (hiddenModels.has(m.id)) return false;
    const provider = resolveProviderForModel(m.id, snapshot.models);
    if (hiddenAgents.has(provider)) return false;
    return true;
  });
}

function resolveAuthenticatedVisibleModel(snapshot: WorkspaceSnapshot): ModelDefinition | null {
  const visible = filterVisibleWorkspaceModels(snapshot);
  if (visible.length === 0) return null;

  const accounts = snapshot.cliAccounts ?? [];
  let pool: ModelDefinition[];
  if (accounts.length > 0) {
    const authProviders = new Set(
      accounts.filter((a) => a.authenticated === true).map((a) => a.provider),
    );
    pool = visible.filter((m) => authProviders.has(resolveProviderForModel(m.id, snapshot.models)));
    if (pool.length === 0) return null;
  } else {
    pool = visible;
  }

  const preferred = snapshot.settings.mainModel;
  if (preferred) {
    const match = pool.find((m) => m.id === preferred);
    if (match) return match;
  }
  return pool[0] ?? null;
}

function bumpVersionString(ver: string): string {
  const match = /^v(\d+)$/i.exec(ver.trim());
  if (match) {
    return `v${Number.parseInt(match[1], 10) + 1}`;
  }
  return `${ver}.1`;
}

function extractChunksFromWorkerData(data: unknown): CliStreamChunk[] {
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

function synthesizeDiffFromReview(
  review: WorkspaceSnapshot['reviews'][string] | undefined,
  pr: number,
): string {
  if (!review) {
    return `diff --git a/pr-${pr}.ts b/pr-${pr}.ts\n--- a/pr-${pr}.ts\n+++ b/pr-${pr}.ts\n@@ -1,1 +1,2 @@\n+// Re-review PR #${pr}\n`;
  }

  const parts: string[] = [];
  const seenFiles = new Set<string>();

  for (const f of review.findings) {
    seenFiles.add(f.file);
    parts.push(`diff --git a/${f.file} b/${f.file}`);
    parts.push(`--- a/${f.file}`);
    parts.push(`+++ b/${f.file}`);
    parts.push(`@@ -${Math.max(1, f.line - 1)},3 +${Math.max(1, f.line)},${Math.max(1, f.code.length)} @@`);
    if (f.code.length > 0) {
      for (const line of f.code) {
        parts.push(`${line.sign}${line.code}`);
      }
    } else {
      parts.push(`+// ${f.title}`);
    }
  }

  for (const file of review.files) {
    if (seenFiles.has(file.path)) continue;
    parts.push(`diff --git a/${file.path} b/${file.path}`);
    parts.push(`--- a/${file.path}`);
    parts.push(`+++ b/${file.path}`);
    parts.push(`@@ -1,1 +1,2 @@`);
    parts.push(`+// Updated ${file.path} (+${file.add} -${file.del})`);
  }

  if (parts.length === 0) {
    return `diff --git a/pr-${pr}.ts b/pr-${pr}.ts\n--- a/pr-${pr}.ts\n+++ b/pr-${pr}.ts\n@@ -1,1 +1,2 @@\n+// Clean diff for PR #${pr}\n`;
  }

  return `${parts.join('\n')}\n`;
}

function buildStructuredTriageDraft(
  raw: string,
  snapshot: WorkspaceSnapshot,
): { draft: TriageItem['draft']; dup?: string } {
  const text = raw.trim();
  const lower = text.toLowerCase();

  let project = snapshot.projects[0]?.id ?? 'default';
  for (const proj of snapshot.projects) {
    if (
      text.includes(proj.name) ||
      lower.includes(proj.id.toLowerCase()) ||
      (proj.repo && lower.includes(proj.repo.toLowerCase()))
    ) {
      project = proj.id;
      break;
    }
  }

  let pri: IssuePriority = 3;
  if (/紧急|立刻|马上|p0|p1|崩溃|阻塞|线上故障|urgent|critical/i.test(text)) {
    pri = 1;
  } else if (/尽快|重要|优先|bug|报错|修复|失败|高优/i.test(text)) {
    pri = 2;
  } else if (/以后|有空|低优|backlog|优化建议/i.test(text)) {
    pri = 4;
  }

  const labels: string[] = [];
  if (/bug|报错|修复|异常|崩溃|失败|500|404/i.test(text)) labels.push('bug');
  if (/原型|界面|样式|设计|按钮|弹窗|layout|ui|ux/i.test(text)) labels.push('design');
  if (/性能|卡顿|慢|缓存|内存|延迟|perf/i.test(text)) labels.push('perf');
  if (/前端|页面|组件|react|css|ios|android|web/i.test(text)) labels.push('fe');
  if (/后端|接口|数据库|sql|api|redis|鉴权|服务/i.test(text)) labels.push('be');
  if (labels.length === 0) labels.push('feat');

  const firstSentence = text.split(/[。！？\n]/)[0]?.trim() || text;
  const title = firstSentence.length > 36 ? `${firstSentence.slice(0, 36)}…` : firstSentence;

  const subs = [
    '确认需求边界与验收标准',
    labels.includes('bug') ? '复现问题并定位根因' : '完成核心实现并补充测试',
    '提交改动并验证回归无副作用',
  ];

  // Duplicate detection by normalized substring / keyword overlap against open issues
  let dup: string | undefined;
  const tokens = Array.from(
    new Set(
      text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 2),
    ),
  );
  for (const issue of snapshot.issues) {
    if (issue.status === 'done' || issue.status === 'canceled') continue;
    const issueLower = `${issue.title} ${issue.desc ?? ''}`.toLowerCase();
    if (title.length >= 4 && issueLower.includes(title.toLowerCase().slice(0, 8))) {
      dup = issue.id;
      break;
    }
    if (tokens.length >= 2) {
      const overlap = tokens.filter((t) => issueLower.includes(t)).length;
      if (overlap >= Math.max(2, Math.ceil(tokens.length * 0.6))) {
        dup = issue.id;
        break;
      }
    }
  }

  return {
    draft: {
      title,
      project,
      pri,
      labels,
      desc: text,
      subs,
    },
    dup,
  };
}

/**
 * Unified Command Dispatcher for `/api/commands` covering every UI action from
 * `web-shell`, `web-chat`, `web-work`, and `web-settings`.
 */
const PROVIDER_DISPLAY_LABEL: Record<CliProviderKind, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  acp: 'ACP Agent',
};

export type TurnAbortReason = 'stop' | 'pause' | 'delete' | 'shutdown' | 'superseded';

interface BufferedToolState {
  callId: string;
  verb: string;
  arg: string;
  done: boolean;
  ok?: boolean;
  out?: string;
  diff?: Extract<CliStreamChunk, { kind: 'tool_end' }>['diff'];
}

interface ActiveTurnState {
  turnId: string;
  sessionId: string;
  channelId?: string;
  model?: string;
  effort?: ReasoningEffort;
  startedAt: string;
  updatedAt: string;
  phase: TurnPhase;
  detail?: string;
  toolName?: string;
  error?: string;
  controller: AbortController;
  abortReason?: TurnAbortReason;
  thinking: string;
  thinkingRedacted: boolean;
  text: string;
  tools: BufferedToolState[];
  /** Everything received so far; the first `recorded` of them are already in the transcript */
  chunks: CliStreamChunk[];
  recorded: number;
}

interface TurnContext {
  channelId?: string;
  startedAt?: string;
  systemPromptOverride?: string;
  sandboxOverride?: SandboxMode;
  attachments?: MessageAttachment[];
}

interface TurnResult {
  ok: boolean;
  text?: string;
  error?: string;
  aborted?: boolean;
}

/** One thing said to a session */
interface TurnInput {
  prompt: string;
  actor: EventActor;
  projectOverride?: string;
  includeChatSummary?: boolean;
  effort?: ReasoningEffort;
  context?: TurnContext;
}

/** A task may think or run a long build in silence; a chat reply may not. */
const TASK_IDLE_TIMEOUT_MS = 30 * 60_000;

const DROPPED: TurnResult = { ok: false, aborted: true };

function isMainSession(sessionId: string): boolean {
  return sessionId === 'main' || sessionId.startsWith('main-');
}

function joinInputs(inputs: TurnInput[]): TurnInput {
  const last = inputs[inputs.length - 1];
  const attachments = inputs.flatMap((i) => i.context?.attachments ?? []);
  return {
    ...last,
    prompt: inputs
      .map((i) => i.prompt)
      .filter(Boolean)
      .join('\n\n'),
    context: { ...last.context, ...(attachments.length > 0 ? { attachments } : {}) },
  };
}

function textOf(result: WorkerJobResult): string {
  const text = asRecord(result.data).text;
  if (typeof text === 'string' && text.trim()) return text;
  return extractChunksFromWorkerData(result.data)
    .map((c) => (c.kind === 'text' ? c.text : ''))
    .join('');
}

/** Two CLI runs that belong to one turn */
function joinResults(first: WorkerJobResult, second: WorkerJobResult): WorkerJobResult {
  return {
    ...second,
    durationMs: (first.durationMs ?? 0) + (second.durationMs ?? 0),
    data: {
      ...asRecord(second.data),
      chunks: [
        ...extractChunksFromWorkerData(first.data),
        ...extractChunksFromWorkerData(second.data),
      ],
    },
  };
}

/** Status and empty thinking chunks say nothing worth keeping */
function worthKeeping(chunk: CliStreamChunk): boolean {
  if (chunk.kind === 'status') return false;
  if (chunk.kind !== 'thinking') return true;
  return chunk.text.trim().length > 0 || (chunk as { redacted?: boolean }).redacted === true;
}

export class CommandHandler {
  private readonly kernel: KernelHost;
  private readonly workerHub: WorkerHub;
  private readonly gatewayRegistry: ModelGatewayRegistry;
  private readonly integrationsGateway: DefaultIntegrationsGateway;
  private readonly routerBot: RouterBotV1Engine;
  private readonly autoDispatchJobs: boolean;
  private readonly fetchImpl?: typeof fetch;
  private readonly syncLiveCatalogFn?: (forceRefresh?: boolean) => Promise<LiveCatalogSyncSummary>;
  private readonly updateAgentCliFn: (
    provider: CodingAgentProvider,
  ) => Promise<CodingAgentUpdateResult>;
  private readonly broadcastFn?: (message: WsServerMessage) => void;
  private readonly env: Record<string, string | undefined>;
  private readonly activeTurns = new Map<string, ActiveTurnState>();
  private readonly lanes = new SessionLanes<TurnInput, TurnResult>();
  /** What the user said that the running main bot turn is answering */
  private readonly heardByMain = new Map<string, TurnInput[]>();
  private readonly inFlightTurns = new Set<Promise<unknown>>();
  private readonly mainBotPromptAppliedSessions = new Set<string>();

  constructor(options: CommandHandlerOptions) {
    this.kernel = options.kernel;
    this.workerHub = options.workerHub;
    this.gatewayRegistry = options.gatewayRegistry;
    this.integrationsGateway = options.integrationsGateway;
    this.routerBot = options.routerBot;
    this.autoDispatchJobs = options.autoDispatchJobs ?? true;
    this.fetchImpl = options.fetchImpl;
    this.syncLiveCatalogFn = options.syncLiveCatalog;
    this.updateAgentCliFn = options.updateAgentCli ?? updateCodingAgentCli;
    this.broadcastFn = options.broadcast;
    this.env = options.env ?? process.env;
  }

  private trackInFlight<T>(promise: Promise<T>): Promise<T> {
    this.inFlightTurns.add(promise);
    void promise.finally(() => {
      this.inFlightTurns.delete(promise);
    });
    return promise;
  }

  /**
   * Aborts all active turns and awaits settlement (up to `timeoutMs`, default 2500ms)
   * so partial chunks and final statuses flush cleanly to SQLite before shutdown or reset.
   */
  async abortAllActiveTurns(
    options: {
      reason?: TurnAbortReason;
      timeoutMs?: number;
      clearProviderSessions?: boolean;
    } = {},
  ): Promise<void> {
    const reason = options.reason ?? 'shutdown';
    const timeoutMs = options.timeoutMs ?? 2500;
    const sessionIds = Array.from(this.activeTurns.keys());
    for (const sessionId of sessionIds) {
      this.abortActiveSessionTurn(sessionId, reason, reason !== 'shutdown');
    }

    if (this.inFlightTurns.size > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.allSettled(Array.from(this.inFlightTurns)),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, timeoutMs);
            timer.unref?.();
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    this.activeTurns.clear();
    if (options.clearProviderSessions) {
      this.mainBotPromptAppliedSessions.clear();
    }
  }

  async dispose(): Promise<void> {
    await this.abortAllActiveTurns({ reason: 'shutdown', timeoutMs: 2500 });
  }

  /**
   * Returns replay frames (`ws:turn.status` + accumulated `ws:session.chunk` frames for
   * thinking, tools, and text) for all currently active turns so newly connected or
   * reconnected Web clients immediately restore mid-turn progress without going blank.
   */
  getActiveTurnReplayFrames(): WsServerMessage[] {
    const frames: WsServerMessage[] = [];
    for (const state of this.activeTurns.values()) {
      frames.push({
        type: 'ws:turn.status',
        sessionId: state.sessionId,
        ...(state.channelId ? { channelId: state.channelId } : {}),
        phase: state.phase,
        ...(state.detail ? { detail: state.detail } : {}),
        ...(state.model ? { model: state.model } : {}),
        ...(state.effort ? { effort: state.effort } : {}),
        ...(state.toolName ? { toolName: state.toolName } : {}),
        startedAt: state.startedAt,
        updatedAt: state.updatedAt,
        ...(state.error ? { error: state.error } : {}),
      });

      if (state.thinking.length > 0 || state.thinkingRedacted) {
        frames.push({
          type: 'ws:session.chunk',
          sessionId: state.sessionId,
          chunk: {
            kind: 'thinking',
            text: state.thinking,
            ...(state.thinkingRedacted ? { redacted: true } : {}),
          },
        });
      }

      for (const tool of state.tools) {
        frames.push({
          type: 'ws:session.chunk',
          sessionId: state.sessionId,
          chunk: {
            kind: 'tool_start',
            callId: tool.callId,
            verb: tool.verb,
            arg: tool.arg,
          },
        });
        if (tool.done) {
          frames.push({
            type: 'ws:session.chunk',
            sessionId: state.sessionId,
            chunk: {
              kind: 'tool_end',
              callId: tool.callId,
              ok: tool.ok ?? true,
              ...(tool.out !== undefined ? { out: tool.out } : {}),
              ...(tool.diff !== undefined ? { diff: tool.diff } : {}),
            },
          });
        }
      }

      if (state.text.length > 0) {
        frames.push({
          type: 'ws:session.chunk',
          sessionId: state.sessionId,
          chunk: {
            kind: 'text',
            text: state.text,
          },
        });
      }
    }
    return frames;
  }

  private emitTurnStatus(
    params: {
      sessionId: string;
      channelId?: string;
      phase: TurnPhase;
      detail?: string;
      model?: string;
      effort?: ReasoningEffort;
      toolName?: string;
      startedAt: string;
      error?: string;
    },
    turnState?: ActiveTurnState,
  ): void {
    const updatedAt = new Date().toISOString();
    const target = turnState ?? this.activeTurns.get(params.sessionId);
    if (target && (!turnState || this.activeTurns.get(params.sessionId)?.turnId === turnState.turnId)) {
      target.phase = params.phase;
      target.detail = params.detail;
      target.toolName = params.toolName;
      target.error = params.error;
      target.updatedAt = updatedAt;
    }

    this.broadcastFn?.({
      type: 'ws:turn.status',
      sessionId: params.sessionId,
      ...(params.channelId ? { channelId: params.channelId } : {}),
      phase: params.phase,
      ...(params.detail ? { detail: params.detail } : {}),
      ...(params.model ? { model: params.model } : {}),
      ...(params.effort ? { effort: params.effort } : {}),
      ...(params.toolName ? { toolName: params.toolName } : {}),
      startedAt: params.startedAt,
      updatedAt,
      ...(params.error ? { error: params.error } : {}),
    });
  }

  private abortActiveSessionTurn(
    sessionId: string,
    reason: TurnAbortReason = 'stop',
    emitAborted = true,
  ): void {
    if (reason !== 'superseded') this.lanes.drop(sessionId, DROPPED);
    const state = this.activeTurns.get(sessionId);
    if (state) {
      state.abortReason = reason;
      this.activeTurns.delete(sessionId);
      state.controller.abort();
    }
    this.workerHub.cancelJob(undefined, sessionId);
    if (state && emitAborted) {
      this.emitTurnStatus({
        sessionId,
        channelId: state.channelId,
        phase: 'aborted',
        detail: reason === 'pause' ? '已暂停执行' : '已停止执行',
        model: state.model,
        effort: state.effort,
        startedAt: state.startedAt,
      });
    }
  }

  private findThread(payload: Record<string, unknown>): Thread | undefined {
    const id = asString(payload.id) ?? asString(payload.threadId);
    return this.kernel.getSnapshot().threads.find((t) => t.id === id);
  }

  /** Ends everything a thread is doing. The thread is marked first, so a late result is ignored. */
  private async stopThread(
    thread: Thread,
    actor: EventActor,
    reason: 'stop' | 'delete',
  ): Promise<void> {
    await this.kernel.commitEvent(
      {
        type: 'thread.updated',
        actor,
        entityType: 'thread',
        entityId: thread.id,
        payload: { status: 'pause' },
      },
      { dispatch: false },
    );
    const sessions = this.kernel.getSnapshot().sessions.filter((s) => s.thread === thread.id);
    for (const session of sessions) {
      this.abortActiveSessionTurn(session.id, reason, true);
      if (reason === 'stop' && (session.status === 'run' || session.status === 'wait')) {
        await this.kernel.commitEvent(
          {
            type: 'session.stopped',
            actor,
            entityType: 'session',
            entityId: session.id,
            payload: { status: 'done', state: '已停止' },
          },
          { dispatch: false },
        );
      }
    }
  }

  /**
   * A thread can outlive the model or device it started on (the catalog changes, a machine is
   * removed). Moves such a session to one that exists, so running it again can work.
   */
  private async ensureSessionRunnable(
    sessionId: string,
    actor: EventActor,
  ): Promise<Session | undefined> {
    const snapshot = this.kernel.getSnapshot();
    const session = snapshot.sessions.find((s) => s.id === sessionId);
    if (!session) return undefined;

    if (snapshot.models.length > 0 && !snapshot.models.some((m) => m.id === session.model)) {
      const bareName = session.model.split('/').pop();
      const next =
        snapshot.models.find((m) => m.id.split('/').pop() === bareName) ??
        snapshot.models.find((m) => m.id === snapshot.settings.mainModel) ??
        snapshot.models[0];
      await this.kernel.commitEvent(
        {
          type: 'session.model.switched',
          actor,
          entityType: 'session',
          entityId: sessionId,
          payload: {
            model: next.id,
            cliProvider: resolveProviderForModel(next.id, snapshot.models),
          },
        },
        { dispatch: false },
      );
    }

    const known = snapshot.devices.some((d) => d.id === session.device);
    if (!known && session.device !== 'local' && session.device !== 'auto') {
      const pick = selectWorkerDevice(snapshot, { prompt: session.title });
      if (pick.device) {
        await this.kernel.commitEvent(
          {
            type: 'session.device.switched',
            actor,
            entityType: 'session',
            entityId: sessionId,
            payload: { device: pick.deviceId },
          },
          { dispatch: false },
        );
      }
    }
    return this.kernel.getSnapshot().sessions.find((s) => s.id === sessionId);
  }

  private registerActiveTurn(params: {
    sessionId: string;
    channelId?: string;
    model?: string;
    effort?: ReasoningEffort;
    startedAt: string;
    initialPhase?: TurnPhase;
    initialDetail?: string;
  }): ActiveTurnState {
    // Supersede any existing active turn on this session cleanly (CAS)
    if (this.activeTurns.has(params.sessionId)) {
      this.abortActiveSessionTurn(params.sessionId, 'superseded', false);
    }

    const state: ActiveTurnState = {
      turnId: slugId('turn'),
      sessionId: params.sessionId,
      channelId: params.channelId,
      model: params.model,
      effort: params.effort,
      startedAt: params.startedAt,
      updatedAt: params.startedAt,
      phase: params.initialPhase ?? 'queued',
      detail: params.initialDetail,
      controller: new AbortController(),
      thinking: '',
      thinkingRedacted: false,
      text: '',
      tools: [],
      chunks: [],
      recorded: 0,
    };
    this.activeTurns.set(params.sessionId, state);
    return state;
  }

  private mapChunkToTurnStatus(
    chunk: CliStreamChunk,
    meta: ActiveTurnState,
  ): void {
    // Ignore late chunks from superseded or aborted turns
    if (this.activeTurns.get(meta.sessionId)?.turnId !== meta.turnId) {
      return;
    }

    meta.chunks.push(chunk);

    switch (chunk.kind) {
      case 'status':
        this.emitTurnStatus(
          {
            sessionId: meta.sessionId,
            channelId: meta.channelId,
            phase: chunk.phase,
            model: meta.model,
            effort: meta.effort,
            startedAt: meta.startedAt,
          },
          meta,
        );
        return;
      case 'thinking': {
        const redacted = (chunk as { redacted?: boolean }).redacted === true;
        if (redacted) {
          meta.thinkingRedacted = true;
        }
        if (chunk.text.length > 0 && (meta.thinking.length > 0 || chunk.text.trim().length > 0)) {
          meta.thinking += chunk.text;
        }
        if (chunk.text.trim().length > 0 || redacted) {
          this.emitTurnStatus(
            {
              sessionId: meta.sessionId,
              channelId: meta.channelId,
              phase: 'thinking',
              detail: '模型思考中…',
              model: meta.model,
              effort: meta.effort,
              startedAt: meta.startedAt,
            },
            meta,
          );
        }
        return;
      }
      case 'tool_start': {
        const toolName = chunk.verb || chunk.callId;
        const existing = meta.tools.find((t) => t.callId === chunk.callId);
        if (existing) {
          existing.verb = chunk.verb;
          existing.arg = chunk.arg;
        } else {
          meta.tools.push({
            callId: chunk.callId,
            verb: chunk.verb,
            arg: chunk.arg,
            done: false,
          });
        }
        this.emitTurnStatus(
          {
            sessionId: meta.sessionId,
            channelId: meta.channelId,
            phase: 'tool_calling',
            toolName,
            detail: `正在调用工具：${toolName}`,
            model: meta.model,
            effort: meta.effort,
            startedAt: meta.startedAt,
          },
          meta,
        );
        return;
      }
      case 'tool_end': {
        const existing = meta.tools.find((t) => t.callId === chunk.callId);
        if (existing) {
          existing.done = true;
          existing.ok = chunk.ok;
          existing.out = chunk.out;
          existing.diff = chunk.diff;
        } else {
          meta.tools.push({
            callId: chunk.callId,
            verb: 'Tool',
            arg: chunk.callId,
            done: true,
            ok: chunk.ok,
            out: chunk.out,
            diff: chunk.diff,
          });
        }
        this.emitTurnStatus(
          {
            sessionId: meta.sessionId,
            channelId: meta.channelId,
            phase: 'waiting_model',
            detail: '工具执行完成，等待模型继续…',
            model: meta.model,
            effort: meta.effort,
            startedAt: meta.startedAt,
          },
          meta,
        );
        return;
      }
      case 'text': {
        if (chunk.text.length > 0) {
          meta.text += chunk.text;
        }
        if (chunk.text.trim().length > 0) {
          this.emitTurnStatus(
            {
              sessionId: meta.sessionId,
              channelId: meta.channelId,
              phase: 'streaming',
              detail: '正在输出回复…',
              model: meta.model,
              effort: meta.effort,
              startedAt: meta.startedAt,
            },
            meta,
          );
        }
        return;
      }
      case 'error': {
        this.emitTurnStatus(
          {
            sessionId: meta.sessionId,
            channelId: meta.channelId,
            phase: 'failed',
            detail: chunk.message,
            error: chunk.message,
            model: meta.model,
            effort: meta.effort,
            startedAt: meta.startedAt,
          },
          meta,
        );
        return;
      }
      default:
        return;
    }
  }

  private scheduleBackgroundTurn(
    sessionId: string,
    prompt: string,
    actor: EventActor,
    projectOverride?: string,
    includeChatSummary = false,
    effortOverride?: ReasoningEffort,
    turnContext?: TurnContext,
  ): void {
    void this.trackInFlight(
      this.runSessionTurn(
        sessionId,
        prompt,
        actor,
        projectOverride,
        includeChatSummary,
        effortOverride,
        turnContext,
      ),
    ).catch(() => {
      // Errors are surfaced via session/thread events; avoid unhandled rejections
    });
  }

  async execute(request: CommandRequest): Promise<CommandResponse> {
    const type = request.type?.trim();
    if (!type) {
      return {
        ok: false,
        snapshot: this.kernel.getSnapshot(),
        events: [],
        error: 'Command type is required',
      };
    }

    const payload = asRecord(request.payload);
    const actor = request.actor ?? DEFAULT_USER_ACTOR;
    const emitted: CanonicalEvent[] = [];
    const unsubscribe = this.kernel.eventBus.onEvent((ev) => {
      emitted.push(ev);
    });

    try {
      const outcome = await this.dispatch(type, payload, actor);
      const snapshot = this.kernel.getSnapshot();
      return {
        ok: outcome.ok,
        snapshot,
        events: emitted,
        ...(outcome.toast !== undefined ? { toast: outcome.toast } : {}),
        ...(outcome.message !== undefined
          ? { message: outcome.message }
          : outcome.toast !== undefined
            ? { message: outcome.toast }
            : {}),
        ...(outcome.data !== undefined ? { data: outcome.data } : {}),
        ...(outcome.error !== undefined ? { error: outcome.error } : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        snapshot: this.kernel.getSnapshot(),
        events: emitted,
        error: msg,
        toast: msg,
      };
    } finally {
      unsubscribe();
    }
  }

  private async dispatch(
    type: string,
    payload: Record<string, unknown>,
    actor: EventActor,
  ): Promise<{
    ok: boolean;
    toast?: string;
    message?: string;
    data?: unknown;
    error?: string;
  }> {
    switch (type) {
      /* ====================================================================
       * 1. Chat / Channels / Projects / Bot
       * ================================================================== */
      case 'chat.send': {
        const channelId = asString(payload.channelId) ?? 'main';
        const text = asOptionalString(payload.text)?.trim() ?? '';
        const attachments = parseAttachments(payload.attachments);
        if (!text && attachments.length === 0) {
          return { ok: false, error: '消息内容不能为空' };
        }

        await this.kernel.commitEvent(
          {
            type: 'chat.message.created',
            actor,
            entityType: 'chat',
            entityId: channelId,
            payload: {
              channelId,
              k: 'user',
              text,
              clearUnread: true,
              ...(attachments.length > 0 ? { attachments } : {}),
            },
          },
          { dispatch: false },
        );

        const snapshot = this.kernel.getSnapshot();
        const chosenModel = resolveAuthenticatedVisibleModel(snapshot);
        if (!chosenModel) {
          const notice =
            '尚未登录任何 Coding Agent，无法调用真实模型回复。请先前往「设置 → Coding Agent」完成登录。';
          await this.kernel.commitEvent(
            {
              type: 'chat.message.created',
              actor: { kind: 'bot', id: 'main', name: '主 Bot' },
              entityType: 'chat',
              entityId: channelId,
              payload: {
                channelId,
                k: 'bot',
                time: shortNow(),
                text: notice,
              },
            },
            { dispatch: false },
          );
          return { ok: true, toast: notice };
        }

        const channel = snapshot.channels.find((c) => c.id === channelId);
        const botCfg = snapshot.bots[channelId] ?? snapshot.bots.main;
        const mainSessionId = channelId === 'main' ? 'main' : `main-${channelId}`;
        const targetProvider = resolveProviderForModel(chosenModel.id, snapshot.models);
        const targetEffort = resolveModelEffort(
          parseReasoningEffort(payload.effort) ?? snapshot.settings.mainEffort ?? 'medium',
          chosenModel.supportedEfforts,
        );
        const targetDevice = resolveDefaultDeviceId(snapshot);
        const now = shortNow();

        const channelContext = resolveChannelContext({
          snapshot,
          channelId,
          overrideProjectId: channel?.project,
        });
        const desiredCwd = channelContext.localPath ?? undefined;

        const existingMainSess = snapshot.sessions.find((s) => s.id === mainSessionId);
        if (!existingMainSess) {
          await this.kernel.commitEvent(
            {
              type: 'session.created',
              actor: { kind: 'bot', id: 'main', name: botCfg?.name ?? '主 Bot' },
              entityType: 'session',
              entityId: mainSessionId,
              payload: {
                session: {
                  id: mainSessionId,
                  title: channelId === 'main' ? (botCfg?.name ?? '主 Bot') : `${channel?.name ?? channelId} · ${botCfg?.name ?? '助手'}`,
                  model: chosenModel.id,
                  device: targetDevice,
                  status: 'run',
                  time: now,
                  state: '思考中',
                  pinned: channelId === 'main',
                  cliProvider: targetProvider,
                  sandbox: 'workspace-write',
                  ...(desiredCwd ? { cwd: desiredCwd } : {}),
                  ...(targetEffort ? { effort: targetEffort } : {}),
                },
                transcript: [],
              },
            },
            { dispatch: false },
          );
        } else {
          const prevProvider =
            existingMainSess.cliProvider ??
            resolveProviderForModel(existingMainSess.model, snapshot.models);
          const shouldResetProviderSession =
            !this.lanes.isBusy(mainSessionId) &&
            (prevProvider !== targetProvider ||
              (existingMainSess.cwd ?? undefined) !== desiredCwd ||
              !this.mainBotPromptAppliedSessions.has(mainSessionId));

          await this.kernel.commitEvent(
            {
              type: 'session.updated',
              actor,
              entityType: 'session',
              entityId: mainSessionId,
              payload: {
                model: chosenModel.id,
                cliProvider: targetProvider,
                device: targetDevice,
                status: 'run',
                state: '思考中',
                time: now,
                cwd: desiredCwd ?? null,
                ...(shouldResetProviderSession ? { providerSessionId: null } : {}),
                ...(targetEffort ? { effort: targetEffort } : {}),
              },
            },
            { dispatch: false },
          );
        }

        const startedAt = new Date().toISOString();
        if (!this.lanes.isBusy(mainSessionId)) {
          this.emitTurnStatus({
            sessionId: mainSessionId,
            channelId,
            phase: 'queued',
            detail: '引擎已收到消息，正在准备执行…',
            model: chosenModel.id,
            effort: targetEffort,
            startedAt,
          });
        }

        const input: TurnInput = {
          prompt: text,
          actor,
          projectOverride: channel?.project,
          effort: targetEffort,
          context: { channelId, startedAt, ...(attachments.length > 0 ? { attachments } : {}) },
        };
        const awaitTurn = asBoolean(payload.awaitTurn) === true;
        const answered = this.trackInFlight(
          this.tellMainBot(mainSessionId, channelId, input, awaitTurn),
        );
        if (awaitTurn) await answered;
        // Otherwise errors are surfaced via chat/session events
        else void answered.catch(() => undefined);

        return {
          ok: true,
          data: { sessionId: mainSessionId },
        };
      }

      case 'channel.create': {
        const name = asString(payload.name)?.trim();
        if (!name) return { ok: false, error: '频道名称不能为空' };
        const id = asString(payload.id) ?? slugId('ch');
        const project = asString(payload.project);

        await this.kernel.commitEvent(
          {
            type: 'channel.created',
            actor,
            entityType: 'channel',
            entityId: id,
            payload: {
              id,
              name,
              kind: 'ch',
              ...(project ? { project } : {}),
              preview: '频道已创建',
            },
          },
          { dispatch: false },
        );
        return { ok: true, data: { id, channelId: id } };
      }

      case 'channel.update': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少频道 ID' };

        await this.kernel.commitEvent(
          {
            type: 'channel.updated',
            actor,
            entityType: 'channel',
            entityId: id,
            payload,
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'channel.delete': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少频道 ID' };
        if (id === 'main') return { ok: false, error: '不能删除主 Bot 对话频道' };

        await this.kernel.commitEvent(
          {
            type: 'channel.deleted',
            actor,
            entityType: 'channel',
            entityId: id,
            payload: {},
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'project.create': {
        const name = asString(payload.name)?.trim();
        if (!name) return { ok: false, error: '项目名称不能为空' };
        const id = asString(payload.id) ?? slugId('proj');
        const repo = payload.repo === null ? null : (asString(payload.repo)?.trim() ?? null);
        const localPath =
          payload.localPath === null ? null : (asString(payload.localPath)?.trim() ?? null);
        const ds = payload.ds === null ? null : (asString(payload.ds) ?? null);
        const frame = asString(payload.frame) ?? 'web';

        await this.kernel.commitEvent(
          {
            type: 'project.created',
            actor,
            entityType: 'project',
            entityId: id,
            payload: { id, name, repo, localPath, ds, frame },
          },
          { dispatch: false },
        );

        let channelId: string | undefined;
        if (payload.createChannel !== false) {
          channelId = slugId('ch');
          await this.kernel.commitEvent(
            {
              type: 'channel.created',
              actor,
              entityType: 'channel',
              entityId: channelId,
              payload: {
                id: channelId,
                name,
                kind: 'ch',
                project: id,
                preview: `项目「${name}」频道已创建`,
              },
            },
            { dispatch: false },
          );
        }

        return { ok: true, data: { id, projectId: id, channelId } };
      }

      case 'project.update': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少项目 ID' };

        await this.kernel.commitEvent(
          {
            type: 'project.updated',
            actor,
            entityType: 'project',
            entityId: id,
            payload,
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'bot.update': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少 Bot ID' };

        await this.kernel.commitEvent(
          {
            type: 'bot.updated',
            actor,
            entityType: 'bot',
            entityId: id,
            payload,
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'bot.memory.add': {
        const id = asString(payload.id);
        const text = asString(payload.text)?.trim();
        if (!id || !text) return { ok: false, error: '缺少 Bot ID 或记忆内容' };

        await this.kernel.commitEvent(
          {
            type: 'bot.memory.added',
            actor,
            entityType: 'bot',
            entityId: id,
            payload: {
              kind: asString(payload.kind) ?? 'pref',
              text,
              meta: asString(payload.meta) ?? '你 · 刚刚',
            },
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'bot.memory.remove': {
        const id = asString(payload.id);
        const memoryId = asString(payload.memoryId);
        if (!id || !memoryId) return { ok: false, error: '缺少 Bot ID 或记忆 ID' };

        await this.kernel.commitEvent(
          {
            type: 'bot.memory.removed',
            actor,
            entityType: 'bot',
            entityId: id,
            payload: { memoryId },
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      /* ====================================================================
       * 2. Threads / Asks / Approvals
       * ================================================================== */
      case 'thread.followUp': {
        const threadId = asString(payload.threadId) ?? asString(payload.id);
        const text = asOptionalString(payload.text)?.trim() ?? '';
        const attachments = parseAttachments(payload.attachments);
        if (!threadId || (!text && attachments.length === 0)) {
          return { ok: false, error: '缺少线程 ID 或补充内容' };
        }

        const snapshot = this.kernel.getSnapshot();
        const thread = snapshot.threads.find((t) => t.id === threadId);
        if (!thread) return { ok: false, error: `未找到线程 ${threadId}` };

        const { sessionId, done } = await this.followUpThread(thread, text, attachments, actor);
        if (asBoolean(payload.awaitTurn) === true) await done;
        return { ok: true, ...(sessionId ? { data: { sessionId } } : {}) };
      }

      case 'thread.stop': {
        const thread = this.findThread(payload);
        if (!thread) return { ok: false, error: '这个线程已经不在了' };
        if (thread.status === 'run' || thread.status === 'wait') {
          await this.stopThread(thread, actor, 'stop');
        }
        return { ok: true };
      }

      case 'thread.archive': {
        const thread = this.findThread(payload);
        if (!thread) return { ok: false, error: '这个线程已经不在了' };
        const archived = asBoolean(payload.archived) ?? true;
        if (archived && (thread.status === 'run' || thread.status === 'wait')) {
          await this.stopThread(thread, actor, 'stop');
        }
        await this.kernel.commitEvent(
          {
            type: 'thread.archived',
            actor,
            entityType: 'thread',
            entityId: thread.id,
            payload: { archived },
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'thread.delete': {
        const thread = this.findThread(payload);
        if (!thread) return { ok: true };
        const sessions = this.kernel.getSnapshot().sessions.filter((x) => x.thread === thread.id);
        await this.stopThread(thread, actor, 'delete');
        await this.kernel.commitEvent(
          {
            type: 'thread.deleted',
            actor,
            entityType: 'thread',
            entityId: thread.id,
            payload: {},
          },
          { dispatch: false },
        );
        void this.trackInFlight(this.removeCopies(sessions)).catch(() => undefined);
        return { ok: true };
      }

      case 'thread.retry': {
        const thread = this.findThread(payload);
        if (!thread) return { ok: false, error: '这个线程已经不在了' };
        if (thread.status === 'run') return { ok: false, error: '这个线程正在跑' };
        const snapshot = this.kernel.getSnapshot();
        const sessionId = thread.sessions[thread.sessions.length - 1];
        const session = sessionId
          ? await this.ensureSessionRunnable(sessionId, actor)
          : undefined;
        if (!session) return { ok: false, error: '这个线程没有可以重跑的会话' };

        const firstUser = (snapshot.transcripts[session.id] ?? []).find((t) => t.k === 'user');
        const prompt =
          snapshot.handoffs[thread.id]?.nextObjective ||
          snapshot.dispatchBriefs[thread.id]?.quote ||
          (firstUser?.k === 'user' ? firstUser.text : '') ||
          thread.title;

        await this.kernel.commitEvent(
          {
            type: 'thread.updated',
            actor,
            entityType: 'thread',
            entityId: thread.id,
            payload: { status: 'run', archived: false },
          },
          { dispatch: false },
        );
        await this.kernel.commitEvent(
          {
            type: 'thread.timeline.appended',
            actor,
            entityType: 'thread',
            entityId: thread.id,
            payload: {
              threadId: thread.id,
              item: {
                id: slugId('tl'),
                time: shortNow(),
                icon: 'refresh',
                title: '重新执行',
                session: session.id,
              },
            },
          },
          { dispatch: false },
        );

        const startedAt = new Date().toISOString();
        const context = { channelId: thread.channel, startedAt };
        if (asBoolean(payload.awaitTurn) === true) {
          await this.runSessionTurn(session.id, prompt, actor, undefined, true, undefined, context);
        } else {
          this.scheduleBackgroundTurn(
            session.id,
            prompt,
            actor,
            undefined,
            true,
            undefined,
            context,
          );
        }
        return { ok: true, data: { sessionId: session.id } };
      }

      case 'approval.approve': {
        const snapshot = this.kernel.getSnapshot();
        const id = asString(payload.id);
        const prParam = asNumber(payload.pr);

        const ask =
          (id ? snapshot.asks.find((a) => a.id === id) : undefined) ??
          (prParam !== undefined
            ? snapshot.asks.find(
                (a) => a.kind === 'merge' && (a.pr === prParam || a.ci === prParam),
              )
            : undefined);

        const pr = prParam ?? ask?.pr ?? ask?.ci;
        const isMerge = ask?.kind === 'merge' || pr !== undefined;

        if (isMerge && pr !== undefined) {
          const ciRun = snapshot.ciRuns[String(pr)];
          const review = snapshot.reviews[String(pr)];
          const policyGate = new PolicyGate(snapshot.settings);
          const gate = evaluateMergeGate(ciRun, review, snapshot.settings);
          const check = policyGate.canExecuteMergeApproval(ciRun, review, snapshot.settings);

          if (!gate.canMerge || !check.ok) {
            const reason =
              check.gate.blockedReason ?? `暂不能合并 PR #${pr}：${gate.buttonLabel}`;
            return {
              ok: false,
              error: reason,
              toast: gate.buttonLabel,
              data: { gate },
            };
          }
        }

        const approvalId = ask?.id ?? id ?? (pr !== undefined ? `merge-pr-${pr}` : slugId('apr'));

        await this.kernel.commitEvent(
          {
            type: 'approval.resolved',
            actor,
            entityType: 'approval',
            entityId: approvalId,
            payload: {
              askId: ask?.id ?? approvalId,
              decision: 'approve',
              state: 'approved',
              note: asString(payload.note),
            },
          },
          { dispatch: true },
        );

        if (isMerge && pr !== undefined) {
          await this.kernel.commitEvent(
            {
              type: 'review.merged',
              actor,
              entityType: 'review',
              entityId: String(pr),
              payload: { pr },
            },
            { dispatch: false },
          );

          if (ask?.task) {
            await this.kernel.commitEvent(
              {
                type: 'thread.timeline.appended',
                actor,
                entityType: 'thread',
                entityId: ask.task,
                payload: {
                  threadId: ask.task,
                  item: {
                    id: slugId('tl-merge'),
                    time: shortNow(),
                    icon: 'check',
                    title: `你批准合并 PR #${pr} 到 main`,
                    ...(ask.session ? { session: ask.session } : {}),
                  },
                },
              },
              { dispatch: false },
            );
          }

          return { ok: true, toast: `PR #${pr} 已合并到 main`, data: { pr, merged: true } };
        }

        return { ok: true, toast: '已批准执行' };
      }

      case 'approval.reject': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少审批 ID' };
        const reason = asString(payload.reason) ?? asString(payload.note) ?? '';
        const snapshot = this.kernel.getSnapshot();
        const ask = snapshot.asks.find((a) => a.id === id);

        await this.kernel.commitEvent(
          {
            type: 'approval.resolved',
            actor,
            entityType: 'approval',
            entityId: id,
            payload: {
              askId: id,
              decision: 'reject',
              state: 'rejected',
              note: reason || undefined,
            },
          },
          { dispatch: false },
        );

        if (ask?.task) {
          await this.kernel.commitEvent(
            {
              type: 'thread.timeline.appended',
              actor,
              entityType: 'thread',
              entityId: ask.task,
              payload: {
                threadId: ask.task,
                item: {
                  id: slugId('tl-rej'),
                  time: shortNow(),
                  icon: 'alert',
                  title: reason ? `你拒绝了操作：${reason}` : '你拒绝了该操作',
                  bad: true,
                },
              },
            },
            { dispatch: false },
          );
        }

        return { ok: true, toast: '已拒绝，已通知线程暂停并等待调整' };
      }

      case 'ask.resolve': {
        const id = asString(payload.id);
        const decision = asString(payload.decision) ?? 'decide';
        if (!id) return { ok: false, error: '缺少 Ask ID' };

        const snapshot = this.kernel.getSnapshot();
        const ask = snapshot.asks.find((a) => a.id === id);
        const choice = asString(payload.choice);
        const note = asString(payload.note);
        const secretValue = asString(payload.secretValue);

        // SECURITY: Secrets go ONLY into EventStore's AES-256-GCM encrypted vault,
        // NEVER into plain canonical events or logs!
        let storedSecretKey: string | undefined;
        if (decision === 'secret' && secretValue) {
          const projectScope = ask?.project ?? 'global';
          const keyName = ask?.key ?? `ask-${id}`;
          storedSecretKey = `${projectScope}:${keyName}`;
          this.kernel.eventStore.setSecret(storedSecretKey, secretValue);
        }

        await this.kernel.commitEvent(
          {
            type: 'approval.resolved',
            actor,
            entityType: 'approval',
            entityId: id,
            payload: {
              askId: id,
              decision,
              state: decision === 'skip' ? 'skipped' : 'resolved',
              ...(choice ? { choice } : {}),
              ...(note ? { note } : {}),
              ...(storedSecretKey ? { secretVaultKey: storedSecretKey } : {}),
            },
          },
          { dispatch: false },
        );

        if (ask?.task) {
          const timelineTitle =
            decision === 'secret'
              ? `已安全提供密钥 ${ask.key ?? ''}（加密存储于本地保险库）`
              : decision === 'login'
                ? `已完成 ${ask.where ?? '第三方服务'} 登录授权`
                : decision === 'skip'
                  ? '已跳过该项，先继续其余步骤'
                  : choice
                    ? `你选择了方案：${choice}`
                    : '已处理待确认事项';

          await this.kernel.commitEvent(
            {
              type: 'thread.timeline.appended',
              actor,
              entityType: 'thread',
              entityId: ask.task,
              payload: {
                threadId: ask.task,
                item: {
                  id: slugId('tl-ask'),
                  time: shortNow(),
                  icon: 'check',
                  title: timelineTitle,
                  ...(ask.session ? { session: ask.session } : {}),
                },
              },
            },
            { dispatch: false },
          );
        }

        const toast =
          decision === 'secret'
            ? `已安全保存 ${ask?.key ?? '密钥'} 到加密保险库，会话继续执行`
            : decision === 'login'
              ? '已确认登录，会话继续执行'
              : decision === 'skip'
                ? '已跳过，AI 会先做其余部分'
                : '已确认选择，会话继续执行';

        return { ok: true, toast, data: { storedSecretKey } };
      }

      /* ====================================================================
       * 3. Sessions
       * ================================================================== */
      case 'session.create': {
        const snapshot = this.kernel.getSnapshot();
        const prompt = asOptionalString(payload.prompt)?.trim() ?? '';
        const attachments = parseAttachments(payload.attachments);
        const fallbackModel = resolveAuthenticatedVisibleModel(snapshot);
        const model = asString(payload.model) ?? fallbackModel?.id ?? '';
        if (!model) {
          const msg = '尚未登录任何原生 CLI，请先前往「设置 → 账号与原生 CLI」登录';
          return { ok: false, error: msg, toast: msg };
        }
        const device = resolveDefaultDeviceId(snapshot, asString(payload.device));
        const project = asString(payload.project);
        const thread = asString(payload.thread);
        const cwd = asString(payload.cwd)?.trim();
        const sessionId = `S-${snapshot.counters.nextSession}`;
        const fallbackTitle = prompt
          ? prompt.slice(0, 28)
          : attachments.length > 0
            ? attachments[0].kind === 'image'
              ? '图片对话'
              : attachments[0].name
            : '新会话';
        const rawTitle = asString(payload.title) ?? fallbackTitle;
        const title = rawTitle.startsWith(sessionId) ? rawTitle : `${sessionId} ${rawTitle}`;
        const cliProvider =
          (asString(payload.cliProvider) as CliProviderKind | undefined) ??
          resolveProviderForModel(model, snapshot.models);
        const modelDef = snapshot.models.find((m) => m.id === model);
        const requestedEffort =
          parseReasoningEffort(payload.effort) ?? snapshot.settings.mainEffort ?? 'medium';
        const resolvedEffort = resolveModelEffort(requestedEffort, modelDef?.supportedEfforts);

        const hasInitialInput = prompt.length > 0 || attachments.length > 0;
        const initialTranscript: TranscriptItem[] = hasInitialInput
          ? [
              {
                id: slugId('tr-user'),
                k: 'user',
                text: prompt,
                ...(attachments.length > 0 ? { attachments } : {}),
              },
            ]
          : [];

        await this.kernel.commitEvent(
          {
            type: 'session.created',
            actor,
            entityType: 'session',
            entityId: sessionId,
            payload: {
              session: {
                id: sessionId,
                ...(thread ? { thread } : {}),
                ...(cwd ? { cwd } : {}),
                title,
                model,
                device,
                status: 'run',
                time: shortNow(),
                state: hasInitialInput ? '执行中' : '就绪',
                cliProvider,
                sandbox: asString(payload.sandbox) ?? 'workspace-write',
                ...(resolvedEffort ? { effort: resolvedEffort } : {}),
              },
              transcript: initialTranscript,
            },
          },
          { dispatch: false },
        );

        let turnResult: { ok: boolean; error?: string } | undefined;
        if (hasInitialInput) {
          const startedAt = new Date().toISOString();
          this.emitTurnStatus({
            sessionId,
            phase: 'queued',
            detail: '引擎已收到消息，正在准备执行…',
            model,
            effort: resolvedEffort,
            startedAt,
          });
          const turnCtx = {
            startedAt,
            ...(attachments.length > 0 ? { attachments } : {}),
          };
          if (asBoolean(payload.awaitTurn) === true) {
            turnResult = await this.runSessionTurn(
              sessionId,
              prompt,
              actor,
              project,
              false,
              resolvedEffort,
              turnCtx,
            );
          } else {
            this.scheduleBackgroundTurn(
              sessionId,
              prompt,
              actor,
              project,
              false,
              resolvedEffort,
              turnCtx,
            );
          }
        }

        return {
          ok: true,
          data: {
            id: sessionId,
            sessionId,
            ...(turnResult ? { turnResult } : { streaming: hasInitialInput }),
          },
          ...(turnResult && !turnResult.ok && turnResult.error
            ? { toast: turnResult.error }
            : {}),
        };
      }

      case 'session.send': {
        const id = asString(payload.id) ?? asString(payload.sessionId);
        const text = asOptionalString(payload.text)?.trim() ?? '';
        const attachments = parseAttachments(payload.attachments);
        if (!id || (!text && attachments.length === 0)) {
          return { ok: false, error: '缺少会话 ID 或输入内容' };
        }

        const snapshot = this.kernel.getSnapshot();
        const session = snapshot.sessions.find((s) => s.id === id);
        if (!session) return { ok: false, error: `未找到会话 ${id}` };
        if (isMainSession(id)) {
          const channelId = id === 'main' ? 'main' : id.slice('main-'.length);
          return this.dispatch('chat.send', { ...payload, channelId }, actor);
        }

        await this.recordProgress(id);
        await this.kernel.commitEvent(
          {
            type: 'transcript.entry.appended',
            actor,
            entityType: 'transcript',
            entityId: id,
            payload: {
              sessionId: id,
              state: '执行中',
              item: {
                id: slugId('tr-user'),
                k: 'user',
                text,
                ...(attachments.length > 0 ? { attachments } : {}),
              },
            },
          },
          { dispatch: false },
        );

        const reqEffortRaw = parseReasoningEffort(payload.effort);
        const sessionModelDef = snapshot.models.find((m) => m.id === session.model);
        const reqEffort = reqEffortRaw
          ? resolveModelEffort(reqEffortRaw, sessionModelDef?.supportedEfforts)
          : undefined;
        await this.kernel.commitEvent(
          {
            type: 'session.updated',
            actor,
            entityType: 'session',
            entityId: id,
            payload: {
              status: 'run',
              state: '执行中',
              time: shortNow(),
              ...(reqEffort ? { effort: reqEffort } : {}),
            },
          },
          { dispatch: false },
        );

        const startedAt = new Date().toISOString();
        const busy = this.lanes.isBusy(id);
        const input: TurnInput = {
          prompt: text,
          actor,
          effort: reqEffort,
          context: { startedAt, ...(attachments.length > 0 ? { attachments } : {}) },
        };
        if (!busy) {
          this.emitTurnStatus({
            sessionId: id,
            phase: 'queued',
            detail: '引擎已收到消息，正在准备执行…',
            model: session.model,
            effort: reqEffort ?? session.effort,
            startedAt,
          });
        }

        const done = this.deliver(id, input);
        if (asBoolean(payload.awaitTurn) === true) {
          const turnResult = await done;
          return {
            ok: true,
            data: { id, sessionId: id, ...turnResult },
            ...(!turnResult.ok && turnResult.error ? { toast: turnResult.error } : {}),
          };
        }

        void done.catch(() => undefined);
        return {
          ok: true,
          data: { id, sessionId: id, streaming: true },
        };
      }

      case 'session.update': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少会话 ID' };

        await this.kernel.commitEvent(
          {
            type: 'session.updated',
            actor,
            entityType: 'session',
            entityId: id,
            payload,
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'session.pause': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少会话 ID' };
        this.abortActiveSessionTurn(id, 'pause', true);

        await this.kernel.commitEvent(
          {
            type: 'session.paused',
            actor,
            entityType: 'session',
            entityId: id,
            payload: {},
          },
          { dispatch: false },
        );
        return { ok: true, toast: '会话已暂停' };
      }

      case 'session.resume': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少会话 ID' };

        await this.kernel.commitEvent(
          {
            type: 'session.resumed',
            actor,
            entityType: 'session',
            entityId: id,
            payload: {},
          },
          { dispatch: false },
        );
        return { ok: true, toast: '会话继续运行' };
      }

      case 'session.stop': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少会话 ID' };
        this.abortActiveSessionTurn(id, 'stop', true);

        await this.kernel.commitEvent(
          {
            type: 'session.stopped',
            actor,
            entityType: 'session',
            entityId: id,
            payload: { status: 'done', state: '已结束' },
          },
          { dispatch: false },
        );
        return { ok: true, toast: '会话已结束' };
      }

      case 'session.switchModel': {
        const id = asString(payload.id) ?? asString(payload.sessionId);
        const nextModel = asString(payload.model) ?? asString(payload.modelId);
        const nextEffort = parseReasoningEffort(payload.effort);
        if (!id || !nextModel) return { ok: false, error: '缺少会话 ID 或目标模型' };

        const snapshot = this.kernel.getSnapshot();
        const session = snapshot.sessions.find((s) => s.id === id);
        if (!session) return { ok: false, error: `未找到会话 ${id}` };

        const targetModelDef = snapshot.models.find((m) => m.id === nextModel);
        const clampedEffort = nextEffort
          ? resolveModelEffort(nextEffort, targetModelDef?.supportedEfforts)
          : undefined;

        // Effort-only change on the same model: update session.effort without emitting a model handoff divider
        if (nextModel === session.model && clampedEffort) {
          await this.kernel.commitEvent(
            {
              type: 'session.updated',
              actor,
              entityType: 'session',
              entityId: id,
              payload: { effort: clampedEffort },
            },
            { dispatch: false },
          );
          return {
            ok: true,
            toast: `思考强度已调整为 ${clampedEffort}`,
            data: { effort: clampedEffort },
          };
        }

        const prevModel = session.model;
        const nextProvider = resolveProviderForModel(nextModel, snapshot.models);
        const fromLabel = snapshot.models.find((m) => m.id === prevModel)?.name ?? prevModel;
        const toLabel = targetModelDef?.name ?? nextModel;

        let handoffPacket;
        let transcriptItem: Extract<TranscriptItem, { k: 'handoff' }>;

        if (session.thread) {
          const stage = createStageHandoff({
            snapshot,
            threadId: session.thread,
            fromSessionId: session.id,
            fromModelId: prevModel,
            toModelId: nextModel,
            currentPhase: '会话模型切换',
            nextObjective: `使用 ${toLabel} 继续推进 ${session.title}`,
          });
          handoffPacket = stage.packet;
          transcriptItem = stage.transcriptItem;
        } else {
          const built = buildHandoffPacket({
            taskId: session.id,
            fromModel: prevModel,
            toModel: nextModel,
            fromModelLabel: fromLabel,
            toModelLabel: toLabel,
            taskGoal: session.title,
            currentPhase: '会话模型切换',
            completedSummary: [`已完成 ${fromLabel} 阶段对话`],
            artifacts: [],
            lockedDecisions: [],
            failedAttempts: [],
            openQuestions: [],
            nextObjective: `使用 ${toLabel} 继续当前会话`,
            packetLimit: snapshot.settings.packetLimit,
          });
          handoffPacket = built.packet;
          const tokenLabel = built.packet.tokensEstimate ?? `${built.estimatedTokens}`;
          transcriptItem = {
            id: `tr-ho-${built.packet.id}`,
            k: 'handoff',
            text: `从 ${fromLabel} 切换到 ${toLabel} · 交接包 ${tokenLabel} tokens`,
            fromModel: prevModel,
            toModel: nextModel,
            packetTokens: tokenLabel,
            packetId: built.packet.id,
          };
        }

        await this.kernel.commitEvent(
          {
            type: 'session.model.switched',
            actor,
            entityType: 'session',
            entityId: id,
            payload: {
              previousModel: prevModel,
              model: nextModel,
              cliProvider: nextProvider,
              ...(clampedEffort ? { effort: clampedEffort } : {}),
              handoff: handoffPacket,
              transcriptItem,
            },
          },
          { dispatch: false },
        );

        return {
          ok: true,
          toast: `已切换到 ${toLabel}，交接包 ${handoffPacket.tokensEstimate ?? ''}`,
          data: { handoff: handoffPacket },
        };
      }

      case 'session.switchDevice': {
        const id = asString(payload.id);
        const device = asString(payload.device);
        if (!id || !device) return { ok: false, error: '缺少会话 ID 或目标设备' };

        await this.kernel.commitEvent(
          {
            type: 'session.device.switched',
            actor,
            entityType: 'session',
            entityId: id,
            payload: { device },
          },
          { dispatch: false },
        );
        return { ok: true, toast: `执行节点已切换到 ${device}` };
      }

      case 'session.delete': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少会话 ID' };
        this.abortActiveSessionTurn(id, 'delete', true);

        await this.kernel.commitEvent(
          {
            type: 'session.deleted',
            actor,
            entityType: 'session',
            entityId: id,
            payload: {},
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      /* ====================================================================
       * 4. Tasks / Triage / Schedules
       * ================================================================== */
      case 'issue.create': {
        const snapshot = this.kernel.getSnapshot();
        const title = asString(payload.title)?.trim();
        if (!title) return { ok: false, error: '任务标题不能为空' };
        const id = `DYN-${snapshot.counters.nextIssue}`;

        await this.kernel.commitEvent(
          {
            type: 'issue.created',
            actor,
            entityType: 'issue',
            entityId: id,
            payload: {
              id,
              title,
              project: asString(payload.project) ?? snapshot.projects[0]?.id ?? 'default',
              status: asString(payload.status) ?? 'todo',
              pri: asNumber(payload.pri) ?? 3,
              who: payload.who === null ? null : (asString(payload.who) ?? null),
              labels: asStringArray(payload.labels) ?? [],
              desc: asOptionalString(payload.desc),
              subs: payload.subs,
            },
          },
          { dispatch: false },
        );
        return { ok: true, data: { id } };
      }

      case 'issue.update': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少任务 ID' };

        await this.kernel.commitEvent(
          {
            type: 'issue.updated',
            actor,
            entityType: 'issue',
            entityId: id,
            payload,
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'issue.delete': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少任务 ID' };

        await this.kernel.commitEvent(
          {
            type: 'issue.deleted',
            actor,
            entityType: 'issue',
            entityId: id,
            payload: {},
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'issue.comment': {
        const id = asString(payload.id);
        const text = asString(payload.text)?.trim();
        if (!id || !text) return { ok: false, error: '缺少任务 ID 或评论内容' };

        const comment = {
          id: slugId('cmt'),
          author: actor.name ?? '你',
          time: shortNow(),
          text,
        };

        await this.kernel.commitEvent(
          {
            type: 'issue.updated',
            actor,
            entityType: 'issue',
            entityId: id,
            payload: { comment },
          },
          { dispatch: false },
        );
        return { ok: true, data: { comment } };
      }

      case 'issue.run': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少任务 ID' };
        const snapshot = this.kernel.getSnapshot();
        const issue = snapshot.issues.find((it) => it.id === id);
        if (!issue) return { ok: false, error: `未找到任务 ${id}` };

        const project = snapshot.projects.find((p) => p.id === issue.project) ?? null;
        const channel =
          snapshot.channels.find((c) => c.project === issue.project && !c.archived)?.id ??
          'main';
        const requestedModel =
          asString(payload.model) ??
          (issue.who && issue.who !== 'me' ? issue.who : undefined);
        const modelPick = selectModelForTask({
          snapshot,
          ruleId: issue.labels.includes('fe') || issue.labels.includes('design') ? 'front' : 'backend',
          manualOverrideModelId: requestedModel,
        });
        if (!modelPick.modelId) {
          const msg = '尚未登录任何原生 CLI，请先前往「设置 → 账号与原生 CLI」登录';
          return { ok: false, error: msg, toast: msg };
        }
        const devicePick = selectWorkerDevice(snapshot, {
          prompt: `${issue.title}\n${issue.desc ?? ''}`,
          project,
          cliProvider: modelPick.cliProvider,
          preferredDeviceId: asString(payload.device),
        });

        const threadId = `T-${snapshot.counters.nextThread}`;
        const sessionId = `S-${snapshot.counters.nextSession}`;
        const now = shortNow();
        const prompt = `${issue.id} ${issue.title}${issue.desc ? `\n\n${issue.desc}` : ''}`;

        await this.kernel.commitEvent(
          {
            type: 'thread.created',
            actor,
            entityType: 'thread',
            entityId: threadId,
            payload: {
              thread: {
                id: threadId,
                title: issue.title,
                channel,
                project: issue.project,
                status: 'run',
                model: modelPick.modelId,
                device: devicePick.deviceId,
                progress: 0.05,
                tokens: '0',
                cache: '0%',
                started: now,
                ...(project?.repo ? { branch: `agent/${threadId.toLowerCase()}` } : {}),
                sessions: [sessionId],
              },
              brief: {
                taskId: threadId,
                quote: prompt,
                reason: modelPick.rationale,
                summary: [
                  `来源任务：${issue.id} ${issue.title}`,
                  `模型：${modelPick.modelName}`,
                  `节点：${devicePick.reason}`,
                ],
              },
              timeline: [
                {
                  id: slugId('tl'),
                  time: now,
                  icon: 'fork',
                  title: `从任务 ${issue.id} 启动执行线程，交给 ${devicePick.deviceId} 上的 ${modelPick.modelName}`,
                  session: sessionId,
                },
              ],
            },
          },
          { dispatch: false },
        );

        const issueEffort =
          parseReasoningEffort(payload.effort) ?? modelPick.effort;

        await this.kernel.commitEvent(
          {
            type: 'session.created',
            actor,
            entityType: 'session',
            entityId: sessionId,
            payload: {
              session: {
                id: sessionId,
                thread: threadId,
                title: `${sessionId} ${issue.title}`,
                model: modelPick.modelId,
                device: devicePick.deviceId,
                status: 'run',
                time: now,
                state: '开始执行',
                cliProvider: modelPick.cliProvider,
                sandbox: 'workspace-write',
                ...(issueEffort ? { effort: issueEffort } : {}),
              },
              transcript: [
                { id: slugId('tr-user'), k: 'user', via: true, text: prompt },
                { id: slugId('tr-brief'), k: 'brief', task: threadId },
              ],
            },
          },
          { dispatch: false },
        );

        await this.kernel.commitEvent(
          {
            type: 'issue.updated',
            actor,
            entityType: 'issue',
            entityId: issue.id,
            payload: {
              status: 'progress',
              who: modelPick.modelId,
              thread: threadId,
            },
          },
          { dispatch: false },
        );

        if (this.autoDispatchJobs) {
          const startedAt = new Date().toISOString();
          this.emitTurnStatus({
            sessionId,
            channelId: channel,
            phase: 'queued',
            detail: '引擎已收到任务派发，正在准备执行…',
            model: modelPick.modelId,
            effort: issueEffort,
            startedAt,
          });
          if (asBoolean(payload.awaitTurn) === true) {
            await this.runSessionTurn(sessionId, prompt, actor, issue.project, true, issueEffort, {
              channelId: channel,
              startedAt,
            });
          } else {
            this.scheduleBackgroundTurn(sessionId, prompt, actor, issue.project, true, issueEffort, {
              channelId: channel,
              startedAt,
            });
          }
        }

        return {
          ok: true,
          toast: `${issue.id} 已交给 ${modelPick.modelName} 执行（线程 ${threadId}）`,
          data: { threadId, sessionId },
        };
      }

      case 'triage.create': {
        const snapshot = this.kernel.getSnapshot();
        const raw = asString(payload.raw)?.trim();
        if (!raw) return { ok: false, error: '需求内容不能为空' };
        const id = asString(payload.id) ?? slugId('tr');
        const structured = buildStructuredTriageDraft(raw, snapshot);
        const dup = asString(payload.dup) ?? structured.dup;
        const baseDraft =
          payload.draft && typeof payload.draft === 'object'
            ? (payload.draft as TriageItem['draft'])
            : structured.draft;
        const draft: TriageItem['draft'] = {
          ...baseDraft,
          ...(dup && !baseDraft.dup ? { dup } : {}),
        };

        const item: TriageItem = {
          id,
          raw,
          source: asString(payload.source) ?? '刚刚',
          draft,
        };

        await this.kernel.commitEvent(
          {
            type: 'triage.created',
            actor,
            entityType: 'triage',
            entityId: id,
            payload: { item },
          },
          { dispatch: false },
        );
        return { ok: true, data: { id, dup: item.draft.dup } };
      }

      case 'triage.update': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少待整理条目 ID' };
        const snapshot = this.kernel.getSnapshot();
        const existing = snapshot.triage.find((t) => t.id === id);
        if (!existing) return { ok: false, error: `未找到待整理条目 ${id}` };

        const updated: TriageItem = {
          ...existing,
          draft:
            payload.draft && typeof payload.draft === 'object'
              ? { ...existing.draft, ...(payload.draft as Partial<TriageItem['draft']>) }
              : existing.draft,
        };

        await this.kernel.commitEvent(
          {
            type: 'triage.created',
            actor,
            entityType: 'triage',
            entityId: id,
            payload: { item: updated },
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'triage.accept': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少待整理条目 ID' };
        const snapshot = this.kernel.getSnapshot();
        const item = snapshot.triage.find((t) => t.id === id);
        if (!item) return { ok: false, error: `未找到待整理条目 ${id}` };

        const draftPatch =
          payload.draft && typeof payload.draft === 'object'
            ? (payload.draft as Partial<TriageItem['draft']>)
            : {};
        const mergedDraft = { ...item.draft, ...draftPatch };
        const title = asString(payload.title) ?? mergedDraft.title;
        const status = (asString(payload.status) as IssueStatus | undefined) ?? 'todo';
        const issueId = `DYN-${snapshot.counters.nextIssue}`;
        const now = shortNow();

        await this.kernel.commitEvent(
          {
            type: 'triage.accepted',
            actor,
            entityType: 'triage',
            entityId: id,
            payload: {
              issueId,
              status,
              issue: {
                id: issueId,
                title,
                project: mergedDraft.project,
                status,
                pri: mergedDraft.pri,
                who: null,
                labels: [...mergedDraft.labels],
                created: now,
                updated: now,
                from: item.source,
                desc: mergedDraft.desc,
                subs: mergedDraft.subs.map((text) => ({ text, done: false })),
              },
            },
          },
          { dispatch: false },
        );

        return { ok: true, data: { id: issueId } };
      }

      case 'triage.acceptAll': {
        const snapshot = this.kernel.getSnapshot();
        const status = (asString(payload.status) as IssueStatus | undefined) ?? 'todo';
        const ids: string[] = [];

        for (const item of snapshot.triage) {
          const cur = this.kernel.getSnapshot();
          const issueId = `DYN-${cur.counters.nextIssue}`;
          await this.kernel.commitEvent(
            {
              type: 'triage.accepted',
              actor,
              entityType: 'triage',
              entityId: item.id,
              payload: { issueId, status },
            },
            { dispatch: false },
          );
          ids.push(issueId);
        }

        return {
          ok: true,
          toast: `已接受 ${ids.length} 个需求，放进${status === 'backlog' ? '以后再说' : '待办'}`,
          data: { count: ids.length, ids },
        };
      }

      case 'triage.merge': {
        const id = asString(payload.id);
        const targetIssueId = asString(payload.targetIssueId);
        if (!id || !targetIssueId) {
          return { ok: false, error: '缺少待整理条目 ID 或目标任务 ID' };
        }

        await this.kernel.commitEvent(
          {
            type: 'triage.accepted',
            actor,
            entityType: 'triage',
            entityId: id,
            payload: { mergeIntoIssueId: targetIssueId },
          },
          { dispatch: false },
        );
        return { ok: true, toast: `已合并进 ${targetIssueId}` };
      }

      case 'triage.dismiss': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少待整理条目 ID' };

        await this.kernel.commitEvent(
          {
            type: 'triage.dismissed',
            actor,
            entityType: 'triage',
            entityId: id,
            payload: {},
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'schedule.create': {
        const snapshot = this.kernel.getSnapshot();
        const rawText = asString(payload.raw) ?? asString(payload.prompt) ?? '';
        const parsed = rawText ? parseNaturalSchedule(rawText) : null;
        const id = asString(payload.id) ?? slugId('sch');

        const prompt = asString(payload.prompt) ?? parsed?.prompt ?? rawText;
        if (!prompt) return { ok: false, error: '定时任务描述不能为空' };

        const schedEffort = parseReasoningEffort(payload.effort);
        const schedule: ScheduleItem = {
          id,
          name: asString(payload.name) ?? parsed?.name ?? prompt.slice(0, 24),
          prompt,
          freq: (asString(payload.freq) as ScheduleItem['freq'] | undefined) ?? parsed?.freq ?? 'daily',
          ...(asString(payload.every) ?? parsed?.every
            ? { every: asString(payload.every) ?? parsed?.every }
            : {}),
          ...(asString(payload.day) ?? parsed?.day
            ? { day: asString(payload.day) ?? parsed?.day }
            : {}),
          time: asString(payload.time) ?? parsed?.time ?? '09:00',
          channel: asString(payload.channel) ?? 'main',
          model: asString(payload.model) ?? snapshot.settings.mainModel,
          ...(schedEffort ? { effort: schedEffort } : {}),
          device: resolveDefaultDeviceId(snapshot, asString(payload.device)),
          notify: (asString(payload.notify) as ScheduleItem['notify'] | undefined) ?? parsed?.notify ?? 'found',
          until: (asString(payload.until) as ScheduleItem['until'] | undefined) ?? parsed?.until ?? 'never',
          on: asBoolean(payload.on) ?? true,
          runs: [],
        };

        await this.kernel.commitEvent(
          {
            type: 'schedule.created',
            actor,
            entityType: 'schedule',
            entityId: id,
            payload: { schedule },
          },
          { dispatch: false },
        );
        return { ok: true, data: { id, schedule } };
      }

      case 'schedule.update': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少定时任务 ID' };

        await this.kernel.commitEvent(
          {
            type: 'schedule.updated',
            actor,
            entityType: 'schedule',
            entityId: id,
            payload,
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'schedule.run': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少定时任务 ID' };
        const snapshot = this.kernel.getSnapshot();
        const schedule = snapshot.schedules.find((s) => s.id === id);
        if (!schedule) return { ok: false, error: `未找到定时任务 ${id}` };

        const authFallback = resolveAuthenticatedVisibleModel(snapshot);
        const visibleModels = filterVisibleWorkspaceModels(snapshot);
        const scheduleModelDef = schedule.model
          ? visibleModels.find((m) => m.id === schedule.model)
          : undefined;
        const chosenModel = scheduleModelDef ?? authFallback;
        if (!chosenModel) {
          const msg = '尚未登录任何原生 CLI，无法运行定时任务';
          return { ok: false, error: msg, toast: msg };
        }

        const validModel = chosenModel.id;
        const deviceId = resolveDefaultDeviceId(snapshot, schedule.device);
        const cliProvider = resolveProviderForModel(validModel, snapshot.models);
        const threadId = `T-${snapshot.counters.nextThread}`;
        const sessionId = `S-${snapshot.counters.nextSession}`;
        const now = shortNow();
        const runId = slugId('run');

        await this.kernel.commitEvent(
          {
            type: 'thread.created',
            actor,
            entityType: 'thread',
            entityId: threadId,
            payload: {
              thread: {
                id: threadId,
                title: `${schedule.name}（手动触发）`,
                channel: schedule.channel || 'main',
                status: 'run',
                model: validModel,
                device: deviceId,
                progress: 0.1,
                tokens: '0',
                cache: '0%',
                started: now,
                sessions: [sessionId],
              },
              brief: {
                taskId: threadId,
                quote: schedule.prompt,
                reason: `定时任务「${schedule.name}」手动触发执行`,
                summary: [
                  `定时任务：${schedule.name}`,
                  `模型：${validModel}`,
                  `节点：${deviceId}`,
                ],
              },
              timeline: [
                {
                  id: slugId('tl-sch'),
                  time: now,
                  icon: 'fork',
                  title: `触发定时任务「${schedule.name}」，交给 ${deviceId} 上的 ${validModel}`,
                  session: sessionId,
                },
              ],
            },
          },
          { dispatch: false },
        );

        const schedRunEffort = resolveModelEffort(
          parseReasoningEffort(payload.effort) ??
            schedule.effort ??
            snapshot.settings.mainEffort ??
            'medium',
          chosenModel.supportedEfforts,
        );

        await this.kernel.commitEvent(
          {
            type: 'session.created',
            actor,
            entityType: 'session',
            entityId: sessionId,
            payload: {
              session: {
                id: sessionId,
                thread: threadId,
                title: `${sessionId} ${schedule.name}`,
                model: validModel,
                device: deviceId,
                status: 'run',
                time: now,
                state: '执行中',
                cliProvider,
                sandbox: 'workspace-write',
                ...(schedRunEffort ? { effort: schedRunEffort } : {}),
              },
              transcript: [
                { id: slugId('tr-user'), k: 'user', via: true, text: schedule.prompt },
                { id: slugId('tr-brief'), k: 'brief', task: threadId },
              ],
            },
          },
          { dispatch: false },
        );

        await this.kernel.commitEvent(
          {
            type: 'schedule.run.recorded',
            actor,
            entityType: 'schedule',
            entityId: id,
            payload: {
              run: {
                id: runId,
                time: now,
                st: 'run',
                sum: `已开线程 ${threadId} 派发执行`,
                thread: threadId,
              },
            },
          },
          { dispatch: false },
        );

        if (this.autoDispatchJobs) {
          const startedAt = new Date().toISOString();
          this.emitTurnStatus({
            sessionId,
            channelId: schedule.channel || 'main',
            phase: 'queued',
            detail: '引擎已收到定时任务，正在准备执行…',
            model: validModel,
            effort: schedRunEffort,
            startedAt,
          });
          const executeScheduleTurn = async (): Promise<void> => {
            const turnRes = await this.runSessionTurn(
              sessionId,
              schedule.prompt,
              actor,
              undefined,
              true,
              schedRunEffort,
              {
                channelId: schedule.channel || 'main',
                startedAt,
              },
            );
            const finalSt: 'ok' | 'fail' = turnRes.ok ? 'ok' : 'fail';
            const finalSum = turnRes.ok
              ? (turnRes.text?.trim().slice(0, 80) || `线程 ${threadId} 执行完成`)
              : (turnRes.error || `线程 ${threadId} 执行失败`);
            await this.kernel.commitEvent(
              {
                type: 'schedule.run.recorded',
                actor: SYSTEM_ACTOR,
                entityType: 'schedule',
                entityId: id,
                payload: {
                  run: {
                    id: runId,
                    time: shortNow(),
                    st: finalSt,
                    sum: finalSum,
                    thread: threadId,
                  },
                },
              },
              { dispatch: false },
            );
          };

          if (asBoolean(payload.awaitTurn) === true) {
            await this.trackInFlight(executeScheduleTurn());
          } else {
            void this.trackInFlight(executeScheduleTurn()).catch(() => {
              // Errors are surfaced via session/schedule events
            });
          }
        }

        return {
          ok: true,
          toast: `「${schedule.name}」已派发执行（线程 ${threadId}）`,
          data: { runId, threadId, sessionId },
        };
      }

      case 'schedule.duplicate': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少定时任务 ID' };
        const newId = slugId('sch');

        await this.kernel.commitEvent(
          {
            type: 'schedule.created',
            actor,
            entityType: 'schedule',
            entityId: newId,
            payload: { duplicateFromId: id },
          },
          { dispatch: false },
        );

        // Keep duplicated copy paused by default so it doesn't fire unexpectedly
        await this.kernel.commitEvent(
          {
            type: 'schedule.updated',
            actor,
            entityType: 'schedule',
            entityId: newId,
            payload: { on: false },
          },
          { dispatch: false },
        );

        return { ok: true, toast: '已复制，副本先暂停着', data: { id: newId } };
      }

      case 'schedule.delete': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少定时任务 ID' };

        await this.kernel.commitEvent(
          {
            type: 'schedule.deleted',
            actor,
            entityType: 'schedule',
            entityId: id,
            payload: {},
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      /* ====================================================================
       * 5. Review / CI
       * ================================================================== */
      case 'review.comment.action': {
        const pr = asNumber(payload.pr);
        const commentId = asString(payload.findingId) ?? asString(payload.commentId);
        const action = asString(payload.action);
        if (pr === undefined || !commentId || !action) {
          return { ok: false, error: '缺少 PR 编号、意见 ID 或动作' };
        }

        await this.kernel.commitEvent(
          {
            type: 'review.comment.action',
            actor,
            entityType: 'review',
            entityId: String(pr),
            payload: { pr, commentId, findingId: commentId, action },
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'review.fixAll': {
        const pr = asNumber(payload.pr);
        if (pr === undefined) return { ok: false, error: '缺少 PR 编号' };
        const snapshot = this.kernel.getSnapshot();
        const review = snapshot.reviews[String(pr)];
        if (!review) return { ok: false, error: `未找到 PR #${pr} 的审查记录` };

        const openFindings = review.findings.filter((f) => f.state === 'open');
        for (const f of openFindings) {
          await this.kernel.commitEvent(
            {
              type: 'review.comment.action',
              actor,
              entityType: 'review',
              entityId: String(pr),
              payload: { pr, commentId: f.id, findingId: f.id, action: 'fix' },
            },
            { dispatch: false },
          );
        }

        if (review.thread && openFindings.length > 0) {
          await this.kernel.commitEvent(
            {
              type: 'thread.timeline.appended',
              actor,
              entityType: 'thread',
              entityId: review.thread,
              payload: {
                threadId: review.thread,
                item: {
                  id: slugId('tl-fixall'),
                  time: shortNow(),
                  icon: 'review',
                  title: `已将 PR #${pr} 的 ${openFindings.length} 条审查意见交给线程修复`,
                  review: pr,
                },
              },
            },
            { dispatch: false },
          );
        }

        return {
          ok: true,
          toast: `${openFindings.length} 条意见已交给 ${review.thread || '编码线程'} 修复`,
          data: { count: openFindings.length },
        };
      }

      case 'review.rerun': {
        const pr = asNumber(payload.pr);
        if (pr === undefined) return { ok: false, error: '缺少 PR 编号' };
        const snapshot = this.kernel.getSnapshot();
        const existing = snapshot.reviews[String(pr)];

        await this.kernel.commitEvent(
          {
            type: 'review.started',
            actor,
            entityType: 'review',
            entityId: String(pr),
            payload: { pr },
          },
          { dispatch: false },
        );

        let diffText = asString(payload.diff);
        if (!diffText) {
          const ghDiff = await this.integrationsGateway.github.getPullRequestDiff(pr);
          if (ghDiff.available && ghDiff.data?.raw) {
            diffText = ghDiff.data.raw;
          }
        }
        if (!diffText) {
          diffText = synthesizeDiffFromReview(existing, pr);
        }

        const updatedSnap = this.kernel.getSnapshot();
        const reviewResult = await this.routerBot.runDiffReview(
          {
            pr,
            title: existing?.title ?? `PR #${pr}`,
            threadId: existing?.thread ?? `T-${pr}`,
            projectId: existing?.project ?? '',
            repo: existing?.repo ?? '',
            branch: existing?.branch ?? '',
            diff: diffText,
            reviewSettings: updatedSnap.settings.review,
            round: (existing?.round ?? 0) + 1,
            useModelDriver: false,
          },
          this.kernel.getKernelContext(),
        );

        return {
          ok: true,
          toast: `PR #${pr} 独立审查完成（${reviewResult.verdict === 'approve' ? '通过' : '建议先修改'}）`,
          data: {
            verdict: reviewResult.verdict,
            risk: reviewResult.risk,
            findingsCount: reviewResult.findings.length,
          },
        };
      }

      case 'ci.rerun': {
        const pr = asNumber(payload.pr);
        if (pr === undefined) return { ok: false, error: '缺少 PR 编号' };

        // Query real GitHub CLI (`gh`) checks — never fake a passing CI run!
        const ghChecks = await this.integrationsGateway.github.getPullRequestChecks(pr);
        if (!ghChecks.available || !ghChecks.data || ghChecks.data.runs.length === 0) {
          const msg =
            '无法获取真实 GitHub CI 状态（请确认当前仓库已关联 GitHub PR 且 gh 已登录）';
          return {
            ok: false,
            error: msg,
            toast: msg,
            data: { reason: ghChecks.reason, detail: ghChecks.error },
          };
        }

        await this.kernel.commitEvent(
          {
            type: 'ci.run.retried',
            actor,
            entityType: 'ci',
            entityId: String(pr),
            payload: { pr },
          },
          { dispatch: false },
        );

        const latest = ghChecks.data.runs[ghChecks.data.runs.length - 1];
        await this.kernel.commitEvent(
          {
            type: 'ci.run.updated',
            actor: SYSTEM_ACTOR,
            entityType: 'ci',
            entityId: String(pr),
            payload: {
              pr,
              result: latest.result,
              dur: latest.dur,
              checks: latest.checks,
            },
          },
          { dispatch: true },
        );

        return { ok: true, toast: `已从 GitHub 刷新 PR #${pr} 的真实 CI 状态` };
      }

      /* ====================================================================
       * 6. Proto / Design Systems
       * ================================================================== */
      case 'proto.page.confirm': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少页面 ID' };

        await this.kernel.commitEvent(
          {
            type: 'proto.page.confirmed',
            actor,
            entityType: 'proto',
            entityId: id,
            payload: { note: '已确认定稿' },
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'proto.page.revise': {
        const id = asString(payload.id);
        const instruction = asString(payload.instruction)?.trim();
        if (!id || !instruction) return { ok: false, error: '缺少页面 ID 或修改说明' };
        const snapshot = this.kernel.getSnapshot();
        const page = snapshot.protoPages.find((p) => p.id === id);
        if (!page) return { ok: false, error: `未找到原型页 ${id}` };

        const nextVer = bumpVersionString(page.ver);
        const prevBlocks = structuredClone(page.blocks);
        const newNode: ProtoNode = {
          type: 'notice',
          arg: `已按意见更新（${nextVer}）：${instruction}`,
          opts: {
            t: 'rev-1',
            tag: 'add',
            m: 1,
          },
        };
        const nextBlocks = [...structuredClone(page.blocks), newNode];

        await this.kernel.commitEvent(
          {
            type: 'proto.page.updated',
            actor,
            entityType: 'proto',
            entityId: id,
            payload: {
              ver: nextVer,
              state: 'review',
              prev: prevBlocks,
              blocks: nextBlocks,
              changes: [
                {
                  marker: 1,
                  target: 'rev-1',
                  text: `按修改意见更新：${instruction}`,
                },
              ],
              history: [
                { ver: nextVer, time: shortNow(), note: instruction },
                ...page.history,
              ],
            },
          },
          { dispatch: false },
        );

        return { ok: true, toast: `已更新「${page.name}」到 ${nextVer}` };
      }

      case 'proto.page.regen': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少页面 ID' };
        const snapshot = this.kernel.getSnapshot();
        const page = snapshot.protoPages.find((p) => p.id === id);
        if (!page) return { ok: false, error: `未找到原型页 ${id}` };

        const nextVer = bumpVersionString(page.ver);
        await this.kernel.commitEvent(
          {
            type: 'proto.page.updated',
            actor,
            entityType: 'proto',
            entityId: id,
            payload: {
              ver: nextVer,
              state: 'review',
              history: [
                { ver: nextVer, time: shortNow(), note: '重新生成页面布局' },
                ...page.history,
              ],
            },
          },
          { dispatch: false },
        );
        return { ok: true, toast: `已重新生成「${page.name}」（${nextVer}）` };
      }

      case 'proto.page.fix': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少页面 ID' };
        const fixAll = asBoolean(payload.all) === true;
        const issueId = asString(payload.issueId);

        await this.kernel.commitEvent(
          {
            type: 'proto.page.updated',
            actor,
            entityType: 'proto',
            entityId: id,
            payload: fixAll ? { fixAllIssues: true } : { fixIssueId: issueId },
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'proto.page.generate': {
        const projectId = asString(payload.project) ?? asString(payload.projectId);
        if (!projectId) return { ok: false, error: '请先新建一个项目' };
        const snapshot = this.kernel.getSnapshot();
        const project = snapshot.projects.find((p) => p.id === projectId);
        if (!project) return { ok: false, error: `未找到项目 ${projectId}` };

        const requestedFeature = (
          asString(payload.feature) ?? asString(payload.featureName)
        )?.trim();
        let featureId: string | undefined;

        if (requestedFeature) {
          const existingFeature = project.features.find(
            (f) => f.id === requestedFeature || f.name === requestedFeature,
          );
          if (existingFeature) {
            featureId = existingFeature.id;
          } else {
            featureId = slugId('feat');
            await this.kernel.commitEvent(
              {
                type: 'project.updated',
                actor,
                entityType: 'project',
                entityId: projectId,
                payload: { addFeature: { id: featureId, name: requestedFeature } },
              },
              { dispatch: false },
            );
          }
        } else {
          featureId = project.features[0]?.id;
          if (!featureId) {
            featureId = 'core';
            await this.kernel.commitEvent(
              {
                type: 'project.updated',
                actor,
                entityType: 'project',
                entityId: projectId,
                payload: { addFeature: { id: featureId, name: '核心流程' } },
              },
              { dispatch: false },
            );
          }
        }

        const existingCount = snapshot.protoPages.filter((p) => p.project === projectId).length;
        const pageTitle =
          (asString(payload.title) ?? asString(payload.name))?.trim() ||
          (existingCount === 0
            ? `${project.name} 概览页`
            : `${project.name} 页面 ${existingCount + 1}`);
        const promptText = asString(payload.prompt)?.trim();

        const pageId = slugId('pg');
        const blocks: ProtoNode[] = [
          { type: 'nav', arg: pageTitle },
          { type: 'h', arg: pageTitle },
          {
            type: 'sub',
            arg: promptText || `按「${project.name}」设计规范生成的交互初稿`,
          },
          ...(promptText
            ? [
                {
                  type: 'notice',
                  arg: `设计要点：${promptText}`,
                  opts: { t: 'gen-note' },
                } satisfies ProtoNode,
              ]
            : []),
          { type: 'btn', arg: '主要操作', opts: { style: 'primary' } },
        ];

        const newPage: ProtoPage = {
          id: pageId,
          project: projectId,
          feature: featureId,
          name: pageTitle,
          ver: 'v1',
          state: 'new',
          by: '主 Bot',
          blocks,
          history: [
            {
              ver: 'v1',
              time: shortNow(),
              note: promptText ? `按描述生成：${promptText}` : '主 Bot 生成原型页',
            },
          ],
        };

        await this.kernel.commitEvent(
          {
            type: 'proto.page.created',
            actor,
            entityType: 'proto',
            entityId: pageId,
            payload: { page: newPage },
          },
          { dispatch: false },
        );

        return { ok: true, data: { id: pageId, page: newPage } };
      }

      case 'proto.handoff.coding': {
        const projectId = asString(payload.project);
        const pageIds = asStringArray(payload.pageIds) ?? [];
        const snapshot = this.kernel.getSnapshot();
        const project = projectId
          ? (snapshot.projects.find((p) => p.id === projectId) ?? null)
          : null;
        const pages = snapshot.protoPages.filter((p) => pageIds.includes(p.id));
        const pageNames = pages.map((p) => p.name).join('、') || '已确认原型页';

        const modelPick = selectModelForTask({ snapshot, ruleId: 'front' });
        if (!modelPick.modelId) {
          const msg = '尚未登录任何原生 CLI，请先前往「设置 → 账号与原生 CLI」登录';
          return { ok: false, error: msg, toast: msg };
        }
        const devicePick = selectWorkerDevice(snapshot, {
          prompt: `实现前端原型页面：${pageNames}`,
          project,
          cliProvider: modelPick.cliProvider,
        });

        const threadId = `T-${snapshot.counters.nextThread}`;
        const sessionId = `S-${snapshot.counters.nextSession}`;
        const channel =
          (projectId
            ? snapshot.channels.find((c) => c.project === projectId && !c.archived)?.id
            : undefined) ?? 'main';
        const now = shortNow();

        await this.kernel.commitEvent(
          {
            type: 'thread.created',
            actor,
            entityType: 'thread',
            entityId: threadId,
            payload: {
              thread: {
                id: threadId,
                title: `实现原型：${pageNames}`,
                channel,
                ...(projectId ? { project: projectId } : {}),
                status: 'run',
                model: modelPick.modelId,
                device: devicePick.deviceId,
                progress: 0.05,
                tokens: '0',
                cache: '0%',
                started: now,
                ...(project?.repo ? { branch: `agent/${threadId.toLowerCase()}-proto` } : {}),
                sessions: [sessionId],
              },
              brief: {
                taskId: threadId,
                quote: `按已确认原型实现：${pageNames}`,
                reason: modelPick.rationale,
                summary: [
                  `关联原型页：${pageNames}`,
                  `模型：${modelPick.modelName}`,
                  `节点：${devicePick.reason}`,
                ],
              },
              timeline: [
                {
                  id: slugId('tl'),
                  time: now,
                  icon: 'fork',
                  title: `已从原型工作台交接 ${pages.length || pageIds.length} 个页面给开发实现`,
                  session: sessionId,
                },
              ],
            },
          },
          { dispatch: false },
        );

        const protoModelDef = snapshot.models.find((m) => m.id === modelPick.modelId);
        const protoEffort = resolveModelEffort(
          parseReasoningEffort(payload.effort) ??
            modelPick.effort ??
            snapshot.settings.mainEffort ??
            'medium',
          protoModelDef?.supportedEfforts,
        );

        await this.kernel.commitEvent(
          {
            type: 'session.created',
            actor,
            entityType: 'session',
            entityId: sessionId,
            payload: {
              session: {
                id: sessionId,
                thread: threadId,
                title: `${sessionId} 实现原型：${pageNames}`,
                model: modelPick.modelId,
                device: devicePick.deviceId,
                status: 'run',
                time: now,
                state: '等待编码执行',
                cliProvider: modelPick.cliProvider,
                sandbox: 'workspace-write',
                ...(protoEffort ? { effort: protoEffort } : {}),
              },
              transcript: [
                {
                  id: slugId('tr-user'),
                  k: 'user',
                  via: true,
                  text: `请按照已确认的设计规范与原型实现以下页面：${pageNames}`,
                },
                { id: slugId('tr-brief'), k: 'brief', task: threadId },
              ],
            },
          },
          { dispatch: false },
        );

        for (const p of pages) {
          await this.kernel.commitEvent(
            {
              type: 'proto.page.updated',
              actor,
              entityType: 'proto',
              entityId: p.id,
              payload: { task: threadId },
            },
            { dispatch: false },
          );
        }

        if (this.autoDispatchJobs) {
          const codingPrompt = `请按照已确认的设计规范与原型实现以下页面：${pageNames}`;
          if (asBoolean(payload.awaitTurn) === true) {
            await this.runSessionTurn(sessionId, codingPrompt, actor, projectId, true, protoEffort);
          } else {
            this.scheduleBackgroundTurn(sessionId, codingPrompt, actor, projectId, true, protoEffort);
          }
        }

        return { ok: true, data: { threadId, sessionId } };
      }

      case 'design-system.create': {
        const name = asString(payload.name)?.trim() || '未命名规范';
        const id = asString(payload.id) ?? slugId('ds');
        const from = asString(payload.from);
        const baseId = asString(payload.baseId);
        const bindProject = asString(payload.bindProject);

        await this.kernel.commitEvent(
          {
            type: 'design-system.created',
            actor,
            entityType: 'design-system',
            entityId: id,
            payload: {
              id,
              name,
              ...(from === 'copy' && baseId ? { duplicateFromId: baseId } : {}),
              platform: asString(payload.platform) ?? 'Web',
              ...(payload.tokens ? { tokens: payload.tokens } : {}),
              ...(Array.isArray(payload.comps) ? { comps: payload.comps } : {}),
            },
          },
          { dispatch: false },
        );

        if (bindProject) {
          await this.kernel.commitEvent(
            {
              type: 'project.updated',
              actor,
              entityType: 'project',
              entityId: bindProject,
              payload: { ds: id },
            },
            { dispatch: false },
          );
        }

        return { ok: true, data: { id } };
      }

      case 'design-system.update': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少设计规范 ID' };

        await this.kernel.commitEvent(
          {
            type: 'design-system.updated',
            actor,
            entityType: 'design-system',
            entityId: id,
            payload,
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'design-system.duplicate': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少设计规范 ID' };
        const newId = slugId('ds');

        await this.kernel.commitEvent(
          {
            type: 'design-system.created',
            actor,
            entityType: 'design-system',
            entityId: newId,
            payload: { duplicateFromId: id },
          },
          { dispatch: false },
        );
        return { ok: true, data: { id: newId } };
      }

      case 'design-system.delete': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少设计规范 ID' };

        await this.kernel.commitEvent(
          {
            type: 'design-system.updated',
            actor,
            entityType: 'design-system',
            entityId: id,
            payload: { deleted: true },
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      /* ====================================================================
       * 7. Settings / Bench / Route / Devices / Integrations / Release
       * ================================================================== */
      case 'settings.update': {
        const patch =
          payload.patch && typeof payload.patch === 'object'
            ? asRecord(payload.patch)
            : payload;

        await this.kernel.commitEvent(
          {
            type: 'setting.updated',
            actor,
            entityType: 'setting',
            entityId: 'settings',
            payload: { patch },
          },
          { dispatch: false },
        );

        const nextSettings = this.kernel.getSnapshot().settings;
        this.integrationsGateway.updateSettings(nextSettings);

        return { ok: true };
      }

      case 'agent.update': {
        const provider = parseCodingAgentProvider(payload.provider);
        if (!provider) {
          return {
            ok: false,
            error: '不支持的 Coding Agent（仅支持 claude / antigravity / codex）',
          };
        }

        const updateRes = await this.updateAgentCliFn(provider);
        if (this.syncLiveCatalogFn) {
          try {
            await this.syncLiveCatalogFn(true);
          } catch {
            // Keep update result even if live OpenRouter refresh is offline
          }
        }

        const versionSummary =
          updateRes.previousVersion &&
          updateRes.newVersion &&
          updateRes.previousVersion !== updateRes.newVersion
            ? `${updateRes.previousVersion} → ${updateRes.newVersion}`
            : updateRes.newVersion
              ? `v${updateRes.newVersion}`
              : '';
        const toast = updateRes.ok
          ? `${provider} 更新完成${versionSummary ? `（${versionSummary}）` : ''}`
          : updateRes.error ?? `${provider} 更新失败`;

        return {
          ok: updateRes.ok,
          toast,
          message: toast,
          data: updateRes,
          ...(updateRes.ok ? {} : { error: updateRes.error ?? toast }),
        };
      }

      case 'agent.visibility': {
        const provider = asString(payload.provider);
        const hidden = asBoolean(payload.hidden);
        if (!provider || hidden === undefined) {
          return { ok: false, error: '缺少 provider 或 hidden 参数' };
        }
        const snapshot = this.kernel.getSnapshot();
        const current = new Set(snapshot.settings.hiddenAgents ?? []);
        if (hidden) current.add(provider);
        else current.delete(provider);
        const hiddenAgents = Array.from(current);

        await this.kernel.commitEvent(
          {
            type: 'setting.updated',
            actor,
            entityType: 'setting',
            entityId: 'settings',
            payload: { patch: { hiddenAgents } },
          },
          { dispatch: false },
        );
        return { ok: true, data: { hiddenAgents } };
      }

      case 'model.visibility': {
        const modelId = asString(payload.modelId);
        const hidden = asBoolean(payload.hidden);
        if (!modelId || hidden === undefined) {
          return { ok: false, error: '缺少 modelId 或 hidden 参数' };
        }
        const snapshot = this.kernel.getSnapshot();
        const current = new Set(snapshot.settings.hiddenModels ?? []);
        if (hidden) current.add(modelId);
        else current.delete(modelId);
        const hiddenModels = Array.from(current);

        await this.kernel.commitEvent(
          {
            type: 'setting.updated',
            actor,
            entityType: 'setting',
            entityId: 'settings',
            payload: { patch: { hiddenModels } },
          },
          { dispatch: false },
        );
        return { ok: true, data: { hiddenModels } };
      }

      case 'benchmark.score.set': {
        const modelId = asString(payload.modelId);
        const benchmarkId = asString(payload.benchmarkId) ?? asString(payload.domain);
        const domain = asString(payload.domain) ?? benchmarkId;
        if (!modelId || !benchmarkId) {
          return { ok: false, error: '缺少 modelId 或 domain/benchmarkId 参数' };
        }

        let score: number | null;
        if (payload.score === null) {
          score = null;
        } else {
          const num = asNumber(payload.score);
          if (num === undefined || num < 0 || num > 100) {
            return { ok: false, error: '分数必须是 0 到 100 之间的数字，或为 null 以清除' };
          }
          score = Math.round(num * 100) / 100;
        }

        const fetchedAt = new Date().toISOString();
        await this.kernel.commitEvent(
          {
            type: 'benchmark.score.set',
            actor,
            entityType: 'benchmark',
            entityId: benchmarkId,
            payload: {
              modelId,
              benchmarkId,
              domain,
              score,
              fetchedAt,
              source: '手动录入',
            },
          },
          { dispatch: false },
        );

        return {
          ok: true,
          toast: score === null ? '已清除该项评分' : `已保存手动评分 ${score}`,
          data: { modelId, benchmarkId, domain, score, fetchedAt },
        };
      }

      case 'catalog.sync': {
        if (!this.syncLiveCatalogFn) {
          return { ok: false, error: 'Live catalog sync is not configured' };
        }
        const summary = await this.syncLiveCatalogFn(true);
        const toast =
          summary.modelsCount > 0
            ? `已同步 ${summary.authenticatedProviders.join(' / ')} 账号，加载 ${summary.modelsCount} 个真实模型`
            : '已重新检测 Coding Agent，当前尚无已登录的 Coding Agent 账号';
        return { ok: true, toast, message: toast, data: summary };
      }

      case 'benchmark.refresh': {
        const snapshot = this.kernel.getSnapshot();
        const visibleModels = filterVisibleWorkspaceModels(snapshot);
        if (visibleModels.length === 0) {
          const msg =
            '尚未登录任何 Coding Agent（或全部模型已隐藏），无法拉取对应模型评测。请先在「设置 → Coding Agent」完成登录。';
          return { ok: false, error: msg, toast: msg };
        }

        const useMainBot = asBoolean(payload.useMainBot) === true;

        // Step 1: Fast direct public multi-source fetch (SWE-bench + LiveBench + OpenRouter)
        // NEVER block HTTP on slow LLM research!
        const fetched = await fetchLiveBenchmarks(visibleModels, {
          fetchImpl: this.fetchImpl,
          existingBenchmarks: snapshot.benchmarks,
          sources: snapshot.settings.benchmarks.sources,
        });

        if (fetched.sourcesSucceeded.length > 0) {
          if (Object.keys(fetched.modelPrices).length > 0) {
            this.gatewayRegistry.updatePrices(fetched.modelPrices);
          }
          await this.kernel.commitEvent(
            {
              type: 'benchmark.updated',
              actor,
              entityType: 'benchmark',
              entityId: 'benchmarks',
              payload: {
                replace: true,
                benchmarks: fetched.benchmarks,
                ...(Object.keys(fetched.modelPrices).length > 0
                  ? { modelPrices: fetched.modelPrices }
                  : {}),
                updatedAt: fetched.fetchedAt,
              },
            },
            { dispatch: false },
          );
        }

        if (!useMainBot) {
          if (fetched.sourcesSucceeded.length === 0) {
            const detail = fetched.errors.join('；') || '无法访问外部评测数据源';
            const msg = `拉取真实评测失败：${detail}`;
            return {
              ok: false,
              error: msg,
              toast: msg,
              data: { errors: fetched.errors },
            };
          }

          const benchCount = Object.keys(fetched.benchmarks).length;
          const matchedScores = Object.values(fetched.benchmarks).reduce(
            (sum, b) => sum + Object.keys(b.scores).length,
            0,
          );
          const baseMsg = `评测已更新：${benchCount} 项，共 ${matchedScores} 条分数`;
          const summary =
            fetched.errors.length > 0
              ? `${baseMsg}（部分来源失败：${fetched.errors.join('；')}）`
              : baseMsg;

          return {
            ok: true,
            toast: summary,
            message: summary,
            data: {
              summary,
              benchmarks: fetched.benchmarks,
              sourcesSucceeded: fetched.sourcesSucceeded,
              errors: fetched.errors,
              updatedAt: fetched.fetchedAt,
            },
          };
        }

        // Step 2: Visible async Main Bot benchmark research (max 6 missing models, workspace-write, 240s idle timeout)
        const latestSnap = this.kernel.getSnapshot();
        const chosenModel = resolveAuthenticatedVisibleModel(latestSnap);
        if (!chosenModel) {
          const msg =
            '尚未登录任何 Coding Agent，无法启动主 Bot 联网查证。请先前往「设置 → Coding Agent」完成登录。';
          return { ok: false, error: msg, toast: msg };
        }

        const targetModel = chosenModel.id;
        const targetProvider = resolveProviderForModel(targetModel, latestSnap.models);
        const targetDevice = resolveDefaultDeviceId(latestSnap);
        const researchEffort = resolveModelEffort('medium', chosenModel.supportedEfforts);
        const { prompt: researchPrompt } = buildMainBotBenchmarkPrompt(
          visibleModels,
          latestSnap.benchmarks,
          6,
        );
        const sid = `S-${latestSnap.counters.nextSession}`;
        const startedAt = new Date().toISOString();

        await this.kernel.commitEvent(
          {
            type: 'session.created',
            actor,
            entityType: 'session',
            entityId: sid,
            payload: {
              session: {
                id: sid,
                title: '主 Bot 联网补全模型评测',
                model: targetModel,
                device: targetDevice,
                status: 'run',
                time: shortNow(),
                state: '主 Bot 联网查证中',
                cliProvider: targetProvider,
                sandbox: 'workspace-write',
                ...(researchEffort ? { effort: researchEffort } : {}),
              },
              transcript: [
                {
                  id: slugId('tr-user'),
                  k: 'user',
                  text: researchPrompt,
                },
              ],
            },
          },
          { dispatch: false },
        );

        const turnState = this.registerActiveTurn({
          sessionId: sid,
          model: targetModel,
          effort: researchEffort,
          startedAt,
          initialPhase: 'queued',
          initialDetail: '主 Bot 已接收评测查证任务，正在准备启动…',
        });

        this.emitTurnStatus(
          {
            sessionId: sid,
            phase: 'queued',
            detail: '主 Bot 已接收评测查证任务，正在准备启动…',
            model: targetModel,
            effort: researchEffort,
            startedAt,
          },
          turnState,
        );

        const allowedIds = new Set(visibleModels.map((m) => m.id));
        const runResearch = async (): Promise<{
          ok: boolean;
          addedCount: number;
          error?: string;
        }> => {
          const providerLabel = PROVIDER_DISPLAY_LABEL[targetProvider] ?? targetProvider;
          this.emitTurnStatus(
            {
              sessionId: sid,
              phase: 'connecting',
              detail: `正在启动 ${providerLabel} 进程…`,
              model: targetModel,
              effort: researchEffort,
              startedAt,
            },
            turnState,
          );
          this.emitTurnStatus(
            {
              sessionId: sid,
              phase: 'waiting_model',
              detail: '已送达模型，等待首字响应…',
              model: targetModel,
              effort: researchEffort,
              startedAt,
            },
            turnState,
          );

          const researchJob: WorkerJob = {
            id: slugId(`job-${sid}`),
            kind: 'cli.turn',
            sessionId: sid,
            sandbox: 'workspace-write',
            timeoutMs: 240_000,
            payload: {
              model: targetModel,
              provider: targetProvider,
              ...(researchEffort ? { effort: researchEffort } : {}),
              prompt: researchPrompt,
            },
          };

          try {
            const res = await this.workerHub.dispatchJob(targetDevice || 'auto', researchJob, {
              signal: turnState.controller.signal,
              onChunk: (chunk) => {
                this.mapChunkToTurnStatus(chunk, turnState);
              },
            });

            const abortReason = turnState.abortReason;
            if (abortReason === 'delete' || abortReason === 'superseded') {
              return { ok: false, addedCount: 0, error: '已取消' };
            }

            const wasAborted = turnState.controller.signal.aborted;
            const dataRec = asRecord(res.data);
            const rawChunks = extractChunksFromWorkerData(res.data);
            const chunks = rawChunks.filter((ch) => {
              if (ch.kind === 'status') return false;
              if (ch.kind !== 'thinking') return true;
              return (
                ch.text.trim().length > 0 || (ch as { redacted?: boolean }).redacted === true
              );
            });
            if (!res.ok && !wasAborted && res.error && chunks.length === 0) {
              chunks.push({ kind: 'error', message: res.error });
            }

            const now = shortNow();
            if (chunks.length > 0) {
              const projected = projectWorkerStream(chunks, {
                threadId: sid,
                sessionId: sid,
                time: now,
              });
              for (const item of projected.transcriptItems) {
                if (item.k === 'think' && item.text.trim().length === 0 && item.redacted !== true) {
                  continue;
                }
                await this.kernel.commitEvent(
                  {
                    type: 'transcript.entry.appended',
                    actor: { kind: 'bot', id: targetModel, name: targetModel },
                    entityType: 'transcript',
                    entityId: sid,
                    payload: { sessionId: sid, item },
                  },
                  { dispatch: false },
                );
              }
            }

            if (wasAborted) {
              if (abortReason === 'shutdown') {
                await this.kernel.commitEvent(
                  {
                    type: 'session.updated',
                    actor: SYSTEM_ACTOR,
                    entityType: 'session',
                    entityId: sid,
                    payload: { status: 'fail', state: '服务重启中断', time: now },
                  },
                  { dispatch: false },
                );
              } else if (abortReason !== 'pause' && abortReason !== 'stop') {
                await this.kernel.commitEvent(
                  {
                    type: 'session.updated',
                    actor,
                    entityType: 'session',
                    entityId: sid,
                    payload: { status: 'done', state: '已停止', time: now },
                  },
                  { dispatch: false },
                );
              }
              if (this.activeTurns.get(sid)?.turnId === turnState.turnId) {
                this.activeTurns.delete(sid);
                this.emitTurnStatus({
                  sessionId: sid,
                  phase: 'aborted',
                  detail: '已停止执行',
                  model: targetModel,
                  effort: researchEffort,
                  startedAt,
                });
              }
              return { ok: false, addedCount: 0, error: '已停止执行' };
            }

            if (!res.ok) {
              const errMsg = res.error ?? '主 Bot 联网查证失败';
              await this.kernel.commitEvent(
                {
                  type: 'session.updated',
                  actor,
                  entityType: 'session',
                  entityId: sid,
                  payload: { status: 'fail', state: errMsg, time: now, unread: true },
                },
                { dispatch: false },
              );
              if (this.activeTurns.get(sid)?.turnId === turnState.turnId) {
                this.activeTurns.delete(sid);
                this.emitTurnStatus({
                  sessionId: sid,
                  phase: 'failed',
                  detail: errMsg,
                  error: errMsg,
                  model: targetModel,
                  effort: researchEffort,
                  startedAt,
                });
              }
              return { ok: false, addedCount: 0, error: errMsg };
            }

            const textFromChunks = chunks
              .filter((c): c is Extract<CliStreamChunk, { kind: 'text' }> => c.kind === 'text')
              .map((c) => c.text)
              .join('');
            const resultText =
              typeof dataRec.text === 'string' && dataRec.text.trim()
                ? dataRec.text
                : textFromChunks;

            const verified = parseMainBotResearchResponse(resultText, allowedIds);
            const curBenchmarks = this.kernel.getSnapshot().benchmarks;
            const mergedAt = new Date().toISOString();
            const merged = mergeMainBotScoresIntoBenchmarks(curBenchmarks, verified, mergedAt);

            if (merged.addedCount > 0) {
              await this.kernel.commitEvent(
                {
                  type: 'benchmark.updated',
                  actor,
                  entityType: 'benchmark',
                  entityId: 'benchmarks',
                  payload: {
                    replace: true,
                    benchmarks: merged.benchmarks,
                    updatedAt: mergedAt,
                  },
                },
                { dispatch: false },
              );
            }

            const finalStateText =
              merged.addedCount > 0
                ? `查证完成（补全 ${merged.addedCount} 条实测分数）`
                : '查证完成（无新增可核验官方分数）';

            await this.kernel.commitEvent(
              {
                type: 'session.updated',
                actor,
                entityType: 'session',
                entityId: sid,
                payload: { status: 'done', state: finalStateText, time: now, unread: true },
              },
              { dispatch: false },
            );

            if (this.activeTurns.get(sid)?.turnId === turnState.turnId) {
              this.activeTurns.delete(sid);
              this.emitTurnStatus({
                sessionId: sid,
                phase: 'completed',
                detail: finalStateText,
                model: targetModel,
                effort: researchEffort,
                startedAt,
              });
            }

            return { ok: true, addedCount: merged.addedCount };
          } finally {
            if (this.activeTurns.get(sid)?.turnId === turnState.turnId) {
              this.activeTurns.delete(sid);
            }
          }
        };

        if (asBoolean(payload.awaitTurn) === true) {
          const researchOut = await this.trackInFlight(runResearch());
          const latestBenches = this.kernel.getSnapshot().benchmarks;
          const summary = researchOut.ok
            ? `主 Bot 联网查证完成（补全 ${researchOut.addedCount} 条实测分数）`
            : `主 Bot 联网查证失败：${researchOut.error ?? '未知错误'}`;
          return {
            ok: researchOut.ok || fetched.sourcesSucceeded.length > 0,
            toast: summary,
            message: summary,
            data: {
              summary,
              sessionId: sid,
              startedMainBot: true,
              addedCount: researchOut.addedCount,
              benchmarks: latestBenches,
              sourcesSucceeded: fetched.sourcesSucceeded,
              errors: fetched.errors,
            },
          };
        }

        void this.trackInFlight(runResearch()).catch(() => {
          // Errors surfaced via session/turn.status events
        });

        const startToast = `已启动主 Bot 联网补全会话 ${sid}`;
        return {
          ok: true,
          toast: startToast,
          message: startToast,
          data: {
            summary: startToast,
            sessionId: sid,
            startedMainBot: true,
            sourcesSucceeded: fetched.sourcesSucceeded,
            errors: fetched.errors,
            updatedAt: fetched.fetchedAt,
          },
        };
      }

      case 'route.update': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少路由规则 ID' };

        await this.kernel.commitEvent(
          {
            type: 'route.updated',
            actor,
            entityType: 'route',
            entityId: id,
            payload,
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'route.rewriteWeights': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少路由规则 ID' };
        const snapshot = this.kernel.getSnapshot();
        const rewritten = rewriteRoutingRuleFromGuide({
          snapshot,
          ruleId: id,
          instruction: asString(payload.instruction),
        });

        await this.kernel.commitEvent(
          {
            type: 'route.updated',
            actor,
            entityType: 'route',
            entityId: id,
            payload: {
              strategy: rewritten.rule.strategy,
              tolerancePct: rewritten.rule.tolerancePct,
              weights: rewritten.rule.weights,
              typicalTokensK: rewritten.rule.typicalTokensK,
            },
          },
          { dispatch: false },
        );

        return {
          ok: true,
          toast: rewritten.summary,
          message: rewritten.summary,
          data: rewritten,
        };
      }

      case 'guide.update': {
        const reset = asBoolean(payload.reset) === true;
        const content = reset
          ? DEFAULT_ORCHESTRATION_GUIDE
          : (asOptionalString(payload.content) ?? DEFAULT_ORCHESTRATION_GUIDE);

        await this.kernel.commitEvent(
          {
            type: 'guide.updated',
            actor,
            entityType: 'guide',
            entityId: 'orchestration-guide',
            payload: {
              content,
              reset,
              updatedAt: shortNow(),
            },
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'device.wake': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少设备 ID' };
        if (!this.workerHub.isWorkerConnected(id)) {
          const msg = `设备 ${id} 当前未连接到 Hub，无法远程唤醒（请在该设备上启动 Worker）`;
          return { ok: false, error: msg, toast: msg };
        }
        return { ok: true, toast: `设备 ${id} 已在线连接` };
      }

      case 'device.connect': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少设备 ID' };
        if (!this.workerHub.isWorkerConnected(id)) {
          const msg = `设备 ${id} 未在线，请在目标机器运行 Worker 接入 Hub`;
          return { ok: false, error: msg, toast: msg };
        }
        return { ok: true, toast: `设备 ${id} 已在线连接` };
      }

      case 'device.rescan': {
        const snapshot = this.kernel.getSnapshot();
        const requestedId = asString(payload.id);
        const id =
          requestedId && requestedId !== 'local'
            ? requestedId
            : resolveDefaultDeviceId(snapshot);
        if (!id) return { ok: false, error: '缺少设备 ID' };

        const detectedMap = await detectAllClis();
        const detected = Object.values(detectedMap);
        const installedClis = detected.filter((c) => c.installed);
        const cliProviders = Array.from(
          new Set(
            installedClis
              .map((c) => c.providerKind)
              .filter((k): k is CliProviderKind => Boolean(k)),
          ),
        );
        const existingDevice = snapshot.devices.find((d) => d.id === id);
        const knownCliNames = new Set(detected.map((c) => c.name.toLowerCase()));
        const preservedTools = (existingDevice?.tools ?? []).filter(
          (t) => !knownCliNames.has(t.toLowerCase()),
        );
        const tools = Array.from(
          new Set([...preservedTools, ...installedClis.map((c) => c.name)]),
        );

        await this.kernel.commitEvent(
          {
            type: 'device.status.updated',
            actor,
            entityType: 'device',
            entityId: id,
            payload: {
              cliProviders,
              tools,
            },
          },
          { dispatch: false },
        );

        const catalogSummary = this.syncLiveCatalogFn
          ? await this.syncLiveCatalogFn(true)
          : undefined;

        const summary =
          installedClis.length > 0
            ? `已重新扫描，检测到 ${installedClis.map((c) => c.name).join('、')}${
                catalogSummary
                  ? `（已登录 ${catalogSummary.authenticatedProviders.length} 个 AI CLI，加载 ${catalogSummary.modelsCount} 个模型）`
                  : ''
              }`
            : '已重新扫描，当前宿主机未检测到已安装的原生 CLI';

        return {
          ok: true,
          toast: summary,
          data: {
            detectedClis: detected,
            ...(catalogSummary ? { catalog: catalogSummary } : {}),
          },
        };
      }

      case 'device.restart': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少设备 ID' };
        if (!this.workerHub.isWorkerConnected(id)) {
          const msg = `设备 ${id} 当前离线，无法执行重启`;
          return { ok: false, error: msg, toast: msg };
        }
        return { ok: true, toast: `设备 ${id} 在线运行正常` };
      }

      case 'device.remove': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少设备 ID' };

        await this.kernel.commitEvent(
          {
            type: 'device.removed',
            actor,
            entityType: 'device',
            entityId: id,
            payload: {},
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'device.exec': {
        const deviceId = asString(payload.deviceId) ?? asString(payload.id) ?? 'auto';
        const command = asString(payload.command)?.trim();
        if (!command) return { ok: false, error: '命令不能为空' };

        const job: WorkerJob = {
          id: slugId('job-exec'),
          kind: 'exec.run',
          sandbox: 'workspace-write',
          payload: {
            command,
            ...(asString(payload.cwd) ? { cwd: asString(payload.cwd) } : {}),
          },
          timeoutMs: 30_000,
        };

        const result = await this.workerHub.dispatchJob(deviceId, job);
        const dataRec = asRecord(result.data);
        return {
          ok: result.ok,
          data: {
            stdout: typeof dataRec.stdout === 'string' ? dataRec.stdout : '',
            stderr: typeof dataRec.stderr === 'string' ? dataRec.stderr : '',
            exitCode: typeof dataRec.exitCode === 'number' ? dataRec.exitCode : result.ok ? 0 : 1,
            output:
              typeof dataRec.output === 'string'
                ? dataRec.output
                : typeof dataRec.stdout === 'string'
                  ? dataRec.stdout
                  : (result.error ?? ''),
            deviceId: result.deviceId,
          },
          ...(result.error ? { error: result.error } : {}),
        };
      }

      case 'integration.toggle': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少集成 ID' };
        const snapshot = this.kernel.getSnapshot();
        const existing = snapshot.integrations.find((it) => it.id === id);
        const nextOn = asBoolean(payload.on) ?? !(existing?.on ?? false);

        await this.kernel.commitEvent(
          {
            type: 'integration.toggled',
            actor,
            entityType: 'integration',
            entityId: id,
            payload: { on: nextOn },
          },
          { dispatch: false },
        );
        this.integrationsGateway.setEnabled(id, nextOn);
        return { ok: true };
      }

      case 'integration.add': {
        const name = asString(payload.name)?.trim();
        if (!name) return { ok: false, error: '集成名称不能为空' };
        const id = asString(payload.id) ?? slugId('int');
        const desc = asString(payload.desc);
        const integration = {
          id,
          name,
          ...(desc ? { desc } : {}),
          cat: (asString(payload.cat) as 'cli' | 'mcp' | 'hook' | 'ci' | undefined) ?? 'mcp',
          icon: asString(payload.icon) ?? 'plug',
          where: asStringArray(payload.where) ?? [],
          on: asBoolean(payload.on) ?? true,
        };

        await this.kernel.commitEvent(
          {
            type: 'integration.added',
            actor,
            entityType: 'integration',
            entityId: id,
            payload: { integration },
          },
          { dispatch: false },
        );
        this.integrationsGateway.upsertIntegration(integration);
        return { ok: true, data: { id } };
      }

      case 'integration.remove': {
        const id = asString(payload.id);
        if (!id) return { ok: false, error: '缺少集成 ID' };

        await this.kernel.commitEvent(
          {
            type: 'integration.toggled',
            actor,
            entityType: 'integration',
            entityId: id,
            payload: { deleted: true },
          },
          { dispatch: false },
        );
        return { ok: true };
      }

      case 'release.check': {
        const snapshot = this.kernel.getSnapshot();
        const repo =
          asString(payload.repo) ??
          snapshot.release.repo ??
          process.env.DYNAMIC_RELEASE_REPO ??
          DEFAULT_RELEASE_REPO;
        const currentBuildTag = resolveRunningBuildTag(this.env, asString(payload.buildTag));

        await this.kernel.commitEvent(
          {
            type: 'release.updated',
            actor,
            entityType: 'release',
            entityId: 'release',
            payload: {
              repo,
              phase: 'checking',
              error: null,
            },
          },
          { dispatch: false },
        );

        const check = await this.integrationsGateway.releaseManager.checkForUpdates(
          snapshot.settings,
          {
            repo,
            token: asString(payload.token),
            currentBuildTag,
          },
        );

        await this.kernel.commitEvent(
          {
            type: 'release.updated',
            actor,
            entityType: 'release',
            entityId: 'release',
            payload: {
              repo: check.repo,
              lastCheckedAt: check.lastCheckedAt,
              availableVersion: check.updateAvailable ? check.availableVersion : null,
              availableTag: check.updateAvailable ? (check.availableTag ?? null) : null,
              availableUrl: check.updateAvailable ? (check.availableUrl ?? null) : null,
              availableAssetName: check.updateAvailable
                ? (check.availableAssetName ?? null)
                : null,
              availableAssetSize: check.updateAvailable
                ? (check.availableAssetSize ?? null)
                : null,
              availableDownloadUrl: check.updateAvailable
                ? (check.availableDownloadUrl ?? null)
                : null,
              availableSha256: check.updateAvailable ? (check.availableSha256 ?? null) : null,
              availableHotAssetName: check.updateAvailable
                ? (check.availableHotAssetName ?? null)
                : null,
              availableHotAssetSize: check.updateAvailable
                ? (check.availableHotAssetSize ?? null)
                : null,
              availableHotDownloadUrl: check.updateAvailable
                ? (check.availableHotDownloadUrl ?? null)
                : null,
              availableHotSha256: check.updateAvailable
                ? (check.availableHotSha256 ?? null)
                : null,
              ...(check.releases.length > 0 ? { releases: check.releases } : {}),
              phase: check.online ? null : 'error',
              error: check.error ?? null,
            },
          },
          { dispatch: false },
        );

        if (!check.online) {
          const msg = check.error ?? '检查更新失败，请检查网络连接';
          return { ok: false, error: msg, toast: msg, data: check };
        }

        const toast =
          check.updateAvailable && check.availableVersion
            ? `发现新版本 ${check.availableTag ?? `v${check.availableVersion}`}`
            : `当前已是最新版本 v${snapshot.release.currentVersion}`;
        return {
          ok: true,
          toast,
          message: toast,
          data: check,
        };
      }

      case 'release.update': {
        let snapshot = this.kernel.getSnapshot();
        const force = asBoolean(payload.force) === true;
        const mode: 'auto' | 'hot' | 'full' =
          asString(payload.mode) === 'full'
            ? 'full'
            : asString(payload.mode) === 'hot'
              ? 'hot'
              : 'auto';

        const runningSessions = snapshot.sessions.filter(
          (s) => !s.archived && s.status === 'run',
        ).length;
        const gate = this.integrationsGateway.releaseManager.canUpdateNow(
          runningSessions,
          {
            ...snapshot.settings,
            release: { ...snapshot.settings.release, auto: true },
          },
          { force },
        );

        if (!gate.allowed) {
          const msg = '当前有会话正在运行，将在空闲后自动更新（或点「强制现在更新」）';
          return {
            ok: false,
            error: msg,
            toast: msg,
            data: { waiting: true, runningSessions },
          };
        }

        // Ensure we have live download URL & asset metadata; check GitHub Releases if missing
        if (
          !snapshot.release.availableDownloadUrl &&
          !snapshot.release.availableHotDownloadUrl
        ) {
          const repo =
            asString(payload.repo) ??
            snapshot.release.repo ??
            this.env.DYNAMIC_RELEASE_REPO ??
            DEFAULT_RELEASE_REPO;
          const check = await this.integrationsGateway.releaseManager.checkForUpdates(
            snapshot.settings,
            {
              repo,
              token: asString(payload.token),
              currentBuildTag: resolveRunningBuildTag(this.env, asString(payload.buildTag)),
            },
          );
          await this.kernel.commitEvent(
            {
              type: 'release.updated',
              actor,
              entityType: 'release',
              entityId: 'release',
              payload: {
                repo: check.repo,
                lastCheckedAt: check.lastCheckedAt,
                availableVersion: check.updateAvailable ? check.availableVersion : null,
                availableTag: check.updateAvailable ? (check.availableTag ?? null) : null,
                availableUrl: check.updateAvailable ? (check.availableUrl ?? null) : null,
                availableAssetName: check.updateAvailable
                  ? (check.availableAssetName ?? null)
                  : null,
                availableAssetSize: check.updateAvailable
                  ? (check.availableAssetSize ?? null)
                  : null,
                availableDownloadUrl: check.updateAvailable
                  ? (check.availableDownloadUrl ?? null)
                  : null,
                availableSha256: check.updateAvailable ? (check.availableSha256 ?? null) : null,
                availableHotAssetName: check.updateAvailable
                  ? (check.availableHotAssetName ?? null)
                  : null,
                availableHotAssetSize: check.updateAvailable
                  ? (check.availableHotAssetSize ?? null)
                  : null,
                availableHotDownloadUrl: check.updateAvailable
                  ? (check.availableHotDownloadUrl ?? null)
                  : null,
                availableHotSha256: check.updateAvailable
                  ? (check.availableHotSha256 ?? null)
                  : null,
                ...(check.releases.length > 0 ? { releases: check.releases } : {}),
                phase: check.online ? null : 'error',
                error: check.error ?? null,
              },
            },
            { dispatch: false },
          );
          if (!check.online) {
            const msg = check.error ?? '检查更新失败，无法下载安装包';
            return { ok: false, error: msg, toast: msg };
          }
          snapshot = this.kernel.getSnapshot();
        }

        const tag =
          snapshot.release.availableTag ??
          asString(payload.targetVersion) ??
          snapshot.release.availableVersion ??
          undefined;
        const downloadMirror =
          asString(payload.downloadMirror) ?? snapshot.settings.release.downloadMirror;
        const token = asString(payload.token);
        const updatesDir = path.join(this.kernel.config.homeDir, 'updates');
        const shellVersion = (
          this.env.DYNAMIC_SHELL_VERSION ??
          process.env.DYNAMIC_SHELL_VERSION ??
          ''
        ).trim();

        const canApplyHotUpdate =
          mode !== 'full' &&
          Boolean(snapshot.release.availableHotDownloadUrl) &&
          Boolean(shellVersion) &&
          compareSemverCore(shellVersion, '0.1.9') >= 0;

        const createThrottledProgress = (kind: 'hot' | 'full') => {
          let lastProgressValue = -1;
          let lastProgressAt = 0;
          return (
            progress: number,
            receivedBytes: number,
            totalBytes: number | null,
            meta?: { speedBytesPerSec: number; sourceLabel: string },
          ) => {
            const nowMs = Date.now();
            if (
              lastProgressValue < 0 ||
              progress - lastProgressValue >= 0.08 ||
              nowMs - lastProgressAt >= 350 ||
              progress >= 1
            ) {
              lastProgressValue = progress;
              lastProgressAt = nowMs;
              void this.kernel
                .commitEvent(
                  {
                    type: 'release.updated',
                    actor: SYSTEM_ACTOR,
                    entityType: 'release',
                    entityId: 'release',
                    payload: {
                      phase: 'downloading',
                      updateKind: kind,
                      downloadProgress: Math.max(0, Math.min(1, progress)),
                      downloadSpeedBps: meta?.speedBytesPerSec ?? null,
                      downloadedBytes: Math.max(0, Math.floor(receivedBytes)),
                      downloadTotalBytes:
                        totalBytes !== null && Number.isFinite(totalBytes)
                          ? Math.max(0, Math.floor(totalBytes))
                          : null,
                      activeDownloadSource: meta?.sourceLabel ?? null,
                    },
                  },
                  { dispatch: false },
                )
                .catch(() => {
                  // Ignore transient progress commit errors during shutdown
                });
            }
          };
        };

        // ---- 1. Incremental Hot-Update Path (~0.4-1.5 MB .tar.gz) ----
        if (canApplyHotUpdate && snapshot.release.availableHotDownloadUrl) {
          const hotUrl = snapshot.release.availableHotDownloadUrl;
          const hotAssetName =
            snapshot.release.availableHotAssetName ??
            `dynamicode-${tag ?? 'latest'}-hot.tar.gz`;
          const sanitizedTag = (tag ?? 'latest').replace(/[^a-zA-Z0-9._-]/g, '_');
          const hotRoot = path.join(this.kernel.config.homeDir, 'hot-updates');
          const tmpExtractDir = path.join(hotRoot, `${sanitizedTag}.tmp-${Date.now()}`);

          await this.kernel.commitEvent(
            {
              type: 'release.updated',
              actor,
              entityType: 'release',
              entityId: 'release',
              payload: {
                phase: 'downloading',
                updateKind: 'hot',
                downloadProgress: 0,
                downloadedPath: null,
                downloadSpeedBps: null,
                downloadedBytes: 0,
                downloadTotalBytes: snapshot.release.availableHotAssetSize ?? null,
                activeDownloadSource: null,
                error: null,
              },
            },
            { dispatch: false },
          );

          let shouldFallbackToFull = false;
          try {
            const dl = await this.integrationsGateway.releaseManager.downloadUpdate({
              downloadUrl: hotUrl,
              assetName: hotAssetName,
              tag,
              updatesDir,
              expectedSha256: snapshot.release.availableHotSha256,
              expectedSize: snapshot.release.availableHotAssetSize,
              token,
              downloadMirror,
              onProgress: createThrottledProgress('hot'),
            });

            await fs.promises.mkdir(tmpExtractDir, { recursive: true });
            await extractTarGz(dl.downloadedPath, tmpExtractDir);

            const manifestPath = path.join(tmpExtractDir, 'manifest.json');
            const manifestRaw = await fs.promises.readFile(manifestPath, 'utf8');
            const manifest = JSON.parse(manifestRaw) as {
              version?: string;
              minShellVersion?: string;
              runtimeEntry?: string;
              webDir?: string;
            };
            const manifestVersion =
              typeof manifest.version === 'string' && manifest.version.trim()
                ? manifest.version.trim()
                : '';
            const minShellVersion =
              typeof manifest.minShellVersion === 'string' && manifest.minShellVersion.trim()
                ? manifest.minShellVersion.trim()
                : '0.1.9';
            const runtimeEntry =
              typeof manifest.runtimeEntry === 'string' && manifest.runtimeEntry.trim()
                ? manifest.runtimeEntry.trim()
                : 'hot-runtime.mjs';
            const webDir =
              typeof manifest.webDir === 'string' && manifest.webDir.trim()
                ? manifest.webDir.trim()
                : 'web-dist';

            if (!manifestVersion) {
              throw new Error('热更新包缺少有效的 manifest.version');
            }

            const resolvedTmpRoot = path.resolve(tmpExtractDir);
            const runtimeFile = path.resolve(resolvedTmpRoot, runtimeEntry);
            const webIndexFile = path.resolve(resolvedTmpRoot, webDir, 'index.html');
            if (
              !runtimeFile.startsWith(resolvedTmpRoot + path.sep) ||
              !webIndexFile.startsWith(resolvedTmpRoot + path.sep) ||
              !fs.existsSync(runtimeFile) ||
              !fs.existsSync(webIndexFile)
            ) {
              throw new Error('热更新包缺少必要文件（hot-runtime.mjs 或 web-dist/index.html）');
            }

            // If this hot bundle requires a newer native Tauri shell, fall back cleanly to full installer!
            if (compareSemverCore(shellVersion, minShellVersion) < 0) {
              await fs.promises.rm(tmpExtractDir, { recursive: true, force: true }).catch(() => {});
              shouldFallbackToFull = true;
            } else {
              const targetDir = path.join(hotRoot, sanitizedTag);
              const backupDir = `${targetDir}.old-${Date.now()}`;
              let swappedOld = false;
              if (fs.existsSync(targetDir)) {
                await fs.promises.rename(targetDir, backupDir);
                swappedOld = true;
              }
              try {
                await fs.promises.rename(tmpExtractDir, targetDir);
              } catch (swapErr) {
                if (swappedOld && fs.existsSync(backupDir) && !fs.existsSync(targetDir)) {
                  await fs.promises.rename(backupDir, targetDir).catch(() => {});
                }
                throw swapErr;
              }
              if (swappedOld) {
                await fs.promises.rm(backupDir, { recursive: true, force: true }).catch(() => {});
              }

              const activePayload = {
                version: manifestVersion,
                dir: targetDir,
                minShellVersion,
                runtimeEntry,
                webDir,
                activatedAt: new Date().toISOString(),
              };
              const activePath = path.join(hotRoot, 'active.json');
              const activeTmp = `${activePath}.tmp-${process.pid}-${Date.now()}`;
              await fs.promises.writeFile(
                activeTmp,
                JSON.stringify(activePayload, null, 2),
                'utf8',
              );
              await fs.promises.rename(activeTmp, activePath);

              await this.kernel.commitEvent(
                {
                  type: 'release.updated',
                  actor,
                  entityType: 'release',
                  entityId: 'release',
                  payload: {
                    phase: 'ready',
                    updateKind: 'hot',
                    downloadProgress: 1,
                    downloadedPath: targetDir,
                    downloadSpeedBps: null,
                    downloadedBytes: dl.bytes,
                    downloadTotalBytes: dl.bytes,
                    activeDownloadSource: null,
                    error: null,
                  },
                },
                { dispatch: false },
              );

              const toast = '增量热更新已就绪，正在重启生效';
              return {
                ok: true,
                toast,
                message: toast,
                data: {
                  ...dl,
                  updateKind: 'hot' as const,
                  version: manifestVersion,
                  hotDir: targetDir,
                },
              };
            }
          } catch (err) {
            await fs.promises.rm(tmpExtractDir, { recursive: true, force: true }).catch(() => {});
            if (mode === 'hot' || !snapshot.release.availableDownloadUrl) {
              const msg = err instanceof Error ? err.message : String(err);
              await this.kernel.commitEvent(
                {
                  type: 'release.updated',
                  actor,
                  entityType: 'release',
                  entityId: 'release',
                  payload: {
                    phase: 'error',
                    updateKind: null,
                    downloadProgress: 0,
                    downloadedPath: null,
                    downloadSpeedBps: null,
                    activeDownloadSource: null,
                    error: msg,
                  },
                },
                { dispatch: false },
              );
              return { ok: false, error: msg, toast: msg };
            }
            shouldFallbackToFull = true;
          }

          if (!shouldFallbackToFull) {
            // Unreachable safeguard; handled above
            return { ok: false, error: '热更新未完成' };
          }
        }

        // ---- 2. Full Installer Path (6-way parallel HTTP Range + multi-mirror racing) ----
        const downloadUrl = snapshot.release.availableDownloadUrl;
        const assetName = snapshot.release.availableAssetName;

        if (!downloadUrl || !assetName) {
          const msg = '当前平台暂无可下载的安装包资源，请前往 GitHub Releases 查看';
          return { ok: false, error: msg, toast: msg };
        }

        await this.kernel.commitEvent(
          {
            type: 'release.updated',
            actor,
            entityType: 'release',
            entityId: 'release',
            payload: {
              phase: 'downloading',
              updateKind: 'full',
              downloadProgress: 0,
              downloadedPath: null,
              downloadSpeedBps: null,
              downloadedBytes: 0,
              downloadTotalBytes: snapshot.release.availableAssetSize ?? null,
              activeDownloadSource: null,
              error: null,
            },
          },
          { dispatch: false },
        );

        try {
          const dl = await this.integrationsGateway.releaseManager.downloadUpdate({
            downloadUrl,
            assetName,
            tag,
            updatesDir,
            expectedSha256: snapshot.release.availableSha256,
            expectedSize: snapshot.release.availableAssetSize,
            token,
            downloadMirror,
            onProgress: createThrottledProgress('full'),
          });

          await this.kernel.commitEvent(
            {
              type: 'release.updated',
              actor,
              entityType: 'release',
              entityId: 'release',
              payload: {
                phase: 'ready',
                updateKind: 'full',
                downloadProgress: 1,
                downloadedPath: dl.downloadedPath,
                downloadSpeedBps: null,
                downloadedBytes: dl.bytes,
                downloadTotalBytes: dl.bytes,
                activeDownloadSource: null,
                error: null,
              },
            },
            { dispatch: false },
          );

          const toast = '安装包下载并校验完成，正在准备更新';
          return {
            ok: true,
            toast,
            message: toast,
            data: {
              ...dl,
              updateKind: 'full' as const,
            },
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await this.kernel.commitEvent(
            {
              type: 'release.updated',
              actor,
              entityType: 'release',
              entityId: 'release',
              payload: {
                phase: 'error',
                updateKind: null,
                downloadProgress: 0,
                downloadedPath: null,
                downloadSpeedBps: null,
                activeDownloadSource: null,
                error: msg,
              },
            },
            { dispatch: false },
          );
          return { ok: false, error: msg, toast: msg };
        }
      }

      case 'release.rollback': {
        const snapshot = this.kernel.getSnapshot();
        const targetVersion =
          asString(payload.targetVersion) ?? snapshot.release.keptVersions[0];
        if (!targetVersion) {
          return { ok: false, error: '没有可回滚的历史版本' };
        }

        const rb = this.integrationsGateway.releaseManager.rollback(
          targetVersion,
          snapshot.settings,
          { automatic: false },
        );
        if (!rb.ok) {
          const msg = rb.error ?? `无法回滚到 v${targetVersion}`;
          return { ok: false, error: msg, toast: msg };
        }

        this.integrationsGateway.updateSettings(rb.settings);

        await this.kernel.commitEvent(
          {
            type: 'release.rolled-back',
            actor,
            entityType: 'release',
            entityId: 'release',
            payload: { targetVersion },
          },
          { dispatch: false },
        );

        return {
          ok: true,
          toast: `已回滚到 v${targetVersion}，自动更新已暂停`,
          data: { version: targetVersion, autoUpdatePaused: true },
        };
      }

      default:
        return {
          ok: false,
          error: `Unsupported command type: ${type}`,
        };
    }
  }

  /**
   * Executes a single turn for a session via `WorkerHub` (remote Worker WS or local
   * `ModelGatewayRegistry` strictly honoring `settings.sandbox.enabled`), streaming
   * live chunks over `/ws` and projecting outputs into the session transcript + usage log.
   */
  private async runSessionTurn(
    sessionId: string,
    prompt: string,
    actor: EventActor,
    projectOverride?: string,
    includeChatSummary = false,
    effortOverride?: ReasoningEffort,
    turnContext?: TurnContext,
  ): Promise<TurnResult> {
    const input: TurnInput = {
      prompt,
      actor,
      projectOverride,
      includeChatSummary,
      effort: effortOverride,
      context: turnContext,
    };
    return this.trackInFlight(
      this.lanes.submit(sessionId, input, (inputs) =>
        this.executeSessionTurn(sessionId, joinInputs(inputs)),
      ),
    );
  }

  private async executeSessionTurn(sessionId: string, input: TurnInput): Promise<TurnResult> {
    const { prompt, actor, includeChatSummary = false, context: turnContext } = input;
    const snapshot = this.kernel.getSnapshot();
    const session = snapshot.sessions.find((s) => s.id === sessionId);
    if (!session) {
      return { ok: false, error: `未找到会话 ${sessionId}` };
    }

    const thread = session.thread
      ? snapshot.threads.find((t) => t.id === session.thread)
      : undefined;
    const channelId = turnContext?.channelId ?? thread?.channel;
    const startedAt = turnContext?.startedAt ?? new Date().toISOString();

    const channelContext = resolveChannelContext({
      snapshot,
      channelId: channelId ?? 'main',
      overrideProjectId: input.projectOverride ?? thread?.project,
      activeThreadId: thread?.id,
    });

    const modelDef = snapshot.models.find((m) => m.id === session.model);
    const desiredEffort = input.effort ?? session.effort ?? snapshot.settings.mainEffort;
    const resolvedEffort = desiredEffort
      ? resolveModelEffort(desiredEffort, modelDef?.supportedEfforts)
      : undefined;
    const cliProvider = session.cliProvider ?? resolveProviderForModel(session.model, snapshot.models);
    const providerLabel = PROVIDER_DISPLAY_LABEL[cliProvider] ?? cliProvider;

    const turnState = this.registerActiveTurn({
      sessionId,
      channelId,
      model: session.model,
      effort: resolvedEffort,
      startedAt,
      initialPhase: 'connecting',
      initialDetail: `正在启动 ${providerLabel} 进程…`,
    });

    this.emitTurnStatus(
      {
        sessionId,
        channelId,
        phase: 'connecting',
        detail: `正在启动 ${providerLabel} 进程…`,
        model: session.model,
        effort: resolvedEffort,
        startedAt,
      },
      turnState,
    );

    const isMainBotSession = isMainSession(sessionId);
    if (isMainBotSession) this.mainBotPromptAppliedSessions.add(sessionId);

    const runCli = (
      words: string,
      options: {
        systemPrompt: string;
        folder?: string;
        resume?: string;
        attachments?: MessageAttachment[];
      },
    ): Promise<WorkerJobResult> => {
      const job: WorkerJob = {
        id: slugId(`job-${sessionId}`),
        kind: 'cli.turn',
        sessionId,
        ...(thread ? { threadId: thread.id, timeoutMs: TASK_IDLE_TIMEOUT_MS } : {}),
        // CRITICAL: NEVER pass a GitHub `owner/repo` slug as a local filesystem `repoPath`!
        ...(options.folder ? { repoPath: options.folder } : {}),
        sandbox: turnContext?.sandboxOverride ?? session.sandbox ?? 'workspace-write',
        payload: {
          model: session.model,
          provider: cliProvider,
          ...(resolvedEffort ? { effort: resolvedEffort } : {}),
          prompt: words,
          ...(options.attachments?.length ? { attachments: options.attachments } : {}),
          systemPrompt: options.systemPrompt,
          ...(options.resume ? { resumeSessionId: options.resume } : {}),
        },
      };
      return this.workerHub.dispatchJob(session.device || 'auto', job, {
        signal: turnState.controller.signal,
        onChunk: (chunk) => {
          this.mapChunkToTurnStatus(chunk, turnState);
        },
      });
    };
    const announceWaiting = (): void =>
      this.emitTurnStatus(
        {
          sessionId,
          channelId,
          phase: 'waiting_model',
          detail: '已送达模型，等待首字响应…',
          model: session.model,
          effort: resolvedEffort,
          startedAt,
        },
        turnState,
      );
    const resumable =
      session.providerSessionId?.trim() &&
      (!session.cliProvider || session.cliProvider === cliProvider)
        ? session.providerSessionId
        : undefined;

    let result: WorkerJobResult;
    let outcome: TaskOutcome | undefined;
    try {
      if (thread) {
        this.emitTurnStatus(
          {
            sessionId,
            channelId,
            phase: 'connecting',
            detail: '正在准备代码…',
            model: session.model,
            effort: resolvedEffort,
            startedAt,
          },
          turnState,
        );
        ({ result, outcome } = await this.runTask({
          thread,
          session,
          prompt,
          attachments: turnContext?.attachments,
          channelContext,
          resumable,
          signal: turnState.controller.signal,
          beforeRun: announceWaiting,
          runCli,
        }));
      } else {
        announceWaiting();
        result = await runCli(prompt, {
          systemPrompt:
            turnContext?.systemPromptOverride ??
            buildWorkerPrompt({ context: channelContext, settings: snapshot.settings }),
          folder: session.cwd || channelContext.localPath || undefined,
          resume: resumable,
          attachments: turnContext?.attachments,
        });
      }
    } catch (err) {
      if (this.activeTurns.get(sessionId)?.turnId === turnState.turnId) {
        this.activeTurns.delete(sessionId);
      }
      throw err;
    }
    const succeeded = result.ok && outcome?.ok !== false;
    const failure = result.ok ? outcome?.state : result.error;

    const abortReason = turnState.abortReason;
    const wasAborted = turnState.controller.signal.aborted;

    // Deleted or superseded turns MUST NOT resurrect transcripts or overwrite newer turn state!
    if (abortReason === 'delete' || abortReason === 'superseded') {
      if (this.activeTurns.get(sessionId)?.turnId === turnState.turnId) {
        this.activeTurns.delete(sessionId);
      }
      return { ok: false, aborted: true, error: result.error };
    }

    // Also guard if the session was removed concurrently while the turn was running
    if (!this.kernel.getSnapshot().sessions.some((s) => s.id === sessionId)) {
      if (this.activeTurns.get(sessionId)?.turnId === turnState.turnId) {
        this.activeTurns.delete(sessionId);
      }
      return { ok: false, aborted: true, error: result.error };
    }

    const dataRec = asRecord(result.data);
    const returnedProviderSid = asString(dataRec.providerSessionId);
    const chunks = extractChunksFromWorkerData(result.data).filter(worthKeeping);
    if (!result.ok && !wasAborted && result.error && chunks.length === 0) {
      chunks.push({ kind: 'error', message: result.error });
    }

    const now = shortNow();
    let loggedUsage = false;
    let totalTokens = 0;
    let totalCache = 0;
    let totalInput = 0;
    // Outcomes the main Bot tells the user in a channel already count as unread there
    let reportedInChat = isMainBotSession;

    if (chunks.length > 0) {
      const projected = projectWorkerStream(chunks, {
        threadId: thread?.id ?? sessionId,
        sessionId,
        time: now,
        ...(outcome && !wasAborted ? { outcome } : {}),
      });

      // What was recorded when the user spoke up mid-turn is already in the transcript
      await this.appendTranscript(
        session,
        turnState.recorded > 0
          ? projectWorkerStream(turnState.chunks.slice(turnState.recorded).filter(worthKeeping), {
              threadId: thread?.id ?? sessionId,
              sessionId,
              time: now,
            }).transcriptItems
          : projected.transcriptItems,
      );
      if (thread) await this.notePullRequest(thread, textOf(result), session);

      if (thread) {
        for (const tl of projected.timelineItems) {
          await this.kernel.commitEvent(
            {
              type: 'thread.timeline.appended',
              actor: { kind: 'bot', id: session.model, name: session.model },
              entityType: 'thread',
              entityId: thread.id,
              payload: { threadId: thread.id, item: tl },
            },
            { dispatch: false },
          );
        }

        if (includeChatSummary && !wasAborted) {
          for (const msg of projected.chatMessages) {
            reportedInChat = true;
            await this.kernel.commitEvent(
              {
                type: 'chat.message.created',
                actor: { kind: 'bot', id: 'router-bot-v1', name: '主 Bot' },
                entityType: 'chat',
                entityId: thread.channel,
                payload: { channelId: thread.channel, message: msg },
              },
              { dispatch: false },
            );
          }
        }
      }

      // Log token usage telemetry if a usage chunk was emitted
      for (const ch of chunks) {
        if (ch.kind === 'usage') {
          loggedUsage = true;
          totalInput += ch.input;
          totalCache += ch.cache;
          totalTokens += ch.input + ch.output;
          await this.kernel.commitEvent(
            {
              type: 'usage.logged',
              actor: SYSTEM_ACTOR,
              entityType: 'usage',
              entityId: slugId('req'),
              payload: {
                session: sessionId,
                model: session.model,
                input: ch.input,
                cache: ch.cache,
                output: ch.output,
                ok: result.ok,
                ttft: ch.ttft ?? 0,
                tps: ch.tps ?? 0,
                dur: result.durationMs ? Math.round((result.durationMs / 1000) * 10) / 10 : 0,
                ...(ch.cost !== undefined ? { cost: ch.cost } : {}),
              },
            },
            { dispatch: false },
          );
        }
      }
    }

    // Also log structured `result.data.usage` if worker bundled usage without emitting a usage chunk
    if (!loggedUsage && dataRec.usage && typeof dataRec.usage === 'object') {
      const u = asRecord(dataRec.usage);
      const input = asNumber(u.input) ?? 0;
      const cache = asNumber(u.cache) ?? 0;
      const output = asNumber(u.output) ?? 0;
      if (input > 0 || output > 0 || cache > 0) {
        totalInput += input;
        totalCache += cache;
        totalTokens += input + output;
        await this.kernel.commitEvent(
          {
            type: 'usage.logged',
            actor: SYSTEM_ACTOR,
            entityType: 'usage',
            entityId: slugId('req'),
            payload: {
              session: sessionId,
              model: session.model,
              input,
              cache,
              output,
              ok: result.ok,
              ttft: asNumber(u.ttft) ?? 0,
              tps: asNumber(u.tps) ?? 0,
              dur:
                asNumber(u.dur) ??
                (result.durationMs ? Math.round((result.durationMs / 1000) * 10) / 10 : 0),
              ...(asNumber(u.cost) !== undefined ? { cost: asNumber(u.cost) } : {}),
            },
          },
          { dispatch: false },
        );
      }
    }

    // Something said meanwhile couldn't join this turn and is handled right after it
    const moreToDo = !wasAborted && this.lanes.hasWaiting(sessionId);

    // Respect abortReason so `session.pause` NEVER gets overwritten to `'done'` and
    // `session.stop` doesn't clobber its own `session.stopped` state!
    if (abortReason === 'pause') {
      if (returnedProviderSid) {
        await this.kernel.commitEvent(
          {
            type: 'session.updated',
            actor,
            entityType: 'session',
            entityId: sessionId,
            payload: { providerSessionId: returnedProviderSid, time: now },
          },
          { dispatch: false },
        );
      }
    } else if (abortReason === 'stop') {
      if (returnedProviderSid) {
        await this.kernel.commitEvent(
          {
            type: 'session.updated',
            actor,
            entityType: 'session',
            entityId: sessionId,
            payload: { providerSessionId: returnedProviderSid, time: now },
          },
          { dispatch: false },
        );
      }
    } else if (abortReason === 'shutdown') {
      await this.kernel.commitEvent(
        {
          type: 'session.updated',
          actor: SYSTEM_ACTOR,
          entityType: 'session',
          entityId: sessionId,
          payload: {
            status: 'fail',
            state: '服务重启中断',
            time: now,
            ...(returnedProviderSid ? { providerSessionId: returnedProviderSid } : {}),
          },
        },
        { dispatch: false },
      );
    } else {
      await this.kernel.commitEvent(
        {
          type: 'session.updated',
          actor,
          entityType: 'session',
          entityId: sessionId,
          payload: {
            ...(moreToDo
              ? { status: 'run', state: '执行中' }
              : {
                  status: wasAborted || succeeded ? 'done' : 'fail',
                  state: wasAborted ? '已停止' : succeeded ? '已完成' : (failure ?? '执行失败'),
                }),
            time: now,
            ...(wasAborted || reportedInChat || moreToDo ? {} : { unread: true }),
            ...(returnedProviderSid ? { providerSessionId: returnedProviderSid } : {}),
          },
        },
        { dispatch: false },
      );
    }

    if (thread && abortReason !== 'pause' && abortReason !== 'stop') {
      const latestThread = this.kernel
        .getSnapshot()
        .threads.find((t) => t.id === thread.id);
      if (latestThread && latestThread.status !== 'wait') {
        const tokensLabel =
          totalTokens >= 1000
            ? `${(totalTokens / 1000).toFixed(1)}K`
            : totalTokens > 0
              ? String(totalTokens)
              : undefined;
        const cacheLabel =
          totalInput + totalCache > 0
            ? `${Math.round((totalCache / (totalInput + totalCache)) * 100)}%`
            : undefined;

        await this.kernel.commitEvent(
          {
            type: 'thread.updated',
            actor,
            entityType: 'thread',
            entityId: thread.id,
            payload: {
              status:
                abortReason === 'shutdown'
                  ? 'fail'
                  : moreToDo
                    ? 'run'
                    : wasAborted || succeeded
                      ? 'done'
                      : 'fail',
              progress: succeeded && !wasAborted && !moreToDo ? 1 : latestThread.progress,
              ...(tokensLabel ? { tokens: tokensLabel } : {}),
              ...(cacheLabel ? { cache: cacheLabel } : {}),
            },
          },
          { dispatch: false },
        );
      }
    }

    const stillTracked = this.activeTurns.get(sessionId)?.turnId === turnState.turnId;
    if (stillTracked) {
      this.activeTurns.delete(sessionId);
      if (wasAborted) {
        this.emitTurnStatus({
          sessionId,
          channelId,
          phase: 'aborted',
          detail: '已停止执行',
          model: session.model,
          effort: resolvedEffort,
          startedAt,
        });
      } else if (succeeded) {
        this.emitTurnStatus({
          sessionId,
          channelId,
          phase: 'completed',
          detail: '回复完成',
          model: session.model,
          effort: resolvedEffort,
          startedAt,
        });
      } else {
        const errMsg = failure ?? '执行失败';
        this.emitTurnStatus({
          sessionId,
          channelId,
          phase: 'failed',
          detail: errMsg,
          error: errMsg,
          model: session.model,
          effort: resolvedEffort,
          startedAt,
        });
      }
    }

    return {
      ok: succeeded,
      text: parseTaskResult(textOf(result)).text || undefined,
      error: failure,
      aborted: wasAborted,
    };
  }

  /** Works on a task until it is really done, or it is clear that it isn't. */
  private async runTask(input: {
    thread: Thread;
    session: Session;
    prompt: string;
    attachments?: MessageAttachment[];
    channelContext: ReturnType<typeof resolveChannelContext>;
    resumable?: string;
    signal: AbortSignal;
    beforeRun: () => void;
    runCli: (
      words: string,
      options: {
        systemPrompt: string;
        folder?: string;
        resume?: string;
        attachments?: MessageAttachment[];
      },
    ) => Promise<WorkerJobResult>;
  }): Promise<{ result: WorkerJobResult; outcome?: TaskOutcome }> {
    const { thread, session, channelContext, signal } = input;
    const failed = (error: string): { result: WorkerJobResult } => ({
      result: { jobId: slugId('job'), deviceId: session.device, ok: false, error },
    });
    const runJob = (deviceId: string, job: WorkerJob): Promise<WorkerJobResult> =>
      this.workerHub.dispatchJob(deviceId || 'auto', job, { signal });

    const opened = await openTaskWorkspace(runJob, {
      thread,
      session,
      repo: channelContext.repo,
      localPath: channelContext.localPath,
    });
    if (signal.aborted) return failed('已停止');
    if ('error' in opened) return failed(opened.error);

    const moved = opened.path !== session.cwd;
    if (moved || opened.baseCommit !== session.baseCommit) {
      await this.kernel.commitEvent(
        {
          type: 'session.updated',
          actor: SYSTEM_ACTOR,
          entityType: 'session',
          entityId: session.id,
          payload: {
            cwd: opened.path ?? null,
            ...(opened.baseCommit ? { baseCommit: opened.baseCommit } : {}),
            // A CLI finds its earlier conversation by folder
            ...(moved ? { providerSessionId: null } : {}),
          },
        },
        { dispatch: false },
      );
    }
    if (opened.branch && opened.branch !== thread.branch) {
      await this.kernel.commitEvent(
        {
          type: 'thread.updated',
          actor: SYSTEM_ACTOR,
          entityType: 'thread',
          entityId: thread.id,
          payload: { branch: opened.branch },
        },
        { dispatch: false },
      );
    }

    const read = (): ReturnType<typeof readWorkspace> =>
      opened.path && opened.baseCommit
        ? readWorkspace(runJob, session.device, opened.path, opened.baseCommit)
        : Promise.resolve(undefined);
    const before = await read();
    const snapshot = this.kernel.getSnapshot();
    const resume = moved ? undefined : input.resumable;
    const systemPrompt = buildWorkerPrompt({
      context: channelContext,
      settings: snapshot.settings,
      thread,
      workspace: { path: opened.path, ...(opened.baseCommit ? { branch: opened.branch } : {}) },
    });
    if (signal.aborted) return failed('已停止');

    input.beforeRun();
    let result = await input.runCli(
      resume ? input.prompt : this.introduceTask(snapshot, thread, input.prompt),
      { systemPrompt, folder: opened.path, resume, attachments: input.attachments },
    );
    for (let nudged = false; result.ok && !signal.aborted; nudged = true) {
      const after = await read();
      const outcome = judgeTask({
        result: parseTaskResult(textOf(result)).result,
        before,
        after,
        nudged,
      });
      if (outcome) return { result, outcome: { ...outcome, files: after?.files } };
      const next = await input.runCli(nudgePrompt(opened.path ?? ''), {
        systemPrompt,
        folder: opened.path,
        resume: asString(asRecord(result.data).providerSessionId) ?? resume,
      });
      result = joinResults(result, next);
    }
    return { result };
  }

  /** What a CLI session that doesn't know the task yet has to be told. */
  private introduceTask(snapshot: WorkspaceSnapshot, thread: Thread, message: string): string {
    const quote = snapshot.dispatchBriefs[thread.id]?.quote;
    const earlier = thread.sessions
      .flatMap((id) => snapshot.transcripts[id] ?? [])
      .flatMap((item): { who: 'user' | 'worker'; text: string }[] => {
        if (item.k === 'user') return [{ who: 'user', text: item.text }];
        return item.k === 'assistant' ? [{ who: 'worker', text: item.text }] : [];
      })
      .filter((e) => e.text.trim() && e.text !== quote && !message.includes(e.text.trim()))
      .slice(-8)
      .map((e) => ({ ...e, text: e.text.length > 600 ? `${e.text.slice(0, 600)}…` : e.text }));
    return buildTaskPrompt({
      objective: snapshot.handoffs[thread.id]?.nextObjective,
      quote,
      earlier,
      message,
    });
  }

  private async appendTranscript(session: Session, items: TranscriptItem[]): Promise<void> {
    for (const item of items) {
      if (item.k === 'think' && item.text.trim().length === 0 && item.redacted !== true) continue;
      await this.kernel.commitEvent(
        {
          type: 'transcript.entry.appended',
          actor: { kind: 'bot', id: session.model, name: session.model },
          entityType: 'transcript',
          entityId: session.id,
          payload: { sessionId: session.id, item },
        },
        { dispatch: false },
      );
    }
  }

  /**
   * Writes down what the running turn did so far, so that words the user adds now appear after it.
   * Stops before the first tool that is still running.
   */
  private async recordProgress(sessionId: string): Promise<void> {
    const turn = this.activeTurns.get(sessionId);
    const session = this.kernel.getSnapshot().sessions.find((s) => s.id === sessionId);
    if (!turn || !session) return;
    const open = new Set<string>();
    let end = turn.recorded;
    for (let i = turn.recorded; i < turn.chunks.length; i++) {
      const chunk = turn.chunks[i];
      if (chunk.kind === 'tool_start') open.add(chunk.callId);
      if (chunk.kind === 'tool_end') open.delete(chunk.callId);
      if (open.size === 0) end = i + 1;
    }
    const done = turn.chunks.slice(turn.recorded, end).filter(worthKeeping);
    if (done.length === 0) return;
    turn.recorded = end;
    turn.thinking = '';
    turn.thinkingRedacted = false;
    turn.text = '';
    turn.tools = turn.tools.filter((t) => !t.done);
    await this.appendTranscript(
      session,
      projectWorkerStream(done, { threadId: session.thread ?? sessionId, sessionId })
        .transcriptItems,
    );
    for (const tool of turn.tools) {
      this.broadcastFn?.({
        type: 'ws:session.chunk',
        sessionId,
        chunk: { kind: 'tool_start', callId: tool.callId, verb: tool.verb, arg: tool.arg },
      });
    }
  }

  /** Puts words into the turn that is running. False when nothing running can take them. */
  private async steer(sessionId: string, input: TurnInput): Promise<boolean> {
    if (!this.activeTurns.has(sessionId) || this.lanes.hasWaiting(sessionId)) return false;
    const session = this.kernel.getSnapshot().sessions.find((s) => s.id === sessionId);
    if (!session) return false;
    const attachments = input.context?.attachments ?? [];
    const res = await this.workerHub.dispatchJob(session.device || 'auto', {
      id: slugId(`job-steer-${sessionId}`),
      kind: 'cli.steer',
      sessionId,
      sandbox: 'workspace-write',
      timeoutMs: 29_000,
      payload: {
        sessionId,
        prompt: input.prompt,
        ...(attachments.length > 0 ? { attachments } : {}),
      },
    });
    return res.ok;
  }

  /** Says something to a session whatever it is doing: into its turn, or as the next one. */
  private async deliver(sessionId: string, input: TurnInput): Promise<TurnResult> {
    if (await this.steer(sessionId, input)) return { ok: true };
    return this.runSessionTurn(
      sessionId,
      input.prompt,
      input.actor,
      input.projectOverride,
      input.includeChatSummary,
      input.effort,
      input.context,
    );
  }

  private async followUpThread(
    thread: Thread,
    text: string,
    attachments: MessageAttachment[],
    actor: EventActor,
  ): Promise<{ sessionId?: string; done: Promise<TurnResult> }> {
    const sessionId = thread.sessions[thread.sessions.length - 1];
    const label =
      text ||
      (attachments.some((a) => a.kind === 'image')
        ? '[图片]'
        : `[附件] ${attachments[0]?.name ?? ''}`);
    await this.kernel.commitEvent(
      {
        type: 'thread.timeline.appended',
        actor,
        entityType: 'thread',
        entityId: thread.id,
        payload: {
          threadId: thread.id,
          item: {
            id: slugId('tl'),
            time: shortNow(),
            icon: 'user',
            title: `你补充：${label}`,
            ...(sessionId ? { session: sessionId } : {}),
          },
        },
      },
      { dispatch: false },
    );
    if (thread.status !== 'run' || thread.archived) {
      await this.kernel.commitEvent(
        {
          type: 'thread.updated',
          actor,
          entityType: 'thread',
          entityId: thread.id,
          payload: { status: 'run', archived: false },
        },
        { dispatch: false },
      );
    }
    const session = sessionId ? await this.ensureSessionRunnable(sessionId, actor) : undefined;
    if (!session) return { done: Promise.resolve({ ok: false, error: '这个线程没有会话' }) };

    await this.recordProgress(session.id);
    await this.kernel.commitEvent(
      {
        type: 'transcript.entry.appended',
        actor,
        entityType: 'transcript',
        entityId: session.id,
        payload: {
          sessionId: session.id,
          item: {
            id: slugId('tr-user'),
            k: 'user',
            via: true,
            text,
            ...(attachments.length > 0 ? { attachments } : {}),
          },
        },
      },
      { dispatch: false },
    );
    if (session.status !== 'run') {
      await this.kernel.commitEvent(
        {
          type: 'session.updated',
          actor,
          entityType: 'session',
          entityId: session.id,
          payload: { status: 'run', state: '执行中', time: shortNow() },
        },
        { dispatch: false },
      );
    }

    const startedAt = new Date().toISOString();
    if (!this.lanes.isBusy(session.id)) {
      this.emitTurnStatus({
        sessionId: session.id,
        channelId: thread.channel,
        phase: 'queued',
        detail: '引擎已收到补充消息，正在准备执行…',
        model: session.model,
        effort: session.effort,
        startedAt,
      });
    }
    const done = this.deliver(session.id, {
      prompt: text,
      actor,
      includeChatSummary: true,
      context: {
        channelId: thread.channel,
        startedAt,
        ...(attachments.length > 0 ? { attachments } : {}),
      },
    });
    // Errors are surfaced via session/thread events
    void done.catch(() => undefined);
    return { sessionId: session.id, done };
  }

  /** Remembers the pull request a worker says it opened, so it can be reached from the thread. */
  private async notePullRequest(thread: Thread, text: string, session: Session): Promise<void> {
    const link = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/.exec(text);
    const pr = link ? Number(link[1]) : undefined;
    if (!link || !pr || pr === thread.pr) return;
    const actor: EventActor = { kind: 'bot', id: session.model, name: session.model };
    await this.kernel.commitEvent(
      {
        type: 'thread.updated',
        actor,
        entityType: 'thread',
        entityId: thread.id,
        payload: { pr },
      },
      { dispatch: false },
    );
    await this.kernel.commitEvent(
      {
        type: 'thread.timeline.appended',
        actor,
        entityType: 'thread',
        entityId: thread.id,
        payload: {
          threadId: thread.id,
          item: {
            id: slugId('tl-pr'),
            time: shortNow(),
            icon: 'pr',
            title: '开了 PR',
            link: { label: `#${pr}`, href: link[0] },
            session: session.id,
          },
        },
      },
      { dispatch: false },
    );
  }

  private async removeCopies(sessions: Session[]): Promise<void> {
    const runJob = (deviceId: string, job: WorkerJob): Promise<WorkerJobResult> =>
      this.workerHub.dispatchJob(deviceId || 'auto', job);
    for (const session of sessions) await removeTaskWorkspace(runJob, session);
  }

  /* ----------------------------------------------------------------------
   * Main bot: hears everything the user says and hands it to the right place
   * -------------------------------------------------------------------- */

  private async tellMainBot(
    sessionId: string,
    channelId: string,
    input: TurnInput,
    awaitWork: boolean,
  ): Promise<TurnResult> {
    // Once it is answering, new words get an answer of their own
    const answering = this.activeTurns.get(sessionId)?.text.trim();
    const heard = this.heardByMain.get(sessionId);
    if (heard && !answering && (await this.steer(sessionId, input))) {
      heard.push(input);
      await this.recordUserWords(sessionId, input);
      return { ok: true };
    }
    return this.lanes.submit(sessionId, input, (inputs) =>
      this.runMainBotTurn(sessionId, channelId, inputs, awaitWork),
    );
  }

  private async runMainBotTurn(
    sessionId: string,
    channelId: string,
    inputs: TurnInput[],
    awaitWork: boolean,
  ): Promise<TurnResult> {
    const heard = [...inputs];
    this.heardByMain.set(sessionId, heard);
    for (const said of inputs) await this.recordUserWords(sessionId, said);
    const input = joinInputs(inputs);
    const context = resolveChannelContext({
      snapshot: this.kernel.getSnapshot(),
      channelId,
      overrideProjectId: input.projectOverride,
    });
    const say = (text: string): Promise<unknown> =>
      this.kernel.commitEvent(
        {
          type: 'chat.message.created',
          actor: { kind: 'bot', id: 'main', name: context.botName },
          entityType: 'chat',
          entityId: channelId,
          payload: { channelId, k: 'bot', time: shortNow(), text },
        },
        { dispatch: false },
      );
    const ask = (prompt: string, attachments?: MessageAttachment[]): Promise<TurnResult> =>
      this.trackInFlight(
        this.executeSessionTurn(sessionId, {
          ...input,
          prompt,
          context: {
            ...input.context,
            attachments,
            systemPromptOverride: `${MAIN_BOT_SYSTEM_PROMPT}\n\n${context.systemPrompt}`,
            sandboxOverride: 'workspace-write',
          },
        }),
      );

    try {
      const turn = await ask(
        `【当前状态】\n${context.liveContext || '还没有项目和线程。'}\n\n【用户消息】\n${input.prompt}`,
        input.context?.attachments,
      );
      if (turn.aborted) return turn;
      if (!turn.ok) {
        await say(turn.error || '主 Bot 执行失败，请检查 Coding Agent 登录与连接状态。');
        return turn;
      }

      const reply = parseMainBotReply(turn.text ?? '');
      const actions = [...reply.actions];
      const words = reply.text.replace(/<(dispatch_thread|thread_message)>[\s\S]*$/i, '').trim();
      if (words || (actions.length === 0 && reply.broken === 0)) await say(words || '已收到。');
      if (reply.broken > 0) {
        const again = await ask(
          '你上一条回复里有标签不是合法 JSON，没有生效。只重新输出那些没生效的标签，不要说别的。',
        );
        if (again.aborted) return again;
        actions.push(...parseMainBotReply(again.text ?? '').actions);
      }

      const userText = heard
        .map((i) => i.prompt)
        .filter(Boolean)
        .join('\n\n');
      const attachments = heard.flatMap((i) => i.context?.attachments ?? []);
      const work: Promise<TurnResult>[] = [];
      for (const action of actions) {
        work.push(
          ...(await this.carryOut(action, { channelId, userText, attachments, actor: input.actor })),
        );
      }
      if (awaitWork) await Promise.all(work);
      return turn;
    } finally {
      this.heardByMain.delete(sessionId);
    }
  }

  private async recordUserWords(sessionId: string, input: TurnInput): Promise<void> {
    const attachments = input.context?.attachments ?? [];
    await this.kernel.commitEvent(
      {
        type: 'transcript.entry.appended',
        actor: input.actor,
        entityType: 'transcript',
        entityId: sessionId,
        payload: {
          sessionId,
          state: '思考中',
          item: {
            id: slugId('tr-user'),
            k: 'user',
            text: input.prompt,
            ...(attachments.length > 0 ? { attachments } : {}),
          },
        },
      },
      { dispatch: false },
    );
  }

  /** Does one thing the main bot decided. Returns the work it started. */
  private async carryOut(
    action: MainBotAction,
    said: {
      channelId: string;
      userText: string;
      attachments: MessageAttachment[];
      actor: EventActor;
    },
  ): Promise<Promise<TurnResult>[]> {
    const { channelId, userText, attachments, actor } = said;
    let directive: ParsedDispatchThreadDirective;
    if (action.kind === 'message') {
      const thread = this.kernel.getSnapshot().threads.find((t) => t.id === action.threadId);
      if (thread) {
        await this.kernel.commitEvent(
          {
            type: 'chat.message.created',
            actor: { kind: 'bot', id: 'main', name: '主 Bot' },
            entityType: 'chat',
            entityId: channelId,
            payload: {
              channelId,
              k: 'fork',
              task: thread.id,
              text: `已转给 ${thread.id} ${thread.title}`,
              time: shortNow(),
            },
          },
          { dispatch: false },
        );
        const { done } = await this.followUpThread(thread, action.text, attachments, actor);
        return [done];
      }
      // The thread is gone, the request isn't
      directive = {
        title: action.text.replace(/\s+/g, ' ').slice(0, 24),
        category: 'general',
        ruleId: 'backend',
        prompt: action.text,
        summary: [],
      };
    } else {
      directive = action.directive;
    }

    const dispatched = await this.routerBot.dispatchStructuredThread(
      this.kernel.getKernelContext(),
      {
        channelId,
        userText,
        attachments,
        directive,
        nowTime: shortNow(),
        actor,
        autoDispatch: false,
      },
    );
    if (!this.autoDispatchJobs || !dispatched.sessionId) return [];
    const startedAt = new Date().toISOString();
    this.emitTurnStatus({
      sessionId: dispatched.sessionId,
      channelId,
      phase: 'queued',
      detail: `已派发至线程 ${dispatched.threadId}，正在启动执行…`,
      model: dispatched.model,
      effort: dispatched.effort,
      startedAt,
    });
    const done = this.runSessionTurn(
      dispatched.sessionId,
      directive.prompt,
      actor,
      dispatched.projectId ?? undefined,
      true,
      dispatched.effort,
      { channelId, startedAt, ...(attachments.length > 0 ? { attachments } : {}) },
    );
    void done.catch(() => undefined);
    return [done];
  }
}
