import { describe, expect, it, vi } from 'vitest';
import {
  createEmptySeedState,
  MAIN_BOT_DEFAULT_RULES,
  type CanonicalEvent,
  type CliProviderAdapter,
  type CliStreamChunk,
  type ContextStore,
  type HandoffPacket,
  type IntegrationsGateway,
  type KernelContext,
  type NewCanonicalEvent,
  type ScheduleItem,
  type Thread,
  type UiEmission,
  type WorkerJob,
  type WorkerJobResult,
  type WorkspaceSnapshot,
} from '@dynamic/protocol';
import { ModelGatewayRegistry, rankModelsForRule } from '@dynamic/model-gateway';
import {
  buildWorkerPrompt,
  classifyIntent,
  createRouterBotV1Engine,
  createStageHandoff,
  DiffReviewAgent,
  isNoisyChunk,
  looksLikeLocalPath,
  MAIN_BOT_PROMPT_VERSION,
  MAIN_BOT_SYSTEM_PROMPT,
  parseMainBotReply,
  parseNaturalSchedule,
  parseTaskResult,
  PolicyGate,
  projectWorkerStream,
  resolveChannelContext,
  resolveModelEffort,
  rewriteRoutingRuleFromGuide,
  ScheduleRunner,
  selectModelForTask,
  selectWorkerDevice,
} from '../src/index.js';

/**
 * Clean inline real-model fixture built purely on top of `createEmptySeedState()`.
 * Uses real model catalogs (Anthropic Claude, OpenAI GPT/o3, Antigravity) and real `cliAccounts`.
 */
