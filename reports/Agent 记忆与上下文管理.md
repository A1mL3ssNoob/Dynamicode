# 长期 Agent 如何管住上下文与记忆成本

**调研日期：2026-12-21。** 本报告只记录论文与产品文档自身的说法，不含建议或优劣判断。公开材料对"长期主 Bot（dispatcher）"所涉五个问题的覆盖并不均衡。**窗口内上下文控制**有最完整的一手文档：Anthropic、OpenAI 都已把 compaction 做成服务端 API 功能，触发阈值默认值分别是 **150,000** 与示例中的 **200,000** input tokens。**长期记忆**的学术系统（Mem0、Zep、LightMem 等）自报每问检索上下文可从 **约 26k–115k tokens 降到约 1.6k–3.6k**，延迟降约 90%，但这些数字的口径各异（仅在线检索或含构建成本，对比的基线也不同），且 Mem0 论文中的 full-context 准确率（J=72.90）高于其记忆方案（66.88）。**检索**方面，不同论文的指标（R@10、MAP、J）互不可比，agentic 检索与自动注入缺少同基准对照。**长期成本有界化**方面，公开测量的历史长度仅为单次对话集（约 26k–115k tokens）量级，未找到月/年级的实测。**"短 system prompt + 外部状态重建"**模式有多个近似实现（Claude Code 的 CLAUDE.md 与 MEMORY.md、Letta memory blocks、Anthropic memory tool、ChatGPT 的逆向分析结果），但没有找到把该模式与持续历史回放做长期成本对比的公开测量。

## 一、窗口内上下文控制：摘要、清除与外置三条路径

### 产品层面的做法

