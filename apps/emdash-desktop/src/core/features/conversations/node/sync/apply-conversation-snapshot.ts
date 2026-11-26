import type {
  ConversationRecord,
  ConversationRecords,
} from '@emdash/core/runtimes/conversations/api';
import { and, eq, isNull } from 'drizzle-orm';
import {
  conversationRegistryTable as conversations,
  createConversationRegistry,
  isAnnotatedConversation,
  liveConversations,
  type ConversationRegistry,
} from '@core/features/conversations/api/node/registry';
import type { ConversationConfig } from '@core/primitives/conversations/api';
import type { AppDb, DrizzleTx } from '@core/services/app-db/node/db';
import { appDbPokes } from '@core/services/app-db/node/pokes';
import { projects, tasks, workspaces } from '@core/services/app-db/node/schema';
import type { ConversationRow } from '@core/services/app-db/node/schema';

export type ConversationHostIdentity = Readonly<{
  location: 'local' | 'remote';
  sshConnectionId: string | null;
}>;

export interface ApplyConversationSnapshotInput {
  db: AppDb;
  host: ConversationHostIdentity;
  records: ConversationRecords;
  /** Host-side observation time; defaults to now. */
  observedAt?: string;
}

export interface ApplyConversationSnapshotResult {
  adopted: number;
  refreshed: number;
  markedMissing: number;
  untracked: number;
  /** Tombstoned rows whose host record this delivery confirmed gone (ADR 0006). */
  purgedTombstones: number;
}

/**
 * Converges the client conversation registry toward one host's index (spec §5.3): the
 * authoritative snapshot applies in a single transaction through registry verbs — refresh
 * matches, adopt unknowns, sweep unmatched rows through the missing rules. Scope is per
 * host; the cache is never the authority (`conv.cache-not-authority`), so observations
 * overwrite wholesale. Callers must only invoke this after a *successful* index read: an
 * unreachable host marks nothing missing (positive assertion, spec §5.4).
 */
export async function applyConversationSnapshot(
  input: ApplyConversationSnapshotInput
): Promise<ApplyConversationSnapshotResult> {
  const now = new Date().toISOString();
  const registry = createConversationRegistry(input.db, { now: () => now });
  const result = input.db.transaction((tx) =>
    applyConversationSnapshotTx(tx, input, registry, now)
  );
  appDbPokes.conversations.poke({});
  return result;
}

function applyConversationSnapshotTx(
  tx: DrizzleTx,
  input: ApplyConversationSnapshotInput,
  registry: ConversationRegistry,
  now: string
): ApplyConversationSnapshotResult {
  const observedAt = input.observedAt ?? now;
  const hostRows = loadLiveHostRows(tx, input.host);
  const counts: ApplyConversationSnapshotResult = {
    adopted: 0,
    refreshed: 0,
    markedMissing: 0,
    untracked: 0,
    purgedTombstones: 0,
  };

  const seen = new Set<string>();
  for (const record of Object.values(input.records)) {
    seen.add(record.conversationId);
    // Matching is a primary-key lookup on the emdash conversation id — no path matching.
    // A row cached from another host converges here too: source host is a refreshable
    // field, and the last-observed host wins on duplicated ids (spec §5).
    // [XG 2026-11-26] host 记录里若带 task 映射（config._xg），先补最小 task 行，再 adopt 时挂上。
    const scope = ensureTaskRow(tx, record, now);
    const existing = registry.getLive(record.conversationId, tx);
    if (existing === undefined) {
      registry.adopt(
        {
          id: record.conversationId,
          ...observationFor(record, input.host, observedAt),
          createdAt: isoFromMs(record.createdAt),
        },
        tx,
        scope
      );
      counts.adopted += 1;
      continue;
    }
    registry.refresh(record.conversationId, observationFor(record, input.host, observedAt), tx);
    counts.refreshed += 1;
  }

  for (const row of hostRows) {
    if (seen.has(row.id)) continue;
    // Purge-on-mirror-confirmed-gone (ADR 0006): the delivery is the host's full
    // index, so a live tombstoned row absent from it has converged — the pending
    // deletion completed (or the record never existed). The untrack is the purge;
    // annotation never keeps a row the user already deleted visible as missing.
    if (row.deletionTombstone !== null) {
      registry.untrack([row.id], now, tx);
      counts.purgedTombstones += 1;
      continue;
    }
    if (isAnnotatedConversation(row)) {
      // Task-linked records stay visible in their task as missing until the user acts.
      registry.refresh(row.id, { observedStatus: 'missing', lastObservedAt: observedAt }, tx);
      counts.markedMissing += 1;
    } else {
      // Pure mirror entries follow the mirror.
      registry.untrack([row.id], now, tx);
      counts.untracked += 1;
    }
  }

  return counts;
}

