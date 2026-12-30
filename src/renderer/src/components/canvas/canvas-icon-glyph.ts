/** One icon of the box catalog, drawn in HTML: the panel's button and the icon popover. */
import { h, type FunctionalComponent } from 'vue'
import type { CanvasIconElement } from './canvas-icons'

export const CanvasIconGlyph: FunctionalComponent<{
  elements: readonly CanvasIconElement[]
  size: number
}> = (props) =>
  h(
    'svg',
    {
      width: props.size,
      height: props.size,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 2,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true'
    },
    props.elements.map(([tag, attrs]) => h(tag, attrs))
  )
CanvasIconGlyph.props = ['elements', 'size']
