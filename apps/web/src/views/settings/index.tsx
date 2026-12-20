import React from 'react';
import './settings.css';
import type { RegisteredView, ViewRenderProps } from '../registry';
import { registerViews } from '../registry';
import { useApp } from '../../store/AppContext';
import { SettingsSidebar, resolveSettingsCategory } from './SettingsSidebar';
import { registerSettingsModals } from './SettingsModals';
import { BenchView } from './BenchView';
import { RouteView } from './RouteView';
import { DevicesView } from './DevicesView';
import { IntegrationsRightPanel, IntegrationsView } from './IntegrationsView';
import { UsageQuotaRightPanel, UsageView } from './UsageView';
import { ReleaseView } from './ReleaseView';
import {
  AccountView,
  AppearanceView,
  ApprovalView,
  HandoffView,
  NotificationsView,
  ProjectsView,
} from './GeneralSettingsViews';

// Register Settings custom modals once when module loads
registerSettingsModals();

/* ------------------------------------------- Right Panel Wrapper Hooks */
const ConditionalIntegrationsRight: React.FC = () => {
  const { rightPanel } = useApp();
  if (!rightPanel.integrations) return null;
  return <IntegrationsRightPanel />;
};

const ConditionalUsageRight: React.FC<{ snapshot: ViewRenderProps['snapshot'] }> = ({
  snapshot,
}) => {
  const { rightPanel } = useApp();
  if (!rightPanel.usage) return null;
  return <UsageQuotaRightPanel snapshot={snapshot} />;
};

/* ------------------------------------------- Unified Settings Renderer */
function renderSettingsRoute({ route, snapshot }: ViewRenderProps) {
  const category = resolveSettingsCategory(route);

  let main: React.ReactNode;
  let right: React.ReactNode | undefined;

  switch (category) {
    case 'route':
      main = <RouteView snapshot={snapshot} subSegment={route.c} />;
      break;
    case 'bench':
      main = <BenchView snapshot={snapshot} domainId={route.c} />;
      break;
    case 'projects':
      main = <ProjectsView snapshot={snapshot} />;
      break;
    case 'handoff':
      main = <HandoffView snapshot={snapshot} />;
      break;
    case 'devices': {
      const deviceId = route.a === 'devices' ? route.b : route.c;
      main = <DevicesView snapshot={snapshot} deviceId={deviceId} />;
      break;
    }
    case 'integrations': {
      const intCat = route.a === 'integrations' ? route.b : route.c;
      main = <IntegrationsView snapshot={snapshot} category={intCat} />;
      right = <ConditionalIntegrationsRight />;
      break;
    }
    case 'approval':
      main = <ApprovalView snapshot={snapshot} subTab={route.c} />;
      break;
    case 'usage': {
      const usageTab = route.a === 'usage' ? route.b : route.c;
      const isLog = !usageTab || usageTab === 'log';
      main = <UsageView snapshot={snapshot} tab={usageTab} />;
      right = isLog ? <ConditionalUsageRight snapshot={snapshot} /> : undefined;
      break;
    }
    case 'release':
      main = <ReleaseView snapshot={snapshot} />;
      break;
    case 'notifications':
      main = <NotificationsView snapshot={snapshot} />;
      break;
    case 'appearance':
      main = <AppearanceView snapshot={snapshot} />;
      break;
    case 'account':
      main = <AccountView snapshot={snapshot} />;
      break;
    default:
      main = <RouteView snapshot={snapshot} />;
      break;
  }

  return {
    rail: 'settings' as const,
    list: <SettingsSidebar active={category} />,
    main,
    right,
  };
}

export const views: Record<string, RegisteredView> = {
  settings: {
    id: 'settings',
    rail: 'settings',
    title: '设置',
    render: renderSettingsRoute,
  },
  devices: {
    id: 'devices',
    rail: 'settings',
    title: '设备',
    render: renderSettingsRoute,
  },
  integrations: {
    id: 'integrations',
    rail: 'settings',
    title: '集成',
    render: renderSettingsRoute,
  },
  usage: {
    id: 'usage',
    rail: 'settings',
    title: '用量',
    render: renderSettingsRoute,
  },
};

registerViews(views);

export default views.settings;
