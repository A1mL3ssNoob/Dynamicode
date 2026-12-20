# 核心系统架构设计：跨平台拓扑、第三方集成、跨模型交接与高可演进 Bot 编排

> 本文档承接 [01-vision-and-motivation.md](./01-vision-and-motivation.md) 与 [02-architecture-evaluation.md](./02-architecture-evaluation.md)，在确定 **TypeScript 全栈（Daemon-First）** 路线后，针对四个最关键的架构难题给出落地设计：
> 1. Mac mini + Windows 多设备拓扑与跨平台执行抽象；
> 2. 第三方应用集成机制（GitHub 等）；
> 3. 多模型协同的上下文交接（Context Handoff）与精准度/费用评估体系；
> 4. 面向“随时大规模重构”的微内核架构与高可演进 Bot 编排设计。

---

## 〇、最高架构宪法：永远遵循「低耦合、高内聚」

一切模块划分、接口设计、协议演进与代码审查，都以此作为最高判据，且**通过工程工具强制落地，而不只停留在口号**：

- **高内聚（High Cohesion）**：
  - 每个包/模块只聚焦**单一领域职责**并自成闭环：例如 `model-gateway` 只管模型适配、交接打包与计费统计；`worker` 只管本机执行原语；`orchestrator` 只管编排决策；`web` 只管交互渲染。
  - 同一职责的状态、规则、校验逻辑收敛在各自模块内部，杜绝“一个改动要同时改 5 个包”的散弹式修改。
- **低耦合（Low Coupling）**：
  - 模块之间**只通过 `packages/protocol` 暴露的最小强类型契约与事件流通信**，严禁直接读取其他模块的内部实现、私有表结构或共享可变内存状态。
  - 严禁循环依赖与跨层直连（例如 `web` 和 `worker` 永远不可直接 import `orchestrators`）。
  - **自动化守卫**：后续初始化仓库时即引入依赖边界检查（如 `dependency-cruiser` / Lint 边界规则），把“低耦合”写进 CI/本地校验，从工具层面防止架构随迭代腐化。

---

## 一、多设备硬件拓扑与跨平台（macOS + Windows）设计

### 1. 你的实际拓扑映射

```mermaid
flowchart LR
    subgraph Clients["客户端（同一套 React + TS Web/PWA / 可选 Tauri 薄壳）"]
        C1["Mac 客户端"]
        C2["Windows 笔记本"]
        C3["Windows 台式机"]
        C4["手机客户端 (PWA)"]
    end

    subgraph Primary["Mac mini（主力常驻节点 · Hub + Primary Worker）"]
        HUB["Hub 控制面\n单点登录所有 AI 订阅 · SQLite · Bot 编排"]
        W_MAC["Mac Worker\niOS/macOS 构建 · 日常主执行 · 本地 Git Worktree"]
    end

    subgraph OtherWorkers["按需在线的执行节点（Tailscale 自动发现与重连）"]
        W_WIN1["Windows 笔记本 Worker\n本地仓库 / 移动办公调试"]
        W_WIN2["Windows 台式机 Worker\n高性能编译 / GPU / Android 模拟器"]
        W_SRV["可选 Linux 服务器 Worker\n(无服务器时完全不影响运行)"]
    end

    Clients <-->|"Tailscale MagicDNS + HTTPS"| HUB
    HUB --- W_MAC
    HUB <-->|"Tailscale 加密 WebSocket (断线自动重连)"| W_WIN1
    HUB <-->|"Tailscale 加密 WebSocket (断线自动重连)"| W_WIN2
    HUB -.->|"可选挂载"| W_SRV
```

