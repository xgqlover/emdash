import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionConfigOption,
  SetSessionConfigOptionRequest,
} from '@agentclientprotocol/sdk';
import type { Result } from '@emdash/shared';
import { ok, toSerializedError } from '@emdash/shared';
import { ocrAttachment } from './ocr-bridge';
import type {
  AcpCancelTurnError,
  AcpPermissionRequest,
  AcpRuntimeError,
  AcpSendPromptError,
  AcpSetOptionError,
  AcpSteerQueuedPromptError,
  InvalidStateError,
  NormalizedEvent,
  PromptInput,
  QueuedPrompt,
  SessionConfigState,
  SessionState,
  SessionUsage,
  StopReason,
  ToolCallItem,
  ToolNode,
  TranscriptTurn,
  TranscriptTurnOutcome,
} from '#runtimes/acp/api';
import {
  AcpTranscriptParser,
  acpErr,
  createToolCallItem,
  makeToolId,
  SESSION_PLAN_ID,
} from '#runtimes/acp/api';
import { acceptsProviderValue } from '#runtimes/acp/api/models/config';
import { wrapHiddenContext } from '#runtimes/acp/api/models/prompt';
import {
  type Command,
  type DomainEvent,
  type Effect,
  SessionMachine,
  type SessionMachineContext,
} from '#runtimes/acp/node/machine/machine';
import { createMachineEffectDriver, type MachineEffectDriver } from '../machine/primitive';
import type { PromptAcceptance, ResolvedPromptAttachment, SessionCellDeps, SessionPromptResult } from './cell-deps';
import { PermissionBroker } from './permission-broker';
import { RawAcpLog, type RawAcpEvent } from './raw-log';

export interface AcpChatHistory {
  committed: TranscriptTurn[];
  active: TranscriptTurn | null;
}

export type SessionConfigCatalog =
  | { kind: 'pending' }
  | {
      kind: 'ready';
      config: Pick<SessionConfigState, 'options'>;
    };

export class SessionCell {
  readonly machine: SessionMachine;
  readonly transcript: AcpTranscriptParser;
  readonly rawLog: RawAcpLog;
  /** Diagnostics belong to this activation, not to transcript history or retained config. */
  readonly mcpStartupFailures = new Map<string, string>();
  private readonly permissions = new PermissionBroker();
  private _acpSessionId: string;
  private configCatalogState: SessionConfigCatalog['kind'] = 'pending';
  private quiesceTimer: ReturnType<typeof setTimeout> | null = null;
  private lastRunningAgentCount = 0;
  private readonly effectDriver: MachineEffectDriver<Effect>;
  private preparedPromptEffects: Effect[] | null = null;
  private disposed = false;

  constructor(private readonly deps: SessionCellDeps) {
    this._acpSessionId = deps.acpSessionId;
    this.machine = new SessionMachine(deps.conversationId);
    this.transcript = new AcpTranscriptParser({ conversationId: deps.conversationId });
    this.rawLog = new RawAcpLog({
      conversationId: deps.conversationId,
      providerId: deps.providerId,
      acpSessionId: deps.acpSessionId,
      createdAt: new Date().toISOString(),
    });
    this.effectDriver = createMachineEffectDriver({
      interpret: (effect) => this.interpretEffect(effect),
      onDrain: ({ effects }) => {
        if (effects.some(isSessionStateEffect)) {
          this.deps.callbacks?.onSessionStateChanged?.();
        }
      },
      onInterpreterError: ({ error, effect }) => {
        this.deps.logger.warn('SessionCell: effect handler failed', {
          conversationId: this.conversationId,
          effect,
          error,
        });
      },
    });
  }

  get conversationId(): string {
    return this.deps.conversationId;
  }

  get acpSessionId(): string {
    return this._acpSessionId;
  }

  // [XG-CUSTOM 2026-11-26] session/fork 需要原始 ACP agent 连接（不是 transcript/机器状态）
  get agent(): SessionCellDeps['agent'] {
    return this.deps.agent;
  }

