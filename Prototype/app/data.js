// Sample data for the Dynamic ADE prototype. Everything is local and resets on reload.

const MODELS = [
  { id: 'opus', name: 'Claude Opus', note: '复杂任务、主 Bot 默认' },
  { id: 'sonnet', name: 'Claude Sonnet', note: '日常编码' },
  { id: 'codex', name: 'GPT-5 Codex', note: '排查与重构' },
  { id: 'gemini', name: 'Gemini Pro', note: '前端与长上下文' },
];
const modelName = (id) => (MODELS.find((m) => m.id === id) || {}).name || id;

const DEVICES = [
  { id: 'mac-mini', name: 'mac-mini', role: 'Hub', icon: 'server', os: 'macOS 15.2', status: 'online', ip: '100.64.0.12', latency: '2 ms', cpu: 32, mem: [11.2, 16], disk: [212, 512],
    caps: ['Xcode 16', 'iOS 模拟器', 'Docker', 'Node 22', 'Claude Code', 'Codex CLI'], uptime: '18 天' },
  { id: 'win-desk', name: 'win-desk', role: 'Worker', icon: 'monitor', os: 'Windows 11', status: 'online', ip: '100.64.0.21', latency: '8 ms', cpu: 57, mem: [21.4, 32], disk: [604, 1024],
    caps: ['Android Studio', 'adb', 'Docker', 'Node 22', 'Gemini CLI', 'Codex CLI', 'Playwright'], uptime: '3 天' },
  { id: 'win-book', name: 'win-book', role: 'Worker', icon: 'laptop', os: 'Windows 11', status: 'sleep', ip: '100.64.0.27', latency: '—', cpu: 0, mem: [0, 16], disk: [188, 512],
    caps: ['Node 22', 'Claude Code', 'Git Bash'], uptime: '休眠 2 小时' },
  { id: 'linux-server', name: 'linux-server', role: 'Worker', icon: 'server', os: 'Ubuntu 24.04', status: 'offline', ip: '100.64.0.40', latency: '—', cpu: 0, mem: [0, 64], disk: [0, 2048],
    caps: ['Docker', 'GPU · RTX 4090', 'Ollama'], uptime: '未接入' },
];

// 线程 = what the main Bot opened for one request of yours. It is what every user follows.
// 会话 = a coding-agent CLI run on some machine (dev-level). A thread holds zero or more sessions.
const TASKS = [
  { id: 'T-139', title: '重构登录页', channel: 'mobile', status: 'wait', model: 'opus', device: 'mac-mini', progress: 0.9, tokens: '18.4K', cache: '91%', started: '10:02', branch: 'agent/t-139-login', pr: 128, sessions: ['S-201'] },
  { id: 'T-140', title: '订单接口分页', channel: 'backend', status: 'run', model: 'gemini', device: 'win-desk', progress: 0.62, tokens: '41.0K', cache: '72%', started: '09:31', branch: 'agent/t-140-paging', sessions: ['S-196', 'S-198'] },
  { id: 'T-142', title: '修复 Android 推送', channel: 'mobile', status: 'run', model: 'codex', device: 'win-desk', progress: 0.18, tokens: '9.7K', cache: '64%', started: '10:21', branch: 'agent/t-142-push', sessions: ['S-204'] },
  { id: 'T-141', title: '盯 App Store 审核', channel: 'mobile', status: 'run', model: 'opus', device: 'mac-mini', progress: 0.5, tokens: '1.1K', cache: '96%', started: '09:10', sessions: [], direct: '主 Bot 用 App Store Connect 直接查，不需要开会话' },
  { id: 'T-137', title: '首页骨架屏', channel: 'mobile', status: 'done', model: 'sonnet', device: 'mac-mini', progress: 1, tokens: '22.1K', cache: '57%', started: '昨天', branch: 'agent/t-137-skeleton', pr: 125, sessions: ['S-190'] },
  { id: 'T-136', title: 'CI 缓存清理脚本', channel: 'ops', status: 'done', model: 'sonnet', device: 'linux-server', progress: 1, tokens: '6.3K', cache: '80%', started: '周一', branch: 'agent/t-136-ci', sessions: ['S-188'] },
  { id: 'T-131', title: '升级 React Native 0.76', channel: 'mobile', status: 'done', model: 'opus', device: 'mac-mini', progress: 1, tokens: '31.2K', cache: '62%', started: '12/10', branch: 'agent/t-131-rn', pr: 119, sessions: ['S-170'], archived: true },
  { id: 'T-128', title: '埋点 SDK 替换', channel: 'mobile', status: 'done', model: 'codex', device: 'win-desk', progress: 1, tokens: '12.8K', cache: '70%', started: '12/08', branch: 'agent/t-128-track', pr: 114, sessions: ['S-165'], archived: true },
];

// 对话 = the main Bot plus channels. A channel belongs to a project (or none, for cross-project chores) and has its own Bot.
const CHANNELS = [
  { id: 'main', name: '主 Bot', kind: 'bot', time: '10:21', preview: '需要你确认合并 PR #128', unread: 1 },
  { id: 'mobile', name: '移动应用', kind: 'ch', project: 'shop', time: '10:21', preview: 'T-139 已通过测试，等你批准', unread: 0 },
  { id: 'backend', name: '后端服务', kind: 'ch', project: 'shop', time: '09:31', preview: '订单分页进行到 3 / 5', unread: 2 },
  { id: 'admin', name: '运营后台', kind: 'ch', project: 'admin', time: '昨天', preview: '数据看板的原型等你看', unread: 0 },
  { id: 'ade', name: 'Dynamic ADE', kind: 'ch', project: 'ade', time: '昨天', preview: '设计规范更新到 v1.2', unread: 0 },
  { id: 'notes', name: '资料收集', kind: 'ch', project: 'research', time: '昨天', preview: '整理了 12 篇 Agent 记忆的论文', unread: 0 },
  { id: 'ops', name: '基础设施', kind: 'ch', project: 'infra', time: '周一', preview: 'CI 缓存已清理，节省 3.1 GB', unread: 0 },
];