function createRealWorkspaceFixture(): WorkspaceSnapshot {
  const snap = createEmptySeedState();
  const checkedAt = '2026-12-21T10:00:00.000Z';

  snap.mode = 'live';
  snap.vendors = [
    { id: 'anthropic', name: 'Anthropic' },
    { id: 'openai', name: 'OpenAI' },
    { id: 'google', name: 'Google' },
  ];
  snap.models = [
    {
      id: 'anthropic/claude-opus-4.6',
      vendor: 'anthropic',
      name: 'Claude Opus 4.6',
      note: 'Anthropic 旗舰编码',
      cliModelId: 'claude-opus-4-6',
      contextWindow: 200000,
      source: 'openrouter',
      supportedEfforts: ['low', 'medium', 'high', 'max'],
    },
    {
      id: 'anthropic/claude-sonnet-4.6',
      vendor: 'anthropic',
      name: 'Claude Sonnet 4.6',
      note: 'Anthropic 均衡编码',
      cliModelId: 'claude-sonnet-4-6',
      contextWindow: 200000,
      source: 'openrouter',
      supportedEfforts: ['low', 'medium', 'high'],
    },
    {
      id: 'openai/o3',
      vendor: 'openai',
      name: 'OpenAI o3',
      note: 'OpenAI 深度推理与排查',
      cliModelId: 'o3',
      contextWindow: 200000,
      source: 'openrouter',
      supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
    },
    {
      id: 'openai/gpt-4.1',
      vendor: 'openai',
      name: 'GPT-4.1',
      note: 'OpenAI 通用编程',
      cliModelId: 'gpt-4.1',
      contextWindow: 1000000,
      source: 'openrouter',
    },
    {
      id: 'google/gemini-2.5-pro',
      vendor: 'google',
      name: 'Gemini 2.5 Pro',
      note: 'Google 长上下文',
      cliModelId: 'gemini-2.5-pro',
      contextWindow: 1000000,
      source: 'openrouter',
    },
    {
      id: 'google/gemini-2.5-flash',
      vendor: 'google',
      name: 'Gemini 2.5 Flash',
      note: 'Google 高性价比长上下文',
      cliModelId: 'gemini-2.5-flash',
      contextWindow: 1000000,
      source: 'openrouter',
    },
  ];
  snap.modelPrices = {
    'anthropic/claude-opus-4.6': {
      modelId: 'anthropic/claude-opus-4.6',
      inputPerM: 5,
      cacheReadPerM: 0.5,
      outputPerM: 25,
    },
    'anthropic/claude-sonnet-4.6': {
      modelId: 'anthropic/claude-sonnet-4.6',
      inputPerM: 3,
      cacheReadPerM: 0.3,
      outputPerM: 15,
    },
    'openai/o3': {
      modelId: 'openai/o3',
      inputPerM: 2,
      cacheReadPerM: 0.5,
      outputPerM: 8,
    },
    'openai/gpt-4.1': {
      modelId: 'openai/gpt-4.1',
      inputPerM: 2,
      cacheReadPerM: 0.5,
      outputPerM: 8,
    },
    'google/gemini-2.5-pro': {
      modelId: 'google/gemini-2.5-pro',
      inputPerM: 1.25,
      cacheReadPerM: 0.31,
      outputPerM: 10,
    },
    'google/gemini-2.5-flash': {
      modelId: 'google/gemini-2.5-flash',
      inputPerM: 0.3,
      cacheReadPerM: 0.075,
      outputPerM: 2.5,
    },
  };

  snap.benchmarks = {
    swe: {
      id: 'swe',
      name: 'SWE-bench Verified',
      what: '真实仓库修 issue',
      src: 'SWE-bench Official',
      sourceUrl: 'https://www.swebench.com/',
      fetchedAt: checkedAt,
      verified: true,
      unit: '%',
      scores: {
        'anthropic/claude-opus-4.6': 79.2,
        'anthropic/claude-sonnet-4.6': 74.5,
        'openai/o3': 71.7,
        'openai/gpt-4.1': 69.1,
        'google/gemini-2.5-pro': 63.8,
        'google/gemini-2.5-flash': 54.0,
      },
    },
    tb: {
      id: 'tb',
      name: 'Terminal-Bench 2.0',
      what: '终端多步工程任务',
      src: 'SWE-bench Official',
      sourceUrl: 'https://www.swebench.com/',
      fetchedAt: checkedAt,
      verified: true,
      unit: '%',
      scores: {
        'openai/o3': 64.1,
        'anthropic/claude-opus-4.6': 61.3,
        'anthropic/claude-sonnet-4.6': 55.0,
        'openai/gpt-4.1': 53.2,
        'google/gemini-2.5-pro': 47.6,
        'google/gemini-2.5-flash': 40.0,
      },
    },
    lcb: {
      id: 'lcb',
      name: 'LiveCodeBench',
      what: '新编程题评测',
      src: 'SWE-bench Official',
      sourceUrl: 'https://www.swebench.com/',
      fetchedAt: checkedAt,
      verified: true,
      unit: '%',
      scores: {
        'anthropic/claude-opus-4.6': 85.2,
        'openai/o3': 84.7,
        'anthropic/claude-sonnet-4.6': 74.0,
        'openai/gpt-4.1': 72.1,
        'google/gemini-2.5-pro': 79.1,
        'google/gemini-2.5-flash': 68.0,
      },
    },
    webdev: {
      id: 'webdev',
      name: 'WebDev Arena',
      what: '前端网页盲评',
      src: 'LMArena',
      fetchedAt: checkedAt,
      verified: true,
      unit: 'Elo',
      scores: {
        'anthropic/claude-opus-4.6': 1512,
        'anthropic/claude-sonnet-4.6': 1465,
        'openai/gpt-4.1': 1448,
        'openai/o3': 1420,
        'google/gemini-2.5-pro': 1468,
        'google/gemini-2.5-flash': 1390,
      },
    },
    screenspot: {
      id: 'screenspot',
      name: 'ScreenSpot-Pro',
      what: '界面视觉定位',
      src: 'Official',
      fetchedAt: checkedAt,
      verified: true,
      unit: '%',
      scores: {
        'openai/o3': 71.3,
        'anthropic/claude-opus-4.6': 66.8,
        'anthropic/claude-sonnet-4.6': 58.1,
        'openai/gpt-4.1': 55.0,
        'google/gemini-2.5-pro': 49.5,
        'google/gemini-2.5-flash': 41.0,
      },
    },
    mmmu: {
      id: 'mmmu',
      name: 'MMMU',
      what: '图文多模态推理',
      src: 'Official',
      fetchedAt: checkedAt,
      verified: true,
      unit: '%',
      scores: {
        'openai/o3': 84.6,
        'anthropic/claude-opus-4.6': 81.2,
        'anthropic/claude-sonnet-4.6': 76.4,
        'openai/gpt-4.1': 75.0,
        'google/gemini-2.5-pro': 78.9,
        'google/gemini-2.5-flash': 71.2,
      },
    },
    browse: {
      id: 'browse',
      name: 'BrowseComp',
      what: '深度事实检索',
      src: 'Official',
      fetchedAt: checkedAt,
      verified: true,
      unit: '%',
      scores: {
        'openai/o3': 71.4,
        'anthropic/claude-opus-4.6': 57.8,
        'google/gemini-2.5-pro': 66.5,
        'google/gemini-2.5-flash': 62.0,
        'anthropic/claude-sonnet-4.6': 44.6,
        'openai/gpt-4.1': 52.0,
      },
    },
    mrcr: {
      id: 'mrcr',
      name: 'MRCR',
      what: '超长上下文召回',
      src: 'Official',
      fetchedAt: checkedAt,
      verified: true,
      unit: '%',
      scores: {
        'google/gemini-2.5-pro': 83.5,
        'google/gemini-2.5-flash': 78.2,
        'openai/o3': 76.2,
        'anthropic/claude-opus-4.6': 71.0,
        'anthropic/claude-sonnet-4.6': 60.8,
        'openai/gpt-4.1': 74.0,
      },
    },
    simpleqa: {
      id: 'simpleqa',
      name: 'SimpleQA',
      what: '短事实准确性',
      src: 'Official',
      fetchedAt: checkedAt,
      verified: true,
      unit: '%',
      scores: {
        'openai/o3': 62.1,
        'google/gemini-2.5-pro': 59.4,
        'google/gemini-2.5-flash': 54.0,
        'anthropic/claude-opus-4.6': 49.0,
        'openai/gpt-4.1': 48.0,
        'anthropic/claude-sonnet-4.6': 38.2,
      },
    },
  };

  snap.routingRules.backend.weights = { swe: 50, lcb: 30, tb: 20 };
  snap.routingRules.front.weights = { webdev: 60, screenspot: 20, swe: 20 };
  snap.routingRules.debug.weights = { tb: 60, swe: 40 };
  snap.routingRules.vision.weights = { mmmu: 50, screenspot: 50 };
  snap.routingRules.research.weights = { browse: 40, mrcr: 35, simpleqa: 25 };

  snap.settings.mainModel = 'anthropic/claude-opus-4.6';
  snap.settings.review.model = 'openai/o3';
  snap.settings.defaultDevice = 'win-desk';
  snap.settings.xcodeDevice = 'mac-mini';
  snap.settings.androidDevice = 'win-desk';
  snap.settings.accounts = {
    claude: true,
    codex: true,
    antigravity: true,
    github: true,
  };

  snap.cliAccounts = [
    {
      provider: 'claude',
      cliName: 'claude',
      installed: true,
      authenticated: true,
      accountLabel: 'dev@example.com',
      planTier: 'max_5x',
      checkedAt,
    },
    {
      provider: 'codex',
      cliName: 'codex',
      installed: true,
      authenticated: true,
      accountLabel: 'dev@example.com',
      checkedAt,
    },
    {
      provider: 'antigravity',
      cliName: 'agy',
      installed: true,
      authenticated: true,
      accountLabel: 'dev@example.com',
      checkedAt,
    },
  ];

  snap.devices = [
    {
      id: 'mac-mini',
      name: 'mac-mini',
      role: 'Hub',
      icon: 'server',
      os: 'macos',
      osVersion: 'macOS 15.2',
      arch: 'arm64',
      status: 'online',
      tailscaleIp: '100.64.0.12',
      latency: '2 ms',
      cpu: 32,
      mem: [11.2, 16],
      disk: [212, 512],
      capabilities: ['Xcode 16', 'iOS 模拟器', 'Docker', 'Node 22'],
      tools: ['xcode', 'ios-sim', 'docker', 'node', 'gh', 'git'],
      cliProviders: ['claude', 'codex'],
      cliAccounts: [
        {
          provider: 'claude',
          cliName: 'claude',
          installed: true,
          authenticated: true,
          checkedAt,
        },
        {
          provider: 'codex',
          cliName: 'codex',
          installed: true,
          authenticated: true,
          checkedAt,
        },
      ],
      repos: ['you/shop-app', 'you/shop-admin', 'you/dynamic'],
      uptime: '18 天',
    },
    {
      id: 'win-desk',
      name: 'win-desk',
      role: 'Worker',
      icon: 'monitor',
      os: 'windows',
      osVersion: 'Windows 11',
      arch: 'x64',
      status: 'online',
      tailscaleIp: '100.64.0.21',
      latency: '8 ms',
      cpu: 57,
      mem: [21.4, 32],
      disk: [604, 1024],
      capabilities: ['Android Studio', 'adb', 'Docker', 'Node 22', 'Playwright'],
      tools: ['android-studio', 'adb', 'docker', 'node', 'gh', 'git', 'playwright'],
      cliProviders: ['antigravity', 'codex', 'claude'],
      cliAccounts: [
        {
          provider: 'claude',
          cliName: 'claude',
          installed: true,
          authenticated: true,
          checkedAt,
        },
        {
          provider: 'codex',
          cliName: 'codex',
          installed: true,
          authenticated: true,
          checkedAt,
        },
        {
          provider: 'antigravity',
          cliName: 'agy',
          installed: true,
          authenticated: true,
          checkedAt,
        },
      ],
      repos: ['you/shop-app', 'you/shop-admin', 'you/dynamic'],
      uptime: '3 天',
    },
    {
      id: 'win-book',
      name: 'win-book',
      role: 'Worker',
      icon: 'laptop',
      os: 'windows',
      osVersion: 'Windows 11',
      arch: 'x64',
      status: 'sleep',
      tailscaleIp: '100.64.0.27',
      latency: '—',
      cpu: 0,
      mem: [0, 16],
      disk: [188, 512],
      capabilities: ['Node 22'],
      tools: ['node', 'gh', 'git'],
      cliProviders: ['claude'],
      repos: ['you/shop-app'],
      uptime: '休眠',
    },
    {
      id: 'linux-server',
      name: 'linux-server',
      role: 'Worker',
      icon: 'server',
      os: 'linux',
      osVersion: 'Ubuntu 24.04',
      arch: 'x64',
      status: 'offline',
      tailscaleIp: '100.64.0.40',
      latency: '—',
      cpu: 0,
      mem: [0, 64],
      disk: [0, 2048],
      capabilities: ['Docker', 'GPU · RTX 4090', 'Ollama'],
      tools: ['docker', 'ollama', 'git'],
      cliProviders: ['acp'],
      repos: ['you/infra'],
      uptime: '离线',
    },
  ];

  snap.projects = [
    {
      id: 'shop',
      name: '移动商城 App',
      repo: 'you/shop-app',
      ds: 'ds-shop',
      frame: 'phone',
      features: [
        { id: 'auth', name: '登录注册' },
        { id: 'order', name: '订单' },
      ],
    },
    {
      id: 'admin',
      name: '运营后台',
      repo: 'you/shop-admin',
      ds: null,
      frame: 'web',
      features: [{ id: 'board', name: '数据看板' }],
    },
    {
      id: 'ade',
      name: 'Dynamicode',
      repo: 'you/dynamic',
      ds: null,
      frame: 'web',
      features: [],
    },
    {
      id: 'infra',
      name: '基础设施',
      repo: 'you/infra',
      ds: null,
      frame: 'web',
      features: [],
    },
    {
      id: 'research',
      name: '行业调研',
      repo: null,
      ds: null,
      frame: 'web',
      features: [],
    },
  ];

  snap.channels.push(
    {
      id: 'backend',
      name: '后端频道',
      kind: 'ch',
      project: 'shop',
      time: '10:00',
      preview: '订单接口分页',
      unread: 0,
    },
    {
      id: 'ade',
      name: 'Dynamicode 频道',
      kind: 'ch',
      project: 'ade',
      time: '09:50',
      preview: '设计规范',
      unread: 0,
    },
  );

  snap.bots.backend = {
    id: 'backend',
    name: '后端 Bot',
    color: 'purple',
    workStyle: { report: 'result', tone: 'brief', model: 'anthropic/claude-opus-4.6' },
    context: {
      alwaysIncludeRules: true,
      alwaysIncludePrefsAndDecisions: true,
      fetchProjectMemoryOnDemand: true,
      isolateOtherProjects: true,
    },
    presets: ['dev'],
    rules: ['接口改动先确认调用方', '分页一律用 cursor'],
    memories: [
      { id: 'mem-backend-1', kind: 'proj', text: '订单列表每页最多 100 条', meta: '你 · 今天' },
    ],
  };
  snap.bots.ade = {
    id: 'ade',
    name: 'Dynamicode Bot',
    color: 'blue',
    workStyle: { report: 'key', tone: 'detail', model: 'anthropic/claude-opus-4.6' },
    context: {
      alwaysIncludeRules: true,
      alwaysIncludePrefsAndDecisions: true,
      fetchProjectMemoryOnDemand: true,
      isolateOtherProjects: true,
    },
    presets: ['dev'],
    rules: ['按钮圆角统一 8'],
    memories: [
      { id: 'mem-ade-1', kind: 'pref', text: '按钮圆角统一 8，开关除外', meta: '你 · 昨天' },
    ],
  };

  snap.threads = [
    {
      id: 'T-139',
      title: '重构登录页',
      channel: 'main',
      project: 'shop',
      status: 'wait',
      model: 'anthropic/claude-opus-4.6',
      device: 'mac-mini',
      progress: 0.9,
      tokens: '18.4K',
      cache: '91%',
      started: '10:02',
      branch: 'agent/t-139-login',
      pr: 128,
      sessions: ['S-201'],
    },
    {
      id: 'T-140',
      title: '订单接口分页',
      channel: 'backend',
      project: 'shop',
      status: 'run',
      model: 'google/gemini-2.5-pro',
      device: 'win-desk',
      progress: 0.62,
      tokens: '41.0K',
      cache: '72%',
      started: '09:31',
      branch: 'agent/t-140-paging',
      pr: 129,
      sessions: ['S-196', 'S-198'],
    },
    {
      id: 'T-136',
      title: 'CI 缓存清理脚本',
      channel: 'main',
      project: 'infra',
      status: 'done',
      model: 'anthropic/claude-sonnet-4.6',
      device: 'win-desk',
      progress: 1,
      tokens: '6.3K',
      cache: '80%',
      started: '昨天',
      sessions: [],
    },
  ];

  snap.dispatchBriefs['T-140'] = {
    taskId: 'T-140',
    quote: '订单列表接口加分页，默认每页 20 条，前端列表也一起改。',
    reason: '后端先改接口，前端再接入',
    summary: ['目标：订单列表接口 cursor 分页'],
  };

  snap.sessions = [
    {
      id: 'S-201',
      thread: 'T-139',
      title: 'S-201 重构登录页',
      model: 'anthropic/claude-opus-4.6',
      device: 'mac-mini',
      status: 'wait',
      time: '10:21',
      state: '等你批准合并',
      cliProvider: 'claude',
      sandbox: 'workspace-write',
    },
    {
      id: 'S-196',
      thread: 'T-140',
      title: 'S-196 订单分页后端',
      model: 'anthropic/claude-opus-4.6',
      device: 'win-desk',
      status: 'done',
      time: '10:05',
      state: '已交接给 S-198',
      cliProvider: 'claude',
      sandbox: 'workspace-write',
    },
    {
      id: 'S-198',
      thread: 'T-140',
      title: 'S-198 订单列表前端',
      model: 'google/gemini-2.5-pro',
      device: 'win-desk',
      status: 'run',
      time: '10:24',
      state: '改前端列表',
      cliProvider: 'antigravity',
      sandbox: 'workspace-write',
    },
  ];

  snap.transcripts['S-196'] = [
    {
      id: 'tr-196-1',
      k: 'user',
      via: true,
      text: '订单列表接口加分页，默认每页 20 条，前端列表也一起改。',
    },
    {
      id: 'tr-196-2',
      k: 'tool',
      verb: 'Edit',
      arg: 'apps/api/src/order/order.service.ts',
      meta: '+38 -6',
    },
    {
      id: 'tr-196-3',
      k: 'assistant',
      text: '后端已改为 cursor 分页，上限 100，24 项接口测试通过。',
    },
  ];

  snap.ciRuns['128'] = {
    pr: 128,
    provider: 'GitHub Actions',
    runs: [
      {
        n: 1,
        time: '10:21',
        result: 'ok',
        dur: '1m 12s',
        checks: [
          { name: 'typecheck', status: 'ok', dur: '18s' },
          { name: 'test', status: 'ok', dur: '54s' },
        ],
      },
    ],
  };
  snap.reviews['128'] = {
    pr: 128,
    title: '重构登录页',
    thread: 'T-139',
    project: 'shop',
    repo: 'you/shop-app',
    branch: 'agent/t-139-login',
    author: 'Bot',
    model: 'openai/o3',
    time: '10:16',
    dur: '9s',
    tokens: '4.2K',
    files: [{ path: 'src/auth/Login.tsx', add: 42, del: 18 }],
    add: 42,
    del: 18,
    state: 'done',
    verdict: 'ok',
    risk: 'low',
    round: 1,
    summary: '可以合并',
    findings: [],
  };

  snap.ciRuns['129'] = {
    pr: 129,
    provider: 'GitHub Actions',
    runs: [
      {
        n: 1,
        time: '10:02',
        result: 'fail',
        dur: '44s',
        checks: [{ name: 'test', status: 'fail', dur: '44s' }],
      },
    ],
  };
  snap.reviews['129'] = {
    pr: 129,
    title: '订单分页后端',
    thread: 'T-140',
    project: 'shop',
    repo: 'you/shop-app',
    branch: 'agent/t-140-paging',
    author: 'Bot',
    model: 'openai/o3',
    time: '10:01',
    dur: '11s',
    tokens: '5.1K',
    files: [{ path: 'src/order/query.ts', add: 20, del: 4 }],
    add: 20,
    del: 4,
    state: 'done',
    verdict: 'block',
    risk: 'high',
    round: 1,
    summary: '游标未校验',
    findings: [
      {
        id: 'rc-129-1',
        sev: 'P0',
        file: 'src/order/query.ts',
        line: 14,
        title: 'SQL 注入风险',
        body: '直接拼接游标',
        code: [{ line: '14', sign: '+', code: 'query(`SELECT * FROM orders WHERE id < ${cursor}`)' }],
        fix: '改用参数化查询',
        state: 'open',
      },
    ],
  };

  snap.counters = { nextThread: 143, nextSession: 205, nextIssue: 19 };
  return snap;
}