  setAcpSessionId(sessionId: string): void {
    this._acpSessionId = sessionId;
    this.rawLog.setAcpSessionId(sessionId);
  }

  get sessionState(): SessionState {
    const state = this.machine.sessionState();
    return {
      ...state,
      // Partial replay is never an authoritative transcript position.
      transcript: state.lifecycle === 'replaying' ? null : this.transcript.snapshot,
    };
  }

  get config(): SessionConfigState {
    return this.transcript.config;
  }

  get configCatalog(): SessionConfigCatalog {
    if (this.configCatalogState === 'pending') return { kind: 'pending' };
    const { options } = this.config;
    return {
      kind: 'ready',
      config: { options },
    };
  }

  get usage(): SessionUsage | null {
    return this.transcript.usage;
  }

  history(): AcpChatHistory {
    return {
      committed: structuredClone([...this.transcript.history]),
      active: this.transcript.activeTurn ? structuredClone(this.transcript.activeTurn) : null,
    };
  }

  exportParsedTranscript(): string {
    const history = this.history();
    return JSON.stringify(
      {
        meta: {
          conversationId: this.conversationId,
          providerId: this.deps.providerId,
          acpSessionId: this.acpSessionId,
          exportedAt: new Date().toISOString(),
        },
        committed: history.committed,
        active: history.active,
      },
      null,
      2
    );
  }

  recordRaw(event: RawAcpEvent): void {
    this.rawLog.record(event);
  }

  exportRawLog(): string {
    return this.rawLog.exportJson();
  }

  beginReplay(at = Date.now()): void {
    this.applyEvent({ type: 'ReplayStarted' });
    this.transcript.beginReplay(at);
    this.lastRunningAgentCount = 0;
  }

  prepareActivation(
    initialQueue: readonly PromptInput[],
    resumed: boolean
  ): Result<() => void, InvalidStateError> {
    if (this.preparedPromptEffects) {
      return acpErr.invalidState('Session activation is already prepared.');
    }
    const effects: Effect[] = [];
    this.preparedPromptEffects = effects;
    for (const prompt of initialQueue) {
      const queued = this.queuePrompt(prompt);
      if (!queued.success) return queued;
    }
    if (resumed) this.endReplay();
    else this.applySessionReady();
    return ok(() => {
      if (this.preparedPromptEffects !== effects) return;
      this.preparedPromptEffects = null;
      this.interpretEffects(effects);
    });
  }

  endReplay(at = Date.now()): void {
    const previousRunningAgentCount = this.lastRunningAgentCount;
    this.transcript.endReplay(at);
    this.dispatchAgentsChangedIfNeeded(previousRunningAgentCount);
    this.applyEvent({ type: 'ReplayEnded', status: 'complete' });
    this.emitTranscriptChanged();
  }

  applySessionReady(meta?: { configOptions?: readonly SessionConfigOption[] | null }): void {
    this.applyEvent({ type: 'SessionReady' });
    this.seedTranscriptMeta(meta, 'complete');
  }

  applySessionLoaded(meta?: { configOptions?: readonly SessionConfigOption[] | null }): void {
    this.applyEvent({ type: 'SessionLoaded' });
    this.seedTranscriptMeta(meta, 'complete');
  }

  applySessionMeta(meta: { configOptions?: readonly SessionConfigOption[] | null }): void {
    this.seedTranscriptMeta(meta);
  }

  push(event: NormalizedEvent): void {
    if (event.kind === 'ignored') return;
    if (event.kind === 'mcp_startup_failure') {
      this.mcpStartupFailures.set(event.server, event.error);
      this.deps.callbacks?.onSessionStateChanged?.();
      return;
    }

    const idleTranscriptEvent = this.isIdleAgentTranscriptEvent(event);
    if (idleTranscriptEvent) this.applyEvent({ type: 'AgentActivity', active: true });

    if (this.isTranscriptEvent(event) && !this.canAcceptTranscriptEvent()) {
      this.deps.logger.warn('SessionCell: dropping transcript update outside active turn', {
        conversationId: this.conversationId,
        phase: this.machine.phase.kind,
      });
      return;
    }

    const previousRunningAgentCount = this.lastRunningAgentCount;
    this.transcript.pushEvent(event);
    if (event.kind === 'config') this.configCatalogState = 'ready';
    this.dispatchAgentsChangedIfNeeded(previousRunningAgentCount);
    if (idleTranscriptEvent) this.scheduleQuiesce();
    this.emitTranscriptChanged();
  }

