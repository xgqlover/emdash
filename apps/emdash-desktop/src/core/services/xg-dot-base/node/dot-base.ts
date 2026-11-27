// [XG-CUSTOM 2026-11-27] 主进程侧基址解析（env 覆盖优先，其次探测 + 进程内缓存）。
import { pickDotBase, normalizeDotBase, XG_DOT_CANDIDATES } from '../api/dot-base';

let cached: string | null = null;
let inflight: Promise<string | null> | null = null;

export function dotBaseFromEnv(): string | null {
  const env = process.env.XG_DOT_BASE;
  return env ? normalizeDotBase(env) : null;
}

/** 解析基址；全不可达返回 null（调用方按各自的 fail-open 策略处理，但必须留日志）。 */
export async function resolveDotBaseNode(): Promise<string | null> {
  const env = dotBaseFromEnv();
  if (env) return env;
  if (cached) return cached;
  if (inflight) return inflight;
  inflight = pickDotBase(XG_DOT_CANDIDATES)
    .then((hit) => {
      if (hit) cached = hit;
      return hit;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}
