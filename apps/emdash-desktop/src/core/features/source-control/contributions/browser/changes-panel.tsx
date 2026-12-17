import { EmptyState } from '@emdash/ui/react/components';
import {
  Button,
  Resizable,
  useResizableDefaultLayout,
  useToast,
} from '@emdash/ui/react/primitives';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GitBranchPlus, RotateCw } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { XgConsoleSection } from '@core/features/xg-console/browser/console-section';
import { Fragment, useMemo, useState } from 'react';
import {
  asAvailableProject,
  getProjectStore,
} from '@core/features/projects/api/browser/stores/project-selectors';
import {
  initializeProjectRepository,
  inspectProjectPath,
} from '@core/features/source-control/api/browser/client';
import { getGitRepositoryStore } from '@core/features/source-control/api/browser/stores/source-control-selectors';
import { GitStatusSection } from '@core/features/source-control/browser/diff-view/changes-panel/git-status-section';
import {
  PullRequestsSectionBody,
  PullRequestsSectionHeader,
} from '@core/features/source-control/browser/diff-view/changes-panel/pr-section';
import {
  StagedSectionBody,
  StagedSectionHeader,
} from '@core/features/source-control/browser/diff-view/changes-panel/staged-section';
import {
  UnstagedSectionBody,
  UnstagedSectionHeader,
} from '@core/features/source-control/browser/diff-view/changes-panel/unstaged-section';
import type { ChangesViewStore } from '@core/features/source-control/browser/diff-view/stores/changes-view-store';
import { gitCheckoutStoreToken } from '@core/features/source-control/contributions/browser/workspace-store-tokens';
import { useTaskViewContext } from '@core/features/tasks/contributions/browser/task-view-context';
// [XG-CUSTOM 2026-12-20] Changes 面板 PD 检查点快捷入口
import { acpChatRegistry } from '@core/features/conversations/browser/acp/acp-chat-registry';
import { conversationIdFromTabResource } from '@core/features/conversations/api/browser/fork-conversation';
import type { TaskComposition } from '@core/features/workbench/api/browser/task-composition';
import { collectRecentCheckpoints, pickCheckpointChatTarget, type RecentCheckpointRow } from './changes-panel-pd-checkpoints';
import { taskPanelLayoutsMemento } from '@core/features/tasks/contributions/mementos';
import {
  useTaskComposition,
  useWorkspace,
} from '@core/features/workbench/api/browser/task-composition-context';
import { createLayoutStorage } from '@core/primitives/mementos/browser';
import type { InitializeRepositoryError } from '@core/primitives/projects/api';
import { t } from '@renderer/lib/i18n'; // [XG-CUSTOM]

const SECTION_IDS = ['unstaged', 'staged', 'pullRequests'] as const;
type SectionId = (typeof SECTION_IDS)[number];

/** Persistence id for the sections group's per-combination layouts. */
const SECTIONS_STORAGE_ID = 'changes-panel-sections';

// Drag-to-collapse threshold in percent of the group. A drag that settles a
// section body below this issues the semantic collapse command instead of
// persisting the sliver; matches the task sidebar's 8% close threshold.
const SECTION_COLLAPSE_THRESHOLD = 8;

