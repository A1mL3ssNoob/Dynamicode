import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ReasoningEffort } from '@dynamic/protocol';
import { Icon, type IconName } from './Icons';
import { useApp } from '../store/AppContext';
import type {
  ModelDescriptor,
  PopoverAnchor,
  RankModelData,
  StatusKind,
  ToastState,
  VendorDescriptor,
} from '../types/view-context';

/* ---------------------------------------------------------------- status */
export const STATUS_META: Record<StatusKind, [string, string]> = {
  run: ['st-run', '进行中'],
  wait: ['st-wait', '等你批准'],
  done: ['st-done', '已完成'],
  fail: ['st-fail', '失败'],
  idle: ['st-idle', '空闲'],
  pause: ['st-pause', '已暂停'],
  online: ['st-done', '在线'],
  sleep: ['st-idle', '休眠'],
  offline: ['st-idle', '离线'],
};

export interface StatusBadgeProps {
  status: StatusKind | string;
  label?: string;
  className?: string;
}

export const StatusBadge: React.FC<StatusBadgeProps> = ({ status, label, className = '' }) => {
  const [cls, defaultLabel] = STATUS_META[status as StatusKind] ?? STATUS_META.idle;
  return (
    <span className={`status ${cls} ${className}`.trim()}>
      <span className="d" />
      {label ?? defaultLabel}
    </span>
  );
};

export interface StatusDotProps {
  status: StatusKind | string;
  className?: string;
  style?: React.CSSProperties;
}

export const StatusDot: React.FC<StatusDotProps> = ({ status, className = '', style }) => {
  const [cls] = STATUS_META[status as StatusKind] ?? STATUS_META.idle;
  return (
    <span className={`status ${cls} ${className}`.trim()} style={{ marginTop: 6, ...style }}>
      <span className="d" />
    </span>
  );
};

/* ---------------------------------------------------------------- meter */
export interface MeterProps {
  progress: number; // 0..1
  variant?: 'default' | 'accent' | 'warn' | 'danger' | 'done';
  className?: string;
}

export const Meter: React.FC<MeterProps> = ({ progress, variant = 'default', className = '' }) => {
  const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));
  const variantCls = variant === 'default' ? '' : variant;
  return (
    <div className={`meter ${variantCls} ${className}`.trim()}>
      <i style={{ width: `${pct}%` }} />
    </div>
  );
};

/* --------------------------------------------------------- toggle switch */
export interface ToggleSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
}

export const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  checked,
  onChange,
  ariaLabel,
  disabled = false,
  className = '',
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    disabled={disabled}
    className={`switch ${checked ? 'on' : ''} ${className}`.trim()}
    onClick={() => onChange(!checked)}
  />
);

/* ---------------------------------------------------------------- avatar */
export interface AvatarProps {
  kind: 'bot' | 'ch';
  name: string;
  color?: string;
  small?: boolean;
  className?: string;
}

export const Avatar: React.FC<AvatarProps> = ({
  kind,
  name,
  color = 'gray',
  small = false,
  className = '',
}) => {
  if (kind === 'bot') {
    return (
      <span className={`av bot ${small ? 'sm' : ''} ${className}`.trim()}>
        <Icon name="bot" />
      </span>
    );
  }
  return (
    <span className={`av ch ${small ? 'sm' : ''} c-${color} ${className}`.trim()}>
      {name.slice(0, 1)}
    </span>
  );
};

/* --------------------------------------------------------- select button */
export interface SelectButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  label: React.ReactNode;
  boxed?: boolean;
  open?: boolean;
  leadingIcon?: IconName;
}

export const SelectButton: React.FC<SelectButtonProps> = ({
  label,
  boxed = false,
  open = false,
  leadingIcon,
  className = '',
  type = 'button',
  ...rest
}) => (
  <button
    type={type}
    className={`select ${boxed ? 'boxed' : ''} ${open ? 'open' : ''} ${className}`.trim()}
    {...rest}
  >
    {leadingIcon && <Icon name={leadingIcon} size="sm" />}
    <span>{label}</span>
    <Icon name="down" size="xs" />
  </button>
);

