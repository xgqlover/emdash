/**
 * [XG-CUSTOM 2026-12-08] Selection-aware virtualization hold.
 *
 * The transcript only renders rows inside the overscan window and unmounts the
 * rest. When the user drag-selects text across more than one screen the rows
 * being scrolled away are removed from the DOM, Chromium collapses the range,
 * and the selection/copy silently loses text. The helpers here let ChatRoot
 * keep already-rendered rows mounted for as long as a selection that started
 * inside the transcript is alive.
 *
 * 起因：聊天窗口「复制文字难」——跨屏拖选必然丢选区（用户 2026-11-28 报，
 * 2026-12-08 复查源码发现只落了流式重排那一半，虚拟化卸载这一半仍未修）。
 */

/** Union of two ascending, duplicate-free ranges. */
export function mergeRanges(prev: readonly number[], next: readonly number[]): number[] {
  if (prev.length === 0) return [...next];
  if (next.length === 0) return [...prev];
  const out: number[] = [];
  let i = 0;
  let j = 0;
  while (i < prev.length && j < next.length) {
    const a = prev[i]!;
    const b = next[j]!;
    if (a === b) {
      out.push(a);
      i += 1;
      j += 1;
    } else if (a < b) {
      out.push(a);
      i += 1;
    } else {
      out.push(b);
      j += 1;
    }
  }
  while (i < prev.length) out.push(prev[i++]!);
  while (j < next.length) out.push(next[j++]!);
  return out;
}

/** Drop indices outside `[0, count)`. A new turn can shrink the unit list while a hold is alive. */
export function clampCount(range: readonly number[], count: number): number[] {
  if (count <= 0) return [];
  const out: number[] = [];
  for (const index of range) {
    if (index >= 0 && index < count) out.push(index);
  }
  return out;
}

/**
 * True when a non-collapsed selection starts or ends inside `root`.
 * Only the anchor/focus is checked: a selection that merely surrounds the
 * transcript (common ancestor above it) must not freeze virtualization.
 */
export function selectionWithin(root: Element | null, sel: Selection | null): boolean {
  if (!root || !sel || sel.isCollapsed || sel.rangeCount === 0) return false;
  const inside = (node: Node | null) => !!node && (node === root || root.contains(node));
  return inside(sel.anchorNode) || inside(sel.focusNode);
}
