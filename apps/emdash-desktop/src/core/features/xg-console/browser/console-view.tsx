const XG_DOT_BASE = (() => {
  // [XG-CUSTOM 2026-11-27] 旧值 `http://192.168.15.195:8900` 是 WiFi 地址，Windows 走 4G 时不可达。
  //   顺序：显式覆盖 → 解析器缓存（services/xg-dot-base 探到后写）→ ZeroTier 地址。
  try {
    const o = localStorage.getItem('xg.dotBase') || localStorage.getItem('xg.dotBase.resolved');
    if (o) return o.replace(/\/$/, '');
  } catch {}
  return 'http://10.239.5.174:8900';
})();

// [XG 2026-11-23] 三层清单（Pi / bot / 代理）走只读服务 :8916，不重启 8900 也能加。
const XG_LAYERS_BASE = XG_DOT_BASE.replace(/:\d+$/, ':8916');

// [XG 2026-12-03] M2 发布台：8096 只读读门（self-changes 的 publish/retract 状态）。
const XG_KB_BASE = XG_DOT_BASE.replace(/:\d+$/, ':8096');

// [XG-CUSTOM 2026-11-25] Kaneo 卡/看板：默认与 8900 同主机、5180 端口；可用 localStorage['xg.kaneoBase'] 覆盖。
const XG_KANEO_BASE = (() => {
  try {
    const o = localStorage.getItem('xg.kaneoBase');
    if (o) return o.replace(/\/$/, '');
  } catch {}
  return XG_DOT_BASE.replace(/:\d+$/, ':5180');
})();

// [XG-CUSTOM 2026-11-17] 中控台：照 emdash 原生骨架（PageLayout + CardGrid + CollectionView + Sheet）
//   - 数据只读 /v1/dot/status（票 / 决策 / 流 / 端口 / AF），不在渲染进程存副本
//   - 第一层：4 张概览卡 + 2×2 四张卡片；第二层：点一行 → 右侧 Sheet 看全量
import { useCallback, useEffect, useState } from 'react';
import { PageLayout } from '@emdash/ui/react/patterns';
import { Badge, Button, Input, MicroLabel, Sheet } from '@emdash/ui/react/primitives';
import { CardGrid, CardGridItem, EmptyState } from '@emdash/ui/react/components';
// [XG 2026-11-26] 移除未使用的 `./icon` 引用：icon.tsx 不在树里，import 会让 renderer 构建直接失败。
import { defineViewRuntime } from '@core/primitives/views/react';
import { cn } from '@core/primitives/styling/browser/cn';
import { xgConsoleViewDef } from '../contributions/views';

type Ticket = {
  sid?: string; id?: string; title?: string; stage?: string; owner?: string;
  age_s?: number; closed?: number;
  pm?: string;
  kw?: string;
};
type Route = { ts: number; lane: string; task: string; why?: string; outcome?: string | null };
type Flow = { name: string; estimate?: string; confidence?: string; stage?: string };
/** [XG-CUSTOM 2026-11-17] Kaneo 后台链 —— 服务端 `_xg_kaneo_chain_status()` 给的**进程内**状态。
 *  `enabled` = 开关（env）；`thread` = **线程真的在**（Python 线程名）。
 *  🔴 **两者必须分开看**："关着"不是故障；**`enabled && !thread` 才是真警报**。 */
type Chain = {
  loaded?: boolean; thread?: boolean; enabled?: boolean; mode?: string;
  interval?: number; scans?: number; last_scan?: string | null;
};
type Kaneo = { in_window?: boolean | null; chains?: Record<string, Chain> };
type KaneoCard = {
  kaneo_task_id?: string; task_id?: string; title?: string; number?: number;
  status?: string; status_name?: string; project?: string; workspace?: string;
  bot?: string; expert?: string; url?: string;
  t5?: { task_id?: string; cabin_id?: string; phase?: string; turns?: number; last?: string; linked?: boolean } | null;
};
type SharedWiki = {
  ok?: boolean; age_s?: number; stale?: boolean;
  services?: Record<string, { up?: boolean }>;
  docs?: { n?: number; by_source?: Record<string, number> };
  tools?: { n?: number; names?: string[]; calls?: Record<string, number>; no_calls?: string[] };
  style_flow?: { last?: string; items?: number; at?: string };
  ingest?: { at?: string; added?: number; updated?: number; skipped?: number; tree?: number };
  wiki_dream?: { seeded?: number; queued?: number; exported?: number };
  ontology?: {
    models?: Record<string, number>;
    tree?: { n?: number; root?: string; coverage?: number; wikiRoot?: string };
    fourdim?: { n?: number };
    dream?: { m1?: string; m2?: string; m3?: string; m5?: string; m6?: string; m7?: string };
    dream_auto?: { m1?: string; m2?: string; m3?: string; m5?: string; m6?: string; m7?: string };
    queries?: { id?: string; name?: string; intent?: string; entry?: string; fallback?: string }[];
    m4?: string;
  };
  gold?: { labels?: number; need?: number; accept?: number; reject?: number; verdict?: string };
};
/** [XG 2026-11-24] 中控台全局：4B 判意图 → 8084 排序 → w1x/PM 执行 → 27B 生成。
 *  只调 M7 QY-MODEL-LANES（/v1/dot/model-lanes）；不进回答正文，不塞侧边提示。 */
/** [XG 2026-11-25] M7 QY-MCP-STATUS：唯一 MCP Hub（xg-mcp-hub.service）只读卡。
 *  只调 /v1/dot/mcp；不在渲染进程连 MCP，也不显示可执行按钮（调用只走 agent 的 mcp_call）。 */
function McpHubCard() {
  const [d, setD] = useState<any>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch(`${XG_DOT_BASE}/v1/dot/mcp`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => { if (alive) setD(j); })
        .catch((e) => { if (alive) setD({ ok: false, error: String(e) }); });
    };
    load();
    const t = setInterval(load, 5000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const per = d?.per_server ?? [];
  const up = per.filter((s: any) => s.connected).length;
  const bad = per.filter((s: any) => s.last_error);
  const upMin = d?.uptime_s ? Math.floor(Number(d.uptime_s) / 60) : 0;
  return (
    <div className="mt-3 rounded-xl border border-border-subtle bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <MicroLabel>MCP 统一入口</MicroLabel>
        <Badge tone={d?.ok ? 'success' : 'warning'} variant="outline">
          {d?.ok ? 'Hub 在跑' : 'Hub 不可用'}
        </Badge>
        <span className="text-[11px] text-foreground-muted">
          全部手只经 /run/xg/mcp.sock；agent/emdash 不各自连 MCP
        </span>
        <span className="ml-auto text-[11px] text-foreground-muted">
          {d?.ok ? `uptime ${upMin}m` : '—'} · 只读 QY-MCP-STATUS
        </span>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
        {[
          ['服务器', d?.servers ?? '—'],
          ['已连接', d?.ok ? `${up}/${d?.servers ?? '—'}` : '—'],
          ['工具', d?.tools ?? '—'],
          ['调用', d?.calls ?? '—'],
          ['错误', d?.errors ?? '—'],
        ].map(([k, v]) => (
          <div key={String(k)} className="rounded-lg border border-border-subtle bg-surface-hover px-2.5 py-1.5">
            <div className="text-[10px] text-foreground-muted">{k}</div>
            <div className="text-sm font-medium">{String(v)}</div>
          </div>
        ))}
      </div>
      {!d?.ok && (
        <div className="pt-2 text-xs text-foreground-danger">
          {d?.error ? `MCP Hub 不通：${d.error}` : '读取中…'}
        </div>
      )}
      {d?.ok && per.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {per.map((s: any) => (
            <span
              key={s.name}
              title={s.last_error || (s.connected ? '已连接' : '未连接（懒加载）')}
              className={`rounded-md border px-2 py-0.5 text-[11px] ${s.connected ? 'border-emerald-500/40 text-foreground' : 'border-border-subtle text-foreground-muted'}`}
            >
              <span className={s.connected ? 'text-emerald-500' : 'text-foreground-muted'}>●</span>{' '}
              {s.name}
              {s.tools ? ` · ${s.tools}` : ''}
            </span>
          ))}
        </div>
      )}
      {bad.length > 0 && (
        <div className="pt-1 text-[11px] text-foreground-warning">
          {bad.length} 个 server 有最近错误（详情见日志 logs/xg-mcp-hub.log）
        </div>
      )}
    </div>
  );
}

/** [XG-CUSTOM 2026-11-25] Kaneo 看板：只读 /v1/dot/kaneo/board。
 *  Kaneo 是人的任务前台；这里只显示列计数/最近卡/T5 指针，不复制完整看板。 */