/* ----------------------------------------------------- panel toggle & head */
export interface PanelToggleBtnProps {
  open: boolean;
  onToggle: () => void;
  className?: string;
}

export const PanelToggleBtn: React.FC<PanelToggleBtnProps> = ({
  open,
  onToggle,
  className = '',
}) => (
  <button
    type="button"
    className={`icon-btn ${open ? 'on' : ''} ${className}`.trim()}
    data-tip={open ? '收起右栏' : '展开右栏'}
    onClick={onToggle}
  >
    <Icon name="panelRight" />
  </button>
);

export interface RightPanelHeaderProps {
  title: React.ReactNode;
  onClose: () => void;
  extra?: React.ReactNode;
}

export const RightPanelHeader: React.FC<RightPanelHeaderProps> = ({ title, onClose, extra }) => (
  <div className="right-head">
    <div className="right-title">{title}</div>
    {extra}
    <button type="button" className="icon-btn" data-tip="收起" onClick={onClose}>
      <Icon name="x" size="sm" />
    </button>
  </div>
);

/* ----------------------------------------------------------- back button */
export interface BackButtonProps {
  onClick: () => void;
  tip?: string;
  className?: string;
}

export const BackButton: React.FC<BackButtonProps> = ({
  onClick,
  tip = '返回 Alt ←',
  className = '',
}) => (
  <button
    type="button"
    className={`icon-btn nav-back ${className}`.trim()}
    data-tip={tip}
    onClick={onClick}
  >
    <Icon name="left" />
  </button>
);

/* ------------------------------------------------------ segmented control */
export interface SegmentedOption<T extends string = string> {
  value: T;
  label: React.ReactNode;
  icon?: IconName;
  count?: number;
}

export interface SegmentedControlProps<T extends string = string> {
  options: Array<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  className?: string;
}

export function SegmentedControl<T extends string = string>({
  options,
  value,
  onChange,
  className = '',
}: SegmentedControlProps<T>): React.ReactElement {
  return (
    <div className={`seg ${className}`.trim()}>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          className={value === opt.value ? 'on' : ''}
          onClick={() => onChange(opt.value)}
        >
          {opt.icon && <Icon name={opt.icon} size="xs" />}
          {opt.label}
          {opt.count !== undefined && <span className="muted num">{opt.count}</span>}
        </button>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------- header toast */
export interface HeaderToastProps {
  toast: ToastState | null;
  onAction: () => void;
}

/**
 * Renders the notification inside the current `.main > .main-head > .grow` slot
 * if wide enough (>= 240px), so it never obscures the composer or action buttons.
 * Falls back to top-right floating below the header bar when there is no room.
 */
export const HeaderToast: React.FC<HeaderToastProps> = ({ toast, onAction }) => {
  const [slotEl, setSlotEl] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!toast) {
      setSlotEl(null);
      return;
    }
    const candidates = Array.from(
      document.querySelectorAll<HTMLElement>('.main > .main-head > .grow'),
    );
    const fit = candidates.find((el) => el.clientWidth >= 240) ?? null;
    if (fit) {
      fit.classList.add('toast-slot');
      setSlotEl(fit);
      return () => {
        fit.classList.remove('toast-slot');
      };
    }
    setSlotEl(null);
  }, [toast]);

  if (!toast) return null;

  const content = (
    <div className={`toast ${toast.fresh ? '' : 'still'} ${slotEl ? '' : 'floating'}`.trim()}>
      <Icon name="okCircle" size="sm" />
      <span className="ellipsis">{toast.text}</span>
      {toast.action && (
        <button type="button" className="t-act" onClick={onAction}>
          {toast.action.label}
        </button>
      )}
    </div>
  );

  return createPortal(content, slotEl ?? document.body);
};

