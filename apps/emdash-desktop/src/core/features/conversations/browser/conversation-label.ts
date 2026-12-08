// [XG-CUSTOM 2026-12-08] 标签直接用任务名（用户口径：一个 task 一个 task_id，任务名做名字）。
//
// 会话标题在库里存的是建会话那一刻的默认值（旧的是 "Pd-sxsj (1)"，2026-11-27 之后是
// "<任务名> · Deepseek (1)"）。展示时统一换成**当前**任务名，这样：
//   · 老任务不用迁移数据也能立刻显示任务名；
//   · 任务改名后标签跟着变，不会留在旧名字上；
//   · 用户手动改过名的会话不受影响（见 conversationLabelForTask）。
import { conversationLabelForTask } from '@core/features/conversations/api/browser/conversation-title-utils';
import {
  getTaskStore,
  taskDisplayName,
} from '@core/features/tasks/api/browser/task-state/task-selectors';
import type { Conversation } from '@core/primitives/conversations/api';

type ConversationLabelInput = Pick<Conversation, 'providerId' | 'title' | 'projectId' | 'taskId'>;

/** Call only inside `observer` components (MobX reads the task store). */
export function conversationLabel(conversation: ConversationLabelInput): string {
  const task = getTaskStore(conversation.projectId, conversation.taskId);
  return conversationLabelForTask(
    conversation.providerId,
    conversation.title ?? '',
    taskDisplayName(task)
  );
}
