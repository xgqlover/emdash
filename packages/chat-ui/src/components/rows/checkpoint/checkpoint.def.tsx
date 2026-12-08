import { BlockStackView } from '@components/primitives/BlockStackView';
import { srOnly } from '@components/rows/message/message.css';
import { layoutBlockStack } from '@core/layout/block-stack';
import type { Block, InlineRun } from '@core/markdown/document';
import { defineUnit } from '@core/units';
import { vars } from '@styles/theme.css';
import { Show, createMemo } from 'solid-js';
import type { TranscriptItem } from '@/model';

/**
 * [XG-CUSTOM 2026-12-08] 文件检查点行（ACP `checkpoint_update`，PD 扩展）。
 *
 * 每轮结束时 PD 推一条：本轮改了哪些文件、增删多少行。只读展示，
 * 不在这里做恢复 —— 恢复走 `/undo` 斜杠命令（二次确认），避免误点改盘。
 *
 * 行内最多列 6 个文件（按改动量排序），其余折成「还有 N 个」；高度用与消息
 * 相同的 block 布局测量，所以字号/缩放变化不会把行撑破。
 */
type CheckpointItem = Extract<TranscriptItem, { kind: 'checkpoint' }>;

const MAX_FILE_ROWS = 6;

function headerText(item: CheckpointItem): string {
  const parts = [`${item.totals.files} 个文件`];
  if (item.totals.added > 0) parts.push(`+${item.totals.added}`);
  if (item.totals.removed > 0) parts.push(`−${item.totals.removed}`);
  return `文件检查点 · ${parts.join(' ')}`;
}

function fileText(file: CheckpointItem['files'][number]): string {
  if (file.binary) return '二进制';
  const delta = `+${file.added} −${file.removed}`;
  const suffix = file.operation === 'created' ? ' · 新增' : file.operation === 'deleted' ? ' · 删除' : '';
  return `${delta}${suffix}${file.restorable ? '' : ' · 不可恢复'}`;
}

function blocks(item: CheckpointItem): Block[] {
  const rows = item.files.slice(0, MAX_FILE_ROWS);
  const rest = Math.max(item.omitted ?? 0, item.totals.files - rows.length);
  const out: Block[] = [
    {
      kind: 'prose',
      id: `${item.id}#header`,
      variant: 'body',
      runs: [{ kind: 'text', text: headerText(item), bold: true }],
    },
  ];
  rows.forEach((file, index) => {
    const runs: InlineRun[] = [
      { kind: 'code', text: file.path },
      { kind: 'text', text: `  ${fileText(file)}` },
    ];
    out.push({ kind: 'prose', id: `${item.id}#file:${index}`, variant: 'body', runs });
  });
  if (rest > 0) {
    out.push({
      kind: 'prose',
      id: `${item.id}#rest`,
      variant: 'body',
      runs: [{ kind: 'text', text: `… 还有 ${rest} 个文件` }],
    });
  }
  if (item.totals.unprotected > 0) {
    out.push({
      kind: 'prose',
      id: `${item.id}#unprotected`,
      variant: 'body',
      runs: [{ kind: 'text', text: `${item.totals.unprotected} 个文件未受检查点保护（恢复时保留现值）` }],
    });
  }
  return out;
}

function plainText(item: CheckpointItem): string {
  return blocks(item)
    .map((block) => ('runs' in block ? block.runs.map((run) => ('text' in run ? run.text : '')).join('') : ''))
    .filter(Boolean)
    .join('\n');
}

export const checkpointUnitDef = defineUnit<CheckpointItem, Record<string, never>>({
  kind: 'checkpoint',
  margin: { top: 6, bottom: 6 },
  vars: {},
  measure(item, ctx) {
    return layoutBlockStack(blocks(item), ctx, { isCollapsed: ctx.isCollapsed }).height;
  },
  Render(props) {
    const stack = createMemo(() => {
      const ctx = props.ctx.measureCtx?.();
      return ctx ? layoutBlockStack(blocks(props.data), ctx, { isCollapsed: ctx.isCollapsed }) : null;
    });
    return (
      <div data-checkpoint role="note" aria-label="File checkpoint" style={{ color: vars.fgMuted }}>
        <div class={srOnly}>{plainText(props.data)}</div>
        <div aria-hidden="true">
          <Show when={stack()}>{(node) => <BlockStackView node={node()} />}</Show>
        </div>
      </div>
    );
  },
});
