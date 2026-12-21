import crypto from 'node:crypto';
import { z } from 'zod';
import {
  computeReviewVerdict,
  isBlockingSeverity,
  parseUnifiedDiff,
  type ParsedDiffFile,
} from '@dynamic/integrations';
import {
  estimateTokens,
  formatTokenCount,
  resolveProviderForModel,
  type ModelGatewayRegistry,
} from '@dynamic/model-gateway';
import {
  ReviewCommentSchema,
  ReviewItemSchema,
  ReviewSeveritySchema,
  type AppSettings,
  type ReviewComment,
  type ReviewDiffSnippetLine,
  type ReviewItem,
  type ReviewRisk,
  type ReviewSeverity,
} from '@dynamic/protocol';

export type ReviewAgentVerdict = 'approve' | 'block';
export type ReviewAgentRisk = 'low' | 'med' | 'high';

export interface DiffReviewRequest {
  pr: number;
  title: string;
  threadId: string;
  projectId: string;
  repo: string;
  branch: string;
  author?: string;
  /** Unified PR diff ONLY — never coding session transcripts! */
  diff: string;
  /** Optional changed function/symbol signatures when `settings.review.scope !== 'diff'` */
  changedSignatures?: string[];
  reviewSettings: AppSettings['review'];
  round?: number;
  cwd?: string;
  /** Optional token budget bounds (defaults to 3K–12K per docs/00 §2.4) */
  minBudgetTokens?: number;
  maxBudgetTokens?: number;
  /** Explicitly opt into calling the configured native CLI driver via ModelGatewayRegistry */
  useModelDriver?: boolean;
}

export interface DiffReviewResult {
  /** Protocol-compliant ReviewItem ready for state projection */
  reviewItem: ReviewItem;
  /** Structured P0-P3 review findings */
  findings: ReviewComment[];
  /** High-level risk assessment ('low' | 'med' | 'high') */
  risk: ReviewAgentRisk;
  /** Verdict respecting `settings.review.block` ('approve' | 'block') */
  verdict: ReviewAgentVerdict;
  /** Token budget accounting (strictly bounded within 3K–12K) */
  tokensUsed: number;
  budgetMinTokens: number;
  budgetMaxTokens: number;
  budgetTruncated: boolean;
  /** Confirms zero coding transcript context was injected */
  isolatedContext: true;
  /** Which engine produced the findings */
  source: 'cli-driver' | 'static-diff-analyzer';
}

export interface DiffReviewAgentOptions {
  gatewayRegistry?: ModelGatewayRegistry;
  defaultMinBudgetTokens?: number;
  defaultMaxBudgetTokens?: number;
}

interface StaticRule {
  id: string;
  sev: ReviewSeverity;
  pattern: RegExp;
  filePattern?: RegExp;
  title: string;
  body: string;
  fix: string;
}