### 2. 从第一天就要处理好的 macOS / Windows 跨平台细节
既然 Hub/主力执行在 Mac mini，而客户端和辅助执行节点涵盖 Windows 笔记本和 Windows 台式机，有 4 个坑必须在 `packages/worker` 抽象层一次性兜住：
1. **节点能力标签（Node Capabilities & Routing）**：每个 Worker 上线时向 Hub 上报自身元信息（`os: macos | windows | linux`、`arch`、`tools: ["xcode", "docker", "gh", "claude", "codex"]`、`repos: [...]`、`online`）。主 Bot 分派任务时可按能力自动路由（例如 iOS 打包自动派给 Mac mini，本地某项目直接派给对应机器），且**不强依赖某台辅助机永远在线**（Windows 笔记本合盖休眠后，Hub 标记节点离线，唤醒后自动重连并同步状态）。
2. **Shell 与 PTY 抽象**：不要在 Hub 拼死 Bash 命令！Worker 暴露结构化原子能力（`fs.read`、`fs.patch`、`git.worktreeCreate`、`git.diff`、`exec.run`、`pty.spawn`），由各平台 Worker 内部适配 macOS（`zsh`/`bash`）与 Windows（PowerShell / Git Bash / ConPTY）。
3. **路径与行尾符归一化**：协议层统一使用 **相对于仓库根目录的 POSIX 路径**（如 `src/app/Home.tsx`），只有 Worker 落盘时才通过 `path.join` 转换为各系统本地路径；Git 配置显式约定 `.gitattributes` 避免 Mac ↔ Windows 产生整文件 CRLF 假 Diff。
4. **“无服务器也能跑，有服务器即插即用”**：Hub 本身就是轻量单进程 + SQLite，默认装在 24 小时低功耗开机的 Mac mini 上；将来如果买了云服务器，既可以只当普通 Worker 接入，也可以通过同步 SQLite + 切换 Tailscale 服务名把 Hub 迁上去，架构零改动。

---

## 二、第三方应用集成架构（以 GitHub 为代表）

要同时拥有“像成熟 ADE 一样顺手地直接在里面提交 GitHub / 提 PR / 查 Issue”，又**绝不重蹈 Orca 臃肿重型的覆辙**，建议采用 **三层解耦集成模型**：

| 层级 | 机制 | 适用场景 | 优点 |
| :--- | :--- | :--- | :--- |
| **L1：本地 CLI 工具直通** | Worker 复用本机已登录 CLI（`gh`、`git`、`docker`、`adb`、`xcrun`） | 提交 Commit、创建 PR、查 CI 状态、打包测试 | 零 OAuth 配置成本，直接复用你本机鉴权，5 分钟可用 |
| **L2：MCP 标准插件总线** | Hub 内置 **MCP Client Host**，外部能力均以标准 MCP Server 接入 | GitHub MCP、Figma、Sentry、Linear、Notion、数据库、自定义工具 | 行业统一标准，想加任何第三方工具都无需改 ADE 核心代码，且可按任务动态挂载（减少上下文 Token 浪费） |
| **L3：原生交互卡片 & Webhook 钩子** | 极薄的 `IntegrationPlugin`（声明事件入口 + 审批卡片 UI） | 高频强交互动作：PR 审阅卡片、一键 Commit & Push、CI 失败自动触发 Bot 修复 | 在类飞书聊天流中拥有原生级操作体验，同时保持核心精简 |

### 关键安全护栏：分级权限闸门（Approval Policy）
Agent 能直接操作 GitHub 很爽，但也必须防止误操作污染主分支，建议把第三方动作分成三级策略（用户可随时在配置里调整）：
- **Level 0（静默自动）**：只读查询（查 Issue、读 PR 评论、看 CI 日志）、在隔离 Worktree 内的本地 `git commit`。
- **Level 1（异步告知）**：推送到独立的 `agent/*` 临时分支、创建 Draft PR（完成后发一张干净的卡片给你，点击即看）。
- **Level 2（强人工审批）**：Merge 到 `main`、Force Push、删除分支/仓库、对外发评论/发版——Bot 暂停该动作并在手机/电脑聊天流弹出一张**「确认执行」卡片**，点一下才真正放行。

---

## 三、多模型上下文交接（Context Handoff）与精准度/费用评估

你指出的场景非常典型：**在同一个任务流中让不同专长模型接力（例如 6.3 Astra 做设计 → Google Neon 做后端 → 再回到 6.3 Astra 调前端交互）**。这是个人 ADE 能否真正发挥“多订阅红利”的分水岭。

### 1. 为什么简单的“切换模型”往往又贵又不准？
- **误区 A（整段对话原样塞给新模型）**：不同模型/CLI 的 tool_call、thinking 块格式互不兼容；直接平铺 50k–100k 的历史工具输出，既**严重稀释新模型注意力**，又在每次切换时触发 **100% Prompt Cache Miss（缓存全失效）**。
- **误区 B（压成一段 300 字纯文本摘要）**：丢失精确文件路径、字段名、已排除的错误路径和设计约束，导致新模型“失忆”或重复踩坑。

### 2. 推荐方案：平台拥有「标准账本」+ 三档交接模式

