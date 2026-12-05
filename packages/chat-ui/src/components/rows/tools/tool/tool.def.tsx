import { Show, createMemo } from 'solid-js';
import { ROW_H } from '@components/engine/row-metrics';
import { BlockStackView } from '@components/primitives/BlockStackView';
import { layoutBlockStack } from '@core/layout/block-stack';
import type { MeasureCtx } from '@core/define';
import { flattenBlockHeadings } from '@core/markdown/parse';
import { defineUnit } from '@core/units';
import { pxTokens } from '@styles/px-tokens';
import { assignInlineVars } from '@vanilla-extract/dynamic';
import type { ChatToolCall } from '@/model';
import { Tool } from './Tool';
import { toolBody, toolRoot, toolVars } from './tool.css';
import { toolBodyText, toolFromItem } from './tool-from-item';

// 兼容既有调用方（unit-registry 从 './tool.def' 取）；纯函数本体在 tool-from-item。
export { toolFromItem } from './tool-from-item';

function toolBodyLayout(item: ChatToolCall, ctx: MeasureCtx) {
  const text = toolBodyText(item);
  if (!text) return null;
  const blocks = flattenBlockHeadings(ctx.caches.parseBlocks(`${item.id}:out`, text));
  if (blocks.length === 0) return null;
  return layoutBlockStack(blocks, ctx, { padY: 0 });
}

export const toolUnitDef = defineUnit<ChatToolCall, { rowH: number }>({
  kind: 'tool',
  margin: { top: 2, bottom: 2 },
  vars: { rowH: ROW_H },

  measure(data, ctx, vars): number {
    const base = vars.rowH;
    if (!ctx.expanded(data.id)) return base;
    return base + (toolBodyLayout(data, ctx)?.height ?? 0);
  },

  Render(props) {
    const expanded = () => props.ctx.viewState.isCollapsed(props.data.id);
    const body = createMemo(() => {
      const ctx = props.ctx.measureCtx?.();
      return ctx ? toolBodyLayout(props.data, ctx) : null;
    });
    const height = () => props.vars.rowH + (expanded() ? (body()?.height ?? 0) : 0);
    return (
      <div
        class={toolRoot}
        style={assignInlineVars(toolVars, pxTokens({ rowH: height() }))}
      >
        <div style={{ height: `${props.vars.rowH}px`, display: 'flex', 'align-items': 'center' }}>
          <Tool
            item={props.data}
            expanded={expanded()}
            collapsible={Boolean(toolBodyText(props.data))}
          />
        </div>
        <Show when={expanded() ? body() : null}>
          {(node) => (
            <div class={toolBody}>
              <BlockStackView node={node()} />
            </div>
          )}
        </Show>
      </div>
    );
  },
});
