import type { SerializedHostRef } from '@emdash/core/primitives/host/api';
import {
  agentStateSchema,
  sessionUsageSchema,
  type AgentState,
  type SessionSummary,
  type SessionUsage,
} from '@emdash/core/runtimes/acp/api/client';
import type { TuiSessionList } from '@emdash/core/runtimes/tui-agents/api';
import { createScope, type Disposable } from '@emdash/shared/concurrency';
import { ReplicaLog, ReplicaState } from '@emdash/wire/live';
import { observe, remote } from '@emdash/wire/state';
import type { Terminal } from '@xterm/xterm';
import { action, computed, makeObservable, observable, reaction, runInAction } from 'mobx';
import { conversationsContract } from '@core/features/conversations/api';
// TODO(conversations-extraction): Inject file-link handlers instead of importing task editor plumbing.
import { makeFileLinkHandlers } from '@core/features/editor/api/browser/open-file-in-file-editor';
import {
  classifyLiveRuntimeObservation,
  type LiveRuntimeObservation,
} from '@core/features/projects/api/browser/live-runtime-observation';
import type { ProjectHostAccess } from '@core/features/projects/api/browser/stores/project-context';
import type { FrontendPtyConnector } from '@core/features/terminals/api/browser/pty/pty';
import { PtySession } from '@core/features/terminals/api/browser/pty/pty-session';
import { createXtermLogSink } from '@core/features/terminals/api/browser/pty/xterm-log-sink';
import { type AgentStatus, type NotificationType } from '@core/primitives/agents/api';
import { Resource } from '@core/primitives/async-resource/browser/resource';
import {
  type Conversation,
  type ConversationEvent,
  type CreateConversationParams,
} from '@core/primitives/conversations/api';
import { log } from '@core/primitives/logging/browser/logger';
import { makePtySessionId } from '@core/primitives/pty/api';
import { getConversationsClient } from './client';

/**
 * Supplies measured terminal dimensions for a conversation's PTY spawn.
 * Injected by the workbench composition (which owns the pane layout); may wait
 * briefly for the pane's first measurement. Resolves null when no measurement
 * is available in time, in which case the spawn falls back to the backend
 * default size.
 */
export type ConversationInitialSizeResolver = (
  conversationId?: string
) => Promise<{ cols: number; rows: number } | null>;

export class ConversationManagerStore implements Disposable {
  private _initialSizeResolver: ConversationInitialSizeResolver | null = null;
  private offAgentStatusChanged: (() => void) | null = null;
  private offTuiSessionState: (() => void) | null = null;
  private offAcpSessionState: (() => void) | null = null;
  private offConversationCreated: (() => void) | null = null;
  private offConversationChanges: (() => void) | null = null;
  private offConversationDeleted: (() => void) | null = null;
  private readonly _disposeHostReaction: () => void;
  private _hasObservedTuiSessions = false;
  private _hasObservedAcpSessions = false;
  private _disposed = false;
  private _membershipChangesDuringLoad: Set<string> | null = null;
  private readonly _pendingDeletions = new Map<string, { confirmed: boolean }>();

  /** Data layer: plain Conversation records loaded from the main process. */
  readonly list: Resource<Conversation[]>;
  /** Runtime state stores reconciled from successful loads and conversation events. */
  conversations = observable.map<string, ConversationStore>();
  /** Session layer keyed by conversation id — created alongside data, connected lazily. */
  sessions = observable.map<string, PtySession>();
  activeTuiSessionIds = observable.set<string>();
  activeAcpSessionIds = observable.set<string>();
  // [XG 2026-11-26] 每条活着的 ACP 会话的 `session.agents` 快照（含前台子代理的 name/status）。
  // 中控台「子代理」卡只读这里；订阅只跟着 activeAcpSessionIds 增减，不 materialize 会话。
  acpAgents = observable.map<string, AgentState[]>();
  // [XG-PORT 2026-12-04] 同一条会话的 usage（上下文占用/成本）；中控台树用它显示
  //   run 级 token，不再只依赖聊天顶部那条会话上下文。
  acpUsage = observable.map<string, SessionUsage>();
  private readonly agentReplicas = new Map<string, ReplicaState<AgentState[] | undefined>>();
  private readonly usageReplicas = new Map<string, ReplicaState<SessionUsage | null | undefined>>();

