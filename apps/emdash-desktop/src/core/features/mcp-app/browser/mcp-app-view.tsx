// [XG-CUSTOM 2026-11-26] MCP App 宿主：sandbox iframe + 官方三种显示模式
//   渲染：GET <base>/v1/dot/mcp-app?app=<id>（sandbox=allow-scripts，无 same-origin）
//   上行：{ type:'ui/message' | 'ui/update-model-context' } → agent
//         { type:'ui/request-display-mode', mode }        → 宿主切模式
//   下行：ui/notifications/host-context-changed（displayMode/theme/尺寸/语言）
//         ui/notifications/tool-result（轮询 agent 事件）
//         ui/request-display-mode-result（回复请求）
import { PageLayout } from "@emdash/ui/react/patterns";
import { Button, Input } from "@emdash/ui/react/primitives";
import { useCallback, useEffect, useRef, useState } from "react";
import { defineViewRuntime } from "@core/primitives/views/react";
import { mcpAppViewDef } from "../contributions/views";
import { handleRpc, isRpc, type RpcCtx } from "./mcp-app-rpc";

const DEFAULT_BASE = "http://127.0.0.1:8096";
const LS_KEY = "xg.agentBase";
const LS_TOKEN_KEY = "xg.appToken";
const MODES = ["inline", "fullscreen", "pip"] as const;
type Mode = (typeof MODES)[number];

const MODE_LABEL: Record<Mode, string> = {
  inline: "内嵌",
  fullscreen: "全屏",
  pip: "浮窗",
};

function hostTheme(): "light" | "dark" {
  try {
    return document.documentElement.classList.contains("dark")
      ? "dark"
      : "light";
  } catch {
    return "light";
  }
}

// 宿主计算样式 → 规范里的 CSS 变量（App 在 srcdoc 里直接 var(--color-text-primary)）
function hostStyleVariables(): Record<string, string> {
  try {
    const cs = getComputedStyle(document.body);
    const root = getComputedStyle(document.documentElement);
    const v: Record<string, string> = {
      "--color-background-primary": cs.backgroundColor,
      "--color-text-primary": cs.color,
      "--color-border-primary": cs.borderTopColor,
      "--font-sans": cs.fontFamily,
      "--font-mono":
        root.getPropertyValue("--font-mono").trim() ||
        "ui-monospace, monospace",
      "--border-radius-md": "6px",
      "--border-radius-lg": "10px",
    };
    for (const k of Object.keys(v))
      if (!v[k] || v[k] === "rgba(0, 0, 0, 0)") delete v[k];
    return v;
  } catch {
    return {};
  }
}