  async prompt(
    input: PromptInput,
    acceptance?: PromptAcceptance
  ): Promise<Result<SessionPromptResult, AcpSendPromptError>> {
    const now = Date.now();
    const result = await this.sendPromptInternal(
      {
        id: acceptance?.id ?? crypto.randomUUID(),
        ...input,
        createdAt: now,
        updatedAt: now,
      },
      acceptance
    );
    return result;
  }

  queuePrompt(
    input: PromptInput,
    id: string = crypto.randomUUID()
  ): Result<void, InvalidStateError> {
    const now = Date.now();
    const result = this.dispatchFor<InvalidStateError>(
      {
        type: 'QueuePrompt',
        prompt: {
          id,
          ...input,
          createdAt: now,
          updatedAt: now,
        },
      },
      ['invalid_state']
    );
    if (!result.success) return result;
    return ok();
  }

  editQueuedPrompt(id: string, input: PromptInput): Result<void, InvalidStateError> {
    const result = this.dispatchFor<InvalidStateError>(
      {
        type: 'EditQueuedPrompt',
        id,
        input,
        updatedAt: Date.now(),
      },
      ['invalid_state']
    );
    if (!result.success) return result;
    return ok();
  }

  removeQueuedPrompt(id: string): Result<void, InvalidStateError> {
    const result = this.dispatchFor<InvalidStateError>({ type: 'RemoveQueuedPrompt', id }, [
      'invalid_state',
    ]);
    if (!result.success) return result;
    return ok();
  }

  reorderQueue(ids: readonly string[]): Result<void, InvalidStateError> {
    const result = this.dispatchFor<InvalidStateError>({ type: 'ReorderQueue', ids }, [
      'invalid_state',
    ]);
    if (!result.success) return result;
    return ok();
  }

  // [XG-CUSTOM 2026-12-17] P11：队列「立即发送」= 从队列取出 → 直接给当前进行中的回合发 `/steer`，
  //   不取消当前回合、不改 machine phase；非 PD / 带附件 / 非 working 回 { steered:false } 让它回退旧路径。
  async steerQueuedPrompt(
    id: string
  ): Promise<Result<{ steered: boolean }, AcpSteerQueuedPromptError>> {
    if (!this.deps.providerId.startsWith('pd-')) return ok({ steered: false });
    const prompt = this.machine.queuedPrompts.find((item) => item.id === id);
    if (!prompt) return acpErr.invalidState(`No queued prompt with id '${id}'`);
    if (this.machine.phase.kind !== 'working') return ok({ steered: false });
    if (prompt.attachments?.length || prompt.hiddenContext?.trim()) return ok({ steered: false });
    const message = prompt.text.trim();
    if (!message) return ok({ steered: false });

    const removed = this.removeQueuedPrompt(id);
    if (!removed.success) return acpErr.invalidState(removed.error.message);
    const request = {
      sessionId: this.acpSessionId,
      prompt: [{ type: 'text' as const, text: `/steer ${message}` }],
    };
    this.rawLog.record({ kind: 'prompt', sessionId: this.acpSessionId, content: request.prompt });
    try {
      const response = await this.deps.agent.prompt(request);
      this.rawLog.record({
        kind: 'prompt_result',
        sessionId: this.acpSessionId,
        stopReason: response.stopReason,
      });
      return ok({ steered: true });
    } catch (e) {
      // 发送失败：把提示放回队列，让调用方走旧 cancel 路径/重试，不丢用户输入。
      this.queuePrompt(prompt, prompt.id);
      this.rawLog.record({ kind: 'prompt_result', sessionId: this.acpSessionId, stopReason: null });
      return acpErr.promptFailed(toSerializedError(e));
    }
  }

