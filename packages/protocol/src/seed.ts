import type {
  AppSettings,
  BenchmarkDomain,
  BenchmarkSource,
  BotPreset,
  IntegrationItem,
  IssueLabelDef,
  ModelPrice,
  RoutingRule,
  WorkspaceSnapshot,
} from './domain.js';

export const PROTOCOL_SCHEMA_VERSION = 1;
export const DYNAMICODE_VERSION = '0.1.14';

export const DEFAULT_ORCHESTRATION_GUIDE = `一、分工
· 权重由主 Bot 写：每类工作看哪几项评测、各占多少。
· 分数只来自真实抓取：点击「更新评测」从官方排行榜与真实 API 获取，缺的就空着，绝不估算或编造。
· 排名由算法算：每项评测按相对第一名的百分比换算，再按权重加起来。权重和分数不变，排名就不变。

二、要最强的工作
· 写代码、改界面、排查问题、看设计稿：做错的代价比模型费高得多，选综合分第一，不看价格。

三、兼顾成本的工作
· 调研、读长文档：一次输入几十万到上百万 tokens，费用主要看输入价。
· 只在最优前沿里选：没有别的模型比它又强又便宜。
· 在比最强差不超过 10% 的模型里，选每次最便宜的。差多少能接受，每类工作可以单独改。

四、新模型与实装过滤
· 只展示并调度你本机已安装且已完成登录认证的 CLI 对应的真实模型。
· 点击「更新评测」后，缺分的评测不算进该模型的综合分。
· 权重写好后不随新模型变；排名变了，告诉你哪类工作换了模型。`;

const BOT_PRESETS: BotPreset[] = [
  { id: 'dev', label: '写代码', rules: ['改界面先出原型给我确认', '测试不过不提 PR'] },
  { id: 'design', label: '设计评审', rules: ['只看界面和交互，不改代码', '对照项目的设计规范'] },
  { id: 'ops', label: '运维值守', rules: ['只在出问题时打扰我', '能自动恢复的先恢复再告诉我', '删除数据前一定问我'] },
  { id: 'collect', label: '收集资料', rules: ['每条结论都附来源链接', '原文存进项目资料库', '不加自己的观点'] },
  { id: 'science', label: '科研', rules: ['先查文献再下结论', '实验记录写清楚参数和环境', '数据和图表可复现'] },
  { id: 'write', label: '写作', rules: ['先给大纲再写正文', '用词简练，不堆形容词'] },
];

const ISSUE_LABELS: Record<string, IssueLabelDef> = {
  feat: { id: 'feat', name: '功能', color: '#0a84ff' },
  bug: { id: 'bug', name: 'Bug', color: '#ff3b30' },
  design: { id: 'design', name: '设计', color: '#af52de' },
  perf: { id: 'perf', name: '性能', color: '#ff9500' },
  be: { id: 'be', name: '后端', color: '#8e8e93' },
  fe: { id: 'fe', name: '前端', color: '#30b0c7' },
};

const BENCHMARK_DOMAINS: BenchmarkDomain[] = [
  {
    id: 'code',
    name: '写代码',
    benchmarks: ['swe', 'swe-bash', 'swe-multilingual', 'swe-lite', 'lcb', 'arena-code', 'tb', 'mainbot-code'],
  },
  { id: 'front', name: '前端与界面', benchmarks: ['livebench-design', 'webdev', 'mainbot-front'] },
  { id: 'vision', name: '视觉', benchmarks: ['arena-vision', 'swe-multimodal', 'mmmu', 'screenspot', 'mainbot-vision'] },
  {
    id: 'reason',
    name: '推理与数学',
    benchmarks: [
      'livebench-reasoning',
      'livebench-math',
      'arena-expert',
      'arena-math',
      'gpqa',
      'hle',
      'mainbot-reason',
      'mainbot-math',
    ],
  },
  { id: 'agent', name: 'Agent 与工具', benchmarks: ['livebench-agent', 'tau', 'osworld', 'browse', 'mainbot-agent'] },
  { id: 'long', name: '语言与长文', benchmarks: ['livebench-language', 'arena-long', 'arena-document', 'mrcr', 'mainbot-long', 'mainbot-text'] },
  {
    id: 'fact',
    name: '事实与数据',
    benchmarks: ['livebench-research', 'livebench-data', 'arena-fact', 'simpleqa', 'mainbot-fact', 'mainbot-data'],
  },
  { id: 'speed', name: '速度与价格', benchmarks: [] },
];

const BENCHMARK_SOURCES: BenchmarkSource[] = [
  {
    id: 'swebench',
    name: 'SWE-bench Official',
    description: 'https://www.swebench.com/ · 官方真实编程评测排行榜',
  },
  {
    id: 'livebench',
    name: 'LiveBench',
    description: 'https://livebench.ai/ · 防污染月度多领域基准评测',
  },
  {
    id: 'lmarena',
    name: 'LMArena',
    description: 'https://lmarena.ai/ · 真人盲评，含视觉、数学与长输入',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter Pricing API',
    description: 'https://openrouter.ai/api/v1/models · 实时官方模型目录、上下文窗口与价格',
  },
  {
    id: 'mainbot',
    name: '主 Bot 官网与公开榜抓取',
    description: '由主 Bot 实时核验各模型官网与公开排行榜成绩，缺项留空不估',
  },
];