export const ChangesPanel = observer(function ChangesPanel() {
  const { projectId } = useTaskViewContext();
  const taskView = useTaskComposition();
  const workspace = useWorkspace();
  const gitCheckout = workspace.get(gitCheckoutStoreToken);
  const project = asAvailableProject(getProjectStore(projectId))?.project;
  const diffView = taskView.diffView;
  const changesView = diffView?.changesView;
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const noRepositoryQueryKey = [
    'changesPanelRepositoryStatus',
    projectId,
    workspace.workspaceId,
    workspace.path,
  ] as const;
  const repositoryStatusQuery = useQuery({
    queryKey: noRepositoryQueryKey,
    enabled: !gitCheckout.hasData && !!project,
    queryFn: async () => {
      if (!project) throw new Error('Project context is unavailable');
      return project.type === 'ssh'
        ? inspectProjectPath({
            type: 'ssh',
            connectionId: project.connectionId,
            path: workspace.path,
          })
        : inspectProjectPath({
            type: 'local',
            path: workspace.path,
          });
    },
  });

  const retryCheckoutMutation = useMutation({
    mutationFn: async () => {
      await Promise.all([
        gitCheckout.retry(),
        queryClient.invalidateQueries({ queryKey: noRepositoryQueryKey }),
      ]);
    },
  });

  const initializeRepositoryMutation = useMutation({
    mutationFn: async () => {
      return initializeProjectRepository(projectId);
    },
    onSuccess: async (result) => {
      if (!result.success) {
        toast.error('Failed to initialize Git repository', {
          description: initializeRepositoryErrorMessage(result.error),
        });
        return;
      }

      await Promise.all([
        gitCheckout.retry(),
        getGitRepositoryStore(projectId)?.retry(),
        queryClient.invalidateQueries({ queryKey: ['projectPathStatus'] }),
        queryClient.invalidateQueries({ queryKey: noRepositoryQueryKey }),
      ]);
      toast(t('git_repository_initialized'));
    },
    onError: (error) => {
      toast.error('Failed to initialize Git repository', {
        description: error instanceof Error ? error.message : String(error),
      });
    },
  });

  if (!diffView || !changesView) return null;
  if (!gitCheckout.hasData) {
    const status = repositoryStatusQuery.data;
    if (status?.isDirectory && !status.error && status.isGitRepo === false) {
      return (
        <EmptyState
          label={t('folder_not_git_repo')}
          description={t('initialize_git_to_enable_changes_commits')}
          action={
            <Button
              variant="primary"
              type="button"
              size="sm"
              onClick={() => initializeRepositoryMutation.mutate()}
              disabled={initializeRepositoryMutation.isPending}
            >
              <GitBranchPlus className="size-3.5" />
              {initializeRepositoryMutation.isPending
                ? 'Initializing…'
                : 'Initialize Git repository'}
            </Button>
          }
        />
      );
    }
    // The store's startup timeout guarantees loading eventually resolves to an
    // error; never leave the panel silently blank once syncing has failed.
    if (gitCheckout.error) {
      return (
        <EmptyState
          label={t('git_status_unavailable')}
          description={gitCheckout.error}
          action={
            <Button
              variant="secondary"
              type="button"
              size="sm"
              onClick={() => retryCheckoutMutation.mutate()}
              disabled={retryCheckoutMutation.isPending}
            >
              <RotateCw className="size-3.5" />
              {retryCheckoutMutation.isPending ? 'Retrying…' : 'Retry'}
            </Button>
          }
        />
      );
    }
    return null;
  }

  return <ChangesPanelSections changesView={changesView} />;
});

/**
 * The multi-section composition (per-feature variant of the shared panel
 * binding, per the panel-binding decision): section headers are inert
 * fixed-height rows rendered as direct Group children, only expanded section
 * bodies are panels, and section expansion is owned by
 * `ChangesViewStore.expandedSections` — toggling mounts/unmounts bodies, never
 * imperative panel calls.
 *
 * Sizes persist per expansion combination through the task-scoped
 * panel-layouts memento: `useResizableDefaultLayout({ panelIds })` natively
 * keys storage by the expanded panel ids. The library reads `defaultLayout`
 * only at group mount, so the Group is keyed by the combination — sibling
 * bodies remounting on any toggle is the accepted cost.
 */
