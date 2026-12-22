import { z } from 'zod';

/* ==========================================================================
 * 1. Vendors, Models, Pricing, Performance & Quotas
 * ========================================================================== */

export const VendorSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
});
export type Vendor = z.infer<typeof VendorSchema>;

export const ReasoningEffortSchema = z.enum(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;

export const ModelDefinitionSchema = z.object({
  id: z.string().min(1),
  vendor: z.string().min(1),
  name: z.string().min(1),
  note: z.string(),
  cliModelId: z.string().optional(),
  contextWindow: z.number().int().positive().optional(),
  source: z.string().optional(),
  supportedEfforts: z.array(ReasoningEffortSchema).optional(),
});
export type ModelDefinition = z.infer<typeof ModelDefinitionSchema>;

export const ModelPriceSchema = z.object({
  modelId: z.string().min(1),
  inputPerM: z.number().nonnegative(),
  cacheReadPerM: z.number().nonnegative(),
  outputPerM: z.number().nonnegative(),
});
export type ModelPrice = z.infer<typeof ModelPriceSchema>;

export const ModelPerfSchema = z.object({
  modelId: z.string().min(1),
  ttftBaseSec: z.number().nonnegative(),
  ttftRangeSec: z.number().nonnegative(),
  tpsBase: z.number().nonnegative(),
  tpsRange: z.number().nonnegative(),
  cacheBase: z.number().min(0).max(1),
  cacheRange: z.number().min(0).max(1),
});
export type ModelPerf = z.infer<typeof ModelPerfSchema>;

export const QuotaSubscriptionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  used: z.number().min(0).max(1),
  reset: z.string(),
  week: z.number().min(0).max(1),
  fee: z.number().nonnegative(),
});
export type QuotaSubscription = z.infer<typeof QuotaSubscriptionSchema>;

/* ==========================================================================
 * 2. Projects, Channels & Bot Configurations
 * ========================================================================== */

export const ProjectFeatureSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
});
export type ProjectFeature = z.infer<typeof ProjectFeatureSchema>;

export const ProjectFrameSchema = z.enum(['phone', 'web', 'desktop']);
export type ProjectFrame = z.infer<typeof ProjectFrameSchema>;

export const ProjectSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  repo: z.string().nullable(),
  localPath: z.string().nullable().optional(),
  ds: z.string().nullable(),
  frame: ProjectFrameSchema,
  features: z.array(ProjectFeatureSchema),
});
export type Project = z.infer<typeof ProjectSchema>;

export const ChannelKindSchema = z.enum(['bot', 'ch']);
export type ChannelKind = z.infer<typeof ChannelKindSchema>;

export const ChannelSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: ChannelKindSchema,
  project: z.string().optional(),
  time: z.string(),
  preview: z.string(),
  unread: z.number().int().nonnegative(),
  archived: z.boolean().optional(),
  muted: z.boolean().optional(),
});
export type Channel = z.infer<typeof ChannelSchema>;

export const BotColorSchema = z.enum(['blue', 'green', 'purple', 'orange', 'pink', 'gray']);
export type BotColor = z.infer<typeof BotColorSchema>;

export const BotToneSchema = z.enum(['brief', 'detail']);
export type BotTone = z.infer<typeof BotToneSchema>;

export const BotReportStyleSchema = z.enum(['result', 'key', 'step']);
export type BotReportStyle = z.infer<typeof BotReportStyleSchema>;

export const BotMemoryKindSchema = z.enum(['pref', 'proj', 'decide']);
export type BotMemoryKind = z.infer<typeof BotMemoryKindSchema>;

export const BotMemoryItemSchema = z.object({
  id: z.string().min(1),
  kind: BotMemoryKindSchema,
  text: z.string().min(1),
  meta: z.string(),
});
export type BotMemoryItem = z.infer<typeof BotMemoryItemSchema>;

export const BotPresetSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  rules: z.array(z.string()),
});
export type BotPreset = z.infer<typeof BotPresetSchema>;

export const BotWorkStyleSchema = z.object({
  report: BotReportStyleSchema,
  tone: BotToneSchema,
  model: z.string(),
});
export type BotWorkStyle = z.infer<typeof BotWorkStyleSchema>;

export const BotContextPolicySchema = z.object({
  alwaysIncludeRules: z.boolean().default(true),
  alwaysIncludePrefsAndDecisions: z.boolean().default(true),
  fetchProjectMemoryOnDemand: z.boolean().default(true),
  isolateOtherProjects: z.boolean().default(true),
});
export type BotContextPolicy = z.infer<typeof BotContextPolicySchema>;

export const BotConfigSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  color: BotColorSchema,
  workStyle: BotWorkStyleSchema,
  context: BotContextPolicySchema,
  presets: z.array(z.string()),
  rules: z.array(z.string()),
  memories: z.array(BotMemoryItemSchema),
});
export type BotConfig = z.infer<typeof BotConfigSchema>;

/* ==========================================================================
 * 3. Chat Messages & Attachments
 * ========================================================================== */

export const MessageAttachmentSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['image', 'file']),
  name: z.string().min(1),
  mimeType: z.string().min(1),
  size: z.number().int().nonnegative(),
  url: z.string().min(1),
  path: z.string().optional(),
});
export type MessageAttachment = z.infer<typeof MessageAttachmentSchema>;

export const ChatTaskStepStatusSchema = z.enum(['done', 'run', 'wait', 'todo']);
export type ChatTaskStepStatus = z.infer<typeof ChatTaskStepStatusSchema>;

