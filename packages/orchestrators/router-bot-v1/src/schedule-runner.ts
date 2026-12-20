import crypto from 'node:crypto';
import { z } from 'zod';
import {
  ScheduleFreqSchema,
  ScheduleNotifySchema,
  ScheduleRunSchema,
  ScheduleUntilSchema,
  type ScheduleFreq,
  type ScheduleItem,
  type ScheduleNotify,
  type ScheduleRun,
  type ScheduleRunStatus,
  type ScheduleUntil,
} from '@dynamic/protocol';

export type ScheduleNotifyPolicy = ScheduleNotify | 'finding';

export const ParsedScheduleSpecSchema = z.object({
  name: z.string().min(1),
  prompt: z.string().min(1),
  freq: ScheduleFreqSchema,
  every: z.string().optional(),
  day: z.string().optional(),
  time: z.string().min(1),
  notify: ScheduleNotifySchema,
  until: ScheduleUntilSchema,
  stopCondition: z.string().optional(),
  nextRunAt: z.string().min(1),
});
export type ParsedScheduleSpec = z.infer<typeof ParsedScheduleSpecSchema>;

export interface ScheduleExecutionOutcome {
  status: ScheduleRunStatus;
  summary: string;
  hasFinding?: boolean;
  changed?: boolean;
  goalAchieved?: boolean;
  requiresAction?: boolean;
}

export type ScheduleExecutor = (
  schedule: ScheduleItem,
  now: Date,
) => Promise<ScheduleExecutionOutcome> | ScheduleExecutionOutcome;

export interface ScheduleTickOutcome {
  scheduleId: string;
  scheduleName: string;
  run: ScheduleRun;
  shouldNotify: boolean;
  shouldDisable: boolean;
  shouldOpenThread: boolean;
  notifyReason: string;
  goalAchieved: boolean;
  nextRunAt: string | null;
}

export interface ScheduleTickSummary {
  evaluatedAt: string;
  dueCount: number;
  outcomes: ScheduleTickOutcome[];
}

const WEEKDAY_CN_MAP: Record<string, number> = {
  日: 0,
  天: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
};

const WEEKDAY_NUM_TO_CN: Record<number, string> = {
  0: '周日',
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
};

const WEEKDAY_EN_MAP: Record<string, number> = {
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  wednesday: 3,
  wed: 3,
  thursday: 4,
  thu: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
};

const CN_DIGIT_MAP: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

function parseChineseOrArabicNumber(token: string): number | null {
  const trimmed = token.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10);
  }
  if (trimmed === '十') return 10;
  if (trimmed.length === 1 && trimmed in CN_DIGIT_MAP) {
    return CN_DIGIT_MAP[trimmed];
  }
  if (trimmed.startsWith('十') && trimmed.length === 2 && trimmed[1] in CN_DIGIT_MAP) {
    return 10 + CN_DIGIT_MAP[trimmed[1]];
  }
  if (trimmed.endsWith('十') && trimmed.length === 2 && trimmed[0] in CN_DIGIT_MAP) {
    return CN_DIGIT_MAP[trimmed[0]] * 10;
  }
  if (
    trimmed.length === 3 &&
    trimmed[1] === '十' &&
    trimmed[0] in CN_DIGIT_MAP &&
    trimmed[2] in CN_DIGIT_MAP
  ) {
    return CN_DIGIT_MAP[trimmed[0]] * 10 + CN_DIGIT_MAP[trimmed[2]];
  }
  return null;
}

