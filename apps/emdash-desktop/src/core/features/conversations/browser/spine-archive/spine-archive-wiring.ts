// [XG-CUSTOM 2026-11-27] 归档视图接线：把 files 客户端包成 store 需要的两个能力。
//
// 设计取舍（重要）：files 的目录枚举是 liveModel（listing key = {root,path}），**不同版本形状会变**。
// 所以这里用「防御式探测 + 明确报错」而不是硬编码某一种形状：
//   · 认得 → 正常列目录；
//   · 认不得 → 抛一句人能看懂的错误，视图里显示「读不到归档：…」，**绝不白屏、绝不静默**。
// 下次 files 契约变了，只需要改这个文件。
import { getFilesClient } from '@core/features/files/api/browser/client';

export const XG_SPINE_SHADOW_PATH = '.dsh/compaction-spine/shadow';

type AnyRec = Record<string, unknown>;

function asRec(v: unknown): AnyRec | null {
  return v && typeof v === 'object' ? (v as AnyRec) : null;
}

/** 从 listing 的多种可能形状里取出文件名列表。 */
function namesOf(listing: unknown): string[] {
  const r = asRec(listing);
  if (!r) return [];
  const buckets: unknown[] = [r.entries, r.items, r.nodes, r.children, r.data, r.files];
  for (const b of buckets) {
    if (Array.isArray(b)) {
      return b
        .map((it) => {
          if (typeof it === 'string') return it;
          const o = asRec(it);
          return (o?.name ?? o?.path ?? o?.fileName) as string | undefined;
        })
        .filter((n): n is string => typeof n === 'string' && n.length > 0);
    }
  }
  return [];
}

async function listDir(path: string): Promise<string[]> {
  const files = await getFilesClient();
  const anyFiles = files as unknown as AnyRec;
  const listing = anyFiles.listing as AnyRec | undefined;
  if (!listing) throw new Error('files 客户端没有 listing 能力（契约变了）');
  const key = { root: undefined, path };
  // 候选调用形态：list() / state() / .listing.state({...})
  for (const fn of ['list', 'state', 'entries', 'read']) {
    const f = listing[fn];
    if (typeof f === 'function') {
      try {
        const out = await (f as (k: unknown) => Promise<unknown>).call(listing, key);
        const names = namesOf(out);
        if (names.length) return names;
      } catch {
        // 换下一种形态
      }
    }
  }
  throw new Error('files listing 调用形态不匹配（需要按当前契约适配 spine-archive-wiring.ts）');
}

/** 供 store.load() 用的目录枚举：shadow/*  + 每个 psi 下的 cut-*.txt */
export async function listSpineCutFiles(): Promise<{ dir: string; files: string[] }[]> {
  const top = await listDir(XG_SPINE_SHADOW_PATH);
  const psiDirs = top.filter((n) => /^[0-9a-f-]{8,}$/i.test(n));
  const out: { dir: string; files: string[] }[] = [];
  for (const psi of psiDirs) {
    const dir = `${XG_SPINE_SHADOW_PATH}/${psi}`;
    try {
      const files = await listDir(dir);
      out.push({ dir, files });
    } catch {
      // 单个 psi 读不到就跳过（归档是只读旁路，不能因此整页失败）
    }
  }
  return out;
}

/** 供 store 用：读远端文本（只读全文，不加截断逻辑；store 需要摘要时自己传 maxBytes） */
export async function readSpineText(input: {
  path: string;
  options?: { maxBytes?: number };
}): Promise<{ success: boolean; data?: { content: string }; error?: unknown }> {
  try {
    const files = await getFilesClient();
    const res = await files.fs.readText({ path: input.path, options: input.options as never });
    return res as never;
  } catch (e) {
    return { success: false, error: e };
  }
}