export const ChatTaskStepSchema = z.object({
  text: z.string(),
  status: ChatTaskStepStatusSchema,
});
export type ChatTaskStep = z.infer<typeof ChatTaskStepSchema>;

export const ChatMessageSchema = z.discriminatedUnion('k', [
  z.object({
    id: z.string().min(1),
    k: z.literal('day'),
    text: z.string(),
  }),
  z.object({
    id: z.string().min(1),
    k: z.literal('user'),
    time: z.string(),
    text: z.string(),
    attachments: z.array(MessageAttachmentSchema).optional(),
  }),
  z.object({
    id: z.string().min(1),
    k: z.literal('bot'),
    time: z.string(),
    text: z.string(),
  }),
  z.object({
    id: z.string().min(1),
    k: z.literal('dispatch'),
    task: z.string(),
    quote: z.string(),
    time: z.string().optional(),
  }),
  z.object({
    id: z.string().min(1),
    k: z.literal('task'),
    task: z.string(),
    steps: z.array(ChatTaskStepSchema),
    time: z.string().optional(),
  }),
  z.object({
    id: z.string().min(1),
    k: z.literal('approval'),
    approvalId: z.string(),
    task: z.string(),
    title: z.string(),
    body: z.string(),
    time: z.string().optional(),
  }),
  z.object({
    id: z.string().min(1),
    k: z.literal('fork'),
    task: z.string(),
    text: z.string(),
    time: z.string().optional(),
  }),
  z.object({
    id: z.string().min(1),
    k: z.literal('schedule'),
    scheduleId: z.string(),
    time: z.string().optional(),
  }),
]);
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

/* ==========================================================================
 * 4. Threads, Dispatch Briefs, Timelines, Sessions & Transcripts
 * ========================================================================== */

export const ThreadStatusSchema = z.enum(['run', 'wait', 'done', 'fail', 'pause']);
export type ThreadStatus = z.infer<typeof ThreadStatusSchema>;

export const ThreadSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  channel: z.string().min(1),
  project: z.string().optional(),
  status: ThreadStatusSchema,
  model: z.string().min(1),
  device: z.string().min(1),
  progress: z.number().min(0).max(1),
  tokens: z.string(),
  cache: z.string(),
  started: z.string(),
  branch: z.string().optional(),
  pr: z.number().int().positive().optional(),
  sessions: z.array(z.string()),
  direct: z.string().optional(),
  archived: z.boolean().optional(),
});
export type Thread = z.infer<typeof ThreadSchema>;

export const DispatchBriefSchema = z.object({
  taskId: z.string().min(1),
  quote: z.string().optional(),
  reason: z.string(),
  summary: z.array(z.string()),
});
export type DispatchBrief = z.infer<typeof DispatchBriefSchema>;

export const TimelineItemSchema = z.object({
  id: z.string().min(1),
  time: z.string(),
  icon: z.string().optional(),
  title: z.string().optional(),
  session: z.string().optional(),
  tools: z.number().int().nonnegative().optional(),
  link: z
    .object({
      label: z.string(),
      href: z.string(),
    })
    .optional(),
  code: z.string().optional(),
  ci: z
    .object({
      pr: z.number().int().positive(),
      run: z.number().int().positive(),
    })
    .optional(),
  review: z.number().int().positive().optional(),
  bad: z.boolean().optional(),
  running: z.boolean().optional(),
  ask: z.string().optional(),
});
export type TimelineItem = z.infer<typeof TimelineItemSchema>;

export const SessionStatusSchema = z.enum(['run', 'wait', 'done', 'fail', 'pause']);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const SessionViewModeSchema = z.enum(['auto', 'io', 'full']);
export type SessionViewMode = z.infer<typeof SessionViewModeSchema>;

export const DeviceCliProviderSchema = z.enum(['claude', 'codex', 'antigravity', 'acp']);
export type DeviceCliProvider = z.infer<typeof DeviceCliProviderSchema>;

export const SessionSchema = z.object({
  id: z.string().min(1),
  thread: z.string().optional(),
  title: z.string().min(1),
  model: z.string().min(1),
  device: z.string().min(1),
  status: SessionStatusSchema,
  time: z.string(),
  state: z.string(),
  unread: z.boolean().optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  cliProvider: DeviceCliProviderSchema.optional(),
  sandbox: z.enum(['none', 'workspace-write', 'read-only', 'danger-full-access']).optional(),
  viewMode: SessionViewModeSchema.optional(),
  effort: ReasoningEffortSchema.optional(),
  providerSessionId: z.string().optional(),
  cwd: z.string().optional(),
  /** Commit its own copy of the code started from; set once that copy exists */
  baseCommit: z.string().optional(),
});
export type Session = z.infer<typeof SessionSchema>;

export const DiffLineKindSchema = z.enum(['add', 'del', 'ctx']);
export type DiffLineKind = z.infer<typeof DiffLineKindSchema>;

export const DiffLineSchema = z.object({
  kind: DiffLineKindSchema,
  line: z.union([z.number().int(), z.string()]),
  code: z.string(),
});
export type DiffLine = z.infer<typeof DiffLineSchema>;

export const PlanStepStatusSchema = z.enum(['done', 'run', 'todo']);
export type PlanStepStatus = z.infer<typeof PlanStepStatusSchema>;

