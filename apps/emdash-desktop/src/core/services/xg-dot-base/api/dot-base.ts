// [XG-CUSTOM 2026-11-27] 「项我球」HTTP 基址的唯一解析点。
//
// 历史坑（2026-11-27 真机）：console-section / kaneo-task-badge / task-cabin-bridge /
// xiangwo-view 各自写死 `http://192.168.15.195:8900`（旧 WiFi 地址）。换线后 Windows 走 4G、
// 没有到 192.168.15.0/24 的路由 ⇒ 四处全连不上，表现为：
//   · 中控台「状态接口不通（8900）」
//   · 任务头 Kaneo/T5 徽标空白
//   · 新建 task 时 `T5 cabin bind failed: This operation was aborted`（3 秒超时）
//   · 「项我」面板发消息失败
// 现在统一走这里：覆盖值 → 候选探测（首个 /v1/models 200 的）→ 缓存。
// ⚠️ 长期方向是「按当前主机连接推导地址」，候选表只是兜底；候选全不可达时调用方必须显式报错，
//   不许静默（见 AGENTS 铁律：写死地址 = 静默断且汇报仍成功）。

export const XG_DOT_OVERRIDE_LS_KEY = 'xg.dotBase';
export const XG_DOT_CACHE_LS_KEY = 'xg.dotBase.resolved';

/** 候选基址（顺序即优先级）。 */
export const XG_DOT_CANDIDATES: readonly string[] = [
  'http://10.239.5.174:8900', // ZeroTier：跨网唯一稳定路径
  'http://192.168.1.6:8900', // 光猫直连（千兆口）
  'http://192.168.15.195:8900', // 旧 WiFi（保留兼容，等价旧默认值）
  'http://127.0.0.1:8900', // 桌面版与项我跑在同一台 Linux 上时
];

export function normalizeDotBase(base: string): string {
  return String(base || '').trim().replace(/\/+$/, '');
}

/** 单个基址可达性（/v1/models 200 即视为可达）。 */
export async function probeDotBase(base: string, timeoutMs = 1500): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${normalizeDotBase(base)}/v1/models`, {
      cache: 'no-store',
      signal: ctrl.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** 依次探测候选，返回首个可达基址；全不可达返回 null（调用方负责显式报错）。 */
export async function pickDotBase(candidates: readonly string[]): Promise<string | null> {
  const seen = new Set<string>();
  for (const raw of candidates) {
    const base = normalizeDotBase(raw);
    if (!base || seen.has(base)) continue;
    seen.add(base);
    if (await probeDotBase(base)) return base;
  }
  return null;
}