// Each Bot can be shaped: what to call it, how it reports, the rules it always follows, what it remembers.
// Rules and the always-on part of memory go into every request, so they're kept short; the rest is fetched when relevant.
// Every Bot starts the same. Presets are optional add-ons: each brings a few rules, and a Bot can carry several.
const BOT_PRESETS = [
  ['dev', '写代码', ['改界面先出原型给我确认', '测试不过不提 PR']],
  ['design', '设计评审', ['只看界面和交互，不改代码', '对照项目的设计规范']],
  ['ops', '运维值守', ['只在出问题时打扰我', '能自动恢复的先恢复再告诉我', '删除数据前一定问我']],
  ['collect', '收集资料', ['每条结论都附来源链接', '原文存进项目资料库', '不加自己的观点']],
  ['science', '科研', ['先查文献再下结论', '实验记录写清楚参数和环境', '数据和图表可复现']],
  ['write', '写作', ['先给大纲再写正文', '用词简练，不堆形容词']],
];
const BOTS = {
  main: { name: '主 Bot', color: 'blue', tone: 'brief', report: 'key', model: 'opus',
    rules: ['只调度，不自己写代码', '无关的小问题直接回答', '新需求开新线程，原话照抄'],
    memory: [
      ['pref', '回复用中文，结论先说', '你 · 12/02'],
      ['pref', '界面不要滥用胶囊圆角，开关除外', '你 · 12/18'],
      ['pref', '改 UI 先出原型给你确认再写代码', '你 · 12/03'],
      ['proj', '移动商城 App 用「商城 App 规范 v1.2」', '自动记下 · 12/20'],
      ['proj', '运营后台的订单接口和 App 共用 services/order', '自动记下 · 12/19'],
      ['decide', '国内推送以后要接厂商通道', '你 · 今天'],
    ] },
  mobile: { name: '移动应用 Bot', color: 'green', tone: 'brief', report: 'key', model: 'auto', presets: ['dev'],
    rules: ['合并到 main 前等我批准', 'iOS 相关的活派给 mac-mini'],
    memory: [['proj', '登录态默认保持 30 天', '自动记下 · 今天'], ['proj', '第三方登录只放 Apple 和微信', '你 · 今天']] },
  backend: { name: '后端 Bot', color: 'purple', tone: 'brief', report: 'result', model: 'opus', presets: ['dev'],
    rules: ['接口改动先确认调用方', '分页一律用 cursor'], memory: [['proj', '订单列表每页最多 100 条', '你 · 今天']] },
  admin: { name: '后台 Bot', color: 'orange', tone: 'brief', report: 'key', model: 'auto', presets: ['dev', 'design'], rules: ['表格页先出原型'], memory: [] },
  ade: { name: 'ADE Bot', color: 'blue', tone: 'detail', report: 'key', model: 'opus', presets: ['dev'], rules: ['按 DESIGN-apple 规范'], memory: [['pref', '按钮圆角统一 8，开关除外', '你 · 昨天']] },
  notes: { name: '资料 Bot', color: 'pink', tone: 'detail', report: 'result', model: 'sonnet', presets: ['collect', 'science'], rules: ['优先 arXiv 和官方文档'], memory: [['proj', '报告存在 reports/ 下，一个主题一份', '你 · 12/20']] },
  ops: { name: '基础设施 Bot', color: 'gray', tone: 'brief', report: 'result', model: 'sonnet', presets: ['ops'], rules: [], memory: [] },
};


// Message kinds: user | bot | task | approval | fork | day
const THREADS = {
  main: [
    { k: 'day', text: '今天' },
    { k: 'bot', time: '08:30', text: '早上好。昨晚的 3 个线程里 2 个已完成，1 个在等你。今天的额度还剩 Claude 38%、ChatGPT 62%、Gemini 88%。' },
    { k: 'user', time: '09:10', text: '1.8.0 我刚提审了，过审了告诉我。' },
    { k: 'bot', time: '09:10', text: '好。这个只需要查状态，我开了线程 T-141 自己盯着，不开会话。' },
    { k: 'dispatch', task: 'T-141', quote: '1.8.0 我刚提审了，过审了告诉我。' },
    { k: 'user', time: '10:01', text: '把登录页改成新的设计规范，顺便把「记住我」开关去掉。' },
    { k: 'bot', time: '10:02', text: '这是移动商城 App 的需求。我开了新线程 T-139，交给 Claude Opus。原型会先给你确认，再写代码。' },
    { k: 'dispatch', task: 'T-139', quote: '把登录页改成新的设计规范，顺便把「记住我」开关去掉。' },
    { k: 'user', time: '10:20', text: '对了，Android 推送从昨天开始就收不到了，帮我查一下。' },
    { k: 'bot', time: '10:20', text: '这和登录页无关，我另开线程 T-142 查，不打断 T-139。' },
    { k: 'dispatch', task: 'T-142', quote: 'Android 推送从昨天开始就收不到了，帮我查一下。' },
    { k: 'bot', time: '10:21', text: 'T-139 的 38 项测试全部通过，PR #128 已经准备好。合并到 main 需要你确认。' },
    { k: 'approval', id: 'ap-128', task: 'T-139', title: '合并 PR #128 到 main？', body: '改动 14 个文件，+412 −186，测试 38 / 38 通过。' },
    { k: 'user', time: '10:26', text: '今天天气怎么样？' },
    { k: 'bot', time: '10:26', text: '今天多云，12 到 18 度，傍晚有小雨的可能，出门带把伞。' },
  ],
  mobile: [
    { k: 'day', text: '昨天' },
    { k: 'bot', time: '17:40', text: '首页骨架屏已经合并（PR #125）。弱网下首屏白屏时间从 2.1 秒降到 0。' },
    { k: 'task', task: 'T-137', steps: [['加骨架屏组件', 'done'], ['接入首页', 'done'], ['合并到 main', 'done']] },
    { k: 'day', text: '今天' },
    { k: 'bot', time: '10:21', text: '登录页 T-139 改好了，原型和代码都在等你确认。' },
    { k: 'task', task: 'T-139', steps: [['读取设计规范与组件', 'done'], ['生成新的登录页原型', 'done'], ['写代码并跑测试', 'done'], ['合并到 main', 'wait']] },
    { k: 'approval', id: 'ap-128', task: 'T-139', title: '合并 PR #128 到 main？', body: '改动 14 个文件，+412 −186，测试 38 / 38 通过。' },
  ],
  backend: [
    { k: 'day', text: '今天' },
    { k: 'bot', time: '09:31', text: '订单分页由主 Bot 转来。我先读现有接口，再改查询。' },
    { k: 'task', task: 'T-140', steps: [['后端改成 cursor 分页', 'done'], ['补充接口测试', 'done'], ['前端列表接入分页', 'run'], ['端到端测试', 'todo']] },
    { k: 'bot', time: '10:05', text: '后端部分完成，接口测试 24 项通过。前端交接给 Gemini Pro，交接包 2.8K tokens。' },
  ],
  admin: [
    { k: 'day', text: '昨天' },
    { k: 'user', time: '16:40', text: '数据看板加一个按渠道看销售额的图。' },
    { k: 'bot', time: '17:05', text: '原型做好了，在「原型」里等你看。确认后再写代码。' },
  ],
  ade: [
    { k: 'day', text: '昨天' },
    { k: 'user', time: '21:10', text: '设计规范里的按钮圆角统一一下，别到处都是胶囊。' },
    { k: 'bot', time: '21:12', text: '已更新到 v1.2：普通按钮圆角 8，只有开关保留胶囊形。3 个页面有旧样式，已列在「规范漂移」里。' },
  ],
  notes: [
    { k: 'day', text: '昨天' },
    { k: 'user', time: '21:40', text: '帮我找一下 Agent 记忆和上下文管理最新的研究，arXiv 为主，不要带观点。' },
    { k: 'bot', time: '22:15', text: '整理了 12 篇论文和 5 个产品的做法，按「写入、检索、压缩、遗忘」四类归好，每条结论都附了原文链接。报告存在 reports/Agent 记忆与上下文管理.md。' },
    { k: 'bot', time: '22:16', text: '这个频道不写代码，所以没有仓库、CI 和审查。想追问哪篇，直接在这里说。' },
  ],
  ops: [
    { k: 'day', text: '周一' },
    { k: 'user', time: '18:02', text: 'CI 缓存太大了，清一下，保留最近 7 天。' },
    { k: 'task', task: 'T-136', steps: [['统计缓存占用', 'done'], ['写清理脚本', 'done'], ['在 linux-server 上执行', 'done']] },
    { k: 'bot', time: '18:20', text: '已清理，释放 3.1 GB。脚本加进了每周定时任务。' },
  ],
};