export const PlanStepSchema = z.object({
  text: z.string(),
  status: PlanStepStatusSchema,
});
export type PlanStep = z.infer<typeof PlanStepSchema>;

export const TranscriptItemSchema = z.discriminatedUnion('k', [
  z.object({
    id: z.string().min(1),
    k: z.literal('user'),
    text: z.string(),
    via: z.boolean().optional(),
    attachments: z.array(MessageAttachmentSchema).optional(),
    ts: z.string().optional(),
  }),
  z.object({
    id: z.string().min(1),
    k: z.literal('brief'),
    task: z.string().min(1),
    ts: z.string().optional(),
  }),
  z.object({
    id: z.string().min(1),
    k: z.literal('think'),
    secs: z.number().nonnegative(),
    text: z.string(),
    redacted: z.boolean().optional(),
    ts: z.string().optional(),
  }),
  z.object({
    id: z.string().min(1),
    k: z.literal('plan'),
    items: z.array(PlanStepSchema),
    ts: z.string().optional(),
  }),
  z.object({
    id: z.string().min(1),
    k: z.literal('tool'),
    verb: z.string(),
    arg: z.string(),
    meta: z.string().optional(),
    out: z.string().optional(),
    diff: z.array(DiffLineSchema).optional(),
    running: z.boolean().optional(),
    ok: z.boolean().optional(),
    ts: z.string().optional(),
  }),
  z.object({
    id: z.string().min(1),
    k: z.literal('diff'),
    file: z.string(),
    meta: z.string().optional(),
    lines: z.array(DiffLineSchema),
    ts: z.string().optional(),
  }),
  z.object({
    id: z.string().min(1),
    k: z.literal('cmd'),
    command: z.string(),
    cwd: z.string().optional(),
    exitCode: z.number().int().optional(),
    out: z.string().optional(),
    running: z.boolean().optional(),
    ts: z.string().optional(),
  }),
  z.object({
    id: z.string().min(1),
    k: z.literal('handoff'),
    text: z.string(),
    fromModel: z.string().optional(),
    toModel: z.string().optional(),
    packetTokens: z.string().optional(),
    packetId: z.string().optional(),
    ts: z.string().optional(),
  }),
  z.object({
    id: z.string().min(1),
    k: z.literal('ask'),
    askId: z.string().min(1),
    ts: z.string().optional(),
  }),
  z.object({
    id: z.string().min(1),
    k: z.literal('assistant'),
    text: z.string(),
    ts: z.string().optional(),
  }),
]);
export type TranscriptItem = z.infer<typeof TranscriptItemSchema>;

/* ==========================================================================
 * 5. Ask Cards & Approval Records
 * ========================================================================== */

export const AskKindSchema = z.enum(['merge', 'login', 'secret', 'decide']);
export type AskKind = z.infer<typeof AskKindSchema>;

export const AskOptionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  note: z.string(),
});
export type AskOption = z.infer<typeof AskOptionSchema>;

export const AskNextStepSchema = z.object({
  icon: z.string(),
  title: z.string(),
  session: z.string().optional(),
  ci: z
    .object({
      pr: z.number().int().positive(),
      run: z.number().int().positive(),
    })
    .optional(),
  review: z.number().int().positive().optional(),
  running: z.boolean().optional(),
});
export type AskNextStep = z.infer<typeof AskNextStepSchema>;

export const AskCardSchema = z.object({
  id: z.string().min(1),
  kind: AskKindSchema,
  task: z.string().min(1),
  session: z.string().min(1),
  time: z.string(),
  title: z.string().min(1),
  doing: z.string(),
  why: z.string(),
  after: z.string(),
  detail: z.string(),
  ci: z.number().int().positive().optional(),
  review: z.number().int().positive().optional(),
  where: z.string().optional(),
  key: z.string().optional(),
  project: z.string().optional(),
  pr: z.number().int().positive().optional(),
  options: z.array(AskOptionSchema).optional(),
  rec: z.string().optional(),
  next: z.array(AskNextStepSchema).optional(),
});
export type AskCard = z.infer<typeof AskCardSchema>;

export const ApprovalStateSchema = z.enum(['pending', 'approved', 'rejected', 'resolved', 'skipped']);
export type ApprovalState = z.infer<typeof ApprovalStateSchema>;

export const ApprovalRecordSchema = z.object({
  id: z.string().min(1),
  askId: z.string().min(1),
  state: ApprovalStateSchema,
  time: z.string().optional(),
  choice: z.string().optional(),
  note: z.string().optional(),
  actor: z.string().optional(),
});
export type ApprovalRecord = z.infer<typeof ApprovalRecordSchema>;

/* ==========================================================================
 * 6. Task Board: Issues, Triage & Schedules
 * ========================================================================== */

export const IssueStatusSchema = z.enum(['review', 'progress', 'todo', 'backlog', 'done', 'canceled']);
export type IssueStatus = z.infer<typeof IssueStatusSchema>;

export const IssuePrioritySchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
]);
export type IssuePriority = z.infer<typeof IssuePrioritySchema>;

export const IssueLabelDefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  color: z.string().min(1),
});
export type IssueLabelDef = z.infer<typeof IssueLabelDefSchema>;

export const IssueSubtaskSchema = z.object({
  text: z.string(),
  done: z.boolean(),
});
export type IssueSubtask = z.infer<typeof IssueSubtaskSchema>;

