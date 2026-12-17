// [XG-CUSTOM 2026-12-17] P10 子代理展开：_meta.xiangwo.parentToolCallId → NormalizedEvent.parentToolCallId。
import { describe, expect, it } from 'vitest';
import { AcpTranscriptParser, type NormalizedEvent } from '@emdash/core/runtimes/acp/api';
import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { enrichXiangwoUpdate } from './acp-transform';

function toolCall(parent: string | null = null): NormalizedEvent {
  return {
    kind: 'tool_call',
    toolCallId: 'sub:agent:c1',
    title: 'ls -la',
    toolKind: 'execute',
    status: 'in_progress',
    parentToolCallId: parent,
    diffs: [],
    locations: [],
  };
}

describe('enrichXiangwoUpdate parentToolCallId', () => {
  it('brings a plain child tool call under its subagent row', () => {
    const out = enrichXiangwoUpdate(toolCall(), {
      sessionUpdate: 'tool_call',
      toolCallId: 'sub:agent:c1',
      title: 'ls -la',
      kind: 'execute',
      status: 'in_progress',
      _meta: { xiangwo: { parentToolCallId: 'row-a', agentId: 'agent-a', subagentChild: true } },
    } as unknown as SessionUpdate);
    expect(out).toMatchObject({ kind: 'tool_call', parentToolCallId: 'row-a' });
    expect((out as { parentToolCallId?: string | null }).parentToolCallId).toBe('row-a');
  });

  it('brings a child tool update under its subagent row and keeps output', () => {
    const out = enrichXiangwoUpdate(
      {
        kind: 'tool_update',
        toolCallId: 'sub:agent:c1',
        status: 'completed',
        parentToolCallId: null,
        outputText: 'a.txt\nb.txt',
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'sub:agent:c1',
        status: 'completed',
        _meta: { xiangwo: { parentToolCallId: 'row-a', agentId: 'agent-a', subagentChild: true } },
      } as unknown as SessionUpdate
    );
    expect(out).toMatchObject({
      kind: 'tool_update',
      parentToolCallId: 'row-a',
      status: 'completed',
      outputText: 'a.txt\nb.txt',
    });
  });

  it('still promotes subagent starts and keeps explicit parent when present', () => {
    const out = enrichXiangwoUpdate(toolCall(), {
      sessionUpdate: 'tool_call',
      toolCallId: 'sub:agent:c1',
      title: 'ls -la',
      kind: 'execute',
      status: 'in_progress',
      _meta: { xiangwo: { subagent: true, agentId: 'agent-a', nodeType: 'agent', parentToolCallId: 'outer' } },
    } as unknown as SessionUpdate);
    expect(out).toMatchObject({
      kind: 'subagent',
      agentId: 'agent-a',
      title: 'ls -la',
      parentToolCallId: 'outer',
    });
  });
});

describe('P10 nested subagent transcript', () => {
  it('attaches child tool calls under the subagent row and keeps final summary', () => {
    const parser = new AcpTranscriptParser({
      conversationId: 'conv-p10',
      enrich: (update, raw) => enrichXiangwoUpdate(update, raw),
    });
    const asUpdate = (value: Record<string, unknown>) => value as unknown as SessionUpdate;

    parser.push(asUpdate({
      sessionUpdate: 'agent_message_chunk',
      messageId: 'm1',
      content: { type: 'text', text: '开始' },
    }), 1);
    parser.push(asUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'row-a',
      title: '品牌策略师',
      kind: 'other',
      status: 'in_progress',
      _meta: { xiangwo: { subagent: true, agentId: 'agent-a', nodeType: 'agent' } },
    }), 2);
    parser.push(asUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'sub:agent-a:c1',
      title: 'ls -la',
      kind: 'execute',
      status: 'in_progress',
      _meta: { xiangwo: { parentToolCallId: 'row-a', agentId: 'agent-a', subagentChild: true } },
    }), 3);
    parser.push(asUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'sub:agent-a:c1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'a.txt' } }],
      _meta: { xiangwo: { parentToolCallId: 'row-a', agentId: 'agent-a', subagentChild: true } },
    }), 4);
    parser.push(asUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'row-a',
      status: 'completed',
      rawOutput: { gist: '子代理结果' },
      _meta: { xiangwo: { subagent: true, agentId: 'agent-a', nodeType: 'agent' } },
    }), 5);
    parser.endTurn(6);

    const turn = parser.history[0];
    const subagent = turn?.items.find((item) => item.kind === 'spawn-subagent-tool-call') as
      | { status?: string; summary?: string; children?: Array<{ kind?: string; command?: string; status?: string }> }
      | undefined;
    expect(subagent?.status).toBe('done');
    expect(subagent?.summary).toBe('子代理结果');
    expect(subagent?.children?.[0]).toMatchObject({
      kind: 'execute-tool-call',
      command: 'ls -la',
      status: 'done',
    });
  });
});
