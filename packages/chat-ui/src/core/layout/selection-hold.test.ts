import { describe, expect, it } from 'vitest';
import { clampCount, mergeRanges } from './selection-hold';

describe('selection-hold', () => {
  it('unions ascending ranges without duplicates', () => {
    expect(mergeRanges([1, 2, 3], [3, 4, 5])).toEqual([1, 2, 3, 4, 5]);
    expect(mergeRanges([1, 4, 7], [2, 3, 8])).toEqual([1, 2, 3, 4, 7, 8]);
    expect(mergeRanges([], [2, 4])).toEqual([2, 4]);
    expect(mergeRanges([2, 4], [])).toEqual([2, 4]);
  });

  it('keeps the union stable across repeated merges (scroll growth)', () => {
    let held = [10, 11, 12];
    held = mergeRanges(held, [12, 13, 14]);
    held = mergeRanges(held, [14, 15]);
    expect(held).toEqual([10, 11, 12, 13, 14, 15]);
  });

  it('clamps rows that no longer exist after the unit list shrinks', () => {
    expect(clampCount([0, 3, 5, 9], 6)).toEqual([0, 3, 5]);
    expect(clampCount([0, 1], 0)).toEqual([]);
    expect(clampCount([], 10)).toEqual([]);
  });
});
