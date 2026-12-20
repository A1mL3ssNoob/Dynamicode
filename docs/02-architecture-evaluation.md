# 个人 ADE 技术架构权衡与推荐方案

> 本文档严格结合 [01-vision-and-motivation.md](./01-vision-and-motivation.md) 中的真实痛点与终极目标，对 **Electron**、**Tauri**、**Rust + GPUI**、**TypeScript** 四种路线进行横向权衡，并给出整合后的推荐架构。

---

## 一、先看清一个最关键的架构前提

在你列出的所有需求里，有一条直接决定了整个系统的**骨架**，比“选什么 UI 框架”更重要：

> **“只需要在一台设备上登录所有 AI 订阅，它可以自由操控我任意一台设备，且我在任意一台设备上（包括手机）都可以随时指挥它，基于 Tailscale 组网。”**

这句话意味着：**你要做的本质上不是一个“单机桌面软件”，而是一个“分布式控制面 + 轻量执行节点 + 多端统一客户端”的 Daemon-First（守护进程优先）系统。**

系统天然拆成三层：
1. **Hub 控制面（运行在 1 台主力机上）**：统一持有所有 AI 订阅/CLI 凭据，运行主 Bot（意图路由、上下文隔离、并发任务分派）、状态持久化与设计规范/原型元数据管理。
2. **Worker 执行节点（运行在 Tailscale 网内的任意电脑/服务器上）**：轻量级后台驻留程序，负责本地 Git Worktree 隔离、拉起底层 Coding Agent（Claude Code / Codex 等）、执行构建与测试，并向 Hub 回传**结构化进度事件**（而不是把杂乱的工具调用原样刷屏到聊天窗）。
3. **Client 交互端（运行在手机、平板、电脑上）**：类飞书的 Bot 交互体验 + 电脑端深度工作流面板（原型设计、组件增删 Diff、代码审查、多设备状态）。

**看清这个分层后，下面四种架构的优劣会瞬间变得非常清晰——因为你并不是在造第二个 Zed（需要 120 FPS 渲染十万行代码的本地文本编辑器），而是在造一个以 Bot 编排、跨设备调度、移动指挥和个人全栈设计工作流为核心的 ADE。**

---

## 二、四种候选架构深度权衡

### 横向对比总览

| 评估维度 | 1. Electron | 2. Tauri v2 | 3. Rust + GPUI | 4. 纯 TypeScript 全栈（Daemon + Web/PWA） |
| :--- | :--- | :--- | :--- | :--- |
| **与“单点订阅+多设备组网”的契合度** | ❌ 差（逻辑易耦合进桌面主进程，关窗口易断服务） | 🟡 中（偏本地 IPC 模式，需额外剥离网络控制面） | ❌ 差（本质偏单机高性能桌面客户端） | ✅ 极佳（天然 Server/Daemon + 多端接入） |
| **手机端体验（类飞书交互）** | ❌ 不支持移动端（必须另写一套） | ✅ 支持 iOS/Android（共享 React 前端） | ❌ 极高风险（`gpui-mobile` 为实验性社区方案，中文输入/手势/推送坑多） | ✅ 极佳（移动端优先 Web/PWA，或无缝套 Capacitor/RN） |
| **后台资源占用与轻量化** | ❌ 差（常驻完整 Chromium，空闲 250–500MB+） | ✅ 优秀（系统 WebView，空闲 50–100MB） | ✅ 极致（GPU 直绘，空闲 <30–50MB） | ✅ 优秀（后台仅无头 Daemon ~40–80MB，前端复用浏览器零额外 Chromium） |
| **原型设计 / 组件 Diff / 设计规范工作流 DIY** | ✅ 极强（完整 Web/React 生态） | ✅ 极强（前端仍是 React/TS） | ❌ 极难（无 DOM/浏览器渲染能力，画布、实时预览、组件 Diff 全要从零用 Rust 造轮子） | ✅ 极强（原生 DOM/React/Canvas/AST/Design Tokens 生态最全） |
| **AI Agent / MCP 生态对接** | ✅ 一等公民（TS/JS 生态最全） | ❌ 割裂（若编排写在 Rust 后端，失去 TS Agent SDK 红利且增加 IPC 胶水） | ❌ 偏弱（核心 AI/MCP SDK 均以 TS/Python 为优先） | ✅ 一等公民（Claude Agent SDK / Vercel AI SDK / MCP 官方 SDK 均原生 TS） |
| **个人全栈迭代速度 & AI 辅助自举** | ✅ 很快 | 🟡 中等（双语言上下文切换 + 跨边界序列化） | ❌ 慢（所有权/生命周期 + UI 组件库稀缺，且 AI 写 GPUI 准确率远低于 React/TS） | ✅ 最快（单一语言全栈，且 AI 写 TS/React 极强，可快速“用 ADE 开发 ADE”） |

