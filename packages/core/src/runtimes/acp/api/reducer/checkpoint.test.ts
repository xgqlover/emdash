/**
 * [XG-CUSTOM 2026-12-08] 文件检查点行（PD 扩展 `checkpoint_update`）。
 *
 * 覆盖三段最容易回归的地方：
 *   1. decode：自定义 variant 收敛成 NormalizedEvent（坏数据退 ignored，不炸整轮）；
 *   2. fold：一轮一条、按 checkpointId 幂等（重放不重复插行）；
 *   3. schema：落盘/冷启动回灌用的 zod 不丢这一行。
 */
import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import { transcriptTurnSchema } from '../models/turns';
import { decodeSessionUpdate } from './decode';
import { AcpTranscriptParser } from './parser';

const CID = 'conv-checkpoint';

function userChunk(messageId: string, text: string): SessionUpdate {
  return {
    sessionUpdate: 'user_message_chunk',
    sessionId: 'sess-1',
    messageId,
    content: { type: 'text', text },
  } as unknown as SessionUpdate;
}

function checkpointUpdate(overrides: Record<string, unknown> = {}): SessionUpdate {
  return {
    sessionUpdate: 'checkpoint_update',
    checkpointId: '11111111-2222-3333-4444-555555555555',
    turnId: 'acp-turn-1',
    createdAt: '2026-12-08T12:00:00.000Z',
    files: [
      { path: 'src/a.ts', operation: 'updated', added: 10, removed: 2, restorable: true, binary: false },
      { path: 'src/b.ts', operation: 'created', added: 3, removed: 0, restorable: true, binary: false },
    ],
    totals: { files: 2, added: 13, removed: 2, unprotected: 0 },
    ...overrides,
  } as unknown as SessionUpdate;
}

describe('checkpoint_update decode', () => {
  it('decodes to a checkpoint event with sanitized numbers/operations', () => {
    const event = decodeSessionUpdate(
      checkpointUpdate({
        files: [
          { path: 'a.ts', operation: 'weird', added: -1, removed: 'x', restorable: false, binary: true },
          { path: '', operation: 'created', added: 1, removed: 1, restorable: true, binary: false },
        ],
        omitted: 3,
      })
    );
    expect(event.kind).toBe('checkpoint');
    if (event.kind !== 'checkpoint') return;
    expect(event.files).toEqual([
      { path: 'a.ts', operation: 'updated', added: 0, removed: 0, restorable: false, binary: true },
    ]);
    expect(event.omitted).toBe(3);
    // totals 由 PD 给的是权威总数（2），不因解码时过滤掉一条空 path 而改小。
    expect(event.totals.files).toBe(2);
  });

  it('missing checkpointId is ignored (never renders a ghost row)', () => {
    expect(decodeSessionUpdate(checkpointUpdate({ checkpointId: '' }))).toEqual({ kind: 'ignored' });
  });
});

describe('checkpoint fold', () => {
  it('adds one row to the active turn and keeps it after commit', () => {
    const parser = new AcpTranscriptParser({ conversationId: CID });
    parser.push(userChunk('u1', '改一下 a.ts'));
    parser.push(checkpointUpdate());
    const active = parser.activeTurn?.items.filter((item) => item.kind === 'checkpoint') ?? [];
    expect(active).toHaveLength(1);
    if (active[0]?.kind !== 'checkpoint') return;
    expect(active[0].checkpointId).toBe('11111111-2222-3333-4444-555555555555');
    expect(active[0].totals.added).toBe(13);

    parser.endTurn();
    const committed = parser.history[0]?.items.filter((item) => item.kind === 'checkpoint') ?? [];
    expect(committed).toHaveLength(1);
  });

  it('is idempotent: replaying the same checkpointId updates instead of duplicating', () => {
    const parser = new AcpTranscriptParser({ conversationId: CID });
    parser.push(userChunk('u1', '改一下 a.ts'));
    parser.push(checkpointUpdate());
    parser.push(checkpointUpdate({ totals: { files: 2, added: 99, removed: 2, unprotected: 1 } }));
    const rows = parser.activeTurn?.items.filter((item) => item.kind === 'checkpoint') ?? [];
    expect(rows).toHaveLength(1);
    if (rows[0]?.kind !== 'checkpoint') return;
    expect(rows[0].totals.added).toBe(99);
  });

  it('survives transcript schema round-trip (cold-start replay)', () => {
    const parser = new AcpTranscriptParser({ conversationId: CID });
    parser.push(userChunk('u1', '改一下 a.ts'));
    parser.push(checkpointUpdate());
    parser.endTurn();
    const turn = parser.history[0];
    const parsed = transcriptTurnSchema.safeParse(JSON.parse(JSON.stringify(turn)));
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    const rows = parsed.data.items.filter((item) => item.kind === 'checkpoint');
    expect(rows).toHaveLength(1);
  });
});
