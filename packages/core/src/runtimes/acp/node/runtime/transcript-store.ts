// [XG-CUSTOM 2026-12-08] 聊天历史落盘：把已提交 transcript 存到宿主 state 目录，
// 会话冷启动时回灌。背景（真机取证）：历史只活在 ACP 激活期的内存里，而我们的两个
// provider 都不回放 —— PD 声明 loadSession:false（stateless），dsh 只广告
// sessionCapabilities.resume、不实现 session/load。于是客户端重启/空闲回收后重新打开
// 会话，`getHistory` 只剩一个空的全新会话 ⇒ 聊天窗「历史不显示」。
//
// 只存**已提交**的 turn（不含流式中的 activeTurn），按会话一个 JSON，原子写。
// 读取失败/损坏一律当“没有历史”，绝不阻断打开会话。
//
// turn id 每轮激活都从 `<conversation>:turn:0` 重新数，跨激活会撞 id。所以每条落盘
// turn 额外带一个 `_xgGen`（写入时的 generation）：既用来判“同一激活又读了一次”，
// 也用来在返回前给撞 id 的旧 turn 加后缀。返回给客户端前 `_xgGen` 会被剥掉。

import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Logger } from '@emdash/shared/logger';
import type { TranscriptPosition, TranscriptTurn } from '#runtimes/acp/api';

/** 落盘/读取过程中带 generation 的 turn；发到客户端前必须 strip。 */
export type StoredTurn = TranscriptTurn & { _xgGen?: string };

export type PersistedTranscript = {
  version: 1;
  position: TranscriptPosition;
  savedAt: number;
  turns: StoredTurn[];
};

/** 单个会话最多留 300 个 turn；聊天窗一次只取 100，足够翻回很久。 */
const MAX_TURNS = 300;
/** 流式期间 onTranscriptChanged 很密，合并写盘。 */
const WRITE_DELAY_MS = 400;
const GEN_KEY = '_xgGen';

function isPersisted(value: unknown): value is PersistedTranscript {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (v.version !== 1 || !Array.isArray(v.turns)) return false;
  const p = v.position;
  return (
    !!p &&
    typeof p === 'object' &&
    typeof (p as Record<string, unknown>).generation === 'string' &&
    typeof (p as Record<string, unknown>).historyRevision === 'number'
  );
}

export class TranscriptStore {
  private readonly cache = new Map<string, PersistedTranscript | null>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly writes = new Map<string, Promise<void>>();
  private disposed = false;

  constructor(
    private readonly directory: string | null,
    private readonly logger?: Pick<Logger, 'warn'>
  ) {}

