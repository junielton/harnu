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
 * A box with an icon or a subtitle (canvas map S-2) also carries `harnuBox` on each of its
 * three parts: the same layout places the icon, the name and the subtitle, so a resize moves
 * all three. A frame's name is one line, cut to the frame's width.
 *
 * X6's own `textWrap` is not used: it breaks words anywhere, knows nothing about a diamond, and
 * draws no line at all in a shape too small for one.
 */
import { Registry, type Node } from '@antv/x6'
import { STASH_ATTR } from '../../lib/tooltip'
import {
  boxLayout,
  FRAME_NAME_INSET,
  maxLinesFor,
  PILL_FONT_SIZE,
  pillPath,
  SUB_FONT_SIZE,
  textArea,
  wrapLabel,
  type BoxLayout,
  type BoxPart,
  type WrapKind
} from './canvas-text'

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
export function measureWith(
  fontSize: number,
  fontFamily: string,
  fontWeight = 400
): (text: string) => number {
  return (text) => {
    if (!text) return 0
    const key = `${fontSize}|${fontWeight}|${fontFamily}|${text}`
    const cached = widths.get(key)
    if (cached !== undefined) return cached
    const el = measurerElement()
    el.setAttribute('font-size', String(fontSize))
    el.setAttribute('font-family', fontFamily)
    el.setAttribute('font-weight', String(fontWeight))
    el.textContent = text
    const width = el.getComputedTextLength?.() ?? 0
    if (width <= 0) return text.length * fontSize * 0.62
    if (widths.size >= CACHE_LIMIT) widths.clear()
    widths.set(key, width)
    return width
  }
}

/** A node whose hover text its host writes (the memory graph): the label leaves it alone. */
export const OWN_TITLE_ATTR = 'data-own-title'

/** The whole label, on the node, for the app tooltip; nothing when nothing was cut. */
function setTooltip(container: Element, label: string | null): void {
  if (container.hasAttribute(OWN_TITLE_ATTR)) return
  if (label === null) {
    container.removeAttribute('title')
    // The app tooltip parks a `title` here while the pointer rests on it.
    container.removeAttribute(STASH_ATTR)
  } else {
    container.setAttribute('title', label)
  }
}

/** The layout of a box with an icon or a subtitle, from the node as it is now. */
function layoutOf(node: Node, part: BoxPart, fontFamily: string): BoxLayout {
  const size = node.getSize()
  const label = String(node.attr('label/text') ?? node.attr('text/text') ?? '')
  const fontSize = Number(node.attr('text/fontSize') ?? node.attr('label/fontSize')) || 12
  return boxLayout({
    width: size.width,
    height: size.height,
    label,
    fontSize,
    icon: part.icon,
    subtitle: part.subtitle,
    align: part.align,
    measure: measureWith(fontSize, fontFamily, 600),
    measureSub: measureWith(SUB_FONT_SIZE, fontFamily)
  })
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

  // An arrow label's pill: as wide as its text.
  registry.register(
    'harnuPill',
    {
      set(value: unknown) {
        const { text, fontFamily } = value as { text: string; fontFamily: string }
        return { d: pillPath(measureWith(PILL_FONT_SIZE, fontFamily)(text)) }
      }
    } as unknown as Registry.Attr.Definition,
    true
  )

  // Places the three parts of a box with an icon or a subtitle.
  registry.register(
    'harnuBox',
    {
      position(value: unknown, options: Parameters<typeof plain.set>[1]) {
        const part = value as BoxPart
        const node = options.view.cell
        if (!node.isNode()) return { x: 0, y: 0 }
        const family = String(node.attr('text/fontFamily') ?? 'sans-serif')
        const layout = layoutOf(node, part, family)
        if (part.part === 'icon') return layout.icon ?? { x: 0, y: 0 }
        const line = part.part === 'name' ? layout.name : layout.sub
        return line ? { x: line.x, y: line.y } : { x: 0, y: 0 }
      }
    } as unknown as Registry.Attr.Definition,
    true
  )

  registry.register(
    'text',
    {
      ...plain,
      set(this: unknown, value: unknown, options: Parameters<typeof plain.set>[1]) {
        const { attrs, view } = options
        const kind = attrs.harnuWrap as WrapKind | 'content' | 'sub' | 'frame' | undefined
        const node = view.cell
        if (!kind || !node.isNode()) return plainSet.call(this, value, options)
        const label = String(value)
        const fontSize = Number(attrs.fontSize) || 12
        const size = node.getSize()
        if (kind === 'content' || kind === 'sub') {
          const part = attrs.harnuBox as unknown as BoxPart
          const layout = layoutOf(node, part, String(attrs.fontFamily ?? 'sans-serif'))
          if (kind === 'content') {
            const both = [label, part.subtitle].filter(Boolean).join('\n')
            setTooltip(view.container, layout.truncated ? both : null)
          }
          const drawn = kind === 'content' ? layout.name.lines.join('\n') : (layout.sub?.text ?? '')
          plainSet.call(this, drawn, options)
          // The side the text hangs from changes with the box's height, so it is set here.
          return { 'text-anchor': layout.anchor }
        }
        if (kind === 'frame') {
          const { lines, truncated } = wrapLabel(
            label.replace(/\s*[\r\n]+\s*/g, ' '),
            Math.max(0, size.width - FRAME_NAME_INSET),
            1,
            measureWith(fontSize, String(attrs.fontFamily ?? 'sans-serif'), 600)
          )
          setTooltip(view.container, truncated ? label : null)
          return plainSet.call(this, lines[0], options)
        }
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
