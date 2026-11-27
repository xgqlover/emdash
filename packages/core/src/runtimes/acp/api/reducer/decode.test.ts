/**
 * [XG-CUSTOM 2026-10-09] Decoder + fold tests for agent-sent inline images.
 * [XG-CUSTOM 2026-10-10] …and for ACP-native `resource_link` blocks (sub-artifacts).
 *
 * The 项我 (xiangwo) bridge emits, per turn:
 *   1. the body text chunk (may be skipped by streaming de-dup),
 *   2. ONE text chunk carrying `[XG-IMG-META][…][/XG-IMG-META]`,
 *   3. N `agent_message_chunk` updates with `content = { type: 'image', … }`,
 *      in the same order as the metadata array.
 *
 * Before this change step 3 was silently dropped by the decoder
 * (`content.type !== 'text'` -> ignored), so generated images never rendered.
 */

import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import type { TranscriptMessage, TranscriptResourceLink } from '../models/turns';
import { decodeSessionUpdate } from './decode';
import { AcpTranscriptParser } from './parser';

function textChunk(messageId: string | null, text: string): SessionUpdate {
  return {
    sessionUpdate: 'agent_message_chunk',
    sessionId: 'sess-1',
    messageId,
    content: { type: 'text', text },
  } as unknown as SessionUpdate;
}

function imageChunk(messageId: string | null, mimeType: string, data: string): SessionUpdate {
  return {
    sessionUpdate: 'agent_message_chunk',
    sessionId: 'sess-1',
    messageId,
    content: { type: 'image', mimeType, data },
  } as unknown as SessionUpdate;
}

/** [XG-CUSTOM 2026-10-10] Image chunk with extra content fields (`uri`, `_meta`, …). */
function imageChunkWith(messageId: string | null, extra: Record<string, unknown>): SessionUpdate {
  return {
    sessionUpdate: 'agent_message_chunk',
    sessionId: 'sess-1',
    messageId,
    content: { type: 'image', mimeType: 'image/png', data: 'QUJD', ...extra },
  } as unknown as SessionUpdate;
}

/** [XG-CUSTOM 2026-10-10] The text-less message event carrying exactly one image. */
function imageEvent(images: unknown): unknown {
  return { kind: 'message', role: 'assistant', messageId: 'm1', text: '', images: [images] };
}

function messagesOf(parser: AcpTranscriptParser): TranscriptMessage[] {
  const turns = [...parser.history, ...(parser.activeTurn ? [parser.activeTurn] : [])];
  return turns.flatMap((turn) =>
    turn.items.filter((item): item is TranscriptMessage => item.kind === 'message')
  );
}

describe('decodeSessionUpdate — agent image blocks', () => {
  it('decodes an image content block into a text-less assistant message', () => {
    const event = decodeSessionUpdate(imageChunk('m1', 'image/webp', 'QUJD'));
    expect(event).toEqual({
      kind: 'message',
      role: 'assistant',
      messageId: 'm1',
      text: '',
      images: [{ mimeType: 'image/webp', data: 'QUJD' }],
    });
  });

  it('ignores an image block with an empty payload', () => {
    expect(decodeSessionUpdate(imageChunk('m1', 'image/png', ''))).toEqual({ kind: 'ignored' });
  });

  // [XG-CUSTOM 2026-10-10] The bridge now rides ACP's native `ImageContent.uri` + `_meta`
  // (`{ caption, sourceHost }`) instead of sending a `[XG-IMG-META]` text marker.
  it('carries the native uri + _meta caption/sourceHost onto the image block', () => {
    const event = decodeSessionUpdate(
      imageChunkWith('m1', {
        uri: 'https://x.test/poster-design',
        _meta: { caption: '极简留白海报', sourceHost: 'x.test' },
      })
    );
    expect(event).toEqual(
      imageEvent({
        mimeType: 'image/png',
        data: 'QUJD',
        uri: 'https://x.test/poster-design',
        caption: '极简留白海报',
        sourceHost: 'x.test',
      })
    );
  });

  it('keeps a local absolute-path uri verbatim (local image-library hits)', () => {
    const event = decodeSessionUpdate(
      imageChunkWith('m1', {
        uri: '/media/lib/样本龙领去.jpg',
        _meta: { caption: '样本龙领去.jpg · pixelrag', sourceHost: 'pixelrag' },
      })
    );
    expect(event).toEqual(
      imageEvent({
        mimeType: 'image/png',
        data: 'QUJD',
        uri: '/media/lib/样本龙领去.jpg',
        caption: '样本龙领去.jpg · pixelrag',
        sourceHost: 'pixelrag',
      })
    );
  });

  it('accepts only strings from uri/_meta — never coerces objects, arrays or numbers', () => {
    const event = decodeSessionUpdate(
      imageChunkWith('m1', {
        uri: 42,
        _meta: { caption: { text: 'nope' }, sourceHost: ['x.test'] },
      })
    );
    expect(event).toEqual(imageEvent({ mimeType: 'image/png', data: 'QUJD' }));
  });

  it('omits empty and whitespace-only values instead of carrying blank fields', () => {
    const event = decodeSessionUpdate(
      imageChunkWith('m1', { uri: '   ', _meta: { caption: '  ', sourceHost: '' } })
    );
    expect(event).toEqual(imageEvent({ mimeType: 'image/png', data: 'QUJD' }));
  });

  it('keeps working when _meta is null, a string, an array or a primitive', () => {
    for (const bad of [null, undefined, 'nope', ['a'], 7]) {
      expect(decodeSessionUpdate(imageChunkWith('m1', { _meta: bad }))).toEqual(
        imageEvent({ mimeType: 'image/png', data: 'QUJD' })
      );
    }
  });

  it('trims surrounding whitespace on carried values', () => {
    const event = decodeSessionUpdate(
      imageChunkWith('m1', { uri: '  https://x.test/p  ', _meta: { caption: '  海报  ' } })
    );
    expect(event).toEqual(
      imageEvent({ mimeType: 'image/png', data: 'QUJD', uri: 'https://x.test/p', caption: '海报' })
    );
  });

  it('still ignores non-text, non-image blocks (audio untouched)', () => {
    const audio = {
      sessionUpdate: 'agent_message_chunk',
      sessionId: 'sess-1',
      messageId: 'm1',
      content: { type: 'audio', mimeType: 'audio/wav', data: 'QUJD' },
    } as unknown as SessionUpdate;
    expect(decodeSessionUpdate(audio)).toEqual({ kind: 'ignored' });
  });

  it('leaves the text branch unchanged', () => {
    expect(decodeSessionUpdate(textChunk('m1', 'hello'))).toEqual({
      kind: 'message',
      role: 'assistant',
      messageId: 'm1',
      text: 'hello',
    });
  });
});