各家实现可分为两类：**有损的 LLM 摘要**，以及**按规则清除或外置到文件**。Anthropic 把 compaction 称为"第一个提升长期连贯性的杠杆"：接近上限时让模型总结历史并开新窗口；Claude Code 保留架构决策、未解决 bug、实现细节，丢弃冗余 tool output，压缩后继续使用摘要加最近访问的 5 个文件 ([Anthropic: Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents))。同文把 tool result clearing 称为"最轻量"的 compaction，并介绍了 structured note-taking：agent 把笔记写到窗口外再读回，文中例子是 Claude 玩 Pokémon 在 1,234 步后仍靠笔记续接。Claude Code auto-compact 的具体阈值只有互相矛盾的第三方说法（一说 200K 窗口保留约 33K buffer、约 150K 触发，另一说是 13K buffer 加 20K 摘要预留），均来自博客、issue 或逆向笔记，不是官方文档 ([GitHub issue #28728](https://github.com/anthropics/claude-code/issues/28728)；[DEV 文章](https://dev.to/oldeucryptoboi/how-claude-code-manages-infinite-conversations-in-a-finite-context-window-4ld0))。

服务端 API 层面，Anthropic 与 OpenAI 的参数如下表（均来自官方文档）。

| 机制 | 触发/保留默认值 | 保留与丢弃 | 与缓存的关系 | 来源 |
|---|---|---|---|---|
| Anthropic context editing `clear_tool_uses_20250919`（beta 头 `context-management-2025-06-27`） | trigger 默认 100,000 input_tokens；keep 最近 3 个 tool use/result 对 | 清最旧的并替换为占位文本；`clear_tool_inputs` 默认 false | 清除 tool result 使缓存前缀失效，文档提供 `clear_at_least` 来保证值得付 cache write 成本 | [Context editing docs](https://platform.claude.com/docs/en/build-with-claude/context-editing) |
| Anthropic `clear_thinking_20251015` | 只写策略不写 `keep` 时，默认保留最近 1 个 thinking turn | 清除较早 thinking | 保留 thinking 则保持缓存命中 | 同上 |
| Anthropic server-side compaction（`compact_20260112`，beta 头 `compact-2026-01-12`） | trigger 默认 150,000，最小 50,000 | 摘要写入 `compaction` block，API 忽略其之前全部内容；默认 prompt 要求写"状态、下一步、learnings"并包在 `<summary>` 中 | 在 compaction block 设 `cache_control` 并在 system prompt 末尾设断点，则压缩后只需为新摘要写缓存 | [Compaction at a token threshold](https://platform.claude.com/docs/en/build-with-claude/compaction-threshold) |
| Anthropic on-demand compaction（beta 头 `compact-2026-09-04`） | 可后台运行 | 可保留最近若干 turn 原文 | 页面未展开 | [Compaction overview](https://platform.claude.com/docs/en/build-with-claude/compaction) |
| OpenAI Responses API compaction | `context_management=[{"type":"compaction","compact_threshold":200000}]`；另有 `POST /responses/compact` 与 `compaction_trigger` 显式触发 | 输出加密、不透明的 `compaction` item，"携带关键先前状态与推理"；stateless 链式输入可丢弃最近一个 compaction item 之前的内容 | 页面未展开 | [OpenAI compaction guide](https://developers.openai.com/api/docs/guides/compaction) |

Anthropic 文档补充了几点细节：服务端编辑发生在 prompt 到达模型之前，应用侧保留完整历史，`count_tokens` 同时返回 `input_tokens` 与 `original_input_tokens`；文档称大多数场景以服务端 compaction 为主策略，context editing 用于需要更细控制的场景，并可与 `memory_20250818` 配合，在接近阈值时提醒 Claude 先存档 ([Context editing docs](https://platform.claude.com/docs/en/build-with-claude/context-editing))。compaction 自身要多一个 sampling 步骤，顶层 usage 不含它，需累加 `usage.iterations`；文档示例中一次 compaction 的输入为 180,000 tokens、输出 3,500。在 Fable/Mythos/Opus 5.5/Sonnet 5.5/Haiku 5.5 上，自定义 prompt 只总结可见对话，仅存在于早期 thinking 的细节会丢失 ([Compaction at a token threshold](https://platform.claude.com/docs/en/build-with-claude/compaction-threshold))。OpenAI 方面，自动压缩后补发 `configuration_update`；developer 工具声明（`additional_tools`）在自动压缩中存于加密 item，显式触发和独立端点压缩则不保存 ([OpenAI compaction guide](https://developers.openai.com/api/docs/guides/compaction))。

OpenAI Codex CLI 的本地压缩路径仅有第三方描述：摘要 prompt 作为 user message 追加，最近的 user message 在 `COMPACT_USER_MESSAGE_MAX_TOKENS = 20_000` 预算内从最新往回保留，多次压缩时只留最新一份摘要 ([第三方架构分析](https://codex.danielvaughan.com/2026/03/31/codex-cli-context-compaction-architecture/))。该检索未能对照 openai/codex 仓库核实 gist 所引源码行号。

另一类做法强调"摘要之外保留可回溯的原文"。Cursor 把长的 shell/MCP 输出写入文件而非截断，summarization 时 agent 拿到 chat history 文件引用，摘要缺细节时可搜索找回；文章自称 summarization 有损，并报告 MCP 工具描述同步到文件夹、静态上下文只放工具名后，调用了 MCP 工具的运行总 token **减少 46.9%**（A/B 测试，称统计显著，随 MCP 数量变化）([Cursor: Dynamic context discovery](https://cursor.com/blog/dynamic-context-discovery))。Manus 把文件系统当作"终极上下文"，压缩设计为可恢复（丢网页正文但留 URL，丢文档但留沙箱路径），平均约 50 次 tool call/任务，并持续改写 todo.md 把全局计划推到上下文末尾；它保留失败动作与错误观察，并在解码时 mask logits 而非动态删工具，因为删工具会使 KV-cache 失效 ([Manus](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus))。Google ADK 把上下文定义为对有状态系统的"编译视图"（working context、session、memory、artifacts 四层），compaction 用 LLM 对旧事件做滑动窗口摘要并作为新事件写回 session，artifact 默认只显示名称和摘要；文章未给具体 token 阈值或实测数据 ([Google Developers Blog](https://developers.googleblog.com/architecting-efficient-context-aware-multi-agent-framework-for-production/))。Cognition 主张共享完整 agent trace，对长时程任务建议用专门模型把历史压缩为关键细节、事件和决策，称这很难做好并称已微调过较小模型，文中没有基准数字 ([Cognition](https://cognition.com/blog/dont-build-multi-agents))。

### 论文层面的成本与精度

"The Complexity Trap"（JetBrains Research，arXiv 2508.21433，NeurIPS 2025 workshop）在 SWE-agent、SWE-bench Verified、5 种模型配置下比较：observation 约占一个 SWE-agent turn 的 **84%** token；observation masking 与 LLM summarization 都使成本较 raw agent 降一半以上，最佳模型下 masking 便宜约 52% 且 solve rate +2.6%；Qwen3-Coder 480B 上 raw 53.8% 对 masking 54.8%；混合方法比纯 masking 再降 7%、比纯 summarization 再降 11%；作者称在 OpenHands 上有初步泛化迹象但证据较弱 ([arXiv 2508.21433](https://arxiv.org/abs/2508.21433))。这些数字来自搜索结果摘要，调研时未打开全文核对。ACON（arXiv 2510.00615）报告在 AppWorld、OfficeBench、Multi-objective QA 上峰值 token 降低 **26–54%**，任务成功率优于现有压缩基线，较小模型最高提升 46%；摘要未说明是否保持无损精度 ([arXiv 2510.00615](https://arxiv.org/abs/2510.00615))。Anthropic 自报：memory tool 加 context editing 在其内部 agentic search eval 上较 baseline 提升 **39%**，仅 context editing 提升 29%，100-turn web search eval 中 context editing 使 token 消耗降 **84%** ([Anthropic blog](https://claude.com/blog/context-management))，基线与评测集未公开。

### 为什么要控制窗口：长上下文退化的证据

引入这些机制的背景是长上下文退化。Lost in the Middle（2023）发现信息在开头或结尾时表现最好、在中间时显著下降 ([arXiv 2307.03172](https://arxiv.org/abs/2307.03172))。RULER 评估 17 个长上下文模型、13 个任务，模型几乎通过 vanilla needle-in-a-haystack，但随长度增加几乎都大幅下降；全部声称至少支持 32K，只有约一半在 32K 保持满意表现 ([arXiv 2404.06654](https://arxiv.org/abs/2404.06654))。Chroma 测试 18 个 LLM，称"模型不均匀地使用上下文"：needle 与问题相似度越低退化越快，单个 distractor 即拉低表现，其设定下 needle 位置无显著影响，与 2023 年结论不同（任务设定与模型代际均不同）；其 LongMemEval 子实验中完整 prompt 平均约 113k tokens、聚焦 prompt 约 300 tokens，所有模型在聚焦版上明显更好 ([Chroma: Context Rot](https://www.trychroma.com/research/context-rot))。Anthropic 把 context rot 描述为"性能梯度而非悬崖"，称上下文是有边际收益递减的"attention budget"，并以 n² 注意力关系和训练中长序列较少来解释 ([Anthropic](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents))。

### 主 Bot 与工作线程之间的上下文传递

对"主 Bot 派生工作线程"的结构，各家的传递立场不同，见下表。

| 系统 | 传给子 agent 的内容 | 回传内容 | 来源 |
|---|---|---|---|
| Anthropic 多 agent 研究系统 | 每个 subagent 收到目标、输出格式、工具/来源指引、任务边界；指令过短会导致重复搜索或误解 | 常为 1,000–2,000 token 的摘要，也可存外部系统只回传轻量引用 | [Anthropic multi-agent](https://www.anthropic.com/engineering/multi-agent-research-system)；[Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) |
| OpenAI Agents SDK handoff | 默认接收方拿完整历史；`input_filter` 可改写；`nest_handoff_history`（opt-in beta，默认关）折叠为 `<CONVERSATION HISTORY>` 摘要；`remove_all_tools` 不清理已复制进普通消息或摘要的内容；服务端管理的会话不支持 input filter | 接收方接管下一次回复 | [Agents SDK handoffs](https://openai.github.io/openai-agents-python/handoffs/) |
| OpenAI manager pattern | agents as tools，manager 保持上下文并掌控回复 | 页面无 token 数字（经搜索摘要，未读全文） | [OpenAI orchestration guide](https://developers.openai.com/api/docs/guides/agents/orchestration) |
| Google ADK | agent-as-tool 的被调方只拿聚焦 prompt 与所需 artifact，无历史；transfer 继承 session 视图，`include_contents` 默认传完整上下文，设 `none` 则不传 | transfer 时把之前的 assistant 消息改写成叙述性上下文 | [Google Developers Blog](https://developers.googleblog.com/architecting-efficient-context-aware-multi-agent-framework-for-production/) |
| Cognition 的观察 | 主张共享完整 trace；对 Claude Code subagent（截至 2025-06）称其通常只回答窄问题、因缺少主 agent 上下文无法写代码，价值在于把调查性工作挡在主 agent 历史之外 | — | [Cognition](https://cognition.com/blog/dont-build-multi-agents) |

Anthropic 报告：单 agent 约为 chat 的 **4 倍** token，multi-agent 约 **15 倍**，token 用量单独解释 BrowseComp 约 80% 的性能方差；Opus 4 lead 加 Sonnet 4 subagents 在内部研究评测上比单 agent Opus 4 高 **90.2%**；lead 在上下文超过 200,000 tokens 前把计划存入 Memory ([Anthropic multi-agent](https://www.anthropic.com/engineering/multi-agent-research-system))。需注意 15 倍是总消耗，不是 lead 上下文大小，两者关系文中未量化；90.2% 为 Anthropic 内部评测自报。传递过程中具体丢失了什么，没有找到量化测量。

## 二、长期记忆：写入、分层与学术架构的自报结果

### 学术架构

综述 *Memory in the Age of AI Agents*（arXiv 2512.13564）按形式（token-level、parametric、latent）、功能（factual、experiential、working）、动态（formation、evolution、retrieval）三轴分类，并指出 declarative/episodic/semantic 等术语泛滥、传统长短期二分不足 ([arXiv 2512.13564](https://arxiv.org/html/2512.13564))。因此下表的"类型"是各论文自己的命名。所有数字均为论文自报，骨干模型、judge、是否排除 adversarial 类各异，不可直接横向比较。

| 系统 | 机制 | 自报结果（节选） | 来源 |
|---|---|---|---|
| MemGPT/Letta | 只读 system instructions + 固定大小可写 working context + FIFO 队列；recall/archival 经函数调用换入；70% 上下文时发 memory pressure 警告，100% 时驱逐约 50% 队列消息并替换为递归摘要，原文留在 recall | DMR：GPT-4 32.1%→92.5%，GPT-4 Turbo 35.3%→93.4%，GPT-3.5 Turbo 38.7%→66.9% | [arXiv 2310.08560](https://arxiv.org/html/2310.08560) |
| Generative Agents | memory stream；检索分 = recency（每游戏小时 0.995 指数衰减）+ importance（写入时 LLM 打 1–10 分）+ relevance（余弦）；importance 累计超 150 触发 reflection | TrueSkill μ：完整 29.89；无 reflection 26.88；无 memory/planning/reflection 21.21 | [arXiv 2304.03442](https://arxiv.org/html/2304.03442) |
| Mem0 / Mem0g | LLM 抽取事实，检索 top s=10 相似记忆后选 ADD/UPDATE/DELETE/NOOP；Mem0g 用 Neo4j 图，冲突关系标 invalid 而非删除 | LoCoMo 总体 J：Full-context 72.90；Mem0g 68.44；Mem0 66.88；Zep 65.99；最佳 RAG 60.97；OpenAI memory 52.90；A-Mem 48.38 | [arXiv 2504.19413](https://arxiv.org/html/2504.19413) |
| Zep/Graphiti | episode、semantic entity、community 三层时序图；bi-temporal，事实带 t_valid/t_invalid；cosine、BM25、BFS 检索，RRF/MMR/cross-encoder 重排 | LongMemEval_S：gpt-4o 全上下文 60.2% → Zep 71.2%；gpt-4o-mini 55.4% → 63.8%；上下文约 115k → 1.6k tokens | [arXiv 2501.13956](https://arxiv.org/html/2501.13956) |
| A-MEM | 笔记含 keywords/tags/context/links；写入时 LLM 决定链接并可更新邻居笔记（memory evolution） | 去掉 link generation 与 evolution，multi-hop F1 27.02 降至 9.65；仅去 evolution 为 21.35；约 1,200–2,500 tokens/问对比 LoCoMo/MemGPT 约 16,900 | [arXiv 2502.12110](https://arxiv.org/html/2502.12110) |
| MemoryOS | STM/MTM/LPM 三层；MTM segment 的 heat 由检索次数、交互量、时近度计算，超阈值升入 LPM，满时淘汰最低 heat | LoCoMo 相对基线平均 F1 +49.11%、BLEU-1 +46.18%；约 3,874 检索 tokens（MemGPT 16,977） | [arXiv 2506.06326](https://arxiv.org/html/2506.06326) |
| LightMem | 感官预压缩 → topic-aware 短期 → 离线 sleep-time 更新长期 | 见第四节 | [arXiv 2510.18866](https://arxiv.org/html/2510.18866v4) |
| Memory-R1 | RL 微调 Memory Manager 与 Answer Agent；训练仅 152 个 LoCoMo QA 对 | LLaMA-3.1-8B LoCoMo J：Mem0 45.68；MemoryOS 48.20；GRPO 62.74；零样本迁移 LongMemEval J：GRPO 55.40 对 Mem0 41.20 | [arXiv 2508.19828](https://arxiv.org/html/2508.19828) |
| MEM1 | RL 训练 agent 每轮维护单一紧凑内部状态、丢弃旧上下文 | 16 目标多目标 QA：峰值 token 约为 Qwen2.5-14B-Instruct 的 27%；单目标 Wiki QA EM 0.405 低于 Qwen-14B 的 0.422 与 Search-R1 的 0.445 | [arXiv 2506.15841](https://arxiv.org/html/2506.15841) |
| HippoRAG 2 | KG 加 passage 节点，整句 query 匹配三元组，PPR | 平均 QA F1 59.8（原版 53.1，NV-Embed-v2 57.0）；索引时间 57.5→99.5 分钟 | [arXiv 2502.14802](https://arxiv.org/html/2502.14802) |
| MemoryBank | 层级事件摘要 + 用户画像；Ebbinghaus 遗忘 R=e^(−t/S)，召回使 S+1 | 作者自称遗忘模型"exploratory and highly simplified"，评测基于模拟对话与人工打分 | [arXiv 2305.10250](https://arxiv.org/html/2305.10250) |

RAPTOR（递归聚类摘要成树）在 QuALITY 上报告 82.6% 对此前最佳 62.3%，并披露 150 个采样摘要中约 4% 含轻微无依据细节 ([arXiv 2401.18059](https://arxiv.org/html/2401.18059))。Reflexion 以文字反思作长期记忆，HumanEval(Python) pass@1 91.0% 对 GPT-4 的 80.1%，但 MBPP 77.1 低于 80.1，WebShop 无显著提升 ([arXiv 2303.11366](https://arxiv.org/html/2303.11366))。

不同论文对同一系统的报告相互不一致：Mem0 在 Memory-R1 的 LoCoMo 上 J=45.68–53.30，在 LightMem 的 LongMemEval 上为 53.61/39.51；Zep 在 Mem0 论文中 J=65.99 低于 Mem0，在自家论文中超过全上下文。Zep 论文还称无法让 MemGPT 在 LongMemEval 上成功作答，Mem0 论文称 Zep 的即时检索常失败、数小时后才改善（归因于异步处理）。LightMem 表 2 与表 9 的调用数自相矛盾，A-Mem 的 token 数字前后不一（1,200 对表中 2,520）。

### 消费级助手与编码 Agent 的记忆

下表汇总官方文档对产品记忆的描述。"页面未说明"指抓取内容中没有该信息，不代表产品没有。

| 产品 | 记忆形态 | 注入/加载方式 | 公开的上限与保留规则 | 来源 |
|---|---|---|---|---|
| ChatGPT | Saved memories 与 Reference chat history；关闭前者会同时关闭后者 | 页面称只在"可能改善回复时"才查找上下文，未描述技术注入方式 | saved memories 无数值上限；chat history"没有单独的存储上限"；关闭 chat history 后已记住信息"计划在 30 天内"删除 | [OpenAI Memory FAQ](https://help.openai.com/en/articles/8590148-memory-faq) |
| Claude（claude.ai） | 按主题保存；后台定期回顾，关联、合并重复、把过时行移到 History；每 24 小时摘要仅属 legacy | 回复时自动引入相关主题 | 页面未给条数或字符上限；删除的行保留最多 30 天，14 天内可恢复；project 有独立记忆 | [Claude Help](https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-conversations) |
| Gemini | 过往聊天记忆，用户可查看并删除"memory summary" | 页面未说明 | 页面未说明；要移除某信息需删除包含它的所有聊天 | [Gemini Help](https://support.google.com/gemini/answer/16598469?hl=en-GB) |
| Microsoft 365 Copilot | saved memories、从聊天历史推断的细节、自定义指令，存于用户 Exchange 邮箱隐藏文件夹（preview） | 页面未说明 | saved memories 保留到用户删除；chat history 细节删除含该信息的所有聊天后 7 天内清除；Purview 保留策略不适用 | [Microsoft Learn](https://learn.microsoft.com/copilot/microsoft-365/copilot-personalization-memory) |
| Claude Code | CLAUDE.md（人写，多层级拼接）+ auto memory（Claude 自写，`MEMORY.md` 索引 + 主题文件） | 启动时加载 `MEMORY.md` 前 200 行或 25KB（先到为准）；主题文件按需读；`/compact` 后根 CLAUDE.md 从磁盘重新注入 | CLAUDE.md 建议少于 200 行，超过 4 MiB 被跳过；记忆文件不受 transcript 清理期限（`cleanupPeriodDays`）影响 | [Claude Code memory](https://code.claude.com/docs/en/memory) |
| Anthropic memory tool（`memory_20250818`） | 客户端实现的 `/memories` 目录，六个命令（view/create/str_replace/insert/delete/rename） | 启用后 API 自动在系统提示加入"始终先查看 memory 目录"的协议 | `view` 对超过 16,000 字符的文本视图截断；文件超过 999,999 行应报错；路径防护、大小限制、过期清理由应用负责 | [Memory tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool) |
| OpenAI Codex | AGENTS.md；自动生成的 Memories（默认关闭，聊天空闲后后台提取再全局 consolidation，secrets 脱敏） | 页面未说明记忆注入格式与大小 | AGENTS.md 合并大小默认上限 32 KiB；存储从 `memories/` 向 `memories_v2/` 迁移中 | [Codex AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md)；[Codex Memories](https://learn.chatgpt.com/docs/customization/memories?surface=app) |
| GitHub Copilot Memory | 仓库级事实 + 用户级偏好，自动创建 | 页面未说明 | 默认 90 天过期（owner 可设 7–180 天），upvote 重置；仓库事实带引用并对照当前分支校验 | [GitHub Docs](https://docs.github.com/en/copilot/concepts/agents/copilot-memory) |
| Devin Knowledge | 手动创建或由 Devin 建议，带触发描述 | 当前工作匹配触发描述时才检索，可固定到仓库 | 页面无数值上限；该功能已声明 deprecated，正迁移到 Skills | [Devin Knowledge](https://docs.devin.ai/product-guides/knowledge) |
| Kiro steering | `.kiro/steering/` 文件，模式 always/fileMatch/manual/auto | 按模式引入 | 单个 always 文件超 40,000 字符或合计超 100,000 字符时仅警告 | [Kiro Steering](https://kiro.dev/docs/steering/) |
| Gemini CLI | GEMINI.md 多层级拼接 | 拼接后随每个提示发送 | 页面未设上限 | [Gemini CLI docs](https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/gemini-md.md) |
| Cline Memory Bank | 非内置功能，通过自定义指令实现的六个文档文件 | 指令要求每个任务开始时读取全部文件 | — | [Cline docs](https://docs.cline.bot/features/memory-bank) |

Cursor 与 Windsurf 的 Memories 现状无法确认：Cursor 规则文档地址被重定向到 Grok Build 页面，Windsurf 的目标页面只讲 Rules。这些页面所述的 `.cursor/rules/`、`.devin/rules/` 等规则体系不能当作两者 Memories 功能的证据 ([docs.grok.com rules](https://docs.grok.com/build/agents-window/rules)；[docs.devin.ai Cascade](https://docs.devin.ai/desktop/cascade/memories))。

记忆基础设施方面（均为官方页面，多数不给检索预算）：Letta memory blocks 含 `label`、`description`、`value`、`limit`（字符数）并"always visible - no retrieval needed"，可 `read_only`、可跨 agent 共享，文档示例 limit 为 4000–6000，无推荐大小 ([Letta docs](https://docs.letta.com/guides/core-concepts/memory/memory-blocks))；Mem0 平台 `add` 默认 `infer=True`，平台上新记忆是追加（页面称 ADD-only），添加异步返回 `PENDING`，`expiration_date` 使记忆在 search 中隐藏 ([Mem0 add docs](https://docs.mem0.ai/core-concepts/memory-operations/add))；Zep 以 Temporal Context Graph 存事实及其变化，`thread.get_context` 返回由用户图组装的 context block ([Zep concepts](https://help.getzep.com/concepts))；LangMem 区分 semantic（collection/profile）、episodic、procedural，并区分对话中的 hot path 写入与对话后的 background 写入 ([LangMem guide](https://langchain-ai.github.io/langmem/concepts/conceptual_guide/))；Supermemory 按 namespace 自动构建用户 profile ([Supermemory intro](https://supermemory.ai/docs/intro))；OpenAI Agents SDK sessions 每次运行前 `get_items` 取历史并前置，`SessionSettings(limit=N)` 取最近 N 项，页面说明其处理的是会话历史持久化而非跨对话的语义长期记忆 ([Agents SDK Sessions](https://openai.github.io/openai-agents-python/sessions/))；Vertex AI Memory Bank 用生成式模型从 session 生成记忆，TTL、条数限制等页面未说明 ([Memory Bank overview](https://docs.cloud.google.com/agent-builder/agent-engine/memory-bank/overview))。

### 记忆的演化：冲突、遗忘与整合

处理冲突或过时记忆的机制分三类：写入时由 LLM 判决（Mem0、Memory-R1）、以时间有效期失效（Zep、Mem0g）、按热度或强度衰减淘汰（MemoryBank、MemoryOS）。MemoryAgentBench（arXiv 2507.05257）的 FactConsolidation 显示这一环节仍弱：多跳最高仅 **28%**（GPT-5-mini），单跳 GPT-5-mini 78.0，而 Mem0 18.0、MemGPT 28.0、MIRIX 20.0；Mem0 的 AR 平均 32.6 低于 BM25 的 60.5 ([arXiv 2507.05257](https://arxiv.org/html/2507.05257))。Anthropic 描述的是 drift 而非 decay：Sonnet 3.7 的 Pokémon 笔记持续过时，该 memory 共 977,930 字符/413 文件，对比 Fable 5 的 43,406 字符；"dreaming"反思使 wiki-only 得分随 sessions 从 2 增至 128 由 13% 升至 48%；一个 wiki 达 203 KB（语料 115 KB 的 1.77 倍）。文中未描述 decay/forgetting 机制，调节 dreaming 节奏的想法被作者标为未测试 ([Anthropic components of agent memory](https://anthropic.com/engineering/components-of-agent-memory))。Letta 的 reorganize/defragmentation 先备份仓库，再由 subagent 拆分大文件、合并重复、重构层级；"dream"在 N 个 agent step 后或 context compaction 时触发（无默认值）([Letta docs](https://docs.letta.com/guides/agents/sleep-time-agents))，其中"目标 15–25 个文件"来自搜索摘要，未核对原文。

## 三、记忆的检索与使用：自动注入、agentic 读取与 rerank

现有材料显示两种取用方式并存。Claude Code 与 Anthropic memory tool 属 agentic：模型自行用文件工具读取主题文件 ([Claude Code memory](https://code.claude.com/docs/en/memory))。ChatGPT（第三方逆向，非 OpenAI 官方）属自动注入预摘要：无向量库/RAG，层次为 session metadata、user memory（作者账户 33 条事实，每次注入）、近期对话摘要（作者账户 15 条，仅含用户消息）、当前会话滑动窗口；作者称这省去每次查询的相似度检索，代价是历史细节 ([GIGAZINE 报道](https://www.gigazine.net/gsc_news/en/20251226-reverse-engineered-chatgpt-memory-system)；[Simon Willison](https://simonwillison.net/2025/may/21/chatgpt-new-memory/))。两种方式没有同基准对比。

检索策略本身的量化证据如下，指标各不相同，互不可比。Anthropic 在内部 Stainless 语料（约 350,000 文件、约 420M tokens）上报告 wiki + search 61%，仅 search 53%，仅 wiki 48%（峰值），组合方式"每题节省约 20,000 tokens"；wiki 层随 dreaming 迭代，一次重构使简报中事实 41/57 → 57/57 ([Anthropic](https://anthropic.com/engineering/components-of-agent-memory))。Mem0 的 RAG baseline 最佳配置为 k=2、256-token chunk，J=60.97，低于 Mem0 的 66.88 ([arXiv 2504.19413](https://arxiv.org/html/2504.19413))。下列 2026 年 arXiv 条目仅有搜索摘要，未读全文：一篇论文称 LongMemEval 上 hybrid RRF+recency 达 R@10=0.978，并论证最优融合方式随工作负载变化 ([arXiv 2603.15599](https://arxiv.org/pdf/2603.15599v1))；SmartSearch 称检索完全确定性（无 LLM 调用），query expansion 与 reranker 质量带来大收益，复杂搜索策略边际递减 ([arXiv 2604.04853](https://arxiv.org/pdf/2604.04853v1))；MemReranker 报告 GPT-4o-mini 作 reranker 表现差（MAP 0.5684）([arXiv 2605.06132](https://arxiv.org/pdf/2605.06132))；某本地 memory 系统称 multi-session 推理 Hit@5 ≤43.6% ([arXiv 2603.16171](https://arxiv.org/pdf/2603.16171v1.pdf))。APDMem（agent 控制的 progressive disclosure）的 PDF 无法解析，数字未取得。

Skills 提供另一种"按需展开"的形态：L1 启动时把每个已装 skill 的 `name` 与 `description` 预载进 system prompt，L2 判断相关时读完整 SKILL.md，L3 按需浏览附带文件，Anthropic 称可捆绑的上下文量"effectively unbounded"，文中未给 token 数 ([Anthropic Skills](https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills))。Anthropic 的"just-in-time"上下文同理：agent 保留文件路径、存储查询、链接等轻量标识符，运行时用工具加载 ([Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents))。Devin Knowledge 则按"当前工作匹配触发描述"检索 ([Devin Knowledge](https://docs.devin.ai/product-guides/knowledge))。

基准给出了检索失败的类型。LongMemEval（500 题，五项能力；S 约 115k tokens，M 约 1.5M tokens）报告长上下文 LLM 相比只读证据会话损失 **30%–60%** 准确率，ChatGPT 0.58、Coze 0.33，对比离线 GPT-4o 0.92；按轮次存储优于整会话，时间感知 query expansion 仅在强 LLM 抽取时间范围时有效 ([arXiv 2410.10813](https://arxiv.org/html/2410.10813))。LoCoMo 人类 F1 87.9，论文称模型仍落后人类约 56%，时序推理尤甚，GPT-3.5-16K 的 adversarial 仅 2.1 ([arXiv 2402.17753](https://arxiv.org/html/2402.17753))。Generative Agents 自述的失败包括检索失败、记忆片段不完整、embellishment（编造细节）、世界知识泄露，虚假"知晓"声明 6/453 ([arXiv 2304.03442](https://arxiv.org/html/2304.03442))。Zep 的 single-session-assistant 题型从 94.6 降到 80.4（gpt-4o）；A-MEM 的 adversarial F1 50.03 低于 LoCoMo 基线 69.23。MemoryAgentBench 称 RAG 型系统只检索部分上下文，在 TTL/LRU 上不如长上下文 ([arXiv 2507.05257](https://arxiv.org/html/2507.05257))。已报告的失败多集中在时序/多跳、拒答与冲突更新，单跳事实检索相对较好。

## 四、长期成本：自报数字、口径差异与缓存折扣

### 记忆系统相对 full-history 的自报节省

下表汇总自报的 per-query 数字，口径不同，不可直接横向比较。

| 系统与基准 | Full-context | 记忆方案 | 准确率 | 来源 |
|---|---|---|---|---|
| Mem0，LoCoMo，GPT-4o-mini | 26,031 tokens/对话；total p95 17.117s | Mem0：1,764 tokens，p95 1.440s；Mem0g：3,616 tokens，p95 2.590s | J：72.90 对 66.88（Mem0）、68.44（Mem0g） | [arXiv 2504.19413](https://arxiv.org/html/2504.19413v1) |
| Zep，LongMemEval_S | gpt-4o：60.2%，median 28.9s，约 115k tokens | 71.2%，2.58s，约 1.6k tokens | 准确率相对提升最多 18.5%，延迟降约 90% | [arXiv 2501.13956](https://arxiv.org/html/2501.13956v1) |
| LightMem，LongMemEval-S，GPT-4o-mini | FullText 56.80，105.07k tokens | 68.64，28.25k tokens（在线）；离线 OP-update 另计 83.44k tokens、125.47 调用 | 对比 A-MEM 62.60/1,605.81k、Mem0 53.61/1,152.62k | [arXiv 2510.18866](https://arxiv.org/html/2510.18866v4) |
| A-Mem | LoCoMo/MemGPT 约 16,900 tokens/问 | 约 1,200–2,500 | 单次记忆操作 <$0.0003 | [arXiv 2502.12110](https://arxiv.org/html/2502.12110) |

Mem0 论文摘要称 p95 latency 降 91%、token cost 降 >90%，抓取到的正文表述为 Mem0 92% / Mem0g 85%，与摘要有小差异。Mem0 的存储 footprint 为约 7k（Mem0g 约 14k）tokens，Zep >600k tokens，Zep 在 LongMemEval 上的检索 token 数则为 1.6k，两者衡量对象不同。一篇二手博客批评 Mem0 的 90% 节省仅指检索、不含 memory extraction 的 LLM 调用，且对压缩过的 baseline 节省会变小，该批评未经核实 ([dev.to](https://dev.to/crabtalk/mem0-what-three-memory-scopes-actually-cost-1kpc))。Mem0 官网（2026-05 更新）称新算法 LoCoMo 92.5，full-context 用 25,000+ tokens，未给出可核对的评测设置 ([mem0.ai/research](https://mem0.ai/research))。

LightMem（ICLR 2026）v4 的口径最为细致：含离线与在线成本时 token 降最多 38×（GPT）/ 21.8×（Qwen）；仅在线成本降 105.9×/117.1×；QA 准确率最多 +7.7%（LongMemEval）、+29.3%（LoCoMo）。v1 摘要中的 117× 未加"仅在线"限定。一篇独立复现称配置排序成立，回答阶段 token 约 0.66–0.72k 对 full-context 18.84k，但节省发生在大量前期 memory 构建成本之后，且并非所有配置都复现论文结果 ([arXiv 2607.29104](https://arxiv.org/pdf/2607.29104))。

### 把推理放到空闲时间

Letta 与 Berkeley 的 sleep-time compute 论文（arXiv 2504.13171）报告：在 Stateful GSM-Symbolic 与 Stateful AIME 上，同等准确率所需 test-time compute 降约 **5×**；扩大 sleep-time compute 使准确率最多 +13%（GSM-Symbolic）/ +18%（AIME）；Multi-Query GSM-Symbolic 每 context 10 个 query 时平均每 query 成本降 **2.5×**（成本模型中 test-time token 权重为 sleep-time 的 10×）；SWE-Features（33 例）低预算下 test-time token 最多约降 1.5×。机制是 sleep-time agent 用 `rethink_memory` 函数（最多调用 10 次）改写上下文；效果与 query 可预测性相关 ([arXiv 2504.13171](https://arxiv.org/html/2504.13171v1))。该论文的基准是推理题与 SWE-Features，不是月/年级对话记忆。

### Prompt caching 的价格结构

Anthropic 与 OpenAI 都按前缀精确匹配缓存。下表为官方文档数字。

| 项目 | Anthropic | OpenAI |
|---|---|---|
| 前缀顺序/匹配 | tools → system → messages，精确匹配到 `cache_control` 块；每请求最多 4 个显式断点，读取时向前最多检查 20 个块 | 前缀匹配；GPT-5.6+ 最小 1,024 visible input tokens |
| 读取价 | 多数模型 0.1×；Opus 5.5、Sonnet 5.5 为 0.05×；Fable/Mythos 5.1/5.2 为 0.025× | 多数 0.1×，部分 GPT-6.x 为 0.05× |
| 写入价/TTL | 5 分钟写入 1.25×（默认，读取免费续期），1 小时写入 2× | 写入 30 分钟寿命 1.25×，12 小时 2.5×；较早模型无单独写入费，`in_memory` 通常 5–10 分钟不活动，`24h` 最长 24 小时 |
| 最小长度 | 512（Fable/Mythos 5.x、Opus 5.5、Sonnet 5.5、Haiku 5.5）；1,024；2,048；4,096（Opus 4.5/4.6、Haiku 4.5）；不足时静默不缓存 | 见上 |
| 示例 | Opus 5.5 base $4/MTok，5 分钟写 $5，1 小时写 $8，读 $0.20/MTok | 示例部署 token 命中率：单轮 judge 约 70%，多轮 agent 超过 90%（文档称仅为示意） |
| 来源 | [Anthropic prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) | [OpenAI prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching) |

失效规则：改 tool 定义使 tools、system、messages 三层缓存全部失效；改 system prompt 使 system 与 messages 失效；改 `tool_choice` 或增删图片使 system 层失效（该处两节笔记表述略有差异，另有"thinking 配置使 messages 失效"的说法）；中途编辑顶层 system 会使缓存失效，在支持的模型上可改以追加 `{"role":"system"}` 消息承载变化 ([Anthropic prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching))。文档称长文档的 time-to-first-token "generally" 改善，未给量化百分比。Manus 报告命中与未命中差 10 倍（Claude Sonnet 示例 0.30 对 3 USD/MTok），平均输入输出 token 比约 100:1，据此保持前缀稳定、只追加 ([Manus](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus))。Google ADK 同样把稳定前缀（system、身份、长期摘要）与可变后缀分开，`static instruction` 保持 system 不变 ([Google Developers Blog](https://developers.googleblog.com/architecting-efficient-context-aware-multi-agent-framework-for-production/))。仅就价格倍率做算术：写入溢价 1.25× 对读取 0.1×，同一前缀至少被复用一次，写入溢价才可能被读取折扣抵消；这是笔记作者的算术推论，来源未这样表述。

### 增长上限的实际形式

已记录的增长控制主要是写入时合并、离线重组与索引层硬截断，上限单位各不相同：Letta 以字符（block `limit`）、Claude Code 以行/字节（MEMORY.md 200 行或 25KB，超限时写入成功但返回要求重写索引的错误，超出部分下次加载时被丢弃 ([Claude Code memory](https://code.claude.com/docs/en/memory))）、ChatGPT 逆向观察到的是条目数、Skills 仅常驻元数据。消费级助手（ChatGPT、Gemini、Copilot）的条数上限与每次注入的 token 预算，官方来源均未披露。

## 五、"短 system prompt 起步 + 外部状态重建"：近似该模式的现有系统

没有找到把这一模式本身命名并评测的来源。下面是与其结构近似的系统，均按各来源自述。共同点是：每次新窗口由一个小的固定入口（指令文件、索引、blocks）加外部存储组成，细节按需读入。

| 系统 | 新窗口起步内容 | 承载"过去记忆" | 承载"应用/运行规则" | 按需展开 | 来源 |
|---|---|---|---|---|---|
| Claude Code | "Each Claude Code session begins with a fresh context window"；CLAUDE.md 与 auto memory 跨会话携带知识 | `MEMORY.md` 前 200 行或 25KB 的索引 | 多层级 CLAUDE.md 拼接（managed policy → 用户 → 项目 → 本地） | 主题文件由 Claude 读取；子目录 CLAUDE.md 与带 `paths:` 的 rules 在处理匹配文件时加载；`/compact` 后根 CLAUDE.md 从磁盘重新注入 | [Claude Code memory](https://code.claude.com/docs/en/memory) |
| Anthropic memory tool | 启用后 API 自动在系统提示中加入"始终先查看 memory 目录"的协议 | 开发者基础设施上的 `/memories` 目录，跨会话持久 | 由应用决定 | Claude 通过工具调用增删改查 | [Memory tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)；[Anthropic blog](https://claude.com/blog/context-management) |
| Letta / MemGPT | system instructions + 固定大小 working context + FIFO 队列每轮组装；blocks 以 XML 样式前置到每次调用 | memory blocks（字符 limit，always visible）；archival/recall 经函数调用换入 | system instructions（只读） | 函数调用分页 | [Letta docs](https://docs.letta.com/guides/core-concepts/memory/memory-blocks)；[arXiv 2310.08560](https://arxiv.org/pdf/2310.08560) |
| Anthropic 四层模型 | injected context 层每会话重建 | transcripts → memory notes → 表征（如 wiki）→ injected context | — | 底层作为可搜索日志；来源自述风险：injected 层中的错误"can be carried into every session" | [Anthropic](https://anthropic.com/engineering/components-of-agent-memory) |
| Agent Skills | 启动时仅预载各 skill 的 name 与 description | — | SKILL.md 作为流程指令 | 三层 progressive disclosure | [Anthropic Skills](https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills) |
| ChatGPT（第三方逆向） | session metadata 一次性注入 + user memory + 近期对话摘要 + 当前会话滑动窗口 | user memory 与摘要；超限旧消息的内容"留存于 user memory 与摘要" | — | token 预算未知 | [GIGAZINE](https://www.gigazine.net/gsc_news/en/20251226-reverse-engineered-chatgpt-memory-system) |
| Anthropic 研究 agent | lead 把计划写入外部 Memory；上下文满时以干净上下文的新 subagent 加 handoff 续跑 | 外部 Memory | subagent brief | handoff | [Anthropic multi-agent](https://www.anthropic.com/engineering/multi-agent-research-system) |
| Codex | AGENTS.md 每次运行构建一次，合并上限默认 32 KiB | 自动 Memories（默认关闭，后台生成） | AGENTS.md | 页面未说明 | [Codex AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md) |
| Kiro / Windsurf | steering 文件或 rules，按 always/fileMatch/auto/manual 等模式引入 | — | steering/rules | 模式触发 | [Kiro Steering](https://kiro.dev/docs/steering/) |

从价格结构看，该模式与缓存的关系是：Anthropic 文档规定改动 system prompt 会使 system 与 messages 层缓存失效，中途改指令可改为追加 `{"role":"system"}` 消息 ([Anthropic prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching))。至于每轮重建的记忆摘要是否保持缓存命中，没有官方实测。MemGPT 的做法在固定大小 working context 之外把溢出内容驱逐为递归摘要，被驱逐消息仍留在 recall storage ([arXiv 2310.08560](https://arxiv.org/html/2310.08560))。MEM1 则走另一条路线，用 RL 让 agent 每轮只保留一个紧凑内部状态，实现近似恒定内存（见第二节表格的自报数字与局限）。

## 缺口与未核实项

**关于成本的缺口。** 没有找到月/年级的长期实测：上述基准的 history 长度为单次对话集（约 26k–115k tokens）量级；没有 memory 构建成本加多月累计 per-turn 成本随历史增长的曲线；没有"短 system prompt + 外部状态重建"与持续历史回放的长期成本对比。Sleep-time compute 的实验基于推理题与 SWE-Features，没有对话 agent 上的实测。LangChain/LangMem 的官方成本数据、OpenAI 缓存折扣的当前官方数字（本次未检索，表中数字来自 OpenAI 页面抓取）与 Google Gemini context caching 的价格与 TTL 均未取得。ChatGPT 等产品每次注入的记忆摘要若在会话间变化，与固定前缀缓存的关系未见文档。

**关于机制细节的缺口。** Claude Code auto-compact 的官方阈值与保留清单没有官方文档，只有互相矛盾的第三方说法；Gemini CLI `/compress` 文档返回 404；Devin 自身的 compaction 实现、Cursor summarization 的保留项均无机制数据；LangGraph 文档页只返回 "Redirecting..."；Cognee 抓取 404；Letta 官方 sleep-time 博客直接抓取 403，相关内容来自搜索摘要。Cursor 与 Windsurf 的 Memories 现状、Gemini CLI `save_memory` 的保存位置、Codex 记忆的注入大小、GitHub Copilot custom instructions 的限制均未确认。ChatGPT、Gemini、Copilot 的条数上限与注入 token 预算，官方来源均未披露，ChatGPT 的分层结构仅来自第三方逆向，且其条数（33、15）只是作者自己账户的观察值。Claude Code auto memory 四种 type 的具体名称因页面被截断未核实。

**关于证据质量的缺口。** 递归摘要与摘要信息损失的定量研究未检索；subagent 传递中具体丢失内容的量化测量未找到；decay 公式、TTL、重要性评分、千/万级记忆条目下检索质量退化曲线、"stale fact 召回率"专门度量、遗忘策略效果的独立消融均未找到；agentic 记忆检索与自动注入的同基准对比、query rewriting 的独立增益未找到。JetBrains 论文的数字来自搜索摘要，多篇 2026 年 arXiv 条目（含 LoCoMo-Plus、AMA-Bench、Hippocampus 等及上文第三节所列检索论文）只有摘要、无结果表，APDMem 数字未取得。MemOS 全文结果表、原版 HippoRAG、MIRIX、Nemori 细节未获取，综述 arXiv 2404.13501 与 2504.15965 未核实。LoCoMo 的平均 token 数在其原论文（约 9.2k/对话）与 Mem0 论文（约 26k）中陈述不同，两者各自陈述，未核对差异原因。除 LightMem 有一篇独立复现外，本报告引用的成本与准确率数字均为作者或厂商自报，Mem0 与 Zep 之间的争议复现未核实。
