// [XG 2026-11-26] 8900 基址解析：Windows 客户端可能不在 LAN，也可能走 Tailscale；
// `xg.dotBase` 优先，其次 Tailscale IP，最后 LAN IP。结果缓存 60s，避免每条请求都探测。
const CANDIDATES = [
  (() => {
    try {
      return localStorage.getItem('xg.dotBase')?.replace(/\/$/, '') ?? '';
    } catch {
      return '';
    }
  })(),
  'http://100.125.4.119:8900',
  'http://192.168.15.195:8900',
].filter(Boolean);

let cached: { base: string; at: number } | null = null;

export async function getDotBase(): Promise<string> {
  if (cached && Date.now() - cached.at < 60_000) return cached.base;
  for (const base of CANDIDATES) {
    try {
      const res = await fetch(`${base}/v1/dot/live`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) {
        cached = { base, at: Date.now() };
        return base;
      }
    } catch {
      // try next
    }
  }
  return CANDIDATES[0] ?? '';
}
