import React, { useEffect, useState } from 'react';
import type {
  Issue,
  IssueLabelDef,
  IssuePriority,
  IssueStatus,
  ModelDefinition,
  Project,
  ScheduleFreq,
  ScheduleItem,
  ScheduleNotify,
  ScheduleUntil,
  TriageDraft,
} from '@dynamic/protocol';
import { Icon } from '../../components/Icons';

export const ISSUE_STATUSES: Array<[IssueStatus, string]> = [
  ['review', '审查中'],
  ['progress', '进行中'],
  ['todo', '待办'],
  ['backlog', '待规划'],
  ['done', '已完成'],
  ['canceled', '已取消'],
];

export const STATUS_NAME: Record<IssueStatus, string> = {
  review: '审查中',
  progress: '进行中',
  todo: '待办',
  backlog: '待规划',
  done: '已完成',
  canceled: '已取消',
};

export const PRIORITIES: Array<[IssuePriority, string]> = [
  [1, '紧急'],
  [2, '高'],
  [3, '中'],
  [4, '低'],
  [0, '无优先级'],
];

export const PRI_NAME: Record<IssuePriority, string> = {
  1: '紧急',
  2: '高',
  3: '中',
  4: '低',
  0: '无优先级',
};

export const DEFAULT_ISSUE_LABELS: Record<string, IssueLabelDef> = {
  feat: { id: 'feat', name: '功能', color: '#0a84ff' },
  bug: { id: 'bug', name: 'Bug', color: '#ff3b30' },
  design: { id: 'design', name: '设计', color: '#af52de' },
  perf: { id: 'perf', name: '性能', color: '#ff9500' },
  be: { id: 'be', name: '后端', color: '#8e8e93' },
  fe: { id: 'fe', name: '前端', color: '#30b0c7' },
};

export function formatTimeNow(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function useElapsedText(active: boolean): string {
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    if (!active) {
      setElapsedMs(0);
      return;
    }
    const start = Date.now();
    setElapsedMs(0);
    const id = window.setInterval(() => {
      setElapsedMs(Date.now() - start);
    }, 100);
    return () => window.clearInterval(id);
  }, [active]);

  return `${(elapsedMs / 1000).toFixed(1)}s`;
}

export function whoName(who: string | null | undefined, models: ModelDefinition[]): string {
  if (!who) return '未指派';
  if (who === 'me') return '我';
  return models.find((m) => m.id === who)?.name ?? who;
}

