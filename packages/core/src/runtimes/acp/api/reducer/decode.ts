/**
 * Baseline ACP SessionUpdate decoder.
 *
 * Converts raw ACP SDK SessionUpdate notifications into the parser's internal
 * NormalizedEvent vocabulary. This is the parser-owned equivalent of the
 * legacy toAgentUpdate in agent-update.ts — it is stateless, pure, and
 * handles all ACP-specific decoding:
 *
 *   - Extracts text from content blocks for message and thinking variants.
 *   - Extracts diff blocks from ToolCallContent arrays.
 *   - Passes status and kind through unchanged (no UI-level remapping here).
 *   - Preserves missing message ids for the stateful reducer to segment.
 *   - Sets parentToolCallId to null (providers enrich via EnrichHook).
 *   - Returns { kind: 'ignored' } for variants not yet rendered.
 */

import type { SessionUpdate, ToolCallContent, ToolCallLocation } from '@agentclientprotocol/sdk';
import { isHiddenContextBlock } from '../models/prompt';
import type {
  NormalizedDiff,
  NormalizedEvent,
  NormalizedToolLocation,
  NormalizedToolStatus,
} from './normalized-event';

/** [XG-CUSTOM 2026-10-28] 从 ACP `_meta.xg.ts` 取消息时间；**只认有限数字**，其它一律 undefined。 */
/** [XG 2026-12-10] PD 的稳定 turnId；没有就 undefined（其它 agent 不受影响）。 */
function xgTurnIdOf(update: { _meta?: unknown }): string | undefined {
  const meta = update._meta as { xg?: { turnId?: unknown } } | undefined;
  const value = meta?.xg?.turnId;
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function messageAt(update: { _meta?: unknown }): number | undefined {
  const meta = update._meta as { xg?: { ts?: unknown } } | undefined;
  const ts = meta?.xg?.ts;
  return typeof ts === 'number' && Number.isFinite(ts) && ts > 0 ? ts : undefined;
}

function extractDiffs(
  content: ReadonlyArray<ToolCallContent> | null | undefined
): NormalizedDiff[] {
  if (!content) return [];
  const diffs: NormalizedDiff[] = [];
  for (const block of content) {
    if (block.type === 'diff') {
      diffs.push({ path: block.path, oldText: block.oldText ?? null, newText: block.newText });
    }
  }
  return diffs;
}

function extractLocations(
  locations: ReadonlyArray<ToolCallLocation> | null | undefined
): NormalizedToolLocation[] {
  return (locations ?? []).map((location) => ({
    path: location.path,
    ...(location.line !== undefined && location.line !== null ? { line: location.line } : {}),
  }));
}

function hasOwnField<T extends object>(value: T, field: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, field);
}

/**
 * [XG-CUSTOM 2026-10-10] Read one key out of an ACP `_meta` bag.
 *
 * `_meta` is typed `unknown` (officially "reserved for clients and agents to attach
 * additional metadata"), so it may be anything at all — including a primitive, an
 * array, or an object whose values are objects. This never throws and never coerces:
 * a caller that needs a string must still go through `imageMetaString`.
 */
function imageMetaValue(meta: unknown, key: string): unknown {
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return undefined;
  return (meta as Record<string, unknown>)[key];
}

/** [XG-CUSTOM 2026-10-10] Accept **only** a string, trimmed; everything else becomes `''`. */
function imageMetaString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function collectTextPayload(value: unknown, parts: string[]): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectTextPayload(item, parts);
    return;
  }

  const raw = value as { type?: unknown; text?: unknown; content?: unknown };
  if (raw.type === 'text' && typeof raw.text === 'string') {
    parts.push(raw.text);
    return;
  }
  collectTextPayload(raw.content, parts);
}

function stripSingleCodeFence(text: string): string {
  const trimmed = text.trim();
  const match = /^```[^\n]*\n([\s\S]*?)\n```$/.exec(trimmed);
  return match ? match[1] : text;
}

function extractTextOutput(
  content: ReadonlyArray<ToolCallContent> | null | undefined
): string | undefined {
  if (!content) return undefined;
  const parts: string[] = [];
  for (const block of content) {
    const raw = block as { type?: unknown; content?: unknown; text?: unknown };
    if (raw.type === 'content') {
      collectTextPayload(raw.content, parts);
    } else if (raw.type === 'text' && typeof raw.text === 'string') {
      parts.push(raw.text);
    }
  }
  const text = parts.join('\n');
  return text ? stripSingleCodeFence(text) : undefined;
}

