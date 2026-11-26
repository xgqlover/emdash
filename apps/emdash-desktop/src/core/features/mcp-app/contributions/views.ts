// [XG-CUSTOM] MCP App 预览（见 emdash/CUSTOMIZATIONS.md）
// 只读加载 ui:// 资源（经 :8900/v1/dot/mcp-app 转 HTML），sandbox iframe 渲染。
import { z } from 'zod';
import { workbenchLayout } from '@core/primitives/layouts/api';
import { defineView } from '@core/primitives/views/api';

export const mcpAppViewDef = defineView({
  id: 'mcpApp',
  params: z.object({ app: z.string().optional() }),
  layout: workbenchLayout,
  telemetryEvent: 'mcp_app_viewed',
});