  async cancel(): Promise<Result<void, AcpCancelTurnError>> {
    const dispatchResult = this.dispatchFor<AcpCancelTurnError>({ type: 'Cancel' }, [
      'invalid_state',
    ]);
    if (!dispatchResult.success) return dispatchResult;
    try {
      await this.deps.agent.cancel({ sessionId: this.acpSessionId });
      return ok();
    } catch (e) {
      return acpErr.cancelFailed(toSerializedError(e));
    }
  }

  async closeSession(): Promise<void> {
    if (!this.deps.agent.closeSession) return;
    await this.deps.agent.closeSession({ sessionId: this.acpSessionId });
  }

  resolvePermission(requestId: string, optionId: string): Result<void, InvalidStateError> {
    if (!this.machine.pendingPermissions.some((p) => p.requestId === requestId)) {
      return acpErr.invalidState(`No resolver for requestId '${requestId}'`);
    }
    const dispatchResult = this.dispatchFor<InvalidStateError>(
      { type: 'ResolvePermission', requestId, optionId },
      ['invalid_state']
    );
    if (!dispatchResult.success) return dispatchResult;
    this.rawLog.record({
      kind: 'permission_resolved',
      sessionId: this.acpSessionId,
      requestId,
      optionId,
    });
    this.permissions.settle(requestId, optionId);
    return ok();
  }

  requestPermission(params: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    const requestId = crypto.randomUUID();
    const request: AcpPermissionRequest = {
      requestId,
      toolCall: this.buildPermissionToolCall(requestId, params.toolCall),
      options: params.options.map((option) => ({
        optionId: option.optionId,
        name: option.name,
        kind: option.kind,
      })),
    };
    this.rawLog.record({
      kind: 'permission_request',
      sessionId: params.sessionId,
      request: params,
    });
    this.applyEvent({ type: 'PermissionRequested', request });
    return this.permissions.request(request);
  }

  /**
   * [XG 2026-12-10] ACP 原生 elicitation → 复用权限带 UI。
   *
   * 表单里的枚举值变成选项（optionId 编码 {field,value}），用户选择后还原成
   * `accept + content`；取消 → decline。多字段表单先只渲染第一个字段（v1）。
   */
  async requestElicitation(params: CreateElicitationRequest): Promise<CreateElicitationResponse> {
    if (params.mode !== 'form') return { action: 'decline' };
    const schema = (params as { requestedSchema?: { properties?: Record<string, any> } }).requestedSchema;
    const entries = Object.entries(schema?.properties ?? {});
    const [field, raw] = entries[0] ?? [];
    if (!field || !raw) return { action: 'decline' };
    const oneOf = Array.isArray(raw.oneOf)
      ? raw.oneOf
      : Array.isArray(raw.enum)
        ? raw.enum.map((value: string) => ({ const: value, title: String(value) }))
        : [];
    if (!oneOf.length) return { action: 'decline' };
    const options = [
      ...oneOf.map((opt: any) => ({
        optionId: JSON.stringify({ field, value: opt.const ?? opt.title }),
        name: String(opt.title ?? opt.const ?? ''),
        kind: 'allow_once' as const,
      })),
      { optionId: JSON.stringify({ __cancel: true }), name: '取消', kind: 'reject_once' as const },
    ];
    const response = await this.requestPermission({
      sessionId: params.sessionId,
      toolCall: {
        toolCallId: String((params as { toolCallId?: string }).toolCallId ?? `elicit-${crypto.randomUUID()}`),
        title: params.message,
        kind: 'other',
        status: 'pending',
        rawInput: {},
      },
      options,
    } as unknown as RequestPermissionRequest);
    if (response.outcome.outcome !== 'selected') return { action: 'cancel' };
    try {
      const parsed = JSON.parse(response.outcome.optionId) as { field?: string; value?: string; __cancel?: boolean };
      if (parsed.__cancel || !parsed.field) return { action: 'decline' };
      return { action: 'accept', content: { [parsed.field]: String(parsed.value ?? '') } };
    } catch {
      return { action: 'decline' };
    }
  }