  constructor(
    private readonly projectId: string,
    private readonly taskId: string,
    preloaded: Conversation[] | undefined,
    private readonly sessionHost: () => SerializedHostRef,
    readonly hostAccess?: ProjectHostAccess
  ) {
    makeObservable<ConversationManagerStore, '_hasObservedAcpSessions' | '_hasObservedTuiSessions'>(
      this,
      {
        conversations: observable,
        sessions: observable,
        activeTuiSessionIds: observable,
        activeAcpSessionIds: observable,
        acpAgents: observable,
        acpUsage: observable,
        _hasObservedTuiSessions: observable,
        _hasObservedAcpSessions: observable,
        activeSessionIds: computed,
        taskStatus: computed,
        runtimeObservation: computed,
      }
    );

    const hasPreloaded = preloaded !== undefined;
    this.list = new Resource<Conversation[]>(
      () => this.loadConversations(),
      hasPreloaded ? [] : [{ kind: 'demand' }],
      hasPreloaded ? { init: preloaded } : undefined
    );

    // When preloaded data is available, populate the maps synchronously so
    // they are accessible immediately, including inside an outer MobX action.
    if (preloaded) {
      runInAction(() => {
        for (const conversation of preloaded) {
          this.addConversation(conversation);
        }
      });
    }
    this._disposeHostReaction = reaction(
      () => this.hostAccess?.state,
      (state) => {
        if (state?.kind !== 'ready') return;
        for (const session of this.sessions.values()) session.resumeIfRequested();
      }
    );

    this.offAgentStatusChanged = this.listenToAgentStatusChanged();
    this.offTuiSessionState = this.listenToTuiSessionState();
    this.offAcpSessionState = this.listenToAcpSessionState();
    this.offConversationCreated = this.listenToConversationCreated();
    this.offConversationChanges = this.listenToConversationChanges();
    this.offConversationDeleted = this.listenToConversationDeleted();
    if (!hasPreloaded) void this.list.load();
  }

  private addConversation(conversation: Conversation): void {
    if (this._disposed || this._pendingDeletions.has(conversation.id)) return;
    this._membershipChangesDuringLoad?.add(conversation.id);
    if (!this.conversations.has(conversation.id)) {
      this.conversations.set(conversation.id, new ConversationStore(conversation));
    }
    if (!this.sessions.has(conversation.id)) {
      this.sessions.set(conversation.id, this.createSession(conversation));
    }
  }

  private removeConversation(conversationId: string, dispose = true): void {
    this._membershipChangesDuringLoad?.add(conversationId);
    const conversation = this.conversations.get(conversationId);
    const session = this.sessions.get(conversationId);
    this.conversations.delete(conversationId);
    this.sessions.delete(conversationId);
    if (dispose) {
      conversation?.dispose();
      session?.destroy();
    }
  }

  private async loadConversations(): Promise<Conversation[]> {
    const changed = new Set<string>();
    this._membershipChangesDuringLoad = changed;
    try {
      const data = await (
        await getConversationsClient()
      ).getConversationsForTask({
        projectId: this.projectId,
        taskId: this.taskId,
      });
      if (this._disposed) return data;
      runInAction(() => {
        const present = new Set(data.map((conversation) => conversation.id));
        for (const id of this.conversations.keys()) {
          if (!present.has(id) && !changed.has(id)) this.removeConversation(id);
        }
        for (const conversation of data) {
          if (!changed.has(conversation.id)) this.addConversation(conversation);
        }
      });
      return data;
    } finally {
      this._membershipChangesDuringLoad = null;
    }
  }

