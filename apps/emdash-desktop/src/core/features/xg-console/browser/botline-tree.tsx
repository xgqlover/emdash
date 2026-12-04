// [XG-PORT 2026-12-04] 缩进树渲染照 openJiuwen JiuwenSwarm
//   channels/web/frontend/src/components/teamArea/SwarmflowTreeView.tsx
// 的 Run → Phase → Agent 三层结构（状态图标 / 进度条 / 耗时 / 后台徽章），
// 数据模型见 ./botline-tree-model.ts。上游用 TeamMemberAvatar + i18n；
// 这里用 emdash 现有 token 和 lucide 图标，不引入第二套设计系统。
import { useState } from 'react';
import { ChevronDown, ChevronRight, Circle, CircleCheck, CircleX, Loader2, Pause, Square } from 'lucide-react';
import { cn } from '@core/primitives/styling/browser/cn';
import {
  compactTokenLabel,
  countRunningAgents,
  formatElapsed,
  isWorkflowRunEnded,
  type WorkflowAgent,
  type WorkflowPhase,
  type WorkflowRun,
  type WorkflowStatus,
} from './botline-tree-model';

function StatusIcon({ status, className }: { status: WorkflowStatus; className?: string }) {
  const cls = cn('size-3.5 shrink-0', className);
  switch (status) {
    case 'completed':
      return <CircleCheck className={cn(cls, 'text-success')} />;
    case 'failed':
      return <CircleX className={cn(cls, 'text-danger')} />;
    case 'running':
      return <Loader2 className={cn(cls, 'animate-spin text-success')} />;
    case 'paused':
      return <Pause className={cn(cls, 'text-warning')} />;
    case 'stopped':
      return <Square className={cn(cls, 'text-fg-muted')} />;
    case 'waiting_for_human':
      return <Circle className={cn(cls, 'text-warning')} />;
    default:
      return <Circle className={cn(cls, 'text-fg-muted')} />;
  }
}

/** 上游 ProgressBar：4px 高、完成数/总数。 */
function ProgressBar({ completed, total }: { completed: number; total: number }) {
  const pct = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;
  return (
    <span className="inline-flex h-1 w-16 shrink-0 overflow-hidden rounded-full bg-surface-subtle" title={`${completed}/${total}`}>
      <span className="h-full rounded-full bg-success" style={{ width: `${pct}%` }} />
    </span>
  );
}

function elapsedOf(row: { started_at?: number; completed_at?: number }, now: number): string | null {
  if (!row.started_at) return null;
  return formatElapsed((row.completed_at ?? now) - row.started_at);
}

function AgentRow({ agent, now }: { agent: WorkflowAgent; now: number }) {
  const elapsed = elapsedOf(agent, now);
  return (
    <div className="flex items-center gap-2 py-0.5 pl-6" title={agent.summary || undefined}>
      <StatusIcon status={agent.status} />
      <span className={cn('truncate', agent.status === 'running' ? 'text-fg' : 'text-fg-muted')}>
        {agent.name}
      </span>
      {agent.background === true && (
        <span className="shrink-0 rounded bg-surface-subtle px-1 text-[10px] text-fg-muted">后台</span>
      )}
      {agent.stale && (
        <span className="shrink-0 rounded bg-surface-subtle px-1 text-[10px] text-warning" title="running 超过 2h 兜底">
          超时
        </span>
      )}
      {agent.status === 'failed' && <span className="shrink-0 text-[10px] text-danger">失败</span>}
      {agent.model && (
        <span className="shrink-0 text-[10px] text-fg-muted/70" title={agent.model}>
          {agent.model}
        </span>
      )}
      {agent.token_count != null && agent.token_count > 0 && (
        <span className="shrink-0 text-[10px] tabular-nums text-fg-muted/70" title="provider 报的上下文 token">
          {compactTokenLabel(agent.token_count)}
        </span>
      )}
      {elapsed && <span className="ml-auto shrink-0 text-[11px] tabular-nums">{elapsed}</span>}
      {agent.last_activity && (
        <span className="hidden max-w-[18ch] shrink-0 truncate text-[10px] text-fg-muted/60 sm:inline" title={agent.last_activity}>
          {agent.last_activity}
        </span>
      )}
    </div>
  );
}

function PhaseRow({ phase, now }: { phase: WorkflowPhase; now: number }) {
  return (
    <div className="mt-0.5">
      <div className="flex items-center gap-2 py-0.5 pl-3">
        <StatusIcon status={phase.status} />
        <span className="truncate text-[11px] text-fg-muted">{phase.name}</span>
        <ProgressBar completed={phase.completed_agent_count} total={phase.agent_count} />
        <span className="shrink-0 text-[10px] tabular-nums text-fg-muted">
          {phase.completed_agent_count}/{phase.agent_count}
        </span>
      </div>
      {phase.agents.map((agent) => (
        <AgentRow key={agent.id} agent={agent} now={now} />
      ))}
    </div>
  );
}

function RunRow({ run, now }: { run: WorkflowRun; now: number }) {
  const [open, setOpen] = useState(!isWorkflowRunEnded(run.status));
  const elapsed = elapsedOf(run, now);
  return (
    <div className="mt-1 rounded border border-border-subtle bg-surface-subtle/30 p-1.5">
      <button
        type="button"
        className="flex w-full items-center gap-1.5 text-left"
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
        <StatusIcon status={run.status} />
        <span className="truncate text-fg">{run.name}</span>
        <ProgressBar completed={run.completed_agent_count} total={run.agent_count} />
        <span className="shrink-0 text-[10px] tabular-nums text-fg-muted">
          {run.completed_agent_count}/{run.agent_count}
        </span>
        {run.model && <span className="shrink-0 text-[10px] text-fg-muted/70">{run.model}</span>}
        {run.usage && run.usage.contextSize > 0 && (
          <span className="shrink-0 text-[10px] tabular-nums text-fg-muted/70" title="会话上下文占用 / 容量">
            {compactTokenLabel(run.usage.contextUsed)}/{compactTokenLabel(run.usage.contextSize)}
          </span>
        )}
        {elapsed && <span className="ml-auto shrink-0 text-[10px] tabular-nums">{elapsed}</span>}
      </button>
      {open && run.phases.map((phase) => <PhaseRow key={phase.id} phase={phase} now={now} />)}
    </div>
  );
}

/**
 * 中控台的 Botline 四层树。父组件每 3s 拉一次状态即可（这里不自己轮询）;
 * `now` 由父组件传，避免每个节点各读一次时钟导致同一帧耗时不一致。
 */
export function BotlineTree({ runs, limit = 3, now = Date.now() }: { runs: WorkflowRun[]; limit?: number; now?: number }) {
  const running = countRunningAgents(runs);
  const shown = runs.slice(0, limit);
  return (
    <div className="rounded border border-border-subtle bg-surface-subtle/40 p-2">
      <div className="flex items-center gap-2 px-1 pb-1">
        <span className="text-fg">Botline live</span>
        <span
          className={cn(
            'rounded px-1.5 py-0.5 text-[11px]',
            running ? 'bg-success-subtle text-success' : 'bg-surface-subtle text-fg-muted'
          )}
        >
          {running ? `${running} 在跑` : '无'}
        </span>
        <span className="text-[10px] text-fg-muted">Run → Turn → 行（照 SwarmflowTreeView）</span>
      </div>
      {shown.map((run) => (
        <RunRow key={run.id} run={run} now={now} />
      ))}
      {runs.length > limit && (
        <div className="px-1 pt-1 text-[11px] text-fg-muted">还有 {runs.length - limit} 条会话</div>
      )}
    </div>
  );
}
