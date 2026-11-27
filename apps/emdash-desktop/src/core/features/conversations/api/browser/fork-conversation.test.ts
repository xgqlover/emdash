import { describe, expect, it } from 'vitest';
import { conversationIdFromTabResource } from './fork-conversation';

describe('conversationIdFromTabResource', () => {
  it('reads a direct conversationId (legacy / PTY resource shape)', () => {
    expect(conversationIdFromTabResource({ conversationId: 'conv-1' })).toBe('conv-1');
  });

  it('reads the ACP chat resource store shape', () => {
    expect(conversationIdFromTabResource({ store: { conversationId: 'conv-acp' } })).toBe(
      'conv-acp'
    );
  });

  it('returns undefined for missing or malformed resources', () => {
    expect(conversationIdFromTabResource(null)).toBeUndefined();
    expect(conversationIdFromTabResource({})).toBeUndefined();
    expect(conversationIdFromTabResource({ store: {} })).toBeUndefined();
  });
});
