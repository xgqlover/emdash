// [XG-CUSTOM 2026-11-27] renderer 侧基址解析（覆盖值优先，其次探测 + 缓存）。
import { useEffect, useState } from 'react';
import {
  pickDotBase,
  normalizeDotBase,
  XG_DOT_CACHE_LS_KEY,
  XG_DOT_CANDIDATES,
  XG_DOT_OVERRIDE_LS_KEY,
} from '../api/dot-base';

function readLs(key: string): string | null {
  try {
    const v = localStorage.getItem(key);
    return v ? normalizeDotBase(v) : null;
  } catch {
    return null;
  }
}

let resolved: string | null = readLs(XG_DOT_OVERRIDE_LS_KEY) ?? readLs(XG_DOT_CACHE_LS_KEY);
let inflight: Promise<string | null> | null = null;

/** 同步拿已解析值（还没探到就是 null，调用方必须处理）。 */
export function xgDotBaseSync(): string | null {
  return resolved;
}

/** 解析基址：显式覆盖 > 已解析缓存 > 候选探测。 */
export function resolveXgDotBase(force = false): Promise<string | null> {
  const override = readLs(XG_DOT_OVERRIDE_LS_KEY);
  if (override) {
    resolved = override;
    return Promise.resolve(override);
  }
  if (!force && resolved) return Promise.resolve(resolved);
  if (inflight) return inflight;
  inflight = pickDotBase(XG_DOT_CANDIDATES)
    .then((hit) => {
      if (hit) {
        resolved = hit;
        try {
          localStorage.setItem(XG_DOT_CACHE_LS_KEY, hit);
        } catch {
          /* 存不进就算了，本次会话内仍然可用 */
        }
      }
      return hit;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** 组件用：先给已解析值，探到后自动更新；返回 null 表示当前不可达。 */
export function useXgDotBase(): string | null {
  const [base, setBase] = useState<string | null>(xgDotBaseSync());
  useEffect(() => {
    let alive = true;
    void resolveXgDotBase().then((hit) => {
      if (alive && hit) setBase(hit);
    });
    return () => {
      alive = false;
    };
  }, []);
  return base;
}
