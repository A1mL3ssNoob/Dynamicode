import React from 'react';
import { ModalShell, PopoverMenuItem } from '../../components/Primitives';
import type { AppContextValue, ModalState, PopoverMenuState } from '../../types/view-context';
import { registerMenu, registerModal } from '../registry';
import { getThreadById, isThreadLive } from './chatHelpers';

/** Leaves the thread's own page once the thread is no longer in the list */
function leaveThreadPage(id: string, ctx: AppContextValue): void {
  if (ctx.route.a === 'task' && ctx.route.b === id) ctx.navigate('#/chat/main');
}

async function run(
  type: string,
  payload: Record<string, unknown>,
  ctx: AppContextValue,
): Promise<boolean> {
  const res = await ctx.dispatchAction(type, payload);
  if (!res.ok && !res.toast) ctx.showToast(res.error || '没有成功，请再试一次');
  return res.ok;
}

export async function retryThread(id: string, ctx: AppContextValue): Promise<void> {
  if (await run('thread.retry', { id }, ctx)) ctx.showToast(`${id} 重新开始了`);
}

export async function stopThread(id: string, ctx: AppContextValue): Promise<void> {
  if (await run('thread.stop', { id }, ctx)) ctx.showToast(`${id} 已停止`);
}

export async function archiveThread(
  id: string,
  archived: boolean,
  ctx: AppContextValue,
): Promise<void> {
  if (!(await run('thread.archive', { id, archived }, ctx))) return;
  if (!archived) {
    ctx.showToast(`${id} 已移出归档`);
    return;
  }
  leaveThreadPage(id, ctx);
  ctx.showToast(`${id} 已归档`, {
    label: '撤销',
    onClick: () => void run('thread.archive', { id, archived: false }, ctx),
  });
}

function renderThreadMenu(menu: PopoverMenuState, ctx: AppContextValue): React.ReactNode {
  const thread = ctx.snapshot && getThreadById(String(menu.data?.id ?? ''), ctx.snapshot);
  if (!thread) return null;
  const pick = (action: () => unknown) => () => {
    ctx.closeMenu();
    void action();
  };
  const canRetry = (thread.status === 'fail' || thread.status === 'pause') && thread.sessions.length > 0;

  return (
    <>
      {canRetry && (
        <PopoverMenuItem
          icon="refresh"
          label="重试"
          onClick={pick(() => retryThread(thread.id, ctx))}
        />
      )}
      {isThreadLive(thread) && (
        <PopoverMenuItem icon="stop" label="停止" onClick={pick(() => stopThread(thread.id, ctx))} />
      )}
      <PopoverMenuItem
        icon="archive"
        label={thread.archived ? '移出归档' : '归档'}
        onClick={pick(() => archiveThread(thread.id, !thread.archived, ctx))}
      />
      <div className="menu-sep" />
      <PopoverMenuItem
        icon="trash"
        label="删除"
        danger
        onClick={pick(() => ctx.openModal('delThread', { id: thread.id }))}
      />
    </>
  );
}

const DelThreadModal: React.FC<{ modal: ModalState; ctx: AppContextValue }> = ({ modal, ctx }) => {
  const thread = ctx.snapshot && getThreadById(String(modal.data?.id ?? ''), ctx.snapshot);
  if (!thread) return null;
  return (
    <ModalShell
      open
      title="删除这个线程？"
      onClose={ctx.closeModal}
      footer={
        <>
          <button type="button" className="btn" onClick={ctx.closeModal}>
            取消
          </button>
          {!thread.archived && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                ctx.closeModal();
                void archiveThread(thread.id, true, ctx);
              }}
            >
              改为归档
            </button>
          )}
          <button
            type="button"
            className="btn danger-fill"
            onClick={async () => {
              ctx.closeModal();
              if (!(await run('thread.delete', { id: thread.id }, ctx))) return;
              leaveThreadPage(thread.id, ctx);
              ctx.showToast(`${thread.id} 已删除`);
            }}
          >
            删除
          </button>
        </>
      }
    >
      <p style={{ margin: 0, color: 'var(--text-200)' }}>
        「{thread.title}」和它的会话记录会被删除，不能恢复。任务板上的任务、分支和 PR 不受影响。
      </p>
    </ModalShell>
  );
};

export function registerThreadActions(): void {
  registerMenu('threadMenu', renderThreadMenu);
  registerModal('delThread', (modal, ctx) => <DelThreadModal modal={modal} ctx={ctx} />);
}
