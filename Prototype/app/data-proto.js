// Prototype workbench data: projects, design systems (many, each bindable to projects), pages grouped by feature.
//
// Page state decides whether it needs you:
//   review  new version waiting for your OK (has `prev` to compare against)
//   new     brand-new page waiting for your OK
//   issue   doesn't match its design system (`issues`)
//   gen     AI is still generating it — nothing for you to do
//   done    final — nothing for you to do
//
// Screen blocks: [type, arg, opts]. opts: t = highlight target, m = marker number, tag = add|mod|del,
// gone = removed in this version, props = [[prop, old, new]] for the developer view.

const DESIGN_SYSTEMS = [
  { id: 'ds-shop', name: '商城 App 规范', ver: 'v1.2', platform: '移动端', updated: '昨天',
    tokens: { primary: '#0A64D8', text: '#141413', muted: '#8A8A8E', bg: '#FFFFFF', field: '#F3F3F5', danger: '#D93025', radius: 12, font: 'PingFang SC' },
    comps: [['按钮', 12], ['输入框', 9], ['卡片', 15], ['列表行', 21], ['底部导航', 4], ['弹窗', 3]] },
  { id: 'ds-admin', name: '运营后台规范', ver: 'v0.9', platform: 'Web', updated: '12/14',
    tokens: { primary: '#5B5BD6', text: '#1C2024', muted: '#80838D', bg: '#FFFFFF', field: '#F0F0F3', danger: '#E5484D', radius: 6, font: 'Inter' },
    comps: [['按钮', 31], ['表格', 18], ['筛选栏', 9], ['数据卡片', 12], ['侧边导航', 1], ['弹窗', 7]] },
  { id: 'ds-ade', name: 'Dynamic ADE 桌面规范', ver: 'v2.0', platform: '桌面端', updated: '今天',
    tokens: { primary: '#0066CC', text: '#1D1D1F', muted: '#6E6E73', bg: '#FFFFFF', field: '#F5F5F7', danger: '#D70015', radius: 8, font: 'SF Pro' },
    comps: [['按钮', 40], ['列表行', 26], ['输入框', 14], ['卡片', 22], ['菜单', 11], ['开关', 19]] },
  { id: 'ds-brand', name: '品牌活动页规范', ver: 'v1.0', platform: 'H5', updated: '11/30',
    tokens: { primary: '#E8590C', text: '#212529', muted: '#868E96', bg: '#FFF9F2', field: '#FFF0E0', danger: '#C92A2A', radius: 16, font: 'HarmonyOS Sans' },
    comps: [['按钮', 8], ['海报卡片', 6], ['倒计时', 2], ['优惠券', 5], ['弹窗', 2], ['表单', 3]] },
];

const PROJECTS = [
  { id: 'shop', name: '移动商城 App', repo: 'you/shop-app', ds: 'ds-shop', frame: 'phone',
    features: [['auth', '登录注册'], ['home', '首页与搜索'], ['order', '订单'], ['me', '我的']] },
  { id: 'admin', name: '运营后台', repo: 'you/shop-admin', ds: 'ds-admin', frame: 'web',
    features: [['board', '数据看板'], ['order', '订单管理'], ['user', '用户']] },
  { id: 'ade', name: 'Dynamic ADE', repo: 'you/dynamic', ds: 'ds-ade', frame: 'web', features: [] },
  { id: 'infra', name: '基础设施', repo: 'you/infra', ds: null, frame: 'web', features: [] },
  { id: 'research', name: '行业调研', repo: null, ds: null, frame: 'web', features: [] },
];