/* ----------------------------------------------------------- main header */
export interface MainHeaderProps {
  bordered?: boolean;
  showBack?: boolean;
  onBack?: () => void;
  showMobileListToggle?: boolean;
  onMobileListToggle?: () => void;
  left?: React.ReactNode;
  right?: React.ReactNode;
  className?: string;
}

/**
 * Standard view header bar with automatic ← Back button, mobile drawer toggle,
 * and a `.grow` center slot that hosts HeaderToast without overlapping controls.
 */
export const MainHeader: React.FC<MainHeaderProps> = ({
  bordered = false,
  showBack = false,
  onBack,
  showMobileListToggle = false,
  onMobileListToggle,
  left,
  right,
  className = '',
}) => (
  <div className={`main-head ${bordered ? 'bordered' : ''} ${className}`.trim()}>
    {showMobileListToggle && onMobileListToggle && (
      <button
        type="button"
        className="icon-btn mobile-list-btn"
        aria-label="打开列表"
        onClick={onMobileListToggle}
      >
        <Icon name="list" />
      </button>
    )}
    {showBack && onBack && <BackButton onClick={onBack} />}
    {left}
    <div className="grow" />
    {right}
  </div>
);

/* --------------------------------------------------- reasoning effort picker */
export const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  none: '关闭',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最大',
};

const DEFAULT_SUPPORTED_EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh'];

export interface EffortPickerProps {
  value?: ReasoningEffort;
  supported?: ReasoningEffort[];
  onChange: (effort: ReasoningEffort) => void;
  compact?: boolean;
  disabled?: boolean;
  className?: string;
}

/**
 * Compact Apple-style reasoning effort selector showing only supported levels
 * for the selected model.
 */
export const EffortPicker: React.FC<EffortPickerProps> = ({
  value,
  supported,
  onChange,
  compact = false,
  disabled = false,
  className = '',
}) => {
  const levels = supported && supported.length > 0 ? supported : DEFAULT_SUPPORTED_EFFORTS;
  const active = value && levels.includes(value) ? value : levels[Math.min(2, levels.length - 1)];

  return (
    <div
      className={`effort-picker ${compact ? 'compact' : ''} ${disabled ? 'disabled' : ''} ${className}`.trim()}
      role="radiogroup"
      aria-label="思考深度"
    >
      {levels.map((level) => (
        <button
          key={level}
          type="button"
          role="radio"
          aria-checked={active === level}
          disabled={disabled}
          className={active === level ? 'on' : ''}
          onClick={() => onChange(level)}
        >
          {EFFORT_LABELS[level] ?? level}
        </button>
      ))}
    </div>
  );
};

/* -------------------------------------------------- vendor model picker */
const VENDOR_TO_AGENT: Record<string, string> = {
  anthropic: 'claude',
  openai: 'codex',
  google: 'antigravity',
  antigravity: 'antigravity',
};

function resolveModelAgent(model: ModelDescriptor): string {
  const explicit = (model as ModelDescriptor & { cliProvider?: string }).cliProvider;
  if (explicit) return explicit;
  return VENDOR_TO_AGENT[model.vendor] ?? model.vendor;
}

function useHiddenSettings(
  propHiddenAgents?: string[],
  propHiddenModels?: string[],
): { hiddenAgents: Set<string>; hiddenModels: Set<string>; snapshotModels: ModelDescriptor[] } {
  let ctxSnapshot: { settings?: { hiddenAgents?: string[]; hiddenModels?: string[] }; models?: ModelDescriptor[] } | null = null;
  try {
    const app = useApp();
    ctxSnapshot = app.snapshot;
  } catch {
    ctxSnapshot = null;
  }

  const agents = propHiddenAgents ?? ctxSnapshot?.settings?.hiddenAgents ?? [];
  const models = propHiddenModels ?? ctxSnapshot?.settings?.hiddenModels ?? [];
  return {
    hiddenAgents: new Set(agents),
    hiddenModels: new Set(models),
    snapshotModels: ctxSnapshot?.models ?? [],
  };
}

