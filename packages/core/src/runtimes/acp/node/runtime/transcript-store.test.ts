// [XG-CUSTOM 2026-12-08] 聊天历史落盘/合并的单测（见 transcript-store.ts）。
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { TranscriptPosition } from '#runtimes/acp/api';
import {
  dedupeTurnBodies,
  dedupeTurnIds,
  mergeTranscriptTurns,
  replaceTranscriptTurns,
  TranscriptStore,
  toWireTurns,
  uniquifyPersistedTurns,
  type StoredTurn,
} from './transcript-store';

function turn(id: string, seq: number, text = id): StoredTurn {
  return {
    id,
    seq,
    initiator: 'user',
    items: [{ kind: 'message', id: `${id}:m`, seq: 0, role: 'user', text }],
    outcome: { kind: 'done' },
  } as StoredTurn;
}

function position(generation = 'gen-1', revision = 3, last: number | null = null): TranscriptPosition {
  return { generation, historyRevision: revision, lastCommittedTurnSeq: last };
}

const dirs: string[] = [];

async function makeDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'acp-transcripts-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('mergeTranscriptTurns', () => {
  it('returns persisted turns sorted when the new activation is empty', () => {
    const merged = mergeTranscriptTurns(
      [turn('b', 1), { ...turn('a', 0), _xgGen: 'old' }],
      [],
      'live'
    );
    expect(merged.map((t) => t.id)).toEqual(['a', 'b']);
  });

  it('shifts a restarted session so seq does not collide with persisted turns', () => {
    const merged = mergeTranscriptTurns(
      [{ ...turn('old-1', 0), _xgGen: 'old' }, { ...turn('old-2', 1), _xgGen: 'old' }],
      [turn('new-1', 0)],
      'live'
    );
    expect(merged.map((t) => [t.id, t.seq])).toEqual([
      ['old-1', 0],
      ['old-2', 1],
      ['new-1', 2],
    ]);
    expect(merged.at(-1)?._xgGen).toBe('live');
  });

  it('keeps replay seq when the live turns continue after the persisted range', () => {
    const merged = mergeTranscriptTurns([{ ...turn('old-1', 0), _xgGen: 'old' }], [turn('new-1', 5)], 'live');
    expect(merged.map((t) => [t.id, t.seq])).toEqual([
      ['old-1', 0],
      ['new-1', 5],
    ]);
  });

  it('does not append the same activation twice even though ids repeat across activations', () => {
    // 同一激活刷新：文件里已经有这个 id + 这个 generation
    const merged = mergeTranscriptTurns([{ ...turn('same', 0), _xgGen: 'live' }], [turn('same', 0)], 'live');
    expect(merged).toHaveLength(1);
  });

  it('keeps a same-id turn from another activation (id is reused by every activation)', () => {
    const merged = mergeTranscriptTurns([{ ...turn('same', 0), _xgGen: 'older' }], [turn('same', 0)], 'live');
    expect(merged.map((t) => t.seq)).toEqual([0, 1]);
  });
});

describe('uniquifyPersistedTurns', () => {
  it('suffixes persisted ids that collide with the live activation and rewrites item ids', () => {
    const persisted = [{ ...turn('conv:turn:0', 1), _xgGen: 'older1234' }];
    const [renamed] = uniquifyPersistedTurns(persisted, [turn('conv:turn:0', 0)]);
    expect(renamed?.id).toBe('conv:turn:0@older123');
    const item = renamed?.items[0];
    expect(item?.kind === 'message' ? item.id : '').toBe('conv:turn:0@older123:m');
  });

  it('leaves persisted ids alone when they do not collide', () => {
    const persisted = [{ ...turn('conv:turn:1', 1), _xgGen: 'older' }];
    expect(uniquifyPersistedTurns(persisted, [turn('conv:turn:0', 0)])[0]?.id).toBe('conv:turn:1');
  });
});

describe('toWireTurns', () => {
  it('strips the persisted-only generation field', () => {
    const wire = toWireTurns([{ ...turn('a', 0), _xgGen: 'gen' }]);
    expect(wire[0]).not.toHaveProperty('_xgGen');
    expect(wire[0]?.id).toBe('a');
  });
});

