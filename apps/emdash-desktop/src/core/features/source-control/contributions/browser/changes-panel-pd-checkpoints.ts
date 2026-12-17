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
