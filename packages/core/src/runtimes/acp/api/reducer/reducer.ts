import type { SessionUpdate } from '@agentclientprotocol/sdk';
/**
 * Pure parser state reducer.
 *
 * State is now composite — it holds the transcript slice (committed turns +
 * active turn) and the session slices (config, usage, title) side by side.
 * A single reduce() call routes each NormalizedEvent to the appropriate slice:
 *
 *   content and new foreground calls → turn/segment boundaries + item fold.
 *   async tool/plan updates → their owner, without foreground side effects.
 *
 *   session kinds (config / commands / usage / title)
 *     → slice update, no turn boundary side-effect.
 *
 *   ignored → no-op on all slices.
 *
 *   turn_end / replay_end → finalize + commit the active transcript turn.
 *
 * Turn boundary rules (transcript only):
 *   OPEN (implicit):  a new user message (new item id) → close active + open.
 *   OPEN (lazy):      agent content with no active turn → open.
 *   CLOSE (explicit): 'turn_end' / 'replay_end' input → closeActive.
 *   CLOSE (implicit): next new user message while a turn is active → closeActive + open.
 */
import type { AgentState, AgentStatus } from '../models/agents';
import { providerConfigOptionSchema } from '../models/config';
import type { SessionCommand, SessionConfigState, SessionUsage } from '../models/config';
import { initialSessionConfigState } from '../models/config';
import { SESSION_PLAN_ID, type PlanState } from '../models/plan';
import type {
  TranscriptItem,
  ToolNode,
  TranscriptTurnInitiator,
  TranscriptTurnOutcome,
  TranscriptTurn,
} from '../models/turns';
import {
  closeContent,
  initialSegment,
  materializeContent,
  type SegmentState,
} from './content-stream';
import { decodeSessionUpdate } from './decode';
import { routeEvent, type ToolEvent, type ToolOwner } from './event-routing';
import { makeMessageId, makeTurnId } from './ids';
import { foldItem, finalizeItems, type FoldEvent } from './item-fold';
import type { EnrichHook, NormalizedEvent } from './normalized-event';

// The invariant check below reads NODE_ENV, which bundlers statically replace
// in browser builds; the structural declaration keeps this isomorphic reducer
// free of node ambient types.
declare const process: { env: { NODE_ENV?: string } };

export interface TranscriptSlice {
  committed: TranscriptTurn[];
  active: TranscriptTurn | null;
}

export interface ParserState {
  transcript: TranscriptSlice;
  config: SessionConfigState;
  usage: SessionUsage | null;
  title: string | null;
  segment: SegmentState;
  agents: AgentState[];
  plan: PlanState | null;
  toolOwners: ReadonlyMap<string, ToolOwner>;
  pendingTools: readonly ToolEvent[];
  planTurnId: string | null;
  historyRevision: number;
}

export type ReducerInput =
  | { kind: 'update'; update: SessionUpdate; at: number }
  | { kind: 'event'; event: NormalizedEvent; at: number }
  | { kind: 'replay_start'; at: number }
  | { kind: 'replay_end'; at: number }
  | { kind: 'turn_end'; at: number; outcome?: TranscriptTurnOutcome };

export interface ReducerDeps {
  conversationId: string;
  enrich?: EnrichHook;
}

export function initialState(): ParserState {
  return {
    transcript: { committed: [], active: null },
    config: initialSessionConfigState,
    usage: null,
    title: null,
    segment: initialSegment(),
    agents: [],
    plan: null,
    toolOwners: new Map(),
    pendingTools: [],
    planTurnId: null,
    historyRevision: 0,
  };
}

function nextTurnIndex(t: TranscriptSlice): number {
  return t.committed.length + (t.active ? 1 : 0);
}

function nextTurnSeq(t: TranscriptSlice): number {
  return t.committed.at(-1)?.seq !== undefined ? t.committed.at(-1)!.seq + 1 : 0;
}

function openTurn(
  t: TranscriptSlice,
  deps: ReducerDeps,
  initiator: TranscriptTurnInitiator,
  forcedId?: string
): TranscriptSlice {
  // [XG 2026-12-10] PD 带稳定 turnId 时优先用它；位置 id 只做无 meta 的兜底。
  const base = forcedId ?? makeTurnId(deps.conversationId, nextTurnIndex(t));
  let id = base;
  for (let n = 2; t.committed.some((turn) => turn.id === id) || t.active?.id === id; n += 1) {
    id = `${base}#${n}`;
  }
  const turn: TranscriptTurn = { id, seq: nextTurnSeq(t), initiator, items: [] };
  return { ...t, active: turn };
}

