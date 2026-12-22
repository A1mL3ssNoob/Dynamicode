import { z } from 'zod';
import {
  ApprovalLevelSchema,
  DeviceCliProviderSchema,
  DeviceNodeSchema,
  DiffLineSchema,
  DiskVolumeSchema,
  HandoffPacketSchema,
  IntegrationItemSchema,
  MessageAttachmentSchema,
  PlanStepSchema,
  ReasoningEffortSchema,
  type ApprovalLevel,
  type HandoffPacket,
  type IntegrationItem,
  type WorkspaceSnapshot,
} from './domain.js';
import type { CanonicalEvent, NewCanonicalEvent } from './events.js';

/* ==========================================================================
 * 1. BYOS Native CLI & ACP Provider Contracts (T3 Code Architecture)
 * ========================================================================== */

export const CliProviderKindSchema = DeviceCliProviderSchema;
export type CliProviderKind = z.infer<typeof CliProviderKindSchema>;

export const SandboxModeSchema = z.enum([
  'none',
  'workspace-write',
  'read-only',
  'danger-full-access',
]);
export type SandboxMode = z.infer<typeof SandboxModeSchema>;

export const CliProviderCapabilitiesSchema = z.object({
  provider: CliProviderKindSchema,
  installed: z.boolean(),
  version: z.string().optional(),
  binaryPath: z.string().optional(),
  supportsStreaming: z.boolean(),
  supportsResume: z.boolean(),
  supportsAcp: z.boolean(),
  defaultSandbox: SandboxModeSchema,
});
export type CliProviderCapabilities = z.infer<typeof CliProviderCapabilitiesSchema>;

export const CliTurnAttachmentSchema = MessageAttachmentSchema.extend({
  dataBase64: z.string().optional(),
});
export type CliTurnAttachment = z.infer<typeof CliTurnAttachmentSchema>;

export const CliTurnRequestSchema = z.object({
  sessionId: z.string().min(1),
  threadId: z.string().optional(),
  provider: CliProviderKindSchema,
  model: z.string().min(1),
  effort: ReasoningEffortSchema.optional(),
  prompt: z.string(),
  attachments: z.array(CliTurnAttachmentSchema).optional(),
  cwd: z.string().min(1),
  sandbox: SandboxModeSchema,
  systemPrompt: z.string().optional(),
  handoffPacket: HandoffPacketSchema.optional(),
  resumeSessionId: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  timeoutMs: z.number().int().positive().optional(),
});
export type CliTurnRequest = z.infer<typeof CliTurnRequestSchema>;

export const CliStreamChunkSchema = z.discriminatedUnion('kind', [
  /** Live-only progress before the first token; never persisted to transcripts. */
  z.object({
    kind: z.literal('status'),
    phase: z.enum(['connecting', 'waiting_model']),
  }),
  z.object({
    kind: z.literal('thinking'),
    text: z.string(),
    secs: z.number().nonnegative().optional(),
    redacted: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('text'),
    text: z.string(),
    delta: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('plan'),
    items: z.array(PlanStepSchema),
  }),
  z.object({
    kind: z.literal('tool_start'),
    callId: z.string().min(1),
    verb: z.string(),
    arg: z.string(),
  }),
  z.object({
    kind: z.literal('tool_output'),
    callId: z.string().min(1),
    out: z.string(),
  }),
  z.object({
    kind: z.literal('tool_end'),
    callId: z.string().min(1),
    meta: z.string().optional(),
    out: z.string().optional(),
    diff: z.array(DiffLineSchema).optional(),
    ok: z.boolean(),
  }),
  z.object({
    kind: z.literal('diff'),
    file: z.string(),
    meta: z.string().optional(),
    lines: z.array(DiffLineSchema),
  }),
  z.object({
    kind: z.literal('usage'),
    input: z.number().int().nonnegative(),
    cache: z.number().int().nonnegative(),
    output: z.number().int().nonnegative(),
    ttft: z.number().nonnegative().optional(),
    tps: z.number().nonnegative().optional(),
    cost: z.number().nonnegative().optional(),
  }),
  z.object({
    kind: z.literal('error'),
    message: z.string(),
    code: z.string().optional(),
  }),
  z.object({
    kind: z.literal('done'),
    providerSessionId: z.string().optional(),
    exitCode: z.number().int().optional(),
  }),
]);
export type CliStreamChunk = z.infer<typeof CliStreamChunkSchema>;

export const CliTurnResultSchema = z.object({
  ok: z.boolean(),
  text: z.string(),
  providerSessionId: z.string().optional(),
  exitCode: z.number().int().optional(),
  usage: z
    .object({
      input: z.number().int().nonnegative(),
      cache: z.number().int().nonnegative(),
      output: z.number().int().nonnegative(),
      ttft: z.number().nonnegative(),
      tps: z.number().nonnegative(),
      dur: z.number().nonnegative(),
      cost: z.number().nonnegative(),
    })
    .optional(),
  error: z.string().optional(),
});
export type CliTurnResult = z.infer<typeof CliTurnResultSchema>;

/** Something the user says while a turn is already running. */
export interface CliSteerInput {
  prompt: string;
  attachments?: CliTurnAttachment[];
}

