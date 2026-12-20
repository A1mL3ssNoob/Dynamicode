# Agent 会话内上下文管理（In-session Context Management）

调研日期：2026-12-21。以下只记录来源自身的说法，不含建议。第三方二手来源已标注。

## 1. 产品如何实现 compaction / summarization，保留与丢弃什么

### Takeaway
各家做法分两类：有损的 LLM summary（Claude Code、Codex、Gemini CLI、ADK、Cursor）和按规则清除或外置（tool result clearing、写入文件）。Anthropic 与 OpenAI 都已把 compaction 做成服务端 API 功能。Cursor 与 Manus 强调"摘要之外保留可回溯的原文引用"。

### Cited Findings
**Claude Code / Anthropic 工程博客（2025-09-29）**
- Compaction 是"第一个提升长期连贯性的杠杆"。接近上限时让模型总结历史并开新窗口。Claude Code 保留架构决策、未解决 bug、实现细节，丢弃冗余的 tool output 与消息。压缩后继续使用摘要加最近访问的 5 个文件。调参建议先最大化 recall，再提高 precision。 — [Anthropic: Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- Tool result clearing 是"最轻量"的 compaction：深处历史里的原始 tool result 通常不再需要。 — 同上
- Structured note-taking：agent 把笔记写到窗口外（NOTES.md、to-do），之后读回。该文称 memory tool 随 Sonnet 4.5 进入 public beta。Claude 玩 Pokémon 的例子里，agent 在 1,234 步后仍靠笔记续接。 — 同上
- Claude Code auto-compact 的具体阈值：第三方来源互相矛盾。一说 200K 窗口保留约 33K buffer，约 150K 触发；另一说是 13K buffer 加 20K 摘要预留。可用 `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` 提前触发。这些都是博客、issue 或逆向笔记，不是官方文档。 — [GitHub issue #28728](https://github.com/anthropics/claude-code/issues/28728)；[DEV: How Claude Code manages infinite conversations](https://dev.to/oldeucryptoboi/how-claude-code-manages-infinite-conversations-in-a-finite-context-window-4ld0)；[Geeky Gadgets](https://www.geeky-gadgets.com/claude-code-auto-compact-threshold/)

**Anthropic API：context editing（beta 头 `context-management-2025-06-27`）**
- `clear_tool_uses_20250919`（服务端）：默认 `trigger` 为 100,000 input_tokens，`keep` 为最近 3 个 tool use/result 对，先清最旧的并替换为占位文本。可选项有 `clear_at_least`、`exclude_tools`、`clear_tool_inputs`（默认 false）。 — [Context editing docs](https://platform.claude.com/docs/en/build-with-claude/context-editing)
- `clear_thinking_20251015`：写了策略但没写 `keep` 时，默认只保留最近 1 个 thinking turn。 — 同上
- 清除 tool result 会使缓存前缀失效，文档建议用 `clear_at_least` 保证值得付 cache write 成本。保留 thinking 则保持缓存命中。 — 同上
- 服务端编辑发生在 prompt 到达模型之前，应用侧保留完整历史。`count_tokens` 返回编辑后的 `input_tokens` 和 `original_input_tokens`。 — 同上
- 文档称大多数场景以服务端 compaction 为主策略，context editing 用于需要更细控制的场景。也可与 `memory_20250818` 配合：接近阈值时 API 提醒 Claude 先存档。 — 同上

**Anthropic API：server-side compaction（beta 头 `compact-2026-01-12`，edit 类型 `compact_20260112`）**
- 默认 trigger 为 150,000 input_tokens，最小值 50,000。摘要写入 `compaction` block，API 忽略该 block 之前的全部内容。 — [Compaction at a token threshold](https://platform.claude.com/docs/en/build-with-claude/compaction-threshold)
- 默认 prompt 要求写下"状态、下一步、learnings"，并包在 `<summary>` 里。自定义 `instructions` 会完全替换默认 prompt。在 Fable/Mythos/Opus 5.5/Sonnet 5.5/Haiku 5.5 上，自定义 prompt 只总结可见对话，仅存在于早期 thinking 的细节会丢失。 — 同上
- 计费：compaction 多一个 sampling 步骤，顶层 usage 不含它，要累加 `usage.iterations`。文档示例中一次 compaction 的输入为 180,000 tokens、输出 3,500。 — 同上
- 另有 on-demand compaction（beta 头 `compact-2026-09-04`），可保留最近若干 turn 原文，也可后台运行。 — [Compaction overview](https://platform.claude.com/docs/en/build-with-claude/compaction)
- 在 compaction block 上设 `cache_control`，并在 system prompt 末尾设断点，则 compaction 后只需为新摘要写缓存。 — [Compaction at a token threshold](https://platform.claude.com/docs/en/build-with-claude/compaction-threshold)

**OpenAI Responses API compaction**
- 服务端自动：在 `/responses` 里设 `context_management=[{"type":"compaction","compact_threshold":200000}]`，超阈值后服务端压缩，流中输出 `compaction` item。另有独立端点 `POST /responses/compact`，以及在 input 末尾加 `compaction_trigger` 的显式触发。 — [OpenAI compaction guide](https://developers.openai.com/api/docs/guides/compaction)
- compaction item 是加密且不透明的，"携带关键先前状态与推理"。用 stateless 链式输入时，可丢弃最近一个 compaction item 之前的内容。自动压缩后会补发一条 `configuration_update`。developer 工具声明（`additional_tools`）在自动压缩中存于加密 item 内，显式触发和独立压缩则不保存。 — 同上

**OpenAI Codex CLI（本地路径，仅第三方来源，官方文档中未找到）**
- 第三方描述：把摘要 prompt 作为 user message 追加，模型回复作为带前缀的 user-role 摘要。最近的 user message 保留到 `COMPACT_USER_MESSAGE_MAX_TOKENS = 20_000` 预算，从最新往回填。多次压缩时旧摘要被排除，只留最新一份。可用 `compact_prompt` 自定义。该检索回复称，gist 引用的源码行号未能对照 openai/codex 仓库核实。 — [Codex CLI context compaction (third party)](https://codex.danielvaughan.com/2026/03/31/codex-cli-context-compaction-architecture/)；[gist](https://gist.github.com/sam-saffron-jarvis/30403c1bc5682bf9f69fa00933aad815)；[smartscope 对比](https://smartscope.blog/en/blog/claude-code-codex-compact-comparison/)

**Cursor**
- 长的 shell/MCP 输出写入文件而不是截断，agent 用 `tail` 查看，据称因此减少了不必要的 summarization。 — [Cursor: Dynamic context discovery](https://cursor.com/blog/dynamic-context-discovery)
- summarization 时 agent 拿到 chat history 文件的引用，摘要缺细节时可搜索历史找回。文章称 summarization 是有损的。 — 同上
- MCP 工具描述同步到文件夹，静态上下文只放工具名。A/B 测试中，调用了 MCP 工具的运行总 token 减少 46.9%（统计显著，随 MCP 数量变化）。 — 同上

**Manus（2025 年）**
- KV-cache 命中率是"生产阶段 agent 最重要的单一指标"。Claude Sonnet 示例中缓存输入 0.30 USD/MTok，未缓存 3 USD/MTok，差 10 倍。平均输入输出 token 比约 100:1。 — [Manus: Context Engineering lessons](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- 文件系统被当作"终极上下文"。压缩设计为可恢复：丢网页正文但留 URL，丢文档但留沙箱路径。 — 同上
- 平均约 50 次 tool call/任务，持续改写 todo.md，把全局计划推到上下文末尾（recitation）。 — 同上
- 保留失败动作与错误观察，让模型更新判断。不动态删工具，而是在解码时 mask logits，因为删工具会使 KV-cache 失效。 — 同上

**Devin / Cognition（2025-06-12）**
- 原则是"共享上下文，共享完整 agent trace，而不只是单条消息"。对长时程任务，建议加一个专门模型把历史压缩为关键细节、事件和决策。作者称这很难做好，并称 Cognition 已微调过较小模型做此事。文章没有基准数字。 — [Cognition: Don't Build Multi-Agents](https://cognition.com/blog/dont-build-multi-agents)

**Google ADK（Google Developers Blog）**
- 把"上下文"定义为对有状态系统的"编译视图"，分四层：working context、session、memory、artifacts。 — [Google: context-aware multi-agent framework](https://developers.googleblog.com/architecting-efficient-context-aware-multi-agent-framework-for-production/)
- compaction 按可配置阈值触发（文中示例为 invocation 次数），LLM 对旧事件做滑动窗口摘要，作为带 "compaction" action 的新事件写回 session。artifact 默认只显示名称和摘要，需用 `LoadArtifactsTool` 加载原文。文章没有给出具体 token 阈值或实测数据。 — 同上

### Inferences
- 各家共同点：原始数据留在窗口外（文件、session log、artifact），窗口内放摘要加指针。

### Gaps
- Claude Code auto-compact 的官方阈值和保留清单：没找到官方文档，只有互相矛盾的第三方来源。
- Gemini CLI `/compress`：GitHub 文档 URL 返回 404，没有取得可引用的数据。
- Devin 自身的 compaction 实现细节：只有上述原则性博客，没有机制数据。
- Cursor summarization 的具体保留项：文章未列出。

## 2. arXiv：摘要压缩、observation masking、递归摘要的成本与精度

### Takeaway
JetBrains 的实验报告称，简单的 observation masking 与 LLM summarization 解决率相当，成本约为 raw agent 的一半。ACON 报告峰值 token 降低 26–54%。递归摘要方面本次调研没有取得一手数据。

### Cited Findings
- "The Complexity Trap"（JetBrains Research，arXiv 2508.21433，v3 为 2025-10，NeurIPS 2025 workshop）：在 SWE-agent、SWE-bench Verified、5 种模型配置下比较。masking 使成本约减半，解决率与 LLM summarization 持平或略高。Qwen3-Coder 480B 上 raw 53.8% 对 masking 54.8%。observation 约占一个 SWE-agent turn 的 84% token。混合方法比纯 masking 再降 7%，比纯 summarization 再降 11%。作者称在 OpenHands 上有初步泛化迹象，但证据较弱。 — [arXiv 2508.21433](https://arxiv.org/abs/2508.21433)（数字来自搜索结果摘要，未打开全文核对）
- ACON（arXiv 2510.00615）：在 AppWorld、OfficeBench、Multi-objective QA 上峰值 token 降低 26–54%，任务成功率优于现有压缩基线，较小模型最高提升 46%。 — [arXiv 2510.00615](https://arxiv.org/abs/2510.00615)

### Inferences
- 两篇论文都以 token 成本和任务成功率为指标，场景分别是 SWE-bench 与 AppWorld 类任务。

### Gaps
- 递归摘要（recursive summarization）和 summary 信息损失的定量论文：预算内未检索，无数据。
- ACON 摘要未说明是否保持无损精度，只说优于基线。

## 3. Orchestrator–worker 的上下文传递与损失

### Takeaway
Anthropic 的 multi-agent 系统让 lead agent 给每个 subagent 一份简报，子 agent 返回浓缩结果，代价是总 token 约为 chat 的 15 倍。OpenAI Agents SDK 的 handoff 默认传完整历史。ADK 的 agent-as-tool 不传历史。

### Cited Findings
- 单 agent 约为 chat 的 4 倍 token，multi-agent 约 15 倍。Opus 4 lead 加 Sonnet 4 subagents 在内部研究评测上比单 agent Opus 4 高 90.2%。 — [Anthropic: multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)
- 每个 subagent 收到目标、输出格式、工具/来源指引和任务边界。指令过短（如"research the semiconductor shortage"）会导致重复搜索或误解任务。lead agent 在上下文超过 200,000 tokens 前把计划存入 Memory。subagent 可把结果存外部系统，只回传轻量引用，以减少信息损失和 token 开销。 — 同上
- subagent 可能用数万 token 探索，返回常为 1,000–2,000 token 的摘要。 — [Anthropic: Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- OpenAI Agents SDK：handoff 默认让接收方拿到完整历史。`input_filter` 可改写。`nest_handoff_history` 为 opt-in beta，默认关闭，会把历史折叠成 `<CONVERSATION HISTORY>` 包裹的摘要。`remove_all_tools` 去掉结构化 tool item，但不清理已复制进普通消息或摘要的内容。服务端管理的会话不支持 handoff input filter。 — [OpenAI Agents SDK handoffs](https://openai.github.io/openai-agents-python/handoffs/)
- ADK：agent-as-tool 的被调方只拿聚焦 prompt 和所需 artifact，无历史。Agent transfer 继承 session 视图。`include_contents` 默认传调用方完整上下文，设 `none` 则不传历史。transfer 时把之前的 assistant 消息改写成叙述性上下文。 — [Google ADK blog](https://developers.googleblog.com/architecting-efficient-context-aware-multi-agent-framework-for-production/)
- Cognition 对 Claude Code subagent 的观察（截至 2025-06）：subagent 不与主 agent 并行，通常只回答窄问题，因缺少主 agent 上下文而无法写代码。价值在于把调查性工作挡在主 agent 历史之外。 — [Cognition](https://cognition.com/blog/dont-build-multi-agents)

### Inferences
- 两种传递立场并存：Anthropic 与 ADK 倾向"简报加浓缩回传"，Cognition 主张共享完整 trace。

### Gaps
- LangGraph：文档页只返回 "Redirecting..."，没有可引用内容。
- subagent 传递中具体丢失了什么的量化测量：未找到。

## 4. Prompt caching 跨厂商（前缀要求、TTL、折扣）及对上下文排序的影响

### Takeaway
Anthropic 与 OpenAI 都按前缀精确匹配缓存，命中价为基础输入价的 0.1×（部分新模型 0.05× 或 0.025×）。因此 agent 把稳定内容放前、变动内容放后。

### Cited Findings
- Anthropic：前缀顺序为 tools → system → messages，命中需精确匹配到 `cache_control` 块。TTL 默认 5 分钟（每次读取免费续期），可选 1 小时。 — [Anthropic prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
- 价格倍率：5 分钟写入 1.25×，1 小时写入 2×，读取 0.1×（多数模型）。Opus 5.5 与 Sonnet 5.5 为 0.05×，Fable/Mythos 5.1/5.2 为 0.025×。 — 同上
- 最小可缓存长度：512（Fable/Mythos 5.x、Opus 5.5、Sonnet 5.5、Haiku 5.5 等）、1,024、2,048、4,096 tokens（Opus 4.5/4.6、Haiku 4.5）。不足时静默不缓存。 — 同上
- 每请求最多 4 个显式断点，读取时向前最多检查 20 个块。改动工具定义会使 tools、system、messages 三层缓存全部失效。改 `tool_choice` 或增删图片会使 system 层失效。想在对话中途改指令而不失效缓存，可追加 `{"role":"system"}` 消息。 — 同上
- OpenAI：GPT-5.6+ 最小 1,024 visible input tokens，缓存读取多数为 0.1×（折扣 90%），部分 GPT-6.x 为 0.05×。写入 30 分钟寿命 1.25×，12 小时 2.5×。较早模型无单独写入费，`in_memory` 通常 5–10 分钟不活动，`24h` 最长 24 小时。示例部署的 token 命中率：单轮 judge 约 70%，多轮 agent 超过 90%（文档称仅为示意）。 — [OpenAI prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)
- Manus：命中与未命中差 10 倍（0.30 对 3 USD/MTok），因而保持 prompt 前缀稳定、只追加、不动态删工具。 — [Manus](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- ADK：稳定前缀（system、身份、长期摘要）与可变后缀分开，`static instruction` 保持 system 不变。 — [Google ADK blog](https://developers.googleblog.com/architecting-efficient-context-aware-multi-agent-framework-for-production/)
- 缓存与清除的相互作用：见第 1 节，清除 tool result 会使缓存失效，Anthropic 提供 `clear_at_least` 来权衡。

### Inferences
- 上述价格倍率可推出：同一前缀至少被复用一次，写入溢价才可能被读取折扣抵消（仅算术推论，来源未这样表述）。

### Gaps
- Google Gemini 的 context caching 价格与 TTL：本次未检索。
- 延迟节省的具体百分比：本次抓取的文档页未给出数字。

## 5. Context rot 与长上下文退化

### Takeaway
多项评测显示，随输入变长，模型表现下降，而简单的 needle-in-haystack 难以体现。位置效应（lost in the middle）为 2023 年结果，较新的 Chroma 报告称 needle 位置无显著影响。

### Cited Findings
- Lost in the Middle（2023，arXiv 2307.03172）：信息在开头或结尾时表现最好，在中间时显著下降，包括明确的长上下文模型。任务为多文档 QA 与 key-value 检索。 — [arXiv 2307.03172](https://arxiv.org/abs/2307.03172)
- RULER（2024，arXiv 2404.06654）：评估 17 个长上下文模型、13 个任务。模型几乎通过 vanilla needle-in-a-haystack，但随长度增加几乎都大幅下降。全部声称至少支持 32K，只有约一半在 32K 保持满意表现。 — [arXiv 2404.06654](https://arxiv.org/abs/2404.06654)
- Chroma "Context Rot"（2025-07）：测试 18 个 LLM，称"模型不均匀地使用上下文"。needle 与问题相似度越低，随长度退化越快。单个 distractor 就会拉低表现，4 个 distractor 叠加更差。打乱句子的 haystack 反而比连贯文本表现更好（作者称意外）。needle 位置在其设定中无显著影响。 — [Chroma: Context Rot](https://www.trychroma.com/research/context-rot)
- LongMemEval（306 个 prompt）：完整 prompt 平均约 113k tokens，聚焦 prompt 约 300 tokens。所有模型在聚焦版上明显更好，Claude 系列差距最大，主要因歧义下选择弃答。 — 同上
- Repeated Words 任务（25 到 10,000 词）：所有模型家族随长度退化。Gemini 约在 500–750 词开始输出随机内容，Qwen3-8B 约 5,000 词。 — 同上
- Anthropic 将 context rot 描述为随 token 数增长召回下降，是"性能梯度而非悬崖"。解释为 n² 的注意力关系，加上训练中长序列较少。把上下文称作有边际收益递减的"attention budget"。 — [Anthropic: Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- Anthropic 的 compaction 文档也说"对话越长，回复质量越下降"。 — [Compaction overview](https://platform.claude.com/docs/en/build-with-claude/compaction)

### Inferences
- Chroma 的"位置无显著影响"与 2023 年 Lost in the Middle 的结论不同，两者任务设定和模型代际不同。

### Gaps
- 摘要造成的信息丢失的专门度量：未找到。
- 各模型在真实 agent 任务中随上下文增长的准确率曲线：未取得，只有 Chroma 的合成及 LongMemEval 结果。
