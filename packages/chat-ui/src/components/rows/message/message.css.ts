import { style } from '@vanilla-extract/css';
import { recipe } from '@vanilla-extract/recipes';
import { messageGroup } from '@components/primitives/copy-button.css';
import { vars } from '@styles/theme.css';
import { createVariableThemeContract } from '@styles/variable-theme-contract.css';

// ── Runtime geometry contract ─────────────────────────────────────────────────

export type AssistantStyleVars = { height: number };

export const assistantVars = createVariableThemeContract<AssistantStyleVars>({ height: null });

export const assistantRoot = style({ height: assistantVars.height });

export const messageText = recipe({
  variants: {
    role: {
      assistant: { color: vars.fgBody },
      thought: { color: vars.fgMuted, fontStyle: 'italic' },
    },
  },
});

export const assistantOuter = style([messageGroup, { position: 'relative' }]);

export const srOnly = style({
  position: 'absolute',
  width: '1px',
  height: '1px',
  padding: 0,
  margin: '-1px',
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  borderWidth: 0,
  // [XG-CUSTOM 2026-12-08] 读屏镜像不参与选区。它装着整条消息的纯文本，虽然
  // 被裁成 1×1，Chromium 仍会把它算进跨消息拖选的选区 ⇒ 剪贴板里出现重复
  // 文本（「复制一份粘出来三份」）。11-28 的修复在 12-04 合并上游时丢了，补回。
  userSelect: 'none',
  pointerEvents: 'none',
});

export const footerRow = style({
  display: 'flex',
  alignItems: 'center',
  position: 'absolute',
  bottom: 0,
  left: 0,
  right: 0,
});

/** [XG-CUSTOM 2026-10-28] 消息时间（页脚弱化、等宽数字）。 */
export const footerTime = style({
  marginRight: '8px',
  fontSize: '11px',
  opacity: 0.6,
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
});