export interface CliProviderAdapter {
  readonly provider: CliProviderKind;
  /**
   * Hands a message to the turn running for this session without interrupting it. Resolves to
   * false when there is no such turn, or it can no longer take one: the caller then starts a new turn.
   */
  steer?(sessionId: string, input: CliSteerInput): Promise<boolean>;
  probe(): Promise<CliProviderCapabilities>;
  runTurn(
    req: CliTurnRequest,
    onChunk: (chunk: CliStreamChunk) => void,
    signal?: AbortSignal,
  ): Promise<CliTurnResult>;
}

/* ==========================================================================
 * 2. Cross-Platform Worker Jobs & RPC Contract
 * ========================================================================== */

export const WorkerJobKindSchema = z.enum([
  'cli.turn',
  'cli.steer',
  'workspace.prepare',
  'workspace.changes',
  'workspace.remove',
  'fs.read',
  'fs.patch',
  'git.worktreeCreate',
  'git.diff',
  'git.status',
  'exec.run',
  'pty.spawn',
  'pty.input',
  'pty.resize',
  'pty.kill',
  'review.diff',
]);
export type WorkerJobKind = z.infer<typeof WorkerJobKindSchema>;

export const WorkerJobSchema = z.object({
  id: z.string().min(1),
  kind: WorkerJobKindSchema,
  sessionId: z.string().optional(),
  threadId: z.string().optional(),
  repoPath: z.string().optional(),
  sandbox: SandboxModeSchema.default('workspace-write'),
  payload: z.record(z.string(), z.unknown()),
  timeoutMs: z.number().int().positive().optional(),
});
export type WorkerJob = z.infer<typeof WorkerJobSchema>;

export const WorkerJobResultSchema = z.object({
  jobId: z.string().min(1),
  deviceId: z.string().min(1),
  ok: z.boolean(),
  data: z.unknown().optional(),
  error: z.string().optional(),
  durationMs: z.number().nonnegative().optional(),
});
export type WorkerJobResult = z.infer<typeof WorkerJobResultSchema>;

export const WorkerRpcMessageSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('rpc.register'),
    device: DeviceNodeSchema,
    token: z.string().optional(),
  }),
  z.object({
    kind: z.literal('rpc.heartbeat'),
    deviceId: z.string().min(1),
    cpu: z.number().min(0).max(100),
    mem: z.tuple([z.number().nonnegative(), z.number().positive()]),
    disk: z.tuple([z.number().nonnegative(), z.number().positive()]),
    diskVolumes: z.array(DiskVolumeSchema).optional(),
    latency: z.string().optional(),
  }),
  z.object({
    kind: z.literal('rpc.job.dispatch'),
    job: WorkerJobSchema,
  }),
  z.object({
    kind: z.literal('rpc.job.chunk'),
    jobId: z.string().min(1),
    sessionId: z.string().optional(),
    chunk: CliStreamChunkSchema,
  }),
  z.object({
    kind: z.literal('rpc.job.result'),
    result: WorkerJobResultSchema,
  }),
  z.object({
    kind: z.literal('rpc.job.cancel'),
    jobId: z.string().min(1),
  }),
  z.object({
    kind: z.literal('rpc.pty.data'),
    ptyId: z.string().min(1),
    deviceId: z.string().min(1),
    data: z.string(),
  }),
  z.object({
    kind: z.literal('rpc.pty.exit'),
    ptyId: z.string().min(1),
    deviceId: z.string().min(1),
    exitCode: z.number().int(),
  }),
]);
export type WorkerRpcMessage = z.infer<typeof WorkerRpcMessageSchema>;

/* ==========================================================================
 * 3. Microkernel & Hot-Swappable OrchestratorEngine Contracts
 * ========================================================================== */

export const UiEmissionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('toast'),
    text: z.string(),
    actionLabel: z.string().optional(),
    actionHref: z.string().optional(),
  }),
  z.object({
    kind: z.literal('session.chunk'),
    sessionId: z.string().min(1),
    chunk: CliStreamChunkSchema,
  }),
  z.object({
    kind: z.literal('snapshot.refresh'),
  }),
]);
export type UiEmission = z.infer<typeof UiEmissionSchema>;

export interface ContextStore {
  getSnapshot(): WorkspaceSnapshot;
  appendEvent(event: NewCanonicalEvent): Promise<CanonicalEvent>;
  listEvents(sinceSeq?: number, limit?: number): Promise<CanonicalEvent[]>;
  getHandoff(taskId: string): HandoffPacket | undefined;
  saveHandoff(packet: HandoffPacket): Promise<void>;
}

export interface IntegrationInvocation {
  integrationId: string;
  action: string;
  args: Record<string, unknown>;
}

export interface IntegrationInvocationResult {
  ok: boolean;
  approvalRequired?: ApprovalLevel;
  data?: unknown;
  error?: string;
}

export interface IntegrationsGateway {
  list(): IntegrationItem[];
  checkApprovalLevel(action: string): ApprovalLevel;
  invokeTool(req: IntegrationInvocation): Promise<IntegrationInvocationResult>;
}

export interface KernelContext {
  emitUI(emission: UiEmission): Promise<void>;
  dispatchJob(deviceId: string | 'auto', job: WorkerJob): Promise<WorkerJobResult>;
  readonly contextStore: ContextStore;
  readonly integrations: IntegrationsGateway;
}

export interface OrchestratorEngine {
  readonly id: string;
  readonly version: string;
  onEvent(event: CanonicalEvent, ctx: KernelContext): Promise<void>;
}
