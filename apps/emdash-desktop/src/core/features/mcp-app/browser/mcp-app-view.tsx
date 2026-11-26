// [XG-CUSTOM 2026-11-26] MCP App 预览 + 协议桥（sandbox iframe ↔ 宿主）
//   渲染：GET <base>/v1/dot/mcp-app?app=<id>  （sandbox=allow-scripts，无 same-origin）
//   上行：iframe postMessage 两条标准消息
//     { type: 'ui/message',              text }   → POST /v1/dot/mcp-app/message
//     { type: 'ui/update-model-context', patch }  → POST /v1/dot/mcp-app/ctx
import { PageLayout } from '@emdash/ui/react/patterns';
import { Button, Input } from '@emdash/ui/react/primitives';
import { useEffect, useRef, useState } from 'react';
import { defineViewRuntime } from '@core/primitives/views/react';
import { mcpAppViewDef } from '../contributions/views';

const DEFAULT_BASE = 'http://127.0.0.1:8900';
const LS_KEY = 'xg.agentBase';

function McpAppPanel() {
  const [appId, setAppId] = useState('artifact-card-v8');
  const [base, setBase] = useState(() => localStorage.getItem(LS_KEY) || DEFAULT_BASE);
  const [src, setSrc] = useState('');
  const [last, setLast] = useState('');
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const sinceRef = useRef(0);

  // 跨机：Windows 连 Linux 时把 base 改成 http://<linux-ip>:8900
  const origin = (() => {
    try {
      return new URL(base).origin;
    } catch {
      return '';
    }
  })();

  const load = () => {
    localStorage.setItem(LS_KEY, base);
    setSrc(`${base.replace(/\/$/, '')}/v1/dot/mcp-app?app=${encodeURIComponent(appId)}`);
  };

  useEffect(() => {
    if (!src) return;
    const onMsg = async (e: MessageEvent) => {
      if (origin && e.origin !== origin) return; // 只认自己那台 agent
      const d = e.data;
      if (!d || typeof d !== 'object') return;
      const t = String(d.type || '');
      try {
        if (t === 'ui/message') {
          const r = await fetch(`${base.replace(/\/$/, '')}/v1/dot/mcp-app/message`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ app: appId, text: String(d.text || '') }),
          });
          setLast(`ui/message → ${r.status}`);
        } else if (t === 'ui/update-model-context') {
          const r = await fetch(`${base.replace(/\/$/, '')}/v1/dot/mcp-app/ctx`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ app: appId, patch: d.patch || {} }),
          });
          setLast(`ui/update-model-context → ${r.status}`);
        }
      } catch (err) {
        setLast(`${t} → 失败：${String(err)}`);
      }
    };
    window.addEventListener('message', onMsg);
    // [XG 2026-11-26] 下行：宿主把工具结果推回 App（官方 ui/notifications/tool-result）
    const timer = window.setInterval(async () => {
      try {
        const r = await fetch(
          `${base.replace(/\/$/, '')}/v1/dot/mcp-app/events?app=${encodeURIComponent(appId)}&since=${sinceRef.current}`,
        );
        const d = await r.json();
        for (const ev of d.events || []) {
          sinceRef.current = Math.max(sinceRef.current, parseInt(String(ev.id).split('-')[0], 10) || 0);
          frameRef.current?.contentWindow?.postMessage(
            { type: 'ui/notifications/tool-result', tool: ev.tool, ok: ev.ok, result: ev.result },
            origin || '*',
          );
        }
      } catch {
        /* 轮询失败不打扰用户 */
      }
    }, 1500);
    return () => {
      window.removeEventListener('message', onMsg);
      window.clearInterval(timer);
    };
  }, [src, origin, base, appId]);

  return (
    <PageLayout.Content className="space-y-3 overflow-auto p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={appId}
          onChange={(e) => setAppId(e.target.value)}
          placeholder="app id（如 artifact-card-v8）"
          className="max-w-[220px]"
        />
        <Input
          value={base}
          onChange={(e) => setBase(e.target.value)}
          placeholder="agent 地址"
          className="max-w-[260px]"
        />
        <Button onClick={load}>加载</Button>
        <span className="text-xs text-fg-muted">
          sandbox=allow-scripts · 无 same-origin · {last || '等待 App 消息'}
        </span>
      </div>
      {src ? (
        <iframe
          ref={frameRef}
          title="mcp-app"
          src={src}
          sandbox="allow-scripts"
          className="h-[70vh] w-full rounded-md border border-border-subtle bg-white"
        />
      ) : (
        <div className="rounded-md border border-border-subtle p-6 text-sm text-fg-muted">
          输入 App id 后点「加载」——资源来自 MCP server 的 ui://，由项我转成 HTML。
          App 里的 `ui/message` / `ui/update-model-context` 会经宿主转发到 agent。
        </div>
      )}
    </PageLayout.Content>
  );
}

export const mcpAppViewRuntime = defineViewRuntime(mcpAppViewDef, {
  slots: { wrap: ({ children }: { children: React.ReactNode }) => <>{children}</>, main: McpAppPanel },
});