export const IssueCommentSchema = z.object({
  id: z.string(),
  author: z.string(),
  time: z.string(),
  text: z.string(),
});
export type IssueComment = z.infer<typeof IssueCommentSchema>;

export const IssueSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  project: z.string().min(1),
  status: IssueStatusSchema,
  pri: IssuePrioritySchema,
  who: z.string().nullable(),
  labels: z.array(z.string()),
  created: z.string(),
  updated: z.string(),
  from: z.string(),
  thread: z.string().optional(),
  pr: z.number().int().positive().optional(),
  proto: z.string().optional(),
  desc: z.string().optional(),
  subs: z.array(IssueSubtaskSchema).optional(),
  comments: z.array(IssueCommentSchema).optional(),
});
export type Issue = z.infer<typeof IssueSchema>;

export const TriageDraftSchema = z.object({
  title: z.string().min(1),
  project: z.string().min(1),
  pri: IssuePrioritySchema,
  labels: z.array(z.string()),
  dup: z.string().optional(),
  desc: z.string(),
  subs: z.array(z.string()),
});
export type TriageDraft = z.infer<typeof TriageDraftSchema>;

export const TriageItemSchema = z.object({
  id: z.string().min(1),
  raw: z.string(),
  source: z.string(),
  draft: TriageDraftSchema,
});
export type TriageItem = z.infer<typeof TriageItemSchema>;

export const ScheduleFreqSchema = z.enum(['daily', 'weekdays', 'weekly', 'every', 'once']);
export type ScheduleFreq = z.infer<typeof ScheduleFreqSchema>;

export const ScheduleNotifySchema = z.enum(['found', 'always', 'change', 'fail']);
export type ScheduleNotify = z.infer<typeof ScheduleNotifySchema>;

export const ScheduleUntilSchema = z.enum(['never', 'goal']);
export type ScheduleUntil = z.infer<typeof ScheduleUntilSchema>;

export const ScheduleRunStatusSchema = z.enum(['ok', 'fail', 'run', 'skip']);
export type ScheduleRunStatus = z.infer<typeof ScheduleRunStatusSchema>;

export const ScheduleRunSchema = z.object({
  id: z.string().min(1),
  time: z.string(),
  st: ScheduleRunStatusSchema,
  sum: z.string(),
  thread: z.string().optional(),
});
export type ScheduleRun = z.infer<typeof ScheduleRunSchema>;

export const ScheduleItemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  prompt: z.string(),
  freq: ScheduleFreqSchema,
  every: z.string().optional(),
  day: z.string().optional(),
  time: z.string(),
  channel: z.string(),
  model: z.string(),
  effort: ReasoningEffortSchema.optional(),
  device: z.string(),
  notify: ScheduleNotifySchema,
  until: ScheduleUntilSchema,
  on: z.boolean(),
  thread: z.string().optional(),
  runs: z.array(ScheduleRunSchema),
});
export type ScheduleItem = z.infer<typeof ScheduleItemSchema>;

/* ==========================================================================
 * 7. CI Runs & Diff Review
 * ========================================================================== */

export const CiCheckStatusSchema = z.enum(['ok', 'fail', 'run', 'wait', 'skip']);
export type CiCheckStatus = z.infer<typeof CiCheckStatusSchema>;

export const CiCheckSchema = z.object({
  name: z.string().min(1),
  status: CiCheckStatusSchema,
  dur: z.string(),
  note: z.string().optional(),
});
export type CiCheck = z.infer<typeof CiCheckSchema>;

export const CiRunResultSchema = z.enum(['ok', 'fail', 'run']);
export type CiRunResult = z.infer<typeof CiRunResultSchema>;

export const CiRunAttemptSchema = z.object({
  n: z.number().int().positive(),
  time: z.string(),
  result: CiRunResultSchema,
  dur: z.string(),
  checks: z.array(CiCheckSchema),
  log: z.string().optional(),
});
export type CiRunAttempt = z.infer<typeof CiRunAttemptSchema>;

export const CiRunSchema = z.object({
  pr: z.number().int().positive(),
  provider: z.string().min(1),
  runs: z.array(CiRunAttemptSchema),
});
export type CiRun = z.infer<typeof CiRunSchema>;

export const ReviewSeveritySchema = z.enum(['P0', 'P1', 'P2', 'P3']);
export type ReviewSeverity = z.infer<typeof ReviewSeveritySchema>;

export const ReviewRiskSchema = z.enum(['low', 'mid', 'high']);
export type ReviewRisk = z.infer<typeof ReviewRiskSchema>;

export const ReviewVerdictSchema = z.enum(['ok', 'block', 'fixing', 'run']);
export type ReviewVerdict = z.infer<typeof ReviewVerdictSchema>;

export const ReviewStateSchema = z.enum(['run', 'done', 'merged']);
export type ReviewState = z.infer<typeof ReviewStateSchema>;

export const ReviewFindingStateSchema = z.enum(['open', 'fixing', 'fixed', 'ignored']);
export type ReviewFindingState = z.infer<typeof ReviewFindingStateSchema>;

export const ReviewDiffSnippetLineSchema = z.object({
  line: z.string(),
  sign: z.enum([' ', '+', '-']),
  code: z.string(),
});
export type ReviewDiffSnippetLine = z.infer<typeof ReviewDiffSnippetLineSchema>;

