import React, { useMemo, useState } from 'react';
import type { UsageRequestLog, WorkspaceSnapshot } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import {
  MainHeader,
  Meter,
  PanelToggleBtn,
  PopoverMenuItem,
  RightPanelHeader,
  SelectButton,
  StatusBadge,
  ToggleSwitch,
  VendorModelPicker,
} from '../../components/Primitives';
import { useApp } from '../../store/AppContext';
import {
  formatKCount,
  formatSec,
  formatTps,
  formatUsd,
} from './pareto';

export interface UsageViewProps {
  snapshot: WorkspaceSnapshot;
  tab?: string;
}

type UsageTabId = 'log' | 'quota' | 'dev';
type UsageRangeId = 'today' | 'week' | 'month';

const RANGE_LABELS: Record<UsageRangeId, string> = {
  today: '今日',
  week: '本周',
  month: '本月',
};

function matchesUsageRange(
  timeStr: string,
  range: UsageRangeId,
  now: Date = new Date(),
): boolean {
  const raw = timeStr.trim();
  if (!raw) return true;

  // Short time-of-day only (e.g. "14:20" or "14:20:05") has no calendar date — treat as today
  if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(raw)) {
    return true;
  }

  // Chinese relative date hints
  if (/^(刚刚|今天)/.test(raw) || /(分钟前|小时前)/.test(raw)) {
    return true;
  }
  if (/^(昨天|前天)/.test(raw)) {
    return range !== 'today';
  }
  const daysAgoMatch = raw.match(/(\d+)\s*天前/);
  if (daysAgoMatch) {
    const days = Number(daysAgoMatch[1]);
    if (range === 'today') return days === 0;
    if (range === 'week') return days <= 7;
    return days <= 30;
  }
  const weeksAgoMatch = raw.match(/(\d+)\s*周前/);
  if (weeksAgoMatch) {
    const weeks = Number(weeksAgoMatch[1]);
    if (range === 'today') return false;
    if (range === 'week') return weeks <= 1;
    return weeks <= 4;
  }
  if (/^上周/.test(raw)) {
    return range === 'month';
  }

  // Parse explicit calendar dates: YYYY-MM-DD / YYYY/MM/DD / ISO-8601 / MM-DD / MM/DD
  let parsedMs: number | null = null;
  if (/\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(raw) || raw.includes('T')) {
    const ts = Date.parse(raw.replace(/\//g, '-'));
    if (!Number.isNaN(ts)) parsedMs = ts;
  } else {
    const mdMatch = raw.match(/^(\d{1,2})[-/](\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (mdMatch) {
      const month = Number(mdMatch[1]) - 1;
      const day = Number(mdMatch[2]);
      const hour = mdMatch[3] ? Number(mdMatch[3]) : 0;
      const min = mdMatch[4] ? Number(mdMatch[4]) : 0;
      const sec = mdMatch[5] ? Number(mdMatch[5]) : 0;
      const candidate = new Date(now.getFullYear(), month, day, hour, min, sec);
      if (candidate.getTime() - now.getTime() > 86_400_000) {
        candidate.setFullYear(now.getFullYear() - 1);
      }
      parsedMs = candidate.getTime();
    }
  }

  if (parsedMs === null) {
    return true;
  }

  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  const dayMs = 86_400_000;
  if (range === 'today') return parsedMs >= startOfToday;
  if (range === 'week') return parsedMs >= startOfToday - 6 * dayMs;
  return parsedMs >= startOfToday - 29 * dayMs;
}

function parseTokenEstimate(raw?: string): number | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/,/g, '');
  const m = cleaned.match(/^([\d.]+)\s*([kKmM])?$/);
  if (!m) return null;
  const num = Number(m[1]);
  if (Number.isNaN(num) || num <= 0) return null;
  const suffix = m[2]?.toLowerCase();
  if (suffix === 'm') return Math.round(num * 1_000_000);
  if (suffix === 'k') return Math.round(num * 1_000);
  return Math.round(num);
}

function computeRecordedSummary(snapshot: WorkspaceSnapshot): {
  count: number;
  recordedCost: number;
  fee: number;
  times: number;
  hasQuotas: boolean;
} {
  const count = snapshot.usageLogs.length;
  const recordedCost = snapshot.usageLogs.reduce((acc, x) => acc + x.cost, 0);
  const hasQuotas = snapshot.quotas.length > 0;
  const fee = snapshot.quotas.reduce((acc, q) => acc + q.fee, 0);
  const times = fee > 0 ? recordedCost / fee : 0;
  return { count, recordedCost, fee, times, hasQuotas };
}

/* ------------------------------------------- Right Panel: Subscription Quota */
export const UsageQuotaRightPanel: React.FC<{ snapshot: WorkspaceSnapshot }> = ({
  snapshot,
}) => {
  const { navigate, toggleRightPanel } = useApp();
  const val = computeRecordedSummary(snapshot);

  return (
    <>
      <RightPanelHeader
        title="订阅额度"
        onClose={() => toggleRightPanel('usage')}
      />
      <div className="right-body scroll col" style={{ gap: 10 }}>
        <div className="card quota value-card">
          <span className="k">{val.hasQuotas ? '实录折合' : '实录用量汇总'}</span>
          <span className="v num">{formatUsd(val.recordedCost)}</span>
          <div className="row" style={{ marginTop: 'auto' }}>
            {val.hasQuotas ? (
              <>
                <span className="muted grow">订阅 {formatUsd(val.fee)} / 月</span>
                <span className="value-x num">{val.times.toFixed(1)} 倍</span>
              </>
            ) : (
              <span className="muted grow num">{val.count} 次请求 · {formatUsd(val.recordedCost)}</span>
            )}
          </div>
          {val.hasQuotas && (
            <Meter
              progress={val.times > 0 ? Math.min(1, 1 / val.times) : 0}
              variant="accent"
            />
          )}
        </div>

        {snapshot.quotas.length === 0 ? (
          <div className="card pad">
            <div className="muted" style={{ fontSize: 13, lineHeight: 1.55 }}>
              暂无订阅额度追踪数据。使用已登录的 Coding Agent 发起对话或会话后，将自动汇总真实用量。
            </div>
          </div>
        ) : (
          snapshot.quotas.map((q) => (
            <div key={q.id} className="card quota" style={{ minHeight: 118 }}>
              <div className="top">
                <span style={{ fontWeight: 600 }} className="grow">
                  {q.name}
                </span>
                <span className="pct num">{Math.round(q.used * 100)}%</span>
              </div>
              <Meter
                progress={q.used}
                variant={q.used > 0.8 ? 'danger' : q.used > 0.6 ? 'warn' : 'accent'}
              />
              <span className="muted">{q.reset}</span>
            </div>
          ))
        )}

        <button
          type="button"
          className="btn block"
          onClick={() => navigate('#/settings/usage/quota')}
        >
          查看额度详情
        </button>
      </div>
    </>
  );
};

/* ------------------------------------------- Shared Usage Sub-Tabs Header */
const UsageSubTabs: React.FC<{
  active: UsageTabId;
  showDevTab: boolean;
  onSelect: (tab: UsageTabId) => void;
}> = ({ active, showDevTab, onSelect }) => (
  <div className="seg head-seg">
    <button
      type="button"
      className={active === 'log' ? 'on' : ''}
      onClick={() => onSelect('log')}
    >
      请求日志
    </button>
    <button
      type="button"
      className={active === 'quota' ? 'on' : ''}
      onClick={() => onSelect('quota')}
    >
      订阅额度
    </button>
    {(showDevTab || active === 'dev') && (
      <button
        type="button"
        className={active === 'dev' ? 'on' : ''}
        onClick={() => onSelect('dev')}
      >
        开发者指标
      </button>
    )}
  </div>
);

/* ----------------------------------------------------------- Usage View */
// Module-level filter state so clicking a model row in Quota jumps smoothly to Log filtered to that model
let sharedUsageRange: UsageRangeId = 'today';
let sharedUsageModel = 'all';

export const UsageView: React.FC<UsageViewProps> = ({ snapshot, tab }) => {
  const {
    canBack,
    goBack,
    navigate,
    openMenu,
    openModal,
    dispatchAction,
    showToast,
    rightPanel,
    toggleRightPanel,
    vendors,
    models,
    getModelName,
    setMobileListOpen,
    mobileListOpen,
  } = useApp();

  const activeTab: UsageTabId =
    tab === 'quota' || tab === 'dev' ? tab : 'log';

  const [range, setRangeState] = useState<UsageRangeId>(sharedUsageRange);
  const [modelFilter, setModelFilterState] = useState<string>(sharedUsageModel);
  const [openReqId, setOpenReqId] = useState<string | null>(null);
  const [localDevMetrics, setLocalDevMetrics] = useState<boolean | null>(null);

  const showDevMetrics = localDevMetrics ?? snapshot.settings.showDevMetrics;

  const setRange = (next: UsageRangeId) => {
    sharedUsageRange = next;
    setRangeState(next);
  };

  const setModelFilter = (next: string) => {
    sharedUsageModel = next;
    setModelFilterState(next);
    setOpenReqId(null);
  };

  const setDevMetricsVisible = async (visible: boolean) => {
    setLocalDevMetrics(visible);
    await dispatchAction('settings.update', { showDevMetrics: visible });
  };

  const sessionTitle = (sid: string) =>
    snapshot.sessions.find((s) => s.id === sid)?.title ?? sid;

  const openRangeMenu = (el: HTMLElement) => {
    openMenu('usageRange', el, undefined, (close) => (
      <>
        {(Object.entries(RANGE_LABELS) as Array<[UsageRangeId, string]>).map(
          ([k, label]) => (
            <PopoverMenuItem
              key={k}
              label={label}
              checked={range === k}
              onClick={() => {
                close();
                setRange(k);
              }}
            />
          ),
        )}
      </>
    ));
  };

  const openModelFilterMenu = (el: HTMLElement) => {
    openMenu('usageModel', el, undefined, (close) => (
      <VendorModelPicker
        value={modelFilter}
        vendors={vendors}
        models={models}
        showAllOption
        allOptionLabel="全部模型"
        onSelect={(m) => {
          close();
          setModelFilter(m);
        }}
      />
    ));
  };

  const rangeFilteredLogs = useMemo(
    () => snapshot.usageLogs.filter((x) => matchesUsageRange(x.time, range)),
    [snapshot.usageLogs, range],
  );

  const filteredLogs = useMemo(() => {
    return rangeFilteredLogs.filter(
      (x) => modelFilter === 'all' || x.model === modelFilter,
    );
  }, [rangeFilteredLogs, modelFilter]);

  const modelStatsRows = useMemo(() => {
    const modelIds = Array.from(
      new Set([
        ...snapshot.models.map((m) => m.id),
        ...rangeFilteredLogs.map((x) => x.model),
      ]),
    );
    return modelIds
      .map((modelId) => {
        const all = rangeFilteredLogs.filter((x) => x.model === modelId);
        if (all.length === 0) return null;
        const ok = all.filter((x) => x.ok);
        const avg = (fn: (x: UsageRequestLog) => number) =>
          ok.reduce((acc, x) => acc + fn(x), 0) / Math.max(1, ok.length);
        const inTok = ok.reduce((acc, x) => acc + x.input, 0);
        const cacheTok = ok.reduce((acc, x) => acc + x.cache, 0);
        const modelDef = snapshot.models.find((m) => m.id === modelId);
        return {
          model: modelDef ?? { id: modelId, name: getModelName(modelId) },
          count: all.length,
          ttft: avg((x) => x.ttft),
          tps: avg((x) => x.tps),
          hit: inTok > 0 ? cacheTok / inTok : 0,
          okRate: ok.length / all.length,
          perReq: avg((x) => x.cost),
          totalCost: ok.reduce((acc, x) => acc + x.cost, 0),
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null)
      .sort((a, b) => b.count - a.count);
  }, [snapshot.models, rangeFilteredLogs, getModelName]);

  const navTab = (next: UsageTabId) => navigate(`#/settings/usage/${next}`);

  /* ---------------- Tab 1: Request Log ---------------- */
  if (activeTab === 'log') {
    const sumField = (key: 'input' | 'cache' | 'output' | 'cost') =>
      filteredLogs.reduce((acc, x) => acc + x[key], 0);
    const fmtBigTokens = (raw: number) => {
      if (raw >= 1e6) return `${(raw / 1e6).toFixed(1)}M`;
      if (raw >= 1000) return `${(raw / 1000).toFixed(1)}K`;
      return String(Math.round(raw));
    };

    return (
      <>
        <MainHeader
          showBack={canBack}
          onBack={() => goBack()}
          showMobileListToggle
          onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
          left={
            <UsageSubTabs
              active="log"
              showDevTab={showDevMetrics}
              onSelect={navTab}
            />
          }
          right={
            <>
              <SelectButton
                boxed
                label={RANGE_LABELS[range]}
                onClick={(e) => openRangeMenu(e.currentTarget)}
              />
              <SelectButton
                boxed
                label={modelFilter === 'all' ? '全部模型' : getModelName(modelFilter)}
                onClick={(e) => openModelFilterMenu(e.currentTarget)}
              />
              {!showDevMetrics && (
                <button
                  type="button"
                  className="btn ghost"
                  data-tip="显示开发者指标"
                  onClick={() => {
                    void setDevMetricsVisible(true);
                    navTab('dev');
                  }}
                >
                  <Icon name="gauge" size="sm" />
                  开发者指标
                </button>
              )}
              <button
                type="button"
                className="icon-btn"
                data-tip="导出 CSV"
                onClick={() => {
                  const csvCell = (val: string | number) => {
                    const s = String(val ?? '');
                    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
                  };
                  const header = [
                    '请求ID',
                    '时间',
                    '会话',
                    '模型',
                    '输入Token',
                    '缓存读Token',
                    '输出Token',
                    '首字延迟(s)',
                    '输出速度(tok/s)',
                    '折合美元',
                    '状态',
                    '错误信息',
                  ];
                  const csvRows = [
                    header.map(csvCell).join(','),
                    ...filteredLogs.map((x) =>
                      [
                        x.id,
                        x.time,
                        sessionTitle(x.session),
                        getModelName(x.model),
                        x.input,
                        x.cache,
                        x.output,
                        x.ttft ? x.ttft.toFixed(2) : '',
                        x.tps ? Math.round(x.tps) : '',
                        x.ok ? x.cost.toFixed(4) : '',
                        x.ok ? '200' : '429',
                        x.err || '',
                      ]
                        .map(csvCell)
                        .join(','),
                    ),
                  ];
                  const blob = new Blob([`\uFEFF${csvRows.join('\r\n')}`], {
                    type: 'text/csv;charset=utf-8;',
                  });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = 'dynamicode-usage.csv';
                  document.body.appendChild(a);
                  a.click();
                  document.body.removeChild(a);
                  URL.revokeObjectURL(url);
                  showToast(`已导出 ${filteredLogs.length} 条请求为 dynamicode-usage.csv`);
                }}
              >
                <Icon name="download" />
              </button>
              <PanelToggleBtn
                open={Boolean(rightPanel.usage)}
                onToggle={() => toggleRightPanel('usage')}
              />
            </>
          }
        />

        <div className="main-body scroll" data-scroll="usage-log">
          <div className="page" style={{ maxWidth: 'none', paddingTop: 0 }}>
            <div className="grid c5" style={{ marginBottom: 16 }}>
              <div className="card stat" style={{ minHeight: 96 }}>
                <span className="k">请求</span>
                <span className="v num">
                  {filteredLogs.length.toLocaleString()}
                </span>
              </div>
              <div className="card stat" style={{ minHeight: 96 }}>
                <span className="k">输入</span>
                <span className="v num">{fmtBigTokens(sumField('input'))}</span>
              </div>
              <div className="card stat" style={{ minHeight: 96 }}>
                <span className="k">缓存读</span>
                <span className="v num">{fmtBigTokens(sumField('cache'))}</span>
              </div>
              <div className="card stat" style={{ minHeight: 96 }}>
                <span className="k">输出</span>
                <span className="v num">{fmtBigTokens(sumField('output'))}</span>
              </div>
              <div className="card stat money" style={{ minHeight: 96 }}>
                <span className="k">折合美元</span>
                <span className="v num">
                  {formatUsd(sumField('cost'))}
                </span>
              </div>
            </div>

            <div className="table-scroll">
              <table className="table req-table">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>会话</th>
                    <th>模型</th>
                    <th className="r-al">输入</th>
                    <th className="r-al">缓存读</th>
                    <th className="r-al">输出</th>
                    <th className="r-al">首字延迟</th>
                    <th className="r-al">输出速度</th>
                    <th className="r-al">折合</th>
                    <th className="r-al">状态</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredLogs.length === 0 ? (
                    <tr>
                      <td colSpan={10}>
                        <div className="empty">
                          {snapshot.usageLogs.length === 0 ? (
                            <>
                              <div className="serif">还没有请求记录</div>
                              <p>开始对话或运行会话后，每次模型请求的用量、延迟与折合费用会记录在这里。</p>
                            </>
                          ) : (
                            '没有符合条件的请求'
                          )}
                        </div>
                      </td>
                    </tr>
                  ) : (
                    filteredLogs.map((x) => {
                      const isOpen = openReqId === x.id;
                      const hitPct =
                        x.input > 0 ? `${Math.round((x.cache / x.input) * 100)}%` : '—';
                      const p = snapshot.modelPrices[x.model];
                      const costSplit = p
                        ? `输入 ${formatUsd(((x.input - x.cache) * p.inputPerM) / 1e6)} · 缓存 ${formatUsd((x.cache * p.cacheReadPerM) / 1e6)} · 输出 ${formatUsd((x.output * p.outputPerM) / 1e6)}`
                        : '—';
                      return (
                        <React.Fragment key={x.id}>
                          <tr
                            className={isOpen ? 'open' : ''}
                            onClick={() => setOpenReqId(isOpen ? null : x.id)}
                          >
                            <td className="num muted">{x.time}</td>
                            <td>
                              <span
                                className="ellipsis"
                                style={{
                                  maxWidth: 150,
                                  display: 'inline-block',
                                  verticalAlign: 'middle',
                                }}
                              >
                                {sessionTitle(x.session)}
                              </span>
                            </td>
                            <td>{getModelName(x.model)}</td>
                            <td className="r-al num">{formatKCount(x.input)}</td>
                            <td className="r-al num">{formatKCount(x.cache)}</td>
                            <td className="r-al num">{formatKCount(x.output)}</td>
                            <td className="r-al num">{formatSec(x.ttft)}</td>
                            <td className="r-al num">{formatTps(x.tps)}</td>
                            <td className="r-al num">
                              {x.ok ? formatUsd(x.cost) : '—'}
                            </td>
                            <td className="r-al">
                              <span
                                className={`status ${x.ok ? 'st-done' : 'st-fail'}`}
                                style={{ justifyContent: 'flex-end' }}
                              >
                                <span className="d" />
                                {x.ok ? '200' : '429'}
                              </span>
                            </td>
                          </tr>
                          {isOpen && (
                            <tr className="detail">
                              <td colSpan={10}>
                                {x.ok ? (
                                  <div className="req-detail">
                                    <div className="card">
                                      <div className="muted">缓存命中率</div>
                                      <div style={{ fontSize: 16, marginTop: 2 }} className="num">
                                        {hitPct}
                                      </div>
                                    </div>
                                    <div className="card">
                                      <div className="muted">总耗时</div>
                                      <div style={{ fontSize: 16, marginTop: 2 }} className="num">
                                        {formatSec(x.dur)}
                                      </div>
                                    </div>
                                    <div className="card">
                                      <div className="muted">费用拆分</div>
                                      <div style={{ fontSize: 14, marginTop: 4 }}>
                                        {costSplit}
                                      </div>
                                    </div>
                                    <div className="card">
                                      <div className="muted">请求 ID</div>
                                      <div
                                        style={{ fontSize: 15, marginTop: 2 }}
                                        className="mono"
                                      >
                                        {x.id}
                                      </div>
                                    </div>
                                  </div>
                                ) : (
                                  <div
                                    className="card row"
                                    style={{ padding: '12px 14px', color: 'var(--danger)' }}
                                  >
                                    <Icon name="alert" size="sm" />
                                    {x.err || '请求失败'}
                                  </div>
                                )}
                                <div className="row" style={{ marginTop: 10 }}>
                                  <button
                                    type="button"
                                    className="btn"
                                    onClick={() =>
                                      navigate(`#/sessions/${encodeURIComponent(x.session)}`)
                                    }
                                  >
                                    <Icon name="sessions" size="sm" />
                                    打开会话
                                  </button>
                                  <button
                                    type="button"
                                    className="btn ghost"
                                    onClick={() => {
                                      navigator.clipboard?.writeText(x.id).catch(() => {});
                                      showToast(`已复制 ${x.id}`);
                                    }}
                                  >
                                    <Icon name="copy" size="sm" />
                                    复制请求 ID
                                  </button>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </>
    );
  }

  /* ---------------- Tab 2: Subscription Quota ---------------- */
  if (activeTab === 'quota') {
    const val = computeRecordedSummary(snapshot);
    const maxTtft = Math.max(0.01, ...modelStatsRows.map((r) => r.ttft));
    const maxTps = Math.max(1, ...modelStatsRows.map((r) => r.tps));
    const hourly = snapshot.hourlyTokensK;
    const hourlyMax = Math.max(35, ...hourly);
    const hourlyTotal = hourly.reduce((a, b) => a + b, 0);
    const currentHour = new Date().getHours();

    return (
      <>
        <MainHeader
          showBack={canBack}
          onBack={() => goBack()}
          showMobileListToggle
          onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
          left={
            <UsageSubTabs
              active="quota"
              showDevTab={showDevMetrics}
              onSelect={navTab}
            />
          }
          right={
            <>
              {!showDevMetrics && (
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => {
                    void setDevMetricsVisible(true);
                    navTab('dev');
                  }}
                >
                  <Icon name="gauge" size="sm" />
                  开发者指标
                </button>
              )}
              <button
                type="button"
                className="btn"
                onClick={() => navigate('#/settings/account')}
              >
                <Icon name="settings" size="sm" />
                管理 Coding Agent
              </button>
            </>
          }
        />

        <div className="main-body scroll">
          <div className="page" style={{ paddingTop: 0 }}>
            {snapshot.quotas.length === 0 ? (
              <div className="card pad" style={{ marginBottom: 16 }}>
                <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
                  <div className="col grow" style={{ gap: 4 }}>
                    <span className="muted" style={{ fontSize: 13 }}>
                      实录用量汇总
                    </span>
                    <span className="serif num" style={{ fontSize: 28, fontWeight: 600 }}>
                      {val.count.toLocaleString()} 次请求 · {formatUsd(val.recordedCost)}
                    </span>
                    <span className="muted" style={{ fontSize: 13 }}>
                      当前无预填假额度。通过已登录的 Coding Agent 运行真实会话后，请求计数、Token 与折合费用会实时记录在此。
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => navigate('#/settings/account')}
                  >
                    查看 Coding Agent
                  </button>
                </div>
              </div>
            ) : (
              <div className="grid c4">
                <div className="card quota value-card" style={{ minHeight: 190 }}>
                  <span className="k">实录折合</span>
                  <span className="v num">{formatUsd(val.recordedCost)}</span>
                  <div className="row" style={{ marginTop: 'auto' }}>
                    <span className="muted grow">订阅 {formatUsd(val.fee)} / 月</span>
                    <span className="value-x num">{val.times.toFixed(1)} 倍</span>
                  </div>
                  <Meter
                    progress={val.times > 0 ? Math.min(1, 1 / val.times) : 0}
                    variant="accent"
                  />
                </div>

                {snapshot.quotas.map((q) => (
                  <div key={q.id} className="card quota" style={{ minHeight: 190 }}>
                    <div className="top">
                      <span style={{ fontWeight: 600 }} className="grow">
                        {q.name}
                      </span>
                      <StatusBadge
                        status={q.used > 0.6 ? 'wait' : 'done'}
                        label={q.used > 0.6 ? '用得较快' : '充足'}
                      />
                    </div>
                    <div className="row" style={{ alignItems: 'baseline' }}>
                      <span className="pct num">{Math.round(q.used * 100)}%</span>
                      <span className="muted">5 小时窗口</span>
                    </div>
                    <Meter
                      progress={q.used}
                      variant={q.used > 0.6 ? 'warn' : 'accent'}
                    />
                    <div className="row" style={{ marginTop: 6 }}>
                      <span className="muted grow">本周</span>
                      <span className="num">{Math.round(q.week * 100)}%</span>
                    </div>
                    <Meter progress={q.week} />
                    <span className="muted" style={{ marginTop: 'auto' }}>
                      {q.reset}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* 各模型表现 */}
            <div className="section">
              <div className="section-head">
                <span className="section-title">各模型表现</span>
                <div className="grow" />
                <SelectButton
                  boxed
                  label={RANGE_LABELS[range]}
                  onClick={(e) => openRangeMenu(e.currentTarget)}
                />
              </div>
              <div className="table-scroll">
                <table className="table model-table">
                  <thead>
                    <tr>
                      <th>模型</th>
                      <th className="r-al">请求</th>
                      <th>平均首字延迟</th>
                      <th>平均输出速度</th>
                      <th className="r-al">缓存命中</th>
                      <th className="r-al">成功率</th>
                      <th className="r-al">每次请求</th>
                      <th className="r-al">折合</th>
                    </tr>
                  </thead>
                  <tbody>
                    {modelStatsRows.length === 0 ? (
                      <tr>
                        <td colSpan={8}>
                          <div className="empty">暂无请求数据</div>
                        </td>
                      </tr>
                    ) : (
                      modelStatsRows.map((r) => (
                        <tr
                          key={r.model.id}
                          onClick={() => {
                            setModelFilter(r.model.id);
                            navTab('log');
                          }}
                        >
                          <td>
                            <b style={{ fontWeight: 500 }}>{r.model.name}</b>
                          </td>
                          <td className="r-al num">{r.count.toLocaleString()}</td>
                          <td>
                            <span className="mcell">
                              <span className="num">{formatSec(r.ttft)}</span>
                              <span className="mbar">
                                <i
                                  style={{
                                    width: `${Math.round((r.ttft / maxTtft) * 100)}%`,
                                  }}
                                />
                              </span>
                            </span>
                          </td>
                          <td>
                            <span className="mcell">
                              <span className="num">{formatTps(r.tps)}</span>
                              <span className="mbar">
                                <i
                                  style={{
                                    width: `${Math.round((r.tps / maxTps) * 100)}%`,
                                  }}
                                />
                              </span>
                            </span>
                          </td>
                          <td className="r-al num">{Math.round(r.hit * 100)}%</td>
                          <td className="r-al num">{(r.okRate * 100).toFixed(1)}%</td>
                          <td className="r-al num">{formatUsd(r.perReq)}</td>
                          <td className="r-al num">{formatUsd(r.totalCost)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* 每小时柱状图 */}
            <div className="section">
              <div className="section-head">
                <span className="section-title">今天每小时的 Tokens</span>
                <span className="muted num">合计 {hourlyTotal.toFixed(1)}K</span>
              </div>
              <div className="card" style={{ padding: '28px 20px 14px' }}>
                <div className="chart">
                  {[10, 20, 30].map((v) => (
                    <div
                      key={v}
                      className="grid-l"
                      style={{ bottom: 26 + (v / hourlyMax) * 154 }}
                    >
                      <span>{v}K</span>
                    </div>
                  ))}
                  {hourly.map((v, h) => {
                    const isFuture = h > currentHour && v === 0;
                    const height = isFuture
                      ? 2
                      : Math.max(2, Math.round((v / hourlyMax) * 154));
                    return (
                      <div
                        key={h}
                        className={`bar ${isFuture ? 'dim' : ''}`}
                        data-tip={`${String(h).padStart(2, '0')}:00 · ${isFuture ? '还没到' : `${v}K tokens`}`}
                      >
                        <i style={{ height }} />
                      </div>
                    );
                  })}
                  <div className="axis">
                    <span>00:00</span>
                    <span>06:00</span>
                    <span>12:00</span>
                    <span>18:00</span>
                    <span>23:00</span>
                  </div>
                </div>
              </div>
            </div>

            {/* 额度提醒 */}
            <div className="section">
              <div className="section-head">
                <span className="section-title">额度提醒</span>
              </div>
              <div className="rows">
                <div className="r">
                  <span className="lbl">用到 80% 时提醒我</span>
                  <ToggleSwitch
                    checked={snapshot.settings.quota.warn}
                    ariaLabel="用到 80% 时提醒我"
                    onChange={(next) =>
                      void dispatchAction('settings.update', { quota: { warn: next } })
                    }
                  />
                </div>
                <div className="r">
                  <span className="lbl">用完时暂停新任务，不自动换模型</span>
                  <ToggleSwitch
                    checked={snapshot.settings.quota.pause}
                    ariaLabel="用完时暂停新任务"
                    onChange={(next) =>
                      void dispatchAction('settings.update', { quota: { pause: next } })
                    }
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </>
    );
  }

  /* ---------------- Tab 3: Developer Metrics (hidden by default) ---------------- */
  if (!showDevMetrics) {
    return (
      <>
        <MainHeader
          showBack={canBack}
          onBack={() => goBack()}
          showMobileListToggle
          onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
          left={
            <UsageSubTabs
              active="dev"
              showDevTab={false}
              onSelect={navTab}
            />
          }
        />
        <div className="main-body">
          <div className="empty" style={{ paddingTop: '18vh' }}>
            <div className="serif" style={{ fontSize: 24 }}>
              开发者指标已隐藏
            </div>
            <p>交接切换成本、缓存驱逐开销、约束遵循率与重复失败率只在排查时有用。</p>
            <button
              type="button"
              className="btn primary"
              onClick={() => void setDevMetricsVisible(true)}
            >
              显示开发者指标
            </button>
          </div>
        </div>
      </>
    );
  }

  const totalOkCost = rangeFilteredLogs
    .filter((x) => x.ok)
    .reduce((acc, x) => acc + x.cost, 0);

  const sessionMap = new Map<
    string,
    { id: string; title: string; model: string; input: number; cache: number; cost: number }
  >();
  for (const log of rangeFilteredLogs) {
    if (!log.ok) continue;
    const prev = sessionMap.get(log.session);
    if (prev) {
      prev.input += log.input;
      prev.cache += log.cache;
      prev.cost += log.cost;
    } else {
      sessionMap.set(log.session, {
        id: log.session,
        title: sessionTitle(log.session),
        model: getModelName(log.model),
        input: log.input,
        cache: log.cache,
        cost: log.cost,
      });
    }
  }

  const handoffList = Object.values(snapshot.handoffs);
  const sessMetrics = Array.from(sessionMap.values())
    .sort((a, b) => b.cost - a.cost)
    .map((s) => {
      const hitPct = s.input > 0 ? `${Math.round((s.cache / s.input) * 100)}%` : '—';
      const sharePct =
        totalOkCost > 0 ? `${Math.round((s.cost / totalOkCost) * 100)}%` : '—';
      const handoffCount =
        s.id === 'main'
          ? '—'
          : String(
              handoffList.filter((h) => {
                const sessObj = snapshot.sessions.find((x) => x.id === s.id);
                return sessObj?.thread && h.taskId === sessObj.thread;
              }).length,
            );
      return [s.title, s.model, hitPct, sharePct, handoffCount];
    });

  // Compute real handoff token average from actual HandoffPacket entries
  const measuredHandoffTokens = handoffList
    .map((pkt) => parseTokenEstimate(pkt.tokensEstimate))
    .filter((n): n is number => n !== null);
  const avgHandoffTokens =
    measuredHandoffTokens.length > 0
      ? Math.round(
          measuredHandoffTokens.reduce((a, b) => a + b, 0) /
            measuredHandoffTokens.length,
        )
      : null;

  // Compute real cache eviction cold-start cost across observed in-session model switches
  const switchColdCosts: number[] = [];
  const lastModelBySession = new Map<string, string>();
  for (let i = rangeFilteredLogs.length - 1; i >= 0; i -= 1) {
    const log = rangeFilteredLogs[i];
    if (!log.ok) continue;
    const prevModel = lastModelBySession.get(log.session);
    if (prevModel && prevModel !== log.model) {
      const price = snapshot.modelPrices[log.model];
      const uncached = Math.max(0, log.input - log.cache);
      if (price && uncached > 0) {
        switchColdCosts.push((uncached / 1_000_000) * price.inputPerM);
      }
    }
    lastModelBySession.set(log.session, log.model);
  }
  const avgSwitchColdCost =
    switchColdCosts.length > 0
      ? switchColdCosts.reduce((a, b) => a + b, 0) / switchColdCosts.length
      : null;

  const totalLockedDecisions = handoffList.reduce(
    (acc, pkt) => acc + pkt.lockedDecisions.length,
    0,
  );
  const totalFailedAttempts = handoffList.reduce(
    (acc, pkt) => acc + pkt.failedAttempts.length,
    0,
  );

  const handoffRows = handoffList.map((pkt) => {
    const matchingSess = snapshot.sessions.find((x) => x.thread === pkt.taskId);
    const sessTotals = matchingSess ? sessionMap.get(matchingSess.id) : undefined;
    const pktTokens = parseTokenEstimate(pkt.tokensEstimate);
    let diffText = '—';
    if (sessTotals && sessTotals.input > 0 && pktTokens !== null && sessTotals.input > pktTokens) {
      const savedPct = Math.round((1 - pktTokens / sessTotals.input) * 100);
      if (savedPct > 0) diffText = `−${savedPct}%`;
    }
    return {
      time: pkt.taskId,
      label:
        pkt.fromModel && pkt.toModel
          ? `${getModelName(pkt.fromModel)} → ${getModelName(pkt.toModel)}`
          : pkt.header,
      mode: '交接包',
      inject: pkt.tokensEstimate || '—',
      diff: diffText,
      taskId: pkt.taskId,
    };
  });

  return (
    <>
      <MainHeader
        showBack={canBack}
        onBack={() => goBack()}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={
          <UsageSubTabs
            active="dev"
            showDevTab={true}
            onSelect={navTab}
          />
        }
        right={
          <>
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                void setDevMetricsVisible(false);
                navTab('log');
              }}
            >
              隐藏开发者指标
            </button>
            <SelectButton
              boxed
              label={RANGE_LABELS[range]}
              onClick={(e) => openRangeMenu(e.currentTarget)}
            />
          </>
        }
      />

      <div className="main-body scroll">
        <div className="page" style={{ maxWidth: 'none', paddingTop: 0 }}>
          <div className="grid c4">
            <div className="card stat" style={{ minHeight: 96 }}>
              <span className="k">单次交接成本</span>
              <span className="v num">
                {avgHandoffTokens !== null ? formatKCount(avgHandoffTokens) : '—'}
              </span>
              <span className="d">
                {avgHandoffTokens !== null
                  ? `基于 ${measuredHandoffTokens.length} 次交接包实测平均注入`
                  : '暂无交接记录'}
              </span>
            </div>
            <div className="card stat" style={{ minHeight: 96 }}>
              <span className="k">缓存驱逐开销</span>
              <span className="v num">
                {avgSwitchColdCost !== null ? `+${formatUsd(avgSwitchColdCost)}` : '—'}
              </span>
              <span className="d">
                {avgSwitchColdCost !== null
                  ? `基于 ${switchColdCosts.length} 次会话内模型切换实测`
                  : '暂无切换数据'}
              </span>
            </div>
            <div className="card stat" style={{ minHeight: 96 }}>
              <span className="k">约束遵循率</span>
              <span className="v num">—</span>
              <span className="d">
                {totalLockedDecisions > 0
                  ? `已记录 ${totalLockedDecisions} 条锁定决策（暂无自动违背校验）`
                  : '暂无统计'}
              </span>
            </div>
            <div className="card stat" style={{ minHeight: 96 }}>
              <span className="k">重复失败率</span>
              <span className="v num">—</span>
              <span className="d">
                {totalFailedAttempts > 0
                  ? `已记录 ${totalFailedAttempts} 条失败尝试（暂无重复踩坑统计）`
                  : '暂无统计'}
              </span>
            </div>
          </div>

          <div className="section">
            <div className="section-head">
              <span className="section-title">各会话缓存与交接</span>
            </div>
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>会话</th>
                    <th>模型</th>
                    <th className="r-al">缓存命中</th>
                    <th className="r-al">额度占比</th>
                    <th className="r-al">交接次数</th>
                  </tr>
                </thead>
                <tbody>
                  {sessMetrics.length === 0 ? (
                    <tr>
                      <td colSpan={5}>
                        <div className="empty">暂无会话用量记录</div>
                      </td>
                    </tr>
                  ) : (
                    sessMetrics.map((row) => (
                      <tr key={row[0]}>
                        <td>{row[0]}</td>
                        <td>{row[1]}</td>
                        <td className="r-al num">{row[2]}</td>
                        <td className="r-al num">{row[3]}</td>
                        <td className="r-al num">{row[4]}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="section">
            <div className="section-head">
              <span className="section-title">模型交接记录</span>
            </div>
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>线程</th>
                    <th>交接</th>
                    <th>方式</th>
                    <th className="r-al">注入</th>
                    <th className="r-al">比全量重放</th>
                  </tr>
                </thead>
                <tbody>
                  {handoffRows.length === 0 ? (
                    <tr>
                      <td colSpan={5}>
                        <div className="empty">暂无模型交接记录</div>
                      </td>
                    </tr>
                  ) : (
                    handoffRows.map((row) => (
                      <tr
                        key={`${row.time}-${row.label}`}
                        onClick={() => openModal('handoff', { id: row.taskId })}
                      >
                        <td className="muted mono">{row.time}</td>
                        <td>{row.label}</td>
                        <td>{row.mode}</td>
                        <td className="r-al num">{row.inject}</td>
                        <td className="r-al num">{row.diff}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};
