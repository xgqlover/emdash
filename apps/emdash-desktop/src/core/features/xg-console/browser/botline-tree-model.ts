// [XG-PORT 2026-12-04] 从 openJiuwen JiuwenSwarm 中控台移植，不再只改标签：
//   channels/web/frontend/src/components/teamArea/workflowTypes.ts
//     → WorkflowStatus / WorkflowAgent / WorkflowPhase / WorkflowRun 四层模型，
//       compactTokenLabel / formatBudgetK / orderRunsForTreeView / isWorkflowRunEnded /
//       computeSessionStatus / groupWorkflowAgentsByName / countWaitingForHuman。
//   channels/web/frontend/src/components/teamArea/SwarmflowTreeView.tsx
//     → StatusIcon / ProgressBar / Run→Phase→Agent 缩进树（见 botline-tree.tsx）。
//
// 差异（就地适配，不是砍功能）：上游的 run 由 SwarmFlow 引擎的
// workflow_started/phase/agent_started/agent_completed/agent_activity 事件累积；
// 本机没有 SwarmFlow 引擎，但有 ACP 的 `AgentState[]`，其中
// `launchTurnId = <conversationId>:turn:<n>` 已经是天然的 phase 分组键。
// 所以这里把「引擎事件 → 四层」换成「ACP 行 → 四层」，字段与状态词保持上游口径，
// 以后接真事件时只换 buildWorkflowRuns 的输入，不动渲染层。
import type { AgentState } from '@emdash/core/runtimes/acp/api/client';

/** 与上游 WorkflowStatus 同名同义；`stopped` 用于 ACP 进程被杀后没发终态的旧行。 */
export type WorkflowStatus =
  | 'planned'
  | 'pending'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'waiting_for_human';

export interface WorkflowAgent {
  id: string;
  name: string;
  status: WorkflowStatus;
  /** Epoch ms（上游是 ISO 字符串；本机 ACP 本来就是毫秒，渲染层统一按 ms 读）。 */
  started_at?: number;
  completed_at?: number;
  /** Claude 式后台代理：可跨轮存活，不参与本轮 replay 收口。 */
  background?: boolean;
  /** provider 给的完成摘要。 */
  summary?: string;
  tool_call_id?: string;
  launch_turn_id?: string | null;
  /** true = running 行超过兜底窗口，按 stopped 显示（不谎报在跑）。 */
  stale?: boolean;
  /** 该行实际使用的模型（provider 报才有）。 */
  model?: string;
  /** provider 报的 token 数（目前是 usage_update 的上下文占用）。 */
  token_count?: number;
  /** provider 给的最新一条进展文本（subagent summary），从不自己编。 */
  last_activity?: string;
}

export interface WorkflowPhase {
  id: string;
  name: string;
  status: WorkflowStatus;
  agents: WorkflowAgent[];
  agent_count: number;
  completed_agent_count: number;
  /** phase 在 run 内的执行序（Turn n）。 */
  order: number;
}

export interface WorkflowRun {
  id: string;
  name: string;
  status: WorkflowStatus;
  phases: WorkflowPhase[];
  agent_count: number;
  completed_agent_count: number;
  started_at?: number;
  completed_at?: number;
  /** 会话还在（provider 进程活着）。 */
  active: boolean;
  /** 会话级 usage（上下文占用/容量），来自 ACP `usage_update`。 */
  usage?: { contextUsed: number; contextSize: number };
  /** run 级模型：取该 run 内第一个报过 model 的行。 */
  model?: string;
}

/** 一棵树的输入：一个会话 + 它的 ACP 行。 */
export interface WorkflowRunSource {
  id: string;
  title: string;
  active: boolean;
  agents: AgentState[];
  usage?: { contextUsed: number; contextSize: number };
}

const STALE_RUNNING_MS = 2 * 60 * 60 * 1000;

/** 上游 compactTokenLabel 的同款口径：500 不提前进 K，1250 → 1.3K。 */
export function compactTokenLabel(value: number): string {
  if (value < 1000) return `${Math.round(value)}`;
  if (value < 1_000_000) {
    const k = (value / 1000).toFixed(1);
    return `${k.endsWith('.0') ? k.slice(0, -2) : k}K`;
  }
  const m = (value / 1_000_000).toFixed(1);
  return `${m.endsWith('.0') ? m.slice(0, -2) : m}M`;
}

