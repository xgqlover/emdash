// [XG-CUSTOM 2026-11-27] dsh 归档只读索引（DeepSeek 是 stateless，界面历史拉不回来时用它查原文）。
//
// 数据源：host 上的 `~/.dsh/compaction-spine/shadow/<psi>/cut-<毫秒>-<hash>.txt`
//   · psi            = 会话外壳 id（一个目录一段会话）
//   · cut-<毫秒>     = 压缩片段的生成时刻（文件名自带，天然可排序，不必读 mtime）
// 只读、不写、不缓存副本；通过现有 host 文件通道 `files.fs.readText` 取内容。
import { makeAutoObservable, runInAction } from 'mobx';

export const XG_SPINE_ROOT = '~/.dsh/compaction-spine/shadow';

export type SpineCut = {
  psi: string;
  path: string;
  at: number;
  bytes: number;
  chars: number;
  head: string;
};

export type SpineSession = {
  psi: string;
  cuts: SpineCut[];
  latestAt: number;
  totalChars: number;
};

type ReadTextFn = (input: { path: string; options?: { maxBytes?: number } }) => Promise<
  { success: true; data: { content: string; truncated?: boolean; bytes?: number } } | { success: false; error?: unknown }
>;

const CUT_RE = /^cut-(\d{10,})-[0-9a-f]+\.txt$/i;

export function parseCutName(psi: string, name: string): { at: number } | null {
  const m = CUT_RE.exec(name);
  if (!m) return null;
  const at = Number(m[1]);
  if (!Number.isFinite(at) || at <= 0) return null;
  return { at };
}

/** 目录项 → 会话索引（纯函数，便于单测）。 */
export function buildSpineSessions(dir: string, files: readonly string[]): SpineSession[] {
  const byPsi = new Map<string, SpineCut[]>();
  for (const name of files) {
    const parsed = parseCutName(dir, name);
    if (!parsed) continue;
    const psi = dir.split('/').filter(Boolean).pop() ?? dir;
    const list = byPsi.get(psi) ?? [];
    list.push({ psi, path: `${dir}/${name}`, at: parsed.at, bytes: 0, chars: 0, head: '' });
    byPsi.set(psi, list);
  }
  const out: SpineSession[] = [];
  for (const [psi, cuts] of byPsi) {
    cuts.sort((a, b) => b.at - a.at); // 最新在上
    out.push({
      psi,
      cuts,
      latestAt: cuts[0]?.at ?? 0,
      totalChars: cuts.reduce((n, c) => n + c.chars, 0),
    });
  }
  out.sort((a, b) => b.latestAt - a.latestAt);
  return out;
}

export function formatSpineTime(at: number): string {
  const d = new Date(at);
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

/**
 * 只读归档 store。**故意不做自动轮询**：打开才读，读一次就够（归档不会自己变）。
 * `list()` 需要调用方注入目录枚举 + 读文两个能力，避免本文件直接依赖 host 客户端（便于测试）。
 */
export class SpineArchiveStore {
  sessions: SpineSession[] = [];
  loading = false;
  error: string | null = null;
  selected: SpineCut | null = null;
  selectedBody = '';
  bodyLoading = false;
  search = '';

  constructor(
    private readonly listCutFiles: () => Promise<{ dir: string; files: string[] }[]>,
    private readonly readText: ReadTextFn
  ) {
    makeAutoObservable(this, {}, { autoBind: true });
  }

  async load(): Promise<void> {
    this.loading = true;
    this.error = null;
    try {
      const dirs = await this.listCutFiles();
      const merged = new Map<string, SpineSession>();
      for (const d of dirs) {
        for (const s of buildSpineSessions(d.dir, d.files)) {
          const prev = merged.get(s.psi);
          if (!prev) {
            merged.set(s.psi, s);
            continue;
          }
          prev.cuts.push(...s.cuts);
          prev.cuts.sort((a, b) => b.at - a.at);
          prev.latestAt = Math.max(prev.latestAt, s.latestAt);
        }
      }
      const sessions = [...merged.values()].sort((a, b) => b.latestAt - a.latestAt);
      // 只给最新 N 段补摘要（避免一次读几十个文件）
      const headTargets = sessions.flatMap((s) => s.cuts.slice(0, 5)).slice(0, 40);
      await Promise.all(
        headTargets.map(async (cut) => {
          const r = await this.readText({ path: cut.path, options: { maxBytes: 4096 } });
          if (!r.success) return;
          const content = r.data.content ?? '';
          cut.chars = content.length;
          cut.head = content.replace(/\s+/g, ' ').slice(0, 120);
        })
      );
      runInAction(() => {
        for (const s of sessions) s.totalChars = s.cuts.reduce((n, c) => n + c.chars, 0);
        this.sessions = sessions;
      });
    } catch (e) {
      runInAction(() => {
        this.error = e instanceof Error ? e.message : String(e);
      });
    } finally {
      runInAction(() => {
        this.loading = false;
      });
    }
  }

  async open(cut: SpineCut): Promise<void> {
    this.selected = cut;
    this.selectedBody = '';
    this.bodyLoading = true;
    try {
      const r = await this.readText({ path: cut.path });
      runInAction(() => {
        this.selectedBody = r.success ? (r.data.content ?? '') : `读取失败：${String(r.error ?? '未知错误')}`;
      });
    } catch (e) {
      runInAction(() => {
        this.selectedBody = `读取失败：${e instanceof Error ? e.message : String(e)}`;
      });
    } finally {
      runInAction(() => {
        this.bodyLoading = false;
      });
    }
  }

  setSearch(v: string): void {
    this.search = v;
  }
}
