// [XG 2026-11-25] T5：task 创建即绑舱（emdash → 项我 Linux sidecar）。
import type { Task } from '@core/primitives/tasks/api';
import type { TaskService } from '@core/features/tasks/api/node/task-service';
import { log } from '@emdash/shared/logger';

const DEFAULT_DOT_BASE = 'http://192.168.15.195:8900';

function dotBase(): string {
  return (process.env.XG_DOT_BASE || DEFAULT_DOT_BASE).replace(/\/+$/, '');
}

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
export async function bindTaskCabin(task: Pick<Task, 'id' | 'projectId' | 'name'>): Promise<CabinBindResult> {
  if (process.env.XG_T5_BIND === '0') return { ok: false, error: 'disabled by XG_T5_BIND=0' };
  if (!task.id || !task.projectId) return { ok: false, error: 'task id/projectId missing' };
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const res = await fetch(`${dotBase()}/v1/dot/cabins/bind`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task_id: task.id,
          bot: task.projectId,
          topic: task.name || '',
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

/** 装在 TaskService 上；`task:created` 是已提交事务后触发。 */
export function installTaskCabinBridge(taskService: TaskService): void {
  taskService.on('task:created', (task) => {
    void bindTaskCabin(task);
  });
}