---

### 逐项拆解与你直觉的印证

#### 1. Electron（如 Orca）
- **优势**：单一语言（TypeScript/Node.js），生态成熟，写桌面 UI 和本地进程管理毫无门槛。
- **为什么不推荐作为主架构**：
  - 你担心的完全正确：它天生自带一套 Chromium，既重又吃内存。
  - **更致命的是**：Electron **没有移动端**。你明确强调 Orca 手机体验烂、自己要在任意设备指挥 Bot，用 Electron 最终还是得再做一套移动端/Web 端；而且一旦把业务写进 Electron 主进程，后台常驻服务就和厚重的桌面窗口绑死了。

#### 2. Tauri v2（Rust 后端 + React 前端）
- **优势**：打包极小、内存低（使用系统自带 WebView2/WebKit），且 Tauri v2 已经正式支持 **Windows/macOS/Linux + iOS/Android** 全平台。
- **为什么你的直觉“两边都不沾”非常准确**：
  - 如果你按传统 Tauri 写法，把 **Bot 编排、Agent 调度、MCP 客户端、Tailscale 控制面** 都写进 Tauri 的 Rust 后端，你会立刻陷入两难：
    - 既没有拿到纯 Rust UI 的极致渲染性能（前端依然是 WebView）；
    - 又丧失了纯 TypeScript 的研发效率（要同时维护 Rust 和 TS 两套类型、写大量 IPC Command 胶水代码，还用不上最活跃的 TS Agent/MCP 生态）；
    - 更关键的是，Tauri 的架构重心是**本机前端 ↔ 本机 Rust**，而你的核心场景是**任意设备前端 ↔ Tailscale 远端主力机 Hub ↔ 远端其他执行节点**。
  - **但 Tauri 有一个极佳的用法（见下文整合方案）**：不要把业务逻辑写进 Tauri，只把 Tauri 当作一个**几乎零 Rust 代码的极薄桌面/移动原生外壳**！

#### 3. Rust + GPUI（Zed 的 UI 引擎）
- **优势**：目前开源界桌面 UI 性能天花板（原生 GPU 渲染、120 FPS、极低内存），目前已从 Zed 拆分独立开源，支持 Windows/macOS/Linux。
- **为什么强烈不推荐给当前项目**：
  1. **方向错配**：GPUI 是为了解决“极低延迟百万行文本编辑器”的问题，而你的痛点在于 **Bot 任务分派、移动端类飞书指挥、跨设备 Tailscale 控制、以及可视化 UI 原型/组件规范工作流**——这些场景的瓶颈全在架构与交互迭代，完全不在 GPU 帧率。
  2. **DIY 原型工作流成本爆炸**：在 React/Web 里，你可以直接利用 DOM、AST、真实移动端视口框架、Design Tokens 做出“可视化组件树增删 Diff + 实时可交互原型”；而在纯 GPUI 里没有浏览器引擎，想做一套实时原型预览与组件 Diff 工作台，几乎等于徒手重写半个 Figma + 浏览器。
  3. **移动端体验风险极高**：`gpui-mobile` 仍属于实验性社区项目，中文输入法、手势滚动、后台通知、多媒体卡片等体验距离“类飞书顺手”差距巨大。
  4. **个人迭代速度杀手**：你本身还在独立维护一个大型手机应用，ADE 是放大你生产力的杠杆。Rust 的编译期心智负担加上 GPUI 相对匮乏的现成组件库，会把你拖进“造 UI 轮子”的泥潭，而且让 AI 帮你写 GPUI 代码的成功率也远低于 TypeScript + React。