  async setOption(
    configId: string,
    value: string | boolean
  ): Promise<Result<void, AcpSetOptionError>> {
    const option = this.config.options?.find((item) => item.id === configId);
    if (!option || !acceptsProviderValue(option, value)) {
      return acpErr.setConfigFailed({
        name: 'UnsupportedOption',
        message: `Unsupported value for ${configId}`,
      });
    }
    const allowed = this.dispatchFor<AcpSetOptionError>(
      { type: 'SetConfigOption', configId, value },
      ['invalid_state', 'set_config_failed']
    );
    if (!allowed.success) return allowed;
    if (!this.deps.agent.setSessionConfigOption) {
      return acpErr.setConfigFailed({
        name: 'UnsupportedOption',
        message: 'Agent does not support configuration updates',
      });
    }
    try {
      const response = await this.deps.agent.setSessionConfigOption({
        sessionId: this.acpSessionId,
        configId,
        ...(typeof value === 'boolean' ? { type: 'boolean', value } : { value }),
      } satisfies SetSessionConfigOptionRequest);
      this.seedTranscriptMeta({ configOptions: response.configOptions });
      return ok();
    } catch (error) {
      return acpErr.setConfigFailed(toSerializedError(error));
    }
  }

  settleTurn(outcome: TranscriptTurnOutcome): void {
    const previousRunningAgentCount = this.lastRunningAgentCount;
    this.transcript.settleTurn(outcome);
    this.dispatchAgentsChangedIfNeeded(previousRunningAgentCount);
    this.emitTranscriptChanged();
    this.applyEvent({ type: 'TurnEnded', outcome: machineOutcome(outcome) });
  }

  processClosed(exitCode: number | null): void {
    this.clearQuiesce();
    this.applyEvent({ type: 'ProcessClosed', exitCode });
  }

  dispose(): void {
    this.disposed = true;
    this.clearQuiesce();
    this.preparedPromptEffects = null;
    this.effectDriver.dispose();
    this.permissions.drain(this.machine.pendingPermissions);
  }

  private dispatch(command: Command): Result<Effect[], AcpRuntimeError> {
    const result = this.machine.dispatch(command, this.context());
    if (!result.success) return result;
    this.interpretEffects(result.data);
    return result;
  }

  private dispatchFor<E extends AcpRuntimeError>(
    command: Command,
    expected: readonly E['type'][]
  ): Result<Effect[], E> {
    const result = this.dispatch(command);
    if (result.success) return result;
    if (expected.includes(result.error.type as E['type'])) return result as Result<Effect[], E>;
    throw new Error(`Unexpected ACP dispatch error '${result.error.type}'`);
  }

  private applyEvent(event: DomainEvent): void {
    this.interpretEffects(this.machine.apply(event));
  }

  private interpretEffects(effects: readonly Effect[]): void {
    this.effectDriver.run(effects);
  }

  private interpretEffect(effect: Effect): void {
    switch (effect.type) {
      case 'state':
      case 'permissionRequest':
        break;
      case 'permissionResolved':
        if (effect.cancelled) this.permissions.cancel(effect.requestId);
        break;
      case 'closed':
        this.deps.callbacks?.onClosed?.(effect.exitCode);
        break;
      case 'agentEvent':
        this.deps.callbacks?.onAgentEvent?.(effect.phase);
        break;
      case 'settleAgents':
        this.settleRunningAgents(effect.scope, effect.status);
        break;
      case 'sendPrompt':
        if (this.preparedPromptEffects) {
          this.preparedPromptEffects.push(effect);
          break;
        }
        this.deps.callbacks?.onSendQueuedPrompt?.(effect.prompt);
        void this.sendPromptInternal(effect.prompt).then(
          (result) => {
            if (!result.success) {
              this.deps.logger.warn('SessionCell: failed to send queued prompt', {
                conversationId: this.conversationId,
                error: result.error,
              });
            }
          },
          (error: unknown) => {
            this.deps.logger.error('SessionCell: queued prompt execution failed', {
              conversationId: this.conversationId,
              error,
            });
          }
        );
        break;
      case 'warn':
        this.deps.logger.warn(`SessionCell: ${effect.message}`, {
          conversationId: this.conversationId,
        });
        break;
    }
  }