const INTEGRATIONS_CATALOG: IntegrationItem[] = [
  {
    id: 'github',
    cat: 'code',
    name: 'GitHub',
    desc: '代码仓库、PR Diff 与合并审批',
    icon: 'merge',
    where: [],
    on: false,
  },
  {
    id: 'gh-actions',
    cat: 'ci',
    name: 'GitHub Actions',
    desc: '自动读取 PR 的 CI 检查状态与失败日志',
    icon: 'ci',
    where: [],
    on: false,
  },
];

const DEFAULT_BOT_CONTEXT = {
  alwaysIncludeRules: true,
  alwaysIncludePrefsAndDecisions: true,
  fetchProjectMemoryOnDemand: true,
  isolateOtherProjects: true,
};

/**
 * What each kind of work is judged by. Only benchmarks the app really fetches belong here, mostly
 * from one board (LiveBench) so models are compared like for like.
 */
/** How the main bot hands out work. Only it follows these; whoever does the work must not. */
export const MAIN_BOT_DEFAULT_RULES: readonly string[] = [
  '只调度，不自己写代码',
  '无关的小问题直接回答',
  '新需求开新线程，原话照抄',
];

export const DEFAULT_ROUTING_WEIGHTS: Record<string, Record<string, number>> = {
  backend: { lcb: 70, 'livebench-agent': 30 },
  front: { 'livebench-design': 70, lcb: 30 },
  debug: { 'livebench-agent': 60, lcb: 40 },
  vision: { 'arena-vision': 100 },
  research: { 'livebench-research': 60, 'livebench-data': 20, 'arena-long': 20 },
};

/** Presets up to v0.1.11: they named benchmarks no source delivers */
const LEGACY_ROUTING_WEIGHTS: Record<string, Record<string, number>> = {
  backend: { swe: 50, lcb: 30, tb: 20 },
  front: { webdev: 60, screenspot: 20, swe: 20 },
  debug: { tb: 60, swe: 40 },
  vision: { mmmu: 50, screenspot: 50 },
  research: { browse: 40, mrcr: 35, simpleqa: 25 },
};

/** Empty weights or an untouched old preset become the current default; the user's own stay. */
export function upgradeRoutingWeights(
  ruleId: string,
  weights: Record<string, number>,
): Record<string, number> {
  const current = DEFAULT_ROUTING_WEIGHTS[ruleId];
  if (!current) return weights;
  const legacy = LEGACY_ROUTING_WEIGHTS[ruleId];
  const keys = Object.keys(weights);
  const isLegacy =
    keys.length === Object.keys(legacy).length && keys.every((k) => weights[k] === legacy[k]);
  return keys.length === 0 || isLegacy ? { ...current } : weights;
}

function buildDefaultRoutingRules(): Record<string, RoutingRule> {
  return {
    backend: {
      id: 'backend',
      name: '写后端、改代码',
      strategy: 'strongest',
      tolerancePct: 10,
      manualModel: 'auto',
      weights: { ...DEFAULT_ROUTING_WEIGHTS.backend },
      typicalTokensK: [200, 30],
    },
    front: {
      id: 'front',
      name: '改前端和界面',
      strategy: 'strongest',
      tolerancePct: 10,
      manualModel: 'auto',
      weights: { ...DEFAULT_ROUTING_WEIGHTS.front },
      typicalTokensK: [100, 30],
    },
    debug: {
      id: 'debug',
      name: '排查问题',
      strategy: 'strongest',
      tolerancePct: 10,
      manualModel: 'auto',
      weights: { ...DEFAULT_ROUTING_WEIGHTS.debug },
      typicalTokensK: [200, 10],
    },
    vision: {
      id: 'vision',
      name: '看图、截图和设计稿',
      strategy: 'strongest',
      tolerancePct: 10,
      manualModel: 'auto',
      weights: { ...DEFAULT_ROUTING_WEIGHTS.vision },
      typicalTokensK: [50, 10],
    },
    research: {
      id: 'research',
      name: '调研和长文档',
      strategy: 'balanced',
      tolerancePct: 10,
      manualModel: 'auto',
      weights: { ...DEFAULT_ROUTING_WEIGHTS.research },
      typicalTokensK: [1000, 30],
    },
  };
}

