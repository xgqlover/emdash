// [XG-CUSTOM 2026-12-17] P14：promptId 作为 ACP idempotencyKey 下发给 provider（重发可去重）。
import { describe, expect, it } from 'vitest';
import { makeAcpHarness, makeStartInput } from '../acp-test-support';
import { AcpRuntime } from './runtime';

describe('ACP prompt idempotencyKey', () => {
  it('passes the promptId as idempotencyKey to agent.prompt', async () => {
    const h = makeAcpHarness();
    const runtime = new AcpRuntime(h.deps);
    try {
      await runtime.attachSession(makeStartInput());
      await runtime.sendPrompt('conv-1', { text: 'hello' }, undefined, 'fixed-prompt-id');
      expect(h.agent.prompt).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'session-1',
          idempotencyKey: 'fixed-prompt-id',
        })
      );
    } finally {
      await runtime.dispose();
    }
  });
});
