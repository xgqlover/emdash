// [XG-CUSTOM 2026-12-20] Changes 面板 PD 检查点目标选择单测。
import { describe, expect, it } from 'vitest';
import type { AcpChatStore } from '@core/features/conversations/browser/acp/acp-chat-store';
import { pickCheckpointChatTarget } from './changes-panel-pd-checkpoints';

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
