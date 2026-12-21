import React from 'react';
import { ModalShell } from './Primitives';
import { useApp } from '../store/AppContext';

const SHORTCUTS: Array<[string, string[]]> = [
  ['搜索与跳转', ['Ctrl', 'K']],
  ['返回上一页', ['Alt', '←']],
  ['前进', ['Alt', '→']],
  ['快捷键说明', ['Ctrl', '/']],
  ['新建任务（在任务页）', ['C']],
  ['发送消息', ['Enter']],
  ['换行', ['Shift', 'Enter']],
  ['关闭弹窗或菜单', ['Esc']],
];

export const ShortcutModal: React.FC = () => {
  const { modal, closeModal } = useApp();
  const open = modal?.type === 'keys';

  if (!open) return null;

  return (
    <ModalShell open={open} onClose={closeModal} title="快捷键">
      <div className="rows">
        {SHORTCUTS.map(([label, keys]) => (
          <div key={label} className="r">
            <span className="lbl">{label}</span>
            <span className="row" style={{ gap: 4 }}>
              {keys.map((k) => (
                <span key={k} className="kbd">
                  {k}
                </span>
              ))}
            </span>
          </div>
        ))}
      </div>
    </ModalShell>
  );
};
