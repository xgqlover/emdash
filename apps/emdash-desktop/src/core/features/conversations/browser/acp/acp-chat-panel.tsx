import { checkpointActionCommand } from '@core/features/source-control/contributions/browser/changes-panel-pd-checkpoints';
import { formatHostRef } from '@emdash/core/primitives/host/api';
import type { AttachmentRef } from '@emdash/core/services/attachments/api';
import { ChatComposer, ImageViewerDialog, MermaidViewerDialog } from '@emdash/ui/react/components';
import type {
  CommandItem,
  ComposerAgentOption,
  ComposerAttachment,
  ComposerPermissionRequest,
  ContextMentionProvider,
  MentionItem,
  PromptEditorRef,
} from '@emdash/ui/react/components';
import { Button, toast } from '@emdash/ui/react/primitives';

import { ArrowDown, MessageSquare } from 'lucide-react';
import { observer, useObserver } from 'mobx-react-lite';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
// [XG-CUSTOM] 项我 @ 专家补全清单（从 suagent_registry.py 生成）
import { XIANGWO_BOTS, XIANGWO_EXPERTS, XIANGWO_ROLES, XIANGWO_SUBAGENTS } from './xiangwo-experts';
// [XG-CUSTOM] 方案 B：@bot 后左侧切到对应 bot 大仓
import { projectViewDef } from '@core/features/projects/contributions/views';
import { useNavigate } from '@core/primitives/navigation/browser/navigation-hooks';
import { createPortal } from 'react-dom';
import { hostRefFromConnectionId } from '@core/features/agents/api/browser/client';
import { useAgentMetadata } from '@core/features/agents/api/browser/use-agent-metadata';
import { useAgents } from '@core/features/agents/api/browser/use-agents';
import { AgentIcon } from '@core/features/agents/contributions/browser/agent-icon';
import { ChatTranscript } from '@core/features/conversations/api/browser/chat/chat-transcript';
import type {
  ChatCommands,
  ChatView,
} from '@core/features/conversations/api/browser/chat/chat-transcript';
import {
  diffCommentsMention,
  hasDiffCommentsMention,
} from '@core/features/conversations/api/browser/chat/diff-comments-mention';
import { useProviderSettings } from '@core/features/conversations/api/browser/provider-preferences';
import { conversationRegistry } from '@core/features/conversations/api/browser/stores/conversation-registry';
// [XG-CUSTOM 2026-12-04] 聊天窗消息尾的 fork 按钮 → 同一 task 新会话
import { forkConversationInTask } from '@core/features/tasks/browser/task-scope';
import {
  providerComposerOptions,
  selectCachedProviderOptions,
} from '@core/features/conversations/contributions/browser/provider-composer-options';
// TODO(conversations-extraction): Inject task editor/file-opening behavior into ACP chat.
import {
  downloadFileInTask,
  openFileInAdjacentPane,
  openFileInTaskEditor,
} from '@core/features/editor/api/browser/open-file-in-file-editor';
import { useConnectedIssueProviders } from '@core/features/integrations/api/browser/use-connected-issue-providers';
import { IntegrationIcon } from '@core/features/integrations/contributions/browser/integration-icon';
import { getIssuesClient } from '@core/features/issues/api/browser/client';
import { usePromptLibrary } from '@core/features/library/api/browser/prompts/use-prompt-library';
import {
  getProjectSshConnectionId,
  getProjectStore,
  getProjectViewStore,
  projectData,
} from '@core/features/projects/api/browser/stores/project-selectors';
import { getSearchClient } from '@core/features/search/api/client';
import { getGitRepositoryStore } from '@core/features/source-control/api/browser/stores/source-control-selectors';
import { draftCommentsStoreToken } from '@core/features/source-control/contributions/browser/task-stores';
// TODO(conversations-extraction): Pass task state into ACP chat instead of importing task stores.
import {
  asProvisioned,
  getRegisteredTaskData,
  getTaskStore,
} from '@core/features/tasks/api/browser/task-state/task-selectors';
import { openModal } from '@core/manifests/browser/modal-api';
import { reaction } from 'mobx';
// [XG-CUSTOM] 交接横条暂时关闭，import 一并注释（2026-09-22）
// import { ExpertHandoffBar } from './expert-handoff-bar';
import type { ExpertHandoffTopic } from '@core/primitives/desktop-host/api/host-contract';
import { projectAvailabilityUi } from '@core/manifests/browser/project-availability-ui';
import { openExternal } from '@core/primitives/desktop-host/browser/host-client'; // [XG-CUSTOM] 已移除 openXiangwoFloating（浮窗按钮删除）
import { issueMentionToken, parseIssueMentionToken } from '@core/primitives/issues/api';
import { resolveIssueMentionSource } from '@core/primitives/issues/api/issue-context';
import { linkedIssueMentionName, type LinkedIssue } from '@core/primitives/linked-issues/api';
import { log } from '@core/primitives/logging/browser/logger';
import { mcpAppViewDef } from '@core/features/mcp-app/contributions/views';
import { usePaneContext } from '@core/primitives/workbench-shell/browser/tabs/pane-context';
import type { AcpChatStore, AcpPromptAttachment } from './acp-chat-store';
import type { AcpChatTabResource } from './acp-chat-tab-resource';
import { chatViewCommandForShortcut, executeChatViewCommand } from './acp-chat-view-commands';
// [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json
import { shouldUseAcpImageAttachment, uploadDroppedFile } from './acp-dropped-file';
import { appendDraftCommentsContext } from './draft-comments-context';
import { buildIssueMentionHiddenContext } from './issue-mention-context';
// [XG-CUSTOM 2026-10-16] 恢复被 `7fbf04b50`（中文化定制提交）误删的上游原生行为：
//   `a0e76fcbb fix(conversations): unify chat file affordance routing` 引入的
//   transcript 文件意图路由。删掉 classifyLink 后，markdown 里的**本地路径链接**
//   不再被判成 workspace-file ⇒ chat-ui 退回 `<a target="_blank">` ⇒ 被主进程
//   externalLinks 兜底放行 ⇒ 开出一个 URL 带前缀的 `app://` 子窗 ⇒ 相对脚本解析错、
//   JS 一行没跑 ⇒ 永远停在 renderer/index.html 的静态 splash（用户看到的"logo 浮窗"）。
import { createTranscriptFileCommands } from './transcript-file-commands';
import { t } from '@renderer/lib/i18n'; // [XG-CUSTOM]

// ── Helpers ───────────────────────────────────────────────────────────────────

// [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json
const attachmentDataUrlCache = new Map<string, Promise<string | null>>();
const ISSUE_SEARCH_MIN_LENGTH = 2;
const ISSUE_SEARCH_LIMIT = 20;
const SLASH_COMMANDS_SECTION = '命令';
const SLASH_PROMPTS_SECTION = '提示';

