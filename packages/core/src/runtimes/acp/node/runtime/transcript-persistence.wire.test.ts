// [XG-CUSTOM 2026-12-08] 冷启动历史回归：provider 不回放（loadSession:false / stateless）时，
// 重新打开会话必须还能看到上一轮的历史。这是“聊天窗历史不显示”的最小复现与守门测试。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeAcpHarness, makeStartInput } from '#runtimes/acp/node/acp-test-support';
import { AcpRuntime } from './runtime';

const dirs: string[] = [];

async function makeDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'acp-persist-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function runOneTurn(
  runtime: AcpRuntime,
  harness: ReturnType<typeof makeAcpHarness>,
  conversationId: string,
  question: string,
  answer: string
): Promise<void> {
  let settle: (value: { stopReason: 'end_turn' }) => void = () => {};
  harness.agent.prompt.mockImplementationOnce(
    () => new Promise((resolve) => (settle = resolve))
  );
  const sent = runtime.sendPrompt(conversationId, { text: question });
  await vi.waitFor(() => expect(harness.agent.prompt).toHaveBeenCalled());
  await harness.client().sessionUpdate({
    sessionId: 'session-1',
    update: {
      sessionUpdate: 'agent_message_chunk',
      sessionId: 'session-1',
      messageId: 'msg-1',
      content: { type: 'text', text: answer },
    } as SessionUpdate,
  });
  settle({ stopReason: 'end_turn' });
  const result = await sent;
  if (!result.success) throw new Error(`prompt failed: ${JSON.stringify(result.error)}`);
}

describe('ACP transcript persistence', () => {
  it('replays committed history after a cold start even when the provider cannot load sessions', async () => {
    const transcriptsDirectory = await makeDir();
    const conversationId = 'conv-persisted';

    const first = makeAcpHarness({ transcriptsDirectory });
    first.agent.initialize.mockResolvedValue({
      protocolVersion: 1,
      agentCapabilities: { loadSession: false },
    });
    const firstRuntime = new AcpRuntime(first.deps);
    const started = await firstRuntime.startSession(
      makeStartInput({ conversationId }),
      'fresh'
    );
    expect(started.success).toBe(true);
    await runOneTurn(firstRuntime, first, conversationId, '你好', '在的');
    const beforeRestart = await firstRuntime.loadHistory(conversationId, undefined, 100);
    expect(beforeRestart.success && beforeRestart.data.kind).toBe('available');
    await firstRuntime.dispose();

    const second = makeAcpHarness({ transcriptsDirectory });
    second.agent.initialize.mockResolvedValue({
      protocolVersion: 1,
      agentCapabilities: { loadSession: false },
    });
    const secondRuntime = new AcpRuntime(second.deps);
    const restarted = await secondRuntime.startSession(
      makeStartInput({ conversationId }),
      'resume'
    );
    expect(restarted.success).toBe(true);
    const history = await secondRuntime.loadHistory(conversationId, undefined, 100);
    expect(history.success).toBe(true);
    if (!history.success || history.data.kind !== 'available') throw new Error('no history');
    const texts = history.data.turns.flatMap((turn) =>
      turn.items.flatMap((item) => (item.kind === 'message' ? [item.text] : []))
    );
    expect(texts).toContain('你好');
    expect(texts).toContain('在的');
    await secondRuntime.dispose();
  });

  it('appends turns from the new activation after the persisted range instead of overwriting seqs', async () => {
    const transcriptsDirectory = await makeDir();
    const conversationId = 'conv-append';

    const first = makeAcpHarness({ transcriptsDirectory });
    first.agent.initialize.mockResolvedValue({
      protocolVersion: 1,
      agentCapabilities: { loadSession: false },
    });
    const firstRuntime = new AcpRuntime(first.deps);
    await firstRuntime.startSession(makeStartInput({ conversationId }), 'fresh');
    await runOneTurn(firstRuntime, first, conversationId, '第一轮', '答一');
    await vi.waitFor(async () => {
      const page = await firstRuntime.loadHistory(conversationId, undefined, 100);
      if (!page.success || page.data.kind !== 'available') throw new Error('not ready');
      const texts = page.data.turns.flatMap((turn) =>
        turn.items.flatMap((item) => (item.kind === 'message' ? [item.text] : []))
      );
      expect(texts).toContain('第一轮');
    });
    await firstRuntime.dispose();

    const second = makeAcpHarness({ transcriptsDirectory });
    second.agent.initialize.mockResolvedValue({
      protocolVersion: 1,
      agentCapabilities: { loadSession: false },
    });
    const secondRuntime = new AcpRuntime(second.deps);
    const secondStart = await secondRuntime.startSession(makeStartInput({ conversationId }), 'fresh');
    expect(secondStart.success).toBe(true);
    await runOneTurn(secondRuntime, second, conversationId, '第二轮', '答二');

    let history = await secondRuntime.loadHistory(conversationId, undefined, 100);
    await vi.waitFor(async () => {
      const page = await secondRuntime.loadHistory(conversationId, undefined, 100);
      if (!page.success || page.data.kind !== 'available') throw new Error('not ready');
      const texts = page.data.turns.flatMap((turn) =>
        turn.items.flatMap((item) => (item.kind === 'message' ? [item.text] : []))
      );
      expect(texts).toContain('第二轮');
    });
    history = await secondRuntime.loadHistory(conversationId, undefined, 100);
    if (!history.success || history.data.kind !== 'available') throw new Error('no history');
    const seqs = history.data.turns.map((turn) => turn.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    const ids = history.data.turns.map((turn) => turn.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(history.data.turns.some((turn) => '_xgGen' in turn)).toBe(false);
    const texts = history.data.turns.flatMap((turn) =>
      turn.items.flatMap((item) => (item.kind === 'message' ? [item.text] : []))
    );
    for (const text of ['第一轮', '答一', '第二轮', '答二']) expect(texts).toContain(text);
    // 历史必须从旧到新排列，且旧 turn 在新 turn 之前
    expect(texts.indexOf('答一')).toBeLessThan(texts.indexOf('第二轮'));
    await secondRuntime.dispose();
  });
});