  private async sendPromptInternal(
    prompt: QueuedPrompt,
    acceptance?: PromptAcceptance
  ): Promise<Result<SessionPromptResult, AcpSendPromptError>> {
    const decision = this.dispatchFor<AcpSendPromptError>({ type: 'Prompt', prompt }, [
      'invalid_state',
    ]);
    if (!decision.success) return decision;
    const started = decision.data.some(
      (effect) => effect.type === 'agentEvent' && effect.phase === 'start'
    );
    if (!started) {
      acceptance?.onAccepted({ queued: true });
      return ok({ queued: true });
    }

    const messageId = `${this.conversationId}-${this.machine.nextTurnIndex}-user`;
    this.transcript.pushEvent({
      kind: 'message',
      role: 'user',
      messageId,
      promptId: prompt.id,
      text: prompt.text,
      ...(prompt.attachments?.length
        ? {
            attachments: prompt.attachments.map((attachment, index) => ({
              id: attachment.id,
              name: attachment.name ?? `image-${index + 1}`,
              mimeType: attachment.mimeType,
            })),
          }
        : {}),
    });
    this.emitTranscriptChanged();

    let outcome: TranscriptTurnOutcome;
    let result: Result<SessionPromptResult, AcpSendPromptError>;
    try {
      // [XG 2026-11-25] 附件解析/过大不能再把整轮判成 prompt_failed：
      //   旧代码 `Promise.all` 任一附件失败 → 整轮失败，界面只显示 Turn failed。
      //   现在逐张降级成 text，告诉用户哪张没发、为什么；文字照常发。
      const resolvedAttachments: ResolvedPromptAttachment[] = [];
      const attachmentErrors: string[] = [];
      const MAX_INLINE_IMAGE_B64 = 8 * 1024 * 1024;
      const attachments = prompt.attachments ?? [];
      // [XG 2026-11-25] 不按 provider 名字瞎判“不能看图”：
      //   dsh 的 ACP initialize 明确广告 promptCapabilities.image=true（deepseek-flash 多模态）。
      //   真正失败点在上游 session-manager 的 Promise.all 预解析；这里只做逐张降级。
      for (let index = 0; index < attachments.length; index++) {
        const attachment = attachments[index]!;
        try {
          const resolved =
            acceptance?.resolvedAttachments?.[index] ??
            (await this.deps.resolveAttachment(this.deps.conversationId, attachment));
          if (!resolved?.data) {
            attachmentErrors.push(`${attachment.name ?? attachment.id}: 附件内容为空`);
            continue;
          }
          if (resolved.data.length > MAX_INLINE_IMAGE_B64) {
            attachmentErrors.push(
              `${attachment.name ?? attachment.id}: 图片过大（base64 ${Math.round(resolved.data.length / 1024 / 1024)}MB，上限 8MB）`
            );
            continue;
          }
          resolvedAttachments.push(resolved);
        } catch (e) {
          const detail = e instanceof Error ? e.message : String(e);
          attachmentErrors.push(`${attachment.name ?? attachment.id}: ${detail}`);
        }
      }
      if (attachmentErrors.length) {
        this.deps.logger.error('SessionCell: attachment resolve failed', {
          conversationId: this.deps.conversationId,
          errors: attachmentErrors,
        });
      }
      const fallbackText = attachmentErrors.length
        ? `\n\n[图片附件未发送：${attachmentErrors.join('；')}]`
        : '';
      const promptRequest = {
        sessionId: this.acpSessionId,
        // [XG-CUSTOM 2026-12-17] P14：ACP 原生 idempotencyKey = promptId；PD 按它稳定 runId/durable requestId 去重。
        idempotencyKey: prompt.id,
        prompt: [
          ...(await Promise.all(
            resolvedAttachments.map(async (attachment) => {
              try {
                const ocr = await ocrAttachment(attachment);
                if (ocr) return { type: 'text' as const, text: ocr };
              } catch {
                // fall through to the original image block
              }
              return {
                type: 'image' as const,
                data: attachment.data,
                mimeType: attachment.mimeType,
              };
            })
          )),
          ...(prompt.text || fallbackText ? [{ type: 'text' as const, text: `${prompt.text ?? ''}${fallbackText}` }] : []),
          ...(prompt.hiddenContext
            ? [{ type: 'text' as const, text: wrapHiddenContext(prompt.hiddenContext) }]
            : []),
        ],
      };
      this.rawLog.record({
        kind: 'prompt',
        sessionId: this.acpSessionId,
        content: promptRequest.prompt,
      });
      acceptance?.onAccepted({ queued: false });
      const response = await this.deps.agent.prompt(promptRequest);
      this.rawLog.record({
        kind: 'prompt_result',
        sessionId: this.acpSessionId,
        stopReason: response.stopReason,
      });
      outcome = outcomeFromStopReason(response.stopReason);
      result = ok({ queued: false });
    } catch (e) {
      this.rawLog.record({
        kind: 'prompt_result',
        sessionId: this.acpSessionId,
        stopReason: null,
      });
      const serialized = toSerializedError(e);
      this.deps.logger.error('SessionCell: agent.prompt failed', {
        conversationId: this.deps.conversationId,
        error: serialized,
      });
      outcome = { kind: 'error', reason: 'prompt_failed' };
      result = acpErr.promptFailed(serialized);
    }
    // Teardown is bounded, so the provider can answer after this activation was disposed.
    if (this.disposed) {
      this.deps.logger.debug('SessionCell: provider answered after the activation ended', {
        conversationId: this.conversationId,
        outcome,
      });
      return result;
    }
    this.settleTurn(outcome);
    return result;
  }

