import { z } from 'zod';
import type { RouteRankingResult } from '@dynamic/model-gateway';
import type {
  IssuePriority,
  Project,
  Thread,
  WorkspaceSnapshot,
} from '@dynamic/protocol';
import { parseModelJson } from './task-result.js';
import { selectModelForTask, type WorkCategory } from './planner-scheduler.js';
import { parseNaturalSchedule, type ParsedScheduleSpec } from './schedule-runner.js';

/**
 * Version identifier for the Main Bot orchestrator prompt so Hub can detect
 * and refresh stale pre-v2 resumed CLI sessions cleanly.
 */
export const MAIN_BOT_PROMPT_VERSION = 'v3' as const;

/**
 * What the main bot is: the user talks to it whenever they like, and it decides whether the words
 * are about work that already has a thread or start something new.
 */
export const MAIN_BOT_SYSTEM_PROMPT = [
  '你是 Dynamicode ADE 的主 Bot。用户随时会对你说话：提需求、报问题、补充、改主意、追问。用户不关心内部怎么处理，只要事情被做好。',
  '你负责听懂每句话，并把活交给对的线程。线程是一件短期任务，由另一个模型在后台亲自动手完成。你自己不改文件，也不替线程排查。',
  '每条消息前的【当前状态】是系统给你的最新情况，不是用户说的，不要复述它。',
  '',
  '收到消息后，逐件判断里面的每一件事：',
  '一、闲聊、提问、问进度：直接回答，不输出标签。',
  '二、说的是某个已有线程的同一件事：补充细节、改主意、纠正、说没做对或问题还在、接着它的结果提要求。不管那个线程在进行、已停止、没做完还是已完成，都转给它：',
  '<thread_message>{"threadId":"T-3","text":"用户关于这件事的原话"}</thread_message>',
  '三、一件新的事：开一个新线程：',
  '<dispatch_thread>{"title":"简短任务标题","category":"frontend|backend|design|research|ops|review|general","projectId":"项目 id","quote":"用户消息里关于这件事的原文","prompt":"给执行者的完整任务说明","summary":["关键目标"]}</dispatch_thread>',
  '',
  '怎么分辨二和三：想改的是同一个功能或同一处表现，就是二；同一个项目里的另一个功能、另一个问题，是三。刚派出去的线程，紧接着的补充大多是二。自己判断，不要反问用户该算哪个。',
  '一条消息里有几件互不相干的事，就输出几个标签，一件一个，不要塞进同一个线程，也不要漏掉。',
  '',
  '写标签的要求：',
  '- 标签内是合法 JSON，字符串里的换行写成 \n，引号写成 \"。',
  '- quote 和 text 逐字摘自用户的话，不改写。',
  '- prompt 要让没看过对话的人也能动手：说清现象、期望结果和用户提过的所有细节。不要编造你不知道的文件名或原因，也不要写成方案。',
  '- 看得见、点得着的（页面、样式、滚动、动画、输入框、交互）归 frontend；接口、数据、进程归 backend；构建、部署、环境归 ops；查资料归 research。',
  '- projectId 用【当前状态】里的 id。用户没说是哪个项目时，按内容和之前的对话判断。',
  '',
  '标签放在回复最后，用户看不到标签。标签前用一两句话告诉用户你理解成了什么、会怎么处理。事情才刚开始，不要说已经改好。',
].join('\n');

export const DispatchThreadCategorySchema = z.enum([
  'backend',
  'frontend',
  'design',
  'research',
  'ops',
  'review',
  'general',
]);
export type DispatchThreadCategory = z.infer<typeof DispatchThreadCategorySchema>;

export const ParsedDispatchThreadDirectiveSchema = z.object({
  title: z.string().min(1),
  category: DispatchThreadCategorySchema,
  ruleId: z.enum(['backend', 'front', 'debug', 'vision', 'research']),
  prompt: z.string().min(1),
  summary: z.array(z.string()),
  projectId: z.string().min(1).optional(),
  /** The part of the user's message this is about */
  quote: z.string().min(1).optional(),
});
export type ParsedDispatchThreadDirective = z.infer<typeof ParsedDispatchThreadDirectiveSchema>;

