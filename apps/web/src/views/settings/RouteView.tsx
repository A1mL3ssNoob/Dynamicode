import React, { useMemo, useState } from 'react';
import {
  DEFAULT_ORCHESTRATION_GUIDE,
  type RoutingRule,
  type WorkspaceSnapshot,
} from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import {
  EffortPicker,
  MainHeader,
  PopoverMenuItem,
  RankModelPicker,
  SegmentedControl,
  SelectButton,
  VendorModelPicker,
} from '../../components/Primitives';
import { useApp } from '../../store/AppContext';
import {
  BENCH_SHORT,
  computeRouteRank,
  formatCost,
  formatScore,
  formatTokensK,
  normScore,
  rebalanceWeights,
  resolveRouteModel,
  routeWhy,
  type ExtendedRankData,
} from './pareto';

/* ----------------------------------------------------- SVG Pareto Chart */
interface ParetoChartProps {
  rule: RoutingRule;
  rank: ExtendedRankData;
}

const ParetoChart: React.FC<ParetoChartProps> = ({ rule, rank }) => {
  // Without a score or a price a model has no place on this chart
  const rows = rank.rows.filter((r) => r.hasScore && r.hasPrice);
  if (rows.length === 0) return null;
  const W = 660;
  const H = 270;
  const L = 40;
  const Rt = 20;
  const T = 16;
  const B = 30;

  const positiveCosts = rows.map((r) => Math.max(0.001, r.cost));
  const xs = positiveCosts.map((c) => Math.log10(c));
  const x0 = Math.floor(Math.min(...xs));
  const x1 = Math.max(x0 + 1, Math.ceil(Math.max(...xs)));

  const ys = rows.map((r) => r.score);
  const y0 = Math.max(0, Math.floor((Math.min(...ys) - 5) / 10) * 10);
  const y1 = 100;

  const X = (c: number) =>
    L + ((Math.log10(Math.max(0.001, c)) - x0) / (x1 - x0)) * (W - L - Rt);
  const Y = (v: number) =>
    T + (1 - (v - y0) / Math.max(1, y1 - y0)) * (H - T - B);

  const frontier = rows
    .filter((r) => r.layer === 1)
    .sort((a, b) => a.cost - b.cost);

  const ticksX: number[] = [];
  for (let e = x0; e <= x1; e += 1) {
    ticksX.push(Math.pow(10, e));
  }
  const ticksY: number[] = [];
  for (let v = y0; v <= y1; v += 10) {
    ticksY.push(v);
  }

  // Non-overlapping label placement (matches Prototype/app/views/bench.js)
  const boxes: Array<[number, number, number, number, string]> = rows.map((p) => [
    X(p.cost) - 6,
    Y(p.score) - 6,
    12,
    12,
    p.modelId,
  ]);
  const labelTargets = [
    ...rows.filter((r) => r.modelId === rank.pick.modelId),
    ...frontier.filter((r) => r.modelId !== rank.pick.modelId),
  ];
  const placedLabels: Array<{
    id: string;
    x: number;
    y: number;
    anchor: 'start' | 'end';
    text: string;
  }> = [];

  for (const r of labelTargets) {
    const x = X(r.cost);
    const y = Y(r.score);
    const t = r.modelName;
    const w = t.length * 6.6 + 4;
    const h = 14;
    const candidates: Array<[number, number, 'start' | 'end']> = [
      [8, -8, 'start'],
      [8, 16, 'start'],
      [-8, -8, 'end'],
      [-8, 16, 'end'],
    ];
    for (const [dx, dy, anc] of candidates) {
      const bx = anc === 'start' ? x + dx : x + dx - w;
      const by = y + dy - 11;
      if (bx < L || bx + w > W - 2 || by < 0 || by + h > H - B) continue;
      const overlaps = boxes.some(
        (q) =>
          q[4] !== r.modelId &&
          bx < q[0] + q[2] &&
          bx + w > q[0] &&
          by < q[1] + q[3] &&
          by + h > q[1],
      );
      if (overlaps) continue;
      boxes.push([bx, by, w, h, r.modelId]);
      placedLabels.push({ id: r.modelId, x: x + dx, y: y + dy, anchor: anc, text: t });
      break;
    }
  }

  const floor =
    rule.strategy === 'balanced'
      ? rank.best.score * (1 - rule.tolerancePct / 100)
      : null;

  return (
    <svg className="pareto" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="能力与每次成本">
      {ticksY.map((v) => (
        <g key={v}>
          <line className="grid" x1={L} x2={W - Rt} y1={Y(v)} y2={Y(v)} />
          <text className="ax" x={L - 8} y={Y(v) + 4} textAnchor="end">
            {v}
          </text>
        </g>
      ))}
      {ticksX.map((c) => (
        <text key={c} className="ax" x={X(c)} y={H - 10} textAnchor="middle">
          {formatCost(c).replace('.00', '')}
        </text>
      ))}
      {floor !== null && (
        <>
          <line className="floor" x1={L} x2={W - Rt} y1={Y(floor)} y2={Y(floor)} />
          <text className="ax floor-t" x={L + 4} y={Y(floor) - 5}>
            最强 −{rule.tolerancePct}%
          </text>
        </>
      )}
      <polyline
        className="front"
        points={frontier.map((r) => `${X(r.cost)},${Y(r.score)}`).join(' ')}
      />
      {rows.map((r) => {
        const isPick = r.modelId === rank.pick.modelId;
        const isFront = r.layer === 1;
        return (
          <g
            key={r.modelId}
            className={`pt ${isFront ? 'on' : ''} ${isPick ? 'pick' : ''}`}
            data-tip={`${r.modelName} · ${r.score.toFixed(1)} 分 · 每次 ${formatCost(r.cost)}`}
          >
            <circle cx={X(r.cost)} cy={Y(r.score)} r={12} className="hit" />
            <circle cx={X(r.cost)} cy={Y(r.score)} r={isPick ? 6 : 4.5} />
          </g>
        );
      })}
      <g className="labels">
        {placedLabels.map((lbl) => (
          <text key={lbl.id} x={lbl.x} y={lbl.y} textAnchor={lbl.anchor}>
            {lbl.text}
          </text>
        ))}
      </g>
    </svg>
  );
};