// [XG-CUSTOM 2026-12-20] 右栏「PD 检查点」快捷入口：把 /diff /undo /restore 预览送回当前 ACP 对话；
//   [XG-CUSTOM 2026-12-17] P12：补检查点列表选择 + 确认/取消按钮；仍然先预览、二次确认才动盘。
const PdCheckpointBar = observer(function PdCheckpointBar({
  taskId,
  taskView,
}: {
  taskId: string;
  taskView: TaskComposition;
}) {
  const { toast } = useToast();
  const [listOpen, setListOpen] = useState(false);
  const [checkpoints, setCheckpoints] = useState<RecentCheckpointRow[]>([]);
  const [pendingPreview, setPendingPreview] = useState<string | null>(null);
  const entries = [...(acpChatRegistry.getAll(taskId)?.entries() ?? [])] as Array<[string, NonNullable<ReturnType<typeof acpChatRegistry.get>>]>;
  const activeTab = taskView.activePane?.resolvedTabs.find((candidate) => candidate.isActive);
  const activeId = conversationIdFromTabResource(activeTab?.resource);
  const target = pickCheckpointChatTarget(activeId, entries);

  const send = (command: string, label: string, nextPending?: string | null) => {
    if (!target) return;
    target.store.submitPrompt(command, []);
    taskView.paneLayout.open('acp-chat', { conversationId: target.conversationId }, { preview: false });
    if (nextPending !== undefined) setPendingPreview(nextPending);
    toast(`已发送 ${label} 到对话`);
  };

  const toggleList = () => {
    if (!target) return;
    if (!listOpen) setCheckpoints(collectRecentCheckpoints(target.store));
    setListOpen((open) => !open);
  };

  return (
    <div className="border-b border-border-subtle">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
        <span className="font-medium">PD 检查点</span>
        <Button
          variant="secondary"
          size="sm"
          type="button"
          disabled={!target}
          onClick={() => send('/diff', '最近检查点 diff')}
        >
          看最近 diff
        </Button>
        <Button
          variant="secondary"
          size="sm"
          type="button"
          disabled={!target}
          onClick={toggleList}
        >
          {listOpen ? '收起列表' : '检查点列表'}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          type="button"
          disabled={!target}
          onClick={() => send('/undo', '撤销上一轮预览', 'latest')}
        >
          撤销上一轮…
        </Button>
        {pendingPreview && (
          <>
            <Button
              variant="secondary"
              size="sm"
              type="button"
              onClick={() => send('/undo --yes', '确认恢复', null)}
            >
              确认恢复
            </Button>
            <Button
              variant="secondary"
              size="sm"
              type="button"
              onClick={() => send('/undo --no', '取消恢复', null)}
            >
              取消
            </Button>
          </>
        )}
        <span className="text-fg-muted">
          {target ? '先预览，再点确认恢复（仍由 PD 二次确认）' : '打开 ACP 对话后可用'}
        </span>
      </div>
      {listOpen && (
        <div className="space-y-1 px-3 pb-2 text-xs">
          {checkpoints.length > 0 ? (
            checkpoints.map((cp) => (
              <div key={cp.checkpointId} className="flex items-center gap-2">
                <span className="font-mono">{cp.checkpointId.slice(0, 8)}</span>
                <span className="text-fg-muted">
                  {cp.files} 个文件 +{cp.added}/−{cp.removed}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  type="button"
                  onClick={() => send(`/diff ${cp.checkpointId}`, '检查点 diff')}
                >
                  看 diff
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  type="button"
                  onClick={() =>
                    send(`/restore ${cp.checkpointId}`, '恢复到此检查点预览', cp.checkpointId)
                  }
                >
                  恢复到此…
                </Button>
              </div>
            ))
          ) : (
            <span className="text-fg-muted">
              当前对话暂无检查点记录（可先用 /undo list 查看 PD 侧列表）
            </span>
          )}
        </div>
      )}
    </div>
  );
});

