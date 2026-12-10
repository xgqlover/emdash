import type {
  AvailableCommand,
  SessionConfigOption,
  SessionUpdate,
} from '@agentclientprotocol/sdk';

export type AttachmentRef = {
  id: string;
  name: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
};

export type SessionUsage = {
  contextSize: number;
  contextUsed: number;
  cost: { amount: number; currency: string } | null;
};

/**
 * [XG-CUSTOM 2026-10-09] Inline image block sent **by an agent**.
 *
 * `data` is the **bare base64 payload** exactly as ACP delivered it — no
 * `data:` URL prefix; renderers compose `data:<mimeType>;base64,<data>`
 * themselves. Introduced for the 项我 (xiangwo) bridge, which sends generated
 * images as `agent_message_chunk` updates whose content block is
 * `{ type: 'image', mimeType, data }` (previously dropped by the decoder).
 */
export type NormalizedImageBlock = {
  /** MIME type as reported by ACP (e.g. `image/png`, `image/jpeg`). */
  mimeType: string;
  /** Base64 payload, no data-URL prefix. */
  data: string;
  /**
   * [XG-CUSTOM 2026-10-10] ACP `ImageContent.uri` — the source page (`http(s)`) or a
   * local absolute path. Replaces the custom `[XG-IMG-META]` marker's `page` field.
   */
  uri?: string;
  /**
   * [XG-CUSTOM 2026-10-10] `ImageContent._meta.caption` (ACP's official extension slot):
   * the small caption under the card — `alt` preferred, else `source`.
   */
  caption?: string;
  /** [XG-CUSTOM 2026-10-10] `ImageContent._meta.sourceHost`: corner badge = `host(page)`, else `source`. */
  sourceHost?: string;
};

export type PlanEntryInput = {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
  priority: 'high' | 'medium' | 'low';
};

export type NormalizedDiff = {
  path: string;
  oldText: string | null;
  newText: string;
};

export type NormalizedToolLocation = {
  path: string;
  line?: number;
};

export type NormalizedToolStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

export type NormalizedEvent =
  | { kind: 'mcp_startup_failure'; server: string; error: string }
  | {
      kind: 'notification';
      title: string;
      text: string;
    }
  | {
      kind: 'message';
      promptId?: string;
      role: 'user' | 'assistant';
      messageId: string | null;
      text: string;
      /**
       * [XG-CUSTOM 2026-10-28] 这条消息的时间（epoch 毫秒），来自 ACP `update._meta.xg.ts`。
       * 项我 的桥在每条 message chunk 上带它；别的 agent 不带就是 undefined（**不要瞎补当前时间**）。
       */
      at?: number;
      /** [XG 2026-12-10] PD 的稳定 turnId（`_meta.xg.turnId`）；有它就不再按位置生成。 */
      xgTurnId?: string;
      attachments?: AttachmentRef[];
      /** [XG-CUSTOM 2026-10-09] Agent-sent inline images (base64 payloads). */
      images?: NormalizedImageBlock[];
    }
  | {
      kind: 'thinking';
      messageId: string | null;
      text: string;
      /** [XG 2026-12-10] 同 message.xgTurnId。 */
      xgTurnId?: string;
    }
  | {
      kind: 'tool_call';
      toolCallId: string;
      title: string;
      toolKind: string | null;
      status: NormalizedToolStatus | null;
      parentToolCallId: string | null;
      diffs: NormalizedDiff[];
      locations: NormalizedToolLocation[];
      inputSummary?: string;
      outputText?: string;
      terminalId?: string;
    }
  | {
      kind: 'subagent';
      operation?: 'start' | 'update';
      toolCallId: string;
      title: string;
      status: NormalizedToolStatus | null;
      parentToolCallId: string | null;
      inputSummary?: string;
      background?: boolean;
      agentId?: string;
      outputFile?: string;
      /** [XG-PORT 2026-12-04] Provider-reported model / token count (upstream WorkflowAgent). */
      model?: string;
      tokenCount?: number;
      nodeType?: 'agent' | 'agent_session' | 'agent_session_fork' | 'human' | 'human_session';
    }
  | {
      kind: 'subagent_update';
      toolCallId?: string;
      agentId?: string;
      status: NormalizedToolStatus;
      summary?: string;
      outputFile?: string;
      /** Provider-reported token count for this update. */
      tokenCount?: number;
    }
  | {
      kind: 'search';
      operation?: 'start' | 'update';
      toolCallId: string;
      query: string;
      status: NormalizedToolStatus | null;
      parentToolCallId: string | null;
      matchCount?: number;
    }
  | {
      kind: 'mcp_tool';
      operation?: 'start' | 'update';
      toolCallId: string;
      server?: string;
      tool: string;
      status: NormalizedToolStatus | null;
      parentToolCallId: string | null;
      inputSummary?: string;
    }
  | {
      kind: 'web_fetch';
      operation?: 'start' | 'update';
      toolCallId: string;
      url: string;
      title?: string;
      status: NormalizedToolStatus | null;
      parentToolCallId: string | null;
    }
  | {
      kind: 'tool_update';
      toolCallId: string;
      title?: string | null;
      toolKind?: string | null;
      status?: NormalizedToolStatus | null;
      parentToolCallId: string | null;
      /** Present only when ACP supplied content; an empty array explicitly clears prior diffs. */
      diffs?: NormalizedDiff[];
      /** Present only when ACP supplied locations; an empty array explicitly clears them. */
      locations?: NormalizedToolLocation[];
      inputSummary?: string;
      outputText?: string;
      terminalId?: string;
    }
  | {
      kind: 'plan';
      entries: PlanEntryInput[];
    }
  | {
      kind: 'config';
      options: ReadonlyArray<SessionConfigOption>;
    }
  | {
      kind: 'commands';
      commands: ReadonlyArray<AvailableCommand>;
    }
  | {
      kind: 'usage';
      usage: SessionUsage;
      /** [XG-CUSTOM 2026-12-04] [XG-PORT] 这颗 usage 属于哪个子代理（_meta.xiangwo.usage.agentId）。 */
      agentId?: string;
      /** 该子代理实际用的模型（provider 报才有）。 */
      model?: string;
    }
  | {
      kind: 'title';
      title: string;
    }
  // [XG-CUSTOM 2026-10-10] ACP-native `resource_link` content block (sub-artifact /
  // reference card). Decoded into its own transcript row — it must NOT be folded
  // into the surrounding assistant message bubble.
  | {
      kind: 'resource_link';
      /** Required by ACP. http(s) URL, absolute path, or a custom scheme. */
      uri: string;
      /** Required by ACP; human-readable name shown for the resource. */
      name: string;
      title?: string;
      description?: string;
      mimeType?: string;
      /** Size of the linked resource in bytes, when ACP supplied one. */
      size?: number;
    }
  // [XG-CUSTOM 2026-12-08] PD 扩展：一轮结束时的文件检查点摘要
  //   （`sessionUpdate: "checkpoint_update"`；别的 agent 不发就没有这一行）。
  | {
      kind: 'checkpoint';
      checkpointId: string;
      turnId: string;
      createdAt: string;
      files: Array<{
        path: string;
        operation: 'created' | 'updated' | 'deleted';
        added: number;
        removed: number;
        restorable: boolean;
        binary: boolean;
      }>;
      totals: { files: number; added: number; removed: number; unprotected: number };
      omitted?: number;
    }
  | { kind: 'ignored' };

export type EnrichHook = (event: NormalizedEvent, raw: SessionUpdate) => NormalizedEvent;
