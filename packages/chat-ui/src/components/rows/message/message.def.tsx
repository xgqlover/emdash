// [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json
import { useCommands } from '@components/contexts/CommandsContext';
import { StreamContext, type StreamAnimation } from '@components/contexts/StreamContext';
import { BlockStackView } from '@components/primitives/BlockStackView';
import { CopyButton } from '@components/primitives/CopyButton';
// [XG-CUSTOM 2026-12-04] 消息尾的分叉按钮（对齐 dsh 的 TurnTail 分支图标）
import { IconFork } from '@components/primitives/icons/IconFork';
import { copyButtonInline } from '@components/primitives/copy-button.css';
import type { StackLayout } from '@core/compose';
import type { MeasureCtx, Measured, RenderCtx } from '@core/define';
import { layoutBlockStack } from '@core/layout/block-stack';
import type { Block } from '@core/markdown/document';
import { blockPlainText } from '@core/markdown/plain-text';
import type { SegmentCtx } from '@core/units';
import { defineUnit } from '@core/units';
import { pxTokens } from '@styles/px-tokens';
import { assignInlineVars } from '@vanilla-extract/dynamic';
// [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json
import { Show, For, createMemo, createSignal } from 'solid-js';
import type { ChatMessage, ChatMessageImage } from '@/model';
import { hostOf, parseXiangwoImagesBlock, parseXiangwoAskBlock, parseXiangwoRunBlock,
} from '@emdash/shared';
import {
  assistantImageDataUrl,
  assistantImageGridHeight,
  assistantImageTarget,
  buildAssistantImages,
  splitAssistantImageMeta,
} from './assistant-images';
import { attachStripHeight, type MessageVars, userInnerWidth } from './metrics';
import { UserMessageCard } from './UserMessageCard';
import { AssistantAsk } from './assistant-ask';
import { AssistantRun } from './assistant-run';
// [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json
import {
  imageBadge,
  imageCaption,
  imageCell,
  imageCellClickable,
  imageGrid,
  imageThumb,
} from './assistant-images.css';
import {
  assistantOuter,
  assistantRoot,
  assistantVars,
  footerRow,
  footerTime,
  messageText,
  srOnly,
} from './message.css';

export function messageFromItem(item: ChatMessage, ctx: SegmentCtx): ChatMessage {
  // [XG-CUSTOM 2026-10-09] Assistant images (项我 bridge): the `[XG-IMG-META]` marker
  // always arrives in the message text (its own chunk) while the base64 image
  // blocks ride along as `images`. Strip the marker and pair both here, so every
  // downstream consumer (measure + render) sees plain text plus resolved images.
  // User messages keep the pre-existing attachments path untouched.
  const isAssistant = item.role === 'assistant';
  const parsed = isAssistant
    ? splitAssistantImageMeta(item.text)
    : { text: item.text, meta: [] as ReturnType<typeof splitAssistantImageMeta>['meta'] };
  // [XG-CUSTOM 2026-11-10] 纯文本里也能出图：解析 ```xiangwo-images``` 块，
  // 用 url 直链合成 image 卡（不走 base64），点击仍打开 page。
  const runParsed = isAssistant ? parseXiangwoRunBlock(parsed.text) : { text: parsed.text }
  const askParsed = isAssistant ? parseXiangwoAskBlock(runParsed.text) : { text: runParsed.text }
  const block = isAssistant ? parseXiangwoImagesBlock(askParsed.text) : undefined;
  const blockPayload = block?.images;
  const blockImages: ChatMessageImage[] | undefined =
    blockPayload && blockPayload.images.length
      ? blockPayload.images.map((it, i) => ({
          id: `${item.id}-xgb${i}`,
          mimeType: '',
          data: '',
          url: it.url,
          uri: it.page || it.url,
          caption: it.alt || it.source || '',
          sourceHost: hostOf(it.page || it.url),
        }))
      : undefined;
  const images =
    isAssistant && item.images?.length
      ? buildAssistantImages(item.id, item.images, parsed.meta)
      : blockImages;
  return {
    ...item,
// [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json
    text: block ? block.text : parsed.text,
    streaming: ctx.active && item.role === 'assistant',
    attachments: item.attachments?.map((attachment) => ({
      id: attachment.id,
      name: attachment.name,
    })),
    images,
    ...(askParsed.ask ? { ask: askParsed.ask } : {}),
    ...((runParsed as any).run ? { run: (runParsed as any).run } : {}),
  } as ChatMessage;
}

