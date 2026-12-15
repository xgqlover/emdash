import { encodeResourceUri, type HostFileRef } from '@emdash/core/primitives/path/api';
import { getFilesClient } from '@core/features/files/api/browser/client';
import type { FileTabResource } from '@core/features/editor/api/browser/task-editor/stores/file-tab-resource';
import {
  asProvisioned,
  getTaskStore,
} from '@core/features/tasks/api/browser/task-state/task-selectors';
import { openFile } from '@core/features/workbench/api/browser/open-file';
import { openWithOS } from '@core/features/workbench/api/browser/open-with-os';
import { getTaskComposition } from '@core/features/workbench/api/browser/task-composition-selectors';
import { workspaceRegistry } from '@core/features/workspaces/api/browser/stores/workspace-registry';
import {
  absoluteRuntimePath,
  hostFileRefFromNativePath,
  hostPathFromNative,
  nativePathFromHost,
} from '@core/primitives/desktop-runtime/api';
import { log } from '@core/primitives/logging/browser/logger';

/**
 * Resolves an agent's path spelling — relative, subdirectory-relative, or
 * absolute — against the task's workspace root into a canonical identity on
 * the task's host. Paths outside the workspace are ordinary absolute
 * HostFileRefs on the same host (spec §5/§10); null only for spellings that
 * cannot form a path at all.
 */
export function resolveTaskFileRef(
  workspacePath: string,
  sshConnectionId: string | undefined,
  filePath: string
): HostFileRef | null {
  try {
    const root = hostPathFromNative(workspacePath);
    const resolved = absoluteRuntimePath(root, filePath);
    return hostFileRefFromNativePath(nativePathFromHost(resolved), sshConnectionId);
  } catch {
    return null;
  }
}

/**
 * Thin adapter over the {@link openFile} seam for callers that carry task ids
 * and possibly-relative paths (chat links, command palette). Pure resolution +
 * open: no existence precheck — a link to a missing file opens a tab showing
 * the store's not-found placeholder, which auto-recovers once the file is
 * created.
 */
/**
 * [XG-CUSTOM 2026-12-20] Download a task/workspace file to the desktop client.
 * Fetches bytes through the workspace files RPC (works for remote/WSL hosts),
 * then triggers a renderer-side anchor download so Chromium saves it in the
 * Windows/macOS/Linux Downloads folder — same as a normal chat attachment.
 */
export async function downloadFileInTask(
  projectId: string,
  taskId: string,
  filePath: string,
  fileName?: string
): Promise<boolean> {
  const provisioned = asProvisioned(getTaskStore(projectId, taskId));
  if (!provisioned) return false;
  const workspace = workspaceRegistry.get(provisioned.workspaceId);
  if (!workspace) return false;
  const ref = resolveTaskFileRef(workspace.path, workspace.sshConnectionId, filePath);
  if (ref === null) return false;
  const client = await getFilesClient();
  const result = await client.fs.readBytes({ uri: encodeResourceUri(ref) });
  if (!result.success) throw new Error(String(result.error ?? 'readBytes failed'));
  const bytes = await result.data.bytes();
  const buffer = new ArrayBuffer(bytes.byteLength);
  const view = new Uint8Array(buffer);
  view.set(bytes);
  const mime = result.data.meta.mimeType || 'application/octet-stream';
  const blob = new Blob([buffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const name = fileName || filePath.split(/[\\/]/).pop() || 'download';
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}

export async function openFileInTaskEditor(
  projectId: string,
  taskId: string,
  filePath: string,
  options: { target?: 'active' | 'right'; line?: number } = {}
): Promise<void> {
  const provisioned = asProvisioned(getTaskStore(projectId, taskId));
  if (!provisioned) return;
  const workspace = workspaceRegistry.get(provisioned.workspaceId);
  if (!workspace) return;
  const ref = resolveTaskFileRef(workspace.path, workspace.sshConnectionId, filePath);
  if (ref === null) {
    log.warn('[openFileInTaskEditor] Unresolvable file path:', filePath);
    return;
  }

  const opened = openFile(ref, {
    context: { projectId, taskId },
    target: options.target ?? 'active',
    reveal: true,
  });
  if (!opened || options.line === undefined) return;

  const resource = getTaskComposition(
    projectId,
    taskId
  )?.paneLayout.focusedPane.activeResourceOfKind<FileTabResource>('file');
  resource?.requestSelection({
    lineNumber: Math.max(1, Math.trunc(options.line)),
    startColumn: 1,
    endColumn: 1,
  });
}

/**
 * Opens a file in the pane immediately to the right of the currently focused
 * pane. If no right pane exists it is created by splitting. Intended for chat
 * file affordances so the file appears beside the transcript without replacing
 * it.
 */
export async function openFileInAdjacentPane(
  projectId: string,
  taskId: string,
  filePath: string,
  options: { line?: number } = {}
): Promise<void> {
  return openFileInTaskEditor(projectId, taskId, filePath, { ...options, target: 'right' });
}

/**
 * Terminal sugar over the seam (spec §10). Callers choose the pane target;
 * the explicit "open external" affordance hands off to the OS via
 * {@link openWithOS}.
 */
export function makeFileLinkHandlers(
  projectId: string,
  taskId: string,
  options: { target?: 'active' | 'right' } = {}
): { onOpenFile: (filePath: string) => void; onOpenExternal: (filePath: string) => void } {
  return {
    onOpenFile: (filePath) => {
      void openFileInTaskEditor(projectId, taskId, filePath, options);
    },
    onOpenExternal: (filePath) => {
      const provisioned = asProvisioned(getTaskStore(projectId, taskId));
      if (!provisioned) return;
      const workspace = workspaceRegistry.get(provisioned.workspaceId);
      if (!workspace) return;
      const ref = resolveTaskFileRef(workspace.path, workspace.sshConnectionId, filePath);
      if (ref) void openWithOS(ref);
    },
  };
}