describe('foldItem — image chunks ride the turn’s assistant message', () => {
  it('folds text + meta + images with null messageIds into ONE assistant message', () => {
    const parser = new AcpTranscriptParser({ conversationId: 'conv-1' });
    parser.push(textChunk(null, '图来了：'));
    parser.push(
      textChunk(null, '[XG-IMG-META][{"alt":"a","page":"https://x.test/p"}][/XG-IMG-META]')
    );
    parser.push(imageChunk(null, 'image/png', 'AAA'));
    parser.push(imageChunk(null, 'image/jpeg', 'BBB'));

    const messages = messagesOf(parser);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.text).toBe(
      '图来了：[XG-IMG-META][{"alt":"a","page":"https://x.test/p"}][/XG-IMG-META]'
    );
    expect(messages[0]?.images).toEqual([
      { mimeType: 'image/png', data: 'AAA' },
      { mimeType: 'image/jpeg', data: 'BBB' },
    ]);
  });

  it('attaches a body-less image chunk to the LAST assistant message (different messageId)', () => {
    const parser = new AcpTranscriptParser({ conversationId: 'conv-1' });
    parser.push(textChunk('body-1', '正文'));
    parser.push(imageChunk('img-only-9', 'image/png', 'AAA'));

    const messages = messagesOf(parser);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.text).toBe('正文');
    expect(messages[0]?.images).toEqual([{ mimeType: 'image/png', data: 'AAA' }]);
  });

  it('still opens an assistant bubble when the turn starts with an image', () => {
    const parser = new AcpTranscriptParser({ conversationId: 'conv-1' });
    parser.push(imageChunk(null, 'image/png', 'AAA'));

    const messages = messagesOf(parser);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.role).toBe('assistant');
    expect(messages[0]?.text).toBe('');
    expect(messages[0]?.images).toEqual([{ mimeType: 'image/png', data: 'AAA' }]);
  });

  it('caps accumulated images per message (memory guard, bridge sends <= 24)', () => {
    const parser = new AcpTranscriptParser({ conversationId: 'conv-1' });
    for (let i = 0; i < 70; i += 1) parser.push(imageChunk(null, 'image/png', `IMG${i}`));

    const messages = messagesOf(parser);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.images).toHaveLength(60);
    expect(messages[0]?.images?.[0]?.data).toBe('IMG0');
  });
});

function resourceLinkChunk(fields: Record<string, unknown>): SessionUpdate {
  return {
    sessionUpdate: 'agent_message_chunk',
    sessionId: 'sess-1',
    content: { type: 'resource_link', ...fields },
  } as unknown as SessionUpdate;
}

function resourceLinksOf(parser: AcpTranscriptParser): TranscriptResourceLink[] {
  const turns = [...parser.history, ...(parser.activeTurn ? [parser.activeTurn] : [])];
  return turns.flatMap((turn) =>
    turn.items.filter((item): item is TranscriptResourceLink => item.kind === 'resource-link')
  );
}