  private subscribeConversationEvents(onEvent: (event: ConversationEvent) => void): () => void {
    if (typeof window === 'undefined') return () => {};
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    void getConversationsClient().then(async (client) => {
      const nextUnsubscribe = await client.events.subscribe(undefined, {
        onEvent: (event) => {
          if (!disposed) onEvent(event);
        },
        onGap: () => {
          if (!disposed) this.list.invalidate();
        },
      });
      if (disposed) nextUnsubscribe();
      else unsubscribe = nextUnsubscribe;
    });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }

  private listenToAgentStatusChanged(): () => void {
    return this.subscribeConversationEvents((payload) => {
      if (payload.type !== 'agent-status-changed') return;
      if (payload.taskId !== this.taskId) return;
      const conversationStore = this.conversations.get(payload.conversationId);
      if (!conversationStore) return;

      runInAction(() => {
        conversationStore.status = payload.status;
        conversationStore.seen = payload.seen;
        if (payload.status !== 'awaiting-input') {
          conversationStore.lastNotificationType = null;
        }
      });
    });
  }

  private listenToTuiSessionState(): () => void {
    if (typeof window === 'undefined') return () => {};
    let currentScope: ReturnType<typeof createScope> | undefined;
    const disposeReaction = reaction(
      () => ({ host: this.sessionHost(), accessKind: this.hostAccess?.state.kind }),
      ({ host, accessKind }) => {
        void currentScope?.dispose();
        currentScope = undefined;
        if (accessKind !== undefined && accessKind !== 'ready') return;
        currentScope = createScope({ label: `conversation-manager:tui-sessions:${host}` });
        const scope = currentScope;
        void (async () => {
          const client = await getConversationsClient();
          if (scope.disposed) return;
          const sessions = remote(conversationsContract.tui.sessions, client.tui.sessions, {
            scope,
            lingerMs: 15_000,
          });
          const member = sessions({ host, projectId: this.projectId });
          observe(
            member.states.list,
            (snapshot) => this.handleTuiSessionListChanged(snapshot.value ?? {}),
            { scope }
          );
        })();
      },
      { fireImmediately: true }
    );
    return () => {
      disposeReaction();
      void currentScope?.dispose();
    };
  }

  private handleTuiSessionListChanged(list: TuiSessionList): void {
    runInAction(() => {
      this._hasObservedTuiSessions = true;
      this.activeTuiSessionIds.clear();
      for (const [conversationId, session] of Object.entries(list)) {
        if (session.status === 'starting' || session.status === 'running') {
          this.activeTuiSessionIds.add(conversationId);
        }
      }
    });
  }

  private listenToAcpSessionState(): () => void {
    if (typeof window === 'undefined') return () => {};
    let currentScope: ReturnType<typeof createScope> | undefined;
    const disposeReaction = reaction(
      () => ({ host: this.sessionHost(), accessKind: this.hostAccess?.state.kind }),
      ({ host, accessKind }) => {
        // 换 host / 掉线：旧副本一律作废，避免把上一台机器的子代理留在卡上。
        this.clearAgentReplicas();
        void currentScope?.dispose();
        currentScope = undefined;
        if (accessKind !== undefined && accessKind !== 'ready') return;
        currentScope = createScope({ label: `conversation-manager:acp-sessions:${host}` });
        const scope = currentScope;
        void (async () => {
          const client = await getConversationsClient();
          if (scope.disposed) return;
          const sessions = remote(conversationsContract.acp.sessions, client.acp.sessions, {
            scope,
            lingerMs: 15_000,
          });
          const member = sessions({ host, projectId: this.projectId });
          observe(
            member.states.list,
            (snapshot) => this.handleAcpSessionListChanged(snapshot.value ?? {}, client.acp),
            { scope }
          );
        })();
      },
      { fireImmediately: true }
    );
    return () => {
      disposeReaction();
      void currentScope?.dispose();
    };
  }