// Sessions. unread = has news you haven't opened; pinned / archived are user choices from the right-click menu.
const SESSIONS = [
  { id: 'S-201', thread: 'T-139', title: 'S-201 实现登录页 v4', model: 'opus', device: 'mac-mini', status: 'wait', time: '10:21', state: '等你批准合并', unread: true },
  { id: 'S-204', thread: 'T-142', title: 'S-204 排查 Android 推送', model: 'codex', device: 'win-desk', status: 'run', time: '10:22', state: '找到原因了', unread: true },
  { id: 'S-198', thread: 'T-140', title: 'S-198 订单列表前端', model: 'gemini', device: 'win-desk', status: 'run', time: '10:24', state: '改前端列表' },
  { id: 'main', title: '主 Bot', model: 'opus', device: 'mac-mini', status: 'run', time: '10:21', state: '调度中', pinned: true },
  { id: 'S-196', thread: 'T-140', title: 'S-196 订单分页后端', model: 'opus', device: 'win-desk', status: 'done', time: '10:05', state: '已交接给 S-198' },
  { id: 'S-190', thread: 'T-137', title: 'S-190 首页骨架屏', model: 'sonnet', device: 'mac-mini', status: 'done', time: '昨天', state: '已合并' },
  { id: 'S-188', thread: 'T-136', title: 'S-188 CI 缓存清理脚本', model: 'sonnet', device: 'linux-server', status: 'done', time: '周一', state: '已结束' },
  { id: 'S-170', thread: 'T-131', title: 'S-170 升级 React Native 0.76', model: 'opus', device: 'mac-mini', status: 'done', time: '12/12', state: '已合并', archived: true },
  { id: 'S-165', thread: 'T-128', title: 'S-165 埋点 SDK 替换', model: 'codex', device: 'win-desk', status: 'done', time: '12/09', state: '已合并', archived: true },
];

// Raw session transcripts (Codex style).
// kinds: user | think {secs, text} | text | plan {items:[[text, done|run|todo]]} | tool {verb, arg, meta, out, diff, running} | switch
// Things only you can do: approve, sign in, hand over a secret, make a call. Tasks wait on these.
const ASKS = [
  { id: 'ap-128', kind: 'approve', task: 'T-139', session: 'S-201', time: '10:21', title: '合并 PR #128 到 main',
    doing: 'CI 全过，审查说可以合并', why: '合并到 main 是 L2 操作', after: '合并后随下个版本上线', ci: 128, review: 128,
    detail: '登录页按新规范重做完了：去掉「记住我」，加了验证码登录和 Apple、微信登录。改动 14 个文件，+412 −186，测试 38 / 38 通过。合并到 main 属于 L2 操作，必须你点头。' },
  { id: 'ask-decide', kind: 'decide', task: 'T-142', session: 'S-204', time: '10:24', title: '推送要不要同时接厂商通道？',
    doing: '原因已找到，权限已补上', why: '厂商通道现在接还是以后接', after: '不选会一直停在这一步',
    detail: '这次收不到是 targetSdk 升到 34 后缺通知权限，补上就能恢复。但国内很多 Android 机型杀掉后台后收不到 FCM，迟早要接厂商通道（小米、华为、OPPO、vivo），所以问你现在做还是以后做。',
    options: [['fix', '只修这次的问题', '今天就能上线'], ['both', '先修好上线，厂商通道另开线程', '推荐 · 不耽误这次修复'], ['vendor', '这次一起接入厂商通道', '多 2–3 天']], rec: 'both' },
  { id: 'ask-login', kind: 'login', task: 'T-142', session: 'S-204', time: '10:23', title: '登录 Firebase 控制台', where: 'win-desk',
    doing: '权限已补，Token 刷新还失败', why: '要看推送密钥是否过期', after: '跳过就先只提交权限修复',
    detail: '日志里 Token 刷新失败，怀疑推送密钥过期，只有 Firebase 控制台能看到。登录在 win-desk 的浏览器里完成，账号密码不经过 AI。登录后它会检查密钥有效期，过期就提醒你换。' },
  { id: 'ask-key', kind: 'secret', task: 'T-140', session: 'S-198', time: '10:18', title: '缺少环境变量 REDIS_URL', key: 'REDIS_URL', project: 'shop',
    doing: '前后端改完，单测 9 项通过', why: '集成测试要连 Redis', after: '补跑集成测试，过了提 PR',
    next: [{ icon: 'terminal', title: '补跑集成测试，4 项通过', session: 'S-198' }, { icon: 'pr', title: '提交了 PR #130', session: 'S-198' }, { icon: 'ci', title: 'CI 运行中 · GitHub Actions', ci: [130, 1], running: true }, { icon: 'review', title: '审查中 · GPT-5 Codex 只看 diff', review: 130, running: true }], pr: 130,
    detail: '订单分页前后端都改完了，单元测试 9 项通过，集成测试 4 项因为缺 REDIS_URL 被跳过。本机和项目密钥库里都没有。值只存进密钥库，不会写进代码、日志或交接包。' },
];