function createMockKernelContext(initialSnapshot: WorkspaceSnapshot): {
  ctx: KernelContext;
  emittedEvents: CanonicalEvent[];
  uiEmissions: UiEmission[];
  dispatchedJobs: Array<{ deviceId: string; job: WorkerJob }>;
  savedHandoffs: HandoffPacket[];
  setJobResult: (result: WorkerJobResult) => void;
} {
  const snapshot = structuredClone(initialSnapshot);
  let seq = snapshot.lastEventSeq;
  const emittedEvents: CanonicalEvent[] = [];
  const uiEmissions: UiEmission[] = [];
  const dispatchedJobs: Array<{ deviceId: string; job: WorkerJob }> = [];
  const savedHandoffs: HandoffPacket[] = [];
  let nextJobResult: WorkerJobResult = {
    jobId: 'job-mock',
    deviceId: 'win-desk',
    ok: true,
    data: {
      chunks: [
        { kind: 'thinking', text: 'Inspecting repository structure...', secs: 2 },
        { kind: 'tool_start', callId: 'c1', verb: 'Grep', arg: 'orderService apps/' },
        { kind: 'tool_output', callId: 'c1', out: 'apps/api/order.ts:12' },
        { kind: 'tool_end', callId: 'c1', ok: true, meta: '1 match' },
        { kind: 'tool_start', callId: 'c2', verb: 'Edit', arg: 'apps/api/order.ts' },
        { kind: 'tool_end', callId: 'c2', ok: true, meta: '+12 -2' },
        { kind: 'tool_start', callId: 'c3', verb: 'Run', arg: 'pnpm test order' },
        { kind: 'tool_end', callId: 'c3', ok: true, out: 'PASS order.spec.ts (12/12)' },
        { kind: 'text', text: '已完成接口改造并通过 12 项测试。' },
      ] satisfies CliStreamChunk[],
    },
  };

  const contextStore: ContextStore = {
    getSnapshot: () => snapshot,
    appendEvent: async (newEvent: NewCanonicalEvent) => {
      seq += 1;
      const full: CanonicalEvent = {
        id: newEvent.id ?? `evt-${seq}`,
        seq,
        ts: newEvent.ts ?? '2026-12-21T10:30:00.000Z',
        type: newEvent.type,
        actor: newEvent.actor,
        entityType: newEvent.entityType,
        entityId: newEvent.entityId,
        payload: newEvent.payload,
      };
      emittedEvents.push(full);
      if (full.type === 'thread.created') {
        snapshot.threads.unshift(structuredClone(full.payload.thread) as Thread);
      }
      if (full.type === 'thread.created') {
        snapshot.counters.nextThread += 1;
      } else if (full.type === 'session.created') {
        snapshot.counters.nextSession += 1;
      } else if (full.type === 'issue.created') {
        snapshot.counters.nextIssue += 1;
      }
      return full;
    },
    listEvents: async () => emittedEvents,
    getHandoff: (taskId: string) => snapshot.handoffs[taskId],
    saveHandoff: async (packet: HandoffPacket) => {
      savedHandoffs.push(packet);
      snapshot.handoffs[packet.taskId] = packet;
    },
  };

  const integrations: IntegrationsGateway = {
    list: () => snapshot.integrations,
    checkApprovalLevel: (action: string) =>
      (snapshot.settings.approval as Record<string, 'L0' | 'L1' | 'L2'>)[action] ?? 'L2',
    invokeTool: async () => ({ ok: true, data: { merged: true } }),
  };

  const ctx: KernelContext = {
    emitUI: async (emission) => {
      uiEmissions.push(emission);
    },
    dispatchJob: async (deviceId, job) => {
      dispatchedJobs.push({ deviceId, job });
      return { ...nextJobResult, jobId: job.id, deviceId };
    },
    contextStore,
    integrations,
  };

  return {
    ctx,
    emittedEvents,
    uiEmissions,
    dispatchedJobs,
    savedHandoffs,
    setJobResult: (res) => {
      nextJobResult = res;
    },
  };
}

describe('1. Intent Router (docs/00 §2.1)', () => {
  const snapshot = createRealWorkspaceFixture();

  it('classifies small talk and answers directly without opening a thread', () => {
    const res = classifyIntent('今天天气怎么样？', 'main', snapshot);
    expect(res.kind).toBe('small_talk');
    if (res.kind === 'small_talk') {
      expect(res.directReply.length).toBeGreaterThan(4);
    }
  });

  it('classifies natural-language schedule requests with cadence & stop condition', () => {
    const daily = classifyIntent('每天早上 9 点看一下昨晚的 CI', 'main', snapshot);
    expect(daily.kind).toBe('schedule_create');
    if (daily.kind === 'schedule_create') {
      expect(daily.parsedSchedule.freq).toBe('daily');
      expect(daily.parsedSchedule.time).toBe('09:00');
      expect(daily.parsedSchedule.prompt).toContain('CI');
    }

    const weekly = classifyIntent('每周五晚上 8 点清理构建缓存，失败才通知我', 'main', snapshot);
    expect(weekly.kind).toBe('schedule_create');
    if (weekly.kind === 'schedule_create') {
      expect(weekly.parsedSchedule.freq).toBe('weekly');
      expect(weekly.parsedSchedule.day).toBe('周五');
      expect(weekly.parsedSchedule.time).toBe('20:00');
      expect(weekly.parsedSchedule.notify).toBe('fail');
    }
  });

  it('classifies thread follow-up by keyword overlap and by explicit thread ID', () => {
    const byKeyword = classifyIntent('分页改成每页 30 条', 'main', snapshot);
    expect(byKeyword.kind).toBe('thread_followup');
    if (byKeyword.kind === 'thread_followup') {
      expect(byKeyword.targetThreadId).toBe('T-140');
      expect(byKeyword.targetSessionId).toBe('S-198');
      expect(byKeyword.matchedBy).toBe('keyword_overlap');
    }

    const byId = classifyIntent('T-139 把验证码倒计时改成 60 秒', 'main', snapshot);
    expect(byId.kind).toBe('thread_followup');
    if (byId.kind === 'thread_followup') {
      expect(byId.targetThreadId).toBe('T-139');
      expect(byId.targetSessionId).toBe('S-201');
      expect(byId.matchedBy).toBe('explicit_id');
    }
  });

  it('classifies new demands with project badge and deterministic model-gateway ranking + rationale', () => {
    const demand = classifyIntent('帮我给运营后台数据看板加一个导出 CSV 的按钮', 'main', snapshot);
    expect(demand.kind).toBe('new_demand');
    if (demand.kind === 'new_demand') {
      expect(demand.projectId).toBe('admin');
      expect(demand.projectBadge).toContain('运营后台');
      expect(demand.workCategory).toBe('front');

      const expectedRanking = rankModelsForRule({
        rule: snapshot.routingRules.front,
        models: snapshot.models,
        benchmarks: snapshot.benchmarks,
        prices: snapshot.modelPrices,
      });
      expect(demand.modelId).toBe(expectedRanking.selectedModelId);
      expect(demand.modelRationale).toContain(demand.modelName);
    }

    const researchDemand = classifyIntent(
      '帮我调研最新的多 Agent 记忆管理 arXiv 论文并整理报告',
      'main',
      snapshot,
    );
    expect(researchDemand.kind).toBe('new_demand');
    if (researchDemand.kind === 'new_demand') {
      expect(researchDemand.workCategory).toBe('research');
      expect(researchDemand.projectId).toBe('research');
      const expected = rankModelsForRule({
        rule: snapshot.routingRules.research,
        models: snapshot.models,
        benchmarks: snapshot.benchmarks,
        prices: snapshot.modelPrices,
      });
      expect(researchDemand.modelId).toBe(expected.selectedModelId);
      expect(researchDemand.modelRationale).toContain('兼顾成本');
    }
  });
});

