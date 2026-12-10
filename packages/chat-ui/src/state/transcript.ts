import type { HistoryPage, TranscriptSnapshot } from '@emdash/core/runtimes/acp/api/client';
import { batch, createSignal } from 'solid-js';
import { createStore, reconcile, unwrap } from 'solid-js/store';
import type { ChatItem, TranscriptTurn } from '@/model';

/**
 * Global turn lifecycle status.
 *
 * - `'generating'` — the agent is actively streaming content.
 * - `'cancelled'`  — the host called commit('cancelled'); stays until next turn.
 * - `'done'`       — the turn completed normally, or no turn has run yet.
 */
export type TurnStatus = 'generating' | 'cancelled' | 'done';

export type TranscriptState = {
  readonly committedTurns: readonly TranscriptTurn[];
  /** History plus observed outgoing turns awaiting authoritative history. */
  readonly displayTurns: readonly TranscriptTurn[];
  readonly activeTurnSnapshot: TranscriptTurn | null;
  readonly turnStatus: TurnStatus;
};

// ── ChatHistory ────────────────────────────────────────────────────────────────

export type ChatHistory = {
  /** All committed turns. Reactive: reading inside a memo/effect tracks identity changes. */
  get(): readonly TranscriptTurn[];
  /**
   * Replace the entire committed history and reset activeTurn.
   * Rebuilds the id map. Prefer for initial load / session replay.
   */
  seed(turns: readonly TranscriptTurn[]): void;
  /** Replace history, preserving the live turn unless that same turn is now committed. */
  replace(turns: readonly TranscriptTurn[]): void;
  /**
   * Prepend older turns before the current committed history (pagination).
   * Stable object references required — identity-keyed caches key by ref.
   * Rebuilds the id map (O(total)).
   */
  prepend(turns: readonly TranscriptTurn[]): void;
  /**
   * Append turns after the current committed history (commit path / bulk add).
   * Patches the id map incrementally (O(new)).
   */
  append(turns: readonly TranscriptTurn[]): void;
};

// ── ActiveTurn ─────────────────────────────────────────────────────────────────

export type ActiveTurn = {
  /**
   * The current desired snapshot — the full intended turn state, including any
   * text that may still be buffered in an overlying smoother. Callers that want
   * to extend the turn should read from here.
   */
  get(): TranscriptTurn | null;
  /**
   * Replace the active turn with a full snapshot and set the status.
   *
   * Uses reconcile(key:'id') so in-place text growth only patches the changed
   * message node (O(activeTurn), not O(total)).
   *
   * - Pass `null` to clear the turn (e.g. after commit).
   * - Stable item `id` fields are required for reconcile to work correctly.
   * - The host is authoritative; chat-ui does not assume it is the sole writer.
   */
  set(turn: TranscriptTurn | null, _status?: TurnStatus): void;
  commit(status?: 'done' | 'cancelled'): void;
};

// ── TranscriptApi ──────────────────────────────────────────────────────────────

export type TranscriptApi = {
  /** Imperative history write surface (seed / prepend / append). */
  history: ChatHistory;
  /** Apply a coherent live snapshot. Returns whether history needs catching up. */
  observe(snapshot: TranscriptSnapshot | null): boolean;
  /** Merge only the page's authoritative range; reject obsolete responses. */
  applyPage(page: HistoryPage): boolean;
  readonly needsHistory: boolean;
  /** Controlled active-turn write surface (set / commit). */
  activeTurn: ActiveTurn;
  /** Reactive read facade — consumed by ChatRoot and helpers. */
  readonly state: TranscriptState;
  /** Returns the transcript item with the given id, or undefined if not found. */
  findItemById(id: string): ChatItem | undefined;
  /** Clear all state (e.g. at the start of a replay). */
  reset(): void;
};

// ── Helpers ────────────────────────────────────────────────────────────────────