/** 上游 formatBudgetK：无上限只显示已用。 */
export function formatBudgetK(budget: { total: number | null; spent: number }): string {
  const spent = compactTokenLabel(budget.spent ?? 0);
  if (budget.total == null) return spent;
  return `${spent}/${compactTokenLabel(budget.total)}`;
}

export function isWorkflowRunEnded(status: WorkflowStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'stopped';
}

/** 上游 orderRunsForTreeView：活的在前，其余按开始时间倒序；同态按名字稳定。 */
export function orderRunsForTreeView(runs: WorkflowRun[]): { live: WorkflowRun[]; ended: WorkflowRun[] } {
  const live = runs.filter((r) => !isWorkflowRunEnded(r.status));
  const ended = runs.filter((r) => isWorkflowRunEnded(r.status));
  const byStart = (a: WorkflowRun, b: WorkflowRun) =>
    (b.started_at ?? 0) - (a.started_at ?? 0) || a.name.localeCompare(b.name);
  return { live: live.sort(byStart), ended: ended.sort(byStart) };
}

/** 上游 computeSessionStatus：任一轮 running 就是 running；全终态再看失败。 */
export function computeSessionStatus(items: { status: WorkflowStatus }[]): WorkflowStatus {
  if (items.some((x) => x.status === 'running' || x.status === 'waiting_for_human')) return 'running';
  if (items.some((x) => x.status === 'failed')) return 'failed';
  if (items.length > 0 && items.every((x) => x.status === 'completed')) return 'completed';
  if (items.some((x) => x.status === 'paused')) return 'paused';
  if (items.some((x) => x.status === 'stopped')) return 'stopped';
  return items.length ? 'pending' : 'planned';
}

/** 上游 groupWorkflowAgentsByName：同名多次调用折叠成一组。 */
export function groupWorkflowAgentsByName(agents: WorkflowAgent[]): { name: string; agents: WorkflowAgent[] }[] {
  const byName = new Map<string, WorkflowAgent[]>();
  for (const a of agents) {
    const bucket = byName.get(a.name);
    if (bucket) bucket.push(a);
    else byName.set(a.name, [a]);
  }
  return [...byName.entries()].map(([name, rows]) => ({ name, agents: rows }));
}

export function findWorkflowAgent(
  runs: WorkflowRun[],
  runId: string,
  agentId: string
): { run: WorkflowRun; phase: WorkflowPhase; agent: WorkflowAgent } | null {
  const run = runs.find((r) => r.id === runId);
  if (!run) return null;
  for (const phase of run.phases) {
    const agent = phase.agents.find((a) => a.id === agentId);
    if (agent) return { run, phase, agent };
  }
  return null;
}

export function countWaitingForHuman(run: WorkflowRun): number {
  return run.phases.reduce(
    (n, p) => n + p.agents.filter((a) => a.status === 'waiting_for_human').length,
    0
  );
}

/** `<conversationId>:turn:3` → { order: 3, name: 'Turn 3' }；旧行没有 turn 就落“未归属轮次”。 */
function turnOf(launchTurnId: string | null | undefined): { id: string; name: string; order: number } {
  if (!launchTurnId) return { id: 'orphan', name: '未归属轮次', order: Number.MAX_SAFE_INTEGER };
  const m = /:turn:(\d+)$/.exec(launchTurnId);
  if (m) return { id: launchTurnId, name: `Turn ${m[1]}`, order: Number(m[1]) };
  return { id: launchTurnId, name: launchTurnId.slice(0, 12), order: Number.MAX_SAFE_INTEGER - 1 };
}

function phaseStatus(agents: WorkflowAgent[]): WorkflowStatus {
  if (agents.some((a) => a.status === 'running')) return 'running';
  if (agents.some((a) => a.status === 'waiting_for_human')) return 'running';
  if (agents.some((a) => a.status === 'failed')) return 'failed';
  if (agents.length > 0 && agents.every((a) => a.status === 'completed')) return 'completed';
  if (agents.length > 0 && agents.every((a) => a.status === 'stopped')) return 'stopped';
  return agents.length ? 'pending' : 'planned';
}