/* ------------------------------------------- Orchestration Guide Sub-View */
const RouteGuidePage: React.FC<{ snapshot: WorkspaceSnapshot }> = ({ snapshot }) => {
  const {
    canBack,
    goBack,
    navigate,
    dispatchAction,
    showToast,
    setMobileListOpen,
    mobileListOpen,
  } = useApp();

  const savedContent = snapshot.orchestrationGuide?.content ?? DEFAULT_ORCHESTRATION_GUIDE;
  const [content, setContent] = useState(savedContent);
  const [saving, setSaving] = useState(false);

  const isDirty = content !== savedContent;
  const isDefault = content === DEFAULT_ORCHESTRATION_GUIDE;

  const handleSave = async () => {
    setSaving(true);
    const res = await dispatchAction('guide.update', { content });
    setSaving(false);
    if (res.ok && !res.toast) {
      showToast('编排指南已保存，主 Bot 下次写权重时按新的来');
    }
  };

  const handleReset = async () => {
    setContent(DEFAULT_ORCHESTRATION_GUIDE);
    const res = await dispatchAction('guide.update', {
      content: DEFAULT_ORCHESTRATION_GUIDE,
      reset: true,
    });
    if (res.ok && !res.toast) {
      showToast('已恢复内置编排指南');
    }
  };

  return (
    <>
      <MainHeader
        showBack={canBack}
        onBack={() => goBack('#/settings/route')}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={
          <div className="row" style={{ gap: 8 }}>
            <span className="head-title">编排指南</span>
            <span className="tag">{isDefault ? '内置' : '自定义'}</span>
          </div>
        }
        right={
          <>
            <button
              type="button"
              className="btn ghost"
              disabled={isDefault}
              onClick={() => void handleReset()}
            >
              恢复内置
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={!isDirty || saving}
              onClick={() => void handleSave()}
            >
              保存指南
            </button>
          </>
        }
      />

      <div className="main-body scroll">
        <div className="page narrow" style={{ paddingTop: 0 }}>
          <div className="section">
            <div className="section-head">
              <span className="section-title">主 Bot 生成权重与路由规则的依据</span>
            </div>
            <div className="card pad">
              <p className="muted" style={{ margin: '0 0 12px', fontSize: 13.5 }}>
                主 Bot 每次重写某类工作的评测权重时，都会严格遵守这里的规则；算法再基于权重和真实评测分数计算帕累托前沿排行。
              </p>
              <textarea
                className="input guide-text"
                rows={18}
                spellCheck={false}
                value={content}
                onChange={(e) => setContent(e.target.value)}
              />
              <div className="row" style={{ marginTop: 12 }}>
                <span className="muted num" style={{ fontSize: 13 }}>
                  {content.split('\n').length} 行 · {content.length} 字
                </span>
                <div className="grow" />
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => navigate('#/settings/route')}
                >
                  返回模型与路由
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

/* ------------------------------------------- Category Detail Sub-View */
interface RouteCategoryDetailProps {
  snapshot: WorkspaceSnapshot;
  rule: RoutingRule;
}

const RouteCategoryDetail: React.FC<RouteCategoryDetailProps> = ({ snapshot, rule }) => {
  const {
    canBack,
    goBack,
    navigate,
    openMenu,
    dispatchAction,
    showToast,
    setMobileListOpen,
    mobileListOpen,
  } = useApp();

  const [tabOverride, setTabOverride] = useState<'cap' | 'par' | null>(null);
  const [cachedK, setCachedK] = useState<number>(0);
  const [rewriting, setRewriting] = useState(false);

  const tab: 'cap' | 'par' = tabOverride ?? (rule.strategy === 'strongest' ? 'cap' : 'par');
  const resolved = useMemo(
    () => resolveRouteModel(rule, snapshot, cachedK),
    [rule, snapshot, cachedK],
  );
  const rank = resolved.rank;
  const weightEntries = Object.entries(rule.weights);
  const list = tab === 'cap' ? rank.cap : rank.par;
  const [inputK, outputK] = rule.typicalTokensK;

  const updateRule = async (patch: Partial<RoutingRule>, toastMsg?: string) => {
    const res = await dispatchAction('route.update', {
      id: rule.id,
      ...patch,
    });
    if (res.ok && !res.toast && toastMsg) {
      showToast(toastMsg);
    }
  };

  const openPickMenu = (el: HTMLElement) => {
    openMenu('routePick', el, { id: rule.id }, (close) => (
      <RankModelPicker
        value={rule.manualModel || 'auto'}
        goal={rule.strategy}
        rankData={rank}
        onSelect={(modelIdOrAuto) => {
          close();
          const label =
            modelIdOrAuto === 'auto'
              ? '改回按评测自动选'
              : `${rule.name}固定用 ${snapshot.models.find((m) => m.id === modelIdOrAuto)?.name ?? modelIdOrAuto}，评测变了也不换`;
          void updateRule({ manualModel: modelIdOrAuto }, label);
        }}
      />
    ));
  };

  const openWeightMenu = (el: HTMLElement, benchId: string) => {
    const canRemove = weightEntries.length > 1;
    openMenu('routeWeight', el, { id: rule.id, benchId }, (close) => (
      <>
        {[10, 20, 30, 40, 50, 60, 70].map((v) => (
          <PopoverMenuItem
            key={v}
            label={`${v}%`}
            checked={rule.weights[benchId] === v}
            onClick={() => {
              close();
              const nextW = rebalanceWeights(rule.weights, benchId, v);
              void updateRule({ weights: nextW });
            }}
          />
        ))}
        {canRemove && (
          <>
            <div className="menu-sep" />
            <PopoverMenuItem
              label="不看这项"
              danger
              onClick={() => {
                close();
                const nextW = rebalanceWeights(rule.weights, benchId, 0);
                void updateRule({ weights: nextW });
              }}
            />
          </>
        )}
      </>
    ));
  };

  const openAddBenchMenu = (el: HTMLElement) => {
    const available = Object.values(snapshot.benchmarks).filter(
      (b) => !(b.id in rule.weights),
    );
    openMenu('routeAddBench', el, { id: rule.id }, (close) => (
      <>
        {available.map((b) => (
          <PopoverMenuItem
            key={b.id}
            label={b.name}
            sub={b.what}
            onClick={() => {
              close();
              const nextW = rebalanceWeights(rule.weights, b.id, 10);
              void updateRule({ weights: nextW });
            }}
          />
        ))}
      </>
    ));
  };

  const openTokenMenu = (
    el: HTMLElement,
    kind: 'input' | 'cached' | 'output',
  ) => {
    const presets =
      kind === 'input'
        ? [50, 100, 200, 500, 1000, 2000]
        : kind === 'cached'
          ? [0, 20, 50, 100, 200, 500]
          : [10, 30, 50, 100];
    const current = kind === 'input' ? inputK : kind === 'cached' ? cachedK : outputK;
    openMenu(`routeTok-${kind}`, el, undefined, (close) => (
      <>
        {presets.map((v) => (
          <PopoverMenuItem
            key={v}
            label={v === 0 ? '0 tokens（不计缓存折扣）' : `${formatTokensK(v)} tokens`}
            checked={current === v}
            onClick={() => {
              close();
              if (kind === 'input') {
                void updateRule({ typicalTokensK: [v, outputK] });
              } else if (kind === 'output') {
                void updateRule({ typicalTokensK: [inputK, v] });
              } else {
                setCachedK(Math.min(v, inputK));
              }
            }}
          />
        ))}
      </>
    ));
  };

  const openTolMenu = (el: HTMLElement) => {
    openMenu('routeTol', el, undefined, (close) => (
      <>
        {[5, 10, 15, 20, 30].map((pct) => (
          <PopoverMenuItem
            key={pct}
            label={`${pct}%`}
            checked={rule.tolerancePct === pct}
            onClick={() => {
              close();
              void updateRule({ tolerancePct: pct });
            }}
          />
        ))}
      </>
    ));
  };

  const handleRewriteWeights = async () => {
    if (rewriting) return;
    setRewriting(true);
    const res = await dispatchAction('route.rewriteWeights', { id: rule.id });
    setRewriting(false);
    if (res.ok && !res.toast) {
      showToast('主 Bot 按编排指南重写了权重，排名已重算');
    }
  };

  const costTip = (modelId: string) => {
    const p = snapshot.modelPrices[modelId];
    if (!p) return '';
    const clampedCached = Math.min(inputK, cachedK);
    const uncached = Math.max(0, inputK - clampedCached);
    if (clampedCached > 0) {
      return `非缓存输入 ${formatTokensK(uncached)} × $${p.inputPerM}/M + 缓存读 ${formatTokensK(clampedCached)} × $${p.cacheReadPerM}/M + 输出 ${formatTokensK(outputK)} × $${p.outputPerM}/M`;
    }
    return `输入 ${formatTokensK(inputK)} × $${p.inputPerM}/M + 输出 ${formatTokensK(outputK)} × $${p.outputPerM}/M`;
  };

  const hasAnyBenchmarks = Object.keys(snapshot.benchmarks).length > 0;
  const canAddBench = Object.keys(snapshot.benchmarks).some(
    (bId) => !(bId in rule.weights),
  );
  const activeRuleModelDef = snapshot.models.find((m) => m.id === resolved.modelId);

  return (
    <>
      <MainHeader
        showBack={canBack}
        onBack={() => goBack('#/settings/route')}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={<span className="head-title">{rule.name}</span>}
        right={
          snapshot.models.length > 0 ? (
            <>
              <span className="muted ellipsis">
                {resolved.isManual ? '你指定的' : routeWhy(rule, rank)}
              </span>
              <SelectButton
                boxed
                label={
                  resolved.isManual
                    ? `${resolved.modelName} · 手动`
                    : resolved.modelName
                }
                onClick={(e) => openPickMenu(e.currentTarget)}
              />
              <EffortPicker
                value={rule.effort ?? 'medium'}
                supported={activeRuleModelDef?.supportedEfforts}
                onChange={(effort) => void updateRule({ effort })}
                compact
              />
            </>
          ) : (
            <button
              type="button"
              className="btn primary"
              onClick={() => navigate('#/settings/account')}
            >
              前往 Coding Agent 登录
            </button>
          )
        }
      />

      <div className="main-body scroll">
        <div className="page narrow" style={{ paddingTop: 0 }}>
          {/* 1) 权重配置 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title" style={{ flex: 'none' }}>
                权重配置
              </span>
              <span className="tag">主 Bot 写的</span>
              <div className="grow" />
              {rewriting ? (
                <span className="spinner" />
              ) : (
                <button
                  type="button"
                  className="btn"
                  disabled={!hasAnyBenchmarks}
                  onClick={() => void handleRewriteWeights()}
                >
                  <Icon name="sparkles" size="sm" />
                  让主 Bot 重写
                </button>
              )}
            </div>
            <div className="rows">
              {!hasAnyBenchmarks ? (
                <div className="r">
                  <span className="lbl muted">
                    暂无评测分 — 请先拉取官方评测数据，再配置或生成权重
                  </span>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => navigate('#/settings/bench')}
                  >
                    去更新评测
                  </button>
                </div>
              ) : weightEntries.length === 0 ? (
                <div className="r">
                  <span className="lbl muted">
                    尚未给该类别分配评测权重，可添加评测项或让主 Bot 自动生成
                  </span>
                </div>
              ) : (
                weightEntries.map(([bId, weight]) => {
                  const bench = snapshot.benchmarks[bId];
                  if (!bench) return null;
                  return (
                    <div key={bId} className="r">
                      <span className="lbl" style={{ flex: 'none', width: 168, fontWeight: 600 }}>
                        {bench.name}
                      </span>
                      <span className="grow muted ellipsis">{bench.what}</span>
                      <input
                        type="range"
                        min={5}
                        max={80}
                        step={5}
                        value={weight}
                        aria-label={`${bench.name} 权重`}
                        style={{ width: 88, accentColor: 'var(--accent)' }}
                        onChange={(e) => {
                          const nextW = rebalanceWeights(
                            rule.weights,
                            bId,
                            Number(e.target.value),
                          );
                          void updateRule({ weights: nextW });
                        }}
                      />
                      <SelectButton
                        boxed
                        label={`${weight}%`}
                        onClick={(e) => openWeightMenu(e.currentTarget, bId)}
                      />
                    </div>
                  );
                })
              )}
              {canAddBench && (
                <div className="r">
                  <button
                    type="button"
                    className="text-btn"
                    onClick={(e) => openAddBenchMenu(e.currentTarget)}
                  >
                    <Icon name="plus" size="sm" />
                    加一项评测
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* 2) 一次任务用量 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title" style={{ flex: 'none' }}>
                一次任务用量
              </span>
              <span className="tag">主 Bot 写的</span>
            </div>
            <div className="rows">
              <div className="r">
                <span className="lbl">输入 (Input)</span>
                <SelectButton
                  boxed
                  label={`${formatTokensK(inputK)} tokens`}
                  onClick={(e) => openTokenMenu(e.currentTarget, 'input')}
                />
              </div>
              <div className="r">
                <span className="lbl">
                  缓存读 (Cached)
                  <span className="muted" style={{ marginLeft: 8, fontSize: 13 }}>
                    命中缓存部分按缓存价折算
                  </span>
                </span>
                <SelectButton
                  boxed
                  label={cachedK > 0 ? `${formatTokensK(cachedK)} tokens` : '0 tokens'}
                  onClick={(e) => openTokenMenu(e.currentTarget, 'cached')}
                />
              </div>
              <div className="r">
                <span className="lbl">输出 (Output)</span>
                <SelectButton
                  boxed
                  label={`${formatTokensK(outputK)} tokens`}
                  onClick={(e) => openTokenMenu(e.currentTarget, 'output')}
                />
              </div>
            </div>
          </div>

          {/* 3) 排行表 + SVG 帕累托散点图 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">排行</span>
              <div className="grow" />
              <SegmentedControl
                value={tab}
                options={[
                  { value: 'cap', label: '按能力' },
                  { value: 'par', label: '能力与成本' },
                ]}
                onChange={(v) => setTabOverride(v)}
              />
            </div>

            {tab === 'par' && rank.hasScores && (
              <div className="card pareto-card">
                <ParetoChart rule={rule} rank={rank} />
              </div>
            )}

            {!rank.hasScores && (
              <div className="card row" style={{ padding: '12px 14px', marginBottom: 12 }}>
                <Icon name="info" size="sm" />
                <span className="grow muted" style={{ fontSize: 13.5 }}>
                  暂无评测分
                </span>
                <button
                  type="button"
                  className="btn"
                  onClick={() => navigate('#/settings/bench')}
                >
                  去更新评测
                </button>
              </div>
            )}

            <div className="card table-scroll">
              <table className="bench-table rank-table">
                <thead>
                  <tr>
                    <th className="rk">#</th>
                    <th>模型</th>
                    {weightEntries.map(([bId, weight]) => (
                      <th key={bId} className="ra">
                        {BENCH_SHORT[bId] ?? snapshot.benchmarks[bId]?.name ?? bId}
                        <br />
                        <span className="wt">×{weight}%</span>
                      </th>
                    ))}
                    <th className="ra">综合分</th>
                    <th className="ra">每次约</th>
                  </tr>
                </thead>
                <tbody>
                  {list.length === 0 ? (
                    <tr>
                      <td colSpan={weightEntries.length + 4}>
                        <div className="empty">
                          尚未检测到已登录的 Coding Agent 模型，请先前往「Coding Agent」登录。
                        </div>
                      </td>
                    </tr>
                  ) : (
                    list.map((r, i) => {
                      const isPick = rank.hasScores && r.modelId === rank.pick.modelId;
                      const isDominated = rank.hasScores && tab === 'par' && r.layer > 1;
                      return (
                        <tr
                          key={r.modelId}
                          className={`${isPick ? 'top' : ''} ${isDominated ? 'dim' : ''}`.trim()}
                        >
                          <td className="rk num">{i + 1}</td>
                          <td className="bm">
                            {r.modelName}
                            {isPick ? (
                              <span className="tag blue">推荐</span>
                            ) : rank.hasScores && tab === 'par' && r.layer === 1 ? (
                              <span className="tag">前沿</span>
                            ) : null}
                            {isDominated && r.dominatedByName && (
                              <div className="by">被 {r.dominatedByName} 全面超过</div>
                            )}
                          </td>
                          {weightEntries.map(([bId]) => {
                            const bench = snapshot.benchmarks[bId];
                            const rawVal = bench?.scores[r.modelId];
                            const ns = normScore(bench, r.modelId);
                            if (ns === null || rawVal === undefined) {
                              return (
                                <td key={bId} className="num ra muted">
                                  —
                                </td>
                              );
                            }
                            return (
                              <td
                                key={bId}
                                className="num ra muted"
                                data-tip={`${bench.name} ${formatScore(bench, rawVal)}，第一名的 ${Math.round(ns)}%`}
                              >
                                {Math.round(ns)}
                              </td>
                            );
                          })}
                          <td className="num ra sc">
                            {r.hasScore ? r.score.toFixed(1) : <span className="muted">—</span>}
                          </td>
                          <td className="num ra" data-tip={costTip(r.modelId)}>
                            {r.hasPrice ? formatCost(r.cost) : <span className="muted">—</span>}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* 4) 怎么选 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">怎么选</span>
            </div>
            <div className="rows">
              <div className="r">
                <span className="lbl">策略</span>
                <SegmentedControl
                  value={rule.strategy}
                  options={[
                    { value: 'strongest', label: '要最强' },
                    { value: 'balanced', label: '兼顾成本' },
                  ]}
                  onChange={(nextStrat) => {
                    setTabOverride(null);
                    void updateRule({ strategy: nextStrat });
                  }}
                />
              </div>
              {rule.strategy === 'balanced' && (
                <div className="r">
                  <span className="lbl">最多比最强差</span>
                  <div className="row" style={{ gap: 8 }}>
                    <input
                      type="number"
                      className="input num"
                      min={1}
                      max={50}
                      value={rule.tolerancePct}
                      style={{ width: 72, height: 32, textAlign: 'right' }}
                      aria-label="最大能力下降百分比"
                      onChange={(e) => {
                        const val = Math.max(1, Math.min(50, Number(e.target.value) || 1));
                        void updateRule({ tolerancePct: val });
                      }}
                    />
                    <SelectButton
                      boxed
                      label={`${rule.tolerancePct}%`}
                      onClick={(e) => openTolMenu(e.currentTarget)}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

/* ------------------------------------------- Main Route Overview View */
export interface RouteViewProps {
  snapshot: WorkspaceSnapshot;
  subSegment?: string;
}

export const RouteView: React.FC<RouteViewProps> = ({ snapshot, subSegment }) => {
  const {
    canBack,
    goBack,
    navigate,
    openMenu,
    dispatchAction,
    showToast,
    vendors,
    models,
    getModelName,
    setMobileListOpen,
    mobileListOpen,
  } = useApp();

  // Route to Orchestration Guide page
  if (subSegment === 'guide') {
    return <RouteGuidePage snapshot={snapshot} />;
  }

  // Route to Category Detail page
  if (subSegment && snapshot.routingRules[subSegment]) {
    return (
      <RouteCategoryDetail
        snapshot={snapshot}
        rule={snapshot.routingRules[subSegment]}
      />
    );
  }

  const rules = Object.values(snapshot.routingRules);
  const onlineDevices = snapshot.devices.filter((d) => d.status !== 'offline');
  const deviceLabel = (id: string) =>
    snapshot.devices.find((d) => d.id === id)?.name || id || '未指定';

  const openMainModelMenu = (el: HTMLElement) => {
    openMenu('mainBotModel', el, undefined, (close) => (
      <VendorModelPicker
        value={snapshot.settings.mainModel}
        vendors={vendors}
        models={models}
        headerLabel="主 Bot 专用模型（唯一修改入口）"
        onSelect={(modelId) => {
          close();
          void dispatchAction('settings.update', { mainModel: modelId }).then((res) => {
            if (res.ok && !res.toast) {
              showToast(`主 Bot 已切换为 ${getModelName(modelId)}`);
            }
          });
        }}
      />
    ));
  };

  const openRuleModelMenu = (
    e: React.MouseEvent<HTMLButtonElement>,
    rule: RoutingRule,
  ) => {
    e.stopPropagation();
    const rank = computeRouteRank(rule, snapshot);
    openMenu('routePick', e.currentTarget, { id: rule.id }, (close) => (
      <RankModelPicker
        value={rule.manualModel || 'auto'}
        goal={rule.strategy}
        rankData={rank}
        onSelect={(modelIdOrAuto) => {
          close();
          const msg =
            modelIdOrAuto === 'auto'
              ? '改回按评测自动选'
              : `${rule.name}固定用 ${getModelName(modelIdOrAuto)}，评测变了也不换`;
          void dispatchAction('route.update', {
            id: rule.id,
            manualModel: modelIdOrAuto,
          }).then((res) => {
            if (res.ok && !res.toast) showToast(msg);
          });
        }}
      />
    ));
  };

  const openDeviceRuleMenu = (
    el: HTMLElement,
    field: 'defaultDevice' | 'xcodeDevice' | 'androidDevice',
    current: string,
  ) => {
    openMenu(`routeDevice-${field}`, el, undefined, (close) => (
      <>
        {onlineDevices.length === 0 ? (
          <div className="menu-label">暂无在线设备</div>
        ) : (
          onlineDevices.map((d) => (
            <PopoverMenuItem
              key={d.id}
              label={d.name}
              sub={d.osVersion}
              checked={current === d.id}
              onClick={() => {
                close();
                void dispatchAction('settings.update', { [field]: d.id }).then((res) => {
                  if (res.ok && !res.toast) showToast('已保存设备路由规则');
                });
              }}
            />
          ))
        )}
      </>
    ));
  };

  const isGuideCustom =
    snapshot.orchestrationGuide?.isCustom ||
    snapshot.orchestrationGuide?.content !== DEFAULT_ORCHESTRATION_GUIDE;

  // Summarize authenticated CLI providers for the active catalog banner
  const activeCliAccounts = useMemo(() => {
    const map = new Map<string, { provider: string; label?: string }>();
    const sources = [
      ...(snapshot.cliAccounts ?? []),
      ...snapshot.devices.flatMap((d) => (d.status !== 'offline' ? (d.cliAccounts ?? []) : [])),
    ];
    for (const acc of sources) {
      if (acc.authenticated && acc.provider !== 'github') {
        map.set(acc.provider, { provider: acc.provider, label: acc.accountLabel });
      }
    }
    return Array.from(map.values());
  }, [snapshot.cliAccounts, snapshot.devices]);

  const providerDisplayName = (p: string) =>
    p === 'claude'
      ? 'Claude Code'
      : p === 'codex'
        ? 'Codex'
        : p === 'antigravity'
          ? 'Antigravity'
          : p;

  const hiddenAgents = new Set(snapshot.settings.hiddenAgents ?? []);
  const hiddenModels = new Set(snapshot.settings.hiddenModels ?? []);
  const vendorToAgent = (vendor: string) =>
    vendor === 'anthropic'
      ? 'claude'
      : vendor === 'openai'
        ? 'codex'
        : vendor === 'antigravity' || vendor === 'google'
          ? 'antigravity'
          : vendor;

  const visibleSnapshotModels = snapshot.models.filter(
    (m) =>
      !hiddenModels.has(m.id) &&
      !hiddenAgents.has(vendorToAgent(m.vendor)) &&
      !hiddenAgents.has(m.vendor),
  );
  const filteredRankSnapshot = useMemo(
    () => ({
      models: visibleSnapshotModels,
      benchmarks: snapshot.benchmarks,
      modelPrices: snapshot.modelPrices,
      settings: snapshot.settings,
    }),
    [visibleSnapshotModels, snapshot.benchmarks, snapshot.modelPrices, snapshot.settings],
  );
  const mainModelDef = snapshot.models.find(
    (m) => m.id === snapshot.settings.mainModel,
  );

  if (snapshot.models.length === 0) {
    return (
      <>
        <MainHeader
          showBack={canBack}
          onBack={() => goBack()}
          showMobileListToggle
          onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
          left={<span className="head-title">模型与路由</span>}
          right={
            <button
              type="button"
              className="btn ghost"
              onClick={() => navigate('#/settings/bench')}
            >
              <Icon name="target" size="sm" />
              查看评测分数
            </button>
          }
        />

        <div className="main-body scroll">
          <div className="page narrow" style={{ paddingTop: 0 }}>
            <div className="section">
              <div className="card pad" style={{ padding: '32px 24px', textAlign: 'center' }}>
                <div className="serif" style={{ fontSize: 20, fontWeight: 600, marginBottom: 8 }}>
                  尚未检测到已登录的 Coding Agent 模型
                </div>
                <p
                  className="muted"
                  style={{ maxWidth: 480, margin: '0 auto 18px', fontSize: 14, lineHeight: 1.65 }}
                >
                  Dynamicode 仅展示并调度你本机已安装且已完成官方登录的 Coding Agent 模型，绝不虚构或预填未登录厂商的模型。
                </p>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => navigate('#/settings/account')}
                >
                  <Icon name="bot" size="sm" />
                  前往 Coding Agent 检测登录
                </button>
              </div>
            </div>

            <div className="section">
              <div className="section-head">
                <span className="section-title">编排指南</span>
              </div>
              <div className="rows">
                <div
                  className="r click"
                  onClick={() => navigate('#/settings/route/guide')}
                >
                  <span className="lbl">编排指南</span>
                  <span className="muted">{isGuideCustom ? '改过' : '内置'}</span>
                  <button
                    type="button"
                    className="btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      navigate('#/settings/route/guide');
                    }}
                  >
                    查看与编辑
                  </button>
                  <span className="muted" style={{ display: 'grid' }}>
                    <Icon name="right" size="xs" />
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <MainHeader
        showBack={canBack}
        onBack={() => goBack()}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={<span className="head-title">模型与路由</span>}
        right={
          <button
            type="button"
            className="btn ghost"
            onClick={() => navigate('#/settings/bench')}
          >
            <Icon name="target" size="sm" />
            查看评测分数
          </button>
        }
      />

      <div className="main-body scroll">
        <div className="page narrow" style={{ paddingTop: 0 }}>
          {/* Active Authenticated Coding Agent Banner */}
          <div className="section">
            <div className="card row" style={{ padding: '10px 14px' }}>
              <span className="tag add" style={{ fontWeight: 600 }}>
                实装模型目录
              </span>
              <span className="muted grow" style={{ fontSize: 13 }}>
                {activeCliAccounts.length > 0
                  ? `当前已登录：${activeCliAccounts
                      .map((a) =>
                        a.label
                          ? `${providerDisplayName(a.provider)} (${a.label})`
                          : providerDisplayName(a.provider),
                      )
                      .join('、')} · 可用模型 ${visibleSnapshotModels.length} / ${snapshot.models.length}`
                  : `仅展示已同步的真实模型（可用 ${visibleSnapshotModels.length} / ${snapshot.models.length}）`}
              </span>
              <button
                type="button"
                className="text-btn"
                style={{ fontSize: 13 }}
                onClick={() => navigate('#/settings/account')}
              >
                管理 Coding Agent
                <Icon name="right" size="xs" />
              </button>
            </div>
          </div>

          {/* 主 Bot */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">主 Bot</span>
            </div>
            <div className="rows">
              <div className="r" style={{ paddingTop: 10, paddingBottom: 10, flexWrap: 'wrap' }}>
                <div className="col grow">
                  <span className="lbl">主 Bot 用的模型</span>
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    主 Bot 只负责对话与调度；这是修改主 Bot 模型的唯一入口
                  </span>
                </div>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <SelectButton
                    boxed
                    label={
                      snapshot.settings.mainModel
                        ? getModelName(snapshot.settings.mainModel)
                        : '未选择模型'
                    }
                    onClick={(e) => openMainModelMenu(e.currentTarget)}
                  />
                  <EffortPicker
                    value={snapshot.settings.mainEffort ?? 'medium'}
                    supported={mainModelDef?.supportedEfforts}
                    onChange={(mainEffort) =>
                      void dispatchAction('settings.update', { mainEffort })
                    }
                  />
                </div>
              </div>
            </div>
          </div>

          {/* 线程用的模型 */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">线程用的模型</span>
            </div>
            <div className="rows">
              {rules.map((rule) => {
                const resolved = resolveRouteModel(rule, filteredRankSnapshot);
                const ruleModelDef = snapshot.models.find(
                  (m) => m.id === resolved.modelId,
                );
                const stratLabel = rule.strategy === 'strongest' ? '要最强' : '兼顾成本';
                const btnLabel = resolved.isManual
                  ? `${resolved.modelName} · 手动`
                  : resolved.rank.hasScores
                    ? resolved.modelName
                    : resolved.modelId
                      ? `${resolved.modelName} · 待评测`
                      : '待选择';
                return (
                  <div
                    key={rule.id}
                    className="r click"
                    style={{ flexWrap: 'wrap', paddingTop: 8, paddingBottom: 8 }}
                    onClick={() => navigate(`#/settings/route/${rule.id}`)}
                  >
                    <span className="lbl">{rule.name}</span>
                    <span className={`tag ${rule.strategy === 'strongest' ? '' : 'blue'}`}>
                      {stratLabel}
                    </span>
                    <div
                      className="row"
                      style={{ gap: 8 }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <SelectButton
                        boxed
                        label={btnLabel}
                        onClick={(e) => openRuleModelMenu(e, rule)}
                      />
                      <EffortPicker
                        value={rule.effort ?? 'medium'}
                        supported={ruleModelDef?.supportedEfforts}
                        onChange={(effort) =>
                          void dispatchAction('route.update', { id: rule.id, effort })
                        }
                        compact
                      />
                    </div>
                    <span className="muted" style={{ display: 'grid' }}>
                      <Icon name="right" size="xs" />
                    </span>
                  </div>
                );
              })}

              <div
                className="r click"
                onClick={() => navigate('#/settings/route/guide')}
              >
                <span className="lbl">编排指南</span>
                <span className="muted">{isGuideCustom ? '改过' : '内置'}</span>
                <button
                  type="button"
                  className="btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    navigate('#/settings/route/guide');
                  }}
                >
                  查看与编辑
                </button>
                <span className="muted" style={{ display: 'grid' }}>
                  <Icon name="right" size="xs" />
                </span>
              </div>
            </div>
          </div>

          {/* 运行位置（设备路由规则） */}
          <div className="section">
            <div className="section-head">
              <span className="section-title">运行位置</span>
            </div>
            <div className="rows">
              <div className="r">
                <span className="lbl">默认设备</span>
                <SelectButton
                  boxed
                  label={deviceLabel(snapshot.settings.defaultDevice)}
                  onClick={(e) =>
                    openDeviceRuleMenu(
                      e.currentTarget,
                      'defaultDevice',
                      snapshot.settings.defaultDevice,
                    )
                  }
                />
              </div>
              <div className="r">
                <span className="lbl">需要 Xcode 的任务</span>
                <SelectButton
                  boxed
                  label={deviceLabel(snapshot.settings.xcodeDevice)}
                  onClick={(e) =>
                    openDeviceRuleMenu(
                      e.currentTarget,
                      'xcodeDevice',
                      snapshot.settings.xcodeDevice,
                    )
                  }
                />
              </div>
              <div className="r">
                <span className="lbl">需要 Android 的任务</span>
                <SelectButton
                  boxed
                  label={deviceLabel(snapshot.settings.androidDevice)}
                  onClick={(e) =>
                    openDeviceRuleMenu(
                      e.currentTarget,
                      'androidDevice',
                      snapshot.settings.androidDevice,
                    )
                  }
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};
