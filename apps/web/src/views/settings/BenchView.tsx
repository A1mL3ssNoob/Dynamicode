import React, { useMemo, useState } from 'react';
import type { ModelBenchmark, ModelDefinition, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import { MainHeader, ToggleSwitch } from '../../components/Primitives';
import { useApp } from '../../store/AppContext';
import {
  benchRankOrder,
  formatScore,
  resolveRouteModel,
} from './pareto';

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
    benchIds: ['swe', 'swe-bash', 'swe-multilingual', 'lcb', 'swe-lite', 'tb', 'mainbot-code', 'code'],
  },
  {
    id: 'reason',
    label: '推理',
    benchIds: ['livebench-reasoning', 'gpqa', 'hle', 'mainbot-reason', 'reason'],
  },
  {
    id: 'long',
    label: '长文',
    benchIds: ['livebench-language', 'mrcr', 'mainbot-long', 'mainbot-text', 'long'],
  },
  {
    id: 'vision',
    label: '视觉',
    benchIds: ['swe-multimodal', 'livebench-design', 'mmmu', 'screenspot', 'mainbot-vision', 'vision'],
  },
  {
    id: 'math',
    label: '数学',
    benchIds: ['livebench-math', 'math', 'aime', 'mainbot-math'],
  },
  {
    id: 'agent',
    label: '工具',
    benchIds: ['livebench-agent', 'tau', 'osworld', 'browse', 'mainbot-agent', 'agent'],
  },
  {
    id: 'fact',
    label: '数据',
    benchIds: ['livebench-data', 'livebench-research', 'simpleqa', 'mainbot-data', 'mainbot-fact', 'data', 'fact'],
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

function resolveModelAgent(model: ModelDefinition): string {
  if (model.vendor === 'anthropic') return 'claude';
  if (model.vendor === 'openai') return 'codex';
  if (model.vendor === 'antigravity' || model.vendor === 'google') return 'antigravity';
  return model.vendor;
}

function pickDomainScore(
  snapshot: WorkspaceSnapshot,
  col: OverviewDomainCol,
  modelId: string,
): { score: number; bench: ModelBenchmark; targetBenchId: string } | null {
  for (const bId of col.benchIds) {
    const b = snapshot.benchmarks[bId];
    if (b && typeof b.scores[modelId] === 'number' && !Number.isNaN(b.scores[modelId])) {
      return { score: b.scores[modelId], bench: b, targetBenchId: b.id };
    }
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
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);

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

  const visibleModels = useMemo(() => {
    if (showHidden) return snapshot.models;
    return snapshot.models.filter((m) => {
      const agent = resolveModelAgent(m);
      if (hiddenAgents.has(agent) || hiddenAgents.has(m.vendor)) return false;
      if (hiddenModels.has(m.id)) return false;
      return true;
    });
  }, [snapshot.models, snapshot.settings.hiddenAgents, snapshot.settings.hiddenModels, showHidden]);

  const hiddenCount = snapshot.models.length - visibleModels.length;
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
    if (refreshing) return;
    setRefreshMode(useMainBot ? 'mainbot' : 'fast');
    setRefreshError(null);
    const beforePicks = { ...currentPicks };
    const res = await dispatchAction('benchmark.refresh', {
      useMainBot,
      sources: snapshot.settings.benchmarks.sources,
    });
    setRefreshMode(null);
    if (!res.ok) {
      const errMsg = res.error || '拉取真实评测数据失败，请检查网络连接';
      setRefreshError(errMsg);
      return;
    }
    if (!res.toast) {
      const nextSnap = res.snapshot ?? snapshot;
      const changes: string[] = [];
      for (const rule of Object.values(nextSnap.routingRules)) {
        const after = resolveRouteModel(rule, nextSnap);
        const prev = beforePicks[rule.id];
        if (prev && after.modelId && prev.modelId && prev.modelId !== after.modelId) {
          changes.push(`${rule.name}: ${prev.modelName} → ${after.modelName}`);
        }
      }
      if (changes.length > 0) {
        showToast(`真实评测已更新，类别推荐已变化：${changes.join('；')}`);
      } else {
        showToast(
          useMainBot
            ? '主 Bot 已完成联网补全评测数据'
            : '已从官方源拉取最新真实评测与价格数据',
        );
      }
    }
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

  // Render 8-domain Multi-Domain Matrix (Overview)
  const renderOverviewMatrix = () => {
    if (!hasModels) return renderNoModelsCard();

    const arrow = (col: string) =>
      sortCol === col ? (sortDir === 'desc' ? ' ↓' : ' ↑') : '';

    const sortedModels = visibleModels.slice().sort((a, b) => {
      if (sortCol === 'speed') {
        const pa = snapshot.modelPrices[a.id]?.inputPerM ?? Infinity;
        const pb = snapshot.modelPrices[b.id]?.inputPerM ?? Infinity;
        return sortDir === 'asc' ? pa - pb : pb - pa;
      }
      const colObj = OVERVIEW_DOMAINS.find((c) => c.id === sortCol);
      if (colObj && !colObj.isCost) {
        const sa = pickDomainScore(snapshot, colObj, a.id)?.score;
        const sb = pickDomainScore(snapshot, colObj, b.id)?.score;
        if (sa === undefined && sb === undefined) return 0;
        if (sa === undefined) return 1;
        if (sb === undefined) return -1;
        return sortDir === 'desc' ? sb - sa : sa - sb;
      }
      // Default: models with more verified scores / higher average score first
      const scoreSummary = (mId: string) => {
        let sum = 0;
        let count = 0;
        for (const c of OVERVIEW_DOMAINS) {
          if (c.isCost) continue;
          const hit = pickDomainScore(snapshot, c, mId);
          if (hit) {
            sum += hit.score;
            count += 1;
          }
        }
        return count > 0 ? sum / count : -1;
      };
      return scoreSummary(b.id) - scoreSummary(a.id);
    });

    const allBenches = Object.values(snapshot.benchmarks);

    return (
      <>
        {!hasAnyBenchmarks && (
          <div className="card row" style={{ padding: '12px 14px', marginBottom: 12 }}>
            <Icon name="info" size="sm" />
            <span className="grow muted" style={{ fontSize: 13.5 }}>
              尚未拉取官方评测。点右上角「更新评测」从 SWE-bench / LiveBench / OpenRouter 拉取，或点「主 Bot 联网补全」，也可点击任意单元格手动录入。
            </span>
          </div>
        )}

        <div className="card table-scroll">
          <table className="bench-table">
            <thead>
              <tr>
                <th className="rk">#</th>
                <th>模型</th>
                {OVERVIEW_DOMAINS.map((col) => (
                  <th key={col.id} className="ra">
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() => toggleSort(col.id, col.isCost ? 'asc' : 'desc')}
                    >
                      {col.label}
                      {arrow(col.id)}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sortedModels.map((m, idx) => {
                const price = snapshot.modelPrices[m.id];
                return (
                  <tr key={m.id} className={idx === 0 && hasAnyBenchmarks ? 'top' : ''}>
                    <td className="rk num">{idx + 1}</td>
                    <td className="bm">{m.name}</td>
                    {OVERVIEW_DOMAINS.map((col) => {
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
                            {price ? (
                              `$${price.inputPerM}`
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                        );
                      }

                      const hit = pickDomainScore(snapshot, col, m.id);
                      const targetBenchId =
                        hit?.targetBenchId ??
                        col.benchIds.find((id) => Boolean(snapshot.benchmarks[id])) ??
                        col.id;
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
                            hit
                              ? `${hit.bench.name} · 来源：${hit.bench.src}${hit.bench.fetchedAt ? ` (${hit.bench.fetchedAt})` : ''} · 点击编辑`
                              : `点击手动录入「${col.label}」分数 (0-100)`
                          }
                          onClick={() => {
                            if (!isEditing) {
                              startEditingCell(
                                m.id,
                                targetBenchId,
                                col.id,
                                hit?.score,
                                hit?.bench.unit ?? '%',
                              );
                            }
                          }}
                        >
                          {isEditing ? (
                            renderInlineEditor()
                          ) : hit ? (
                            <span>{formatScore(hit.bench, hit.score)}</span>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="muted" style={{ marginTop: 8, fontSize: 12.5 }}>
          提示：点击表格中任意分数单元格或「—」即可行内手动录入（0–100，Enter 保存，留空清除，Esc 取消）。
        </div>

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
                        {b.src}
                      </span>
                      {b.verified && <span className="tag add">已校验</span>}
                      {b.fetchedAt && (
                        <span className="muted num" style={{ fontSize: 12 }}>
                          {b.fetchedAt}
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
      rankMaps.set(b.id, benchRankOrder(b));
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
      const rankSum = (modelId: string) =>
        benches.reduce((acc, bench) => {
          const ord = rankMaps.get(bench.id) ?? [];
          const idx = ord.indexOf(modelId);
          return acc + (idx === -1 ? visibleModels.length + 5 : idx);
        }, 0);
      return rankSum(a.id) - rankSum(b.id);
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

    return (
      <>
        {benches.length === 0 && (
          <div className="card row" style={{ padding: '12px 14px', marginBottom: 12 }}>
            <Icon name="info" size="sm" />
            <span className="grow muted" style={{ fontSize: 13.5 }}>
              「{activeDom.name}」暂未拉取到官方评测分数。可点「主 Bot 联网补全」检索官方成绩，或直接点击表格中的「—」手动录入。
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
              {modelsSorted.map((m, idx) => {
                const uses = usesForModel(m.id);
                return (
                  <tr key={m.id} className={idx === 0 && benches.length > 0 ? 'top' : ''}>
                    <td className="rk num">{idx + 1}</td>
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
                          data-tip={`来源：${b.src} · 点击编辑分数`}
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
              })}
            </tbody>
          </table>
        </div>

        <div className="muted" style={{ marginTop: 8, fontSize: 12.5 }}>
          点击任意分数或「—」可手动录入或修改（0–100，Enter 保存，留空清除，Esc 取消）。
        </div>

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
                        {b.src}
                      </span>
                      {b.verified && <span className="tag add">官方校验</span>}
                      {b.fetchedAt && (
                        <span className="muted num" style={{ fontSize: 12.5 }}>
                          拉取于 {b.fetchedAt}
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
                ? `${snapshot.settings.benchmarks.updatedAt} 更新`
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
                  正在拉取官方榜…
                </>
              ) : (
                <>
                  <Icon name="refresh" size="sm" />
                  更新评测
                </>
              )}
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={refreshing}
              onClick={() => void handleRefresh(true)}
            >
              {refreshMode === 'mainbot' ? (
                <>
                  <span className="spinner" />
                  主 Bot 正在联网补全…
                </>
              ) : (
                <>
                  <Icon name="sparkles" size="sm" />
                  主 Bot 联网补全
                </>
              )}
            </button>
          </>
        }
      />

      <div className="main-body scroll">
        <div className="page narrow" style={{ paddingTop: 0 }}>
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
                    checked={Boolean(snapshot.settings.benchmarks.sources[src.id])}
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
