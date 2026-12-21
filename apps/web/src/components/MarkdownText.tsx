import React, { useMemo, useState } from 'react';
import { Icon } from './Icons';
import { useSmoothStreamText } from '../utils/useSmoothStreamText';

export interface MarkdownTextProps {
  text: string;
  className?: string;
  streaming?: boolean;
}

interface CodeBlockProps {
  lang: string;
  code: string;
}

const CodeBlock: React.FC<CodeBlockProps> = ({ lang, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard?.writeText(code).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="md-code">
      <div className="md-code-head">
        <span className="md-code-lang">{lang || 'text'}</span>
        <button
          type="button"
          className={`md-code-copy ${copied ? 'copied' : ''}`}
          onClick={handleCopy}
        >
          <Icon name={copied ? 'check' : 'copy'} size="xs" />
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
};

interface FilePathLinkProps {
  label: string;
  path: string;
}

const FilePathLink: React.FC<FilePathLinkProps> = ({ label, path }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard?.writeText(path).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const cleanLabel = label.replace(/^`(.+)`$/, '$1');

  return (
    <button
      type="button"
      className={`md-file-link ${copied ? 'copied' : ''}`.trim()}
      title={copied ? '已复制路径' : path}
      onClick={handleCopy}
    >
      <Icon name={copied ? 'check' : 'file'} size="xs" />
      <span>{cleanLabel}</span>
      {copied && <span className="md-file-copied">已复制</span>}
    </button>
  );
};

function isSafeHttpUrl(url: string): boolean {
  return /^https?:\/\/[^\s<>]+$/i.test(url.trim());
}

function isSafeFileUrl(url: string): boolean {
  return /^file:\/\/[^\s)]+$/i.test(url.trim());
}

function decodeFileUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  let withoutScheme = trimmed.replace(/^file:\/\//i, '');
  if (/^localhost\//i.test(withoutScheme)) {
    withoutScheme = withoutScheme.slice('localhost'.length);
  }
  const hashIdx = withoutScheme.indexOf('#');
  const rawPath = hashIdx >= 0 ? withoutScheme.slice(0, hashIdx) : withoutScheme;
  const fragment = hashIdx >= 0 ? withoutScheme.slice(hashIdx) : '';

  let decodedPath = rawPath;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    // keep rawPath if malformed percent-encoding
  }

  // Windows drive letter: `/D:/Users/...` -> `D:/Users/...`
  if (/^\/[A-Za-z]:/.test(decodedPath)) {
    decodedPath = decodedPath.slice(1);
  }

  return `${decodedPath}${fragment}`;
}

/**
 * Renders inline Markdown safely into React nodes (no dangerouslySetInnerHTML):
 * inline code, [label](https://...), [label](file://...), bare http(s) URLs,
 * bold, italic, strikethrough.
 */