describe('2. Context & Handoff Manager (docs/00 §2.3 & docs/03 §3.2)', () => {
  it('strictly isolates channel/project context and never leaks other projects memories or secrets', () => {
    const snapshot = createRealWorkspaceFixture();
    snapshot.bots.ade.memories.push({
      id: 'mem-ade-secret',
      kind: 'proj',
      text: 'Dynamicode 内部部署密钥 sk-supersecret1234567890abcdef 不能泄露',
      meta: 'test',
    });
    snapshot.bots.backend.memories.push({
      id: 'mem-be-token',
      kind: 'proj',
      text: '测试环境 token: ghp_1234567890abcdef1234',
      meta: 'test',
    });

    const ctx = resolveChannelContext({
      snapshot,
      channelId: 'backend',
    });

    expect(ctx.project?.id).toBe('shop');
    expect(ctx.repo).toBe('you/shop-app');
    expect(ctx.isolated).toBe(true);
    expect(ctx.excludedProjectIds).toContain('ade');
    expect(ctx.excludedProjectIds).toContain('admin');
    expect(ctx.excludedChannelIds).toContain('ade');

    expect(ctx.rules).toContain('分页一律用 cursor');
    expect(ctx.systemPrompt).toContain('订单列表每页最多 100 条');
    expect(ctx.systemPrompt).toContain('[REDACTED_SECRET]');
    expect(ctx.systemPrompt).not.toContain('ghp_1234567890abcdef1234');

    expect(ctx.systemPrompt).not.toContain('Dynamicode 内部部署密钥');
    expect(ctx.systemPrompt).not.toContain('sk-supersecret1234567890abcdef');
    expect(ctx.systemPrompt).not.toContain('按钮圆角统一 8');
    expect(ctx.relatedThreadIds).not.toContain('T-136');
  });

  it('builds a Zod-validated HandoffPacket with switch cost and transcript item on stage switch', () => {
    const snapshot = createRealWorkspaceFixture();
    const res = createStageHandoff({
      snapshot,
      threadId: 'T-140',
      fromSessionId: 'S-196',
      fromModelId: 'anthropic/claude-opus-4.6',
      toModelId: 'google/gemini-2.5-pro',
      currentPhase: '后端 cursor 分页完成，转入前端列表接入',
      nextObjective: '将 OrderList 改为 cursor 无限滚动加载，遵守每页最多 100 条',
    });

    expect(res.packet.taskId).toBe('T-140');
    expect(res.packet.fromModel).toBe('anthropic/claude-opus-4.6');
    expect(res.packet.toModel).toBe('google/gemini-2.5-pro');
    expect(res.packet.artifacts.length).toBeGreaterThan(0);
    expect(res.packet.recentVerbatimTurns?.length).toBeGreaterThan(0);
    expect(res.preparedContext.injectedTokens).toBeLessThanOrEqual(3500);
    expect(res.switchCost.totalSwitchCostUsd).toBeGreaterThanOrEqual(0);
    expect(res.transcriptItem.k).toBe('handoff');
    expect(res.transcriptItem.toModel).toBe('google/gemini-2.5-pro');
  });

  it('distinguishes real local filesystem paths from GitHub owner/repo slugs and exposes localPath in resolveChannelContext', () => {
    // 1. looksLikeLocalPath unit checks
    expect(looksLikeLocalPath('D:\\Dynamic')).toBe(true);
    expect(looksLikeLocalPath('C:/Users/dev/project')).toBe(true);
    expect(looksLikeLocalPath('\\\\fileserver\\repos\\app')).toBe(true);
    expect(looksLikeLocalPath('/Users/dev/dynamicode')).toBe(true);
    expect(looksLikeLocalPath('~/projects/dynamicode')).toBe(true);
    expect(looksLikeLocalPath('~\\projects\\dynamicode')).toBe(true);

    // NEVER treat GitHub owner/repo slugs, relative paths, or empty values as local paths
    expect(looksLikeLocalPath('A1mL3ssNoob/Dynamicode')).toBe(false);
    expect(looksLikeLocalPath('you/shop-app')).toBe(false);
    expect(looksLikeLocalPath('src/app/index.ts')).toBe(false);
    expect(looksLikeLocalPath('')).toBe(false);
    expect(looksLikeLocalPath('   ')).toBe(false);
    expect(looksLikeLocalPath(null)).toBe(false);
    expect(looksLikeLocalPath(undefined)).toBe(false);

    // 2. GitHub owner/repo slug ONLY -> localPath is null and systemPrompt does NOT claim a local workspace
    const snapshot = createRealWorkspaceFixture();
    const slugCtx = resolveChannelContext({ snapshot, channelId: 'backend' });
    expect(slugCtx.repo).toBe('you/shop-app');
    expect(slugCtx.localPath).toBeNull();
    expect(slugCtx.systemPrompt).not.toContain('本地工作目录：');

    // 3. Explicit project.localPath -> resolved into localPath & noted in systemPrompt
    const shopProj = snapshot.projects.find((p) => p.id === 'shop')!;
    shopProj.localPath = 'D:\\Work\\shop-app';
    const boundCtx = resolveChannelContext({ snapshot, channelId: 'backend' });
    expect(boundCtx.localPath).toBe('D:\\Work\\shop-app');
    expect(boundCtx.systemPrompt).toContain('本地工作目录：D:\\Work\\shop-app');

    // 4. Legacy project.repo holding a real local path (without project.localPath) -> falls back to project.repo
    const adeProj = snapshot.projects.find((p) => p.id === 'ade')!;
    adeProj.localPath = null;
    adeProj.repo = '/Users/dev/Dynamicode';
    const legacyLocalCtx = resolveChannelContext({ snapshot, channelId: 'ade' });
    expect(legacyLocalCtx.localPath).toBe('/Users/dev/Dynamicode');
    expect(legacyLocalCtx.systemPrompt).toContain('本地工作目录：/Users/dev/Dynamicode');

    // 5. Main Bot channel receives concise live workspace awareness (projects, online devices, active threads)
    const mainCtx = resolveChannelContext({ snapshot, channelId: 'main' });
    expect(mainCtx.liveContext).toContain('工作区已配置项目');
    expect(mainCtx.liveContext).toContain('id=shop');
    expect(mainCtx.liveContext).toContain('本地目录: D:\\Work\\shop-app');
    expect(mainCtx.liveContext).toContain('在线执行设备');
    expect(mainCtx.liveContext).toContain('mac-mini');
    expect(mainCtx.liveContext).toContain('win-desk');
    expect(mainCtx.liveContext).not.toContain('linux-server');
    expect(mainCtx.liveContext).toContain('当前活跃/近期线程');
    expect(mainCtx.liveContext).toContain('T-140');
    expect(mainCtx.liveContext).toContain('T-139');

    // Project-isolated channel MUST NOT leak another project's threads (T-136 is in infra)
    expect(boundCtx.liveContext).toContain('T-140');
    expect(boundCtx.liveContext).not.toContain('T-136');
  });
});

