// [XG-CUSTOM 2026-11-17] 右栏第四个折叠块「中控台」：嵌在 变更/已暂存/拉取请求 上面。
// 数据只读 /v1/dot/status（单源，不存副本）；折叠时不轮询。
import { useEffect, useState } from 'react';
import { useXgDotBase } from '@core/services/xg-dot-base/browser/dot-base';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { conversationRegistry } from '@core/features/conversations/api/browser/stores/conversation-registry';
import { useTaskViewContext } from '@core/features/tasks/contributions/browser/task-view-context';
import { cn } from '@core/primitives/styling/browser/cn';

type Ticket = { owner?: string; stage?: string; age_s?: number; title?: string };
type Status = {
  ok?: boolean; state?: string; working?: Ticket[]; tickets?: Ticket[];
  flows?: string[]; health?: Record<string, boolean>;
  af?: { unanswered_effective?: number; over_count?: number; auto_confirmable?: number };
};

export const XgConsoleSection = observer(function XgConsoleSection() {
  // [XG-CUSTOM 2026-11-27] 基址不再写死（见 services/xg-dot-base）
  const dotBase = useXgDotBase();
  const [open, setOpen] = useState(true);
  const [data, setData] = useState<Status | null>(null);
  const [err, setErr] = useState('');

  // [XG 2026-11-26] 子代理卡：只读本 task 的 `acp.session.agents` 副本（含前台子代理）。
  // 数据来自活会话的 live model，不经 8900，也不写库。
  const { taskId } = useTaskViewContext();
  const manager = conversationRegistry.get(taskId) ?? null;
  // [XG 2026-11-26] 只认**本轮还活着**的 running：provider 被 kill/重启后旧会话的
  //   agents 不会自己发 completed，live model 会永远停在 running（中控台显示 8 个在跑）。
  //   这里按 startedAt 做 2h 兜底；真正该清的是进程退出事件，后续在 host 侧补。
  // [XG-CUSTOM 2026-11-27] 子代理「在跑」的存活判据（纯客户端，不指望 provider 发 completed）：
  //   桥被重启、或用户在球侧说「退出/让位」时，provider 不会给这些前台子代理补 completed，
  //   host 侧 session.agents 会永远停在 running ⇒ 中控台一直显示「在跑」。
  //   前台（本轮干活的）只给 5 分钟；后台（明确 long-running）给 15 分钟。
  const AGENT_TTL_FG_MS = 5 * 60 * 1000;
  const AGENT_TTL_BG_MS = 15 * 60 * 1000;
  const now = Date.now();
  const agentRows = manager
    ? [...manager.acpAgents.entries()].flatMap(([conversationId, agents]) => {
        if (!manager.isSessionActive(conversationId)) return [];
        const running = agents.filter(
          (agent) =>
            agent.status === 'running' &&
            // [XG-CUSTOM 2026-11-27] **没有 startedAt 一律不算在跑**：
            //   旧写法 `!agent.startedAt || ...` 会把缺时间戳的行永远当成在跑（真机：从昨天起一直在显示）。
            //   宁可少显示一行，也不谎报「在跑」。
            !!agent.startedAt &&
            now - agent.startedAt <
              (agent.background === true ? AGENT_TTL_BG_MS : AGENT_TTL_FG_MS)
        );
        if (running.length === 0) return [];
        const title =
          manager.conversations.get(conversationId)?.data.title ?? conversationId.slice(0, 8);
        return [{ conversationId, title, running }];
      })
    : [];
  const runningAgents = agentRows.reduce((n, row) => n + row.running.length, 0);
  const runningBackground = agentRows.reduce(
    (n, row) => n + row.running.filter((agent) => agent.background === true).length,
    0
  );

  useEffect(() => {
    if (!open) return;
    if (!dotBase) {
      setErr('状态接口未探到（8900 候选地址全不可达）');
      return;
    }
    let alive = true;
    const DOT = `${dotBase}/v1/dot/status`;
    const tick = async () => {
      try {
        const r = await fetch(DOT, { cache: 'no-store' });
        const j = (await r.json()) as Status;
        if (alive) { setData(j); setErr(''); }
      } catch (e) {
        if (alive) setErr('状态接口不通（8900）');
      }
    };
    void tick();
    const id = setInterval(tick, 3000);
    return () => { alive = false; clearInterval(id); };
  }, [open, dotBase]);

  const working = data?.working ?? [];
  const badges = Object.entries(data?.health ?? {});
  const af = data?.af;

  return (
    <div className="border-b border-border-subtle">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-surface-hover"
      >
        {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        <span className="text-sm font-medium">中控台</span>
        <span
          className={cn(
            'rounded px-1.5 py-0.5 text-xs',
            working.length ? 'bg-success-subtle text-success' : 'bg-surface-subtle text-fg-muted',
          )}
        >
          {working.length ? `在跑 ${working.length}` : '空闲'}
        </span>
        {runningAgents > 0 && (
          <span className="rounded bg-success-subtle px-1.5 py-0.5 text-xs text-success">
            子代理 {runningAgents}
          </span>
        )}
      </button>

      {open && (
        <div className="space-y-1.5 px-3 pb-2 text-xs text-fg-muted">
          {err && <div className="text-warning">{err}</div>}
          {af && (
            <div className="text-xs text-fg-muted">
              AF 待接 {af.unanswered_effective ?? '?'}（超 7 天 {af.over_count ?? '?'}）
            </div>
          )}
          {manager && (
            <div className="rounded border border-border-subtle bg-surface-subtle/40 p-2">
              <div className="px-1 pb-1 text-[10px] text-fg-muted/70">
                R0 无执行行 · R1 多行 · R2 一行
              </div>
              <div className="flex items-center gap-2">
                <span className="text-fg">子代理</span>
                <span
                  className={cn(
                    'rounded px-1.5 py-0.5 text-[11px]',
                    runningAgents
                      ? 'bg-success-subtle text-success'
                      : 'bg-surface-subtle text-fg-muted',
                  )}
                >
                  {runningAgents ? `${runningAgents} 在跑` : '无'}
                </span>
                {runningBackground > 0 && <span className="text-[11px]">后台 {runningBackground}</span>}
              </div>
              {agentRows.length === 0 && (
                <div className="mt-1 text-[11px] opacity-60">没有运行中的子代理</div>
              )}
              {agentRows.slice(0, 4).map(({ conversationId, title, running }) => (
                <div key={conversationId} className="mt-1">
                  <div className="truncate text-fg">{title}</div>
                  {running.slice(0, 4).map((agent) => (
                    <div key={agent.agentId} className="flex items-center gap-2 pl-2">
                      <span className="size-1.5 shrink-0 rounded-full bg-success" />
                      <span className="truncate">{agent.name}</span>
                      <span className="ml-auto shrink-0 text-[11px]">
                        {agent.background === true ? '后台' : '前台'}
                      </span>
                    </div>
                  ))}
                  {running.length > 4 && (
                    <div className="pl-2 text-[11px] opacity-60">还有 {running.length - 4} 个</div>
                  )}
                </div>
              ))}
              {agentRows.length > 4 && (
                <div className="mt-1 text-[11px] opacity-60">还有 {agentRows.length - 4} 条会话</div>
              )}
            </div>
          )}
          {working.length === 0 && !err && <div>没有在跑的票</div>}
          {working.map((t, i) => (
            <div key={i} className="flex items-center gap-2">
              <span className="text-success">●</span>
              <span className="truncate text-fg">{t.owner ?? '?'}</span>
              <span className="ml-auto shrink-0">{t.age_s ?? 0}s</span>
            </div>
          ))}
          {data?.state === 'running' && !working.length && <div>状态 running，但票未落盘</div>}
          {badges.length > 0 && (
            <div className="flex flex-wrap gap-1 pt-1">
              {badges.map(([k, v]) => (
                <span key={k} className={cn('rounded px-1', v ? 'text-success' : 'text-danger')}>
                  {k} {v ? '✓' : '✗'}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
