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
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const hasAnyBenchmarks = Object.keys(snapshot.benchmarks).length > 0;
  const hasModels = snapshot.models.length > 0;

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

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshError(null);
    const beforePicks = { ...currentPicks };
    const res = await dispatchAction('benchmark.refresh', {
      sources: snapshot.settings.benchmarks.sources,
    });
    setRefreshing(false);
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
        showToast('已从官方源拉取最新真实评测与价格数据');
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

  const renderEmptyBenchCard = () => (
    <div className="card pad" style={{ padding: '28px 24px', textAlign: 'center' }}>
      <div className="serif" style={{ fontSize: 20, fontWeight: 600, marginBottom: 8 }}>
        尚未拉取评测数据
      </div>
      <p
        className="muted"
        style={{ maxWidth: 540, margin: '0 auto 18px', fontSize: 14, lineHeight: 1.65 }}
      >
        Dynamicode 绝不预填虚构模型或编造分数。点击「更新评测」会实时从{' '}
        <a
          className="link"
          href="https://www.swebench.com/"
          target="_blank"
          rel="noreferrer"
        >
          SWE-bench Official
        </a>{' '}
        与{' '}
        <a
          className="link"
          href="https://openrouter.ai/api/v1/models"
          target="_blank"
          rel="noreferrer"
        >
          OpenRouter Pricing API
        </a>{' '}
        拉取你当前已登录 CLI 模型的真实评测成绩与官方价格，未测项目将如实留空（—）。
      </p>
      <div className="row" style={{ justifyContent: 'center', gap: 10 }}>
        <button
          type="button"
          className="btn primary"
          disabled={refreshing}
          onClick={() => void handleRefresh()}
        >
          {refreshing ? (
            <>
              <span className="spinner" />
              正在从官方源拉取真实评测…
            </>
          ) : (
            <>
              <Icon name="refresh" size="sm" />
              立即拉取真实评测
            </>
          )}
        </button>
        {!hasModels && (
          <button
            type="button"
            className="btn"
            onClick={() => navigate('#/settings/account')}
          >
            前往账号与原生 CLI 登录
          </button>
        )}
      </div>
    </div>
  );

  // Render Speed & Price domain table
  const renderSpeedTable = () => {
    if (!hasModels) {
      return (
        <div className="card pad">
          <div className="empty" style={{ padding: '28px 16px' }}>
            <div className="serif">尚未检测到已登录的原生 CLI 模型</div>
            <p>先在「账号与原生 CLI」中登录本机官方 CLI，即可同步对应厂商的真实模型与实时价格。</p>
            <button
              type="button"
              className="btn primary"
              onClick={() => navigate('#/settings/account')}
            >
              前往账号与原生 CLI
            </button>
          </div>
        </div>
      );
    }

    const rows = snapshot.models.map((m) => {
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

  // Render Benchmark Scores table for standard domains
  const renderDomainTable = () => {
    if (!hasAnyBenchmarks) {
      return renderEmptyBenchCard();
    }
    if (!activeDom) {
      return <div className="empty">暂无评测数据</div>;
    }

    const benchIds = activeDom.benchmarks ?? [];
    const benches = benchIds
      .map((id) => snapshot.benchmarks[id])
      .filter((b): b is NonNullable<typeof b> => Boolean(b));

    if (benches.length === 0) {
      return (
        <div className="card pad">
          <div className="empty" style={{ padding: '28px 16px' }}>
            <div className="serif">「{activeDom.name}」暂未拉取到官方评测分数</div>
            <p>
              当前仅展示已从官方源校验拉取的评测数据；没有官方分数的领域保持空白，绝不估算。
            </p>
            <button
              type="button"
              className="btn"
              disabled={refreshing}
              onClick={() => void handleRefresh()}
            >
              <Icon name="refresh" size="sm" />
              重新拉取评测
            </button>
          </div>
        </div>
      );
    }

    if (!hasModels) {
      return (
        <div className="card pad">
          <div className="empty" style={{ padding: '28px 16px' }}>
            <div className="serif">尚未检测到已登录的原生 CLI 模型</div>
            <p>已拉取 {benches.length} 项官方评测。登录本机官方 CLI 后，这里会展示对应模型的真实分数。</p>
            <button
              type="button"
              className="btn primary"
              onClick={() => navigate('#/settings/account')}
            >
              前往账号与原生 CLI
            </button>
          </div>
        </div>
      );
    }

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
                        // Missing scores MUST remain blank/dash (never guessed)
                        return (
                          <td key={b.id}>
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

        {/* Real Provenance Rows */}
        <div className="rows" style={{ marginTop: 12 }}>
          {benches.map((b) => {
            const href = normalizeExternalUrl(b.src, b.sourceUrl);
            return (
              <div key={b.id} className="r" style={{ paddingTop: 10, paddingBottom: 10 }}>
                <div className="col grow" style={{ gap: 2 }}>
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 600 }}>{b.name}</span>
                    {b.verified && <span className="tag add">官方校验</span>}
                    {b.fetchedAt && (
                      <span className="muted num" style={{ fontSize: 12.5 }}>
                        拉取于 {b.fetchedAt}
                      </span>
                    )}
                  </div>
                  <span className="muted" style={{ fontSize: 13 }}>
                    {b.what} · 来源：{b.src}
                  </span>
                </div>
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
              </div>
            );
          })}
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
            <span className="muted">
              {snapshot.settings.benchmarks.updatedAt
                ? `${snapshot.settings.benchmarks.updatedAt} 更新`
                : '尚未拉取'}
            </span>
            <button
              type="button"
              className="btn"
              disabled={refreshing}
              onClick={() => void handleRefresh()}
            >
              {refreshing ? (
                <>
                  <span className="spinner" />
                  正在从官方源拉取真实评测…
                </>
              ) : (
                <>
                  <Icon name="refresh" size="sm" />
                  更新评测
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