describe('3. Planner & Node Scheduler (Honest Empty / Authenticated-CLI Routing)', () => {
  const snapshot = createRealWorkspaceFixture();

  it('routes Xcode/iOS tasks to online macOS node, default tasks to win-desk, and skips offline/sleep nodes', () => {
    const iosPick = selectWorkerDevice(snapshot, {
      prompt: '用 Xcode 构建 iOS 1.8.0 并跑 iOS 模拟器测试',
      project: snapshot.projects.find((p) => p.id === 'shop'),
      cliProvider: 'claude',
    });
    expect(iosPick.online).toBe(true);
    expect(iosPick.deviceId).toBe('mac-mini');
    expect(iosPick.skippedOfflineDevices).toContain('win-book');
    expect(iosPick.skippedOfflineDevices).toContain('linux-server');

    const defaultPick = selectWorkerDevice(snapshot, {
      prompt: '重构订单查询接口的分页参数校验',
      project: snapshot.projects.find((p) => p.id === 'shop'),
      cliProvider: 'claude',
    });
    expect(defaultPick.online).toBe(true);
    expect(defaultPick.deviceId).toBe('win-desk');

    const gpuPick = selectWorkerDevice(snapshot, {
      prompt: '跑一下 Docker 容器里的 Ollama 推理脚本',
    });
    expect(gpuPick.online).toBe(true);
    expect(gpuPick.deviceId).not.toBe('linux-server');
    expect(gpuPick.deviceId).not.toBe('win-book');
  });

  it('supports "让主 Bot 重写" weight rebalancing keeping weights summing strictly to 100', () => {
    const rewritten = rewriteRoutingRuleFromGuide({
      snapshot,
      ruleId: 'backend',
      instruction: '更看重终端能力，并放宽到 15% 兼顾成本',
    });

    const weightSum = Object.values(rewritten.rule.weights).reduce((a, b) => a + b, 0);
    expect(weightSum).toBe(100);
    expect(rewritten.rule.strategy).toBe('balanced');
    expect(rewritten.rule.tolerancePct).toBe(15);
    expect(rewritten.rule.weights['livebench-agent']).toBeGreaterThan(30);
    expect(rewritten.ranking?.selectedModelId).toBeTruthy();
  });

  it('falls back to the main model when no candidate has a score for this work, instead of the cheapest', () => {
    const snap = structuredClone(snapshot);
    snap.routingRules.backend.weights = { 'not-fetched': 100 };
    snap.routingRules.backend.manualModel = 'auto';
    const priciest = selectModelForTask({ snapshot, ruleId: 'backend' }).modelId;
    snap.settings.mainModel = priciest;
    const pick = selectModelForTask({ snapshot: snap, ruleId: 'backend' });
    expect(pick.modelId).toBe(priciest);
    expect(pick.ranking).toBeNull();
  });

  it('handles 0 models (clean empty state) and 0 benchmarks honestly without crashing', async () => {
    // 1. Clean empty workspace: 0 models, 0 benchmarks
    const emptySnap = createEmptySeedState();
    const emptyPick = selectModelForTask({ snapshot: emptySnap, ruleId: 'backend' });
    expect(emptyPick.modelId).toBe('');
    expect(emptyPick.modelName).toBe('');
    expect(emptyPick.ranking).toBeNull();
    expect(emptyPick.reason).toBe('尚未登录任何原生 CLI，请先前往「设置 → 账号与原生 CLI」登录');

    const emptyIntent = classifyIntent('帮我写一个订单导出接口', 'main', emptySnap);
    expect(emptyIntent.kind).toBe('new_demand');
    if (emptyIntent.kind === 'new_demand') {
      expect(emptyIntent.modelId).toBe('');
      expect(emptyIntent.ranking).toBeNull();
      expect(emptyIntent.modelRationale).toContain('尚未登录任何原生 CLI');
    }

    const emptyRewrite = rewriteRoutingRuleFromGuide({
      snapshot: emptySnap,
      ruleId: 'backend',
      instruction: '更看重终端能力',
    });
    expect(emptyRewrite.ranking).toBeNull();
    expect(Object.values(emptyRewrite.rule.weights).reduce((a, b) => a + b, 0)).toBe(100);

    // Engine does NOT emit canned replies or bogus threads on raw `chat.message.created` when 0 models exist
    const engine = createRouterBotV1Engine();
    const emptyMock = createMockKernelContext(emptySnap);
    await engine.onEvent(
      {
        id: 'evt-empty-1',
        seq: 1,
        ts: '2026-12-21T16:30:00.000Z',
        type: 'chat.message.created',
        actor: { kind: 'user', id: 'u1', name: '你' },
        entityType: 'chat',
        entityId: 'main',
        payload: { channelId: 'main', k: 'user', text: '帮我写一个订单导出接口' },
      },
      emptyMock.ctx,
    );
    expect(emptyMock.emittedEvents.length).toBe(0);
    expect(emptyMock.dispatchedJobs.length).toBe(0);

    // 2. Authenticated models present, 0 benchmarks fetched yet
    const noBenchSnap = createRealWorkspaceFixture();
    noBenchSnap.benchmarks = {};
    noBenchSnap.settings.mainModel = 'anthropic/claude-sonnet-4.6';

    const noBenchPick = selectModelForTask({ snapshot: noBenchSnap, ruleId: 'debug' });
    expect(noBenchPick.modelId).toBe('anthropic/claude-sonnet-4.6');
    expect(noBenchPick.ranking).toBeNull();
    expect(noBenchPick.reason).toBe('尚未拉取评测数据，先使用已登录 CLI 的可用模型');
    expect(noBenchPick.rationale).toBe('尚未拉取评测数据，先使用已登录 CLI 的可用模型');

    // When mainModel is empty, falls back to first authenticated model
    noBenchSnap.settings.mainModel = '';
    const firstAvailPick = selectModelForTask({ snapshot: noBenchSnap, ruleId: 'backend' });
    expect(firstAvailPick.modelId).toBe('anthropic/claude-opus-4.6');
    expect(firstAvailPick.rationale).toBe('尚未拉取评测数据，先使用已登录 CLI 的可用模型');
  });

  it('filters auto-routing strictly to cliAccounts with authenticated === true (excluding installed-but-unauthenticated CLIs)', () => {
    const snap = createRealWorkspaceFixture();
    const checkedAt = '2026-12-21T16:25:00.000Z';

    // Online device has BOTH claude and codex installed, but ONLY claude is authenticated!
    snap.devices = [
      {
        ...snap.devices[1],
        id: 'win-auth-check',
        name: 'win-auth-check',
        status: 'online',
        cliProviders: ['claude', 'codex'],
        cliAccounts: [
          {
            provider: 'claude',
            cliName: 'claude',
            installed: true,
            authenticated: true,
            accountLabel: 'dev@example.com',
            checkedAt,
          },
          {
            provider: 'codex',
            cliName: 'codex',
            installed: true,
            authenticated: false,
            checkedAt,
            error: 'not logged in',
          },
          {
            provider: 'github',
            cliName: 'gh',
            installed: true,
            authenticated: true,
            accountLabel: 'dev',
            checkedAt,
          },
        ],
      },
    ];
    snap.cliAccounts = snap.devices[0].cliAccounts;

    // Globally `vision` ranks `openai/o3` #1 (100.0),
    // but codex has `authenticated: false` -> MUST pick authenticated Claude model!
    const visionPick = selectModelForTask({ snapshot: snap, ruleId: 'vision' });
    expect(visionPick.cliProvider).toBe('claude');
    expect(visionPick.modelId).toBe('anthropic/claude-opus-4.6');
    expect(visionPick.filteredByInstalledClis).toBe(true);
    expect(visionPick.installedCliProviders).toEqual(['claude']);
    expect(visionPick.rationale).toContain('claude');

    const intent = classifyIntent('帮我看一下这张设计稿截图里的布局问题', 'main', snap);
    expect(intent.kind).toBe('new_demand');
    if (intent.kind === 'new_demand') {
      expect(intent.workCategory).toBe('vision');
      expect(intent.modelId).toBe('anthropic/claude-opus-4.6');
    }

    // If ALL model CLIs on online devices have authenticated === false -> honest empty pick!
    snap.devices[0].cliAccounts = [
      {
        provider: 'claude',
        cliName: 'claude',
        installed: true,
        authenticated: false,
        checkedAt,
      },
      {
        provider: 'codex',
        cliName: 'codex',
        installed: true,
        authenticated: false,
        checkedAt,
      },
    ];
    const unauthPick = selectModelForTask({ snapshot: snap, ruleId: 'vision' });
    expect(unauthPick.modelId).toBe('');
    expect(unauthPick.reason).toBe('尚未登录任何原生 CLI，请先前往「设置 → 账号与原生 CLI」登录');

    // Legacy device without cliAccounts and empty cliProviders falls back cleanly to global ranking (#1 = openai/o3)
    snap.devices[0].cliAccounts = undefined;
    snap.devices[0].cliProviders = [];
    snap.cliAccounts = [];
    const fallbackPick = selectModelForTask({ snapshot: snap, ruleId: 'vision' });
    expect(fallbackPick.filteredByInstalledClis).toBe(false);
    expect(fallbackPick.modelId).toBe('openai/o3');
  });

  it('skips hiddenAgents & hiddenModels and resolves/clamps reasoning effort cleanly', () => {
    const snap = createRealWorkspaceFixture();

    // 1. Hide a single top model (`anthropic/claude-opus-4.6`) -> backend falls to next visible model
    snap.settings.hiddenModels = ['anthropic/claude-opus-4.6'];
    const hideOneModel = selectModelForTask({ snapshot: snap, ruleId: 'backend' });
    expect(hideOneModel.modelId).not.toBe('anthropic/claude-opus-4.6');
    expect(hideOneModel.modelId).toBeTruthy();

    // 2. Hide entire `codex` & `antigravity` agents -> vision must pick a visible Claude model (never openai/o3)
    snap.settings.hiddenModels = [];
    snap.settings.hiddenAgents = ['codex', 'antigravity'];
    const hideAgentsPick = selectModelForTask({ snapshot: snap, ruleId: 'vision' });
    expect(hideAgentsPick.cliProvider).toBe('claude');
    expect(hideAgentsPick.modelId).toBe('anthropic/claude-opus-4.6');

    // 3. Hide all agents -> honest empty selection without crashing
    snap.settings.hiddenAgents = ['claude', 'codex', 'antigravity', 'acp'];
    const allHidden = selectModelForTask({ snapshot: snap, ruleId: 'backend' });
    expect(allHidden.modelId).toBe('');
    expect(allHidden.ranking).toBeNull();
    expect(allHidden.reason).toContain('隐藏');

    // 4. Effort resolution & clamping: rule.effort ?? settings.mainEffort ?? 'high'
    const effortSnap = createRealWorkspaceFixture();
    effortSnap.settings.mainEffort = 'medium';
    const fromMain = selectModelForTask({ snapshot: effortSnap, ruleId: 'backend' });
    expect(fromMain.effort).toBe('medium');

    // Rule effort overrides mainEffort and clamps `xhigh` -> `high` on sonnet (supported: low/medium/high)
    effortSnap.routingRules.backend.effort = 'xhigh';
    effortSnap.routingRules.backend.manualModel = 'anthropic/claude-sonnet-4.6';
    const clampedSonnet = selectModelForTask({ snapshot: effortSnap, ruleId: 'backend' });
    expect(clampedSonnet.modelId).toBe('anthropic/claude-sonnet-4.6');
    expect(clampedSonnet.effort).toBe('high');

    // Direct helper checks
    expect(resolveModelEffort('max', ['low', 'medium', 'high'])).toBe('high');
    expect(resolveModelEffort('none', ['low', 'medium', 'high'])).toBe('low');
    expect(resolveModelEffort(undefined, ['low', 'medium', 'high', 'max'])).toBe('high');
  });
});

describe('4. Policy & Approval Gate', () => {
  const snapshot = createRealWorkspaceFixture();

  it('intercepts L2 actions and human-only actions into attention-first AskCards', () => {
    const gate = new PolicyGate(snapshot.settings);

    const readRes = gate.evaluateAndBuildAskCard({
      action: 'read',
      taskId: 'T-140',
      sessionId: 'S-198',
      settings: snapshot.settings,
    });
    expect(readRes.allowed).toBe(true);
    expect(readRes.requiresAsk).toBe(false);

    const forceRes = gate.evaluateAndBuildAskCard({
      action: 'force',
      taskId: 'T-140',
      sessionId: 'S-198',
      settings: snapshot.settings,
    });
    expect(forceRes.allowed).toBe(false);
    expect(forceRes.requiresAsk).toBe(true);
    expect(forceRes.askCard?.title).toBeTruthy();
    expect(forceRes.askCard?.doing).toBeTruthy();
    expect(forceRes.askCard?.why).toBeTruthy();
    expect(forceRes.askCard?.after).toBeTruthy();
    expect(forceRes.actions.length).toBeGreaterThanOrEqual(2);

    const secretRes = gate.evaluateAndBuildAskCard({
      action: 'secret',
      taskId: 'T-140',
      sessionId: 'S-198',
      settings: snapshot.settings,
      secretKey: 'STRIPE_API_KEY',
      projectId: 'shop',
    });
    expect(secretRes.requiresAsk).toBe(true);
    expect(secretRes.askCard?.kind).toBe('secret');
    expect(secretRes.askCard?.key).toBe('STRIPE_API_KEY');
  });

  it('enforces CI + Review dual merge gate before enabling merge approval', () => {
    const gate = new PolicyGate(snapshot.settings);

    const green = gate.checkMergeGate(snapshot.ciRuns['128'], snapshot.reviews['128']);
    expect(green.canMerge).toBe(true);
    expect(green.buttonLabel).toBe('批准合并');
    expect(green.actions[0].disabled).toBe(false);

    const blocked = gate.checkMergeGate(snapshot.ciRuns['129'], snapshot.reviews['129']);
    expect(blocked.canMerge).toBe(false);
    expect(blocked.buttonLabel).toBe('等 CI 和审查');
    expect(blocked.actions[0].disabled).toBe(true);
    expect(blocked.blockedReason).toBeTruthy();
  });
});

