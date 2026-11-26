import { describe, expect, it } from 'vitest';
import { compileBackfillCreateInput } from './conversation-backfill';

const base = {
  id: 'c1',
  provider: 'xiangwo-sxsj',
  type: 'acp',
  cwd: '/repo/wt',
  workspacePath: '/repo/wt',
  idRegime: 'provider-minted',
  createdAt: '2026-11-26T00:00:00.000Z',
  title: 'Xiangwo-sxsj (1)',
  config: { version: '1', type: 'acp' },
} as const;

describe('compileBackfillCreateInput task mapping', () => {
  it('carries task mapping in config._xg', () => {
    const seed = compileBackfillCreateInput(
      { ...base, taskId: 'task-1', projectId: 'bot-sxsj' },
      '除螨粘尘器'
    );
    expect((seed?.config as Record<string, unknown>)._xg).toEqual({
      taskId: 'task-1',
      taskName: '除螨粘尘器',
      projectId: 'bot-sxsj',
      botId: 'sxsj',
    });
  });

  it('omits _xg for unlinked conversations', () => {
    const seed = compileBackfillCreateInput({ ...base, taskId: null, projectId: null });
    expect((seed?.config as Record<string, unknown>)._xg).toBeUndefined();
  });
});
