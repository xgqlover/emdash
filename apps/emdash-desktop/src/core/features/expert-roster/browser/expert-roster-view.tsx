// [XG-CUSTOM] 专家总览视图（见 emdash/CUSTOMIZATIONS.md）
// 侧边栏「专家总览」→ Pi 树 81 个身份按 kind 分组，带主题数/待接/已接，没活的置灰折叠。
// 数据走 host 桥接 → python3 expert_roster.py roster（hostAwareSpawn，Windows 远程也通）。
import { PageLayout } from '@emdash/ui/react/patterns';
import { Badge, Button, toast } from '@emdash/ui/react/primitives';
import { ChevronDown, ChevronRight, RefreshCw, Users } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type {
  ExpertRosterEntry,
  ExpertRosterResult,
} from '@core/primitives/desktop-host/api/host-contract';
import { expertRoster } from '@core/primitives/desktop-host/browser/host-client';
import { cn } from '@core/primitives/styling/browser/cn';
import { defineViewRuntime } from '@core/primitives/views/react';
import { expertRosterViewDef } from '../contributions/views';

const KIND_LABEL: Record<string, string> = {
  main: '大仓 · bot workspace',
  sub: '小仓 · 任务 worktree',
  role: '通用角色（项我小仓）',
  expert: '专家池',
  other: '未归类',
};