describe('5. Output Projection & Noise Filter (docs/00 §1.1 & docs/03 §4.2)', () => {
  it('keeps raw tool/thinking/diff chunks out of chat while emitting plain-language thread milestones', () => {
    const chunks: CliStreamChunk[] = [
      { kind: 'thinking', text: 'Internal chain of thought: inspecting AST nodes', secs: 3 },
      { kind: 'tool_start', callId: 't1', verb: 'Grep', arg: 'findAll apps/api' },
      { kind: 'tool_output', callId: 't1', out: 'RAW_TOOL_STDOUT_LINE_1\nRAW_TOOL_STDOUT_LINE_2' },
      { kind: 'tool_end', callId: 't1', ok: true, meta: '2 matches' },
      { kind: 'tool_start', callId: 't2', verb: 'Read', arg: 'apps/api/order.service.ts' },
      { kind: 'tool_end', callId: 't2', ok: true },
      {
        kind: 'diff',
        file: 'apps/api/order.service.ts',
        meta: '+5 -1',
        lines: [{ kind: 'add', line: 42, code: 'const take = Math.min(limit, 100);' }],
      },
      { kind: 'tool_start', callId: 't3', verb: 'Run', arg: 'pnpm test order' },
      { kind: 'tool_end', callId: 't3', ok: true, out: '24 passed' },
      { kind: 'text', text: '订单接口已改为 cursor 分页，上限设为 100，24 项测试全部通过。' },
    ];

    expect(isNoisyChunk(chunks[0])).toBe(true);
    expect(isNoisyChunk(chunks[1])).toBe(true);
    expect(isNoisyChunk(chunks[chunks.length - 1])).toBe(false);

    const projected = projectWorkerStream(chunks, {
      threadId: 'T-140',
      sessionId: 'S-196',
      time: '10:30',
    });

    expect(projected.transcriptItems.some((it) => it.k === 'think')).toBe(true);
    expect(projected.transcriptItems.some((it) => it.k === 'tool')).toBe(true);
    expect(projected.transcriptItems.some((it) => it.k === 'diff')).toBe(true);
    expect(projected.transcriptItems.some((it) => it.k === 'cmd')).toBe(true);

    expect(projected.timelineItems.length).toBe(3);
    expect(projected.timelineItems[0].title).toContain('已检索');
    expect(projected.timelineItems[0].tools).toBe(2);
    expect(projected.timelineItems[1].title).toContain('apps/api/order.service.ts');
    expect(projected.timelineItems[2].title).toContain('测试已通过');

    expect(projected.chatMessages.length).toBe(1);
    const chatMsg = projected.chatMessages[0];
    expect(chatMsg.k).toBe('bot');
    if (chatMsg.k === 'bot') {
      expect(chatMsg.text).toContain('订单接口已改为 cursor 分页');
      expect(chatMsg.text).not.toContain('RAW_TOOL_STDOUT');
      expect(chatMsg.text).not.toContain('Internal chain of thought');
      expect(chatMsg.text).not.toContain('Grep');
    }
  });

  it('drops empty non-redacted thinking chunks while keeping redacted thinking items cleanly', () => {
    const chunks: CliStreamChunk[] = [
      { kind: 'thinking', text: '', secs: 1 },
      { kind: 'thinking', text: '   \n\t  ', secs: 2 },
      { kind: 'thinking', text: '', secs: 4, redacted: true },
      { kind: 'thinking', text: 'Checking pagination edge cases', secs: 3 },
      { kind: 'text', text: '已完成检查。' },
    ];

    const projected = projectWorkerStream(chunks, {
      threadId: 'T-140',
      sessionId: 'S-196',
      time: '10:35',
    });

    const thinkItems = projected.transcriptItems.filter((it) => it.k === 'think');
    expect(thinkItems.length).toBe(2);

    const redactedItem = thinkItems[0];
    expect(redactedItem.k).toBe('think');
    if (redactedItem.k === 'think') {
      expect(redactedItem.text).toBe('');
      expect(redactedItem.redacted).toBe(true);
      expect(redactedItem.secs).toBe(4);
    }

    const normalItem = thinkItems[1];
    expect(normalItem.k).toBe('think');
    if (normalItem.k === 'think') {
      expect(normalItem.text).toBe('Checking pagination edge cases');
      expect(normalItem.redacted).toBeUndefined();
    }
  });

  it('preserves ok: false on failed tool_end transcript items', () => {
    const chunks: CliStreamChunk[] = [
      { kind: 'tool_start', callId: 'fail-1', verb: 'Read', arg: 'missing-file.ts' },
      { kind: 'tool_end', callId: 'fail-1', ok: false, out: 'ENOENT: file not found' },
      { kind: 'tool_start', callId: 'ok-1', verb: 'Read', arg: 'existing.ts' },
      { kind: 'tool_end', callId: 'ok-1', ok: true, out: 'export const x = 1;' },
    ];

    const projected = projectWorkerStream(chunks, {
      threadId: 'T-140',
      sessionId: 'S-196',
      time: '10:40',
    });

    const failedTool = projected.transcriptItems.find((it) => it.id === 'tr-tool-fail-1');
    expect(failedTool?.k).toBe('tool');
    if (failedTool?.k === 'tool') {
      expect(failedTool.ok).toBe(false);
      expect(failedTool.running).toBe(false);
      expect(failedTool.out).toContain('ENOENT');
    }

    const okTool = projected.transcriptItems.find((it) => it.id === 'tr-tool-ok-1');
    expect(okTool?.k).toBe('tool');
    if (okTool?.k === 'tool') {
      expect(okTool.ok).toBeUndefined();
      expect(okTool.running).toBe(false);
    }
  });
});

describe('6. Independent Diff-Only Review Agent (docs/00 §2.4)', () => {
  const sampleDangerousDiff = [
    'diff --git a/src/order/query.ts b/src/order/query.ts',
    'index 1111111..2222222 100644',
    '--- a/src/order/query.ts',
    '+++ b/src/order/query.ts',
    '@@ -10,4 +10,12 @@ export async function listOrders(cursor: string, limit: number) {',
    '   const db = getDb();',
    '+  const sql = `SELECT * FROM orders WHERE id < ${cursor}`;',
    '+  try {',
    '+    const rows: any = await db.query(sql);',
    '+    console.log("debug rows", rows.length);',
    '+    // TODO: clean up before release',
    '+    return rows;',
    '+  } catch (e) {}',
    ' }',
  ].join('\n');

  const sampleMinorDiff = [
    'diff --git a/src/ui/button.ts b/src/ui/button.ts',
    'index 1111111..2222222 100644',
    '--- a/src/ui/button.ts',
    '+++ b/src/ui/button.ts',
    '@@ -1,3 +1,5 @@ export function renderButton() {',
    '+  console.log("render button");',
    '+  // TODO: extract spacing token',
    '   return "<button>OK</button>";',
    ' }',
  ].join('\n');

  it('generates structured P0-P3 findings in isolated diff-only context and respects blocking threshold', async () => {
    const agent = new DiffReviewAgent();
    const baseSettings = createRealWorkspaceFixture().settings.review;

    const dangerousRes = await agent.reviewDiff({
      pr: 201,
      title: 'Add cursor pagination query',
      threadId: 'T-140',
      projectId: 'shop',
      repo: 'you/shop-app',
      branch: 'agent/t-140-paging',
      diff: sampleDangerousDiff,
      reviewSettings: { ...baseSettings, block: 'P1' },
    });

    expect(dangerousRes.isolatedContext).toBe(true);
    expect(dangerousRes.verdict).toBe('block');
    expect(dangerousRes.risk).toBe('high');
    expect(dangerousRes.findings.some((f) => f.sev === 'P0')).toBe(true);
    expect(dangerousRes.findings.some((f) => f.sev === 'P1')).toBe(true);
    expect(dangerousRes.findings.some((f) => f.sev === 'P2')).toBe(true);
    expect(dangerousRes.findings.some((f) => f.sev === 'P3')).toBe(true);
    for (const f of dangerousRes.findings) {
      expect(f.file).toBe('src/order/query.ts');
      expect(f.line).toBeGreaterThan(0);
      expect(f.code.length).toBeGreaterThan(0);
      expect(f.fix.length).toBeGreaterThan(4);
    }

    const approvedUnderP1 = await agent.reviewDiff({
      pr: 202,
      title: 'Minor button logging',
      threadId: 'T-139',
      projectId: 'shop',
      repo: 'you/shop-app',
      branch: 'agent/t-139-btn',
      diff: sampleMinorDiff,
      reviewSettings: { ...baseSettings, block: 'P1' },
    });
    expect(approvedUnderP1.verdict).toBe('approve');
    expect(approvedUnderP1.risk).toBe('low');

    const blockedUnderP2 = await agent.reviewDiff({
      pr: 202,
      title: 'Minor button logging',
      threadId: 'T-139',
      projectId: 'shop',
      repo: 'you/shop-app',
      branch: 'agent/t-139-btn',
      diff: sampleMinorDiff,
      reviewSettings: { ...baseSettings, block: 'P2' },
    });
    expect(blockedUnderP2.verdict).toBe('block');
  });

  it('enforces the 3K-12K token budget and supports optional native CLI driver via ModelGatewayRegistry', async () => {
    const mockDriver: CliProviderAdapter = {
      provider: 'codex',
      probe: async () => ({
        provider: 'codex',
        installed: true,
        supportsStreaming: true,
        supportsResume: false,
        supportsAcp: false,
        defaultSandbox: 'read-only',
      }),
      runTurn: async () => ({
        ok: true,
        text: JSON.stringify({
          summary: '发现 1 处 P1 边界校验问题',
          risk: 'med',
          findings: [
            {
              sev: 'P1',
              file: 'src/ui/button.ts',
              line: 2,
              title: '缺少空值防御',
              body: '传入空参数时可能抛出运行时异常',
              fix: '补充参数判空逻辑',
            },
          ],
        }),
      }),
    };

    const registry = new ModelGatewayRegistry({ drivers: { codex: mockDriver } });
    const agent = new DiffReviewAgent({ gatewayRegistry: registry });
    const baseSettings = createRealWorkspaceFixture().settings.review;

    const cliRes = await agent.reviewDiff({
      pr: 203,
      title: 'CLI review check',
      threadId: 'T-139',
      projectId: 'shop',
      repo: 'you/shop-app',
      branch: 'agent/t-139-cli',
      diff: sampleMinorDiff,
      reviewSettings: { ...baseSettings, model: 'openai/o3', block: 'P1' },
      useModelDriver: true,
    });

    expect(cliRes.source).toBe('cli-driver');
    expect(cliRes.verdict).toBe('block');
    expect(cliRes.findings[0].sev).toBe('P1');

    const hugeLines = Array.from({ length: 4000 }, (_, i) => `+const x${i} = "payload_${i}_abcdef";`).join('\n');
    const hugeDiff = `diff --git a/big.ts b/big.ts\n--- a/big.ts\n+++ b/big.ts\n@@ -1,1 +1,4000 @@\n${hugeLines}`;
    const budgetRes = await agent.reviewDiff({
      pr: 204,
      title: 'Huge diff',
      threadId: 'T-140',
      projectId: 'shop',
      repo: 'you/shop-app',
      branch: 'agent/t-140-big',
      diff: hugeDiff,
      reviewSettings: baseSettings,
    });
    expect(budgetRes.budgetTruncated).toBe(true);
    expect(budgetRes.tokensUsed).toBeLessThanOrEqual(12000);
  });
});

