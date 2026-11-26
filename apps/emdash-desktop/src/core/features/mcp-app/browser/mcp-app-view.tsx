// [XG-CUSTOM] MCP App 预览：sandbox iframe 加载 :8900/v1/dot/mcp-app?app=<id>
import { PageLayout } from '@emdash/ui/react/patterns';
import { Button, Input } from '@emdash/ui/react/primitives';
import { useState } from 'react';
import { defineViewRuntime } from '@core/primitives/views/react';
import { mcpAppViewDef } from '../contributions/views';

const BASE = 'http://127.0.0.1:8900/v1/dot/mcp-app';

function McpAppPanel() {
  const [appId, setAppId] = useState('artifact-card-v8');
  const [src, setSrc] = useState('');
  return (
    <PageLayout.Content className="space-y-3 overflow-auto p-4">
      <div className="flex items-center gap-2">
        <Input
          value={appId}
          onChange={(e) => setAppId(e.target.value)}
          placeholder="app id（如 artifact-card-v8）"
          className="max-w-xs"
        />
        <Button onClick={() => setSrc(`${BASE}?app=${encodeURIComponent(appId)}`)}>加载</Button>
        <span className="text-xs text-fg-muted">sandbox=allow-scripts · 无 same-origin</span>
      </div>
      {src ? (
        <iframe
          title="mcp-app"
          src={src}
          sandbox="allow-scripts"
          className="h-[70vh] w-full rounded-md border border-border-subtle bg-white"
        />
      ) : (
        <div className="rounded-md border border-border-subtle p-6 text-sm text-fg-muted">
          输入 App id 后点「加载」——资源来自 MCP server 的 ui://，由项我 :8900 转成 HTML。
        </div>
      )}
    </PageLayout.Content>
  );
}

export const mcpAppViewRuntime = defineViewRuntime(mcpAppViewDef, {
  slots: { wrap: ({ children }: { children: React.ReactNode }) => <>{children}</>, main: McpAppPanel },
});