  private handleAcpSessionListChanged(
    list: Record<string, SessionSummary>,
    client: Awaited<ReturnType<typeof getConversationsClient>>['acp']
  ): void {
    runInAction(() => {
      this._hasObservedAcpSessions = true;
      this.activeAcpSessionIds.clear();
      for (const [conversationId, session] of Object.entries(list)) {
        if (session.lifecycle !== 'closed') {
          this.activeAcpSessionIds.add(conversationId);
        }
      }
    });
    this.reconcileAgentReplicas(client);
  }

  private clearAgentReplicas(): void {
    for (const replica of this.agentReplicas.values()) {
      void replica.dispose();
    }
    this.agentReplicas.clear();
    for (const replica of this.usageReplicas.values()) {
      void replica.dispose();
    }
    this.usageReplicas.clear();
    runInAction(() => {
      this.acpAgents.clear();
      this.acpUsage.clear();
    });
  }

  /**
   * [XG 2026-11-26] 只给「活着的会话」挂 `session.agents` 副本：
   * 会话列表增减 → 增删副本；旧副本立刻 dispose，避免泄漏。
   */
  private reconcileAgentReplicas(
    client: Awaited<ReturnType<typeof getConversationsClient>>['acp']
  ): void {
    if (this._disposed) return;
    for (const [conversationId, replica] of this.agentReplicas) {
      if (this.activeAcpSessionIds.has(conversationId)) continue;
      this.agentReplicas.delete(conversationId);
      runInAction(() => this.acpAgents.delete(conversationId));
      void replica.dispose();
    }
    for (const [conversationId, replica] of this.usageReplicas) {
      if (this.activeAcpSessionIds.has(conversationId)) continue;
      this.usageReplicas.delete(conversationId);
      runInAction(() => this.acpUsage.delete(conversationId));
      void replica.dispose();
    }
    for (const conversationId of this.activeAcpSessionIds) {
      if (this.agentReplicas.has(conversationId)) continue;
      const replica = new ReplicaState<AgentState[] | undefined>(
        client.session.state({ conversationId }, 'agents'),
        {
          schema: agentStateSchema.array().optional(),
          onChange: (agents) => {
            if (!agents) return;
            runInAction(() => this.acpAgents.set(conversationId, agents));
          },
        }
      );
      this.agentReplicas.set(conversationId, replica);
      // seed 不会触发 onChange：首帧（已经在跑的子代理）要自己取一次。
      void replica.ready
        .then(() => {
          if (this.agentReplicas.get(conversationId) !== replica) return;
          const agents = replica.current();
          if (!agents) return;
          runInAction(() => this.acpAgents.set(conversationId, agents));
        })
        .catch(() => {
          // 会话可能已关闭；列表下一轮会清掉这个副本。
        });

      const usageReplica = new ReplicaState<SessionUsage | null | undefined>(
        client.session.state({ conversationId }, 'usage'),
        {
          schema: sessionUsageSchema.nullable().optional(),
          onChange: (usage) => {
            if (!usage) return;
            runInAction(() => this.acpUsage.set(conversationId, usage));
          },
        }
      );
      this.usageReplicas.set(conversationId, usageReplica);
      void usageReplica.ready
        .then(() => {
          if (this.usageReplicas.get(conversationId) !== usageReplica) return;
          const usage = usageReplica.current();
          if (!usage) return;
          runInAction(() => this.acpUsage.set(conversationId, usage));
        })
        .catch(() => {
          // 同上：会话关闭后由下一轮列表清掉。
        });
    }
  }

  private listenToConversationCreated(): () => void {
    return this.subscribeConversationEvents((event) => {
      if (event.type !== 'created') return;
      const { conversation } = event;
      if (conversation.taskId !== this.taskId || conversation.projectId !== this.projectId) return;
      runInAction(() => {
        this.addConversation(conversation);
      });
    });
  }

  private listenToConversationChanges(): () => void {
    return this.subscribeConversationEvents((event) => {
      if (event.type !== 'changed') return;
      if (event.taskId !== this.taskId) return;
      const store = this.conversations.get(event.conversationId);
      if (!store) return;
      runInAction(() => {
        Object.assign(store.data, event.changes);
      });
    });
  }