/**
 * Finalize and commit the active turn to history.
 * No-op when there is no active turn.
 */
export function closeActive(
  t: TranscriptSlice,
  at: number,
  outcome?: TranscriptTurnOutcome
): TranscriptSlice {
  if (!t.active) return t;
  const committed: TranscriptTurn = {
    ...t.active,
    items: finalizeItems(t.active.items, at),
    ...(outcome !== undefined ? { outcome } : {}),
  };
  return { committed: [...t.committed, committed], active: null };
}

/**
 * Returns true when the incoming user message represents a NEW turn open.
 * Uses the CURRENT active turn's id — not a tentative next-turn id — so the
 * lookup matches the items already stored in the turn.
 */
export function isNewUserMessage(
  active: TranscriptTurn | null,
  event: Extract<NormalizedEvent, { kind: 'message' }>,
  segment: SegmentState
): boolean {
  if (!active) return true;
  if (event.messageId === null) {
    if (segment.open?.kind === 'user') return false;
    return active.items.some((it) => it.kind !== 'message' || it.role !== 'user');
  }
  const id = makeMessageId(active.id, event.messageId, 'user');
  return !active.items.some((it) => it.kind === 'message' && it.id === id);
}

function materializeEvent(
  turn: TranscriptTurn,
  segment: SegmentState,
  event: NormalizedEvent,
  foreground: boolean,
  at: number
): { turn: TranscriptTurn; segment: SegmentState; event: FoldEvent } {
  if (event.kind === 'message' || event.kind === 'thinking') {
    return materializeContent(turn, segment, event, at);
  }
  const content = foreground ? closeContent(turn, segment, at) : { turn, segment };
  return { ...content, event };
}

function toAgentStatus(
  status: Extract<NormalizedEvent, { kind: 'subagent' }>['status']
): AgentStatus {
  switch (status) {
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'pending':
    case 'in_progress':
    case null:
      return 'running';
  }
}

/** [XG-PORT 2026-12-04] 上游 WorkflowAgent.activity 的有界折叠：同文去重、最多 20 条。 */
function appendActivity(
  prev: AgentState['activity'],
  entry: NonNullable<AgentState['activity']>[number]
): NonNullable<AgentState['activity']> {
  const rows = prev ? [...prev] : [];
  if (rows.length > 0 && rows[rows.length - 1].text === entry.text) return rows;
  rows.push(entry);
  return rows.slice(-20);
}

function updateAgentSlice(
  agents: AgentState[],
  event: NormalizedEvent,
  launchTurnId: string | null,
  at: number
): AgentState[] {
  if (event.kind !== 'subagent' && event.kind !== 'subagent_update') return agents;

  const idx = agents.findIndex(
    (agent) => agent.agentId === event.agentId || agent.toolCallId === event.toolCallId
  );
  const existing = idx >= 0 ? agents[idx] : undefined;
  const agentId = event.agentId ?? existing?.agentId ?? event.toolCallId;
  if (!agentId) return agents;
  const toolCallId = event.toolCallId ?? existing?.toolCallId ?? agentId;
  const status = event.status === null && existing ? existing.status : toAgentStatus(event.status);
  const completedAt =
    status === 'completed' || status === 'failed'
      ? { completedAt: at }
      : idx >= 0
        ? agents[idx].completedAt !== undefined
          ? { completedAt: agents[idx].completedAt }
          : {}
        : {};

  if (event.kind === 'subagent') {
    const next: AgentState = {
      ...(idx >= 0 ? agents[idx] : {}),
      agentId,
      toolCallId,
      launchTurnId: existing?.launchTurnId ?? launchTurnId,
      name: event.title,
      status,
      startedAt: idx >= 0 ? agents[idx].startedAt : at,
      nodeType: event.nodeType ?? 'agent',
      ...(event.background !== undefined ? { background: event.background } : {}),
      ...(event.outputFile !== undefined ? { outputFile: event.outputFile } : {}),
      ...(event.model !== undefined ? { model: event.model } : {}),
      ...(event.tokenCount !== undefined ? { tokenCount: event.tokenCount } : {}),
      ...completedAt,
    };
    return idx >= 0 ? agents.map((agent, i) => (i === idx ? next : agent)) : [...agents, next];
  }

  const next: AgentState = {
    ...(idx >= 0
      ? agents[idx]
      : {
          agentId,
          toolCallId,
          launchTurnId,
          name: agentId,
          startedAt: at,
        }),
    agentId,
    toolCallId,
    status,
    ...(event.summary !== undefined ? { summary: event.summary } : {}),
    ...(event.outputFile !== undefined ? { outputFile: event.outputFile } : {}),
    ...(event.tokenCount !== undefined ? { tokenCount: event.tokenCount } : {}),
    ...(event.summary !== undefined
      ? { activity: appendActivity(existing?.activity, { at, kind: 'status', text: event.summary }) }
      : existing?.activity !== undefined
        ? { activity: existing.activity }
        : {}),
    ...completedAt,
  };
  return idx >= 0 ? agents.map((agent, i) => (i === idx ? next : agent)) : [...agents, next];
}