// How the main Bot handed each thread over: why this model, and the brief it wrote for the worker (your words are copied in verbatim).
const DISPATCH = {
  'T-141': { quote: '1.8.0 我刚提审了，过审了告诉我。', reason: '只需要查状态，不用写代码', summary: ['目标：1.8.0 过审后告诉你', '方式：每 30 分钟查一次 App Store Connect', '被拒：把拒审原因整理好，开新线程修'] },
  'T-139': { reason: '改界面和原型', summary: ['目标：登录页按「商城 App 规范 v1.2」重做，去掉「记住我」', '项目：移动商城 App，代码在 apps/mobile/src/auth', '顺序：先出原型给你确认，确认后再写代码', '完成标准：测试全过；合并到 main 前要你批准'] },
  'T-140': { reason: '后端先做，前端再交给 Gemini Pro', summary: ['目标：订单列表接口分页，默认每页 20 条，前端列表同步改', '项目：移动商城 App，接口在 services/order', '注意：别改动订单详情接口，T-139 也在用', '完成标准：接口测试和端到端测试都通过'] },
  'T-142': { reason: '排查问题', summary: ['现象：Android 推送从昨天开始收不到', '线索：昨天合过升级 targetSdk 的 PR，先查最近两天 android/ 下的改动', '设备：用 win-desk 上连着的测试机看日志', '边界：和 T-139 登录页无关，不要动 auth 目录'] },
};