  private listenToConversationDeleted(): () => void {
    return this.subscribeConversationEvents((event) => {
      if (event.type !== 'deleted') return;
      if (event.taskId !== this.taskId || event.projectId !== this.projectId) return;
      const pending = this._pendingDeletions.get(event.conversationId);
      if (pending) pending.confirmed = true;
      runInAction(() => this.removeConversation(event.conversationId));
    });
  }

  get taskStatus(): AgentStatus | null {
    let hasWorking = false;
    let hasUnseenError = false;
    let hasUnseenCompleted = false;
    for (const conversation of this.conversations.values()) {
      if (!conversation.seen && conversation.status === 'awaiting-input') return 'awaiting-input';
      if (conversation.status === 'working') hasWorking = true;
      if (!conversation.seen && conversation.status === 'error') hasUnseenError = true;
      if (!conversation.seen && conversation.status === 'completed') hasUnseenCompleted = true;
    }
    if (hasWorking) return 'working';
    if (hasUnseenError) return 'error';
    if (hasUnseenCompleted) return 'completed';
    return null;
  }

  get activeSessionIds(): Set<string> {
    return new Set([...this.activeTuiSessionIds, ...this.activeAcpSessionIds]);
  }

  get runtimeObservation(): LiveRuntimeObservation<{
    activeTuiSessionIds: string[];
    activeAcpSessionIds: string[];
  }> {
    const observed =
      this._hasObservedTuiSessions || this._hasObservedAcpSessions
        ? {
            activeTuiSessionIds: [...this.activeTuiSessionIds],
            activeAcpSessionIds: [...this.activeAcpSessionIds],
          }
        : undefined;
    return classifyLiveRuntimeObservation(
      this.hostAccess?.state ?? { kind: 'ready', hostGeneration: 0 },
      observed
    );
  }

  isSessionActive(conversationId: string): boolean {
    return (
      this.activeTuiSessionIds.has(conversationId) || this.activeAcpSessionIds.has(conversationId)
    );
  }

  /**
   * Injected by the owning composition so PTY spawns can start at the pane's
   * measured size instead of the backend default. Pass null to detach.
   */
  setInitialSizeResolver(resolver: ConversationInitialSizeResolver | null): void {
    this._initialSizeResolver = resolver;
  }

  private async resolveInitialSize(
    conversationId?: string
  ): Promise<{ cols: number; rows: number } | undefined> {
    const resolver = this._initialSizeResolver;
    if (!resolver) return undefined;
    try {
      return (await resolver(conversationId)) ?? undefined;
    } catch {
      return undefined;
    }
  }

  async createConversation(params: CreateConversationParams): Promise<Conversation> {
    if (this.hostAccess?.liveAction.kind === 'disabled') {
      throw new Error('Live actions are unavailable for this Project.');
    }
    // ACP conversations start lazily and have no PTY, so skip the size wait.
    const initialSize =
      params.type === 'acp'
        ? params.initialSize
        : (params.initialSize ?? (await this.resolveInitialSize()));
    const result = await (
      await getConversationsClient()
    ).createConversation({ ...params, initialSize });
    if (!result.success) throw new Error(result.error.type);
    const conversation = result.data;
    runInAction(() => {
      this.addConversation(conversation);
    });
    return conversation;
  }

  async hydrateConversation(conversationId: string): Promise<void> {
    if (this.hostAccess?.liveAction.kind === 'disabled') {
      throw new Error('Live actions are unavailable for this Project.');
    }
    // Hydrate is a no-op spawn-wise for ACP conversations; only PTY-backed
    // conversations benefit from waiting on a pane measurement.
    const isPty = this.conversations.get(conversationId)?.data.type !== 'acp';
    const initialSize = isPty ? await this.resolveInitialSize(conversationId) : undefined;
    const result = await (
      await getConversationsClient()
    ).hydrateConversation({
      projectId: this.projectId,
      taskId: this.taskId,
      conversationId,
      initialSize,
    });
    if (!result.success) throw new Error(result.error.type);
  }