function renderInline(input: string, keyPrefix: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  // Combined tokenizer ordered by precedence
  const tokenRe =
    /(`[^`\n]+`)|(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))|(\[([^\]]+)\]\((file:\/\/[^\s)]+)\))|(https?:\/\/[^\s<>"'`)\]]+)|(\*\*([^*\n]+)\*\*)|(__([^_\n]+)__)|(~~([^~\n]+)~~)|(\*([^*\n]+)\*)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRe.exec(input)) !== null) {
    if (match.index > lastIndex) {
      out.push(input.slice(lastIndex, match.index));
    }

    const k = `${keyPrefix}-${idx++}`;

    if (match[1]) {
      // `inline code`
      out.push(
        <code key={k} className="md-inline-code">
          {match[1].slice(1, -1)}
        </code>,
      );
    } else if (match[2] && match[3] && match[4] && isSafeHttpUrl(match[4])) {
      // [label](https://...)
      out.push(
        <a key={k} href={match[4]} target="_blank" rel="noopener noreferrer">
          {renderInline(match[3], k)}
        </a>,
      );
    } else if (match[5] && match[6] && match[7] && isSafeFileUrl(match[7])) {
      // [label](file://...)
      out.push(
        <FilePathLink key={k} label={match[6]} path={decodeFileUrl(match[7])} />,
      );
    } else if (match[8] && isSafeHttpUrl(match[8])) {
      // bare https://... URL (strip trailing Chinese/ASCII punctuation cleanly)
      let rawUrl = match[8];
      let trailing = '';
      while (/[.,;:!?。，；：！？]$/.test(rawUrl)) {
        trailing = rawUrl.slice(-1) + trailing;
        rawUrl = rawUrl.slice(0, -1);
      }
      out.push(
        <a key={k} href={rawUrl} target="_blank" rel="noopener noreferrer">
          {rawUrl}
        </a>,
      );
      if (trailing) out.push(trailing);
    } else if (match[9] && match[10]) {
      // **bold**
      out.push(<strong key={k}>{renderInline(match[10], k)}</strong>);
    } else if (match[11] && match[12]) {
      // __bold__
      out.push(<strong key={k}>{renderInline(match[12], k)}</strong>);
    } else if (match[13] && match[14]) {
      // ~~strike~~
      out.push(<del key={k}>{renderInline(match[14], k)}</del>);
    } else if (match[15] && match[16]) {
      // *italic*
      out.push(<em key={k}>{renderInline(match[16], k)}</em>);
    } else {
      out.push(match[0]);
    }

    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < input.length) {
    out.push(input.slice(lastIndex));
  }

  return out;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function parseBlocks(source: string): React.ReactNode[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (/^\s*$/.test(line)) {
      i += 1;
      continue;
    }

    // Fenced code block ```lang
    const fenceMatch = line.match(/^```([^\s`]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing ```
      blocks.push(<CodeBlock key={`b-${blockKey++}`} lang={lang} code={codeLines.join('\n')} />);
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      blocks.push(<hr key={`b-${blockKey++}`} />);
      i += 1;
      continue;
    }

    // Heading (# - ####)
    const headingMatch = line.match(/^(#{1,4})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = renderInline(headingMatch[2], `h-${blockKey}`);
      const k = `b-${blockKey++}`;
      if (level === 1) blocks.push(<h1 key={k}>{content}</h1>);
      else if (level === 2) blocks.push(<h2 key={k}>{content}</h2>);
      else if (level === 3) blocks.push(<h3 key={k}>{content}</h3>);
      else blocks.push(<h4 key={k}>{content}</h4>);
      i += 1;
      continue;
    }

    // Markdown pipe table
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && !/^\s*$/.test(lines[i])) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const k = `b-${blockKey++}`;
      blocks.push(
        <div key={k} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {headers.map((h, ci) => (
                  <th key={ci}>{renderInline(h, `${k}-th-${ci}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => (
                    <td key={ci}>{renderInline(row[ci] ?? '', `${k}-td-${ri}-${ci}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      const k = `b-${blockKey++}`;
      blocks.push(
        <blockquote key={k}>
          {parseBlocks(quoteLines.join('\n'))}
        </blockquote>,
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
        i += 1;
      }
      const k = `b-${blockKey++}`;
      blocks.push(
        <ul key={k}>
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `${k}-li-${idx}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i += 1;
      }
      const k = `b-${blockKey++}`;
      blocks.push(
        <ol key={k}>
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `${k}-oi-${idx}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph (coalesce consecutive plain text lines until a blank line or block starter)
    const paraLines: string[] = [line];
    i += 1;
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !/^```/.test(lines[i]) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }

    const k = `b-${blockKey++}`;
    blocks.push(
      <p key={k}>
        {paraLines.map((pl, idx) => (
          <React.Fragment key={idx}>
            {idx > 0 && <br />}
            {renderInline(pl, `${k}-p-${idx}`)}
          </React.Fragment>
        ))}
      </p>,
    );
  }

  return blocks;
}

const INLINE_CARET_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4']);

function appendStreamCaret(blocks: React.ReactNode[]): React.ReactNode[] {
  const caret = <span key="md-stream-caret" className="md-stream-caret" aria-hidden="true" />;
  if (blocks.length === 0) return [caret];

  const lastIdx = blocks.length - 1;
  const last = blocks[lastIdx];

  if (React.isValidElement<{ children?: React.ReactNode }>(last) && typeof last.type === 'string') {
    if (INLINE_CARET_TAGS.has(last.type)) {
      const next = blocks.slice();
      next[lastIdx] = React.cloneElement(
        last,
        undefined,
        last.props.children,
        caret,
      );
      return next;
    }
    if (last.type === 'ul' || last.type === 'ol') {
      const items = React.Children.toArray(last.props.children);
      const liIdx = items.length - 1;
      const lastLi = items[liIdx];
      if (
        liIdx >= 0 &&
        React.isValidElement<{ children?: React.ReactNode }>(lastLi) &&
        lastLi.type === 'li'
      ) {
        const nextItems = items.slice();
        nextItems[liIdx] = React.cloneElement(
          lastLi,
          undefined,
          lastLi.props.children,
          caret,
        );
        const next = blocks.slice();
        next[lastIdx] = React.cloneElement(last, undefined, nextItems);
        return next;
      }
    }
  }

  return [...blocks, caret];
}

/**
 * Zero-dependency, XSS-safe Markdown renderer in Apple minimalist style.
 */
export const MarkdownText: React.FC<MarkdownTextProps> = ({
  text,
  className = '',
  streaming = false,
}) => {
  const visibleText = useSmoothStreamText(text || '', streaming);
  const rendered = useMemo(() => {
    const blocks = parseBlocks(visibleText);
    return streaming && visibleText.length > 0 ? appendStreamCaret(blocks) : blocks;
  }, [visibleText, streaming]);

  return (
    <div className={`md-body ${streaming ? 'md-streaming' : ''} ${className}`.trim()}>
      {rendered}
    </div>
  );
};
