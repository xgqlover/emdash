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
  it('renders diff/undo buttons and forwards the checkpoint id to the host', async () => {
    const onCheckpointAction = vi.fn();
    const host = mount([checkpointItem as unknown as ChatItem], { onCheckpointAction });
    await nextPaint();
    const diff = host.querySelector('button[title="看本轮检查点 diff"]') as HTMLButtonElement | null;
    const undo = host.querySelector('button[title*="预览撤销本轮文件改动"]') as HTMLButtonElement | null;
    expect(diff).not.toBeNull();
    expect(undo).not.toBeNull();
    diff!.click();
    undo!.click();
    expect(onCheckpointAction).toHaveBeenNthCalledWith(1, {
      itemId: 'cp-row-1',
      checkpointId: '11111111-2222-3333-4444-555555555555',
      action: 'diff',
    });
    expect(onCheckpointAction).toHaveBeenNthCalledWith(2, {
      itemId: 'cp-row-1',
      checkpointId: '11111111-2222-3333-4444-555555555555',
      action: 'undo',
    });
  });
});
