import { z } from 'zod';
import {
  AppSettingsSchema,
  BotColorSchema,
  BotMemoryKindSchema,
  BotReportStyleSchema,
  BotToneSchema,
  DesignTokensSchema,
  DeviceNodeSchema,
  DiskVolumeSchema,
  IssuePrioritySchema,
  IssueStatusSchema,
  MessageAttachmentSchema,
  ProtoNodeSchema,
  ReasoningEffortSchema,
  RoutingStrategySchema,
  ScheduleFreqSchema,
  ScheduleNotifySchema,
  ScheduleUntilSchema,
  SessionViewModeSchema,
  WorkspaceModeSchema,
  WorkspaceSnapshotSchema,
} from './domain.js';
import { CanonicalEventSchema } from './events.js';
import {
  CliProviderKindSchema,
  CliStreamChunkSchema,
  SandboxModeSchema,
  WorkerJobResultSchema,
  WorkerJobSchema,
} from './orchestrator.js';

/* ==========================================================================
 * 1. REST API Request / Response DTOs
 * ========================================================================== */

export const HealthResponseSchema = z.object({
  ok: z.boolean(),
  version: z.string(),
  mode: WorkspaceModeSchema,
  port: z.number().int().positive(),
  dataDir: z.string(),
  uptimeSec: z.number().nonnegative(),
  lastEventSeq: z.number().int().nonnegative(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const ApiErrorResponseSchema = z.object({
  error: z.string(),
  code: z.string().optional(),
  details: z.unknown().optional(),
});
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;

export const SendChatMessageRequestSchema = z.object({
  text: z.string(),
  attachments: z.array(MessageAttachmentSchema).optional(),
});
export type SendChatMessageRequest = z.infer<typeof SendChatMessageRequestSchema>;

export const CreateChannelRequestSchema = z.object({
  name: z.string().min(1),
  project: z.string().optional(),
});
export type CreateChannelRequest = z.infer<typeof CreateChannelRequestSchema>;

export const UpdateChannelRequestSchema = z.object({
  name: z.string().min(1).optional(),
  project: z.string().nullable().optional(),
  archived: z.boolean().optional(),
  muted: z.boolean().optional(),
  unread: z.number().int().nonnegative().optional(),
});
export type UpdateChannelRequest = z.infer<typeof UpdateChannelRequestSchema>;

export const CreateProjectRequestSchema = z.object({
  name: z.string().min(1),
  repo: z.string().nullable().optional(),
  localPath: z.string().nullable().optional(),
  ds: z.string().nullable().optional(),
  frame: z.enum(['phone', 'web', 'desktop']).optional(),
});
export type CreateProjectRequest = z.infer<typeof CreateProjectRequestSchema>;

export const UpdateProjectRequestSchema = z.object({
  name: z.string().min(1).optional(),
  repo: z.string().nullable().optional(),
  localPath: z.string().nullable().optional(),
  ds: z.string().nullable().optional(),
  frame: z.enum(['phone', 'web', 'desktop']).optional(),
});
export type UpdateProjectRequest = z.infer<typeof UpdateProjectRequestSchema>;

export const UpdateBotConfigRequestSchema = z.object({
  name: z.string().min(1).optional(),
  color: BotColorSchema.optional(),
  report: BotReportStyleSchema.optional(),
  tone: BotToneSchema.optional(),
  model: z.string().min(1).optional(),
  presets: z.array(z.string()).optional(),
  rules: z.array(z.string()).optional(),
});
export type UpdateBotConfigRequest = z.infer<typeof UpdateBotConfigRequestSchema>;

export const AddBotMemoryRequestSchema = z.object({
  kind: BotMemoryKindSchema,
  text: z.string().min(1),
  meta: z.string().optional(),
});
export type AddBotMemoryRequest = z.infer<typeof AddBotMemoryRequestSchema>;

export const CreateSessionRequestSchema = z.object({
  title: z.string().min(1).optional(),
  prompt: z.string(),
  attachments: z.array(MessageAttachmentSchema).optional(),
  model: z.string().min(1),
  device: z.string().min(1),
  project: z.string().optional(),
  thread: z.string().optional(),
  cwd: z.string().optional(),
  cliProvider: CliProviderKindSchema.optional(),
  sandbox: SandboxModeSchema.optional(),
  effort: ReasoningEffortSchema.optional(),
});
export type CreateSessionRequest = z.infer<typeof CreateSessionRequestSchema>;

export const UpdateSessionRequestSchema = z.object({
  title: z.string().min(1).optional(),
  unread: z.boolean().optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  viewMode: SessionViewModeSchema.optional(),
});
export type UpdateSessionRequest = z.infer<typeof UpdateSessionRequestSchema>;

export const SendSessionInputRequestSchema = z.object({
  text: z.string(),
  attachments: z.array(MessageAttachmentSchema).optional(),
});
export type SendSessionInputRequest = z.infer<typeof SendSessionInputRequestSchema>;

export const SwitchSessionModelRequestSchema = z.object({
  model: z.string().min(1),
  mode: z.enum(['packet', 'anchor', 'replay']).optional(),
});
export type SwitchSessionModelRequest = z.infer<typeof SwitchSessionModelRequestSchema>;

export const SwitchSessionDeviceRequestSchema = z.object({
  device: z.string().min(1),
});
export type SwitchSessionDeviceRequest = z.infer<typeof SwitchSessionDeviceRequestSchema>;

export const ResolveAskRequestSchema = z.object({
  decision: z.enum(['approve', 'reject', 'decide', 'login', 'secret', 'skip']),
  choice: z.string().optional(),
  secretValue: z.string().optional(),
  note: z.string().optional(),
});
export type ResolveAskRequest = z.infer<typeof ResolveAskRequestSchema>;

export const CreateIssueRequestSchema = z.object({
  title: z.string().min(1),
  project: z.string().min(1),
  status: IssueStatusSchema.optional(),
  pri: IssuePrioritySchema.optional(),
  who: z.string().nullable().optional(),
  labels: z.array(z.string()).optional(),
  desc: z.string().optional(),
  subs: z.array(z.string()).optional(),
});
export type CreateIssueRequest = z.infer<typeof CreateIssueRequestSchema>;

export const UpdateIssueRequestSchema = z.object({
  title: z.string().min(1).optional(),
  project: z.string().min(1).optional(),
  status: IssueStatusSchema.optional(),
  pri: IssuePrioritySchema.optional(),
  who: z.string().nullable().optional(),
  labels: z.array(z.string()).optional(),
  desc: z.string().optional(),
  subs: z
    .array(
      z.object({
        text: z.string(),
        done: z.boolean(),
      }),
    )
    .optional(),
});
export type UpdateIssueRequest = z.infer<typeof UpdateIssueRequestSchema>;

export const TriageActionRequestSchema = z.object({
  action: z.enum(['accept', 'dismiss']),
});
export type TriageActionRequest = z.infer<typeof TriageActionRequestSchema>;

export const CreateScheduleRequestSchema = z.object({
  name: z.string().min(1).optional(),
  prompt: z.string().min(1),
  freq: ScheduleFreqSchema.optional(),
  every: z.string().optional(),
  day: z.string().optional(),
  time: z.string().optional(),
  channel: z.string().optional(),
  model: z.string().optional(),
  effort: ReasoningEffortSchema.optional(),
  device: z.string().optional(),
  notify: ScheduleNotifySchema.optional(),
  until: ScheduleUntilSchema.optional(),
});
export type CreateScheduleRequest = z.infer<typeof CreateScheduleRequestSchema>;

export const UpdateScheduleRequestSchema = z.object({
  name: z.string().min(1).optional(),
  prompt: z.string().min(1).optional(),
  freq: ScheduleFreqSchema.optional(),
  every: z.string().optional(),
  day: z.string().optional(),
  time: z.string().optional(),
  channel: z.string().optional(),
  model: z.string().optional(),
  effort: ReasoningEffortSchema.optional(),
  device: z.string().optional(),
  notify: ScheduleNotifySchema.optional(),
  until: ScheduleUntilSchema.optional(),
  on: z.boolean().optional(),
});
export type UpdateScheduleRequest = z.infer<typeof UpdateScheduleRequestSchema>;

export const ReviewCommentActionRequestSchema = z.object({
  action: z.enum(['fix', 'ignore', 'reopen']),
});
export type ReviewCommentActionRequest = z.infer<typeof ReviewCommentActionRequestSchema>;

export const UpdateProtoPageRequestSchema = z.object({
  name: z.string().min(1).optional(),
  state: z.enum(['review', 'new', 'issue', 'gen', 'done']).optional(),
  blocks: z.array(ProtoNodeSchema).optional(),
  instruction: z.string().optional(),
});
export type UpdateProtoPageRequest = z.infer<typeof UpdateProtoPageRequestSchema>;

export const UpdateDesignSystemRequestSchema = z.object({
  name: z.string().min(1).optional(),
  ver: z.string().optional(),
  tokens: DesignTokensSchema.partial().optional(),
});
export type UpdateDesignSystemRequest = z.infer<typeof UpdateDesignSystemRequestSchema>;

export const UpdateSettingsRequestSchema = AppSettingsSchema.deepPartial();
export type UpdateSettingsRequest = z.infer<typeof UpdateSettingsRequestSchema>;

export const UpdateRoutingRuleRequestSchema = z.object({
  strategy: RoutingStrategySchema.optional(),
  tolerancePct: z.number().min(0).max(100).optional(),
  manualModel: z.string().min(1).optional(),
  effort: ReasoningEffortSchema.optional(),
  weights: z.record(z.string(), z.number().nonnegative()).optional(),
  typicalTokensK: z.tuple([z.number().positive(), z.number().positive()]).optional(),
});
export type UpdateRoutingRuleRequest = z.infer<typeof UpdateRoutingRuleRequestSchema>;

export const UpdateGuideRequestSchema = z.object({
  content: z.string(),
  reset: z.boolean().optional(),
});
export type UpdateGuideRequest = z.infer<typeof UpdateGuideRequestSchema>;

export const TriggerReleaseActionRequestSchema = z.object({
  action: z.enum(['check', 'update', 'rollback']),
  targetVersion: z.string().optional(),
});
export type TriggerReleaseActionRequest = z.infer<typeof TriggerReleaseActionRequestSchema>;

export const ResetWorkspaceRequestSchema = z.object({
  mode: WorkspaceModeSchema.default('empty'),
});
export type ResetWorkspaceRequest = z.infer<typeof ResetWorkspaceRequestSchema>;

export const AddIntegrationRequestSchema = z.object({
  name: z.string().min(1),
  cat: z.enum(['code', 'ci', 'mcp', 'hook', 'cli']).optional(),
  desc: z.string().optional(),
  where: z.array(z.string()).optional(),
});
export type AddIntegrationRequest = z.infer<typeof AddIntegrationRequestSchema>;

/* ==========================================================================
 * 2. WebSocket Envelopes (Server <-> Web Client & Worker)
 * ========================================================================== */

export const TurnPhaseSchema = z.enum([
  'queued',
  'connecting',
  'waiting_model',
  'thinking',
  'tool_calling',
  'streaming',
  'completed',
  'failed',
  'aborted',
]);
export type TurnPhase = z.infer<typeof TurnPhaseSchema>;

export const WsServerMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ws:snapshot'),
    snapshot: WorkspaceSnapshotSchema,
  }),
  z.object({
    type: z.literal('ws:event'),
    event: CanonicalEventSchema,
  }),
  z.object({
    type: z.literal('ws:session.chunk'),
    sessionId: z.string().min(1),
    chunk: CliStreamChunkSchema,
  }),
  z.object({
    type: z.literal('ws:turn.status'),
    sessionId: z.string().min(1),
    channelId: z.string().optional(),
    phase: TurnPhaseSchema,
    detail: z.string().optional(),
    model: z.string().optional(),
    effort: ReasoningEffortSchema.optional(),
    toolName: z.string().optional(),
    startedAt: z.string(),
    updatedAt: z.string(),
    error: z.string().optional(),
  }),
  z.object({
    type: z.literal('ws:worker.job'),
    job: WorkerJobSchema,
  }),
  z.object({
    type: z.literal('ws:worker.cancel'),
    jobId: z.string().min(1),
  }),
  z.object({
    type: z.literal('ws:terminal.data'),
    ptyId: z.string().min(1),
    deviceId: z.string().min(1),
    data: z.string(),
  }),
  z.object({
    type: z.literal('ws:terminal.exit'),
    ptyId: z.string().min(1),
    deviceId: z.string().min(1),
    exitCode: z.number().int(),
  }),
  z.object({
    type: z.literal('ws:device.telemetry'),
    deviceId: z.string().min(1),
    cpu: z.number().min(0).max(100),
    mem: z.tuple([z.number().nonnegative(), z.number().positive()]),
    disk: z.tuple([z.number().nonnegative(), z.number().positive()]),
    diskVolumes: z.array(DiskVolumeSchema).optional(),
    latency: z.number().nonnegative().optional(),
    ts: z.string(),
  }),
  z.object({
    type: z.literal('ws:pong'),
    ts: z.string(),
  }),
  z.object({
    type: z.literal('ws:error'),
    message: z.string(),
    code: z.string().optional(),
  }),
]);
export type WsServerMessage = z.infer<typeof WsServerMessageSchema>;

