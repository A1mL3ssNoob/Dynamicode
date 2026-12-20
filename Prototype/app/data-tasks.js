// Task board data (Linear-like, built in — no external tracker).
// status: review (waiting for you) | progress | todo | backlog | done | canceled
// pri: 1 urgent · 2 high · 3 medium · 4 low · 0 none
// who: 'me' or a model id (an AI agent is working on it) or null

const ISSUE_STATUS = [
  ['review', '审查中'], ['progress', '进行中'], ['todo', '待办'], ['backlog', '待规划'], ['done', '已完成'], ['canceled', '已取消'],
];
const PRIORITY = [[1, '紧急'], [2, '高'], [3, '中'], [4, '低'], [0, '无优先级']];
const LABELS = { feat: ['功能', '#0a84ff'], bug: ['Bug', '#ff3b30'], design: ['设计', '#af52de'], perf: ['性能', '#ff9500'], be: ['后端', '#8e8e93'], fe: ['前端', '#30b0c7'] };

const ISSUES = [
  { id: 'DYN-130', title: '修复 Android 推送收不到', project: 'shop', status: 'progress', pri: 1, who: 'codex', labels: ['bug'], created: '今天 10:20', updated: '10:22', from: '主 Bot 对话', thread: 'T-142',
    desc: 'Android 推送从昨天开始收不到。怀疑和昨天升级 targetSdk 34 有关。',
    subs: [['确认原因', 1], ['补 POST_NOTIFICATIONS 权限申请', 0], ['补默认通知渠道', 0], ['真机验证', 0]] },
  { id: 'DYN-129', title: '登录页改为新设计规范', project: 'shop', status: 'review', pri: 2, who: 'opus', labels: ['design', 'fe'], created: '今天 10:01', updated: '10:21', from: '主 Bot 对话', thread: 'T-139', pr: 128, proto: 'login',
    desc: '按设计规范 v1.2 重做登录页，去掉「记住我」，加验证码登录和 Apple、微信登录。',
    subs: [['原型确认', 1], ['写代码', 1], ['测试 38 / 38', 1], ['合并到 main', 0]] },
  { id: 'DYN-128', title: '订单列表接口分页', project: 'shop', status: 'progress', pri: 2, who: 'gemini', labels: ['be', 'fe'], created: '今天 09:30', updated: '10:24', from: '主 Bot 对话', thread: 'T-140',
    desc: '默认每页 20 条，上限 100，用 cursor。前端滚到底自动加载。', subs: [['后端 cursor 分页', 1], ['接口测试', 1], ['前端无限加载', 0], ['端到端测试', 0]] },
  { id: 'DYN-127', title: '新增申请退款页面', project: 'shop', status: 'todo', pri: 2, who: null, labels: ['feat'], created: '今天 09:38', updated: '09:40', from: '你', proto: 'refund' },
  { id: 'DYN-126', title: '注册页和登录页统一样式', project: 'shop', status: 'review', pri: 3, who: 'opus', labels: ['design'], created: '今天 10:05', updated: '10:08', from: '主 Bot 拆分', proto: 'register' },
  { id: 'DYN-122', title: '分类页', project: 'shop', status: 'progress', pri: 3, who: 'sonnet', labels: ['feat'], created: '昨天', updated: '10:12', from: '你', proto: 'category' },
  { id: 'DYN-123', title: '个人中心对齐设计规范', project: 'shop', status: 'todo', pri: 4, who: null, labels: ['design'], created: '昨天', updated: '昨天', from: '规范检查', proto: 'profile' },
  { id: 'DYN-115', title: '支付回调偶发重复入账', project: 'shop', status: 'backlog', pri: 2, who: null, labels: ['bug', 'be'], created: '12/15', updated: '12/15', from: '运维频道' },
  { id: 'DYN-114', title: 'iOS 深色模式适配', project: 'shop', status: 'backlog', pri: 3, who: null, labels: ['design'], created: '12/12', updated: '12/12', from: '你' },
  { id: 'DYN-125', title: '首页骨架屏', project: 'shop', status: 'done', pri: 3, who: 'sonnet', labels: ['perf', 'fe'], created: '昨天', updated: '昨天', from: '主 Bot 对话', thread: 'T-137', pr: 125 },
  { id: 'DYN-112', title: '升级 React Native 0.76', project: 'shop', status: 'done', pri: 3, who: 'opus', labels: ['fe'], created: '12/10', updated: '12/12', from: '你', thread: 'T-131', pr: 119 },
  { id: 'DYN-111', title: '接入第三方客服 SDK', project: 'shop', status: 'canceled', pri: 4, who: null, labels: ['feat'], created: '12/02', updated: '12/05', from: '你' },
  { id: 'DYN-121', title: '订单管理：按状态筛选和批量导出', project: 'admin', status: 'review', pri: 2, who: 'gemini', labels: ['feat', 'fe'], created: '今天 09:00', updated: '09:12', from: '后端服务频道', proto: 'orders-admin' },
  { id: 'DYN-120', title: '用户列表支持手机号搜索', project: 'admin', status: 'todo', pri: 3, who: 'me', labels: ['feat'], created: '12/17', updated: '12/17', from: '你' },
  { id: 'DYN-119', title: '看板加退款率趋势', project: 'admin', status: 'backlog', pri: 4, who: null, labels: ['feat'], created: '12/14', updated: '12/14', from: '你' },
  { id: 'DYN-117', title: '会话右侧加输入回溯条', project: 'ade', status: 'progress', pri: 3, who: 'me', labels: ['feat', 'fe'], created: '今天', updated: '刚刚', from: '你' },
  { id: 'DYN-116', title: '内置任务板，替代外部任务工具', project: 'ade', status: 'todo', pri: 2, who: null, labels: ['feat'], created: '今天', updated: '刚刚', from: '你' },
  { id: 'DYN-124', title: 'CI 缓存清理脚本', project: 'ade', status: 'done', pri: 4, who: 'sonnet', labels: ['perf'], created: '周一', updated: '周一', from: '主 Bot 对话', thread: 'T-136' },
];

// Requests the AI has tidied up but you haven't accepted yet (the inbox).
const TRIAGE = [
  { id: 'tr1', raw: '订单列表想加个按状态筛选，最好能记住上次选的', source: '主 Bot 对话 · 10:32',
    draft: { title: '订单列表：按状态筛选并记住上次选择', project: 'shop', pri: 3, labels: ['feat', 'fe'],
      desc: '在订单列表顶部加状态筛选（全部 / 待付款 / 待发货 / 待收货）。用户上次选的筛选在下次打开时保留。', subs: ['筛选栏组件', '本地记住筛选', '接口支持 status 参数'] } },
  { id: 'tr2', raw: '后台导出 Excel 太慢了，几千条就要等一分钟', source: '后端服务频道 · 09:58',
    draft: { title: '运营后台：订单导出提速', project: 'admin', pri: 2, labels: ['perf', 'be'], dup: 'DYN-121',
      desc: '导出 5000 条订单需要约 60 秒。改成后台异步生成文件，完成后通知下载。', subs: ['异步导出任务', '完成通知', '导出记录列表'] } },
  { id: 'tr3', raw: '首页 banner 能不能让运营自己配，不要每次发版', source: '主 Bot 对话 · 昨天',
    draft: { title: '首页 Banner 改为后台可配置', project: 'shop', pri: 3, labels: ['feat', 'be'],
      desc: '运营在后台上传、排序、设置上下线时间，App 首页读取配置，不再需要发版。', subs: ['后台 Banner 管理页', '配置接口', '首页读取配置'] } },
];