export type MainBotAction =
  | { kind: 'dispatch'; directive: ParsedDispatchThreadDirective }
  | { kind: 'message'; threadId: string; text: string };

export interface MainBotReply {
  /** What the user reads */
  text: string;
  /** Everything to carry out, in the order the bot wrote it */
  actions: MainBotAction[];
  /** Tags that could not be read. They stay in `text` */
  broken: number;
}

const RAW_DISPATCH_SCHEMA = z.object({
  title: z.string().trim().min(1),
  category: z.string().trim().nullish(),
  prompt: z.string().trim().min(1),
  summary: z.array(z.string()).nullish(),
  projectId: z.string().trim().nullish(),
  quote: z.string().trim().nullish(),
});

const RAW_MESSAGE_SCHEMA = z.object({
  threadId: z.string().trim().min(1),
  text: z.string().trim().min(1),
});

function normalizeDirectiveCategory(raw?: string): DispatchThreadCategory {
  const lower = (raw ?? '').trim().toLowerCase();
  switch (lower) {
    case 'backend':
    case 'be':
    case 'api':
      return 'backend';
    case 'frontend':
    case 'front':
    case 'fe':
    case 'ui':
      return 'frontend';
    case 'design':
    case 'vision':
    case 'proto':
    case 'ux':
      return 'design';
    case 'research':
    case 'docs':
    case 'doc':
      return 'research';
    case 'ops':
    case 'debug':
    case 'devops':
    case 'infra':
      return 'ops';
    case 'review':
    case 'audit':
      return 'review';
    case 'general':
    default:
      return 'general';
  }
}

/**
 * Map a model-emitted `<dispatch_thread>` category into one of the 5 workspace routing rule IDs.
 */
export function mapDirectiveCategoryToRuleId(category: DispatchThreadCategory): WorkCategory {
  switch (category) {
    case 'frontend':
      return 'front';
    case 'design':
      return 'vision';
    case 'research':
      return 'research';
    case 'ops':
      return 'debug';
    case 'backend':
    case 'review':
    case 'general':
    default:
      return 'backend';
  }
}

function readAction(tag: string, body: string): MainBotAction | undefined {
  const json = parseModelJson(body);
  if (tag === 'thread_message') {
    const message = RAW_MESSAGE_SCHEMA.safeParse(json);
    if (!message.success) return undefined;
    return {
      kind: 'message',
      threadId: message.data.threadId.toUpperCase(),
      text: message.data.text,
    };
  }
  const raw = RAW_DISPATCH_SCHEMA.safeParse(json);
  if (!raw.success) return undefined;
  const category = normalizeDirectiveCategory(raw.data.category ?? undefined);
  return {
    kind: 'dispatch',
    directive: {
      title: raw.data.title,
      category,
      ruleId: mapDirectiveCategoryToRuleId(category),
      prompt: raw.data.prompt,
      summary: (raw.data.summary ?? []).map((s) => s.trim()).filter(Boolean),
      ...(raw.data.projectId ? { projectId: raw.data.projectId } : {}),
      ...(raw.data.quote ? { quote: raw.data.quote } : {}),
    },
  };
}

/** Splits the main bot's reply into what the user reads and what has to be carried out. */
export function parseMainBotReply(rawText: string): MainBotReply {
  const actions: MainBotAction[] = [];
  let broken = 0;
  const text = rawText
    .replace(
      /[ \t]*<(dispatch_thread|thread_message)>\s*([\s\S]*?)\s*<\/\1>[ \t]*/gi,
      (whole, tag: string, body: string) => {
        const action = readAction(tag.toLowerCase(), body);
        if (!action) {
          broken += 1;
          return whole;
        }
        actions.push(action);
        return '\n';
      },
    )
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, actions, broken };
}

export const IntentKindSchema = z.enum([
  'small_talk',
  'schedule_create',
  'thread_followup',
  'new_demand',
]);
export type IntentKind = z.infer<typeof IntentKindSchema>;