function finalizeCompatItem(item: ChatItem): ChatItem {
  if (item.kind === 'message' && 'streaming' in item) {
    return { ...item, streaming: false } as ChatItem;
  }
  if ('status' in item && item.status === 'running') return { ...item, status: 'done' } as ChatItem;
  if (item.kind === 'plan') return { ...item, streaming: false } as ChatItem;
  return item;
}

// [XG-CUSTOM 2026-12-10] 历史撞 id 兜底：同一会话不同激活的 turn 都从
// `<conversation>:turn:0` 重新数，落盘/回放会带出两条同 id 的 turn；服务端 12-09
// 只处理了「旧 vs 本次 live」，同一份历史内部撞 id 仍会漏过来。客户端按 turn.id
// 去重（applyPage 的 Map）会吞掉一条，两条 assistant 的 item id 也同名 ⇒ 高度
// 缓存/滚动锚点共用一个槽位，整段消息叠在一起。这里在入库前再兜一层。
function renameIdsDeep<T>(value: T, from: string, to: string): T {
  if (Array.isArray(value)) {
    return value.map((entry) => renameIdsDeep(entry, from, to)) as unknown as T;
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
      out[key] = renameIdsDeep(entry, from, to);
    }
  }
  return out as T;
}

function ensureUniqueTurnIds(turns: readonly TranscriptTurn[]): readonly TranscriptTurn[] {
  if (turns.length < 2) return turns;
  const seen = new Set<string>();
  const out: TranscriptTurn[] = new Array(turns.length);
  // 从尾部（最新）往前保 id：正在用的 active 引用都是最新那条。
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (!seen.has(turn.id)) {
      seen.add(turn.id);
      out[i] = turn;
      continue;
    }
    let nextId = `${turn.id}@${i}`;
    let n = 1;
    while (seen.has(nextId)) nextId = `${turn.id}@${i}-${++n}`;
    seen.add(nextId);
    out[i] = renameIdsDeep(turn, turn.id, nextId);
  }
  return out;
}

// [XG-CUSTOM 2026-12-10] 提交事件丢失留下的“幽灵回合”：内容与已提交的一轮完全相同，
// 但 id/seq 不同（断线重连前后各生成了一份）。它不是新消息，只是同一段被渲染两次。
// 判据用“首条 user 文本 + 末条 assistant 文本”整体相等 + seq 距离 <= 8，避免误伤
// 正常重复提问（回答通常不同）。
function turnSignature(turn: TranscriptTurn): string | null {
  const items = turn.items as { kind?: string; role?: string; text?: string }[];
  const user = items.find((item) => item.kind === 'message' && item.role === 'user');
  const assistant = [...items]
    .reverse()
    .find((item) => item.kind === 'message' && item.role === 'assistant');
  const u = (user?.text ?? '').trim();
  const a = (assistant?.text ?? '').trim();
  if (!u || !a) return null;
  return `${turn.initiator}|${u}|${a}`;
}

function assertOrderedTurns(turns: readonly TranscriptTurn[], source: string): void {
  if (!import.meta.env.DEV) return;
  for (let i = 1; i < turns.length; i++) {
    if (turns[i - 1].seq > turns[i].seq) {
      console.error(
        `[chat-ui] ${source} received out-of-order TranscriptTurn seq values: ` +
          `${turns[i - 1].id} (${turns[i - 1].seq}) before ${turns[i].id} (${turns[i].seq}).`
      );
      return;
    }
  }
}

