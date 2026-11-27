/**
 * [XG-CUSTOM 2026-11-26] ACP session/fork：从激活 tab 的 resource 取会话 id。
 *
 * ACP tab 的 resource 是 `AcpChatTabResource`（id 在 `store.conversationId`），
 * PTY tab 的 resource 是 `ConversationTabResource`；两种都按鸭子类型取。
 */
export function conversationIdFromTabResource(resource: unknown): string | undefined {
  if (!resource || typeof resource !== 'object') return undefined;
  const value = resource as {
    conversationId?: unknown;
    store?: { conversationId?: unknown } | null;
  };
  if (typeof value.conversationId === 'string' && value.conversationId) {
    return value.conversationId;
  }
  const nested = value.store?.conversationId;
  return typeof nested === 'string' && nested ? nested : undefined;
}
