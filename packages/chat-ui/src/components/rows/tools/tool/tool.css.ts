import { style } from '@vanilla-extract/css';
import { textShimmer } from '@styles/effects.css';
import { sx } from '@styles/sprinkles.css';
import { vars } from '@styles/theme.css';
import { createVariableThemeContract } from '@styles/variable-theme-contract.css';

// ── Runtime geometry contract ─────────────────────────────────────────────────

export type ToolStyleVars = { rowH: number };

export const toolVars = createVariableThemeContract<ToolStyleVars>({ rowH: null });

export const toolRoot = style([
  // [XG 2026-12-05] 纵向：上面一行 tool 行，下面是可展开的输出正文。
  sx({ display: 'flex', flexDirection: 'column', borderColor: 'border' }),
  // overflow:hidden ensures content never escapes the reserved rowH.
  { height: toolVars.rowH, overflow: 'hidden' },
]);

/** [XG 2026-12-05] 展开后的多行输出正文。 */
export const toolBody = style({
  paddingBottom: '4px',
  color: vars.fgMuted,
  overflow: 'hidden',
});

export const toolChevron = style({
  marginLeft: '4px',
  color: vars.fgPassive,
  transition: 'transform 120ms ease',
  flexShrink: 0,
});

export const toolChevronExpanded = style({
  transform: 'rotate(90deg)',
});

export const toolRow = style([
  sx({ display: 'flex', alignItems: 'center', gap: '1.5', color: 'fgPassive', userSelect: 'none' }),
  // min-width:0 lets flex children shrink below their intrinsic width so
  // text-overflow ellipsis can take effect on the name and summary spans.
  { minWidth: 0 },
]);

export const toolName = style({
  fontSize: vars.typeBodyFontSize,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  flexShrink: 1,
  minWidth: 0,
});

export const toolSummary = style([
  {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    opacity: 0.75,
  },
  toolName,
]);

export const toolStatusIcon = style({
  marginLeft: 'auto',
  display: 'inline-flex',
  flexShrink: 0,
});

export const toolPermissionIcon = style([
  toolStatusIcon,
  {
    color: '#eab308',
  },
]);

export const toolErrorIcon = style([
  toolStatusIcon,
  {
    color: vars.fgError,
  },
]);

export { textShimmer };
