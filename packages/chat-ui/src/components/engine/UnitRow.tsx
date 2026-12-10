/**
 * UnitRow — unit-level row renderer driven by UNIT_REGISTRY.
 *
 * The virtualizer indexes a flat RenderUnit[] array produced by flatten().
 * Each visible unit index renders via this component.
 *
 * Rendering:
 *   UnitDef.measure(data, ctx) → number  (content height)
 *   UnitDef.Render({ data, ctx })
 *   GroupChrome from the segmenter supplies insetX for horizontal padding.
 *
 * Height reservation:
 *   unitReservedHeight(unit, contentH) = gapBefore + contentH
 *
 * Inter-row spacing lives entirely in unit.gapBefore (top padding). flatten()
 * resolves each seam gap via margin-collapse (max of adjacent UnitDef margins)
 * and stamps it onto the lower unit's gapBefore. No trailing bottom padding is
 * added — each seam is owned by exactly one side.
 *
 * Collapse/expand animation:
 *   The LOGICAL reserved height is the exact value returned by measure() for
 *   the current collapse state. A createHeightTween tracks this target and
 *   interpolates toward it over ~200ms; the virtualizer is driven from the
 *   animated value so rows below reposition in lockstep.
 *
 *   While collapsing (animated height > logical target), a DISPLAY view of the
 *   collapse state lags the logical state to keep the expanded DOM mounted so
 *   the content is clipped-and-revealed rather than popped in/out. An
 *   `overflow: hidden` clip at the animated content height achieves the reveal.
 *   The clip is removed at rest so steady-state rendering is unchanged.
 *
 * Debug overlay: dashed outline at reserved height; red when actual ≠ reserved.
 *   Mismatch check is suppressed while animating (expected mid-tween).
 */

import { useDebug } from '@components/contexts/debug-context';
import type { ChatCaches } from '@core/caches';
import type { MeasureCtx, RenderCtx } from '@core/define';
import type { ChatTheme } from '@core/theme';
import type { RenderUnit } from '@core/units';
import { unitReservedHeight } from '@core/units';
import type { Virtualizer } from '@core/virtualizer';
import type { ViewState } from '@state/view-state';
import {
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
  untrack,
} from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { createHeightTween } from './create-height-tween';
import type { TweenHandle, TweenRegistry } from './tween-registry';
import { UNIT_REGISTRY } from './unit-registry';
import {
  debugLabel,
  debugMismatch,
  debugMismatchText,
  debugOk,
  debugOverlay,
} from './unit-row.css';

// ── Debug overlay ─────────────────────────────────────────────────────────────

function UnitDebugOverlay(props: {
  reserved: number;
  animating: boolean;
  rowEl: () => HTMLElement | undefined;
}) {
  const [mismatch, setMismatch] = createSignal(false);
  const [actualH, setActualH] = createSignal(0);

  onMount(() => {
    const el = props.rowEl();
    if (!el) return;

    const check = () => {
      const h = el.offsetHeight;
      setActualH(h);
      // Suppress mismatch during animation — actual != reserved is expected.
      setMismatch(!props.animating && Math.abs(h - props.reserved) > 0.5);
    };
    const ro = new ResizeObserver(check);
    ro.observe(el);
    onCleanup(() => ro.disconnect());
    requestAnimationFrame(check);
  });

  return (
    <div
      class={`${debugOverlay} ${mismatch() ? debugMismatch : debugOk}`}
      style={{ height: `${props.reserved}px` }}
    >
      <span class={debugLabel}>
        unit · reserved={props.reserved}
        <Show when={mismatch()}>
          {' '}
          <span class={debugMismatchText}>
            ⚠ actual={actualH()} (+{actualH() - props.reserved})
          </span>
        </Show>
      </span>
    </div>
  );
}

// ── UnitRowProps ──────────────────────────────────────────────────────────────