export function normalizeNotifyPolicy(policy: ScheduleNotifyPolicy): ScheduleNotify {
  return policy === 'finding' ? 'found' : policy;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatHm(hour: number, minute: number): string {
  return `${pad2(Math.max(0, Math.min(23, hour)))}:${pad2(Math.max(0, Math.min(59, minute)))}`;
}

function parseClockTime(text: string): { time: string; matchedSpan?: string } {
  // 1. Explicit HH:MM (with optional AM/PM or Chinese period)
  const hmMatch =
    /(早上|早晨|上午|中午|下午|傍晚|晚上|凌晨)?\s*(\d{1,2})\s*[:：]\s*(\d{2})\s*(am|pm)?/i.exec(
      text,
    );
  if (hmMatch) {
    const period = hmMatch[1] ?? '';
    let hour = Number.parseInt(hmMatch[2], 10);
    const minute = Number.parseInt(hmMatch[3], 10);
    const ampm = (hmMatch[4] ?? '').toLowerCase();

    if (ampm === 'pm' && hour < 12) hour += 12;
    if (ampm === 'am' && hour === 12) hour = 0;
    if ((period === '下午' || period === '傍晚' || period === '晚上') && hour < 12) {
      hour += 12;
    }
    if (period === '中午' && hour < 11) {
      hour += 12;
    }
    return { time: formatHm(hour, minute), matchedSpan: hmMatch[0] };
  }

  // 2. Chinese clock expressions: "早上 9 点半", "晚上 8 点", "上午十点十五"
  const cnClock =
    /(早上|早晨|上午|中午|下午|傍晚|晚上|凌晨)?\s*([0-9一二两三四五六七八九十]{1,3})\s*点\s*(半|([0-9一二两三四五六七八九十]{1,3})\s*分?)?/.exec(
      text,
    );
  if (cnClock) {
    const period = cnClock[1] ?? '';
    const parsedHour = parseChineseOrArabicNumber(cnClock[2]);
    if (parsedHour !== null) {
      let hour = parsedHour;
      let minute = 0;
      if (cnClock[3] === '半') {
        minute = 30;
      } else if (cnClock[4]) {
        minute = parseChineseOrArabicNumber(cnClock[4]) ?? 0;
      }
      if ((period === '下午' || period === '傍晚' || period === '晚上') && hour < 12) {
        hour += 12;
      }
      if (period === '中午' && hour < 11) {
        hour += 12;
      }
      if (period === '凌晨' && hour === 12) {
        hour = 0;
      }
      return { time: formatHm(hour, minute), matchedSpan: cnClock[0] };
    }
  }

  // 3. English "at 9am", "at 8 pm"
  const enAmPm = /\b(?:at\s+)?(\d{1,2})\s*(am|pm)\b/i.exec(text);
  if (enAmPm) {
    let hour = Number.parseInt(enAmPm[1], 10);
    const ampm = enAmPm[2].toLowerCase();
    if (ampm === 'pm' && hour < 12) hour += 12;
    if (ampm === 'am' && hour === 12) hour = 0;
    return { time: formatHm(hour, 0), matchedSpan: enAmPm[0] };
  }

  // 4. Period-only fallback
  if (/早上|早晨|上午/.test(text)) return { time: '09:00' };
  if (/中午/.test(text)) return { time: '12:00' };
  if (/下午/.test(text)) return { time: '14:00' };
  if (/傍晚|晚上/.test(text)) return { time: '20:00' };

  return { time: '09:00' };
}

export function parseIntervalToMs(every?: string): number | null {
  if (!every) return null;
  const trimmed = every.trim().toLowerCase();
  const match = /^(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|分钟|分|小时|天)$/i.exec(
    trimmed,
  );
  if (!match) return null;
  const amount = Number.parseInt(match[1], 10);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const unit = match[2];
  if (unit.startsWith('s')) return amount * 1000;
  if (unit === 'm' || unit.startsWith('min') || unit === '分钟' || unit === '分') {
    return amount * 60_000;
  }
  if (unit.startsWith('h') || unit === '小时') {
    return amount * 3_600_000;
  }
  if (unit.startsWith('d') || unit === '天') {
    return amount * 86_400_000;
  }
  return null;
}

function parseDayOfWeek(day?: string): number | null {
  if (!day) return null;
  const trimmed = day.trim().toLowerCase();
  const cnMatch = /(?:周|星期)([一二三四五六日天])/.exec(day);
  if (cnMatch && cnMatch[1] in WEEKDAY_CN_MAP) {
    return WEEKDAY_CN_MAP[cnMatch[1]];
  }
  if (trimmed in WEEKDAY_EN_MAP) {
    return WEEKDAY_EN_MAP[trimmed];
  }
  return null;
}

/**
 * Compute the next UTC/local Date when a schedule should run starting strictly after `fromDate`.
 */
export function computeNextRunAt(
  spec: Pick<ScheduleItem, 'freq' | 'time' | 'every' | 'day'>,
  fromDate: Date = new Date(),
): Date {
  const base = new Date(fromDate.getTime());

  if (spec.freq === 'every') {
    const intervalMs = parseIntervalToMs(spec.every) ?? 30 * 60_000;
    return new Date(base.getTime() + intervalMs);
  }

  const [hhRaw, mmRaw] = (spec.time || '09:00').split(':');
  const hour = Number.parseInt(hhRaw ?? '9', 10) || 0;
  const minute = Number.parseInt(mmRaw ?? '0', 10) || 0;

  const candidate = new Date(base.getTime());
  candidate.setSeconds(0, 0);
  candidate.setHours(hour, minute, 0, 0);

  if (candidate.getTime() <= base.getTime()) {
    candidate.setDate(candidate.getDate() + 1);
  }

  if (spec.freq === 'weekdays') {
    while (candidate.getDay() === 0 || candidate.getDay() === 6) {
      candidate.setDate(candidate.getDate() + 1);
    }
    return candidate;
  }

  if (spec.freq === 'weekly') {
    const targetDow = parseDayOfWeek(spec.day) ?? 5; // default Friday
    while (candidate.getDay() !== targetDow) {
      candidate.setDate(candidate.getDate() + 1);
    }
    return candidate;
  }

  // 'daily' or 'once'
  return candidate;
}

function detectNotifyPolicy(text: string): ScheduleNotify {
  if (/失败才|报错才|出错才|失败时|only on fail|on failure|when.*fails?/i.test(text)) {
    return 'fail';
  }
  if (/有变化才|变动才|变化时|on change|when.*changes?/i.test(text)) {
    return 'change';
  }
  if (/每次都|都通知|都告诉我|总是通知|always notify|every time/i.test(text)) {
    return 'always';
  }
  return 'found';
}

function detectStopCondition(text: string): { until: ScheduleUntil; stopCondition?: string } {
  const cnStop =
    /(直到[^，。！？；\n]+|(?:过审|通过|完成|达标|上线|修复|恢复|达成|成功)(?:后|了)?(?:就|自动)?停(?:止)?|达到目标(?:后)?停止)/.exec(
      text,
    );
  if (cnStop) {
    return { until: 'goal', stopCondition: cnStop[1].trim() };
  }
  const enStop = /\b(stop when [^.!\n]+|until [^.!\n]+achieved|stop once [^.!\n]+)\b/i.exec(text);
  if (enStop) {
    return { until: 'goal', stopCondition: enStop[1].trim() };
  }
  return { until: 'never' };
}

function deriveScheduleName(prompt: string): string {
  const cleaned = prompt
    .replace(/^[，,。.\s帮我请]+/, '')
    .replace(/[。！!？?]+$/, '')
    .trim();
  if (!cleaned) return '定时巡检';
  return cleaned.length > 24 ? `${cleaned.slice(0, 24)}…` : cleaned;
}

function stripSchedulePrefix(rawText: string, patterns: RegExp[]): string {
  let out = rawText;
  for (const re of patterns) {
    out = out.replace(re, ' ');
  }
  out = out
    .replace(/^[，,、：:\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return out || rawText.trim();
}

/**
 * Parse natural-language Chinese or English schedule requests into a structured schedule spec.
 * Returns `null` if the input does not express a schedule request.
 */
export function parseNaturalSchedule(
  text: string,
  referenceDate: Date = new Date(),
): ParsedScheduleSpec | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  let freq: ScheduleFreq | null = null;
  let every: string | undefined;
  let day: string | undefined;
  const matchedPatterns: RegExp[] = [];

  // 1. Interval ("每隔 30 分钟", "每 2 小时", "every 30 minutes", "every 2 hours")
  const cnInterval = /每隔?\s*([0-9一二两三四五六七八九十]{1,3})\s*(分钟|分|小时|天)/.exec(trimmed);
  const enInterval = /\bevery\s+(\d+)\s*(min|mins|minute|minutes|hr|hrs|hour|hours|day|days)\b/i.exec(
    trimmed,
  );
  if (cnInterval) {
    const amount = parseChineseOrArabicNumber(cnInterval[1]);
    if (amount && amount > 0) {
      freq = 'every';
      const unitMap: Record<string, string> = { 分钟: 'm', 分: 'm', 小时: 'h', 天: 'd' };
      every = `${amount}${unitMap[cnInterval[2]] ?? 'm'}`;
      matchedPatterns.push(new RegExp(cnInterval[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
  } else if (enInterval) {
    const amount = Number.parseInt(enInterval[1], 10);
    if (amount > 0) {
      freq = 'every';
      const u = enInterval[2].toLowerCase();
      every = `${amount}${u.startsWith('h') ? 'h' : u.startsWith('d') ? 'd' : 'm'}`;
      matchedPatterns.push(new RegExp(enInterval[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
    }
  }

  // 2. Weekly ("每周五晚上 8 点", "每星期一上午 10 点", "every Friday at 8pm")
  if (!freq) {
    const cnWeekly = /每(?:周|星期)([一二三四五六日天])/.exec(trimmed);
    const enWeekly =
      /\bevery\s+(sunday|sun|monday|mon|tuesday|tue|wednesday|wed|thursday|thu|friday|fri|saturday|sat)\b/i.exec(
        trimmed,
      );
    if (cnWeekly && cnWeekly[1] in WEEKDAY_CN_MAP) {
      freq = 'weekly';
      day = WEEKDAY_NUM_TO_CN[WEEKDAY_CN_MAP[cnWeekly[1]]];
      matchedPatterns.push(/每(?:周|星期)[一二三四五六日天]/);
    } else if (enWeekly) {
      freq = 'weekly';
      const dow = WEEKDAY_EN_MAP[enWeekly[1].toLowerCase()];
      day = WEEKDAY_NUM_TO_CN[dow];
      matchedPatterns.push(
        /\bevery\s+(?:sunday|sun|monday|mon|tuesday|tue|wednesday|wed|thursday|thu|friday|fri|saturday|sat)\b/i,
      );
    }
  }

  // 3. Weekdays ("工作日 18:30", "周一到周五 9 点", "weekdays at 18:30")
  if (!freq) {
    if (/工作日|周一(?:到|至)周五|\bweekdays?\b/i.test(trimmed)) {
      freq = 'weekdays';
      matchedPatterns.push(/工作日|周一(?:到|至)周五|\bweekdays?\b/i);
    }
  }

  // 4. Daily ("每天早上 9 点", "每日 08:30", "daily at 9am", "every day at 09:00")
  if (!freq) {
    if (/每天|每日|\bdaily\b|\bevery\s+day\b/i.test(trimmed)) {
      freq = 'daily';
      matchedPatterns.push(/每天|每日|\bdaily\b|\bevery\s+day\b/i);
    }
  }

  // 5. One-shot ("仅一次", "一次性定时", "明天上午 10 点提醒我", "once at 14:00")
  if (!freq) {
    const explicitOnce = /仅一次|只跑一次|只执行一次|\bonce\s+at\b|\brun\s+once\b/i.test(trimmed);
    const timedReminder =
      /(?:今天|今晚|明天|后天)\s*(?:早上|早晨|上午|中午|下午|傍晚|晚上)?\s*(?:\d{1,2}[:：]\d{2}|[0-9一二两三四五六七八九十]{1,3}\s*点).*(?:提醒|定时|看一下|检查|查一下|发版|跑)/.test(
        trimmed,
      );
    if (explicitOnce || timedReminder) {
      freq = 'once';
      matchedPatterns.push(/仅一次|只跑一次|只执行一次|\bonce\s+at\b|\brun\s+once\b/i);
    }
  }

  if (!freq) {
    return null;
  }

  const clock = parseClockTime(trimmed);
  if (clock.matchedSpan) {
    matchedPatterns.push(new RegExp(clock.matchedSpan.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  }

  const time = freq === 'every' ? every ?? '30m' : clock.time;
  const notify = detectNotifyPolicy(trimmed);
  const { until, stopCondition } = detectStopCondition(trimmed);

  const prompt = stripSchedulePrefix(trimmed, [
    ...matchedPatterns,
    /(?:早上|早晨|上午|中午|下午|傍晚|晚上|凌晨)/,
    /^(?:请|帮我|麻烦|定时|自动|设个定时|建个定时任务|创建定时任务)+/,
  ]);

  const nextRunAt = computeNextRunAt({ freq, time, every, day }, referenceDate).toISOString();

  return ParsedScheduleSpecSchema.parse({
    name: deriveScheduleName(prompt),
    prompt,
    freq,
    ...(every ? { every } : {}),
    ...(day ? { day } : {}),
    time,
    notify,
    until,
    ...(stopCondition ? { stopCondition } : {}),
    nextRunAt,
  });
}

/**
 * Determine if a schedule should fire at `now` given its last run timestamp (if any).
 */
export function isScheduleDue(
  schedule: ScheduleItem,
  now: Date = new Date(),
  lastRunAt?: Date | null,
): boolean {
  if (!schedule.on) return false;

  if (schedule.freq === 'every') {
    const intervalMs = parseIntervalToMs(schedule.every ?? schedule.time) ?? 30 * 60_000;
    if (!lastRunAt) return true;
    return now.getTime() - lastRunAt.getTime() >= intervalMs;
  }

  if (schedule.freq === 'once') {
    if (schedule.runs.length > 0 || lastRunAt) return false;
  }

  const [hhRaw, mmRaw] = (schedule.time || '09:00').split(':');
  const targetHour = Number.parseInt(hhRaw ?? '9', 10);
  const targetMinute = Number.parseInt(mmRaw ?? '0', 10);
  if (!Number.isFinite(targetHour) || !Number.isFinite(targetMinute)) return false;

  const dow = now.getDay();
  if (schedule.freq === 'weekdays' && (dow === 0 || dow === 6)) {
    return false;
  }
  if (schedule.freq === 'weekly') {
    const targetDow = parseDayOfWeek(schedule.day);
    if (targetDow !== null && dow !== targetDow) return false;
  }

  const scheduledToday = new Date(now.getTime());
  scheduledToday.setHours(targetHour, targetMinute, 0, 0);

  if (now.getTime() < scheduledToday.getTime()) {
    return false;
  }

  if (lastRunAt && lastRunAt.getTime() >= scheduledToday.getTime()) {
    return false;
  }

  return true;
}

/**
 * Evaluate whether a schedule run should trigger a user notification under `notifyPolicy`.
 */
export function shouldNotifyForRun(
  policy: ScheduleNotifyPolicy,
  outcome: ScheduleExecutionOutcome,
): { notify: boolean; reason: string } {
  const normalized = normalizeNotifyPolicy(policy);

  if (outcome.goalAchieved) {
    return { notify: true, reason: '目标已达成，已自动停止该定时任务' };
  }

  switch (normalized) {
    case 'always':
      return { notify: true, reason: '策略为每次都通知' };
    case 'fail':
      return outcome.status === 'fail'
        ? { notify: true, reason: '执行失败，按失败通知策略提醒' }
        : { notify: false, reason: '执行正常，按失败才通知策略静默' };
    case 'change':
      return outcome.changed || outcome.status === 'fail'
        ? { notify: true, reason: '检测到状态变化，通知用户' }
        : { notify: false, reason: '状态无变化，静默跳过通知' };
    case 'found':
    default:
      return outcome.hasFinding || outcome.requiresAction || outcome.status === 'fail'
        ? { notify: true, reason: '发现需要关注的问题或结果' }
        : { notify: false, reason: '无异常发现，静默记录' };
  }
}

function formatRunTime(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * Cron / Interval Schedule Engine.
 * Tracks per-schedule last-run timestamps, evaluates due schedules on tick,
 * records ScheduleRuns, enforces notify policies and `stopWhenAchieved` (`until: 'goal'`),
 * and signals when a Thread should be opened for follow-up action.
 */
export class ScheduleRunner {
  private readonly lastRunMap = new Map<string, Date>();

  recordLastRun(scheduleId: string, at: Date): void {
    this.lastRunMap.set(scheduleId, at);
  }

  getLastRun(scheduleId: string): Date | undefined {
    return this.lastRunMap.get(scheduleId);
  }

  async evaluateTick(
    schedules: ScheduleItem[],
    now: Date,
    executor: ScheduleExecutor,
  ): Promise<ScheduleTickSummary> {
    const outcomes: ScheduleTickOutcome[] = [];

    for (const schedule of schedules) {
      const lastRunAt = this.lastRunMap.get(schedule.id) ?? null;
      if (!isScheduleDue(schedule, now, lastRunAt)) {
        continue;
      }

      const execResult = await executor(schedule, now);
      this.lastRunMap.set(schedule.id, now);

      const goalAchieved = Boolean(execResult.goalAchieved);
      const shouldDisable =
        schedule.freq === 'once' || (schedule.until === 'goal' && goalAchieved);

      const notifyDecision = shouldNotifyForRun(schedule.notify, execResult);
      const shouldOpenThread = Boolean(
        execResult.requiresAction ||
          execResult.status === 'fail' ||
          (execResult.hasFinding && normalizeNotifyPolicy(schedule.notify) !== 'fail'),
      );

      const run = ScheduleRunSchema.parse({
        id: `run-${schedule.id}-${crypto.randomBytes(3).toString('hex')}`,
        time: formatRunTime(now),
        st: execResult.status,
        sum:
          shouldDisable && goalAchieved
            ? `${execResult.summary}（目标已达成，已自动停止）`
            : execResult.summary,
        ...(schedule.thread ? { thread: schedule.thread } : {}),
      });

      const nextRunAt = shouldDisable
        ? null
        : computeNextRunAt(schedule, now).toISOString();

      outcomes.push({
        scheduleId: schedule.id,
        scheduleName: schedule.name,
        run,
        shouldNotify: notifyDecision.notify,
        shouldDisable,
        shouldOpenThread,
        notifyReason: notifyDecision.reason,
        goalAchieved,
        nextRunAt,
      });
    }

    return {
      evaluatedAt: now.toISOString(),
      dueCount: outcomes.length,
      outcomes,
    };
  }
}