export const ReviewCommentSchema = z.object({
  id: z.string().min(1),
  sev: ReviewSeveritySchema,
  file: z.string().min(1),
  line: z.number().int().positive(),
  title: z.string().min(1),
  body: z.string(),
  code: z.array(ReviewDiffSnippetLineSchema),
  fix: z.string(),
  state: ReviewFindingStateSchema,
});
export type ReviewComment = z.infer<typeof ReviewCommentSchema>;

export const ReviewFileStatSchema = z.object({
  path: z.string().min(1),
  add: z.number().int().nonnegative(),
  del: z.number().int().nonnegative(),
});
export type ReviewFileStat = z.infer<typeof ReviewFileStatSchema>;

export const ReviewItemSchema = z.object({
  pr: z.number().int().positive(),
  title: z.string().min(1),
  thread: z.string().min(1),
  project: z.string().min(1),
  repo: z.string().min(1),
  branch: z.string().min(1),
  author: z.string().min(1),
  model: z.string().min(1),
  time: z.string(),
  dur: z.string(),
  tokens: z.string(),
  files: z.array(ReviewFileStatSchema),
  add: z.number().int().nonnegative(),
  del: z.number().int().nonnegative(),
  state: ReviewStateSchema,
  verdict: ReviewVerdictSchema.nullable(),
  risk: ReviewRiskSchema.nullable(),
  round: z.number().int().positive(),
  summary: z.string(),
  findings: z.array(ReviewCommentSchema),
});
export type ReviewItem = z.infer<typeof ReviewItemSchema>;

/* ==========================================================================
 * 8. Design Systems & Prototype Workbench
 * ========================================================================== */

export const DesignTokensSchema = z.object({
  primary: z.string(),
  text: z.string(),
  muted: z.string(),
  bg: z.string(),
  field: z.string(),
  danger: z.string(),
  radius: z.number().nonnegative(),
  font: z.string(),
});
export type DesignTokens = z.infer<typeof DesignTokensSchema>;

export const DesignComponentCountSchema = z.object({
  name: z.string().min(1),
  count: z.number().int().nonnegative(),
});
export type DesignComponentCount = z.infer<typeof DesignComponentCountSchema>;

export const DesignSystemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  ver: z.string(),
  platform: z.string(),
  updated: z.string(),
  tokens: DesignTokensSchema,
  comps: z.array(DesignComponentCountSchema),
});
export type DesignSystem = z.infer<typeof DesignSystemSchema>;

export const ProtoNodeTagSchema = z.enum(['add', 'mod', 'del']);
export type ProtoNodeTag = z.infer<typeof ProtoNodeTagSchema>;

export const ProtoPropChangeSchema = z.object({
  prop: z.string(),
  oldVal: z.string(),
  newVal: z.string(),
});
export type ProtoPropChange = z.infer<typeof ProtoPropChangeSchema>;

export interface ProtoNodeOpts {
  t?: string;
  m?: number;
  tag?: ProtoNodeTag;
  gone?: boolean;
  props?: ProtoPropChange[];
  style?: string;
  link?: string;
  on?: boolean;
  at?: number;
  r?: string;
  select?: boolean;
  drift?: boolean;
  radius?: number;
  right?: ProtoNode;
}

export interface ProtoNode {
  type: string;
  arg?: unknown;
  opts?: ProtoNodeOpts;
}

export const ProtoNodeOptsSchema: z.ZodType<ProtoNodeOpts> = z.lazy(() =>
  z.object({
    t: z.string().optional(),
    m: z.number().int().optional(),
    tag: ProtoNodeTagSchema.optional(),
    gone: z.boolean().optional(),
    props: z.array(ProtoPropChangeSchema).optional(),
    style: z.string().optional(),
    link: z.string().optional(),
    on: z.boolean().optional(),
    at: z.number().int().optional(),
    r: z.string().optional(),
    select: z.boolean().optional(),
    drift: z.boolean().optional(),
    radius: z.number().optional(),
    right: ProtoNodeSchema.optional(),
  }),
);

export const ProtoNodeSchema: z.ZodType<ProtoNode> = z.lazy(() =>
  z.object({
    type: z.string().min(1),
    arg: z.unknown().optional(),
    opts: ProtoNodeOptsSchema.optional(),
  }),
);

export const ProtoDiffItemSchema = z.object({
  marker: z.number().int().positive(),
  text: z.string(),
  target: z.string(),
});
export type ProtoDiffItem = z.infer<typeof ProtoDiffItemSchema>;

export const ProtoIssueSchema = z.object({
  id: z.string().min(1),
  text: z.string(),
  target: z.string(),
});
export type ProtoIssue = z.infer<typeof ProtoIssueSchema>;

export const ProtoHistoryItemSchema = z.object({
  ver: z.string(),
  time: z.string(),
  note: z.string(),
});
export type ProtoHistoryItem = z.infer<typeof ProtoHistoryItemSchema>;

export const ProtoPageStateSchema = z.enum(['review', 'new', 'issue', 'gen', 'done']);
export type ProtoPageState = z.infer<typeof ProtoPageStateSchema>;

export const ProtoPageSchema = z.object({
  id: z.string().min(1),
  project: z.string().min(1),
  feature: z.string().min(1),
  name: z.string().min(1),
  ver: z.string(),
  state: ProtoPageStateSchema,
  by: z.string().optional(),
  task: z.string().optional(),
  prev: z.array(ProtoNodeSchema).optional(),
  blocks: z.array(ProtoNodeSchema),
  changes: z.array(ProtoDiffItemSchema).optional(),
  issues: z.array(ProtoIssueSchema).optional(),
  history: z.array(ProtoHistoryItemSchema),
});
export type ProtoPage = z.infer<typeof ProtoPageSchema>;