// [XG-CUSTOM] 方案 B：@bot/@专家 → projectId 映射（@sxsj / @尚享设计主理人 → sxsj）
// 只映射主 bot + 子代理（父 bot 就是大仓 projectId）；通用角色 bot='' 不映射（不切项我）
const XIANGWO_PROJECT_BY_KEY: Record<string, string> = {};
for (const item of [...XIANGWO_BOTS, ...XIANGWO_SUBAGENTS]) {
  if (item.bot) {
    XIANGWO_PROJECT_BY_KEY[item.id] = item.bot;
    XIANGWO_PROJECT_BY_KEY[item.name] = item.bot;
  }
}

function promptPreview(text: string): string {
  return text.split(/\r?\n/, 1)[0] ?? '';
}

function commandMatchesQuery(command: CommandItem, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  return [command.name, command.label, command.description]
    .filter((value): value is string => !!value)
    .some((value) => value.toLowerCase().includes(normalized));
}

function toIssueMentionItem(issue: LinkedIssue): MentionItem {
  const token = issueMentionToken(issue.provider, issue.identifier, issue);
  return {
    id: token,
    label: token,
    name: linkedIssueMentionName(issue),
    kind: 'issue',
    description: issue.title,
    icon: <IntegrationIcon provider={issue.provider} size={13} />,
  };
}

function issueMatchesQuery(issue: LinkedIssue, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  return [issue.identifier, issue.displayIdentifier, issue.title]
    .filter((value): value is string => !!value)
    .some((value) => value.toLowerCase().includes(normalized));
}

/** Map an AcpPermissionRequest to the ComposerPermissionRequest shape the UI expects. */
function toComposerPermission(
  req: AcpChatStore['permissionQueue'][number] | undefined
): ComposerPermissionRequest | null {
  if (!req) return null;
  return {
    requestId: req.requestId,
    title: req.title,
    options: req.options.map((o) => ({
      optionId: o.optionId,
      name: o.name,
      kind: o.kind,
    })),
  };
}

type ImageMimeType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

const supportedAttachmentMimeTypes = new Set<ImageMimeType>([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);
const attachmentMimeTypeByExtension: Record<string, ImageMimeType> = {
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

function toAttachmentMimeTypeValue(value: string): ImageMimeType | null {
  const mimeType = value.toLowerCase();
  return supportedAttachmentMimeTypes.has(mimeType as ImageMimeType)
    ? (mimeType as ImageMimeType)
    : null;
}

function toAttachmentMimeType(file: File): ImageMimeType | null {
  const declaredMimeType = toAttachmentMimeTypeValue(file.type);
  if (declaredMimeType) return declaredMimeType;
  const extension = file.name.split('.').pop()?.toLowerCase();
  return extension ? (attachmentMimeTypeByExtension[extension] ?? null) : null;
}

function readFileAsDataUrl(file: File): Promise<string | undefined> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : undefined);
    reader.onerror = () => resolve(undefined);
    reader.readAsDataURL(file);
  });
}

async function uploadImageFile(
  store: AcpChatStore,
  file: File
): Promise<AcpPromptAttachment | null> {
// [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json
  const mimeType = toAttachmentMimeType(file);
  if (!mimeType) {
    log.warn('Dropped image type is not supported for ACP attachments', {
      name: file.name,
      type: file.type,
    });
    return null;
  }

  const previewUrl = await readFileAsDataUrl(file);
  let ref: AttachmentRef | null;
  try {
    ref = await uploadDroppedFile(store, file, mimeType);
  } catch (error) {
    log.warn('Failed to prepare ACP attachment upload', { name: file.name, error });
    return null;
  }

  if (!ref) return null;
  return {
    ref: { type: 'attachment', id: ref.id, name: ref.name, mimeType },
    previewUrl,
  };
}

function toComposerAttachment(attachment: AcpPromptAttachment): ComposerAttachment {
  return {
    id: attachment.ref.id,
    name: attachment.ref.name ?? 'image',
    kind: 'image',
    previewUrl: attachment.previewUrl,
    mimeType: attachment.ref.mimeType,
  };
}

