import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { Icon } from '../../components/Icons';
import { useApp } from '../../store/AppContext';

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
 * While `isRunning && onStop`, the Send button transforms in-place into a Stop button.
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
    const trimmed = value.trim();
    if (!trimmed || disabled || isRunning) return;
    setDraft(draftKey, '');
    void onSend(trimmed);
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
              data-tip="停止"
              aria-label="停止"
              onClick={onStop}
            >
              <Icon name="stop" size="sm" />
            </button>
          ) : (
            <button
              type="button"
              className={`send send-btn ${value.trim() && !disabled ? '' : 'off'}`}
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
