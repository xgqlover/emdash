// [XG-CUSTOM 2026-11-25] T5：task 创建即绑舱（emdash → 项我 Linux sidecar）。
import type { Task } from '@core/primitives/tasks/api';
import type { CreateTaskParams } from '@core/features/tasks/api';
import type { TaskService } from '@core/features/tasks/api/node/task-service';
import { log } from '@emdash/shared/logger';

// [XG-CUSTOM 2026-11-27] 基址不再写死（原为旧 WiFi IP，换线后必 3 秒超时 ⇒ 每次都 cabin bind failed）
import { resolveDotBaseNode } from '@core/services/xg-dot-base/node/dot-base';

export type CabinBindResult = {
  ok: boolean;
  cabin_id?: string;
  error?: string;
};

/**
 * 只写 T5 舱映射；不创建/修改 task 行。
 *
 * 失败必须 fail-open：Windows 离线、Linux agent 重启、T5 关闭，都不能挡 task 创建。
 * task 的正式 owner 仍是 emdash；这里只把同一个 task_id 绑到同一个舱。
 */
export async function bindTaskCabin(
  task: Pick<Task, 'id' | 'projectId' | 'name'> & { content?: string }
): Promise<CabinBindResult> {
  if (process.env.XG_T5_BIND === '0') return { ok: false, error: 'disabled by XG_T5_BIND=0' };
  if (!task.id || !task.projectId) return { ok: false, error: 'task id/projectId missing' };
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const base = await resolveDotBaseNode();
      if (!base) {
        log.warn('T5 cabin bind skipped: dot base unreachable', { taskId: task.id });
        return { ok: false, error: 'dot base unreachable（8900 候选全不可达）' };
      }
      const res = await fetch(`${base}/v1/dot/cabins/bind`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task_id: task.id,
          bot: task.projectId,
          topic: task.name || '',
          // [XG 2026-12-03] 建 task 的**内容**（原生 initialPrompt/initialQueue）→ 舱 meta。
          // 项我在这个 task 第一次干活（拿到 worktree cwd）时用它开主题包；标题仍走 topic。
          ...(task.content ? { content: task.content } : {}),
        }),
        signal: controller.signal,
      });
      const data = (await res.json().catch(() => ({}))) as CabinBindResult;
      if (!res.ok || !data.ok) {
        log.warn('T5 cabin bind failed', {
          taskId: task.id,
          projectId: task.projectId,
          status: res.status,
          error: data.error ?? '',
        });
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    log.warn('T5 cabin bind failed', {
      taskId: task.id,
      projectId: task.projectId,
      error: error instanceof Error ? error.message : String(error),
    });
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * 从建 task 参数里取「内容」：`initialPrompt` 优先，其次 `initialQueue[0].text`。
 * 两者都是 emdash 原生字段（`task-config.ts`），不新增设定。
 */
export function taskContentFromParams(params: CreateTaskParams | undefined): string {
  const ic = params?.taskConfig?.initialConversation;
  const first = ic?.initialQueue?.[0]?.text;
  return String(ic?.initialPrompt || first || '').trim();
}

/** 装在 TaskService 上；`task:created` 是已提交事务后触发（第二参就是建 task 的 params）。 */
export function installTaskCabinBridge(taskService: TaskService): void {
  taskService.on('task:created', (task, params) => {
    void bindTaskCabin({ ...task, content: taskContentFromParams(params) });
  });
}
