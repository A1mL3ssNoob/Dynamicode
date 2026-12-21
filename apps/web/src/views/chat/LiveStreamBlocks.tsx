import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icons';
import type { LiveToolStep } from '../../types/view-context';

export interface LiveThinkingBlockProps {
  text: string;
  hasTextStarted: boolean;
}

/**
 * Live streaming thinking block:
 * - While `hasTextStarted === false`: expanded in a bounded scrollable `.tr-think-body`
 *   (max-height: 220px via views.css) and auto-scrolls to bottom as new tokens arrive.
 * - Once `hasTextStarted === true`: automatically collapses to a compact 1-line toggle
 *   (`思考完成（点击展开）`) unless the user explicitly clicked to keep it open.
 */
export const LiveThinkingBlock: React.FC<LiveThinkingBlockProps> = ({
  text,
  hasTextStarted,
}) => {
  const [userOverride, setUserOverride] = useState<boolean | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const isOpen = userOverride !== null ? userOverride : !hasTextStarted;

  useEffect(() => {
    if (isOpen && !hasTextStarted && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [text, isOpen, hasTextStarted]);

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
            : '正在思考'}
        </span>
        <Icon name={isOpen ? 'up' : 'down'} size="xs" />
      </button>
      {isOpen && (
        <div ref={bodyRef} className="tr-think-body">
          {text}
        </div>
      )}
    </div>
  );
};

export interface LiveToolsListProps {
  tools: LiveToolStep[];
}

/**
 * Renders ALL live tool steps (`LiveToolStep[]`) in real time with running spinner,
 * completion status (check / failed), and clickable bounded-scroll `.code` output.
 */
export const LiveToolsList: React.FC<LiveToolsListProps> = ({ tools }) => {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  if (tools.length === 0) return null;

  return (
    <>
      {tools.map((tool) => {
        const hasOut = Boolean(tool.out && tool.out.trim().length > 0);
        const isOpen = Boolean(expanded[tool.callId]);
        const isFailed = !tool.running && tool.ok === false;

        return (
          <div key={tool.callId} className="tr-tool">
            <button
              type="button"
              className="tr-tool-head"
              onClick={() => {
                if (hasOut) {
                  setExpanded((prev) => ({
                    ...prev,
                    [tool.callId]: !prev[tool.callId],
                  }));
                }
              }}
            >
              <span
                className={`bullet ${tool.running ? 'run' : ''}`}
                style={isFailed ? { background: 'var(--danger)' } : undefined}
              />
              <span className="verb">{tool.verb}</span>
              <span className="grow ellipsis">{tool.arg}</span>
              {tool.running ? (
                <>
                  <span className="spinner" />
                  <span className="muted">运行中</span>
                </>
              ) : isFailed ? (
                <span className="muted" style={{ color: 'var(--danger)' }}>
                  失败
                </span>
              ) : (
                <span style={{ color: 'var(--ok)', display: 'grid' }}>
                  <Icon name="check" size="xs" />
                </span>
              )}
              {hasOut && <Icon name={isOpen ? 'up' : 'down'} size="xs" />}
            </button>

            {isOpen && hasOut && (
              <div className="tr-tool-out">
                <div className="code">{tool.out}</div>
              </div>
            )}
          </div>
        );
      })}
    </>
  );
};