/**
 * [XG-CUSTOM 2026-11-28] turn 结束兜底：把本轮起的前台子代理行一起结掉。
 *
 * 认两类行：本轮起的（`launchTurnId === turnId`）和孤儿行（`launchTurnId === null`，
 * 启动事件没被观测到 —— 前台子代理本来就是 turn 作用域，跟着收口是对的）。
 * 别的轮起的行不动；`background === true` 的行按设计可以跨轮继续跑，也不动。
 * 出错收尾（outcome.kind === 'error'）记 `failed`，其余记 `completed`。
 */
function settleAgentsForTurn(
  agents: AgentState[],
  turnId: string,
  outcome: TranscriptTurnOutcome | undefined,
  at: number
): AgentState[] {
  return settleRunningAgents(
    agents,
    (agent) => agent.launchTurnId === turnId || agent.launchTurnId === null,
    outcome,
    at
  );
}

/**
 * [XG-CUSTOM 2026-12-04] replay 结束兜底：replay 在 EOF 会把当前轮强行 `closeActive`，
 * 会话此刻没有任何活着的轮 ⇒ 还挂着 `running` 的前台行都是重放重建出来的残留。
 *
 * 与 turn_end 不同，这里**不按 `launchTurnId` 过滤**：早先轮次里没收口的行同样会跟着
 * replay 被重建出来，而 `turn_end` 只在实时流里发过一次、replay 不会重放它。
 * 现场：provider 被 kill/重启后 session/load 重放，中控台按 live map 继续数
 * 「Botline N 在跑」（真机 2026-12-04 切换 host 后 5 行）。
 * `background === true` 的行按设计跨轮存活，不动。
 */
function settleAllForegroundAgents(
  agents: AgentState[],
  outcome: TranscriptTurnOutcome | undefined,
  at: number
): AgentState[] {
  return settleRunningAgents(agents, () => true, outcome, at);
}

function settleRunningAgents(
  agents: AgentState[],
  matches: (agent: AgentState) => boolean,
  outcome: TranscriptTurnOutcome | undefined,
  at: number
): AgentState[] {
  const status: AgentStatus = outcome?.kind === 'error' ? 'failed' : 'completed';
  let changed = false;
  const next = agents.map((agent) => {
    if (agent.status !== 'running') return agent;
    if (agent.background === true) return agent;
    if (!matches(agent)) return agent;
    changed = true;
    return { ...agent, status, completedAt: at };
  });
  return changed ? next : agents;
}

function updatePlanSlice(
  plan: PlanState | null,
  event: NormalizedEvent,
  at: number
): PlanState | null {
  if (event.kind !== 'plan') return plan;
  return {
    id: SESSION_PLAN_ID,
    entries: event.entries.map((entry, index) => ({
      id: `${SESSION_PLAN_ID}:entry:${index}`,
      ...entry,
    })),
    updatedAt: at,
  };
}