  private seedTranscriptMeta(
    meta?: {
      configOptions?: readonly SessionConfigOption[] | null;
    },
    catalogBoundary: 'incremental' | 'complete' = 'incremental'
  ): void {
    if (!meta && catalogBoundary === 'incremental') return;
    const configOptions = meta?.configOptions;
    const completesCatalog =
      configOptions !== undefined ||
      (catalogBoundary === 'complete' && this.configCatalogState === 'pending');
    if (completesCatalog) {
      this.transcript.pushEvent({
        kind: 'config',
        options: configOptions ?? [],
      });
      this.configCatalogState = 'ready';
    }
    if (completesCatalog) {
      this.emitTranscriptChanged();
    }
  }

  private dispatchAgentsChangedIfNeeded(previousRunningAgentCount: number): void {
    const nextRunningAgentCount = this.transcript.agents.filter(
      (agent) => agent.background === true && agent.status === 'running'
    ).length;
    if (nextRunningAgentCount === previousRunningAgentCount) return;
    this.lastRunningAgentCount = nextRunningAgentCount;
    this.applyEvent({ type: 'AgentsChanged', runningCount: nextRunningAgentCount });
  }

  private settleRunningAgents(scope: 'turn' | 'all', status: 'completed' | 'failed'): void {
    const runningAgents = this.transcript.agents.filter((agent) => {
      if (agent.status !== 'running') return false;
      return scope === 'all' || agent.background !== true;
    });

    for (const agent of runningAgents) {
      this.push({
        kind: 'subagent_update',
        agentId: agent.agentId,
        toolCallId: agent.toolCallId,
        status,
      });
    }
  }

  private scheduleQuiesce(): void {
    if (this.quiesceTimer) clearTimeout(this.quiesceTimer);
    this.quiesceTimer = setTimeout(() => {
      this.quiesceTimer = null;
      if (!this.machine.agentTurnActive) return;
      this.transcript.settleTurn({ kind: 'done', reason: 'quiesced' });
      this.emitTranscriptChanged();
      this.applyEvent({ type: 'AgentActivity', active: false });
    }, 250);
  }