**铁律：绝不把任何一家供应商的私有会话文件当成唯一数据源。** 由 Hub 的 SQLite 维护平台中立的 **Canonical Context Ledger（标准上下文账本）**，并将所有硬事实尽量落盘到代码/契约文件中（**事实存在文件里，不在聊天记录里**）。

针对不同切换场景，支持 3 种可配置交接模式（默认推荐 **模式 B**）：

#### 模式 A：Full Normalized Replay（全量标准化重放）
- **做法**：将标准账本的近期对话转为目标模型原生消息格式（剔除冗长旧工具日志，仅保留关键输出）。
- **适用**：短对话（<15k Tokens）、同领域临时换模型救急（例如某家限流了）。
- **代价**：切换首轮缓存全失效，长会话下费用与噪音双高。

#### 模式 B：Structured Handoff Packet + Grounded Pointers（结构化交接包 + 事实指针 · **跨领域首选**）
- **做法**：当任务从 **6.3 Astra（设计）** 交接给 **Google Neon（后端）** 时，Hub 生成一份强类型（Zod 校验）、严格控制在 **1.5k–3.5k Tokens** 的 `HandoffPacket`：
  ```ts
  interface HandoffPacket {
    taskGoal: string;                   // 原始用户目标（不可失真）
    currentPhase: string;               // 当前阶段（如：UI原型已定稿，进入后端接口开发）
    completedSummary: string[];         // 已完成事项
    artifacts: Array<{                  // 硬事实指针（精确到文件/Commit，避免靠记忆复述！）
      path: string;
      role: "prototype-spec" | "api-contract" | "design-tokens" | "code" | "diff";
      gitRef?: string;
      note: string;
    }>;
    lockedDecisions: string[];          // 已拍板的约束与决定（新模型严禁推翻）
    failedAttempts: Array<{             // 负向经验（防止新模型重踩同一个坑！）
      approach: string;
      reason: string;
    }>;
    openQuestions: string[];            // 尚待确认点
    nextObjective: string;              // 交给接收模型的明确目标与验收标准
    recentVerbatimTurns: Turn[];        // 原封不动保留最近 2–4 轮用户原话（保微调意图 100% 不丢）
  }
  ```
- **为什么既准又省？**
  - **精准度高**：新模型拿到的是“零噪音的决策契约 + 精确的文件/Git Diff 指针 + 踩坑清单 + 最近用户原话”，需要细节时自己精准读取对应文件即可，不再受前序 60k 无关探索日志干扰。
  - **费用暴降**：相比动辄 60k–100k 的全量重放，切换注入成本直接下降 **85%–95%**！

#### 模式 C：主 Bot 锚定 + 专长子 Agent 隔离执行（**最推荐的日常形态**）
- **做法**：**主 Bot 长期锁定在一个稳定且响应快的模型上**（持续享受高 Prompt Cache 命中率）；遇到设计任务就给 **6.3 Astra** 新开一个干净的子任务上下文（只喂入任务包 + Design Tokens）；设计产出落盘为标准 Spec 文件后，再给 **Google Neon** 新开后端子任务（只喂入 Spec 文件指针 + 后端目录上下文）。
- **本质**：把“单会话内反复来回切模型”转化为 **“稳定主控 + 专长流水线”**，从架构根源消除双向缓存失效和上下文污染！

---

### 3. 精准度与费用如何科学评估？（内建可观测性方案）

不要凭主观体感猜测，建议在 ADE 里直接内建一个轻量的 **Handoff Telemetry（交接观测面板）**：

#### （1）费用与额度评估模型（区分 API 与包月订阅）
在多模型切换下，真正的隐藏成本杀手是 **Prompt Cache 失效罚金（Cache Miss Penalty）**：
- **同模型连续多轮对话**：历史前缀通常命中 **80%–95% 缓存**（API 单价通常低至原价的 10%–25%）。
- **单会话频繁 A → B → A 切换**：如果切到 B 聊了超过 A 的缓存有效期（多数厂商默认 5 分钟，部分提供 1 小时扩展），切回 A 时 **A 的缓存也过期了**，造成**双向全价重算**！
- **两种付费模式的评估重点**：
  - **包月订阅（BYOS，如各类 Pro/Max 订阅）**：直接货币边际成本为 0，核心指标是 **窗口额度燃烧率（Quota Burn Rate）** 与 **首字延迟（TTFT）**——用模式 B/C 压缩交接上下文，能让你在高频并发下极大幅度延缓触发限流。
  - **按量 API 计费**：按以下公式自动记账并展示在任务卡片统计里：
    $$\text{SwitchCost} = \text{PacketGenCost} + (\text{InjectedInputTokens} \times \text{UncachedRate}_B) + \text{CacheEvictionPenalty}_A$$
