import { describe, expect, it } from 'vitest';
import {
  conversationLabelForTask,
  formatConversationTitleForDisplay,
  nextDefaultConversationTitle,
} from '@core/features/conversations/api/browser/conversation-title-utils';

describe('nextDefaultConversationTitle', () => {
  it('fills the smallest missing index for a provider', () => {
    const title = nextDefaultConversationTitle('codex', [
      { providerId: 'codex', title: 'codex (1)' },
      { providerId: 'codex', title: 'codex (3)' },
    ]);

    expect(title).toBe('Codex (2)');
  });

  it('appends when there are no gaps', () => {
    const title = nextDefaultConversationTitle('codex', [
      { providerId: 'codex', title: 'codex (1)' },
      { providerId: 'codex', title: 'codex (2)' },
      { providerId: 'codex', title: 'codex (3)' },
    ]);

    expect(title).toBe('Codex (4)');
  });

  it('ignores other providers and non-default titles', () => {
    const title = nextDefaultConversationTitle('codex', [
      { providerId: 'claude', title: 'claude (1)' },
      { providerId: 'codex', title: 'release-triage' },
      { providerId: 'codex', title: 'codex (2)' },
    ]);

    expect(title).toBe('Codex (1)');
  });

  it('formats existing lowercase default titles for display', () => {
    expect(formatConversationTitleForDisplay('codex', 'codex (2)')).toBe('Codex (2)');
    expect(formatConversationTitleForDisplay('gemini', 'gemini (1)')).toBe('Gemini (1)');
  });

  it('leaves custom conversation titles unchanged', () => {
    expect(formatConversationTitleForDisplay('codex', 'release-triage')).toBe('release-triage');
  });
});

describe('conversationLabelForTask', () => {
  it('replaces the legacy default title with the current task name', () => {
    expect(conversationLabelForTask('pd-sxsj', 'pd-sxsj (1)', '握力器')).toBe('握力器');
    expect(conversationLabelForTask('deepseek', 'Deepseek (3)', '握力器')).toBe('握力器 (3)');
  });

  it('replaces the scoped title with the current task name', () => {
    expect(conversationLabelForTask('deepseek', '旧任务名 · Deepseek (1)', '握力器')).toBe(
      '握力器'
    );
    expect(conversationLabelForTask('deepseek', '握力器 · Deepseek (2)', '握力器')).toBe(
      '握力器 (2)'
    );
  });

  it('keeps a manually renamed title', () => {
    expect(conversationLabelForTask('deepseek', 'release-triage', '握力器')).toBe(
      'release-triage'
    );
  });

  it('falls back to the provider label without a task name', () => {
    expect(conversationLabelForTask('pd-sxsj', 'pd-sxsj (1)', '')).toBe('Pd-sxsj (1)');
    expect(conversationLabelForTask('pd-sxsj', 'pd-sxsj (1)', null)).toBe('Pd-sxsj (1)');
  });
});

describe('nextDefaultConversationTitle with a task scope', () => {
  it('counts the task-named first conversation as index 1', () => {
    expect(
      nextDefaultConversationTitle(
        'deepseek',
        [{ providerId: 'deepseek', title: '握力器' }],
        '握力器'
      )
    ).toBe('握力器 · Deepseek (2)');
  });

  it('counts a scoped title so a third conversation does not collide', () => {
    expect(
      nextDefaultConversationTitle(
        'deepseek',
        [
          { providerId: 'deepseek', title: '握力器' },
          { providerId: 'deepseek', title: '握力器 · Deepseek (2)' },
        ],
        '握力器'
      )
    ).toBe('握力器 · Deepseek (3)');
  });
});
