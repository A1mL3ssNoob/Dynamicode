import {
  DEFAULT_ORCHESTRATION_GUIDE,
  upgradeRoutingWeights,
  calculateRequestCost,
  createInitialWorkspaceState,
  type AppSettings,
  type ApprovalRecord,
  type ApprovalState,
  type AskCard,
  type BotColor,
  type BotConfig,
  type BotMemoryItem,
  type BotMemoryKind,
  type BotReportStyle,
  type BotTone,
  type CanonicalEvent,
  type Channel,
  type ChatMessage,
  type CiCheck,
  type CiRun,
  type CiRunAttempt,
  type CiRunResult,
  type CliAccountStatus,
  type DesignSystem,
  type DesignTokens,
  type DeviceCliProvider,
  type DeviceNode,
  type DiskVolume,
  type DispatchBrief,
  type HandoffPacket,
  type IntegrationCategory,
  type IntegrationItem,
  type Issue,
  type IssueComment,
  type IssuePriority,
  type IssueStatus,
  type IssueSubtask,
  type MessageAttachment,
  type ModelBenchmark,
  type ModelDefinition,
  type ModelPrice,
  type Project,
  type ProjectFeature,
  type ProjectFrame,
  type ProtoDiffItem,
  type ProtoHistoryItem,
  type ProtoIssue,
  type ProtoNode,
  type ProtoPage,
  type ProtoPageState,
  type ReasoningEffort,
  type ReleaseEntry,
  type ReleasePhase,
  type ReviewComment,
  type ReviewFindingState,
  type ReviewItem,
  type ReviewRisk,
  type ReviewVerdict,
  type RoutingRule,
  type RoutingStrategy,
  type ScheduleFreq,
  type ScheduleItem,
  type ScheduleNotify,
  type ScheduleRun,
  type ScheduleRunStatus,
  type ScheduleUntil,
  type Session,
  type SessionStatus,
  type SessionViewMode,
  type Thread,
  type ThreadStatus,
  type TimelineItem,
  type TranscriptItem,
  type TriageItem,
  type UsageRequestLog,
  type Vendor,
  type WorkspaceMode,
  type WorkspaceSnapshot,
} from '@dynamic/protocol';
import {
  applyModelRemapsToSnapshot,
  matchModelByStrippedBaseName,
  sanitizeCatalogModels,
} from './catalog-sanitize.js';

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === 'string');
}

/**
 * Deterministically formats an ISO timestamp into HH:MM (UTC) so replay never
 * depends on wall-clock time or local machine timezone.
 */
function deterministicShortTime(isoTs: string): string {
  const match = /T(\d{2}:\d{2})/.exec(isoTs);
  if (match) return match[1];
  return isoTs.slice(0, 16);
}

function deterministicHmsTime(isoTs: string): string {
  const match = /T(\d{2}:\d{2}:\d{2})/.exec(isoTs);
  if (match) return match[1];
  return '00:00:00';
}

function deterministicHour(isoTs: string): number | null {
  const match = /T(\d{2}):/.exec(isoTs);
  if (!match) return null;
  const h = Number(match[1]);
  return Number.isInteger(h) && h >= 0 && h <= 23 ? h : null;
}

function extractNumericSuffix(id: string, prefix: string): number | null {
  if (!id.startsWith(prefix)) return null;
  const num = Number(id.slice(prefix.length));
  return Number.isInteger(num) && num > 0 ? num : null;
}

function deepMergePlain<T extends Record<string, unknown>>(
  target: T,
  patch: Record<string, unknown>,
): T {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const existing = target[key];
    if (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      existing !== null &&
      typeof existing === 'object' &&
      !Array.isArray(existing)
    ) {
      deepMergePlain(existing as Record<string, unknown>, value as Record<string, unknown>);
    } else {
      (target as Record<string, unknown>)[key] = structuredClone(value);
    }
  }
  return target;
}

function defaultBotForChannel(id: string, name: string): BotConfig {
  return {
    id,
    name: name.endsWith('Bot') ? name : `${name} Bot`,
    color: 'blue',
    workStyle: {
      report: 'key',
      tone: 'brief',
      model: 'auto',
    },
    context: {
      alwaysIncludeRules: true,
      alwaysIncludePrefsAndDecisions: true,
      fetchProjectMemoryOnDemand: true,
      isolateOtherProjects: id !== 'main',
    },
    presets: [],
    rules: [],
    memories: [],
  };
}

function deriveChatPreview(msg: ChatMessage): string {
  switch (msg.k) {
    case 'user': {
      if (msg.text.trim() === '' && Array.isArray(msg.attachments) && msg.attachments.length > 0) {
        if (msg.attachments.some((a) => a.kind === 'image')) {
          return '[图片]';
        }
        return `[附件] ${msg.attachments[0].name}`;
      }
      return msg.text;
    }
    case 'bot':
    case 'day':
    case 'fork':
      return msg.text;
    case 'dispatch':
      return msg.quote;
    case 'approval':
      return msg.title;
    case 'task': {
      const done = msg.steps.filter((s) => s.status === 'done').length;
      return `${msg.task} 进行到 ${done} / ${msg.steps.length}`;
    }
    case 'schedule':
      return `定时任务 ${msg.scheduleId}`;
  }
}

function normalizeChatMessage(event: CanonicalEvent): ChatMessage {
  const payload = asRecord(event.payload);
  if (payload.message && typeof payload.message === 'object') {
    const raw = structuredClone(asRecord(payload.message));
    const msg = {
      ...raw,
      id: asString(raw.id) ?? `m-${event.seq}-${event.id}`,
    } as Record<string, unknown>;
    if (msg.k === 'user') {
      const rawAtts = Array.isArray(raw.attachments)
        ? raw.attachments
        : Array.isArray(payload.attachments)
          ? payload.attachments
          : undefined;
      if (rawAtts && rawAtts.length > 0) {
        msg.attachments = structuredClone(rawAtts as MessageAttachment[]);
      } else {
        delete msg.attachments;
      }
    }
    return msg as ChatMessage;
  }

  const k = asString(payload.k) ?? (event.actor.kind === 'user' ? 'user' : 'bot');
  const id = asString(payload.id) ?? `m-${event.seq}-${event.id}`;
  const time = asString(payload.time) ?? deterministicShortTime(event.ts);

  switch (k) {
    case 'day':
      return { id, k: 'day', text: asString(payload.text) ?? '今天' };
    case 'user': {
      const attachments =
        Array.isArray(payload.attachments) && payload.attachments.length > 0
          ? structuredClone(payload.attachments as MessageAttachment[])
          : undefined;
      return {
        id,
        k: 'user',
        time,
        text: asString(payload.text) ?? '',
        ...(attachments ? { attachments } : {}),
      };
    }
    case 'bot':
      return { id, k: 'bot', time, text: asString(payload.text) ?? '' };
    case 'dispatch':
      return {
        id,
        k: 'dispatch',
        task: asString(payload.task) ?? '',
        quote: asString(payload.quote) ?? asString(payload.text) ?? '',
        time,
      };
    case 'task':
      return {
        id,
        k: 'task',
        task: asString(payload.task) ?? '',
        steps: Array.isArray(payload.steps) ? (payload.steps as ChatMessage & { k: 'task' } extends { steps: infer S } ? S : never) : [],
        time,
      };
    case 'approval':
      return {
        id,
        k: 'approval',
        approvalId: asString(payload.approvalId) ?? '',
        task: asString(payload.task) ?? '',
        title: asString(payload.title) ?? '',
        body: asString(payload.body) ?? '',
        time,
      };
    case 'fork':
      return {
        id,
        k: 'fork',
        task: asString(payload.task) ?? '',
        text: asString(payload.text) ?? '',
        time,
      };
    case 'schedule':
      return {
        id,
        k: 'schedule',
        scheduleId: asString(payload.scheduleId) ?? '',
        time,
      };
    default:
      return { id, k: 'bot', time, text: asString(payload.text) ?? '' };
  }
}

function resolveApprovalState(payload: Record<string, unknown>): ApprovalState {
  const rawState = asString(payload.state) ?? asString(payload.decision);
  switch (rawState) {
    case 'approve':
    case 'approved':
      return 'approved';
    case 'reject':
    case 'rejected':
      return 'rejected';
    case 'skip':
    case 'skipped':
      return 'skipped';
    case 'pending':
      return 'pending';
    case 'decide':
    case 'login':
    case 'secret':
    case 'resolved':
    default:
      return 'resolved';
  }
}

function cleanNodeDrift(node: ProtoNode, target?: string): ProtoNode {
  const cloned = structuredClone(node);
  if (cloned.opts) {
    const matches = !target || cloned.opts.t === target;
    if (matches) {
      delete cloned.opts.drift;
      delete cloned.opts.radius;
      delete cloned.opts.m;
    }
    if (cloned.opts.right) {
      cloned.opts.right = cleanNodeDrift(cloned.opts.right, target);
    }
  }
  return cloned;
}

function cleanNodeDiffTags(node: ProtoNode): ProtoNode {
  const cloned = structuredClone(node);
  if (cloned.opts) {
    delete cloned.opts.tag;
    delete cloned.opts.m;
    delete cloned.opts.props;
    if (cloned.opts.right) {
      cloned.opts.right = cleanNodeDiffTags(cloned.opts.right);
    }
  }
  return cloned;
}

interface DetectedAccounts {
  claude: boolean;
  codex: boolean;
  antigravity: boolean;
  github: boolean;
}

