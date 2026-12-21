import React from 'react';
import type {
  DiffLine,
  Session,
  SessionViewMode,
  TranscriptItem,
  WorkspaceSnapshot,
} from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import { MarkdownText } from '../../components/MarkdownText';
import { isTurnActive, TurnStatusPill } from '../../components/TurnStatusPill';
import { useApp } from '../../store/AppContext';
import type { ClientTurnState } from '../../types/view-context';
import { AskCardView } from '../chat/AskCardView';
import { getAskById, useChatUiState } from '../chat/chatHelpers';
import { LiveThinkingBlock, LiveToolsList } from '../chat/LiveStreamBlocks';
import { MessageAttachments } from '../chat/MessageAttachments';
import { formatToolDisplay } from '../../utils/toolFormat';
import {
  groupTranscriptIntoBlocks,
  summarizeWorkSteps,
  useSessionUiState,
} from './sessionHelpers';

const DiffBlock: React.FC<{
  title: string;
  meta?: string;
  lines: DiffLine[];
}> = ({ title, meta, lines }) => (
  <div className="diff">
    <div className="diff-head">
      <Icon name="fileCode" size="xs" />
      <span className="grow ellipsis" title={title}>
        {title}
      </span>
      {meta && <span className="muted">{meta}</span>}
    </div>
    <div className="diff-body">
      {lines.map((line, i) => (
        <div
          key={i}
          className={`diff-line ${line.kind === 'add' ? 'add' : line.kind === 'del' ? 'del' : ''}`}
        >
          <span className="ln">{line.line}</span>
          <span className="sg">
            {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '}
          </span>
          <span>{line.code}</span>
        </div>
      ))}
    </div>
  </div>
);

interface TranscriptItemNodeProps {
  item: TranscriptItem;
  index: number;
  sessionId: string;
  mode: SessionViewMode;
  paused: boolean;
  snapshot: WorkspaceSnapshot;
}

const TranscriptItemNode: React.FC<TranscriptItemNodeProps> = ({
  item,
  index,
  sessionId,
  mode,
  paused,
  snapshot,
}) => {
  const { openKeys, toggleOpenKey, openModal } = useApp();
  const chatUi = useChatUiState();
  const sessUi = useSessionUiState();
  const key = `tr-${sessionId}-${mode}-${sessUi.viewEpoch}-${index}`;

  switch (item.k) {
    case 'assistant':
      return (
        <div className="tr-text">
          <MarkdownText text={item.text} />
        </div>
      );

    case 'ask': {
      const ask = getAskById(item.askId, snapshot);
      if (!ask) return null;
      return (
        <div
          id={`anchor-${ask.id}`}
          className={`ask-anchor ${chatUi.locatedId === ask.id ? 'located' : ''}`}
        >
          <AskCardView ask={ask} snapshot={snapshot} where="session" />
        </div>
      );
    }

    case 'handoff':
      return (
        <div className="tr-switch">
          <Icon name="refresh" size="xs" />
          <span>{item.text}</span>
          {item.packetId && (
            <button
              type="button"
              className="text-btn"
              onClick={() => openModal('handoff', { id: item.packetId })}
            >
              查看交接包
            </button>
          )}
        </div>
      );

    case 'think': {
      const trimmed = item.text?.trim() ?? '';
      if (!trimmed && !item.redacted) {
        return null;
      }
      if (item.redacted && !trimmed) {
        const secs = Math.max(1, Math.round(item.secs || 1));
        return (
          <div className="tr-think-redacted">
            <Icon name="sparkles" size="xs" />
            <span>已思考 {secs}s（该模型未开放思考原文）</span>
          </div>
        );
      }
      const defaultOpen = false;
      const isOpen = openKeys[key] ?? defaultOpen;
      const secs = Math.max(1, Math.round(item.secs || 1));
      return (
        <div className={`tr-think ${isOpen ? 'open' : ''}`}>
          <button
            type="button"
            className="tr-think-head"
            onClick={() => toggleOpenKey(key, defaultOpen)}
          >
            <Icon name="sparkles" size="xs" />
            <span>思考了 {secs} 秒</span>
            <Icon name={isOpen ? 'up' : 'down'} size="xs" />
          </button>
          {isOpen && <div className="tr-think-body">{trimmed}</div>}
        </div>
      );
    }

    case 'plan':
      return (
        <div className="tr-plan">
          <div className="tr-plan-head">
            <Icon name="list" size="xs" />
            更新计划
          </div>
          {item.items.map((step, idx) => (
            <div key={idx} className={`plan-item ${step.status}`}>
              <span className="pi">
                {step.status === 'done' ? (
                  <Icon name="check" size="xs" />
                ) : step.status === 'run' ? (
                  <span className="plan-run" />
                ) : (
                  <span className="plan-todo" />
                )}
              </span>
              {step.text}
            </div>
          ))}
        </div>
      );

    case 'tool': {
      const formatted = formatToolDisplay(item.verb, item.arg);
      const hasBody = Boolean(item.out || (item.diff && item.diff.length > 0));
      const hasLongArg =
        formatted.fullArg.includes('\n') || formatted.fullArg.length > 120;
      const canExpand = hasBody || hasLongArg;
      const defaultOpen =
        mode === 'full' ? hasBody : Boolean(item.diff && item.diff.length > 0);
      const isOpen = canExpand && (openKeys[key] ?? defaultOpen);
      const isRunning = Boolean(item.running && !paused);
      const isFailed = !item.running && item.ok === false;

      const headInner = (
        <>
          <span
            className={`bullet ${isRunning ? 'run' : ''}`}
            style={
              isFailed
                ? { background: 'var(--danger)' }
                : item.running && paused
                  ? { background: 'var(--text-400)' }
                  : undefined
            }
          />
          <span className="verb">{formatted.verb}</span>
          <span className="grow ellipsis" title={formatted.fullArg || formatted.arg}>
            {formatted.arg}
          </span>
          <span className="tr-tool-status">
            {isRunning ? (
              <>
                <span className="spinner" />
                <span className="muted">运行中</span>
              </>
            ) : isFailed ? (
              <>
                <span style={{ color: 'var(--danger)' }}>失败</span>
                {item.meta ? <span className="muted">{item.meta}</span> : null}
              </>
            ) : item.meta ? (
              <span className="muted">{item.meta}</span>
            ) : null}
            {canExpand && <Icon name={isOpen ? 'up' : 'down'} size="xs" />}
          </span>
        </>
      );

      return (
        <div className="tr-tool">
          {canExpand ? (
            <button
              type="button"
              className="tr-tool-head"
              onClick={() => toggleOpenKey(key, defaultOpen)}
            >
              {headInner}
            </button>
          ) : (
            <div className="tr-tool-head static">{headInner}</div>
          )}

          {isOpen && item.diff && item.diff.length > 0 && (
            <div className="tr-tool-out">
              <DiffBlock title={formatted.arg || item.arg} meta={item.meta} lines={item.diff} />
            </div>
          )}

          {isOpen && (!item.diff || item.diff.length === 0) && (
            <div className="tr-tool-out">
              {item.out ? (
                <div className="code">{item.out}</div>
              ) : hasLongArg ? (
                <div className="code">{formatted.fullArg}</div>
              ) : null}
            </div>
          )}
        </div>
      );
    }

    case 'diff':
      return <DiffBlock title={item.file} meta={item.meta} lines={item.lines} />;

    case 'cmd': {
      const formatted = formatToolDisplay('Run', item.command);
      const hasOut = Boolean(item.out);
      const hasLongCmd =
        formatted.fullArg.includes('\n') || formatted.fullArg.length > 120;
      const canExpand = hasOut || hasLongCmd;
      const defaultOpen = mode === 'full' && hasOut;
      const isOpen = canExpand && (openKeys[key] ?? defaultOpen);
      const isRunning = Boolean(item.running && !paused);
      const isFailed = typeof item.exitCode === 'number' && item.exitCode !== 0;
      const exitMeta =
        typeof item.exitCode === 'number'
          ? item.exitCode === 0
            ? 'exit 0'
            : `exit ${item.exitCode}`
          : undefined;

      const headInner = (
        <>
          <span
            className={`bullet ${isRunning ? 'run' : ''}`}
            style={
              isFailed
                ? { background: 'var(--danger)' }
                : item.running && paused
                  ? { background: 'var(--text-400)' }
                  : undefined
            }
          />
          <span className="verb">Cmd</span>
          <span className="grow ellipsis" title={formatted.fullArg || item.command}>
            {formatted.arg || item.command}
          </span>
          <span className="tr-tool-status">
            {isRunning ? (
              <>
                <span className="spinner" />
                <span className="muted">运行中</span>
              </>
            ) : exitMeta ? (
              <span
                className={isFailed ? undefined : 'muted'}
                style={isFailed ? { color: 'var(--danger)' } : undefined}
              >
                {exitMeta}
              </span>
            ) : null}
            {canExpand && <Icon name={isOpen ? 'up' : 'down'} size="xs" />}
          </span>
        </>
      );

      return (
        <div className="tr-tool">
          {canExpand ? (
            <button
              type="button"
              className="tr-tool-head"
              onClick={() => toggleOpenKey(key, defaultOpen)}
            >
              {headInner}
            </button>
          ) : (
            <div className="tr-tool-head static">{headInner}</div>
          )}
          {isOpen && (
            <div className="tr-tool-out">
              {item.out ? (
                <div className="code">{item.out}</div>
              ) : hasLongCmd ? (
                <div className="code">{formatted.fullArg}</div>
              ) : null}
            </div>
          )}
        </div>
      );
    }

    default:
      return null;
  }
};

export interface TranscriptViewProps {
  session: Session;
  items: TranscriptItem[];
  mode: SessionViewMode;
  paused: boolean;
  typing: boolean;
  snapshot: WorkspaceSnapshot;
  turnState?: ClientTurnState;
  wsDisconnected?: boolean;
  onRetryTurn?: (prompt: string) => void;
  onDismissTurn?: () => void;
}

/**
 * Renders the session transcript grouped turn-by-turn:
 * User input → optional Handoff brief → folded/expanded work process → final assistant reply & ask cards.
 */
export const TranscriptView: React.FC<TranscriptViewProps> = ({
  session,
  items,
  mode,
  paused,
  typing,
  snapshot,
  turnState,
  wsDisconnected = false,
  onRetryTurn,
  onDismissTurn,
}) => {
  const { openKeys, toggleOpenKey, streamingChunks } = useApp();
  const chatUi = useChatUiState();
  const sessUi = useSessionUiState();
  const blocks = groupTranscriptIntoBlocks(items, session);

  const liveStream = streamingChunks?.[session.id];
  const liveTools = liveStream?.tools ?? [];
  const hasLiveStream = Boolean(
    liveStream &&
      ((liveStream.thinking && liveStream.thinking.trim().length > 0) ||
        liveTools.length > 0 ||
        (liveStream.text && liveStream.text.trim().length > 0)),
  );

  // Show immediate 0ms optimistic user bubble if the newly sent prompt hasn't landed at tail yet
  const lastItem = items[items.length - 1];
  const showOptimisticUser = Boolean(
    turnState?.optimisticPrompt &&
      isTurnActive(turnState.phase) &&
      !(lastItem && lastItem.k === 'user' && lastItem.text.trim() === turnState.optimisticPrompt.trim()),
  );

  return (
    <div className="transcript">
      {items.length === 0 && !typing && !hasLiveStream && !turnState && (
        <div className="empty" style={{ padding: '56px 20px' }}>
          <div className="serif">{session.title}</div>
          <p>当前会话还没有对话记录。在下方输入指令即可直接开始。</p>
        </div>
      )}
      {blocks.map((block) => {
        if (block.kind === 'handoff') {
          return (
            <TranscriptItemNode
              key={block.entry.item.id}
              item={block.entry.item}
              index={block.entry.index}
              sessionId={session.id}
              mode={mode}
              paused={paused}
              snapshot={snapshot}
            />
          );
        }

        const { round } = block;
        const briefKey = `brief-${session.id}-${mode}-${sessUi.viewEpoch}-${round.roundIndex}`;
        const briefDefaultOpen = mode === 'full';
        const briefOpen = openKeys[briefKey] ?? briefDefaultOpen;
        const briefData =
          round.briefEntry && round.briefEntry.item.k === 'brief'
            ? snapshot.dispatchBriefs[round.briefEntry.item.task]
            : undefined;

        const procKey = `proc-${session.id}-${mode}-${sessUi.viewEpoch}-${round.roundIndex}`;
        const procDefaultOpen = mode === 'full' || (mode === 'auto' && round.isLiveRunning);
        const procOpen = openKeys[procKey] ?? procDefaultOpen;
        const summary = summarizeWorkSteps(round.workSteps, round.isLiveRunning);

        return (
          <React.Fragment key={`round-${round.roundIndex}`}>
            {/* User input */}
            {round.userEntry && round.userEntry.item.k === 'user' && (
              <>
                {round.userEntry.item.via && (
                  <div className="tr-via">
                    <Icon name="fork" size="xs" />
                    主 Bot 转来你的原话
                  </div>
                )}
                <div
                  className="tr-user"
                  data-u={round.userOrdinal ?? 0}
                  id={`u-${session.id}-${round.userOrdinal ?? 0}`}
                >
                  <MessageAttachments attachments={round.userEntry.item.attachments} />
                  {round.userEntry.item.text}
                </div>
              </>
            )}

            {/* Main Bot handoff brief */}
            {briefData && (
              <div
                id="anchor-brief"
                className={`tr-brief ask-anchor ${chatUi.locatedId === 'brief' ? 'located' : ''} ${
                  briefOpen ? '' : 'folded'
                }`}
              >
                <button
                  type="button"
                  className="tr-brief-head"
                  onClick={() => toggleOpenKey(briefKey, briefDefaultOpen)}
                >
                  <Icon name="bot" size="xs" />
                  主 Bot 的交接摘要
                  {briefData.reason && (
                    <span className="muted"> · {briefData.reason}</span>
                  )}
                  <span className="grow" />
                  <Icon name={briefOpen ? 'up' : 'down'} size="xs" />
                </button>
                {briefOpen && (
                  <ul>
                    {briefData.summary.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* Folded/expanded work process */}
            {round.workSteps.length > 0 && (
              <div className={`tr-proc ${procOpen ? 'open' : ''}`}>
                <button
                  type="button"
                  className="tr-proc-head"
                  onClick={() => toggleOpenKey(procKey, procDefaultOpen)}
                >
                  {round.isLiveRunning && !paused ? (
                    <>
                      <span className="spinner" />
                      <span className="tr-proc-t">
                        正在工作{summary.activeLabel ? ` · ${summary.activeLabel}` : ''}
                      </span>
                      <span className="muted">{summary.parts.join(' · ')}</span>
                    </>
                  ) : (
                    <>
                      <span className="tr-proc-ic">
                        <Icon name="layers" size="xs" />
                      </span>
                      <span className="tr-proc-t">工作过程</span>
                      <span className="muted">
                        {summary.parts.join(' · ') || '无'}
                      </span>
                    </>
                  )}
                  <span className="grow" />
                  <Icon name={procOpen ? 'up' : 'down'} size="xs" />
                </button>

                {procOpen && (
                  <div className="tr-proc-body">
                    {round.workSteps.map(({ item, index }) => (
                      <TranscriptItemNode
                        key={item.id}
                        item={item}
                        index={index}
                        sessionId={session.id}
                        mode={mode}
                        paused={paused}
                        snapshot={snapshot}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Outputs (final reply & ask cards — NEVER folded) */}
            {round.outputs.map(({ item, index }) => (
              <TranscriptItemNode
                key={item.id}
                item={item}
                index={index}
                sessionId={session.id}
                mode={mode}
                paused={paused}
                snapshot={snapshot}
              />
            ))}
          </React.Fragment>
        );
      })}

      {/* Immediate 0ms optimistic user prompt before Hub snapshot commits */}
      {showOptimisticUser && turnState?.optimisticPrompt && (
        <div className="tr-user" style={{ opacity: 0.78 }}>
          {turnState.optimisticPrompt}
        </div>
      )}

      {/* Live incremental streaming output from active CLI turn */}
      {hasLiveStream && liveStream && (
        <>
          {liveStream.thinking && (
            <LiveThinkingBlock
              text={liveStream.thinking}
              hasTextStarted={Boolean(liveStream.text.trim())}
            />
          )}
          {liveTools.length > 0 && <LiveToolsList tools={liveTools} />}
          {liveStream.text && (
            <div className="tr-text">
              <MarkdownText text={liveStream.text} streaming />
            </div>
          )}
        </>
      )}

      {/* Live borderless inline turn status indicator */}
      {turnState && (
        <TurnStatusPill
          turn={turnState}
          wsDisconnected={wsDisconnected}
          hasActiveToolStep={Boolean(liveTools.some((t) => t.running))}
          hasStreamingText={Boolean(liveStream?.text?.trim())}
          onRetry={onRetryTurn}
          onDismiss={onDismissTurn}
        />
      )}

      {typing && !hasLiveStream && !turnState && (
        <div className="tr-think">
          <div className="tr-think-head live">
            <span className="spinner" />
            <span>正在思考</span>
          </div>
        </div>
      )}
    </div>
  );
};
