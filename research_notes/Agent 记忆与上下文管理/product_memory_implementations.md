# Agent 长期记忆产品实现调研（截至 2026-12-21）

说明：所有页面均为 2026-12-21 抓取的官方文档；除非注明，页面本身不显示发布日期（"无日期"）。凡文中写"页面未说明"，指抓取内容中没有该信息，不代表产品没有。本次调用约 33 次，超出建议的 15–25 次上限，Cognee 抓取 404，部分页面只拿到概述。

## 消费级助手：如何决定注入什么

### Takeaway
ChatGPT、Claude、Gemini、Microsoft Copilot 都把记忆拆成"显式保存的条目"和"从聊天历史推断的内容"，用户可开关。官方文档几乎不披露注入机制和条数/容量上限。Claude 是例外：它已从"每 24 小时生成摘要"改为"按主题保存、按需引入"。

### Cited Findings

**ChatGPT**
- 两类记忆：Saved memories（用户要求记住，或 ChatGPT 认为有用而保存）和 Reference chat history（来自过往对话的相关信息）。 — [OpenAI Memory FAQ](https://help.openai.com/en/articles/8590148-memory-faq)（无日期，页面显示"19 天前更新"）
- 注入机制：页面称 ChatGPT"决定哪些可用信息与回复相关"，且只在"可能改善回复时"才查找上下文，并非每次都搜历史；页面未描述技术注入方式。 — 同上
- 容量：页面未给 saved memories 的数值上限；称 chat history"没有单独的存储上限"，且不保留每个细节。 — 同上
- 依赖：关闭 Reference saved memories 会同时关闭 Reference chat history。删除源聊天不会删除 saved memory。 — 同上
- 用户控制：Settings > Personalization > Memory 中可分别开关、编辑、删除；可将来源标为相关/不相关；"Delete and turn off memory"；Temporary chat（Unpersonalized）不产生记忆。关闭 Reference chat history 后，已记住的信息"计划在 30 天内"从 OpenAI 系统删除；已删除的 saved memories 日志最多保留 30 天。 — 同上
- Project 记忆：在受监管工作区（ChatGPT Healthcare、Enterprise Regulated Workspace）有"Project-only memory"，聊天只能引用同一 project 内的对话；该功能依赖 improved memory，而这些环境默认关闭 improved memory。页面没有给出普通账户的 project 记忆细节。 — 同上
- 套餐差异：页面称功能随套餐、地区、平台、工作区设置而异，未列明细。 — 同上

**Claude（claude.ai）**
- 当前方案：按"主题（topic）"在对话中保存，而不是对话结束后写摘要；Claude 自行保存或应用户要求保存；回复时可自动引入相关主题（在 Pro/Max/Ultra 上逐步推出）。 — [Claude Help: chat search and memory](https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-conversations)（无日期）
- 变更标记：每 24 小时合成一次摘要的做法只属于 legacy 记忆；当前方案不使用每日摘要。 — 同上
- 后台整理：Pro/Max/Ultra 上 Claude 定期后台回顾记忆，关联相关条目、合并重复、把过时行移到 History 标题下；删除的行保留最多 30 天，联系支持可在 14 天内恢复。 — 同上
- 记住内容：角色、项目、沟通偏好、技术偏好。健康、政治等敏感话题默认不存（可选择开启）；政府证件号、犯罪记录、金融账号、移民身份等不保存。 — 同上
- Project 范围：每个 project 有独立记忆；project 内使用该 project 记忆加账户级（非 project 聊天）记忆，不使用其他 project 的记忆；新记忆存入该 project；可在 project 页面关闭"Use account memory"。project 内自动记忆检索不适用。聊天搜索限于非 project 聊天或单个 project 的对话。 — 同上
- Incognito：不存入记忆或聊天历史，也不会被搜索。记忆关闭的聊天仍保留在历史中并可搜索，但不向记忆写入。 — 同上
- 用户控制：Settings > Your Claude 中查看、编辑；可在聊天中让 Claude 记住/修改/忘记；可暂停或重置（重置不可撤销）。删除聊天不会删除由它产生的记忆条目；编辑或重置记忆不会移除已在过往聊天中用过的文本。 — 同上
- 可用性：Free/Pro/Max/Ultra 默认开启；Team/Enterprise 由 owner 控制；HIPAA、政府平台、Claude for Teachers 组织默认不开。聊天搜索仅付费套餐。记忆仅在 Cowork 云端运行时共享。 — 同上
- 容量：页面未给出条数或字符上限。 — 同上

**Gemini**
- 过往聊天记忆（Memory）：让 Gemini 从聊天中学习以个性化回复；需年满 18 岁、个人 Google 账号、Keep activity 开启；Live 聊天不可用。 — [Gemini Help: memory of past chats](https://support.google.com/gemini/answer/16598469?hl=en-GB)（页面仅显示 ©2026）
- 控制：设置 > Personal Intelligence 中开关 Memory；在 Gemini Apps activity 中删除聊天；可查看并删除"memory summary"中的信息；可问"Did you use any info from past chats?"。要移除某信息，需删除包含它的所有聊天；删除有短暂延迟。 — 同上
- Personal Intelligence（连接 Google 应用，beta）：仅个人账号，EEA、瑞士、英国、尼日利亚之外的地区在推出；可对单个聊天关闭。 — [Google 搜索摘要中引用的 Gemini 帮助页（WebSearch 结果）](https://support.google.com/gemini/answer/16598406)；我未直接抓取此页，该条来自搜索结果摘要
- 容量与注入方式：页面未说明。 — 同上

**Microsoft Copilot（M365 Copilot Chat）**
- 存储：记忆（saved memories、从聊天历史推断的细节、自定义指令）存放在用户 Exchange 邮箱的隐藏文件夹里（Purview eDiscovery 中为 IPM.Contact 类下的 `CopilotMemory` 文件夹），适用邮箱的安全与合规策略。 — [Microsoft Learn: Manage Copilot personalization and memory](https://learn.microsoft.com/copilot/microsoft-365/copilot-personalization-memory)（页面 updated_at 2026-12-08）
- 状态：标注为 preview（Frontier program），可能变更；有无 Copilot 许可的 Copilot Chat 用户均可用。 — 同上
- 默认：Enhanced personalization 默认开启，管理员可对租户或用户关闭。关闭后用户的 Custom instructions、Saved memories、Chat history 设置也为关闭且不能再开。 — 同上
- 保留：Saved memories 保留到用户在 Settings > Personalization 中删除；删除聊天不删除由它产生的 saved memories。Chat history 细节是动态的，Copilot 可能更新或丢弃旧细节；删除所有含该信息的聊天后 7 天内清除；关闭 Chat history 控制后 30 天内全部删除。Purview 保留策略不适用于 Copilot memory。 — 同上
- 管理：管理员可通过 eDiscovery 和 Graph Explorer 搜索、导出、删除；记忆操作不产生 Purview 审计日志；管理员不能限制写入记忆的信息类型。 — 同上
- 容量与注入：页面未说明。 — 同上

### Inferences
- Claude 的"主题条目 + 后台合并/归档"与 Gemini/ChatGPT 的"推断摘要"属于不同形态，但各家公开文档都没有披露每次注入多少 token。
- 四家都把企业/受监管环境的控制放在组织层（管理员开关、Project-only memory、Purview）。

### Gaps
- ChatGPT 的 saved memories 数值上限与注入格式：FAQ 未提供，未找到其他官方来源。
- ChatGPT"project 记忆"在普通账户中的行为：仅找到受监管工作区的说明。
- Gemini 的套餐差异与容量：抓取页未提及。
- Gemini Personal Intelligence 页面未直接抓取，只有搜索摘要。

## 编码 Agent 与 ADE

### Takeaway
多数产品把"人写的规则文件"（始终注入或按条件注入）和"Agent 自己积累的笔记"分开。常见模式：规则文件是 always-on 或带 glob/描述触发；自动记忆为索引文件加主题文件，只有索引随会话启动注入。部分产品已更名、迁移或弃用（见下文标注）。

### Cited Findings

**Claude Code**
- 两套机制：CLAUDE.md（人写，每次会话加载，范围为项目/用户/组织）和 auto memory（Claude 自己写，按仓库，工作树间共享）。 — [Claude Code: How Claude remembers your project](https://code.claude.com/docs/en/memory)（无日期）
- CLAUDE.md 层级（按加载顺序，从宽到窄）：Managed policy（macOS `/Library/Application Support/ClaudeCode/CLAUDE.md`；Linux/WSL `/etc/claude-code/CLAUDE.md`；Windows `C:\Program Files\ClaudeCode\CLAUDE.md`）→ 用户 `~/.claude/CLAUDE.md` → 项目 `./CLAUDE.md` 或 `./.claude/CLAUDE.md` → 本地 `./CLAUDE.local.md`。所有发现的文件拼接而非覆盖；离工作目录越近越靠后；子目录中的 CLAUDE.md 在 Claude 读/写/改该子目录文件时按需加载。 — 同上
- 大小：建议每个 CLAUDE.md 少于 200 行；`@path` 导入不减少上下文成本；超过 4 MiB 的 CLAUDE.md 会被跳过；路径作用域规则（`.claude/rules/`）只在处理匹配文件时加载。 — 同上
- AGENTS.md：Claude 可读取仓库的 AGENTS.md 作为项目指令。 — 同上
- Auto memory：默认在本地会话开启；可用 `/memory` 开关（写入 `~/.claude/settings.json` 的 `autoMemoryEnabled`），或设环境变量 `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`。Claude 保存四类笔记（类型写在 frontmatter 的 `type` 字段）。 — 同上
- 存储：`~/.claude/projects/<project>/memory/`，`<project>` 由 git 仓库推导，同仓库所有工作树和子目录共享；可用 `autoMemoryDirectory` 改位置。目录含 `MEMORY.md`（索引，每条一行）和每条记忆一个主题文件。会话记录按 `cleanupPeriodDays` 清理，但记忆文件不在清理范围内。 — 同上
- 注入：会话启动时加载 `MEMORY.md` 的前 200 行或 25KB（先到为准）；主题文件按需由 Claude 读取。写入后若接近上限，Claude Code 提示 Claude 精简；超限时写入仍成功，但返回要求重写索引的错误，因为超出部分在下次加载时被丢弃。 — 同上
- 可见性：纯 markdown，可随时编辑或删除；`/memory` 列出各层 CLAUDE.md 和记忆文件；界面显示"Saved N memories"/"Recalled N memories"。用户说"记住…"时存入 auto memory，要写入 CLAUDE.md 需明确指示。 — 同上
- 子 agent 可维护自己的 auto memory。 — 同上
- 自管环境：Claude Tag 之外的 self-hosted environment 会话默认关闭 auto memory。 — 同上
- API Memory tool：类型 `memory_20250818`，客户端实现；Claude 通过 `view`、`create`、`str_replace`、`insert`、`delete`、`rename` 六个命令操作 `/memories` 目录，由应用在自己的存储上执行；启用后 API 自动在系统提示里加入"始终先查看 memory 目录"的协议；`view` 对超过 16,000 字符的文本视图截断；文件超过 999,999 行应报错；应用需自行做路径穿越防护、大小限制和过期清理。页面把它描述为 stable，支持 Claude 4 及之后的模型，ZDR 与 HIPAA 可用；可与 context editing、compaction 配合。 — [Memory tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)（无日期；页面使用 anthropic-version 2026-10-21）

**OpenAI Codex**
- AGENTS.md：全局 `~/.codex/AGENTS.md`（或 `$CODEX_HOME`），存在 `AGENTS.override.md` 时优先；项目从根（通常 Git 根）向下到当前目录，每个目录最多取一个文件（顺序：`AGENTS.override.md`、`AGENTS.md`、`project_doc_fallback_filenames`）；根在前拼接，离工作目录近的在后；合并大小默认上限 32 KiB（`project_doc_max_bytes`）；每次运行构建一次。 — [Codex AGENTS.md guide](https://learn.chatgpt.com/docs/agent-configuration/agents-md)（原 developers.openai.com 地址 308 重定向至此域名；无日期）
- Memories（自动生成）：默认关闭，经 Settings > Personalization > Enable Codex memories 或 `config.toml` 的 `[features] memories = true` 开启。从符合条件的历史聊天中按聊天提取，再做全局 consolidation；后台运行，聊天空闲足够久后才处理；跳过活跃或过短的会话，生成字段中的 secrets 会被脱敏。 — [Codex Memories](https://learn.chatgpt.com/docs/customization/memories?surface=app)（无日期）
- 存储：`$CODEX_HOME/memories/`（旧）与 `$CODEX_HOME/memories_v2/`（新）；新配置默认用 v2，已有 `memories/` 则 CLI 继续用旧的；桌面应用两个目录都检查，迁移期间可读旧写双份。可用 `memories.version` 显式选择。 — 同上（变更标记：存储格式处于 v1→v2 迁移）
- 控制键：`memories.use_memories`（是否注入）、`memories.generate_memories`（新聊天是否可作为输入）、`memories.disable_on_external_context`（含 MCP/网页搜索的聊天不参与；旧键 `memories.no_memories_if_mcp_or_web_search` 仍被接受）、`memories.extract_model`、`memories.consolidation_model`、`memories.min_rate_limit_remaining_percent`；会话内用 `/memories` 控制当前聊天是否使用/生成记忆；"Delete Codex memories"重置所选机器的存储。 — 同上
- 范围：按机器/Codex 主机，IDE 扩展使用所连主机的存储。文件被称为"generated state"，页面不建议手工编辑。 — 同上
- 注入格式和大小上限：页面未说明。 — 同上
- Computer History：macOS 桌面功能，把允许的应用和网站上的活动变成记忆和时间线，供 ChatGPT 与 Codex 引用。 — 同上

**Cursor**
- 我无法验证 Cursor 的规则与 Memories 现状：`cursor.com/docs/context/rules` 被 308 重定向到 `docs.grok.com/build/agents-window/rules`，该页标题产品为 Grok Build，页面内容描述的规则体系包含项目规则、User rules、Team rules、AGENTS.md。重定向原因未找到解释。该页的事实如下：项目规则放在 `.cursor/rules/`（`.mdc`，Agents Window），有四种激活方式（始终、按描述智能应用、按文件模式、手动 @）；Team rules 在 Team/Enterprise 套餐由管理员在 dashboard 管理且可强制；AGENTS.md 支持嵌套，更具体的优先；建议每条规则少于 500 行，未设硬上限；页面不提 Memories 功能。 — [docs.grok.com rules](https://docs.grok.com/build/agents-window/rules)（无日期）
- 提示：以上是 Grok Build 页面，不能直接当作 Cursor 官方文档。

**Windsurf**
- 我没有取到 Memories 的内容：`docs.windsurf.com/windsurf/cascade/memories` 被 308 重定向到 `docs.devin.ai/desktop/cascade/memories`，该页只描述 Rules。 — [docs.devin.ai Cascade page](https://docs.devin.ai/desktop/cascade/memories)（无日期）
- Rules：项目规则放 `.devin/rules/*.md`，全局规则 `~/.devin/rules/*.md` 或 `~/.devin/global_rules.md`；旧的 `.windsurf/rules/*.md`、`.windsurf/global_rules.md`、`.windsurfrules` 默认被导入；激活方式 `always_on`、`glob`、`model_decision`、`manual`；AGENTS.md、`AGENTS.local.md`、`AGENT.md` 作为 always-on 规则，在根目录与到当前目录之间的每个目录读取。 — 同上（变更标记：路径与文档域名已迁移到 `.devin`）

**Devin**
- Knowledge：页面声明已 deprecated，将在后续更新中移除，现有条目正逐步自动迁移到 Plugins 里的 Skills，页面未给日期。 — [Devin Knowledge](https://docs.devin.ai/product-guides/knowledge)（无日期；变更标记：弃用中）
- 创建：Settings → Resources → Knowledge 手动创建，每条需要触发描述和几句话的内容，可加 `!` 开头的宏（组织内唯一）；Devin 还会根据聊天反馈提出 Knowledge 建议，用户可编辑、忽略、重新生成或接受对已有条目的更新。 — 同上
- 检索：当前工作匹配触发描述时才检索，不是一次全部加载；可固定到某个仓库（该仓库内始终使用）、所有仓库，或不绑定（仅相关时检索）。Devin 会读取条目的完整内容。 — 同上
- 范围：组织级；主组织可显示企业级知识，条目可提升为企业范围。 — 同上
- 限制：页面没有数值上限，只建议条目小而单一。页面不涉及 Devin Memory 或 Playbooks。 — 同上

**GitHub Copilot**
- Copilot Memory 两类：仓库级事实（约定、构建和测试命令、项目规则，与协作者共享）和用户级偏好（跨仓库跟随用户）。 — [GitHub Docs: Copilot Memory](https://docs.github.com/en/copilot/concepts/agents/copilot-memory)（无日期）
- 写入：Copilot 在工作中自动创建；用户可通过表述偏好、让它记住、或用 Copilot CLI 批量导入来影响；不能在 GitHub.com 上直接创建或编辑单条记忆。 — 同上
- 范围：仓库事实只用于同一仓库，不在组织内跨仓库汇集，fork 不复制。 — 同上
- 过期与验证：默认 90 天（不是 28 天）；Copilot 投票支持（upvote）时重置，仅被检索不重置；企业/组织 owner 可把仓库事实过期设为 7–180 天；用户偏好始终用默认值。仓库事实带引用，Copilot 对照当前分支校验，能验证的上调，错误或过时的下调；下调超过阈值后不再使用，闲置一段时间后删除。页面提醒这是 Copilot 的判断，必须遵守的规则应使用自定义指令。 — 同上
- 启用：Pro/Pro+/Max 用户级偏好默认开启可退出；Business/Enterprise 的用户级偏好需组织或企业 owner 启用策略；仓库事实默认允许，除非被限制。 — 同上
- 可见性：仓库事实由有写权限的用户在仓库设置中查看和删除；用户偏好在个人设置中查看和删除，Business/Enterprise 的 owner 也可查看、导出、删除。 — 同上
- 自定义指令（custom instructions）的细节：页面未覆盖，本次未抓取。

**Gemini CLI**
- GEMINI.md 加载顺序：全局 `~/.gemini/GEMINI.md`；工作区目录及其父目录中的 GEMINI.md；工具访问文件或目录时即时扫描该位置及其祖先目录（到受信任根）。拼接后随每个提示发送；页脚显示已加载的上下文文件数。 — [Gemini CLI GEMINI.md docs](https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/gemini-md.md)（无日期）
- `/memory show` 显示完整拼接内容；`/memory reload` 重新扫描；用 `@file.md` 导入；文件名可通过 `context.fileName` 配置；页面未设上限。 — 同上
- `save_memory` 工具：页面只说它用于保存持久记忆，并链接到 `../tools/memory.md`；保存位置未在抓取页中给出，我没有核实。 — 同上

**Cline**
- Memory Bank 不是内置功能，是通过自定义指令（如 `.clinerules/memory-bank.md`）实现的文档方法：六个文件 `projectbrief.md`、`productContext.md`、`activeContext.md`、`systemPatterns.md`、`techContext.md`、`progress.md`；指令要求每个任务开始时读取全部文件；"initialize memory bank"、"update memory bank"等是指令中定义的短语，不是内置命令。 — [Cline Memory Bank docs](https://docs.cline.bot/features/memory-bank)（无日期）

**Kiro**
- Steering 文件：工作区 `.kiro/steering/`，全局 `~/.kiro/steering/`（冲突时工作区优先），团队可通过 MDM 或组策略分发。 — [Kiro Steering](https://kiro.dev/docs/steering/)（无日期）
- 引入模式（YAML frontmatter）：`always`（默认）、`fileMatch`、`manual`（`#name` 或斜杠命令）、`auto`（按 description 匹配）；CLI V3 支持四种，V1/V2 仅自动加载 `always`。基础文件 `product.md`、`tech.md`、`structure.md`。AGENTS.md 始终被包含。 — 同上
- 限制：IDE 对单个 always 文件超过 40,000 字符、或所有 always 文件合计超过 100,000 字符时发出警告（仅警告），可用 `kiroAgent.steering.sizeWarnings` 关闭。 — 同上
- 自定义 agent 默认不包含 steering，需在 `resources` 中添加。 — 同上

### Inferences
- "始终注入 vs 按需检索"的区分在各产品里以激活模式体现：Claude Code 的 MEMORY.md 索引（启动注入）与主题文件（按需读取）；Windsurf、Kiro 的 always/glob/description/manual；Devin 的触发匹配。
- Cursor 与 Windsurf 的"Memories"功能现状在本次来源中无法确认。

### Gaps
- Cursor 官方文档与 Memories 状态：重定向到 Grok Build 页面，未找到 Cursor 自己的页面。
- Windsurf Memories（自动生成、credit 成本、存储位置）：目标页面只讲 Rules。
- Gemini CLI `save_memory` 的保存位置与格式：未取到 `tools/memory.md`。
- Codex 记忆的注入大小：官方页未说明。
- GitHub Copilot custom instructions 的文件与大小限制：未抓取。
- Claude Code 当前版本中 auto memory 四种 type 的名称：docs 页面内容被截断读取，未核实具体名称。

## 记忆基础设施

### Takeaway
基础设施分为：始终在上下文中的块（Letta memory blocks）、提取后向量/图检索（Mem0、Zep、Supermemory）、按命名空间存取的 store（LangMem/LangGraph）、会话历史持久化（OpenAI Agents SDK）、托管的会话→记忆生成服务（Vertex AI Memory Bank）。公开页面大多不给检索预算（top_k、token 数）。

### Cited Findings

**Letta**
- Memory blocks 是上下文窗口中始终可见的结构化片段，无需检索，以类 XML 格式前置到提示；每个 block 有 `label`、`description`、`value`、`limit`（字符上限）；可设 `read_only`；可创建后通过 `block_ids` 附加到多个 agent 以共享；设置 `value` 会替换全部内容，并发写入时最后写入者生效。聊天应用推荐 `human` 和 `persona` 两个 block。 — [Letta memory blocks](https://docs.letta.com/guides/core-concepts/memory/memory-blocks)（无日期）
- Archival memory、recall、sleep-time agents、git-based memory：该页未说明（该页只链接到单独页面）。

**Mem0**
- 平台流程：Add（发送消息）→ 提取并存储（"提炼为事实"，并链接实体）→ Recall（只返回最相关的记忆）；托管向量库与 reranker。 — [Mem0 Platform overview](https://docs.mem0.ai/platform/overview)（无日期）
- `add` 默认 `infer=True`：LLM 提取事实、决定或偏好；`infer=False` 原样存储。平台上新记忆是追加，"不覆盖或删除已有记忆"（页面称 Platform 是 ADD-only）；混用两种模式可能把同一事实存两次。添加是异步的，返回 `PENDING` 和 `event_id`，需轮询 `GET /v1/event/{event_id}/`。 — [Mem0 add docs](https://docs.mem0.ai/core-concepts/memory-operations/add)（无日期）
- 作用域参数：`user_id`、`agent_id`、`app_id`、`run_id`；平台上同 `user_id`（和 `run_id`）的先前消息自动作为提取上下文；可加 `metadata` 过滤。`expiration_date`（YYYY-MM-DD）使记忆在 `search` 和 `get_all` 中隐藏（除非 `show_expired`）。 — 同上
- 限制：平台为"每个工作区的托管配额"，无数字；`top_k` 默认值和阈值页面未给出。 — 同上
- OpenMemory：本次未取到任何来源，见 Gaps。

**Zep**
- Temporal Context Graph：表示事实、关系及其随时间的变化；User graph 存单个应用用户的上下文；Context block 是从用户图组装的字符串；`thread.get_context` 是高层检索方法；新数据使旧事实失效时，失效时间存在该事实的边上。当前默认版本 v4。 — [Zep concepts](https://help.getzep.com/concepts)（无日期）
- 消息/episode 大小限制、检索延迟：该页未给出。页面也没有提到 Graphiti。

**LangMem / LangGraph store**
- 记忆类型：semantic（collection 或 profile）、episodic、procedural（以提示规则形式存储并细化）。collection 为多条记录运行时检索；profile 是单个就地更新的文档，便于展示给用户手工编辑。 — [LangMem conceptual guide](https://langchain-ai.github.io/langmem/concepts/conceptual_guide/)（无日期）
- 写入时机：hot path（对话中，更新即时但增加延迟）与 background（对话后或空闲后，无延迟）。 — 同上
- 存储：层级命名空间（如组织/用户/应用），支持模板变量从 `RunnableConfig` 填充；集成 LangGraph `BaseStore`（按 key 获取、语义搜索、元数据过滤）；`create_prompt_optimizer` 根据对话数据更新提示规则。 — 同上
- 检索条数预算：该页未说明。

**Supermemory**
- 语义图而非 blob 存储；每个实体（用户、文档、项目、组织）是一个 `namespace`（页面称 v3/v4 称作 container tag）；每个 namespace 自动构建用户 profile（静态与动态上下文），可直接放入提示；同一 namespace 下 memory、profile、SuperRAG 共用一个池；接入面有 API、MCP、插件、SMFS、connectors；可托管或自托管为单个二进制。 — [Supermemory intro](https://supermemory.ai/docs/intro)（无日期）
- API 签名、profile 端点、限流：页面未给出。

**OpenAI Agents SDK sessions**
- 会话类型：`SQLiteSession`（默认）、`AsyncSQLiteSession`、`RedisSession`、`SQLAlchemySession`、`OpenAIConversationsSession`（服务端存储）、`OpenAIResponsesCompactionSession`（用 `responses.compact` 压缩，模式 `auto`/`previous_response_id`/`input`）、`EncryptedSession`（加密加可选 TTL）。 — [Agents SDK Sessions](https://openai.github.io/openai-agents-python/sessions/)（无日期）
- 注入：每次运行前 `get_items` 取历史并前置到新输入；运行后保存用户输入、助手回复、工具调用与输出。`RunConfig.session_input_callback` 控制历史与新输入如何合并。 — 同上
- 预算：`SessionSettings(limit=N)` 取最近 N 项；两者都没设则取全部历史；限制可能切断一个 turn，导致缺少 reasoning item 时 Responses API 调用失败。 — 同上
- 页面说明它处理的是会话历史持久化，不是跨对话的语义长期记忆。 — 同上

**Google ADK / Vertex AI Memory Bank**
- Memory Bank 用生成式模型从 session 生成记忆，存储并检索，用于个性化（长期用户偏好和事实）；ML 处理在所用模型端点的区域内；支持 VPC Service Controls、CMEK（regional/multi-regional，不支持 `global`）、数据驻留、HIPAA、Access Transparency。 — [Memory Bank overview](https://docs.cloud.google.com/agent-builder/agent-engine/memory-bank/overview)（无日期）
- 作用域键、检索方式、TTL、条数/大小限制、GA/preview 状态、ADK 的 PreloadMemoryTool/LoadMemoryTool：该页未说明（页面只列出子页面标题：generate memories、ingest events、memory profiles、fetch memories、inspect memory revisions、IAM Conditions）。

**Cognee**
- 抓取 `docs.cognee.ai/core-concepts/main-operations/overview` 返回 404，没有取得任何 Cognee 来源。

### Inferences
- 唯一在本次来源中明确"始终注入、有字符上限"的基础设施是 Letta memory blocks；其他的预算要靠调用方设定检索参数（如 SessionSettings.limit）。

### Gaps
- Mem0 的 OpenMemory、graph memory、`top_k` 默认值。
- Zep 的 Graphiti、`thread.get_user_context`、消息和 episode 大小上限、延迟数字。
- LangMem 与 LangGraph store 的检索条数默认值。
- Supermemory 的 API 与 profile 端点、配额。
- Cognee：全部（404）。
- Vertex AI Memory Bank 的 TTL、数量/大小限制、consolidation 细节与 ADK 工具。
- Letta archival memory、sleep-time agents、MemFS。

## 记忆大小/数量上限、整理/清理、系统提示中的"记忆摘要块"

### Takeaway
本次来源中，有明确数值的限制只有：Claude Code（MEMORY.md 200 行/25KB、CLAUDE.md 4 MiB 跳过、建议 200 行）、Codex（AGENTS.md 32 KiB）、Kiro（40,000/100,000 字符警告）、Copilot Memory（90 天，7–180 天可调）、Letta（block 字符 limit）、memory tool（16,000 字符视图截断）。消费级助手没有公开条数上限。

### Cited Findings
- 整理/合并：Claude 的后台回顾（关联、合并重复、过时行移到 History，30 天保留，14 天内可恢复）— [Claude Help](https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-conversations)；Codex 的全局 consolidation — [Codex Memories](https://learn.chatgpt.com/docs/customization/memories?surface=app)；Copilot 的引用校验与投票 — [GitHub Docs](https://docs.github.com/en/copilot/concepts/agents/copilot-memory)；Zep 的事实失效时间 — [Zep concepts](https://help.getzep.com/concepts)；Claude Code 在 MEMORY.md 逼近上限时提示精简 — [Claude Code memory](https://code.claude.com/docs/en/memory)。
- 过期/清理：Copilot 默认 90 天；Mem0 `expiration_date`；Agents SDK `EncryptedSession` 的 TTL；Copilot Chat 历史细节 30 天/7 天删除规则（见上）。
- "摘要块"：Gemini 的 memory summary（用户可查看并删除）— [Gemini Help](https://support.google.com/gemini/answer/16598469?hl=en-GB)；Claude 的每 24 小时摘要已被替换（legacy）— [Claude Help](https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-conversations)；Zep 的 context block — [Zep concepts](https://help.getzep.com/concepts)；Letta 的 memory blocks — [Letta docs](https://docs.letta.com/guides/core-concepts/memory/memory-blocks)；Supermemory 用户 profile — [Supermemory intro](https://supermemory.ai/docs/intro)。

### Inferences
- 无。

### Gaps
- ChatGPT、Gemini、Copilot 的条数上限，以及每次注入的 token 预算，官方来源均未披露。
