// [XG-CUSTOM 2026-11-25] 任务头 Kaneo/T5 状态带：只读 /v1/dot/kaneo/task，不复制看板、不在 renderer 存 token。
import { Badge } from '@emdash/ui/react/primitives';
import { useEffect, useState } from 'react';
import { openExternal } from '@core/primitives/desktop-host/browser/host-client';

const XG_DOT_BASE = (() => {
  try {
    const o = localStorage.getItem('xg.dotBase');
    if (o) return o.replace(/\/$/, '');
  } catch {}
  return 'http://192.168.15.195:8900';
})();

type KaneoTaskInfo = {
  ok?: boolean;
  linked?: boolean;
  task_id?: string;
  kaneo?: {
    id?: string;
    title?: string;
    number?: number;
    status?: string;
    status_name?: string;
    project?: string;
    url?: string;
  } | null;
  t5?: {
    task_id?: string;
    cabin_id?: string;
    phase?: string;
    turns?: number;
    last?: string;
    linked?: boolean;
  } | null;
  links?: { kaneo?: string; console?: string };
};

export function KaneoTaskBadge({ taskId }: { taskId: string }) {
  const [d, setD] = useState<KaneoTaskInfo | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch(`${XG_DOT_BASE}/v1/dot/kaneo/task?task_id=${encodeURIComponent(taskId)}`, {
        cache: 'no-store',
      })
        .then((r) => r.json())
        .then((j) => {
          if (alive) setD(j);
        })
        .catch(() => {
          if (alive) setD(null);
        });
    };
    load();
    const t = setInterval(load, 15000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [taskId]);

  if (!d?.ok) return null;
  const k = d.kaneo;
  const t5 = d.t5;
  if (!k && !t5) return null;
  const phase = t5?.phase || '';
  const tone =
    phase === 'done' ? 'success' : phase === 'failed' ? 'warning' : phase === 'active' ? 'success' : 'neutral';
  return (
    <span className="ml-2 flex min-w-0 items-center gap-1.5 text-[11px] text-foreground-muted">
      {k ? (
        <button
          type="button"
          className="max-w-56 truncate rounded-md border border-border-subtle px-1.5 py-0.5 hover:bg-surface-hover"
          title={`Kaneo #${k.number ?? '—'} · ${k.status_name || k.status || ''} · ${k.project || ''}`}
          onClick={() => {
            if (k.url) void openExternal(k.url);
          }}
        >
          Kaneo #{k.number ?? '—'} · {k.status_name || k.status || '—'}
        </button>
      ) : (
        <span className="rounded-md border border-dashed border-border-subtle px-1.5 py-0.5">
          未关联 Kaneo
        </span>
      )}
      {t5 ? (
        <Badge tone={tone} variant="outline" title={`cabin ${t5.cabin_id || '—'}`}>
          T5 {phase || '—'} · {t5.turns ?? 0}
        </Badge>
      ) : null}
      {t5?.last ? <span className="hidden xl:inline">最近 {String(t5.last).slice(5, 16)}</span> : null}
    </span>
  );
}