  private clearQuiesce(): void {
    if (!this.quiesceTimer) return;
    clearTimeout(this.quiesceTimer);
    this.quiesceTimer = null;
  }

  private context(): SessionMachineContext {
    return {
      configOptionIds: (this.config.options ?? []).map((option) => option.id),
    };
  }

  private isTranscriptEvent(event: NormalizedEvent): boolean {
    switch (event.kind) {
      case 'notification':
      case 'message':
      case 'thinking':
      case 'tool_call':
      case 'tool_update':
      case 'subagent':
      case 'search':
      case 'mcp_tool':
      case 'web_fetch':
      case 'plan':
        return true;
      default:
        return false;
    }
  }

  private isIdleAgentTranscriptEvent(event: NormalizedEvent): boolean {
    return (
      this.machine.phase.kind === 'ready' &&
      this.transcript.advancesForeground(event) &&
      !(event.kind === 'message' && event.role === 'user')
    );
  }

  private canAcceptTranscriptEvent(): boolean {
    return (
      this.machine.phase.kind === 'working' ||
      this.machine.phase.kind === 'replaying' ||
      this.machine.phase.kind === 'ready' ||
      this.machine.agentTurnActive
    );
  }

  private buildPermissionToolCall(
    requestId: string,
    rawToolCall: RequestPermissionRequest['toolCall'] | undefined
  ): ToolCallItem {
    const activeTurn = this.transcript.activeTurn;
    const toolCallId = rawToolCall?.toolCallId ?? requestId;
    if (activeTurn) {
      const id = makeToolId(activeTurn.id, toolCallId);
      const existing = findToolCall(activeTurn.items, id, toolCallId);
      if (existing) return structuredClone(existing);
    }

    return createToolCallItem({
      id: activeTurn ? makeToolId(activeTurn.id, toolCallId) : `permission:${toolCallId}`,
      seq: 0,
      toolCallId,
      title: rawToolCall?.title ?? 'Permission request',
      toolKind: rawToolCall?.kind ?? null,
      status: 'pending',
      parentToolCallId: undefined,
    });
  }

  private emitTranscriptChanged(): void {
    this.deps.callbacks?.onTranscriptChanged?.();
  }
}

function findToolCall(
  items: Array<ToolNode | { kind: string; id: string }>,
  id: string,
  toolCallId: string
): ToolCallItem | undefined {
  for (const item of items) {
    if (item.kind.endsWith('-tool-call') && 'toolCallId' in item) {
      if (item.id === id || item.toolCallId === toolCallId) return item as ToolCallItem;
      const found = findToolCall((item as ToolCallItem).children ?? [], id, toolCallId);
      if (found) return found;
    } else if (item.kind === 'tool-group' && 'children' in item) {
      const found = findToolCall(item.children as ToolNode[], id, toolCallId);
      if (found) return found;
    }
  }
  return undefined;
}

function machineOutcome(
  outcome: TranscriptTurnOutcome
): { kind: 'stopped'; stopReason: StopReason } | { kind: 'errored' } {
  if (outcome.kind === 'error') return { kind: 'errored' };
  if (outcome.kind === 'cancelled') return { kind: 'stopped', stopReason: 'cancelled' };
  return { kind: 'stopped', stopReason: toStopReason(outcome.reason) };
}

function outcomeFromStopReason(stopReason: StopReason): TranscriptTurnOutcome {
  if (stopReason === 'cancelled') return { kind: 'cancelled', reason: stopReason };
  return { kind: 'done', reason: stopReason };
}

function isSessionStateEffect(effect: Effect): boolean {
  return (
    effect.type === 'state' ||
    effect.type === 'permissionRequest' ||
    effect.type === 'permissionResolved'
  );
}

function toStopReason(reason: TranscriptTurnOutcome['reason']): StopReason {
  switch (reason) {
    case 'cancelled':
    case 'end_turn':
    case 'max_tokens':
    case 'max_turn_requests':
    case 'refusal':
      return reason;
    default:
      return 'end_turn';
  }
}

export { SESSION_PLAN_ID };
