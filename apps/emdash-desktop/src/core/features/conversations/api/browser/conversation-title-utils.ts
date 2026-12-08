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

/**
 * [XG-CUSTOM 2026-12-08] 自动生成的标题有两种历史形态：
 *   provider (N)             —— 建任务时的那条首会话（旧口径）
 *   <旧任务名> · provider (N) —— 2026-11-27「标题继承窗口」之后 Ctrl+D 开的会话
 * 两种都不是人手改的，所以可以安全地换成当前任务名。
 */
function parseAutoTitleIndex(title: string, providerId: AgentProviderId): number | null {
  const bare = parseDefaultTitleIndex(title, providerId);
  if (bare !== null) return bare;

  const scoped = title.match(new RegExp(`^.+ · ${providerId} \\(([1-9]\\d*)\\)$`, 'i'));
  if (!scoped) return null;

  const rawIndex = scoped[1];
  const index = Number(rawIndex);
  if (!Number.isInteger(index) || index < 1) return null;
  if (String(index) !== rawIndex) return null;
  return index;
}

/**
 * [XG-CUSTOM 2026-12-08] 标签直接用任务名（用户口径：一个 task 一个 task_id，任务名做名字）。
 * - 标题是自动生成的 ⇒ 用当前任务名；同一任务下第 N 条会话保留序号 `任务名 (N)`，
 *   否则标签栏里几条一模一样的名字分不清。
 * - 用户手动改过名 ⇒ 原样返回，不覆盖人的命名。
 */
export function conversationLabelForTask(
  providerId: AgentProviderId,
  title: string,
  taskName?: string | null
): string {
  const display = formatConversationTitleForDisplay(providerId, title);
  const name = String(taskName ?? '').trim();
  if (!name) return display;

  const index = parseAutoTitleIndex(title, providerId);
  if (index === null) return display;
  return index === 1 ? name : `${name} (${index})`;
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
  const scope = String(scopeLabel || '').trim();
  const used = new Set<number>();

  for (const conversation of conversations) {
    if (conversation.providerId !== providerId) continue;
    const index = parseAutoTitleIndex(conversation.title, providerId);
    if (index !== null) used.add(index);
    // [XG-CUSTOM 2026-12-08] 任务首条会话的标题就是任务名本身（见 buildInitialConversation），
    //   它占 1 号位；否则第二条会话会又生成一个 "任务名 · Provider (1)"。
    else if (scope && conversation.title.trim() === scope) used.add(1);
  }

  let next = 1;
  while (used.has(next)) next += 1;

  const base = `${capitalizeProviderId(providerId)} (${next})`;
  return scope ? `${scope} · ${base}` : base;
}
