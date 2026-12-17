// [XG-CUSTOM 2026-12-20] Changes 面板里的「PD 检查点」快捷入口：选要发 /diff /undo 的 ACP 对话。
// 优先级：主区当前激活会话 → registry 里最后一个已建 session 的会话。
import type { AcpChatStore } from '@core/features/conversations/browser/acp/acp-chat-store';

export function pickCheckpointChatTarget(
  activeConversationId: string | undefined,
  entries: ReadonlyArray<readonly [string, AcpChatStore]>
): { conversationId: string; store: AcpChatStore } | undefined {
  if (activeConversationId) {
    const hit = entries.find(([id]) => id === activeConversationId);
    if (hit) return { conversationId: hit[0], store: hit[1] };
  }
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const [conversationId, store] = entries[i]!;
    if (store.session) return { conversationId, store };
  }
  return undefined;
}

// [XG-CUSTOM 2026-12-17] P12：从当前对话 transcript 的 checkpoint 行收集最近检查点（不额外打 PD API）。
//   持久化的 transcript 已含 checkpoint 行；按时间倒序、按 checkpointId 去重、最多 limit 条。
export type RecentCheckpointRow = {
  checkpointId: string;
  createdAt: string;
  files: number;
  added: number;
  removed: number;
};

export function collectRecentCheckpoints(
  store: Pick<AcpChatStore, 'chatState'> | null | undefined,
  limit = 8
): RecentCheckpointRow[] {
  const turns = store?.chatState?.transcript?.state?.displayTurns ?? [];
  const out: RecentCheckpointRow[] = [];
  const seen = new Set<string>();
  for (let ti = turns.length - 1; ti >= 0 && out.length < limit; ti -= 1) {
    const items = turns[ti]?.items ?? [];
    for (let ii = items.length - 1; ii >= 0 && out.length < limit; ii -= 1) {
      const item = items[ii] as unknown as {
        kind?: string;
        checkpointId?: string;
        createdAt?: string;
        files?: unknown[];
        totals?: { files?: number; added?: number; removed?: number };
      };
      if (item?.kind !== 'checkpoint' || !item.checkpointId || seen.has(item.checkpointId)) continue;
      seen.add(item.checkpointId);
      out.push({
        checkpointId: item.checkpointId,
        createdAt: String(item.createdAt || ''),
        files: Number(item.totals?.files ?? item.files?.length ?? 0),
        added: Number(item.totals?.added ?? 0),
        removed: Number(item.totals?.removed ?? 0),
      });
    }
  }
  return out;
}

// [XG-CUSTOM 2026-12-17] P12：检查点动作 → ACP 斜杠命令（仍由 PD 预览/二次确认）。
export type CheckpointAction = 'diff' | 'undo' | 'restore' | 'confirm' | 'cancel';
export function checkpointActionCommand(action: CheckpointAction, checkpointId: string): string {
  if (action === 'diff') return `/diff ${checkpointId}`;
  if (action === 'undo') return `/undo ${checkpointId}`;
  if (action === 'restore') return `/restore ${checkpointId}`;
  if (action === 'confirm') return '/undo --yes';
  return '/undo --no';
}