const TRANSCRIPTS = {
  'S-196': [
    { k: 'user', via: 1, text: '订单列表接口加分页，默认每页 20 条，前端列表也一起改。' },
    { k: 'brief', task: 'T-140' },
    { k: 'think', secs: 6, text: '现在 findAll() 一次把用户的订单全查出来。订单多的用户会很慢。分页用 cursor 比 offset 稳：深翻页不会越来越慢，新订单插入也不会让列表错位。先确认接口有没有别人在用，再动查询。' },
    { k: 'plan', items: [['后端改成 cursor 分页', 'run'], ['补接口测试', 'todo'], ['前端列表接入分页', 'todo'], ['端到端测试', 'todo']] },
    { k: 'tool', verb: 'Grep', arg: '"findAll(" apps/', meta: '3 处引用', out: 'apps/api/src/order/order.service.ts:41\napps/api/src/order/order.controller.ts:18\napps/admin/src/api/orders.ts:9' },
    { k: 'tool', verb: 'Read', arg: 'apps/api/src/order/order.service.ts', out: '182 行 · findAll() 一次性返回全部订单' },
    { k: 'tool', verb: 'Edit', arg: 'apps/api/src/order/order.service.ts', meta: '+38 −6', diff: [['del', 41, 'return this.repo.find({ where: { userId } })'], ['add', 41, 'const take = Math.min(limit ?? 20, 100)'], ['add', 42, 'return this.repo.find({ where: { userId, id: LessThan(cursor) }, take })']] },
    { k: 'tool', verb: 'Run', arg: 'pnpm test order', meta: '24 passed', out: 'PASS  order.service.spec.ts (24)\nTests: 24 passed, 24 total\nTime:  6.12 s' },
    { k: 'text', text: '后端已改成 cursor 分页，24 项测试通过。运营后台也调用了这个接口，我保留了不传 cursor 时的旧行为。' },
    { k: 'user', text: 'limit 上限设成 100 就行，别让前端传太大。' },
    { k: 'think', secs: 2, text: '上限已经是 100，补一条测试确认超过 100 会被截断。' },
    { k: 'tool', verb: 'Edit', arg: 'apps/api/src/order/order.service.spec.ts', meta: '+9', diff: [['add', 88, "it('caps limit at 100', async () => {"], ['add', 89, '  expect((await svc.list({ limit: 500 })).length).toBe(100)'], ['add', 90, '})']] },
    { k: 'text', text: '已加测试：传 500 也只返回 100 条。' },
  ],
  'S-198': [
    { k: 'switch', text: '从 S-196（Claude Opus）接手 · 交接包 2.8K tokens' },
    { k: 'think', secs: 4, text: '交接包说后端已完成、上限 100、用 cursor。前端 OrderList 用的是 useOrders，改成无限加载：滚到底取下一页。' },
    { k: 'plan', items: [['后端改成 cursor 分页', 'done'], ['补接口测试', 'done'], ['前端列表接入分页', 'run'], ['端到端测试', 'todo']] },
    { k: 'tool', verb: 'Edit', arg: 'apps/mobile/src/order/OrderList.tsx', meta: '+52 −18', diff: [['del', 12, 'const { data } = useOrders()'], ['add', 12, 'const { data, fetchNextPage } = useOrders({ limit: 20 })'], ['add', 13, '<List data={data} onEndReached={fetchNextPage} />']] },
    { k: 'user', text: '滚到底的时候加个加载中，别让用户以为没了。' },
    { k: 'think', secs: 3, text: '在列表底部加 ListFooter：有下一页时显示加载中，没有了显示“没有更多了”。' },
    { k: 'tool', verb: 'Edit', arg: 'apps/mobile/src/order/OrderList.tsx', meta: '+11', diff: [['add', 14, 'ListFooterComponent={hasNextPage ? <Loading /> : <EndOfList />}']] },
    { k: 'tool', verb: 'Run', arg: 'pnpm test order-list', meta: '单元测试 9 passed · 集成测试跳过', out: '✓ 9 passed\n⚠ integration: REDIS_URL is not set, skipped 4 tests' },
    { k: 'text', text: '单元测试都过了。集成测试需要 REDIS_URL，本机和项目密钥库里都没有，等你提供。' },
    { k: 'ask', id: 'ask-key' },
  ],
  'S-201': [
    { k: 'user', via: 1, text: '把登录页改成新的设计规范，顺便把「记住我」开关去掉。' },
    { k: 'brief', task: 'T-139' },
    { k: 'think', secs: 5, text: '先读设计规范 v1.2 和现有登录页。「记住我」去掉后，登录态默认保持 30 天，需要在设置里给退出登录。先出原型让用户确认，再写代码。' },
    { k: 'plan', items: [['读设计规范与组件', 'done'], ['生成登录页原型', 'done'], ['写代码并跑测试', 'done'], ['等你批准合并', 'run']] },
    { k: 'tool', verb: 'Read', arg: 'design/tokens.json', out: '38 个 token · 来自设计规范 v1.2' },
    { k: 'tool', verb: 'Read', arg: 'apps/mobile/src/auth/LoginScreen.tsx', out: '214 行' },
    { k: 'tool', verb: 'Write', arg: 'prototype/login.v4.spec.json', meta: '新增 3 个组件 · 删除 1 个' },
    { k: 'user', text: '验证码登录要有，Apple 和微信登录也加上。' },
    { k: 'think', secs: 3, text: '验证码替代密码，第三方只放 Apple 和微信两个，避免一排图标。' },
    { k: 'tool', verb: 'Edit', arg: 'apps/mobile/src/auth/LoginScreen.tsx', meta: '+412 −186', diff: [['del', 58, '<Checkbox label="记住我" value={remember} />'], ['add', 58, '<CodeField onSend={sendCode} />'], ['add', 59, '<SocialLogin providers={["apple", "wechat"]} />']] },
    { k: 'tool', verb: 'Run', arg: 'pnpm test app-login', meta: '38 passed', out: '✓ LoginScreen renders with tokens\n✓ removes RememberMe toggle\n✓ social login row a11y labels\nTests: 38 passed, 38 total' },
    { k: 'tool', verb: 'Run', arg: 'gh pr create --draft', meta: 'PR #128', out: 'https://github.com/you/app/pull/128' },
    { k: 'text', text: 'PR #128 已创建。合并到 main 属于 L2 操作，需要你批准。' },
    { k: 'ask', id: 'ap-128' },
  ],
  'S-204': [
    { k: 'user', via: 1, text: 'Android 推送从昨天开始就收不到了，帮我查一下。' },
    { k: 'brief', task: 'T-142' },
    { k: 'think', secs: 7, text: '“从昨天开始”说明是最近的改动或证书问题。先看设备日志里 FirebaseMessaging 的报错，再看两天内 android/ 目录的提交。' },
    { k: 'tool', verb: 'Run', arg: 'adb logcat -s FirebaseMessaging', meta: '412 行', out: 'W FirebaseMessaging: Token refresh failed: SERVICE_NOT_AVAILABLE\nW FirebaseMessaging: Missing default notification channel' },
    { k: 'text', text: '两个问题：Token 刷新失败，以及 Android 13 以上没有创建默认通知渠道。先看渠道。' },
    { k: 'tool', verb: 'Read', arg: 'android/app/src/main/AndroidManifest.xml', out: '缺少 default_notification_channel_id' },
    { k: 'user', text: '昨天合过一个升级 targetSdk 的 PR，会不会有关？' },
    { k: 'think', secs: 4, text: 'targetSdk 升到 34 后，没有声明 POST_NOTIFICATIONS 权限的应用默认收不到通知。这和“从昨天开始”吻合。' },
    { k: 'tool', verb: 'Run', arg: 'git log --since=2.days -- android/', meta: '2 个提交', out: 'f3e91a2 chore: bump targetSdk to 34\n0c7d5b1 ci: cache gradle' },
    { k: 'text', text: '找到原因了：targetSdk 升到 34 后缺少 POST_NOTIFICATIONS 运行时权限。我来补权限申请和默认渠道。' },
    { k: 'tool', verb: 'Edit', arg: 'android/app/src/main/AndroidManifest.xml', meta: '+6' },
    { k: 'text', text: '权限已补上。Token 刷新失败还要查推送密钥，需要你登录 Firebase 控制台；另外有个方案要你定。' },
    { k: 'ask', id: 'ask-login' },
    { k: 'ask', id: 'ask-decide' },
  ],
  main: [
    { k: 'user', text: '订单列表接口加分页，默认每页 20 条，前端列表也一起改。' },
    { k: 'think', secs: 2, text: '后端加前端的改动，交给 win-desk。主 Bot 只调度，不自己写代码。' },
    { k: 'tool', verb: 'Dispatch', arg: '新线程 T-140 · 会话 S-196 → win-desk · Claude Opus', meta: '交接包 1.9K' },
    { k: 'user', text: '对了，Android 推送从昨天开始就收不到了，帮我查一下。' },
    { k: 'think', secs: 1, text: '和登录页无关，开新线程，不打断 T-139。' },
    { k: 'tool', verb: 'Dispatch', arg: '新线程 T-142 · 会话 S-204 → win-desk · GPT-5 Codex', meta: '交接包 1.2K' },
    { k: 'tool', verb: 'Watch', arg: 'T-141 App Store Connect · 每 30 分钟', meta: '不开会话' },
  ],
  'S-190': [
    { k: 'user', text: '首页加骨架屏，网络慢的时候别白屏。' },
    { k: 'think', secs: 3, text: '用和真实布局一致的骨架块，避免加载完成时跳动。' },
    { k: 'tool', verb: 'Edit', arg: 'apps/mobile/src/home/HomeScreen.tsx', meta: '+64 −3' },
    { k: 'tool', verb: 'Run', arg: 'pnpm test home', meta: '12 passed' },
    { k: 'text', text: '已合并到 main（PR #125）。' },
  ],
  'S-188': [
    { k: 'user', text: 'CI 缓存太大了，清一下，保留最近 7 天。' },
    { k: 'tool', verb: 'Run', arg: 'du -sh /var/cache/ci/*', meta: '8.4 GB' },
    { k: 'tool', verb: 'Write', arg: 'scripts/ci-cache-prune.sh', meta: '+28' },
    { k: 'tool', verb: 'Run', arg: 'bash scripts/ci-cache-prune.sh --keep 7d', meta: '释放 3.1 GB' },
  ],
  'S-170': [
    { k: 'user', text: 'React Native 升到 0.76。' },
    { k: 'tool', verb: 'Run', arg: 'npx react-native upgrade 0.76.5', meta: '完成' },
    { k: 'text', text: '已合并（PR #119）。' },
  ],
  'S-165': [
    { k: 'user', text: '埋点 SDK 换成自研的。' },
    { k: 'text', text: '已合并（PR #114）。' },
  ],
};

