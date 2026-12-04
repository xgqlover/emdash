// [XG-CUSTOM 2026-11-26] MCP Apps JSON-RPC 2.0 兼容层
//   官方 SDK 的 App 发的是 { jsonrpc:'2.0', id, method, params }；
//   我们原来只认 { type } 简化消息。这里把 method 翻成同样的动作，
//   返回标准 result / error，宿主负责 postMessage 回去。
//   规范：SEP-1865，方法名见 apps.mdx 的 "Requests" 与 "Notifications" 两节。

export type RpcCtx = {
  appId: string;
  /** 工具调用：走 agent /v1/dot/mcp-app/invoke */
  callTool: (tool: string, args: Record<string, unknown>) => Promise<{ ok: boolean; result?: unknown; structured?: unknown; error?: string }>;
  sendMessage: (text: string) => Promise<{ ok: boolean; error?: string }>;
  patchCtx: (patch: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  openLink: (url: string) => boolean;
  requestMode: (mode: string) => string;
  hostContext: () => Record<string, unknown>;
};

export function isRpc(d: unknown): d is { jsonrpc: string; id?: unknown; method: string; params?: unknown } {
  const m = d as { jsonrpc?: unknown; method?: unknown } | null;
  return !!m && m.jsonrpc === '2.0' && typeof m.method === 'string';
}

const err = (code: number, message: string) => ({ code, message });

/** 处理一条 JSON-RPC；通知（无 id）返回 null，请求返回完整响应对象 */
export async function handleRpc(
  msg: { id?: unknown; method: string; params?: unknown },
  ctx: RpcCtx,
): Promise<Record<string, unknown> | null> {
  const p = (msg.params || {}) as Record<string, unknown>;
  const id = msg.id;
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id, error: err(code, message) });

  try {
    switch (msg.method) {
      case 'ui/initialize':
        return reply({
          protocolVersion: '2026-01-26',
          hostInfo: { name: 'emdash-xiangwo', version: '1.2.160' },
          hostCapabilities: {
            tools: {},
            openLinks: {},
            displayModes: { availableDisplayModes: ['inline', 'fullscreen', 'pip'] },
          },
          hostContext: ctx.hostContext(),
        });

      case 'ui/notifications/initialized':
      case 'ui/notifications/size-changed':
      case 'notifications/initialized':
        return null;

      case 'ping':
        return reply({});

      case 'tools/call': {
        const tool = String(p.name || '');
        if (!tool) return fail(-32602, 'missing tool name');
        const args = (p.arguments || {}) as Record<string, unknown>;
        const r = await ctx.callTool(tool, args);
        if (!r.ok) {
          return reply({
            content: [{ type: 'text', text: String(r.error || 'tool failed') }],
            isError: true,
          });
        }
        const text = typeof r.result === 'string' ? r.result : JSON.stringify(r.result ?? null);
        // [XG-CUSTOM 2026-12-04] 官方 tools/call 要带 structuredContent；open-design 的
        //   confirm_brief 在 App 侧读 result.structuredContent，只回 text 会被判 invalid。
        const out: Record<string, unknown> = { content: [{ type: 'text', text }], isError: false };
        if (r.structured !== undefined && r.structured !== null) out.structuredContent = r.structured;
        return reply(out);
      }

      case 'ui/message': {
        const text = String(p.text || (p.content as { text?: string } | undefined)?.text || '');
        const r = await ctx.sendMessage(text);
        if (!r.ok) return fail(-32603, String(r.error || 'message failed'));
        return reply({});
      }

      case 'ui/update-model-context': {
        const patch = (p.patch || p.content || {}) as Record<string, unknown>;
        const r = await ctx.patchCtx(patch);
        if (!r.ok) return fail(-32603, String(r.error || 'ctx failed'));
        return reply({});
      }

      case 'ui/open-link': {
        const url = String(p.url || '');
        return ctx.openLink(url) ? reply({}) : fail(-32602, 'only http(s) links are allowed');
      }

      case 'ui/request-display-mode': {
        const mode = String(p.mode || 'inline');
        return reply({ mode: ctx.requestMode(mode) });
      }

      case 'ui/resource-teardown':
        return reply({});

      default:
        return fail(-32601, `method not found: ${msg.method}`);
    }
  } catch (e) {
    return fail(-32603, String((e as Error)?.message || e));
  }
}
