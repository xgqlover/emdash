// [XG-CUSTOM 2026-11-29] 「桥落盘历史」只读读取器（方案①：只读挂旧历史）。
//
// 背景（2026-11-29 真机取证）：项我 ACP 桥把会话历史落在
//   ~/.xiangwo/xiangwo_acp_sessions_<bot>.json  →  { sessions: { <sessionId>: messages[] }, routes, parents }
// 客户端重启后新建的会话 id 与文件里的键**完全对不上**（实测 35 个键 / 客户端 0 命中），
// 于是界面空白。这里只做**只读候选**：按 bot 取文件里消息最多、最新的若干段，交给 UI 让用户
// **明确选择**后再展示，绝不自动合并、绝不写回、绝不改会话 id。
//
// 性能约束（已与用户确认）：只在用户打开「历史归档」时读一次文件；不预读、不轮询、不建索引。

export const XG_BRIDGE_SESSION_DIR = '.xiangwo';

export type BridgeCandidate = {
  /** 落盘文件里的会话键（**不是**当前会话 id；展示时必须显示它，避免误认） */
  sessionId: string;
  messages: number;
  chars: number;
  firstUser: string;
  lastAssistant: string;
};

export type BridgeSession = {
  /** 消息数组（原样，只读展示；结构由桥决定，这里不改写） */
  raw: unknown[];
};

/** 由 provider 推导桥文件名里的 bot：`xiangwo-sxsj` → `sxsj`；`xiangwo` → `xiangwo`。 */
export function bridgeBotOfProvider(provider: string): string {
  const p = String(provider || '').trim();
  if (!p.startsWith('xiangwo')) return '';
  const rest = p.slice('xiangwo'.length).replace(/^-/, '');
  return rest || 'xiangwo';
}

export function bridgeSessionFile(bot: string): string {
  return `${XG_BRIDGE_SESSION_DIR}/xiangwo_acp_sessions_${bot || 'xiangwo'}.json`;
}

function msgText(m: unknown): string {
  if (!m || typeof m !== 'object') return '';
  const o = m as Record<string, unknown>;
  const c = o.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c
      .map((part) => (part && typeof part === 'object' ? String((part as Record<string, unknown>).text ?? '') : ''))
      .join(' ')
      .trim();
  }
  return '';
}

function roleOf(m: unknown): string {
  if (!m || typeof m !== 'object') return '';
  return String((m as Record<string, unknown>).role ?? '');
}

/**
 * 解析桥落盘 JSON → 候选列表（按消息数倒序）。
 * 解析失败返回 null（调用方要显式提示，不许静默当成"没有历史"）。
 */
export function parseBridgeSessions(jsonText: string): BridgeCandidate[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }
  const sessions = (parsed as Record<string, unknown> | null)?.sessions;
  if (!sessions || typeof sessions !== 'object') return null;
  const out: BridgeCandidate[] = [];
  for (const [sessionId, value] of Object.entries(sessions as Record<string, unknown>)) {
    const arr = Array.isArray(value) ? value : [];
    if (!arr.length) continue;
    let chars = 0;
    let firstUser = '';
    let lastAssistant = '';
    for (const m of arr) {
      const t = msgText(m);
      chars += t.length;
      const r = roleOf(m);
      if (!firstUser && r === 'user' && t) firstUser = t.replace(/\s+/g, ' ').slice(0, 80);
      if (r === 'assistant' && t) lastAssistant = t.replace(/\s+/g, ' ').slice(0, 80);
    }
    out.push({ sessionId, messages: arr.length, chars, firstUser, lastAssistant });
  }
  out.sort((a, b) => b.messages - a.messages);
  return out;
}

/** 把某一段渲染成纯文本（只读、无加工：role 前缀 + 原文）。 */
export function renderBridgeSession(jsonText: string, sessionId: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }
  const sessions = (parsed as Record<string, unknown> | null)?.sessions as Record<string, unknown> | undefined;
  const arr = sessions?.[sessionId];
  if (!Array.isArray(arr)) return null;
  const lines: string[] = [];
  for (const m of arr) {
    const r = roleOf(m) || '?';
    const t = msgText(m);
    if (!t) continue;
    lines.push(`【${r === 'user' ? '你' : r === 'assistant' ? '项我' : r}】${t}`);
  }
  return lines.join('\n\n');
}