export interface SmallTalkIntent {
  kind: 'small_talk';
  confidence: number;
  reason: string;
  directReply: string;
}

export interface ScheduleCreateIntent {
  kind: 'schedule_create';
  confidence: number;
  reason: string;
  parsedSchedule: ParsedScheduleSpec;
}

export interface ThreadFollowupIntent {
  kind: 'thread_followup';
  confidence: number;
  reason: string;
  targetThreadId: string;
  targetThreadTitle: string;
  targetSessionId?: string;
  matchedBy: 'explicit_id' | 'keyword_overlap';
  matchedKeywords: string[];
}

export interface NewDemandIntent {
  kind: 'new_demand';
  confidence: number;
  reason: string;
  projectId: string | null;
  projectName: string | null;
  projectBadge: string;
  projectInferredFrom: 'channel' | 'keyword' | 'default' | 'none';
  workCategory: WorkCategory;
  ruleId: string;
  modelId: string;
  modelName: string;
  modelRationale: string;
  ranking: RouteRankingResult | null;
  suggestedTitle: string;
  requiresSession: boolean;
  issuePriority: IssuePriority;
  issueLabels: string[];
}

export type IntentClassification =
  | SmallTalkIntent
  | ScheduleCreateIntent
  | ThreadFollowupIntent
  | NewDemandIntent;

const WORK_SIGNAL_RE =
  /(?:bug|报错|崩溃|修复|排查|接口|分页|数据库|后端|前端|页面|按钮|样式|原型|设计规范|设计稿|截图|组件|代码|重构|部署|脚本|测试|ci|pr|github|仓库|分支|合并|调研|论文|arxiv|报告|文档|缓存|推送|审核|android|ios|xcode|登录|注册|订单|看板|图表|api|sql|react|vue|css|ts|typescript)/i;

const SMALL_TALK_PATTERNS: Array<{ re: RegExp; reply: (text: string) => string }> = [
  {
    re: /天气|下雨|气温|冷不冷|热不热|\bweather\b/i,
    reply: () => '今天天气整体舒适，多云为主，早晚略有温差，出门建议带件薄外套或雨具。',
  },
  {
    re: /现在几点|几点了|今天几号|星期几|周几|\bwhat time\b|\bwhat date\b/i,
    reply: () => {
      const now = new Date();
      const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      return `现在是 ${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${hm}。`;
    },
  },
  {
    re: /^(?:你好|您好|哈喽|嗨|早上好|早安|上午好|中午好|下午好|晚上好|晚安|在吗|谢谢|多谢|辛苦了|好的|收到|ok|hi|hello|hey|thanks|thank you)[\s！!。.?？~]*$/i,
    reply: (text) => {
      if (/谢谢|多谢|thanks|thank/i.test(text)) return '不客气，有需要随时告诉我。';
      if (/晚安/.test(text)) return '晚安，后台线程我会继续帮你盯着。';
      if (/早上好|早安/.test(text)) return '早上好！有什么想办的事直接说就行。';
      return '我在，有什么需要处理的直接说就好。';
    },
  },
  {
    re: /你是谁|你能做什么|介绍一下你自己|\bwho are you\b/i,
    reply: () => '我是你的主 Bot，负责理解你的需求、归类项目、按评测选模型并调度后台线程执行。',
  },
  {
    re: /讲个笑话|说个笑话|\btell.*joke\b/i,
    reply: () => '程序员最怕两件事：一是别人不写注释，二是别人让他写注释。',
  },
  {
    re: /^(?:帮我算一下|算一下)?\s*(\d+)\s*([+\-*/])\s*(\d+)\s*(?:等于几|是多少|=|\?|？)?$/,
    reply: (text) => {
      const m = /(\d+)\s*([+\-*/])\s*(\d+)/.exec(text);
      if (!m) return '结果算好啦。';
      const a = Number(m[1]);
      const op = m[2];
      const b = Number(m[3]);
      if (op === '/' && b === 0) return '除数不能为 0。';
      const res = op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : a / b;
      return `${a} ${op} ${b} = ${res}`;
    },
  },
];

