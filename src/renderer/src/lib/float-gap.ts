/** Read the rendered divider width in pixels from the same gap token used by CSS. */
export function floatGapPx(root: HTMLElement = document.documentElement): number {
  const px = parseFloat(getComputedStyle(root).getPropertyValue('--float-gap'))
  return Number.isFinite(px) && px > 0 ? px : 0
}