/* ==========================================================================
 * 9. Devices, Integrations & Usage Logs
 * ========================================================================== */

export const DeviceOsSchema = z.enum(['macos', 'windows', 'linux']);
export type DeviceOs = z.infer<typeof DeviceOsSchema>;

export const DeviceStatusSchema = z.enum(['online', 'sleep', 'offline']);
export type DeviceStatus = z.infer<typeof DeviceStatusSchema>;

export const DeviceRoleSchema = z.enum(['Hub', 'Worker']);
export type DeviceRole = z.infer<typeof DeviceRoleSchema>;

export const DeviceIconSchema = z.enum(['server', 'monitor', 'laptop']);
export type DeviceIcon = z.infer<typeof DeviceIconSchema>;

export const CliAccountProviderSchema = z.enum([
  'claude',
  'codex',
  'antigravity',
  'github',
  'acp',
]);
export type CliAccountProvider = z.infer<typeof CliAccountProviderSchema>;

export const CliAccountStatusSchema = z.object({
  provider: CliAccountProviderSchema,
  cliName: z.string().min(1),
  installed: z.boolean(),
  authenticated: z.boolean(),
  accountLabel: z.string().optional(),
  planTier: z.string().optional(),
  version: z.string().optional(),
  binaryPath: z.string().optional(),
  checkedAt: z.string(),
  error: z.string().optional(),
});
export type CliAccountStatus = z.infer<typeof CliAccountStatusSchema>;

export const DiskVolumeSchema = z.object({
  mount: z.string(),
  label: z.string().optional(),
  usedGb: z.number(),
  totalGb: z.number(),
});
export type DiskVolume = z.infer<typeof DiskVolumeSchema>;

export const DeviceNodeSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  role: DeviceRoleSchema,
  icon: DeviceIconSchema,
  os: DeviceOsSchema,
  osVersion: z.string(),
  arch: z.string(),
  status: DeviceStatusSchema,
  tailscaleIp: z.string(),
  latency: z.string(),
  cpu: z.number().min(0).max(100),
  mem: z.tuple([z.number().nonnegative(), z.number().positive()]),
  disk: z.tuple([z.number().nonnegative(), z.number().positive()]),
  diskVolumes: z.array(DiskVolumeSchema).optional(),
  capabilities: z.array(z.string()),
  tools: z.array(z.string()),
  cliProviders: z.array(DeviceCliProviderSchema),
  cliAccounts: z.array(CliAccountStatusSchema).optional(),
  repos: z.array(z.string()),
  uptime: z.string(),
});
export type DeviceNode = z.infer<typeof DeviceNodeSchema>;

export const IntegrationCategorySchema = z.enum(['code', 'ci', 'mcp', 'hook', 'cli']);
export type IntegrationCategory = z.infer<typeof IntegrationCategorySchema>;

export const IntegrationItemSchema = z.object({
  id: z.string().min(1),
  cat: IntegrationCategorySchema,
  name: z.string().min(1),
  desc: z.string().optional(),
  icon: z.string(),
  where: z.array(z.string()),
  on: z.boolean(),
});
export type IntegrationItem = z.infer<typeof IntegrationItemSchema>;

export const ApprovalLevelSchema = z.enum(['L0', 'L1', 'L2']);
export type ApprovalLevel = z.infer<typeof ApprovalLevelSchema>;

export const UsageRequestLogSchema = z.object({
  id: z.string().min(1),
  time: z.string(),
  session: z.string(),
  model: z.string(),
  input: z.number().int().nonnegative(),
  cache: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
  ok: z.boolean(),
  err: z.string(),
  ttft: z.number().nonnegative(),
  tps: z.number().nonnegative(),
  dur: z.number().nonnegative(),
  cost: z.number().nonnegative(),
});
export type UsageRequestLog = z.infer<typeof UsageRequestLogSchema>;

/* ==========================================================================
 * 10. Benchmarks, Routing, Orchestration Guide & Handoff Packet
 * ========================================================================== */

export const BenchmarkUnitSchema = z.enum(['%', 'Elo']);
export type BenchmarkUnit = z.infer<typeof BenchmarkUnitSchema>;

export const ModelBenchmarkSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  what: z.string(),
  src: z.string(),
  unit: BenchmarkUnitSchema,
  scores: z.record(z.string(), z.number()),
  sourceUrl: z.string().optional(),
  fetchedAt: z.string().optional(),
  verified: z.boolean().optional(),
  cohort: z.string().optional(),
});
export type ModelBenchmark = z.infer<typeof ModelBenchmarkSchema>;

export const BenchmarkDomainSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  benchmarks: z.array(z.string()),
});
export type BenchmarkDomain = z.infer<typeof BenchmarkDomainSchema>;

export const BenchmarkSourceSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
});
export type BenchmarkSource = z.infer<typeof BenchmarkSourceSchema>;

export const RoutingStrategySchema = z.enum(['strongest', 'balanced']);
export type RoutingStrategy = z.infer<typeof RoutingStrategySchema>;

