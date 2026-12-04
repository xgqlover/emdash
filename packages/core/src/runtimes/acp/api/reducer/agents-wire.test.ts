import { describe, expect, it } from 'vitest';
import { AcpTranscriptParser } from './parser';
import type { NormalizedEvent } from './normalized-event';

const parser = () => new AcpTranscriptParser({ conversationId: 'wire' });

const start = (over: Partial<Extract<NormalizedEvent, { kind: 'subagent' }>> = {}) =>
  ({
    kind: 'subagent',
    toolCallId: 'tc-1',
    title: '品牌策略规划师',
    status: 'in_progress',
    parentToolCallId: null,
    agentId: 'a1',
    background: false,
    ...over,
  }) satisfies NormalizedEvent;

describe('agents wire · model / token / activity', () => {
  it('spawn 事件带 model/tokenCount/nodeType 时写进 AgentState', () => {
    const p = parser();
    p.pushEvent(start({ model: 'deepseek-v4', tokenCount: 1234, nodeType: 'agent' }), 100);
    expect(p.agents).toHaveLength(1);
    expect(p.agents[0]).toMatchObject({
      agentId: 'a1',
      model: 'deepseek-v4',
      tokenCount: 1234,
      nodeType: 'agent',
      status: 'running',
    });
  });

  it('subagent_update 的 summary 进 activity，并收口状态', () => {
    const p = parser();
    p.pushEvent(start(), 100);
    p.pushEvent(
      { kind: 'subagent_update', agentId: 'a1', status: 'completed', summary: '已出 3 版文案' },
      200
    );
    expect(p.agents[0]).toMatchObject({ status: 'completed', completedAt: 200 });
    expect(p.agents[0].activity).toEqual([{ at: 200, kind: 'status', text: '已出 3 版文案' }]);
  });

  it('带 agentId 的 usage 归到具体专家行，并保留会话级 usage', () => {
    const p = parser();
    p.pushEvent(start(), 100);
    p.pushEvent(
      {
        kind: 'usage',
        usage: { contextUsed: 500, contextSize: 1000, cost: null },
        agentId: 'a1',
        model: 'qwen-27b',
      },
      300
    );
    expect(p.agents[0]).toMatchObject({ tokenCount: 500, model: 'qwen-27b' });
    expect(p.agents[0].activity?.at(-1)).toEqual({
      at: 300,
      kind: 'usage',
      text: '500/1000 tokens',
    });
    expect(p.usage).toMatchObject({ contextUsed: 500, contextSize: 1000 });
  });

  it('归不到行的 usage 只更新会话级，不新建专家行', () => {
    const p = parser();
    p.pushEvent({ kind: 'usage', usage: { contextUsed: 9, contextSize: 10, cost: null } }, 300);
    expect(p.agents).toEqual([]);
    expect(p.usage).toMatchObject({ contextUsed: 9, contextSize: 10 });
  });

  it('activity 同文去重且最多 20 条', () => {
    const p = parser();
    p.pushEvent(start(), 100);
    for (let i = 0; i < 25; i++) {
      p.pushEvent(
        { kind: 'subagent_update', agentId: 'a1', status: 'in_progress', summary: `进展 ${i}` },
        200 + i
      );
    }
    const activity = p.agents[0].activity ?? [];
    expect(activity).toHaveLength(20);
    expect(activity.at(-1)?.text).toBe('进展 24');

    p.pushEvent({ kind: 'subagent_update', agentId: 'a1', status: 'in_progress', summary: '进展 24' }, 300);
    expect(p.agents[0].activity?.at(-1)?.text).toBe('进展 24');
    expect(p.agents[0].activity).toHaveLength(20);
  });
});
