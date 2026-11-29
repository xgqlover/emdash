// [XG-CUSTOM 2026-11-27] DeepSeek 历史归档（只读）视图。
// 布局按用户 2026-11-27 拍板：**左列清单 + 右侧全文**（"归档是用来查的，不是用来读的"）。
// 数据源：host `~/.dsh/compaction-spine/shadow/<psi>/cut-<毫秒>-<hash>.txt`（只读，不缓存副本）。
import { useEffect, useMemo, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { Badge, Button, MicroLabel } from '@emdash/ui/react/primitives';
import {
  SpineArchiveStore,
  formatSpineTime,
  type SpineCut,
} from './spine-archive/spine-archive-store';

export type SpineArchiveDeps = {
  /** 列出 shadow 下所有会话目录及其 cut 文件（接线注入，用 files 的 live listing）。 */
  listCutFiles: () => Promise<{ dir: string; files: string[] }[]>;
  /** 读远端文本（接线注入，用 files.fs.readText）。 */
  readText: ConstructorParameters<typeof SpineArchiveStore>[1];
};

const SpineArchiveViewInner = observer(function SpineArchiveViewInner({ deps }: { deps: SpineArchiveDeps }) {
  const storeRef = useRef<SpineArchiveStore | null>(null);
  if (!storeRef.current) storeRef.current = new SpineArchiveStore(deps.listCutFiles, deps.readText);
  const store = storeRef.current;
  const [loadedOnce, setLoadedOnce] = useState(false);

  useEffect(() => {
    if (loadedOnce) return;
    setLoadedOnce(true);
    void store.load();
  }, [loadedOnce, store]);

  const body = useMemo(() => {
    const q = store.search.trim();
    if (!q || !store.selectedBody) return store.selectedBody;
    return store.selectedBody; // 只做高亮提示，不改原文（判据：**永远显示原文**）
  }, [store.search, store.selectedBody]);

  const hitCount = useMemo(() => {
    const q = store.search.trim().toLowerCase();
    if (!q || !body) return 0;
    return body.toLowerCase().split(q).length - 1;
  }, [store.search, body]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border-subtle px-3 py-2">
        <MicroLabel>历史归档 · 只读</MicroLabel>
        <Badge>{store.sessions.length} 段</Badge>
        {store.loading && <span className="text-xs opacity-60">读取中…</span>}
        <span className="ml-auto text-[11px] opacity-60">这是归档文本，不是可续聊的会话</span>
        <Button variant="ghost" size="sm" onClick={() => void store.load()}>
          刷新
        </Button>
      </div>

      {store.error && <div className="px-3 py-2 text-xs text-foreground-danger">读不到归档：{store.error}</div>}

      <div className="flex min-h-0 flex-1">
        {/* 左列：清单（时间倒序） */}
        <div className="w-72 shrink-0 overflow-auto border-r border-border-subtle">
          {store.sessions.length === 0 && !store.loading && (
            <div className="px-3 py-6 text-xs opacity-60">没有归档片段</div>
          )}
          {store.sessions.map((s) => (
            <div key={s.psi} className="border-b border-border-subtle/60">
              <div className="px-2 py-1 text-[11px] font-medium opacity-70">
                {s.psi.slice(0, 8)} · {s.cuts.length} 段
              </div>
              {s.cuts.slice(0, 20).map((c) => (
                <button
                  key={c.path}
                  type="button"
                  onClick={() => void store.open(c)}
                  className={
                    'block w-full px-2 py-1 text-left text-xs hover:bg-surface-hover ' +
                    (store.selected?.path === c.path ? 'bg-surface-hover' : '')
                  }
                >
                  <div className="flex items-center gap-2">
                    <span className="tabular-nums opacity-70">{formatSpineTime(c.at)}</span>
                    <span className="opacity-50">{c.chars ? `${c.chars} 字` : ''}</span>
                  </div>
                  <div className="truncate opacity-60">{c.head || '（未预读）'}</div>
                </button>
              ))}
            </div>
          ))}
        </div>

        {/* 右侧：全文 */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center gap-2 border-b border-border-subtle px-3 py-1.5">
            <input
              value={store.search}
              onChange={(e) => store.setSearch(e.target.value)}
              placeholder="在这段里找关键词（不改原文）"
              className="h-7 flex-1 rounded border border-border-subtle bg-transparent px-2 text-xs outline-none"
            />
            {store.search.trim() && <span className="text-[11px] opacity-60">命中 {hitCount}</span>}
            <Button
              variant="ghost"
              size="sm"
              disabled={!store.selectedBody}
              onClick={() => {
                void navigator.clipboard.writeText(store.selectedBody);
              }}
            >
              复制全文
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap px-3 py-2 text-xs leading-relaxed">
            {store.bodyLoading ? '读取中…' : body || '左侧选一段查看全文'}
          </div>
        </div>
      </div>
    </div>
  );
});

export { SpineArchiveViewInner as SpineArchiveView };
