import React from 'react';
import { AppProvider, useApp } from './store/AppContext';
import { AppShell } from './components/AppShell';
import { ErrorBoundary } from './components/ErrorBoundary';
import { MainHeader } from './components/Primitives';
import { Icon } from './components/Icons';
import {
  getRegisteredView,
  ROUTE_RAIL_MAP,
  ROUTE_TITLES,
} from './views/registry';
import { loadFeatureViews } from './views/loadViews';

// Auto-discover any feature views under `apps/web/src/views/*/index.tsx`
loadFeatureViews();

const ActiveWorkspace: React.FC = () => {
  const {
    snapshot,
    loading,
    error,
    wsState,
    route,
    canBack,
    goBack,
    refreshSnapshot,
    openModal,
    setMobileListOpen,
    mobileListOpen,
  } = useApp();

  const activeRail = ROUTE_RAIL_MAP[route.a] ?? 'chat';
  const viewTitle = ROUTE_TITLES[route.a] ?? 'Dynamicode';
  const showOfflineBanner = !loading && (wsState === 'reconnecting' || wsState === 'closed');

  const wrapWithBanner = (shell: React.ReactNode) => (
    <div className="app-root">
      {showOfflineBanner && (
        <div className="ws-offline-banner" role="alert">
          <span className="turn-pill-dot err" />
          <span className="ellipsis">
            与本地引擎连接已断开，正在自动重连…（当前操作可能无法送达）
          </span>
          <button
            type="button"
            className="text-btn"
            style={{ fontSize: 12.5, marginLeft: 4 }}
            onClick={() => openModal('hubConfig')}
          >
            检查连接
          </button>
        </div>
      )}
      {shell}
    </div>
  );

  if (loading && !snapshot) {
    return (
      <AppShell
        activeRail={activeRail}
        main={
          <>
            <MainHeader left={<span className="head-title">{viewTitle}</span>} />
            <div className="main-body scroll">
              <div className="empty">
                <div className="row" style={{ justifyContent: 'center', marginBottom: 10 }}>
                  <span className="spinner" />
                  <span>正在连接 Dynamicode Hub…</span>
                </div>
              </div>
            </div>
          </>
        }
      />
    );
  }

  if (!snapshot) {
    return wrapWithBanner(
      <AppShell
        activeRail={activeRail}
        main={
          <>
            <MainHeader left={<span className="head-title">{viewTitle}</span>} />
            <div className="main-body scroll">
              <div className="empty">
                <div className="serif">暂时无法连接到 Hub</div>
                <p>{error || '请确认本地 Hub 服务已启动（默认端口 5173）。'}</p>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => void refreshSnapshot()}
                >
                  <Icon name="refresh" size="sm" />
                  重试连接
                </button>
              </div>
            </div>
          </>
        }
      />,
    );
  }

  const registered = getRegisteredView(route.a);
  if (registered) {
    const slots = registered.render({ route, snapshot });
    return wrapWithBanner(
      <AppShell
        activeRail={slots.rail}
        list={slots.list}
        main={slots.main}
        right={slots.right}
      />,
    );
  }

  // Fallback placeholder when a feature view has not been mounted yet
  return wrapWithBanner(
    <AppShell
      activeRail={activeRail}
      main={
        <>
          <MainHeader
            bordered
            showBack={canBack}
            onBack={() => goBack()}
            showMobileListToggle={false}
            onMobileListToggle={() => setMobileListOpen(!mobileListOpen)}
            left={<span className="head-title">{viewTitle}</span>}
            right={
              <button
                type="button"
                className="btn ghost"
                onClick={() => openModal('palette')}
              >
                <Icon name="search" size="sm" />
                搜索
                <span className="kbd">Ctrl K</span>
              </button>
            }
          />
          <div className="main-body scroll">
            <div className="empty">
              <div className="serif">{viewTitle}</div>
              <p>视图模块尚未注册（路由：#/{route.a}{route.b ? `/${route.b}` : ''}）。</p>
              <button
                type="button"
                className="btn"
                onClick={() => openModal('palette')}
              >
                <Icon name="search" size="sm" />
                打开命令面板
              </button>
            </div>
          </div>
        </>
      }
    />,
  );
};

export const App: React.FC = () => (
  <ErrorBoundary>
    <AppProvider>
      <ActiveWorkspace />
    </AppProvider>
  </ErrorBoundary>
);

export default App;