// Thread timelines: what happened, in plain words. `session` tags let devs drop into the raw run.
const TIMELINE = {
  'T-139': [
    { time: '10:02', icon: 'fork', title: '开了会话 S-201，交给 mac-mini 上的 Claude Opus', session: 'S-201' },
    { time: '10:03', icon: 'layers', title: '读了设计规范和现有组件', tools: 23, session: 'S-201' },
    { time: '10:06', icon: 'component', title: '出了登录页 v4 原型：新增 3 个组件，删除 1 个', link: ['在原型工作台查看', '#/proto/p/login'], session: 'S-201' },
    { time: '10:08', icon: 'user', title: '你确认了原型，并要求加验证码、Apple 和微信登录' },
    { time: '10:11', icon: 'terminal', title: '代码写完，测试 38 / 38 通过', code: '$ pnpm test --filter app-login\n<ok>✓</ok> LoginScreen renders with tokens\n<ok>✓</ok> removes RememberMe toggle\n<ok>✓</ok> social login row a11y labels', session: 'S-201' },
    { time: '10:12', icon: 'pr', title: '提交了 PR #128', session: 'S-201' },
    { time: '10:13', icon: 'xCircle', title: 'CI 第 1 次没过：Lint 报 2 处未使用的 import', ci: [128, 1], bad: true },
    { time: '10:14', icon: 'edit', title: '自动修好，推了新提交，CI 重新跑', session: 'S-201' },
    { time: '10:16', icon: 'review', title: '审查：低风险，可以合并，有 2 条可选建议', review: 128 },
    { time: '10:21', icon: 'okCircle', title: 'CI 第 2 次：6 项检查全部通过', ci: [128, 2] },
    { time: '10:21', ask: 'ap-128' },
  ],
  'T-140': [
    { time: '09:31', icon: 'fork', title: '开了会话 S-196，交给 win-desk 上的 Claude Opus 做后端', session: 'S-196' },
    { time: '09:48', icon: 'terminal', title: '订单接口改成分页，接口测试 24 项通过', session: 'S-196' },
    { time: '09:52', icon: 'user', title: '你补充：每页最多 100 条' },
    { time: '09:58', icon: 'pr', title: '后端提交了 PR #129', session: 'S-196' },
    { time: '10:01', icon: 'review', title: '审查不建议合并：游标没校验就拼进查询', review: 129, bad: true },
    { time: '10:05', icon: 'fork', title: '后端完成，前端交给 Gemini Pro（会话 S-198）', session: 'S-198' },
    { time: '10:14', icon: 'edit', title: '订单列表改成滚动加载，底部加了「加载中」', session: 'S-198' },
    { time: '10:18', ask: 'ask-key' },
  ],
  'T-142': [
    { time: '10:21', icon: 'fork', title: '开了会话 S-204，交给 win-desk 上的 GPT-5 Codex', session: 'S-204' },
    { time: '10:22', icon: 'search', title: '看了测试机日志：Token 刷新失败，缺通知渠道', session: 'S-204' },
    { time: '10:22', icon: 'target', title: '找到原因：targetSdk 升到 34 后缺通知权限', session: 'S-204' },
    { time: '10:23', icon: 'edit', title: '补上了通知权限和默认渠道', session: 'S-204' },
    { time: '10:23', ask: 'ask-login' },
    { time: '10:24', ask: 'ask-decide' },
  ],
  'T-141': [
    { time: '09:10', icon: 'bot', title: '主 Bot 直接处理：用 App Store Connect 查状态，不需要开会话' },
    { time: '09:12', icon: 'check', title: '1.8.0 已提交审核' },
    { time: '10:10', icon: 'clock', title: '等苹果审核，每 30 分钟查一次', running: true },
  ],
};
const TOOL_CALLS = ['Read design/tokens.json', 'Read design/components/Button.json', 'Read design/components/Field.json', 'Read apps/mobile/src/auth/LoginScreen.tsx', 'Grep "RememberMe" apps/', 'Read apps/mobile/src/auth/useLogin.ts', 'Read apps/mobile/src/theme/index.ts', 'Glob apps/mobile/src/components/**', 'Read apps/mobile/src/components/Button.tsx', 'Read apps/mobile/src/components/TextField.tsx'];

const INTEGRATIONS = [
  { id: 'claude-code', cat: 'cli', name: 'Claude Code', icon: 'terminal', where: ['mac-mini', 'win-desk'], on: true },
  { id: 'codex', cat: 'cli', name: 'Codex CLI', icon: 'terminal', where: ['mac-mini', 'win-desk'], on: true },
  { id: 'gemini', cat: 'cli', name: 'Gemini CLI', icon: 'terminal', where: ['win-desk'], on: true },
  { id: 'gh', cat: 'cli', name: 'GitHub CLI', icon: 'merge', where: ['mac-mini', 'win-desk', 'win-book'], on: true },
  { id: 'adb', cat: 'cli', name: 'adb', icon: 'phone', where: ['win-desk'], on: true },
  { id: 'github-mcp', cat: 'mcp', name: 'GitHub', icon: 'merge', where: ['Issue', 'PR', 'CI'], on: true },
  { id: 'sentry', cat: 'mcp', name: 'Sentry', icon: 'alert', where: ['报错'], on: false },
  { id: 'postgres', cat: 'mcp', name: 'Postgres', icon: 'package', where: ['只读'], on: true },
  { id: 'vercel', cat: 'hook', name: 'Vercel', icon: 'zap', where: ['部署回调'], on: true },
  { id: 'gh-hook', cat: 'hook', name: 'GitHub Webhook', icon: 'link', where: ['CI 结果'], on: true },
  { id: 'gh-actions', cat: 'ci', name: 'GitHub Actions', icon: 'ci', where: ['you/shop-app', 'you/shop-admin', 'you/dynamic'], on: true },
  { id: 'buildkite', cat: 'ci', name: 'Buildkite', icon: 'ci', where: ['自建 Runner'], on: false },
];
const INT_CATS = [
  { id: 'all', name: '全部', icon: 'blocks' },
  { id: 'cli', name: '本地 CLI', icon: 'terminal' },
  { id: 'mcp', name: 'MCP', icon: 'component' },
  { id: 'hook', name: 'Webhook', icon: 'link' },
  { id: 'ci', name: 'CI', icon: 'ci' },
];
const LEVELS = [
  { l: 'L0', name: '自动执行', text: '只读查询、隔离 worktree 里的本地提交' },
  { l: 'L1', name: '做完告诉我', text: '推送 agent/* 分支、创建 Draft PR' },
  { l: 'L2', name: '先问我', text: '合并到 main、强推、删除分支、对外发布' },
];