#### 4. 纯 TypeScript 全栈（Daemon-First + Web/PWA）
- **优势**：
  - **100% 契合 Tailscale 分布式多设备形态**：主力机跑一个无头 Hub Daemon（Bun/Node，仅 ~50MB 内存，**完全没有 Chromium**），其他设备跑轻量 Worker Daemon，全网通过 Tailscale 互联。
  - **一处编写、全端触达**：前端用 React + TypeScript 写一套响应式界面（移动端做成类飞书 IM 指挥台，桌面端展开完整工作台）。通过 `tailscale serve` 一键获得私有 HTTPS 域名和零配置身份认证，**手机浏览器打开“添加到主屏幕（PWA）”即刻拥有接近原生的全屏体验**，免上架、改完代码秒级热更新。
  - **最强 AI 生态 & 最快自举速度**：Claude Agent SDK、MCP 官方 SDK、Vercel AI SDK、Git/PTY 封装、AST 解析全部在 TypeScript 生态处于第一梯队；而且大模型写 TypeScript + React 的能力最强，你可以极快地用第一版 ADE 反向加速自己迭代第二版 ADE。
  - **唯一短板及解法**：纯浏览器标签页缺少系统托盘、全局快捷键、独立桌面窗口质感——而这恰恰可以靠“整合方案”零成本补齐。

---

## 三、最终推荐：整合四种思路后的最佳架构

**核心结论：采用「纯 TypeScript 全栈 Daemon-First 内核 + Tailscale 组网 + React Web/PWA 客户端」，并在后期按需套一层「零业务逻辑的 Tauri v2 极薄原生壳」。**

这相当于把四种技术各自的**真正长板**精准拼装在了一起，同时彻底避开了它们各自的坑：
- 拿走 **TypeScript** 的：全栈统一语言、顶级 AI/MCP/原型生态、极速 DIY 迭代、无头 Daemon 轻量化；
- 拿走 **Tauri v2** 的（可选薄壳）：摆脱 Electron 的 Chromium 内存黑洞，以不到 50–100 行 Rust 胶水代码换取独立窗口、系统托盘、全局快捷键或移动端打包；
- 拿走 **Rust** 的（仅在底层工具链，绝不碰 UI）：直接复用现成的 Rust CLI 工具（如 `ripgrep`、`fd`、`git`），未来哪怕某个局部出现性能瓶颈，也只抽离成一个独立小模块，绝不为假设的性能瓶颈提前支付全量 Rust 开发税；
- 彻底抛弃 **Electron** 的重型 Chromium 包袱和 **GPUI** 的高昂 UI 轮子成本。

### 推荐系统架构图

```mermaid
flowchart TD
    subgraph Clients["交互客户端层 (React + TypeScript 一套 UI)"]
        M["手机端 / 平板 (PWA 或 Capacitor/Tauri Mobile)\n类飞书 Bot 对话 · 任务卡片 · 原型实时预览"]
        D["桌面端 (浏览器 PWA 或极薄 Tauri v2 空壳)\nBot 指挥 · 原型与组件 Diff 工作台 · 代码审查"]
    end

    subgraph Network["Tailscale 私有加密组网层 (免费 / 零公网暴露)"]
        TS["Tailscale Mesh + MagicDNS\ntailscale serve 自动 HTTPS 与身份校验"]
    end

    subgraph Hub["Hub 控制面 (TypeScript / Bun 或 Node · 仅运行在 1 台主力机)"]
        Auth["AI 订阅与凭据中心\n单机登录全部 AI 订阅"]
        Bot["主 Bot 编排器 (Router + Supervisor)\n意图识别 · 上下文隔离 · 插话自动派生新并发任务"]
        State["状态与设计规范中心 (SQLite)\n任务状态机 · 精简对话流 · Design Tokens / 组件注册表"]
    end

    subgraph Workers["多设备执行节点层 (轻量 TS Worker Daemon · 可编译单文件)"]
        W1["主力开发机 Worker\nGit Worktree · Coding Agent · 构建与预览"]
        W2["Mac / 备用 PC / 测试机 Worker\n跨平台编译 (如 iOS/Android) · 远端执行"]
        W3["云服务器 / NAS Worker\n后端服务 · 定时构建 · 长驻任务"]
    end

    M <--> TS
    D <--> TS
    TS <--> Hub
    Auth --- Bot
    Bot --- State
    Hub <-->|"Tailscale 内网 WebSocket / RPC"| W1
    Hub <-->|"Tailscale 内网 WebSocket / RPC"| W2
    Hub <-->|"Tailscale 内网 WebSocket / RPC"| W3
```

---

## 四、这套架构如何精准解决你的两个最难痛点

