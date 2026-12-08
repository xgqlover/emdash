// [XG-CUSTOM 2026-12-08] 聊天历史落盘/合并的单测（见 transcript-store.ts）。
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { TranscriptPosition } from '#runtimes/acp/api';
import {
  mergeTranscriptTurns,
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
});
