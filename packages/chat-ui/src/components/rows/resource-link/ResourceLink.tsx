/**
 * ResourceLink — single-line renderer for ChatResourceLink rows.
 *
 * Layout (fixed single-line row, no background):
 *   [resource || fileIcon] title path
 *
 * The icon is the file-type devicon when resolvable, else a generic resource
 * glyph. Title and path sit inline; the path keeps the muted secondary styling.
 *
 * Click: workspace-file targets open in the editor via onOpenFile.
 *        external targets follow the URI in a new tab.
 *        opaque targets do nothing (URI is shown for copy).
 *
 * Outer geometry (height) is applied by resource-link.def.tsx Render.
 */

import { useCommands } from '@components/contexts/CommandsContext';
import { GenericFileIcon, IconError } from '@components/primitives/icons';
import { resolveFileIconClass } from '@lib/file-icons';
import { Show } from 'solid-js';
import type { ChatResourceLink, ResourceTarget } from '@/model';
import {
  iconWrap,
  pathText,
  rowClickable,
  rowStatic,
  sizeText,
  titleText,
} from './resource-link.css';
import { vars } from '@styles/theme.css';

// ── Secondary label ─────────────────────────────────────────────────────────

function secondaryLabel(uri: string, target: ResourceTarget): string {
  if (target.kind === 'workspace-file') {
    return target.path;
  }
  if (target.kind === 'external') {
    try {
      return new URL(target.url).hostname;
    } catch {
      return target.url;
    }
  }
  if (target.kind === 'mcp-app') {
    return 'MCP App · ' + target.appId;
  }
  // opaque: show the scheme or the raw uri, capped
  const colon = uri.indexOf(':');
  return colon > 0 ? uri.slice(0, colon + 1) + '//' + '…' : uri;
}

// ── Size formatting ─────────────────────────────────────────────────────────

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ── Component ────────────────────────────────────────────────────────────────

export type ResourceLinkProps = {
  item: ChatResourceLink;
};

export function ResourceLink(props: ResourceLinkProps) {
  const commands = useCommands();

  // [XG-CUSTOM 2026-10-10] `target` is resolved by the desktop enrichment transform and stays
  // **optional** on the wire schema (the ACP runtime cannot know how this client addresses a
  // URI). A feed path that forgets to enrich must therefore degrade to an inert row: reading
  // `item.target.kind` directly would throw and take the whole row (and its panel) down.
  const resolvedTarget = () => props.item.target ?? ({ kind: 'opaque' } as const);

  const displayName = () => props.item.title ?? props.item.name;
  const iconName = () => {
    const name = props.item.name;
    return resolveFileIconClass(name) ?? null;
  };
// [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json
  const secondary = () => secondaryLabel(props.item.uri, resolvedTarget());
  const isClickable = () => resolvedTarget().kind !== 'opaque';

  const handleClick = () => {
// [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json
    const target = resolvedTarget();
    if (target.kind === 'workspace-file') {
      commands().onOpenFile?.({
        path: target.path,
        itemId: props.item.id,
        source: 'resource-link',
      });
    } else if (target.kind === 'external') {
      window.open(target.url, '_blank', 'noopener,noreferrer');
    } else if (target.kind === 'mcp-app') {
      commands().onOpenMcpApp?.({ appId: target.appId, itemId: props.item.id });
    }
  };

  // [XG-CUSTOM 2026-12-20] bot 发来的文件行：除"点开预览"外加显式「下载到本机」按钮。
  const canDownload = () =>
    resolvedTarget().kind === 'workspace-file' && Boolean(commands().onDownloadFile);
  const handleDownload = (e: MouseEvent) => {
    e.stopPropagation();
    const target = resolvedTarget();
    if (target.kind !== 'workspace-file') return;
    commands().onDownloadFile?.({
      path: target.path,
      name: props.item.name ?? props.item.title,
      itemId: props.item.id,
      source: 'resource-link',
    });
  };

  return (
    <div
      class={isClickable() ? rowClickable : rowStatic}
      style={{ height: '100%' }}
      onClick={isClickable() ? handleClick : undefined}
      role={isClickable() ? 'button' : undefined}
    >
      <div class={iconWrap}>
        <Show when={iconName()} fallback={<GenericFileIcon />}>
          <span class={iconName()!} />
        </Show>
      </div>
      <span class={titleText}>{displayName()}</span>
      <span class={pathText}>{secondary()}</span>
      <Show when={canDownload()}>
        <button
          type="button"
          title="下载到本机"
          aria-label="下载到本机"
          onClick={handleDownload}
          style={{
            'flex-shrink': '0',
            'margin-left': 'auto',
            background: 'transparent',
            border: '1px solid rgba(128,128,128,0.45)',
            'border-radius': '6px',
            color: 'inherit',
            cursor: 'pointer',
            'font-size': '0.72rem',
            'line-height': '1.2',
            padding: '2px 7px',
          }}
        >下载</button>
      </Show>
      <Show when={props.item.size !== undefined}>
        <span class={sizeText}>{formatSize(props.item.size!)}</span>
      </Show>
      <Show when={props.item.status === 'error'}>
        <span
          style={{ display: 'inline-flex', 'vertical-align': 'middle', color: vars.fgError }}
          title={props.item.error ?? 'Failed'}
          aria-label="error"
        >
          <IconError />
        </span>
      </Show>
    </div>
  );
}