function McpAppPanel() {
  const [appId, setAppId] = useState("artifact-card-v8");
  const [base, setBase] = useState(
    () => localStorage.getItem(LS_KEY) || DEFAULT_BASE,
  );
  const [token, setToken] = useState(
    () => localStorage.getItem(LS_TOKEN_KEY) || "",
  );
  // [XG-CUSTOM 2026-12-20] MCP App host 已迁 8096：远程访问 8096 要 token（?token=），本机回环免。
  const appUrl = (path: string): string => {
    const b = base.replace(/\/$/, "");
    const t = token.trim();
    if (!t) return `${b}${path}`;
    return `${b}${path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(t)}`;
  };
  const [src, setSrc] = useState("");
  const [last, setLast] = useState("");
  const [mode, setMode] = useState<Mode>("inline");
  const [height, setHeight] = useState(520);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const sinceRef = useRef(0);
  const modeRef = useRef<Mode>("inline");
  modeRef.current = mode;

  // 跨机：Windows 连 Linux 时 base 填 http://<linux-ip>:8096，token 填 8096 kb-token（本机回环免）
  const origin = (() => {
    try {
      return new URL(base).origin;
    } catch {
      return "";
    }
  })();

  const teardown = () => {
    frameRef.current?.contentWindow?.postMessage(
      { type: "ui/resource-teardown" },
      origin || "*",
    );
  };

  const load = () => {
    localStorage.setItem(LS_KEY, base);
    localStorage.setItem(LS_TOKEN_KEY, token.trim());
    if (src) teardown();
    sinceRef.current = 0;
    setSrc(
      appUrl(`/v1/dot/mcp-app/sandbox?app=${encodeURIComponent(appId)}`),
    );
  };

  const buildContext = useCallback(
    (next: Mode) => ({
      appId,
      theme: hostTheme(),
      displayMode: next,
      availableDisplayModes: [...MODES],
      containerDimensions:
        next === "inline" ? { maxHeight: 900 } : { height: 900 },
      locale: navigator.language,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      styles: { variables: hostStyleVariables() },
    }),
    [appId],
  );

  const pushCtx = useCallback(
    (next: Mode) => {
      const context = buildContext(next);
      frameRef.current?.contentWindow?.postMessage(
        {
          // [XG-CUSTOM 2026-12-04] 官方通知是 JSON-RPC：App 侧先判 message.jsonrpc === "2.0"。
          jsonrpc: "2.0",
          type: "ui/notifications/host-context-changed",
          method: "ui/notifications/host-context-changed",
          params: context,
          context,
        },
        origin || "*",
      );
    },
    [buildContext, origin],
  );

  const switchMode = useCallback(
    (next: Mode) => {
      setMode(next);
      pushCtx(next);
      setLast(`显示模式 → ${MODE_LABEL[next]}`);
      return next;
    },
    [pushCtx],
  );

  useEffect(() => {
    if (!src) return;
    const onMsg = async (e: MessageEvent) => {
      if (origin && e.origin !== origin) return; // 只认自己那台 agent
      const d = e.data;
      if (!d || typeof d !== "object") return;
      // 官方 SDK：JSON-RPC 2.0（先走这条，兼容老 type 消息）
      if (isRpc(d)) {
        const rpcCtx: RpcCtx = {
          appId,
          callTool: async (tool, args) => {
            const r = await fetch(
              appUrl("/v1/dot/mcp-app/invoke"),
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ app: appId, tool, args }),
              },
            );
            return (await r.json()) as {
              ok: boolean;
              result?: unknown;
              structured?: unknown;
              error?: string;
            };
          },
          sendMessage: async (text) => {
            const r = await fetch(
              appUrl("/v1/dot/mcp-app/message"),
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ app: appId, text }),
              },
            );
            return (await r.json()) as { ok: boolean; error?: string };
          },
          patchCtx: async (patch) => {
            const r = await fetch(
              appUrl("/v1/dot/mcp-app/ctx"),
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ app: appId, patch }),
              },
            );
            return (await r.json()) as { ok: boolean; error?: string };
          },
          openLink: (url) => {
            if (!/^https?:\/\//i.test(url)) return false;
            window.open(url, "_blank", "noopener");
            return true;
          },
          requestMode: (m) =>
            switchMode(
              ((MODES as readonly string[]).includes(m) ? m : "inline") as Mode,
            ),
          hostContext: () => buildContext(modeRef.current),
        };
        const resp = await handleRpc(d, rpcCtx);
        setLast(`rpc ${d.method}${resp ? "" : "（通知）"}`);
        if (resp)
          frameRef.current?.contentWindow?.postMessage(resp, origin || "*");
        return;
      }
      const t = String(d.type || "");
      try {
        if (t === "ui/message") {
          const r = await fetch(
            appUrl("/v1/dot/mcp-app/message"),
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ app: appId, text: String(d.text || "") }),
            },
          );
          setLast(`ui/message → ${r.status}`);
        } else if (t === "ui/update-model-context") {
          const r = await fetch(
            appUrl("/v1/dot/mcp-app/ctx"),
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ app: appId, patch: d.patch || {} }),
            },
          );
          setLast(`ui/update-model-context → ${r.status}`);
        } else if (t === "ui/request-display-mode") {
          const want = String(d.mode || "");
          const next = (MODES as readonly string[]).includes(want)
            ? (want as Mode)
            : modeRef.current;
          switchMode(next);
          frameRef.current?.contentWindow?.postMessage(
            { type: "ui/request-display-mode-result", mode: next },
            origin || "*",
          );
        } else if (t === "ui/notifications/sandbox-proxy-ready") {
          const r = await fetch(
            appUrl(`/v1/dot/mcp-app/html?app=${encodeURIComponent(appId)}`),
          );
          const d2 = await r.json();
          if (!d2.ok || !d2.html) {
            setLast(`App 资源为空：${d2.error || r.status}`);
            return;
          }
          frameRef.current?.contentWindow?.postMessage(
            {
              type: "ui/notifications/sandbox-resource-ready",
              html: d2.html,
              csp: d2.csp || "",
              hostOrigin: window.location.origin,
              styles: { variables: hostStyleVariables() },
              permissions: Array.isArray(d2.permissions) ? d2.permissions : [],
            },
            origin || "*",
          );
          setLast("sandbox→App 已装载");
        } else if (t === "ui/notifications/size-changed") {
          const h = Number(d.height);
          if (Number.isFinite(h) && h > 0)
            setHeight(Math.min(900, Math.max(240, Math.round(h))));
        } else if (t === "ui/open-link") {
          const url = String(d.url || "");
          if (/^https?:\/\//i.test(url)) window.open(url, "_blank", "noopener");
        }
      } catch (err) {
        setLast(`${t} → 失败：${String(err)}`);
      }
    };
    window.addEventListener("message", onMsg);
    // 下行：宿主把工具结果推回 App（官方 ui/notifications/tool-result）
    const timer = window.setInterval(async () => {
      try {
        const r = await fetch(
          appUrl(`/v1/dot/mcp-app/events?app=${encodeURIComponent(appId)}&since=${sinceRef.current}`),
        );
        const d = await r.json();
        for (const ev of d.events || []) {
          sinceRef.current = Math.max(
            sinceRef.current,
            parseInt(String(ev.id).split("-")[0], 10) || 0,
          );
          const payload =
            ev.structured !== undefined && ev.structured !== null
              ? {
                  content: [{ type: "text", text: String(ev.result ?? "") }],
                  structuredContent: ev.structured,
                }
              : ev.result;
          frameRef.current?.contentWindow?.postMessage(
            {
              // [XG-CUSTOM 2026-12-04] 官方通知是 JSON-RPC（App 先判 message.jsonrpc==="2.0"），
              //   结构是 method + params.result.structuredContent；只发 type/result
              //   open-design 的 brief-resource 会静默丢弃。
              jsonrpc: "2.0",
              type: "ui/notifications/tool-result",
              method: "ui/notifications/tool-result",
              params: { result: payload },
              result: payload, // 兼容只读 message.result 的老 App
              tool: ev.tool,
              ok: ev.ok,
            },
            origin || "*",
          );
        }
      } catch {
        /* 轮询失败不打扰用户 */
      }
    }, 1500);
    return () => {
      window.removeEventListener("message", onMsg);
      window.clearInterval(timer);
    };
  }, [src, origin, base, appId, switchMode, buildContext]);

  useEffect(() => {
    return () => {
      frameRef.current?.contentWindow?.postMessage(
        { type: "ui/resource-teardown" },
        origin || "*",
      );
    };
  }, [origin]);

  // 主题实时跟随：系统偏好 + 宿主 html 的 class/data-theme
  useEffect(() => {
    if (!src) return;
    let timer = 0;
    const bump = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => pushCtx(modeRef.current), 120);
    };
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", bump);
    let mo: MutationObserver | null = null;
    try {
      mo = new MutationObserver(bump);
      mo.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class", "data-theme"],
      });
    } catch {
      /* 没有 MutationObserver 就只跟系统偏好 */
    }
    return () => {
      window.clearTimeout(timer);
      mq.removeEventListener("change", bump);
      mo?.disconnect();
    };
  }, [src, pushCtx]);

  // 首次加载/切换 App：补一次上下文握手
  useEffect(() => {
    if (!src) return;
    const t = window.setTimeout(() => pushCtx(modeRef.current), 400);
    return () => window.clearTimeout(t);
  }, [src, pushCtx]);

  const frame = src ? (
    <iframe
      ref={frameRef}
      title="mcp-app"
      src={src}
      sandbox="allow-scripts"
      style={mode === "inline" ? { height } : { height: "100%" }}
      className={
        mode === "inline"
          ? "w-full rounded-md border border-border-subtle bg-white"
          : "h-full w-full border-0 bg-white"
      }
    />
  ) : (
    <div className="rounded-md border border-border-subtle p-6 text-sm text-fg-muted">
      输入 App id 后点「加载」——资源来自 MCP server 的 ui://，由项我转成 HTML。
      App 可发 `ui/message` / `ui/update-model-context` /
      `ui/request-display-mode`。
    </div>
  );

  const toolbar = (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        value={appId}
        onChange={(e) => setAppId(e.target.value)}
        placeholder="app id（如 artifact-card-v8）"
        className="max-w-[200px]"
      />
      <Input
        value={base}
        onChange={(e) => setBase(e.target.value)}
        placeholder="MCP App 地址（8096）"
        className="max-w-[240px]"
      />
      <Input
        value={token}
        onChange={(e) => setToken(e.target.value)}
        placeholder="8096 token（远程填；本机免）"
        className="max-w-[200px]"
      />
      <Button onClick={load}>加载</Button>
      <div className="flex items-center gap-1">
        {MODES.map((m) => (
          <Button
            key={m}
            variant={mode === m ? "primary" : "ghost"}
            onClick={() => switchMode(m)}
            disabled={!src}
          >
            {MODE_LABEL[m]}
          </Button>
        ))}
      </div>
      <span className="text-xs text-fg-muted">
        sandbox=allow-scripts · {last || "等待 App 消息"}
      </span>
    </div>
  );

  if (mode === "fullscreen" && src) {
    return (
      <div className="fixed inset-0 z-50 flex flex-col bg-bg">
        <div className="border-b border-border-subtle p-2">{toolbar}</div>
        <div className="min-h-0 flex-1 p-2">{frame}</div>
      </div>
    );
  }

  if (mode === "pip" && src) {
    return (
      <PageLayout.Content className="space-y-3 overflow-auto p-4">
        {toolbar}
        <div className="text-sm text-fg-muted">App 在右下角浮窗里。</div>
        <div className="fixed right-4 bottom-4 z-40 flex h-[520px] w-[380px] flex-col overflow-hidden rounded-lg border border-border-subtle bg-bg shadow-lg">
          <div className="flex items-center justify-between border-b border-border-subtle px-2 py-1">
            <span className="truncate text-xs text-fg-muted">{appId}</span>
            <Button variant="ghost" onClick={() => switchMode("inline")}>
              收回
            </Button>
          </div>
          <div className="min-h-0 flex-1">{frame}</div>
        </div>
      </PageLayout.Content>
    );
  }

  return (
    <PageLayout.Content className="space-y-3 overflow-auto p-4">
      {toolbar}
      {frame}
    </PageLayout.Content>
  );
}

export const mcpAppViewRuntime = defineViewRuntime(mcpAppViewDef, {
  slots: {
    wrap: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    main: McpAppPanel,
  },
});
