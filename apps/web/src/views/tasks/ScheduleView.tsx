import React, { useEffect, useState } from 'react';
import type {
  ReasoningEffort,
  ScheduleFreq,
  ScheduleItem,
  ScheduleNotify,
  ScheduleRunStatus,
  ScheduleUntil,
  WorkspaceSnapshot,
} from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import {
  EFFORT_LABELS,
  EffortPicker,
  MainHeader,
  PopoverMenuItem,
  SelectButton,
  StatusBadge,
  ToggleSwitch,
  VendorModelPicker,
} from '../../components/Primitives';
import { useApp } from '../../store/AppContext';
import {
  EVERY_OPTIONS,
  everyText,
  FREQ_OPTIONS,
  freqText,
  nextRunText,
  NOTIFY_OPTIONS,
  optLabel,
  TIME_OPTIONS,
  UNTIL_OPTIONS,
  useElapsedText,
  WEEK_DAYS,
} from './shared';

const RunStatusIcon: React.FC<{ st: ScheduleRunStatus }> = ({ st }) => {
  if (st === 'run') return <span className="spinner" />;
  return (
    <Icon
      name={st === 'ok' ? 'okCircle' : st === 'fail' ? 'xCircle' : 'minus'}
      size="xs"
    />
  );
};

/* ---------------------------------------------------------- Schedule List */
export interface ScheduleListViewProps {
  snapshot: WorkspaceSnapshot;
}