- **实操省钱红线**：
  - 同一阶段内的连续细调 → **锁在同一模型**，吃满缓存；
  - 跨职能阶段交接（设计 → 后端 → 联调）→ **强制使用模式 B（结构化交接包）或模式 C（子 Agent）**，把单次切换成本控制在几千 Token 以内。

#### （2）精准度评估模型（4 个线上信号 + 1 套离线回放）
在每次模型交接后，ADE 自动统计 4 个可量化指标：
1. **约束遵守率（Constraint Adherence）**：检查接收模型的产出是否违背了 `lockedDecisions` 或 Design Tokens（可通过静态校验/Lint/轻量裁判模型自动打分）。
2. **重复探索与复踩坑率（Redundant Read / Repeat-Failure Rate）**：交接后，如果新模型又去重复读取无关目录、或再次尝试了 `failedAttempts` 里已证伪的方案，自动标红——这是交接包信息缺失的最直接报警信号！
3. **人工纠偏率（Human Correction Rate）**：你本人在模型切换后的前 2 轮对话中，是否不得不发消息纠正（如“不对，刚才定好的字段不是这个”）？在 UI 上给消息加一个轻量标记（或自动识别纠正语气），跑一周真实任务即可准确量化不同交接模板的实战精度。
4. **Canonical Log 离线 A/B 回放**：由于 SQLite 完整保留了不可变的事件流，你随时可以抽取 5–10 个真实历史复杂任务，在隔离 Worktree 里用不同交接策略（模式 A vs 不同版本的模式 B Prompt）重放，直接对比 **一次通过率 × 人工介入次数 × 总 Token/费用**，持续迭代出最稳的交接协议。

---

## 四、支撑“随时大规模重构”的可演进架构与 Bot 编排设计

AI Agent 领域几乎每隔几个月就会出现新范式（单 Bot 路由 → 多角色群聊 → Agent Swarm → 状态机 DAG → 自主后台循环）。如果你想随时**推倒重来整个 Bot 架构、甚至替换底层执行引擎，而不必重写整个 ADE**，核心秘诀只有一条：

> **「把系统严格切分为“极度稳定的微内核底座”与“随时可整块拔插替换的策略大脑”，一切跨边界通信只认强类型契约与不可变事件流。」**

### 1. 哪些必须稳定（底座）vs 哪些随时可变（策略层）

```mermaid
flowchart TD
    subgraph Volatile["可随时推倒重写的策略层（Hot-Swappable）"]
        B1["Bot 编排引擎实现\n今日: 主Bot路由+子Agent\n明日: 多角色飞书群聊 / Swarm / DAG"]
        B2["记忆与上下文策略\n今日: SQLite+HandoffPacket\n明日: 向量记忆 / 知识图谱"]
        B3["第三方与工作流插件\nGitHub / 原型工作台 / 自定义技能"]
    end

    subgraph Kernel["极度稳定的微内核底座（长期不动）"]
        K1["1. 强类型契约层 (packages/protocol)\nZod Schema: Event / Task / Card / Handoff / RPC"]
        K2["2. 不可变事件账本 (Append-Only Event Log)\n记录事实本身，视图/表结构可随时重建投影"]
        K3["3. 模型与执行原语网关 (Model & Worker Gateway)\n只暴露原子能力，完全无视上层 Bot 形态"]
        K4["4. 通用 UI 渲染协议 (Surface & Card Protocol)\n客户端只负责渲染消息与标准卡片，与编排完全解耦"]
    end

    Volatile <-->|"仅通过标准事件与接口交互"| Kernel
```

### 2. 四条保证“大规模重构不伤筋动骨”的工程铁律