// ── Measure ───────────────────────────────────────────────────────────────────

export function measureMessage(item: ChatMessage, ctx: MeasureCtx, vars: MessageVars): number {
  const { userCardPadY, cardBorder, collapsedMaxH, expandedMaxH } = vars;
  const blocks = item.streaming
    ? ctx.caches.parseBlocksStreaming(item.id, item.text)
    : ctx.caches.parseBlocks(item.id, item.text);

  if (item.role === 'user') {
    const innerW = userInnerWidth(ctx.width, vars);
    const aH = attachStripHeight(item.attachments?.length ?? 0, innerW, vars);
    if (blocks.length === 0) {
      const fallback = aH + ctx.theme.fonts.body.lineHeight + 2 * userCardPadY + 2 * cardBorder;
      return Math.min(fallback, ctx.expandedId === item.id ? expandedMaxH : collapsedMaxH);
    }
    const innerCtx = { ...ctx, width: innerW };
    const stack = layoutBlockStack(blocks, innerCtx, { isCollapsed: ctx.isCollapsed });
    const contentH = aH + stack.height + 2 * userCardPadY + 2 * cardBorder;
    return Math.min(contentH, ctx.expandedId === item.id ? expandedMaxH : collapsedMaxH);
  }

  // assistant / thought
  const footer = item.role === 'assistant' ? vars.footerH : 0;
  // [XG-CUSTOM 2026-10-09] Agent images render as a grid under the text; empty text
  // with images must NOT reserve a stray text line.
  const imagesH =
    item.role === 'assistant' ? assistantImageGridHeight(item.images?.length ?? 0, ctx.width) : 0;
  if (blocks.length === 0) {
// [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json
    if (imagesH > 0) return imagesH + footer;
    return ctx.theme.fonts.body.lineHeight + footer;
  }
  const stack = layoutBlockStack(blocks, ctx, { isCollapsed: ctx.isCollapsed });
  return stack.height + imagesH + footer;
}

// [XG-CUSTOM 2026-10-09] One agent-sent image card: thumbnail + caption + source badge.
//
// [XG-CUSTOM 2026-10-10] Clicking now uses the **same two open pathways as a
// `resource_link` row** (see rows/resource-link/ResourceLink.tsx) — `http(s)` opens in a
// new tab, a local path opens in the editor via `commands().onOpenFile`. No bespoke
// opening bridge is introduced. Cards with no usable URI are inert (and not clickable).
function AssistantImageContent(props: { image: ChatMessageImage }) {
  const caption = () => props.image.caption ?? '';
  const badge = () => props.image.sourceHost ?? '';
  return (
    <>
      <img
        src={assistantImageDataUrl(props.image)}
        alt={caption()}
        class={imageThumb}
        decoding="async"
      />
      <Show when={caption() !== ''}>
        <span class={imageCaption} title={caption()}>
          {caption()}
        </span>
      </Show>
      <Show when={badge() !== ''}>
        <span class={imageBadge}>{badge()}</span>
      </Show>
    </>
  );
}

function AssistantImageCard(props: { image: ChatMessageImage }) {
  const commands = useCommands();
  // `uri` is the current contract (ACP `ImageContent.uri`); `page` is the legacy marker field.
  const target = () => assistantImageTarget(props.image.uri ?? props.image.page ?? '');

  const open = () => {
    const resolved = target();
    if (resolved.kind === 'external') {
      window.open(resolved.url, '_blank', 'noopener,noreferrer');
      return;
    }
    if (resolved.kind === 'file') {
      commands().onOpenFile?.({
        path: resolved.path,
        itemId: props.image.id ?? '',
        // Reuse the existing 'resource-link' source: the app opens everything except
        // 'diff' in the task editor, so no new command contract is required.
        source: 'resource-link',
      });
    }
  };

  return (
    <Show
      when={target().kind !== 'none'}
      fallback={
        <div class={imageCell}>
          <AssistantImageContent image={props.image} />
        </div>
      }
    >
      <div
        class={`${imageCell} ${imageCellClickable}`}
        role="link"
        tabIndex={0}
        title={props.image.uri ?? props.image.page ?? ''}
        onClick={(e: MouseEvent) => {
          e.stopPropagation();
          open();
        }}
        onKeyDown={(e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            open();
          }
        }}
      >
        <AssistantImageContent image={props.image} />
      </div>
    </Show>
  );
}