export const ScheduleListView: React.FC<ScheduleListViewProps> = ({ snapshot }) => {
  const {
    navigate,
    openModal,
    dispatchAction,
    showToast,
    mobileListOpen,
    setMobileListOpen,
  } = useApp();

  const activeList = snapshot.schedules.filter((s) => s.on);
  const pausedList = snapshot.schedules.filter((s) => !s.on);

  const chName = (id: string) =>
    snapshot.channels.find((c) => c.id === id)?.name ?? '主 Bot';

  const toggleSchedule = async (sc: ScheduleItem) => {
    const nextOn = !sc.on;
    const res = await dispatchAction('schedule.update', { id: sc.id, on: nextOn });
    if (res.ok && !res.toast) {
      const preview = { ...sc, on: nextOn };
      showToast(
        nextOn ? `「${sc.name}」已启用，下次 ${nextRunText(preview)}` : `「${sc.name}」已暂停`,
      );
    }
  };

  const renderRow = (sc: ScheduleItem) => {
    const last = sc.runs[0];
    return (
      <div
        key={sc.id}
        className={`r click sc-row ${sc.on ? '' : 'off'}`}
        onClick={() => navigate(`#/tasks/schedule/${encodeURIComponent(sc.id)}`)}
      >
        <div className="tile" style={{ width: 34, height: 34 }}>
          <Icon name="clock" size="sm" />
        </div>
        <div className="col grow" style={{ gap: 2, minWidth: 0 }}>
          <div className="row" style={{ gap: 6 }}>
            <span className="ellipsis" style={{ fontWeight: 600, color: 'var(--text-0)' }}>
              {sc.name}
            </span>
            {sc.effort && (
              <span
                className="tag"
                style={{ height: 20, fontSize: 11.5, padding: '0 6px' }}
                data-tip={`思考深度：${EFFORT_LABELS[sc.effort] ?? sc.effort}`}
              >
                {EFFORT_LABELS[sc.effort] ?? sc.effort}
              </span>
            )}
          </div>
          <span className="muted ellipsis">
            {freqText(sc)} · {chName(sc.channel)}
          </span>
        </div>
        <div className="col sc-meta">
          <span className="muted">
            {sc.on ? '下次 ' : ''}
            {nextRunText(sc)}
          </span>
          {last ? (
            <span className={`sc-last ${last.st}`}>
              <RunStatusIcon st={last.st} />
              {last.time}
            </span>
          ) : (
            <span className="muted">还没运行过</span>
          )}
        </div>
        <div onClick={(e) => e.stopPropagation()}>
          <ToggleSwitch
            checked={sc.on}
            ariaLabel={`启用 ${sc.name}`}
            onChange={() => void toggleSchedule(sc)}
          />
        </div>
      </div>
    );
  };

  return (
    <>
      <MainHeader
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={<span className="head-title">定时任务</span>}
        right={
          <button
            type="button"
            className="btn"
            onClick={() => openModal('newSchedule')}
          >
            <Icon name="plus" size="sm" />
            新建定时任务
          </button>
        }
      />
      <div className="main-body scroll">
        <div className="page narrow" style={{ paddingTop: 4 }}>
          {activeList.length > 0 && (
            <div className="section">
              <div className="section-head">
                <span className="section-title">运行中</span>
                <span className="muted">{activeList.length}</span>
              </div>
              <div className="rows">{activeList.map(renderRow)}</div>
            </div>
          )}

          {pausedList.length > 0 && (
            <div className="section">
              <div className="section-head">
                <span className="section-title">已暂停</span>
                <span className="muted">{pausedList.length}</span>
              </div>
              <div className="rows">{pausedList.map(renderRow)}</div>
            </div>
          )}

          {snapshot.schedules.length === 0 && (
            <div className="empty" style={{ paddingTop: '14vh' }}>
              <div className="serif">还没有定时任务</div>
              <p>设定按时间自动运行的任务，或直接对主 Bot 说「每天早上 9 点…」也能建。</p>
              <button
                type="button"
                className="btn primary"
                onClick={() => openModal('newSchedule')}
              >
                <Icon name="plus" size="sm" />
                新建定时任务
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );
};

/* -------------------------------------------------------- Schedule Detail */
export interface ScheduleDetailViewProps {
  schedule: ScheduleItem;
  snapshot: WorkspaceSnapshot;
}

interface ScheduleRunUiState {
  phase: 'idle' | 'running' | 'started' | 'error';
  sessionId?: string;
  threadId?: string;
  error?: string;
}

export const ScheduleDetailView: React.FC<ScheduleDetailViewProps> = ({
  schedule: sc,
  snapshot,
}) => {
  const {
    navigate,
    goBack,
    openMenu,
    openModal,
    dispatchAction,
    showToast,
    vendors,
    models,
    getModelName,
    mobileListOpen,
    setMobileListOpen,
  } = useApp();

  const [prompt, setPrompt] = useState(sc.prompt);
  const [runState, setRunState] = useState<ScheduleRunUiState>({ phase: 'idle' });
  const runElapsed = useElapsedText(runState.phase === 'running');

  useEffect(() => {
    setPrompt(sc.prompt);
    setRunState({ phase: 'idle' });
  }, [sc.id, sc.prompt]);

  const channel =
    snapshot.channels.find((c) => c.id === sc.channel) ??
    snapshot.channels.find((c) => c.id === 'main') ?? { id: sc.channel, name: '主 Bot' };

  const linkedThread = sc.thread
    ? snapshot.threads.find((t) => t.id === sc.thread)
    : undefined;

  const updateField = (patch: Partial<ScheduleItem>) => {
    void dispatchAction('schedule.update', { id: sc.id, ...patch });
  };

  const openFreqMenu = (el: HTMLElement) => {
    openMenu('scFreq', el, { id: sc.id }, (close) => (
      <>
        {FREQ_OPTIONS.map(([val, label]) => (
          <PopoverMenuItem
            key={val}
            label={label}
            checked={sc.freq === val}
            onClick={() => {
              close();
              const patch: Partial<ScheduleItem> = { freq: val as ScheduleFreq };
              if (val === 'every') {
                patch.every = sc.every || '1h';
                patch.time = '';
              } else {
                patch.time = sc.time || '09:00';
                if (val === 'weekly') patch.day = sc.day || '一';
              }
              updateField(patch);
            }}
          />
        ))}
      </>
    ));
  };

  const openEveryMenu = (el: HTMLElement) => {
    openMenu('scEvery', el, { id: sc.id }, (close) => (
      <>
        {EVERY_OPTIONS.map(([val, label]) => (
          <PopoverMenuItem
            key={val}
            label={label}
            checked={sc.every === val}
            onClick={() => {
              close();
              updateField({ every: val });
            }}
          />
        ))}
      </>
    ));
  };

  const openDayMenu = (el: HTMLElement) => {
    openMenu('scDay', el, { id: sc.id }, (close) => (
      <>
        {WEEK_DAYS.map((d) => (
          <PopoverMenuItem
            key={d}
            label={`周${d}`}
            checked={sc.day === d}
            onClick={() => {
              close();
              updateField({ day: d });
            }}
          />
        ))}
      </>
    ));
  };

  const openTimeMenu = (el: HTMLElement) => {
    openMenu('scTime', el, { id: sc.id }, (close) => (
      <>
        {TIME_OPTIONS.map((t) => (
          <PopoverMenuItem
            key={t}
            label={t}
            checked={sc.time === t}
            onClick={() => {
              close();
              updateField({ time: t });
            }}
          />
        ))}
      </>
    ));
  };

  const openUntilMenu = (el: HTMLElement) => {
    openMenu('scUntil', el, { id: sc.id }, (close) => (
      <>
        {UNTIL_OPTIONS.map(([val, label]) => (
          <PopoverMenuItem
            key={val}
            label={label}
            checked={sc.until === val}
            onClick={() => {
              close();
              updateField({ until: val as ScheduleUntil });
            }}
          />
        ))}
      </>
    ));
  };

  const openChannelMenu = (el: HTMLElement) => {
    openMenu('scCh', el, { id: sc.id }, (close) => (
      <>
        {snapshot.channels
          .filter((c) => !c.archived)
          .map((c) => (
            <PopoverMenuItem
              key={c.id}
              label={c.name}
              checked={sc.channel === c.id}
              onClick={() => {
                close();
                updateField({ channel: c.id });
              }}
            />
          ))}
      </>
    ));
  };

  const selectedModelDef =
    sc.model && sc.model !== 'auto' ? models.find((m) => m.id === sc.model) : undefined;

  const openModelMenu = (el: HTMLElement) => {
    openMenu('scModel', el, { id: sc.id }, (close) => (
      <>
        <PopoverMenuItem
          label="自动（跟随路由规则）"
          checked={sc.model === 'auto'}
          onClick={() => {
            close();
            updateField({ model: 'auto' });
          }}
        />
        <div className="menu-sep" />
        <VendorModelPicker
          value={sc.model === 'auto' ? '' : sc.model}
          vendors={vendors}
          models={models}
          onSelect={(modelId) => {
            close();
            const nextDef = models.find((m) => m.id === modelId);
            const supported = nextDef?.supportedEfforts;
            if (sc.effort && supported && supported.length > 0 && !supported.includes(sc.effort)) {
              const fallbackEffort: ReasoningEffort =
                supported.includes('medium') ? 'medium' : supported[supported.length - 1];
              updateField({ model: modelId, effort: fallbackEffort });
            } else {
              updateField({ model: modelId });
            }
          }}
        />
      </>
    ));
  };

  const openDeviceMenu = (el: HTMLElement) => {
    const availableDevices = snapshot.devices.filter((d) => d.status !== 'offline');
    openMenu('scDev', el, { id: sc.id }, (close) => (
      <>
        {availableDevices.length > 0 ? (
          availableDevices.map((d) => (
            <PopoverMenuItem
              key={d.id}
              label={d.name}
              sub={d.role}
              checked={sc.device === d.id || sc.device === d.name}
              onClick={() => {
                close();
                updateField({ device: d.id });
              }}
            />
          ))
        ) : (
          <>
            <PopoverMenuItem
              label="本机 (local)"
              checked={sc.device === 'local' || !sc.device}
              onClick={() => {
                close();
                updateField({ device: 'local' });
              }}
            />
            <div className="menu-sep" />
            <PopoverMenuItem
              icon="monitor"
              label="管理设备"
              onClick={() => {
                close();
                navigate('#/settings/devices');
              }}
            />
          </>
        )}
      </>
    ));
  };

  const openNotifyMenu = (el: HTMLElement) => {
    openMenu('scNotify', el, { id: sc.id }, (close) => (
      <>
        {NOTIFY_OPTIONS.map(([val, label]) => (
          <PopoverMenuItem
            key={val}
            label={label}
            checked={sc.notify === val}
            onClick={() => {
              close();
              updateField({ notify: val as ScheduleNotify });
            }}
          />
        ))}
      </>
    ));
  };

  const openMoreMenu = (el: HTMLElement) => {
    openMenu('scMore', el, { id: sc.id }, (close) => (
      <>
        <PopoverMenuItem
          icon="copy"
          label="复制一份"
          onClick={async () => {
            close();
            const res = await dispatchAction<{ id?: string }>('schedule.duplicate', {
              id: sc.id,
            });
            if (res.ok && !res.toast) {
              showToast('已复制，副本先暂停着');
            }
            if (res.data?.id) {
              navigate(`#/tasks/schedule/${encodeURIComponent(res.data.id)}`);
            }
          }}
        />
        <div className="menu-sep" />
        <PopoverMenuItem
          icon="trash"
          label="删除"
          danger
          onClick={() => {
            close();
            openModal('delSchedule', { id: sc.id });
          }}
        />
      </>
    ));
  };

  const handleRunNow = async () => {
    if (runState.phase === 'running') return;
    setRunState({ phase: 'running' });
    const res = await dispatchAction<{ runId?: string; threadId?: string; sessionId?: string }>(
      'schedule.run',
      { id: sc.id },
    );
    if (!res.ok) {
      setRunState({
        phase: 'error',
        error: res.error || '启动定时任务失败，请检查 Coding Agent 连接后重试',
      });
      return;
    }
    const sid = res.data?.sessionId;
    const tid = res.data?.threadId;
    setRunState({ phase: 'started', sessionId: sid, threadId: tid });
    if (!res.toast) {
      showToast(
        `「${sc.name}」已启动运行`,
        sid
          ? { label: '查看运行会话', go: `#/sessions/${encodeURIComponent(sid)}` }
          : tid
            ? { label: '查看线程', go: `#/task/${encodeURIComponent(tid)}` }
            : undefined,
      );
    }
  };

  const modelLabel = sc.model === 'auto' ? '自动' : getModelName(sc.model);

  return (
    <>
      <MainHeader
        bordered
        showBack
        onBack={() => goBack('#/tasks/schedule')}
        showMobileListToggle
        onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
        left={
          <>
            <span className="head-title ellipsis">{sc.name}</span>
            <StatusBadge
              status={sc.on ? 'run' : 'pause'}
              label={sc.on ? '运行中' : '已暂停'}
            />
          </>
        }
        right={
          <>
            <button
              type="button"
              className="btn"
              disabled={runState.phase === 'running'}
              onClick={() => void handleRunNow()}
            >
              {runState.phase === 'running' ? (
                <>
                  <span className="spinner" />
                  启动中… {runElapsed}
                </>
              ) : (
                <>
                  <Icon name="play" size="sm" />
                  现在运行
                </>
              )}
            </button>
            <ToggleSwitch
              checked={sc.on}
              ariaLabel="启用定时任务"
              onChange={(nextOn) => {
                void dispatchAction('schedule.update', { id: sc.id, on: nextOn });
                showToast(
                  nextOn
                    ? `「${sc.name}」已启用，下次 ${nextRunText({ ...sc, on: true })}`
                    : `「${sc.name}」已暂停`,
                );
              }}
            />
            <button
              type="button"
              className="icon-btn"
              data-tip="更多"
              onClick={(e) => openMoreMenu(e.currentTarget)}
            >
              <Icon name="more" />
            </button>
          </>
        }
      />

      <div className="main-body scroll">
        <div className="page narrow" style={{ paddingTop: 8 }}>
          {runState.phase !== 'idle' && (
            <div
              className="card"
              style={{
                padding: '10px 14px',
                marginBottom: 14,
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                background:
                  runState.phase === 'error'
                    ? 'var(--danger-soft)'
                    : runState.phase === 'started'
                      ? 'var(--ok-soft)'
                      : 'var(--bg-200)',
                boxShadow:
                  runState.phase === 'error'
                    ? 'inset 0 0 0 1px color-mix(in srgb, var(--danger) 35%, transparent)'
                    : runState.phase === 'started'
                      ? 'inset 0 0 0 1px color-mix(in srgb, var(--ok) 35%, transparent)'
                      : 'inset 0 0 0 0.5px var(--border-strong)',
              }}
            >
              {runState.phase === 'running' && (
                <>
                  <span className="spinner" />
                  <span className="grow">
                    正在启动定时任务会话…{' '}
                    <span className="num muted">{runElapsed}</span>
                  </span>
                </>
              )}
              {runState.phase === 'error' && (
                <>
                  <Icon name="xCircle" size="sm" style={{ color: 'var(--danger)' }} />
                  <span className="grow" style={{ color: 'var(--danger)' }}>
                    {runState.error}
                  </span>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void handleRunNow()}
                  >
                    重试
                  </button>
                </>
              )}
              {runState.phase === 'started' && (
                <>
                  <Icon name="okCircle" size="sm" style={{ color: 'var(--ok)' }} />
                  <span className="grow" style={{ fontWeight: 500 }}>
                    定时任务已派发执行
                    {runState.sessionId ? `（${runState.sessionId}）` : ''}
                  </span>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() =>
                      navigate(
                        runState.sessionId
                          ? `#/sessions/${encodeURIComponent(runState.sessionId)}`
                          : runState.threadId
                            ? `#/task/${encodeURIComponent(runState.threadId)}`
                            : '#/sessions',
                      )
                    }
                  >
                    查看运行会话 →
                  </button>
                </>
              )}
            </div>
          )}

          <div className="section">
            <div className="section-head">
              <span className="section-title">要做的事</span>
            </div>
            <textarea
              className="input sc-prompt"
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onBlur={() => {
                const next = prompt.trim();
                if (next && next !== sc.prompt) {
                  updateField({ prompt: next });
                }
              }}
            />
          </div>

          <div className="section">
            <div className="section-head">
              <span className="section-title">什么时候</span>
              <span className="muted">
                {sc.on ? '下次 ' : ''}
                {nextRunText(sc)}
              </span>
            </div>
            <div className="rows">
              <div className="r">
                <span className="lbl">频率</span>
                <SelectButton
                  boxed
                  label={optLabel(FREQ_OPTIONS, sc.freq)}
                  onClick={(e) => openFreqMenu(e.currentTarget)}
                />
              </div>
              {sc.freq === 'every' ? (
                <div className="r">
                  <span className="lbl">每隔</span>
                  <SelectButton
                    boxed
                    label={everyText(sc.every)}
                    onClick={(e) => openEveryMenu(e.currentTarget)}
                  />
                </div>
              ) : (
                <>
                  {sc.freq === 'weekly' && (
                    <div className="r">
                      <span className="lbl">星期</span>
                      <SelectButton
                        boxed
                        label={`周${sc.day || '一'}`}
                        onClick={(e) => openDayMenu(e.currentTarget)}
                      />
                    </div>
                  )}
                  <div className="r">
                    <span className="lbl">时间</span>
                    <SelectButton
                      boxed
                      label={sc.time || '09:00'}
                      onClick={(e) => openTimeMenu(e.currentTarget)}
                    />
                  </div>
                </>
              )}
              <div className="r">
                <span className="lbl">停止</span>
                <SelectButton
                  boxed
                  label={optLabel(UNTIL_OPTIONS, sc.until)}
                  onClick={(e) => openUntilMenu(e.currentTarget)}
                />
              </div>
            </div>
          </div>

          <div className="section">
            <div className="section-head">
              <span className="section-title">怎么跑</span>
            </div>
            <div className="rows">
              <div className="r">
                <span className="lbl">在哪个频道</span>
                <SelectButton
                  boxed
                  label={channel.name}
                  onClick={(e) => openChannelMenu(e.currentTarget)}
                />
              </div>
              <div className="r">
                <span className="lbl">模型</span>
                <SelectButton
                  boxed
                  label={modelLabel}
                  onClick={(e) => openModelMenu(e.currentTarget)}
                />
              </div>
              <div className="r">
                <span className="lbl">思考深度</span>
                <EffortPicker
                  value={sc.effort}
                  supported={selectedModelDef?.supportedEfforts}
                  onChange={(effort) => updateField({ effort })}
                />
              </div>
              <div className="r">
                <span className="lbl">设备</span>
                <SelectButton
                  boxed
                  label={sc.device}
                  onClick={(e) => openDeviceMenu(e.currentTarget)}
                />
              </div>
              <div className="r">
                <span className="lbl">什么时候告诉我</span>
                <SelectButton
                  boxed
                  label={optLabel(NOTIFY_OPTIONS, sc.notify)}
                  onClick={(e) => openNotifyMenu(e.currentTarget)}
                />
              </div>
            </div>
          </div>

          <div className="section">
            <div className="section-head">
              <span className="section-title">运行记录</span>
              <span className="muted">{sc.runs.length > 0 ? `${sc.runs.length} 次` : ''}</span>
            </div>
            <div className="rows">
              {sc.runs.length > 0 ? (
                sc.runs.map((run) => (
                  <div key={run.id} className="r sc-run">
                    <span className={`sc-last ${run.st}`}>
                      <RunStatusIcon st={run.st} />
                    </span>
                    <span className="num muted" style={{ width: 92, flex: 'none' }}>
                      {run.time}
                    </span>
                    <span className="grow">{run.sum}</span>
                    {run.thread && (
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() => navigate(`#/task/${encodeURIComponent(run.thread!)}`)}
                      >
                        {run.thread}
                        <Icon name="right" size="xs" />
                      </button>
                    )}
                  </div>
                ))
              ) : (
                <div className="r">
                  <span className="lbl muted">还没运行过</span>
                </div>
              )}
            </div>
          </div>

          {sc.thread && (
            <div className="section">
              <div className="rows">
                <div
                  className="r click"
                  onClick={() => navigate(`#/task/${encodeURIComponent(sc.thread!)}`)}
                >
                  <span className="lbl grow">
                    关联的线程 {sc.thread} {linkedThread?.title ?? ''}
                  </span>
                  <Icon name="right" size="xs" />
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
};