export const RoutingRuleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  strategy: RoutingStrategySchema,
  tolerancePct: z.number().min(0).max(100),
  manualModel: z.string().min(1),
  effort: ReasoningEffortSchema.optional(),
  weights: z.record(z.string(), z.number().nonnegative()),
  typicalTokensK: z.tuple([z.number().positive(), z.number().positive()]),
});
export type RoutingRule = z.infer<typeof RoutingRuleSchema>;

export const OrchestrationGuideSchema = z.object({
  content: z.string(),
  isCustom: z.boolean(),
  updatedAt: z.string().optional(),
});
export type OrchestrationGuide = z.infer<typeof OrchestrationGuideSchema>;

export const HandoffArtifactRoleSchema = z.enum([
  'prototype-spec',
  'api-contract',
  'design-tokens',
  'code',
  'diff',
  'prototype',
]);
export type HandoffArtifactRole = z.infer<typeof HandoffArtifactRoleSchema>;

export const HandoffArtifactSchema = z.object({
  path: z.string().min(1),
  role: HandoffArtifactRoleSchema,
  gitRef: z.string().optional(),
  note: z.string().optional(),
});
export type HandoffArtifact = z.infer<typeof HandoffArtifactSchema>;

export const HandoffFailedAttemptSchema = z.object({
  approach: z.string(),
  reason: z.string(),
});
export type HandoffFailedAttempt = z.infer<typeof HandoffFailedAttemptSchema>;

export const HandoffTurnSchema = z.object({
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  ts: z.string().optional(),
});
export type HandoffTurn = z.infer<typeof HandoffTurnSchema>;

export const HandoffPacketSchema = z.object({
  id: z.string().min(1),
  taskId: z.string().min(1),
  header: z.string(),
  fromModel: z.string().optional(),
  toModel: z.string().optional(),
  tokensEstimate: z.string().optional(),
  taskGoal: z.string(),
  currentPhase: z.string(),
  completedSummary: z.array(z.string()),
  artifacts: z.array(HandoffArtifactSchema),
  lockedDecisions: z.array(z.string()),
  failedAttempts: z.array(HandoffFailedAttemptSchema),
  openQuestions: z.array(z.string()),
  nextObjective: z.string(),
  recentVerbatimTurns: z.array(HandoffTurnSchema).optional(),
});
export type HandoffPacket = z.infer<typeof HandoffPacketSchema>;

/* ==========================================================================
 * 11. Release State, App Settings & Workspace Snapshot
 * ========================================================================== */

export const ReleaseEntrySchema = z.object({
  ver: z.string().min(1),
  date: z.string(),
  prs: z.array(z.number().int().positive()),
  /** Plain-text change list */
  notes: z.array(z.string()),
  /** Original Markdown, for the full view */
  body: z.string().optional(),
});
export type ReleaseEntry = z.infer<typeof ReleaseEntrySchema>;

export const DevBuildInfoSchema = z.object({
  ver: z.string().min(1),
  branch: z.string(),
  device: z.string(),
  port: z.number().int().positive(),
  dataDir: z.string(),
  status: z.enum(['online', 'offline']),
});
export type DevBuildInfo = z.infer<typeof DevBuildInfoSchema>;

export const ReleasePhaseSchema = z
  .enum(['checking', 'downloading', 'installing', 'ready', 'error'])
  .nullable();
export type ReleasePhase = z.infer<typeof ReleasePhaseSchema>;

export const ReleaseStateSchema = z.object({
  currentVersion: z.string().min(1),
  availableVersion: z.string().nullable(),
  phase: ReleasePhaseSchema,
  keptVersions: z.array(z.string()),
  releases: z.array(ReleaseEntrySchema),
  devBuild: DevBuildInfoSchema,
  repo: z.string().optional(),
  lastCheckedAt: z.string().optional(),
  availableTag: z.string().optional(),
  availableUrl: z.string().optional(),
  availableAssetName: z.string().optional(),
  availableAssetSize: z.number().optional(),
  availableDownloadUrl: z.string().optional(),
  availableSha256: z.string().optional(),
  availableHotAssetName: z.string().optional(),
  availableHotAssetSize: z.number().optional(),
  availableHotDownloadUrl: z.string().optional(),
  availableHotSha256: z.string().optional(),
  updateKind: z.enum(['hot', 'full']).nullable().optional(),
  downloadedPath: z.string().optional(),
  downloadProgress: z.number().min(0).max(1).optional(),
  downloadSpeedBps: z.number().nonnegative().nullable().optional(),
  downloadedBytes: z.number().int().nonnegative().nullable().optional(),
  downloadTotalBytes: z.number().int().nonnegative().nullable().optional(),
  activeDownloadSource: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
});
export type ReleaseState = z.infer<typeof ReleaseStateSchema>;

