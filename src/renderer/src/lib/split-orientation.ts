/**
 * The share the session area takes of the row it shares with the helper stack (design.md §6 "Resizable divider").
 * The split-orientation setting (T627) that lived here was removed with the tab groups (tabs shell S-5): the helper
 * stack always sits on the right.
 */

/** Defaults and clamp for the session area's share (design.md §6). */
export const SPLIT_RATIO_DEFAULT = 0.65
export const SPLIT_RATIO_MIN = 0.4
export const SPLIT_RATIO_MAX = 0.8

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return SPLIT_RATIO_DEFAULT
  return Math.max(SPLIT_RATIO_MIN, Math.min(SPLIT_RATIO_MAX, ratio))
}
