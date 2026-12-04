// [XG-CUSTOM] 项我子代理 enrich（见 CUSTOMIZATIONS.md）
// 把 xiangwo_acp.py 发的「专家 spawn」工具调用（_meta.xiangwo.subagent=true）
// 提升为 emdash 原生 subagent 事件，让聊天窗显示「子代理行」（运行中/完成/后台）。
// [XG-PORT 2026-12-04] 同时透传上游 WorkflowAgent 的 model / tokenCount / nodeType；
// 完成态（tool_call_update）也折成 subagent_update，带上 provider 给的 gist。
import type { SessionUpdate } from '@agentclientprotocol/sdk';
import type { NormalizedEvent } from '@emdash/core/runtimes/acp/api';

type XiangwoMeta = {
  xiangwo?: {
    subagent?: boolean;
    agentId?: string;
    background?: boolean;
    inputSummary?: string;
    model?: string;
    tokens?: number;
    tokenCount?: number;
    nodeType?: 'agent' | 'agent_session' | 'agent_session_fork' | 'human' | 'human_session';
  };
};

function tokenCountOf(meta: NonNullable<NonNullable<XiangwoMeta['xiangwo']>>): number | undefined {
  const n = meta.tokens ?? meta.tokenCount;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined;
}

export function enrichXiangwoUpdate(update: NormalizedEvent, raw: SessionUpdate): NormalizedEvent {
  if (update.kind !== 'tool_call' && update.kind !== 'tool_update') return update;
  const meta = (raw._meta as XiangwoMeta | null | undefined)?.xiangwo;
  if (!meta?.subagent) return update;

  const tokens = tokenCountOf(meta);
  const model = typeof meta.model === 'string' && meta.model.trim() ? meta.model.trim() : undefined;

  // 专家 spawn 工具调用 → 原生 subagent 事件
  if (update.kind === 'tool_call') {
    return {
      kind: 'subagent',
      toolCallId: update.toolCallId,
      title: update.title,
      status: update.status,
      parentToolCallId: update.parentToolCallId,
      inputSummary: meta.inputSummary ?? update.inputSummary,
      background: meta.background ?? false,
      agentId: meta.agentId,
      ...(model ? { model } : {}),
      ...(tokens !== undefined ? { tokenCount: tokens } : {}),
      ...(meta.nodeType ? { nodeType: meta.nodeType } : {}),
    };
  }

  // 完成/进度更新 → subagent_update（provider 的 rawOutput.gist 是唯一可信的摘要来源）。
  const rawOutput = (raw as { rawOutput?: { gist?: unknown } }).rawOutput;
  const gist =
    typeof rawOutput?.gist === 'string' && rawOutput.gist.trim() ? rawOutput.gist.trim() : undefined;
  return {
    kind: 'subagent_update',
    ...(update.toolCallId ? { toolCallId: update.toolCallId } : {}),
    ...(meta.agentId ? { agentId: meta.agentId } : {}),
    status: update.status ?? 'in_progress',
    ...(gist ? { summary: gist } : {}),
    ...(tokens !== undefined ? { tokenCount: tokens } : {}),
  };
}
