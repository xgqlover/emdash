import type { AcpStartError, ConversationNotFoundError, SessionMcpServer } from '#runtimes/acp/api';
import type { SessionCell } from '#runtimes/acp/node/session/cell';
import type { ConversationHandle } from './conversation-handle';
import type { AcpStartInput } from './types';

export type ActivationStartError = AcpStartError | ConversationNotFoundError;

export interface ConnectionLeaseState {
  release: boolean;
}

export interface SessionRecord {
  conversation: ConversationHandle;
  epoch: number;
  input: AcpStartInput;
  resumeOutcome: 'loaded' | 'replaced-by-new' | null;
  /** [XG-CUSTOM 2026-12-09] 本次激活是否由 provider 回放了历史（决定落盘替换 vs 追加）。 */
  replayedHistory?: boolean;
  clearedOptions?: Record<string, string | boolean>;
  processKey: string;
  processGeneration: number;
  connectionLeaseState: ConnectionLeaseState;
  cell: SessionCell;
  mcpServers: SessionMcpServer[];
  machineStateBinding: { dispose(): void };
  disposed: boolean;
}