function runStatus(run: Pick<WorkflowRun, 'active' | 'phases'>): WorkflowStatus {
  const status = computeSessionStatus(run.phases);
  if (status === 'running') return 'running';
  // 会话还活着但所有行都完了：run 也收口；只有「active 且一行没有」才显示 running。
  if (run.active && run.phases.length === 0) return 'running';
  return status;
}

/**
 * 把 ACP 行折成上游的 WorkflowRun → Phase → Agent 四层。
 *
 * 排序：phase 按 turn 号；agent 按 started_at，再按 name 稳定。
 * 兜底：running 超过 `staleRunningMs`（默认 2h）→ stopped + stale，绝不谎报“在跑”。
 */
export function buildWorkflowRuns(
  sources: WorkflowRunSource[],
  opts: { now?: number; staleRunningMs?: number } = {}
): WorkflowRun[] {
  const now = opts.now ?? Date.now();
  const staleMs = opts.staleRunningMs ?? STALE_RUNNING_MS;

  const runs: WorkflowRun[] = [];
  for (const src of sources) {
    if (src.agents.length === 0) continue;
    const byTurn = new Map<string, WorkflowAgent[]>();
    for (const a of src.agents) {
      const turn = turnOf(a.launchTurnId);
      const stale = a.status === 'running' && a.startedAt > 0 && now - a.startedAt > staleMs;
      const agent: WorkflowAgent = {
        id: a.agentId,
        name: a.name,
        status: stale ? 'stopped' : a.status,
        started_at: a.startedAt,
        completed_at: a.completedAt,
        background: a.background,
        summary: a.summary,
        tool_call_id: a.toolCallId,
        launch_turn_id: a.launchTurnId,
        stale: stale || undefined,
        model: a.model,
        token_count: a.tokenCount,
        last_activity: a.activity?.length ? a.activity[a.activity.length - 1].text : undefined,
      };
      const bucket = byTurn.get(turn.id);
      if (bucket) bucket.push(agent);
      else byTurn.set(turn.id, [agent]);
    }

    const phases: WorkflowPhase[] = [...byTurn.entries()]
      .map(([id, agents]) => {
        agents.sort((x, y) => (x.started_at ?? 0) - (y.started_at ?? 0) || x.name.localeCompare(y.name));
        return {
          id,
          name: turnOf(agents[0]?.launch_turn_id).name,
          status: phaseStatus(agents),
          agents,
          agent_count: agents.length,
          completed_agent_count: agents.filter((a) => a.status === 'completed').length,
          order: turnOf(agents[0]?.launch_turn_id).order,
        };
      })
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));

    const agentCount = phases.reduce((n, p) => n + p.agent_count, 0);
    const completedCount = phases.reduce((n, p) => n + p.completed_agent_count, 0);
    const starts = phases.flatMap((p) => p.agents.map((a) => a.started_at)).filter((n): n is number => n != null);
    const ends = phases
      .flatMap((p) => p.agents.map((a) => a.completed_at))
      .filter((n): n is number => n != null);
    const run: WorkflowRun = {
      id: src.id,
      name: src.title,
      active: src.active,
      phases,
      agent_count: agentCount,
      completed_agent_count: completedCount,
      started_at: starts.length ? Math.min(...starts) : undefined,
      status: 'planned',
      ...(src.usage
        ? { usage: { contextUsed: src.usage.contextUsed, contextSize: src.usage.contextSize } }
        : {}),
      ...(() => {
        const model = phases.flatMap((p) => p.agents).find((a) => a.model)?.model;
        return model ? { model } : {};
      })(),
    };
    run.status = runStatus(run);
    if (isWorkflowRunEnded(run.status) && ends.length) run.completed_at = Math.max(...ends);
    runs.push(run);
  }
  return [...orderRunsForTreeView(runs).live, ...orderRunsForTreeView(runs).ended];
}

/** 角标口径：只数真正在跑的前台/后台行（stopped 不算）。 */
export function countRunningAgents(runs: WorkflowRun[]): number {
  return runs.reduce(
    (n, r) => n + r.phases.reduce((m, p) => m + p.agents.filter((a) => a.status === 'running').length, 0),
    0
  );
}

/** 无依赖的耗时格式：12s / 1m20s / 1h2m。 */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}
