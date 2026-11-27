import type { AgentProviderId } from '@emdash/plugins/agents/types';

type ConversationTitleInput = {
  providerId: AgentProviderId;
  title: string;
};

function capitalizeProviderId(providerId: AgentProviderId): string {
  return `${providerId.charAt(0).toUpperCase()}${providerId.slice(1)}`;
}

function parseDefaultTitleIndex(title: string, providerId: AgentProviderId): number | null {
  const match = title.match(new RegExp(`^${providerId} \\(([1-9]\\d*)\\)$`, 'i'));
  if (!match) return null;

  const rawIndex = match[1];
  const index = Number(rawIndex);
  if (!Number.isInteger(index) || index < 1) return null;
  if (String(index) !== rawIndex) return null;
  return index;
}

export function formatConversationTitleForDisplay(
  providerId: AgentProviderId,
  title: string
): string {
  const index = parseDefaultTitleIndex(title, providerId);
  if (index === null) return title;
  return `${capitalizeProviderId(providerId)} (${index})`;
}

export function nextDefaultConversationTitle(
  providerId: AgentProviderId,
  conversations: ConversationTitleInput[],
  // [XG-CUSTOM 2026-11-27] 标题继承窗口（用户口径：Ctrl+D 在哪个窗口下开的，就该挂在哪个窗口名下）。
  //   原来只生成 "Deepseek (N)"，而 N 是**全局**递增 ⇒ 不同任务窗口下会撞成多个 "Deepseek (4)"，
  //   标签栏根本分不清哪个是哪个（实测客户端 32 条 deepseek 记录、名字大量重复）。
  //   传了 scopeLabel（任务名）就拼成 "<任务名> · Deepseek (N)"；不传则保持旧行为（向后兼容）。
  scopeLabel?: string
): string {
  const used = new Set<number>();

  for (const conversation of conversations) {
    if (conversation.providerId !== providerId) continue;
    const index = parseDefaultTitleIndex(conversation.title, providerId);
    if (index !== null) used.add(index);
  }

  let next = 1;
  while (used.has(next)) next += 1;

  const base = `${capitalizeProviderId(providerId)} (${next})`;
  const scope = String(scopeLabel || '').trim();
  return scope ? `${scope} · ${base}` : base;
}
