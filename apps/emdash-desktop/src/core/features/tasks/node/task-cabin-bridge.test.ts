import { describe, expect, it } from 'vitest';
import type { CreateTaskParams } from '@core/features/tasks/api';
import { taskBotFromParams } from './task-cabin-bridge';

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