  async dehydrateConversation(conversationId: string): Promise<void> {
    const session = this.sessions.get(conversationId);
    session?.dispose();
    if (this.hostAccess?.liveAction.kind === 'disabled') return;
    const result = await (
      await getConversationsClient()
    ).dehydrateConversation({
      projectId: this.projectId,
      taskId: this.taskId,
      conversationId,
    });
    if (!result.success) throw new Error(conversationErrorMessage(result.error));
  }

  async deleteConversation(conversationId: string): Promise<void> {
    const store = this.conversations.get(conversationId);
    const session = this.sessions.get(conversationId);
    if (!store) return;
    const pending = { confirmed: false };
    this._pendingDeletions.set(conversationId, pending);
    // Retain the original stores until the command settles so failure can roll back.
    runInAction(() => this.removeConversation(conversationId, false));
    let restored = false;

    try {
      await (
        await getConversationsClient()
      ).deleteConversation({
        projectId: this.projectId,
        taskId: this.taskId,
        conversationId,
      });
    } catch (err) {
      if (!pending.confirmed && !this._disposed) {
        runInAction(() => {
          this.conversations.set(conversationId, store);
          if (session) this.sessions.set(conversationId, session);
        });
        restored = true;
      }
      throw err;
    } finally {
      this._pendingDeletions.delete(conversationId);
      this._membershipChangesDuringLoad?.add(conversationId);
      if (!restored) {
        store.dispose();
        session?.destroy();
      }
    }
  }

  async killSession(conversationId: string): Promise<void> {
    const conversation = this.conversations.get(conversationId);
    if (!conversation) return;
    if (this.hostAccess?.liveAction.kind === 'disabled') {
      throw new Error('Live actions are unavailable for this Project.');
    }
    const client = await getConversationsClient();
    const result =
      conversation.data.type === 'acp'
        ? await client.acp.terminate({ conversationId })
        : await client.tui.kill({ conversationId });
    if (!result.success) {
      throw new Error(
        conversationErrorMessage(result.error, `Failed to kill session '${conversationId}'`)
      );
    }
    runInAction(() => {
      this.activeAcpSessionIds.delete(conversationId);
      this.activeTuiSessionIds.delete(conversationId);
    });
  }

  async renameConversation(conversationId: string, name: string): Promise<void> {
    const store = this.conversations.get(conversationId);
    if (!store) return;

    const previousTitle = store.data.title;

    runInAction(() => {
      store.data.title = name;
    });

    try {
      await (
        await getConversationsClient()
      ).renameConversation({
        conversationId,
        name,
      });
    } catch (err) {
      runInAction(() => {
        store.data.title = previousTitle;
      });
      throw err;
    }
  }

  dispose(): void {
    this._disposed = true;
    this.list.dispose();
    this._disposeHostReaction();
    this.offAgentStatusChanged?.();
    this.offAgentStatusChanged = null;
    this.offTuiSessionState?.();
    this.offTuiSessionState = null;
    this.offAcpSessionState?.();
    this.offAcpSessionState = null;
    this.offConversationCreated?.();
    this.offConversationCreated = null;
    this.offConversationChanges?.();
    this.offConversationChanges = null;
    this.offConversationDeleted?.();
    this.offConversationDeleted = null;
    this.clearAgentReplicas();
    for (const session of this.sessions.values()) {
      session.destroy();
    }
  }

  private createSession(conversation: Conversation): PtySession {
    const handlers = makeFileLinkHandlers(conversation.projectId, conversation.taskId, {
      target: 'right',
    });
    const connector =
      conversation.type === 'acp'
        ? createNoopConnector()
        : createTuiAgentsConnector(conversation.id, () => {
            const state = this.hostAccess?.state;
            return !state ? 0 : state.kind === 'ready' ? state.hostGeneration : undefined;
          });
    return new PtySession(
      makePtySessionId(conversation.projectId, conversation.taskId, conversation.id),
      undefined,
      handlers.onOpenFile,
      handlers.onOpenExternal,
      connector,
      () => this.hostAccess?.liveAction.kind !== 'disabled'
    );
  }
}

