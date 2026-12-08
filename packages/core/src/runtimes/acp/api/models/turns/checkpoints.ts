import { z } from 'zod';

/**
 * [XG-CUSTOM 2026-12-08] 文件检查点行（ACP `checkpoint_update`，PD 自定义扩展）。
 *
 * 每轮结束由 PD 推一次：本轮改了哪些文件、每个文件增删多少行。**只读投影**，
 * 不触发任何恢复；恢复走 `/undo` 斜杠命令 + 二次确认。
 *
 * 用 zod schema 是因为 transcript 会落盘并跨冷启动回灌：没有 schema 的 kind
 * 会被 union 剥掉，历史里那一行就消失。
 */
export const transcriptCheckpointFileSchema = z.object({
  path: z.string(),
  operation: z.enum(['created', 'updated', 'deleted']),
  added: z.number(),
  removed: z.number(),
  restorable: z.boolean(),
  binary: z.boolean(),
});
export type TranscriptCheckpointFile = z.infer<typeof transcriptCheckpointFileSchema>;

export const transcriptCheckpointSchema = z.object({
  kind: z.literal('checkpoint'),
  id: z.string(),
  seq: z.number().int(),
  checkpointId: z.string(),
  turnId: z.string(),
  createdAt: z.string(),
  files: z.array(transcriptCheckpointFileSchema),
  totals: z.object({
    files: z.number(),
    added: z.number(),
    removed: z.number(),
    unprotected: z.number(),
  }),
  /** 文件超过投影上限时，没列出的条数。 */
  omitted: z.number().optional(),
});
export type TranscriptCheckpoint = z.infer<typeof transcriptCheckpointSchema>;