function AssistantRender(props: { data: ChatMessage; ctx: RenderCtx; vars: MessageVars }) {
  // [XG-CUSTOM 2026-12-04] 消息尾 fork 按钮要读宿主注入的命令
  const commands = useCommands();
  if ((props.data as any).run) {
    return <AssistantRun run={(props.data as any).run} />;
  }
  if ((props.data as any).ask) {
    return <AssistantAsk ask={(props.data as any).ask} />;
  }
  const mCtx = () => props.ctx.measureCtx?.();

  // One frontier Map per mounted instance — persists across streaming chunks
  // because the <For> in UnitRow keeps this component alive. Shared by ref with
  // StreamContext so Prose.tsx can update it after each render without reactivity.
  //
  // `streaming` and `settledCount` are reactive accessors so Code.tsx effects
  // track the per-block settled transition (fence close or blank-line boundary)
  // and highlight each block exactly once when it crosses that boundary.
  // [XG 2026-12-04] 超长消息默认折叠（AGENTS.md 注入/长输出不再整屏铺开）
  const [expanded, setExpanded] = createSignal(false);
  const isLong = () => !props.data.streaming && String(props.data.text || '').length > 2000;
  const bodyText = () => {
    const t = String(props.data.text || '');
    return isLong() && !expanded() ? t.slice(0, 400) + '\n\n…（长文已折叠，共 ' + t.length + ' 字）' : t;
  };

  const parsed = createMemo(() => {
    const ctx = mCtx();
    if (!ctx) return { blocks: [] as Block[], settledCount: 0 };
    const blocks = props.data.streaming
      ? ctx.caches.parseBlocksStreaming(props.data.id, bodyText())
      : ctx.caches.parseBlocks(props.data.id, bodyText());
    const settledCount = props.data.streaming
      ? ctx.caches.settledBlockCount(props.data.id)
      : blocks.length;
    return { blocks, settledCount };
  });

  const streamAnimation: StreamAnimation = {
    frontier: new Map(),
    streaming: () => props.data.streaming === true,
    settledCount: () => parsed().settledCount,
  };

  const stack = createMemo<Measured<StackLayout> | null>(() => {
    const ctx = mCtx();
    if (!ctx) return null;
    const blocks = parsed().blocks;
    if (blocks.length === 0) return null;
    return layoutBlockStack(blocks, ctx, { isCollapsed: ctx.isCollapsed });
  });

  const totalH = createMemo(() => {
    const ctx = mCtx();
    if (!ctx) return props.data.role === 'assistant' ? props.vars.footerH : 0;
    return measureMessage(props.data, ctx, props.vars);
  });

  const plainText = () => {
    const ctx = mCtx();
    if (!ctx) return props.data.text;
    // Use the same parse path as the renderer so we don't trigger a full reparse
    // during streaming just for the screen-reader text.
    const parse = props.data.streaming ? ctx.caches.parseBlocksStreaming : ctx.caches.parseBlocks;
    return parse(props.data.id, props.data.text).map(blockPlainText).join('\n\n');
  };

  const role = () =>
    (props.data.role === 'thought' ? 'thought' : 'assistant') as 'thought' | 'assistant';

  return (
    <div
      class={`${assistantOuter} ${messageText({ role: role() })} ${assistantRoot}`}
      style={assignInlineVars(assistantVars, pxTokens({ height: totalH() }))}
    >
      <div class={srOnly}>{plainText()}</div>
      <StreamContext.Provider value={props.data.streaming ? streamAnimation : null}>
        <Show when={stack()}>{(s) => <BlockStackView node={s()} />}</Show>
      </StreamContext.Provider>
      {/* [XG-CUSTOM 2026-10-09] Agent images, rendered under the text in send order. */}
      <Show when={props.data.images?.length}>
        <div class={imageGrid}>
          <For each={props.data.images}>{(image) => <AssistantImageCard image={image} />}</For>
        </div>
      </Show>
      <Show when={props.data.role === 'assistant'}>
        <div
          class={footerRow}
          style={{ height: `${props.vars.footerH}px` }}
          aria-hidden={props.data.streaming ? 'true' : undefined}
        >
          <Show when={!props.data.streaming && props.data.at}>
            {/*
              [XG-CUSTOM 2026-10-28] 每条消息的时间（本地 HH:MM）。
              来源 ACP `_meta.xg.ts`（项我 桥每条 chunk 都带）→ decode → item-fold → ChatMessage.at；
              没有 `at` 的 agent 不显示，**不拿"收到时间"冒充"发出时间"**。
            */}
            <time
              class={footerTime}
              dateTime={new Date(props.data.at as number).toISOString()}
              title={new Date(props.data.at as number).toLocaleString()}
            >
              {new Date(props.data.at as number).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
              })}
            </time>
          </Show>
          <Show when={!props.data.streaming}>
            <CopyButton text={props.data.text} variant="inline" label="Copy message" />
          </Show>
          <Show when={isLong()}>
            <button type="button" class={copyButtonInline} onClick={() => setExpanded(!expanded())}>
              {expanded() ? '收起' : `展开全文 · ${String(props.data.text).length} 字`}
            </button>
          </Show>
          <Show when={!props.data.streaming && commands().onForkMessage}>
            <button
              type="button"
              class={copyButtonInline}
              aria-label="Fork from here"
              title="Fork from here"
              onClick={() =>
                commands().onForkMessage?.({ itemId: props.data.id, role: props.data.role })
              }
            >
              <IconFork />
              <span>Fork</span>
            </button>
          </Show>
        </div>
      </Show>
    </div>
  );
}