export interface VendorModelPickerProps {
  value: string;
  onSelect: (modelId: string) => void;
  vendors: VendorDescriptor[];
  models: ModelDescriptor[];
  headerLabel?: string;
  showAllOption?: boolean;
  allOptionLabel?: string;
  includeHidden?: boolean;
  hiddenAgents?: string[];
  hiddenModels?: string[];
}

/**
 * 2-column vendor-left / models-right hover menu (blue dot on active vendor),
 * matching docs/00 §3.6 and Prototype/app/core.js `modelPicker()`.
 */
const EMPTY_CLI_MODELS_HINT = '尚未登录任何 Coding Agent，请先前往「设置 → Coding Agent」登录';

export const VendorModelPicker: React.FC<VendorModelPickerProps> = ({
  value,
  onSelect,
  vendors,
  models,
  headerLabel,
  showAllOption = false,
  allOptionLabel = '全部模型',
  includeHidden = false,
  hiddenAgents: propHiddenAgents,
  hiddenModels: propHiddenModels,
}) => {
  const { hiddenAgents, hiddenModels } = useHiddenSettings(propHiddenAgents, propHiddenModels);

  const visibleModels = includeHidden
    ? models
    : models.filter((m) => {
        if (m.id === value) return true; // Keep currently-selected model readable
        const agent = resolveModelAgent(m);
        if (hiddenAgents.has(agent) || hiddenAgents.has(m.vendor)) return false;
        if (hiddenModels.has(m.id)) return false;
        return true;
      });

  const visibleVendorIds = new Set(visibleModels.map((m) => m.vendor));
  const visibleVendors = vendors.filter((v) => visibleVendorIds.has(v.id));

  const activeModel = visibleModels.find((m) => m.id === value);
  const activeVendorId = activeModel?.vendor;
  const [hoveredVendor, setHoveredVendor] = useState<string>(
    activeVendorId ?? visibleVendors[0]?.id ?? '',
  );

  const effectiveHovered = visibleVendors.some((v) => v.id === hoveredVendor)
    ? hoveredVendor
    : (activeVendorId ?? visibleVendors[0]?.id ?? '');

  const hasModels = visibleVendors.length > 0 && visibleModels.length > 0;

  return (
    <>
      {headerLabel && <div className="menu-label">{headerLabel}</div>}
      {showAllOption && (
        <>
          <button
            type="button"
            className="menu-item"
            onClick={() => onSelect('all')}
          >
            <span className="grow ellipsis">{allOptionLabel}</span>
            {value === 'all' && (
              <span className="check">
                <Icon name="check" size="sm" />
              </span>
            )}
          </button>
          <div className="menu-sep" />
        </>
      )}
      {!hasModels ? (
        <div
          className="muted"
          style={{ padding: '12px 10px', fontSize: 13, lineHeight: 1.55, maxWidth: 260 }}
        >
          {EMPTY_CLI_MODELS_HINT}
        </div>
      ) : (
        <div className="mp">
          <div className="mp-v">
            {visibleVendors.map((v) => (
              <button
                key={v.id}
                type="button"
                className={`mp-vend ${effectiveHovered === v.id ? 'on' : ''}`}
                onMouseEnter={() => setHoveredVendor(v.id)}
                onClick={() => setHoveredVendor(v.id)}
              >
                <span className="grow ellipsis">{v.name}</span>
                {activeVendorId === v.id && <span className="mp-dot" />}
                <span className="muted" style={{ display: 'grid' }}>
                  <Icon name="right" size="xs" />
                </span>
              </button>
            ))}
          </div>
          <div className="mp-m">
            {visibleVendors.map((v) => {
              const vendorModels = visibleModels.filter((m) => m.vendor === v.id);
              return (
                <div
                  key={v.id}
                  className={`mp-pane ${effectiveHovered === v.id ? 'on' : ''}`}
                >
                  {vendorModels.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className="menu-item"
                      onClick={() => onSelect(m.id)}
                    >
                      <span className="mp-name ellipsis" title={m.name}>{m.name}</span>
                      {m.note && (
                        <span className="sub mp-note" title={m.note}>
                          {m.note}
                        </span>
                      )}
                      {value === m.id && (
                        <span className="check">
                          <Icon name="check" size="sm" />
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
};

/* ----------------------------------------------------- rank model picker */
export interface RankModelPickerProps {
  value: string; // 'auto' | modelId
  goal: 'strongest' | 'balanced' | 'best' | 'value';
  rankData: RankModelData;
  onSelect: (modelIdOrAuto: string) => void;
  includeHidden?: boolean;
  hiddenAgents?: string[];
  hiddenModels?: string[];
}

function fmtCost(c: number): string {
  return '$' + (c >= 10 ? c.toFixed(0) : c.toFixed(2));
}

/**
 * Thread model picker: "自动" first item + toggle between "按能力" and "能力与成本" (Pareto).
 * Faithful to Prototype/app/views/bench.js `MENU_EXT.routePick` and docs/00 §3.6.
 */
export const RankModelPicker: React.FC<RankModelPickerProps> = ({
  value,
  goal,
  rankData,
  onSelect,
  includeHidden = false,
  hiddenAgents: propHiddenAgents,
  hiddenModels: propHiddenModels,
}) => {
  const { hiddenAgents, hiddenModels, snapshotModels } = useHiddenSettings(
    propHiddenAgents,
    propHiddenModels,
  );
  const modelById = new Map(snapshotModels.map((m) => [m.id, m]));

  const isVisibleRankEntry = (modelId: string): boolean => {
    if (includeHidden || modelId === value) return true;
    if (hiddenModels.has(modelId)) return false;
    const def = modelById.get(modelId);
    if (def) {
      const agent = resolveModelAgent(def);
      if (hiddenAgents.has(agent) || hiddenAgents.has(def.vendor)) return false;
    }
    return true;
  };

  const visibleCap = rankData.cap.filter((r) => isVisibleRankEntry(r.modelId));
  const visiblePar = rankData.par.filter((r) => isVisibleRankEntry(r.modelId));
  const isStrongest = goal === 'strongest' || goal === 'best';
  const [tab, setTab] = useState<'cap' | 'par'>(isStrongest ? 'cap' : 'par');
  const frontier = visiblePar.filter((r) => r.layer === 1);
  const rest = visiblePar.filter((r) => r.layer > 1);
  const autoPick = isVisibleRankEntry(rankData.pick?.modelId ?? '')
    ? rankData.pick
    : (isStrongest ? visibleCap[0] : frontier[0] ?? visiblePar[0]);

  if (visibleCap.length === 0 && visiblePar.length === 0) {
    return (
      <div
        className="muted"
        style={{ padding: '12px 10px', fontSize: 13, lineHeight: 1.55, maxWidth: 280 }}
      >
        {EMPTY_CLI_MODELS_HINT}
      </div>
    );
  }

  return (
    <>
      <button type="button" className="menu-item" onClick={() => onSelect('auto')}>
        <span className="grow ellipsis">
          自动{autoPick?.modelName ? ` · ${autoPick.modelName}` : ''}
        </span>
        <span className="sub">{isStrongest ? '能力第 1' : '前沿里最划算'}</span>
        {value === 'auto' && (
          <span className="check">
            <Icon name="check" size="sm" />
          </span>
        )}
      </button>

      <div className="rp-tabs seg">
        <button
          type="button"
          className={tab === 'cap' ? 'on' : ''}
          onClick={() => setTab('cap')}
        >
          按能力
        </button>
        <button
          type="button"
          className={tab === 'par' ? 'on' : ''}
          onClick={() => setTab('par')}
        >
          能力与成本
        </button>
      </div>

      <div className="rp-head">
        <span className="rk">#</span>
        <span className="grow">模型</span>
        <span>综合分</span>
        <span className="rp-cost">每次</span>
        <span className="check" />
      </div>

      <div className={`rp-pane ${tab === 'cap' ? 'on' : ''}`}>
        {visibleCap.map((r, i) => (
          <button
            key={r.modelId}
            type="button"
            className="menu-item rp-row"
            onClick={() => onSelect(r.modelId)}
          >
            <span className="rk num">{i + 1}</span>
            <span className="grow ellipsis">{r.modelName}</span>
            <span className="num">{r.score.toFixed(1)}</span>
            <span className="num rp-cost">{fmtCost(r.cost)}</span>
            <span className="check">
              {value === r.modelId ? <Icon name="check" size="sm" /> : null}
            </span>
          </button>
        ))}
      </div>

      <div className={`rp-pane ${tab === 'par' ? 'on' : ''}`}>
        <div className="menu-label">最优前沿</div>
        {frontier.map((r, i) => (
          <button
            key={r.modelId}
            type="button"
            className="menu-item rp-row"
            onClick={() => onSelect(r.modelId)}
          >
            <span className="rk num">{i + 1}</span>
            <span className="grow ellipsis">{r.modelName}</span>
            <span className="num">{r.score.toFixed(1)}</span>
            <span className="num rp-cost">{fmtCost(r.cost)}</span>
            <span className="check">
              {value === r.modelId ? <Icon name="check" size="sm" /> : null}
            </span>
          </button>
        ))}
        {rest.length > 0 && (
          <>
            <div className="menu-label">其他</div>
            {rest.map((r, i) => (
              <button
                key={r.modelId}
                type="button"
                className="menu-item rp-row dim"
                onClick={() => onSelect(r.modelId)}
              >
                <span className="rk num">{frontier.length + i + 1}</span>
                <span className="grow ellipsis">{r.modelName}</span>
                <span className="num">{r.score.toFixed(1)}</span>
                <span className="num rp-cost">{fmtCost(r.cost)}</span>
                <span className="check">
                  {value === r.modelId ? <Icon name="check" size="sm" /> : null}
                </span>
              </button>
            ))}
          </>
        )}
      </div>
    </>
  );
};

/* ---------------------------------------------------------- popover menu */
export interface PopoverMenuItemProps {
  label: React.ReactNode;
  icon?: IconName;
  sub?: React.ReactNode;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  active?: boolean;
  onClick?: () => void;
}

export const PopoverMenuItem: React.FC<PopoverMenuItemProps> = ({
  label,
  icon,
  sub,
  checked,
  danger,
  disabled,
  active,
  onClick,
}) => (
  <button
    type="button"
    disabled={disabled}
    className={`menu-item ${danger ? 'danger' : ''} ${active ? 'kb' : ''}`.trim()}
    onClick={onClick}
  >
    {icon && (
      <span className="muted" style={{ display: 'grid' }}>
        <Icon name={icon} size="sm" />
      </span>
    )}
    <span className="grow ellipsis">{label}</span>
    {sub && <span className="sub">{sub}</span>}
    {checked && (
      <span className="check">
        <Icon name="check" size="sm" />
      </span>
    )}
  </button>
);

export interface PopoverMenuProps {
  open: boolean;
  anchor: PopoverAnchor | null;
  onClose: () => void;
  children: React.ReactNode;
}

export const PopoverMenu: React.FC<PopoverMenuProps> = ({
  open,
  anchor,
  onClose,
  children,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchor) {
      setPos(null);
      return;
    }
    const el = menuRef.current;
    if (!el) {
      setPos({ left: anchor.x, top: anchor.y });
      return;
    }
    const rect = el.getBoundingClientRect();
    let left = anchor.x;
    let top = anchor.y;
    if (left + rect.width > window.innerWidth - 8) {
      left = Math.max(8, (anchor.right ?? anchor.x) - rect.width);
    }
    if (top + rect.height > window.innerHeight - 8) {
      top = Math.max(8, (anchor.top ?? anchor.y) - rect.height - 6);
    }
    setPos({ left, top });
  }, [open, anchor, children]);

  useEffect(() => {
    if (!open) return;
    const onResize = () => onClose();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [open, onClose]);

  if (!open || !anchor) return null;

  return createPortal(
    <>
      <div className="layer clear" onClick={onClose} />
      <div
        ref={menuRef}
        className="menu"
        style={{
          left: pos?.left ?? anchor.x,
          top: pos?.top ?? anchor.y,
        }}
      >
        {children}
      </div>
    </>,
    document.body,
  );
};

/* ----------------------------------------------------------- modal shell */
export interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  footer?: React.ReactNode;
  size?: 'default' | 'wide' | 'palette';
  children: React.ReactNode;
}

export const ModalShell: React.FC<ModalShellProps> = ({
  open,
  onClose,
  title,
  footer,
  size = 'default',
  children,
}) => {
  if (!open) return null;

  const sizeClass = size === 'wide' ? 'wide' : size === 'palette' ? 'palette' : '';

  return createPortal(
    <div
      className="modal-scrim"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={`modal ${sizeClass}`.trim()} role="dialog" aria-modal="true">
        {size === 'palette' ? (
          children
        ) : (
          <>
            {title !== undefined && (
              <div className="modal-head">
                <div className="modal-title">{title}</div>
                <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
                  <Icon name="x" />
                </button>
              </div>
            )}
            <div className="modal-body">{children}</div>
            {footer && <div className="modal-foot">{footer}</div>}
          </>
        )}
      </div>
    </div>,
    document.body,
  );
};

/* --------------------------------------------------------- tooltip layer */
/**
 * Global hover tooltip engine matching Prototype/app/core.js `[data-tip]`.
 * Rail buttons show tooltips to their right; all other elements show below/above.
 */
export const TooltipLayer: React.FC = () => {
  const [tip, setTip] = useState<{ text: string; left: number; top: number } | null>(null);
  const tipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let activeTarget: HTMLElement | null = null;

    const positionFor = (el: HTMLElement) => {
      const text = el.dataset.tip;
      if (!text) {
        setTip(null);
        return;
      }
      const r = el.getBoundingClientRect();
      const approxW = text.length * 11 + 18;
      const approxH = 28;
      if (el.closest('.rail')) {
        setTip({
          text,
          left: r.right + 8,
          top: r.top + r.height / 2 - approxH / 2,
        });
      } else {
        let left = r.left + r.width / 2 - approxW / 2;
        left = Math.max(6, Math.min(window.innerWidth - approxW - 6, left));
        let top = r.bottom + 6;
        if (top + approxH > window.innerHeight - 6) {
          top = r.top - approxH - 6;
        }
        setTip({ text, left, top });
      }
    };

    const onOver = (e: MouseEvent) => {
      const target = (e.target as HTMLElement | null)?.closest?.('[data-tip]') as HTMLElement | null;
      if (target !== activeTarget) {
        activeTarget = target;
        if (target) positionFor(target);
        else setTip(null);
      }
    };

    const onHide = () => {
      activeTarget = null;
      setTip(null);
    };

    document.addEventListener('mouseover', onOver);
    document.addEventListener('mousedown', onHide);
    window.addEventListener('scroll', onHide, true);
    window.addEventListener('hashchange', onHide);
    return () => {
      document.removeEventListener('mouseover', onOver);
      document.removeEventListener('mousedown', onHide);
      window.removeEventListener('scroll', onHide, true);
      window.removeEventListener('hashchange', onHide);
    };
  }, []);

  useLayoutEffect(() => {
    if (!tip || !tipRef.current) return;
    const el = tipRef.current;
    const w = el.offsetWidth;
    if (tip.left + w > window.innerWidth - 6) {
      el.style.left = `${Math.max(6, window.innerWidth - w - 6)}px`;
    }
  }, [tip]);

  if (!tip) return null;

  return createPortal(
    <div ref={tipRef} className="tooltip" style={{ left: tip.left, top: tip.top }}>
      {tip.text}
    </div>,
    document.body,
  );
};
