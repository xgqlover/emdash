// [XG-CUSTOM 2026-11-25] T5：task 创建即绑舱（emdash → 项我 Linux sidecar）。
import type { Task } from '@core/primitives/tasks/api';
import type { CreateTaskParams } from '@core/features/tasks/api';
import type { TaskService } from '@core/features/tasks/api/node/task-service';
export type CabinBindResult = {
  ok: boolean;
  cabin_id?: string;
  /** [XG-CUSTOM 2026-12-20] 8900 退役后绑定职责交给 PD 会话内自动补齐。 */
  delegated?: boolean;
  reason?: string;
  error?: string;
};

/**
 * 只写 T5 舱映射；不创建/修改 task 行。
 *
 * 失败必须 fail-open：Windows 离线、Linux agent 重启、T5 关闭，都不能挡 task 创建。
 * task 的正式 owner 仍是 emdash；这里只把同一个 task_id 绑到同一个舱。
 */
export async function bindTaskCabin(
  task: Pick<Task, 'id' | 'projectId' | 'name'> & { content?: string; bot?: string }
): Promise<CabinBindResult> {
  if (process.env.XG_T5_BIND === '0') return { ok: false, error: 'disabled by XG_T5_BIND=0' };
  if (!task.id || !task.projectId) return { ok: false, error: 'task id/projectId missing' };
  // [XG-CUSTOM 2026-12-20] 8900 已退役：原 POST /v1/dot/cabins/bind 不再可用，
  //   也不要在每个新 task 上再打 3s 超时的死端点。
  //   舱绑定统一由 PD 会话内 xgTaskIdentity.ensureTaskCabinMeta() 调 canonical
  //   scripts/xg_cabin_bind.py 自动补齐（与 PD 的 task 身份解析同一份写入）。
  //   这里保留 task:created 钩子与 taskBotFromParams/taskContentFromParams 解析，便于
  //   以后若要改成直接走 PD/本机 CLI，调用点不需要改。
  return {
    ok: true,
    delegated: true,
    reason: 'cabin bind delegated to PD task session auto-bind (8900 retired)',
  };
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

/**
 * [XG-CUSTOM 2026-12-09] 从 task config 的 provider 取业务 bot 名。
 * 定式：一个 bot 一个入口 `pd-<bot>`（pd-babado / pd-sxsj）。非 pd-* 的 provider
 * （deepseek/claude/codex…）不是 bot 身份，返回空；调用方退回 projectId，由后端再解析。
 */
export function taskBotFromParams(params: CreateTaskParams | undefined): string {
  const provider = String(params?.taskConfig?.initialConversation?.provider || '').trim();
  const match = /^pd-(.+)$/.exec(provider);
  return match ? match[1].trim() : '';
}

/** 装在 TaskService 上；`task:created` 是已提交事务后触发（第二参就是建 task 的 params）。 */
export function installTaskCabinBridge(taskService: TaskService): void {
  taskService.on('task:created', (task, params) => {
    void bindTaskCabin({
      ...task,
      bot: taskBotFromParams(params),
      content: taskContentFromParams(params),
    });
  });
}