const VALID_CLI_PROVIDERS = new Set<string>(['claude', 'codex', 'antigravity', 'acp']);
const VALID_CLI_ACCOUNT_PROVIDERS = new Set<string>([
  'claude',
  'codex',
  'antigravity',
  'github',
  'acp',
]);
const VALID_REASONING_EFFORTS = new Set<string>([
  'none',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

function sanitizeCliProvider(value: unknown): DeviceCliProvider | undefined {
  return typeof value === 'string' && VALID_CLI_PROVIDERS.has(value)
    ? (value as DeviceCliProvider)
    : undefined;
}

function sanitizeCliProviders(value: unknown): DeviceCliProvider[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter(
    (item): item is DeviceCliProvider =>
      typeof item === 'string' && VALID_CLI_PROVIDERS.has(item),
  );
}

function sanitizeCliAccounts(value: unknown): CliAccountStatus[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .filter(
      (item): item is CliAccountStatus =>
        Boolean(item) &&
        typeof item === 'object' &&
        VALID_CLI_ACCOUNT_PROVIDERS.has(String((item as Record<string, unknown>).provider)),
    )
    .map((item) => structuredClone(item));
}

function sanitizeReasoningEffort(value: unknown): ReasoningEffort | undefined {
  return typeof value === 'string' && VALID_REASONING_EFFORTS.has(value)
    ? (value as ReasoningEffort)
    : undefined;
}

function sanitizeDiskVolumes(value: unknown): DiskVolume[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: DiskVolume[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const mount = asString(rec.mount);
    const usedGb = asNumber(rec.usedGb);
    const totalGb = asNumber(rec.totalGb);
    if (mount !== undefined && usedGb !== undefined && totalGb !== undefined) {
      const vol: DiskVolume = { mount, usedGb, totalGb };
      const label = asString(rec.label);
      if (label !== undefined) vol.label = label;
      out.push(vol);
    }
  }
  return out;
}

function aggregateOnlineCliAccounts(devices: readonly DeviceNode[]): CliAccountStatus[] {
  const byProvider = new Map<CliAccountStatus['provider'], CliAccountStatus>();
  for (const device of devices) {
    if (device.status !== 'online' || !Array.isArray(device.cliAccounts)) continue;
    for (const acc of device.cliAccounts) {
      if (!VALID_CLI_ACCOUNT_PROVIDERS.has(acc.provider)) continue;
      const existing = byProvider.get(acc.provider);
      if (!existing) {
        byProvider.set(acc.provider, structuredClone(acc));
      } else if (acc.authenticated && !existing.authenticated) {
        byProvider.set(acc.provider, structuredClone(acc));
      } else if (acc.installed && !existing.installed && !existing.authenticated) {
        byProvider.set(acc.provider, structuredClone(acc));
      }
    }
  }
  return Array.from(byProvider.values());
}

function detectOnlineAccounts(devices: readonly DeviceNode[]): DetectedAccounts {
  const online = devices.filter((d) => d.status === 'online');
  const anyHasCliAccounts = online.some(
    (d) => Array.isArray(d.cliAccounts) && d.cliAccounts.length > 0,
  );
  if (anyHasCliAccounts) {
    const accounts = online.flatMap((d) => d.cliAccounts ?? []);
    return {
      claude: accounts.some((a) => a.provider === 'claude' && a.authenticated === true),
      codex: accounts.some((a) => a.provider === 'codex' && a.authenticated === true),
      antigravity: accounts.some((a) => a.provider === 'antigravity' && a.authenticated === true),
      github: accounts.some((a) => a.provider === 'github' && a.authenticated === true),
    };
  }
  return {
    claude: online.some((d) => Array.isArray(d.cliProviders) && d.cliProviders.includes('claude')),
    codex: online.some((d) => Array.isArray(d.cliProviders) && d.cliProviders.includes('codex')),
    antigravity: online.some(
      (d) => Array.isArray(d.cliProviders) && d.cliProviders.includes('antigravity'),
    ),
    github: online.some((d) => Array.isArray(d.tools) && d.tools.includes('gh')),
  };
}

function syncAccountsFromDevices(
  state: WorkspaceSnapshot,
  before: DetectedAccounts,
  forceEnableInstalled: boolean,
): void {
  const online = state.devices.filter((d) => d.status === 'online');
  const aggregated = aggregateOnlineCliAccounts(state.devices);
  if (aggregated.length > 0) {
    state.cliAccounts = aggregated;
  } else if (online.length === 0) {
    state.cliAccounts = [];
  }

  const after = detectOnlineAccounts(state.devices);
  const keys: Array<keyof DetectedAccounts> = ['claude', 'codex', 'antigravity', 'github'];
  for (const key of keys) {
    if (!after[key]) {
      state.settings.accounts[key] = false;
    } else if (forceEnableInstalled || !before[key]) {
      state.settings.accounts[key] = true;
    }
  }
}

const MAX_USAGE_LOGS = 2000;

function resolveModelAgentProvider(model: ModelDefinition): string | null {
  if (model.vendor === 'anthropic') return 'claude';
  if (model.vendor === 'openai') return 'codex';
  if (model.vendor === 'antigravity') return 'antigravity';
  if (model.id.startsWith('antigravity/')) return 'antigravity';
  if (model.id.startsWith('anthropic/')) return 'claude';
  if (model.id.startsWith('openai/')) return 'codex';
  return null;
}

/** Models explicitly chosen in a `setting.updated` patch. */
export function pickPreferredModels(
  patch: Record<string, unknown>,
): NonNullable<WorkspaceSnapshot['settings']['preferredModels']> {
  const main = asString(patch.mainModel);
  const review =
    patch.review && typeof patch.review === 'object'
      ? asString((patch.review as Record<string, unknown>).model)
      : undefined;
  return {
    ...(main ? { main } : {}),
    ...(review ? { review } : {}),
  };
}

function reconcileSelectedModels(state: WorkspaceSnapshot): void {
  const hiddenAgents = new Set(state.settings.hiddenAgents ?? []);
  const hiddenModels = new Set(state.settings.hiddenModels ?? []);
  const cliAccounts = Array.isArray(state.cliAccounts) ? state.cliAccounts : [];
  const hasCliAccounts = cliAccounts.length > 0;
  const authenticatedAgents = new Set<string>(
    cliAccounts.filter((a) => a.authenticated === true).map((a) => a.provider),
  );

  const eligibleModels = state.models.filter((model) => {
    if (hiddenModels.has(model.id)) return false;
    const provider = resolveModelAgentProvider(model);
    if (provider && hiddenAgents.has(provider)) return false;
    if (hasCliAccounts && provider && !authenticatedAgents.has(provider)) {
      return false;
    }
    return true;
  });

  const validModelIds = new Set(eligibleModels.map((m) => m.id));
  const fallbackModel = eligibleModels[0]?.id ?? '';

  // An explicit user choice always wins as soon as it is available. When its provider is only
  // temporarily missing (slow CLI start, logged out), the fallback below is used meanwhile
  // but the choice itself is kept.
  const preferred = state.settings.preferredModels;
  const resolvePreferred = (
    id: string | undefined,
  ): { id: string; inferredEffort?: ReasoningEffort } | undefined => {
    if (!id) return undefined;
    if (validModelIds.has(id)) return { id };
    if (state.models.some((m) => m.id === id)) return undefined;
    const matched = matchModelByStrippedBaseName(id, eligibleModels);
    return matched && { id: matched.model.id, inferredEffort: matched.inferredEffort };
  };
  const preferredMain = resolvePreferred(preferred?.main);
  if (preferredMain && preferredMain.id !== state.settings.mainModel) {
    state.settings.mainModel = preferredMain.id;
    if (preferredMain.inferredEffort) state.settings.mainEffort = preferredMain.inferredEffort;
  }
  const preferredReview = resolvePreferred(preferred?.review);
  if (preferredReview) state.settings.review.model = preferredReview.id;

  if (!state.settings.mainModel || !validModelIds.has(state.settings.mainModel)) {
    const matched = state.settings.mainModel
      ? matchModelByStrippedBaseName(state.settings.mainModel, eligibleModels)
      : undefined;
    if (matched) {
      state.settings.mainModel = matched.model.id;
      if (matched.inferredEffort) {
        state.settings.mainEffort = matched.inferredEffort;
      }
    } else {
      state.settings.mainModel = fallbackModel;
    }
  }
  const mainBot = state.bots.main;
  if (mainBot && (!mainBot.workStyle.model || !validModelIds.has(mainBot.workStyle.model))) {
    const matched = mainBot.workStyle.model
      ? matchModelByStrippedBaseName(mainBot.workStyle.model, eligibleModels)
      : undefined;
    mainBot.workStyle.model = matched ? matched.model.id : state.settings.mainModel || fallbackModel;
  }
  if (state.settings.review.model && !validModelIds.has(state.settings.review.model)) {
    const matched = matchModelByStrippedBaseName(state.settings.review.model, eligibleModels);
    state.settings.review.model = matched ? matched.model.id : fallbackModel;
  }
}

function applyEventInPlace(
  state: WorkspaceSnapshot,
  event: CanonicalEvent,
): WorkspaceSnapshot {
  const payload = asRecord(event.payload);
  const shortTime = deterministicShortTime(event.ts);

  switch (event.type) {
    /* ========================================================================
     * Chat
     * ====================================================================== */
    case 'chat.message.created': {
      const channelId = asString(payload.channelId) ?? event.entityId;
      const msg = normalizeChatMessage(event);
      if (!state.chatMessages[channelId]) {
        state.chatMessages[channelId] = [];
      }
      state.chatMessages[channelId].push(msg);

      const channel = state.channels.find((c) => c.id === channelId);
      if (channel) {
        channel.preview = asString(payload.preview) ?? deriveChatPreview(msg);
        channel.time = asString(payload.time) ?? shortTime;
        if (asBoolean(payload.clearUnread) === true) {
          channel.unread = 0;
        } else if (asNumber(payload.unread) !== undefined) {
          channel.unread = Math.max(0, Math.floor(asNumber(payload.unread)!));
        } else if (event.actor.kind !== 'user' && asBoolean(payload.markUnread) !== false) {
          channel.unread += 1;
        }
      }
      break;
    }

    /* ========================================================================
     * Channel
     * ====================================================================== */
    case 'channel.created': {
      const id = asString(payload.id) ?? event.entityId;
      const name = asString(payload.name) ?? id;
      const channel: Channel = {
        id,
        name,
        kind: (asString(payload.kind) as Channel['kind'] | undefined) ?? 'ch',
        project: asString(payload.project),
        time: asString(payload.time) ?? shortTime,
        preview: asString(payload.preview) ?? '频道已创建',
        unread: asNumber(payload.unread) ?? 0,
        archived: asBoolean(payload.archived),
        muted: asBoolean(payload.muted),
      };
      const idx = state.channels.findIndex((c) => c.id === id);
      if (idx >= 0) {
        state.channels[idx] = channel;
      } else {
        state.channels.push(channel);
      }
      if (!state.chatMessages[id]) {
        state.chatMessages[id] = [];
      }
      if (payload.bot && typeof payload.bot === 'object') {
        state.bots[id] = structuredClone(payload.bot as BotConfig);
      } else if (!state.bots[id]) {
        state.bots[id] = defaultBotForChannel(id, name);
      }
      break;
    }

    case 'channel.updated': {
      const channel = state.channels.find((c) => c.id === event.entityId);
      if (channel) {
        const name = asString(payload.name);
        if (name !== undefined) channel.name = name;
        if ('project' in payload) {
          channel.project =
            payload.project === null ? undefined : asString(payload.project);
        }
        const archived = asBoolean(payload.archived);
        if (archived !== undefined) channel.archived = archived;
        const muted = asBoolean(payload.muted);
        if (muted !== undefined) channel.muted = muted;
        const unread = asNumber(payload.unread);
        if (unread !== undefined) channel.unread = Math.max(0, Math.floor(unread));
        const preview = asString(payload.preview);
        if (preview !== undefined) channel.preview = preview;
        const time = asString(payload.time);
        if (time !== undefined) channel.time = time;
      }
      break;
    }

    case 'channel.archived': {
      const channel = state.channels.find((c) => c.id === event.entityId);
      if (channel) {
        channel.archived = asBoolean(payload.archived) ?? true;
      }
      break;
    }

    case 'channel.deleted': {
      if (event.entityId !== 'main') {
        state.channels = state.channels.filter((c) => c.id !== event.entityId);
        delete state.chatMessages[event.entityId];
        delete state.bots[event.entityId];
      }
      break;
    }

    /* ========================================================================
     * Project
     * ====================================================================== */
    case 'project.created': {
      const id = asString(payload.id) ?? event.entityId;
      const project: Project = {
        id,
        name: asString(payload.name) ?? id,
        repo: payload.repo === null ? null : (asString(payload.repo) ?? null),
        ...('localPath' in payload
          ? {
              localPath:
                payload.localPath === null ? null : (asString(payload.localPath) ?? null),
            }
          : {}),
        ds: payload.ds === null ? null : (asString(payload.ds) ?? null),
        frame: (asString(payload.frame) as ProjectFrame | undefined) ?? 'web',
        features: Array.isArray(payload.features)
          ? structuredClone(payload.features as ProjectFeature[])
          : [],
      };
      const idx = state.projects.findIndex((p) => p.id === id);
      if (idx >= 0) {
        state.projects[idx] = project;
      } else {
        state.projects.push(project);
      }
      break;
    }

    case 'project.updated': {
      const project = state.projects.find((p) => p.id === event.entityId);
      if (project) {
        const name = asString(payload.name);
        if (name !== undefined) project.name = name;
        if ('repo' in payload) {
          project.repo = payload.repo === null ? null : (asString(payload.repo) ?? null);
        }
        if ('localPath' in payload) {
          project.localPath =
            payload.localPath === null ? null : (asString(payload.localPath) ?? null);
        }
        if ('ds' in payload) {
          project.ds = payload.ds === null ? null : (asString(payload.ds) ?? null);
        }
        const frame = asString(payload.frame) as ProjectFrame | undefined;
        if (frame !== undefined) project.frame = frame;
        if (Array.isArray(payload.features)) {
          project.features = structuredClone(payload.features as ProjectFeature[]);
        }
        if (payload.addFeature && typeof payload.addFeature === 'object') {
          const feat = payload.addFeature as ProjectFeature;
          if (!project.features.some((f) => f.id === feat.id)) {
            project.features.push({ id: feat.id, name: feat.name });
          }
        }
      }
      break;
    }

    case 'project.deleted': {
      state.projects = state.projects.filter((p) => p.id !== event.entityId);
      break;
    }

    /* ========================================================================
     * Bot
     * ====================================================================== */
    case 'bot.updated': {
      const botId = event.entityId;
      if (!state.bots[botId]) {
        state.bots[botId] = defaultBotForChannel(botId, asString(payload.name) ?? botId);
      }
      const bot = state.bots[botId];
      const name = asString(payload.name);
      if (name !== undefined) bot.name = name;
      const color = asString(payload.color) as BotColor | undefined;
      if (color !== undefined) bot.color = color;

      const workStylePatch = asRecord(payload.workStyle);
      const report = (asString(workStylePatch.report) ?? asString(payload.report)) as
        | BotReportStyle
        | undefined;
      if (report !== undefined) bot.workStyle.report = report;
      const tone = (asString(workStylePatch.tone) ?? asString(payload.tone)) as
        | BotTone
        | undefined;
      if (tone !== undefined) bot.workStyle.tone = tone;
      const model = asString(workStylePatch.model) ?? asString(payload.model);
      if (model !== undefined) bot.workStyle.model = model;

      if (payload.context && typeof payload.context === 'object') {
        deepMergePlain(
          bot.context as unknown as Record<string, unknown>,
          asRecord(payload.context),
        );
      }
      const presets = asStringArray(payload.presets);
      if (presets !== undefined) bot.presets = presets;
      const rules = asStringArray(payload.rules);
      if (rules !== undefined) bot.rules = rules;
      if (Array.isArray(payload.memories)) {
        bot.memories = structuredClone(payload.memories as BotMemoryItem[]);
      }
      break;
    }

    case 'bot.memory.added': {
      const botId = event.entityId;
      if (!state.bots[botId]) {
        state.bots[botId] = defaultBotForChannel(botId, botId);
      }
      const memPayload = payload.memory && typeof payload.memory === 'object'
        ? asRecord(payload.memory)
        : payload;
      const mem: BotMemoryItem = {
        id: asString(memPayload.id) ?? `mem-${botId}-${event.seq}`,
        kind: (asString(memPayload.kind) as BotMemoryKind | undefined) ?? 'pref',
        text: asString(memPayload.text) ?? '',
        meta: asString(memPayload.meta) ?? `${event.actor.name ?? event.actor.id} · ${shortTime}`,
      };
      const idx = state.bots[botId].memories.findIndex((m) => m.id === mem.id);
      if (idx >= 0) {
        state.bots[botId].memories[idx] = mem;
      } else {
        state.bots[botId].memories.push(mem);
      }
      break;
    }

    case 'bot.memory.removed': {
      const bot = state.bots[event.entityId];
      const memoryId = asString(payload.memoryId) ?? asString(payload.id);
      if (bot && memoryId) {
        bot.memories = bot.memories.filter((m) => m.id !== memoryId);
      }
      break;
    }

    /* ========================================================================
     * Thread
     * ====================================================================== */
    case 'thread.created': {
      const raw = payload.thread && typeof payload.thread === 'object'
        ? asRecord(payload.thread)
        : payload;
      const id = asString(raw.id) ?? event.entityId;
      const thread: Thread = {
        id,
        title: asString(raw.title) ?? id,
        channel: asString(raw.channel) ?? 'main',
        project: asString(raw.project),
        status: (asString(raw.status) as ThreadStatus | undefined) ?? 'run',
        model: asString(raw.model) ?? state.settings.mainModel,
        device: asString(raw.device) ?? state.settings.defaultDevice ?? 'local',
        progress: asNumber(raw.progress) ?? 0,
        tokens: asString(raw.tokens) ?? '0',
        cache: asString(raw.cache) ?? '0%',
        started: asString(raw.started) ?? shortTime,
        branch: asString(raw.branch),
        pr: asNumber(raw.pr),
        sessions: asStringArray(raw.sessions) ?? [],
        direct: asString(raw.direct),
        archived: asBoolean(raw.archived),
      };

      const idx = state.threads.findIndex((t) => t.id === id);
      if (idx >= 0) {
        state.threads[idx] = thread;
      } else {
        state.threads.unshift(thread);
      }

      if (!state.timelines[id]) {
        state.timelines[id] = Array.isArray(payload.timeline)
          ? structuredClone(payload.timeline as TimelineItem[])
          : [];
      }
      if (payload.brief && typeof payload.brief === 'object') {
        state.dispatchBriefs[id] = structuredClone(payload.brief as DispatchBrief);
      }

      const num = extractNumericSuffix(id, 'T-');
      if (num !== null && num >= state.counters.nextThread) {
        state.counters.nextThread = num + 1;
      }
      break;
    }

    case 'thread.updated': {
      const thread = state.threads.find((t) => t.id === event.entityId);
      if (thread) {
        const title = asString(payload.title);
        if (title !== undefined) thread.title = title;
        const channel = asString(payload.channel);
        if (channel !== undefined) thread.channel = channel;
        if ('project' in payload) thread.project = asString(payload.project);
        const status = asString(payload.status) as ThreadStatus | undefined;
        if (status !== undefined) thread.status = status;
        const model = asString(payload.model);
        if (model !== undefined) thread.model = model;
        const device = asString(payload.device);
        if (device !== undefined) thread.device = device;
        const progress = asNumber(payload.progress);
        if (progress !== undefined) thread.progress = Math.max(0, Math.min(1, progress));
        const tokens = asString(payload.tokens);
        if (tokens !== undefined) thread.tokens = tokens;
        const cache = asString(payload.cache);
        if (cache !== undefined) thread.cache = cache;
        const branch = asString(payload.branch);
        if (branch !== undefined) thread.branch = branch;
        const pr = asNumber(payload.pr);
        if (pr !== undefined) thread.pr = pr;
        const sessions = asStringArray(payload.sessions);
        if (sessions !== undefined) thread.sessions = sessions;
        const addSessionId = asString(payload.addSessionId);
        if (addSessionId && !thread.sessions.includes(addSessionId)) {
          thread.sessions.push(addSessionId);
        }
        const direct = asString(payload.direct);
        if (direct !== undefined) thread.direct = direct;
        const archived = asBoolean(payload.archived);
        if (archived !== undefined) thread.archived = archived;
      }
      if (payload.brief && typeof payload.brief === 'object') {
        state.dispatchBriefs[event.entityId] = structuredClone(
          payload.brief as DispatchBrief,
        );
      }
      break;
    }

    case 'thread.timeline.appended': {
      const threadId = asString(payload.threadId) ?? event.entityId;
      if (!state.timelines[threadId]) {
        state.timelines[threadId] = [];
      }
      const raw =
        payload.item && typeof payload.item === 'object'
          ? asRecord(payload.item)
          : payload;
      const item: TimelineItem = {
        ...(structuredClone(raw) as unknown as TimelineItem),
        id: asString(raw.id) ?? `tl-${threadId}-${event.seq}`,
        time: asString(raw.time) ?? shortTime,
      };
      state.timelines[threadId].push(item);
      break;
    }

    case 'thread.archived': {
      const thread = state.threads.find((t) => t.id === event.entityId);
      if (thread) {
        thread.archived = asBoolean(payload.archived) ?? true;
      }
      break;
    }

    case 'thread.deleted': {
      const id = event.entityId;
      state.threads = state.threads.filter((t) => t.id !== id);
      delete state.timelines[id];
      delete state.dispatchBriefs[id];
      delete state.handoffs[id];
      for (const session of state.sessions) {
        if (session.thread === id) delete state.transcripts[session.id];
      }
      state.sessions = state.sessions.filter((s) => s.thread !== id);
      state.asks = state.asks.filter((a) => a.task !== id);
      // The task itself is the user's: it goes back to the board
      for (const issue of state.issues) {
        if (issue.thread !== id) continue;
        delete issue.thread;
        if (issue.status === 'progress') issue.status = 'todo';
      }
      break;
    }

    /* ========================================================================
     * Session
     * ====================================================================== */
    case 'session.created': {
      const raw =
        payload.session && typeof payload.session === 'object'
          ? asRecord(payload.session)
          : payload;
      const id = asString(raw.id) ?? event.entityId;
      const session: Session = {
        id,
        thread: asString(raw.thread),
        title: asString(raw.title) ?? id,
        model: asString(raw.model) ?? state.settings.mainModel,
        device: asString(raw.device) ?? state.settings.defaultDevice ?? 'local',
        status: (asString(raw.status) as SessionStatus | undefined) ?? 'run',
        time: asString(raw.time) ?? shortTime,
        state: asString(raw.state) ?? '运行中',
        unread: asBoolean(raw.unread),
        pinned: asBoolean(raw.pinned),
        archived: asBoolean(raw.archived),
        cliProvider: sanitizeCliProvider(raw.cliProvider),
        sandbox: asString(raw.sandbox) as Session['sandbox'],
        viewMode: asString(raw.viewMode) as SessionViewMode | undefined,
        effort: sanitizeReasoningEffort(raw.effort),
        providerSessionId: asString(raw.providerSessionId),
        cwd: asString(raw.cwd),
      };

      const idx = state.sessions.findIndex((s) => s.id === id);
      if (idx >= 0) {
        state.sessions[idx] = session;
      } else {
        state.sessions.unshift(session);
      }

      if (!state.transcripts[id]) {
        state.transcripts[id] = Array.isArray(payload.transcript)
          ? structuredClone(payload.transcript as TranscriptItem[])
          : [];
      }

      if (session.thread) {
        const thread = state.threads.find((t) => t.id === session.thread);
        if (thread && !thread.sessions.includes(id)) {
          thread.sessions.push(id);
        }
      }

      const num = extractNumericSuffix(id, 'S-');
      if (num !== null && num >= state.counters.nextSession) {
        state.counters.nextSession = num + 1;
      }
      break;
    }

    case 'session.updated': {
      const session = state.sessions.find((s) => s.id === event.entityId);
      if (session) {
        const title = asString(payload.title);
        if (title !== undefined) session.title = title;
        const status = asString(payload.status) as SessionStatus | undefined;
        if (status !== undefined) session.status = status;
        const time = asString(payload.time);
        if (time !== undefined) session.time = time;
        const st = asString(payload.state);
        if (st !== undefined) session.state = st;
        const unread = asBoolean(payload.unread);
        if (unread !== undefined) session.unread = unread;
        const pinned = asBoolean(payload.pinned);
        if (pinned !== undefined) session.pinned = pinned;
        const archived = asBoolean(payload.archived);
        if (archived !== undefined) session.archived = archived;
        const model = asString(payload.model);
        if (model !== undefined) session.model = model;
        const device = asString(payload.device);
        if (device !== undefined) session.device = device;
        const thread = asString(payload.thread);
        if (thread !== undefined) session.thread = thread;
        const cliProvider = sanitizeCliProvider(payload.cliProvider);
        if (cliProvider !== undefined) session.cliProvider = cliProvider;
        const sandbox = asString(payload.sandbox) as Session['sandbox'];
        if (sandbox !== undefined) session.sandbox = sandbox;
        const viewMode = asString(payload.viewMode) as SessionViewMode | undefined;
        if (viewMode !== undefined) session.viewMode = viewMode;
        const effort = sanitizeReasoningEffort(payload.effort);
        if (effort !== undefined) session.effort = effort;
        if ('providerSessionId' in payload) {
          const providerSessionId = asString(payload.providerSessionId);
          if (providerSessionId && providerSessionId.trim() !== '') {
            session.providerSessionId = providerSessionId;
          } else {
            delete session.providerSessionId;
          }
        }
        if ('cwd' in payload) {
          const cwd = asString(payload.cwd);
          if (cwd && cwd.trim() !== '') {
            session.cwd = cwd;
          } else {
            delete session.cwd;
          }
        }
      }
      break;
    }

    case 'session.paused': {
      const session = state.sessions.find((s) => s.id === event.entityId);
      if (session) {
        session.status = 'pause';
        session.state = asString(payload.state) ?? '已暂停';
        session.time = asString(payload.time) ?? shortTime;
      }
      break;
    }

    case 'session.resumed': {
      const session = state.sessions.find((s) => s.id === event.entityId);
      if (session) {
        session.status = 'run';
        session.state = asString(payload.state) ?? '运行中';
        session.time = asString(payload.time) ?? shortTime;
      }
      break;
    }

    case 'session.stopped': {
      const session = state.sessions.find((s) => s.id === event.entityId);
      if (session) {
        session.status = (asString(payload.status) as SessionStatus | undefined) ?? 'done';
        session.state = asString(payload.state) ?? (session.status === 'fail' ? '失败' : '已完成');
        session.time = asString(payload.time) ?? shortTime;
      }
      break;
    }

    case 'session.model.switched': {
      const session = state.sessions.find((s) => s.id === event.entityId);
      const nextModel = asString(payload.model);
      const nextEffort = sanitizeReasoningEffort(payload.effort);
      if (session && (nextModel || nextEffort !== undefined)) {
        const cliProvider = sanitizeCliProvider(payload.cliProvider);
        const modelChanged = Boolean(nextModel && nextModel !== session.model);
        const providerChanged = Boolean(cliProvider && cliProvider !== session.cliProvider);
        if (nextModel) {
          session.model = nextModel;
        }
        if (nextEffort !== undefined) {
          session.effort = nextEffort;
        }
        if (cliProvider) session.cliProvider = cliProvider;
        if (modelChanged || providerChanged) {
          delete session.providerSessionId;
        }
        if (asString(payload.state)) session.state = asString(payload.state)!;
        session.time = asString(payload.time) ?? shortTime;

        if (nextModel && session.thread) {
          const thread = state.threads.find((t) => t.id === session.thread);
          if (thread) thread.model = nextModel;
        }
      }
      if (payload.handoff && typeof payload.handoff === 'object') {
        const packet = structuredClone(payload.handoff as HandoffPacket);
        state.handoffs[packet.taskId] = packet;
      }
      if (payload.transcriptItem && typeof payload.transcriptItem === 'object') {
        if (!state.transcripts[event.entityId]) {
          state.transcripts[event.entityId] = [];
        }
        state.transcripts[event.entityId].push(
          structuredClone(payload.transcriptItem as TranscriptItem),
        );
      }
      break;
    }

    case 'session.device.switched': {
      const session = state.sessions.find((s) => s.id === event.entityId);
      const nextDevice = asString(payload.device);
      if (session && nextDevice) {
        session.device = nextDevice;
        if (asString(payload.state)) session.state = asString(payload.state)!;
        session.time = asString(payload.time) ?? shortTime;

        if (session.thread) {
          const thread = state.threads.find((t) => t.id === session.thread);
          if (thread) thread.device = nextDevice;
        }
      }
      break;
    }

    case 'session.archived': {
      const session = state.sessions.find((s) => s.id === event.entityId);
      if (session) {
        session.archived = asBoolean(payload.archived) ?? true;
      }
      break;
    }

    case 'session.deleted': {
      state.sessions = state.sessions.filter((s) => s.id !== event.entityId);
      delete state.transcripts[event.entityId];
      for (const thread of state.threads) {
        if (thread.sessions.includes(event.entityId)) {
          thread.sessions = thread.sessions.filter((sid) => sid !== event.entityId);
        }
      }
      break;
    }

    /* ========================================================================
     * Transcript
     * ====================================================================== */
    case 'transcript.entry.appended': {
      const sessionId = asString(payload.sessionId) ?? event.entityId;
      if (!state.transcripts[sessionId]) {
        state.transcripts[sessionId] = [];
      }
      const raw =
        payload.item && typeof payload.item === 'object'
          ? asRecord(payload.item)
          : payload;
      const clonedItem = structuredClone(raw);
      delete clonedItem.sessionId;
      if (clonedItem.k === 'tool' && typeof raw.ok === 'boolean') {
        clonedItem.ok = raw.ok;
      }
      if (clonedItem.k === 'user') {
        const rawAtts = Array.isArray(raw.attachments)
          ? raw.attachments
          : Array.isArray(payload.attachments)
            ? payload.attachments
            : undefined;
        if (rawAtts && rawAtts.length > 0) {
          clonedItem.attachments = structuredClone(rawAtts as MessageAttachment[]);
        } else {
          delete clonedItem.attachments;
        }
      }
      const item = {
        ...clonedItem,
        id: asString(raw.id) ?? `tr-${sessionId}-${event.seq}`,
        ts: asString(raw.ts) ?? event.ts,
      } as TranscriptItem;
      state.transcripts[sessionId].push(item);

      const session = state.sessions.find((s) => s.id === sessionId);
      if (session) {
        session.time = asString(payload.time) ?? shortTime;
        if (asString(payload.state)) session.state = asString(payload.state)!;
        if (asBoolean(payload.unread) !== undefined) {
          session.unread = asBoolean(payload.unread);
        }
      }
      break;
    }

    case 'transcript.entry.updated': {
      const sessionId = asString(payload.sessionId) ?? event.entityId;
      const list = state.transcripts[sessionId];
      const itemId = asString(payload.itemId) ?? asString(payload.id);
      if (list && itemId) {
        const entry = list.find((it) => it.id === itemId);
        if (entry) {
          const patch =
            payload.patch && typeof payload.patch === 'object'
              ? asRecord(payload.patch)
              : payload;
          const recordEntry = entry as unknown as Record<string, unknown>;
          for (const [k, v] of Object.entries(patch)) {
            if (
              k === 'sessionId' ||
              k === 'itemId' ||
              k === 'patch' ||
              k === 'appendText' ||
              k === 'appendOut' ||
              v === undefined
            ) {
              continue;
            }
            recordEntry[k] = structuredClone(v);
          }
          const appendText = asString(payload.appendText);
          if (appendText !== undefined && typeof recordEntry.text === 'string') {
            recordEntry.text += appendText;
          }
          const appendOut = asString(payload.appendOut);
          if (appendOut !== undefined) {
            recordEntry.out = `${typeof recordEntry.out === 'string' ? recordEntry.out : ''}${appendOut}`;
          }
        }
      }
      break;
    }

    /* ========================================================================
     * Ask, Approval & Handoff
     * ====================================================================== */
    case 'ask.created': {
      const raw =
        payload.ask && typeof payload.ask === 'object'
          ? asRecord(payload.ask)
          : payload;
      const ask: AskCard = {
        ...(structuredClone(raw) as unknown as AskCard),
        id: asString(raw.id) ?? event.entityId,
        time: asString(raw.time) ?? shortTime,
      };
      const idx = state.asks.findIndex((a) => a.id === ask.id);
      if (idx >= 0) {
        state.asks[idx] = ask;
      } else {
        state.asks.unshift(ask);
      }

      if (!state.approvals[ask.id]) {
        state.approvals[ask.id] = {
          id: ask.id,
          askId: ask.id,
          state: 'pending',
        };
      }

      if (asBoolean(payload.keepStatus) !== true) {
        const thread = state.threads.find((t) => t.id === ask.task);
        if (thread && thread.status === 'run') {
          thread.status = 'wait';
        }
        const session = state.sessions.find((s) => s.id === ask.session);
        if (session && session.status === 'run') {
          session.status = 'wait';
          session.state = asString(payload.sessionState) ?? '等你处理';
          session.unread = true;
        }
      }
      break;
    }

    case 'approval.resolved': {
      const approvalId = event.entityId;
      const askId = asString(payload.askId) ?? approvalId;
      const nextState = resolveApprovalState(payload);
      const record: ApprovalRecord = {
        id: approvalId,
        askId,
        state: nextState,
        time: asString(payload.time) ?? shortTime,
        choice: asString(payload.choice),
        note: asString(payload.note),
        actor: asString(payload.actor) ?? event.actor.name ?? event.actor.id,
      };
      state.approvals[approvalId] = record;
      if (askId !== approvalId) {
        state.approvals[askId] = record;
      }

      const ask = state.asks.find((a) => a.id === askId || a.id === approvalId);
      if (ask) {
        const hasOtherPendingForTask = state.asks.some((other) => {
          if (other.id === ask.id || other.task !== ask.task) return false;
          const rec = state.approvals[other.id];
          return !rec || rec.state === 'pending';
        });
        const hasOtherPendingForSession = state.asks.some((other) => {
          if (other.id === ask.id || other.session !== ask.session) return false;
          const rec = state.approvals[other.id];
          return !rec || rec.state === 'pending';
        });

        const thread = state.threads.find((t) => t.id === ask.task);
        const session = state.sessions.find((s) => s.id === ask.session);

        if (ask.kind === 'merge' && nextState === 'approved') {
          if (thread) {
            thread.status = 'done';
            thread.progress = 1;
          }
          if (session) {
            session.status = 'done';
            session.state = '已合并';
            session.unread = false;
            session.time = shortTime;
          }
          for (const issue of state.issues) {
            if (
              issue.thread === ask.task ||
              (ask.ci !== undefined && issue.pr === ask.ci)
            ) {
              issue.status = 'done';
              issue.updated = shortTime;
              if (issue.subs) {
                for (const sub of issue.subs) {
                  if (sub.text.includes('合并')) sub.done = true;
                }
              }
            }
          }
          const reviewKey = String(ask.review ?? ask.ci ?? '');
          if (reviewKey && state.reviews[reviewKey]) {
            state.reviews[reviewKey].state = 'merged';
            state.reviews[reviewKey].verdict = 'ok';
          }
          for (const messages of Object.values(state.chatMessages)) {
            for (const msg of messages) {
              if (msg.k === 'task' && msg.task === ask.task) {
                for (const step of msg.steps) {
                  if (step.status === 'wait') step.status = 'done';
                }
              }
            }
          }
        } else if (nextState === 'rejected') {
          if (session && session.status === 'wait') {
            session.status = 'pause';
            session.state = '已拒绝';
            session.time = shortTime;
          }
          if (thread && thread.status === 'wait') {
            thread.status = 'pause';
          }
        } else if (
          nextState === 'approved' ||
          nextState === 'resolved' ||
          nextState === 'skipped'
        ) {
          if (session && session.status === 'wait' && !hasOtherPendingForSession) {
            session.status =
              (asString(payload.nextSessionStatus) as SessionStatus | undefined) ?? 'run';
            session.state = asString(payload.nextSessionState) ?? '继续执行中';
            session.time = shortTime;
          }
          if (thread && thread.status === 'wait' && !hasOtherPendingForTask) {
            thread.status =
              (asString(payload.nextThreadStatus) as ThreadStatus | undefined) ?? 'run';
          }
        }
      }
      break;
    }

    case 'handoff.created': {
      const raw =
        payload.packet && typeof payload.packet === 'object'
          ? asRecord(payload.packet)
          : payload;
      const taskId = asString(raw.taskId) ?? event.entityId;
      const packet: HandoffPacket = {
        ...(structuredClone(raw) as unknown as HandoffPacket),
        id: asString(raw.id) ?? `ho-${taskId}-${event.seq}`,
        taskId,
      };
      state.handoffs[taskId] = packet;
      break;
    }

    /* ========================================================================
     * Task Board: Issues, Triage & Schedules
     * ====================================================================== */
    case 'issue.created': {
      const raw =
        payload.issue && typeof payload.issue === 'object'
          ? asRecord(payload.issue)
          : payload;
      const id = asString(raw.id) ?? event.entityId;
      const subsRaw = raw.subs;
      const subs: IssueSubtask[] | undefined = Array.isArray(subsRaw)
        ? subsRaw.map((item) =>
            typeof item === 'string'
              ? { text: item, done: false }
              : { text: String((item as IssueSubtask).text), done: Boolean((item as IssueSubtask).done) },
          )
        : undefined;

      const issue: Issue = {
        id,
        title: asString(raw.title) ?? id,
        project: asString(raw.project) ?? state.projects[0]?.id ?? 'default',
        status: (asString(raw.status) as IssueStatus | undefined) ?? 'todo',
        pri: (asNumber(raw.pri) as IssuePriority | undefined) ?? 3,
        who: raw.who === null ? null : (asString(raw.who) ?? null),
        labels: asStringArray(raw.labels) ?? [],
        created: asString(raw.created) ?? shortTime,
        updated: asString(raw.updated) ?? shortTime,
        from: asString(raw.from) ?? event.actor.name ?? '你',
        thread: asString(raw.thread),
        pr: asNumber(raw.pr),
        proto: asString(raw.proto),
        desc: asString(raw.desc),
        subs,
        comments: Array.isArray(raw.comments)
          ? structuredClone(raw.comments as IssueComment[])
          : undefined,
      };

      const idx = state.issues.findIndex((it) => it.id === id);
      if (idx >= 0) {
        state.issues[idx] = issue;
      } else {
        state.issues.unshift(issue);
      }

      const num = extractNumericSuffix(id, 'DYN-');
      if (num !== null && num >= state.counters.nextIssue) {
        state.counters.nextIssue = num + 1;
      }
      break;
    }

    case 'issue.updated': {
      const idx = state.issues.findIndex((it) => it.id === event.entityId);
      if (idx >= 0) {
        const issue = state.issues[idx];
        const title = asString(payload.title);
        if (title !== undefined) issue.title = title;
        const project = asString(payload.project);
        if (project !== undefined) issue.project = project;
        const status = asString(payload.status) as IssueStatus | undefined;
        if (status !== undefined) issue.status = status;
        const pri = asNumber(payload.pri) as IssuePriority | undefined;
        if (pri !== undefined) issue.pri = pri;
        if ('who' in payload) {
          issue.who = payload.who === null ? null : (asString(payload.who) ?? null);
        }
        const labels = asStringArray(payload.labels);
        if (labels !== undefined) issue.labels = labels;
        const desc = asString(payload.desc);
        if (desc !== undefined) issue.desc = desc;
        const thread = asString(payload.thread);
        if (thread !== undefined) issue.thread = thread;
        const pr = asNumber(payload.pr);
        if (pr !== undefined) issue.pr = pr;
        const proto = asString(payload.proto);
        if (proto !== undefined) issue.proto = proto;

        if (Array.isArray(payload.subs)) {
          issue.subs = structuredClone(payload.subs as IssueSubtask[]);
        }

        const toggleIdx = asNumber(payload.toggleSubtaskIndex);
        if (
          toggleIdx !== undefined &&
          issue.subs &&
          toggleIdx >= 0 &&
          toggleIdx < issue.subs.length
        ) {
          issue.subs[toggleIdx].done = !issue.subs[toggleIdx].done;
        }

        if (payload.addSubtask !== undefined) {
          if (!issue.subs) issue.subs = [];
          if (typeof payload.addSubtask === 'string') {
            issue.subs.push({ text: payload.addSubtask, done: false });
          } else if (payload.addSubtask && typeof payload.addSubtask === 'object') {
            const sub = asRecord(payload.addSubtask);
            issue.subs.push({
              text: asString(sub.text) ?? '',
              done: asBoolean(sub.done) ?? false,
            });
          }
        }

        const removeSubIdx = asNumber(payload.removeSubtaskIndex);
        if (
          removeSubIdx !== undefined &&
          issue.subs &&
          removeSubIdx >= 0 &&
          removeSubIdx < issue.subs.length
        ) {
          issue.subs.splice(removeSubIdx, 1);
        }

        if (Array.isArray(payload.comments)) {
          issue.comments = structuredClone(payload.comments as IssueComment[]);
        }

        if (payload.comment !== undefined) {
          if (typeof payload.comment === 'string') {
            const text = payload.comment.trim();
            if (text !== '') {
              if (!issue.comments) issue.comments = [];
              issue.comments.push({
                id: `cmt-${issue.id}-${event.seq}`,
                author: event.actor.name ?? event.actor.id,
                time: shortTime,
                text,
              });
            }
          } else if (payload.comment && typeof payload.comment === 'object') {
            const rawComment = asRecord(payload.comment);
            const text = asString(rawComment.text)?.trim();
            if (text) {
              if (!issue.comments) issue.comments = [];
              issue.comments.push({
                id: asString(rawComment.id) ?? `cmt-${issue.id}-${event.seq}`,
                author: asString(rawComment.author) ?? event.actor.name ?? event.actor.id,
                time: asString(rawComment.time) ?? shortTime,
                text,
              });
            }
          }
        }

        issue.updated = asString(payload.updated) ?? shortTime;

        const reorderIndex = asNumber(payload.reorderIndex);
        const beforeId = asString(payload.beforeId);
        if (reorderIndex !== undefined) {
          const [moved] = state.issues.splice(idx, 1);
          const bounded = Math.max(0, Math.min(state.issues.length, Math.floor(reorderIndex)));
          state.issues.splice(bounded, 0, moved);
        } else if (beforeId) {
          const [moved] = state.issues.splice(idx, 1);
          const targetIdx = state.issues.findIndex((it) => it.id === beforeId);
          if (targetIdx >= 0) {
            state.issues.splice(targetIdx, 0, moved);
          } else {
            state.issues.push(moved);
          }
        }
      }
      break;
    }

    case 'issue.deleted': {
      state.issues = state.issues.filter((it) => it.id !== event.entityId);
      break;
    }

    case 'triage.created': {
      const raw =
        payload.item && typeof payload.item === 'object'
          ? asRecord(payload.item)
          : payload;
      const item: TriageItem = {
        ...(structuredClone(raw) as unknown as TriageItem),
        id: asString(raw.id) ?? event.entityId,
      };
      const idx = state.triage.findIndex((t) => t.id === item.id);
      if (idx >= 0) {
        state.triage[idx] = item;
      } else {
        state.triage.unshift(item);
      }
      break;
    }

    case 'triage.accepted': {
      const idx = state.triage.findIndex((t) => t.id === event.entityId);
      const item = idx >= 0 ? state.triage[idx] : undefined;
      if (idx >= 0) {
        state.triage.splice(idx, 1);
      }

      const mergeIntoIssueId = asString(payload.mergeIntoIssueId);
      if (mergeIntoIssueId) {
        const target = state.issues.find((it) => it.id === mergeIntoIssueId);
        if (target && item) {
          target.desc = target.desc
            ? `${target.desc}\n\n[合并自待整理] ${item.draft.desc}`
            : item.draft.desc;
          if (item.draft.subs.length > 0) {
            target.subs = [
              ...(target.subs ?? []),
              ...item.draft.subs.map((text) => ({ text, done: false })),
            ];
          }
          target.updated = shortTime;
        }
      } else if (payload.issue && typeof payload.issue === 'object') {
        const created = structuredClone(payload.issue as Issue);
        state.issues.unshift(created);
        const num = extractNumericSuffix(created.id, 'DYN-');
        if (num !== null && num >= state.counters.nextIssue) {
          state.counters.nextIssue = num + 1;
        }
      } else if (item) {
        const issueId =
          asString(payload.issueId) ?? `DYN-${state.counters.nextIssue}`;
        const created: Issue = {
          id: issueId,
          title: item.draft.title,
          project: item.draft.project,
          status: (asString(payload.status) as IssueStatus | undefined) ?? 'todo',
          pri: item.draft.pri,
          who: null,
          labels: [...item.draft.labels],
          created: shortTime,
          updated: shortTime,
          from: item.source,
          desc: item.draft.desc,
          subs: item.draft.subs.map((text) => ({ text, done: false })),
        };
        state.issues.unshift(created);
        const num = extractNumericSuffix(issueId, 'DYN-');
        if (num !== null && num >= state.counters.nextIssue) {
          state.counters.nextIssue = num + 1;
        }
      }
      break;
    }

    case 'triage.dismissed': {
      state.triage = state.triage.filter((t) => t.id !== event.entityId);
      break;
    }

    case 'schedule.created': {
      const duplicateFromId = asString(payload.duplicateFromId);
      const source = duplicateFromId
        ? state.schedules.find((s) => s.id === duplicateFromId)
        : undefined;
      const raw =
        payload.schedule && typeof payload.schedule === 'object'
          ? asRecord(payload.schedule)
          : payload;
      const id = asString(raw.id) ?? event.entityId;
      const schedule: ScheduleItem = source
        ? {
            ...structuredClone(source),
            id,
            name: asString(raw.name) ?? `${source.name} (副本)`,
            runs: [],
          }
        : {
            id,
            name: asString(raw.name) ?? id,
            prompt: asString(raw.prompt) ?? '',
            freq: (asString(raw.freq) as ScheduleFreq | undefined) ?? 'daily',
            every: asString(raw.every),
            day: asString(raw.day),
            time: asString(raw.time) ?? '09:00',
            channel: asString(raw.channel) ?? 'main',
            model: asString(raw.model) ?? state.settings.mainModel,
            effort: sanitizeReasoningEffort(raw.effort),
            device: asString(raw.device) ?? state.settings.defaultDevice ?? 'local',
            notify: (asString(raw.notify) as ScheduleNotify | undefined) ?? 'found',
            until: (asString(raw.until) as ScheduleUntil | undefined) ?? 'never',
            on: asBoolean(raw.on) ?? true,
            thread: asString(raw.thread),
            runs: Array.isArray(raw.runs)
              ? structuredClone(raw.runs as ScheduleRun[])
              : [],
          };
      const idx = state.schedules.findIndex((s) => s.id === id);
      if (idx >= 0) {
        state.schedules[idx] = schedule;
      } else {
        state.schedules.unshift(schedule);
      }
      break;
    }

    case 'schedule.updated': {
      const schedule = state.schedules.find((s) => s.id === event.entityId);
      if (schedule) {
        const name = asString(payload.name);
        if (name !== undefined) schedule.name = name;
        const prompt = asString(payload.prompt);
        if (prompt !== undefined) schedule.prompt = prompt;
        const freq = asString(payload.freq) as ScheduleFreq | undefined;
        if (freq !== undefined) schedule.freq = freq;
        const every = asString(payload.every);
        if (every !== undefined) schedule.every = every;
        const day = asString(payload.day);
        if (day !== undefined) schedule.day = day;
        const time = asString(payload.time);
        if (time !== undefined) schedule.time = time;
        const channel = asString(payload.channel);
        if (channel !== undefined) schedule.channel = channel;
        const model = asString(payload.model);
        if (model !== undefined) schedule.model = model;
        const effort = sanitizeReasoningEffort(payload.effort);
        if (effort !== undefined) schedule.effort = effort;
        const device = asString(payload.device);
        if (device !== undefined) schedule.device = device;
        const notify = asString(payload.notify) as ScheduleNotify | undefined;
        if (notify !== undefined) schedule.notify = notify;
        const until = asString(payload.until) as ScheduleUntil | undefined;
        if (until !== undefined) schedule.until = until;
        const on = asBoolean(payload.on);
        if (on !== undefined) schedule.on = on;
        const thread = asString(payload.thread);
        if (thread !== undefined) schedule.thread = thread;
      }
      break;
    }

    case 'schedule.deleted': {
      state.schedules = state.schedules.filter((s) => s.id !== event.entityId);
      break;
    }

    case 'schedule.run.recorded': {
      const schedule = state.schedules.find((s) => s.id === event.entityId);
      if (schedule) {
        const raw =
          payload.run && typeof payload.run === 'object'
            ? asRecord(payload.run)
            : payload;
        const runId = asString(raw.id) ?? `run-${event.entityId}-${event.seq}`;
        const existingIdx = schedule.runs.findIndex((r) => r.id === runId);
        if (existingIdx >= 0) {
          const prev = schedule.runs[existingIdx];
          schedule.runs[existingIdx] = {
            ...prev,
            time: asString(raw.time) ?? prev.time,
            st: (asString(raw.st) as ScheduleRunStatus | undefined) ?? prev.st,
            sum: asString(raw.sum) ?? prev.sum,
            thread: asString(raw.thread) ?? prev.thread,
          };
        } else {
          const run: ScheduleRun = {
            id: runId,
            time: asString(raw.time) ?? shortTime,
            st: (asString(raw.st) as ScheduleRunStatus | undefined) ?? 'ok',
            sum: asString(raw.sum) ?? '',
            thread: asString(raw.thread),
          };
          schedule.runs.unshift(run);
        }
      }
      break;
    }

    /* ========================================================================
     * Review & CI
     * ====================================================================== */
    case 'review.started': {
      const prNum = asNumber(payload.pr) ?? Number(event.entityId);
      const key = String(Number.isFinite(prNum) && prNum > 0 ? prNum : event.entityId);
      const existing = state.reviews[key];
      if (existing) {
        existing.round += 1;
        existing.state = 'run';
        existing.verdict = null;
        existing.time = asString(payload.time) ?? shortTime;
        const model = asString(payload.model);
        if (model !== undefined) existing.model = model;
      } else {
        const raw =
          payload.review && typeof payload.review === 'object'
            ? asRecord(payload.review)
            : payload;
        const review: ReviewItem = {
          pr: Number.isFinite(prNum) && prNum > 0 ? prNum : 1,
          title: asString(raw.title) ?? `PR #${key}`,
          thread: asString(raw.thread) ?? '',
          project: asString(raw.project) ?? '',
          repo: asString(raw.repo) ?? '',
          branch: asString(raw.branch) ?? '',
          author: asString(raw.author) ?? event.actor.name ?? event.actor.id,
          model: asString(raw.model) ?? state.settings.review.model,
          time: asString(raw.time) ?? shortTime,
          dur: asString(raw.dur) ?? '',
          tokens: asString(raw.tokens) ?? '',
          files: Array.isArray(raw.files) ? structuredClone(raw.files as ReviewItem['files']) : [],
          add: asNumber(raw.add) ?? 0,
          del: asNumber(raw.del) ?? 0,
          state: 'run',
          verdict: null,
          risk: null,
          round: asNumber(raw.round) ?? 1,
          summary: asString(raw.summary) ?? '',
          findings: Array.isArray(raw.findings)
            ? structuredClone(raw.findings as ReviewComment[])
            : [],
        };
        state.reviews[key] = review;
      }
      break;
    }

    case 'review.completed': {
      const key = String(asNumber(payload.pr) ?? event.entityId);
      const review = state.reviews[key];
      if (review) {
        review.state = 'done';
        if ('verdict' in payload) {
          review.verdict = (asString(payload.verdict) as ReviewVerdict | undefined) ?? 'ok';
        } else {
          review.verdict = 'ok';
        }
        if ('risk' in payload) {
          review.risk = (asString(payload.risk) as ReviewRisk | undefined) ?? 'low';
        }
        const summary = asString(payload.summary);
        if (summary !== undefined) review.summary = summary;
        const dur = asString(payload.dur);
        if (dur !== undefined) review.dur = dur;
        const tokens = asString(payload.tokens);
        if (tokens !== undefined) review.tokens = tokens;
        review.time = asString(payload.time) ?? shortTime;
        if (Array.isArray(payload.findings)) {
          review.findings = structuredClone(payload.findings as ReviewComment[]);
        }
      }
      break;
    }

    case 'review.comment.action': {
      const key = String(asNumber(payload.pr) ?? event.entityId);
      const review = state.reviews[key];
      const commentId = asString(payload.commentId) ?? asString(payload.findingId);
      const action = asString(payload.action);
      if (review && commentId && action) {
        const finding = review.findings.find((f) => f.id === commentId);
        if (finding) {
          const stateMap: Record<string, ReviewFindingState> = {
            fix: 'fixing',
            'fix-in-thread': 'fixing',
            fixing: 'fixing',
            fixed: 'fixed',
            ignore: 'ignored',
            ignored: 'ignored',
            reopen: 'open',
            open: 'open',
          };
          finding.state = stateMap[action] ?? finding.state;
        }

        const hasOpenBlocking = review.findings.some(
          (f) => f.state === 'open' && (f.sev === 'P0' || f.sev === 'P1'),
        );
        const hasFixing = review.findings.some((f) => f.state === 'fixing');
        if (hasOpenBlocking) {
          review.verdict = 'block';
        } else if (hasFixing) {
          review.verdict = 'fixing';
        } else if (review.state === 'done') {
          review.verdict = 'ok';
        }
      }
      break;
    }

    case 'review.merged': {
      const key = String(asNumber(payload.pr) ?? event.entityId);
      const review = state.reviews[key];
      if (review) {
        review.state = 'merged';
        review.verdict = 'ok';
      }
      break;
    }

    case 'ci.run.started': {
      const prNum = asNumber(payload.pr) ?? Number(event.entityId);
      const key = String(Number.isFinite(prNum) && prNum > 0 ? prNum : event.entityId);
      if (!state.ciRuns[key]) {
        state.ciRuns[key] = {
          pr: Number.isFinite(prNum) && prNum > 0 ? prNum : 1,
          provider: asString(payload.provider) ?? 'GitHub Actions',
          runs: [],
        } satisfies CiRun;
      }
      const ci = state.ciRuns[key];
      const nextN =
        asNumber(payload.n) ??
        (ci.runs.length > 0 ? Math.max(...ci.runs.map((r) => r.n)) + 1 : 1);
      const attempt: CiRunAttempt = {
        n: nextN,
        time: asString(payload.time) ?? shortTime,
        result: (asString(payload.result) as CiRunResult | undefined) ?? 'run',
        dur: asString(payload.dur) ?? '0s',
        checks: Array.isArray(payload.checks)
          ? structuredClone(payload.checks as CiCheck[])
          : [],
        log: asString(payload.log),
      };
      ci.runs.push(attempt);
      break;
    }

    case 'ci.run.updated': {
      const key = String(asNumber(payload.pr) ?? event.entityId);
      const ci = state.ciRuns[key];
      if (ci && ci.runs.length > 0) {
        const targetN = asNumber(payload.n);
        const attempt =
          targetN !== undefined
            ? ci.runs.find((r) => r.n === targetN)
            : ci.runs[ci.runs.length - 1];
        if (attempt) {
          const result = asString(payload.result) as CiRunResult | undefined;
          if (result !== undefined) attempt.result = result;
          const dur = asString(payload.dur);
          if (dur !== undefined) attempt.dur = dur;
          const time = asString(payload.time);
          if (time !== undefined) attempt.time = time;
          if (Array.isArray(payload.checks)) {
            attempt.checks = structuredClone(payload.checks as CiCheck[]);
          }
          const log = asString(payload.log);
          if (log !== undefined) attempt.log = log;
        }
      }
      break;
    }

    case 'ci.run.retried': {
      const prNum = asNumber(payload.pr) ?? Number(event.entityId);
      const key = String(Number.isFinite(prNum) && prNum > 0 ? prNum : event.entityId);
      const ci = state.ciRuns[key];
      if (ci) {
        const prev = ci.runs[ci.runs.length - 1];
        const nextN =
          asNumber(payload.n) ??
          (ci.runs.length > 0 ? Math.max(...ci.runs.map((r) => r.n)) + 1 : 1);
        const checks: CiCheck[] = Array.isArray(payload.checks)
          ? structuredClone(payload.checks as CiCheck[])
          : prev
            ? prev.checks.map((chk) => ({
                name: chk.name,
                status: 'run',
                dur: '—',
              }))
            : [];
        ci.runs.push({
          n: nextN,
          time: asString(payload.time) ?? shortTime,
          result: 'run',
          dur: '0s',
          checks,
        });
      }
      break;
    }

    /* ========================================================================
     * Prototype & Design System
     * ====================================================================== */
    case 'proto.page.created': {
      const raw =
        payload.page && typeof payload.page === 'object'
          ? asRecord(payload.page)
          : payload;
      const id = asString(raw.id) ?? event.entityId;
      const page: ProtoPage = {
        id,
        project: asString(raw.project) ?? state.projects[0]?.id ?? 'default',
        feature: asString(raw.feature) ?? 'general',
        name: asString(raw.name) ?? id,
        ver: asString(raw.ver) ?? 'v1',
        state: (asString(raw.state) as ProtoPageState | undefined) ?? 'new',
        by: asString(raw.by),
        task: asString(raw.task),
        prev: Array.isArray(raw.prev) ? structuredClone(raw.prev as ProtoNode[]) : undefined,
        blocks: Array.isArray(raw.blocks) ? structuredClone(raw.blocks as ProtoNode[]) : [],
        changes: Array.isArray(raw.changes)
          ? structuredClone(raw.changes as ProtoDiffItem[])
          : undefined,
        issues: Array.isArray(raw.issues)
          ? structuredClone(raw.issues as ProtoIssue[])
          : undefined,
        history: Array.isArray(raw.history)
          ? structuredClone(raw.history as ProtoHistoryItem[])
          : [{ ver: asString(raw.ver) ?? 'v1', time: shortTime, note: '新页面' }],
      };
      const idx = state.protoPages.findIndex((p) => p.id === id);
      if (idx >= 0) {
        state.protoPages[idx] = page;
      } else {
        state.protoPages.push(page);
      }
      break;
    }

    case 'proto.page.updated': {
      const page = state.protoPages.find((p) => p.id === event.entityId);
      if (page) {
        const name = asString(payload.name);
        if (name !== undefined) page.name = name;
        const ver = asString(payload.ver);
        if (ver !== undefined) page.ver = ver;
        const st = asString(payload.state) as ProtoPageState | undefined;
        if (st !== undefined) page.state = st;
        const by = asString(payload.by);
        if (by !== undefined) page.by = by;
        const task = asString(payload.task);
        if (task !== undefined) page.task = task;
        if (Array.isArray(payload.prev)) {
          page.prev = structuredClone(payload.prev as ProtoNode[]);
        }
        if (Array.isArray(payload.blocks)) {
          page.blocks = structuredClone(payload.blocks as ProtoNode[]);
        }
        if (Array.isArray(payload.changes)) {
          page.changes = structuredClone(payload.changes as ProtoDiffItem[]);
        }
        if (Array.isArray(payload.issues)) {
          page.issues = structuredClone(payload.issues as ProtoIssue[]);
        }
        if (Array.isArray(payload.history)) {
          page.history = structuredClone(payload.history as ProtoHistoryItem[]);
        }

        const fixIssueId = asString(payload.fixIssueId);
        if (fixIssueId && page.issues) {
          const targetIssue = page.issues.find((i) => i.id === fixIssueId);
          page.issues = page.issues.filter((i) => i.id !== fixIssueId);
          page.blocks = page.blocks.map((node) =>
            cleanNodeDrift(node, targetIssue?.target ?? fixIssueId),
          );
          if (page.issues.length === 0) {
            page.state = 'done';
          }
        }

        if (asBoolean(payload.fixAllIssues) === true) {
          page.issues = [];
          page.blocks = page.blocks.map((node) => cleanNodeDrift(node));
          page.state = 'done';
        }
      }
      break;
    }

    case 'proto.page.confirmed': {
      const page = state.protoPages.find((p) => p.id === event.entityId);
      if (page) {
        page.state = 'done';
        if (asBoolean(payload.clearChanges) !== false) {
          page.changes = [];
          page.prev = undefined;
          page.blocks = page.blocks
            .filter((b) => !b.opts?.gone)
            .map((b) => cleanNodeDiffTags(b));
        }
        page.history.unshift({
          ver: asString(payload.ver) ?? page.ver,
          time: asString(payload.time) ?? shortTime,
          note: asString(payload.note) ?? '已确认定稿',
        });
      }
      break;
    }

    case 'design-system.created': {
      const duplicateFromId = asString(payload.duplicateFromId);
      const source = duplicateFromId
        ? state.designSystems.find((d) => d.id === duplicateFromId)
        : undefined;
      const raw =
        payload.designSystem && typeof payload.designSystem === 'object'
          ? asRecord(payload.designSystem)
          : payload;
      const id = asString(raw.id) ?? event.entityId;
      const ds: DesignSystem = source
        ? {
            ...structuredClone(source),
            id,
            name: asString(raw.name) ?? `${source.name} (副本)`,
            updated: shortTime,
          }
        : {
            id,
            name: asString(raw.name) ?? id,
            ver: asString(raw.ver) ?? 'v1.0',
            platform: asString(raw.platform) ?? 'Web',
            updated: asString(raw.updated) ?? shortTime,
            tokens: (raw.tokens
              ? structuredClone(raw.tokens as DesignTokens)
              : {
                  primary: '#0A64D8',
                  text: '#141413',
                  muted: '#8A8A8E',
                  bg: '#FFFFFF',
                  field: '#F3F3F5',
                  danger: '#D93025',
                  radius: 8,
                  font: 'Inter',
                }) satisfies DesignTokens,
            comps: Array.isArray(raw.comps)
              ? structuredClone(raw.comps as DesignSystem['comps'])
              : [],
          };
      const idx = state.designSystems.findIndex((d) => d.id === id);
      if (idx >= 0) {
        state.designSystems[idx] = ds;
      } else {
        state.designSystems.push(ds);
      }
      break;
    }

    case 'design-system.updated': {
      if (asBoolean(payload.deleted) === true) {
        state.designSystems = state.designSystems.filter((d) => d.id !== event.entityId);
        for (const proj of state.projects) {
          if (proj.ds === event.entityId) proj.ds = null;
        }
        break;
      }
      const ds = state.designSystems.find((d) => d.id === event.entityId);
      if (ds) {
        const name = asString(payload.name);
        if (name !== undefined) ds.name = name;
        const ver = asString(payload.ver);
        if (ver !== undefined) ds.ver = ver;
        const platform = asString(payload.platform);
        if (platform !== undefined) ds.platform = platform;
        ds.updated = asString(payload.updated) ?? shortTime;
        if (payload.tokens && typeof payload.tokens === 'object') {
          Object.assign(ds.tokens, structuredClone(payload.tokens as Partial<DesignTokens>));
        }
        if (Array.isArray(payload.comps)) {
          ds.comps = structuredClone(payload.comps as DesignSystem['comps']);
        }
      }
      break;
    }

    /* ========================================================================
     * Devices, Integrations & Settings
     * ====================================================================== */
    case 'device.registered': {
      const beforeAccounts = detectOnlineAccounts(state.devices);
      const raw =
        payload.device && typeof payload.device === 'object'
          ? asRecord(payload.device)
          : payload;
      const cloned = structuredClone(raw);
      const sanitizedProviders = sanitizeCliProviders(cloned.cliProviders);
      const sanitizedAccounts = sanitizeCliAccounts(cloned.cliAccounts);
      const sanitizedDiskVolumes = sanitizeDiskVolumes(cloned.diskVolumes);
      const device = {
        ...cloned,
        id: asString(raw.id) ?? event.entityId,
        cliProviders: sanitizedProviders ?? [],
        ...(sanitizedAccounts !== undefined ? { cliAccounts: sanitizedAccounts } : {}),
        ...(sanitizedDiskVolumes !== undefined ? { diskVolumes: sanitizedDiskVolumes } : {}),
      } as DeviceNode;
      const idx = state.devices.findIndex((d) => d.id === device.id);
      if (idx >= 0) {
        state.devices[idx] = device;
      } else {
        state.devices.push(device);
      }
      syncAccountsFromDevices(state, beforeAccounts, false);
      reconcileSelectedModels(state);
      break;
    }

    case 'device.status.updated': {
      const beforeAccounts = detectOnlineAccounts(state.devices);
      const device = state.devices.find((d) => d.id === event.entityId);
      let affectsAccounts = false;
      if (device) {
        const status = asString(payload.status) as DeviceNode['status'] | undefined;
        if (status !== undefined) {
          device.status = status;
          affectsAccounts = true;
        }
        const cpu = asNumber(payload.cpu);
        if (cpu !== undefined) device.cpu = Math.max(0, Math.min(100, cpu));
        if (Array.isArray(payload.mem) && payload.mem.length === 2) {
          device.mem = [Number(payload.mem[0]), Number(payload.mem[1])];
        }
        if (Array.isArray(payload.disk) && payload.disk.length === 2) {
          device.disk = [Number(payload.disk[0]), Number(payload.disk[1])];
        }
        const diskVolumes = sanitizeDiskVolumes(payload.diskVolumes);
        if (diskVolumes !== undefined) {
          device.diskVolumes = diskVolumes;
        }
        const latency = asString(payload.latency);
        if (latency !== undefined) device.latency = latency;
        const uptime = asString(payload.uptime);
        if (uptime !== undefined) device.uptime = uptime;
        const tailscaleIp = asString(payload.tailscaleIp);
        if (tailscaleIp !== undefined) device.tailscaleIp = tailscaleIp;
        const capabilities = asStringArray(payload.capabilities);
        if (capabilities !== undefined) device.capabilities = capabilities;
        const tools = asStringArray(payload.tools);
        if (tools !== undefined) {
          device.tools = tools;
          affectsAccounts = true;
        }
        const cliProviders = sanitizeCliProviders(payload.cliProviders);
        if (cliProviders !== undefined) {
          device.cliProviders = cliProviders;
          affectsAccounts = true;
        }
        const cliAccounts = sanitizeCliAccounts(payload.cliAccounts);
        if (cliAccounts !== undefined) {
          device.cliAccounts = cliAccounts;
          affectsAccounts = true;
        }
        const repos = asStringArray(payload.repos);
        if (repos !== undefined) device.repos = repos;
      }
      if (affectsAccounts) {
        syncAccountsFromDevices(state, beforeAccounts, false);
        reconcileSelectedModels(state);
      }
      break;
    }

    case 'device.removed': {
      const beforeAccounts = detectOnlineAccounts(state.devices);
      state.devices = state.devices.filter((d) => d.id !== event.entityId);
      syncAccountsFromDevices(state, beforeAccounts, false);
      reconcileSelectedModels(state);
      break;
    }

    case 'integration.toggled': {
      if (asBoolean(payload.deleted) === true || asBoolean(payload.removed) === true) {
        state.integrations = state.integrations.filter((it) => it.id !== event.entityId);
        break;
      }
      const item = state.integrations.find((it) => it.id === event.entityId);
      if (item) {
        item.on = asBoolean(payload.on) ?? !item.on;
        const name = asString(payload.name);
        if (name !== undefined) item.name = name;
        const desc = asString(payload.desc);
        if (desc !== undefined) item.desc = desc;
        const where = asStringArray(payload.where);
        if (where !== undefined) item.where = where;
      }
      break;
    }

    case 'integration.added': {
      const raw =
        payload.integration && typeof payload.integration === 'object'
          ? asRecord(payload.integration)
          : payload;
      const id = asString(raw.id) ?? event.entityId;
      const item: IntegrationItem = {
        id,
        cat: (asString(raw.cat) as IntegrationCategory | undefined) ?? 'mcp',
        name: asString(raw.name) ?? id,
        desc: asString(raw.desc),
        icon: asString(raw.icon) ?? 'plug',
        where: asStringArray(raw.where) ?? [],
        on: asBoolean(raw.on) ?? true,
      };
      const idx = state.integrations.findIndex((it) => it.id === id);
      if (idx >= 0) {
        state.integrations[idx] = item;
      } else {
        state.integrations.push(item);
      }
      break;
    }

    case 'setting.updated': {
      const rawPatch =
        payload.patch && typeof payload.patch === 'object'
          ? asRecord(payload.patch)
          : payload;
      const sanitizedPatch = structuredClone(rawPatch);
      delete sanitizedPatch.sandbox;

      if (sanitizedPatch.mainEffort !== undefined) {
        const effort = sanitizeReasoningEffort(sanitizedPatch.mainEffort);
        if (effort !== undefined) sanitizedPatch.mainEffort = effort;
        else delete sanitizedPatch.mainEffort;
      }
      if (sanitizedPatch.hiddenAgents !== undefined) {
        const hiddenAgents = asStringArray(sanitizedPatch.hiddenAgents);
        if (hiddenAgents !== undefined) sanitizedPatch.hiddenAgents = hiddenAgents;
        else delete sanitizedPatch.hiddenAgents;
      }
      if (sanitizedPatch.hiddenModels !== undefined) {
        const hiddenModels = asStringArray(sanitizedPatch.hiddenModels);
        if (hiddenModels !== undefined) sanitizedPatch.hiddenModels = hiddenModels;
        else delete sanitizedPatch.hiddenModels;
      }
      if (
        sanitizedPatch.accounts &&
        typeof sanitizedPatch.accounts === 'object' &&
        !Array.isArray(sanitizedPatch.accounts)
      ) {
        const rawAcc = sanitizedPatch.accounts as Record<string, unknown>;
        const cleanAcc: Record<string, boolean> = {};
        for (const key of ['claude', 'codex', 'antigravity', 'github'] as const) {
          if (typeof rawAcc[key] === 'boolean') {
            cleanAcc[key] = rawAcc[key];
          }
        }
        sanitizedPatch.accounts = cleanAcc;
      }

      deepMergePlain(
        state.settings as unknown as Record<string, unknown>,
        sanitizedPatch,
      );
      const picked = pickPreferredModels(sanitizedPatch);
      if (Object.keys(picked).length > 0) {
        state.settings.preferredModels = { ...state.settings.preferredModels, ...picked };
      }
      if (
        'hiddenAgents' in sanitizedPatch ||
        'hiddenModels' in sanitizedPatch ||
        'accounts' in sanitizedPatch
      ) {
        reconcileSelectedModels(state);
      }
      break;
    }

    /* ========================================================================
     * Usage
     * ====================================================================== */
    case 'usage.logged': {
      const raw =
        payload.log && typeof payload.log === 'object'
          ? asRecord(payload.log)
          : payload;
      const model = asString(raw.model) ?? state.settings.mainModel;
      const input = Math.max(0, Math.floor(asNumber(raw.input) ?? 0));
      const cache = Math.max(0, Math.floor(asNumber(raw.cache) ?? 0));
      const output = Math.max(0, Math.floor(asNumber(raw.output) ?? 0));
      const ok = asBoolean(raw.ok) ?? true;
      const cost =
        asNumber(raw.cost) ??
        (ok ? calculateRequestCost(model, input, cache, output, state.modelPrices) : 0);

      const log: UsageRequestLog = {
        id: asString(raw.id) ?? event.entityId,
        time: asString(raw.time) ?? deterministicHmsTime(event.ts),
        session: asString(raw.session) ?? 'main',
        model,
        input,
        cache,
        output,
        ok,
        err: asString(raw.err) ?? '',
        ttft: Math.max(0, asNumber(raw.ttft) ?? 0),
        tps: Math.max(0, asNumber(raw.tps) ?? 0),
        dur: Math.max(0, asNumber(raw.dur) ?? 0),
        cost: Math.max(0, cost),
      };
      state.usageLogs.unshift(log);
      if (state.usageLogs.length > MAX_USAGE_LOGS) {
        state.usageLogs.length = MAX_USAGE_LOGS;
      }

      const hour = asNumber(payload.hour) ?? deterministicHour(event.ts);
      if (hour !== null && hour >= 0 && hour < state.hourlyTokensK.length) {
        const addedK = (input + output) / 1000;
        state.hourlyTokensK[hour] =
          Math.round((state.hourlyTokensK[hour] + addedK) * 100) / 100;
      }
      break;
    }

    /* ========================================================================
     * Catalog, Benchmarks, Routing & Orchestration Guide
     * ====================================================================== */
    case 'catalog.synced': {
      if (Array.isArray(payload.vendors)) {
        state.vendors = structuredClone(payload.vendors as Vendor[]);
      }
      if (payload.modelPrices && typeof payload.modelPrices === 'object') {
        state.modelPrices = structuredClone(
          payload.modelPrices as Record<string, ModelPrice>,
        );
      }
      if (Array.isArray(payload.models)) {
        const { models, remap } = sanitizeCatalogModels(payload.models as ModelDefinition[]);
        state.models = models;
        applyModelRemapsToSnapshot(state as unknown as Record<string, unknown>, remap);
      }
      const sanitizedAccounts = sanitizeCliAccounts(payload.cliAccounts);
      if (sanitizedAccounts !== undefined) {
        state.cliAccounts = sanitizedAccounts;
        state.settings.accounts = {
          claude: sanitizedAccounts.some(
            (a) => a.provider === 'claude' && a.authenticated === true,
          ),
          codex: sanitizedAccounts.some(
            (a) => a.provider === 'codex' && a.authenticated === true,
          ),
          antigravity: sanitizedAccounts.some(
            (a) => a.provider === 'antigravity' && a.authenticated === true,
          ),
          github: sanitizedAccounts.some(
            (a) => a.provider === 'github' && a.authenticated === true,
          ),
        };
      }
      if (payload.mode === 'live' || payload.mode === 'empty') {
        state.mode = payload.mode as WorkspaceMode;
      }
      reconcileSelectedModels(state);
      break;
    }

    case 'benchmark.score.set': {
      const benchId =
        asString(payload.benchmarkId) ?? asString(payload.domain) ?? event.entityId;
      const modelId = asString(payload.modelId);
      const fetchedAt = asString(payload.fetchedAt) ?? event.ts;
      const sourceLabel = asString(payload.source) ?? asString(payload.src) ?? '手动录入';

      if (modelId && benchId) {
        if (payload.score === null) {
          const existing = state.benchmarks[benchId];
          if (existing) {
            delete existing.scores[modelId];
            existing.fetchedAt = fetchedAt;
          }
          state.settings.benchmarks.updatedAt = fetchedAt;
        } else {
          const score = asNumber(payload.score);
          if (score !== undefined) {
            if (!state.benchmarks[benchId]) {
              const domainDef = state.benchmarkDomains.find((d) => d.id === benchId);
              state.benchmarks[benchId] = {
                id: benchId,
                name: asString(payload.name) ?? domainDef?.name ?? benchId,
                what: asString(payload.what) ?? '',
                src: sourceLabel,
                unit: payload.unit === 'Elo' ? 'Elo' : '%',
                scores: {},
                verified: asBoolean(payload.verified) ?? true,
              };
            }
            const bench = state.benchmarks[benchId];
            bench.scores[modelId] = score;
            bench.src = sourceLabel;
            bench.fetchedAt = fetchedAt;
            if (typeof payload.sourceUrl === 'string') {
              bench.sourceUrl = payload.sourceUrl;
            }
            if (typeof payload.verified === 'boolean') {
              bench.verified = payload.verified;
            }
            if (typeof payload.cohort === 'string') {
              bench.cohort = payload.cohort;
            }
            state.settings.benchmarks.updatedAt = fetchedAt;
          }
        }
      }
      break;
    }

    case 'benchmark.updated':
    case 'benchmark.refreshed': {
      const replace = asBoolean(payload.replace) === true;
      if (replace) {
        state.benchmarks = {};
      }

      if (Array.isArray(payload.benchmarks)) {
        for (const item of payload.benchmarks as ModelBenchmark[]) {
          if (!item || typeof item !== 'object' || typeof item.id !== 'string') continue;
          state.benchmarks[item.id] = structuredClone(item);
        }
      } else if (payload.benchmarks && typeof payload.benchmarks === 'object') {
        const updates = asRecord(payload.benchmarks);
        for (const [benchId, rawBench] of Object.entries(updates)) {
          if (!rawBench || typeof rawBench !== 'object') continue;
          const benchObj = asRecord(rawBench);
          if (state.benchmarks[benchId] && !replace) {
            const existing = state.benchmarks[benchId];
            if (typeof benchObj.name === 'string') existing.name = benchObj.name;
            if (typeof benchObj.what === 'string') existing.what = benchObj.what;
            if (typeof benchObj.src === 'string') existing.src = benchObj.src;
            if (benchObj.unit === '%' || benchObj.unit === 'Elo') existing.unit = benchObj.unit;
            if (typeof benchObj.sourceUrl === 'string') existing.sourceUrl = benchObj.sourceUrl;
            if (typeof benchObj.fetchedAt === 'string') existing.fetchedAt = benchObj.fetchedAt;
            if (typeof benchObj.verified === 'boolean') existing.verified = benchObj.verified;
            if (typeof benchObj.cohort === 'string') existing.cohort = benchObj.cohort;
            else if (benchObj.cohort === null) delete existing.cohort;
            if (benchObj.scores && typeof benchObj.scores === 'object') {
              Object.assign(
                existing.scores,
                benchObj.scores as Record<string, number>,
              );
            } else {
              // Allow direct modelId -> score map
              for (const [k, v] of Object.entries(benchObj)) {
                if (typeof v === 'number') {
                  existing.scores[k] = v;
                }
              }
            }
          } else {
            state.benchmarks[benchId] = structuredClone(rawBench as ModelBenchmark);
          }
        }
      } else if (payload.benchmark && typeof payload.benchmark === 'object') {
        const bench = structuredClone(payload.benchmark as ModelBenchmark);
        state.benchmarks[bench.id] = bench;
      } else if (
        state.benchmarks[event.entityId] &&
        payload.scores &&
        typeof payload.scores === 'object'
      ) {
        Object.assign(
          state.benchmarks[event.entityId].scores,
          payload.scores as Record<string, number>,
        );
        if (typeof payload.sourceUrl === 'string') {
          state.benchmarks[event.entityId].sourceUrl = payload.sourceUrl;
        }
        if (typeof payload.fetchedAt === 'string') {
          state.benchmarks[event.entityId].fetchedAt = payload.fetchedAt;
        }
        if (typeof payload.verified === 'boolean') {
          state.benchmarks[event.entityId].verified = payload.verified;
        }
        if (typeof payload.cohort === 'string') {
          state.benchmarks[event.entityId].cohort = payload.cohort;
        } else if (payload.cohort === null) {
          delete state.benchmarks[event.entityId].cohort;
        }
      }

      if (payload.modelPrices && typeof payload.modelPrices === 'object') {
        Object.assign(
          state.modelPrices,
          structuredClone(payload.modelPrices as Record<string, ModelPrice>),
        );
      }

      state.settings.benchmarks.updatedAt =
        asString(payload.fetchedAt) ?? asString(payload.updatedAt) ?? shortTime;
      break;
    }

    case 'route.updated': {
      const routeId = event.entityId;
      const existing = state.routingRules[routeId];
      if (existing) {
        const name = asString(payload.name);
        if (name !== undefined) existing.name = name;
        const strategy = asString(payload.strategy) as RoutingStrategy | undefined;
        if (strategy !== undefined) existing.strategy = strategy;
        const tolerancePct = asNumber(payload.tolerancePct);
        if (tolerancePct !== undefined) {
          existing.tolerancePct = Math.max(0, Math.min(100, tolerancePct));
        }
        const manualModel = asString(payload.manualModel);
        if (manualModel !== undefined) existing.manualModel = manualModel;
        const effort = sanitizeReasoningEffort(payload.effort);
        if (effort !== undefined) existing.effort = effort;
        if (payload.weights && typeof payload.weights === 'object') {
          existing.weights = upgradeRoutingWeights(
            routeId,
            structuredClone(payload.weights as Record<string, number>),
          );
        }
        if (
          Array.isArray(payload.typicalTokensK) &&
          payload.typicalTokensK.length === 2
        ) {
          existing.typicalTokensK = [
            Number(payload.typicalTokensK[0]),
            Number(payload.typicalTokensK[1]),
          ];
        }
      } else {
        const rule: RoutingRule = {
          id: routeId,
          name: asString(payload.name) ?? routeId,
          strategy: (asString(payload.strategy) as RoutingStrategy | undefined) ?? 'strongest',
          tolerancePct: asNumber(payload.tolerancePct) ?? 10,
          manualModel: asString(payload.manualModel) ?? 'auto',
          effort: sanitizeReasoningEffort(payload.effort),
          weights:
            payload.weights && typeof payload.weights === 'object'
              ? structuredClone(payload.weights as Record<string, number>)
              : {},
          typicalTokensK:
            Array.isArray(payload.typicalTokensK) && payload.typicalTokensK.length === 2
              ? [Number(payload.typicalTokensK[0]), Number(payload.typicalTokensK[1])]
              : [100, 20],
        };
        state.routingRules[routeId] = rule;
      }
      break;
    }

    case 'guide.updated': {
      if (asBoolean(payload.reset) === true) {
        state.orchestrationGuide = {
          content: DEFAULT_ORCHESTRATION_GUIDE,
          isCustom: false,
          updatedAt: asString(payload.updatedAt) ?? shortTime,
        };
      } else {
        state.orchestrationGuide = {
          content: asString(payload.content) ?? state.orchestrationGuide.content,
          isCustom: asBoolean(payload.isCustom) ?? true,
          updatedAt: asString(payload.updatedAt) ?? shortTime,
        };
      }
      break;
    }

    /* ========================================================================
     * Release & Workspace
     * ====================================================================== */
    case 'release.updated': {
      const relPayload =
        payload.release && typeof payload.release === 'object'
          ? asRecord(payload.release)
          : payload;
      const action = asString(relPayload.action) ?? asString(payload.action);
      if (action === 'update') {
        const nextVer =
          asString(relPayload.targetVersion) ??
          asString(payload.targetVersion) ??
          state.release.availableVersion;
        if (nextVer && nextVer !== state.release.currentVersion) {
          const prev = state.release.currentVersion;
          state.release.keptVersions = [
            prev,
            ...state.release.keptVersions.filter((v) => v !== prev && v !== nextVer),
          ].slice(0, 5);
          state.release.currentVersion = nextVer;
          state.release.availableVersion = null;
          state.release.phase = null;
          state.release.error = null;
          delete state.release.availableTag;
          delete state.release.availableUrl;
          delete state.release.availableAssetName;
          delete state.release.availableAssetSize;
          delete state.release.availableDownloadUrl;
          delete state.release.availableSha256;
          delete state.release.availableHotAssetName;
          delete state.release.availableHotAssetSize;
          delete state.release.availableHotDownloadUrl;
          delete state.release.availableHotSha256;
          state.release.updateKind = null;
          delete state.release.downloadedPath;
          delete state.release.downloadProgress;
          state.release.downloadSpeedBps = null;
          state.release.downloadedBytes = null;
          state.release.downloadTotalBytes = null;
          state.release.activeDownloadSource = null;
        }
      }

      const currentVersion = asString(relPayload.currentVersion);
      if (currentVersion !== undefined) state.release.currentVersion = currentVersion;
      if ('availableVersion' in relPayload) {
        const nextAvailable =
          relPayload.availableVersion === null
            ? null
            : (asString(relPayload.availableVersion) ?? null);
        state.release.availableVersion = nextAvailable;
        if (nextAvailable === null) {
          // When availableVersion is cleared to null (e.g., startup version reconciliation
          // or already up-to-date), clear all stale pending-update / download fields even
          // if undefined keys were stripped during JSON serialization.
          delete state.release.availableTag;
          delete state.release.availableUrl;
          delete state.release.availableAssetName;
          delete state.release.availableAssetSize;
          delete state.release.availableDownloadUrl;
          delete state.release.availableSha256;
          delete state.release.availableHotAssetName;
          delete state.release.availableHotAssetSize;
          delete state.release.availableHotDownloadUrl;
          delete state.release.availableHotSha256;
          state.release.updateKind = null;
          delete state.release.downloadedPath;
          delete state.release.downloadProgress;
          state.release.downloadSpeedBps = null;
          state.release.downloadedBytes = null;
          state.release.downloadTotalBytes = null;
          state.release.activeDownloadSource = null;
        }
      }
      if ('phase' in relPayload) {
        state.release.phase =
          relPayload.phase === null
            ? null
            : ((asString(relPayload.phase) as ReleasePhase) ?? null);
      }
      if ('repo' in relPayload) {
        const repo = asString(relPayload.repo);
        if (repo !== undefined) state.release.repo = repo;
        else delete state.release.repo;
      }
      if ('lastCheckedAt' in relPayload) {
        const lastCheckedAt = asString(relPayload.lastCheckedAt);
        if (lastCheckedAt !== undefined) state.release.lastCheckedAt = lastCheckedAt;
        else delete state.release.lastCheckedAt;
      }
      if ('availableTag' in relPayload) {
        const availableTag = asString(relPayload.availableTag);
        if (availableTag !== undefined) state.release.availableTag = availableTag;
        else delete state.release.availableTag;
      }
      if ('availableUrl' in relPayload) {
        const availableUrl = asString(relPayload.availableUrl);
        if (availableUrl !== undefined) state.release.availableUrl = availableUrl;
        else delete state.release.availableUrl;
      }
      if ('availableAssetName' in relPayload) {
        const availableAssetName = asString(relPayload.availableAssetName);
        if (availableAssetName !== undefined) state.release.availableAssetName = availableAssetName;
        else delete state.release.availableAssetName;
      }
      if ('availableAssetSize' in relPayload) {
        const availableAssetSize = asNumber(relPayload.availableAssetSize);
        if (availableAssetSize !== undefined) state.release.availableAssetSize = availableAssetSize;
        else delete state.release.availableAssetSize;
      }
      if ('availableDownloadUrl' in relPayload) {
        const availableDownloadUrl = asString(relPayload.availableDownloadUrl);
        if (availableDownloadUrl !== undefined) {
          state.release.availableDownloadUrl = availableDownloadUrl;
        } else {
          delete state.release.availableDownloadUrl;
        }
      }
      if ('availableSha256' in relPayload) {
        const availableSha256 = asString(relPayload.availableSha256);
        if (availableSha256 !== undefined) state.release.availableSha256 = availableSha256;
        else delete state.release.availableSha256;
      }
      if ('availableHotAssetName' in relPayload) {
        const availableHotAssetName = asString(relPayload.availableHotAssetName);
        if (availableHotAssetName !== undefined) {
          state.release.availableHotAssetName = availableHotAssetName;
        } else {
          delete state.release.availableHotAssetName;
        }
      }
      if ('availableHotAssetSize' in relPayload) {
        const availableHotAssetSize = asNumber(relPayload.availableHotAssetSize);
        if (availableHotAssetSize !== undefined) {
          state.release.availableHotAssetSize = availableHotAssetSize;
        } else {
          delete state.release.availableHotAssetSize;
        }
      }
      if ('availableHotDownloadUrl' in relPayload) {
        const availableHotDownloadUrl = asString(relPayload.availableHotDownloadUrl);
        if (availableHotDownloadUrl !== undefined) {
          state.release.availableHotDownloadUrl = availableHotDownloadUrl;
        } else {
          delete state.release.availableHotDownloadUrl;
        }
      }
      if ('availableHotSha256' in relPayload) {
        const availableHotSha256 = asString(relPayload.availableHotSha256);
        if (availableHotSha256 !== undefined) {
          state.release.availableHotSha256 = availableHotSha256;
        } else {
          delete state.release.availableHotSha256;
        }
      }
      if ('updateKind' in relPayload) {
        if (relPayload.updateKind === 'hot' || relPayload.updateKind === 'full') {
          state.release.updateKind = relPayload.updateKind;
        } else {
          state.release.updateKind = null;
        }
      }
      if ('downloadedPath' in relPayload) {
        const downloadedPath = asString(relPayload.downloadedPath);
        if (downloadedPath !== undefined) state.release.downloadedPath = downloadedPath;
        else delete state.release.downloadedPath;
      }
      if ('downloadProgress' in relPayload) {
        const downloadProgress = asNumber(relPayload.downloadProgress);
        if (downloadProgress !== undefined) {
          state.release.downloadProgress = Math.max(0, Math.min(1, downloadProgress));
        } else {
          delete state.release.downloadProgress;
        }
      }
      if ('downloadSpeedBps' in relPayload) {
        const downloadSpeedBps = asNumber(relPayload.downloadSpeedBps);
        state.release.downloadSpeedBps =
          downloadSpeedBps !== undefined ? Math.max(0, downloadSpeedBps) : null;
      }
      if ('downloadedBytes' in relPayload) {
        const downloadedBytes = asNumber(relPayload.downloadedBytes);
        state.release.downloadedBytes =
          downloadedBytes !== undefined ? Math.max(0, Math.floor(downloadedBytes)) : null;
      }
      if ('downloadTotalBytes' in relPayload) {
        const downloadTotalBytes = asNumber(relPayload.downloadTotalBytes);
        state.release.downloadTotalBytes =
          downloadTotalBytes !== undefined ? Math.max(0, Math.floor(downloadTotalBytes)) : null;
      }
      if ('activeDownloadSource' in relPayload) {
        state.release.activeDownloadSource =
          relPayload.activeDownloadSource === null
            ? null
            : (asString(relPayload.activeDownloadSource) ?? null);
      }
      if ('error' in relPayload) {
        state.release.error =
          relPayload.error === null ? null : (asString(relPayload.error) ?? null);
      }
      const keptVersions = asStringArray(relPayload.keptVersions);
      if (keptVersions !== undefined) state.release.keptVersions = keptVersions;
      if (Array.isArray(relPayload.releases)) {
        state.release.releases = structuredClone(relPayload.releases as ReleaseEntry[]);
      }
      if (relPayload.addRelease && typeof relPayload.addRelease === 'object') {
        state.release.releases.unshift(structuredClone(relPayload.addRelease as ReleaseEntry));
      }
      if (relPayload.devBuild && typeof relPayload.devBuild === 'object') {
        Object.assign(state.release.devBuild, structuredClone(asRecord(relPayload.devBuild)));
      }
      if (payload.settings && typeof payload.settings === 'object') {
        deepMergePlain(
          state.settings.release as unknown as Record<string, unknown>,
          asRecord(payload.settings),
        );
      }
      break;
    }

    case 'release.rolled-back': {
      const targetVersion =
        asString(payload.targetVersion) ?? state.release.keptVersions[0];
      if (targetVersion && targetVersion !== state.release.currentVersion) {
        const prev = state.release.currentVersion;
        state.release.currentVersion = targetVersion;
        state.release.keptVersions = [
          prev,
          ...state.release.keptVersions.filter((v) => v !== targetVersion && v !== prev),
        ].slice(0, 5);
      }
      state.release.phase = null;
      state.release.error = null;
      state.release.updateKind = null;
      delete state.release.downloadedPath;
      delete state.release.downloadProgress;
      state.release.downloadSpeedBps = null;
      state.release.downloadedBytes = null;
      state.release.downloadTotalBytes = null;
      state.release.activeDownloadSource = null;
      // Per docs/04 section 5: rolling back pauses auto-updates until manually re-enabled.
      if (asBoolean(payload.keepAutoUpdate) !== true) {
        state.settings.release.auto = false;
      }
      break;
    }

    case 'workspace.reset': {
      const next = createInitialWorkspaceState();
      next.lastEventSeq = event.seq;
      return next;
    }

    default: {
      const _exhaustive: never = event.type;
      throw new Error(`Unhandled canonical event type: ${String(_exhaustive)}`);
    }
  }

  state.lastEventSeq = event.seq;
  return state;
}

/**
 * Pure, deterministic event reducer.
 * Never mutates the input `state` snapshot; returns the next `WorkspaceSnapshot`.
 */
export function applyEvent(
  state: WorkspaceSnapshot,
  event: CanonicalEvent,
): WorkspaceSnapshot {
  const draft = structuredClone(state);
  return applyEventInPlace(draft, event);
}

/**
 * Deterministically rebuilds a `WorkspaceSnapshot` read model by folding an
 * ordered sequence of canonical events onto `baseState`.
 */
export function rebuildProjection(
  baseState: WorkspaceSnapshot,
  events: readonly CanonicalEvent[],
): WorkspaceSnapshot {
  let current = structuredClone(baseState);
  for (const event of events) {
    current = applyEventInPlace(current, event);
  }
  return current;
}

export type SettingsPatch = Partial<AppSettings>;
