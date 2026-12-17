import { useCommands } from '@components/contexts/CommandsContext';
import { BlockStackView } from '@components/primitives/BlockStackView';
import { srOnly } from '@components/rows/message/message.css';
import { layoutBlockStack } from '@core/layout/block-stack';
import type { Block, InlineRun } from '@core/markdown/document';
import { defineUnit } from '@core/units';
import { vars } from '@styles/theme.css';
import { Show, createMemo, createSignal } from 'solid-js';
import type { TranscriptItem } from '@/model';

/**
 * [XG-CUSTOM 2026-12-08] 文件检查点行（ACP `checkpoint_update`，PD 扩展）。
 *
 * 每轮结束时 PD 推一条：本轮改了哪些文件、增删多少行。只读展示；
 * [XG-CUSTOM 2026-12-20] 行尾加「看 diff / 撤销本轮」两个动作：只把 `/diff <id>` /
 * `/undo <id>` 发给宿主（恢复仍走 `/undo` 预览 + `/undo --yes`，二次确认才动盘）。
 *
 * 行内最多列 6 个文件（按改动量排序），其余折成「还有 N 个」；高度用与消息
 * 相同的 block 布局测量，所以字号/缩放变化不会把行撑破。
 */
type CheckpointItem = Extract<TranscriptItem, { kind: 'checkpoint' }>;

const MAX_FILE_ROWS = 6;
const ACTION_ROW_H = 26;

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
    const base = layoutBlockStack(blocks(item), ctx, { isCollapsed: ctx.isCollapsed }).height;
    return base + (item.checkpointId ? ACTION_ROW_H : 0);
  },
  Render(props) {
    const commands = useCommands();
    const stack = createMemo(() => {
      const ctx = props.ctx.measureCtx?.();
      return ctx ? layoutBlockStack(blocks(props.data), ctx, { isCollapsed: ctx.isCollapsed }) : null;
    });
    const canAct = () => Boolean(props.data.checkpointId && commands().onCheckpointAction);
    // [XG-CUSTOM 2026-12-17] P12：撤销/恢复先发预览，再在行内给确认/取消（仍然由 PD 二次确认才动盘）。
    const [confirming, setConfirming] = createSignal(false);
    const act = (action: 'diff' | 'undo' | 'restore' | 'confirm' | 'cancel', event: MouseEvent) => {
      event.stopPropagation();
      commands().onCheckpointAction?.({
        itemId: props.data.id,
        checkpointId: props.data.checkpointId,
        action,
      });
      if (action === 'undo' || action === 'restore') setConfirming(true);
      if (action === 'confirm' || action === 'cancel') setConfirming(false);
    };
    const buttonStyle = {
      background: 'transparent',
      border: '1px solid rgba(128,128,128,0.45)',
      'border-radius': '6px',
      color: 'inherit',
      cursor: 'pointer',
      'font-size': '0.72rem',
      'line-height': '1.2',
      padding: '2px 7px',
    } as const;
    return (
      <div data-checkpoint role="note" aria-label="File checkpoint" style={{ color: vars.fgMuted }}>
        <div class={srOnly}>{plainText(props.data)}</div>
        <div aria-hidden="true">
          <Show when={stack()}>{(node) => <BlockStackView node={node()} />}</Show>
        </div>
        <Show when={canAct()}>
          <div style={{ display: 'flex', flexWrap: 'nowrap', gap: '6px', 'margin-top': '4px' }}>
            <Show
              when={confirming()}
              fallback={(
                <>
                  <button type="button" title="看本轮检查点 diff" onClick={(e) => act('diff', e)} style={buttonStyle}>看 diff</button>
                  <button type="button" title="预览撤销本轮文件改动（仍需二次确认）" onClick={(e) => act('undo', e)} style={buttonStyle}>撤销本轮</button>
                  <button type="button" title="预览恢复到此检查点之前（仍需二次确认）" onClick={(e) => act('restore', e)} style={buttonStyle}>恢复到此…</button>
                </>
              )}
            >
              <button type="button" title="确认执行上一条恢复预览（5 分钟内有效，/undo --yes）" onClick={(e) => act('confirm', e)} style={buttonStyle}>确认执行</button>
              <button type="button" title="取消本次恢复（文件不会改动，/undo --no）" onClick={(e) => act('cancel', e)} style={buttonStyle}>取消</button>
            </Show>
          </div>
        </Show>
      </div>
    );
  },
});
