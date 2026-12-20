# Long-lived Agent 的 per-turn token cost 有界化机制与 "短 system prompt 重建记忆" 模式

注：所有数字均为各来源自述（vendor/作者自报），除非注明有独立复现。检索约 20 次，未覆盖项见各节 Gaps。

## Q1. memory 系统 vs full-history replay：per-turn token / latency 的实测

### Takeaway
Mem0、Zep、LightMem 等均自报 per-query 上下文 token 下降约 90%+、p95 latency 下降约 90%，但这些数字多为"仅在线检索/回答阶段"，memory 构建（extract/update/offline）的 LLM 成本通常单独计；LightMem 有独立复现指出节省以前期构建成本为代价。

### Cited Findings
- Mem0（LOCOMO，GPT-4o-mini）：Full-context 26,031 tokens/对话、total p95 latency 17.117s；Mem0 检索记忆 1,764 tokens、total p95 1.440s（search p95 0.200s）；Mem0g 3,616 tokens、p95 2.590s。论文摘要称 p95 latency 降 91%、token cost 降 >90%（抓取到的正文表述为 Mem0 92% / Mem0g 85%，与摘要 91% 有小差异）。— [arXiv 2504.19413](https://arxiv.org/html/2504.19413v1)
- Mem0 同表准确率（LLM-as-judge J）：Full-context 72.90；Mem0g 68.44；Mem0 66.88；Zep 65.99；LangMem 58.10；OpenAI memory 52.90；最佳 RAG（k=2, 256-token chunk）60.97。即 memory 方案的准确率低于 full-context，换取 token/latency。— [arXiv 2504.19413](https://arxiv.org/html/2504.19413v1)
- Mem0 其他方案的检索 token：Zep 3,911；A-Mem 2,520；LangMem 127（p95 60.40s）；OpenAI 4,437。存储 footprint：Mem0 ~7k、Mem0g ~14k、Zep >600k tokens。— [arXiv 2504.19413](https://arxiv.org/html/2504.19413v1)
- 对 Mem0 的批评（二手博客，未核实）：90% 节省仅指检索，不含 memory extraction 的 LLM 调用，且对"压缩过的 baseline"节省会变小。— [dev.to](https://dev.to/crabtalk/mem0-what-three-memory-scopes-actually-cost-1kpc)
- Mem0 官网 research 页（2026-05 更新）称新算法 LoCoMo 92.5，full-context 在同基准用 25,000+ tokens。— [mem0.ai/research](https://mem0.ai/research)
- Zep（LongMemEval，Zep 自报）：准确率最多 +18.5%，latency 降 90%；GPT-4o 71.2% vs full-context 60.2%；GPT-4o-mini 63.8% vs 55.4%；median latency 2.58s vs 28.9s；上下文约 1.6k vs 约 115k tokens。DMR：Zep 94.8% vs MemGPT 93.4%。— [arXiv 2501.13956](https://arxiv.org/html/2501.13956v1) ；[Zep blog](https://blog.getzep.com/state-of-the-art-agent-memory/)
- LightMem（ICLR 2026）：三段式（sensory 预压缩 → topic-aware short-term → sleep-time 离线更新 long-term）。v4 报告：含离线+在线成本，token 降最多 38×（GPT）/ 21.8×（Qwen）；仅在线成本降 105.9×/117.1×；QA 准确率最多 +7.7%（LongMemEval）、+29.3%（LoCoMo）。v1 摘要的 117× 未加"仅在线"限定。— [arXiv 2510.18866](https://arxiv.org/html/2510.18866v4)
- LightMem 独立复现：配置排序成立；回答阶段 token 约 0.66–0.72k vs full-context 18.84k；但节省发生在大量前期 memory 构建成本之后，且并非所有配置都复现论文结果。— [arXiv 2607.29104](https://arxiv.org/pdf/2607.29104)
- MemGPT：prompt 分为 system instructions / 固定大小可写 working context / FIFO queue 三段，外部上下文（archival/recall）通过 function call 分页换入换出，类比 OS virtual memory。— [arXiv 2310.08560](https://arxiv.org/pdf/2310.08560)
- 摘要 vs 其他压缩的成本（JetBrains, SWE-agent/SWE-bench Verified）：observation token 约占平均 turn 的 84%；observation masking 与 LLM summarization 都使成本较 raw agent 降一半以上；最佳模型下 masking 便宜约 52% 且 solve rate +2.6%；masking 与 summarization 表现相当（例 53.8%→54.8%）；hybrid 再降 7%（vs masking）/ 11%（vs summarization）；v3 对 OpenHands 有初步泛化证据。— [arXiv 2508.21433](https://arxiv.org/abs/2508.21433v3)
- Anthropic context management（内部 agentic search eval）：memory tool + context editing 较 baseline 提升 39%，仅 context editing 29%；100-turn web search eval 中 context editing 使 token 消耗降 84%。— [claude.com/blog/context-management](https://claude.com/blog/context-management)
- Anthropic 指出 "context rot"：上下文增长时模型对其中信息的召回能力下降，context 视为有限资源。— [Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)

### Inferences
- 各自报数字的口径不同（在线 vs 含构建、baseline 是否压缩），不可直接横向比较。

### Gaps
- 未找到把"memory 构建成本 + 多月累计 per-turn 成本随历史增长曲线"做长期（月/年级）实测的论文；上述基准的 history 长度为单次对话集（~26k–115k tokens）量级。
- 未取得 LangChain/LangMem 官方成本数据。

## Q2. always-loaded core 与 retrieved memory 的划分

### Takeaway
各系统用"小的、有硬上限的常驻层 + 指针/索引 + 按需读取"：Letta 用 character-limit 的 memory blocks；Claude Code 用 MEMORY.md 索引（前 200 行或 25KB）；Skills 只常驻 name/description；ChatGPT（逆向工程）常驻 saved memories + 近期对话摘要。

### Cited Findings
- Letta memory block：字段 label / description / value / limit（按字符数）；blocks 前置到 prompt 中，"always visible - no retrieval needed"；默认 agent 可读写，可设 read_only；可多 agent 共享；文档示例 limit 4000–6000，无推荐大小。— [Letta docs](https://docs.letta.com/guides/core-concepts/memory/memory-blocks)
- Claude Code auto memory：`MEMORY.md` 是"一条记忆一行"的索引，会话启动时仅加载前 200 行或 25KB（先到者）；topic 文件启动时不加载，Claude 用标准文件工具按需读取；Claude 将详细内容移入 topic 文件以保持 MEMORY.md 简短；memory 文件不受 transcript 保留期清理。— [Claude Code memory docs](https://code.claude.com/docs/en/memory)
- Claude Code CLAUDE.md：建议每文件 <200 行，更长"消耗更多上下文并降低遵循度"；`@import` 不减少上下文成本；子目录 CLAUDE.md 与带 `paths:` 的 rules 按需加载；根 CLAUDE.md 在 `/compact` 后从磁盘重新注入。— [Claude Code memory docs](https://code.claude.com/docs/en/memory)
- Anthropic Agent Skills：三层 progressive disclosure——L1 启动时把每个已装 skill 的 `name` 和 `description` 预载进 system prompt；L2 判断相关时读完整 SKILL.md；L3 SKILL.md 引用的附带文件按需浏览；称可捆绑的上下文量"effectively unbounded"。文中未给 token 数。— [Anthropic Skills](https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills)
- Anthropic "just-in-time" 上下文：agent 保留轻量标识符（文件路径、存储的查询、链接），运行时用工具加载；与 compaction、structured note-taking、sub-agent 并列。— [Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- Anthropic "components of agent memory"：四层——transcripts（可搜索事件日志）→ memory notes → 表征（如 wiki）→ injected context；injected 层每次会话加载，"an incorrect note can be carried into every session"。— [Anthropic](https://anthropic.com/engineering/components-of-agent-memory)
- ChatGPT memory（第三方逆向，非 OpenAI 官方）：无向量库/RAG；层次为 session metadata（会话开始一次性注入）、user memory（作者账户里 33 条事实，每次注入）、近期对话摘要（作者账户 15 条，仅含用户消息）、当前会话滑动窗口（按 token 上限丢最旧消息）。token 预算未知。— [GIGAZINE 报道 Manthan Gupta 分析](https://www.gigazine.net/gsc_news/en/20251226-reverse-engineered-chatgpt-memory-system) ；[Simon Willison](https://simonwillison.net/2025/may/21/chatgpt-new-memory/)
- Letta Code 新版 MemFS/context repositories：git 版本化的记忆文件系统（2026-02 发布）；Docker server 仍用旧 memory blocks。— [letta.com/blog/context-repositories（经搜索摘要，页面直接抓取 403）](https://letta.com/blog/context-repositories) ；[Letta docs](https://docs.letta.com/guides/agents/sleep-time-agents)
- MemGPT 的 working context 是固定大小、仅可经 function call 写入的读写块。— [arXiv 2310.08560](https://arxiv.org/pdf/2310.08560)

### Inferences
- 各系统的上限单位不同：字符（Letta）、行/字节（Claude Code）、条目数（ChatGPT 观察值）、仅元数据（Skills）。

### Gaps
- ChatGPT 的实际 token 预算无官方文档；Skills 元数据的单项 token 成本文中未给出。
- 未找到"如何决定某条记忆进入核心层"的量化准入规则（多为设计原则/由 agent 自行判断）。

## Q3. 检索策略：recall 与成本的平衡

### Takeaway
找到的材料显示 reranking 与融合质量影响显著；agentic search vs 自动注入缺少直接对比的可靠数据（本次未能核实 APDMem 等论文的数字）。

### Cited Findings
- Anthropic 内部 Stainless 语料实验（约 350,000 文件、约 420M tokens）：wiki + search 61%，仅 search 53%，仅 wiki 48%（峰值）；组合方式"每题节省约 20,000 tokens"。— [Anthropic](https://anthropic.com/engineering/components-of-agent-memory)
- 一篇论文称 LongMemEval（500 题、19K 带时间戳 session）上 hybrid RRF+recency 达 R@10=0.978，同时论证最优融合方式随工作负载变化（LoCoMo 上对比 BM25）。— [arXiv 2603.15599（经搜索摘要，未读全文）](https://arxiv.org/pdf/2603.15599v1)
- SmartSearch：检索在搜索时完全确定性（NER/POS 词项抽取，无 LLM 调用）；作者称 query expansion 与 reranker 质量带来大收益，复杂搜索策略边际递减；listwise rerank 轻量模型优于 pointwise。— [arXiv 2604.04853（经搜索摘要）](https://arxiv.org/pdf/2604.04853v1)
- MemReranker：在 LongMemEval 上评测；GPT-4o-mini 作 reranker 表现差（MAP 0.5684）。— [arXiv 2605.06132（经搜索摘要）](https://arxiv.org/pdf/2605.06132)
- APDMem（agent 控制的 progressive disclosure、dense+lexical RRF）：存在，但本次 PDF 无法解析，数字未取得。— [arXiv 2610.02472](https://arxiv.org/pdf/2610.02472)
- Mem0 的 RAG baseline 最佳配置 k=2、256-token chunk，J=60.97，低于 Mem0（66.88）。— [arXiv 2504.19413](https://arxiv.org/html/2504.19413v1)
- Mem0 检索配置：最近 m=10 条消息 + s=10 条相似记忆；Mem0g 用 Neo4j 图存储。— [arXiv 2504.19413](https://arxiv.org/html/2504.19413v1)
- 某本地 memory 系统的 LongMemEval 评测称 multi-session 推理仍难（Hit@5 ≤43.6%）。— [arXiv 2603.16171（经搜索摘要）](https://arxiv.org/pdf/2603.16171v1.pdf)
- Claude Code / Anthropic memory tool 属 agentic 方式：模型自行用文件工具读取 topic 文件；ChatGPT（逆向）属自动注入预摘要，作者称省去每次查询的相似度检索，代价是历史细节。— [Claude Code docs](https://code.claude.com/docs/en/memory) ；[GIGAZINE](https://www.gigazine.net/gsc_news/en/20251226-reverse-engineered-chatgpt-memory-system)

### Inferences
- 上述 hybrid/rerank 数字来自不同基准与指标（R@10、MAP、J），不可互比。

### Gaps
- query rewriting 的独立准确率增益、agentic memory-search-as-tool 与自动注入的同基准对比：未找到可核实的数字。
- 多数 2026 年 arXiv 条目仅有搜索摘要，未读全文。

## Q4. 记忆随时间增长：decay、dedup、merge、re-summarization、归档、规模

### Takeaway
已记录的机制主要是写入时 ADD/UPDATE/DELETE/NOOP、离线 consolidation（sleep-time/dreaming）与定期 reorganize/defragment；明确的 decay/forgetting 策略在所查文档中缺失，千级以上规模的实测稀少。

### Cited Findings
- Mem0 写入阶段由 LLM 经 tool call 选择 ADD / UPDATE / DELETE / NOOP；Mem0g 将过时关系标记为 invalid 而非物理删除，以支持时间推理。— [arXiv 2504.19413](https://arxiv.org/html/2504.19413v1)
- Zep/Graphiti：带时间戳与有效期的 temporal knowledge graph；Zep 存储 >600k tokens（Mem0 ~7k）。— [arXiv 2501.13956](https://arxiv.org/html/2501.13956v1) ；[arXiv 2504.19413](https://arxiv.org/html/2504.19413v1)
- Anthropic "components of agent memory"：文中未描述 decay/forgetting 机制，只描述 drift（"Memory can also drift and become irrelevant"；Sonnet 3.7 的 Pokémon 笔记持续过时）；"dreaming" 反思日志生成新 notes；wiki-only 得分随 dreaming 从 2 增至 128 sessions 由 13% 升至 48%；一次重构使简报中事实 41/57 → 57/57；第二轮 dreaming 使某 wiki 由 38 条/225 链接 → 41 条/278 链接；某 wiki 达 203 KB（语料 115 KB 的 1.77 倍）；Sonnet 3.7 的 Pokémon memory 共 977,930 字符/413 文件，对比 Fable 5 的 43,406 字符。作者提出（未测试）按易变信息与访问频率调节 dreaming 节奏。— [Anthropic](https://anthropic.com/engineering/components-of-agent-memory)
- Letta：reorganize/defragmentation 先备份 memory 仓库，再由 subagent 拆分大文件、合并重复、重构层级（搜索摘要称目标 15–25 个聚焦文件）；"dream" 在后台复盘近期对话并写入记忆，触发条件为 N 个 agent step 后或 context compaction 时（无默认值）；可选 "Agent reviews before applying" 二次审阅（更耗 token）。— [Letta docs](https://docs.letta.com/guides/agents/sleep-time-agents) ；[搜索摘要：Letta blog](https://letta.com/blog/context-repositories)
- ChatGPT（逆向）：当前会话窗口超限丢最旧消息，内容"留存于 user memory 与摘要"；用户可要求删除记忆。— [GIGAZINE](https://www.gigazine.net/gsc_news/en/20251226-reverse-engineered-chatgpt-memory-system)
- Claude Code：session transcript 按 `cleanupPeriodDays` 删除，memory 文件不在清理范围，直到被编辑/删除。— [Claude Code docs](https://code.claude.com/docs/en/memory)
- Anthropic multi-agent 系统：接近限制时 agent 总结已完成阶段、把关键信息存外部，并可 spawn 干净上下文的新 subagent，通过 handoff 保持连续。— [Anthropic](https://www.anthropic.com/engineering/multi-agent-research-system)

### Inferences
- 已查文档中，增长控制主要靠"写入时合并 + 离线重组 + 索引上限截断"；Claude Code 的 200 行/25KB 上限是对索引层的硬截断。

### Gaps
- decay 公式、TTL、重要性评分、千/万级记忆条目下的检索质量退化曲线：未找到可引用的实测。
- Letta 官方 sleep-time blog 的页面直接抓取 403，defragmentation 的"15–25 files"来自搜索摘要，未核对原文。

## Q5. Sleep-time compute / 后台 consolidation

### Takeaway
Letta+Berkeley 论文报告：把推理预先在空闲时做，可使达到同等准确率所需的 test-time compute 降约 5×，多 query 摊销下每 query 成本降 2.5×。

### Cited Findings
- 论文 arXiv 2504.13171：Stateful GSM-Symbolic 与 Stateful AIME 上同等准确率 test-time compute 降约 5×；扩大 sleep-time compute 准确率最多 +13%（GSM-Symbolic）/ +18%（AIME）；Multi-Query GSM-Symbolic 每 context 10 个 query 时平均每 query 成本降 2.5×（成本模型中 test-time token 权重为 sleep-time 的 10×）；SWE-Features（33 例）低预算下 test-time token 最多约降 1.5×。— [arXiv 2504.13171](https://arxiv.org/html/2504.13171v1)
- 机制：sleep-time agent 被提示做推断并改写 context，用 `rethink_memory` 函数（最多调用 10 次）替换上下文，`finish_rethinking` 结束。— [arXiv 2504.13171](https://arxiv.org/html/2504.13171v1)
- 效果与 query 可预测性相关：预测性越高（以 Llama2-70B 下问题 log-prob 衡量），相对标准 test-time compute 的优势越大。— [arXiv 2504.13171](https://arxiv.org/html/2504.13171v1)
- 同样的 test-time token 预算下优于 pass@k 并行采样（搜索摘要转述）。— [arXiv 2504.13171](https://arxiv.org/abs/2504.13171)
- Letta 原设计：primary + sleep-time agent 成对，后者以 "anytime" 方式修改共享 memory，primary 无需等待。— [letta.com/blog/sleep-time-compute](https://letta.com/blog/sleep-time-compute)（搜索摘要）
- LightMem 把 long-term memory 更新放到离线 "sleep-time" 阶段。— [arXiv 2510.18866](https://arxiv.org/html/2510.18866v4)

### Gaps
- 论文基准为推理题与 SWE-Features，不是月/年级对话记忆；对话 agent 上的实测成本未找到。

## Q6. Dispatcher/orchestrator 与 sub-agent brief 的 token economics

### Takeaway
Anthropic 自报：agent 约 4× chat 的 token，multi-agent 约 15×；token 用量解释 BrowseComp 约 80% 性能方差；subagent 只回传压缩摘要（1,000–2,000 tokens）使 lead 上下文保持精简。

### Cited Findings
- "agents typically use about 4× more tokens than chat interactions"，"multi-agent systems use about 15× more tokens than chats"；token 用量单独解释 BrowseComp 约 80% 的性能方差。— [Anthropic multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)
- Claude Opus 4 lead + Sonnet 4 subagents 在内部 research eval 上比单 agent Opus 4 高 90.2%；并行使复杂查询研究时间最多降 90%。— 同上
- Orchestrator-worker：lead 分析查询、制定策略、并行 spawn subagents；每个 subagent 需要明确目标、输出格式、工具/来源指引、任务边界，模糊 brief 导致重复工作；按复杂度分配投入（简单事实查找 1 个 agent、3–10 次工具调用）。— 同上
- lead 把 plan 存入 Memory，因为上下文超过 200,000 tokens 会被截断。— 同上
- Sub-agent 架构：各自"only a condensed, distilled summary (often 1,000-2,000 tokens)" 回传。— [Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- OpenAI：manager pattern（agents as tools，manager 保持上下文并掌控回复）与 handoffs（控制权转移，接收方接管下一次回复；高级用法可携带结构化 metadata 或过滤后的历史）。无 token 经济数字。— [OpenAI orchestration guide](https://developers.openai.com/api/docs/guides/agents/orchestration) ；[Practical guide PDF](https://cdn.openai.com/business-guides-and-resources/a-practical-guide-to-building-agents.pdf)（均经搜索摘要，未读全文）

### Gaps
- OpenAI 文档未见 per-turn token 对比数据；multi-agent 的 15× 为总消耗而非 lead 上下文大小，二者关系文中未量化。

## Q7. Prompt caching 对长期成本的贡献

### Takeaway
稳定前缀（tools → system → messages 顺序）可按折扣价读取；cache 读价为 base 的 0.1×（部分新模型 0.05× / 0.025×），写价 1.25×（5 分钟）或 2×（1 小时）。

### Cited Findings
- 倍率：5m 写 1.25×；1h 写 2×；读/刷新多数模型 0.1×；Claude Fable 5.2 / Mythos 5.2 / Fable 5.1 / Mythos 5.1 为 0.025×；Opus 5.5、Sonnet 5.5 为 0.05×。示例：Opus 5.5 base $4/MTok，5m 写 $5，1h 写 $8，读 $0.20/MTok。— [Claude prompt caching docs](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
- TTL 默认 5 分钟，每次命中刷新且不额外收费；1h 可选。— 同上
- 最小可缓存长度：Fable/Mythos 5.x、Opus 5.5、Sonnet 5.5、Haiku 5.5 为 512 tokens；Opus 4.8/Sonnet 5 等 1,024；Opus 4.7 2,048；Opus 4.6/4.5、Haiku 4.5 为 4,096。— 同上
- 失效规则：改 tool 定义会使 tools/system/messages 全部失效；改 system prompt 使 system 与 messages 失效；`tool_choice`、图片、thinking 配置等使 messages 失效；中途编辑顶层 system 会使 cache 失效，支持的模型可改以 `{"role":"system"}` 消息追加变化。— 同上
- 延迟：文档称"generally see improved time-to-first-token for long documents"，未给量化百分比。— 同上
- ChatGPT 等产品每次注入的 memory 摘要若在会话间变化，则与固定前缀缓存的关系：未见文档。

### Gaps
- 未找到 OpenAI 缓存折扣的当前官方数字（本次未检索）；未找到"每轮重建 memory 的 system prompt 是否保持缓存命中"的官方实测。

## Q8. Stateless / 每轮从外部状态重建上下文的设计

### Takeaway
已有做法：Claude Code 每个 session 以新的 context window 开始，靠 CLAUDE.md + MEMORY.md 索引（前 200 行/25KB）从磁盘重建；ChatGPT（逆向）每次注入固定层；Letta blocks 前置于 prompt；Anthropic memory tool 为 client-side 文件系统。

### Cited Findings
- "Each Claude Code session begins with a fresh context window. CLAUDE.md files and auto memory carry knowledge across sessions"；`/compact` 后根 CLAUDE.md 从磁盘重新读取并注入。— [Claude Code docs](https://code.claude.com/docs/en/memory)
- Anthropic memory tool：Claude 通过工具调用在开发者基础设施上的"dedicated memory directory"中增删改查文件，跨会话持久，客户端实现，开发者控制存储后端。— [claude.com/blog/context-management](https://claude.com/blog/context-management)
- Letta blocks 在每次调用时以 XML 样式前置到 prompt；MemGPT 以 system instructions + working context + FIFO queue 每轮组装 main context。— [Letta docs](https://docs.letta.com/guides/core-concepts/memory/memory-blocks) ；[arXiv 2310.08560](https://arxiv.org/pdf/2310.08560)
- Anthropic 研究 agent：lead 把 plan 写入外部 Memory，上下文满时用干净上下文的新 subagent + handoff 续跑。— [Anthropic](https://www.anthropic.com/engineering/multi-agent-research-system)
- Anthropic 的四层模型（transcripts → notes → wiki → injected context）把底层作为可搜索日志，injected 层作为每会话重建的入口。— [Anthropic](https://anthropic.com/engineering/components-of-agent-memory)
- 风险（来源自述）：injected 层中的错误会被带入每个会话。— 同上

### Gaps
- 未找到把"短 system prompt + 外部状态重建"与持续历史回放做月/年级成本对比的公开测量。
- LangChain/LangGraph checkpoint/store 的官方 token 经济说明未检索。