#### 铁律一：Bot 编排引擎只是插在事件总线上的一个插件（`OrchestratorEngine`）
不要把 Bot 的状态逻辑写死在 HTTP 路由、前端组件或 Worker 里！定义一个极简的编排引擎契约：
```ts
export interface OrchestratorEngine {
  readonly id: string;           // e.g. "router-bot-v1", "feishu-swarm-v2"
  readonly version: string;

  /** 接收任何外部/内部事件（用户发话、子任务完成、GitHub Webhook、审批通过） */
  onEvent(event: CanonicalEvent, ctx: KernelContext): Promise<void>;
}
```
- `KernelContext` 只给编排引擎提供 **4 组稳定能力**：`emitUI()`（向客户端发消息/任务卡/审批卡）、`dispatchJob()`（给任意模型或任意 Tailscale Worker 派发原子作业）、`contextStore`（读写账本与交接包）、`integrations`（调用 MCP/GitHub）。
- **带来的恐怖灵活性**：
  - 你可以同时在仓库里放 `engines/router-bot-v1` 和 `engines/multi-agent-room-v2`，按频道或项目切换运行、A/B 对比，老架构跑着日常工作，新架构随时重写试验，满意后一键切换，**前端 UI、Tailscale 组网、Mac/Win Worker、GitHub 集成一行代码不用动！**

#### 铁律二：事件溯源（Event Log）+ 可丢弃投影（Projections）
- **为什么传统项目大改架构必崩？** 因为数据库把业务结构焊死了（例如建死了 `sessions` 表，以后想改 `channels -> threads -> missions -> swarm_runs` 全表炸裂）。
- **解法**：所有客观发生的事实（“用户在 T1 发了消息 X”、“Worker W2 在 T2 提交了 Commit Y”、“Astra 在 T3 产出了 Spec Z”）全部按时间追加写入一张极简的 **`events` 账本表**；而聊天列表、任务看板、Bot 记忆视图全部作为 **可随时删掉重建的读模型（Projection Tables）**。
- 将来哪怕把 Bot 架构推翻重构三次，历史事实一比特不丢，换个投影器 1 秒就能在新架构下重建全部上下文！

#### 铁律三：Bot 编排内部再拆成 5 个正交微模块（局部也能独立换血）
即便在某一代 Bot 引擎内部，也不要把所有提示词和逻辑揉成一团，拆成 5 个各司其职的模块：
1. **Ingress & Intent Router（意图路由器）**：识别你的每一句话是“补充当前任务”、“开启全新无关并发任务”、“打断/取消”还是“审批确认”。
2. **Context & Handoff Manager（上下文与交接管家）**：隔离各子任务上下文，并在跨模型切换时自动构建/校验 `HandoffPacket`。
3. **Planner & Node Scheduler（规划与多设备调度器）**：拆解子任务，按领域选择模型（如 Astra / Neon），按设备能力标签选择执行节点（Mac mini / Windows 台式机 / Windows 笔记本）。
4. **Policy & Approval Gate（安全与人类介入闸门）**：管理分级权限，将高危操作或原型定稿拦截为审批卡片。
5. **Egress & Noise Filter（输出投影与降噪器）**：把底层 Worker 吐出的海量终端日志与工具调用折叠消化，**只向主聊天流输出清爽的自然语言回复 + 结构化任务进度卡片**（点开卡片才按需展开细节，彻底告别 Orca 式的工具刷屏）。

#### 铁律四：Monorepo 严格单向依赖（防止代码腐化耦合）
推荐的初始仓库结构（pnpm / Bun Workspace），从目录边界锁死解耦：

```text
d:\Dynamic
├── docs/                          # 架构文档与设计决策记录 (ADR)
├── packages/
│   ├── protocol/                  # 【最稳】Zod 强类型契约：Event / Task / Card / Handoff / RPC
│   ├── kernel/                    # 【稳定】Event Bus、SQLite Event Store、Orchestrator 注册宿主
│   ├── model-gateway/             # 【稳定】多模型 & CLI Harness 统一适配 + Handoff + 费用/精度统计
│   ├── integrations/              # 【插件】MCP Client Host、GitHub 等集成与审批策略
│   └── orchestrators/             # 【易变】可随时并存/推倒重写的 Bot 引擎实现
│       └── router-bot-v1/         # 第一版：主 Bot 路由 + 并发任务隔离 + 无噪音卡片输出
├── apps/
│   ├── hub/                       # 主控守护进程（默认跑在 Mac mini，极薄装配层）
│   ├── worker/                    # 跨平台执行节点（Mac mini / Windows 笔记本 & 台式机 / Linux）
│   └── web/                       # React + TS 统一客户端（Mac / Windows / 手机 PWA，后期可套 Tauri 薄壳）
```

> **核心验收标准**：只要做到 **`apps/web` 和 `apps/worker` 绝对不 import `packages/orchestrators` 里的任何一行代码**（双方只共同依赖 `packages/protocol`），你未来无论把 Bot 架构推翻重构多少次，都不会破坏客户端和多设备组网！
