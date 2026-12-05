import { Show, createMemo } from 'solid-js';
import { BlockStackView } from '@components/primitives/BlockStackView';
import { layoutBlockStack } from '@core/layout/block-stack';
import type { MeasureCtx, RenderCtx } from '@core/define';
import type { SegmentCtx } from '@core/units';
import { defineUnit } from '@core/units';
import { flattenBlockHeadings } from '@core/markdown/parse';
import { pxTokens } from '@styles/px-tokens';
import { assignInlineVars } from '@vanilla-extract/dynamic';
import type { ChatSubagentToolCall, SubagentPhase, ToolNode } from '@/model';
import { SubagentHeader } from './Subagent';
import { subagentBody, subagentRoot, subagentVars } from './subagent.css';

export const SUBAGENT_INDICATOR_W = 16;
const SUBAGENT_ROW_GAP = 2;
const SUBAGENT_STATUS_ROW_H = 24;

type SpawnSubagentToolNode = Extract<ToolNode, { kind: 'spawn-subagent-tool-call' }>;

export function subagentPhase(
  item: Pick<ChatSubagentToolCall, 'status' | 'agentId'>
): SubagentPhase {
  if (item.status === 'done') return 'completed';
  if (item.status === 'error') return 'failed';
  return item.agentId ? 'running' : 'spawning';
}

export function subagentHeaderH(ctx: MeasureCtx): number {
  return ctx.theme.fonts.body.lineHeight + SUBAGENT_ROW_GAP + SUBAGENT_STATUS_ROW_H;
}

export function subagentHeaderHFromLineHeight(lineHeight: number): number {
  return lineHeight + SUBAGENT_ROW_GAP + SUBAGENT_STATUS_ROW_H;
}

export function subagentFromItem(
  item: SpawnSubagentToolNode,
  ctx: SegmentCtx
): ChatSubagentToolCall {
  const agentId = item.agentId || undefined;
  const status = item.status;
  const error = 'error' in item && typeof item.error === 'string' ? item.error : undefined;
  const name = item.name || item.title || 'Subagent';
  return {
    kind: 'subagent',
    id: item.id,
    name,
    status,
    phase: subagentPhase({ status, agentId }),
    agentId,
    background: item.background,
    awaitingPermission: ctx.pendingToolCallIds().has(item.toolCallId),
    error,
    // [XG 2026-12-05] provider 的 gist（失败时桥会把错误文本也放进 summary）作为行内正文。
    ...(item.summary ? { summary: item.summary } : {}),
  };
}

/** [XG 2026-12-05] 行正文（完成摘要 / 失败原因）的布局；没有摘要返回 null。 */
function subagentBodyLayout(item: ChatSubagentToolCall, ctx: MeasureCtx) {
  const text = item.summary;
  if (!text) return null;
  const blocks = flattenBlockHeadings(ctx.caches.parseBlocks(`${item.id}:body`, text));
  if (blocks.length === 0) return null;
  return layoutBlockStack(blocks, ctx, { padY: 0 });
}

export function subagentMeasure(item: ChatSubagentToolCall, ctx: MeasureCtx): number {
  const header = subagentHeaderH(ctx);
  if (!ctx.expanded(item.id)) return header;
  return header + (subagentBodyLayout(item, ctx)?.height ?? 0);
}

function SubagentUnitRender(props: {
  data: ChatSubagentToolCall;
  ctx: RenderCtx;
  vars: Record<string, never>;
}) {
  const mCtx = () => props.ctx.measureCtx?.();
  const headerH = () => {
    const ctx = mCtx();
    return ctx ? subagentHeaderH(ctx) : subagentHeaderHFromLineHeight(20);
  };
  const expanded = () => props.ctx.viewState.isCollapsed(props.data.id);
  const body = createMemo(() => {
    const ctx = mCtx();
    return ctx ? subagentBodyLayout(props.data, ctx) : null;
  });
  const height = () => headerH() + (expanded() ? (body()?.height ?? 0) : 0);

  return (
    <div
      class={subagentRoot}
      style={assignInlineVars(subagentVars, pxTokens({ height: height() }))}
    >
      <SubagentHeader
        item={props.data}
        height={headerH()}
        expanded={expanded()}
        collapsible={Boolean(props.data.summary)}
      />
      <Show when={expanded() ? body() : null}>
        {(node) => (
          <div class={subagentBody}>
            <BlockStackView node={node()} />
          </div>
        )}
      </Show>
    </div>
  );
}

export const subagentUnitDef = defineUnit<ChatSubagentToolCall>({
  kind: 'subagent',
  margin: { top: 2, bottom: 8 },

  estimate(_item, ctx): number {
    return subagentHeaderH(ctx);
  },

  measure(item, ctx): number {
    return subagentMeasure(item, ctx);
  },

  Render: SubagentUnitRender,
});