export const StatusIcon: React.FC<{ status: IssueStatus }> = ({ status }) => {
  const colorMap: Record<IssueStatus, string> = {
    backlog: 'var(--text-400)',
    todo: 'var(--text-300)',
    progress: 'var(--accent)',
    review: '#ff9500',
    done: '#5e5ce6',
    canceled: 'var(--text-400)',
  };
  const c = colorMap[status] ?? 'var(--text-300)';

  return (
    <svg className="st-ic" viewBox="0 0 14 14" aria-hidden="true">
      {status !== 'done' && status !== 'canceled' && (
        <circle
          cx="7"
          cy="7"
          r="5.6"
          fill="none"
          stroke={c}
          strokeWidth="1.5"
          strokeDasharray={status === 'backlog' ? '1.6 1.9' : undefined}
        />
      )}
      {status === 'progress' && <path d="M7 3.6A3.4 3.4 0 0 1 7 10.4Z" fill={c} />}
      {status === 'review' && <path d="M7 3.6A3.4 3.4 0 1 1 3.6 7H7Z" fill={c} />}
      {status === 'done' && (
        <>
          <circle cx="7" cy="7" r="6.3" fill={c} />
          <path
            d="M4.5 7.2l1.7 1.7 3.4-3.6"
            fill="none"
            stroke="#fff"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
      {status === 'canceled' && (
        <>
          <circle cx="7" cy="7" r="6.3" fill={c} />
          <path d="M5 5l4 4M9 5l-4 4" stroke="#fff" strokeWidth="1.4" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
};

export const PriorityIcon: React.FC<{ pri: IssuePriority }> = ({ pri }) => {
  if (pri === 1) {
    return (
      <svg className="pri-ic" viewBox="0 0 14 14" aria-hidden="true">
        <rect x="1" y="1" width="12" height="12" rx="3" fill="#ff453a" />
        <path d="M7 3.8v4" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
        <circle cx="7" cy="10.2" r=".95" fill="#fff" />
      </svg>
    );
  }
  if (!pri) {
    return (
      <svg className="pri-ic" viewBox="0 0 14 14" aria-hidden="true">
        <g fill="var(--text-400)">
          <rect x="1.5" y="6.2" width="2.6" height="1.6" rx=".8" />
          <rect x="5.7" y="6.2" width="2.6" height="1.6" rx=".8" />
          <rect x="9.9" y="6.2" width="2.6" height="1.6" rx=".8" />
        </g>
      </svg>
    );
  }
  const onCount = pri === 2 ? 3 : pri === 3 ? 2 : 1;
  return (
    <svg className="pri-ic" viewBox="0 0 14 14" aria-hidden="true">
      {[0, 1, 2].map((idx) => (
        <rect
          key={idx}
          x={1.5 + idx * 4.2}
          y={9 - idx * 3}
          width="2.8"
          height={3 + idx * 3}
          rx=".8"
          fill={idx < onCount ? 'var(--text-200)' : 'var(--bg-500)'}
        />
      ))}
    </svg>
  );
};

export const WhoAvatar: React.FC<{
  who: string | null | undefined;
  models: ModelDefinition[];
}> = ({ who, models }) => {
  if (!who) return <span className="who none" />;
  if (who === 'me') return <span className="who me">我</span>;
  return (
    <span className="who ai" data-tip={whoName(who, models)}>
      <Icon name="sparkles" size="xs" />
    </span>
  );
};

export const LabelChips: React.FC<{
  labels: string[];
  labelDefs: Record<string, IssueLabelDef>;
}> = ({ labels, labelDefs }) => (
  <>
    {labels.map((id) => {
      const def = labelDefs[id] ?? DEFAULT_ISSUE_LABELS[id] ?? { id, name: id, color: '#8e8e93' };
      return (
        <span key={id} className="lbl-chip">
          <i style={{ background: def.color }} />
          {def.name}
        </span>
      );
    })}
  </>
);

export function draftFromText(
  text: string,
  projects: Project[],
  existingIssues: Issue[],
): TriageDraft {
  const has = (re: RegExp) => re.test(text);
  const fallbackProj = projects[0]?.id ?? 'default';
  const pickProj = (id: string) => (projects.some((p) => p.id === id) ? id : fallbackProj);
  const project = has(/后台|运营|导出|管理端/)
    ? pickProj('admin')
    : has(/ADE|Dynamicode|会话|任务板|原型工作台/)
      ? pickProj('ade')
      : pickProj('shop');
  const pri: IssuePriority = has(/崩|紧急|收不到|不能用|线上|挂了/)
    ? 1
    : has(/慢|卡|报错|失败/)
      ? 2
      : 3;
  const labels = [
    has(/崩|报错|失败|收不到|不能用|bug|Bug/)
      ? 'bug'
      : has(/慢|卡|性能/)
        ? 'perf'
        : has(/样式|设计|好看|颜色|页面/)
          ? 'design'
          : 'feat',
  ];
  const title =
    text
      .replace(/[，。,.!！?？]+$/, '')
      .replace(/^(帮我|能不能|我想|想要|希望)/, '')
      .slice(0, 26)
      .trim() || '新需求';
  const projName = projects.find((p) => p.id === project)?.name ?? '默认项目';

  // Detect possible duplicate against existing open issues by keyword overlap
  const keywords = title.match(/[\u4e00-\u9fa5]{2,}|[A-Za-z0-9_-]{3,}/g) ?? [];
  const dupIssue = existingIssues.find((iss) => {
    if (iss.status === 'done' || iss.status === 'canceled') return false;
    return keywords.some((kw) => kw.length >= 2 && iss.title.includes(kw));
  });

  const subs: string[] =
    labels[0] === 'bug'
      ? ['复现并定位根因', '修复并补充回归测试']
      : labels[0] === 'perf'
        ? ['性能分析与瓶颈确认', '优化实现并验证耗时']
        : ['确认交互与接口方案', '编码实现与自测'];

  return {
    title,
    project,
    pri,
    labels,
    ...(dupIssue ? { dup: dupIssue.id } : {}),
    desc: `来自你的原话：「${text}」。AI 判断这是${
      labels[0] === 'bug'
        ? '一个问题修复'
        : labels[0] === 'perf'
          ? '一个性能问题'
          : '一个新需求'
    }，放在「${projName}」。`,
    subs,
  };
}

/* ------------------------------------------------------------ Schedules */

export const FREQ_OPTIONS: Array<[ScheduleFreq, string]> = [
  ['daily', '每天'],
  ['weekdays', '工作日'],
  ['weekly', '每周'],
  ['every', '每隔一段时间'],
  ['once', '只一次'],
];

export const EVERY_OPTIONS: Array<[string, string]> = [
  ['15m', '15 分钟'],
  ['30m', '30 分钟'],
  ['1h', '1 小时'],
  ['2h', '2 小时'],
  ['6h', '6 小时'],
];

export const WEEK_DAYS = ['一', '二', '三', '四', '五', '六', '日'];

export const TIME_OPTIONS = [
  '07:00',
  '08:00',
  '08:30',
  '09:00',
  '12:00',
  '18:00',
  '20:00',
  '22:00',
  '23:00',
];

export const NOTIFY_OPTIONS: Array<[ScheduleNotify, string]> = [
  ['found', '有发现才告诉我'],
  ['always', '每次都告诉我'],
  ['change', '有变化才告诉我'],
  ['fail', '只在失败时告诉我'],
];

export const NOTIFY_HINT: Record<ScheduleNotify, string> = {
  found: '有发现才告诉你',
  always: '每次跑完都告诉你',
  change: '有变化才告诉你',
  fail: '只在失败时告诉我',
};

export const UNTIL_OPTIONS: Array<[ScheduleUntil, string]> = [
  ['never', '一直运行'],
  ['goal', '做到了就停'],
];

export function optLabel<T extends string>(list: Array<[T, string]>, value: string): string {
  return list.find(([k]) => k === value)?.[1] ?? value;
}

export function everyText(e?: string): string {
  if (!e) return '1 小时';
  const found = EVERY_OPTIONS.find(([k]) => k === e);
  if (found) return found[1];
  return e.replace('m', ' 分钟').replace('h', ' 小时');
}

export function freqText(sc: Pick<ScheduleItem, 'freq' | 'every' | 'day' | 'time'>): string {
  if (sc.freq === 'every') return `每 ${everyText(sc.every)}`;
  if (sc.freq === 'weekly') return `每周${sc.day || '一'} ${sc.time || '09:00'}`;
  if (sc.freq === 'once') return `${sc.time || '09:00'} 一次`;
  return `${optLabel(FREQ_OPTIONS, sc.freq)} ${sc.time || '09:00'}`;
}

export function nextRunText(sc: ScheduleItem): string {
  if (!sc.on) return '已暂停';
  if (sc.freq === 'every') return `${everyText(sc.every)}后`;
  if (sc.freq === 'weekly') return `周${sc.day || '一'} ${sc.time || '09:00'}`;
  return `${(sc.time || '09:00') > formatTimeNow() ? '今天' : '明天'} ${sc.time || '09:00'}`;
}

export interface ParsedSchedule {
  freq: ScheduleFreq;
  every?: string;
  day?: string;
  time: string;
  until: ScheduleUntil;
  notify: ScheduleNotify;
}

export function parseScheduleText(text: string): ParsedSchedule {
  const sc: ParsedSchedule = {
    freq: 'daily',
    time: '09:00',
    until: 'never',
    notify: 'always',
  };
  let m: RegExpMatchArray | null;
  if (/工作日/.test(text)) {
    sc.freq = 'weekdays';
  } else if ((m = text.match(/每(?:周|星期)([一二三四五六日天])/))) {
    sc.freq = 'weekly';
    sc.day = m[1] === '天' ? '日' : m[1];
  } else if (/每周|每星期/.test(text)) {
    sc.freq = 'weekly';
    sc.day = '一';
  } else if ((m = text.match(/每(?:隔)?\s*(\d+)\s*分钟/))) {
    sc.freq = 'every';
    sc.every = `${m[1]}m`;
  } else if ((m = text.match(/每(?:隔)?\s*(\d+)?\s*个?小时/))) {
    sc.freq = 'every';
    sc.every = `${m[1] || '1'}h`;
  } else if (/一次|明天|今天.*一次/.test(text)) {
    sc.freq = 'once';
  }

  if ((m = text.match(/(\d{1,2})[:：](\d{2})/))) {
    sc.time = `${m[1].padStart(2, '0')}:${m[2]}`;
  } else if ((m = text.match(/(早上|上午|中午|下午|晚上)?\s*(\d{1,2})\s*点(半)?/))) {
    let h = Number(m[2]);
    if (/下午|晚上/.test(m[1] || '') && h < 12) h += 12;
    sc.time = `${String(h).padStart(2, '0')}:${m[3] ? '30' : '00'}`;
  } else if (/晚上|每晚/.test(text)) {
    sc.time = '20:00';
  }

  if (sc.freq === 'every') {
    sc.time = '';
  }
  sc.until = /就停|为止|之后停/.test(text) ? 'goal' : 'never';
  sc.notify = /有.*(就|才)(告诉|通知|提醒)|变化/.test(text)
    ? /变化/.test(text)
      ? 'change'
      : 'found'
    : 'always';
  return sc;
}

export function deriveScheduleName(text: string): string {
  return (
    text
      .replace(
        /每天|每晚|每早|每个?工作日|每(?:周|星期)[一二三四五六日天]?|每(?:隔)?\s*\d*\s*(?:分钟|个?小时)|早上|上午|中午|下午|晚上|\d{1,2}[:：]\d{2}|\d{1,2}\s*点半?|定时|帮我|给我|都|一下|[，。,.!！?？]/g,
        '',
      )
      .trim()
      .slice(0, 16) || '定时任务'
  );
}