export type UnitRowProps = {
  unit: RenderUnit;
  /** Absolute unit index in the flat units array (used by virt.setSize). */
  index: number;
  rowWidth: number;
  theme: ChatTheme;
  viewState: ViewState;
  virt: Virtualizer;
  onHeightChanged: (index: number, delta: number) => void;
  /**
   * Central tween registry from ChatRoot. When provided, height tweens are
   * managed centrally (Phase 2). When absent, falls back to a local
   * createHeightTween (legacy path for isolated stories / tests).
   */
  tweenRegistry?: TweenRegistry;
  /** True when the unit's source item is in activeTurn (currently streaming). */
  isActiveTurn?: boolean;
  /** Per-instance cache bundle from ChatRoot. */
  caches: ChatCaches;
  /**
   * Monotonic counter from ChatRoot bumped after fonts load.
   * Threaded into MeasureCtx so blockMemo fingerprints become stale,
   * forcing a re-measure with correct font metrics.
   */
  measureEpoch?: number;
  /**
   * Id of the single currently-expanded user message card (from ChatRoot).
   * Threaded into MeasureCtx so user card measure re-runs when expand toggles.
   */
  expandedId?: string | null;
};

// ── UnitRow ───────────────────────────────────────────────────────────────────

export function UnitRow(props: UnitRowProps) {
  const debug = useDebug();
  let rowEl: HTMLElement | undefined;

  const def = createMemo(() => UNIT_REGISTRY[props.unit.kind]);

  const chrome = createMemo(() => props.unit.chrome);
  const insetX = createMemo(() => chrome()?.insetX ?? 0);

  // ── LOGICAL ctx — the true committed collapse state ─────────────────────────
  // This is what measure() always reads. The tween target comes from here.

  const logicalMeasureCtx = (): MeasureCtx => ({
    theme: props.theme,
    width: Math.max(0, props.rowWidth - 2 * insetX()),
    isCollapsed: (id) => props.viewState.isCollapsed(id),
    expanded: (id) => props.viewState.isCollapsed(id),
    caches: props.caches,
    measureEpoch: props.measureEpoch,
    expandedId: props.expandedId,
  });

  const contentH = createMemo(() => {
    const d = def();
    if (!d) return 0;
    return d.measure(props.unit.data, logicalMeasureCtx(), d.vars ?? {});
  });

  const logicalReserved = createMemo(() => unitReservedHeight(props.unit, contentH()));

  // ── Height tween ───────────────────────────────────────────────────────────
  //
  // Only genuine collapse/expand toggles should animate. Layout settling on
  // mount (width measurement, font-load re-measure) and streaming growth all
  // change `logicalReserved` too, but must SNAP — otherwise the reserved height
  // animates during initial layout and the scrollbar jumps.
  //
  // We detect a real toggle by comparing every disclosure id declared by the
  // unit to the state captured at the previous target change. `shouldAnimate`
  // is invoked untracked exactly once per target change so the snapshot stays
  // in lockstep. Composite units can declare nested ids through collapseIds.
  // Inverted semantics throughout: `isCollapsed(id) === true` means "expanded".
  const expansionState = (): Array<{ id: string; expanded: boolean }> => {
    const ids = def()?.collapseIds?.(props.unit.data) ?? [props.unit.itemId];
    return ids.map((id) => ({
      id,
      expanded: props.viewState.isCollapsed(id) || props.expandedId === id,
    }));
  };

  let previousExpansionState = untrack(expansionState);
  const heldExpandedIds = new Set<string>();
  const shouldAnimate = (): boolean => {
    const current = expansionState();
    const previous = new Map(previousExpansionState.map(({ id, expanded }) => [id, expanded]));
    const changed = current.some(
      ({ id, expanded }) => previous.has(id) && previous.get(id) !== expanded
    );
    if (changed) {
      // Accumulate closing ids while a retargeted row tween is active. An id
      // reopening mid-flight releases only its own hold.
      for (const { id, expanded } of current) {
        const wasExpanded = previous.get(id);
        if (wasExpanded === true && !expanded) heldExpandedIds.add(id);
        if (wasExpanded === false && expanded) heldExpandedIds.delete(id);
      }
    }
    previousExpansionState = current;
    return changed;
  };

  // Tween handle: reactive height/animating/clipHeight accessors.
  // Uses the central registry when available; falls back to a local rAF tween
  // for isolated stories and tests that don't wire up a ChatRoot.
  let tweenHandle: TweenHandle;

  if (props.tweenRegistry) {
    const reg = props.tweenRegistry;
    const getIndex = () => props.index;
    const itemId = props.unit.itemId;

    // Register the initial target; the effect below will call set() on changes.
    tweenHandle = reg.set(itemId, getIndex, untrack(logicalReserved), false);

    createEffect(() => {
      const target = logicalReserved();
      const anim = untrack(shouldAnimate);
      tweenHandle = reg.set(itemId, getIndex, target, anim);
    });

    onCleanup(() => reg.unregister(itemId));
  } else {
    // Legacy path: per-row rAF tween (for stories / tests without ChatRoot).
    const localTween = createHeightTween(logicalReserved, { shouldAnimate });

    // Drive the virtualizer from the animated height so rows below reposition.
    createEffect(() => {
      const delta = props.virt.setSize(props.index, localTween.height());
      if (delta !== 0) props.onHeightChanged(props.index, delta);
    });

    tweenHandle = {
      height: localTween.height,
      animating: localTween.animating,
      clipHeight: (gapBefore: number) =>
        localTween.animating() ? localTween.height() - gapBefore : null,
    };
  }

  const animatedReserved = () => tweenHandle.height();
  const animating = () => tweenHandle.animating();

  createEffect(() => {
    if (!animating()) heldExpandedIds.clear();
  });

  // ── Deferred clip release ─────────────────────────────────────────────────
  // When the tween finishes, hold overflow:hidden + the settled height for one
  // rAF before releasing to height:auto / overflow:visible. This prevents a
  // one-frame pop where the DOM and displayViewState swap content in the same
  // frame that the compositor lays out the last animation position.
  const [clipReleased, setClipReleased] = createSignal(!untrack(animating));

  createEffect(() => {
    if (animating()) {
      // Clip immediately when a tween starts (no lag on entering clipped state).
      setClipReleased(false);
    } else {
      // Tween settled — keep the clip for one more frame, then release.
      const rafId = requestAnimationFrame(() => setClipReleased(true));
      onCleanup(() => cancelAnimationFrame(rafId));
    }
  });

  // ── [XG-CUSTOM 2026-12-10] 行高自校正（measure 与 DOM 不一致的兜底）─────────
  //
  // 行的纵向位置由 virt 的前缀和决定，而高度来自 measure()（纯计算，不是 DOM）。
  // 一旦两者差一行（图片/表格/字体/旧 heightmap），这一行本身按真实高度画出来，
  // 下一行却从“偏小的高度”起算 ⇒ 后一条消息压在前一条上（截图里正文互相叠字）。
  // 静止态用真实 offsetHeight 回写 virt，把误差当场吃掉；动画/流式中不插手
  // （那两种状态的高度本来就该由 tween / measure 驱动）。
  let reconcileRaf = 0;
  const reconcileHeight = () => {
    reconcileRaf = 0;
    if (!rowEl || animating() || props.isActiveTurn) return;
    // assistant 根节点把 height 钉在 measure 值上（`assistantRoot`），正文溢出时
    // offsetHeight 仍等于保留高度 ⇒ 必须取 scrollHeight（它包含溢出内容）。
    const h = Math.max(rowEl.offsetHeight, rowEl.scrollHeight);
    if (h <= 0) return;
    const delta = props.virt.setSize(props.index, h);
    if (delta !== 0) props.onHeightChanged(props.index, delta);
  };
  const scheduleReconcile = () => {
    if (reconcileRaf) cancelAnimationFrame(reconcileRaf);
    reconcileRaf = requestAnimationFrame(reconcileHeight);
  };

  onMount(() => {
    if (!rowEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(scheduleReconcile);
    ro.observe(rowEl);
    onCleanup(() => {
      ro.disconnect();
      if (reconcileRaf) cancelAnimationFrame(reconcileRaf);
    });
  });

  createEffect(() => {
    // 依赖：折叠动画结束 / clip 释放 / 重新 flatten 后行下标变化。
    if (animating() || !clipReleased()) return;
    props.index;
    scheduleReconcile();
  });

  // ── DISPLAY state — lags logical while collapsing ──────────────────────────
  // While the animated height is larger than the logical target (shrinking),
  // we are collapsing. Keep the expanded DOM mounted during this window so the
  // content can be clipped-and-revealed rather than popped out immediately.
  //
  // `itemId` is the id used by viewState and expandedId; the unit's data object
  // carries it as `id` for composite rows (thinking/execute/plan/file-op).
  // For user-message rows, collapse comes from expandedId, not viewState.

  const rowItemId = () => props.unit.itemId;
  const collapsing = () => animating() && animatedReserved() > logicalReserved();
  const displayExpandedId = () => {
    if (collapsing() && heldExpandedIds.has(rowItemId())) return rowItemId();
    return props.expandedId;
  };

  // Display viewState: override isCollapsed for this row's id while collapsing
  // so def.Render keeps rendering the expanded state.
  const displayViewState = {
    isCollapsed: (id: string): boolean => {
      if (collapsing() && heldExpandedIds.has(id)) {
        // Inverted semantics in use throughout: "collapsed" flag = "expanded"
        // So returning true = "expanded" = keep the expanded content mounted.
        return true;
      }
      return props.viewState.isCollapsed(id);
    },
  };

  // Display measureCtx: also holds the expanded user-card open during collapse.
  const displayMeasureCtx = (): MeasureCtx => ({
    theme: props.theme,
    width: Math.max(0, props.rowWidth - 2 * insetX()),
    isCollapsed: displayViewState.isCollapsed,
    expanded: displayViewState.isCollapsed,
    caches: props.caches,
    measureEpoch: props.measureEpoch,
    // While collapsing a user-message card: hold expandedId so the expanded
    // render is kept alive during the tween.
    expandedId: displayExpandedId(),
  });

  // ── Animated clip ─────────────────────────────────────────────────────────
  // While animating, clamp the content container to the animated content height
  // (= animatedReserved - gapBefore) and hide overflow so the reveal is smooth.
  // At rest (animating === false), use `auto` / `visible` so steady-state
  // rendering is exactly as before — no clip, no overflow truncation.

  // clipHeight is threaded into RenderCtx so card-style rows (plan, execute)
  // can track their root height to the animated value and keep the bottom
  // border visible throughout the tween.
  const renderCtx: RenderCtx = {
    viewState: displayViewState,
    measureCtx: displayMeasureCtx,
    clipHeight: () => tweenHandle.clipHeight(props.unit.gapBefore),
  };

  return (
    <div
      ref={(e) => {
        rowEl = e;
      }}
      data-unit-id={props.unit.id}
      style={{ position: 'relative' }}
    >
      <Show when={def()}>
        {(d) => {
          const c = chrome();
          return (
            <div
              style={{
                'padding-top': `${props.unit.gapBefore}px`,
                'padding-bottom': '0px',
                'padding-left': `${c ? (c.insetX ?? 0) : 0}px`,
                'padding-right': `${c ? (c.insetX ?? 0) : 0}px`,
              }}
            >
              {/* Clip wrapper — active while animating or during one-frame hold */}
              <div
                style={{
                  height: !clipReleased()
                    ? `${animatedReserved() - props.unit.gapBefore}px`
                    : 'auto',
                  overflow: !clipReleased() ? 'hidden' : 'visible',
                }}
              >
                <Dynamic
                  component={d().Render}
                  data={props.unit.data}
                  ctx={renderCtx}
                  vars={d().vars ?? {}}
                />
              </div>
            </div>
          );
        }}
      </Show>
      <Show when={debug()}>
        <UnitDebugOverlay
          reserved={animatedReserved()}
          animating={animating()}
          rowEl={() => rowEl}
        />
      </Show>
    </div>
  );
}