  private file(conversationId: string): string {
    // conversationId 是 uuid；仍然收一下非法字符，别让任何来源造出路径穿越。
    return join(this.directory!, `${conversationId.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
  }

  async load(conversationId: string): Promise<PersistedTranscript | null> {
    if (!this.directory) return null;
    if (this.cache.has(conversationId)) return this.cache.get(conversationId) ?? null;
    let value: PersistedTranscript | null = null;
    try {
      const raw = await readFile(this.file(conversationId), 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (isPersisted(parsed)) value = parsed;
    } catch {
      // missing / unreadable / corrupt: treat as no history.
    }
    // [XG-CUSTOM 2026-12-11] 旧文件里可能已经有“同 items 的克隆 turn”（见 dedupeTurnBodies）。
    // 读盘时清一次：缓存/回给客户端都是干净的；正常退出 dispose 落盘时写回，文件自愈。
    if (value) {
      const turns = dedupeTurnBodies(value.turns);
      if (turns.length !== value.turns.length) value = { ...value, turns };
    }
    if (!this.disposed) this.cache.set(conversationId, value);
    return value;
  }

  /** 合并写：同一会话 400ms 内多次调用只写最后一次快照。 */
  save(
    conversationId: string,
    turns: readonly StoredTurn[],
    position: TranscriptPosition
  ): void {
    if (!this.directory || this.disposed) return;
    const trimmed = turns.slice(-MAX_TURNS);
    const snapshot: PersistedTranscript = {
      version: 1,
      position: {
        ...position,
        lastCommittedTurnSeq: trimmed.at(-1)?.seq ?? position.lastCommittedTurnSeq,
      },
      savedAt: Date.now(),
      turns: structuredClone(trimmed),
    };
    this.cache.set(conversationId, snapshot);
    const pending = this.timers.get(conversationId);
    if (pending) clearTimeout(pending);
    const timer = setTimeout(() => {
      this.timers.delete(conversationId);
      void this.flush(conversationId, snapshot);
    }, WRITE_DELAY_MS);
    timer.unref?.();
    this.timers.set(conversationId, timer);
  }

  private flush(conversationId: string, snapshot: PersistedTranscript): Promise<void> {
    const previous = this.writes.get(conversationId) ?? Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(async () => {
        await mkdir(this.directory!, { recursive: true });
        const target = this.file(conversationId);
        const tmp = `${target}.tmp-${process.pid}`;
        await writeFile(tmp, JSON.stringify(snapshot), 'utf8');
        await rename(tmp, target);
      })
      .catch((error: unknown) => {
        this.logger?.warn('TranscriptStore: failed to persist transcript', {
          conversationId,
          error,
        });
        void unlink(`${this.file(conversationId)}.tmp-${process.pid}`).catch(() => {});
      })
      .finally(() => {
        if (this.writes.get(conversationId) === next) this.writes.delete(conversationId);
      });
    this.writes.set(conversationId, next);
    return next;
  }

  /** 删除会话时顺手清掉（可选调用）。 */
  async remove(conversationId: string): Promise<void> {
    this.cache.delete(conversationId);
    const timer = this.timers.get(conversationId);
    if (timer) clearTimeout(timer);
    this.timers.delete(conversationId);
    if (!this.directory) return;
    await unlink(this.file(conversationId)).catch(() => {});
  }

  /** 测试/退场：把还没落盘的快照刷掉，再等在飞的写完成。 */
  async dispose(): Promise<void> {
    this.disposed = true;
    for (const [conversationId, timer] of this.timers) {
      clearTimeout(timer);
      const snapshot = this.cache.get(conversationId);
      if (snapshot) void this.flush(conversationId, snapshot);
    }
    this.timers.clear();
    await Promise.allSettled([...this.writes.values()]);
    this.writes.clear();
  }
}

/**
 * [XG-CUSTOM 2026-12-09] provider 在 `session/load` 里**回放**了历史 ⇒ 这次 live 就是权威历史，
 * 落盘必须**替换**而不是追加。
 *
 * 病根：12-08 的合并逻辑假设 provider 不回放，把每次激活的 live 当“新 turn”追加；
 * 同一天 PD 打开了 loadSession，于是每重开一次就把整段历史再加一份（真机：turn:0 出现 6 次）。
 */
export function replaceTranscriptTurns(
  live: readonly TranscriptTurn[],
  generation: string
): StoredTurn[] {
  return live
    .map((turn) => ({ ...turn, [GEN_KEY]: generation }))
    .sort((a, b) => a.seq - b.seq);
}

/**
 * [XG-CUSTOM 2026-12-08] 旧（落盘）+ 新（本次激活）turn 合并。
 *
 * provider 不回放时，新激活的 turn seq 从 0 重新数，会和旧 seq 撞上。撞上就把
 * 新 turn 整体平移到旧 max seq 之后；不撞（真回放/续接）就按原 seq 排。
 * 同一激活的 turn（文件里 `_xgGen` 已等于本次 generation）不重复追加。
 */
export function mergeTranscriptTurns(
  persisted: readonly StoredTurn[],
  live: readonly TranscriptTurn[],
  liveGeneration: string
): StoredTurn[] {
  const saved = new Set(
    persisted
      .filter((turn) => turn._xgGen === liveGeneration)
      .map((turn) => turn.id)
  );
  const fresh = live.filter((turn) => !saved.has(turn.id));
  if (fresh.length === 0) return [...persisted].sort((a, b) => a.seq - b.seq);
  const lastPersistedSeq = persisted.reduce((max, turn) => Math.max(max, turn.seq), -1);
  const firstLiveSeq = fresh.reduce((min, turn) => Math.min(min, turn.seq), Number.POSITIVE_INFINITY);
  const offset =
    persisted.length > 0 && firstLiveSeq <= lastPersistedSeq
      ? lastPersistedSeq + 1 - firstLiveSeq
      : 0;
  const appended = fresh.map((turn) => ({
    ...turn,
    seq: offset === 0 ? turn.seq : turn.seq + offset,
    [GEN_KEY]: liveGeneration,
  }));
  return [...persisted, ...appended].sort((a, b) => a.seq - b.seq);
}

/**
 * [XG-CUSTOM 2026-12-11] 同一条 turn 被回放/克隆成多条：turn id 和 seq 不同，但 items
 * **逐字相同**（连 item id、user 的 provider message id 都一样）。
 *
 * 真机：47a94d4c 的 turn:0/turn:1/turn:2 共用同一组 item id，聊天窗把第一问第一答
 * 显示了三遍，用户以为后面的问题丢了（durable 里其实 4 问全答）。
 *
 * item id 是 turn 作用域合成的（`${turnId}:message:...`），跨 turn 不可能合法相同 ⇒
 * 用 item id 集合做身份。重复的只保留 seq 最大的一条（最新状态最全），其余丢弃。
 * 没有 item 的 turn（纯占位）不参与，避免误删。
 */
export function dedupeTurnBodies(turns: readonly StoredTurn[]): StoredTurn[] {
  if (turns.length < 2) return [...turns];
  const ordered = [...turns].sort((a, b) => a.seq - b.seq);
  const kept = new Map<string, { index: number; turnId: string }>();
  const dropped = new Set<number>();
  for (let i = 0; i < ordered.length; i++) {
    const turn = ordered[i];
    const signature = turnBodySignature(turn);
    if (signature === null) continue;
    const previous = kept.get(signature);
    // 同 turn id 的多条是“跨激活重号”（dedupeTurnIds 会加后缀区分），不是克隆，不能丢。
    // 只有 id 不同、items 却逐字相同，才是同一条被回放/克隆。
    if (previous !== undefined && previous.turnId !== turn.id) dropped.add(previous.index);
    kept.set(signature, { index: i, turnId: turn.id });
  }
  if (dropped.size === 0) return ordered;
  return ordered.filter((_, index) => !dropped.has(index));
}

function turnBodySignature(turn: StoredTurn): string | null {
  const items = Array.isArray(turn.items) ? turn.items : [];
  if (items.length === 0) return null;
  const ids = items
    .map((item) => (item && typeof item === 'object' ? (item as { id?: unknown }).id : null))
    .filter((id): id is string => typeof id === 'string' && id.length > 0)
    .sort();
  if (ids.length === 0) return null;
  return ids.join('\u0000');
}

/**
 * [XG-CUSTOM 2026-12-10] 同一份历史里就有撞 id 的 turn（旧+新都被 merge 进落盘，而
 * 当前激活时 live 为空/回放），`uniquifyPersistedTurns` 的“旧 vs 本次 live”覆盖不到，
 * 于是两条 turn 带着同一个 id 发给客户端：`applyPage` 的 `Map<turn.id>` 会吞掉一条，
 * 两条 assistant 的 item id 也同名 ⇒ 高度缓存/锚点共用一个槽位，消息叠在一起。
 *
 * 这里按 seq 从后往前保 id（最新那条保留 canonical id，正在用的引用不失效），
 * 给更早的重复 turn 加 `<gen>` 后缀，并把以 turn id 为前缀的 item id 一起改掉。
 */
export function dedupeTurnIds(turns: readonly StoredTurn[]): StoredTurn[] {
  const bodies = dedupeTurnBodies(turns);
  if (bodies.length < 2) return bodies;
  const ordered = bodies;
  const seen = new Set<string>();
  const out: StoredTurn[] = new Array(ordered.length);
  for (let i = ordered.length - 1; i >= 0; i--) {
    const turn = ordered[i];
    if (!seen.has(turn.id)) {
      seen.add(turn.id);
      out[i] = turn;
      continue;
    }
    const base = `${turn.id}@${(turn._xgGen ?? 'dup').slice(0, 8)}`;
    let nextId = base;
    let n = 1;
    while (seen.has(nextId)) nextId = `${base}-${++n}`;
    seen.add(nextId);
    out[i] = renameIds(turn, turn.id, nextId);
  }
  return out;
}

/**
 * 同一会话不同激活的 turn id 都会从 `<conversation>:turn:0` 重新数，直接拼在一起
 * 会被客户端按 id 去重而丢掉旧的。这里给“和本次激活撞 id”的旧 turn 加 generation 后缀，
 * 并把 item 里以 turn id 为前缀的 id 一起改掉（聊天窗按 item id 做锚点/查找）。
 */
export function uniquifyPersistedTurns(
  persisted: readonly StoredTurn[],
  live: readonly TranscriptTurn[]
): StoredTurn[] {
  if (live.length === 0) return [...persisted];
  const liveIds = new Set(live.map((turn) => turn.id));
  return persisted.map((turn) => {
    if (!liveIds.has(turn.id)) return turn;
    const nextId = `${turn.id}@${(turn._xgGen ?? 'older').slice(0, 8)}`;
    return renameIds(turn, turn.id, nextId);
  });
}

/** 发到客户端前剥掉落盘私有的 generation 字段。 */
export function toWireTurns(turns: readonly StoredTurn[]): TranscriptTurn[] {
  return turns.map((turn) => {
    if (turn[GEN_KEY] === undefined) return turn;
    const { [GEN_KEY]: _generation, ...rest } = turn;
    return rest;
  });
}

function renameIds<T>(value: T, from: string, to: string): T {
  if (Array.isArray(value)) {
    return value.map((entry) => renameIds(entry, from, to)) as unknown as T;
  }
  if (!value || typeof value !== 'object') return value;
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(source)) {
    if (
      key === 'id' &&
      typeof entry === 'string' &&
      (entry === from || entry.startsWith(`${from}:`))
    ) {
      out[key] = `${to}${entry.slice(from.length)}`;
    } else {
      out[key] = renameIds(entry, from, to);
    }
  }
  return out as T;
}
