import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icons';
import { useApp } from '../../store/AppContext';

const STOP_LANDED_CLICK_GUARD_MS = 500;

export interface ChatComposerProps {
  draftKey: string;
  placeholder: string;
  onSend: (text: string) => void | Promise<void>;
  barLeft?: React.ReactNode;
  barRight?: React.ReactNode;
  rows?: number;
  disabled?: boolean;
  isRunning?: boolean;
  onStop?: () => void;
  inputId?: string;
}

/**
 * Auto-sizing composer matching Prototype/app/views/chat.js `composer()` and tokens.css `.composer`.
 * Enter submits, Shift+Enter inserts a newline, IME composition is respected.
 * While `isRunning && onStop`, the Send button transforms in-place into a Stop button,
 * with a 500ms landed-click guard so double-clicking Stop can never accidentally submit draft text.
 */
export const ChatComposer: React.FC<ChatComposerProps> = ({
  draftKey,
  placeholder,
  onSend,
  barLeft,
  barRight,
  rows = 1,
  disabled = false,
  isRunning = false,
  onStop,
  inputId,
}) => {
  const { drafts, setDraft } = useApp();
  const value = drafts[draftKey] ?? '';
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const prevIsRunningRef = useRef<boolean>(isRunning);
  const stopGuardUntilRef = useRef<number>(0);
  const [stopping, setStopping] = useState<boolean>(false);

  // 500ms landed-click guard when transitioning running -> idle
  useEffect(() => {
    if (prevIsRunningRef.current && !isRunning) {
      stopGuardUntilRef.current = Date.now() + STOP_LANDED_CLICK_GUARD_MS;
      setStopping(false);
    }
    prevIsRunningRef.current = isRunning;
  }, [isRunning]);

  const autosize = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(200, el.scrollHeight)}px`;
  };

  useLayoutEffect(() => {
    autosize();
  }, [value]);

  useEffect(() => {
    autosize();
  }, []);

  const handleSubmit = () => {
    if (Date.now() < stopGuardUntilRef.current) return;
    const trimmed = value.trim();
    if (!trimmed || disabled || isRunning) return;
    setDraft(draftKey, '');
    void onSend(trimmed);
  };

  const handleStopClick = () => {
    if (!onStop || stopping) return;
    setStopping(true);
    stopGuardUntilRef.current = Date.now() + STOP_LANDED_CLICK_GUARD_MS;
    onStop();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (!isRunning) {
        handleSubmit();
      }
    }
  };

  const showStop = Boolean(isRunning && onStop);
  const sendDisabled = !value.trim() || disabled;

  return (
    <div className="composer-wrap">
      <div className="composer">
        <textarea
          ref={textareaRef}
          id={inputId ?? `cmp-${draftKey}`}
          data-draft={draftKey}
          rows={rows}
          placeholder={placeholder}
          value={value}
          disabled={disabled}
          onChange={(e) => setDraft(draftKey, e.target.value)}
          onKeyDown={handleKeyDown}
        />
        <div className="bar">
          {barLeft}
          <div className="grow" />
          {barRight}
          {showStop ? (
            <button
              type="button"
              className="send send-btn stop"
              data-tip={stopping ? '正在停止…' : '停止'}
              aria-label={stopping ? '正在停止' : '停止'}
              disabled={stopping}
              style={stopping ? { opacity: 0.65 } : undefined}
              onClick={handleStopClick}
            >
              {stopping ? <span className="spinner" /> : <Icon name="stop" size="sm" />}
            </button>
          ) : (
            <button
              type="button"
              className={`send send-btn ${sendDisabled ? 'off' : ''}`}
              disabled={sendDisabled}
              data-tip="发送 Enter"
              aria-label="发送"
              onClick={handleSubmit}
            >
              <Icon name="arrowUp" size="sm" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
