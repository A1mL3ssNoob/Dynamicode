import React, { useRef, useState } from 'react';
import type { IssuePriority, IssueStatus, ReasoningEffort, ScheduleFreq } from '@dynamic/protocol';
import {
  EffortPicker,
  ModalShell,
  PopoverMenuItem,
  SelectButton,
  VendorModelPicker,
} from '../../components/Primitives';
import type { AppContextValue, ModalState } from '../../types/view-context';
import {
  deriveScheduleName,
  EVERY_OPTIONS,
  everyText,
  FREQ_OPTIONS,
  freqText,
  ISSUE_STATUSES,
  optLabel,
  parseScheduleText,
  PRIORITIES,
  TIME_OPTIONS,
  WEEK_DAYS,
} from './shared';

/* -------------------------------------------------------- New Issue Modal */
export const NewIssueModal: React.FC<{
  modal: ModalState;
  ctx: AppContextValue;
}> = ({ modal, ctx }) => {
  const { snapshot, route, closeModal, dispatchAction, navigate, showToast } = ctx;
  const projects = snapshot?.projects ?? [];
  const defaultProject =
    (typeof modal.data?.project === 'string' ? modal.data.project : undefined) ||
    ((route.b === 'proj' || route.b === 'project') && route.c ? route.c : undefined) ||
    projects[0]?.id ||
    'default';
  const defaultStatus: IssueStatus =
    typeof modal.data?.status === 'string' &&
    ISSUE_STATUSES.some(([k]) => k === modal.data?.status)
      ? (modal.data.status as IssueStatus)
      : 'todo';

  const [title, setTitle] = useState(
    typeof modal.data?.title === 'string' ? modal.data.title : '',
  );
  const [desc, setDesc] = useState(typeof modal.data?.desc === 'string' ? modal.data.desc : '');
  const [project, setProject] = useState(defaultProject);
  const [status, setStatus] = useState<IssueStatus>(defaultStatus);
  const [pri, setPri] = useState<IssuePriority>(3);
  const titleRef = useRef<HTMLInputElement>(null);

  const handleCreate = async () => {
    const trimmed = title.trim();
    if (!trimmed) {
      titleRef.current?.focus();
      return;
    }
    const res = await dispatchAction<{ id?: string }>('issue.create', {
      title: trimmed,
      desc: desc.trim(),
      project,
      status,
      pri,
      labels: [],
      who: null,
    });
    closeModal();
    if (res.ok && !res.toast) {
      const id = res.data?.id;
      showToast(
        id ? `已创建 ${id}` : '已创建任务',
        id ? { label: '打开', go: `#/tasks/i/${encodeURIComponent(id)}` } : undefined,
      );
    } else if (res.data?.id) {
      navigate(`#/tasks/i/${encodeURIComponent(res.data.id)}`);
    }
  };

  return (
    <ModalShell
      open
      title="新建任务"
      onClose={closeModal}
      footer={
        <>
          <button type="button" className="btn" onClick={closeModal}>
            取消
          </button>
          <button type="button" className="btn primary" onClick={() => void handleCreate()}>
            创建
          </button>
        </>
      }
    >
      <div className="field">
        <input
          ref={titleRef}
          className="input big"
          autoFocus
          placeholder="任务标题"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleCreate();
            }
          }}
        />
      </div>
      <div className="field">
        <textarea
          className="input"
          rows={3}
          placeholder="描述（可选）"
          value={desc}
          onChange={(e) => setDesc(e.target.value)}
        />
      </div>
      {projects.length > 0 && (
        <div className="field">
          <label>项目</label>
          <div className="seg wrap">
            {projects.map((p) => (
              <button
                key={p.id}
                type="button"
                className={project === p.id ? 'on' : ''}
                onClick={() => setProject(p.id)}
              >
                {p.name}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="field">
        <label>状态</label>
        <div className="seg wrap">
          {ISSUE_STATUSES.slice(0, 4).map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={status === k ? 'on' : ''}
              onClick={() => setStatus(k)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <label>优先级</label>
        <div className="seg wrap">
          {PRIORITIES.map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={pri === k ? 'on' : ''}
              onClick={() => setPri(k)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </ModalShell>
  );
};

/* ----------------------------------------------------- New Schedule Modal */
export const NewScheduleModal: React.FC<{
  modal: ModalState;
  ctx: AppContextValue;
}> = ({ modal, ctx }) => {
  const {
    snapshot,
    route,
    closeModal,
    openMenu,
    dispatchAction,
    navigate,
    showToast,
    vendors,
    models,
    getModelName,
  } = ctx;
  const initialText = typeof modal.data?.text === 'string' ? modal.data.text : '';
  const initialParsed = parseScheduleText(initialText);

  const [text, setText] = useState(initialText);
  const [freq, setFreq] = useState<ScheduleFreq>(initialParsed.freq);
  const [every, setEvery] = useState<string>(initialParsed.every || '1h');
  const [day, setDay] = useState<string>(initialParsed.day || '一');
  const [time, setTime] = useState<string>(initialParsed.time || '09:00');
  const [model, setModel] = useState<string>('auto');
  const [effort, setEffort] = useState<ReasoningEffort>('medium');
  const [touched, setTouched] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);

  const selectedModelDef = model !== 'auto' ? models.find((m) => m.id === model) : undefined;

  const handleTextChange = (next: string) => {
    setText(next);
    if (!touched) {
      const p = parseScheduleText(next);
      setFreq(p.freq);
      if (p.every) setEvery(p.every);
      if (p.day) setDay(p.day);
      if (p.time) setTime(p.time);
    }
  };

  const openFreqMenu = (el: HTMLElement) => {
    openMenu('scNewFreq', el, undefined, (close) => (
      <>
        {FREQ_OPTIONS.map(([val, label]) => (
          <PopoverMenuItem
            key={val}
            label={label}
            checked={freq === val}
            onClick={() => {
              close();
              setTouched(true);
              setFreq(val);
            }}
          />
        ))}
      </>
    ));
  };

  const openEveryMenu = (el: HTMLElement) => {
    openMenu('scNewEvery', el, undefined, (close) => (
      <>
        {EVERY_OPTIONS.map(([val, label]) => (
          <PopoverMenuItem
            key={val}
            label={label}
            checked={every === val}
            onClick={() => {
              close();
              setTouched(true);
              setEvery(val);
            }}
          />
        ))}
      </>
    ));
  };

  const openDayMenu = (el: HTMLElement) => {
    openMenu('scNewDay', el, undefined, (close) => (
      <>
        {WEEK_DAYS.map((d) => (
          <PopoverMenuItem
            key={d}
            label={`周${d}`}
            checked={day === d}
            onClick={() => {
              close();
              setTouched(true);
              setDay(d);
            }}
          />
        ))}
      </>
    ));
  };

  const openTimeMenu = (el: HTMLElement) => {
    openMenu('scNewTime', el, undefined, (close) => (
      <>
        {TIME_OPTIONS.map((t) => (
          <PopoverMenuItem
            key={t}
            label={t}
            checked={time === t}
            onClick={() => {
              close();
              setTouched(true);
              setTime(t);
            }}
          />
        ))}
      </>
    ));
  };

  const openModelMenu = (el: HTMLElement) => {
    openMenu('scNewModel', el, undefined, (close) => (
      <>
        <PopoverMenuItem
          label="自动（跟随路由规则）"
          checked={model === 'auto'}
          onClick={() => {
            close();
            setModel('auto');
          }}
        />
        <div className="menu-sep" />
        <VendorModelPicker
          value={model === 'auto' ? '' : model}
          vendors={vendors}
          models={models}
          onSelect={(modelId) => {
            close();
            setModel(modelId);
            const nextDef = models.find((m) => m.id === modelId);
            const supported = nextDef?.supportedEfforts;
            if (supported && supported.length > 0 && !supported.includes(effort)) {
              setEffort(supported.includes('medium') ? 'medium' : supported[supported.length - 1]);
            }
          }}
        />
      </>
    ));
  };

  const handleCreate = async () => {
    const trimmed = text.trim();
    if (!trimmed) {
      textRef.current?.focus();
      return;
    }
    const parsed = parseScheduleText(trimmed);
    const channel =
      route.a === 'chat' && route.b && snapshot?.channels.some((c) => c.id === route.b)
        ? route.b
        : 'main';
    const defaultDevice =
      snapshot?.devices.find((d) => d.status === 'online')?.id || 'local';

    const payload = {
      name: deriveScheduleName(trimmed),
      prompt: trimmed,
      freq,
      every: freq === 'every' ? every : undefined,
      day: freq === 'weekly' ? day : undefined,
      time: freq === 'every' ? '' : time || '09:00',
      channel,
      model,
      effort,
      device: defaultDevice,
      notify: parsed.notify,
      until: parsed.until,
    };

    const res = await dispatchAction<{ id?: string }>('schedule.create', payload);
    closeModal();
    if (res.data?.id) {
      navigate(`#/tasks/schedule/${encodeURIComponent(res.data.id)}`);
    } else {
      navigate('#/tasks/schedule');
    }
    if (res.ok && !res.toast) {
      showToast(`已建好，${freqText(payload)}运行`);
    }
  };

  const parsedHints = parseScheduleText(text);

  return (
    <ModalShell
      open
      title="新建定时任务"
      onClose={closeModal}
      footer={
        <>
          <button type="button" className="btn" onClick={closeModal}>
            取消
          </button>
          <button type="button" className="btn primary" onClick={() => void handleCreate()}>
            创建
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="sc-text">要做什么</label>
        <textarea
          ref={textRef}
          id="sc-text"
          className="input"
          rows={3}
          autoFocus
          placeholder="例如：每天早上 9 点看一下昨晚的 CI 有没有失败"
          value={text}
          onChange={(e) => handleTextChange(e.target.value)}
        />
      </div>
      <div className="field">
        <label>什么时候</label>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <SelectButton
            boxed
            label={optLabel(FREQ_OPTIONS, freq)}
            onClick={(e) => openFreqMenu(e.currentTarget)}
          />
          {freq === 'every' ? (
            <SelectButton
              boxed
              label={everyText(every)}
              onClick={(e) => openEveryMenu(e.currentTarget)}
            />
          ) : (
            <>
              {freq === 'weekly' && (
                <SelectButton
                  boxed
                  label={`周${day}`}
                  onClick={(e) => openDayMenu(e.currentTarget)}
                />
              )}
              <SelectButton
                boxed
                label={time || '09:00'}
                onClick={(e) => openTimeMenu(e.currentTarget)}
              />
            </>
          )}
          {parsedHints.until === 'goal' && (
            <span className="tag blue">做到了就停</span>
          )}
        </div>
      </div>
      <div className="field">
        <label>模型与思考深度</label>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <SelectButton
            boxed
            label={model === 'auto' ? '自动' : getModelName(model)}
            onClick={(e) => openModelMenu(e.currentTarget)}
          />
          <EffortPicker
            compact
            value={effort}
            supported={selectedModelDef?.supportedEfforts}
            onChange={setEffort}
          />
        </div>
      </div>
    </ModalShell>
  );
};

/* -------------------------------------------------- Delete Schedule Modal */
export const DeleteScheduleModal: React.FC<{
  modal: ModalState;
  ctx: AppContextValue;
}> = ({ modal, ctx }) => {
  const { snapshot, closeModal, dispatchAction, navigate, showToast } = ctx;
  const scId = String(modal.data?.id ?? '');
  const sc = snapshot?.schedules.find((x) => x.id === scId);
  if (!sc) return null;

  return (
    <ModalShell
      open
      title={`删除「${sc.name}」？`}
      onClose={closeModal}
      footer={
        <>
          <button type="button" className="btn" onClick={closeModal}>
            取消
          </button>
          <button
            type="button"
            className="btn danger-fill"
            onClick={async () => {
              await dispatchAction('schedule.delete', { id: sc.id });
              closeModal();
              navigate('#/tasks/schedule');
              showToast(`已删除「${sc.name}」`);
            }}
          >
            删除
          </button>
        </>
      }
    >
      <p style={{ margin: 0, color: 'var(--text-200)' }}>
        之后不会再运行。已经开出的线程和运行记录里提到的结果都保留。
      </p>
    </ModalShell>
  );
};
