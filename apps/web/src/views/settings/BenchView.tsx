import React, { useMemo, useState } from 'react';
import type { WorkspaceSnapshot } from '@dynamic/protocol';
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
  const activeDomId = domains.some((d) => d.id === domainId)
    ? (domainId as string)
    : (domains[0]?.id ?? 'code');
  const activeDom = domains.find((d) => d.id === activeDomId) ?? domains[0];

  const [sortCol, setSortCol] = useState<string>('default');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [refreshing, setRefreshing] = useState(false);

  const toggleSort = (col: string, defaultDir: SortDir = 'desc') => {
    if (sortCol === col) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortCol(col);
      setSortDir(defaultDir);
    }
  };

  // Compute current picks before refresh so we can report category model changes accurately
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

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    const beforePicks = { ...currentPicks };
    const res = await dispatchAction('benchmark.refresh', {
      sources: snapshot.settings.benchmarks.sources,
    });
    setRefreshing(false);
    if (res.ok && !res.toast) {
      const nextSnap = res.snapshot ?? snapshot;
      const changes: string[] = [];
      for (const rule of Object.values(nextSnap.routingRules)) {
        const after = resolveRouteModel(rule, nextSnap);
        const prev = beforePicks[rule.id];
        if (prev && prev.modelId !== after.modelId) {
          changes.push(`${rule.name}: ${prev.modelName} → ${after.modelName}`);
        }
      }
      if (changes.length > 0) {
        showToast(`评测已更新，类别模型已调整：${changes.join('；')}`);
      } else {
        showToast('评测已更新，各类工作按权重重新排了名，推荐模型没有变化');
      }
    }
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

  // Render Speed & Price domain table
  const renderSpeedTable = () => {
    const rows = snapshot.models.map((m) => {
      const p = snapshot.modelPerf[m.id];
      const pr = snapshot.modelPrices[m.id];
      return {
        model: m,
        tps: p ? p.tpsBase + p.tpsRange / 2 : null,
        ttft: p ? p.ttftBaseSec + p.ttftRangeSec / 2 : null,
        pin: pr ? pr.inputPerM : null,
        pout: pr ? pr.outputPerM : null,
      };
    });

    const sorted = rows.slice().sort((a, b) => {
      const col = sortCol === 'default' ? 'tps' : sortCol;
      const dir = sortDir === 'asc' ? 1 : -1;
      const getVal = (r: (typeof rows)[number]): number => {
        if (col === 'tps') return r.tps ?? -Infinity;
        if (col === 'ttft') return r.ttft ?? Infinity;
        if (col === 'pin') return r.pin ?? Infinity;
        if (col === 'pout') return r.pout ?? Infinity;
        return r.tps ?? -Infinity;
      };
      return (getVal(a) - getVal(b)) * dir;
    });

    const maxTps = Math.max(
      1,
      ...rows.map((r) => r.tps ?? 0),
    );

    const arrow = (col: string) =>
      sortCol === col ? (sortDir === 'desc' ? ' ↓' : ' ↑') : '';

    return (
      <>
        <div className="card table-scroll">
          <table className="bench-table">
            <thead>
              <tr>
                <th>模型</th>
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
                  <td>
                    {r.tps !== null ? (
                      <div className="mcell">
                        <span className="num">{Math.round(r.tps)} tok/s</span>
                        <span className="mbar">
                          <i style={{ width: `${Math.round((r.tps / maxTps) * 100)}%` }} />
                        </span>
                      </div>
                    ) : (
                      <span className="muted" />
                    )}
                  </td>
                  <td className="num">{r.ttft !== null ? `${r.ttft.toFixed(2)}s` : ''}</td>
                  <td className="num ra">{r.pin !== null ? r.pin : ''}</td>
                  <td className="num ra">{r.pout !== null ? r.pout : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="rows" style={{ marginTop: 12 }}>
          <div className="r">
            <span className="lbl">来源</span>
            <span className="grow" />
            <button
              type="button"
              className="text-btn"
              onClick={() => showToast('已在浏览器打开 artificialanalysis.ai')}
            >
              artificialanalysis.ai
              <Icon name="external" size="xs" />
            </button>
          </div>
        </div>
      </>
    );
  };

  // Render Benchmark Scores table for standard domains
  const renderDomainTable = () => {
    if (!activeDom) {
      return <div className="empty">暂无评测数据</div>;
    }
    const benchIds = activeDom.benchmarks ?? [];
    const benches = benchIds
      .map((id) => snapshot.benchmarks[id])
      .filter((b): b is NonNullable<typeof b> => Boolean(b));

    const rankMaps = new Map<string, string[]>();
    for (const b of benches) {
      rankMaps.set(b.id, benchRankOrder(b));
    }

    const modelsSorted = snapshot.models.slice().sort((a, b) => {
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
      // Default order: average rank across benchmarks in this domain
      const rankSum = (modelId: string) =>
        benches.reduce((acc, bench) => {
          const ord = rankMaps.get(bench.id) ?? [];
          const idx = ord.indexOf(modelId);
          return acc + (idx === -1 ? snapshot.models.length + 5 : idx);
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
                {benches.map((b) => (
                  <th key={b.id}>
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() => toggleSort(b.id, 'desc')}
                    >
                      {b.name}
                      {arrow(b.id)}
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
                  <tr key={m.id} className={idx === 0 ? 'top' : ''}>
                    <td className="rk num">{idx + 1}</td>
                    <td className="bm">{m.name}</td>
                    {benches.map((b) => {
                      const val = b.scores[m.id];
                      if (typeof val !== 'number' || Number.isNaN(val)) {
                        // Missing scores MUST remain blank (never guessed)
                        return <td key={b.id} />;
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
                        <td key={b.id}>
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

        <div className="rows" style={{ marginTop: 12 }}>
          {benches.map((b) => (
            <div key={b.id} className="r">
              <span className="lbl" style={{ fontWeight: 600, flex: 'none' }}>
                {b.name}
              </span>
              <span className="grow muted ellipsis">{b.what}</span>
              <button
                type="button"
                className="text-btn"
                onClick={() => showToast(`已在浏览器打开 ${b.src}`)}
              >
                {b.src.split('/')[0]}
                <Icon name="external" size="xs" />
              </button>
            </div>
          ))}
        </div>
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
            {snapshot.mode === 'prototype' && <span className="tag">示例数据</span>}
            <span className="muted">{snapshot.settings.benchmarks.updatedAt || '今天 06:00'} 更新</span>
            {refreshing ? (
              <span className="spinner" />
            ) : (
              <button type="button" className="btn" onClick={() => void handleRefresh()}>
                <Icon name="refresh" size="sm" />
                更新评测
              </button>
            )}
          </>
        }
      />

      <div className="main-body scroll">
        <div className="page narrow" style={{ paddingTop: 0 }}>
          <div className="bench-tabs">
            <div className="seg head-seg">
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

          <div className="section" style={{ marginTop: 16 }}>
            {activeDomId === 'speed' ? renderSpeedTable() : renderDomainTable()}
          </div>

          <div className="section">
            <div className="section-head">
              <span className="section-title">数据来源与提醒</span>
            </div>
            <div className="rows">
              {snapshot.benchmarkSources.map((src) => (
                <div key={src.id} className="r">
                  <span className="lbl" style={{ flex: 'none', width: 150 }}>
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
