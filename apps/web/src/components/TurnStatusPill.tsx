import React, { useEffect, useState } from 'react';
import { Icon } from './Icons';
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

function extractMessageFromJson(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const obj = value as Record<string, unknown>;
  if (typeof obj.message === 'string' && obj.message.trim()) {
    return obj.message.trim();
  }
  if (obj.error) {
    if (typeof obj.error === 'string' && obj.error.trim()) return obj.error.trim();
    const nested = extractMessageFromJson(obj.error);
    if (nested) return nested;
  }
  if (obj.detail && typeof obj.detail === 'string' && obj.detail.trim()) {
    return obj.detail.trim();
  }
  return null;
}

/**
 * Unwraps nested JSON error payloads (e.g. `API Error: 400 {"error":{"message":"..."}}`)
 * into concise, human-readable text.
 */
export function formatReadableError(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  // Direct JSON payload
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const msg = extractMessageFromJson(JSON.parse(trimmed));
      if (msg) return msg;
    } catch {
      // fall through
    }
  }

  // Embedded JSON payload after prefix (e.g. "API Error: 429 {...}")
  const braceIdx = trimmed.indexOf('{');
  const lastBraceIdx = trimmed.lastIndexOf('}');
  if (braceIdx >= 0 && lastBraceIdx > braceIdx) {
    const prefix = trimmed.slice(0, braceIdx).trim().replace(/[:：]\s*$/, '');
    const jsonPart = trimmed.slice(braceIdx, lastBraceIdx + 1);
    try {
      const msg = extractMessageFromJson(JSON.parse(jsonPart));
      if (msg) {
        return prefix && prefix.length <= 32 ? `${prefix}：${msg}` : msg;
      }
    } catch {
      // fall through
    }
  }

  return trimmed.replace(/\\n/g, ' ').replace(/\s+/g, ' ');
}

function stageLabelFor(turn: ClientTurnState): string {
  switch (turn.phase) {
    case 'sending':
      return '正在发送…';
    case 'queued':
      return '已送达，准备启动…';
    case 'connecting':
      return '正在启动模型…';
    case 'waiting_model':
      return '等待模型响应…';
    case 'thinking':
      return '思考中…';
    case 'tool_calling':
      return '处理中…';
    case 'streaming':
      return '正在输出…';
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
  /** True when a native tool step is already rendered in the transcript */
  hasActiveToolStep?: boolean;
  /** True when live assistant text is already streaming in the transcript */
  hasStreamingText?: boolean;
  /** @deprecated Stop button now lives in-place inside ChatComposer */
  onStop?: () => void;
  onRetry?: (prompt: string) => void;
  onDismiss?: () => void;
  className?: string;
}

/**
 * Quiet, borderless inline status line sitting naturally in the transcript flow
 * (`dot + muted stage label + tabular elapsed timer`), matching Claude Code / T3 Code.
 */
export const TurnStatusPill: React.FC<TurnStatusPillProps> = ({
  turn,
  wsDisconnected = false,
  hasActiveToolStep = false,
  hasStreamingText = false,
  onRetry,
  onDismiss,
  className = '',
}) => {
  const active = isTurnActive(turn.phase);
  const elapsedMs = useElapsedMs(active, turn.startedAt);

  if (turn.phase === 'completed') return null;
  if (!wsDisconnected && turn.phase === 'tool_calling' && hasActiveToolStep) return null;
  if (!wsDisconnected && turn.phase === 'streaming' && hasStreamingText) return null;

  const idleSinceUpdateMs = active
    ? Math.max(0, turn.startedAt + elapsedMs - turn.updatedAt)
    : 0;
  const isSlow = active && idleSinceUpdateMs > 15_000;
  const isError = turn.phase === 'failed';
  const isAborted = turn.phase === 'aborted';
  const label = stageLabelFor(turn);

  if (isError || isAborted) {
    const readableErr = formatReadableError(turn.error || turn.detail);
    return (
      <div className={`turn-pill turn-pill-err ${className}`.trim()} role="status">
        <div className="turn-pill-row">
          <span className={`turn-pill-dot ${isError ? 'err' : 'muted'}`} />
          <span className={`turn-pill-stage ${isError ? 'err' : ''}`}>{label}</span>
          {readableErr && (
            <span className="turn-pill-inline-err">{readableErr}</span>
          )}
          {onRetry && turn.optimisticPrompt && (
            <button
              type="button"
              className="text-btn"
              style={{ fontSize: 12.5, marginLeft: 4, flex: 'none', whiteSpace: 'nowrap' }}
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
              style={{ width: 22, height: 22 }}
              aria-label="关闭"
              onClick={onDismiss}
            >
              <Icon name="x" size="xs" />
            </button>
          )}
        </div>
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
            wsDisconnected ? 'err' : isSlow ? 'slow' : 'active'
          }`}
        />
        <span className="turn-pill-stage ellipsis">
          {wsDisconnected ? '与本地引擎连接中断，正在重连…' : label}
        </span>
        {active && (
          <span className="inline-elapsed num">{formatElapsed(elapsedMs)}</span>
        )}
        {isSlow && !wsDisconnected && (
          <span className="turn-pill-slow-note">
            响应较慢（已等待 {Math.floor(idleSinceUpdateMs / 1000)}s），仍在运行中
          </span>
        )}
      </div>
    </div>
  );
};
