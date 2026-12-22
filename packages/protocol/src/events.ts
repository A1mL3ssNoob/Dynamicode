import { z } from 'zod';

export const EventActorKindSchema = z.enum([
  'user',
  'bot',
  'worker',
  'system',
  'reviewer',
  'scheduler',
]);
export type EventActorKind = z.infer<typeof EventActorKindSchema>;

export const EventActorSchema = z.object({
  kind: EventActorKindSchema,
  id: z.string().min(1),
  name: z.string().optional(),
});
export type EventActor = z.infer<typeof EventActorSchema>;

export const EntityTypeSchema = z.enum([
  'chat',
  'channel',
  'project',
  'bot',
  'thread',
  'session',
  'transcript',
  'ask',
  'approval',
  'handoff',
  'issue',
  'triage',
  'schedule',
  'review',
  'ci',
  'proto',
  'design-system',
  'device',
  'integration',
  'setting',
  'usage',
  'catalog',
  'benchmark',
  'route',
  'guide',
  'release',
  'workspace',
]);
export type EntityType = z.infer<typeof EntityTypeSchema>;

export const CanonicalEventTypeSchema = z.enum([
  // Chat
  'chat.message.created',
  // Channel
  'channel.created',
  'channel.updated',
  'channel.archived',
  'channel.deleted',
  // Project
  'project.created',
  'project.updated',
  'project.deleted',
  // Bot
  'bot.updated',
  'bot.memory.added',
  'bot.memory.removed',
  // Thread
  'thread.created',
  'thread.updated',
  'thread.timeline.appended',
  'thread.archived',
  'thread.deleted',
  // Session
  'session.created',
  'session.updated',
  'session.paused',
  'session.resumed',
  'session.stopped',
  'session.model.switched',
  'session.device.switched',
  'session.archived',
  'session.deleted',
  // Transcript
  'transcript.entry.appended',
  'transcript.entry.updated',
  // Ask & Approval & Handoff
  'ask.created',
  'approval.resolved',
  'handoff.created',
  // Task board: Issues, Triage, Schedules
  'issue.created',
  'issue.updated',
  'issue.deleted',
  'triage.created',
  'triage.accepted',
  'triage.dismissed',
  'schedule.created',
  'schedule.updated',
  'schedule.deleted',
  'schedule.run.recorded',
  // Review & CI
  'review.started',
  'review.completed',
  'review.comment.action',
  'review.merged',
  'ci.run.started',
  'ci.run.updated',
  'ci.run.retried',
  // Prototype & Design System
  'proto.page.created',
  'proto.page.updated',
  'proto.page.confirmed',
  'design-system.created',
  'design-system.updated',
  // Devices, Integrations & Settings
  'device.registered',
  'device.status.updated',
  'device.removed',
  'integration.toggled',
  'integration.added',
  'setting.updated',
  // Usage
  'usage.logged',
  // Catalog, Benchmarks, Routing & Guide
  'catalog.synced',
  'benchmark.refreshed',
  'benchmark.updated',
  'benchmark.score.set',
  'route.updated',
  'guide.updated',
  // Release & Workspace
  'release.updated',
  'release.rolled-back',
  'workspace.reset',
]);
export type CanonicalEventType = z.infer<typeof CanonicalEventTypeSchema>;

export const CanonicalEventSchema = z.object({
  id: z.string().min(1),
  seq: z.number().int().nonnegative(),
  ts: z.string().min(1),
  type: CanonicalEventTypeSchema,
  actor: EventActorSchema,
  entityType: EntityTypeSchema,
  entityId: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
});
export type CanonicalEvent = z.infer<typeof CanonicalEventSchema>;

export const NewCanonicalEventSchema = z.object({
  id: z.string().min(1).optional(),
  ts: z.string().min(1).optional(),
  type: CanonicalEventTypeSchema,
  actor: EventActorSchema,
  entityType: EntityTypeSchema,
  entityId: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
});
export type NewCanonicalEvent = z.infer<typeof NewCanonicalEventSchema>;
