import React from 'react';
import { Icon } from './Icons';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
  componentStack: string | null;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { error: null, componentStack: null };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    this.setState({ error, componentStack: info.componentStack ?? null });
    // eslint-disable-next-line no-console
    console.error('[Dynamic ADE] Render error caught by ErrorBoundary:', error, info);
  }

  private handleReload = (): void => {
    window.location.reload();
  };

  private handleResetView = (): void => {
    window.location.hash = '#/chat';
    this.setState({ error: null, componentStack: null });
  };

  render(): React.ReactNode {
    const { error, componentStack } = this.state;
    if (!error) return this.props.children;

    const details = [error.stack || error.message, componentStack].filter(Boolean).join('\n\n');

    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'grid',
          placeItems: 'center',
          padding: 24,
          background: 'var(--bg-200)',
          color: 'var(--text-0)',
        }}
      >
        <div
          className="card pad"
          style={{
            width: '100%',
            maxWidth: 640,
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          <div className="row" style={{ gap: 10 }}>
            <span style={{ color: 'var(--danger)', display: 'grid' }}>
              <Icon name="alert" size="lg" />
            </span>
            <div className="col grow">
              <span className="card-title" style={{ fontSize: 17 }}>
                界面渲染遇到意外错误
              </span>
              <span className="muted" style={{ fontSize: 13 }}>
                已阻止白屏崩溃，你可以返回首页或刷新页面。
              </span>
            </div>
          </div>

          <div
            className="code"
            style={{
              maxHeight: 260,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              fontSize: 12.5,
            }}
          >
            {details}
          </div>

          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={this.handleResetView}>
              返回对话页
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                navigator.clipboard?.writeText(details).catch(() => {});
              }}
            >
              <Icon name="copy" size="sm" />
              复制错误详情
            </button>
            <button type="button" className="btn primary" onClick={this.handleReload}>
              <Icon name="refresh" size="sm" />
              重新加载
            </button>
          </div>
        </div>
      </div>
    );
  }
}
