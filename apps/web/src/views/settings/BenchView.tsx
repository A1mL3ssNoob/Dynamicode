import React, { useEffect, useMemo, useState } from 'react';
import type { ModelBenchmark, ModelDefinition, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import { MainHeader, ToggleSwitch } from '../../components/Primitives';
import { useApp } from '../../store/AppContext';
import {
  benchRankOrder,
  benchShortSource,
  formatScore,
  normScore,
  resolveRouteModel,
} from './pareto';
import { formatElapsed, useElapsedSeconds } from './useElapsedSeconds';

export interface BenchViewProps {
  snapshot: WorkspaceSnapshot;
  domainId?: string;
}

type SortDir = 'desc' | 'asc';

interface OverviewDomainCol {
  id: string;
  label: string;
  benchIds: string[];
  isCost?: boolean;
}

const OVERVIEW_DOMAINS: OverviewDomainCol[] = [
  {
    id: 'code',
    label: '编程',
    benchIds: ['lcb', 'swe', 'swe-bash', 'swe-multilingual', 'arena-code', 'mainbot-code', 'code'],
  },
  {
    id: 'reason',
    label: '推理',
    benchIds: ['livebench-reasoning', 'gpqa', 'hle', 'arena-expert', 'mainbot-reason', 'reason'],
  },
  {
    id: 'front',
    label: '前端',
    benchIds: ['livebench-design', 'webdev', 'mainbot-front', 'front'],
  },
  {
    id: 'agent',
    label: '工具',
    benchIds: ['livebench-agent', 'tau', 'osworld', 'browse', 'mainbot-agent', 'agent'],
  },
  {
    id: 'data',
    label: '数据',
    benchIds: ['livebench-data', 'livebench-research', 'simpleqa', 'arena-fact', 'mainbot-data', 'mainbot-fact', 'data', 'fact'],
  },
  {
    id: 'math',
    label: '数学',
    benchIds: ['livebench-math', 'arena-math', 'math', 'aime', 'mainbot-math'],
  },
  {
    id: 'long',
    label: '长文',
    benchIds: ['livebench-language', 'arena-long', 'arena-document', 'mrcr', 'mainbot-long', 'mainbot-text', 'long'],
  },
  {
    id: 'vision',
    label: '视觉',
    benchIds: ['arena-vision', 'swe-multimodal', 'mmmu', 'screenspot', 'mainbot-vision', 'vision'],
  },
  { id: 'speed', label: '成本', benchIds: [], isCost: true },
];

function normalizeExternalUrl(src: string, sourceUrl?: string): string {
  if (sourceUrl && /^https?:\/\//i.test(sourceUrl)) return sourceUrl;
  if (/^https?:\/\//i.test(src)) return src;
  return `https://${src}`;
}

function formatContextWindow(tokens?: number): string {
  if (!tokens || tokens <= 0) return '—';
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  return `${Math.round(tokens / 1000)}K`;
}

function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function resolveModelAgent(model: ModelDefinition): string {
  if (model.vendor === 'anthropic') return 'claude';
  if (model.vendor === 'openai') return 'codex';
  if (model.vendor === 'antigravity' || model.vendor === 'google') return 'antigravity';
  return model.vendor;
}

/**
 * Choose ONE single unified benchmark for an entire Overview column so every row
 * in that column is strictly evaluated under the exact same benchmark cohort
 * (never mixing e.g. SWE-bench Verified for one row and LiveBench for another).
 */
function resolveColumnBenchmark(
  snapshot: WorkspaceSnapshot,
  col: OverviewDomainCol,
  models: ModelDefinition[],
): ModelBenchmark | null {
  if (col.isCost) return null;
  for (const bId of col.benchIds) {
    const b = snapshot.benchmarks[bId];
    if (!b) continue;
    const hasAnyVisibleScore = models.some(
      (m) => typeof b.scores[m.id] === 'number' && !Number.isNaN(b.scores[m.id]),
    );
    if (hasAnyVisibleScore) return b;
  }
  return null;
}

export const BenchView: React.FC<BenchViewProps> = ({ snapshot, domainId }) => {
  const {
    canBack,
    goBack,
    navigate,
    dispatchAction,
    showToast,
    setMobileListOpen,
    mobileListOpen,
  } = useApp();

  const domains = snapshot.benchmarkDomains;
  const activeDomId =
    domainId === 'overview'
      ? 'overview'
      : domains.some((d) => d.id === domainId)
        ? (domainId as string)
        : 'overview';
  const activeDom = domains.find((d) => d.id === activeDomId);

  const [sortCol, setSortCol] = useState<string>('default');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [refreshMode, setRefreshMode] = useState<'fast' | 'mainbot' | null>(null);
  const [lastRefreshMainBot, setLastRefreshMainBot] = useState(false);
  const [refreshSummary, setRefreshSummary] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [unscoredOpen, setUnscoredOpen] = useState(false);
  const [openModelId, setOpenModelId] = useState<string | null>(null);
  const [activeResearchSessionId, setActiveResearchSessionId] = useState<string | null>(null);
  const [mainBotPending, setMainBotPending] = useState(false);

  // Detect any active or recently tracked Main Bot benchmark research session
  const runningResearchSession = useMemo(
    () =>
      snapshot.sessions.find(
        (s) =>
          s.status === 'run' &&
          (s.id === activeResearchSessionId || s.title.includes('主 Bot 联网')),
      ) ?? null,
    [snapshot.sessions, activeResearchSessionId],
  );

  const activeResearchSession = useMemo(() => {
    if (runningResearchSession) return runningResearchSession;
    if (activeResearchSessionId) {
      return snapshot.sessions.find((s) => s.id === activeResearchSessionId) ?? null;
    }
    return null;
  }, [runningResearchSession, snapshot.sessions, activeResearchSessionId]);

  useEffect(() => {
    if (runningResearchSession && runningResearchSession.id !== activeResearchSessionId) {
      setActiveResearchSessionId(runningResearchSession.id);
    }
  }, [runningResearchSession, activeResearchSessionId]);

  useEffect(() => {
    if (mainBotPending && activeResearchSession && activeResearchSession.status !== 'run') {
      setMainBotPending(false);
    }
  }, [mainBotPending, activeResearchSession]);

  const isMainBotRunning =
    refreshMode === 'mainbot' ||
    activeResearchSession?.status === 'run' ||
    (mainBotPending && !activeResearchSession);
  const isMainBotFailed = !isMainBotRunning && activeResearchSession?.status === 'fail';
  const isMainBotDone = !isMainBotRunning && activeResearchSession?.status === 'done';

  const fastRefreshElapsed = useElapsedSeconds(refreshMode === 'fast');
  const mainBotElapsed = useElapsedSeconds(isMainBotRunning);

  // Inline score editor state
  const [editingCell, setEditingCell] = useState<{
    modelId: string;
    benchmarkId: string;
    domain: string;
    unit?: '%' | 'Elo';
    draft: string;
  } | null>(null);
  const [savingCell, setSavingCell] = useState(false);

  const hiddenAgents = new Set(snapshot.settings.hiddenAgents ?? []);
  const hiddenModels = new Set(snapshot.settings.hiddenModels ?? []);

  const enabledModels = useMemo(() => {
    if (showHidden) return snapshot.models;
    return snapshot.models.filter((m) => {
      const agent = resolveModelAgent(m);
      if (hiddenAgents.has(agent) || hiddenAgents.has(m.vendor)) return false;
      if (hiddenModels.has(m.id)) return false;
      return true;
    });
  }, [snapshot.models, snapshot.settings.hiddenAgents, snapshot.settings.hiddenModels, showHidden]);

  // Two subscriptions can offer the same model; its scores are the same, so list it once
  const visibleModels = useMemo(
    () => enabledModels.filter((m, i) => enabledModels.findIndex((o) => o.name === m.name) === i),
    [enabledModels],
  );

  /** Board order among the models on this page */
  const boardOrder = (bench: ModelBenchmark) =>
    benchRankOrder(bench).filter((id) => visibleModels.some((m) => m.id === id));

  const hiddenCount = snapshot.models.length - enabledModels.length;
  const hasAnyBenchmarks = Object.keys(snapshot.benchmarks).length > 0;
  const hasModels = visibleModels.length > 0;
  const refreshing = refreshMode !== null;

  const toggleSort = (col: string, defaultDir: SortDir = 'desc') => {
    if (sortCol === col) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortCol(col);
      setSortDir(defaultDir);
    }
  };

  const currentPicks = useMemo(() => {
    const out: Record<string, { name: string; modelId: string; modelName: string }> = {};
    for (const rule of Object.values(snapshot.routingRules)) {
      const resolved = resolveRouteModel(rule, snapshot);
      out[rule.id] = {
        name: rule.name,
        modelId: resolved.modelId,
        modelName: resolved.modelName,
      };
    }
    return out;
  }, [snapshot]);

  const handleRefresh = async (useMainBot: boolean) => {
    if (refreshing || (useMainBot && isMainBotRunning)) return;
    setRefreshMode(useMainBot ? 'mainbot' : 'fast');
    setLastRefreshMainBot(useMainBot);
    setRefreshError(null);
    setRefreshSummary(null);
    const beforePicks = { ...currentPicks };
    const res = await dispatchAction<{
      sessionId?: string;
      startedMainBot?: boolean;
      sourcesSucceeded?: string[];
      matchedScores?: number;
      benchCount?: number;
    }>('benchmark.refresh', {
      useMainBot,
      sources: snapshot.settings.benchmarks.sources,
    });
    if (useMainBot) {
      const nextSnap = res.snapshot ?? snapshot;
      const resolvedSid =
        res.data?.sessionId ??
        nextSnap.sessions.find((s) => s.status === 'run' && s.title.includes('主 Bot 联网'))?.id ??
        nextSnap.sessions.find((s) => s.title.includes('主 Bot 联网'))?.id ??
        null;
      if (resolvedSid) {
        setActiveResearchSessionId(resolvedSid);
      }
      if (res.ok && res.data?.startedMainBot) {
        setMainBotPending(true);
      }
    }
    setRefreshMode(null);
    if (!res.ok) {
      setMainBotPending(false);
      const errMsg = res.error || '拉取真实评测数据失败，请检查网络连接';
      setRefreshError(errMsg);
      return;
    }
    if (useMainBot && res.data?.startedMainBot) {
      if (!res.toast) {
        showToast('已启动主 Bot 联网补全会话，可点击上方按钮实时查看');
      }
      return;
    }
    const nextSnap = res.snapshot ?? snapshot;
    const sourcesText = res.data?.sourcesSucceeded?.length
      ? `来源：${res.data.sourcesSucceeded.join(' / ')}`
      : `${Object.keys(nextSnap.benchmarks).length} 项同榜评测已同步`;
    const changes: string[] = [];
    for (const rule of Object.values(nextSnap.routingRules)) {
      const after = resolveRouteModel(rule, nextSnap);
      const prev = beforePicks[rule.id];
      if (prev && after.modelId && prev.modelId && prev.modelId !== after.modelId) {
        changes.push(`${rule.name}: ${prev.modelName} → ${after.modelName}`);
      }
    }
    // The result itself is a toast; the page only keeps what changes the user's routing
    if (changes.length > 0) setRefreshSummary(`类别推荐变化：${changes.join('；')}`);
    if (!res.toast) showToast(`评测已更新（${sourcesText}）`);
  };

  const commitInlineScore = async () => {
    if (!editingCell || savingCell) return;
    const raw = editingCell.draft.trim();
    const { modelId, benchmarkId, domain, unit } = editingCell;

    if (raw === '') {
      setSavingCell(true);
      const res = await dispatchAction('benchmark.score.set', {
        modelId,
        benchmarkId,
        domain,
        score: null,
      });
      setSavingCell(false);
      setEditingCell(null);
      if (res.ok && !res.toast) showToast('已清除该项手动分数');
      return;
    }

    const num = Number(raw);
    const maxAllowed = unit === 'Elo' ? 3000 : 100;
    if (Number.isNaN(num) || num < 0 || num > maxAllowed) {
      showToast(unit === 'Elo' ? '请输入有效 Elo 分数' : '请输入 0–100 之间的分数');
      return;
    }

    setSavingCell(true);
    const res = await dispatchAction('benchmark.score.set', {
      modelId,
      benchmarkId,
      domain,
      score: Math.round(num * 10) / 10,
    });
    setSavingCell(false);
    setEditingCell(null);
    if (res.ok && !res.toast) showToast('已保存手动录入分数');
  };

  const startEditingCell = (
    modelId: string,
    benchmarkId: string,
    domain: string,
    currentVal?: number,
    unit: '%' | 'Elo' = '%',
  ) => {
    setEditingCell({
      modelId,
      benchmarkId,
      domain,
      unit,
      draft: typeof currentVal === 'number' && !Number.isNaN(currentVal) ? String(currentVal) : '',
    });
  };

  const toggleSource = async (sourceId: string, nextVal: boolean) => {
    await dispatchAction('settings.update', {
      benchmarks: {
        sources: {
          ...snapshot.settings.benchmarks.sources,
          [sourceId]: nextVal,
        },
      },
    });
  };

  const toggleBenchFlag = async (
    key: 'newModelAlert' | 'notifyOnRankChange',
    nextVal: boolean,
  ) => {
    await dispatchAction('settings.update', {
      benchmarks: { [key]: nextVal },
    });
  };

  const renderInlineEditor = () => {
    if (!editingCell) return null;
    return (
      <input
        type="number"
        className="input num"
        autoFocus
        disabled={savingCell}
        min={0}
        max={editingCell.unit === 'Elo' ? 3000 : 100}
        step="0.1"
        value={editingCell.draft}
        placeholder="0-100"
        style={{ width: 72, height: 26, padding: '0 6px', fontSize: 13 }}
        onChange={(e) =>
          setEditingCell((prev) => (prev ? { ...prev, draft: e.target.value } : null))
        }
        onBlur={() => void commitInlineScore()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void commitInlineScore();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setEditingCell(null);
          }
        }}
      />
    );
  };

  const renderNoModelsCard = () => (
    <div className="card pad">
      <div className="empty" style={{ padding: '28px 16px' }}>
        <div className="serif">
          {snapshot.models.length === 0
            ? '尚未检测到已登录的 Coding Agent 模型'
            : '当前所有模型均已隐藏'}
        </div>
        <p>
          {snapshot.models.length === 0
            ? '先在「Coding Agent」中登录本机官方工具，即可同步真实模型并拉取官方评测。'
            : '点击上方「显示已隐藏模型」或在「Coding Agent」中恢复显示。'}
        </p>
        {snapshot.models.length === 0 ? (
          <button
            type="button"
            className="btn primary"
            onClick={() => navigate('#/settings/account')}
          >
            前往 Coding Agent
          </button>
        ) : (
          <button
            type="button"
            className="btn"
            onClick={() => setShowHidden(true)}
          >
            显示已隐藏模型 ({hiddenCount})
          </button>
        )}
      </div>
    </div>
  );

  /** Every score one model has, grouped by kind of work, with its place on that board */
  const renderModelScores = (m: ModelDefinition) => {
    const groups = domains
      .map((d) => ({
        id: d.id,
        name: d.name,
        items: [...new Set([...d.benchmarks, d.id])]
          .map((id) => snapshot.benchmarks[id])
          .filter((b): b is ModelBenchmark => typeof b?.scores[m.id] === 'number'),
      }))
      .filter((g) => g.items.length > 0);
    if (groups.length === 0) return <span className="muted">公开榜单还没有收录这个模型</span>;
    return (
      <div className="bench-all">
        {groups.map((g) => (
          <div key={g.id} className="bench-group">
            <div className="muted">{g.name}</div>
            {g.items.map((b) => {
              const order = boardOrder(b);
              return (
                <div key={b.id} className="bench-line">
                  <span className="grow ellipsis" data-tip={b.what || b.name}>
                    {b.name}
                  </span>
                  <span className="muted num">
                    {order.indexOf(m.id) + 1}/{order.length}
                  </span>
                  <span className="num sc">{formatScore(b, b.scores[m.id])}</span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    );
  };

  // Render Multi-Domain Matrix (Overview) — strictly ONE single unified benchmark per column!
  const renderOverviewMatrix = () => {
    if (!hasModels) return renderNoModelsCard();

    const arrow = (col: string) =>
      sortCol === col ? (sortDir === 'desc' ? ' ↓' : ' ↑') : '';

    // Resolve exactly ONE single benchmark per column across all visible models
    const resolvedCols = OVERVIEW_DOMAINS.map((col) => ({
      ...col,
      bench: resolveColumnBenchmark(snapshot, col, visibleModels),
    }));

    // Hide empty non-cost columns once real benchmarks have been fetched so the matrix stays crisp & dense
    const activeOverviewCols = hasAnyBenchmarks
      ? resolvedCols.filter((c) => c.isCost || c.bench !== null)
      : resolvedCols;

    const nonCostActiveCols = activeOverviewCols.filter((c) => !c.isCost);

    const getColScore = (
      col: (typeof resolvedCols)[number],
      modelId: string,
    ): number | undefined => {
      if (!col.bench) return undefined;
      const v = col.bench.scores[modelId];
      return typeof v === 'number' && !Number.isNaN(v) ? v : undefined;
    };

    const sortedModels = visibleModels.slice().sort((a, b) => {
      if (sortCol === 'speed') {
        const pa = snapshot.modelPrices[a.id]?.inputPerM ?? Infinity;
        const pb = snapshot.modelPrices[b.id]?.inputPerM ?? Infinity;
        return sortDir === 'asc' ? pa - pb : pb - pa;
      }
      const colObj = activeOverviewCols.find((c) => c.id === sortCol);
      if (colObj && !colObj.isCost) {
        const sa = getColScore(colObj, a.id);
        const sb = getColScore(colObj, b.id);
        if (sa === undefined && sb === undefined) return 0;
        if (sa === undefined) return 1;
        if (sb === undefined) return -1;
        return sortDir === 'desc' ? sb - sa : sa - sb;
      }
      const summary = (mId: string) => {
        const norms = nonCostActiveCols
          .map((c) => normScore(c.bench ?? undefined, mId))
          .filter((n): n is number => n !== null);
        return {
          covered: norms.length * 2 >= nonCostActiveCols.length,
          avg: norms.length > 0 ? norms.reduce((x, y) => x + y, 0) / norms.length : -1,
        };
      };
      const sa = summary(a.id);
      const sb = summary(b.id);
      if (sa.covered !== sb.covered) return sa.covered ? -1 : 1;
      return sb.avg - sa.avg;
    });

    const allBenches = Object.values(snapshot.benchmarks);
    const scoredModels = sortedModels.filter((m) =>
      nonCostActiveCols.some((c) => getColScore(c, m.id) !== undefined),
    );
    const unscoredModels = sortedModels.filter(
      (m) => !nonCostActiveCols.some((c) => getColScore(c, m.id) !== undefined),
    );
    const renderOverviewRow = (m: ModelDefinition, rankIdx: number | null) => {
      const price = snapshot.modelPrices[m.id];
      const isOpen = openModelId === m.id;
      const columnCount = activeOverviewCols.length + (rankIdx !== null ? 2 : 1);
      return (
        <React.Fragment key={m.id}>
        <tr className={rankIdx === 0 ? 'top' : ''}>
          {rankIdx !== null && <td className="rk num">{rankIdx + 1}</td>}
          <td className="bm">
            <button
              type="button"
              className="bench-model"
              aria-expanded={isOpen}
              data-tip={m.name}
              onClick={() => setOpenModelId(isOpen ? null : m.id)}
            >
              <Icon name={isOpen ? 'down' : 'right'} size="xs" />
              <span className="ellipsis">{m.name}</span>
            </button>
          </td>
          {activeOverviewCols.map((col) => {
            if (col.isCost) {
              return (
                <td
                  key={col.id}
                  className="num ra"
                  data-tip={
                    price
                      ? `输入 $${price.inputPerM}/M · 输出 $${price.outputPerM}/M`
                      : '暂无价格数据'
                  }
                >
                  {price ? `$${price.inputPerM}` : <span className="muted">—</span>}
                </td>
              );
            }

            const score = getColScore(col, m.id);
            const targetBenchId = col.bench?.id ?? col.benchIds[0] ?? col.id;
            const isEditing =
              editingCell?.modelId === m.id &&
              editingCell?.benchmarkId === targetBenchId &&
              editingCell?.domain === col.id;

            return (
              <td
                key={col.id}
                className="num ra"
                style={{ cursor: 'pointer' }}
                data-tip={
                  col.bench && score !== undefined
                    ? `${col.bench.name} · 同榜口径：${col.bench.cohort || col.bench.src}${col.bench.fetchedAt ? ` (${formatWhen(col.bench.fetchedAt)})` : ''} · 点击编辑`
                    : `点击手动录入「${col.label}」分数 (0-100)`
                }
                onClick={() => {
                  if (!isEditing) {
                    startEditingCell(
                      m.id,
                      targetBenchId,
                      col.id,
                      score,
                      col.bench?.unit ?? '%',
                    );
                  }
                }}
              >
                {isEditing ? (
                  renderInlineEditor()
                ) : col.bench && score !== undefined ? (
                  <span>{formatScore(col.bench, score)}</span>
                ) : (
                  <span className="muted">—</span>
                )}
              </td>
            );
          })}
        </tr>
        {isOpen && (
          <tr className="bench-detail">
            <td colSpan={columnCount}>{renderModelScores(m)}</td>
          </tr>
        )}
        </React.Fragment>
      );
    };

    return (
      <>
        {!hasAnyBenchmarks && (
          <div className="card row" style={{ padding: '12px 14px', marginBottom: 12 }}>
            <Icon name="info" size="sm" />
            <span className="grow muted" style={{ fontSize: 13.5 }}>
              还没有评测分数，点右上角「更新评测」获取。
            </span>
          </div>
        )}

        <div className="card table-scroll">
          <table className="bench-table rank-table bench-fit">
            <thead>
              <tr>
                <th className="rk">#</th>
                <th>模型</th>
                {activeOverviewCols.map((col) => (
                  <th key={col.id} className="ra">
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() => toggleSort(col.id, col.isCost ? 'asc' : 'desc')}
                    >
                      {col.label}
                      {arrow(col.id)}
                    </button>
                    {col.bench && (
                      <div className="wt" style={{ fontSize: 11, marginTop: 2 }}>
                        {benchShortSource(col.bench)}
                      </div>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {scoredModels.length === 0 ? (
                <tr>
                  <td colSpan={activeOverviewCols.length + 2}>
                    <div className="empty" style={{ padding: '24px 12px' }}>
                      暂无同榜实测成绩 · 仅对有真实评测分数的模型进行排名
                    </div>
                  </td>
                </tr>
              ) : (
                scoredModels.map((m, idx) => renderOverviewRow(m, idx))
              )}
            </tbody>
          </table>
        </div>

        {unscoredModels.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <button
              type="button"
              className="text-btn"
              style={{ fontSize: 13 }}
              onClick={() => setUnscoredOpen((v) => !v)}
            >
              <Icon name={unscoredOpen ? 'down' : 'right'} size="xs" />
              另有 {unscoredModels.length} 个模型暂无同榜实测成绩 · {unscoredOpen ? '收起' : '展开查看或手动录入'}
            </button>

            {unscoredOpen && (
              <div className="card table-scroll" style={{ marginTop: 8 }}>
                <table className="bench-table">
                  <thead>
                    <tr>
                      <th>模型（未参与排名）</th>
                      {activeOverviewCols.map((col) => (
                        <th key={col.id} className="ra">
                          {col.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {unscoredModels.map((m) => renderOverviewRow(m, null))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {allBenches.length > 0 && (
          <div className="rows" style={{ marginTop: 12 }}>
            {allBenches.map((b) => {
              const href = b.sourceUrl || (b.src.includes('.') ? normalizeExternalUrl(b.src) : '');
              return (
                <div key={b.id} className="r" style={{ paddingTop: 10, paddingBottom: 10 }}>
                  <div className="col grow" style={{ gap: 2 }}>
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 600 }}>{b.name}</span>
                      <span className="tag" style={{ fontSize: 12 }}>
                        同榜口径：{b.cohort || b.src}
                      </span>
                      {b.verified && <span className="tag add">已校验</span>}
                      {b.fetchedAt && (
                        <span className="muted num" style={{ fontSize: 12 }}>
                          {formatWhen(b.fetchedAt)}
                        </span>
                      )}
                    </div>
                    {b.what && (
                      <span className="muted" style={{ fontSize: 13 }}>
                        {b.what}
                      </span>
                    )}
                  </div>
                  {href && (
                    <a
                      className="text-btn mono"
                      style={{ fontSize: 12.5 }}
                      href={href}
                      target="_blank"
                      rel="noreferrer"
                    >
                      查看来源
                      <Icon name="external" size="xs" />
                    </a>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </>
    );
  };

  // Render Speed & Price domain table
  const renderSpeedTable = () => {
    if (!hasModels) return renderNoModelsCard();

    const rows = visibleModels.map((m) => {
      const p = snapshot.modelPerf[m.id];
      const pr = snapshot.modelPrices[m.id];
      return {
        model: m,
        ctx: m.contextWindow ?? null,
        tps: p ? p.tpsBase + p.tpsRange / 2 : null,
        ttft: p ? p.ttftBaseSec + p.ttftRangeSec / 2 : null,
        pin: pr ? pr.inputPerM : null,
        pout: pr ? pr.outputPerM : null,
      };
    });

    const sorted = rows.slice().sort((a, b) => {
      const col = sortCol === 'default' ? 'pin' : sortCol;
      const dir = sortDir === 'asc' ? 1 : -1;
      const getVal = (r: (typeof rows)[number]): number => {
        if (col === 'tps') return r.tps ?? -Infinity;
        if (col === 'ttft') return r.ttft ?? Infinity;
        if (col === 'pin') return r.pin ?? Infinity;
        if (col === 'pout') return r.pout ?? Infinity;
        if (col === 'ctx') return r.ctx ?? -Infinity;
        return r.pin ?? Infinity;
      };
      return (getVal(a) - getVal(b)) * dir;
    });

    const maxTps = Math.max(1, ...rows.map((r) => r.tps ?? 0));
    const arrow = (col: string) =>
      sortCol === col ? (sortDir === 'desc' ? ' ↓' : ' ↑') : '';

    return (
      <>
        <div className="card table-scroll">
          <table className="bench-table">
            <thead>
              <tr>
                <th>模型</th>
                <th className="ra">
                  <button type="button" className="text-btn" onClick={() => toggleSort('ctx', 'desc')}>
                    上下文{arrow('ctx')}
                  </button>
                </th>
                <th>
                  <button type="button" className="text-btn" onClick={() => toggleSort('tps', 'desc')}>
                    输出速度{arrow('tps')}
                  </button>
                </th>
                <th>
                  <button type="button" className="text-btn" onClick={() => toggleSort('ttft', 'asc')}>
                    首字延迟{arrow('ttft')}
                  </button>
                </th>
                <th className="ra">
                  <button type="button" className="text-btn" onClick={() => toggleSort('pin', 'asc')}>
                    输入 $/M{arrow('pin')}
                  </button>
                </th>
                <th className="ra">
                  <button type="button" className="text-btn" onClick={() => toggleSort('pout', 'asc')}>
                    输出 $/M{arrow('pout')}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.model.id}>
                  <td className="bm">{r.model.name}</td>
                  <td className="num ra muted">{formatContextWindow(r.ctx ?? undefined)}</td>
                  <td>
                    {r.tps !== null && r.tps > 0 ? (
                      <div className="mcell">
                        <span className="num">{Math.round(r.tps)} tok/s</span>
                        <span className="mbar">
                          <i style={{ width: `${Math.round((r.tps / maxTps) * 100)}%` }} />
                        </span>
                      </div>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="num">
                    {r.ttft !== null && r.ttft > 0 ? `${r.ttft.toFixed(2)}s` : <span className="muted">—</span>}
                  </td>
                  <td className="num ra">
                    {r.pin !== null ? `$${r.pin}` : <span className="muted">—</span>}
                  </td>
                  <td className="num ra">
                    {r.pout !== null ? `$${r.pout}` : <span className="muted">—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="rows" style={{ marginTop: 12 }}>
          <div className="r">
            <span className="lbl">实时目录与价格来源</span>
            <span className="grow" />
            <a
              className="text-btn"
              href="https://openrouter.ai/api/v1/models"
              target="_blank"
              rel="noreferrer"
            >
              openrouter.ai/api/v1/models
              <Icon name="external" size="xs" />
            </a>
          </div>
        </div>
      </>
    );
  };

  // Render individual domain benchmark table (with inline editing!)
  const renderDomainTable = () => {
    if (!hasModels) return renderNoModelsCard();
    if (!activeDom) return <div className="empty">暂无评测数据</div>;

    const benchIds = Array.from(
      new Set([...(activeDom.benchmarks ?? []), activeDom.id]),
    );
    const benches = benchIds
      .map((id) => snapshot.benchmarks[id])
      .filter((b): b is NonNullable<typeof b> => Boolean(b));

    const displayBenches: Array<{ id: string; name: string; unit: '%' | 'Elo'; bench?: ModelBenchmark }> =
      benches.length > 0
        ? benches.map((b) => ({ id: b.id, name: b.name, unit: b.unit, bench: b }))
        : [{ id: activeDom.id, name: activeDom.name, unit: '%' }];

    const rankMaps = new Map<string, string[]>();
    for (const b of benches) {
      rankMaps.set(b.id, boardOrder(b));
    }

    const modelsSorted = visibleModels.slice().sort((a, b) => {
      if (sortCol !== 'default' && snapshot.benchmarks[sortCol]) {
        const sc = snapshot.benchmarks[sortCol].scores;
        const va = sc[a.id];
        const vb = sc[b.id];
        const aMissing = typeof va !== 'number';
        const bMissing = typeof vb !== 'number';
        if (aMissing && bMissing) return 0;
        if (aMissing) return 1;
        if (bMissing) return -1;
        return sortDir === 'desc' ? vb - va : va - vb;
      }
      if (benches.length === 0) return 0;
      // Average place on the boards that list the model; a board without it neither helps nor hurts
      const standing = (modelId: string) => {
        const places = benches.flatMap((bench) => {
          const order = rankMaps.get(bench.id) ?? [];
          const idx = order.indexOf(modelId);
          return idx === -1 ? [] : [idx / Math.max(1, order.length - 1)];
        });
        return places.length > 0 ? places.reduce((x, y) => x + y, 0) / places.length : 2;
      };
      return standing(a.id) - standing(b.id);
    });

    const usesForModel = (modelId: string): string[] => {
      const list: string[] = [];
      for (const rule of Object.values(snapshot.routingRules)) {
        const touchesDomain = Object.keys(rule.weights).some((b) => benchIds.includes(b));
        if (!touchesDomain) continue;
        if (currentPicks[rule.id]?.modelId === modelId) {
          list.push(rule.name);
        }
      }
      return list;
    };

    const arrow = (col: string) =>
      sortCol === col ? (sortDir === 'desc' ? ' ↓' : ' ↑') : '';

    const hasDomainScore = (modelId: string) =>
      benches.some(
        (b) => typeof b.scores[modelId] === 'number' && !Number.isNaN(b.scores[modelId]),
      );
    const scoredDomainModels = modelsSorted.filter((m) => hasDomainScore(m.id));
    const unscoredDomainModels = modelsSorted.filter((m) => !hasDomainScore(m.id));
    const renderDomainRow = (m: ModelDefinition, rankIdx: number | null) => {
      const uses = usesForModel(m.id);
      return (
        <tr key={m.id} className={rankIdx === 0 ? 'top' : ''}>
          {rankIdx !== null && <td className="rk num">{rankIdx + 1}</td>}
          <td className="bm">{m.name}</td>
          {displayBenches.map((col) => {
            const b = col.bench;
            const val = b?.scores[m.id];
            const isEditing =
              editingCell?.modelId === m.id &&
              editingCell?.benchmarkId === col.id &&
              editingCell?.domain === activeDom.id;

            if (isEditing) {
              return <td key={col.id}>{renderInlineEditor()}</td>;
            }

            if (typeof val !== 'number' || Number.isNaN(val) || !b) {
              return (
                <td
                  key={col.id}
                  style={{ cursor: 'pointer' }}
                  data-tip={`点击手动录入 ${col.name} 分数`}
                  onClick={() =>
                    startEditingCell(m.id, col.id, activeDom.id, undefined, col.unit)
                  }
                >
                  <span className="muted">—</span>
                </td>
              );
            }

            const vals = Object.values(b.scores).filter(
              (x) => typeof x === 'number' && !Number.isNaN(x),
            );
            const minVal = Math.min(...vals);
            const maxVal = Math.max(...vals);
            const lo = minVal * (b.unit === 'Elo' ? 0.97 : 0.8);
            const span = Math.max(0.001, maxVal - lo);
            const pct = Math.max(4, Math.min(100, ((val - lo) / span) * 100));
            const isFirst = rankMaps.get(b.id)?.[0] === m.id;
            return (
              <td
                key={col.id}
                style={{ cursor: 'pointer' }}
                data-tip={`同榜口径：${b.cohort || b.src} · 点击编辑分数`}
                onClick={() =>
                  startEditingCell(m.id, b.id, activeDom.id, val, b.unit)
                }
              >
                <div className="mcell">
                  <span className={`num ${isFirst ? 'b1' : ''}`}>
                    {formatScore(b, val)}
                  </span>
                  <span className="mbar">
                    <i style={{ width: `${pct}%` }} />
                  </span>
                </div>
              </td>
            );
          })}
          <td>
            {uses.length > 0 ? (
              uses.map((u) => (
                <span key={u} className="tag">
                  {u}
                </span>
              ))
            ) : (
              <span className="muted">—</span>
            )}
          </td>
        </tr>
      );
    };

    return (
      <>
        {benches.length === 0 && (
          <div className="card row" style={{ padding: '12px 14px', marginBottom: 12 }}>
            <Icon name="info" size="sm" />
            <span className="grow muted" style={{ fontSize: 13.5 }}>
              {hasAnyBenchmarks
                ? `你在用的模型还没有「${activeDom.name}」的公开成绩`
                : '还没有评测分数，点右上角「更新评测」获取。'}
            </span>
          </div>
        )}

        <div className="card table-scroll">
          <table className="bench-table">
            <thead>
              <tr>
                <th className="rk">
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => {
                      setSortCol('default');
                      setSortDir('desc');
                    }}
                  >
                    #
                  </button>
                </th>
                <th>模型</th>
                {displayBenches.map((col) => (
                  <th key={col.id}>
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() => toggleSort(col.id, 'desc')}
                    >
                      {col.name}
                      {arrow(col.id)}
                    </button>
                  </th>
                ))}
                <th>主 Bot 用它做</th>
              </tr>
            </thead>
            <tbody>
              {scoredDomainModels.length === 0 ? (
                <tr>
                  <td colSpan={displayBenches.length + 3}>
                    <div className="empty" style={{ padding: '24px 12px' }}>
                      暂无「{activeDom.name}」同榜实测成绩 · 仅对有真实分数的模型进行排名
                    </div>
                  </td>
                </tr>
              ) : (
                scoredDomainModels.map((m, idx) => renderDomainRow(m, idx))
              )}
            </tbody>
          </table>
        </div>

        {unscoredDomainModels.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <button
              type="button"
              className="text-btn"
              style={{ fontSize: 13 }}
              onClick={() => setUnscoredOpen((v) => !v)}
            >
              <Icon name={unscoredOpen ? 'down' : 'right'} size="xs" />
              另有 {unscoredDomainModels.length} 个模型暂无同榜实测成绩 · {unscoredOpen ? '收起' : '展开查看或手动录入'}
            </button>

            {unscoredOpen && (
              <div className="card table-scroll" style={{ marginTop: 8 }}>
                <table className="bench-table">
                  <thead>
                    <tr>
                      <th>模型（未参与排名）</th>
                      {displayBenches.map((col) => (
                        <th key={col.id}>{col.name}</th>
                      ))}
                      <th>主 Bot 用它做</th>
                    </tr>
                  </thead>
                  <tbody>
                    {unscoredDomainModels.map((m) => renderDomainRow(m, null))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {benches.length > 0 && (
          <div className="rows" style={{ marginTop: 12 }}>
            {benches.map((b) => {
              const href = b.sourceUrl || (b.src.includes('.') ? normalizeExternalUrl(b.src) : '');
              return (
                <div key={b.id} className="r" style={{ paddingTop: 10, paddingBottom: 10 }}>
                  <div className="col grow" style={{ gap: 2 }}>
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 600 }}>{b.name}</span>
                      <span className="tag" style={{ fontSize: 12 }}>
                        同榜口径：{b.cohort || b.src}
                      </span>
                      {b.verified && <span className="tag add">官方校验</span>}
                      {b.fetchedAt && (
                        <span className="muted num" style={{ fontSize: 12.5 }}>
                          拉取于 {formatWhen(b.fetchedAt)}
                        </span>
                      )}
                    </div>
                    {b.what && (
                      <span className="muted" style={{ fontSize: 13 }}>
                        {b.what}
                      </span>
                    )}
                  </div>
                  {href && (
                    <a
                      className="text-btn mono"
                      style={{ fontSize: 12.5 }}
                      href={href}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {b.sourceUrl || b.src}
                      <Icon name="external" size="xs" />
                    </a>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </>
    );
  };

  return (
    <>
      <MainHeader
        showBack={canBack}
        onBack={() => goBack()}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={<span className="head-title">模型评测</span>}
        right={
          <>
            <span className="muted" style={{ fontSize: 13 }}>
              {snapshot.settings.benchmarks.updatedAt
                ? `${formatWhen(snapshot.settings.benchmarks.updatedAt)} 更新`
                : '尚未拉取'}
            </span>
            <button
              type="button"
              className="btn"
              disabled={refreshing}
              onClick={() => void handleRefresh(false)}
            >
              {refreshMode === 'fast' ? (
                <>
                  <span className="spinner" />
                  正在拉取官方榜单… {formatElapsed(fastRefreshElapsed)}
                </>
              ) : (
                <>
                  <Icon name="refresh" size="sm" />
                  更新评测
                </>
              )}
            </button>
            {snapshot.settings.benchmarks.sources.mainbot !== false && <button
              type="button"
              className="btn primary"
              disabled={refreshing || isMainBotRunning}
              onClick={() => void handleRefresh(true)}
            >
              {isMainBotRunning ? (
                <>
                  <span className="spinner" />
                  主 Bot 联网查证中… {formatElapsed(mainBotElapsed)}
                </>
              ) : (
                <>
                  <Icon name="sparkles" size="sm" />
                  主 Bot 联网补全
                </>
              )}
            </button>}
          </>
        }
      />

      <div className="main-body scroll">
        <div className="page" style={{ paddingTop: 0 }}>
          {(isMainBotRunning || activeResearchSession) && (
            <div
              className="card row"
              style={{
                padding: '10px 14px',
                marginBottom: 12,
                boxShadow: `0 0 0 1px color-mix(in srgb, ${
                  isMainBotFailed ? 'var(--danger)' : isMainBotDone ? 'var(--ok)' : 'var(--accent)'
                } 35%, transparent)`,
              }}
            >
              {isMainBotRunning ? (
                <span className="spinner" />
              ) : isMainBotFailed ? (
                <span style={{ color: 'var(--danger)', display: 'grid' }}>
                  <Icon name="alert" size="sm" />
                </span>
              ) : (
                <span style={{ color: 'var(--ok)', display: 'grid' }}>
                  <Icon name="okCircle" size="sm" />
                </span>
              )}
              <div className="col grow" style={{ gap: 2 }}>
                <span
                  style={{
                    fontWeight: 600,
                    fontSize: 13.5,
                    color: isMainBotFailed ? 'var(--danger)' : undefined,
                  }}
                >
                  {isMainBotRunning
                    ? `主 Bot 正在会话中联网查证… ${formatElapsed(mainBotElapsed)}`
                    : isMainBotFailed
                      ? '主 Bot 联网补全失败'
                      : '主 Bot 联网补全已完成'}
                </span>
                <span className="muted" style={{ fontSize: 12.5 }}>
                  {isMainBotRunning
                    ? activeResearchSession?.state
                      ? `${activeResearchSession.title} · ${activeResearchSession.state}`
                      : '已启动后台查证会话，点击右侧按钮可实时查看检索过程与原始输出'
                    : isMainBotFailed
                      ? activeResearchSession?.state || '查证过程中出现错误，请查看会话详情或重试'
                      : activeResearchSession?.state
                        ? `${activeResearchSession.title} · ${activeResearchSession.state}`
                        : '查证完成'}
                </span>
              </div>
              {isMainBotRunning ? (
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => {
                    const sid = activeResearchSession?.id || activeResearchSessionId;
                    navigate(sid ? `#/sessions/${encodeURIComponent(sid)}` : '#/sessions');
                  }}
                >
                  查看主 Bot 实时会话 →
                </button>
              ) : (
                <div className="row" style={{ gap: 8 }}>
                  {isMainBotFailed && (
                    <button
                      type="button"
                      className="btn primary"
                      disabled={refreshing || isMainBotRunning}
                      onClick={() => void handleRefresh(true)}
                    >
                      重试
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      const sid = activeResearchSession?.id || activeResearchSessionId;
                      navigate(sid ? `#/sessions/${encodeURIComponent(sid)}` : '#/sessions');
                    }}
                  >
                    查看会话详情 →
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="关闭查证状态提示"
                    onClick={() => {
                      setActiveResearchSessionId(null);
                      setMainBotPending(false);
                    }}
                  >
                    <Icon name="x" size="xs" />
                  </button>
                </div>
              )}
            </div>
          )}

          {refreshSummary && !refreshError && (
            <div
              className="card row"
              style={{
                padding: '10px 14px',
                marginBottom: 12,
                boxShadow: '0 0 0 1px color-mix(in srgb, var(--ok) 35%, transparent)',
              }}
            >
              <span style={{ color: 'var(--ok)', display: 'grid' }}>
                <Icon name="okCircle" size="sm" />
              </span>
              <span className="grow" style={{ fontSize: 13.5 }}>
                {refreshSummary}
              </span>
              <button
                type="button"
                className="icon-btn"
                aria-label="关闭提示"
                onClick={() => setRefreshSummary(null)}
              >
                <Icon name="x" size="xs" />
              </button>
            </div>
          )}

          {refreshError && (
            <div
              className="card row"
              style={{
                padding: '10px 14px',
                marginBottom: 12,
                color: 'var(--danger)',
                boxShadow: '0 0 0 1px color-mix(in srgb, var(--danger) 35%, transparent)',
              }}
            >
              <Icon name="alert" size="sm" />
              <span className="grow">{refreshError}</span>
              <button
                type="button"
                className="btn"
                disabled={refreshing}
                onClick={() => void handleRefresh(lastRefreshMainBot)}
              >
                重试
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="关闭错误提示"
                onClick={() => setRefreshError(null)}
              >
                <Icon name="x" size="xs" />
              </button>
            </div>
          )}

          <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <div className="bench-tabs grow">
              <div className="seg head-seg">
                <button
                  type="button"
                  className={activeDomId === 'overview' ? 'on' : ''}
                  onClick={() => {
                    setSortCol('default');
                    setSortDir('desc');
                    navigate('#/settings/bench/overview');
                  }}
                >
                  8 领域总览
                </button>
                {domains.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    className={d.id === activeDomId ? 'on' : ''}
                    onClick={() => {
                      setSortCol('default');
                      setSortDir('desc');
                      navigate(`#/settings/bench/${d.id}`);
                    }}
                  >
                    {d.name}
                  </button>
                ))}
              </div>
            </div>

            {hiddenCount > 0 && (
              <button
                type="button"
                className="btn ghost"
                style={{ fontSize: 13 }}
                onClick={() => setShowHidden((v) => !v)}
              >
                {showHidden ? '仅看已启用模型' : `显示已隐藏模型 (${hiddenCount})`}
              </button>
            )}
          </div>

          <div className="section" style={{ marginTop: 16 }}>
            {activeDomId === 'overview'
              ? renderOverviewMatrix()
              : activeDomId === 'speed'
                ? renderSpeedTable()
                : renderDomainTable()}
          </div>

          <div className="section">
            <div className="section-head">
              <span className="section-title">真实数据来源与提醒</span>
            </div>
            <div className="rows">
              {snapshot.benchmarkSources.map((src) => (
                <div key={src.id} className="r">
                  <span className="lbl" style={{ flex: 'none', width: 170 }}>
                    {src.name}
                  </span>
                  <span className="grow muted ellipsis">{src.description}</span>
                  <ToggleSwitch
                    checked={snapshot.settings.benchmarks.sources[src.id] !== false}
                    ariaLabel={src.name}
                    onChange={(next) => void toggleSource(src.id, next)}
                  />
                </div>
              ))}
              <div className="r">
                <span className="lbl">有新模型发布时提醒我更新</span>
                <ToggleSwitch
                  checked={snapshot.settings.benchmarks.newModelAlert}
                  ariaLabel="有新模型发布时提醒我更新"
                  onChange={(next) => void toggleBenchFlag('newModelAlert', next)}
                />
              </div>
              <div className="r">
                <span className="lbl">排名变化影响到选模型时告诉我</span>
                <ToggleSwitch
                  checked={snapshot.settings.benchmarks.notifyOnRankChange}
                  ariaLabel="排名变化影响到选模型时告诉我"
                  onChange={(next) => void toggleBenchFlag('notifyOnRankChange', next)}
                />
              </div>
            </div>
          </div>

          <div className="section">
            <div className="rows">
              <div
                className="r click"
                onClick={() => navigate('#/settings/route')}
              >
                <span className="lbl grow">主 Bot 怎么按这些分数选模型</span>
                <span className="muted">模型与路由</span>
                <Icon name="right" size="xs" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};
