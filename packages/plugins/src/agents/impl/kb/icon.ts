// [XG-CUSTOM 2026-11-27] 共享维基图标（形状照 `xiangwo/icon.ts` 的 PluginIconAsset）
import type { PluginIconAsset } from '@emdash/shared/plugins';

export const icon: PluginIconAsset = {
  kind: 'svg',
  alt: '共享维基',
  variants: [
    {
      minSize: 0,
      light: `<svg height="1em" style="flex:none;line-height:1" viewBox="0 0 24 24" width="1em" xmlns="http://www.w3.org/2000/svg"><title>共享维基</title><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5zM6.5 18H20v3H6.5A2.5 2.5 0 0 1 4 18.5A2.5 2.5 0 0 1 6.5 18z" fill="currentColor"/><path d="M8 7h8v1.4H8zM8 10.2h6v1.4H8z" fill="#fff"/></svg>`,
    },
  ],
};