const PAGES = [
  // ---- 移动商城 App · 登录注册
  { id: 'login', project: 'shop', feature: 'auth', name: '登录页', ver: 'v4', state: 'review', by: 'Claude Opus', task: 'T-139',
    prev: [['title', '登录'], ['field', '手机号'], ['field', '密码'], ['check', '记住我'], ['btn', '登录', { style: 'dark' }]],
    blocks: [
      ['title', '欢迎回来', { t: 'title', m: 5, tag: 'mod', props: [['text', '登录', '欢迎回来']] }],
      ['field', '手机号'],
      ['field', '验证码', { link: '获取', t: 'code', m: 1, tag: 'add', props: [['type', '—', 'sms-code'], ['length', '—', '6']] }],
      ['check', '记住我', { gone: 1, t: 'remember', m: 3, tag: 'del' }],
      ['btn', '登录', { t: 'btn', m: 4, tag: 'mod', props: [['variant', 'dark', 'primary'], ['fill', 'ink-80', 'color.primary']] }],
      ['push'], ['or', '其他方式'],
      ['sso', ['Apple', '微信'], { t: 'sso', m: 2, tag: 'add', props: [['providers', '—', 'apple, wechat']] }],
    ],
    changes: [[1, '新增验证码登录', 'code'], [2, '新增 Apple 和微信登录', 'sso'], [3, '删除「记住我」', 'remember'], [4, '登录按钮换成主色', 'btn'], [5, '标题改为「欢迎回来」', 'title']],
    history: [['v4', '今天 10:06', '验证码登录、第三方登录'], ['v3', '11/28', '线上版本']] },
  { id: 'register', project: 'shop', feature: 'auth', name: '注册页', ver: 'v2', state: 'review', by: 'Claude Opus', task: 'T-139',
    prev: [['title', '注册'], ['field', '手机号'], ['field', '验证码', { link: '获取' }], ['field', '设置密码'], ['field', '确认密码'], ['btn', '下一步', { style: 'dark' }]],
    blocks: [
      ['title', '创建账号', { t: 'title', m: 1, tag: 'mod', props: [['text', '注册', '创建账号']] }],
      ['field', '手机号'], ['field', '验证码', { link: '获取' }], ['field', '设置密码'],
      ['field', '确认密码', { gone: 1, t: 'pw2', m: 2, tag: 'del' }],
      ['check', '我已阅读并同意《用户协议》', { t: 'agree', m: 3, tag: 'add' }],
      ['btn', '注册', { t: 'btn', m: 4, tag: 'mod', props: [['label', '下一步', '注册'], ['variant', 'dark', 'primary']] }],
    ],
    changes: [[1, '标题改为「创建账号」', 'title'], [2, '去掉「确认密码」，密码只填一次', 'pw2'], [3, '新增用户协议勾选', 'agree'], [4, '按钮换成主色，文字改为「注册」', 'btn']],
    history: [['v2', '今天 10:08', '和登录页统一'], ['v1', '10/02', '线上版本']] },
  { id: 'forgot', project: 'shop', feature: 'auth', name: '找回密码', ver: 'v1', state: 'done',
    blocks: [['title', '找回密码'], ['text', '输入注册时的手机号'], ['field', '手机号'], ['field', '验证码', { link: '获取' }], ['btn', '下一步']],
    history: [['v1', '10/02', '定稿']] },
  // ---- 首页与搜索
  { id: 'home', project: 'shop', feature: 'home', name: '首页', ver: 'v2', state: 'done',
    blocks: [['search', '搜索商品'], ['img', 118], ['grid', 8], ['sec', '猜你喜欢'], ['cards', 2], ['tabbar', 0]],
    history: [['v2', '昨天', '加骨架屏'], ['v1', '09/12', '定稿']] },
  { id: 'search', project: 'shop', feature: 'home', name: '搜索', ver: 'v1', state: 'done',
    blocks: [['search', '蓝牙耳机', { on: 1 }], ['sec', '最近搜索'], ['chips', ['蓝牙耳机', '保温杯', '跑步鞋', '数据线']], ['sec', '大家都在搜'], ['row', '1  冬季外套'], ['row', '2  空气炸锅'], ['row', '3  机械键盘']],
    history: [['v1', '09/12', '定稿']] },
  { id: 'category', project: 'shop', feature: 'home', name: '分类', ver: 'v1', state: 'gen', by: 'Claude Sonnet',
    blocks: [['search', '搜索商品'], ['seg', ['推荐', '数码', '服饰', '家居']], ['grid', 9], ['tabbar', 1]],
    history: [] },
  // ---- 订单
  { id: 'orders', project: 'shop', feature: 'order', name: '订单列表', ver: 'v5', state: 'issue',
    blocks: [['title', '我的订单'], ['seg', ['全部', '待付款', '待发货', '待收货']], ['order', ['#20931', '¥128', '已发货']], ['order', ['#20907', '¥59', '待收货']], ['order', ['#20866', '¥312', '已签收']], ['push'], ['btn', '再买一单', { radius: 24, t: 'd1', m: 1 }]],
    issues: [{ id: 'd1', text: '按钮圆角是 24，规范是 12', t: 'd1' }],
    history: [['v5', '12/16', '加筛选'], ['v4', '12/01', '定稿']] },
  { id: 'order-detail', project: 'shop', feature: 'order', name: '订单详情', ver: 'v3', state: 'done',
    blocks: [['steps', ['已下单', '已发货', '运输中', '已签收'], { at: 2 }], ['order', ['#20931', '¥128', '运输中']], ['row', '收货人', { r: '林同学' }], ['row', '地址', { r: '上海市浦东新区' }], ['price', '¥128.00'], ['push'], ['btn', '联系客服', { style: 'outline' }]],
    history: [['v3', '12/10', '加物流进度'], ['v2', '11/20', '定稿']] },
  { id: 'refund', project: 'shop', feature: 'order', name: '申请退款', ver: 'v1', state: 'new', by: 'Claude Opus',
    blocks: [['title', '申请退款'], ['order', ['#20931', '¥128', '已签收']],
      ['field', '选择退款原因', { select: 1, t: 'reason', m: 1, tag: 'add' }],
      ['upload', '上传凭证 0 / 3', { t: 'photo', m: 2, tag: 'add' }],
      ['row', '预计退款', { r: '¥128.00', t: 'amount', m: 3, tag: 'add' }],
      ['push'], ['btn', '提交申请']],
    changes: [[1, '退款原因用选择，不用手写', 'reason'], [2, '可上传最多 3 张凭证', 'photo'], [3, '提交前显示预计退款金额', 'amount']],
    history: [['v1', '今天 09:40', '新页面']] },
  // ---- 我的
  { id: 'profile', project: 'shop', feature: 'me', name: '个人中心', ver: 'v1', state: 'issue',
    blocks: [['avatar', '林同学'], ['row', '我的订单', { r: '›', drift: 1, t: 'd2', m: 1 }], ['row', '收货地址', { r: '›', drift: 1 }], ['row', '优惠券', { r: '3 张', drift: 1, t: 'd3', m: 2 }], ['row', '设置', { r: '›', drift: 1 }], ['tabbar', 3]],
    issues: [{ id: 'd2', text: '正文颜色用了 #333，规范是 text', t: 'd2' }, { id: 'd3', text: '列表加了阴影，规范只用描边', t: 'd3' }],
    history: [['v1', '11/02', '定稿']] },
  { id: 'address', project: 'shop', feature: 'me', name: '收货地址', ver: 'v2', state: 'done',
    blocks: [['title', '收货地址'], ['addr', ['林同学 138****2031', '上海市浦东新区张江路 88 号', 1]], ['addr', ['林同学 138****2031', '杭州市西湖区文三路 12 号']], ['push'], ['btn', '新增地址']],
    history: [['v2', '11/18', '默认地址标记'], ['v1', '10/20', '定稿']] },
  { id: 'settings-p', project: 'shop', feature: 'me', name: '设置', ver: 'v1', state: 'done',
    blocks: [['title', '设置'], ['row', '账号与安全', { r: '›' }], ['row', '通知', { r: '›' }], ['row', '清除缓存', { r: '23 MB' }], ['row', '关于', { r: 'v3.2.0' }], ['push'], ['btn', '退出登录', { style: 'outline-danger' }]],
    history: [['v1', '10/20', '定稿']] },

  // ---- 运营后台 (web frames)
  { id: 'dashboard', project: 'admin', feature: 'board', name: '数据看板', ver: 'v2', state: 'done',
    blocks: [['wside', 0], ['wtitle', '数据看板'], ['wstats', [['今日订单', '1,284'], ['销售额', '¥8.6 万'], ['退款率', '1.2%']]], ['wchart']],
    history: [['v2', '12/02', '定稿']] },
  { id: 'orders-admin', project: 'admin', feature: 'order', name: '订单管理', ver: 'v3', state: 'review', by: 'Gemini Pro',
    prev: [['wside', 1], ['wtitle', '订单管理'], ['wtable', 6]],
    blocks: [['wside', 1], ['wtitle', '订单管理', { right: ['wbtn', '批量导出', { t: 'export', m: 2, tag: 'add' }] }], ['wfilters', ['全部', '待发货', '已发货', '退款中'], { t: 'filter', m: 1, tag: 'add' }], ['wtable', 5]],
    changes: [[1, '新增按状态筛选', 'filter'], [2, '新增批量导出', 'export']],
    history: [['v3', '今天 09:12', '筛选与导出'], ['v2', '11/30', '线上版本']] },
  { id: 'order-admin-detail', project: 'admin', feature: 'order', name: '订单详情', ver: 'v1', state: 'done',
    blocks: [['wside', 1], ['wtitle', '订单 #20931'], ['wstats', [['金额', '¥128'], ['状态', '运输中'], ['支付', '微信']]], ['wtable', 3]],
    history: [['v1', '11/30', '定稿']] },
  { id: 'users', project: 'admin', feature: 'user', name: '用户列表', ver: 'v1', state: 'done',
    blocks: [['wside', 2], ['wtitle', '用户'], ['wsearch', '搜索手机号或昵称'], ['wtable', 6]],
    history: [['v1', '11/12', '定稿']] },
];