export const AppSettingsSchema = z.object({
  theme: z.enum(['light', 'dark', 'system']),
  font: z.enum(['sans', 'serif']),
  sessView: SessionViewModeSchema,
  lang: z.enum(['简体中文', 'English']),
  mainModel: z.string(),
  mainEffort: ReasoningEffortSchema.optional(),
  /**
   * Models the user explicitly picked. `mainModel` / `review.model` are what is usable right now
   * and may temporarily fall back; these keep the choice so it is restored once available again.
   */
  preferredModels: z
    .object({ main: z.string().optional(), review: z.string().optional() })
    .optional(),
  /** Keep a local usage trace the user can export and send. On unless turned off. */
  trace: z.boolean().optional(),
  handoffMode: z.enum(['packet', 'anchor', 'replay']),
  packetLimit: z.enum(['2K', '3.5K', '5K']),
  autoSwitch: z.boolean(),
  askSwitch: z.boolean(),
  defaultDevice: z.string(),
  xcodeDevice: z.string(),
  androidDevice: z.string(),
  notify: z.object({
    system: z.boolean(),
    mobile: z.boolean(),
    approve: z.boolean(),
    done: z.boolean(),
    fail: z.boolean(),
    every: z.boolean(),
    quiet: z.string(),
    urgent: z.boolean(),
  }),
  quota: z.object({
    warn: z.boolean(),
    pause: z.boolean(),
  }),
  approval: z.object({
    read: ApprovalLevelSchema,
    commit: ApprovalLevelSchema,
    push: ApprovalLevelSchema,
    draft: ApprovalLevelSchema,
    merge: ApprovalLevelSchema,
    force: ApprovalLevelSchema,
    delete: ApprovalLevelSchema,
    release: ApprovalLevelSchema,
  }),
  review: z.object({
    auto: z.boolean(),
    required: z.boolean(),
    model: z.string(),
    scope: z.enum(['diff', 'diff+sig', 'diff+callers']),
    block: z.enum(['P0', 'P1', 'P2']),
    after: z.enum(['ask', 'fix']),
  }),
  ci: z.object({
    required: z.boolean(),
    autofix: z.boolean(),
    retries: z.number().int().min(1).max(5),
    after: z.enum(['ask', 'draft']),
  }),
  release: z.object({
    auto: z.boolean(),
    idle: z.boolean(),
    channel: z.enum(['stable', 'beta']),
    autoRelease: z.boolean(),
    ask: z.boolean(),
    downloadMirror: z.string().optional(),
  }),
  network: z.object({
    tailscaleDomain: z.string(),
    magicDns: z.boolean(),
    wakeOnTask: z.boolean(),
  }),
  benchmarks: z.object({
    newModelAlert: z.boolean(),
    notifyOnRankChange: z.boolean(),
    updatedAt: z.string(),
    sources: z.record(z.string(), z.boolean()),
  }),
  accounts: z.object({
    claude: z.boolean(),
    codex: z.boolean(),
    antigravity: z.boolean(),
    github: z.boolean(),
  }),
  hiddenAgents: z.array(z.string()).optional(),
  hiddenModels: z.array(z.string()).optional(),
  showDevMetrics: z.boolean(),
});
export type AppSettings = z.infer<typeof AppSettingsSchema>;

export const WorkspaceCountersSchema = z.object({
  nextThread: z.number().int().positive(),
  nextSession: z.number().int().positive(),
  nextIssue: z.number().int().positive(),
});
export type WorkspaceCounters = z.infer<typeof WorkspaceCountersSchema>;

export const WorkspaceModeSchema = z.enum(['empty', 'live']);
export type WorkspaceMode = z.infer<typeof WorkspaceModeSchema>;

export const WorkspaceSnapshotSchema = z.object({
  schemaVersion: z.number().int().positive(),
  mode: WorkspaceModeSchema,
  lastEventSeq: z.number().int().nonnegative(),
  vendors: z.array(VendorSchema),
  models: z.array(ModelDefinitionSchema),
  modelPrices: z.record(z.string(), ModelPriceSchema),
  modelPerf: z.record(z.string(), ModelPerfSchema),
  botPresets: z.array(BotPresetSchema),
  projects: z.array(ProjectSchema),
  channels: z.array(ChannelSchema),
  bots: z.record(z.string(), BotConfigSchema),
  chatMessages: z.record(z.string(), z.array(ChatMessageSchema)),
  threads: z.array(ThreadSchema),
  dispatchBriefs: z.record(z.string(), DispatchBriefSchema),
  timelines: z.record(z.string(), z.array(TimelineItemSchema)),
  sessions: z.array(SessionSchema),
  transcripts: z.record(z.string(), z.array(TranscriptItemSchema)),
  asks: z.array(AskCardSchema),
  approvals: z.record(z.string(), ApprovalRecordSchema),
  handoffs: z.record(z.string(), HandoffPacketSchema),
  issues: z.array(IssueSchema),
  issueLabels: z.record(z.string(), IssueLabelDefSchema),
  triage: z.array(TriageItemSchema),
  schedules: z.array(ScheduleItemSchema),
  ciRuns: z.record(z.string(), CiRunSchema),
  reviews: z.record(z.string(), ReviewItemSchema),
  designSystems: z.array(DesignSystemSchema),
  protoPages: z.array(ProtoPageSchema),
  devices: z.array(DeviceNodeSchema),
  cliAccounts: z.array(CliAccountStatusSchema).optional(),
  integrations: z.array(IntegrationItemSchema),
  quotas: z.array(QuotaSubscriptionSchema),
  hourlyTokensK: z.array(z.number().nonnegative()),
  usageLogs: z.array(UsageRequestLogSchema),
  benchmarks: z.record(z.string(), ModelBenchmarkSchema),
  benchmarkDomains: z.array(BenchmarkDomainSchema),
  benchmarkSources: z.array(BenchmarkSourceSchema),
  routingRules: z.record(z.string(), RoutingRuleSchema),
  orchestrationGuide: OrchestrationGuideSchema,
  release: ReleaseStateSchema,
  settings: AppSettingsSchema,
  counters: WorkspaceCountersSchema,
});
export type WorkspaceSnapshot = z.infer<typeof WorkspaceSnapshotSchema>;
