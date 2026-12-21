import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icons';
import { formatElapsed, useElapsedMs } from '../../components/TurnStatusPill';
import type { LiveToolStep } from '../../types/view-context';
import { formatToolDisplay } from '../../utils/toolFormat';
import { useSmoothStreamText } from '../../utils/useSmoothStreamText';

export interface LiveThinkingBlockProps {
  text: string;
  hasTextStarted: boolean;
}

/**
 * Live streaming thinking block:
 * - While `hasTextStarted === false`: expanded in a bounded scrollable `.tr-think-body`
 *   (max-height: 220px via views.css) with a live elapsed timer (`思考中 3.4s`).
 *   Only auto-scrolls to bottom when the user has not scrolled up (`atLiveEdgeRef`).
 * - Once `hasTextStarted === true`: automatically collapses to a compact 1-line toggle
 *   (`思考完成（点击展开）`) unless the user explicitly clicked to keep it open.
 */
export const LiveThinkingBlock: React.FC<LiveThinkingBlockProps> = ({
  text,
  hasTextStarted,
}) => {
  const [userOverride, setUserOverride] = useState<boolean | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const atLiveEdgeRef = useRef<boolean>(true);
  const startedAtRef = useRef<number>(Date.now());

  const isOpen = userOverride !== null ? userOverride : !hasTextStarted;
  const elapsedMs = useElapsedMs(!hasTextStarted, startedAtRef.current);
  const displayedText = useSmoothStreamText(text, !hasTextStarted);

  useEffect(() => {
    if (isOpen && !hasTextStarted && atLiveEdgeRef.current && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [displayedText, isOpen, hasTextStarted]);

  const handleScroll = () => {
    const el = bodyRef.current;
    if (!el) return;
    atLiveEdgeRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 8;
  };

  if (!text.trim()) return null;

  return (
    <div className={`tr-think ${isOpen ? 'open' : ''}`}>
      <button
        type="button"
        className="tr-think-head"
        onClick={() => setUserOverride(!isOpen)}
      >
        {hasTextStarted ? (
          <Icon name="sparkles" size="xs" />
        ) : (
          <span className="spinner" />
        )}
        <span>
          {hasTextStarted
            ? isOpen
              ? '思考完成（点击收起）'
              : '思考完成（点击展开）'
            : `思考中 ${formatElapsed(elapsedMs)}`}
        </span>
        <Icon name={isOpen ? 'up' : 'down'} size="xs" />
      </button>
      {isOpen && (
        <div ref={bodyRef} className="tr-think-body" onScroll={handleScroll}>
          {displayedText}
          {!hasTextStarted && <span className="md-stream-caret" aria-hidden="true" />}
        </div>
      )}
    </div>
  );
};

export interface LiveToolsListProps {
  tools: LiveToolStep[];
}

/**
 * Renders ALL live tool steps (`LiveToolStep[]`) in real time with normalized verb/arg,
 * non-wrapping `.tr-tool-status` badges, and bounded scrollable container when > 6 tools.
 */
export const LiveToolsList: React.FC<LiveToolsListProps> = ({ tools }) => {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  if (tools.length === 0) return null;

  const isBounded = tools.length > 6;

  return (
    <div
      style={
        isBounded
          ? {
              maxHeight: 280,
              overflowY: 'auto',
              overscrollBehavior: 'contain',
              scrollbarWidth: 'thin',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }
          : { display: 'flex', flexDirection: 'column', gap: 4 }
      }
    >
      {tools.map((tool) => {
        const formatted = formatToolDisplay(tool.verb, tool.arg);
        const hasOut = Boolean(tool.out && tool.out.trim().length > 0);
        const hasExpandedArg =
          formatted.fullArg.includes('\n') || formatted.fullArg.length > 120;
        const canExpand = hasOut || hasExpandedArg;
        const isOpen = canExpand && Boolean(expanded[tool.callId]);
        const isFailed = !tool.running && tool.ok === false;

        const headContent = (
          <>
            <span
              className={`bullet ${tool.running ? 'run' : ''}`}
              style={isFailed ? { background: 'var(--danger)' } : undefined}
            />
            <span className="verb">{formatted.verb}</span>
            <span className="grow ellipsis" title={formatted.fullArg || formatted.arg}>
              {formatted.arg}
            </span>
            <span className="tr-tool-status">
              {tool.running ? (
                <>
                  <span className="spinner" />
                  <span className="muted">运行中</span>
                </>
              ) : isFailed ? (
                <span style={{ color: 'var(--danger)' }}>失败</span>
              ) : (
                <span style={{ color: 'var(--ok)', display: 'grid' }}>
                  <Icon name="check" size="xs" />
                </span>
              )}
              {canExpand && <Icon name={isOpen ? 'up' : 'down'} size="xs" />}
            </span>
          </>
        );

        return (
          <div key={tool.callId} className="tr-tool tr-tool-live-enter">
            {canExpand ? (
              <button
                type="button"
                className="tr-tool-head"
                onClick={() =>
                  setExpanded((prev) => ({
                    ...prev,
                    [tool.callId]: !prev[tool.callId],
                  }))
                }
              >
                {headContent}
              </button>
            ) : (
              <div className="tr-tool-head static">{headContent}</div>
            )}

            {isOpen && (
              <div className="tr-tool-out">
                {hasExpandedArg && !hasOut && (
                  <div className="code">{formatted.fullArg}</div>
                )}
                {hasOut && <div className="code">{tool.out}</div>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
