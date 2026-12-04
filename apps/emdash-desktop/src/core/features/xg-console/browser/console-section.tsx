// [XG-CUSTOM 2026-11-17] 右栏第四个折叠块「中控台」：嵌在 变更/已暂存/拉取请求 上面。
// 数据只读 /v1/dot/status（单源，不存副本）；折叠时不轮询。
import { useEffect, useState } from 'react';
import { useXgDotBase } from '@core/services/xg-dot-base/browser/dot-base';
// [XG-CUSTOM 2026-11-28] 历史归档入口（DeepSeek 是 stateless，重启丢正文 ⇒ 只能只读翻原文）
import { useNavigate } from '@core/primitives/navigation/browser/navigation-hooks';
import { xgSpineArchiveViewDef } from '@core/features/conversations/contributions/views';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { conversationRegistry } from '@core/features/conversations/api/browser/stores/conversation-registry';
import { useTaskViewContext } from '@core/features/tasks/contributions/browser/task-view-context';
import { cn } from '@core/primitives/styling/browser/cn';
import { BotlineTree } from './botline-tree';
import { buildWorkflowRuns, countRunningAgents } from './botline-tree-model';

type Ticket = { owner?: string; stage?: string; age_s?: number; title?: string };
type Status = {
  ok?: boolean; state?: string; working?: Ticket[]; tickets?: Ticket[];
  flows?: string[]; health?: Record<string, boolean>;
  af?: { unanswered_effective?: number; over_count?: number; auto_confirmable?: number };
};

export const XgConsoleSection = observer(function XgConsoleSection() {
  // [XG-CUSTOM 2026-11-27] 基址不再写死（见 services/xg-dot-base）
  const dotBase = useXgDotBase();
  const { navigate } = useNavigate();
  const [open, setOpen] = useState(true);
  const [data, setData] = useState<Status | null>(null);
  const [err, setErr] = useState('');

  // [XG 2026-11-26] 子代理卡：只读本 task 的 `acp.session.agents` 副本（含前台子代理）。
  // 数据来自活会话的 live model，不经 8900，也不写库。
  const { taskId } = useTaskViewContext();
  const manager = conversationRegistry.get(taskId) ?? null;
  // [XG-PORT 2026-12-04] 中控台不再只数 running：照 openJiuwen 的 WorkflowRun 四层
  //   （Run → Phase → Agent）折出树。phase 用 ACP 的 `launchTurnId`（:turn:n）分组，
  //   2h 兜底也下沉到模型层（stale → stopped），渲染见 ./botline-tree.tsx。
  const now = Date.now();
  const runs = manager
    ? buildWorkflowRuns(
        [...manager.acpAgents.entries()].flatMap(([conversationId, agents]) => {
          if (!manager.isSessionActive(conversationId)) return [];
          const title =
            manager.conversations.get(conversationId)?.data.title ?? conversationId.slice(0, 8);
          const usage = manager.acpUsage.get(conversationId);
          return [
            {
              id: conversationId,
              title,
              active: true,
              agents,
              ...(usage ? { usage: { contextUsed: usage.contextUsed, contextSize: usage.contextSize } } : {}),
            },
          ];
        }),
        { now }
      )
    : [];
  const runningAgents = countRunningAgents(runs);

  useEffect(() => {
    if (!open) return;
    if (!dotBase) {
      setErr('状态接口未探到（8900 候选地址全不可达）');
      return;
    }
    let alive = true;
    const DOT = `${dotBase}/v1/dot/status`;
    // [XG-CUSTOM 2026-11-28] 两个坑：① 接口慢时不设超时，3s 一拍会越堆越多（真机 /v1/dot/status
    //   挂 25s 不返回，等于每 3s 往一个已经堵死的线程上再砸一个请求）；② 失败时仍显示「空闲」，
    //   把「不知道」说成「没在跑」。⇒ 加 2.5s 超时 + 在途去重，失败态和空闲态分开。
    let inflight = false;
    const tick = async () => {
      if (inflight) return;
      inflight = true;
      try {
        const r = await fetch(DOT, { cache: 'no-store', signal: AbortSignal.timeout(2500) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = (await r.json()) as Status;
        if (alive) {
          setData(j);
          setErr('');
        }
      } catch (e) {
        if (!alive) return;
        const timedOut = e instanceof Error && e.name === 'TimeoutError';
        setErr(timedOut ? '状态接口超时（8900 2.5s 无响应）' : '状态接口不通（8900）');
      } finally {
        inflight = false;
      }
    };
    void tick();
    const id = setInterval(() => void tick(), 3000);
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
            err
              ? 'bg-surface-subtle text-warning'
              : working.length
                ? 'bg-success-subtle text-success'
                : 'bg-surface-subtle text-fg-muted',
          )}
        >
          {/* [XG-CUSTOM 2026-11-28] 「不知道」不能说成「空闲」：接口挂了就是状态未知 */}
          {err ? '状态未知' : working.length ? `在跑 ${working.length}` : '空闲'}
        </span>
        {runningAgents > 0 && (
          <span className="rounded bg-surface-subtle px-1.5 py-0.5 text-xs text-fg-muted">
            Botline {runningAgents}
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
            <div>
              <div className="px-1 pb-1 text-[10px] text-fg-muted/70">
                R0 无执行行 · R1 多行 · R2 一行
              </div>
              <BotlineTree runs={runs} now={now} />
              {runs.length === 0 && (
                <div className="mt-1">
                  <button
                    type="button"
                    className="text-[11px] underline opacity-70 hover:opacity-100"
                    onClick={() => navigate(xgSpineArchiveViewDef({}))}
                  >
                    查看历史归档（只读）
                  </button>
                </div>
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