function extractTerminalId(update: SessionUpdate): string | undefined {
  const raw = update as unknown as { terminalId?: unknown; terminal_id?: unknown };
  if (typeof raw.terminalId === 'string') return raw.terminalId;
  if (typeof raw.terminal_id === 'string') return raw.terminal_id;
  return undefined;
}

/**
 * Provider-supplied one-line purpose of a tool call. Checked on the update
 * itself and inside `rawInput` (Claude Code's Bash tool carries a
 * `description` argument there, and only on the `tool_call_update` that also
 * delivers the command).
 */
function extractInputSummary(update: SessionUpdate): string | undefined {
  const raw = update as unknown as {
    inputSummary?: unknown;
    input_summary?: unknown;
    description?: unknown;
    rawInput?: { description?: unknown } | null;
  };
  if (typeof raw.inputSummary === 'string') return raw.inputSummary;
  if (typeof raw.input_summary === 'string') return raw.input_summary;
  if (typeof raw.description === 'string') return raw.description;
  if (typeof raw.rawInput?.description === 'string') return raw.rawInput.description;
  return undefined;
}

/**
 * [XG-CUSTOM 2026-12-08] PD 扩展 `checkpoint_update` → 文件检查点行。
 *
 * 载荷来自 PD 自己的 ACP 桥（见 `pd/src/cli/xgCheckpointRows.ts`），形状固定；
 * 这里仍然逐字段收敛类型（数字非负、枚举受限），坏数据退化成 `ignored`，
 * 不让一行检查点把整轮更新打断。别的 agent 不发这个 variant，老客户端也会忽略。
 */
function decodeCheckpointUpdate(update: Record<string, unknown>): NormalizedEvent {
  const num = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  const checkpointId = typeof update.checkpointId === 'string' ? update.checkpointId : '';
  if (!checkpointId) return { kind: 'ignored' };
  const rawTotals = (update.totals || {}) as Record<string, unknown>;
  const files = (Array.isArray(update.files) ? update.files : [])
    .map((file) => file as Record<string, unknown>)
    .map((file) => ({
      path: typeof file.path === 'string' ? file.path : '',
      operation: (file.operation === 'created' || file.operation === 'deleted'
        ? file.operation
        : 'updated') as 'created' | 'updated' | 'deleted',
      added: num(file.added),
      removed: num(file.removed),
      restorable: file.restorable !== false,
      binary: file.binary === true,
    }))
    .filter((file) => file.path !== '');
  return {
    kind: 'checkpoint',
    checkpointId,
    turnId: typeof update.turnId === 'string' ? update.turnId : '',
    createdAt: typeof update.createdAt === 'string' ? update.createdAt : '',
    files,
    totals: {
      files: num(rawTotals.files) || files.length,
      added: num(rawTotals.added),
      removed: num(rawTotals.removed),
      unprotected: num(rawTotals.unprotected),
    },
    ...(num(update.omitted) ? { omitted: num(update.omitted) } : {}),
  };
}

/**
 * Decode a raw ACP SessionUpdate into a NormalizedEvent.
 * Stateless — does not depend on turn or session context.
 */