describe('TranscriptStore', () => {
  it('round-trips committed turns through disk', async () => {
    const dir = await makeDir();
    const store = new TranscriptStore(join(dir, 'acp-transcripts'));
    store.save('conv-1', [turn('a', 0), turn('b', 1)], position('gen-1', 2, 1));
    await store.dispose();

    const fresh = new TranscriptStore(join(dir, 'acp-transcripts'));
    const loaded = await fresh.load('conv-1');
    expect(loaded?.turns.map((t) => t.id)).toEqual(['a', 'b']);
    expect(loaded?.position).toMatchObject({ generation: 'gen-1', lastCommittedTurnSeq: 1 });
    await fresh.dispose();
  });

  it('keeps only the newest turns when a conversation grows past the cap', async () => {
    const dir = await makeDir();
    const store = new TranscriptStore(dir);
    const turns = Array.from({ length: 320 }, (_, index) => turn(`t-${index}`, index));
    store.save('conv-1', turns, position('gen-1', 320, 319));
    await store.dispose();

    const fresh = new TranscriptStore(dir);
    const loaded = await fresh.load('conv-1');
    expect(loaded?.turns).toHaveLength(300);
    expect(loaded?.turns[0]?.id).toBe('t-20');
    expect(loaded?.position.lastCommittedTurnSeq).toBe(319);
    await fresh.dispose();
  });

  it('treats a corrupt file as no history instead of throwing', async () => {
    const dir = await makeDir();
    const store = new TranscriptStore(dir);
    store.save('conv-1', [turn('a', 0)], position());
    await store.dispose();
    const [file] = await readdir(dir);
    expect(file).toBeDefined();
    expect(await readFile(join(dir, file!), 'utf8')).toContain('"a"');

    await writeFile(join(dir, file!), '{not json', 'utf8');
    const fresh = new TranscriptStore(dir);
    await expect(fresh.load('conv-1')).resolves.toBeNull();
    await fresh.dispose();
  });

  it('does nothing when no directory is configured', async () => {
    const store = new TranscriptStore(null);
    store.save('conv-1', [turn('a', 0)], position());
    await expect(store.load('conv-1')).resolves.toBeNull();
    await store.dispose();
  });

  it('flushes the pending debounce on dispose', async () => {
    const dir = await makeDir();
    const store = new TranscriptStore(dir);
    store.save('conv-1', [turn('a', 0)], position());
    await store.dispose();
    const files = await readdir(dir);
    expect(files).toEqual(['conv-1.json']);
  });

  // [XG-CUSTOM 2026-12-09] provider 回放历史时，落盘必须是「替换」而不是「追加」：
  //   真机病是同一个 turn 被回放 6 次 ⇒ 文件里 turn:0 出现 6 次、聊天窗三段重复。
  it('replaceTranscriptTurns keeps exactly one copy of a replayed history', () => {
    const live = [turn('conv:turn:0', 0, '第一轮'), turn('conv:turn:1', 1, '第二轮')];
    const replaced = replaceTranscriptTurns(live, 'gen-2');
    expect(replaced).toHaveLength(2);
    expect(replaced.map((t) => t.id)).toEqual(['conv:turn:0', 'conv:turn:1']);
    expect(replaced.every((t) => t._xgGen === 'gen-2')).toBe(true);
  });

  it('replaceTranscriptTurns sorts by seq (paging relies on ascending order)', () => {
    const replaced = replaceTranscriptTurns(
      [turn('b', 5), turn('a', 1), turn('c', 3)],
      'gen-3'
    );
    expect(replaced.map((t) => t.seq)).toEqual([1, 3, 5]);
  });

  it('merge path still appends when the provider did not replay (no regression)', () => {
    const persisted = [turn('conv:turn:0', 0, '旧')];
    // 新激活的 turn id 又从 0 开始数；不回放的 provider 必须保留旧历史并平移新 seq。
    const merged = mergeTranscriptTurns(persisted, [turn('conv:turn:0', 0, '新')], 'gen-9');
    expect(merged).toHaveLength(2);
    expect(merged.map((t) => t.seq)).toEqual([0, 1]);
  });
});