function KaneoBoardCard({ onPick }: { onPick: (c: KaneoCard) => void }) {
  const [d, setD] = useState<any>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch(`${XG_DOT_BASE}/v1/dot/kaneo/board?limit=8`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => { if (alive) setD(j); })
        .catch((e) => { if (alive) setD({ ok: false, error: String(e), cards: [] }); });
    };
    load();
    const t = setInterval(load, 15000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const rows = (d?.cards ?? []) as KaneoCard[];
  const cols = (d?.columns ?? []) as { name?: string; count?: number }[];
  return (
    <div className="mt-3 rounded-xl border border-border-subtle bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <MicroLabel>Kaneo 看板</MicroLabel>
        <Badge tone={d?.ok ? 'success' : 'warning'} variant="outline">
          {d?.ok ? `${d?.cards_total ?? 0} 卡` : '不可用'}
        </Badge>
        <span className="text-[11px] text-foreground-muted">
          人的任务前台 · 只读投影 · T5 只放指针，不搬舱正文
        </span>
        <a
          className="ml-auto text-[11px] text-foreground-muted underline-offset-2 hover:underline"
          href={XG_KANEO_BASE}
          target="_blank"
          rel="noreferrer"
        >
          打开 Kaneo ↗
        </a>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {cols.slice(0, 8).map((c: any) => (
          <span key={String(c.name)} className="rounded-md border border-border-subtle px-2 py-0.5 text-[11px]">
            {c.name || '—'} <span className="text-foreground-muted">{c.count ?? 0}</span>
          </span>
        ))}
        {d?.ok ? (
          <span className="rounded-md border border-border-subtle px-2 py-0.5 text-[11px] text-foreground-muted">
            未绑 T5 {d?.unlinked ?? 0}
          </span>
        ) : null}
      </div>
      {!d?.ok && (
        <div className="pt-2 text-xs text-foreground-danger">
          {d?.error ? `Kaneo 投影不通：${d.error}` : '读取中…'}
        </div>
      )}
      {d?.ok && rows.length === 0 && (
        <div className="pt-2 text-xs text-foreground-muted">暂无 Kaneo 卡</div>
      )}
      {rows.length > 0 && (
        <div className="mt-2 flex flex-col gap-1.5">
          {rows.slice(0, 6).map((c) => (
            <button
              key={c.kaneo_task_id}
              type="button"
              className="w-full rounded-lg border border-border-subtle px-2.5 py-1.5 text-left hover:bg-surface-hover"
              onClick={() => onPick(c)}
            >
              <div className="flex items-center gap-2">
                <span className="truncate text-xs font-medium">{c.title || '(无标题)'}</span>
                <Badge tone="neutral" variant="outline">{c.status_name || c.status || '—'}</Badge>
                {c.t5?.phase ? (
                  <Badge tone={c.t5.phase === 'done' ? 'success' : c.t5.phase === 'failed' ? 'warning' : 'neutral'} variant="outline">
                    T5 {c.t5.phase}
                  </Badge>
                ) : (
                  <span className="text-[10px] text-foreground-muted">T5 未绑</span>
                )}
                <span className="ml-auto text-[10px] text-foreground-muted">
                  {c.t5 ? `${c.t5.turns ?? 0} 轮` : c.project || '—'}
                </span>
              </div>
              <div className="mt-0.5 flex items-center gap-2 text-[10px] text-foreground-muted">
                <span>{c.bot || '—'}/{c.expert || '—'}</span>
                {c.t5?.last ? <span>· 最近 {String(c.t5.last).slice(5, 16)}</span> : null}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** [XG-CUSTOM 2026-11-25] Kaneo 动作：只调 /v1/dot/kaneo/action，前端不持 token。 */
function KaneoCardActions({ card }: { card: KaneoCard }) {
  const [text, setText] = useState('');
  const [taskId, setTaskId] = useState(card.task_id || '');
  const [bot, setBot] = useState(card.bot || '');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const call = async (action: string, payload: Record<string, unknown> = {}) => {
    if (!card.kaneo_task_id) return;
    setBusy(true);
    setMsg('');
    try {
      const r = await fetch(`${XG_DOT_BASE}/v1/dot/kaneo/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kaneo_task_id: card.kaneo_task_id, action, ...payload }),
      });
      const j = await r.json();
      setMsg(j?.ok ? `已执行：${action}` : `失败：${j?.error || r.status}`);
    } catch (e) {
      setMsg(`失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 rounded-lg border border-border-subtle p-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="xs" variant="secondary" disabled={busy} onClick={() => void call('claim')}>
          领取
        </Button>
        <span className="text-[11px] text-foreground-muted">动作走 /v1/dot/kaneo/action（MCP）</span>
      </div>
      <div className="flex items-center gap-2">
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="给这张卡写一条评论…"
          className="h-7 text-xs"
        />
        <Button
          size="xs"
          variant="secondary"
          disabled={busy || !text.trim()}
          onClick={() => {
            void call('comment', { content: text.trim() }).then(() => setText(''));
          }}
        >
          评论
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-2">
        <Input
          value={taskId}
          onChange={(e) => setTaskId(e.target.value)}
          placeholder="emdash task_id"
          className="h-7 min-w-40 flex-1 text-xs"
        />
        <Input
          value={bot}
          onChange={(e) => setBot(e.target.value)}
          placeholder="bot"
          className="h-7 w-24 text-xs"
        />
        <Button
          size="xs"
          variant="secondary"
          disabled={busy || !taskId.trim() || !bot.trim()}
          onClick={() => {
            setBusy(true);
            setMsg('');
            fetch(`${XG_DOT_BASE}/v1/dot/kaneo/link`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ kaneo_task_id: card.kaneo_task_id, task_id: taskId.trim(), bot: bot.trim(), topic: card.title || '' }),
            })
              .then((r) => r.json())
              .then((j) => setMsg(j?.ok ? 'T5 已绑定；下一轮同步回写字段' : `绑定失败：${j?.error || 'unknown'}`))
              .catch((e) => setMsg(`绑定失败：${String(e)}`))
              .finally(() => setBusy(false));
          }}
        >
          绑定 T5
        </Button>
      </div>
      {msg ? <div className="text-[11px] text-foreground-muted">{msg}</div> : null}
    </div>
  );
}

/** [XG 2026-11-25] T5 分舱：bot 内部按业务主题的 cabin 目录（只读）。
 *  task = 执行实例；cabin = 主题记忆域；worker 可重建，不在这里提供操作。 */
function CabinCard() {
  const [d, setD] = useState<any>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch(`${XG_DOT_BASE}/v1/dot/cabins`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => { if (alive) setD(j); })
        .catch((e) => { if (alive) setD({ ok: false, error: String(e), cabins: [] }); });
    };
    load();
    const t = setInterval(load, 8000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const rows = d?.cabins ?? [];
  return (
    <div className="mt-3 rounded-xl border border-border-subtle bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <MicroLabel>T5 分舱</MicroLabel>
        <Badge tone={d?.ok ? 'success' : 'warning'} variant="outline">
          {d?.ok ? `${d?.n ?? rows.length} 舱` : '不可用'}
        </Badge>
        <span className="text-[11px] text-foreground-muted">
          bot 内按 task 稳定键；一个 task 一个舱，worker 可重建，记忆/上下文按舱接回
        </span>
        <span className="ml-auto text-[11px] text-foreground-muted">只读 QY-CABIN-STATUS</span>
      </div>
      {!d?.ok && (
        <div className="pt-2 text-xs text-foreground-danger">
          {d?.error ? `舱目录不通：${d.error}` : '读取中…'}
        </div>
      )}
      {d?.ok && rows.length === 0 && (
        <div className="pt-2 text-xs text-foreground-muted">
          暂无 task 舱；task 创建后按 task_id 建舱，Dot/Pi 只保留注意力，不建业务舱
        </div>
      )}
      {rows.length > 0 && (
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {rows.slice(0, 8).map((c: any) => (
            <div key={c.cabin_id} className="rounded-lg border border-border-subtle px-2.5 py-1.5">
              <div className="flex items-center gap-2">
                <span className="truncate text-xs font-medium">{c.topic || c.cabin_id}</span>
                <Badge tone="neutral" variant="outline">{c.bot || '—'}</Badge>
                <span className="ml-auto text-[10px] text-foreground-muted">{c.turns ?? 0} 轮</span>
              </div>
              <div className="mt-0.5 text-[10px] text-foreground-muted">
                {c.last ? `最近 ${String(c.last).slice(5, 16)}` : '暂无记忆'} · task {c.task_id ? String(c.task_id).slice(0, 10) : 'default'}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** [XG 2026-11-25] PilotDeck 总线 + 树召回：只读 /v1/dot/pd-bridge。 */
function PdBridgeCard() {
  const [d, setD] = useState<any>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch(`${XG_DOT_BASE}/v1/dot/pd-bridge`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => { if (alive) setD(j); })
        .catch((e) => { if (alive) setD({ ok: false, error: String(e), gateway: {}, tree: {} }); });
    };
    load();
    const t = setInterval(load, 15000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const gw = d?.gateway ?? {};
  const tree = d?.tree ?? {};
  const counts = tree?.counts ?? {};
  const action = d?.action ?? {};
  return (
    <div className="mt-3 rounded-xl border border-border-subtle bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <MicroLabel>PilotDeck 总线</MicroLabel>
        <Badge tone={d?.ok ? 'success' : 'warning'} variant="outline">
          {d?.ok ? '接通' : '待查'}
        </Badge>
        <span className="text-[11px] text-foreground-muted">
          单主循环 · owner={d?.main_loop ?? 'xiangwo'} · PD 只做行动 phase
        </span>
        <span className="ml-auto text-[11px] text-foreground-muted">只读 /v1/dot/pd-bridge</span>
      </div>
      <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-4">
        <div className="rounded-lg border border-border-subtle px-2.5 py-1.5 text-xs">
          <div className="text-foreground-muted">Gateway</div>
          <div className="font-medium">{gw?.ok ? 'health ok' : '不可用'}</div>
          <div className="text-[10px] text-foreground-muted">token {gw?.token_available ? '可读' : '不可读'}</div>
        </div>
        <div className="rounded-lg border border-border-subtle px-2.5 py-1.5 text-xs">
          <div className="text-foreground-muted">树召回</div>
          <div className="font-medium">L0.5 / L2 / L2.5</div>
          <div className="text-[10px] text-foreground-muted">
            spark {counts.spark ?? '—'} · fact {counts.fact ?? '—'} · relation {counts.relation ?? '—'}
          </div>
        </div>
        <div className="rounded-lg border border-border-subtle px-2.5 py-1.5 text-xs">
          <div className="text-foreground-muted">Recall 后端</div>
          <div className="font-medium">{d?.recall?.endpoint ?? '/v1/dot/tree/recall'}</div>
          <div className="text-[10px] text-foreground-muted">pd-memory 只做 staging</div>
        </div>
        <div className="rounded-lg border border-border-subtle px-2.5 py-1.5 text-xs">
          <div className="text-foreground-muted">行动 phase</div>
          <div className="font-medium">{action?.endpoint ? '已接' : '未接'} · {action?.pending ?? 0} spool</div>
          <div className="text-[10px] text-foreground-muted">
            {action?.engine ?? 'PilotDeck AgentLoop'} · {action?.last?.node ? `最近 ${action.last.node}` : '暂无轮次'}
          </div>
          <div className="text-[10px] text-foreground-muted">
            手选账 {action?.manual?.total ?? 0} · 最近 {action?.manual?.last?.route || '—'}
            {action?.manual?.last ? (action.manual.last.ok ? ' ✓' : ' ✗') : ''}
          </div>
        </div>
      </div>
      {!d?.ok && d?.error && <div className="pt-1 text-[11px] text-foreground-danger">{String(d.error)}</div>}
    </div>
  );
}

// [XG-CUSTOM 2026-11-25] 注意力 = Router 前置 gate；不是 WakeSpace 第六路。
/** [XG 2026-11-27] M7 QY-CTX-LAYERS / MU OP-CTX-LAYERS：三层上下文压缩状态（只读）。
 *  session=context-acp（项我会话）· pi=pai-acp（Pi 进程内/Dot）· cabin=live_compact（T5 舱） */
/** [XG 2026-11-27] M7 QY-PI-AGENTS / MU OP-PI-AGENTS：pi 子代理小仓总览（只读）。
 *  真源 pi-agents/；Dot 是大仓（allowedAgents=20），每行 = 一个小仓。 */
function PiAgentsCard() {
  const [d, setD] = useState<any>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch(`${XG_DOT_BASE}/v1/dot/pi-agents`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => { if (alive) setD(j); })
        .catch((e) => { if (alive) setD({ ok: false, error: String(e), packages: [] }); });
    };
    load();
    const t = setInterval(load, 30000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const rows = (d?.packages ?? []) as Array<any>;
  return (
    <div className="mt-3 rounded-xl border border-border-subtle bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <MicroLabel>pi 小仓</MicroLabel>
        <Badge tone={d?.ok && !d?.drift ? 'success' : 'warning'} variant="outline">
          {d?.ok ? `${d?.count ?? rows.length} 包` : '不可用'}
        </Badge>
        {d?.ok && <span className="text-xs text-foreground-muted">Dot 白名单 {d?.allowedAgents ?? 0}</span>}
        {!!d?.drift && <Badge tone="warning" variant="outline">{d.drift} 个投影漂移</Badge>}
        {!!d?.todo && <span className="text-xs text-foreground-muted">TODO {d.todo}</span>}
      </div>
      {rows.length === 0 && <div className="pt-2 text-xs text-foreground-muted">暂无数据</div>}
      <div className="mt-2 flex flex-wrap gap-1">
        {rows.map((r) => (
          <Badge key={String(r.slug)} tone={r.sharesHarness ? 'success' : 'neutral'} variant="outline">
            {String(r.slug)}
          </Badge>
        ))}
      </div>
    </div>
  );
}


function ContextLayersCard() {
  const [d, setD] = useState<any>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch(`${XG_DOT_BASE}/v1/dot/context-layers`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => { if (alive) setD(j); })
        .catch((e) => { if (alive) setD({ ok: false, error: String(e), layers: [] }); });
    };
    load();
    const t = setInterval(load, 15000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const rows = (d?.layers ?? []) as Array<any>;
  return (
    <div className="mt-3 rounded-xl border border-border-subtle bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <MicroLabel>上下文层</MicroLabel>
        <Badge tone={d?.ok ? 'success' : 'warning'} variant="outline">
          {d?.ok ? `${rows.length} 层` : '不可用'}
        </Badge>
        <span className="text-xs text-foreground-muted">session / pi / cabin 各管一段</span>
      </div>
      {rows.length === 0 && <div className="pt-2 text-xs text-foreground-muted">暂无数据</div>}
      {rows.map((r) => (
        <div key={String(r.id)} className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <Badge tone={r.enabled ? 'success' : 'neutral'} variant="outline">{String(r.engine)}</Badge>
          <span className="text-foreground-muted">{String(r.scope ?? '')}</span>
          {r.version && <span className="text-foreground-muted">v{String(r.version)}</span>}
          {typeof r.blocks === 'number' && <span className="text-foreground-muted">块 {r.blocks}</span>}
          {typeof r.cabins === 'number' && <span className="text-foreground-muted">舱 {r.cabins}</span>}
          {typeof r.sessions === 'number' && <span className="text-foreground-muted">会话 {r.sessions}</span>}
        </div>
      ))}
    </div>
  );
}


function PublishDeskCard() {
  const [d, setD] = useState<any>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch(`${XG_KB_BASE}/api/changes?domain=wiki&action=publish,retract&limit=30`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => { if (alive) setD(j); })
        .catch((e) => { if (alive) setD({ ok: false, error: String(e), rows: [] }); });
    };
    load();
    const t = setInterval(load, 15000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const rows = (d?.rows ?? []) as Array<any>;
  const latest = new Map<string, string>();
  for (const r of rows) latest.set(String(r.target || ''), String(r.action || ''));
  const pub = Array.from(latest.values()).filter((a) => a === 'publish').length;
  const ret = Array.from(latest.values()).filter((a) => a === 'retract').length;
  return (
    <div className="mt-3 rounded-xl border border-border-subtle bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <MicroLabel>M2 发布台</MicroLabel>
        <Badge tone={d?.ok ? 'success' : 'warning'} variant="outline">
          {d?.ok ? `${pub} 已发布 · ${ret} 已撤回` : '不可用'}
        </Badge>
        <span className="ml-auto text-[11px] text-foreground-muted">self-changes · 读时按最后状态过滤</span>
      </div>
      {rows.length === 0 && (
        <div className="pt-2 text-xs text-foreground-muted">
          {d?.error ? `接口不通：${d.error}` : '暂无发布/撤回事件'}
        </div>
      )}
      <div className="mt-2 space-y-1">
        {rows.slice().reverse().slice(0, 6).map((r, i) => (
          <div key={`${r.id}-${i}`} className="flex min-w-0 items-center gap-2 text-xs">
            <Badge tone={r.action === 'publish' ? 'success' : 'warning'} variant="outline">
              {r.action === 'publish' ? '发布' : '撤回'}
            </Badge>
            <span className="min-w-0 flex-1 truncate" title={String(r.target || '')}>
              {String(r.target || '')}
              {r.why ? <span className="text-foreground-muted"> · {String(r.why)}</span> : null}
            </span>
            <span className="shrink-0 text-[11px] text-foreground-muted">{String(r.from || '—')}→{String(r.to || '—')}</span>
            <span className="shrink-0 text-[11px] text-foreground-muted">{String(r.at || '').slice(11, 16)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}


function AttentionGateCard() {
  const [d, setD] = useState<any>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch(`${XG_DOT_BASE}/v1/dot/attention-gate`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => { if (alive) setD(j); })
        .catch((e) => { if (alive) setD({ ok: false, error: String(e) }); });
    };
    load();
    const t = setInterval(load, 15000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const refs = d?.selected ?? [];
  return (
    <div className="mt-3 rounded-xl border border-border-subtle bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <MicroLabel>注意力 · Router gate</MicroLabel>
        <Badge tone={d?.enabled ? 'success' : 'neutral'} variant="outline">
          {d?.enabled ? '已开' : '默认关'}
        </Badge>
        <span className="text-[11px] text-foreground-muted">
          不是第六路 · 在 PRC-WAKE-ASSEMBLE 之前 · 不并 knowledge
        </span>
        <span className="ml-auto text-[11px] text-foreground-muted">只读 /v1/dot/attention-gate</span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-foreground-muted">
        <span>总 {d?.total ?? '—'} · 选中 {refs.length} · dropped {d?.dropped ?? '—'}</span>
        <span>· maxRefs {d?.policy?.max_refs ?? '—'} / maxChars {d?.policy?.max_chars ?? '—'}</span>
        {!d?.enabled && <span>· 开：PILOTDECK_WAKE_ATTENTION=1</span>}
      </div>
      {refs.length > 0 ? (
        <div className="mt-2 space-y-1">
          {refs.map((x: any, i: number) => (
            <div key={`${x.ref}-${i}`} className="truncate text-xs">
              <span className="text-foreground-muted">[{x.ref}]</span> {x.one_line}
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-2 text-xs text-foreground-muted">
          {d?.error ? `接口不通：${d.error}` : (d?.diagnostics?.[0] ?? '无注意力 refs（默认关或 store 为空）')}
        </div>
      )}
      <div className="mt-2 text-[11px] text-foreground-muted">
        正文不进 prompt：outbox/change/herdr 正文用 --detail 取；五路默认逐字不变。
      </div>
    </div>
  );
}

function ModelLanesCard({ onPick }: { onPick: (lane: ModelLane) => void }) {
  const [d, setD] = useState<{
    ok?: boolean; at?: string; error?: string; constraints?: string[];
    lanes?: ModelLane[];
  } | null>(null);
  const [ci, setCi] = useState<any>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch(`${XG_DOT_BASE}/v1/dot/model-lanes`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => { if (alive) setD(j); })
        .catch((e) => { if (alive) setD({ ok: false, error: String(e) }); });
    };
    const loadCi = () => {
      fetch(`${XG_DOT_BASE}/v1/dot/context-ir`, { cache: 'no-store' })
        .then((r) => r.json()).then((j) => { if (alive) setCi(j); }).catch(() => {});
    };
    load(); loadCi();
    const t = setInterval(load, 5000);
    const t2 = setInterval(loadCi, 10000);
    return () => { alive = false; clearInterval(t); clearInterval(t2); };
  }, []);
  const lanes = d?.lanes ?? [];
  return (
    <div className="mt-3 rounded-xl border border-border-subtle bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <MicroLabel>模型泳道</MicroLabel>
        <Badge tone={d?.ok ? 'success' : 'warning'} variant="outline">
          {d?.ok ? '五段都通' : '有段不通'}
        </Badge>
        <span className="text-[11px] text-foreground-muted">
          SR 选路 → 4B 直答/前置分流 → 8084 选专家 → w1x 执行 → 27B handback/Dot1
        </span>
        <span className="ml-auto text-[11px] text-foreground-muted">
          {d?.at ? d.at.slice(11, 19) : '—'} · 只读 M7 runtime.model-lanes
        </span>
      </div>
      <div className="mt-1 rounded-lg border border-border-subtle bg-surface-hover px-2.5 py-1 text-[11px]">
        <Badge tone="info" variant="outline">执行线</Badge>{' '}
        <span className="font-medium">Dot = Pi / Dot0 / Dot1，不进 R0/R1/R2</span>
        <span className="text-foreground-muted">；R0/R1/R2 = bot 三通道（UI 手选）；SR 只在所选线内选 4B/27B，<b>不改线</b>。</span>
      </div>
      {lanes.length === 0 ? (
        <div className="pt-2 text-xs text-foreground-muted">
          {d?.error ? `泳道接口不通：${d.error}` : '读取中…'}
        </div>
      ) : (
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
          {lanes.map((l, i) => (
            <button
              key={l.id || i}
              type="button"
              onClick={() => onPick(l)}
              className="min-w-0 rounded-lg border border-border-subtle px-3 py-2 text-left hover:bg-surface-hover"
            >
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-foreground-muted">{i + 1}</span>
                <span className="text-sm font-medium">{l.name}</span>
                <span className="ml-auto">
                  <Badge tone={l.ok ? 'success' : 'warning'} variant="outline">{l.ok ? '通' : '断'}</Badge>
                </span>
              </div>
              <div className="mt-1 truncate text-sm">
                {l.port ? `:${l.port}` : '执行层'} <span className="text-foreground-muted">{l.model}</span>
              </div>
              <div className="truncate text-[11px] text-foreground-muted">
                {l.role} · {l.ms ? `${l.ms}ms` : '—'}
                {l.picked ? ` · 选中 ${l.picked}` : ''}
              </div>
              <div className="truncate text-[11px] text-foreground-muted">{l.detail}</div>
            </button>
          ))}
        </div>
      )}
      {ci?.ok ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-foreground-muted">
          <Badge tone="info" variant="outline">context-ir</Badge>
          <span>技能注入 {ci?.skill?.n ?? 0}{ci?.skill?.last ? `（${ci.skill.last} · 语料 ${ci.skill.corpus ?? '—'}）` : ''}</span>
          <span>折叠 {ci?.fold?.n ?? 0}</span>
          <span>选块 {(ci?.chunk?.n ?? 0) + (ci?.lex?.n ?? 0)}</span>
        </div>
      ) : null}
      <div className="mt-2 text-[11px] text-foreground-muted">
        {(d?.constraints ?? ['SR 只选路', '4B 能答就答，答不了才出意图', '8084 选专家', '27B handback/D1']).join(' · ')}
      </div>
    </div>
  );
}

/** [XG 2026-11-24] M7 QY-SEMANTIC-ROUTES：SR 真实选了 4B 还是 27B，以及为什么。
 *  只读 /v1/dot/semantic-routes；策略在 SR 配置里，中控台不写死快车道。 */
type SemanticRoute = {
  ts?: number; at?: string; model?: string; decision?: string; ms?: number;
  ok?: boolean; purpose?: string; text?: string; detail?: string;
};
function SemanticRouteCard({ onPick }: { onPick: (r: SemanticRoute) => void }) {
  const [d, setD] = useState<{
    ok?: boolean; error?: string; total?: number; counts?: Record<string, number>;
    health?: { admin?: { ok?: boolean; ms?: number }; data?: { ok?: boolean; ms?: number } };
    recent?: SemanticRoute[]; policy?: { signals?: string; note?: string; decision?: string };
  } | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch(`${XG_DOT_BASE}/v1/dot/semantic-routes?limit=8`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => { if (alive) setD(j); })
        .catch((e) => { if (alive) setD({ ok: false, error: String(e) }); });
    };
    load();
    const t = setInterval(load, 5000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const recent = d?.recent ?? [];
  const up = Boolean(d?.health?.admin?.ok && d?.health?.data?.ok);
  return (
    <div className="mt-3 rounded-xl border border-border-subtle bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <MicroLabel>语义路由 SR</MicroLabel>
        <Badge tone={up ? 'success' : 'warning'} variant="outline">
          {up ? '管理面/数据面都通' : '有面不通'}
        </Badge>
        <span className="text-[11px] text-foreground-muted">
          4B {d?.counts?.['4b'] ?? 0} · 27B {d?.counts?.['27b'] ?? 0} · 共 {d?.total ?? 0} 次
        </span>
        <span className="ml-auto text-[11px] text-foreground-muted">
          只读 M7 runtime.semantic-routes
        </span>
      </div>
      {recent.length === 0 ? (
        <div className="pt-2 text-xs text-foreground-muted">
          {d?.error ? `路由接口不通：${d.error}` : '暂无路由决策记录'}
        </div>
      ) : (
        <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {recent.map((r, i) => (
            <button
              key={`${r.at ?? ''}-${i}`}
              type="button"
              onClick={() => onPick(r)}
              className="min-w-0 rounded-lg border border-border-subtle px-3 py-1.5 text-left hover:bg-surface-hover"
            >
              <div className="flex items-center gap-2">
                <Badge tone={String(r.model || '').includes('4b') ? 'info' : 'neutral'} variant="outline">
                  {String(r.model || '').includes('4b') ? '4B' : '27B'}
                </Badge>
                <span className="truncate text-xs font-medium">{r.decision || 'default'}</span>
                <span className="ml-auto text-[11px] text-foreground-muted">{r.ms ? `${r.ms}ms` : '—'}</span>
              </div>
              <div className="truncate text-[11px] text-foreground-muted">{r.text || '—'}</div>
            </button>
          ))}
        </div>
      )}
      <div className="mt-2 rounded-lg border border-border-subtle bg-surface-hover px-2.5 py-1 text-[11px]">
        <Badge tone="info" variant="outline">边界</Badge>{' '}
        <span className="font-medium">Dot 走 Pi / Dot1，没有 R0/R1/R2</span>
        <span className="text-foreground-muted">；R0/R1/R2 是 bot 手选通道；SR 只在所选线内选 4B/27B，<b>不改线</b>。</span>
      </div>
      <div className="mt-1 truncate text-[11px] text-foreground-muted">
        {d?.policy?.decision || 'heavy-task → 27B；fast-default → 4B'} · {d?.policy?.signals || 'SR signals'}
      </div>
    </div>
  );
}

/** [XG 2026-12-04] 闭环注册表（只读）：读 8916 /v1/dot/loops，每次现读 YAML ⇒ 新增条目刷新即见。 */
function LoopsCard() {
  type L = { id: string; title?: string; owner?: string; cadence?: string; run?: boolean; artifacts?: number; needles?: number; has_check?: boolean };
  const [d, setD] = useState<{ ok?: boolean; loops?: L[]; counts?: { loops?: number; tables?: number }; at?: string } | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch(`${XG_LAYERS_BASE}/v1/dot/loops`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => { if (alive) setD(j); })
        .catch(() => { /* 保留上一次 */ });
    };
    load();
    const t = setInterval(load, 30000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const loops = d?.loops ?? [];
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <MicroLabel>闭环注册表（只读）</MicroLabel>
      <div className="text-2xl font-semibold">{d?.counts?.loops ?? '—'}</div>
      <div className="truncate text-xs text-foreground-muted">
        表 {d?.counts?.tables ?? '—'} 张 · 产物 {loops.reduce((a, l) => a + (l.artifacts ?? 0), 0)} · 契约 {loops.reduce((a, l) => a + (l.needles ?? 0), 0)}
      </div>
      <div className="mt-1 max-h-28 overflow-auto rounded border border-border-subtle bg-surface-subtle/30">
        <div className="sticky top-0 z-[1] flex items-center gap-1 border-b border-border-subtle bg-surface-subtle px-1.5 py-0.5 text-[9px] text-foreground-muted/70">
          <span>L0.6 闭环（{d?.loops?.n ?? 0}）</span>
          <span className="ml-auto truncate opacity-60">{d?.loops?.pool ?? 'l06-edg'}</span>
        </div>
        {(d?.loops?.items ?? []).map((l) => (
          <div
            key={l.id}
            className="flex items-center gap-1 px-1.5 py-0.5 text-[10px] hover:bg-surface-hover"
            title={`${l.id} · owner=${l.owner} · ${l.status} · ${l.points} 点 / ${l.guards} 守 · ${l.gap ?? ''} · ${l.source ?? ''}`}
          >
            <span className={l.status === 'active' ? 'text-emerald-500' : l.status === 'partial' ? 'text-amber-500' : 'text-foreground-muted/40'}>●</span>
            <span className="truncate text-foreground-muted">{l.id}</span>
            <span className="ml-auto shrink-0 text-[8px] text-foreground-muted/60">{l.status}</span>
            <span className="w-12 shrink-0 text-right text-[8px] tabular-nums text-foreground-muted/60">{l.points}/{l.guards}</span>
          </div>
        ))}
        {!d?.loops?.items?.length && <div className="px-1.5 py-1 text-[10px] text-foreground-muted">l06-edg 池未读到</div>}
      </div>
      <div className="mt-1 max-h-32 overflow-auto rounded border border-border-subtle bg-surface-subtle/30">
        <div className="sticky top-0 z-[1] grid grid-cols-[1fr_52px_40px] gap-1 border-b border-border-subtle bg-surface-subtle px-1.5 py-0.5 text-[9px] text-foreground-muted/70">
          <span>id</span><span>owner</span><span className="text-right">产物</span>
        </div>
        {loops.map((l) => (
          <div key={l.id} className="grid grid-cols-[1fr_52px_40px] gap-1 border-b border-border-subtle/50 px-1.5 py-0.5 text-[10px]">
            <span className="truncate" title={l.title || l.id}>{l.id}</span>
            <span className="truncate text-foreground-muted">{l.owner || '—'}</span>
            <span className="text-right text-foreground-muted">{l.artifacts ?? 0}</span>
          </div>
        ))}
      </div>
      <div className="text-[9px] text-foreground-muted/60">只读；改 docs/系统图/闭环注册表.yaml 即增量生效</div>
    </div>
  );
}

/** [XG 2026-11-23] 分层卡：Pi 1 / bot 10 / 代理 72 + 各自上下文根与卡数。只读 :8916/layers。 */
/** [XG 2026-12-04] 网络执行块：读 8916 /v1/dot/egress（registry 注册数 + 活体探针）。 */
function EgressBlockCard() {
  type Unit = { id: string; name: string; kind: string; mode?: string; state: string; detail?: string; since?: number; changes?: number };
  type Loop = { id: string; owner: string; status: string; points: number; guards: number; nodes: number; gap?: string; source?: string };
  type PmFlow = {
    id: string; title: string; scene?: string; worker: string; engine?: string;
    members: string[]; accept?: Record<string, unknown>;
    member_health?: Record<string, { ok?: number; fail?: number }>;
    last?: { at?: string; leg?: string; runs?: number; hit_ok?: number; hit_miss?: number; items?: number; kw?: string } | null;
  };
  const [d, setD] = useState<{
    layer?: number; registered?: number; running?: number; ready?: number; off?: number;
    groups?: Record<string, number>; unknown?: number; units?: Unit[];
    loop?: { ok?: boolean; missing?: string[]; dangling?: string[]; tracked?: number; transitions?: number };
    loops?: { ok?: boolean; n?: number; items?: Loop[]; error?: string; pool?: string };
  } | null>(null);
  const [pm, setPm] = useState<{ ok?: boolean; n?: number; running?: number; flows?: PmFlow[] } | null>(null);
  const [sel, setSel] = useState('');
  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch(`${XG_LAYERS_BASE}/v1/dot/egress`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => { if (alive) setD(j); })
        .catch(() => { /* 网络抖动保留上一次 */ });
    };
    const loadPm = () => {
      fetch(`${XG_LAYERS_BASE}/v1/dot/egress/pm`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => { if (alive) setPm(j); })
        .catch(() => { /* 保留上一次 */ });
    };
    load(); loadPm();
    const t = setInterval(load, 10000);
    const t2 = setInterval(loadPm, 30000);
    return () => { alive = false; clearInterval(t); clearInterval(t2); };
  }, []);
  const units = d?.units ?? [];
  const flow = (pm?.flows ?? []).find((f) => f.id === sel) ?? null;
  // [XG 2026-12-04] 表 = registry 注册表本身：按状态排序，列显示 kind/状态/持续/翻转。
  const kindLabel = (k: string) =>
    k === 'service' ? '服务' : k === 'backend' ? '后端' : k === 'capture' ? '采集' : k === 'worker' ? 'worker' : k;
  const fmtHold = (since?: number) => {
    if (!since) return '—';
    const s = Math.max(0, Date.now() / 1000 - since);
    if (s < 60) return `${Math.round(s)}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    return `${(s / 3600).toFixed(1)}h`;
  };
  const stateRank = (s: string) => (s === 'running' ? 0 : s === 'off' ? 1 : s === 'unknown' ? 2 : 3);
  const uniq = (rows: Unit[]) =>
    [...rows].sort(
      (a, b) => stateRank(a.state) - stateRank(b.state) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)
    );
  const dot = (state: string) =>
    state === 'running' ? 'text-emerald-500'
      : state === 'off' ? 'text-rose-500'
        : state === 'unknown' ? 'text-amber-500'
          : 'text-foreground-muted/50';
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <MicroLabel>网络执行块（egress block）</MicroLabel>
      <div className="text-2xl font-semibold">
        {d ? `${d.running ?? 0}/${d.registered ?? 0}` : '—'}
      </div>
      <div className="truncate text-xs text-foreground-muted">
        在跑 {d?.running ?? '—'} · 服务 {d?.groups?.service ?? 0} · 后端 {d?.groups?.backend ?? 0} · 采集 {d?.groups?.capture ?? 0} · worker {d?.groups?.worker ?? 0} · 缺 {d?.off ?? '—'} ·{' '}
        <span
          className={d?.loop?.ok ? 'text-emerald-500' : 'text-warning'}
          title={[...(d?.loop?.missing ?? []), ...(d?.loop?.dangling ?? [])].join('\n') || '注册表与实现一致'}
        >
          闭环 {d?.loop ? (d.loop.ok ? '✓' : `✗ 缺 ${(d.loop.missing?.length ?? 0) + (d.loop.dangling?.length ?? 0)}`) : '—'}
        </span>
      </div>
      <div className="mt-1 max-h-32 overflow-auto rounded border border-border-subtle bg-surface-subtle/30">
        <div className="sticky top-0 z-[1] grid grid-cols-[1fr_38px_34px_28px] gap-1 border-b border-border-subtle bg-surface-subtle px-1.5 py-0.5 text-[9px] text-foreground-muted/70">
          <span>注册单元（{units.length}）</span>
          <span className="text-right">状态</span>
          <span className="text-right">持续</span>
          <span className="text-right">翻转</span>
        </div>
        {units.length === 0 && <div className="px-1.5 py-1 text-[10px] text-foreground-muted">8916 /v1/dot/egress 读取中…</div>}
        {uniq(units).map((u) => (
          <div
            key={u.id}
            className="grid grid-cols-[1fr_38px_34px_28px] items-center gap-1 px-1.5 py-0.5 text-[10px] hover:bg-surface-hover"
            title={`${u.id} · ${u.kind} · ${u.mode ?? ''} · ${u.state} · ${u.detail ?? ''} · 持续 ${fmtHold(u.since)} · 翻转 ${u.changes ?? 0}`}
          >
            <span className="flex min-w-0 items-center gap-1">
              <span className={dot(u.state)}>●</span>
              <span className={cn('truncate', u.state === 'running' ? 'text-foreground' : 'text-foreground-muted')}>{u.name}</span>
              <span className="shrink-0 rounded bg-surface-subtle px-0.5 text-[8px] text-foreground-muted/60">{kindLabel(u.kind)}</span>
            </span>
            <span className={cn('text-right text-[9px]', u.state === 'off' ? 'text-rose-500' : u.state === 'running' ? 'text-emerald-500' : 'text-foreground-muted/60')}>
              {u.state === 'off' ? '缺' : u.state === 'running' ? '在跑' : u.state === 'ready' ? '就绪' : '未知'}
            </span>
            <span className="text-right text-[9px] tabular-nums text-foreground-muted/60">{fmtHold(u.since)}</span>
            <span className="text-right text-[9px] tabular-nums text-foreground-muted/60">{u.changes ?? 0}</span>
          </div>
        ))}
      </div>
      <div className="mt-1 border-t border-border-subtle pt-1">
        <div className="flex items-center gap-1.5 px-0.5 text-[10px] text-foreground-muted">
          <span className="text-foreground">PM 采集流</span>
          <span>{pm?.n ?? 0} 条</span>
          <span className={pm?.running ? 'text-emerald-500' : ''}>在跑 {pm?.running ?? 0}</span>
          <span className="ml-auto opacity-60">点一行看成员/最近一次跑</span>
        </div>
        <div className="mt-0.5 max-h-24 overflow-auto rounded border border-border-subtle bg-surface-subtle/30 px-1 py-0.5">
          {(pm?.flows ?? []).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setSel((v) => (v === f.id ? '' : f.id))}
              className={cn('flex w-full items-center gap-1.5 rounded px-0.5 py-0.5 text-left text-[10px] hover:bg-surface-hover', sel === f.id && 'bg-surface-hover')}
            >
              <span className={f.last?.at ? 'text-emerald-500' : 'text-foreground-muted/40'}>●</span>
              <span className="truncate text-foreground-muted">{f.title}</span>
              <span className="ml-auto shrink-0 text-foreground-muted/60">
                {f.members.length} 成员 · {f.last?.at ? f.last.at.slice(5, 16) : '未跑'}
              </span>
            </button>
          ))}
        </div>
        {flow && (
          <div className="mt-1 rounded border border-border-subtle bg-surface-subtle/40 p-1.5 text-[10px] text-foreground-muted">
            <div className="text-foreground">{flow.title} <span className="opacity-60">· {flow.id}</span></div>
            {flow.scene && <div className="opacity-80">{flow.scene}</div>}
            <div className="mt-0.5 opacity-70">worker {flow.worker} · 引擎 {flow.engine}</div>
            <div className="mt-1 text-foreground">成员</div>
            {flow.members.map((m) => {
              const h = flow.member_health?.[m] ?? {};
              const ok = Number(h.ok ?? 0);
              const fail = Number(h.fail ?? 0);
              return (
                <div key={m} className="flex items-center gap-1.5">
                  <span className="truncate">{m}</span>
                  <span className="ml-auto shrink-0 tabular-nums">{ok}✓ / {fail}✗</span>
                </div>
              );
            })}
            <div className="mt-1 text-foreground">最近一次</div>
            {flow.last?.at ? (
              <div>
                {flow.last.at} · leg {flow.last.leg || '—'} · 累计 {flow.last.runs ?? 0} 次 · 命中 {flow.last.hit_ok ?? 0}/{Number(flow.last.hit_ok ?? 0) + Number(flow.last.hit_miss ?? 0)}
                {flow.last.items != null ? ` · ${flow.last.items} 条` : ''}
                {flow.last.kw ? ` · 「${flow.last.kw}」` : ''}
              </div>
            ) : (
              <div className="opacity-60">还没跑过（无 learnings 记录）</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function LayersCard() {
  const [d, setD] = useState<{
    layers?: { pi?: number; bots?: number; agents?: number };
    pi?: { cards?: number };
    bots?: { id: string; agents?: number; cards?: number }[];
    attention?: { counts?: { rows?: number; unattributed?: number } };
  } | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch(`${XG_LAYERS_BASE}/layers`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => { if (alive) setD(j); })
        .catch(() => { if (alive) setD(null); });
    };
    load();
    const t = setInterval(load, 30_000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const cards = (d?.bots ?? []).reduce((n, b) => n + (b.cards ?? 0), 0);
  const sxsj = (d?.bots ?? []).find((b) => b.id === 'sxsj');
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <MicroLabel>分层（Pi / bot / 已注册代理）</MicroLabel>
      <div className="text-2xl font-semibold">{d?.layers?.bots ?? '—'}</div>
      <div className="truncate text-xs text-foreground-muted">
        Pi {d?.layers?.pi ?? '—'} · 已注册 {d?.layers?.agents ?? '—'} · 上下文 {d?.pi?.cards ?? 0}+{cards} 张
        {sxsj ? ` · sxsj ${sxsj.agents ?? 0}代理/${sxsj.cards ?? 0}卡` : ''}
      </div>
    </div>
  );
}

/** [XG-CUSTOM 2026-11-21] emdash workspace 账：大仓/小仓/孤儿/绑定；只读 /v1/dot/workspace。 */
type WorkspaceStatus = {
  ok?: boolean; at?: string; registry?: string;
  counts?: Record<string, number>; orphan?: number;
  refs?: { tasks_total?: number; tasks_bad?: number; projects_total?: number; projects_bad?: number };
  pilotdeck?: { registered?: boolean; id?: string; path?: string };
  assignments?: { total?: number; bound?: number };
  recent?: { id?: string; path?: string; parent?: string }[];
};
type PdDreamStatus = {
  ok?: boolean; official?: string; workspace?: string; error?: string;
  last_dream_at?: string; last_dream_status?: string; last_dream_summary?: string;
  project_memory?: number; feedback_memory?: number; dream_traces?: number; schedule?: string;
  unified?: { ok?: boolean; partial?: boolean; at?: string; failed?: string[]; phases?: { phase?: string; status?: string; ms?: number; error?: string }[] };
};
type PdPermissionStatus = {
  ok?: boolean; mode?: string; official?: string; ledger?: string;
  total?: number; decisions?: Record<string, number>; last_at?: string;
  recent?: { ts?: string; tool?: string; pd_tool?: string; decision?: string;
    reason_type?: string; reason?: string; mode?: string; key?: string; ms?: number }[];
  error?: string;
};
type Status = {
  ok?: boolean; state?: string; working?: Ticket[]; tickets?: Ticket[]; routing?: Route[];
  flows?: (Flow | string)[]; health?: Record<string, boolean>;
  kaneo?: Kaneo;
  shared_wiki?: SharedWiki;
  workspace?: WorkspaceStatus;
  attention?: { ok?: boolean; total?: number; bots?: Record<string, number>; last?: string };
  context?: {
    ok?: boolean; cuts?: number; saved?: number; rewrite?: number; raw?: string;
    acp?: { ok?: boolean; files?: number; blocks?: number; tiers?: Record<string, number>;
      bots?: Record<string, number>; empty_bots?: string[]; latest?: string };
    dsh?: { ok?: boolean; cuts?: number; saved?: number; rewrite?: number };
  };
  skills?: { ok?: boolean; visible?: number; total?: number; homes?: string[] };
  live?: { sid?: string; tool?: string; age_s?: number }[];
  bots?: { name?: string; tier?: string; translate?: string }[];
  af?: { ok?: boolean; unanswered_effective?: number; over_count?: number; auto_confirmable?: number; by_workspace?: Record<string, number> };
};

/** [XG 2026-11-24] M7 QY-MODEL-LANES：一条回答真实经过的四段。只读，不触发模型。 */
type ModelLane = {
  id?: string; name?: string; port?: number | null; model?: string;
  ok?: boolean; ms?: number; role?: string; detail?: string;
  picked?: string; score?: string; candidates?: number; last_ms?: number;
  requests?: number; agent?: string; error?: string;
};

const LANE_TONE: Record<string, 'success' | 'info' | 'neutral'> = { r0: 'success', fast: 'info', d1: 'neutral' };
const STAGE_TONE: Record<string, 'success' | 'info' | 'warning' | 'neutral'> = {
  done: 'success', working: 'info', stale: 'warning', uncertain: 'warning',
};

function fmtAge(s?: number) {
  if (s === undefined || s === null) return '—';
  if (s < 90) return `${Math.round(s)}s`;
  if (s < 5400) return `${Math.round(s / 60)}m`;
  return `${(s / 3600).toFixed(1)}h`;
}

function Row({ primary, secondary, right }: { primary: React.ReactNode; secondary?: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm">{primary}</div>
        {secondary !== undefined && <div className="truncate text-xs text-foreground-muted">{secondary}</div>}
      </div>
      {right !== undefined && <div className="shrink-0 text-xs text-foreground-muted">{right}</div>}
    </div>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <section className="flex h-72 flex-col rounded-xl border border-border-subtle bg-surface">
      <div className="flex items-center justify-between border-b border-border-subtle px-3 py-2">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs text-foreground-muted">{count}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-3">{children}</div>
    </section>
  );
}

export function XgConsoleMainPanel() {
  const [d, setD] = useState<Status | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState<{ kind: 'ticket' | 'route' | 'af' | 'port' | 'flow' | 'wiki' | 'layers' | 'lane' | 'sroute' | 'kaneo'; item?: unknown } | null>(null);
  // [XG 2026-11-28] 中控台按主题分页：一页一主题，不再一张长页
  const [tab, setTab] = useState<'overview' | 'run' | 'ctx' | 'mem' | 'work'>('overview');

  const load = useCallback(async () => {
    setBusy(true);
    try {
      let _l06: any = null;
      try {
        const r6 = await fetch(`${XG_DOT_BASE}/v1/dot/l06`, { cache: 'no-store' });
        if (r6.ok) _l06 = await r6.json();
      } catch { /* 拿不到就不显示 */ }
      const r = await fetch(`${XG_DOT_BASE}/v1/dot/status`, { cache: 'no-store' });
      const _sd: any = await r.json();
      setD({ ...(_sd || {}), l06: _l06 }); setErr(null);
    } catch (e) { setErr(String(e)); }
    finally { setBusy(false); }
  }, []);

  useEffect(() => { void load(); const h = window.setInterval(() => void load(), 3000); return () => window.clearInterval(h); }, [load]);

  const running = d?.state === 'running';
  const working = d?.working ?? [];
  const tickets = d?.tickets ?? [];
  const routing = d?.routing ?? [];
  const flows = (d?.flows ?? []) as (Flow | string)[];
  const health = d?.health ?? {};
  const healthOk = Object.values(health).filter(Boolean).length;
  const wiki = d?.shared_wiki;
  const wikiGold = wiki?.gold;
  const wikiTree = wiki?.ontology?.tree;
  const att = d?.attention;
  const ctx = d?.context;
  const sk = d?.skills;
  // [XG-CUSTOM 2026-11-17] Kaneo 三条后台链：enabled 是开关、thread 是**线程真的在**
  //  —— 分开放，"关着"不是故障；**enabled && !thread 才是真警报**（开关开着、线程没了）。
  const kc = d?.kaneo?.chains ?? {};
  const KANEO_CHAINS: { key: string; label: string }[] = [
    { key: 'dispatch', label: '派活' },
    { key: 'autoconsume', label: '交接消费' },
    { key: 'image_worker', label: '图片线' },
  ];
  const kaneoOn = KANEO_CHAINS.filter((c) => kc[c.key]?.enabled);
  const kaneoAlive = kaneoOn.filter((c) => kc[c.key]?.thread).length;
  const kaneoWindowOff = d?.kaneo?.in_window === false;
  /** 一条链的标记：✓ 线程在 / ✗ **开关开着但线程不在**（真警报）/ · 关着（不是故障） */
  const kaneoMark = (key: string): string => {
    const ch = kc[key];
    return ch?.thread ? '✓' : ch?.enabled ? '✗' : '·';
  };
  const flowItems = flows.map((f, _i) => typeof f === 'string'
    ? { name: f, estimate: '', confidence: '', stage: '' }
    : { name: f.name, estimate: f.estimate ?? '', confidence: f.confidence ?? '', stage: f.stage ?? '' });

  return (
    <PageLayout>
      <PageLayout.Content maxWidth="4xl">
          <PageLayout.Header
            title="中控台"
            description="按主题分页：总览 / PilotDeck / 上下文·智能体 / 检索·本体 / 工作区（只读 /v1/dot/status）"
            sticky
            actions={
              <div className="flex items-center gap-2">
                <Badge tone={running ? 'success' : 'neutral'} variant="outline">{running ? '在跑' : '空闲'}</Badge>
                <Button variant="ghost" size="sm" onClick={() => void load()} disabled={busy}>刷新</Button>
              </div>
            }
          />

          {err && <div className="py-2 text-xs text-foreground-danger">状态接口不通：{err}</div>}

          {/* [XG 2026-11-28] 主题分页导航 */}
          <div className="mt-3 flex flex-wrap items-center gap-1 border-b border-border-subtle pb-2">
            {([
              ['overview', '总览'],
              ['run', 'PilotDeck'],
              ['ctx', '上下文/智能体'],
              ['mem', '检索/本体'],
              ['work', '工作区'],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={
                  tab === id
                    ? 'rounded-md bg-surface-active px-3 py-1 text-xs font-medium'
                    : 'rounded-md px-3 py-1 text-xs text-foreground-muted hover:bg-surface-hover'
                }
              >
                {label}
              </button>
            ))}
          </div>

          <div className={tab === 'overview' ? '' : 'hidden'}>
          {/* [XG 2026-11-19] L0.6 触口 → M 层覆盖率（防退化看得见） */}
          <div className="mt-3 flex items-center gap-2 text-xs">
            <MicroLabel>M 层覆盖</MicroLabel>
            <Badge tone={((d as any)?.l06?.pct ?? 0) >= 55 ? 'success' : 'warning'} variant="outline">
              {((d as any)?.l06?.covered ?? '—')}/{(d as any)?.l06?.total ?? '—'}
              （{((d as any)?.l06?.pct ?? '—')}%）
            </Badge>
            <span className="text-foreground-muted">
              缺口 {((d as any)?.l06?.gap ?? '—')} 个触口未落 M 层
            </span>
          </div>
          <div className="mt-1 text-[11px] text-foreground-muted">
            方法论来自 @人月聊IT v9 / Apache-2.0（sharptoolbox/ontology_modeling_framework @eed15dc）
          </div>

          </div>
          {/* [XG 2026-11-20] 总管看板入口：票 / 任务书 / 闸门 / 巡检，一屏摘要；详情点开独立看板 */}
          <div className={tab === 'overview' ? '' : 'hidden'}>
            <ModelLanesCard onPick={(l) => setSel({ kind: 'lane', item: l })} />
          </div>
          <div className={tab === 'ctx' ? '' : 'hidden'}>
            <McpHubCard />
          </div>
          <div className={tab === 'overview' ? '' : 'hidden'}>
            <KaneoBoardCard onPick={(c) => setSel({ kind: 'kaneo', item: c })} />
          </div>
          <div className={tab === 'run' ? '' : 'hidden'}>
            <CabinCard />
          </div>
          <div className={tab === 'run' ? '' : 'hidden'}>
            <PdBridgeCard />
          </div>
          <div className={tab === 'run' ? '' : 'hidden'}>
            <AttentionGateCard />
          </div>
          <div className={tab === 'ctx' ? '' : 'hidden'}>
            <ContextLayersCard />
          </div>
          <div className={tab === 'ctx' ? '' : 'hidden'}>
            <PiAgentsCard />
          </div>
          <div className={tab === 'mem' ? '' : 'hidden'}>
            <SemanticRouteCard onPick={(r) => setSel({ kind: 'sroute', item: r })} />
          </div>
          <div className={tab === 'ctx' ? '' : 'hidden'}>
            <MasterBoardStrip />
          </div>
          <div className={tab === 'ctx' ? '' : 'hidden'}>
            <AttentionAndSkills />
          </div>
          <div className={tab === 'mem' ? '' : 'hidden'}>
            <TreeHealthCard />
          </div>
          <div className={tab === 'mem' ? '' : 'hidden'}>
            <PublishDeskCard />
          </div>
          <div className={tab === 'mem' ? '' : 'hidden'}>
            <CodeOntologyCard />
          </div>
          <div className={tab === 'work' ? '' : 'hidden'}>
            <OpsTodayCard />
          </div>
          <div className={tab === 'work' ? '' : 'hidden'}>
            <WorkspaceCard />
          </div>
          <div className={tab === 'run' ? '' : 'hidden'}>
            <PdDreamCard />
          </div>
          <div className={tab === 'run' ? '' : 'hidden'}>
            <PdPermissionCard />
          </div>
          <div className={tab === 'mem' ? '' : 'hidden'}>
            <M7QueriesCard />
          </div>
          <div className={tab === 'run' ? '' : 'hidden'}>
            <DotAlwaysOnCard />
          </div>
          <div className={tab === 'ctx' ? '' : 'hidden'}>
            <AttentionIndexCard />
          </div>
          <div className={tab === 'run' ? '' : 'hidden'}>
            <HumanQueueCard />
          </div>
          <div className={tab === 'run' ? '' : 'hidden'}>
            <TaskDispatchCard />
          </div>
          <div className={tab === 'ctx' ? '' : 'hidden'}>
            <SimLedgerCard />
          </div>
          <div className={tab === 'mem' ? '' : 'hidden'}>
            <OntologyMatrixCard />
          </div>
          <div className={tab === 'mem' ? '' : 'hidden'}>
            <SystemModelCard />
          </div>

          <div className={tab === 'overview' ? '' : 'hidden'}>
          {/* [XG 2026-11-30] 记忆健康：数据来自 /v1/dot/status 的 memory.phase（provider 在 src/xg/ops/memory_health.py） */}
          {(() => {
            const mh = (d as any)?.memory?.phase;
            if (!mh) return null;
            const ok = Boolean((d as any)?.memory?.ok);
            return (
              <div className="mt-4 rounded-lg border border-border-subtle p-3">
                <div className="flex items-center gap-2">
                  <MicroLabel>记忆健康（Dot 失败 / 待看 / 归档）</MicroLabel>
                  <Badge tone={ok ? 'success' : 'error'} variant="outline">{ok ? '正常' : '异常'}</Badge>
                </div>
                <div className="flex flex-col gap-1 pt-1">
                  {String(mh.now ?? '').split('·').filter(Boolean).map((x: string, i: number) => (
                    <div key={i} className="text-xs text-foreground-muted">· {x.trim()}</div>
                  ))}
                </div>
                <div className="pt-1 text-[10px] text-foreground-muted">判据：{mh.want}</div>
              </div>
            );
          })()}
          {/* [XG 2026-11-18] 配方区：/v1/dot/status 的 recipes（automation-everything 等） */}
          <div className="mt-4 rounded-lg border border-border-subtle p-3">
            <MicroLabel>配方（可跑，不进端口）</MicroLabel>
            {((d as any)?.recipes ?? []).length === 0 ? (
              <div className="pt-1 text-xs text-foreground-muted">暂无配方</div>
            ) : (
              <div className="flex flex-col gap-1 pt-1">
                {((d as any)?.recipes ?? []).map((r: any) => (
                  <div key={r.name} className="flex items-center gap-2 text-xs">
                    <Badge tone="neutral" variant="outline">{r.name}</Badge>
                    <span className="truncate text-foreground-muted">{(r.flows ?? []).join(' · ')}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <CardGrid className="mt-4">
            <CardGridItem onClick={() => setSel({ kind: 'ticket' })}>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <MicroLabel>状态</MicroLabel>
                <div className="text-2xl font-semibold">{running ? '在跑' : '空闲'}</div>
                <div className="truncate text-xs text-foreground-muted">{running ? `${working.length} 个专家` : '没有正在跑的专家'}</div>
              </div>
            </CardGridItem>
            <CardGridItem onClick={() => setSel({ kind: 'ticket' })}>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <MicroLabel>最近票</MicroLabel>
                <div className="text-2xl font-semibold">{tickets.length}</div>
                <div className="truncate text-xs text-foreground-muted">点开看详情</div>
              </div>
            </CardGridItem>
            <CardGridItem onClick={() => setSel({ kind: 'af', item: d?.af })}>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <MicroLabel>AF 待接</MicroLabel>
                <div className="text-2xl font-semibold">{d?.af?.unanswered_effective ?? '—'}</div>
                <div className="truncate text-xs text-foreground-muted">超 7 天 {d?.af?.over_count ?? '—'} · 可自动 {d?.af?.auto_confirmable ?? '—'}</div>
              </div>
            </CardGridItem>
            <CardGridItem onClick={() => setSel({ kind: 'port', item: health })}>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <MicroLabel>端口</MicroLabel>
                <div className="text-2xl font-semibold">{healthOk}/{Object.keys(health).length}</div>
                <div className="truncate text-xs text-foreground-muted">{Object.entries(health).map(([k, v]) => `${k}${v ? '✓' : '✗'}`).join(' · ')}</div>
              </div>
            </CardGridItem>
            <CardGridItem onClick={() => setSel({ kind: 'wiki', item: wiki })}>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <MicroLabel>共享维基</MicroLabel>
                <div className="text-2xl font-semibold">{wiki?.docs?.n ?? '—'}</div>
                <div className="truncate text-xs text-foreground-muted">
                  {wiki?.tools?.n ?? '—'} 工具 · 树 {wikiTree?.n ?? '—'} · 四维 {wiki?.ontology?.fourdim?.n ?? '—'} · 金标 {wikiGold?.labels ?? 0}/{wikiGold?.need ?? 60}
                </div>
              </div>
            </CardGridItem>
            <CardGridItem onClick={() => setSel({ kind: 'layers', item: { att, ctx, sk } })}>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <MicroLabel>注意力 / 上下文 / 技能</MicroLabel>
                <div className="text-2xl font-semibold">{att?.total ?? '—'}</div>
                <div className="truncate text-xs text-foreground-muted">
                  ACP {ctx?.acp?.blocks ?? '—'} 块 · DSH {ctx?.dsh?.cuts ?? ctx?.cuts ?? '—'} 刀 · 技能 {sk?.visible ?? '—'}/{sk?.total ?? '—'}
                </div>
              </div>
            </CardGridItem>
            <CardGridItem>
              <LayersCard />
            </CardGridItem>
            <CardGridItem>
              <EgressBlockCard />
              <LoopsCard />
            </CardGridItem>
            <CardGridItem>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <MicroLabel>Kaneo 链</MicroLabel>
                <div className="text-2xl font-semibold">{kaneoAlive}/{kaneoOn.length}</div>
                <div className="truncate text-xs text-foreground-muted">
                  {kaneoWindowOff ? '窗口外(不派活) · ' : ''}
                  {KANEO_CHAINS.map((c) => `${c.label}${kaneoMark(c.key)}`).join(' · ')}
                </div>
              </div>
            </CardGridItem>
          </CardGrid>

          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Section title="在派工" count={working.length}>
              {working.length === 0 ? <EmptyState label="没有正在跑的票" /> : working.map((t, i) => (
                <div key={`w-${i}`} role="button" tabIndex={0} onClick={() => setSel({ kind: 'ticket', item: t })} className="cursor-pointer hover:bg-surface-hover">
                  {(() => {
                    const lv = (d?.live ?? []).find((x) => String(x.sid || '') === String(t.sid || ''));
                    return (
                      <Row primary={t.owner || '?'} secondary={
                        <span className="flex flex-col gap-0.5">
                          <span className="truncate">{t.title || '(无标题)'}</span>
                          {(t as any).pm ? (
                            <span className="text-[11px] text-foreground-muted">
                              组合 {(t as any).pm}{(t as any).kw ? ` · ${(t as any).kw}` : ''}
                            </span>
                          ) : null}
                          {lv?.tool ? <span className="text-[11px] text-foreground-muted">正在调用 {lv.tool} · {fmtAge(lv.age_s)}</span> : null}
                        </span>
                      } right={fmtAge(t.age_s)} />
                    );
                  })()}
                </div>
              ))}
            </Section>

            <Section title="最近票" count={tickets.length}>
              {tickets.length === 0 ? <EmptyState label="还没有票" /> : tickets.slice(0, 10).map((t, i) => (
                <div key={`t-${i}`} role="button" tabIndex={0} onClick={() => setSel({ kind: 'ticket', item: t })} className="cursor-pointer hover:bg-surface-hover">
                  <Row primary={<span className="flex items-center gap-2"><Badge tone={STAGE_TONE[t.stage || ''] || 'neutral'} variant="outline">{t.stage || '?'}</Badge><span className="truncate">{t.owner || '?'}</span></span>} secondary={t.title || '(无标题)'} right={fmtAge(t.age_s)} />
                </div>
              ))}
            </Section>

            <Section title="花名册" count={(d?.bots ?? []).length}>
              {(() => {
                const bots = d?.bots ?? [];
                if (bots.length === 0) return <EmptyState label="没有登记 bot" />;
                const tierOf = (t?: string) => (t === 'light' ? '4B' : t === 'heavy' ? '27B' : 'auto');
                const cnt = (k: string) => bots.filter((b) => tierOf(b.tier) === k).length;
                const trHi = bots.filter((b) => b.translate === 'high').length;
                return (
                  <CardGrid className="grid-cols-2 lg:grid-cols-4">
                    <CardGridItem>
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <MicroLabel>走 4B</MicroLabel>
                        <div className="text-xl font-semibold">{cnt('4B')}</div>
                        <div className="truncate text-xs text-foreground-muted">
                          {bots.filter((b) => tierOf(b.tier) === '4B').map((b) => b.name).join(' · ')}
                        </div>
                      </div>
                    </CardGridItem>
                    <CardGridItem>
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <MicroLabel>走 27B</MicroLabel>
                        <div className="text-xl font-semibold">{cnt('27B')}</div>
                        <div className="truncate text-xs text-foreground-muted">
                          {bots.filter((b) => tierOf(b.tier) === '27B').map((b) => b.name).join(' · ')}
                        </div>
                      </div>
                    </CardGridItem>
                    <CardGridItem>
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <MicroLabel>翻译先 27B</MicroLabel>
                        <div className="text-xl font-semibold">{trHi}</div>
                        <div className="truncate text-xs text-foreground-muted">
                          {bots.filter((b) => b.translate === 'high').map((b) => b.name).join(' · ') || '—'}
                        </div>
                      </div>
                    </CardGridItem>
                    <CardGridItem>
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <MicroLabel>合计</MicroLabel>
                        <div className="text-xl font-semibold">{bots.length}</div>
                        <div className="truncate text-xs text-foreground-muted">tier 来自 bots/registry.json</div>
                      </div>
                    </CardGridItem>
                  </CardGrid>
                );
              })()}
            </Section>

            <Section title="最近决策" count={routing.length}>
              {routing.length === 0 ? <EmptyState label="还没有决策记录" /> : routing.slice(0, 10).map((r, i) => (
                <div key={`r-${i}`} role="button" tabIndex={0} onClick={() => setSel({ kind: 'route', item: r })} className="cursor-pointer hover:bg-surface-hover">
                  <Row primary={<span className="flex items-center gap-2"><Badge tone={LANE_TONE[r.lane] || 'neutral'} variant="outline">{r.lane}</Badge><span className="truncate">{r.task}</span></span>} secondary={r.why || ''} right={r.outcome || '—'} />
                </div>
              ))}
            </Section>

            <Section title="中控台流" count={flowItems.length}>
              {flowItems.length === 0 ? <EmptyState label="没有登记流" /> : flowItems.map((f, i) => (
                <div key={`f-${i}`} role="button" tabIndex={0} onClick={() => setSel({ kind: 'flow', item: f })} className="cursor-pointer hover:bg-surface-hover">
                  <Row primary={f.name} secondary={`${f.estimate || '—'} · ${f.confidence || '—'}`} />
                </div>
              ))}
            </Section>
            <Section title="Kaneo 后台链" count={kaneoOn.length}>
              {KANEO_CHAINS.map((c) => {
                const ch = kc[c.key];
                const tone = ch?.thread ? 'success' : ch?.enabled ? 'warning' : 'neutral';
                const txt = ch?.thread ? '线程在跑' : ch?.enabled ? '⚠️ 开着但线程不在' : '已关闭';
                return (
                  <div key={c.key} className="flex min-w-0 items-center gap-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm">{c.label}</div>
                      <div className="truncate text-xs text-foreground-muted">
                        {txt} · mode={ch?.mode || '?'} · 间隔 {ch?.interval ?? '?'}s
                        {typeof ch?.scans === 'number' ? ` · 已扫 ${ch.scans} 轮` : ''}
                        {ch?.last_scan ? ` · 最近 ${String(ch.last_scan).slice(11, 19)}` : ''}
                      </div>
                    </div>
                    <Badge tone={tone} variant="outline">
                      {ch?.thread ? 'live' : ch?.enabled ? 'missing' : 'off'}
                    </Badge>
                  </div>
                );
              })}
              {kaneoWindowOff ? (
                <div className="py-2 text-xs text-foreground-muted">
                  当前不在派活窗口（XG_ALWAYS_ON_WINDOW=00:00-08:00）—— 白天跳过是设计，不是故障
                </div>
              ) : null}
            </Section>
          </div>
          </div>
      </PageLayout.Content>

      <Sheet.Root open={sel !== null} onOpenChange={(o) => !o && setSel(null)}>
        <Sheet.Content>
          <Sheet.Header>
            <Sheet.Title>
              {sel?.kind === 'ticket' ? '派工票' : sel?.kind === 'route' ? '路由决策' : sel?.kind === 'af' ? 'AF 待接' : sel?.kind === 'wiki' ? '共享维基' : sel?.kind === 'layers' ? '注意力 / 上下文 / 技能' : sel?.kind === 'lane' ? '模型泳道' : sel?.kind === 'sroute' ? '语义路由' : sel?.kind === 'kaneo' ? 'Kaneo 卡' : sel?.kind === 'port' ? '端口健康' : '中控台流'}
            </Sheet.Title>
          </Sheet.Header>
          <Sheet.Body>
            {sel?.kind === 'kaneo' && (() => {
              const c = (sel.item as KaneoCard) || {};
              const t5 = c.t5;
              return (
                <div className="space-y-3 text-sm">
                  <div><span className="text-foreground-muted">标题：</span>{c.title || '(无)'}</div>
                  <div><span className="text-foreground-muted">Kaneo：</span>{c.status_name || c.status || '—'} · {c.project || '—'} · #{c.number ?? '—'}</div>
                  <div><span className="text-foreground-muted">bot / expert：</span>{c.bot || '—'} / {c.expert || '—'}</div>
                  <div><span className="text-foreground-muted">T5 task：</span>{c.task_id || '未绑定'}</div>
                  <div><span className="text-foreground-muted">T5 cabin：</span>{t5?.cabin_id || '—'}</div>
                  <div><span className="text-foreground-muted">T5 状态：</span>{t5 ? `${t5.phase || '—'} · ${t5.turns ?? 0} 轮 · ${t5.last || '暂无记忆'}` : '未绑定'}</div>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {c.url ? <a className="text-xs underline" href={c.url} target="_blank" rel="noreferrer">打开 Kaneo ↗</a> : null}
                    {c.task_id ? (
                      <a className="text-xs underline" href={`${XG_DOT_BASE}/v1/dot/cabins?task_id=${encodeURIComponent(c.task_id)}`} target="_blank" rel="noreferrer">
                        查看舱状态 ↗
                      </a>
                    ) : null}
                    <a className="text-xs underline" href={`${XG_DOT_BASE}/v1/dot/kaneo/task?task_id=${encodeURIComponent(c.task_id || '')}&kaneo_task_id=${encodeURIComponent(c.kaneo_task_id || '')}`} target="_blank" rel="noreferrer">
                      投影 JSON ↗
                    </a>
                  </div>
                  <KaneoCardActions card={c} />
                </div>
              );
            })()}
            {sel?.kind === 'lane' && (() => {
              const l = (sel.item as ModelLane) || {};
              return (
                <div className="space-y-3 text-sm">
                  <div><span className="text-foreground-muted">段：</span>{l.name || '—'}</div>
                  <div><span className="text-foreground-muted">端口：</span>{l.port ?? '执行层'}</div>
                  <div className="break-all"><span className="text-foreground-muted">模型：</span>{l.model || '—'}</div>
                  <div><span className="text-foreground-muted">职责：</span>{l.role || '—'} · {l.detail || '—'}</div>
                  <div><span className="text-foreground-muted">状态：</span>{l.ok ? '通' : '不通'} · {l.ms ? `${l.ms}ms` : '—'}</div>
                  {l.picked ? <div><span className="text-foreground-muted">最近选中：</span>{l.picked}{l.score ? ` · score ${l.score}` : ''}</div> : null}
                  {typeof l.candidates === 'number' && l.candidates > 0 ? <div><span className="text-foreground-muted">候选数：</span>{l.candidates}</div> : null}
                  {typeof l.requests === 'number' ? <div><span className="text-foreground-muted">累计请求：</span>{l.requests} · 最近 {l.last_ms ?? '—'}ms</div> : null}
                  {l.error ? <div className="text-foreground-danger"><span className="text-foreground-muted">错误：</span>{l.error}</div> : null}
                </div>
              );
            })()}
            {sel?.kind === 'sroute' && (() => {
              const r = (sel.item as SemanticRoute) || {};
              return (
                <div className="space-y-3 text-sm">
                  <div><span className="text-foreground-muted">模型：</span>{r.model || '—'}</div>
                  <div><span className="text-foreground-muted">决策：</span>{r.decision || '—'}</div>
                  <div><span className="text-foreground-muted">用途：</span>{r.purpose || '—'}</div>
                  <div><span className="text-foreground-muted">耗时：</span>{r.ms ? `${r.ms}ms` : '—'} · {r.ok ? '成功' : '失败/回落'}</div>
                  <div className="whitespace-pre-wrap break-words"><span className="text-foreground-muted">原话：</span>{r.text || '—'}</div>
                  <div><span className="text-foreground-muted">依据：</span>{r.detail || '—'}</div>
                  <div><span className="text-foreground-muted">时间：</span>{r.at || '—'}</div>
                </div>
              );
            })()}
            {sel?.kind === 'ticket' && (() => {
              const t = (sel.item as Ticket) || (working[0] ?? tickets[0] ?? {});
              return (
                <div className="space-y-3 text-sm">
                  <div><span className="text-foreground-muted">标题：</span>{t.title || '(无)'}</div>
                  <div><span className="text-foreground-muted">专家：</span>{t.owner || '—'}</div>
                  <div><span className="text-foreground-muted">阶段：</span>{t.stage || '—'}</div>
                  <div><span className="text-foreground-muted">年龄：</span>{fmtAge(t.age_s)}</div>
                  <div className="break-all"><span className="text-foreground-muted">会话：</span>{t.sid || '—'}</div>
                  <div><span className="text-foreground-muted">票号：</span>{t.id || '—'}</div>
                </div>
              );
            })()}
            {sel?.kind === 'route' && (() => {
              const r = (sel.item as Route) || routing[0];
              return (
                <div className="space-y-3 text-sm">
                  <div><span className="text-foreground-muted">通道：</span>{r?.lane}</div>
                  <div><span className="text-foreground-muted">依据：</span>{r?.why || '（旧记录无 why）'}</div>
                  <div className="whitespace-pre-wrap break-words"><span className="text-foreground-muted">任务：</span>{r?.task}</div>
                  <div><span className="text-foreground-muted">结果：</span>{r?.outcome || '—'}</div>
                  <div><span className="text-foreground-muted">时间：</span>{r ? new Date(r.ts).toLocaleString('zh-CN') : '—'}</div>
                </div>
              );
            })()}
            {sel?.kind === 'af' && (() => {
              const af = (sel.item as Status['af']) || {};
              const by = af.by_workspace || {};
              return (
                <div className="space-y-3 text-sm">
                  <div><span className="text-foreground-muted">待接：</span>{af.unanswered_effective ?? '—'}（超 7 天 {af.over_count ?? '—'}）</div>
                  <div><span className="text-foreground-muted">可自动确认：</span>{af.auto_confirmable ?? '—'}</div>
                  <div className="space-y-1">
                    {Object.entries(by).map(([k, v]) => (
                      <div key={k} className="flex justify-between"><span className="truncate">{k}</span><span className="text-foreground-muted">{v}</span></div>
                    ))}
                  </div>
                </div>
              );
            })()}
            {sel?.kind === 'port' && (() => {
              const h = (sel.item as Record<string, boolean>) || health;
              return (
                <div className="space-y-2 text-sm">
                  {Object.entries(h).map(([k, v]) => (
                    <div key={k} className="flex items-center justify-between">
                      <span>{k}</span>
                      <Badge tone={v ? 'success' : 'warning'} variant="outline">{v ? '通' : '不通'}</Badge>
                    </div>
                  ))}
                </div>
              );
            })()}
            {sel?.kind === 'wiki' && (() => {
              const w = ((sel.item as SharedWiki) || wiki || {}) as SharedWiki;
              const svc = w.services || {};
              return (
                <div className="space-y-3 text-sm">
                  <div className="flex flex-wrap gap-2">
                    {Object.entries(svc).map(([p, v]) => (
                      <Badge key={p} tone={v?.up ? 'success' : 'warning'} variant="outline">{p}{v?.up ? ' ✓' : ' ✗'}</Badge>
                    ))}
                    {w.stale && <Badge tone="warning" variant="outline">快照 {w.age_s}s 旧</Badge>}
                  </div>
                  <div><span className="text-foreground-muted">文档：</span>{w.docs?.n ?? '—'}（wiki {w.docs?.by_source?.wiki ?? '—'}）</div>
                  <div><span className="text-foreground-muted">工具：</span>{w.tools?.n ?? '—'} 个 · 有调用 {Object.values(w.tools?.calls || {}).filter((n) => n > 0).length} 个 · 未调用 {w.tools?.no_calls?.length ?? '—'} 个</div>
                  <div><span className="text-foreground-muted">本体：</span>M1 {w.ontology?.models?.m1 ?? '—'} · M2 {w.ontology?.models?.m2 ?? '—'} · M3 {w.ontology?.models?.m3 ?? '—'} · M5 {w.ontology?.models?.m5 ?? '—'} · M6 {w.ontology?.models?.m6 ?? '—'} · M7 {w.ontology?.models?.m7 ?? '—'}</div>
                  <div><span className="text-foreground-muted">树：</span>{wikiTree?.n ?? '—'} 节点 · 根 {wikiTree?.root?.slice(0, 8) ?? '—'} · 覆盖 {((wikiTree?.coverage ?? 0) * 100).toFixed(1)}%</div>
                  <div><span className="text-foreground-muted">四维：</span>{w.ontology?.fourdim?.n ?? '—'} 条</div>
                  <div><span className="text-foreground-muted">M7 查询：</span>{w.ontology?.queries?.length ?? '—'} 条{w.ontology?.queries?.length ? ` · ${w.ontology.queries.slice(0, 6).map((q) => q.id).join(' / ')}` : ''}</div>
                  {w.ontology?.dream && (
                    <div className="text-xs text-foreground-muted">
                      梦中进化：{[['M1', w.ontology.dream.m1], ['M2', w.ontology.dream.m2], ['M3', w.ontology.dream.m3], ['M5', w.ontology.dream.m5], ['M6', w.ontology.dream.m6], ['M7', w.ontology.dream.m7]]
                        .filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(' → ')}
                    </div>
                  )}
                  {w.ontology?.dream_auto && (
                    <div className="text-xs text-foreground-muted">
                      KAIROS：{[['M1', w.ontology.dream_auto.m1], ['M2', w.ontology.dream_auto.m2], ['M3', w.ontology.dream_auto.m3], ['M5', w.ontology.dream_auto.m5], ['M6', w.ontology.dream_auto.m6], ['M7', w.ontology.dream_auto.m7]]
                        .filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(' → ')}
                    </div>
                  )}
                  {w.ontology?.dream_auto && (
                    <div className="text-xs text-foreground-muted">
                      KAIROS：{[['M1', w.ontology.dream_auto.m1], ['M2', w.ontology.dream_auto.m2], ['M3', w.ontology.dream_auto.m3], ['M5', w.ontology.dream_auto.m5], ['M6', w.ontology.dream_auto.m6], ['M7', w.ontology.dream_auto.m7]]
                        .filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(' → ')}
                    </div>
                  )}
                  <div><span className="text-foreground-muted">金标：</span>{wikiGold?.labels ?? 0}/{wikiGold?.need ?? 60} · {wikiGold?.verdict ?? '—'}</div>
                  <div><span className="text-foreground-muted">最近风格流：</span>{w.style_flow?.items ?? '—'} 条 · {w.style_flow?.at ?? '—'}</div>
                  <div><span className="text-foreground-muted">最近入树：</span>+{w.ingest?.added ?? 0} / 改 {w.ingest?.updated ?? 0} / 跳 {w.ingest?.skipped ?? 0} · {w.ingest?.at ?? '—'}</div>
                  <div><span className="text-foreground-muted">入梦：</span>种子 {w.wiki_dream?.seeded ?? 0} · 队列 {w.wiki_dream?.queued ?? 0} · 回写 {w.wiki_dream?.exported ?? 0}</div>
                  {w.ontology?.m4 && <div className="text-xs text-foreground-muted">{w.ontology.m4}</div>}
                </div>
              );
            })()}
            {sel?.kind === 'layers' && (() => {
              const x = (sel.item as { att?: Status['attention']; ctx?: Status['context']; sk?: Status['skills'] }) || {};
              const a = x.att || att || {};
              const c = x.ctx || ctx || {};
              const k = x.sk || sk || {};
              return (
                <div className="space-y-4 text-sm">
                  <div className="rounded-lg border border-border-subtle p-3">
                    <div className="font-medium">注意力</div>
                    <div className="text-foreground-muted">推送账，不是知识：{a.total ?? '—'} 条</div>
                    <div className="mt-1 text-xs">{Object.entries(a.bots || {}).map(([b, n]) => `${b}:${n}`).join(' · ') || '暂无'}</div>
                  </div>
                  <div className="rounded-lg border border-border-subtle p-3">
                    <div className="font-medium">上下文</div>
                    <div className="text-foreground-muted">context-acp（块）：{c.acp?.files ?? '—'} 文件 · {c.acp?.blocks ?? '—'} 块 · T1 {c.acp?.tiers?.T1 ?? 0} / T2 {c.acp?.tiers?.T2 ?? 0} / T3 {c.acp?.tiers?.T3 ?? 0} · {c.acp?.latest ?? '—'}</div>
                    <div className="text-xs text-foreground-muted">空 bot：{(c.acp?.empty_bots || []).slice(0, 8).join('、') || '—'}</div>
                    <div className="text-foreground-muted">dsh-live-compact（切）：{c.dsh?.cuts ?? c.cuts ?? '—'} 刀 · saved {c.dsh?.saved ?? c.saved ?? '—'} · rewrite {c.dsh?.rewrite ?? c.rewrite ?? '—'}</div>
                  </div>
                  <div className="rounded-lg border border-border-subtle p-3">
                    <div className="font-medium">技能</div>
                    <div className="text-foreground-muted">能力账：可见 {k.visible ?? '—'} / 总 {k.total ?? '—'}</div>
                    <div className="mt-1 text-xs">{(k.homes || []).join(' · ')}</div>
                  </div>
                  <div className="text-xs text-foreground-muted">三本账分开；共享维基只报知识账。</div>
                </div>
              );
            })()}
            {sel?.kind === 'flow' && (() => {
              const f = (sel.item as Flow) || flowItems[0];
              return (
                <div className="space-y-3 text-sm">
                  <div className="break-all"><span className="text-foreground-muted">名称：</span>{f?.name}</div>
                  <div><span className="text-foreground-muted">预估：</span>{f?.estimate || '—'}</div>
                  <div><span className="text-foreground-muted">置信度：</span>{f?.confidence || '—'}</div>
                  <div><span className="text-foreground-muted">阶段：</span>{f?.stage || '—'}</div>
                </div>
              );
            })()}
          </Sheet.Body>
        </Sheet.Content>
      </Sheet.Root>
      <CardsPanel />
      <GraphPanel />
    </PageLayout>
  );
}


type DecOpt = { key: string; label: string; route?: unknown };
type DecField = { name: string; label?: string; type?: string; options?: string[]; placeholder?: string };
type DecCard = { id: string; kind?: string; touchpoint?: string; question?: string; options?: DecOpt[]; fields?: DecField[] };


type MasterBrief = {
  ok?: boolean;
  counts?: { ask?: number; working?: number; stale?: number; blocked?: number; done?: number; needs_spec?: number };
  paused?: { paused?: boolean; reason?: string };
  patrol?: { state?: string; age_s?: number | null; woke?: boolean; changes?: string[] };
  schedule?: { next_in_s?: number; result?: string };
  ontology?: { ok?: boolean; grounded?: number; total?: number; reportable?: boolean };
};

const PATROL_LABEL: Record<string, string> = {
  quiet: '没变化 · 不叫醒', changed: '有变化 · 已叫醒', paused: '已暂停',
  stale: '巡检超时', unknown: '还没跑过',
};


/** [XG 2026-11-20] 注意力（只指针）+ 技能 L0：中控台看"谁让我干了什么 / 有哪些技能"。 */
function AttentionAndSkills() {
  const [a, setA] = useState<any>(null);
  const [k, setK] = useState<any>(null);
  const load = useCallback(async () => {
    try {
      const [r1, r2] = await Promise.all([
        fetch(`${XG_DOT_BASE}/v1/dot/attention`, { cache: 'no-store' }),
        fetch(`${XG_DOT_BASE}/v1/dot/skills`, { cache: 'no-store' }),
      ]);
      if (r1.ok) setA(await r1.json());
      if (r2.ok) setK(await r2.json());
    } catch { /* 不通就不显示 */ }
  }, []);
  useEffect(() => {
    void load();
    const h = window.setInterval(() => void load(), 15000);
    return () => window.clearInterval(h);
  }, [load]);
  if (!a?.ok && !k?.ok) return null;
  const bots = Object.entries(a?.bots ?? {}) as [string, any[]][];
  return (
    <div className="mt-4 grid gap-3 md:grid-cols-2">
      <div className="rounded-lg border border-border-subtle p-3">
        <div className="flex items-center gap-2">
          <MicroLabel>注意力（指针）</MicroLabel>
          <Badge tone="success" variant="outline">{a?.total ?? 0} 条</Badge>
        </div>
        <div className="mt-2 space-y-1 text-xs">
          {bots.slice(0, 4).map(([bot, rows]) => (
            <div key={bot}>
              <span className="text-foreground-muted">{bot}</span>
              <span className="ml-2">{rows[0]?.worker ?? '—'} · {rows[0]?.summary ?? ''}</span>
            </div>
          ))}
          {!bots.length && <div className="text-foreground-muted">还没有注意力记录</div>}
        </div>
        <div className="mt-1 text-[11px] text-foreground-muted">正文留在请求方 bot，这里只留指针</div>
      </div>
      <div className="rounded-lg border border-border-subtle p-3">
        <div className="flex items-center gap-2">
          <MicroLabel>技能 L0</MicroLabel>
          <Badge tone="success" variant="outline">{k?.count ?? 0} 个</Badge>
        </div>
        <div className="mt-2 space-y-1 text-xs">
          {(k?.items ?? []).slice(0, 4).map((it: any) => (
            <div key={it.ref} className="truncate">{it.ref.replace('skill:', '')}</div>
          ))}
          {!k?.count && <div className="text-foreground-muted">L0 空（跑 xg_skills_l0.py --index）</div>}
        </div>
        <div className="mt-1 text-[11px] text-foreground-muted">只给名字+一句话，正文按需 load</div>
      </div>
    </div>
  );
}


/** [XG 2026-11-20] 代码↔本体覆盖：未归属清单（每次提交后由钩子刷新）。 */
/** [XG 2026-11-20] 树健康：叶分布 + 哪条升维链停了（对应 M1 AGG-TREE / M7 QY-TREE-HEALTH）。 */
function TreeHealthCard() {
  const [d, setD] = useState<any>(null);
  useEffect(() => {
    const load = async () => {
      try {
        const r = await fetch(`${XG_DOT_BASE}/v1/dot/treehealth`, { cache: 'no-store' });
        if (r.ok) setD(await r.json());
      } catch { /* 不通就不显示 */ }
    };
    void load();
    const h = window.setInterval(() => void load(), 60000);
    return () => window.clearInterval(h);
  }, []);
  if (!d?.ok) return null;
  const leaves: [string, number][] = d.leaves_by_kind ?? [];
  const stalled: any[] = d.stalled ?? [];
  const max = Math.max(1, ...leaves.map((x) => Number(x[1])));
  return (
    <div className="mt-4 rounded-lg border border-border-subtle p-3">
      <div className="flex flex-wrap items-center gap-2">
        <MicroLabel>树健康</MicroLabel>
        <Badge tone={stalled.length ? 'warning' : 'success'} variant="outline">
          {stalled.length ? `${stalled.length} 条链停了` : '全部在长'}
        </Badge>
        <span className="text-xs text-foreground-muted">
          {d.total} 节点 · 叶 {d.leaves} 条
        </span>
      </div>
      <div className="mt-2 space-y-1 text-xs">
        {leaves.slice(0, 6).map(([k, n]) => (
          <div key={k} className="flex items-center gap-2">
            <span className="w-20 shrink-0 truncate">{k}</span>
            <div className="h-1.5 flex-1 rounded bg-surface-raised">
              <div className="h-1.5 rounded bg-foreground/40" style={{ width: `${Math.round((Number(n) / max) * 100)}%` }} />
            </div>
            <span className="w-14 shrink-0 text-right text-foreground-muted">{n}</span>
          </div>
        ))}
      </div>
      {stalled.length > 0 && (
        <div className="mt-2 space-y-0.5 text-[11px] text-foreground-muted">
          {stalled.slice(0, 3).map((x) => (
            <div key={x.kind}>· {x.kind}：{x.age_h != null ? `${Math.round(x.age_h)}h 没长` : x.reason}（{x.chain}）</div>
          ))}
        </div>
      )}
    </div>
  );
}

function CodeOntologyCard() {
  const [d, setD] = useState<any>(null);
  useEffect(() => {
    const load = async () => {
      try {
        const r = await fetch(`${XG_DOT_BASE}/v1/dot/codeindex`, { cache: 'no-store' });
        if (r.ok) setD(await r.json());
      } catch { /* 不通就不显示 */ }
    };
    void load();
    const h = window.setInterval(() => void load(), 30000);
    return () => window.clearInterval(h);
  }, []);
  if (!d?.ok) return null;
  const cov = Number(d.coverage ?? 0);
  return (
    <div className="mt-4 rounded-lg border border-border-subtle p-3">
      <div className="flex flex-wrap items-center gap-2">
        <MicroLabel>代码↔本体</MicroLabel>
        <Badge tone={cov >= 50 ? 'success' : cov >= 10 ? 'warning' : 'error'} variant="outline">
          已归属 {cov}%
        </Badge>
        <span className="text-xs text-foreground-muted">
          {d.total} 个后端文件 · 未归属 {d.orphan}
        </span>
      </div>
      <div className="mt-2 space-y-1 text-xs">
        {(d.top ?? []).slice(0, 5).map((f: any) => (
          <div key={f.file} className="flex justify-between gap-2">
            <span className="truncate">{f.file}</span>
            <span className="shrink-0 text-foreground-muted">{f.lines} 行</span>
          </div>
        ))}
      </div>
      <div className="mt-1 text-[11px] text-foreground-muted">
        post-commit 钩子每提交刷新；补 `impl:` 到本体即减少未归属
      </div>
    </div>
  );
}


/** [XG 2026-11-21] 系统模型（LikeC4）：一个 model.c4 出多个 view；中控台直接嵌全图。 */
function SystemModelCard() {
  // 中控台在 Windows 客户端跑：不能拿 window.location.hostname（那是客户端自己）。
  // 跟 XG_DOT_BASE 同一台服务器，只换 8900 → 8096。
  const [view, setView] = useState('dot_full');
  const base = (() => {
    try {
      const u = new URL(XG_DOT_BASE);
      u.port = '8096';
      u.pathname = '/diagrams/likec4/';
      u.search = '';
      u.hash = '';
      return u.toString();
    } catch {
      return 'http://127.0.0.1:8096/diagrams/likec4/';
    }
  })();
  const url = `${base}#/view/${view}`;
  const views: Array<[string, string]> = [
    ['dot_full', '全图'],
    ['pd_merge', 'PD 合并'],
    ['r1_swarm', 'R1 蜂群'],
    ['pi_t5', 'pi 小仓×T5'],
  ];
  return (
    <div className="rounded-lg border border-white/10 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="text-sm font-medium">系统图（唯一 LikeC4 模型）</div>
        <div className="flex flex-wrap items-center gap-1">
          {views.map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setView(id)}
              className={
                view === id
                  ? 'rounded bg-white/20 px-2 py-0.5 text-[11px]'
                  : 'rounded bg-white/5 px-2 py-0.5 text-[11px] opacity-60 hover:opacity-100'
              }
            >
              {label}
            </button>
          ))}
        </div>
        <a
          className="ml-auto text-[11px] underline opacity-70"
          href={url}
          target="_blank"
          rel="noreferrer"
        >
          新窗口打开
        </a>
      </div>
      <div className="mt-2 overflow-hidden rounded-md border border-white/10 bg-white">
        <iframe
          src={url}
          title="项我唯一系统图（LikeC4）"
          className="h-[72vh] min-h-[520px] w-full"
          loading="lazy"
        />
      </div>
      <div className="mt-1.5 text-[11px] opacity-60">
        项我 MetaHarness / 共享中心 / 代码管理 / pi 小仓×T5 · 硬开关切视图 · 新图只进 model.c4，archify 仅历史
      </div>
    </div>
  );
}

/** [XG 2026-11-21] M7 查询层：19 条查询里哪几条真能跑、各被调了多少次。 */
function OntologyMatrixCard() {
  const [ov, setOv] = useState<any>(null);
  useEffect(() => {
    fetch(`${XG_DOT_BASE}/v1/dot/overview`)
      .then((r) => r.json()).then(setOv).catch(() => setOv({ ok: false }));
  }, []);
  const o = ov?.ontology ?? {};
  const pg = o?.pd_general ?? {};
  const rows = ["M1", "M2", "M3", "M5", "M6", "M7"];
  return (
    <div className="rounded-lg border border-white/10 p-3">
      <div className="flex items-center justify-between">
        <div className="text-sm font-medium">本体 M1–M7（声明 / 已绑 / 跑过）</div>
        <span className="rounded bg-white/10 px-2 py-0.5 text-[11px]">跑过 = 运行证据命中</span>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-1 text-xs opacity-70">
        {rows.map((k) => (
          <div key={k} className="flex justify-between rounded bg-white/5 px-2 py-1">
            <span>{k}</span>
            <span className="tabular-nums">
              <span title="声明">{o?.[k]?.declared ?? "—"}</span>
              <span className="px-1 opacity-40">/</span>
              <span className="text-emerald-300" title="已绑">{o?.[k]?.bound ?? "—"}</span>
              <span className="px-1 opacity-40">/</span>
              <span className="text-sky-300" title="跑过">{o?.[k]?.wired ?? "—"}</span>
            </span>
          </div>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] opacity-70">
        <span>
          PD General 已绑 <b className="text-emerald-300">{pg?.bound ?? "—"}</b>
        </span>
        <span>
          本仓 impl <b className="text-emerald-300">{pg?.impl ?? "—"}</b>
        </span>
        <span className="opacity-70">
          分层 {["M1", "M2", "M3", "M5", "M6", "M7"].map((k) => `${k} ${pg?.by_layer?.[k] ?? "—"}`).join(" · ")}
        </span>
      </div>
    </div>
  );
}

function SimLedgerCard() {
  const [ov, setOv] = useState<any>(null);
  const [list, setList] = useState<any[]>([]);
  const load = () => {
    fetch(`${XG_DOT_BASE}/v1/dot/overview`).then((r) => r.json()).then(setOv).catch(() => setOv({ ok: false }));
    fetch(`${XG_DOT_BASE}/v1/dot/change-list`).then((r) => r.json())
      .then((d) => setList(d?.items ?? [])).catch(() => setList([]));
  };
  useEffect(load, []);
  const act = (id: string, action: string) => {
    fetch(`${XG_DOT_BASE}/v1/dot/change-action`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, action }),
    }).then(load).catch(() => {});
  };
  const s = ov?.sim ?? {};
  const v = s.verdicts ?? {};
  return (
    <div className="rounded-lg border border-white/10 p-3">
      <div className="flex items-center justify-between">
        <div className="text-sm font-medium">经验账（change-log）</div>
        <span className="rounded bg-white/10 px-2 py-0.5 text-[11px]">
          共 {s.total ?? 0} · 待回填 {s.pending_backfill ?? 0}
        </span>
      </div>
      <div className="mt-2 space-y-1 text-xs opacity-70">
        <div>win {v.win ?? 0} · lose {v.lose ?? 0} · inconclusive {v.inconclusive ?? 0}</div>
        <div>事件 {Object.keys(s.events ?? {}).length} 类 · 车道 {Object.keys(s.lanes ?? {}).join(" / ") || "—"}</div>
        {list.slice(0, 4).map((c: any) => (
          <div key={c.id} className="flex items-center justify-between gap-2 rounded bg-white/5 px-2 py-1">
            <span className="truncate" title={c.title}>{c.title || c.id}</span>
            <span className="flex shrink-0 gap-1">
              <button className="rounded bg-emerald-500/20 px-1.5" onClick={() => act(c.id, "approve")}>批准</button>
              <button className="rounded bg-red-500/20 px-1.5" onClick={() => act(c.id, "rollback")}>回滚</button>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function HumanQueueCard() {
  const [d, setD] = useState<any>(null);
  useEffect(() => {
    fetch(`${XG_DOT_BASE}/v1/dot/human-queue`, { cache: 'no-store' })
      .then((r) => r.json()).then(setD).catch(() => setD({ ok: false, n: 0, items: [] }));
  }, []);
  const items = d?.items ?? [];
  const counts = d?.counts ?? {};
  const label: Record<string, string> = {
    gate_ignore: 'GATE',
    ticket: '票',
    waiting_answer: '待答',
    assignment_recovered: '恢复',
  };
  return (
    <div className="rounded-lg border border-white/10 p-3">
      <div className="flex items-center justify-between">
        <div className="text-sm font-medium">待人处理</div>
        <span className="rounded bg-white/10 px-2 py-0.5 text-[11px]">{d?.n ?? 0} 条</span>
      </div>
      <div className="mt-1 text-[11px] text-foreground-muted">
        gate {counts.gate_ignore ?? 0} · 票 {counts.ticket ?? 0} · 待答 {counts.waiting_answer ?? 0} · 恢复 {counts.assignment_recovered ?? 0}
      </div>
      <div className="mt-2 space-y-1 text-xs opacity-80">
        {items.slice(0, 8).map((x: any, i: number) => (
          <div key={i} className="flex gap-2">
            <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[10px]">{label[x.type] ?? x.type}</span>
            <span className="min-w-0 flex-1 truncate" title={`${x.title || ''} · ${x.reason || ''}`}>{x.title || x.id}</span>
            <span className="shrink-0 text-[10px] text-foreground-muted">{x.state || ''}</span>
          </div>
        ))}
        {items.length === 0 && <div>暂无（无 gate-ignore / 无 pending / 无待答 / 无恢复）</div>}
      </div>
    </div>
  );
}

function AttentionIndexCard() {
  const [d, setD] = useState<any>(null);
  useEffect(() => {
    fetch(`${XG_DOT_BASE}/v1/dot/attention-index`)
      .then((r) => r.json()).then(setD).catch(() => setD({ ok: false }));
  }, []);
  const items = d?.items ?? [];
  return (
    <div className="rounded-lg border border-white/10 p-3">
      <div className="flex items-center justify-between">
        <div className="text-sm font-medium">注意力（谁在等我）</div>
        <span className="rounded bg-white/10 px-2 py-0.5 text-[11px]">{d?.n ?? 0} 条</span>
      </div>
      <div className="mt-2 space-y-1 text-xs opacity-70">
        {items.slice(0, 6).map((x: string, i: number) => (<div key={i}>{x}</div>))}
        {items.length === 0 && <div>暂无（无 blocked / 无告警 / 无待回填）</div>}
      </div>
    </div>
  );
}

function DotAlwaysOnCard() {
  const [health, setHealth] = useState<any>(null);
  const [attn, setAttn] = useState<any>(null);
  const [timers, setTimers] = useState<any>(null);
  const [ov, setOv] = useState<any>(null);
  useEffect(() => {
    const get = (u: string, set: (v: any) => void) =>
      fetch(u).then((r) => r.json()).then(set).catch(() => set({ ok: false }));
    get(`${XG_DOT_BASE}/v1/dot/health`, setHealth);
    get(`${XG_DOT_BASE}/v1/dot/outbox-attention`, setAttn);
    get(`${XG_DOT_BASE}/v1/dot/timers`, setTimers);
    get(`${XG_DOT_BASE}/v1/dot/overview`, setOv);
  }, []);
  const bad = Number(health?.fail ?? 0);
  return (
    <div className="rounded-lg border border-white/10 p-3">
      <div className="flex items-center justify-between">
        <div className="text-sm font-medium">Dot 常驻</div>
        <span className="rounded bg-white/10 px-2 py-0.5 text-[11px]">
          体检 {bad === 0 ? "全通" : bad + " FAIL"} · 等 {attn?.waiting ?? 0} · 超期 {attn?.overdue ?? 0}
        </span>
      </div>
      <div className="mt-2 space-y-1 text-xs opacity-70">
        <div>端口 {ov?.ports?.up ?? 0}/{ov?.ports?.total ?? 6} · 版本 {ov?.version || "—"} · 定时器 {timers?.n ?? 0}/{timers?.due ?? 0}</div>
        <div>本体 M1 {ov?.ontology?.M1?.declared ?? "—"} · M2 {ov?.ontology?.M2?.declared ?? "—"} · M3 {ov?.ontology?.M3?.declared ?? "—"} · M5 {ov?.ontology?.M5?.declared ?? "—"} · M6 {ov?.ontology?.M6?.declared ?? "—"} · M7 {ov?.ontology?.M7?.wired ?? "—"}/{ov?.ontology?.M7?.declared ?? "—"}（接线/声明）</div>
        <div>L0.6 触点 {ov?.l06?.hit_7d ?? 0}/{ov?.l06?.total ?? "—"} 有命中 · 7天调用 {ov?.l06?.calls_7d ?? 0} 次</div>
        <div>车道 直答 {ov?.lanes?.["直答"] ?? 0} · 执行 {ov?.lanes?.["执行"] ?? 0} · 分流 {ov?.lanes?.["前置分流"] ?? 0} · D1 {ov?.lanes?.D1 ?? 0} · 错误 {ov?.errors ?? 0}</div>
        <div>体检 FAIL {attn?.health_fail ?? 0} 条{health?.last ? " · " + health.last : ""}</div>
      </div>
    </div>
  );
}

/** [XG-CUSTOM 2026-11-21] emdash workspace 账：大仓/小仓/孤儿/绑定/根仓；只读，不写 registry。 */
function WorkspaceCard() {
  const [d, setD] = useState<WorkspaceStatus | null>(null);
  useEffect(() => {
    const load = () =>
      fetch(`${XG_DOT_BASE}/v1/dot/workspace`, { cache: "no-store" })
        .then((r) => r.json())
        .then(setD)
        .catch(() => setD({ ok: false }));
    void load();
    const h = window.setInterval(load, 30000);
    return () => window.clearInterval(h);
  }, []);
  if (!d) return null;
  const c = d.counts || {};
  const r = d.refs || {};
  const bad = Number(d.orphan || 0) + Number(r.tasks_bad || 0) + Number(r.projects_bad || 0);
  const base = (p?: string) => String(p || "").split("/").filter(Boolean).pop() || "—";
  return (
    <div className="rounded-lg border border-white/10 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-medium">Workspace 账</div>
        <span className="rounded bg-white/10 px-2 py-0.5 text-[11px]">
          {c.repository ?? 0} 大仓 · {c.worktree ?? 0} 小仓 · {bad === 0 ? "无孤儿" : bad + " 处异常"}
        </span>
      </div>
      <div className="mt-2 space-y-1 text-xs opacity-70">
        <div>引用：tasks {r.tasks_total ?? 0} / bad {r.tasks_bad ?? 0} · projects {r.projects_total ?? 0} / bad {r.projects_bad ?? 0}</div>
        <div>PilotDeck 根仓：{d.pilotdeck?.registered ? "已注册" : "未注册"} · {d.pilotdeck?.id?.slice(0, 8) ?? "—"}</div>
        <div>派工绑定：{d.assignments?.bound ?? 0} / {d.assignments?.total ?? 0}</div>
        {(d.recent || []).slice(0, 3).map((x) => (
          <div key={x.id} className="truncate">{base(x.path)}</div>
        ))}
        {!d.ok && <div className="text-foreground-danger">读不到 workspace 账：{String((d as any).error || "接口不通")}</div>}
      </div>
    </div>
  );
}

/** [XG 2026-11-24] PilotDeck 官方 Dream：只读 status，不触发 dream。 */
function PdDreamCard() {
  const [d, setD] = useState<PdDreamStatus | null>(null);
  useEffect(() => {
    const load = () =>
      fetch(`${XG_DOT_BASE}/v1/dot/pd-dream`, { cache: "no-store" })
        .then((r) => r.json())
        .then(setD)
        .catch(() => setD({ ok: false }));
    void load();
    const h = window.setInterval(load, 60000);
    return () => window.clearInterval(h);
  }, []);
  if (!d) return null;
  return (
    <div className="rounded-lg border border-white/10 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-medium">PilotDeck Dream</div>
        <span className="rounded bg-white/10 px-2 py-0.5 text-[11px]">
          {d.last_dream_status || "—"} · {d.dream_traces ?? 0} traces
        </span>
      </div>
      <div className="mt-2 space-y-1 text-xs opacity-70">
        <div>最近：{d.last_dream_at ? new Date(d.last_dream_at).toLocaleString() : "—"} · {d.official || "EdgeClawMemoryService"}</div>
        <div>调度：{d.schedule || "03:35 统一夜班"} · 上次 {d.unified ? (d.unified.partial ? "partial" : d.unified.ok ? "ok" : "FAILED") : "—"}</div>
        <div>记忆：project {d.project_memory ?? 0} · feedback {d.feedback_memory ?? 0}</div>
        <div className="truncate">{d.last_dream_summary || "—"}</div>
        {!d.ok && <div className="text-foreground-danger">读不到 Dream 状态：{String(d.error || "接口不通")}</div>}
      </div>
    </div>
  );
}

/** [XG 2026-11-24] PilotDeck 官方权限闸门 shadow：只记录 allow/ask/deny，不拦工具。 */
function PdPermissionCard() {
  const [d, setD] = useState<PdPermissionStatus | null>(null);
  useEffect(() => {
    const load = () =>
      fetch(`${XG_DOT_BASE}/v1/dot/pd-permission?limit=8`, { cache: "no-store" })
        .then((r) => r.json())
        .then(setD)
        .catch(() => setD({ ok: false }));
    void load();
    const h = window.setInterval(load, 30000);
    return () => window.clearInterval(h);
  }, []);
  if (!d) return null;
  const c = d.decisions || {};
  const total = Number(d.total || 0);
  return (
    <div className="rounded-lg border border-white/10 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-medium">PilotDeck 权限闸门</div>
        <span className="rounded bg-white/10 px-2 py-0.5 text-[11px]">
          shadow · 只看不拦 · {total} 条
        </span>
      </div>
      <div className="mt-2 space-y-1 text-xs opacity-70">
        <div>
          官方判定：allow {c.allow ?? 0} · ask {c.ask ?? 0} · deny {c.deny ?? 0}
          {c.error ? ` · error ${c.error}` : ""}
        </div>
        <div>最近：{d.last_at || "—"} · 来源 {d.official || "PilotDeck PermissionRuntime"}</div>
        {(d.recent || []).slice(0, 4).map((x, i) => (
          <div key={`${x.ts || ""}-${i}`} className="flex items-center justify-between gap-2">
            <span className="truncate">{x.tool || "—"} → {x.pd_tool || "—"}</span>
            <span className={x.decision === "deny" ? "text-foreground-danger" : x.decision === "ask" ? "text-foreground-warning" : "text-foreground-success"}>
              {x.decision || "—"}
            </span>
          </div>
        ))}
        {!total && <div className="opacity-50">还没有 shadow 记录：跑一次 bash/write/edit 后出现</div>}
        {!d.ok && <div className="text-foreground-danger">读不到权限账：{String(d.error || "接口不通")}</div>}
      </div>
    </div>
  );
}

function TaskDispatchCard() {
  const [d, setD] = useState<any>(null);
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [fanout, setFanout] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [ptBusy, setPtBusy] = useState(false);
  const [ptMsg, setPtMsg] = useState('');
  const [ptDetail, setPtDetail] = useState<any>(null);
  const load = async () => {
    try {
      const r = await fetch(`${XG_DOT_BASE}/v1/dot/tasks`, { cache: 'no-store' });
      if (r.ok) setD(await r.json());
    } catch { /* 8900 不通不影响其它卡 */ }
  };
  useEffect(() => {
    void load();
    const h = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(h);
  }, []);
  const submit = async () => {
    setBusy(true); setMsg('');
    try {
      const r = await fetch(`${XG_DOT_BASE}/v1/dot/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: title.trim(), prompt: prompt.trim(), role: 'worker', fanout }),
      });
      const j = await r.json();
      if (j.ok) { setTitle(''); setPrompt(''); setMsg(`已接收 ${j.id}`); void load(); }
      else setMsg(j.why || '发任务失败');
    } catch (e) { setMsg(String(e)); }
    setBusy(false);
  };
  const ptAction = async (body: any) => {
    setPtBusy(true); setPtMsg('');
    try {
      const r = await fetch(`${XG_DOT_BASE}/v1/dot/pi-tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const j = await r.json();
      if (j.ok) { setPtMsg(body.action === 'config' ? 'autoCascade shadow 已保存' : `已接收 ${(j.accepted || []).map((x: any) => '#' + x.id).join(', ') || ''}`); void load(); }
      else setPtMsg(j.why || '操作失败');
      return j;
    } catch (e) { setPtMsg(String(e)); return null; }
    finally { setPtBusy(false); }
  };
  const ptShow = async (id: string) => {
    const j = await ptAction({ action: 'detail', id });
    if (j?.ok) setPtDetail(j.task);
  };
  const rows = (d?.items ?? []).slice(0, 8);
  const pt = d?.pi_tasks;
  const ptRows = (pt?.tasks ?? []).slice(0, 12);
  return (
    <div className="mt-4 rounded-lg border border-border-subtle p-3">
      <div className="flex flex-wrap items-center gap-2">
        <MicroLabel>任务 · Dot</MicroLabel>
        <Badge tone={d?.restart_request ? 'warning' : 'neutral'} variant="outline">
          {d?.restart_request ? '等待宿主重启 8086' : '8086 无重启请求'}
        </Badge>
        <span className="text-[11px] text-foreground-muted">
          任务 {d?.tasks ?? 0} · 待批 {d?.pending ?? 0} · 被拒 {d?.denied ?? 0}
        </span>
        <Badge tone={pt?.n ? 'neutral' : 'neutral'} variant="outline">
          pi-tasks {pt?.done ?? 0}/{pt?.n ?? 0}
        </Badge>
        <span className="ml-auto text-[11px] text-foreground-muted">M7 QY-TASK-TREE</span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" disabled={ptBusy || !(pt?.unblocked || []).length}
          onClick={() => void ptAction({ action: 'execute' })}>
          执行未阻塞层 {pt?.unblocked?.length ? `(${pt.unblocked.length})` : ''}
        </Button>
        <label className="flex items-center gap-1 text-[11px] text-foreground-muted">
          <input type="checkbox" checked={!!pt?.autoCascade} disabled={ptBusy}
            onChange={(e) => void ptAction({ action: 'config', autoCascade: e.target.checked, mode: 'shadow' })} />
          autoCascade（shadow，不自动开）
        </label>
        <span className="text-[11px] text-foreground-muted">{ptMsg || '只执行未阻塞的 pending；失败回 pending'}</span>
      </div>
      <div className="mt-2 grid gap-2 sm:grid-cols-[1fr,auto]">
        <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="任务标题（如：审 Dot OPS 前 30 行）" className="h-7 text-xs" />
        <label className="flex items-center gap-1 text-[11px] text-foreground-muted">
          <input type="checkbox" checked={fanout} onChange={(e) => setFanout(e.target.checked)} />
          fanout（父 worker 可派子代理）
        </label>
      </div>
      <textarea
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        placeholder="任务正文 / 判据；fanout 时写清 scout/reviewer 要做什么"
        className="mt-2 min-h-16 w-full rounded-md border border-border-subtle bg-surface px-2 py-1.5 text-xs outline-none focus:border-border-strong"
      />
      <div className="mt-2 flex items-center gap-2">
        <Button size="sm" variant="secondary" disabled={busy || !title.trim() || !prompt.trim()} onClick={() => void submit()}>
          {busy ? '派发中…' : '发任务'}
        </Button>
        <span className="text-[11px] text-foreground-muted">{msg || '走 8900 /v1/dot/tasks；后台跑，不阻塞界面'}</span>
      </div>
      <div className="mt-2 space-y-1 text-xs">
        {rows.map((t: any) => (
          <div key={t.id} className="flex items-center justify-between gap-2 border-t border-border-subtle pt-1">
            <span className="min-w-0 truncate">
              <span className="text-foreground-muted">{t.source === 'task' ? '任务' : t.source === 'proact' ? '主动' : '派单'}</span>{' '}
              {t.title || t.id}
              {t.fanout ? ' · fanout' : ''}
            </span>
            <Badge tone={t.status === 'done' ? 'success' : t.status === 'denied' || t.status === 'failed' ? 'warning' : 'neutral'} variant="outline">
              {t.status || '—'}
            </Badge>
          </div>
        ))}
        {!rows.length && <div className="opacity-50">还没有任务；上面发一条会走 Dot handoff。</div>}
      </div>
      {!!ptRows.length && (
        <div className="mt-3 border-t border-border-subtle pt-2">
          <div className="mb-1 flex items-center gap-2 text-[11px] text-foreground-muted">
            <MicroLabel>任务树 · pi-tasks</MicroLabel>
            <span className="truncate opacity-70">{pt?.path || ''}</span>
          </div>
          <div className="space-y-1 text-xs">
            {ptRows.map((t: any) => (
              <div key={t.id} className="flex items-center justify-between gap-2 cursor-pointer hover:opacity-80"
                onClick={() => void ptShow(String(t.id))}>
                <span className="min-w-0 truncate">
                  <span className="text-foreground-muted">#{t.id}</span>{' '}
                  {t.subject || '—'}
                  {t.role ? ` · ${t.role}` : ''}
                  {t.blockedBy?.length ? ` · blocked by ${t.blockedBy.map((x: any) => `#${x}`).join(',')}` : ''}
                </span>
                <Badge tone={t.status === 'completed' ? 'success' : t.status === 'in_progress' ? 'warning' : 'neutral'} variant="outline">
                  {t.status || '—'}
                </Badge>
              </div>
            ))}
          </div>
          {ptDetail && (
            <div className="mt-2 rounded-md border border-border-subtle p-2 text-[11px] text-foreground-muted">
              <div className="flex items-center justify-between gap-2">
                <strong>#{ptDetail.id} {ptDetail.subject}</strong>
                <button className="underline" onClick={() => setPtDetail(null)}>关闭</button>
              </div>
              <div className="mt-1 whitespace-pre-wrap">{ptDetail.description || '（无描述）'}</div>
              <div className="mt-1">blockedBy {JSON.stringify(ptDetail.blockedBy || [])} · blocks {JSON.stringify(ptDetail.blocks || [])}</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function M7QueriesCard() {
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    fetch(`${XG_DOT_BASE}/v1/dot/m7`)
      .then((r) => r.json())
      .then(setData)
      .catch(() => setData({ ok: false }));
  }, []);
  const qs = data?.queries ?? [];
  const used = qs.filter((q: any) => (q.calls ?? 0) > 0).length;
  return (
    <div className="rounded-lg border border-white/10 p-3">
      <div className="flex items-center justify-between">
        <div className="text-sm font-medium">M7 查询层</div>
        <span className="rounded bg-white/10 px-2 py-0.5 text-[11px]">
          {data?.implemented ?? 0}/{data?.total ?? 0} 可执行 · {used} 被调用
        </span>
      </div>
      <div className="mt-2 space-y-1 text-xs">
        {qs.slice(0, 6).map((q: any) => (
          <div key={q.id} className="flex items-center justify-between gap-2">
            <span className={q.implemented ? "" : "opacity-40"}>{q.name}</span>
            <span className="opacity-60">{q.calls ?? 0} 次</span>
          </div>
        ))}
        {!qs.length && <div className="opacity-50">没有读到 M7（8900 未启动或接口报错）</div>}
      </div>
    </div>
  );
}

/** [XG 2026-11-20] 今日 OPS 变更：只报告"改没改过"，要不要重画由你点。 */
function OpsTodayCard() {
  const [d, setD] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    try {
      const r = await fetch(`${XG_DOT_BASE}/v1/dot/opsstatus`, { cache: 'no-store' });
      if (r.ok) setD(await r.json());
    } catch { /* 不通就不显示 */ }
  };
  useEffect(() => { void load(); const h = window.setInterval(() => void load(), 60000); return () => window.clearInterval(h); }, []);
  if (!d?.ok) return null;
  const today = d.today ?? [];
  const redraw = async () => {
    setBusy(true);
    try { await fetch(`${XG_DOT_BASE}/v1/dot/opsredraw`, { cache: 'no-store' }); } catch { /* 忽略 */ }
    window.setTimeout(() => { setBusy(false); void load(); }, 4000);
  };
  return (
    <div className="mt-4 rounded-lg border border-border-subtle p-3">
      <div className="flex flex-wrap items-center gap-2">
        <MicroLabel>今日 OPS</MicroLabel>
        <Badge tone={today.length ? 'warning' : 'success'} variant="outline">
          {today.length ? `改过 ${today.length} 份` : '没改过'}
        </Badge>
        {today.length > 0 && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void redraw()}>
            {busy ? '重画中…' : '重画 OPS 图'}
          </Button>
        )}
        <span className="text-xs text-foreground-muted">
          {d.last_scan ? `上次扫描 ${new Date(d.last_scan * 1000).toLocaleTimeString()}` : '还没扫过'}
        </span>
      </div>
      <div className="mt-1 text-[11px] text-foreground-muted">
        {today.slice(0, 4).join(' · ') || '今天没动过 OPS'}
        {d.need_draw ? ' · 建议重画' : ''}
      </div>
    </div>
  );
}

/** [XG 2026-11-20] 中控台里的总管摘要：只读 /v1/dot/board；完整看板在 /v1/dot/board.html。 */
function MasterBoardStrip() {
  const [b, setB] = useState<MasterBrief | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await fetch(`${XG_DOT_BASE}/v1/dot/board`, { cache: 'no-store' });
      if (r.ok) setB(await r.json());
    } catch { /* 看板不通不影响主面板 */ }
  }, []);
  useEffect(() => {
    void load();
    const h = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(h);
  }, [load]);
  if (!b?.ok) return null;
  const c = b.counts ?? {};
  const p = b.patrol ?? {};
  const paused = Boolean(b.paused?.paused);
  const tone = paused || p.state === 'stale' ? 'warning' : 'success';
  return (
    <div className="mt-4 rounded-lg border border-border-subtle p-3">
      <div className="flex flex-wrap items-center gap-2">
        <MicroLabel>总管看板</MicroLabel>
        <Badge tone={tone} variant="outline">{paused ? '已暂停' : '在岗'}</Badge>
        <span className="text-xs text-foreground-muted">
          等你定 {c.ask ?? 0} · 进行 {c.working ?? 0} · 停滞 {c.stale ?? 0} · 受阻 {c.blocked ?? 0} · 结束 {c.done ?? 0} · 本体 {b.ontology?.grounded ?? 0}/{b.ontology?.total ?? 0} · {b.ontology?.reportable ? '报得准' : '本体有缺口'}
        </span>
        <Button size="sm" variant="ghost" onClick={() => window.open(`${XG_DOT_BASE}/v1/dot/board.html`, '_blank')}>
          打开完整看板
        </Button>
      </div>
      <div className="mt-1 text-[11px] text-foreground-muted">
        巡检 {PATROL_LABEL[p.state ?? 'unknown'] ?? p.state} · {p.age_s == null ? '—' : `${p.age_s}s`} 前
        {paused && b.paused?.reason ? ` · 暂停原因：${b.paused.reason}` : ''}
        {b.schedule?.next_in_s ? ` · 6h 保底 ${Math.round(b.schedule.next_in_s / 60)} 分钟后` : ''}
      </div>
      {p.woke && (p.changes ?? []).length > 0 ? (
        <div className="mt-1 text-[11px] text-foreground-muted">这次发现：{(p.changes ?? []).slice(0, 3).join(' / ')}</div>
      ) : null}
    </div>
  );
}

/** [XG-CUSTOM 2026-11-18] 待决卡面板：卡是数据，控件按 kind/field.type 分派（原生 Button/Input）。 */
function CardsPanel() {
  const [cards, setCards] = useState<DecCard[]>([]);
  const [vals, setVals] = useState<Record<string, Record<string, string>>>({});
  const load = useCallback(async () => {
    try {
      const r = await fetch(`${XG_DOT_BASE}/v1/dot/cards?status=pending`, { cache: 'no-store' });
      const d = await r.json();
      setCards(Array.isArray(d?.cards) ? d.cards : []);
    } catch { /* 网络抖动：保留上一次的卡 */ }
  }, []);
  useEffect(() => {
    void load();
    const h = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(h);
  }, [load]);
  const decide = async (id: string, key: string, data?: Record<string, string>) => {
    const tail = data ? `data=${encodeURIComponent(JSON.stringify(data))}` : `key=${encodeURIComponent(key)}`;
    try { await fetch(`${XG_DOT_BASE}/v1/dot/cards/decide?id=${encodeURIComponent(id)}&${tail}`); } catch { /* 失败就留在面板上 */ }
    void load();
  };
  const setField = (id: string, name: string, v: string) =>
    setVals((prev) => ({ ...prev, [id]: { ...(prev[id] || {}), [name]: v } }));
  if (!cards.length) return null;
  return (
    <div className="space-y-3">
      <MicroLabel>待决卡 {cards.length}</MicroLabel>
      {cards.map((c) => (
        <div key={c.id} className="space-y-2 rounded-md border border-border p-3">
          <div className="text-xs text-foreground-muted">{c.touchpoint || '—'} · {c.kind || 'clarify'}</div>
          <div className="text-sm">{c.question}</div>
          {c.fields && c.fields.length > 0 ? (
            <div className="space-y-2">
              {c.fields.map((f) => (
                <div key={f.name} className="flex items-center gap-2">
                  <span className="w-24 shrink-0 text-xs text-foreground-muted">{f.label || f.name}</span>
                  {f.type === 'select' ? (
                    <select
                      className="rounded-md border border-border bg-background px-2 py-1 text-sm"
                      value={vals[c.id]?.[f.name] || ''}
                      onChange={(e) => setField(c.id, f.name, e.target.value)}
                    >
                      <option value="">请选择</option>
                      {(f.options || []).map((o) => <option key={o} value={o}>{o}</option>)}
                    </select>
                  ) : (
                    <Input
                      value={vals[c.id]?.[f.name] || ''}
                      placeholder={f.placeholder || ''}
                      onChange={(e) => setField(c.id, f.name, e.target.value)}
                    />
                  )}
                </div>
              ))}
              <Button onClick={() => void decide(c.id, '', vals[c.id] || {})}>提交</Button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {(c.options || []).map((o) => (
                <Button key={o.key} onClick={() => void decide(c.id, o.key)}>{o.label}</Button>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export const xgConsoleViewRuntime = defineViewRuntime(xgConsoleViewDef, {
  slots: { wrap: ({ children }) => <>{children}</>, main: XgConsoleMainPanel },
});


/** [XG 2026-11-18] 系统图面板：读标准产物 scene.json（唯一真源）。
 *  只展示四带与节点/边数；点「打开 3D」用系统默认浏览器看 docs/系统图 的 html。 */
function GraphPanel() {
  const [g, setG] = useState<{ nodes?: number; links?: number; layers?: { z: number; name: string }[] } | null>(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch(`${XG_DOT_BASE}/v1/dot/graph`, { cache: 'no-store' });
        const d = await r.json();
        if (alive) setG({ nodes: (d.nodes || []).length, links: (d.links || []).length, layers: d.layers || [] });
      } catch {
        if (alive) setG(null);
      }
    };
    void load();
    const h = window.setInterval(() => void load(), 15000);
    return () => { alive = false; window.clearInterval(h); };
  }, []);
  return (
    <div className="space-y-2 text-sm">
      <MicroLabel>系统图（scene.json · 唯一产物）</MicroLabel>
      {!g ? (
        <div className="text-xs opacity-60">读不到 /v1/dot/graph</div>
      ) : (
        <div className="space-y-1">
          <div className="flex gap-2">
            <Badge>{g.nodes ?? 0} 节点</Badge>
            <Badge>{g.links ?? 0} 边</Badge>
            <Badge>{(g.layers || []).length} 带</Badge>
          </div>
          {(g.layers || []).map((l) => (
            <div key={l.z} className="text-xs opacity-70">z{l.z} · {l.name}</div>
          ))}
        </div>
      )}
    </div>
  );
}
