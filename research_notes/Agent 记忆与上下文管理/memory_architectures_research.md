# LLM Agent 长期记忆架构（学术文献调研，2023–2026）

说明：以下均为各论文自身报告的内容（来自 arXiv HTML 全文，PDF 直取失败），不含建议。数字均为论文自报；不同论文的评测设置（骨干模型、judge、是否排除 adversarial 类）不同，数值不可直接横向比较。未能核实的内容标为"未核实/仅摘要"。

## 1. 主要架构：机制与自报结果

### Takeaway
各系统可大致分为：OS 式分层（MemGPT、MemoryOS、MemOS）、写入时抽取并更新（Mem0、Memory-R1）、图/时序图（Zep、Mem0g、HippoRAG）、自组织笔记（A-MEM）、反思/摘要层级（Generative Agents、Reflexion、RAPTOR、MemoryBank）、压缩与异步整合（LightMem、MEM1）。

### Cited Findings

**MemGPT / Letta** — Packer et al., *MemGPT: Towards LLMs as Operating Systems*, arXiv:2310.08560 — [HTML](https://arxiv.org/html/2310.08560)
- 主上下文（in-context）= 只读 system instructions + 固定大小可读写 working context（即 Letta 所称 core memory）+ FIFO 消息队列；外部上下文 = recall storage（完整消息历史）+ archival storage（任意长文本），需通过函数调用显式换入。
- 溢出处理：70% 上下文时发 memory pressure 警告，提示 LLM 保存重要信息；100% 时 flush，驱逐约 50% 队列消息并替换为递归摘要；被驱逐消息仍留在 recall storage。
- DMR 准确率（基础→+MemGPT）：GPT-3.5 Turbo 38.7%→66.9%；GPT-4 32.1%→92.5%；GPT-4 Turbo 35.3%→93.4%（ROUGE-L R 0.359→0.827）。
- Document QA：MemGPT 准确率不随文档数增加而变化，GPT-3.5 下明显退化（仅 50 个采样问题，文中无精确数值）。Nested KV（140 个 UUID 对，约 8k tokens）：GPT-4 + MemGPT 不受嵌套层数影响；GPT-3.5 在 1 层嵌套即降为 0%，GPT-4/GPT-4 Turbo 基线在 3 层降为 0%。
- 备注：Zep 论文称无法让 MemGPT 在 LongMemEval 上成功作答 — [Zep](https://arxiv.org/html/2501.13956)。

**Generative Agents** — Park et al., arXiv:2304.03442 — [HTML](https://arxiv.org/html/2304.03442)
- Memory stream：每条记忆含自然语言描述、创建时间、最近访问时间。
- 检索分 = α·recency + α·importance + α·relevance（均取 1，各项 min-max 归一化到 [0,1]）；recency 为指数衰减，每个游戏小时 0.995；importance 由 LLM 在写入时打 1–10 整数分（如"打扫房间"=2，"向心上人表白"=8）；relevance 为 embedding 余弦相似度。
- Reflection：近期感知事件 importance 之和超过 150 时触发（约每天 2–3 次）；取最近 100 条记忆，先生成 3 个显著问题，再对每个问题生成 5 条带引用证据的高层洞察。
- 消融（TrueSkill μ）：完整 29.89；无 reflection 26.88；无 reflection 和 planning 25.64；人类众包基线 22.95；无 memory/planning/reflection 21.21。
- 涌现：两个游戏日内，知道 Sam 竞选的 agent 从 1 个（4%）到 8 个（32%）；知道派对的从 1 个到 13 个（52%）；虚假"知晓"声明 6/453（1.3%）。
- 失败模式（论文自述）：检索失败（Rajiv 未能回忆 Sam 竞选）、记忆片段不完整、embellishment（编造细节）、世界知识泄露、记忆增多后地点选择变差。

**Mem0 / Mem0g** — Chhikara et al., *Mem0: Building Production-Ready AI Agents with Scalable Long-Term Memory*, arXiv:2504.19413 — [HTML](https://arxiv.org/html/2504.19413)
- 抽取阶段：LLM 读取最新消息对 + 对话摘要 + 最近 m=10 条消息，抽取候选事实；更新阶段：检索 top s=10 相似记忆，LLM 通过 tool call 选择 ADD / UPDATE / DELETE / NOOP。实验用 GPT-4o-mini。
- Mem0g：Neo4j 有向带标签图（实体=节点、关系=边）；冲突关系由 LLM resolver 标记为 invalid 而非删除（支持时序推理）；检索 = 实体中心 + 语义三元组。
- 评测：LoCoMo（10 段对话，每段约 26k tokens，每段约 200 题，排除 adversarial 类，因无标准答案）；指标 F1、BLEU-1、LLM-as-Judge (J)。
- J 分按题型（single-hop / multi-hop / open-domain / temporal）：Mem0 67.13 / 51.15 / 72.93 / 55.51；Mem0g 65.71 / 47.19 / 75.71 / 58.13；Zep 61.70 / 41.35 / 76.60 / 49.31；OpenAI memory 63.79 / 42.92 / 62.29 / 21.71。
- 总体 J：Full-context 72.90；Mem0g 68.44；Mem0 66.88；Zep 65.99；最佳 RAG 60.97；OpenAI 52.90；A-Mem 48.38。摘要称相对 OpenAI 提升 26%。
- 延迟：Mem0 检索 p50 0.148s / p95 0.200s，总计 p50 0.708s / p95 1.440s；Mem0g 总计 p50 1.091s / p95 2.590s；Full-context 总计 p50 9.870s / p95 17.117s（p95 降低 92% / 85%）。
- Token：每问检索上下文 Mem0 约 1,764，Mem0g 约 3,616，full-context 约 26,031；每段对话存储记忆 Mem0 约 7k、Mem0g 约 14k、Zep >600k tokens。论文称 Zep 的即时检索常失败，数小时后才改善（归因于异步后台处理）。

**Zep / Graphiti** — Rasmussen et al., *Zep: A Temporal Knowledge Graph Architecture for Agent Memory*, arXiv:2501.13956 — [HTML](https://arxiv.org/html/2501.13956)
- 三层图：episode 子图（原始消息/文本/JSON）、semantic entity 子图（实体与事实）、community 子图（实体聚类+摘要，用 label propagation，单步动态更新，仍需定期全量刷新）。
- 实体抽取用当前消息 + 前 4 条消息；实体名嵌入为 1024 维。
- Bi-temporal：事件时间 T 与摄入时间 T′；事实带 t_valid / t_invalid。边失效：新事实与旧事实在重叠时间段矛盾时，旧边 t_invalid 设为新边 t_valid（新信息优先）。
- 检索：cosine、Okapi BM25、BFS（n-hop）；重排：RRF、MMR、episode-mention 频率、节点距离、cross-encoder（最准最贵）。
- DMR（500 段对话）：gpt-4-turbo 下 Zep 94.8% vs MemGPT 93.4% vs full-conversation 94.4%；gpt-4o-mini 下 Zep 98.2% vs full 98.0%。作者认为 DMR 较弱（单轮事实检索，对话可放入上下文）。
- LongMemEval_S（约 115k tokens）：gpt-4o-mini 全上下文 55.4% / 31.3s / 115k tokens → Zep 63.8% / 3.20s / 1.6k；gpt-4o 全上下文 60.2% / 28.9s → Zep 71.2% / 2.58s。作者称准确率相对提升 15.2% / 18.5%，延迟降约 90%。
- 分题型（gpt-4o，全上下文→Zep）：single-session-preference 20.0→56.7；temporal-reasoning 45.1→62.4；multi-session 44.3→57.9；knowledge-update 78.2→83.3；single-session-assistant 94.6→80.4（下降）；gpt-4o-mini 的 knowledge-update 76.9→74.4（下降）。

**A-MEM** — Xu et al., *A-MEM: Agentic Memory for LLM Agents*, arXiv:2502.12110 — [HTML](https://arxiv.org/html/2502.12110)
- 笔记含原始内容、时间戳、LLM 生成的 keywords / tags / context 描述、embedding、links。
- 写入时：新笔记与已有笔记余弦检索 top-k（默认 10），LLM 决定建立哪些 link；Memory evolution：LLM 判断是否更新邻居笔记的 context/keywords/tags，更新后替换原笔记。检索：query embedding 取 top-k。
- LoCoMo（GPT-4o-mini，F1/BLEU-1）：Temporal 45.85/36.67（LoCoMo 18.41、MemGPT 25.52）；Multi-hop 27.02（LoCoMo 25.02）；Single-hop 44.65；Adversarial 50.03，低于 LoCoMo 基线 69.23。
- 成本：LoCoMo/MemGPT 约 16,900 tokens/问，A-Mem 约 1,200–2,500；单次记忆操作 <$0.0003；处理时间 5.4s（GPT-4o-mini）。DialSim F1 3.45 vs LoCoMo 2.55 vs MemGPT 1.18。
- 消融：去掉 link generation 和 evolution，multi-hop F1 降至 9.65；仅去 evolution 为 21.35；完整 27.02。
- 局限（论文自述）：质量取决于底层 LLM；仅文本；无误差棒/显著性检验。文中 token 数字前后不一致（1,200 vs 表中 2,520）。

**HippoRAG / HippoRAG 2** — Gutiérrez et al., HippoRAG arXiv:2405.14831（未单独抓取）；*From RAG to Memory: Non-Parametric Continual Learning for LLMs* (HippoRAG 2), arXiv:2502.14802 — [HTML](https://arxiv.org/html/2502.14802)
- HippoRAG 2 相对原版：KG 中新增 passage 节点（passage–phrase 以 "contains" 边相连）；整句 query 对 KG 三元组匹配（原版抽取 query 实体）；LLM "recognition memory" 过滤 top-5 三元组；PPR 种子 = 最多 5 个短语节点 + 全部 passage 节点（passage 权重 ×0.05）。
- 平均 QA F1：HippoRAG 2 59.8；原 HippoRAG 53.1；NV-Embed-v2 57.0。MuSiQue F1 48.6 vs 35.1；2Wiki 上原 HippoRAG 更高（71.8 vs 71.0）；LV-Eval 12.9 vs NV-Embed-v2 9.8；平均 passage recall@5 78.2 vs 63.8。去掉 passage 节点 recall@5 87.1→81.0。
- 离线索引成本（MuSiQue，11.6k passages）：时间 57.5→99.5 分钟；查询 0.9→1.2 s；QA GPU 显存 6.0→9.9 GB。

**MemoryOS** — Kang et al., *Memory OS of AI Agent*, arXiv:2506.06326 — [HTML](https://arxiv.org/html/2506.06326)
- 三层：STM（近期对话页）、MTM（按主题的 segment）、LPM（用户/agent 画像、特质、知识库）；四模块：存储、更新、检索、生成。
- 更新：STM→MTM 为 FIFO；MTM segment 的 "heat" 由检索次数、交互量、时近度计算；超阈值升入 LPM，MTM 满时淘汰最低 heat。
- LoCoMo（GPT-4o-mini）相对基线平均 F1 +49.11%、BLEU-1 +46.18%；约 4.9 次 LLM 调用/响应（A-Mem* 13 次）、约 3,874 检索 tokens（MemGPT 16,977）。消融：去 MTM 影响最大，其次 LPM。

**MemOS** — Li et al., *MemOS: A Memory OS for AI System*, arXiv:2507.03724 — [abs](https://arxiv.org/abs/2507.03724)
- 摘要层面：把 memory 视为可管理系统资源；三类记忆（plaintext、activation-based、parameter-level）；基本单元 MemCube（含内容与 provenance、versioning 元数据），可组合/迁移/融合；批评 RAG 为"无生命周期控制的无状态方案"。摘要页未给出基准数字（未抓全文，未核实）。

**Reflexion** — Shinn et al., arXiv:2303.11366 — [HTML](https://arxiv.org/html/2303.11366)
- Actor / Evaluator / Self-Reflection；短期记忆 = 轨迹，长期记忆 = 存储的文字反思，滑动窗口约 1–3 条（AlfWorld 3 条，编程 1 条）。
- HumanEval(Python) pass@1 91.0% vs GPT-4 80.1%；HumanEval(Rust) 68.0 vs 60.0；MBPP 77.1 vs 80.1（落后）；LeetcodeHard 15.0 vs 7.5；AlfWorld 130/134；HotPotQA 比基线约 +20%。
- 局限：依赖 LLM 自评；可能陷入局部最优；记忆仅滑动窗口；WebShop 上无显著提升。

**MemoryBank** — Zhong et al., arXiv:2305.10250 — [HTML](https://arxiv.org/html/2305.10250)
- 存储：带时间戳对话、层级事件摘要（日摘要→全局摘要）、用户人格画像；检索：DPR 式双塔 + FAISS。
- 遗忘：Ebbinghaus R = e^(−t/S)，S 初始为 1，每次被召回 S+1 且 t 重置为 0。
- SiliconFriend：开源模型用约 38k 心理对话 LoRA（rank 16）微调。评测：15 个模拟用户 10 天、194 个探测问题；ChatGPT 版英文 correctness 0.716、coherence 0.912；BELLE 中文 retrieval accuracy 0.856 vs ChatGPT 0.711。
- 局限（自述）：遗忘模型"exploratory and highly simplified"；评测基于模拟对话与人工打分。

**RAPTOR** — Sarthi et al., arXiv:2401.18059 — [HTML](https://arxiv.org/html/2401.18059)
- 约 100 token 分块 → embedding → UMAP + GMM 聚类 → gpt-3.5-turbo 摘要 → 递归向上建树；查询用 tree traversal 或 collapsed tree（后者在 QASPER 子集更好，用于主结果，2,000 token 预算）。
- NarrativeQA METEOR 约 19.1（UnifiedQA-3B）；QASPER F1 55.7（GPT-4）vs CoLT5 XL 53.9；QuALITY 82.6% vs 此前最佳 62.3%（hard 子集 76.2%）。
- 摘要幻觉：150 个采样摘要中约 4% 含轻微无依据细节，作者称未向父节点传播、对 QA 无明显影响。

**LightMem** — Fang et al., arXiv:2510.18866 — [HTML](https://arxiv.org/html/2510.18866)
- Light1 感官记忆：LLMLingua-2 预压缩（压缩率 r）+ 注意力/语义混合 topic 分段；Light2 短期记忆：按 topic 填充 buffer（阈值 th tokens），满后 LLM 摘要并嵌入；Light3 长期记忆：测试时 soft update 直接插入，离线 "sleep-time" 并行更新（仅考虑时间戳更晚的相似条目）。
- LongMemEval-S（GPT-4o-mini）ACC / 总 tokens(k) / API 调用 / 运行时间(s)：FullText 56.80 / 105.07；A-MEM 62.60 / 1,605.81 / 986.55 / 5,132.06；MemoryOS 44.80 / 2,991.75 / 2,938.41 / 8,030.04；Mem0 53.61 / 1,152.62 / 811.57 / 4,248.49；LangMem 37.20；LightMem(r=0.7, th=512, online) 68.64 / 28.25 / 18.43 / 283.76；其离线 OP-update 另计 83.44k tokens、125.47 调用。
- Qwen3-30B-A3B：Mem0 39.51、A-MEM 65.20；LightMem(r=0.6, online) 70.20。GLM-4.6：FullText 36.71，NaiveRAG 73.20，LightMem 约 73.0。
- 数据不一致：Qwen r=0.4 在线调用数在表 2 为 16.54，在表 9 为 6.54（该文自相矛盾，抓取摘要者已标注）。

**Memory-R1** — Yan et al., arXiv:2508.19828 — [HTML](https://arxiv.org/html/2508.19828)
- 两个 RL 微调 agent：Memory Manager（对每条新信息选 ADD/UPDATE/DELETE/NOOP）与 Answer Agent（对 RAG 检索的 60 条记忆做 memory distillation 后作答）。PPO 或 GRPO；Manager 奖励 = 下游 Answer Agent 答案 exact match，Answer Agent 奖励 = 对标准答案 EM；两者分别训练。
- 训练数据仅 152 个 LoCoMo QA 对（划分 152/81/1307）；骨干 LLaMA-3.1-8B、Qwen-2.5 3B/7B/14B。
- LoCoMo（F1/B1/J，LLaMA-3.1-8B）：A-Mem 29.20/24.40/44.76；Mem0 30.41/22.22/45.68；MemoryOS 35.04/27.99/48.20；Memory-SFT 42.81/32.98/58.76；Memory-R1-PPO 41.05/32.91/57.54；Memory-R1-GRPO 45.02/37.51/62.74。Qwen-2.5-7B：Mem0 30.61/23.55/53.30；GRPO 43.14/36.44/61.51。
- 零样本迁移 LongMemEval（J）：LLaMA GRPO 55.40 vs A-Mem 54.20 vs Mem0 41.20；Qwen-7B GRPO 57.80 vs A-Mem 54.80 vs Mem0 46.80；MSC 数值仅在图中。

**MEM1** — Zhou et al., arXiv:2506.15841 — [HTML](https://arxiv.org/html/2506.15841)
- RL 训练 agent 每轮维护单一紧凑 internal state、丢弃旧上下文（近似恒定内存）。
- 16 目标多目标 QA：MEM1-7B EM 1.97 vs Qwen2.5-14B-Instruct 0.567；峰值 token 约为其 27%（10.4 vs 38.4 ×10²）；推理时间约 29%。WebShop 平均奖励 70.87 vs AgentLM-13B 70.80。单目标 Wiki QA EM 0.405 低于 Qwen-14B 0.422 和 Search-R1 0.445（与论文"最高 EM"表述不符）。局限：依赖可验证奖励。

**2026 年工作（仅搜索摘要，未读全文，数值未核实）**
- LoCoMo-Plus（arXiv:2602.10715）："cognitive memory"（latent constraints）基准，称现有系统仍难 — [abs](https://arxiv.org/abs/2602.10715)
- AMA-Bench（arXiv:2602.22769）：认为 LoCoMo/LongMemEval 偏对话，提出基于 agent–环境交互轨迹的基准 — [HTML](https://arxiv.org/html/2602.22769v2)
- Hippocampus（arXiv:2602.13594）：评测 LoCoMo 与 LongMemEval(-S/-M) — [PDF](https://arxiv.org/pdf/2602.13594)
- Eywa（arXiv:2605.30771，provenance-grounded，LoCoMo/LongMemEval-S/BEAM）— [PDF](https://arxiv.org/pdf/2605.30771)
- Memory is Reconstructed, Not Retrieved（arXiv:2606.06036，graph memory）— [PDF](https://arxiv.org/pdf/2606.06036)
- LycheeMemory V2（arXiv:2608.12990，segment 级整合；LoCoMo 评测集 1,540 QA、排除 adversarial）— [PDF](https://arxiv.org/pdf/2608.12990)
- When Does Memory Help?（arXiv:2609.05441，成本感知、MERIT 动作基准）— [PDF](https://arxiv.org/pdf/2609.05441)
- The Value of Memory in Language Agents（arXiv:2610.31303，LoCoMo/LongMemEval-S/PersonaMem，配对重采样）— [PDF](https://arxiv.org/pdf/2610.31303)
- Can LLM Agents Organize Their Own Memory?（SOMEM，arXiv:2611.11929；对比 Mem0/A-Mem/MemoryOS/Nemori/LightMem/E-mem，LoCoMo/LongMemEval-S/BEAM-100K）— [PDF](https://arxiv.org/pdf/2611.11929)

### Inferences
- 多个系统（Mem0、Memory-R1、LightMem）都以"每次写入由 LLM 决定 ADD/UPDATE/DELETE/NOOP 或 soft/offline 更新"为核心，差别在于该决策是 prompt 驱动、RL 训练还是离线批处理。
- 基线数值在不同论文中不一致（如 Mem0 在 Memory-R1 的 LoCoMo J=45.68–53.30，在 LightMem 的 LongMemEval 上 53.61/39.51），说明复现设置影响很大。

### Gaps
- 未抓到 MemGPT 之外的 Letta 官方文档/基准、MemOS 全文结果表、原版 HippoRAG (2405.14831) 与 MIRIX、Nemori 等细节。
- 2026 年论文仅有搜索摘要，无结果表。

## 2. 记忆类型分类与综述

### Takeaway
综述多采用"形式 / 功能 / 动态"三轴，而非纯 episodic/semantic/procedural；具体系统各有自己的分层命名。

### Cited Findings
- *Memory in the Age of AI Agents*（arXiv:2512.13564）：Forms = token-level（flat / planar-tree-graph / hierarchical）、parametric（内部：pre/mid/post-training；外部：adapter/辅助 LM）、latent；Functions = factual memory（用户与环境知识）、experiential memory（case / strategy / skill-based）、working memory（单轮/多轮工作区）；Dynamics = formation、evolution（consolidation、updating、forgetting）、retrieval。文中指出 declarative/episodic/semantic/parametric 等术语泛滥，且传统长/短期二分不足；所读部分未把分类映射到 episodic/semantic/procedural — [HTML](https://arxiv.org/html/2512.13564)
- 各系统自身分类：MemGPT = main context（working context + FIFO）/ recall / archival；MemoryOS = STM/MTM/LPM；MemOS = plaintext/activation/parameter；LightMem = sensory/short-term/long-term（Atkinson-Shiffrin 式）；Reflexion = 轨迹短期 + 反思长期；Zep = episode/semantic/community；Generative Agents = memory stream + reflections + plans。（见第 1 节各来源）
- 其他综述（如 A Survey on the Memory Mechanism of LLM-based Agents，arXiv:2404.13501；From Human Memory to AI Memory，arXiv:2504.15965）：我仅凭记忆知道 ID，本次未抓取核实。

### Inferences
- 综述自身指出术语不统一，故各论文的"episodic/semantic"标签含义不完全一致。

### Gaps
- 未读 2512.13564 第 6 节（benchmarks/frameworks 列表）；2404.13501、2504.15965 未核实内容。

## 3. 评测基准与对比全上下文的成本/精度

### Takeaway
LoCoMo、LongMemEval、MemoryAgentBench 是主流；系统相对全上下文常在 token 与延迟上大幅下降，但精度结论依基准而异（Mem0 论文中全上下文最高；Zep/LightMem 论文中记忆系统更高）。

### Cited Findings
- **LoCoMo**（arXiv:2402.17753）：50 段对话，平均 304.9 轮/19.3 会话/约 9.2k tokens（最长 35 会话）；QA 7,512 题（single-hop 2,705；multi-hop 1,104；temporal 1,547；open-domain 285；adversarial 1,871）；人类 F1 87.9；GPT-3.5-16K 长上下文总体 37.8（adversarial 仅 2.1，temporal 20.3）；RAG top-5 observations 41.4；GPT-4-turbo 32.1；论文称模型仍落后人类约 56%，时序推理尤甚；事件摘要上 16K 长上下文变体（39.9）低于基础模型（45.9）— [HTML](https://arxiv.org/html/2402.17753)。注：此处平均 token 数与 Mem0 论文所述（约 26k）不同，来源各自陈述。
- **LongMemEval**（arXiv:2410.10813）：500 题，五项能力（信息抽取、多会话推理、知识更新、时序推理、拒答）；S 约 115k tokens，M 约 1.5M tokens；长上下文 LLM 相比只读证据会话损失 30%–60% 准确率；ChatGPT 0.58、Coze 0.33，对比离线 GPT-4o 0.92；设计要点：按轮次存储优于整会话、加入抽取事实改善召回、时间感知 query expansion 助时序题、Chain-of-Note 提升至多约 10 点 — [HTML](https://arxiv.org/html/2410.10813)
- **MemoryAgentBench**（arXiv:2507.05257）：四能力 AR/TTL/LRU/SF；数据集含 EventQA、FactConsolidation-SH/MH（源自 MQuAKE 反事实编辑对，6K–262K 上下文）。Table 3 节选（AR / TTL / LRU / FC-SH / FC-MH）：GPT-5-mini 74.4/48.6/66.2/78.0/28.0；GPT-4o 58.1/50.0/32.2/60.0/5.0；HippoRAG-v2 65.1/35.8/36.2/54.0/5.0；BM25 60.5/44.5/35.6/48.0/3.0；MIRIX 63.0/35.7/40.5/20.0/3.0；MemGPT 34.3/40.8/22.4/28.0/3.0；Mem0 32.6/21.2/20.7/18.0/2.0。结论：RAG 在 AR 上优于 GPT-4o-mini 骨干；长上下文在 TTL/LRU 最强；selective forgetting 最难，多跳 FactConsolidation 最高仅 28% — [HTML](https://arxiv.org/html/2507.05257)
- **DMR**（MemGPT 提出）：Zep 论文认为其过易（见第 1 节）。
- **成本对比汇总（均论文自报）**：Mem0 检索 tokens 约 1.8k vs 全上下文 26k，总 p95 延迟 1.44s vs 17.1s，但 J 66.88 vs 72.90；Zep 在 LongMemEval_S 上 1.6k vs 115k tokens，延迟 3.2s vs 31.3s，准确率 63.8% vs 55.4%；A-Mem 约 1.2–2.5k vs 16.9k tokens/问；MemoryOS 约 3,874 vs MemGPT 16,977 tokens；LightMem 在线 28–35k 总 tokens vs A-MEM 约 1.6M、Mem0 约 1.15M（GPT-4o-mini，LongMemEval-S）。
- 2026 新基准：LoCoMo-Plus、AMA-Bench、MERIT、BEAM（仅摘要级，见第 1 节）。

### Inferences
- 同一系统在不同论文中的相对排名不同（Zep 在 Mem0 论文中 J=65.99 低于 Mem0，在自家论文中超过全上下文），与评测设置、题型筛选（是否排除 adversarial）有关。

### Gaps
- 未获取 LongMemEval 的完整结果表数字（页面仅读前 100k 字符摘要）；Mem0 vs Zep 的争议复现未核实；BEAM 基准细节缺失。

## 4. 冲突/过时记忆、整合与遗忘

### Takeaway
处理方式分三类：写入时 LLM 判决（Mem0、Memory-R1）、时间有效期失效（Zep、Mem0g）、基于热度/强度的衰减与淘汰（MemoryBank、MemoryOS）。基准显示冲突解决仍很弱。

### Cited Findings
- Mem0：更新阶段对每条候选事实检索 top-10 相似记忆，选择 ADD/UPDATE/DELETE/NOOP；Mem0g 将过时关系标 invalid 而不删除 — [Mem0](https://arxiv.org/html/2504.19413)
- Zep：矛盾事实通过 t_invalid 失效而非删除，新信息优先；社区图需定期全量刷新 — [Zep](https://arxiv.org/html/2501.13956)
- Memory-R1：用 RL 学习 ADD/UPDATE/DELETE/NOOP，奖励来自下游答案 EM — [Memory-R1](https://arxiv.org/html/2508.19828)
- A-MEM：新笔记触发邻居笔记的 context/keywords/tags 更新（memory evolution）；去掉后 multi-hop F1 27.02→21.35（仅去 evolution）— [A-MEM](https://arxiv.org/html/2502.12110)
- MemoryBank：R=e^(−t/S)，召回使 S+1、t 归零；作者称模型"高度简化" — [MemoryBank](https://arxiv.org/html/2305.10250)
- MemoryOS：heat 分数（检索次数、交互量、时近度）驱动 MTM→LPM 晋升与最低热度淘汰 — [MemoryOS](https://arxiv.org/html/2506.06326)
- MemGPT：70% 警告 / 100% flush（约 50% 消息变递归摘要，原文保留于 recall）— [MemGPT](https://arxiv.org/html/2310.08560)
- Generative Agents：importance 累计阈值 150 触发 reflection，生成引用证据的高层洞察；recency 指数衰减 0.995/小时 — [GA](https://arxiv.org/html/2304.03442)
- LightMem：离线 sleep-time 并行更新，仅比较时间戳更晚的相似条目 — [LightMem](https://arxiv.org/html/2510.18866)
- 综述：evolution = consolidation + updating + forgetting；遗忘分时间型、频率型、重要性型 — [Survey 2512.13564](https://arxiv.org/html/2512.13564)
- MemoryAgentBench 的 FactConsolidation：所有方法多跳均失败（最高 28%，GPT-5-mini）；单跳 GPT-5-mini 78.0，Mem0 18.0，MemGPT 28.0，MIRIX 20.0；o4-mini 6K 多跳 80.0 → 32K 14.0 — [MAB](https://arxiv.org/html/2507.05257)
- LongMemEval 含 knowledge-update 题型；Zep 在 gpt-4o-mini 下该项 76.9→74.4（低于全上下文）— [Zep](https://arxiv.org/html/2501.13956)

### Inferences
- 在 MemoryAgentBench 上，具备显式更新/覆盖机制的系统（Mem0、MemGPT、MIRIX）在冲突题上低于长上下文模型与 BM25，数据本身即如此。

### Gaps
- 未找到对"遗忘策略效果"的独立消融（如 MemoryBank 衰减曲线对准确率的影响）数据。

## 5. 检索失败与已报告的问题

### Takeaway
各论文报告的失败类型包括：检索未命中、片段不完整、编造（embellishment）、摘要幻觉、对抗/拒答题退步、索引延迟导致的即时检索失败、成本/延迟、自评依赖。

### Cited Findings
- Generative Agents：检索失败（未能回忆他人竞选）、记忆片段不完整、embellishment、世界知识泄露、虚假知晓 6/453 — [GA](https://arxiv.org/html/2304.03442)
- Mem0 论文：Zep 即时检索常失败，数小时后改善（归因异步处理）；OpenAI memory temporal 仅 21.71（部分因缺时间戳）；Mem0g 多跳无提升且延迟更高；adversarial 类被排除 — [Mem0](https://arxiv.org/html/2504.19413)
- A-MEM：adversarial F1 50.03 低于 LoCoMo 基线 69.23；质量依赖底层 LLM — [A-MEM](https://arxiv.org/html/2502.12110)
- Zep：single-session-assistant 题型下降（gpt-4o 94.6→80.4；gpt-4o-mini 81.8→75.0）；无法让 MemGPT 在 LongMemEval 上成功作答 — [Zep](https://arxiv.org/html/2501.13956)
- LongMemEval：长上下文 LLM 损失 30–60%；商用助手 ChatGPT 0.58、Coze 0.33；时间感知 query expansion 仅在强 LLM 抽取时间范围时有效 — [LME](https://arxiv.org/html/2410.10813)
- LoCoMo：长上下文模型 adversarial 仅 2.1（GPT-3.5-16K），时序推理弱；长上下文事件摘要反而低于基础模型 — [LoCoMo](https://arxiv.org/html/2402.17753)
- MemoryAgentBench：RAG 型系统只检索部分上下文，在 TTL/LRU 上不如长上下文；多跳冲突几乎全军覆没；Mem0 的 AR 平均 32.6 低于 BM25 的 60.5 — [MAB](https://arxiv.org/html/2507.05257)
- RAPTOR：约 4% 摘要含轻微无依据细节 — [RAPTOR](https://arxiv.org/html/2401.18059)
- Reflexion：依赖自评、WebShop 无显著提升、MBPP 低于 GPT-4 基线 — [Reflexion](https://arxiv.org/html/2303.11366)
- MEM1：单目标 QA EM 低于 Qwen-14B 与 Search-R1；依赖可验证奖励 — [MEM1](https://arxiv.org/html/2506.15841)
- LightMem 论文表 2/表 9 调用数前后矛盾；A-Mem 论文 token 数字前后不一 — 见上。

### Inferences
- 报告的失败多集中在：时序/多跳、拒答、冲突更新，而单跳事实检索相对较好。

### Gaps
- 未找到系统性的"stale fact 召回率"专门度量；2026 论文中的失败分析未读全文。
