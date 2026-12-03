/**
 * The space a split puts between two tab groups (tabs shell S-12, design.md §6 "Floating panels layout"). With
 * Floating panels on it is `--float-gap`, the token every floating gap reads, never a pixel literal; with the setting
 * off the groups touch and the divider is S-5's 1px line.
 */

/** `--float-gap` in px while Floating panels is on, else 0. A token that cannot be read counts as no gap. */
export function floatGapPx(root: HTMLElement = document.documentElement): number {
  if (!root.hasAttribute('data-floating')) return 0
  const px = parseFloat(getComputedStyle(root).getPropertyValue('--float-gap'))
  return Number.isFinite(px) && px > 0 ? px : 0
}

/** How thick the divider between two groups is drawn: the floating gap, or the 1px line without it. */
export function dividerPx(root: HTMLElement = document.documentElement): number {
  return floatGapPx(root) || 1
}