describe('7. Schedule Runner (Natural-Language Parser & Stop-When-Achieved)', () => {
  it('parses Chinese & English schedule specs across all frequencies', () => {
    const ref = new Date('2026-12-21T08:00:00');

    const daily = parseNaturalSchedule('每天早上 9 点看一下昨晚的 CI', ref);
    expect(daily?.freq).toBe('daily');
    expect(daily?.time).toBe('09:00');
    expect(new Date(daily!.nextRunAt).getTime()).toBeGreaterThan(ref.getTime());

    const weekdays = parseNaturalSchedule('工作日 18:30 汇总今天提交', ref);
    expect(weekdays?.freq).toBe('weekdays');
    expect(weekdays?.time).toBe('18:30');

    const weekly = parseNaturalSchedule('每周五晚上 8 点检查依赖安全', ref);
    expect(weekly?.freq).toBe('weekly');
    expect(weekly?.day).toBe('周五');
    expect(weekly?.time).toBe('20:00');

    const interval = parseNaturalSchedule('每隔 30 分钟查一次 App Store 审核，过审了就停', ref);
    expect(interval?.freq).toBe('every');
    expect(interval?.every).toBe('30m');
    expect(interval?.until).toBe('goal');
    expect(interval?.stopCondition).toContain('过审');

    const once = parseNaturalSchedule('仅一次 14:30 提醒我合并发布分支', ref);
    expect(once?.freq).toBe('once');
    expect(once?.time).toBe('14:30');
  });

  it('evaluates due schedules, honors notify policies, opens threads on findings, and stops when goal achieved', async () => {
    const runner = new ScheduleRunner();
    const schedules: ScheduleItem[] = [
      {
        id: 'sch-appstore',
        name: '盯 1.8.0 过审',
        prompt: '查 App Store 1.8.0 审核状态',
        freq: 'every',
        every: '30m',
        time: '30m',
        channel: 'main',
        model: 'anthropic/claude-opus-4.6',
        device: 'mac-mini',
        notify: 'found',
        until: 'goal',
        on: true,
        runs: [],
      },
      {
        id: 'sch-ci',
        name: '晨间 CI 巡检',
        prompt: '检查昨晚的 CI 失败',
        freq: 'daily',
        time: '09:00',
        channel: 'main',
        model: 'openai/o3',
        device: 'win-desk',
        notify: 'fail',
        until: 'never',
        on: true,
        runs: [],
      },
    ];

    const t1 = new Date('2026-12-21T09:05:00');
    const tick1 = await runner.evaluateTick(schedules, t1, (s) => {
      if (s.id === 'sch-appstore') {
        return {
          status: 'ok',
          summary: '仍在审核中',
          hasFinding: false,
          goalAchieved: false,
        };
      }
      return {
        status: 'fail',
        summary: '夜间 E2E 测试有 2 项失败',
        hasFinding: true,
        requiresAction: true,
      };
    });

    expect(tick1.dueCount).toBe(2);
    const appRes1 = tick1.outcomes.find((o) => o.scheduleId === 'sch-appstore')!;
    expect(appRes1.shouldNotify).toBe(false);
    expect(appRes1.shouldDisable).toBe(false);

    const ciRes1 = tick1.outcomes.find((o) => o.scheduleId === 'sch-ci')!;
    expect(ciRes1.shouldNotify).toBe(true);
    expect(ciRes1.shouldOpenThread).toBe(true);

    const t2 = new Date('2026-12-21T09:40:00');
    const tick2 = await runner.evaluateTick(schedules, t2, () => ({
      status: 'ok',
      summary: '1.8.0 已过审并可供发布',
      hasFinding: true,
      goalAchieved: true,
      requiresAction: false,
    }));

    expect(tick2.dueCount).toBe(1);
    expect(tick2.outcomes[0].scheduleId).toBe('sch-appstore');
    expect(tick2.outcomes[0].goalAchieved).toBe(true);
    expect(tick2.outcomes[0].shouldDisable).toBe(true);
    expect(tick2.outcomes[0].shouldNotify).toBe(true);
    expect(tick2.outcomes[0].nextRunAt).toBeNull();
  });
});