const STATIC_DIFF_RULES: StaticRule[] = [
  {
    id: 'sql-injection-template',
    sev: 'P0',
    pattern:
      /(?:SELECT|INSERT|UPDATE|DELETE)\b[^`"'\n]*\$\{|(?:query|execute)\s*\(\s*`[^`]*\$\{|(?:query|execute)\s*\(\s*['"][^'"]*['"]\s*\+/i,
    title: '疑似 SQL 注入风险：查询语句中直接拼接了变量',
    body: '新增代码将未参数化的变量直接拼入 SQL 字符串，攻击者可通过构造输入篡改查询逻辑。',
    fix: '改为参数化查询 / 绑定占位符（如 `$1`、`?` 或 ORM 参数对象），并严格校验输入格式。',
  },
  {
    id: 'hardcoded-secret',
    sev: 'P0',
    pattern:
      /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16})\b|(?:api_?key|secret_?key|private_?key|password)\s*[:=]\s*['"][^'"]{8,}['"]/i,
    title: '检测到疑似硬编码密钥或凭据',
    body: '密钥或密码直接写入源码并提交到仓库会导致严重的凭据泄露风险。',
    fix: '立即移除硬编码凭据，改为通过环境变量或密钥管理服务注入，并轮换已泄露的密钥。',
  },
  {
    id: 'unsafe-eval-or-exec',
    sev: 'P0',
    pattern: /\beval\s*\(|new\s+Function\s*\(|\bexec\s*\(\s*`[^`]*\$\{/,
    title: '存在动态代码执行或命令注入风险',
    body: '使用 `eval`、`new Function` 或带模板拼接的 `exec` 可能被外部输入触发任意代码/命令执行。',
    fix: '移除动态代码执行；执行外部命令时改用 `execFile(cmd, argsArray)` 传参数组。',
  },
  {
    id: 'xss-innerhtml',
    sev: 'P0',
    pattern: /dangerouslySetInnerHTML|\.innerHTML\s*=/,
    title: '存在潜在 XSS 风险：直接写入未转义 HTML',
    body: '直接向 DOM 注入 HTML 字符串在缺少严格白名单清洗时容易引入跨站脚本攻击。',
    fix: '改为纯文本渲染（`textContent` / React 文本节点），或在写入前通过受信任的 HTML Sanitizer 清洗。',
  },
  {
    id: 'tls-disabled',
    sev: 'P1',
    pattern: /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0/,
    title: '禁用了 TLS 证书校验',
    body: '关闭证书校验会使连接暴露在中间人攻击风险下。',
    fix: '移除 `rejectUnauthorized: false`，改为配置受信任的 CA 证书。',
  },
  {
    id: 'empty-catch',
    sev: 'P1',
    pattern: /catch\s*(?:\([^)]*\))?\s*\{\s*\}/,
    title: '空的 catch 块静默吞掉了异常',
    body: '捕获异常后不做任何处理、日志记录或恢复，会掩盖线上故障并导致状态不一致。',
    fix: '记录结构化错误日志、返回明确错误态，或在确实可忽略时显式说明原因。',
  },
  {
    id: 'unbounded-query',
    sev: 'P1',
    pattern: /\bSELECT\s+\*\s+FROM\b|\.find\s*\(\s*\{\s*where\s*:[^}]*\}\s*\)(?!.*(?:take|limit))/i,
    title: '查询缺少条数上限或字段收敛',
    body: '未限制返回条数（limit/take）的查询在数据量增长时可能引起慢查询与内存飙升。',
    fix: '显式指定必要字段并加上分页上限（例如 `take: Math.min(limit ?? 20, 100)`）。',
  },
  {
    id: 'debug-statement',
    sev: 'P2',
    pattern: /\bconsole\.log\s*\(|\bdebugger\b/,
    title: '残留调试输出语句',
    body: '调试用的 `console.log` 或 `debugger` 留在变更代码中，会污染生产日志或中断调试。',
    fix: '删除临时调试语句，或替换为项目统一的结构化 logger。',
  },
  {
    id: 'typescript-any',
    sev: 'P2',
    filePattern: /\.tsx?$/i,
    pattern: /\bas\s+any\b|:\s*any\b/,
    title: '新增了显式 `any` 类型断言',
    body: '使用 `any` 会绕过 TypeScript 静态类型检查，降低契约安全性。',
    fix: '改为精确接口类型、`unknown` 配合类型守卫，或使用 Zod schema 校验。',
  },
  {
    id: 'todo-fixme',
    sev: 'P3',
    pattern: /\/\/\s*(?:TODO|FIXME|HACK)\b/i,
    title: '新增了未清理的 TODO / FIXME 注释',
    body: '变更中留有待办标记，建议确认是否需要在合入前处理或关联任务单。',
    fix: '在本次 PR 补齐实现，或在注释中关联具体任务编号（如 `DYN-xxx`）。',
  },
];

const LlmReviewOutputSchema = z.object({
  summary: z.string().optional(),
  risk: z.enum(['low', 'med', 'mid', 'high']).optional(),
  findings: z
    .array(
      z.object({
        sev: ReviewSeveritySchema,
        file: z.string().min(1),
        line: z.number().int().positive(),
        title: z.string().min(1),
        body: z.string(),
        fix: z.string(),
      }),
    )
    .default([]),
});

function buildSnippetAroundLine(
  fileDiff: ParsedDiffFile,
  lineIdx: number,
): ReviewDiffSnippetLine[] {
  const start = Math.max(0, lineIdx - 1);
  const end = Math.min(fileDiff.lines.length, lineIdx + 2);
  return fileDiff.lines.slice(start, end).map((l) => ({
    line: String(l.line),
    sign: l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' ',
    code: l.code,
  }));
}

function buildDiffBudgetPayload(
  diff: string,
  changedSignatures: string[] | undefined,
  scope: AppSettings['review']['scope'],
  maxBudgetTokens: number,
): { payload: string; tokensUsed: number; truncated: boolean } {
  const parts: string[] = [];
  if (scope !== 'diff' && changedSignatures && changedSignatures.length > 0) {
    parts.push('### Changed Function Signatures');
    for (const sig of changedSignatures) {
      parts.push(`- ${sig}`);
    }
    parts.push('');
  }
  parts.push('### PR Unified Diff');
  parts.push(diff);

  const full = parts.join('\n');
  const fullTokens = estimateTokens(full);
  if (fullTokens <= maxBudgetTokens) {
    return { payload: full, tokensUsed: fullTokens, truncated: false };
  }

  // Deterministically trim lines until strictly within maxBudgetTokens
  const lines = full.split('\n');
  const kept: string[] = [];
  let used = 0;
  const reserveForFooter = 24;
  for (const line of lines) {
    const lineTok = estimateTokens(line) + 1;
    if (used + lineTok + reserveForFooter > maxBudgetTokens) {
      break;
    }
    kept.push(line);
    used += lineTok;
  }
  kept.push('... [diff truncated to stay within 12K review token budget]');
  const trimmed = kept.join('\n');
  return {
    payload: trimmed,
    tokensUsed: estimateTokens(trimmed),
    truncated: true,
  };
}

function runStaticDiffAnalyzer(fileDiffs: ParsedDiffFile[]): ReviewComment[] {
  const findings: ReviewComment[] = [];
  let counter = 1;

  for (const fileDiff of fileDiffs) {
    for (let i = 0; i < fileDiff.lines.length; i += 1) {
      const diffLine = fileDiff.lines[i];
      if (diffLine.kind !== 'add') continue;

      for (const rule of STATIC_DIFF_RULES) {
        if (rule.filePattern && !rule.filePattern.test(fileDiff.path)) {
          continue;
        }
        if (rule.pattern.test(diffLine.code)) {
          const lineNum =
            typeof diffLine.line === 'number' && diffLine.line > 0
              ? diffLine.line
              : Math.max(1, Number.parseInt(String(diffLine.line), 10) || 1);

          findings.push(
            ReviewCommentSchema.parse({
              id: `rc-${counter++}-${crypto.randomBytes(2).toString('hex')}`,
              sev: rule.sev,
              file: fileDiff.path,
              line: lineNum,
              title: rule.title,
              body: rule.body,
              code: buildSnippetAroundLine(fileDiff, i),
              fix: rule.fix,
              state: 'open',
            }),
          );
          break; // at most one primary finding per added line
        }
      }
    }
  }

  // Sort by severity P0 -> P3
  const order: Record<ReviewSeverity, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };
  findings.sort((a, b) => order[a.sev] - order[b.sev]);
  return findings;
}

function computeRiskFromFindings(findings: ReviewComment[]): ReviewAgentRisk {
  const open = findings.filter((f) => f.state === 'open' || f.state === 'fixing');
  if (open.some((f) => f.sev === 'P0')) return 'high';
  if (open.some((f) => f.sev === 'P1')) return 'med';
  return 'low';
}

function toProtocolRisk(risk: ReviewAgentRisk): ReviewRisk {
  return risk === 'med' ? 'mid' : risk;
}

function extractJsonBlock(text: string): unknown | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const raw = fenced ? fenced[1].trim() : text.trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Independent Diff-Only Review Agent (docs/00 §2.4).
 *
 * Guarantees:
 * - Runs in an isolated clean context (NEVER receives coding session transcripts or chat history).
 * - Inspects ONLY unified PR diff (+ optional changed function signatures) within a 3K–12K token budget.
 * - Produces structured P0–P3 `ReviewComment`s with file/line, diff snippet, suggested fix,
 *   risk level (`low` | `med` | `high`), and verdict (`approve` | `block`) respecting `settings.review.block`.
 * - Supports real configured native CLI driver via `ModelGatewayRegistry` or deterministic diff-static analyzer.
 */
export class DiffReviewAgent {
  private readonly gatewayRegistry?: ModelGatewayRegistry;
  private readonly defaultMinBudgetTokens: number;
  private readonly defaultMaxBudgetTokens: number;

  constructor(options: DiffReviewAgentOptions = {}) {
    this.gatewayRegistry = options.gatewayRegistry;
    this.defaultMinBudgetTokens = options.defaultMinBudgetTokens ?? 3000;
    this.defaultMaxBudgetTokens = options.defaultMaxBudgetTokens ?? 12000;
  }

  async reviewDiff(req: DiffReviewRequest): Promise<DiffReviewResult> {
    const startMs = Date.now();
    const minBudgetTokens = Math.max(1000, req.minBudgetTokens ?? this.defaultMinBudgetTokens);
    const maxBudgetTokens = Math.max(
      minBudgetTokens,
      Math.min(12000, req.maxBudgetTokens ?? this.defaultMaxBudgetTokens),
    );

    const parsed = parseUnifiedDiff(req.diff);
    const budgeted = buildDiffBudgetPayload(
      req.diff,
      req.changedSignatures,
      req.reviewSettings.scope,
      maxBudgetTokens,
    );

    let findings: ReviewComment[] = [];
    let summary = '';
    let source: 'cli-driver' | 'static-diff-analyzer' = 'static-diff-analyzer';

    // Optional real native CLI driver path (isolated clean context, read-only sandbox)
    if (req.useModelDriver && this.gatewayRegistry) {
      const provider = resolveProviderForModel(req.reviewSettings.model);
      const driverPrompt = [
        'You are an independent diff-only code reviewer. You have ZERO access to the author session.',
        'Inspect ONLY the unified diff below. Return strict JSON: {"summary": string, "risk": "low"|"med"|"high", "findings": [{"sev":"P0"|"P1"|"P2"|"P3","file":string,"line":number,"title":string,"body":string,"fix":string}]}.',
        budgeted.payload,
      ].join('\n\n');

      const turnResult = await this.gatewayRegistry.runTurn(
        {
          sessionId: `review-pr-${req.pr}-${crypto.randomBytes(2).toString('hex')}`,
          threadId: req.threadId,
          provider,
          model: req.reviewSettings.model,
          prompt: driverPrompt,
          cwd: req.cwd ?? process.cwd(),
          sandbox: 'read-only',
        },
        () => {
          // Diff review runs silently in isolated context without leaking noise to chat
        },
      );

      if (turnResult.ok && turnResult.text) {
        const parsedJson = extractJsonBlock(turnResult.text);
        const validated = parsedJson ? LlmReviewOutputSchema.safeParse(parsedJson) : null;
        if (validated?.success) {
          source = 'cli-driver';
          summary = validated.data.summary ?? '';
          findings = validated.data.findings.map((f, idx) => {
            const fileDiff = parsed.fileDiffs.find((fd) => fd.path === f.file);
            const lineIdx = fileDiff
              ? fileDiff.lines.findIndex((l) => Number(l.line) === f.line)
              : -1;
            const snippet: ReviewDiffSnippetLine[] =
              fileDiff && lineIdx >= 0
                ? buildSnippetAroundLine(fileDiff, lineIdx)
                : [{ line: String(f.line), sign: '+', code: '' }];
            return ReviewCommentSchema.parse({
              id: `rc-cli-${idx + 1}-${crypto.randomBytes(2).toString('hex')}`,
              sev: f.sev,
              file: f.file,
              line: f.line,
              title: f.title,
              body: f.body,
              code: snippet,
              fix: f.fix,
              state: 'open',
            });
          });
        }
      }
    }

    if (source === 'static-diff-analyzer') {
      findings = runStaticDiffAnalyzer(parsed.fileDiffs);
    }

    const risk = computeRiskFromFindings(findings);
    const blockingFindings = findings.filter((f) =>
      isBlockingSeverity(f.sev, req.reviewSettings.block),
    );
    const verdict: ReviewAgentVerdict = blockingFindings.length > 0 ? 'block' : 'approve';

    const now = new Date();
    const shortTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const durSec = Math.max(1, Math.round((Date.now() - startMs) / 1000));

    if (!summary) {
      if (findings.length === 0) {
        summary = `独立 Diff 审查通过：共检查 ${parsed.files.length} 个文件（+${parsed.totalAdd} −${parsed.totalDel}），未发现风险问题。`;
      } else if (verdict === 'block') {
        summary = `不建议合并：发现 ${blockingFindings.length} 条达到阻断级别（≥${req.reviewSettings.block}）的问题，共 ${findings.length} 条意见。`;
      } else {
        summary = `可以合并（低风险）：未发现 ≥${req.reviewSettings.block} 阻断项，有 ${findings.length} 条可选优化建议。`;
      }
    }

    const provisionalItem: ReviewItem = {
      pr: req.pr,
      title: req.title,
      thread: req.threadId,
      project: req.projectId,
      repo: req.repo,
      branch: req.branch,
      author: req.author ?? 'Bot',
      model: req.reviewSettings.model,
      time: shortTime,
      dur: `${durSec}s`,
      tokens: formatTokenCount(budgeted.tokensUsed),
      files: parsed.files,
      add: parsed.totalAdd,
      del: parsed.totalDel,
      state: 'done',
      verdict: verdict === 'approve' ? 'ok' : 'block',
      risk: toProtocolRisk(risk),
      round: req.round ?? 1,
      summary,
      findings,
    };

    // Double-check protocol verdict consistency via @dynamic/integrations `computeReviewVerdict`
    const verifiedVerdict = computeReviewVerdict(provisionalItem, req.reviewSettings.block);
    provisionalItem.verdict = verifiedVerdict ?? (verdict === 'approve' ? 'ok' : 'block');

    const reviewItem = ReviewItemSchema.parse(provisionalItem);

    return {
      reviewItem,
      findings,
      risk,
      verdict: reviewItem.verdict === 'ok' ? 'approve' : 'block',
      tokensUsed: budgeted.tokensUsed,
      budgetMinTokens: minBudgetTokens,
      budgetMaxTokens: maxBudgetTokens,
      budgetTruncated: budgeted.truncated,
      isolatedContext: true,
      source,
    };
  }
}