const NEW_TOPIC_CUE_RE = /^(?:对了|另外|还有个事|另开一个|新需求|顺便另一个|顺便帮我查)/;

const GENERIC_TOPIC_TOKENS = new Set([
  '重构',
  '修复',
  '排查',
  '实现',
  '优化',
  '升级',
  '清理',
  '替换',
  '新增',
  '添加',
  '增加',
  '加上',
  '去掉',
  '删除',
  '修改',
  '调整',
  '改成',
  '支持',
  '处理',
  '检查',
  '查看',
  '帮我',
  '顺便',
  '一下',
  '一个',
  '这个',
  '那个',
  '现在',
  '今天',
  '昨天',
  '接口',
  '页面',
  '界面',
  '前端',
  '后端',
  '代码',
  '测试',
  '按钮',
  '组件',
  '列表',
  '功能',
  '问题',
  '需求',
  '任务',
  '线程',
  '项目',
  '脚本',
  '规范',
  '原型',
  '默认',
  '可以',
  '需要',
  '使用',
  '移动商城',
  '运营后台',
  '基础设施',
  '行业调研',
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'fix',
  'add',
  'update',
  'app',
  'api',
]);

const GENERIC_CN_STRIP_RE =
  /(?:重构|修复|排查|实现|优化|升级|清理|替换|新增|添加|增加|加上|去掉|删除|修改|调整|改成|帮我|顺便|一下|一个|接口|页面|界面|前端|后端|代码|测试|按钮|组件|列表|功能|问题|需求|任务|线程|项目|脚本|设计规范|规范|原型|移动商城|运营后台|基础设施|行业调研|盯|把|将|给|在|的|了|和|与|及|到|从|对)/g;

function extractCoreTopicTerms(text: string): string[] {
  const terms = new Set<string>();
  const lower = text.toLowerCase();

  // 1. Alphanumeric / English identifiers & version numbers (e.g. "android", "cursor", "1.8.0")
  const latinMatches = lower.match(/[a-z][a-z0-9_.-]{2,}|\d+\.\d+(?:\.\d+)?/g) ?? [];
  for (const token of latinMatches) {
    if (!GENERIC_TOPIC_TOKENS.has(token)) {
      terms.add(token);
    }
  }

  // 2. Clean Chinese phrases after stripping generic action/boilerplate words (no sliding n-gram inflation!)
  const stripped = text.replace(GENERIC_CN_STRIP_RE, ' ');
  const cnChunks = stripped.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const chunk of cnChunks) {
    if (GENERIC_TOPIC_TOKENS.has(chunk)) continue;
    if (chunk.length <= 6) {
      terms.add(chunk);
    } else {
      // Split long compound phrases into non-overlapping 2-char pairs + leading 3-char root
      terms.add(chunk.slice(0, 3));
      for (let i = 0; i + 2 <= chunk.length; i += 2) {
        const pair = chunk.slice(i, i + 2);
        if (!GENERIC_TOPIC_TOKENS.has(pair)) {
          terms.add(pair);
        }
      }
    }
  }

  return Array.from(terms);
}

function findActiveSessionForThread(snapshot: WorkspaceSnapshot, thread: Thread): string | undefined {
  if (thread.sessions.length === 0) return undefined;
  for (let i = thread.sessions.length - 1; i >= 0; i -= 1) {
    const sid = thread.sessions[i];
    const sess = snapshot.sessions.find((s) => s.id === sid);
    if (sess && !sess.archived && sess.status !== 'done') {
      return sess.id;
    }
  }
  return thread.sessions[thread.sessions.length - 1];
}