describe('decodeSessionUpdate — ACP resource_link blocks', () => {
  it('decodes a resource_link block into its own event', () => {
    expect(
      decodeSessionUpdate(resourceLinkChunk({ uri: 'https://x.test/poster', name: '海报参考' }))
    ).toEqual({ kind: 'resource_link', uri: 'https://x.test/poster', name: '海报参考' });
  });

  it('carries title/description/mimeType/size when ACP sent them', () => {
    expect(
      decodeSessionUpdate(
        resourceLinkChunk({
          uri: '/media/lib/样本龙领去.jpg',
          name: '样本龙领去.jpg',
          title: '样本龙领去',
          description: 'pixelrag',
          mimeType: 'image/jpeg',
          size: 20480,
        })
      )
    ).toEqual({
      kind: 'resource_link',
      uri: '/media/lib/样本龙领去.jpg',
      name: '样本龙领去.jpg',
      title: '样本龙领去',
      description: 'pixelrag',
      mimeType: 'image/jpeg',
      size: 20480,
    });
  });

  it('drops empty optional fields instead of emitting blank strings', () => {
    const event = decodeSessionUpdate(
      resourceLinkChunk({ uri: 'https://x.test/a', name: 'a', title: '  ', description: null })
    );
    expect(event).toEqual({ kind: 'resource_link', uri: 'https://x.test/a', name: 'a' });
  });

  it('ignores a block missing uri or name (never a half-built row)', () => {
    expect(decodeSessionUpdate(resourceLinkChunk({ name: 'only-name' }))).toEqual({
      kind: 'ignored',
    });
    expect(decodeSessionUpdate(resourceLinkChunk({ uri: 'https://x.test/a' }))).toEqual({
      kind: 'ignored',
    });
    expect(decodeSessionUpdate(resourceLinkChunk({ uri: '   ', name: '  ' }))).toEqual({
      kind: 'ignored',
    });
  });
});

describe('foldItem — resource links are standalone rows', () => {
  it('creates one row per block and never merges them into the message bubble', () => {
    const parser = new AcpTranscriptParser({ conversationId: 'conv-1' });
    parser.push(textChunk(null, '参考：'));
    parser.push(resourceLinkChunk({ uri: 'https://x.test/poster', name: '海报参考' }));
    parser.push(
      resourceLinkChunk({ uri: '/media/lib/a.jpg', name: 'a.jpg', mimeType: 'image/jpeg' })
    );
    parser.push(textChunk(null, '完'));

    // The link is foreground content, so it *splits* the surrounding message
    // (upstream `materializeEvent` closes the content segment) — that is exactly
    // the "standalone row, split from the surrounding message" contract.
    const turn = parser.activeTurn;
    expect(turn?.items.map((item) => item.kind)).toEqual([
      'message',
      'resource-link',
      'resource-link',
      'message',
    ]);
    const messages = messagesOf(parser);
    expect(messages.map((message) => message.text)).toEqual(['参考：', '完']);
    expect(messages.some((message) => message.text.includes('x.test'))).toBe(false);

    const links = resourceLinksOf(parser);
    expect(links.map((link) => link.uri)).toEqual(['https://x.test/poster', '/media/lib/a.jpg']);
    expect(links.map((link) => link.seq)).toEqual([1, 2]);
    expect(links.map((link) => link.id)).toEqual([
      'conv-1:turn:0:resource-link:0',
      'conv-1:turn:0:resource-link:1',
    ]);
    // The desktop enrichment fills this in; the runtime leaves it unset.
    expect(links.every((link) => link.target === undefined)).toBe(true);
  });

  it('opens a turn for a link that arrives on its own', () => {
    const parser = new AcpTranscriptParser({ conversationId: 'conv-1' });
    parser.push(resourceLinkChunk({ uri: 'https://x.test/only', name: 'only' }));

    expect(parser.activeTurn?.initiator).toBe('agent');
    expect(resourceLinksOf(parser)).toHaveLength(1);
  });
});

// [XG-CUSTOM 2026-11-26] ACP 1.9 native subagent updates (Dot/expert rows).
describe('decodeSessionUpdate — native subagent_update', () => {
  it('creates a background subagent row from the first titled update', () => {
    const event = decodeSessionUpdate({
      sessionUpdate: 'subagent_update',
      sessionId: 'child-1',
      title: 'Dot 博士',
      description: '管家/调度',
      state: { state: 'running' },
    } as unknown as SessionUpdate);

    expect(event).toMatchObject({
      kind: 'subagent',
      operation: 'start',
      toolCallId: 'subagent:child-1',
      title: 'Dot 博士',
      status: 'in_progress',
      background: true,
      agentId: 'child-1',
    });
  });

  it('maps later state-only updates to completed/failed', () => {
    const done = decodeSessionUpdate({
      sessionUpdate: 'subagent_update',
      sessionId: 'child-1',
      state: { state: 'idle', stopReason: 'end_turn' },
    } as unknown as SessionUpdate);
    expect(done).toMatchObject({
      kind: 'subagent_update',
      agentId: 'child-1',
      status: 'completed',
    });

    const failed = decodeSessionUpdate({
      sessionUpdate: 'subagent_update',
      sessionId: 'child-1',
      state: { state: 'idle', stopReason: 'error', error: { code: -1, message: 'boom' } },
    } as unknown as SessionUpdate);
    expect(failed).toMatchObject({
      kind: 'subagent_update',
      agentId: 'child-1',
      status: 'failed',
    });
  });
});
