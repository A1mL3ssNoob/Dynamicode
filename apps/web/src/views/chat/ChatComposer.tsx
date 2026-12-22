import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MessageAttachment } from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import { useApp } from '../../store/AppContext';
import { uploadComposerFile } from './MessageAttachments';

const STOP_LANDED_CLICK_GUARD_MS = 500;

export interface ComposerAttachHelpers {
  openImagePicker: () => void;
  openFilePicker: () => void;
}

export interface ChatComposerProps {
  draftKey: string;
  placeholder: string;
  onSend: (text: string, attachments?: MessageAttachment[]) => void | Promise<void>;
  barLeft?: React.ReactNode;
  renderBarLeft?: (helpers: ComposerAttachHelpers) => React.ReactNode;
  barRight?: React.ReactNode;
  rows?: number;
  disabled?: boolean;
  isRunning?: boolean;
  onStop?: () => void;
  enableAttachments?: boolean;
  inputId?: string;
}

interface PendingAttachment {
  localId: string;
  name: string;
  isImage: boolean;
  previewUrl?: string;
  uploading: boolean;
  attachment?: MessageAttachment;
}

/**
 * Auto-sizing composer matching Prototype/app/views/chat.js `composer()` and tokens.css `.composer`.
 * Supports clipboard image/file paste, drag-and-drop, and hidden image/file pickers.
 * Enter submits, Shift+Enter inserts a newline, IME composition is respected.
 * While `isRunning && onStop`, the Send button transforms in-place into a Stop button,
 * with a 500ms landed-click guard so double-clicking Stop can never accidentally submit draft text.
 */
