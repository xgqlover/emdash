// [XG-CUSTOM 2026-12-20] 检查点行动作按钮：点击把 diff / undo 意图交给宿主。
import { DEFAULT_THEME } from '@core/theme';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createChatContext } from '@/chat-context';
import { createChatView } from '@/chat-view';
import type { ChatCommands, ChatItem, TranscriptTurn } from '@/index';
import { createChatState } from '@/state/chat-state';

const nextPaint = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function mount(items: ChatItem[], commands: ChatCommands) {
  const context = createChatContext({ theme: DEFAULT_THEME });
  const state = createChatState(context);
  const turn: TranscriptTurn = {
    id: 'turn-cp-1',
    seq: 0,
    initiator: 'agent',
    items: items.map((item, seq) => ({ ...item, seq })) as TranscriptTurn['items'],
  };
  state.transcript.history.seed([turn]);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;top:0;left:0;width:800px;height:700px;';
  document.body.appendChild(host);
  const view = createChatView({ context, state, parent: host, commands });
  cleanups.push(() => {
    view.dispose();
    state.dispose();
    context.dispose();
    host.remove();
  });
  return host;
}

const checkpointItem = {
  kind: 'checkpoint' as const,
  id: 'cp-row-1',
  checkpointId: '11111111-2222-3333-4444-555555555555',
  turnId: 't1',
  createdAt: '2026-12-08T12:00:00.000Z',
  files: [
    { path: 'src/a.ts', operation: 'updated' as const, added: 1, removed: 0, restorable: true, binary: false },
  ],
  totals: { files: 1, added: 1, removed: 0, unprotected: 0 },
};

describe('checkpoint actions contract', () => {
  it('renders diff/undo/restore and a local confirm/cancel step', async () => {
    const onCheckpointAction = vi.fn();
    const host = mount([checkpointItem as unknown as ChatItem], { onCheckpointAction });
    await nextPaint();
    const diff = host.querySelector('button[title="看本轮检查点 diff"]') as HTMLButtonElement | null;
    const undo = host.querySelector('button[title*="预览撤销本轮文件改动"]') as HTMLButtonElement | null;
    const restore = host.querySelector('button[title*="预览恢复到此检查点之前"]') as HTMLButtonElement | null;
    expect(diff).not.toBeNull();
    expect(undo).not.toBeNull();
    expect(restore).not.toBeNull();
    diff!.click();
    undo!.click();
    await nextPaint();
    const confirm = host.querySelector('button[title*="确认执行上一条恢复预览"]') as HTMLButtonElement | null;
    expect(confirm).not.toBeNull();
    confirm!.click();
    await nextPaint();
    expect(host.querySelector('button[title*="确认执行上一条恢复预览"]')).toBeNull();
    const restoreAfter = host.querySelector('button[title*="预览恢复到此检查点之前"]') as HTMLButtonElement | null;
    expect(restoreAfter).not.toBeNull();
    restoreAfter!.click();
    await nextPaint();
    const cancel = host.querySelector('button[title*="取消本次恢复"]') as HTMLButtonElement | null;
    expect(cancel).not.toBeNull();
    cancel!.click();
    expect(onCheckpointAction.mock.calls.map(([arg]) => arg.action)).toEqual([
      'diff',
      'undo',
      'confirm',
      'restore',
      'cancel',
    ]);
    for (const [arg] of onCheckpointAction.mock.calls) {
      expect(arg).toMatchObject({
        itemId: 'cp-row-1',
        checkpointId: '11111111-2222-3333-4444-555555555555',
      });
    }
  });
});
