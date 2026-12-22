import React, { useEffect, useState } from 'react';
import { Icon } from './Icons';
import type {
  ClientTurnPhase,
  ClientTurnState,
  StreamingChunkState,
} from '../types/view-context';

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

/** Shorter waits show only the dots: text that flashes past is noise. */
const WAIT_TEXT_AFTER_MS = 3_000;
const WAIT_SLOW_AFTER_MS = 15_000;

/**
 * True while the turn is running and nothing on screen is moving yet. Once text, thinking or a
 * running tool step is visible, that content is the progress indicator.
 */
export function isTurnWaiting(
  turn: ClientTurnState | undefined,
  live?: StreamingChunkState,
): boolean {
  if (!turn || !isTurnActive(turn.phase) || turn.phase === 'streaming') return false;
  if (live?.tools.some((t) => t.running)) return false;
  return !(live?.thinking.trim() && !live.text.trim());
}

function waitTextFor(turn: ClientTurnState, elapsedMs: number): string {
  if (elapsedMs < WAIT_TEXT_AFTER_MS) return '';
  const elapsed = formatElapsed(Math.floor(elapsedMs / 1000) * 1000).replace('.0s', 's');
  if (turn.phase === 'connecting') return `正在启动模型 ${elapsed}`;
  const silentMs = turn.startedAt + elapsedMs - turn.updatedAt;
  return silentMs > WAIT_SLOW_AFTER_MS ? `响应比平时慢 ${elapsed}` : elapsed;
}

/** The three dots that stand in for a reply that has not started. */
export const WaitingDots: React.FC<{ text?: string }> = ({ text }) => (
  <div className="turn-wait" role="status">
    <span className="typing" aria-label="正在等待回复">
      <i />
      <i />
      <i />
    </span>
    {text && (
      <span className="num" aria-hidden="true">
        {text}
      </span>
    )}
  </div>
);

export interface TurnStatusPillProps {
  turn: ClientTurnState;
  /** Live output already on screen for this turn */
  live?: StreamingChunkState;
  onRetry?: (prompt: string) => void;
  onDismiss?: () => void;
}

/** Progress of one turn: dots while waiting, one line with retry when it failed or stopped. */
export const TurnStatusPill: React.FC<TurnStatusPillProps> = ({
  turn,
  live,
  onRetry,
  onDismiss,
}) => {
  const waiting = isTurnWaiting(turn, live);
  const elapsedMs = useElapsedMs(waiting, turn.startedAt);
  const isError = turn.phase === 'failed';
  const isAborted = turn.phase === 'aborted';

  if (isError || isAborted) {
    const readableErr = isError ? formatReadableError(turn.error || turn.detail) : '';
    return (
      <div className="turn-pill" role="status">
        <div className="turn-pill-row">
          <span className={`turn-pill-dot ${isError ? 'err' : 'muted'}`} />
          <span className={`turn-pill-stage ${isError ? 'err' : ''}`}>{isError ? '执行失败' : '已停止'}</span>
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

  return waiting ? <WaitingDots text={waitTextFor(turn, elapsedMs)} /> : null;
};