function conversationErrorMessage(
  error: { type: string; message?: string },
  fallback = `Conversation operation failed: ${error.type}`
): string {
  return error.message ?? fallback;
}

function createNoopConnector(): FrontendPtyConnector {
  return {
    connect() {
      return () => {};
    },
  };
}

function createTuiAgentsConnector(
  conversationId: string,
  generation: () => number | undefined
): FrontendPtyConnector {
  let logBinding: ReplicaLog | null = null;
  let clientPromise: ReturnType<typeof getConversationsClient> | null = null;
  const client = () => {
    clientPromise ??= getConversationsClient();
    return clientPromise;
  };
  return {
    async connect(terminal: Terminal) {
      const runtime = await client();
      logBinding = new ReplicaLog(runtime.tui.output.handle({ conversationId }), {
        store: createXtermLogSink(terminal),
      });
      await logBinding.ready;
      return () => {
        void logBinding?.dispose();
        logBinding = null;
      };
    },
    sendInput(data: string) {
      const sentGeneration = generation();
      if (sentGeneration === undefined) return;
      void client()
        .then(async (runtime) => {
          if (generation() !== sentGeneration) return;
          const result = await runtime.tui.sendInput({ conversationId, data });
          if (!result.success) {
            log.warn('ConversationManagerStore: TUI input failed', {
              conversationId,
              error: result.error,
            });
          }
        })
        .catch((error) => {
          log.warn('ConversationManagerStore: failed to send TUI input', {
            conversationId,
            error,
          });
        });
    },
    resize(cols: number, rows: number) {
      void client().then((runtime) => runtime.tui.resize({ conversationId, cols, rows }));
    },
  };
}

export class ConversationStore {
  data: Conversation;
  status: AgentStatus;
  seen: boolean;
  lastNotificationType: NotificationType | null = null;

  constructor(conversation: Conversation) {
    this.data = conversation;
    this.status = conversation.agentStatus ?? 'idle';
    this.seen = conversation.agentStatusSeen ?? true;
    makeObservable(this, {
      data: observable,
      status: observable,
      seen: observable,
      lastNotificationType: observable,
      setStatus: action,
      setAwaitingInput: action,
      setWorking: action,
      clearWorking: action,
      markSeen: action,
      isInitialConversation: computed,
      indicatorStatus: computed,
    });
  }

  get isInitialConversation(): boolean {
    return this.data.isInitialConversation === true;
  }

  get indicatorStatus(): AgentStatus | null {
    if (this.status === 'working') return 'working';
    if (this.seen) return null;
    if (this.status === 'awaiting-input') return 'awaiting-input';
    if (this.status === 'error') return 'error';
    if (this.status === 'completed') return 'completed';
    return null;
  }

  setStatus(status: AgentStatus) {
    this.status = status;
    this.seen = status === 'idle' || status === 'working';
    if (status !== 'awaiting-input') {
      this.lastNotificationType = null;
    }
  }

  setAwaitingInput(notificationType: NotificationType) {
    this.lastNotificationType = notificationType;
    this.setStatus('awaiting-input');
  }

  setWorking() {
    if (this.status === 'awaiting-input' && this.lastNotificationType === 'permission_prompt') {
      return;
    }
    this.lastNotificationType = null;
    this.setStatus('working');
  }

  clearWorking() {
    if (this.status === 'working' || this.status === 'awaiting-input') {
      this.setStatus('idle');
    }
  }

  markSeen() {
    this.seen = true;
    void getConversationsClient().then((client) =>
      client.markConversationSeen({ conversationId: this.data.id })
    );
  }

  dispose() {
    // Session is managed by ConversationManagerStore.sessions — nothing to do here.
  }
}