function assertTurnInvariants(turn: TranscriptTurn): void {
  const ids = new Set<string>();
  const assertSortedSiblings = (items: TranscriptItem[] | ToolNode[]): void => {
    let previousSeq = -1;
    const siblingSeqs = new Set<number>();
    for (const item of items) {
      if (item.seq < previousSeq) {
        throw new Error(
          'AcpTranscriptParser invariant failed: sibling items are not sorted by seq'
        );
      }
      previousSeq = item.seq;
      if (siblingSeqs.has(item.seq)) {
        throw new Error(
          `AcpTranscriptParser invariant failed: duplicate sibling seq '${item.seq}'`
        );
      }
      siblingSeqs.add(item.seq);
    }
  };
  const visit = (item: TranscriptItem | ToolNode): void => {
    if (ids.has(item.id)) {
      throw new Error(`AcpTranscriptParser invariant failed: duplicate item id '${item.id}'`);
    }
    ids.add(item.id);
    if ('children' in item && item.children?.length) {
      assertSortedSiblings(item.children);
      for (const child of item.children) visit(child);
    }
  };

  let openThinking = 0;
  assertSortedSiblings(turn.items);
  for (const item of turn.items) {
    visit(item);
    if (item.kind === 'thinking' && item.status === 'thinking') openThinking += 1;
  }
  if (openThinking > 1) {
    throw new Error('AcpTranscriptParser invariant failed: multiple open thinking rows');
  }
}

function assertTranscriptInvariants(transcript: TranscriptSlice): void {
  if (process.env.NODE_ENV === 'production') return;
  let previousTurnSeq = -1;
  for (const turn of transcript.committed) {
    if (turn.seq <= previousTurnSeq) {
      throw new Error(
        'AcpTranscriptParser invariant failed: committed turns are not sorted by seq'
      );
    }
    previousTurnSeq = turn.seq;
  }
  if (transcript.active && transcript.active.seq <= previousTurnSeq) {
    throw new Error('AcpTranscriptParser invariant failed: active turn seq is not after history');
  }
  for (const turn of transcript.committed) assertTurnInvariants(turn);
  if (transcript.active) assertTurnInvariants(transcript.active);
}

/**
 * Pure reducer: (ParserState, ReducerInput, ReducerDeps) → ParserState.
 * All state changes return a new ParserState; no mutation occurs.
 */
export function reduce(s: ParserState, input: ReducerInput, deps: ReducerDeps): ParserState {
  const next = reduceInput(s, input, deps);
  if (input.kind === 'replay_start') return next;
  return next.transcript.committed === s.transcript.committed
    ? next
    : { ...next, historyRevision: s.historyRevision + 1 };
}