const ChangesPanelSections = observer(function ChangesPanelSections({
  changesView,
}: {
  changesView: ChangesViewStore;
}) {
  const taskView = useTaskComposition();
  const { taskId } = useTaskViewContext();
  // One storage facade per composition. The panel renders below the task
  // view's space.isHydrated gate, so synchronous reads are safe by contract.
  const layoutStorage = useMemo(
    () => createLayoutStorage(taskView.space, taskPanelLayoutsMemento),
    [taskView.space]
  );

  const expanded = changesView.expandedSections;
  const expandedIds = SECTION_IDS.filter((id) => expanded[id]);

  const { defaultLayout, onLayoutChanged: persist } = useResizableDefaultLayout({
    id: SECTIONS_STORAGE_ID,
    panelIds: expandedIds,
    storage: layoutStorage,
  });

  const handleLayoutChanged = (layout: Record<string, number>) => {
    // onLayoutChanged also fires on mount and reflows; ignore layouts that do
    // not describe the current combination (e.g. a dying group's last reflow).
    if (expandedIds.length === 0 || expandedIds.some((id) => layout[id] === undefined)) {
      return;
    }
    for (const id of expandedIds) {
      if (layout[id]! < SECTION_COLLAPSE_THRESHOLD) {
        // The one semantic/pixel crossing point: the drag settled below the
        // collapse threshold, so issue the semantic command (which unmounts
        // the body and remounts the group) and never persist the sliver.
        changesView.collapseSection(id);
        return;
      }
    }
    persist(layout);
  };

  // Ephemeral PR sync error: set by the header's refresh action, shown by the
  // body's empty state. Lifted here because header and body are separate
  // children of the group.
  const [prSyncError, setPrSyncError] = useState<string | null>(null);

  const hasLaterExpanded = (id: SectionId) =>
    SECTION_IDS.slice(SECTION_IDS.indexOf(id) + 1).some((later) => expanded[later]);

  const sections: Array<{
    id: SectionId;
    header: React.ReactNode;
    body: React.ReactNode;
  }> = [
    { id: 'unstaged', header: <UnstagedSectionHeader />, body: <UnstagedSectionBody /> },
    { id: 'staged', header: <StagedSectionHeader />, body: <StagedSectionBody /> },
    {
      id: 'pullRequests',
      header: <PullRequestsSectionHeader onSyncError={setPrSyncError} />,
      body: <PullRequestsSectionBody syncError={prSyncError} />,
    },
  ];

  return (
    <div className="flex h-full flex-col">
      {/* [XG-CUSTOM 2026-12-20] PD 检查点：/diff 与 /undo 预览入口（与对话里 checkpoint 行同一份快照） */}
      <PdCheckpointBar taskId={taskId} taskView={taskView} />
      {/* [XG-CUSTOM 2026-11-17] 第四个折叠块：中控台运行情况（数据单源 /v1/dot/status） */}
      <XgConsoleSection />
      <Resizable.Group
        orientation="vertical"
        className="min-h-0 flex-1"
        id="changes-panel-sections"
        // Remount the group per expansion combination so the freshly-read
        // per-combination defaultLayout applies (only consulted at mount).
        key={expandedIds.join('|')}
        defaultLayout={defaultLayout}
        onLayoutChanged={handleLayoutChanged}
        disableCursor
      >
        {sections.map(({ id, header, body }) => (
          // Fragments create no DOM nodes, so headers, panels, and handles
          // stay direct DOM children of the Group as the library requires.
          <Fragment key={id}>
            {header}
            {expanded[id] && (
              <Resizable.Panel id={id} minSize="0%" className="flex flex-col overflow-hidden">
                {body}
              </Resizable.Panel>
            )}
            {expanded[id] && hasLaterExpanded(id) && <Resizable.Handle variant="ghost" />}
          </Fragment>
        ))}
      </Resizable.Group>
      <GitStatusSection />
    </div>
  );
});

function initializeRepositoryErrorMessage(error: InitializeRepositoryError): string {
  if (error.type === 'not-repository') return `No Git repository found at ${error.path}`;
  if ('message' in error) return error.message;
  return 'Could not initialize Git repository';
}
