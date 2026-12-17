import { describe, expect, it } from 'vitest';
import type { CreateTaskParams } from '@core/features/tasks/api';
import { bindTaskCabin, taskBotFromParams } from './task-cabin-bridge';

function params(provider: string): CreateTaskParams {
  return {
    taskConfig: {
      initialConversation: { provider },
    },
  } as unknown as CreateTaskParams;
}

describe('taskBotFromParams', () => {
  it('maps the one-bot-one-provider convention', () => {
    expect(taskBotFromParams(params('pd-babado'))).toBe('babado');
    expect(taskBotFromParams(params('pd-sxsj'))).toBe('sxsj');
  });

  it('does not treat non-bot providers as bot names', () => {
    expect(taskBotFromParams(params('deepseek'))).toBe('');
    expect(taskBotFromParams(params('claude'))).toBe('');
  });

  it('handles missing params', () => {
    expect(taskBotFromParams(undefined)).toBe('');
  });
});


describe('bindTaskCabin', () => {
  it('[XG-CUSTOM 2026-12-20] delegates to PD auto-bind without hitting retired 8900', async () => {
    const oldFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    const oldDisabled = process.env.XG_T5_BIND;
    delete process.env.XG_T5_BIND;
    try {
      const res = await bindTaskCabin({
        id: 'task-1',
        projectId: 'project-1',
        name: 'p2614',
        bot: 'babado',
        content: 'test',
      });
      expect(res.ok).toBe(true);
      expect(res.delegated).toBe(true);
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = oldFetch;
      if (oldDisabled === undefined) delete process.env.XG_T5_BIND;
      else process.env.XG_T5_BIND = oldDisabled;
    }
  });
});