export function decodeSessionUpdate(update: SessionUpdate): NormalizedEvent {
  // [XG-CUSTOM 2026-12-08] 自定义 variant 不在 SDK 的 SessionUpdate 联合里，先按裸记录收。
  if ((update as unknown as { sessionUpdate?: string }).sessionUpdate === 'checkpoint_update') {
    return decodeCheckpointUpdate(update as unknown as Record<string, unknown>);
  }
  switch (update.sessionUpdate) {
    case 'user_message_chunk': {
      if (update.content.type !== 'text' || !update.content.text) return { kind: 'ignored' };
      if (isHiddenContextBlock(update.content.text)) return { kind: 'ignored' };
      return {
        kind: 'message',
        role: 'user',
        messageId: update.messageId ?? null,
        text: update.content.text,
        ...(messageAt(update) !== undefined ? { at: messageAt(update) } : {}),
        ...(xgTurnIdOf(update) !== undefined ? { xgTurnId: xgTurnIdOf(update) } : {}),
      };
    }

    case 'agent_message_chunk': {
      // [XG-CUSTOM 2026-10-09] Agent-sent inline image blocks (项我/xiangwo bridge):
      // `content = { type: 'image', mimeType, data }` used to be silently dropped
      // here (`type !== 'text'` -> ignored), so generated images never reached the
      // transcript. Emit a text-less message event carrying the image instead; the
      // text branch and the non-text/non-image `ignored` behaviour are unchanged.
      //
      // [XG-CUSTOM 2026-10-10] The card's caption / corner badge / click target now ride on
      // ACP's **native** fields: `ContentBlock.uri` and the official extension slot
      // `ContentBlock._meta` (`{ caption, sourceHost }`). That retires the custom
      // `[XG-IMG-META]` text marker the bridge used to send; `_meta` is `unknown` by
      // contract, so **only strings are accepted** and anything else is ignored.
      if (update.content.type === 'image') {
        if (!update.content.data) return { kind: 'ignored' };
        const uri = imageMetaString(update.content.uri);
        const caption = imageMetaString(imageMetaValue(update.content._meta, 'caption'));
        const sourceHost = imageMetaString(imageMetaValue(update.content._meta, 'sourceHost'));
        return {
          kind: 'message',
          role: 'assistant',
          messageId: update.messageId ?? null,
          text: '',
          ...(messageAt(update) !== undefined ? { at: messageAt(update) } : {}),
          images: [
            {
              mimeType: update.content.mimeType,
              data: update.content.data,
              ...(uri !== '' ? { uri } : {}),
              ...(caption !== '' ? { caption } : {}),
              ...(sourceHost !== '' ? { sourceHost } : {}),
            },
          ],
        };
      }
      // [XG-CUSTOM 2026-10-10] ACP-native `resource_link` block: decode it into its
      // own row event (routed independently — never appended to the message text).
      // `uri` and `name` are both required by ACP; a block missing either is
      // dropped whole rather than producing a half-built row.
      if (update.content.type === 'resource_link') {
        const uri = (update.content.uri ?? '').trim();
        const name = (update.content.name ?? '').trim();
        if (!uri || !name) return { kind: 'ignored' };
        const title = (update.content.title ?? '').trim();
        const description = (update.content.description ?? '').trim();
        const mimeType = (update.content.mimeType ?? '').trim();
        const size = update.content.size;
        return {
          kind: 'resource_link',
          uri,
          name,
          ...(title ? { title } : {}),
          ...(description ? { description } : {}),
          ...(mimeType ? { mimeType } : {}),
          ...(typeof size === 'number' && Number.isFinite(size) && size >= 0 ? { size } : {}),
        };
      }
      if (update.content.type !== 'text' || !update.content.text) return { kind: 'ignored' };
      return {
        kind: 'message',
        role: 'assistant',
        messageId: update.messageId ?? null,
        text: update.content.text,
        ...(messageAt(update) !== undefined ? { at: messageAt(update) } : {}),
        ...(xgTurnIdOf(update) !== undefined ? { xgTurnId: xgTurnIdOf(update) } : {}),
      };
    }

    case 'agent_thought_chunk': {
      if (update.content.type !== 'text' || !update.content.text) return { kind: 'ignored' };
      return {
        kind: 'thinking',
        messageId: update.messageId ?? null,
        text: update.content.text,
        ...(xgTurnIdOf(update) !== undefined ? { xgTurnId: xgTurnIdOf(update) } : {}),
      };
    }

    case 'tool_call': {
      const terminalId = extractTerminalId(update);
      const inputSummary = extractInputSummary(update);
      return {
        kind: 'tool_call',
        toolCallId: update.toolCallId,
        title: update.title,
        toolKind: update.kind ?? null,
        status: (update.status as NormalizedToolStatus | undefined) ?? null,
        parentToolCallId: null,
        diffs: extractDiffs(update.content),
        locations: extractLocations(update.locations),
        ...(inputSummary !== undefined ? { inputSummary } : {}),
        ...(terminalId !== undefined ? { terminalId } : {}),
      };
    }

    case 'tool_call_update': {
      const inputSummary = extractInputSummary(update);
      const outputText = extractTextOutput(update.content ?? undefined);
      const terminalId = extractTerminalId(update);
      const hasContent = hasOwnField(update, 'content');
      const hasLocations = hasOwnField(update, 'locations');
      return {
        kind: 'tool_update',
        toolCallId: update.toolCallId,
        parentToolCallId: null,
        ...(hasOwnField(update, 'title') ? { title: update.title ?? null } : {}),
        ...(hasOwnField(update, 'kind') ? { toolKind: update.kind ?? null } : {}),
        ...(hasOwnField(update, 'status')
          ? { status: (update.status as NormalizedToolStatus | undefined | null) ?? null }
          : {}),
        ...(hasContent ? { diffs: extractDiffs(update.content) } : {}),
        ...(hasLocations ? { locations: extractLocations(update.locations) } : {}),
        ...(inputSummary !== undefined ? { inputSummary } : {}),
        ...(outputText !== undefined ? { outputText } : {}),
        ...(terminalId !== undefined ? { terminalId } : {}),
      };
    }

    case 'plan': {
      return {
        kind: 'plan',
        entries: update.entries.map((e) => ({
          content: e.content,
          status: e.status,
          priority: e.priority,
        })),
      };
    }

    case 'config_option_update': {
      const raw = update as unknown as { configOptions?: unknown };
      const options = Array.isArray(raw.configOptions) ? raw.configOptions : [];
      return { kind: 'config', options };
    }

    case 'available_commands_update': {
      const raw = update as unknown as { availableCommands?: unknown };
      const commands = Array.isArray(raw.availableCommands) ? raw.availableCommands : [];
      return { kind: 'commands', commands };
    }

    case 'usage_update': {
      const raw = update as unknown as {
        used?: number;
        size?: number;
        cost?: { amount?: number; currency?: string } | null;
      };
      const contextUsed = raw.used ?? 0;
      const contextSize = raw.size ?? 0;
      const cost =
        raw.cost && typeof raw.cost.amount === 'number' && raw.cost.currency
          ? { amount: raw.cost.amount, currency: raw.cost.currency }
          : null;
      // [XG-PORT 2026-12-04] provider 的 _meta.xiangwo.usage 把上下文占用归到具体专家行。
      const usageMeta = (
        (update as unknown as { _meta?: { xiangwo?: { usage?: { agentId?: unknown; model?: unknown } } } })
          ._meta?.xiangwo?.usage ?? {}
      );
      const agentId = typeof usageMeta.agentId === 'string' && usageMeta.agentId ? usageMeta.agentId : undefined;
      const model = typeof usageMeta.model === 'string' && usageMeta.model ? usageMeta.model : undefined;
      return {
        kind: 'usage',
        usage: { contextUsed, contextSize, cost },
        ...(agentId ? { agentId } : {}),
        ...(model ? { model } : {}),
      };
    }

    // [XG-CUSTOM 2026-11-26] ACP 1.9 原生子代理更新：Dot/专家可以直接作为
    //   `subagent_update` 上报，不再由 provider 自己伪造 tool_call 行。
    case 'subagent_update': {
      const sid = update.sessionId;
      const state = update.state?.state;
      const status: NormalizedToolStatus | null =
        state === 'running'
          ? 'in_progress'
          : state === 'requires_action'
            ? 'pending'
            : state === 'idle'
              ? update.state && 'stopReason' in update.state &&
                update.state.stopReason === 'error'
                ? 'failed'
                : 'completed'
              : null;
      if (update.title || update.description) {
        return {
          kind: 'subagent',
          operation: 'start',
          toolCallId: `subagent:${sid}`,
          title: update.title ?? update.description ?? sid,
          status,
          parentToolCallId: null,
          background: true,
          agentId: sid,
        };
      }
      return {
        kind: 'subagent_update',
        agentId: sid,
        status: status ?? 'in_progress',
        ...(update.description ? { summary: update.description } : {}),
      };
    }

    case 'session_info_update': {
      const raw = update as unknown as { title?: string };
      if (!raw.title) return { kind: 'ignored' };
      return { kind: 'title', title: raw.title };
    }

    // plan_update and plan_removed are UNSTABLE/ID-based ACP variants gated
    // behind PlanCapabilities — not emitted by Claude. Ignored for now.
    default:
      return { kind: 'ignored' };
  }
}
