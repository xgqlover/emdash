import { describe, expect, it } from 'vitest';
import {
  buildWorkflowRuns,
  computeSessionStatus,
  countRunningAgents,
  countWaitingForHuman,
  findWorkflowAgent,
  formatElapsed,
  isWorkflowRunEnded,
  orderRunsForTreeView,
  type WorkflowRun,
  type WorkflowRunSource,
} from './botline-tree-model';
import type { AgentState } from '@emdash/core/runtimes/acp/api/client';

const NOW = 1_796_343_600_000;

function agent(over: Partial<AgentState> & Pick<AgentState, 'agentId' | 'name'>): AgentState {
  return {
    toolCallId: `call-${over.agentId}`,
    launchTurnId: 'conv-1:turn:0',
    status: 'running',
    startedAt: NOW - 5_000,
    ...over,
  };
}

function source(agents: AgentState[], over: Partial<WorkflowRunSource> = {}): WorkflowRunSource {
  return { id: 'conv-1', title: 'sxsj · R2', active: true, agents, ...over };
}

describe('buildWorkflowRuns', () => {
  it('按 launchTurnId 折成 Phase，并按 Turn 号排序', () => {
    const runs = buildWorkflowRuns(
      [
        source([
          agent({ agentId: 'a2', name: '品牌战略师', launchTurnId: 'conv-1:turn:2' }),
          agent({ agentId: 'a1', name: '品牌策略规划师', launchTurnId: 'conv-1:turn:1' }),
          agent({
            agentId: 'a0',
            name: 'dispatcher',
            launchTurnId: 'conv-1:turn:1',
            status: 'completed',
            completedAt: NOW - 1_000,
          }),
        ]),
      ],
      { now: NOW }
    );
    expect(runs).toHaveLength(1);
    expect(runs[0].phases.map((p) => p.name)).toEqual(['Turn 1', 'Turn 2']);
    expect(runs[0].agent_count).toBe(3);
    expect(runs[0].completed_agent_count).toBe(1);
    expect(runs[0].status).toBe('running');
  });

  it('全部 completed 时 run 收口为 completed；失败优先于完成', () => {
    const done = buildWorkflowRuns(
      [
        source([
          agent({ agentId: 'a', name: 'A', status: 'completed', completedAt: NOW }),
          agent({ agentId: 'b', name: 'B', status: 'completed', completedAt: NOW }),
        ]),
      ],
      { now: NOW }
    );
    expect(done[0].status).toBe('completed');
    expect(isWorkflowRunEnded(done[0].status)).toBe(true);

    const failed = buildWorkflowRuns(
      [
        source([
          agent({ agentId: 'a', name: 'A', status: 'completed', completedAt: NOW }),
          agent({ agentId: 'b', name: 'B', status: 'failed', completedAt: NOW }),
        ]),
      ],
      { now: NOW }
    );
    expect(failed[0].status).toBe('failed');
  });

  it('running 超过 2h 兜底成 stopped，不再计入在跑', () => {
    const runs = buildWorkflowRuns(
      [
        source([
          agent({ agentId: 'old', name: '老行', startedAt: NOW - 3 * 60 * 60 * 1000 }),
          agent({ agentId: 'new', name: '新行', startedAt: NOW - 1_000 }),
        ]),
      ],
      { now: NOW }
    );
    const rows = runs[0].phases[0].agents;
    expect(rows.find((a) => a.id === 'old')?.status).toBe('stopped');
    expect(rows.find((a) => a.id === 'old')?.stale).toBe(true);
    expect(countRunningAgents(runs)).toBe(1);
  });

  it('model / tokenCount / activity / usage 透传到四层', () => {
    const runs = buildWorkflowRuns(
      [
        source(
          [
            agent({
              agentId: 'a1',
              name: '品牌策略规划师',
              model: 'qwen-27b',
              tokenCount: 512,
              activity: [{ at: NOW - 1_000, kind: 'status', text: '正在写卖点' }],
            }),
          ],
          { usage: { contextUsed: 512, contextSize: 8192 } }
        ),
      ],
      { now: NOW }
    );
    expect(runs[0].usage).toEqual({ contextUsed: 512, contextSize: 8192 });
    expect(runs[0].model).toBe('qwen-27b');
    expect(runs[0].phases[0].agents[0]).toMatchObject({
      model: 'qwen-27b',
      token_count: 512,
      last_activity: '正在写卖点',
    });
  });

  it('缺 launchTurnId 的孤儿行落「未归属轮次」，排在最后', () => {
    const runs = buildWorkflowRuns(
      [
        source([
          agent({ agentId: 'orphan', name: '孤儿', launchTurnId: null }),
          agent({ agentId: 't0', name: 'T0', launchTurnId: 'conv-1:turn:0' }),
        ]),
      ],
      { now: NOW }
    );
    expect(runs[0].phases.map((p) => p.name)).toEqual(['Turn 0', '未归属轮次']);
  });

  it('空的/无会话的源不产 run', () => {
    expect(buildWorkflowRuns([source([])], { now: NOW })).toEqual([]);
  });
});

describe('树工具', () => {
  const base: WorkflowRun = {
    id: 'r1',
    name: 'R1',
    status: 'running',
    active: true,
    phases: [
      {
        id: 'p1',
        name: 'Turn 0',
        status: 'running',
        order: 0,
        agents: [
          {
            id: 'a1',
            name: 'A',
            status: 'running',
            started_at: NOW - 3_000,
          },
          { id: 'a2', name: 'B', status: 'waiting_for_human', started_at: NOW - 2_000 },
        ],
        agent_count: 2,
        completed_agent_count: 0,
      },
    ],
    agent_count: 2,
    completed_agent_count: 0,
  };

  it('computeSessionStatus：running 优先，终态再分 completed/failed', () => {
    expect(computeSessionStatus([{ status: 'running' }, { status: 'completed' }])).toBe('running');
    expect(computeSessionStatus([{ status: 'completed' }, { status: 'completed' }])).toBe('completed');
    expect(computeSessionStatus([{ status: 'failed' }, { status: 'completed' }])).toBe('failed');
    expect(computeSessionStatus([])).toBe('planned');
  });

  it('orderRunsForTreeView：活的在前，其余按 started_at 倒序', () => {
    const endedOld = { ...base, id: 'old', status: 'completed' as const, started_at: 1 };
    const endedNew = { ...base, id: 'new', status: 'completed' as const, started_at: 9 };
    const live = { ...base, id: 'live', status: 'running' as const, started_at: 5 };
    const { live: liveRows, ended } = orderRunsForTreeView([endedOld, live, endedNew]);
    expect(liveRows.map((r) => r.id)).toEqual(['live']);
    expect(ended.map((r) => r.id)).toEqual(['new', 'old']);
  });

  it('findWorkflowAgent / countWaitingForHuman', () => {
    expect(findWorkflowAgent([base], 'r1', 'a2')?.phase.id).toBe('p1');
    expect(findWorkflowAgent([base], 'r1', 'nope')).toBeNull();
    expect(countWaitingForHuman(base)).toBe(1);
  });

  it('formatElapsed：秒/分/时', () => {
    expect(formatElapsed(12_000)).toBe('12s');
    expect(formatElapsed(80_000)).toBe('1m20s');
    expect(formatElapsed(3_720_000)).toBe('1h02m');
  });
});