function reduceInput(s: ParserState, input: ReducerInput, deps: ReducerDeps): ParserState {
  if (input.kind === 'replay_start') {
    return initialState();
  }

  if (input.kind === 'replay_end') {
    const transcript = closeActive(s.transcript, input.at);
    // [XG-CUSTOM 2026-12-04] replay 结束后没有任何活着的轮：重放重建出来仍 running 的
    //   前台行就地收口（详见 settleAllForegroundAgents 注释）。
    const agents = settleAllForegroundAgents(s.agents, undefined, input.at);
    return transcript === s.transcript
      ? { ...s, agents, segment: initialSegment() }
      : { ...s, transcript, agents, segment: initialSegment() };
  }

  if (input.kind === 'turn_end') {
    const closingTurnId = s.transcript.active?.id ?? null;
    const transcript = closeActive(s.transcript, input.at, input.outcome);
    if (transcript === s.transcript) return { ...s, segment: initialSegment() };
    // [XG-CUSTOM 2026-11-28] turn 结束统一收口：把**本轮**起的、还在 running 的前台
    //   子代理行一起结掉。provider 的完成态常常只发 `tool_call_update`（聊天行能翻），
    //   而 `agents` 切片只认 `subagent` / `subagent_update` ⇒ 不收口就永远 running，
    //   中控台据此数「子代理 N 在跑」（真机 sxsj 永康医院：turn 已 quiesced，仍挂 6 行）。
    //   后台子代理（background===true）按设计跨轮存活，不动；别的轮起的行也不动。
    const agents =
      closingTurnId === null
        ? s.agents
        : settleAgentsForTurn(s.agents, closingTurnId, input.outcome, input.at);
    return { ...s, transcript, agents, segment: initialSegment() };
  }

  const event =
    input.kind === 'event'
      ? input.event
      : deps.enrich
        ? deps.enrich(decodeSessionUpdate(input.update), input.update)
        : decodeSessionUpdate(input.update);

  switch (event.kind) {
    case 'notification': {
      const { active, committed } = s.transcript;
      const owner = active ??
        committed.at(-1) ?? {
          id: makeTurnId(deps.conversationId, 0),
          seq: 0,
          initiator: 'agent' as const,
          items: [],
        };
      const turn = { ...owner, items: foldItem(owner.items, event, owner.id, input.at) };
      const transcript = active
        ? { committed, active: turn }
        : { committed: [...committed.slice(0, -1), turn], active: null };
      assertTranscriptInvariants(transcript);
      return { ...s, transcript };
    }
    case 'config': {
      const options = event.options.flatMap((option) => {
        const parsed = providerConfigOptionSchema.safeParse(option);
        return parsed.success ? [parsed.data] : [];
      });
      return { ...s, config: { ...s.config, options } };
    }
    case 'commands': {
      const availableCommands = event.commands.map((c) => {
        const raw = c as unknown as {
          name: string;
          description: string;
          input?: { hint?: string };
        };
        const cmd: SessionCommand = {
          name: raw.name,
          description: raw.description,
          source: 'provider-command',
        };
        if (raw.input?.hint) cmd.inputHint = raw.input.hint;
        return cmd;
      });
      return { ...s, config: { ...s.config, availableCommands } };
    }
    case 'usage': {
      // [XG-PORT 2026-12-04] 带 agentId 的 usage 同时记到该专家行（tokenCount/model）；
      //   会话级 usage 仍照旧更新，顶部上下文条不受影响。
      if (!event.agentId) return { ...s, usage: event.usage };
      const agents = s.agents.map((agent) =>
        agent.agentId === event.agentId
          ? {
              ...agent,
              tokenCount: event.usage.contextUsed,
              ...(event.model ? { model: event.model } : {}),
              activity: appendActivity(agent.activity, {
                at: input.at,
                kind: 'usage' as const,
                text: `${event.usage.contextUsed}/${event.usage.contextSize} tokens`,
              }),
            }
          : agent
      );
      return { ...s, usage: event.usage, agents };
    }
    case 'title':
      return { ...s, title: event.title };
    case 'mcp_startup_failure':
    case 'ignored':
      return s;
    case 'subagent_update': {
      const agents = updateAgentSlice(s.agents, event, s.transcript.active?.id ?? null, input.at);
      // [XG-CUSTOM 2026-12-05] 聊天行由 foldItem 直接吃 `subagent_update`：
      //   旧实现只把它转成 `tool_update`（只带 status）⇒ provider 的 summary(gist)
      //   永远到不了行里；而且 `toolOwners` 没有登记时整条事件被丢 ⇒ 行一直
      //   Running、start 丢过的行根本补不回来。foldItem 里按 toolCallId/agentId
      //   更新、找不到就 upsert，这里是唯一入口。
      const matchesRow = (item: { kind: string; toolCallId?: string; agentId?: string }) =>
        item.kind === 'spawn-subagent-tool-call' &&
        ((Boolean(event.toolCallId) && item.toolCallId === event.toolCallId) ||
          (Boolean(event.agentId) && item.agentId === event.agentId));
      const active = s.transcript.active;
      // [XG 2026-12-05] 完成态可能在本轮结束后才到（后台子代理）：除了 active，
      //   还要能落到已提交的那一轮里，否则后台行永远停在 Running、summary 也进不去。
      //   优先级：active 里已有同 id 行 → active；否则去已提交轮里找；再没有才在 active 里 upsert。
      const committedOwner =
        [...s.transcript.committed].reverse().find((turn) => turn.items.some(matchesRow)) ?? null;
      const target = active && active.items.some(matchesRow) ? active : (committedOwner ?? active);
      if (!target) return { ...s, agents };
      const known = agents.find((agent) => agent.agentId === event.agentId);
      const hasRow = target.items.some(matchesRow);
      let items = target.items;
      // [XG 2026-12-05] start 丢了（重连/重放/竞态）时先用 agents 里的名字补一行，
      //   否则 upsert 出来的名字只能是 agentId（dispatcher），用户认不出是谁。
      if (!hasRow && known) {
        items = foldItem(
          items,
          {
            kind: 'subagent',
            toolCallId: event.toolCallId ?? known.toolCallId,
            title: known.name,
            status: 'in_progress',
            parentToolCallId: null,
            background: known.background,
            agentId: known.agentId,
          },
          target.id,
          input.at
        );
      }
      items = foldItem(items, event, target.id, input.at);
      return {
        ...s,
        agents,
        transcript: active
          ? { ...s.transcript, active: { ...active, items } }
          : {
              committed: s.transcript.committed.map((turn) =>
                turn.id === target.id ? { ...turn, items } : turn
              ),
              active: null,
            },
      };
    }
    default:
      break; // falls through to transcript handling below
  }

  let t = s.transcript;
  let segment = s.segment;
  const plan = updatePlanSlice(s.plan, event, input.at);

  // [XG 2026-12-10] 回放去重：这条 turn 已经在 committed 里（session/load/reconnect），
  //   整段跳过，别再按位置开一条同 id 的 turn。
  const xgTurnId = (event as { xgTurnId?: string }).xgTurnId;
  if (xgTurnId && !t.active && t.committed.some((turn) => turn.id === xgTurnId)) {
    return s;
  }

  // OPEN boundary: a new user message starts a new turn.
  if (event.kind === 'message' && event.role === 'user') {
    if (isNewUserMessage(t.active, event, segment)) {
      t = closeActive(t, input.at);
      t = openTurn(t, deps, 'user', xgTurnId);
      segment = initialSegment();
    }
  }

  const route = routeEvent(event, s.toolOwners, t.active?.id ?? null, s.planTurnId);
  // Only foreground content or a new root invocation can open an agent turn.
  if (route.turnId === null && route.foreground) {
    t = openTurn(t, deps, 'agent', xgTurnId);
    segment = initialSegment();
  }
  const turnId = route.turnId ?? (route.foreground ? t.active?.id : null);
  const routedEvent = route.tool ?? event;
  if (!turnId) {
    // Keep a bounded window of unmatched notifications from incomplete replay.
    // They may establish ownership when their start/parent arrives; they never
    // create a turn merely because the provider emitted a status notification.
    return {
      ...s,
      agents: updateAgentSlice(s.agents, routedEvent, null, input.at),
      plan,
      pendingTools: route.tool ? [...s.pendingTools, route.tool].slice(-128) : s.pendingTools,
    };
  }

  const isActive = t.active?.id === turnId;
  const owner = isActive ? t.active : t.committed.find((turn) => turn.id === turnId);
  if (!owner) throw new Error(`ACP event owner turn not found: ${turnId}`);
  const materialized = materializeEvent(owner, segment, routedEvent, route.foreground, input.at);
  if (isActive) segment = materialized.segment;

  let toolOwners = s.toolOwners;
  if (route.tool) {
    const previous = toolOwners.get(route.tool.toolCallId);
    if (previous?.turnId !== turnId || previous.parentToolCallId !== route.tool.parentToolCallId) {
      toolOwners = new Map(toolOwners).set(route.tool.toolCallId, {
        turnId,
        parentToolCallId: route.tool.parentToolCallId,
      });
    }
  }
  const pendingForCall = route.tool
    ? s.pendingTools.filter((pending) => pending.toolCallId === route.tool?.toolCallId)
    : [];
  let items = materialized.turn.items;
  // An update observed before its start contains newer tool state than that
  // start's initial fields. For update-only recovery, the arriving patch wins.
  const isUpdate =
    routedEvent.kind === 'tool_update' ||
    ('operation' in routedEvent && routedEvent.operation === 'update');
  const operations = isUpdate
    ? [...pendingForCall, materialized.event]
    : [materialized.event, ...pendingForCall];
  let agents = s.agents;
  for (const operation of operations) {
    items = foldItem(items, operation, turnId, input.at);
    agents = updateAgentSlice(agents, operation, turnId, input.at);
  }
  const updated = items === owner.items ? owner : { ...owner, items };
  const transcript = isActive
    ? { ...t, active: updated }
    : updated === owner
      ? t
      : { ...t, committed: t.committed.map((turn) => (turn.id === turnId ? updated : turn)) };
  let result: ParserState = {
    ...s,
    transcript,
    segment,
    agents,
    plan,
    toolOwners,
    planTurnId: event.kind === 'plan' ? turnId : s.planTurnId,
    pendingTools: pendingForCall.length
      ? s.pendingTools.filter((pending) => !pendingForCall.includes(pending))
      : s.pendingTools,
  };
  // A parent can establish ownership of previously unseen child calls. Remove
  // them before folding so each retained notification is replayed exactly once.
  const ready = result.pendingTools.filter(
    (pending) =>
      toolOwners.has(pending.toolCallId) ||
      (pending.parentToolCallId !== null && toolOwners.has(pending.parentToolCallId))
  );
  if (ready.length) {
    result = {
      ...result,
      pendingTools: result.pendingTools.filter((pending) => !ready.includes(pending)),
    };
    for (const pending of ready)
      result = reduce(result, { kind: 'event', event: pending, at: input.at }, deps);
  }
  assertTranscriptInvariants(result.transcript);
  return result;
}
