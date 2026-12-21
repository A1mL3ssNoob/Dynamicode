import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { MessageAttachment } from '@dynamic/protocol';
import { apiClient, getHubBaseUrl } from '../../api/client';
import { Icon } from '../../components/Icons';

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MiB

/**
 * Resolves a Hub-relative attachment URL (`/api/attachments/...`) against the active
 * Hub base URL so images load cleanly in both browser PWA and Tauri v2 desktop runtime.
 */
export function resolveAttachmentUrl(url: string): string {
  if (!url) return '';
  if (url.startsWith('/') && !url.startsWith('//')) {
    return `${getHubBaseUrl()}${url}`;
  }
  return url;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('无法读取文件内容'));
      }
    };
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

interface UploadAttachmentResponse {
  ok?: boolean;
  attachment?: MessageAttachment;
  error?: string;
}

/**
 * Reads a `File` as base64 and uploads it to `POST /api/attachments` on the active Hub.
 */
export async function uploadComposerFile(file: File): Promise<MessageAttachment> {
  if (file.size === 0) {
    throw new Error(`文件「${file.name || '未命名'}」为空，无法上传`);
  }
  if (file.size > MAX_ATTACHMENT_BYTES) {
    throw new Error(`文件「${file.name || '未命名'}」超过 10 MB 限制`);
  }

  const dataBase64 = await readFileAsDataUrl(file);
  const res = await apiClient.post<UploadAttachmentResponse>('/api/attachments', {
    name: file.name || (file.type.startsWith('image/') ? 'image.png' : 'attachment'),
    mimeType: file.type || 'application/octet-stream',
    dataBase64,
  });

  if (!res?.ok || !res.attachment) {
    throw new Error(res?.error || '附件上传失败');
  }
  return res.attachment;
}

export interface PickDirResponse {
  ok: boolean;
  path?: string | null;
  detectedRepo?: string;
  cancelled?: boolean;
  error?: string;
}

/**
 * Invokes Hub's cross-platform native OS folder picker (`POST /api/fs/pick-dir`).
 */
export async function pickLocalDirectory(initialDir?: string): Promise<PickDirResponse> {
  return apiClient.post<PickDirResponse>(
    '/api/fs/pick-dir',
    initialDir ? { initialDir } : {},
  );
}

/**
 * Extracts a short folder display label (basename) from a Windows or POSIX path.
 */
export function basenameOfPath(fullPath: string): string {
  const cleaned = fullPath.trim().replace(/[\\/]+$/, '');
  if (!cleaned) return '';
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || cleaned;
}

export interface MessageAttachmentsProps {
  attachments?: MessageAttachment[];
}

/**
 * Renders image thumbnails (clickable for fullscreen `.img-lightbox` preview)
 * and file chips (`.msg-att-file`) inside user message bubbles.
 */
export const MessageAttachments: React.FC<MessageAttachmentsProps> = ({ attachments }) => {
  const [lightboxAtt, setLightboxAtt] = useState<MessageAttachment | null>(null);

  useEffect(() => {
    if (!lightboxAtt) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setLightboxAtt(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [lightboxAtt]);

  if (!attachments || attachments.length === 0) return null;

  return (
    <>
      <div className="msg-atts">
        {attachments.map((att) =>
          att.kind === 'image' ? (
            <button
              key={att.id}
              type="button"
              style={{ padding: 0, border: 0, background: 'transparent', display: 'block' }}
              aria-label={`预览图片 ${att.name}`}
              onClick={() => setLightboxAtt(att)}
            >
              <img
                className="msg-att-img"
                src={resolveAttachmentUrl(att.url)}
                alt={att.name}
                loading="lazy"
              />
            </button>
          ) : (
            <span key={att.id} className="msg-att-file" title={att.name}>
              <Icon name="clip" size="xs" />
              <span className="ellipsis">{att.name}</span>
            </span>
          ),
        )}
      </div>

      {lightboxAtt &&
        createPortal(
          <div
            className="img-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label={lightboxAtt.name}
            onClick={(e) => {
              if (e.target === e.currentTarget) setLightboxAtt(null);
            }}
          >
            <button
              type="button"
              className="img-lightbox-close"
              aria-label="关闭预览"
              onClick={() => setLightboxAtt(null)}
            >
              <Icon name="x" />
            </button>
            <img src={resolveAttachmentUrl(lightboxAtt.url)} alt={lightboxAtt.name} />
          </div>,
          document.body,
        )}
    </>
  );
};