function assertOrderedItems(turn: TranscriptTurn): void {
  if (!import.meta.env.DEV) return;
  for (let i = 1; i < turn.items.length; i++) {
    const prevSeq = (turn.items[i - 1] as { seq?: number }).seq ?? 0;
    const nextSeq = (turn.items[i] as { seq?: number }).seq ?? 0;
    if (prevSeq > nextSeq) {
      console.error(
        `[chat-ui] turn "${turn.id}" received out-of-order item seq values: ` +
          `${turn.items[i - 1].id} (${prevSeq}) before ${turn.items[i].id} (${nextSeq}).`
      );
      return;
    }
  }
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createTranscript(): TranscriptApi {
  // Committed items are immutable after placement — only ever swapped as a whole
  // array identity (seed/prepend/append). A plain signal gives coarse tracking
  // with zero store-proxy overhead on the hot measure/render path.
  const [committed, setCommitted] = createSignal<readonly TranscriptTurn[]>([]);

  const [retained, setRetained] = createSignal<readonly TranscriptTurn[]>([]);
  let displayedHistory: readonly TranscriptTurn[] | undefined;
  let displayedRetained: readonly TranscriptTurn[] | undefined;
  let displayed: readonly TranscriptTurn[] = [];
  const display = () => {
    const history = committed();
    const outgoing = retained();
    if (displayedHistory !== history || displayedRetained !== outgoing) {
      const pending = outgoing.filter(
        (turn) => !history.some((entry) => entry.id === turn.id || entry.seq === turn.seq)
      );
      displayed = pending.length ? [...history, ...pending].sort((a, b) => a.seq - b.seq) : history;
      displayedHistory = history;
      displayedRetained = outgoing;
    }
    return displayed;
  };
  let head: TranscriptSnapshot | undefined;
  let unavailable = true;
  let historyGeneration: string | undefined;
  let displayGeneration: string | undefined;
  let appliedRevision = -1;
  const retiredGenerations = new Set<string>();

  /**
   * 清掉与已提交回合内容重复的幽灵（retained + 当前 active）。
   * 正在生成时不动：那可能是同一句话的正常重问，提交前 content 还不完整。
   */
  const pruneCommittedCopies = (turns: readonly TranscriptTurn[], force = false): void => {
    if ((!force && live.turnStatus === 'generating') || turns.length === 0) return;
    const sigs = new Map<string, number[]>();
    for (const turn of turns) {
      const key = turnSignature(turn);
      if (!key) continue;
      const seqs = sigs.get(key);
      if (seqs) seqs.push(turn.seq);
      else sigs.set(key, [turn.seq]);
    }
    if (sigs.size === 0) return;
    const isGhost = (turn: TranscriptTurn): boolean => {
      const key = turnSignature(turn);
      if (!key) return false;
      const seqs = sigs.get(key);
      return !!seqs && seqs.some((seq) => Math.abs(seq - turn.seq) <= 8);
    };
    batch(() => {
      setRetained((previous) => previous.filter((turn) => !isGhost(turn)));
      const active = live.activeTurn;
      if (active && isGhost(active)) setLive({ activeTurn: null, turnStatus: 'done' });
    });
  };

  // activeTurn + turnStatus mutate in place during streaming; fine-grained
  // store tracking is warranted here.
  const [live, setLive] = createStore<{
    activeTurn: TranscriptTurn | null;
    turnStatus: TurnStatus;
  }>({
    activeTurn: null,
    turnStatus: 'done',
  });

  // Expose the TranscriptState shape via getters. committed() is read in the
  // getter so createMemo/createEffect readers re-run on identity changes.
  // live.activeTurn/live.turnStatus retain fine-grained reactivity.
  const state: TranscriptState = {
    get committedTurns() {
      return committed();
    },
    get displayTurns() {
      return display();
    },
    get activeTurnSnapshot() {
      return live.activeTurn;
    },
    get turnStatus() {
      return live.turnStatus;
    },
  };

  // item id → committed item map; rebuilt on history mutations.
  const itemMap = new Map<string, ChatItem>();
  const committedIds = new Set<string>();

  const rebuildItemMap = (turns: readonly TranscriptTurn[]): void => {
    itemMap.clear();
    committedIds.clear();
    for (const turn of turns) {
      committedIds.add(turn.id);
      assertOrderedItems(turn);
      for (const item of turn.items) {
        if (import.meta.env.DEV && itemMap.has(item.id)) {
          console.error(
            `[chat-ui] duplicate ChatItem id "${item.id}" in turn "${turn.id}" — ` +
              'item ids must be unique across the entire transcript. ' +
              'This will corrupt id-keyed lookups (heightmap, scroll anchor, reconcile).'
          );
        }
        itemMap.set(item.id, item as ChatItem);
      }
    }
  };

  // ── history ─────────────────────────────────────────────────────────────────

  const history: ChatHistory = {
    get() {
      return committed();
    },

    seed(turns) {
      turns = ensureUniqueTurnIds(turns);
      assertOrderedTurns(turns, 'history.seed');
      batch(() => {
        setCommitted(turns);
        setRetained([]);
        setLive({ activeTurn: null, turnStatus: 'done' });
      });
      rebuildItemMap(turns);
    },

    replace(turns) {
      turns = ensureUniqueTurnIds(turns);
      assertOrderedTurns(turns, 'history.replace');
      rebuildItemMap(turns);
      batch(() => {
        setCommitted(turns);
        setRetained((previous) =>
          previous.filter((entry) => !turns.some((turn) => turn.id === entry.id))
        );
        if (live.activeTurn && turns.some((turn) => turn.id === live.activeTurn?.id)) {
          setLive({ activeTurn: null, turnStatus: 'done' });
        }
      });
    },

    prepend(turns) {
      if (turns.length === 0) return;
      setCommitted((prev) => {
        const next = ensureUniqueTurnIds([...turns, ...prev]);
        assertOrderedTurns(next, 'history.prepend');
        return next;
      });
      rebuildItemMap(committed());
    },

    append(turns) {
      if (turns.length === 0) return;
      setCommitted((prev) => {
        // 同一 turn 被提交两次（或按 seq 撞上）时丢掉后到的那份，别变成两行。
        const ids = new Set(prev.map((turn) => turn.id));
        const seqs = new Set(prev.map((turn) => turn.seq));
        const fresh = turns.filter((turn) => !ids.has(turn.id) && !seqs.has(turn.seq));
        const next = ensureUniqueTurnIds([...prev, ...fresh]);
        assertOrderedTurns(next, 'history.append');
        return next;
      });
      rebuildItemMap(committed());
    },
  };

  // ── activeTurn ──────────────────────────────────────────────────────────────

  const activeTurnApi: ActiveTurn = {
    get() {
      return live.activeTurn;
    },

    set(turn, status) {
      // A trailing live delivery cannot resurrect a turn history already acknowledged.
      if (turn && committedIds.has(turn.id)) return;
      batch(() => {
        if (live.activeTurn && live.activeTurn.id !== turn?.id) {
          // Preserve exactly what was observed: settlement and running tool outcomes
          // are facts only the runtime can supply, not inferred from a handoff.
          const outgoing = structuredClone(unwrap(live.activeTurn));
          setRetained((previous) => [
            ...previous.filter((entry) => entry.id !== outgoing.id),
            outgoing,
          ]);
        }
        if (turn === null) {
          setLive({ activeTurn: null, turnStatus: 'done' });
        } else {
          assertOrderedItems(turn);
          setLive('turnStatus', status ?? 'generating');
          // Own the mutable Solid store; never reconcile into a source/Wire snapshot.
          setLive('activeTurn', reconcile(structuredClone(unwrap(turn)), { key: 'id' }));
        }
      });
    },

    commit(status = 'done') {
      const raw = live.activeTurn;
      if (!raw) return;
      const turn = {
        ...(unwrap(raw) as TranscriptTurn),
        items: (unwrap(raw).items as ChatItem[]).map((item) =>
          finalizeCompatItem(item)
        ) as TranscriptTurn['items'],
        outcome: { kind: status },
      } satisfies TranscriptTurn;
      batch(() => {
        history.append([turn]);
        setLive({ activeTurn: null, turnStatus: status });
      });
    },
  };

  return {
    history,
    observe(snapshot) {
      if (snapshot === null) {
        unavailable = true;
        activeTurnApi.set(null);
        return false;
      }
      if (retiredGenerations.has(snapshot.generation)) return false;
      if (
        head?.generation === snapshot.generation &&
        snapshot.historyRevision < head.historyRevision
      )
        return false;
      const previous = head;
      const wasUnavailable = unavailable;
      unavailable = false;
      if (head && head.generation !== snapshot.generation) retiredGenerations.add(head.generation);
      head = snapshot;
      displayGeneration ??= snapshot.generation;
      // Keep the prior generation visible until replacement history is ready.
      if (displayGeneration === snapshot.generation) {
        const turn = snapshot.activeTurn;
        activeTurnApi.set(
          turn && turn.seq > (snapshot.lastCommittedTurnSeq ?? -Infinity) ? turn : null
        );
      }
      pruneCommittedCopies(committed());
      return (
        (snapshot.generation !== historyGeneration || snapshot.historyRevision > appliedRevision) &&
        (previous
          ? wasUnavailable ||
            previous.generation !== snapshot.generation ||
            previous.historyRevision !== snapshot.historyRevision
          : historyGeneration !== undefined)
      );
    },
    applyPage(page) {
      if (page.kind === 'unavailable') return false;
      const position = page.position;
      if (
        retiredGenerations.has(position.generation) ||
        (head && position.generation !== head.generation)
      )
        return false;
      const newGeneration = historyGeneration !== position.generation;
      if (!newGeneration && position.historyRevision < appliedRevision) return false;
      const { fromSeq, beforeSeq } = page.coverage;
      const covered = (turn: TranscriptTurn) =>
        (fromSeq === null || turn.seq >= fromSeq) && (beforeSeq === null || turn.seq < beforeSeq);
      const next = new Map(
        (newGeneration ? [] : committed())
          .filter((turn) => !covered(turn))
          .map((turn) => [turn.id, turn])
      );
      for (const turn of page.turns) next.set(turn.id, turn);
      batch(() => {
        if (displayGeneration !== undefined && displayGeneration !== position.generation) {
          retiredGenerations.add(displayGeneration);
          setRetained([]);
          setLive({ activeTurn: null, turnStatus: 'done' });
        } else {
          setRetained((previous) =>
            previous.filter(
              (turn) => !covered(turn) || turn.seq > (position.lastCommittedTurnSeq ?? -Infinity)
            )
          );
        }
        displayGeneration = position.generation;
        historyGeneration = position.generation;
        appliedRevision = position.historyRevision;
        const replaced = [...next.values()].sort((a, b) => a.seq - b.seq);
        history.replace(replaced);
        if (head && !unavailable) {
          const turn = head.activeTurn;
          activeTurnApi.set(
            turn &&
              turn.seq >
                Math.max(
                  head.lastCommittedTurnSeq ?? -Infinity,
                  position.lastCommittedTurnSeq ?? -Infinity
                )
              ? turn
              : null
          );
        }
        // 历史页是权威：即便 turnStatus 还挂着 generating，只要 active/retained 与
        // 已提交的一轮内容完全相同，就是重连留下的幽灵，清掉。
        pruneCommittedCopies(replaced, true);
      });
      return true;
    },
    get needsHistory() {
      return (
        !unavailable &&
        !!head &&
        (head.generation !== historyGeneration || head.historyRevision > appliedRevision)
      );
    },
    activeTurn: activeTurnApi,
    state,

    findItemById(id) {
      const committedItem = itemMap.get(id);
      if (committedItem) return committedItem;
      const retainedItem = retained()
        .flatMap((turn) => turn.items)
        .find((item) => item.id === id);
      if (retainedItem) return retainedItem;
      const at = live.activeTurn;
      if (at) {
        for (const item of at.items) {
          if (item.id === id) return item as ChatItem;
        }
      }
      return undefined;
    },

    reset() {
      batch(() => {
        setCommitted([]);
        setRetained([]);
        head = undefined;
        unavailable = true;
        historyGeneration = undefined;
        displayGeneration = undefined;
        appliedRevision = -1;
        retiredGenerations.clear();
        setLive({ activeTurn: null, turnStatus: 'done' });
      });
      itemMap.clear();
      committedIds.clear();
    },
  };
}