// ── MessageUnitRender ─────────────────────────────────────────────────────────

function MessageUnitRender(props: { data: ChatMessage; ctx: RenderCtx; vars: MessageVars }) {
  if (props.data.role === 'user') {
    return <UserMessageCard data={props.data} ctx={props.ctx} vars={props.vars} />;
  }
  return <AssistantRender data={props.data} ctx={props.ctx} vars={props.vars} />;
}

// ── UnitDef ───────────────────────────────────────────────────────────────────

export const messageUnitDef = defineUnit<ChatMessage, MessageVars>({
  kind: 'message',
  margin: { top: 8, bottom: 8 },
  vars: {
    cardBorder: 1,
    collapsedMaxH: 120,
    expandedMaxH: 360,
    userCardPadX: 16,
    userCardPadY: 16,
    attachThumb: 32,
    attachGap: 8,
    footerH: 24,
  },

  estimate(item, ctx, vars): number {
    if (item.role === 'user') {
      const innerW = userInnerWidth(ctx.width, vars);
      const lines = Math.max(1, Math.ceil(item.text.length / 60));
      const aH = attachStripHeight(item.attachments?.length ?? 0, innerW, vars);
      const est =
        aH + lines * ctx.theme.fonts.body.lineHeight + 2 * vars.userCardPadY + 2 * vars.cardBorder;
      return Math.min(est, ctx.expandedId === item.id ? vars.expandedMaxH : vars.collapsedMaxH);
// [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json
    }
    const footer = item.role === 'assistant' ? vars.footerH : 0;
    // [XG-CUSTOM 2026-10-09] Keep the estimate shape identical to measure(): an
    // image-only message must not reserve a text line.
    const imagesH =
      item.role === 'assistant' ? assistantImageGridHeight(item.images?.length ?? 0, ctx.width) : 0;
    const lines =
      item.text.length === 0 && imagesH > 0 ? 0 : Math.max(1, Math.ceil(item.text.length / 60));
    return lines * ctx.theme.fonts.body.lineHeight + footer + imagesH;
  },

  measure: measureMessage,

  Render: MessageUnitRender,
});