// [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json
function resolveAttachmentDataUrl(store: AcpChatStore, id: string): Promise<string | null> {
  const cached = attachmentDataUrlCache.get(id);
  if (cached) return cached;
// [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json
  const promise = store
    .downloadAttachment(id)
    .then((result) => {
      if (!result.success) return null;
      return `data:${result.data.ref.mimeType};base64,${bytesToBase64(result.data.data)}`;
    })
    .catch((error: unknown) => {
      log.warn('Failed to resolve ACP attachment', { id, error });
      return null;
    });
  attachmentDataUrlCache.set(id, promise);
  return promise;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

// ── Composer for a single store ────────────────────────────────────────────────
//
// Keyed by conversationId to isolate view-local UI. The store owns the editor
// model so the document, selection, viewport and undo history survive remounts.


const ComposerForStore = observer(function ComposerForStore({
  store,
  composerSlot,
  onViewerOpen,
}: {
  store: AcpChatStore;
  composerSlot: HTMLElement;
  onViewerOpen: (src?: string, alt?: string) => void;
}) {
  const editorApiRef = useRef<PromptEditorRef | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // [XG-CUSTOM] 方案 B：@bot/专家 后切左侧到对应 bot 大仓
  const { navigate } = useNavigate();
  const attachments = store.draftAttachments.map(toComposerAttachment);
  const { value: promptLibrary } = usePromptLibrary();
  const disabledReason = projectAvailabilityUi.getLiveActionDisabledReason(store.projectId);
  const draftComments = getTaskStore(store.projectId, store.taskId)?.get(draftCommentsStoreToken);

  // Autofocus when the slot becomes available.
  useEffect(() => {
    editorApiRef.current?.focus();
  }, [composerSlot]);

  useEffect(() => {
    const editor = editorApiRef.current;
    if (!editor || editor.getText() === store.draftText) return;
    editor.setText(store.draftText);
  }, [store, store.draftText]);

  const buildHiddenIssueContext = useCallback(
    (value: string) =>
      buildIssueMentionHiddenContext(value, async (target) => {
        const source = resolveIssueMentionSource(
          target,
          getRegisteredTaskData(store.projectId, store.taskId)?.linkedIssue
        );
        if (!source) return null;
        const result = await (
          await getIssuesClient()
        ).getIssueContext({
          provider: target.provider,
          options: {
            identifier: source.identifier,
            accountId: source.accountId,
            issueUrl: source.issueUrl,
            projectId: store.projectId,
          },
        });
        if (!result.success) {
          log.warn('Failed to resolve issue mention context', {
            token: target.token,
            error: result.error,
          });
          return null;
        }
        return result.data;
      }),
    [store.projectId, store.taskId]
  );

  const handleSubmit = useCallback(
    (value: string) => {
      const promptAttachments = store.draftAttachments;
      if (!value.trim() && promptAttachments.length === 0) return;
      editorApiRef.current?.clear();
      // [XG-CUSTOM] 方案 B：@bot/@专家 后左侧切到对应 bot 大仓
      // （@sxsj / @尚享设计主理人 → 切 sxsj 项目；@通用角色 不切；已在该仓则不重复切）
      const mentionMatch = value.match(/@([a-zA-Z0-9_-]+|[\u4e00-\u9fff]+)/);
      if (mentionMatch) {
        const token = mentionMatch[1]!;
        // [XG-CUSTOM] 只 @主 bot（XIANGWO_BOTS）切仓；@子代理/@通用专家 不切仓——
        // 用户要的是「同一个 sxsj session 里 @专家 = 同一 session 的 tool_call」，切仓反而打断对话
        const isBigBot = XIANGWO_BOTS.some((b) => b.id === token || b.name === token);
        if (isBigBot) {
          let targetProjectId = XIANGWO_PROJECT_BY_KEY[token];
          // 前缀/缩写匹配：@尚享设计 → 尚享设计主理人；@sxs → sxsj
          if (!targetProjectId) {
            for (const [key, pid] of Object.entries(XIANGWO_PROJECT_BY_KEY)) {
              if (key.startsWith(token)) {
                targetProjectId = pid;
                break;
              }
            }
          }
          if (targetProjectId && targetProjectId !== store.projectId) {
            navigate(projectViewDef({ projectId: targetProjectId }));
          }
        }
      }
      const comments = hasDiffCommentsMention(value) ? (draftComments?.comments ?? []) : [];
      const hiddenContext = appendDraftCommentsContext(buildHiddenIssueContext(value), comments);
      // Only consume the comments that were sent; ones added or edited mid-flight stay drafted.
      store.submitPrompt(value, promptAttachments, hiddenContext, () =>
        draftComments?.deleteSent(comments)
      );
    },
    [store, buildHiddenIssueContext, draftComments, navigate]
  );

  const handleStop = useCallback(() => {
    store.stop();
  }, [store]);

  const handleResolvePermission = useCallback(
    (optionId: string | null) => {
      if (!optionId) return;
      store.resolvePermission(optionId);
    },
    [store]
  );

  const handleSendQueuedPromptNow = useCallback(
    (id: string) => {
      // [XG-CUSTOM 2026-12-17] P11：PD 走 /steer，不取消当前回合，无需 destructive 确认。
      if (!store.affordances.isWorking || store.supportsQueuedSteer) {
        store.sendQueuedPromptNow(id);
        return;
      }
      void openModal('confirmActionModal', {
// [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json
        title: '进行中',
        description: t('send_this_queued_prompt_now_and_cancel_t'),
        confirmLabel: 'Cancel & Send',
        variant: 'destructive',
      }).then((outcome) => {
        if (outcome.success) {
          store.sendQueuedPromptNow(id);
        }
      });
    },
    [store]
  );

  const handleAttach = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const addFileMentions = useCallback(
    async (files: File[]) => {
      const regularFiles = files.filter((file) => !shouldUseAcpImageAttachment(file));
      const refs = await Promise.all(
        regularFiles.map(async (file) => {
          try {
            return await uploadDroppedFile(store, file);
          } catch (error) {
            log.warn('Failed to upload dropped ACP file', { name: file.name, error });
            return null;
          }
        })
      );
      for (const [index, ref] of refs.entries()) {
        if (!ref) continue;
        if (!ref.targetPath) {
          void store.deleteAttachment(ref.id);
          toast.error('Failed to attach file', {
            description: `${regularFiles[index]?.name ?? ref.name} has no target Host path.`,
          });
          continue;
        }
        const targetPath = ref.targetPath.replace(/\\/g, '/');
        editorApiRef.current?.insertMention({
          id: targetPath,
          label: targetPath,
          name: ref.name,
          kind: 'file',
        });
      }
    },
    [store]
  );

  const addImageFiles = useCallback(
    async (files: File[]) => {
// [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json
      const supportedFiles = files.filter((file) => toAttachmentMimeType(file) !== null);
      if (supportedFiles.length < files.length) {
        const unsupportedNames = files
          .filter((file) => toAttachmentMimeType(file) === null)
          .map((file) => file.name || 'unnamed image')
          .join(', ');
        toast.error('Unsupported image format', {
          description: `${unsupportedNames} could not be attached. Use PNG, JPEG, GIF, or WebP.`,
        });
      }

      const next = await Promise.all(supportedFiles.map((file) => uploadImageFile(store, file)));
      const uploaded = next.filter((att): att is AcpPromptAttachment => att !== null);
      if (uploaded.length > 0) {
        store.addDraftAttachments(uploaded);
      }
    },
    [store]
  );

  const handleAttachmentsChange = useCallback(
    (next: ComposerAttachment[]) => {
      const nextIds = new Set(next.map((attachment) => attachment.id));
      for (const attachment of attachments) {
        if (attachment.kind === 'image' && !nextIds.has(attachment.id)) {
          store.removeDraftAttachment(attachment.id);
        }
      }
    },
    [attachments, store]
  );

  const handleFileInputChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files ?? []);
      e.target.value = '';
      if (files.length === 0) return;

// [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json
      const images = files.filter((f) => f.type.startsWith('image/'));
      if (images.length > 0) {
        await addImageFiles(images);
      }

      await addFileMentions(files);
    },
    [addImageFiles, addFileMentions]
  );

  const workspaceId = useObserver(
    () => asProvisioned(getTaskStore(store.projectId, store.taskId))?.workspaceId
  );
  const linkedIssue = useObserver(
    () => getRegisteredTaskData(store.projectId, store.taskId)?.linkedIssue
  );
  const issueProviderContext = useObserver(() => {
    const project = projectData(getProjectStore(store.projectId));
    return {
      projectId: store.projectId,
      projectPath: project?.path,
      repositoryUrl:
        getGitRepositoryStore(store.projectId)?.issueRepositoryUrl ??
        getGitRepositoryStore(store.projectId)?.canonicalRepositoryUrl ??
        undefined,
      repositoryProvider: getGitRepositoryStore(store.projectId)?.providerRepository?.provider,
      selectedIssueProvider: getProjectViewStore(store.projectId)?.selectedIssueProvider ?? null,
    };
  });
  const { connectedProviders, isProviderUsable } = useConnectedIssueProviders(issueProviderContext);
  const issueProvider = useMemo(() => {
    const selected = issueProviderContext.selectedIssueProvider;
    if (selected && isProviderUsable(selected)) return selected;
    return connectedProviders[0] ?? null;
  }, [connectedProviders, isProviderUsable, issueProviderContext.selectedIssueProvider]);

  // [XG-CUSTOM 2026-12-09] 会话注册是异步的：首帧 registry 里还没有这条会话时 providerId 读到空，
  //   旧写法把它算在 useMemo 里又没进依赖，@ 补全就永久是 undefined（bot 窗表现为「@ 里
  //   没有 Dot、整个菜单没反应」，而 / 菜单每次现读所以正常）。改成 observer 订阅 + 依赖。
  const curProviderId = useObserver(
    () =>
      conversationRegistry.get(store.taskId)?.conversations.get(store.conversationId)?.data
        .providerId ?? ''
  );

  const mentionProvider = useMemo<ContextMentionProvider | undefined>(() => {
    // [XG-CUSTOM] 项我对话即使无 workspace/issue，也提供 @ 专家补全
    const curProvId = curProviderId;
    // [XG-CUSTOM 2026-12-06] R2 durable 的 provider=pd-<bot>，同样要提供 @ 补全。
    const isXiangwo = curProvId.startsWith('xiangwo') || curProvId.startsWith('pd-');
    if (!workspaceId && !linkedIssue && !issueProvider && !draftComments && !isXiangwo)
      return undefined;
    const wsId = workspaceId;
    return {
      async search(query: string): Promise<MentionItem[]> {
        // [XG-CUSTOM] @ 补全保留主 bot（项我窗 @ 切仓用）；专家改用 / 候选，@ 不再列专家
        // [XG-CUSTOM 2026-10-26] **但共享子代理必须列**：Dot 的 bot 是 `shared`，
        //   原代码只取 XIANGWO_BOTS ⇒ Dot 在任何窗都搜不到（用户实测「@ 里看不到 Dot」）。
        const q = query.trim();
        const sharedSubsAt = XIANGWO_SUBAGENTS.filter((e) => e.bot === 'shared');
        // [XG-CUSTOM 2026-10-31] 主 bot 已在下拉里；@ 里不再重复列（用户口径：大仓 bot 在 @ 里没功用）
        //   口径来源：分支 xg-deepseek-dropdown-20261030 的 54c21b938（当时只合了落卡弹窗，没合这一行）
        const expertPool = [...sharedSubsAt];
        const expertItems: MentionItem[] = expertPool
          .filter(
            (e) =>
              !q ||
              e.id.toLowerCase().includes(q.toLowerCase()) ||
              e.name.includes(q)
          )
          .map((e) => ({
            id: e.id,
            label: e.name,
            name: e.name,
            kind: 'custom' as const,
            description: e.bot === 'shared' ? '共享子代理' : '主 bot',
          }));

        const pinnedIssue =
          linkedIssue && issueMatchesQuery(linkedIssue, query)
            ? toIssueMentionItem(linkedIssue)
            : null;
        const issueSearch =
          issueProvider && query.trim().length >= ISSUE_SEARCH_MIN_LENGTH
            ? getIssuesClient()
                .then((client) =>
                  client.searchIssues({
                    provider: issueProvider,
                    options: {
                      limit: ISSUE_SEARCH_LIMIT,
                      searchTerm: query.trim(),
                      projectId: store.projectId,
                      projectPath: issueProviderContext.projectPath,
                      repositoryUrl: issueProviderContext.repositoryUrl ?? undefined,
                    },
                  })
                )
                .catch((error: unknown) => {
                  log.warn('Failed to search issue mentions', { provider: issueProvider, error });
                  return null;
                })
            : Promise.resolve(null);

        // [XG-CUSTOM 2026-12-09] 文件搜索失败不能连累专家候选：原来 searchWorkspaceFiles 一旦
        //   reject（file-search worker 没起来/索引没就绪），整个 search() 就 reject，@ 弹窗
        //   连「共享子代理 Dot」一起消失，表现为「@ 里什么都没有」。这里降级成空文件列表。
        const fileSearch = wsId
          ? getSearchClient()
              .then((client) => client.searchWorkspaceFiles({ workspaceId: wsId, query }))
              .catch((error: unknown) => {
                log.warn('Failed to search file mentions', { error });
                return [];
              })
          : Promise.resolve([]);
        const [files, issueResult] = await Promise.all([fileSearch, issueSearch]);

        const pinnedIssueItems: MentionItem[] = [];
        const searchedIssueItems: MentionItem[] = [];
        const seenIssueIds = new Set<string>();
        if (pinnedIssue) {
          pinnedIssueItems.push(pinnedIssue);
          seenIssueIds.add(pinnedIssue.id);
        }
        if (issueResult?.success) {
          for (const issue of issueResult.data) {
            const item = toIssueMentionItem(issue);
            if (seenIssueIds.has(item.id)) continue;
            seenIssueIds.add(item.id);
            searchedIssueItems.push(item);
          }
        } else if (issueResult && !issueResult.success) {
          log.warn('Failed to search issue mentions', {
            provider: issueProvider,
            error: issueResult.error,
          });
        }

// [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json
        const fileItems = files.map((f) => ({
          id: f.relativePath,
          label: f.relativePath,
          name: f.filename,
          kind: 'file' as const,
          description: f.relativePath,
        }));

        const draftCommentCount = draftComments?.count ?? 0;
        const commentItems: MentionItem[] =
          draftCommentCount > 0 &&
          diffCommentsMention.name.toLowerCase().includes(query.trim().toLowerCase())
            ? [
                {
                  ...diffCommentsMention,
                  description:
                    draftCommentCount === 1
                      ? '1 pending comment'
                      : `${draftCommentCount} pending comments`,
                  icon: <MessageSquare size={13} />,
                },
              ]
            : [];

// [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json
        return [
          ...expertItems,
          ...commentItems,
          ...pinnedIssueItems,
          ...fileItems,
          ...searchedIssueItems,
        ];
      },
    };
  }, [
    curProviderId,
    workspaceId,
    linkedIssue,
    issueProvider,
    draftComments,
    store.projectId,
    store.taskId,
    store.conversationId,
    issueProviderContext.projectPath,
    issueProviderContext.repositoryUrl,
  ]);

  // Display-only (the selector is locked): static registry metadata, no host needed.
  const { data: agents } = useAgentMetadata();
  const agentOptions = useMemo<ComposerAgentOption[]>(
    () =>
      (agents ?? []).map((a) => ({
        id: a.id,
        name: a.name,
        icon: <AgentIcon id={a.id} size={14} className="rounded-sm" />,
      })),
    [agents]
  );

  const providerId = curProviderId || null;
  const providerOptions = store.providerOptions;
  const { settings } = useProviderSettings(
    providerOptions === undefined && providerId
      ? {
          host: formatHostRef(hostRefFromConnectionId(getProjectSshConnectionId(store.projectId))),
          providerId,
        }
      : null
  );
  const composerOptions =
    providerOptions ?? selectCachedProviderOptions(settings.catalogs, store.configuredOptions);
  const renderMentionIcon = useCallback(({ id, kind }: { id: string; kind: string }) => {
    if (id === diffCommentsMention.id) return <MessageSquare size={12} />;
    if (kind !== 'issue') return null;
    const target = parseIssueMentionToken(id);
    if (!target) return null;
    return <IntegrationIcon provider={target.provider} size={12} />;
  }, []);

  const querySlashItems = useCallback(
    async (query: string): Promise<CommandItem[]> => {
      const normalized = query.trim().toLowerCase();
      const commands = store.commands
        .filter((command) => commandMatchesQuery(command, normalized))
        .map((command) => ({
          ...command,
          section: SLASH_COMMANDS_SECTION,
        }));
      const prompts = promptLibrary
        .filter((prompt) => {
          if (!normalized) return true;
          return [prompt.title, prompt.prompt].some((value) =>
            value.toLowerCase().includes(normalized)
          );
        })
        .map((prompt) => ({
          id: `prompt:${prompt.id}`,
          name: prompt.title,
          label: prompt.title,
          description: promptPreview(prompt.prompt),
          behavior: 'insert-text' as const,
          insertText: prompt.prompt,
          section: SLASH_PROMPTS_SECTION,
        }));
      // [XG-CUSTOM] 专家候选：打 / 列出专家（选中插入 /use <专家名>，agent.py 切换该 session 的专家）。
      // bot 窗列本 bot 子代理，项我窗列主 bot + 通用角色
      const curProviderId =
        conversationRegistry.get(store.taskId)?.conversations.get(store.conversationId)?.data
          .providerId ?? '';
      // [XG-CUSTOM 2026-12-06] R2 改走 durable 后 provider=pd-<bot>；只认 xiangwo- 会让
      //   curBot='' ⇒ 本 bot 专家组整组消失（用户实测：R2 的 / 里只剩「通用专家」）。
      const curBot = curProviderId.startsWith('xiangwo-')
        ? curProviderId.slice('xiangwo-'.length)
        : curProviderId.startsWith('pd-')
          ? curProviderId.slice('pd-'.length)
          : '';
      // [XG-CUSTOM 2026-10-24] 主窗再加「通用专家」（EXPERTS）——原来生成器没发这一段，
      // 导致 registry 里 19 个跨 bot 专家从来没进过 @ 清单。
      // [XG-CUSTOM 2026-10-26] bot='shared' 的共享子代理（Dot）在**两个分支都要有**：
      //   原来 bot 窗只取 bot===curBot、项我窗只取 BOTS+ROLES ⇒ Dot 两个分支都不在。
      const sharedSubs = XIANGWO_SUBAGENTS.filter((e) => e.bot === 'shared');
        // [XG-CUSTOM 2026-11-03] 用户口径：**@ 里只留「能全局干活的」= Dot**。
        //   10 多个大仓 bot / 跨 bot 专家还没做好，先不放出来（免得选了却干不了）。
        //   两个 @ 池子（本处 + 上面 composer 那个）必须一致，漏一处就还会列一堆。
        // [XG-CUSTOM 2026-11-03 修正] 这里是**斜杠 / 的专家候选**，不是 @ —— 上一轮我把它也砍了，现恢复原样。
        // [XG-CUSTOM 2026-11-03] 用户口径：**bot 窗只列「自己名下」的子代理**（+ 共享的 Dot）；
        //   29 个跨 bot 通用专家（XIANGWO_EXPERTS，bot=''）只在**项我主窗**列，别再塞进每个 bot 大仓。
        //   原写法 `...EXPERTS` 无条件拼在每个 bot 窗里 ⇒ 进 sxsj 窗也能看到 babado/通用的一堆。
        // [XG-CUSTOM 2026-11-03 二次] 用户口径：「通用就先用一下也行」⇒ bot 窗**保留通用专家**，
        //   但**分组显示**：本 bot / 通用 / 共享（Dot），不再糊成一坨（原来全塞一个「专家」组）。
        const expertPool = curBot
          ? [
              ...XIANGWO_SUBAGENTS.filter((e) => e.bot === curBot),
              ...sharedSubs,
              ...XIANGWO_EXPERTS,
              ...XIANGWO_ROLES,
            ]
          : [...XIANGWO_BOTS, ...XIANGWO_ROLES, ...sharedSubs, ...XIANGWO_EXPERTS];
      const experts = expertPool
        .filter(
          (e) => !normalized || e.name.toLowerCase().includes(normalized) || e.id.includes(normalized)
        )
        .map((e) => ({
          id: `use:${e.id}`,
          name: `use ${e.name}`,
          label: e.name,
          description: `切换到专家「${e.name}」`,
          behavior: 'insert-text' as const,
          insertText: `/use ${e.name} `,
          // [XG-CUSTOM 2026-11-03] 分组：共享(Dot) / 本 bot / 通用 —— 让「谁是通用的」一眼可见
          section:
            e.bot === 'shared' ? '共享（Dot）' : curBot && e.bot === curBot ? '本 bot 专家' : '通用专家',
        }));
      return [...experts, ...commands, ...prompts];
    },
    [store, promptLibrary]
  );

  const a = store.affordances;
  const permissionRequest = toComposerPermission(store.permissionQueue[0]);

  return createPortal(
    <>
      <input ref={fileInputRef} type="file" multiple hidden onChange={handleFileInputChange} />
{/* [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json */}
      {disabledReason && (
        <div
          className="mx-3 mb-1 rounded-md border bg-background/95 px-2 py-1 text-center text-xs text-foreground-muted"
          tabIndex={0}
          role="note"
        >
          {disabledReason}
        </div>
      )}
      {!disabledReason && store.loadError && (
        <div className="border-destructive/30 bg-destructive/5 mx-3 mb-1 flex items-center justify-between gap-2 rounded-md border px-2 py-1 text-xs">
          <span className="truncate text-foreground-muted">{store.loadError.message}</span>
          <Button
            variant="secondary"
            size="sm"
            disabled={store.historyLoading}
            onClick={() => store.retry()}
          >
            Retry
          </Button>
          {store.loadError.kind === 'session_not_found' && (
            <Button
              variant="secondary"
              size="sm"
              disabled={store.historyLoading}
              onClick={() => store.retry({ mode: 'fresh' })}
            >
              Start fresh session
            </Button>
          )}
        </div>
      )}
      <div inert={disabledReason ? true : undefined}>
        <ChatComposer
          model={store.composerModel}
          isWorking={a.isWorking}
          canSubmit={a.canSubmit}
          onSubmit={handleSubmit}
          onInputChange={(text) => store.setDraftText(text)}
          onSubmitWhileWorking={store.liveActionsEnabled ? handleSubmit : undefined}
          onStop={a.canCancel ? handleStop : undefined}
          permissionRequest={permissionRequest}
          permissionQueueCount={store.permissionQueue.length}
          onResolvePermission={handleResolvePermission}
          queuedPrompts={store.queuedPrompts}
          onEditQueuedPrompt={(id, text) => store.editQueuedPrompt(id, text)}
          onDeleteQueuedPrompt={(id) => store.deleteQueuedPrompt(id)}
          onReorderQueuedPrompts={(ids) => store.reorderQueuedPrompts(ids)}
          onSendQueuedPromptNow={handleSendQueuedPromptNow}
          editorApiRef={editorApiRef}
          {...providerComposerOptions(
            composerOptions,
            store.configuredOptions,
            (id, value) => store.setOption(id, value),
            store.canSetOptions,
            providerOptions !== undefined
          )}
          mcpServers={store.mcpServers}
          agentOptions={agentOptions}
          selectedAgent={providerId ?? undefined}
          agentLocked
          onAgentChange={() => {}}
          contextUsage={
            store.usage
              ? {
                  used: store.usage.contextUsed,
                  size: store.usage.contextSize,
                  cost: store.usage.cost,
                }
              : null
          }
          mentionProvider={mentionProvider}
          renderMentionIcon={renderMentionIcon}
          queryCommands={querySlashItems}
          attachments={attachments}
          onAttachmentsChange={handleAttachmentsChange}
          onAttach={handleAttach}
          onImageFilesDropped={(files) => void addImageFiles(files)}
          onFilesDropped={addFileMentions}
          onViewImage={(att) => onViewerOpen(att.previewUrl, att.name)}
        />
        {/* [XG-CUSTOM] 交接横条暂时关闭（用户要求 2026-09-22，聊天窗下方不显示） */}
        {/* <ExpertHandoffBar bot="" session="" /> */}
      </div>
    </>,
    composerSlot
  );
});