describe('dedupeTurnIds', () => {
  it('renames the older duplicate and its item ids, keeping the newest canonical', () => {
    const older = { ...turn('c:turn:0', 0, 'old'), _xgGen: 'aaaaaaaa-1111' };
    const newer = { ...turn('c:turn:0', 1, 'new'), _xgGen: 'bbbbbbbb-2222' };
    const out = dedupeTurnIds([older, newer]);
    expect(out.map((t) => [t.id, t.seq])).toEqual([
      ['c:turn:0@aaaaaaaa', 0],
      ['c:turn:0', 1],
    ]);
    // 以 turn id 为前缀的 item id 必须一起改，否则高度缓存/锚点仍撞车。
    expect(out[0].items[0].id).toBe('c:turn:0@aaaaaaaa:m');
    expect(out[1].items[0].id).toBe('c:turn:0:m');
  });

  it('keeps going when three activations reuse the same turn id', () => {
    const out = dedupeTurnIds([
      { ...turn('c:turn:0', 0), _xgGen: 'gen-a' },
      { ...turn('c:turn:0', 1), _xgGen: 'gen-a' },
      { ...turn('c:turn:0', 2), _xgGen: 'gen-b' },
    ]);
    expect(new Set(out.map((t) => t.id)).size).toBe(3);
    expect(out[2].id).toBe('c:turn:0');
  });
});

// [XG-CUSTOM 2026-12-11] 真机 47a94d4c：turn id/seq 不同，items 逐字相同（item id 也相同）。
// 病象：聊天窗把第一问第一答显示三遍，用户以为后面的问题丢了。
describe('dedupeTurnBodies', () => {
  function clone(id: string, seq: number): StoredTurn {
    return {
      id,
      seq,
      initiator: 'user',
      items: [
        {
          kind: 'message',
          id: 'conv:turn:0:message:user:provider:"-2-user"',
          seq: 0,
          role: 'user',
          text: '你有什么技能',
        },
        {
          kind: 'message',
          id: 'conv:turn:0:message:assistant:generated:0',
          seq: 1,
          role: 'assistant',
          text: '技能清单…',
        },
      ],
      outcome: { kind: 'done' },
    } as StoredTurn;
  }

  it('drops cloned turns that repeat the same items, keeping the newest', () => {
    const older = { ...turn('conv:turn:0@old', 0, '第一问'), _xgGen: 'gen-old' };
    const out = dedupeTurnBodies([
      older,
      clone('conv:turn:0', 1),
      clone('conv:turn:1', 2),
      clone('conv:turn:2', 3),
    ]);
    expect(out.map((t) => [t.id, t.seq])).toEqual([
      ['conv:turn:0@old', 0],
      ['conv:turn:2', 3],
    ]);
  });

  it('keeps two legit turns that only share the same text', () => {
    const out = dedupeTurnBodies([
      turn('conv:turn:0', 0, '同样的问题'),
      turn('conv:turn:1', 1, '同样的问题'),
    ]);
    expect(out).toHaveLength(2);
  });

  it('dedupeTurnIds applies body dedupe on the wire path', () => {
    const out = dedupeTurnIds([
      clone('conv:turn:0', 1),
      clone('conv:turn:1', 2),
      clone('conv:turn:2', 3),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('conv:turn:2');
  });

  it('TranscriptStore.load self-heals a persisted file that already has clones', async () => {
    const dir = await makeDir();
    await writeFile(
      join(dir, 'conv-1.json'),
      JSON.stringify({
        version: 1,
        position: position(),
        savedAt: Date.now(),
        turns: [clone('conv:turn:0', 1), clone('conv:turn:1', 2)],
      }),
      'utf8'
    );
    const store = new TranscriptStore(dir);
    const loaded = await store.load('conv-1');
    expect(loaded?.turns).toHaveLength(1);
    expect(loaded?.turns[0].id).toBe('conv:turn:1');
  });
});