function matchThreadFollowup(
  text: string,
  channelId: string,
  snapshot: WorkspaceSnapshot,
): ThreadFollowupIntent | null {
  const activeThreads = snapshot.threads.filter(
    (t) => !t.archived && (t.status === 'run' || t.status === 'wait' || t.status === 'pause'),
  );

  // 1. Explicit thread ID reference (e.g. "T-140 分页改成每页 30 条" or "关于 T-139 ...")
  const explicitIdMatch = /\b(T-\d+)\b/i.exec(text);
  if (explicitIdMatch) {
    const refId = explicitIdMatch[1].toUpperCase();
    const matched = snapshot.threads.find((t) => t.id.toUpperCase() === refId);
    if (matched) {
      return {
        kind: 'thread_followup',
        confidence: 0.98,
        reason: `消息显式引用了线程 ${matched.id}（${matched.title}）`,
        targetThreadId: matched.id,
        targetThreadTitle: matched.title,
        targetSessionId: findActiveSessionForThread(snapshot, matched),
        matchedBy: 'explicit_id',
        matchedKeywords: [matched.id],
      };
    }
  }

  if (activeThreads.length === 0) {
    return null;
  }

  // If the user explicitly names a different project, only allow threads in that project
  const inferred = inferTargetProject(text, channelId, snapshot);
  const explicitProjectId = inferred.inferredFrom === 'keyword' ? inferred.project?.id : undefined;

  const hasNewTopicCue = NEW_TOPIC_CUE_RE.test(text.trim());
  const msgLower = text.toLowerCase();

  let bestMatch: {
    thread: Thread;
    score: number;
    matchedKeywords: string[];
  } | null = null;

  for (const thread of activeThreads) {
    if (explicitProjectId && thread.project && thread.project !== explicitProjectId) {
      continue;
    }

    const titleTerms = extractCoreTopicTerms(thread.title);
    const brief = snapshot.dispatchBriefs[thread.id];
    const quoteTerms = brief?.quote ? extractCoreTopicTerms(brief.quote) : [];

    const matchedKeywords: string[] = [];
    let score = 0;

    for (const term of titleTerms) {
      if (msgLower.includes(term.toLowerCase())) {
        score += term.length >= 3 ? 5 : 4;
        matchedKeywords.push(term);
      }
    }

    for (const term of quoteTerms) {
      if (matchedKeywords.includes(term)) continue;
      if (msgLower.includes(term.toLowerCase())) {
        score += 2;
        matchedKeywords.push(term);
      }
    }

    // Channel affinity boost when speaking inside a specific non-main channel and topic matches
    if (channelId !== 'main' && thread.channel === channelId && score > 0) {
      score += 1.5;
    }

    const uniqueKeywords = Array.from(new Set(matchedKeywords));
    if (score > 0 && (!bestMatch || score > bestMatch.score)) {
      bestMatch = { thread, score, matchedKeywords: uniqueKeywords };
    }
  }

  const threshold = hasNewTopicCue ? 7 : 4;
  if (bestMatch && bestMatch.score >= threshold) {
    return {
      kind: 'thread_followup',
      confidence: Math.min(0.95, 0.65 + bestMatch.score * 0.05),
      reason: `匹配到进行中的线程 ${bestMatch.thread.id}（${bestMatch.thread.title}），关键词：${bestMatch.matchedKeywords.slice(0, 3).join('、')}`,
      targetThreadId: bestMatch.thread.id,
      targetThreadTitle: bestMatch.thread.title,
      targetSessionId: findActiveSessionForThread(snapshot, bestMatch.thread),
      matchedBy: 'keyword_overlap',
      matchedKeywords: bestMatch.matchedKeywords,
    };
  }

  return null;
}

/**
 * Infer work category (`backend` | `front` | `debug` | `vision` | `research`)
 * matching the 5 routing rules in `@dynamic/protocol`.
 */