function buildDefaultSettings(): AppSettings {
  return {
    theme: 'light',
    font: 'sans',
    sessView: 'auto',
    lang: '简体中文',
    mainModel: '',
    mainEffort: 'medium',
    handoffMode: 'packet',
    packetLimit: '3.5K',
    autoSwitch: true,
    askSwitch: false,
    defaultDevice: '',
    xcodeDevice: '',
    androidDevice: '',
    notify: {
      system: true,
      mobile: true,
      approve: true,
      done: true,
      fail: true,
      every: false,
      quiet: '23:00 – 08:00',
      urgent: true,
    },
    quota: {
      warn: true,
      pause: false,
    },
    approval: {
      read: 'L0',
      commit: 'L0',
      push: 'L1',
      draft: 'L1',
      merge: 'L2',
      force: 'L2',
      delete: 'L2',
      release: 'L2',
    },
    review: {
      auto: true,
      required: true,
      model: '',
      scope: 'diff',
      block: 'P1',
      after: 'ask',
    },
    ci: {
      required: true,
      autofix: true,
      retries: 2,
      after: 'ask',
    },
    release: {
      auto: true,
      idle: true,
      channel: 'stable',
      autoRelease: true,
      ask: false,
      downloadMirror: 'auto',
    },
    network: {
      tailscaleDomain: '',
      magicDns: true,
      wakeOnTask: true,
    },
    benchmarks: {
      newModelAlert: true,
      notifyOnRankChange: true,
      updatedAt: '',
      sources: {
        swebench: true,
        livebench: true,
        lmarena: true,
        openrouter: true,
        mainbot: true,
      },
    },
    accounts: {
      claude: false,
      codex: false,
      antigravity: false,
      github: false,
    },
    hiddenAgents: [],
    hiddenModels: [],
    showDevMetrics: false,
  };
}

export function calculateRequestCost(
  modelId: string,
  input: number,
  cache: number,
  output: number,
  prices: Record<string, ModelPrice> = {},
): number {
  const p = prices[modelId];
  if (!p) return 0;
  return ((input - cache) * p.inputPerM + cache * p.cacheReadPerM + output * p.outputPerM) / 1e6;
}

export function createEmptySeedState(): WorkspaceSnapshot {
  return structuredClone({
    schemaVersion: PROTOCOL_SCHEMA_VERSION,
    mode: 'empty' as const,
    lastEventSeq: 0,
    vendors: [],
    models: [],
    modelPrices: {},
    modelPerf: {},
    botPresets: BOT_PRESETS,
    projects: [],
    channels: [
      {
        id: 'main',
        name: '主 Bot',
        kind: 'bot' as const,
        time: '刚刚',
        preview: '欢迎使用 Dynamicode',
        unread: 0,
      },
    ],
    bots: {
      main: {
        id: 'main',
        name: '主 Bot',
        color: 'blue' as const,
        workStyle: { report: 'key' as const, tone: 'brief' as const, model: '' },
        context: { ...DEFAULT_BOT_CONTEXT, isolateOtherProjects: false },
        presets: [],
        rules: [...MAIN_BOT_DEFAULT_RULES],
        memories: [],
      },
    },
    chatMessages: {
      main: [
        { id: 'm-init-1', k: 'day' as const, text: '今天' },
        {
          id: 'm-init-2',
          k: 'bot' as const,
          time: '刚刚',
          text: '欢迎使用 Dynamicode。直接告诉我你想做什么，我会为你开线程并调度合适的模型与设备。',
        },
      ],
    },
    threads: [],
    dispatchBriefs: {},
    timelines: {},
    sessions: [],
    transcripts: {},
    asks: [],
    approvals: {},
    handoffs: {},
    issues: [],
    issueLabels: ISSUE_LABELS,
    triage: [],
    schedules: [],
    ciRuns: {},
    reviews: {},
    designSystems: [],
    protoPages: [],
    devices: [],
    cliAccounts: [],
    integrations: INTEGRATIONS_CATALOG,
    quotas: [],
    hourlyTokensK: Array.from({ length: 24 }, () => 0),
    usageLogs: [],
    benchmarks: {},
    benchmarkDomains: BENCHMARK_DOMAINS,
    benchmarkSources: BENCHMARK_SOURCES,
    routingRules: buildDefaultRoutingRules(),
    orchestrationGuide: {
      content: DEFAULT_ORCHESTRATION_GUIDE,
      isCustom: false,
    },
    release: {
      repo: 'A1mL3ssNoob/Dynamicode',
      currentVersion: DYNAMICODE_VERSION,
      availableVersion: null,
      phase: null,
      keptVersions: [],
      releases: [{ ver: DYNAMICODE_VERSION, date: '今天', prs: [], notes: [`Dynamicode v${DYNAMICODE_VERSION}`] }],
      devBuild: {
        ver: `${DYNAMICODE_VERSION}-dev`,
        branch: 'main',
        device: 'local',
        port: 5174,
        dataDir: '~/.dynamic-dev',
        status: 'offline' as const,
      },
    },
    settings: buildDefaultSettings(),
    counters: {
      nextThread: 1,
      nextSession: 1,
      nextIssue: 1,
    },
  });
}

export const createInitialWorkspaceState = createEmptySeedState;
