import type { SegmentCtx } from '@core/units';
import type { ChatToolCall, ToolNode } from '@/model';

export function toolFromItem(item: ToolNode, ctx: SegmentCtx): ChatToolCall {
  const base = 'toolCallId' in item ? item : null;
  const name =
    item.kind === 'read-tool-call'
      ? item.title
      : item.kind === 'search-tool-call'
        ? 'Search'
        : item.kind === 'mcp-tool-call'
          ? 'MCP'
          : item.kind === 'web-fetch-tool-call'
            ? 'Fetch'
            : item.kind === 'spawn-subagent-tool-call'
              ? 'Subagent'
              : item.kind === 'unknown-tool-call'
                ? item.name
                : item.kind === 'tool-group'
                  ? item.label
                  : 'Tool';
  const inputSummary =
    item.kind === 'read-tool-call'
      ? undefined
      : item.kind === 'search-tool-call'
        ? `${item.query}${item.matchCount !== undefined ? ` (${item.matchCount} matches)` : ''}`
        : item.kind === 'mcp-tool-call'
          ? [item.server, item.tool].filter(Boolean).join('.')
          : item.kind === 'web-fetch-tool-call'
            ? (item.pageTitle ?? item.url)
            : item.kind === 'spawn-subagent-tool-call'
              ? `${item.name}${item.background ? ' (background)' : ''}`
              : item.kind === 'unknown-tool-call'
                ? // [XG 2026-12-05] 有输出时优先显示首行，比 toolKind（other）有用。
                  (item.outputText?.split('\n')[0] ?? item.toolKind ?? undefined)
                : base?.inputSummary;
  return {
    kind: 'tool',
    id: item.id,
    name,
    status: 'status' in item ? item.status : 'done',
    awaitingPermission: base ? ctx.pendingToolCallIds().has(base.toolCallId) : false,
    inputSummary,
    // [XG 2026-12-05] pi 的 bash/other 行输出（多行才可展开）。
    ...(item.kind === 'unknown-tool-call' && item.outputText
      ? { outputText: item.outputText }
      : {}),
  };
}

/** [XG 2026-12-05] 多行输出才做成可展开正文（与 dsh 的 `text.includes('\n')` 同判据）。 */
export function toolBodyText(item: ChatToolCall): string | null {
  return item.outputText && item.outputText.includes('\n') ? item.outputText : null;
}