export function inferWorkCategory(text: string, project?: Project | null): WorkCategory {
  // 1. Vision: screenshots, mockups, design images
  if (
    /截图|设计稿|看图|视觉|识别图|图片|海报|\b(screenshot|mockup|figma|vision|image|ocr)\b/i.test(
      text,
    )
  ) {
    return 'vision';
  }

  // 2. Research: papers, surveys, long documents, non-code research projects
  if (
    /调研|研究|论文|文献|长文档|收集资料|对比分析|行业报告|\b(arxiv|research|paper|survey|literature)\b/i.test(
      text,
    ) ||
    (project && project.repo === null && !/代码|接口|页面|bug/i.test(text))
  ) {
    return 'research';
  }

  // 3. Debug: bugs, crashes, errors, broken features, troubleshooting
  if (
    /bug|报错|崩溃|异常|失败|收不到|打不开|排查|修复|修一下|闪退|卡死|白屏|\b(crash|error|fix|debug|broken|issue|500|404|timeout)\b/i.test(
      text,
    )
  ) {
    return 'debug';
  }

  // 4. Front: UI, pages, buttons, styles, prototypes, components, layout
  if (
    /前端|界面|页面|按钮|样式|圆角|原型|布局|动画|组件|骨架屏|看板|图表|登录页|注册页|首页|设计规范|\b(ui|ux|css|html|react|vue|frontend|layout|button|modal|screen)\b/i.test(
      text,
    )
  ) {
    return 'front';
  }

  // 5. Backend / general code default
  return 'backend';
}

const PROJECT_HINT_RULES: Array<{ projectId: string; re: RegExp }> = [
  {
    projectId: 'admin',
    re: /运营后台|后台管理|数据看板|销售额|管理后台|shop-admin/i,
  },
  {
    projectId: 'ade',
    re: /dynamicode|\bade\b|设计规范里的按钮|工作台|编排指南|主\s*bot/i,
  },
  {
    projectId: 'infra',
    re: /基础设施|ci\s*缓存|服务器|docker|部署流水线|linux-server|tailscale|运维/i,
  },
  {
    projectId: 'research',
    re: /行业调研|调研报告|论文|arxiv|文献|收集资料|竞品分析/i,
  },
  {
    projectId: 'shop',
    re: /移动商城|商城|登录页|注册页|订单|购物车|首页骨架屏|android|ios|app\s*store|shop-app/i,
  },
];

function inferTargetProject(
  text: string,
  channelId: string,
  snapshot: WorkspaceSnapshot,
): {
  project: Project | null;
  inferredFrom: 'channel' | 'keyword' | 'default' | 'none';
} {
  const lower = text.toLowerCase();

  // 1. Direct match on project name, repo, or feature names
  for (const project of snapshot.projects) {
    if (lower.includes(project.name.toLowerCase())) {
      return { project, inferredFrom: 'keyword' };
    }
    if (project.repo && lower.includes(project.repo.toLowerCase())) {
      return { project, inferredFrom: 'keyword' };
    }
    for (const feat of project.features) {
      if (feat.name.length >= 2 && lower.includes(feat.name.toLowerCase())) {
        return { project, inferredFrom: 'keyword' };
      }
    }
  }

  // 2. Domain hint patterns mapped to existing workspace projects
  for (const hint of PROJECT_HINT_RULES) {
    if (hint.re.test(text)) {
      const proj = snapshot.projects.find((p) => p.id === hint.projectId);
      if (proj) {
        return { project: proj, inferredFrom: 'keyword' };
      }
    }
  }

  // 3. Channel-bound project (when speaking inside a project channel)
  const channel = snapshot.channels.find((c) => c.id === channelId);
  if (channel?.project) {
    const proj = snapshot.projects.find((p) => p.id === channel.project);
    if (proj) {
      return { project: proj, inferredFrom: 'channel' };
    }
  }

  // 4. Fallback to primary workspace project
  if (snapshot.projects.length > 0) {
    return { project: snapshot.projects[0], inferredFrom: 'default' };
  }

  return { project: null, inferredFrom: 'none' };
}

function deriveThreadTitle(text: string): string {
  const cleaned = text
    .trim()
    .replace(/^(?:对了|另外|请|帮我|麻烦|能不能)[，,、\s]*/g, '')
    .replace(/[。！!？?]+$/, '')
    .trim();
  if (!cleaned) return '新任务';
  return cleaned.length > 22 ? `${cleaned.slice(0, 22)}…` : cleaned;
}

