import { z } from 'zod';

export const agentStatusSchema = z.enum(['running', 'completed', 'failed']);
export type AgentStatus = z.infer<typeof agentStatusSchema>;

// [XG-PORT 2026-12-04] 字段照 openJiuwen `teamArea/workflowTypes.ts` 的 WorkflowAgent：
//   model / token_count / node_type / activity[]。全部 optional，旧 provider 不发也能过 schema。
//   activity 只存 provider 明确给过的进展/工具文本，客户端不根据“正在跑”去猜。
export const agentNodeTypeSchema = z.enum([
  'agent',
  'agent_session',
  'agent_session_fork',
  'human',
  'human_session',
]);
export type AgentNodeType = z.infer<typeof agentNodeTypeSchema>;

export const agentActivitySchema = z.object({
  /** Epoch ms when the runtime received the activity. */
  at: z.number(),
  kind: z.enum(['status', 'tool', 'usage']),
  /** Provider-supplied text (subagent description / tool title). Never synthesized. */
  text: z.string(),
});
export type AgentActivity = z.infer<typeof agentActivitySchema>;

export const agentStateSchema = z.object({
  /** Provider/runtime id for the spawned agent; stable across later status notifications. */
  agentId: z.string(),
  /** Tool call that launched or represents this agent in the transcript. */
  toolCallId: z.string(),
  /** Turn that launched the agent; null only for orphan updates whose launch was never observed. */
  launchTurnId: z.string().nullable(),
  name: z.string(),
  status: agentStatusSchema,
  /** Epoch ms when the runtime first observed this agent. */
  startedAt: z.number(),
  /** Epoch ms when the agent reached a terminal status. Absent while running. */
  completedAt: z.number().optional(),
  /** True for Claude-style async/background agents that can outlive their launch turn. */
  background: z.boolean().optional(),
  /** Provider-managed file containing background-agent output, when available. */
  outputFile: z.string().optional(),
  /** Provider-supplied completion summary for background-agent updates. */
  summary: z.string().optional(),
  /** Model that actually served the call, when the provider reports it. */
  model: z.string().optional(),
  /** Provider-reported token count for this agent's last/most recent call. */
  tokenCount: z.number().int().optional(),
  /** Node kind from upstream WorkflowAgent; defaults to 'agent' when absent. */
  nodeType: agentNodeTypeSchema.optional(),
  /** Bounded provider-supplied activity trail (oldest → newest). */
  activity: z.array(agentActivitySchema).max(20).optional(),
});

export type AgentState = z.infer<typeof agentStateSchema>;