const QUOTAS = [
  { id: 'claude', name: 'Claude Max', used: 0.62, reset: '14:00 重置', week: 0.41, fee: 200 },
  { id: 'chatgpt', name: 'ChatGPT Pro', used: 0.38, reset: '16:30 重置', week: 0.22, fee: 200 },
  { id: 'gemini', name: 'Gemini', used: 0.12, reset: '明天 08:00 重置', week: 0.09, fee: 20 },
];
const HOURLY = [3.1, 2.2, 0.8, 0.4, 0.2, 0.1, 0.3, 1.8, 6.4, 18.2, 31.6, 24.0, 12.1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

// Request log (deterministic pseudo-random)
// Per-million-token prices used to convert tokens to dollars (input, cache read, output). Sample values;
// the real app reads each provider's price list. Subscriptions aren't billed per token — this is "what it would have cost".
const PRICES = { opus: [5, 0.5, 25], sonnet: [3, 0.3, 15], codex: [1.25, 0.125, 10], gemini: [1.25, 0.31, 10] };
const reqCost = (x) => { const p = PRICES[x.model] || [0, 0, 0]; return ((x.input - x.cache) * p[0] + x.cache * p[1] + x.output * p[2]) / 1e6; };
// How each model tends to behave, so the sample log has realistic spreads: first-token latency (s), output speed (tok/s), cache share
const MODEL_PERF = { opus: [1.2, 1.4, 45, 25, 0.75, 0.2], sonnet: [0.6, 0.8, 70, 40, 0.6, 0.3], codex: [1.5, 2.5, 60, 35, 0.5, 0.3], gemini: [0.5, 0.7, 120, 70, 0.35, 0.35] };
const REQUESTS = (() => {
  const sess = [['S-198', 'gemini'], ['S-196', 'opus'], ['main', 'opus'], ['S-204', 'codex'], ['S-201', 'opus'], ['S-190', 'sonnet'], ['S-198', 'gemini'], ['main', 'sonnet']];
  let seed = 7;
  const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  const out = [];
  let t = 10 * 3600 + 24 * 60 + 31;
  for (let i = 0; i < 48; i++) {
    const [s, m] = sess[Math.floor(rnd() * sess.length)];
    const [t0, tr, v0, vr, c0, cr] = MODEL_PERF[m];
    const input = Math.round(4000 + rnd() * 28000);
    const cache = Math.round(input * (c0 + rnd() * cr));
    const output = Math.round(150 + rnd() * 4200);
    const fail = i === 5 || i === 31;
    const ttft = t0 + rnd() * tr; const tps = v0 + rnd() * vr;
    const hh = String(Math.floor(t / 3600)).padStart(2, '0');
    const mm = String(Math.floor((t % 3600) / 60)).padStart(2, '0');
    const ss = String(t % 60).padStart(2, '0');
    const x = { id: 'req_' + (9000 - i), time: `${hh}:${mm}:${ss}`, session: s, model: m, input: fail ? 0 : input, cache: fail ? 0 : cache, output: fail ? 0 : output, ok: !fail, err: fail ? '429 额度窗口已满，已自动重试' : '',
      ttft: fail ? 0 : ttft, tps: fail ? 0 : tps, dur: fail ? 0.4 : ttft + output / tps };
    x.cost = fail ? 0 : reqCost(x);
    out.push(x);
    t -= Math.round(12 + rnd() * 140);
  }
  return out;
})();
const fmtK = (n) => (n === 0 ? '—' : n >= 1000 ? (n / 1000).toFixed(1) + 'K' : String(n));
const sessionTitle = (id) => (SESSIONS.find((s) => s.id === id) || { title: id }).title;

// CI runs per PR. Checks run in parallel; a failed run is fixed by the thread's session and run again.
// check: [name, ok | fail | run | wait | skip, duration, note]
// Diff review: a separate agent with a clean context reads only the PR's diff (plus the signatures it touches),
// rates each finding P0–P3, gives an overall risk and says whether it can merge. Merging waits on CI and on this.
const REVIEWS = {
  128: { pr: 128, title: '重构登录页', thread: 'T-139', project: 'shop', repo: 'you/shop-app', branch: 'agent/t-139-login', author: 'Claude Opus', model: 'codex', time: '10:16', dur: '48 秒', tokens: '9.6K',
    files: [['apps/mobile/src/auth/LoginScreen.tsx', 168, 94], ['apps/mobile/src/auth/useLogin.ts', 61, 40], ['apps/mobile/src/auth/SocialRow.tsx', 72, 0], ['apps/mobile/src/auth/CodeField.tsx', 54, 0], ['apps/mobile/src/auth/RememberMe.tsx', 0, 38], ['其他 9 个文件', 57, 14]],
    add: 412, del: 186, state: 'done', verdict: 'ok', risk: 'low', round: 2,
    summary: '改动集中在登录相关的 5 个文件，没有碰登录态存储和接口。可以合并，有 2 条可选建议。',
    findings: [
      { id: 'f1', sev: 'P3', file: 'apps/mobile/src/auth/CodeField.tsx', line: 42, title: '倒计时在离开页面后没有清掉', body: 'setInterval 没有在 effect 的返回函数里清除，离开登录页后还会再跑最多 60 秒。不影响功能。',
        code: [['41', ' ', '  useEffect(() => {'], ['42', '+', '    const t = setInterval(tick, 1000);'], ['43', '+', '  }, [sending]);']], fix: '在返回函数里 clearInterval(t)', state: 'open' },
      { id: 'f2', sev: 'P3', file: 'apps/mobile/src/auth/SocialRow.tsx', line: 18, title: '微信登录按钮缺少读屏标签', body: 'Apple 按钮有 accessibilityLabel，微信按钮没有，读屏只会读出「按钮」。',
        code: [['17', ' ', '  <AppleButton accessibilityLabel="通过 Apple 登录" />'], ['18', '+', '  <WeChatButton onPress={wechat} />']], fix: '加上 accessibilityLabel="通过微信登录"', state: 'open' },
    ] },
  129: { pr: 129, title: '订单接口分页', thread: 'T-140', project: 'shop', repo: 'you/shop-app', branch: 'agent/t-140-paging', author: 'Claude Opus', model: 'codex', time: '10:01', dur: '1 分 06 秒', tokens: '12.3K',
    files: [['services/order/list.ts', 88, 31], ['services/order/cursor.ts', 46, 0], ['services/order/list.test.ts', 120, 12], ['api/routes/orders.ts', 14, 6]],
    add: 268, del: 49, state: 'done', verdict: 'block', risk: 'high', round: 1,
    summary: '分页游标从请求里取出后没有校验就拼进了查询，有注入风险；最后一页还会少返回一条。建议修好再合并。',
    findings: [
      { id: 'g1', sev: 'P1', file: 'services/order/list.ts', line: 57, title: '游标没校验就拼进查询', body: 'cursor 来自请求参数，解码后直接拼进 WHERE 子句。构造一个恶意游标就能改写查询。',
        code: [['56', ' ', '  const { id } = decodeCursor(req.query.cursor);'], ['57', '+', '  const sql = `SELECT * FROM orders WHERE id < ${id} LIMIT ${size}`;']], fix: '改用参数化查询，并校验 id 是正整数', state: 'open' },
      { id: 'g2', sev: 'P2', file: 'services/order/list.ts', line: 71, title: '最后一页少返回一条', body: '用 size 条判断是否还有下一页，但查询也只取了 size 条，最后一页刚好满时会把最后一条当成「下一页」丢掉。',
        code: [['70', ' ', '  const rows = await db.query(sql);'], ['71', '+', '  const hasMore = rows.length === size;']], fix: '多取 1 条（LIMIT size + 1）来判断', state: 'open' },
      { id: 'g3', sev: 'P3', file: 'services/order/cursor.ts', line: 12, title: '游标格式没有版本号', body: '以后改排序字段时，旧客户端缓存的游标会解析错。',
        code: [['12', '+', '  return btoa(JSON.stringify({ id }));']], fix: '加一个 v 字段', state: 'open' },
    ] },
  127: { pr: 127, title: '首页骨架屏', thread: 'T-137', project: 'shop', repo: 'you/shop-app', branch: 'agent/t-137-skeleton', author: 'Claude Sonnet', model: 'codex', time: '昨天', dur: '31 秒', tokens: '5.1K',
    files: [['apps/mobile/src/home/Skeleton.tsx', 96, 0], ['apps/mobile/src/home/HomeScreen.tsx', 22, 8]], add: 118, del: 8, state: 'merged', verdict: 'ok', risk: 'low', round: 1,
    summary: '只加了骨架屏组件和加载态，没有改数据逻辑。可以合并。', findings: [] },
  126: { pr: 126, title: 'CI 缓存清理脚本', thread: 'T-136', project: 'infra', repo: 'you/infra', branch: 'agent/t-136-cache', author: 'Claude Sonnet', model: 'codex', time: '周一', dur: '22 秒', tokens: '3.4K',
    files: [['scripts/clean-ci-cache.sh', 41, 0], ['.github/workflows/nightly.yml', 9, 1]], add: 50, del: 1, state: 'merged', verdict: 'ok', risk: 'mid', round: 2,
    summary: '脚本会删除 7 天前的缓存目录。第 1 次审查指出路径为空时会删到根目录，已修好。', findings: [
      { id: 'h1', sev: 'P0', file: 'scripts/clean-ci-cache.sh', line: 8, title: 'CACHE_DIR 为空时会删到根目录', body: 'rm -rf "$CACHE_DIR/"* 在变量为空时等于 rm -rf /*。', code: [['8', '+', 'rm -rf "$CACHE_DIR/"*']], fix: '用 ${CACHE_DIR:?} 并限定在工作目录下', state: 'fixed' },
    ] },
  130: { pr: 130, title: '订单列表前端', thread: 'T-140', project: 'shop', repo: 'you/shop-app', branch: 'agent/t-140-front', author: 'Gemini Pro', model: 'codex', time: '刚刚', dur: '', tokens: '',
    files: [['apps/mobile/src/order/OrderList.tsx', 140, 62], ['apps/mobile/src/order/useOrders.ts', 58, 20]], add: 198, del: 82, state: 'run', verdict: null, risk: null, round: 1, summary: '', findings: [] },
};

// Dynamic ADE is built with itself: the stable build develops the dev build; each merge to main is released and the stable build updates.
const RELEASES = [
  { ver: '0.9.4', date: '今天 10:40', prs: [214, 212], notes: ['审查：独立的 Agent 只看 diff，给出风险和结论', '合并前同时看 CI 和审查'] },
  { ver: '0.9.3', date: '昨天 22:05', prs: [210, 209], notes: ['频道按项目分组，每个频道的 Bot 可以自己调', '新建项目只要名字'] },
  { ver: '0.9.2', date: '12/19', prs: [205], notes: ['会话可以只看输入和输出'] },
  { ver: '0.9.1', date: '12/18', prs: [201], notes: ['用量拆出首字延迟和输出速度'] },
];
const DEV_BUILD = { ver: '0.9.5-dev.3', branch: 'main', device: 'mac-mini', port: 5174, data: '~/.dynamic-dev' };

const CI_RUNS = {
  128: { provider: 'GitHub Actions', runs: [
    { n: 1, time: '10:13', result: 'fail', dur: '1 分 08 秒', checks: [['Lint', 'fail', '41s', '2 处未使用的 import：LoginScreen.tsx:3、useLogin.ts:7'], ['类型检查', 'ok', '58s'], ['单元测试', 'skip', '—'], ['E2E · iOS', 'skip', '—'], ['E2E · Android', 'skip', '—'], ['构建', 'skip', '—']],
      log: "$ pnpm lint\napps/mobile/src/auth/LoginScreen.tsx\n  3:10  error  'Checkbox' is defined but never used  no-unused-vars\napps/mobile/src/auth/useLogin.ts\n  7:10  error  'remember' is defined but never used  no-unused-vars\n\n✖ 2 problems (2 errors, 0 warnings)" },
    { n: 2, time: '10:21', result: 'ok', dur: '6 分 12 秒', checks: [['Lint', 'ok', '38s'], ['类型检查', 'ok', '1m 02s'], ['单元测试', 'ok', '2m 18s', '38 passed'], ['E2E · iOS', 'ok', '5m 40s'], ['E2E · Android', 'ok', '6m 12s'], ['构建', 'ok', '3m 05s']] },
  ] },
  130: { provider: 'GitHub Actions', runs: [
    { n: 1, time: '刚刚', result: 'run', dur: '', checks: [['Lint', 'ok', '35s'], ['类型检查', 'ok', '54s'], ['单元测试', 'run', ''], ['集成测试', 'run', ''], ['E2E · Android', 'wait', ''], ['构建', 'wait', '']] },
  ] },
};