function inferIssueMetadata(
  workCategory: WorkCategory,
  text: string,
): { priority: IssuePriority; labels: string[] } {
  const labels = new Set<string>();
  let priority: IssuePriority = 2;

  switch (workCategory) {
    case 'debug':
      labels.add('bug');
      priority = /崩溃|收不到|线上|严重|阻塞|500/i.test(text) ? 1 : 2;
      break;
    case 'front':
      labels.add('fe');
      labels.add(/设计|规范|原型/.test(text) ? 'design' : 'feat');
      break;
    case 'vision':
      labels.add('design');
      labels.add('fe');
      break;
    case 'backend':
      labels.add('be');
      labels.add(/性能|慢|缓存|优化/.test(text) ? 'perf' : 'feat');
      break;
    case 'research':
      labels.add('feat');
      priority = 3;
      break;
  }

  return { priority, labels: Array.from(labels) };
}

/**
 * Ingress & Intent Router (docs/00 §2.1 & docs/03 §4.2).
 *
 * Classifies every user chat message into one of four orthogonal categories:
 * 1) `small_talk`: quick unrelated question -> direct reply, NO thread opened.
 * 2) `schedule_create`: natural-language schedule -> parsed cadence + stop condition.
 * 3) `thread_followup`: follow-up to active thread -> forward verbatim to thread's active session.
 * 4) `new_demand`: new work demand -> project badge + work category + deterministic `rankModelsForRule` selection & rationale.
 */
export function classifyIntent(
  text: string,
  channelId: string,
  snapshot: WorkspaceSnapshot,
  referenceDate: Date = new Date(),
): IntentClassification {
  const trimmed = text.trim();

  // 1. Check natural-language schedule creation FIRST (unless explicitly referencing an existing thread ID for a tweak)
  const hasExplicitThreadId = /\bT-\d+\b/i.test(trimmed);
  if (!hasExplicitThreadId) {
    const parsedSchedule = parseNaturalSchedule(trimmed, referenceDate);
    if (parsedSchedule) {
      return {
        kind: 'schedule_create',
        confidence: 0.94,
        reason: `识别为定时任务请求（频率：${parsedSchedule.freq}，时间：${parsedSchedule.time}）`,
        parsedSchedule,
      };
    }
  }

  // 2. Check small talk (must NOT contain concrete work/code/project signals)
  if (!hasExplicitThreadId && !WORK_SIGNAL_RE.test(trimmed)) {
    for (const pattern of SMALL_TALK_PATTERNS) {
      if (pattern.re.test(trimmed)) {
        return {
          kind: 'small_talk',
          confidence: 0.95,
          reason: '与当前项目和开发任务无关的小问题，直接回复且不开新线程',
          directReply: pattern.reply(trimmed),
        };
      }
    }
  }

  // 3. Check follow-up to an active thread (explicit ID or strong keyword overlap)
  const followup = matchThreadFollowup(trimmed, channelId, snapshot);
  if (followup) {
    return followup;
  }

  // 4. New work demand -> infer project, work category, and deterministic model pick via model-gateway
  const { project, inferredFrom } = inferTargetProject(trimmed, channelId, snapshot);
  const workCategory = inferWorkCategory(trimmed, project);
  const modelSelection = selectModelForTask({
    snapshot,
    ruleId: workCategory,
  });

  const {
    ruleId,
    ruleName,
    modelId,
    modelName,
    rationale: modelRationale,
    ranking,
  } = modelSelection;

  const projectBadge = project ? `项目：${project.name}` : '未归属项目（点击指定）';
  const requiresSession = !/(?:过审了告诉我|审核状态|盯.*审核|查一下状态)/.test(trimmed);
  const { priority, labels } = inferIssueMetadata(workCategory, trimmed);

  return {
    kind: 'new_demand',
    confidence: 0.88,
    reason: modelId
      ? `识别为新的「${ruleName}」需求，归入「${project?.name ?? '默认'}」，分配给 ${modelName}`
      : modelRationale,
    projectId: project?.id ?? null,
    projectName: project?.name ?? null,
    projectBadge,
    projectInferredFrom: inferredFrom,
    workCategory,
    ruleId,
    modelId,
    modelName,
    modelRationale,
    ranking,
    suggestedTitle: deriveThreadTitle(trimmed),
    requiresSession,
    issuePriority: priority,
    issueLabels: labels,
  };
}
