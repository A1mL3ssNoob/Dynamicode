import React, { useEffect, useState } from 'react';
import { Icon } from './Icons';
import { EFFORT_LABELS } from './Primitives';
import type { ClientTurnPhase, ClientTurnState } from '../types/view-context';

export type { ClientTurnPhase, ClientTurnState };

const ACTIVE_PHASES = new Set<ClientTurnPhase>([
  'sending',
  'queued',
  'connecting',
  'waiting_model',
  'thinking',
  'tool_calling',
  'streaming',
]);

export function isTurnActive(phase: ClientTurnPhase | undefined): boolean {
  return Boolean(phase && ACTIVE_PHASES.has(phase));
}

/**
 * Ticks every 200ms while `active` is true so users always see smooth live
 * elapsed feedback (`0.4s`, `2.3s`, `14s`, `1m 05s`).
 */
export function useElapsedMs(active: boolean, startedAt?: number): number {
  const [now, setNow] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = window.setInterval(() => {
      setNow(Date.now());
    }, 200);
    return () => window.clearInterval(id);
  }, [active, startedAt]);

  if (!startedAt) return 0;
  return Math.max(0, now - startedAt);
}

export function formatElapsed(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < 10_000) {
    return `${(safe / 1000).toFixed(1)}s`;
  }
  const totalSecs = Math.floor(safe / 1000);
  if (totalSecs < 60) {
    return `${totalSecs}s`;
  }
  const mins = Math.floor(totalSecs / 60);
  const secs = totalSecs % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

function stageLabelFor(turn: ClientTurnState): string {
  switch (turn.phase) {
    case 'sending':
      return '正在发送到引擎…';
    case 'queued':
      return '引擎已接收，准备启动…';
    case 'connecting':
      return '正在启动模型进程…';
    case 'waiting_model':
      return '已送达模型，等待首字响应…';
    case 'thinking':
      return '模型思考中…';
    case 'tool_calling':
      return `正在调用工具：${turn.toolName || '执行中'}`;
    case 'streaming':
      return '正在输出回复…';
    case 'completed':
      return '已完成';
    case 'failed':
      return '执行失败';
    case 'aborted':
      return '已停止';
    default:
      return '处理中…';
  }
}

export interface TurnStatusPillProps {
  turn: ClientTurnState;
  wsDisconnected?: boolean;
  onStop?: () => void;
  onRetry?: (prompt: string) => void;
  onDismiss?: () => void;
  className?: string;
}

export const TurnStatusPill: React.FC<TurnStatusPillProps> = ({
  turn,
  wsDisconnected = false,
  onStop,
  onRetry,
  onDismiss,
  className = '',
}) => {
  const active = isTurnActive(turn.phase);
  const elapsedMs = useElapsedMs(active, turn.startedAt);
  const idleSinceUpdateMs = active
    ? Math.max(0, turn.startedAt + elapsedMs - turn.updatedAt)
    : 0;
  const isSlow = active && idleSinceUpdateMs > 15_000;
  const isError = turn.phase === 'failed';
  const isAborted = turn.phase === 'aborted';

  const label = stageLabelFor(turn);
  const showDetail = Boolean(turn.detail && turn.detail !== label);
  const effortLabel = turn.effort ? EFFORT_LABELS[turn.effort] : null;

  if (isError || isAborted) {
    return (
      <div className={`turn-pill turn-pill-err ${className}`.trim()} role="status">
        <div className="turn-pill-row">
          <span className={`turn-pill-dot ${isError ? 'err' : 'muted'}`} />
          <span className="turn-pill-stage">{label}</span>
          {turn.model && (
            <span className="turn-pill-chip">
              {turn.model}
              {effortLabel ? ` · ${effortLabel}` : ''}
            </span>
          )}
          <div className="grow" />
          {onRetry && turn.optimisticPrompt && (
            <button
              type="button"
              className="btn"
              style={{ height: 26, padding: '0 10px', fontSize: 12.5 }}
              onClick={() => onRetry(turn.optimisticPrompt!)}
            >
              <Icon name="refresh" size="xs" />
              重试
            </button>
          )}
          {onDismiss && (
            <button
              type="button"
              className="icon-btn"
              style={{ width: 26, height: 26 }}
              aria-label="关闭"
              onClick={onDismiss}
            >
              <Icon name="x" size="xs" />
            </button>
          )}
        </div>
        {(turn.error || showDetail) && (
          <div className="turn-pill-sub err">
            {turn.error || turn.detail}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={`turn-pill ${isSlow ? 'turn-pill-slow' : ''} ${wsDisconnected ? 'turn-pill-warn' : ''} ${className}`.trim()}
      role="status"
      aria-live="polite"
    >
      <div className="turn-pill-row">
        <span
          className={`turn-pill-dot ${
            wsDisconnected
              ? 'err'
              : turn.phase === 'completed'
                ? 'ok'
                : isSlow
                  ? 'slow'
                  : 'active'
          }`}
        />
        <span className="turn-pill-stage ellipsis">{label}</span>
        {active && (
          <span className="inline-elapsed num">{formatElapsed(elapsedMs)}</span>
        )}
        {turn.model && (
          <span className="turn-pill-chip ellipsis">
            {turn.model}
            {effortLabel ? ` · ${effortLabel}` : ''}
          </span>
        )}
        <div className="grow" />
        {active && onStop && (
          <button
            type="button"
            className="btn ghost"
            style={{ height: 26, padding: '0 8px', fontSize: 12.5 }}
            onClick={onStop}
          >
            <Icon name="stop" size="xs" />
            停止
          </button>
        )}
      </div>

      {showDetail && <div className="turn-pill-sub">{turn.detail}</div>}

      {isSlow && !wsDisconnected && (
        <div className="turn-pill-sub slow">
          模型响应较慢（已等待 {Math.floor(idleSinceUpdateMs / 1000)}s），进程仍在运行中
        </div>
      )}

      {wsDisconnected && (
        <div className="turn-pill-sub err">
          与本地引擎连接中断，正在重连…
        </div>
      )}
    </div>
  );
};
