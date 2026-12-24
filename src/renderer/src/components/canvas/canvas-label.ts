/**
 * The DOM half of label wrapping (canvas map S-1): X6's `text` attribute, taught to wrap.
 *
 * X6 draws a label from `attrs.text.text` / `attrs.label.text`, and those are also what a Save
 * reads back (`normalizeCellLabel`). So the lines are never written there: they are worked out
 * here, while X6 turns the attribute into `<tspan>`s. That is also why nothing has to be told to
 * re-wrap: X6 re-runs this on a resize, a rename, a restyle and their undo and redo.
 *
 * A cell opts in with `harnuWrap: <kind>` beside its label (`canvas-cells.ts`). Every other
 * `text` attribute (a `text` node, an image caption, an edge label) goes to X6 untouched.
 *
 * X6's own `textWrap` is not used: it breaks words anywhere, knows nothing about a diamond, and
 * draws no line at all in a shape too small for one.
 */
import { Registry } from '@antv/x6'
import { STASH_ATTR } from '../../lib/tooltip'
import { maxLinesFor, textArea, wrapLabel, type WrapKind } from './canvas-text'

const SVG_NS = 'http://www.w3.org/2000/svg'
const CACHE_LIMIT = 5000

let measurer: SVGTextElement | null = null
const widths = new Map<string, number>()

/**
 * A hidden `<text>` on `<body>`: it inherits what a label on the board inherits (letter
 * spacing, font features), and it still measures when the pane that is drawing is not shown.
 */
function measurerElement(): SVGTextElement {
  if (measurer?.isConnected) return measurer
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('aria-hidden', 'true')
  svg.style.cssText =
    'position:absolute;left:-9999px;top:0;width:0;height:0;overflow:hidden;visibility:hidden'
  measurer = document.createElementNS(SVG_NS, 'text')
  measurer.setAttribute('xml:space', 'preserve')
  // Glyph widths that do not change with the zoom, as on the board.
  measurer.setAttribute('text-rendering', 'geometricPrecision')
  svg.appendChild(measurer)
  document.body.appendChild(svg)
  return measurer
}

/** The width of `text` in world units. jsdom lays nothing out, so there it is an estimate. */
function measureWith(fontSize: number, fontFamily: string): (text: string) => number {
  return (text) => {
    if (!text) return 0
    const key = `${fontSize}|${fontFamily}|${text}`
    const cached = widths.get(key)
    if (cached !== undefined) return cached
    const el = measurerElement()
    el.setAttribute('font-size', String(fontSize))
    el.setAttribute('font-family', fontFamily)
    el.textContent = text
    const width = el.getComputedTextLength?.() ?? 0
    if (width <= 0) return text.length * fontSize * 0.62
    if (widths.size >= CACHE_LIMIT) widths.clear()
    widths.set(key, width)
    return width
  }
}

/** The whole label, on the node, for the app tooltip; nothing when nothing was cut. */
function setTooltip(container: Element, label: string | null): void {
  if (label === null) {
    container.removeAttribute('title')
    // The app tooltip parks a `title` here while the pointer rests on it.
    container.removeAttribute(STASH_ATTR)
  } else {
    container.setAttribute('title', label)
  }
}

let registered = false

/** Register once; X6's attribute registry is shared by every graph. */
export function registerCanvasLabelAttrs(): void {
  if (registered) return
  registered = true
  const registry = Registry.Attr.registry
  const plain = registry.get('text') as Registry.Attr.SetDefinition
  const plainSet = plain.set as (this: unknown, value: unknown, options: unknown) => void

  // The marker itself draws nothing; without this it would land on the SVG as an attribute.
  registry.register('harnuWrap', { set: () => undefined }, true)

  registry.register(
    'text',
    {
      ...plain,
      set(this: unknown, value: unknown, options: Parameters<typeof plain.set>[1]) {
        const { attrs, view } = options
        const kind = attrs.harnuWrap as WrapKind | undefined
        const node = view.cell
        if (!kind || !node.isNode()) return plainSet.call(this, value, options)
        const label = String(value)
        const fontSize = Number(attrs.fontSize) || 12
        const size = node.getSize()
        const area = textArea(kind, size.width, size.height)
        const { lines, truncated } = wrapLabel(
          label,
          area.width,
          maxLinesFor(area.height, fontSize),
          measureWith(fontSize, String(attrs.fontFamily ?? 'sans-serif'))
        )
        setTooltip(view.container, truncated ? label : null)
        return plainSet.call(this, lines.join('\n'), options)
      }
    } as Registry.Attr.Definition,
    true
  )
}