// ── AcpChatPanel ──────────────────────────────────────────────────────────────
//
// One persistent ChatTranscript is mounted for the lifetime of this panel.
// When the active conversation changes, props.state identity changes, which
// triggers ChatTranscript's setModel effect — the Solid view swaps ChatState
// in-place without dispose/recreate, preserving per-conversation scroll.
//
// The composer subtree is keyed by conversationId; each store retains its own
// editor model while only the active conversation has a mounted editor view.

// [XG-CUSTOM 2026-10-27] Dot 卡的**两个入口**：
//   ① 点蓝字（📇 已落卡链接）⇒ 弹原生 modal
//   ② 说「退出 / 结束」把 Dot 交回去时 ⇒ **自动**弹最近那张卡的同一个原生 modal（用户口径）
//   弹窗外壳走 emdash 原生弹窗机制（modalCatalog + ModalRenderer），「看全文」走原生 openFileInTaskEditor。
// [XG-CUSTOM 2026-11-03] 卡落点从 `知识交换中心/` 扩到 `bots/<bot>/cards/`（卡跟窗口走后的新落点）。
// [XG 2026-11-23] 知识交换中心已删除，卡统一落在 `共享维基中心/📡 inbox/<bot>/`；旧串保留兼容历史文本。
const XG_CARD_PATH_RE = /(?:共享维基中心|知识交换中心|bots)\/[^\s"'`)\]>]+\.md/;
const XG_CARD_PATH_TAIL_RE = /(?:共享维基中心|知识交换中心|bots)\/.*\.md$/i;
const XG_DOT_EXIT_ACK_RE = /Dot 先退开/;

export const AcpChatPanel = observer(function AcpChatPanel() {
  const { navigate } = useNavigate();
  const { pane } = usePaneContext();

  const activeTab = pane.resolvedTabs.find((t) => t.isActive && t.kind === 'acp-chat');
  const store = activeTab ? (activeTab.resource as AcpChatTabResource).store : null;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<ChatView | null>(null);
  const [composerSlot, setComposerSlot] = useState<HTMLElement | null>(null);
  const [heroSlot, setHeroSlot] = useState<HTMLElement | null>(null);
  const [overlaySlot, setOverlaySlot] = useState<HTMLElement | null>(null);
  const [viewer, setViewer] = useState<{ src?: string; alt?: string } | null>(null);
  const [mermaidViewer, setMermaidViewer] = useState<{ svg: string | null } | null>(null);

  // [XG-CUSTOM 2026-10-27] 卡片蓝字入口：拦「知识交换中心/**/*.md」⇒ 开**原生弹窗**（catalog + ModalRenderer）。
  //   ⚠️ 弹窗里的「看全文」走 emdash **原生** `openFileInTaskEditor`（右侧编辑器渲染 Markdown），
  //   所以"看文件"这件事仍然是原生的；这里只**多给一层动作选择**（并入本轮 / 关闭）。
  const handleCardLinkClick = useCallback((e: React.MouseEvent) => {
    const el = (e.target as HTMLElement | null)?.closest?.('a');
    if (!el) return;
    const raw = el.getAttribute('href') ?? '';
    const path = decodeURI(raw).replace(/^[a-z]+:\/\//i, '');
    if (!XG_CARD_PATH_TAIL_RE.test(path)) return;
    e.preventDefault();
    e.stopPropagation();
    lastCardPathRef.current = path;   // 供「说退出时自动弹」复用
    void openModal('xgCardModal', {
      path,
      onOpenFile: (p: string) => {
        if (store) void openFileInTaskEditor(store.projectId, store.taskId, p);
      },
      onMerge: (p: string) => store?.submitPrompt(`并入 ${p}`, []),
    });
  }, [store]);

  // [XG-CUSTOM 2026-10-27] 记住「最近一张 Dot 卡」的路径；说退出/结束时把它弹出来（原生 modal）。
  const lastCardPathRef = useRef<string | null>(null);
  const exitCardHandledRef = useRef<string | null>(null);
  useEffect(() => {
    if (!store) return;
    const openCardModal = (path: string) => {
      void openModal('xgCardModal', {
        path,
        onOpenFile: (q: string) => {
          if (store) void openFileInTaskEditor(store.projectId, store.taskId, q);
        },
        onMerge: (q: string) => store?.submitPrompt(`并入 ${q}`, []),
      });
    };
    const dispose = reaction(
      () => store.messageCount,
      () => {
        const transcript = store.chatState.transcript;
        const turns = [...transcript.state.displayTurns].reverse();
        const active = transcript.state.activeTurnSnapshot;
        if (active) turns.unshift(active);
        let text: string | null = null;
        for (const turn of turns) {
          for (const item of [...turn.items].reverse()) {
            if (item.kind === 'message' && item.role === 'assistant') {
              text = item.text;
              break;
            }
          }
          if (text !== null) break;
        }
        if (!text) return;
        const hit = text.match(XG_CARD_PATH_RE);
        if (hit) lastCardPathRef.current = hit[0];
        // 退出确认（agent 侧固定回这句）⇒ 自动弹最近那张卡；同一张只弹一次
        if (XG_DOT_EXIT_ACK_RE.test(text)) {
          const path = lastCardPathRef.current;
          if (!path || exitCardHandledRef.current === path) return;
          exitCardHandledRef.current = path;
          openCardModal(path);
        }
      }
    );
    return () => dispose();
  }, [store]);

  const placementConversationRef = useRef<string | null>(null);
  const placementWasEmptyRef = useRef<boolean | null>(null);
  // True while the scroll viewport is at the tail. Defaults to true so the
  // button does not flash on mount before the first frame fires.
  const [atBottom, setAtBottom] = useState(true);

  const handleReady = useCallback((view: ChatView) => {
    viewRef.current = view;
    setComposerSlot(view.composerSlot);
    setHeroSlot(view.heroSlot);
    setOverlaySlot(view.contentOverlay);
  }, []);

  const isConversationEmpty = useObserver(() => store?.isEmpty ?? false);
  const activeConversationId = store?.conversationId ?? null;

  useEffect(() => {
    if (!store || !viewRef.current) return;
    const sameConversation = placementConversationRef.current === store.conversationId;
    const wasEmpty = placementWasEmptyRef.current === true;
    const placement = isConversationEmpty ? 'center' : 'bottom';
    viewRef.current.setComposerPlacement(placement, {
      animate: sameConversation && wasEmpty && !isConversationEmpty,
    });
    placementConversationRef.current = store.conversationId;
    placementWasEmptyRef.current = isConversationEmpty;
  }, [store, activeConversationId, isConversationEmpty, composerSlot]);

  // Bind/unbind the view handle to the active store so the store can call
  // scrollToItem on submit. Only the active store holds the handle.
  useEffect(() => {
    if (!store) return;
    store.bindView(viewRef.current);
    return () => {
      store.bindView(null);
    };
  }, [store]);

  // State-driven notification clearing: mark the active conversation as seen
  // immediately when the panel is showing it. This covers the split-pane case
  // where the same tab stays active and onActivate() does not re-fire.
  const conversationStore = useObserver(() =>
    store
      ? conversationRegistry.get(store.taskId)?.conversations.get(store.conversationId)
      : undefined
  );
  const conversationSeen = conversationStore?.seen;
  const connectionId = useObserver(() =>
    store ? getProjectSshConnectionId(store.projectId) : undefined
  );
  const host = useMemo(() => hostRefFromConnectionId(connectionId), [connectionId]);
  const { data: agents } = useAgents(host);
  const providerId = conversationStore?.data.providerId ?? null;
  const agent = agents?.find((candidate) => candidate.id === providerId) ?? null;
  const cliAuthMethod =
    agent?.capabilities.auth.kind === 'supported'
      ? agent.capabilities.auth.methods.find((method) => method.kind === 'cli-login')
      : undefined;

  const openSignInModal = useCallback(() => {
    if (!providerId || !cliAuthMethod || !store) return;
    void openModal('agentSignInModal', {
      providerId,
      methodId: cliAuthMethod.id,
      providerName: agent?.name ?? providerId,
      host,
    }).then((outcome) => {
      if (outcome.success) {
        if (store.loadError?.kind === 'auth_required') store.retry();
      }
    });
  }, [agent?.name, cliAuthMethod, host, providerId, store]);

  useEffect(() => {
    if (conversationStore && !conversationStore.seen) {
      conversationStore.markSeen();
    }
  }, [conversationStore, conversationSeen]);

  // [XG-CUSTOM] 专家交接平台：检测 agent 回复里的【HANDOFF_TOPICS】标记 → 弹「专家交接」弹窗（原生 modal）。
  // 去重：同一段标记只弹一次（流式渲染 messageCount 会多次触发）。
  const handoffHandledRef = useRef<string | null>(null);
  useEffect(() => {
    if (!store) return;
    const dispose = reaction(
      () => store.messageCount,
      () => {
        const transcript = store.chatState.transcript;
        const turns = [...transcript.state.displayTurns].reverse();
        const active = transcript.state.activeTurnSnapshot;
        if (active) turns.unshift(active);
        let text: string | null = null;
        for (const turn of turns) {
          for (const item of [...turn.items].reverse()) {
            if (item.kind === 'message' && item.role === 'assistant') {
              text = item.text;
              break;
            }
          }
          if (text !== null) break;
        }
        if (!text) return;
        const m = text.match(/【HANDOFF_TOPICS】([\s\S]*?)【\/HANDOFF_TOPICS】/);
        if (!m) return;
        const raw = m[1];
        if (handoffHandledRef.current === raw) return;
        handoffHandledRef.current = raw;
        try {
          const topics = JSON.parse(raw) as ExpertHandoffTopic[];
          if (Array.isArray(topics) && topics.length > 0) {
            void openModal('expertHandoffModal', { topics });
          }
        } catch {
          /* 解析失败忽略 */
        }
      },
      { fireImmediately: false }
    );
    return () => dispose();
  }, [store]);

  useEffect(() => {
    if (!store) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      const root = rootRef.current;
      if (!root || !eventComposedPathContains(event, root)) return;

      const commandId = chatViewCommandForShortcut(event);
      if (!commandId) return;
      if (!executeChatViewCommand(viewRef.current, commandId)) return;

      event.preventDefault();
      event.stopPropagation();
    };

    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', handleKeyDown, { capture: true });
    };
  }, [store]);

  const handleViewerOpen = useCallback((src?: string, alt?: string) => {
    setViewer({ src, alt });
  }, []);

  const transcriptCommands = useMemo<ChatCommands>(() => {
    // [XG-CUSTOM 2026-10-16] 只用 `classifyLink`（见上方 import 注释）。**刻意不动**
    //   `onOpenFile` / `onClickMention`：它们各有本 fork 的既有实现，一起换成
    //   `fileCommands.*` 会把本次修复从"2 行"扩成"改行为"（后者有回归风险）。
    const fileCommands = store
      ? createTranscriptFileCommands({ projectId: store.projectId, taskId: store.taskId })
      : null;
    return {
      // [XG-CUSTOM 2026-12-04] 消息尾的分叉按钮：v1 从当前会话末分叉（锚点后续接 durable fork(at)）
      onForkMessage: () => {
        if (!store) return;
        void forkConversationInTask(store.projectId, store.taskId, store.conversationId);
      },
      // [XG-CUSTOM 2026-12-20] 检查点行按钮：把 /diff /undo /restore 预览送回当前会话；
      //   [XG-CUSTOM 2026-12-17] P12：确认/取消只翻成 /undo --yes|--no，仍由 PD 二次确认才动盘。
      onCheckpointAction: (arg) => {
        if (!store || !arg.checkpointId) return;
        store.submitPrompt(checkpointActionCommand(arg.action, arg.checkpointId), []);
      },
      onViewImage: (arg) => {
        if (arg.attachment.dataUrl || !store) {
          handleViewerOpen(arg.attachment.dataUrl, arg.attachment.name);
          return;
        }
        void resolveAttachmentDataUrl(store, arg.attachment.id).then((src) =>
          handleViewerOpen(src ?? undefined, arg.attachment.name)
        );
      },
      resolveAttachment: (attachment) =>
        store ? resolveAttachmentDataUrl(store, attachment.id) : Promise.resolve(null),
      onViewMermaid: (arg) => {
        setMermaidViewer({
          svg: store?.chatContext.sharedCaches.renderMermaid(arg.chart) ?? null,
        });
      },
      onOpenFile: (arg) => {
        if (!store) return;
        const open = arg.source === 'diff' ? openFileInAdjacentPane : openFileInTaskEditor;
        void open(store.projectId, store.taskId, arg.path);
      },
      // [XG-CUSTOM 2026-12-20] MCP App 行点击 → 打开 emdash mcpApp 视图（sandbox iframe，走 8900 /v1/dot/mcp-app）
      onOpenMcpApp: (arg) => {
        navigate(mcpAppViewDef({ app: arg.appId }));
      },
      onDownloadFile: (arg) => {
        if (!store) return;
        void downloadFileInTask(store.projectId, store.taskId, arg.path, arg.name).catch((error: unknown) => {
          console.error('[downloadFileInTask] failed', error);
        });
      },

      // [XG-CUSTOM 2026-10-16] 把「链接是不是本地文件路径」的判定交回 chat-ui：
      //   判成 workspace-file 就由 chat-ui 拦下、交给编辑器，**不再走 `<a target="_blank">`**。
      classifyLink: fileCommands?.classifyLink,
      onClickMention: (arg: Parameters<NonNullable<ChatCommands['onClickMention']>>[0]) => {
        if (!store) return;
        if (arg.kind === 'file') {
          void openFileInTaskEditor(store.projectId, store.taskId, arg.id);
          return;
        }
        if (arg.kind === 'issue') {
          const target = parseIssueMentionToken(arg.id);
          if (!target) return;
          const source = resolveIssueMentionSource(
            target,
            getRegisteredTaskData(store.projectId, store.taskId)?.linkedIssue
          );
          if (!source) return;
          void getIssuesClient()
            .then((client) =>
              client.getIssueContext({
                provider: target.provider,
                options: {
                  identifier: source.identifier,
                  accountId: source.accountId,
                  issueUrl: source.issueUrl,
                  projectId: store.projectId,
                },
              })
            )
            .then((result) => {
              if (result.success && result.data.url) {
                void openExternal(result.data.url);
              }
            });
        }
      },
    };
  }, [store, handleViewerOpen]);

  if (!store) return null;

  const unavailableWithoutTranscript =
    store.loadError?.kind === 'unavailable' && store.messageCount === 0;
  const showBlockingOverlay =
    store.historyLoading ||
    (store.loadError !== null && store.loadError.kind !== 'unavailable') ||
    unavailableWithoutTranscript;
  const showComposer =
    !store.historyLoading && (store.loadError === null || store.loadError.kind === 'unavailable');
  const showHero = showComposer && store.isEmpty && store.loadError === null;

  return (
    <div
      ref={rootRef}
      onClickCapture={handleCardLinkClick}
      className="surface-paper relative h-full overflow-hidden bg-(--em-surface)"
    >
      {/* [XG-CUSTOM] 💬 侧边聊天浮窗按钮已删除：已改为启动常驻的项我球，见 main/host/xiangwo-orb.ts */}
      <ChatTranscript
        context={store.chatContext}
        state={store.chatState}
        composer="slot"
        composerPlacement={store.isEmpty ? 'center' : 'bottom'}
        contentOverlay
        stickToBottom
        pinUserMessages
        onReady={handleReady}
        commands={transcriptCommands}
        onAtBottomChange={setAtBottom}
        style={{ position: 'absolute', inset: 0 }}
      />

      {/* Authentication errors own the content area so sign-in remains accessible even after
          attachment. Otherwise, show the composer as soon as history is known. */}
      {overlaySlot &&
        showBlockingOverlay &&
        createPortal(
          <div
            // The library-owned overlay slot is pointer-events: none by design;
            // opt back in so the Sign in / Retry buttons are clickable.
            className={`pointer-events-auto absolute inset-0 flex items-center justify-center text-sm text-foreground-muted ${
              showBlockingOverlay ? 'bg-(--em-surface)' : ''
            }`}
            aria-live="polite"
          >
            {store.loadError?.kind === 'unavailable' ? (
              <div className="flex max-w-md flex-col items-center gap-2 px-6 text-center">
{/* [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json */}
                <span className="text-foreground">聊天不可用</span>
                <span className="text-xs text-foreground-muted">{store.loadError.message}</span>
              </div>
            ) : store.loadError !== null ? (
              store.loadError.kind === 'auth_required' ? (
                <div className="flex max-w-md flex-col items-center gap-2 px-6 text-center">
                  <span className="text-foreground">
{/* [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json */}
                    {agent?.name ?? '此 agent'} 需要你登录。
                  </span>
                  <span className="text-xs text-foreground-muted">
                    {cliAuthMethod?.description ?? store.loadError.message}
                  </span>
                  <div className="mt-1 flex gap-2">
                    {cliAuthMethod && (
                      <Button variant="primary" size="sm" onClick={openSignInModal}>
                        Sign in
                      </Button>
                    )}
                    <Button variant="secondary" size="sm" onClick={() => store.retry()}>
                      Retry
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex max-w-md flex-col items-center gap-2 px-6 text-center">
                  <span className="text-foreground">{t('failed_to_load_chat')}</span>
                  <span className="text-xs text-foreground-muted">{store.loadError.message}</span>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="mt-1"
                    onClick={() => store.retry()}
                  >
                    Retry
                  </Button>
                  {store.loadError.kind === 'session_not_found' && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => store.retry({ mode: 'fresh' })}
                    >
                      Start fresh session
                    </Button>
                  )}
                </div>
              )
            ) : (
              'Loading chat...'
            )}
          </div>,
          overlaySlot
        )}

      {showHero &&
        heroSlot &&
        createPortal(
          <div className="px-4 text-center">
            <h1 className="text-2xl tracking-tight text-foreground">{t('what_are_we_building_today')}</h1>
          </div>,
          heroSlot
        )}

      {showComposer && composerSlot && (
        <ComposerForStore
          key={store.conversationId}
          store={store}
          composerSlot={composerSlot}
          onViewerOpen={handleViewerOpen}
        />
      )}

      {showComposer &&
        composerSlot &&
        !atBottom &&
        createPortal(
          <div className="pointer-events-none absolute inset-x-0 bottom-full mb-2 flex justify-center">
            <Button
              variant="secondary"
              icon
              aria-label={'滚动到底部' /* [XG-CUSTOM 2026-10-05] 中文化：滚动到底部 */}
              onClick={() => viewRef.current?.scrollToBottom({ behavior: 'smooth' })}
              className="pointer-events-auto rounded-full shadow-md"
            >
              <ArrowDown />
            </Button>
          </div>,
          composerSlot
        )}

      <ImageViewerDialog
        open={!!viewer}
        onOpenChange={(open) => {
          if (!open) setViewer(null);
        }}
        src={viewer?.src}
        alt={viewer?.alt}
      />
      <MermaidViewerDialog
        open={!!mermaidViewer}
        onOpenChange={(open) => {
          if (!open) setMermaidViewer(null);
        }}
        svg={mermaidViewer?.svg ?? null}
      />
    </div>
  );
});

function eventComposedPathContains(event: Event, element: HTMLElement): boolean {
  if (event.composedPath().includes(element)) return true;
  return event.target instanceof Node && element.contains(event.target);
}