export const WsClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ws:subscribe'),
    sinceSeq: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal('ws:ping'),
    ts: z.string(),
  }),
  z.object({
    type: z.literal('ws:worker.register'),
    device: DeviceNodeSchema,
    token: z.string().optional(),
  }),
  z.object({
    type: z.literal('ws:worker.heartbeat'),
    deviceId: z.string().min(1),
    cpu: z.number().min(0).max(100),
    mem: z.tuple([z.number().nonnegative(), z.number().positive()]),
    disk: z.tuple([z.number().nonnegative(), z.number().positive()]),
    diskVolumes: z.array(DiskVolumeSchema).optional(),
    latency: z.string().optional(),
  }),
  z.object({
    type: z.literal('ws:worker.chunk'),
    jobId: z.string().min(1),
    sessionId: z.string().optional(),
    chunk: CliStreamChunkSchema,
  }),
  z.object({
    type: z.literal('ws:worker.result'),
    result: WorkerJobResultSchema,
  }),
  z.object({
    type: z.literal('ws:terminal.data'),
    ptyId: z.string().min(1),
    deviceId: z.string().min(1),
    data: z.string(),
  }),
  z.object({
    type: z.literal('ws:terminal.resize'),
    ptyId: z.string().min(1),
    deviceId: z.string().min(1),
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
  }),
  z.object({
    type: z.literal('ws:terminal.exit'),
    ptyId: z.string().min(1),
    deviceId: z.string().min(1),
    exitCode: z.number().int(),
  }),
]);
export type WsClientMessage = z.infer<typeof WsClientMessageSchema>;
