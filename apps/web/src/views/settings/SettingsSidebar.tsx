import React from 'react';
import { Icon, type IconName } from '../../components/Icons';
import { useNavigation } from '../../store/AppContext';
import type { RouteState } from '../../types/view-context';

export type SettingsCategoryId =
  | 'route'
  | 'bench'
  | 'projects'
  | 'handoff'
  | 'devices'
  | 'integrations'
  | 'approval'
  | 'usage'
  | 'release'
  | 'notifications'
  | 'appearance'
  | 'account';

export interface SettingsCategoryMeta {
  id: SettingsCategoryId;
  label: string;
  icon: IconName;
  hash: string;
}

/**
 * All 12 persistent Settings categories in the left Settings list.
 * Navigating between them keeps this sidebar anchored so the pointer
 * does not travel back and forth across the screen (docs/00 §5.5).
 */
export const SETTINGS_CATEGORIES: SettingsCategoryMeta[] = [
  { id: 'route', label: '模型与路由', icon: 'route', hash: '#/settings/route' },
  { id: 'bench', label: '模型评测', icon: 'target', hash: '#/settings/bench' },
  { id: 'projects', label: '项目', icon: 'folder', hash: '#/settings/projects' },
  { id: 'handoff', label: '上下文与交接', icon: 'package', hash: '#/settings/handoff' },
  { id: 'devices', label: '设备', icon: 'monitor', hash: '#/settings/devices' },
  { id: 'integrations', label: '集成', icon: 'blocks', hash: '#/settings/integrations' },
  { id: 'approval', label: '审批与闸门', icon: 'shield', hash: '#/settings/approval' },
  { id: 'usage', label: '用量', icon: 'usage', hash: '#/settings/usage' },
  { id: 'release', label: '版本与更新', icon: 'download', hash: '#/settings/release' },
  { id: 'notifications', label: '通知', icon: 'bell', hash: '#/settings/notifications' },
  { id: 'appearance', label: '外观与工作区', icon: 'sun', hash: '#/settings/appearance' },
  { id: 'account', label: 'Coding Agent', icon: 'bot', hash: '#/settings/account' },
];

export function resolveSettingsCategory(route: RouteState): SettingsCategoryId {
  if (route.a === 'devices') return 'devices';
  if (route.a === 'integrations') return 'integrations';
  if (route.a === 'usage') return 'usage';

  const seg = route.b ?? 'route';
  switch (seg) {
    case 'route':
      return 'route';
    case 'bench':
      return 'bench';
    case 'projects':
      return 'projects';
    case 'handoff':
      return 'handoff';
    case 'devices':
    case 'network':
      return 'devices';
    case 'integrations':
      return 'integrations';
    case 'approval':
      return 'approval';
    case 'usage':
      return 'usage';
    case 'release':
      return 'release';
    case 'notifications':
    case 'notify':
      return 'notifications';
    case 'appearance':
    case 'look':
      return 'appearance';
    case 'account':
    case 'agents':
      return 'account';
    default:
      return 'route';
  }
}

export interface SettingsSidebarProps {
  active: SettingsCategoryId;
}

export const SettingsSidebar: React.FC<SettingsSidebarProps> = ({ active }) => {
  const { navigate } = useNavigation();

  return (
    <>
      <div className="list-head">
        <div className="list-title">设置</div>
      </div>
      <div className="list-body scroll">
        {SETTINGS_CATEGORIES.map((cat) => (
          <button
            key={cat.id}
            type="button"
            className={`item ${cat.id === active ? 'on' : ''}`}
            onClick={() => navigate(cat.hash)}
          >
            <span className="ic">
              <Icon name={cat.icon} size="sm" />
            </span>
            <span className="grow ellipsis">{cat.label}</span>
          </button>
        ))}
      </div>
    </>
  );
};