describe('8. Model-Driven Main Bot Directive & RouterBotV1Engine Orchestration', () => {
  it('reads everything the main bot wants done from one reply and keeps tags away from the user', () => {
    expect(MAIN_BOT_PROMPT_VERSION).toBe('v3');
    expect(MAIN_BOT_SYSTEM_PROMPT).toContain('Dynamicode ADE 的主 Bot');
    expect(MAIN_BOT_SYSTEM_PROMPT).toContain('<dispatch_thread>');
    expect(MAIN_BOT_SYSTEM_PROMPT).toContain('<thread_message>');
    expect(MAIN_BOT_SYSTEM_PROMPT).toContain('projectId');

    expect(parseMainBotReply('  你好！有什么我可以帮你的？  ')).toEqual({
      text: '你好！有什么我可以帮你的？',
      actions: [],
      broken: 0,
    });

    // Two new things and one addition to earlier work, in one message
    const reply = parseMainBotReply(
      [
        '接口和结账按钮各开一个线程，登录页的补充转过去了。',
        '',
        '<dispatch_thread>',
        '{"title":"新增优惠券核销接口","category":"backend","prompt":"新增 POST /api/coupons/redeem 接口","summary":["幂等校验"," "],"quote":"加个核销接口","projectId":"shop"}',
        '</dispatch_thread>',
        '<thread_message>{"threadId":"t-3","text":"圆角再小一点"}</thread_message>',
        '<dispatch_thread>\n```json\n{"title":"重构结账按钮","category":"frontend","prompt":"圆角改为 8px"}\n```\n</dispatch_thread>',
      ].join('\n'),
    );
    expect(reply.text).toBe('接口和结账按钮各开一个线程，登录页的补充转过去了。');
    expect(reply.actions).toEqual([
      {
        kind: 'dispatch',
        directive: {
          title: '新增优惠券核销接口',
          category: 'backend',
          ruleId: 'backend',
          prompt: '新增 POST /api/coupons/redeem 接口',
          summary: ['幂等校验'],
          projectId: 'shop',
          quote: '加个核销接口',
        },
      },
      { kind: 'message', threadId: 'T-3', text: '圆角再小一点' },
      {
        kind: 'dispatch',
        directive: {
          title: '重构结账按钮',
          category: 'frontend',
          ruleId: 'front',
          prompt: '圆角改为 8px',
          summary: [],
        },
      },
    ]);

    // Models put real line breaks into JSON strings
    const multiline = parseMainBotReply(
      '好。<dispatch_thread>{"title":"修滚动","prompt":"第一行\n第二行 \\"引号\\"","projectId":null}</dispatch_thread>',
    );
    expect(multiline.actions[0]).toMatchObject({
      directive: { prompt: '第一行\n第二行 "引号"', category: 'general' },
    });

    // What can't be read is counted, so it can be asked for again
    expect(parseMainBotReply('回复 <dispatch_thread>{bad json</dispatch_thread>')).toMatchObject({
      text: '回复 <dispatch_thread>{bad json</dispatch_thread>',
      actions: [],
      broken: 1,
    });
    expect(
      parseMainBotReply('回复 <dispatch_thread>{"title":"仅有标题"}</dispatch_thread>').broken,
    ).toBe(1);
  });

  it('gives a worker its own prompt: do it yourself, no list of threads, no dispatch rules', () => {
    const snapshot = createRealWorkspaceFixture();
    snapshot.bots.main.rules = [...MAIN_BOT_DEFAULT_RULES, '提交信息写中文'];
    const context = resolveChannelContext({ snapshot, channelId: 'main', overrideProjectId: 'shop' });
    const thread = snapshot.threads.find((t) => t.id === 'T-140')!;
    const prompt = buildWorkerPrompt({
      context,
      settings: snapshot.settings,
      thread,
      workspace: { path: '/work/t-140', branch: 'agent/t-140' },
    });
    expect(prompt).toContain('亲自动手');
    expect(prompt).toContain('/work/t-140');
    expect(prompt).toContain('提交信息写中文');
    expect(prompt).toContain('<task_result>');
    for (const rule of MAIN_BOT_DEFAULT_RULES) expect(prompt).not.toContain(rule);
    expect(prompt).not.toContain('T-139');

    // The main bot keeps its rules, and sees the threads in every turn instead of once
    expect(context.systemPrompt).toContain(MAIN_BOT_DEFAULT_RULES[0]);
    expect(context.systemPrompt).not.toContain('T-140');
    expect(context.liveContext).toContain('T-140');

    const strict = buildWorkerPrompt({
      context,
      settings: { ...snapshot.settings, approval: { ...snapshot.settings.approval, push: 'L2' } },
      thread,
      workspace: { path: '/work/t-140', branch: 'agent/t-140' },
    });
    expect(strict).toContain('不要推送');
  });

  it('reads how a task ended and never shows the tag', () => {
    const said =
      '原因是样式冲突，已经改好。\n<task_result>{"status":"done","summary":"修好了闪动"}</task_result>';
    expect(parseTaskResult(said)).toEqual({
      text: '原因是样式冲突，已经改好。',
      result: { status: 'done', summary: '修好了闪动' },
    });
    expect(parseTaskResult('没有标签')).toEqual({ text: '没有标签' });

    const chunks: CliStreamChunk[] = [
      { kind: 'text', text: '我先看看代码。' },
      { kind: 'tool_start', callId: 'c1', verb: 'Edit', arg: 'a.css' },
      { kind: 'tool_end', callId: 'c1', ok: true },
      { kind: 'text', text: said },
    ];
    const done = projectWorkerStream(chunks, { threadId: 'T-1', sessionId: 'S-1' });
    expect(JSON.stringify(done)).not.toContain('task_result');
    expect(done.chatMessages[0]).toMatchObject({
      text: 'T-1：原因是样式冲突，已经改好。（共改动 1 个文件）',
    });
    const failed = projectWorkerStream(chunks, {
      threadId: 'T-1',
      sessionId: 'S-1',
      outcome: { ok: false, summary: '没有改动任何代码' },
    });
    expect(failed.chatMessages[0]).toMatchObject({ text: 'T-1 没做完：没有改动任何代码' });
    expect(failed.timelineItems.some((t) => t.bad)).toBe(true);
  });

  it('emits ZERO canned replies and ZERO bogus threads on raw chat.message.created ("你好", "这么快？")', async () => {
    const engine = createRouterBotV1Engine();
    expect(engine.id).toBe('router-bot-v1');
    expect(engine.version).toBe('1.0.0');

    const mock = createMockKernelContext(createRealWorkspaceFixture());
    for (const [idx, text] of ['你好', '这么快？', '今天天气怎么样？', '帮我写个接口'].entries()) {
      await engine.onEvent(
        {
          id: `evt-raw-${idx}`,
          seq: idx + 1,
          ts: '2026-12-21T19:30:00.000Z',
          type: 'chat.message.created',
          actor: { kind: 'user', id: 'u1', name: '你' },
          entityType: 'chat',
          entityId: 'main',
          payload: { channelId: 'main', k: 'user', text },
        },
        mock.ctx,
      );
    }

    expect(mock.emittedEvents.length).toBe(0);
    expect(mock.dispatchedJobs.length).toBe(0);
  });

  it('dispatches structured threads from model directives with Thread + Issue + Session + Handoff + Dispatch Card and noise-free chat', async () => {
    const engine = createRouterBotV1Engine();

    // A) Model-driven dispatchStructuredThread
    const mock = createMockKernelContext(createRealWorkspaceFixture());
    const parsed = parseMainBotReply(
      '好的，已为你安排后台线程。\n<dispatch_thread>{"title":"新增优惠券核销接口","category":"backend","prompt":"给移动商城加一个优惠券核销接口并补充测试","summary":["实现核销逻辑","补全 12 项单测"]}</dispatch_thread>',
    );
    const action = parsed.actions[0];
    if (action?.kind !== 'dispatch') throw new Error('no dispatch');

    const dispatched = await engine.dispatchStructuredThread(mock.ctx, {
      channelId: 'main',
      userText: '给移动商城加一个优惠券核销接口',
      directive: action.directive,
      nowTime: '19:35',
      actor: { kind: 'user', id: 'u1', name: '你' },
    });

    expect(dispatched.threadId).toBe('T-143');
    expect(dispatched.sessionId).toBe('S-205');
    expect(dispatched.issueId).toBe('DYN-19');
    expect(dispatched.model).toBe('anthropic/claude-opus-4.6');
    expect(dispatched.effort).toBe('medium');
    expect(dispatched.device).toBe('win-desk');

    const threadEvt = mock.emittedEvents.find((e) => e.type === 'thread.created');
    expect(threadEvt).toBeDefined();
    expect((threadEvt?.payload.thread as { title?: string }).title).toBe('新增优惠券核销接口');
    expect(mock.emittedEvents.some((e) => e.type === 'issue.created')).toBe(true);
    expect(mock.emittedEvents.some((e) => e.type === 'session.created')).toBe(true);
    expect(mock.emittedEvents.some((e) => e.type === 'handoff.created')).toBe(true);
    expect(mock.savedHandoffs.length).toBe(1);
    expect(
      mock.emittedEvents.some(
        (e) => e.type === 'chat.message.created' && e.payload.k === 'dispatch',
      ),
    ).toBe(true);
    expect(mock.dispatchedJobs.length).toBe(1);

    const transcriptEvents = mock.emittedEvents.filter(
      (e) => e.type === 'transcript.entry.appended',
    );
    expect(transcriptEvents.length).toBeGreaterThan(0);

    const chatTexts = mock.emittedEvents
      .filter((e) => e.type === 'chat.message.created')
      .map((e) => JSON.stringify(e.payload))
      .join('\n');
    expect(chatTexts).not.toContain('Inspecting repository structure');
    expect(chatTexts).not.toContain('orderService apps/');
    expect(chatTexts).toContain('已完成接口改造并通过 12 项测试');

    // B) Schedule tick opens thread and disables achieved goal schedule
    const mock3 = createMockKernelContext(createRealWorkspaceFixture());
    const snap3 = mock3.ctx.contextStore.getSnapshot();
    snap3.schedules = [
      {
        id: 'sch-goal',
        name: '盯提审',
        prompt: '查审核状态',
        freq: 'every',
        every: '15m',
        time: '15m',
        channel: 'main',
        model: 'anthropic/claude-opus-4.6',
        device: 'mac-mini',
        notify: 'found',
        until: 'goal',
        on: true,
        runs: [],
      },
    ];

    const execSpy = vi.fn(() => ({
      status: 'ok' as const,
      summary: '已过审，需发布',
      hasFinding: true,
      goalAchieved: true,
      requiresAction: true,
    }));

    const tickRes = await engine.runScheduleTick(
      mock3.ctx,
      new Date('2026-12-21T10:45:00'),
      execSpy,
    );
    expect(tickRes.dueCount).toBe(1);
    expect(mock3.emittedEvents.some((e) => e.type === 'thread.created')).toBe(true);
    expect(mock3.emittedEvents.some((e) => e.type === 'schedule.run.recorded')).toBe(true);
    expect(
      mock3.emittedEvents.some(
        (e) => e.type === 'schedule.updated' && e.payload.on === false,
      ),
    ).toBe(true);
  });

  it('emits terminal session.updated, thread.updated, and usage.logged after dispatchStructuredThread (success & fail)', async () => {
    const engine = createRouterBotV1Engine();

    // 1) Success turn with usage payload
    const mockOk = createMockKernelContext(createRealWorkspaceFixture());
    mockOk.setJobResult({
      jobId: 'job-ok',
      deviceId: 'win-desk',
      ok: true,
      durationMs: 2450,
      data: {
        chunks: [
          { kind: 'tool_start', callId: 'c1', verb: 'Read', arg: 'src/order.ts' },
          { kind: 'tool_end', callId: 'c1', ok: true },
          { kind: 'text', text: '接口已实现并验证通过。' },
          { kind: 'usage', input: 12000, cache: 9000, output: 800, ttft: 0.7, tps: 65 },
        ],
        text: '接口已实现并验证通过。',
        usage: {
          input: 12000,
          cache: 9000,
          output: 800,
          ttft: 0.7,
          tps: 65,
          dur: 2.45,
        },
      },
    });

    await engine.dispatchStructuredThread(mockOk.ctx, {
      channelId: 'main',
      userText: '给移动商城加一个发票下载接口',
      directive: {
        title: '新增发票下载接口',
        category: 'backend',
        ruleId: 'backend',
        prompt: '实现发票 PDF 下载接口并验证权限',
        summary: ['实现接口', '权限校验'],
      },
      nowTime: '15:35',
    });

    const sessionDone = mockOk.emittedEvents.find((e) => e.type === 'session.updated');
    expect(sessionDone).toBeDefined();
    expect(sessionDone?.payload.status).toBe('done');
    expect(sessionDone?.payload.state).toBe('已完成');
    expect(sessionDone?.payload.tokens).toBe('12.8K');

    const threadDone = mockOk.emittedEvents.find((e) => e.type === 'thread.updated');
    expect(threadDone).toBeDefined();
    expect(threadDone?.payload.status).toBe('done');
    expect(threadDone?.payload.progress).toBe(1);
    expect(threadDone?.payload.tokens).toBe('12.8K');
    expect(threadDone?.payload.cache).toBe('75%');

    const usageEvt = mockOk.emittedEvents.find((e) => e.type === 'usage.logged');
    expect(usageEvt).toBeDefined();
    expect(usageEvt?.payload.input).toBe(12000);
    expect(usageEvt?.payload.cache).toBe(9000);
    expect(usageEvt?.payload.output).toBe(800);
    expect(usageEvt?.payload.ok).toBe(true);
    expect(typeof usageEvt?.payload.cost).toBe('number');
    expect(usageEvt?.payload.cost as number).toBeGreaterThan(0);

    // 2) Failed turn must NOT leave session/thread stuck in `run`
    const mockFail = createMockKernelContext(createRealWorkspaceFixture());
    mockFail.setJobResult({
      jobId: 'job-fail',
      deviceId: 'win-desk',
      ok: false,
      error: 'CLI claude 执行超时',
      data: { chunks: [] },
    });

    await engine.dispatchStructuredThread(mockFail.ctx, {
      channelId: 'main',
      userText: '给移动商城加一个积分兑换接口',
      directive: {
        title: '新增积分兑换接口',
        category: 'backend',
        ruleId: 'backend',
        prompt: '实现积分兑换接口',
        summary: ['实现兑换逻辑'],
      },
      nowTime: '15:36',
    });

    const sessionFail = mockFail.emittedEvents.find((e) => e.type === 'session.updated');
    expect(sessionFail).toBeDefined();
    expect(sessionFail?.payload.status).toBe('fail');
    expect(sessionFail?.payload.state).toBe('执行失败');

    const threadFail = mockFail.emittedEvents.find((e) => e.type === 'thread.updated');
    expect(threadFail).toBeDefined();
    expect(threadFail?.payload.status).toBe('fail');
  });

  it('forwards resolved & clamped reasoning effort onto session.created and dispatched cli.turn jobs', async () => {
    const engine = createRouterBotV1Engine();
    const snap = createRealWorkspaceFixture();
    snap.settings.mainEffort = 'medium';
    snap.routingRules.backend.effort = 'xhigh'; // opus supports ['low','medium','high','max'] -> clamps to 'high'

    const mock = createMockKernelContext(snap);
    const res = await engine.dispatchStructuredThread(mock.ctx, {
      channelId: 'main',
      userText: '给移动商城新增一个退款回调接口',
      directive: {
        title: '新增退款回调接口',
        category: 'backend',
        ruleId: 'backend',
        prompt: '实现支付渠道退款回调接口与验签',
        summary: ['实现回调验签', '更新订单状态'],
      },
      nowTime: '17:40',
    });

    expect(res.effort).toBe('high');
    expect(mock.dispatchedJobs.length).toBe(1);
    expect(mock.dispatchedJobs[0].job.payload.effort).toBe('high');
    // GitHub owner/repo slug must NOT be passed as repoPath
    expect(mock.dispatchedJobs[0].job.repoPath).toBeUndefined();

    const sessCreated = mock.emittedEvents.find((e) => e.type === 'session.created');
    const sessObj = sessCreated?.payload.session as { effort?: string; cwd?: string } | undefined;
    expect(sessObj?.effort).toBe('high');
    expect(sessObj?.cwd).toBeUndefined();

    // When project.localPath is bound, session.cwd and job.repoPath receive it cleanly
    const boundSnap = createRealWorkspaceFixture();
    boundSnap.projects.find((p) => p.id === 'shop')!.localPath = 'D:\\Work\\shop-app';
    const boundMock = createMockKernelContext(boundSnap);
    await engine.dispatchStructuredThread(boundMock.ctx, {
      channelId: 'backend',
      userText: '检查订单接口',
      directive: {
        title: '检查订单接口',
        category: 'backend',
        ruleId: 'backend',
        prompt: '检查订单接口性能',
        summary: ['性能分析'],
      },
      nowTime: '17:45',
    });
    expect(boundMock.dispatchedJobs[0].job.repoPath).toBe('D:\\Work\\shop-app');
    const boundSess = boundMock.emittedEvents.find((e) => e.type === 'session.created')
      ?.payload.session as { cwd?: string } | undefined;
    expect(boundSess?.cwd).toBe('D:\\Work\\shop-app');
  });
});