export const ChatComposer: React.FC<ChatComposerProps> = ({
  draftKey,
  placeholder,
  onSend,
  barLeft,
  renderBarLeft,
  barRight,
  rows = 1,
  disabled = false,
  isRunning = false,
  onStop,
  enableAttachments = true,
  inputId,
}) => {
  const { drafts, setDraft, showToast } = useApp();
  const value = drafts[draftKey] ?? '';
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const prevIsRunningRef = useRef<boolean>(isRunning);
  const stopGuardUntilRef = useRef<number>(0);
  const dragCounterRef = useRef<number>(0);
  const previewUrlsRef = useRef<Set<string>>(new Set());

  const [stopping, setStopping] = useState<boolean>(false);
  const [dropActive, setDropActive] = useState<boolean>(false);
  const [pendingAtts, setPendingAtts] = useState<PendingAttachment[]>([]);

  // 500ms landed-click guard when transitioning running -> idle
  useEffect(() => {
    if (prevIsRunningRef.current && !isRunning) {
      stopGuardUntilRef.current = Date.now() + STOP_LANDED_CLICK_GUARD_MS;
      setStopping(false);
    }
    prevIsRunningRef.current = isRunning;
  }, [isRunning]);

  // Revoke any remaining object URLs on unmount
  useEffect(() => {
    const urls = previewUrlsRef.current;
    return () => {
      urls.forEach((u) => URL.revokeObjectURL(u));
      urls.clear();
    };
  }, []);

  const revokeUrl = useCallback((url?: string) => {
    if (!url) return;
    URL.revokeObjectURL(url);
    previewUrlsRef.current.delete(url);
  }, []);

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

  const enqueueFiles = useCallback(
    (incoming: FileList | File[]) => {
      if (!enableAttachments || disabled) return;
      const files = Array.from(incoming).filter((f) => f && f.size >= 0);
      if (files.length === 0) return;

      for (const file of files) {
        const localId = `att-local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const isImage = file.type.startsWith('image/');
        const previewUrl = isImage ? URL.createObjectURL(file) : undefined;
        if (previewUrl) previewUrlsRef.current.add(previewUrl);

        const displayName = file.name || (isImage ? '粘贴图片.png' : '未命名文件');
        setPendingAtts((prev) => [
          ...prev,
          { localId, name: displayName, isImage, previewUrl, uploading: true },
        ]);

        void uploadComposerFile(file)
          .then((uploaded) => {
            setPendingAtts((prev) =>
              prev.map((item) =>
                item.localId === localId
                  ? { ...item, uploading: false, attachment: uploaded }
                  : item,
              ),
            );
          })
          .catch((err) => {
            setPendingAtts((prev) => prev.filter((item) => item.localId !== localId));
            revokeUrl(previewUrl);
            const msg = err instanceof Error ? err.message : '附件上传失败';
            showToast(msg);
          });
      }
    },
    [disabled, enableAttachments, revokeUrl, showToast],
  );

  const removeAttachment = useCallback(
    (localId: string) => {
      setPendingAtts((prev) => {
        const target = prev.find((p) => p.localId === localId);
        if (target?.previewUrl) revokeUrl(target.previewUrl);
        return prev.filter((p) => p.localId !== localId);
      });
    },
    [revokeUrl],
  );

  const openImagePicker = useCallback(() => {
    if (!enableAttachments || disabled) return;
    imageInputRef.current?.click();
  }, [disabled, enableAttachments]);

  const openFilePicker = useCallback(() => {
    if (!enableAttachments || disabled) return;
    fileInputRef.current?.click();
  }, [disabled, enableAttachments]);

  const readyAttachments = pendingAtts
    .filter((p) => !p.uploading && p.attachment)
    .map((p) => p.attachment!);
  const hasUploading = pendingAtts.some((p) => p.uploading);
  const canSend =
    (value.trim().length > 0 || readyAttachments.length > 0) && !hasUploading && !disabled;

  const handleSubmit = () => {
    if (Date.now() < stopGuardUntilRef.current) return;
    if (!canSend || isRunning) return;
    const trimmed = value.trim();
    const attsToSend = readyAttachments.length > 0 ? [...readyAttachments] : undefined;

    setDraft(draftKey, '');
    setPendingAtts((prev) => {
      prev.forEach((p) => revokeUrl(p.previewUrl));
      return [];
    });

    void onSend(trimmed, attsToSend);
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

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!enableAttachments || disabled) return;
    const items = Array.from(e.clipboardData?.items ?? []);
    const filesFromItems: File[] = [];
    for (const item of items) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) filesFromItems.push(f);
      }
    }
    const files =
      filesFromItems.length > 0 ? filesFromItems : Array.from(e.clipboardData?.files ?? []);
    if (files.length === 0) return;

    const hasImage = files.some((f) => f.type.startsWith('image/'));
    if (hasImage) {
      e.preventDefault();
    }
    enqueueFiles(files);
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!enableAttachments || disabled) return;
    if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
    e.preventDefault();
    dragCounterRef.current += 1;
    setDropActive(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!enableAttachments || disabled) return;
    if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!enableAttachments || disabled) return;
    e.preventDefault();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setDropActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!enableAttachments || disabled) return;
    e.preventDefault();
    dragCounterRef.current = 0;
    setDropActive(false);
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      enqueueFiles(files);
    }
  };

  const showStop = Boolean(isRunning && onStop);
  const resolvedBarLeft = renderBarLeft
    ? renderBarLeft({ openImagePicker, openFilePicker })
    : barLeft;

  return (
    <div className="composer-wrap">
      {enableAttachments && (
        <>
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                enqueueFiles(e.target.files);
              }
              e.target.value = '';
            }}
          />
          <input
            ref={fileInputRef}
            type="file"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                enqueueFiles(e.target.files);
              }
              e.target.value = '';
            }}
          />
        </>
      )}

      <div
        className={`composer ${dropActive ? 'drop-active' : ''}`.trim()}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {pendingAtts.length > 0 && (
          <div className="composer-atts">
            {pendingAtts.map((att) => (
              <div
                key={att.localId}
                className={`composer-att ${att.isImage ? 'img' : 'file'} ${
                  att.uploading ? 'uploading' : ''
                }`.trim()}
                title={att.name}
              >
                {att.isImage && att.previewUrl ? (
                  <img src={att.previewUrl} alt={att.name} />
                ) : (
                  <>
                    <Icon name="clip" size="xs" />
                    <span className="ellipsis">{att.name}</span>
                  </>
                )}
                <button
                  type="button"
                  className="composer-att-rm"
                  aria-label={`移除 ${att.name}`}
                  onClick={() => removeAttachment(att.localId)}
                >
                  <Icon name="x" size="xs" />
                </button>
              </div>
            ))}
          </div>
        )}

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
          onPaste={handlePaste}
        />

        <div className="bar">
          {resolvedBarLeft}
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
              className={`send send-btn ${canSend ? '' : 'off'}`}
              disabled={!canSend}
              data-tip={hasUploading ? '附件上传中…' : '发送 Enter'}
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