// [XG 2026-11-25] 分仓面板（PilotDeck 口径）：先看仓，再看人。
//   大仓 = 每个 bot 一个 workspace（bots/<bot>/，live_compact 在里面）
//   小仓 = 每个任务一个 worktree（.bot-worktrees/<slug>/<expert>，用完即弃）
function RepoPanels({ repos }: { repos?: ExpertRosterResult['repos'] }) {
  const [open, setOpen] = useState<Record<string, boolean>>({ ws: true, wt: true });
  if (!repos) return null;
  const Block = ({
    k,
    title,
    hint,
    n,
    rows,
  }: {
    k: string;
    title: string;
    hint: string;
    n: number;
    rows: { key: string; left: string; right: string; mono?: boolean }[];
  }) => (
    <div className="space-y-2">
      <button
        type="button"
        className="flex w-full items-center gap-2 text-left text-sm font-medium"
        onClick={() => setOpen((o) => ({ ...o, [k]: !(o[k] ?? true) }))}
      >
        {open[k] === false ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
        {title}
        <span className="text-xs text-foreground-muted">{n} 个 · {hint}</span>
      </button>
      {open[k] !== false && (
        <div className="space-y-1">
          {rows.map((r) => (
            <div
              key={r.key}
              className="flex items-center gap-3 rounded-md border border-border-subtle px-3 py-2"
            >
              <span className="min-w-0 flex-1 truncate text-sm">{r.left}</span>
              <span className={cn('shrink-0 truncate text-xs text-foreground-muted', r.mono !== false && 'font-mono')}>
                {r.right}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
  return (
    <div className="space-y-3 rounded-md border border-border-subtle p-3">
      <Block
        k="ws"
        title="分仓 · 大仓"
        hint={`每个 bot 一个 workspace · live_compact ${repos.workspaces.filter((w) => w.live).length}/${repos.counts.workspaces}`}
        n={repos.counts.workspaces}
        rows={repos.workspaces.map((w) => ({
          key: w.id,
          left: w.id + ' · ' + (w.live
            ? `live_compact ${w.live_files ?? 0}${w.cabins ? ` +${w.cabins} 舱` : ''}`
            : '缺 live_compact'),
          right: w.path,
        }))}
      />
      <Block
        k="wt"
        title="分仓 · 小仓"
        hint="每个任务一个 worktree，用完即弃"
        n={repos.counts.worktrees}
        rows={repos.worktrees.map((w) => ({
          key: `${w.bot}|${w.expert}|${w.task}`,
          left: `${w.bot} / ${w.expert} / ${w.task}`,
          right: w.path,
        }))}
      />
    </div>
  );
}

function relTime(ts: number): string {
  if (!ts) return '—';
  const diff = Math.floor(Date.now() / 1000) - ts;
  if (diff < 3600) return `${Math.max(1, Math.floor(diff / 60))} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return `${Math.floor(diff / 86400)} 天前`;
}

// [XG 2026-11-26] 小方块卡片：一个专家一格（名字 + slug + 负载 + 时间）
function ExpertCard({ item }: { item: ExpertRosterEntry }) {
  const idle = item.topics === 0;
  return (
    <div
      className={cn(
        'flex min-h-[86px] flex-col justify-between rounded-md border border-border-subtle p-3 transition-colors hover:bg-background-subtle',
        idle && 'opacity-55'
      )}
    >
      <div className="min-w-0">
        <div className="truncate text-sm font-medium" title={item.name}>
          {item.name}
        </div>
        <div className="mt-0.5 truncate font-mono text-[11px] text-foreground-muted" title={item.id}>
          {item.id}
        </div>
      </div>
      <div className="mt-2 flex items-center gap-1">
        {item.pending > 0 && (
          <Badge variant="soft" tone="info">
            待接 {item.pending}
          </Badge>
        )}
        {item.accepted > 0 && (
          <Badge variant="soft" tone="success">
            已接 {item.accepted}
          </Badge>
        )}
        {item.topics === 0 && <span className="text-[11px] text-foreground-muted">无主题</span>}
        <span className="ml-auto shrink-0 text-[11px] text-foreground-muted">
          {relTime(item.lastActive)}
        </span>
      </div>
    </div>
  );
}

// [XG 2026-11-26] 一个 bot 一节：标题行（bot 名 + 专家数）+ 专家小方块网格
function BotSection({ bot, experts }: { bot: ExpertRosterEntry; experts: ExpertRosterEntry[] }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="space-y-2">
      <button
        type="button"
        className="flex w-full items-center gap-2 text-left"
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        <span className="text-sm font-medium">{bot.name}</span>
        <span className="font-mono text-xs text-foreground-muted">{bot.id}</span>
        <span className="text-xs text-foreground-muted">{experts.length} 个专家</span>
        <span className="ml-auto flex items-center gap-1">
          {bot.pending > 0 && (
            <Badge variant="soft" tone="info">
              待接 {bot.pending}
            </Badge>
          )}
          {bot.accepted > 0 && (
            <Badge variant="soft" tone="success">
              已接 {bot.accepted}
            </Badge>
          )}
        </span>
      </button>
      {open && (
        <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-4">
          {experts.map((e) => (
            <ExpertCard key={e.id} item={e} />
          ))}
          {experts.length === 0 && (
            <div className="col-span-full rounded-md border border-dashed border-border-subtle px-3 py-2 text-xs text-foreground-muted">
              这个 bot 还没有登记专家
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ExpertRosterMainPanel() {
  const [data, setData] = useState<ExpertRosterResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ role: true, expert: true });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = (await expertRoster()) as ExpertRosterResult;
      setData(r);
    } catch (e) {
      toast.error('读取专家名册失败', { description: String(e) });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const totals = data?.totals;
  return (
    <PageLayout className="h-full">
      <PageLayout.Header
        title="专家总览"
        description={
          totals
            ? `${totals.identities} 个身份 · ${totals.identitiesWithWork} 个有主题 · 共 ${totals.topics} 条（待接 ${totals.pending} / 已接 ${totals.accepted}）`
            : 'Pi 树全量身份与负载'
        }
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
            刷新
          </Button>
        }
      />
      <PageLayout.Content className="space-y-4 overflow-auto p-4">
        {data?.registryError && (
          <div className="rounded-md border border-border-danger bg-background-danger px-3 py-2 text-sm text-foreground-danger">
            suagent_registry 未加载：{data.registryError}
          </div>
        )}
        {!data && (
          <div className="flex items-center gap-2 text-sm text-foreground-muted">
            <Users className="size-4" />
            {loading ? '读取中…' : '暂无数据'}
          </div>
        )}
        {(() => {
          const all = (data?.groups ?? []).flatMap((g) =>
            g.kind === 'main' || g.kind === 'sub' ? g.items : []
          );
          const mains = all.filter((i) => i.kind === 'main');
          const subs = all.filter((i) => i.kind === 'sub');
          return (
            <div className="space-y-5">
              {mains.map((b) => (
                <BotSection key={b.id} bot={b} experts={subs.filter((s) => s.parent === b.id)} />
              ))}
            </div>
          );
        })()}
        <RepoPanels repos={data?.repos} />
        {(data?.groups ?? []).map((g) => {
          if (g.kind === 'main' || g.kind === 'sub') return null;
          const isCollapsed = collapsed[g.kind] ?? false;
          return (
            <div key={g.kind} className="space-y-2">
              <button
                type="button"
                className="flex w-full items-center gap-2 text-left text-sm font-medium"
                onClick={() => setCollapsed((c) => ({ ...c, [g.kind]: !isCollapsed }))}
              >
                {isCollapsed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
                {KIND_LABEL[g.kind] ?? g.kind}
                <span className="text-xs text-foreground-muted">{g.items.length} 个</span>
              </button>
              {!isCollapsed && (
                <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-4">
                  {g.items.map((it) => (
                    <ExpertCard key={it.id} item={it} />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </PageLayout.Content>
    </PageLayout>
  );
}

export const expertRosterViewRuntime = defineViewRuntime(expertRosterViewDef, {
  slots: { wrap: ({ children }) => <>{children}</>, main: ExpertRosterMainPanel },
});
