// [XG-CUSTOM 2026-12-20] Changes 面板 PD 检查点目标选择单测。
import { describe, expect, it } from 'vitest';
import type { AcpChatStore } from '@core/features/conversations/browser/acp/acp-chat-store';
import { checkpointActionCommand, collectRecentCheckpoints, pickCheckpointChatTarget } from './changes-panel-pd-checkpoints';

const fake = (hasSession: boolean): AcpChatStore => ({ session: hasSession ? {} : null }) as unknown as AcpChatStore;

describe('pickCheckpointChatTarget', () => {
  it('优先主区当前激活的 ACP 会话', () => {
    const a = fake(false);
    const b = fake(true);
    expect(pickCheckpointChatTarget('c1', [['c1', a], ['c2', b]])?.conversationId).toBe('c1');
  });

  it('激活会话不在 registry 时回退最后一个有 session 的会话', () => {
    const a = fake(true);
    const b = fake(true);
    const c = fake(false);
    const hit = pickCheckpointChatTarget('missing', [['c1', a], ['c2', b], ['c3', c]]);
    expect(hit?.conversationId).toBe('c2');
    expect(hit?.store).toBe(b);
  });

  it('没有可用会话返回 undefined', () => {
    expect(pickCheckpointChatTarget(undefined, [['c1', fake(false)]])).toBeUndefined();
    expect(pickCheckpointChatTarget(undefined, [])).toBeUndefined();
  });
});

// [XG-CUSTOM 2026-12-17] P12：检查点列表从 transcript 的 checkpoint 行收集（倒序、去重、限量）。
describe('collectRecentCheckpoints', () => {
  const storeWith = (turns: unknown[]) =>
    ({ chatState: { transcript: { state: { displayTurns: turns } } } }) as unknown as AcpChatStore;

  it('按时间倒序收集、按 checkpointId 去重、最多 limit 条', () => {
    const cp = (id: string, files: number, added: number, removed: number) => ({
      kind: 'checkpoint',
      checkpointId: id,
      createdAt: '2026-12-17T00:00:00Z',
      files: Array.from({ length: files }, () => ({})),
      totals: { files, added, removed },
    });
    const store = storeWith([
      { items: [cp('aaa', 1, 2, 3)] },
      { items: [cp('bbb', 2, 4, 1), cp('aaa', 1, 2, 3), { kind: 'message' }] },
      { items: [cp('ccc', 3, 1, 5)] },
    ]);
    expect(collectRecentCheckpoints(store, 4)).toEqual([
      { checkpointId: 'ccc', createdAt: '2026-12-17T00:00:00Z', files: 3, added: 1, removed: 5 },
      { checkpointId: 'aaa', createdAt: '2026-12-17T00:00:00Z', files: 1, added: 2, removed: 3 },
      { checkpointId: 'bbb', createdAt: '2026-12-17T00:00:00Z', files: 2, added: 4, removed: 1 },
    ]);
    expect(collectRecentCheckpoints(store, 2)).toHaveLength(2);
  });

  it('空状态/缺 store 返回空列表', () => {
    expect(collectRecentCheckpoints(undefined)).toEqual([]);
    expect(collectRecentCheckpoints(storeWith([]))).toEqual([]);
  });
});

describe('checkpointActionCommand', () => {
  it('把行按钮映射为 ACP 斜杠命令（confirm/cancel 固定 --yes/--no）', () => {
    expect(checkpointActionCommand('diff', 'abc12345')).toBe('/diff abc12345');
    expect(checkpointActionCommand('undo', 'abc12345')).toBe('/undo abc12345');
    expect(checkpointActionCommand('restore', 'abc12345')).toBe('/restore abc12345');
    expect(checkpointActionCommand('confirm', 'abc12345')).toBe('/undo --yes');
    expect(checkpointActionCommand('cancel', 'abc12345')).toBe('/undo --no');
  });
});
