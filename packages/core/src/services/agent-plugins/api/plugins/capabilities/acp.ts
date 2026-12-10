import type { Readable, Writable } from 'node:stream';
import type {
  CancelNotification,
  CreateElicitationRequest,
  CreateElicitationResponse,
  CloseSessionRequest,
  CloseSessionResponse,
  InitializeRequest,
  InitializeResponse,
  LoadSessionRequest,
  LoadSessionResponse,
  NewSessionRequest,
  NewSessionResponse,
  PromptRequest,
  PromptResponse,
  ResumeSessionRequest,
  ResumeSessionResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionNotification,
  CreateTerminalRequest,
  CreateTerminalResponse,
  TerminalOutputRequest,
  TerminalOutputResponse,
  WaitForTerminalExitRequest,
  WaitForTerminalExitResponse,
  KillTerminalRequest,
  KillTerminalResponse,
  ReleaseTerminalRequest,
  ReleaseTerminalResponse,
  ReadTextFileRequest,
  ReadTextFileResponse,
  WriteTextFileRequest,
  WriteTextFileResponse,
  SetSessionConfigOptionRequest,
  SetSessionConfigOptionResponse,
  SetSessionModeRequest,
  SetSessionModeResponse,
} from '@agentclientprotocol/sdk';
import type {
  ForkSessionRequest,
  ForkSessionResponse,
  ListSessionsRequest,
  ListSessionsResponse,
} from '@agentclientprotocol/sdk/unstable';
import { definePluginCapability } from '@emdash/shared/plugins';
import z from 'zod';
import type { EnrichHook } from '#primitives/acp-transcript/api';
import type { CommandSpec } from '#primitives/exec/api';

export type AcpSpawnContext = {
  /** Absolute path to the worktree / task directory. */
  cwd: string;
  /** Environment variables to pass to the spawned process. */
  env: Record<string, string>;
  /** Absolute path to the resolved host CLI binary (mirrors prompt's CommandContext.cli). */
  cli: string;
};

export type AcpSpawnResult = {
  command: string;
  args: string[];
  env?: Record<string, string>;
};

/** Stdio of a process the APP has already spawned and owns. */
export interface AcpProcessIo {
  stdin: Writable;
  stdout: Readable;
}

/**
 * Narrow agent surface the manager calls. ClientSideConnection satisfies this
 * structurally — only the methods emdash actually uses are required here.
 */
export interface AcpAgentApi {
  initialize(params: InitializeRequest): Promise<InitializeResponse>;
  newSession(params: NewSessionRequest): Promise<NewSessionResponse>;
  /** Optional — only available when the agent advertises the `loadSession` capability. */
  loadSession?(params: LoadSessionRequest): Promise<LoadSessionResponse>;
  // [XG 2026-11-26] ACP v1 `session/resume`（能力位 session.resume）
  resumeSession?(params: ResumeSessionRequest): Promise<ResumeSessionResponse>;
  // [XG-CUSTOM 2026-11-26] ACP 原生 session/fork（unstable，能力位 session.fork）
  forkSession?(params: ForkSessionRequest): Promise<ForkSessionResponse>;
  /** Optional — only available when the agent advertises the `session.list` capability. */
  listSessions?(params: ListSessionsRequest): Promise<ListSessionsResponse>;
  prompt(params: PromptRequest): Promise<PromptResponse>;
  cancel(params: CancelNotification): Promise<void>;
  /** Optional — only available when the agent advertises the `setSessionConfigOption` capability. */
  setSessionConfigOption?(
    params: SetSessionConfigOptionRequest
  ): Promise<SetSessionConfigOptionResponse>;
  /** Optional — only available when the agent advertises the `session.setMode` capability. */
  setSessionMode?(params: SetSessionModeRequest): Promise<SetSessionModeResponse>;
  /** Optional — only available when the agent advertises the `session.close` capability. */
  closeSession?(params: CloseSessionRequest): Promise<CloseSessionResponse | void>;
}

/**
 * [XG-CUSTOM 2026-11-26] SDK 2.x client handler surface.
 *
 * SDK 2.12 删掉了旧的 `Client` / `ClientSideConnection`；这里只描述 emdash
 * 真正会处理的入站请求，`connectStdioAcp` 把它们注册到 `client()` app 上。
 */
export interface AcpClientHandlers {
  sessionUpdate(params: SessionNotification): Promise<void> | void;
  requestPermission(
    params: RequestPermissionRequest
  ): Promise<RequestPermissionResponse> | RequestPermissionResponse;
  /** [XG 2026-12-10] ACP 原生表单问答（elicitation/create）。 */
  elicitationCreate?(
    params: CreateElicitationRequest
  ): Promise<CreateElicitationResponse> | CreateElicitationResponse;
  readTextFile?(params: ReadTextFileRequest): Promise<ReadTextFileResponse>;
  writeTextFile?(params: WriteTextFileRequest): Promise<WriteTextFileResponse>;
  createTerminal?(params: CreateTerminalRequest): Promise<CreateTerminalResponse>;
  terminalOutput?(params: TerminalOutputRequest): Promise<TerminalOutputResponse>;
  waitForTerminalExit?(
    params: WaitForTerminalExitRequest
  ): Promise<WaitForTerminalExitResponse>;
  killTerminal?(params: KillTerminalRequest): Promise<KillTerminalResponse>;
  releaseTerminal?(params: ReleaseTerminalRequest): Promise<ReleaseTerminalResponse>;
}

/** The manager supplies this factory; the plugin registers it on the SDK client app. */
export type AcpClientFactory = (agent: AcpAgentApi) => AcpClientHandlers;

export interface IAcpBehavior {
  /**
   * Pure description of how to spawn the agent adapter process.
   * The APP spawns it and retains the ChildProcess handle for graceful cleanup.
   */
  buildSpawn(ctx: AcpSpawnContext): AcpSpawnResult;

  /**
   * Wrap an app-owned process's stdio into an ACP client connection.
   * The plugin owns adapter/SDK wiring; the app owns the process lifecycle.
   */
  connect(io: AcpProcessIo, toClient: AcpClientFactory): AcpAgentApi;

  /**
   * Optional enrichment hook run in the main process after baseline ACP
   * SessionUpdate decoding. Receives the already-decoded NormalizedEvent and
   * the original raw SessionUpdate so implementations can promote vendor-specific
   * `_meta` fields (e.g. `_meta.claudeCode.parentToolUseId`) into first-class
   * normalized fields such as `parentToolCallId`.
   *
   * Omit for standard-ACP passthrough — the core reducer handles baseline decoding.
   */
  enrich?: EnrichHook;

  /** Recognize provider-specific proof that session/load's requested session is missing. */
  isSessionNotFound?(error: unknown, sessionId: string): boolean;

  /** Adapt provider terminal semantics; omitted means literal executable + argv. */
  terminalCommand?(request: Pick<CreateTerminalRequest, 'command' | 'args'>): CommandSpec;
}

/**
 * Describes whether a provider supports the Agent Client Protocol (ACP) transport.
 * Defaults to `{ kind: 'none' }` so existing plugins need not declare it.
 */
export const acpCapability = definePluginCapability<IAcpBehavior>()(
  'acp',
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('none') }),
    z.object({ kind: z.literal('supported') }),
  ]),
  { kind: 'none' },
  {
    requiresBehavior: (descriptor) => descriptor.kind === 'supported',
  }
);