type XgTaskScope = { taskId?: string | null; projectId?: string | null };

function readXgTaskScope(record: ConversationRecord): XgTaskScope | undefined {
  const xg = (record.config as Record<string, unknown> | null | undefined)?._xg;
  if (!xg || typeof xg !== 'object') return undefined;
  const value = xg as Record<string, unknown>;
  const taskId = typeof value.taskId === 'string' && value.taskId ? value.taskId : null;
  const projectId = typeof value.projectId === 'string' && value.projectId ? value.projectId : null;
  return { taskId, projectId };
}

/**
 * [XG 2026-11-26] 第二台桌面第一次看到 host 记录时，本地还没有 task 行。
 * 这里按 host 的 taskId/projectId 补一条最小 task（name 用 host 的 taskName / title），
 * 让 conversation 能挂上去；project 不在本地就保持纯镜像，不硬塞 FK。
 */
function ensureTaskRow(
  tx: DrizzleTx,
  record: ConversationRecord,
  now: string
): XgTaskScope | undefined {
  const scope = readXgTaskScope(record);
  if (!scope?.taskId) return scope;
  // projectId 是每台桌面各自生成的 UUID；B 机不一定有 A 的那个 id。
  // 先认 id，再按仓库根路径前缀匹配本地 project（workspace path 是 Linux 绝对路径，两端一致）。
  const resolvedProjectId = resolveProjectId(tx, scope.projectId ?? null, record.workspacePath || record.cwd);
  if (!resolvedProjectId) return { taskId: null, projectId: null };
  const effectiveScope = { taskId: scope.taskId, projectId: resolvedProjectId };
  const existing = tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, scope.taskId)).get();
  if (existing !== undefined) return effectiveScope;
  const xg = (record.config as Record<string, unknown>)._xg as Record<string, unknown>;
  const taskName =
    (typeof xg.taskName === 'string' && xg.taskName.trim()) || record.title || 'imported task';
  tx.insert(tasks)
    .values({
      id: scope.taskId,
      projectId: resolvedProjectId,
      name: taskName,
      status: 'in_progress',
      createdAt: now,
      updatedAt: now,
      statusChangedAt: now,
      isPinned: 0,
      type: 'task',
      workspaceId: null,
    })
    .onConflictDoNothing({ target: tasks.id })
    .run();
  appDbPokes.tasks.poke({});
  return effectiveScope;
}

function resolveProjectId(
  tx: DrizzleTx,
  preferred: string | null,
  targetPath: string
): string | null {
  if (preferred) {
    const direct = tx.select({ id: projects.id }).from(projects).where(eq(projects.id, preferred)).get();
    if (direct) return direct.id;
  }
  if (!targetPath) return null;
  const rows = tx
    .select({ id: projects.id, path: workspaces.path })
    .from(projects)
    .innerJoin(workspaces, eq(projects.repositoryWorkspaceId, workspaces.id))
    .all();
  const normalized = targetPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const match = rows
    .filter((row) => {
      if (!row.path) return false;
      const base = row.path.replace(/\\/g, '/').replace(/\/+$/, '');
      return normalized === base || normalized.startsWith(base + '/');
    })
    .sort((a, b) => (b.path?.length ?? 0) - (a.path?.length ?? 0))[0];
  return match?.id ?? null;
}

function loadLiveHostRows(tx: DrizzleTx, host: ConversationHostIdentity): ConversationRow[] {
  const hostIdentity =
    host.sshConnectionId === null
      ? isNull(conversations.sshConnectionId)
      : eq(conversations.sshConnectionId, host.sshConnectionId);
  return tx
    .select()
    .from(conversations)
    .where(and(liveConversations(), eq(conversations.location, host.location), hostIdentity))
    .all();
}

function observationFor(
  record: ConversationRecord,
  host: ConversationHostIdentity,
  observedAt: string
) {
  return {
    title: record.title,
    provider: record.provider,
    type: record.type,
    // The index stores config opaquely (spec §3.2); its inner shape is client business,
    // written by this client family — parseable by the versioned column on read.
    config: record.config as ConversationConfig,
    cwd: record.cwd,
    workspacePath: record.workspacePath,
    providerSessionId: record.providerSessionId,
    idRegime: record.idRegime,
    lastSessionActivityAt: isoFromMs(record.lastSessionActivityAt),
    observedStatus: 'present' as const,
    createdAt: isoFromMs(record.createdAt),
    updatedAt: isoFromMs(record.updatedAt),
    location: host.location,
    sshConnectionId: host.sshConnectionId,
    lastObservedAt: observedAt,
  };
}

function isoFromMs(ms: number): string;
function isoFromMs(ms: number | null): string | null;
function isoFromMs(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}