### 1. 真正好用、无噪音的“主 Bot 分派 + 并发插话隔离”
为了避免像 Orca 那样“把 Session 改名叫 Bot、满屏刷工具调用日志”，在 Hub 控制面把**对话层**和**执行层**严格解耦：
- **三层消息模型**：
  1. **人 ↔ 主 Bot（IM 层，类似飞书主聊天流）**：只展示自然语言交流、结构化的**任务进度卡片**、产物预览链接和需要你拍板的决策卡片，**默认完全隐藏底层工具调用（Bash/Read/Grep）噪音**（只有当你主动点开某张任务卡片的“执行详情”时才按需查看）。
  2. **主 Bot 意图路由层（轻量级快速模型判定）**：每当你发来一条消息，主 Bot 先判断它属于“追问某个进行中的任务”还是“全新独立需求”。若是后者，**直接派生一个新的 Task + 独立上下文 + 独立 Git Worktree** 并发执行，绝不污染原任务上下文。
  3. **下级执行 Agent（Worker 层）**：运行在被指定的某台 Tailscale 设备的独立 Worktree 中，通过适配器统一驱动 Claude Code / Codex / OpenCode 等 CLI 或 API，执行完后只向主 Bot 汇报结构化摘要与产物。

### 2. 针对全栈手机 App 的“原型设计 + 组件 Diff + 设计规范”工作流
之所以你用纯 HTML 原型 + `Design.md` 觉得难维护、易“改这个忘那个”，根本原因是 **HTML 是无结构约束的扁平文本**。
选用 TypeScript + React 后，你可以直接在自己的 ADE 里 DIY 一个极轻量的 **Spec-Driven 原型工作台**：
- **组件注册表（Component Registry）+ Design Tokens**：把你手机应用的规范（颜色、间距、字号、基础组件及其允许的 Props）沉淀为结构化的 TypeScript Schema / JSON（而不仅是散文式的 `Design.md`），让 Agent 只能基于你的 Design Tokens 和已注册组件组合页面，从根源消灭“规范漂移”。
- **结构化页面树（Page Tree JSON / TSX AST）**：原型不再是一大坨手写 HTML，而是可解析的组件树；每次 Agent 修改页面，ADE 直接对比前后两棵组件树，**高亮标出“新增了哪个组件、删除了哪个组件、修改了哪个属性”**——且因为是增量 Patch（而不是整页重写 HTML），大幅减少“改了这个忘了那个”的现象。
- **手机真机视口实时预览**：在电脑端分屏预览，甚至直接通过 Tailscale 链接在你的真机手机浏览器里点按体验交互原型，满意后再一键把确认好的原型 Spec 交给后端/前端执行 Agent 进入正式编码阶段。

---

## 五、推荐的落地演进路线（适合个人高效迭代）

为了不耽误你日常维护大型手机应用，建议分 4 个极简阶段推进，每个阶段都能立刻投入真实使用：

1. **Phase 1（1–2 周 MVP）：单机 Hub + 手机/桌面 Web PWA**
   - 技术栈：`TypeScript` + `Bun`（或 `Node.js` + `tsx`）+ `Hono / Fastify` + `WebSocket` + `SQLite (Drizzle)` + `React (Vite + Tailwind)`。
   - 先跑通：Tailscale `tailscale serve` 访问 → 类飞书极简 Bot 聊天 UI → 主 Bot 意图路由（自动拆新任务并发）→ Git Worktree 隔离执行 CLI Agent → 任务卡片无噪音反馈。
2. **Phase 2：多设备 Tailscale Worker 组网**
   - 把执行模块抽成独立的 `dynamic-worker`（可用 `bun build --compile` 打包成单文件扔到你的 Mac / Windows / Linux 机器上后台常驻）。
   - Hub 统一持有 AI 订阅并下发指令，实现“单机登录订阅，全网自由调度任意设备”。
3. **Phase 3：深度 DIY 个人全栈原型工作台**
   - 在前端集成 Design Tokens + 组件注册表 + 移动端视口预览 + 组件树增删 Diff 视图，打通“先做原型确认 → 再分派全栈编码”的闭环。
4. **Phase 4（完全按需）：极薄原生外壳**
   - 如果未来觉得桌面端需要独立窗口/系统托盘/全局快捷键，或者移动端需要更深度的原生推送/离线体验，再把现有的 React Web 客户端零改动套进 **Tauri v2（薄壳）** 或 **Capacitor** 即可，核心架构一行不用重写。
