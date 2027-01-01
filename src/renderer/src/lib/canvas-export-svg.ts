/**
 * A board as an SVG file that stands alone (canvas export S-2). `canvas-picture.ts` copies the
 * graph's SVG, the same copy the PNG is painted from; here that copy is made into a file for a
 * machine that has nothing of Harnu: only what draws it is kept, every reference stays inside it,
 * each line of text is a `<text>` carrying the width it was drawn with, pictures are redrawn so
 * nothing written inside them goes along, and the moving arrows and borders move by the file's own
 * style.
 */

import { LINK_CHIP, RUN_WORDS } from '../components/canvas/canvas-row'
import { xmlSafe } from '../components/canvas/canvas-xml'

/**
 * The movement of a `flow` arrow or border, the pane's `canvas-flow` (`main.css`) under a name of
 * the file's own. A parity test holds the two together.
 */
export const SVG_FLOW_STYLE =
  '@keyframes harnu-flow{to{stroke-dashoffset:-24}}' +
  '.harnu-flow{animation:harnu-flow 1.1s linear infinite}' +
  '@media (prefers-reduced-motion:reduce){.harnu-flow{animation:none}}'

const FLOW_CLASS = 'harnu-flow'
/** What the pane animates: the cells `canvas-motion.ts` marked, so both move the same ones. */
const MOVING_LINE =
  ".x6-edge.canvas-flow path[stroke-dasharray='10 14']," +
  ".x6-node.canvas-flow > [stroke-dasharray='10 14']"

const SVG_NS = 'http://www.w3.org/2000/svg'

/** What draws the file. Colours and fonts are all in `style`; the rest is geometry. */
const KEPT = new Set(
  (
    'style x y width height d cx cy r rx ry points x1 y1 x2 y2 dx dy transform viewBox ' +
    'preserveAspectRatio textLength lengthAdjust xml:space overflow refX refY markerWidth ' +
    'markerHeight markerUnits orient marker-start marker-mid marker-end clip-path mask xlink:href ' +
    'href'
  ).split(' ')
)

/** Properties a child takes from its parent: written only where they change. */
const INHERITED = new Set(
  (
    'visibility fill fill-opacity stroke stroke-width stroke-opacity stroke-dasharray ' +
    'stroke-dashoffset stroke-linecap stroke-linejoin font-family font-size font-weight ' +
    'font-style font-variant font-feature-settings letter-spacing text-anchor dominant-baseline ' +
    'text-rendering white-space color line-height overflow-wrap word-break text-align'
  ).split(' ')
)

/** What the root inherits from nothing, and no two machines agree on: always written. */
const OF_THE_MACHINE = new Set(['font-family', 'font-size'])

const round = (value: number): number => Math.round(value * 100) / 100

const SHAPES = new Set(['path', 'rect', 'ellipse', 'circle', 'polygon', 'polyline', 'line'])

/** A colour that paints nothing: `none`, or no alpha at all. */
const unpainted = (value: string): boolean =>
  value === 'none' || value === 'transparent' || /^rgba\([^)]*,\s*0\)$/.test(value)

const TRANSLUCENT = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/

/**
 * `property` of `el` as the file writes it. Programs that do not read `rgba()` in an SVG paint it
 * black, so there a colour is opaque and its alpha goes into the matching opacity. A card's HTML
 * keeps its colours.
 */
function valueOf(el: Element, style: CSSStyleDeclaration, property: string): string {
  const value = style.getPropertyValue(property)
  if (el.namespaceURI !== SVG_NS) return value
  if (property === 'fill' || property === 'stroke') {
    const colour = TRANSLUCENT.exec(value)
    return colour ? `rgb(${colour[1]}, ${colour[2]}, ${colour[3]})` : value
  }
  if (property === 'fill-opacity' || property === 'stroke-opacity') {
    const alpha = TRANSLUCENT.exec(style.getPropertyValue(property.replace('-opacity', '')))?.[4]
    if (alpha) return String(round(Number(value) * Number(alpha)))
  }
  return value
}

/** An element that draws nothing on the board: hidden, or a shape with neither fill nor line. */
function drawsNothing(el: Element, style: CSSStyleDeclaration): boolean {
  if (el.closest('defs')) return false
  if (style.display === 'none') return true
  if (style.visibility === 'hidden') {
    return ![...el.querySelectorAll('*')].some((c) => getComputedStyle(c).visibility === 'visible')
  }
  return (
    el.namespaceURI === SVG_NS &&
    SHAPES.has(el.localName) &&
    unpainted(style.fill) &&
    unpainted(style.stroke)
  )
}

interface Defaults {
  of: (el: Element) => Map<string, string>
  dispose: () => void
}

/** The value each property has on an element of this kind that nothing styles. */
function defaultsOf(properties: readonly string[]): Defaults {
  const host = document.createElement('div')
  host.style.cssText = 'all:initial;position:fixed;left:-30000px;top:0'
  const shadow = host.attachShadow({ mode: 'open' })
  const svg = shadow.appendChild(document.createElementNS(SVG_NS, 'svg'))
  const html = shadow.appendChild(document.createElement('div'))
  document.body.appendChild(host)
  const seen = new Map<string, Map<string, string>>()
  return {
    of(el: Element): Map<string, string> {
      const key = `${el.namespaceURI} ${el.localName}`
      let values = seen.get(key)
      if (!values) {
        const blank = document.createElementNS(el.namespaceURI, el.localName)
        ;(el.namespaceURI === SVG_NS ? svg : html).appendChild(blank)
        const style = getComputedStyle(blank)
        values = new Map(properties.map((p) => [p, style.getPropertyValue(p)]))
        seen.set(key, values)
        blank.remove()
      }
      return values
    },
    dispose: () => host.remove()
  }
}

/** Whether the stylesheet left this size to the content, which another font may change. */
const isAuto = (el: Element, property: string): boolean =>
  (property === 'width' || property === 'height') &&
  el.namespaceURI !== SVG_NS &&
  String(el.computedStyleMap().get(property)) === 'auto'

/** The declarations of `el` that say something its place in the file does not already say. */
function declarations(
  el: Element,
  root: boolean,
  properties: (el: Element) => readonly string[],
  defaults: Defaults
): [string, string][] {
  const style = getComputedStyle(el)
  const parent = root ? null : el.parentElement
  const above = parent ? getComputedStyle(parent) : null
  const written = new Set(parent ? properties(parent) : [])
  const out: [string, string][] = []
  for (const property of properties(el)) {
    const value = valueOf(el, style, property)
    if (!value || isAuto(el, property)) continue
    // A border of no width, and a minimum left to the layout, say nothing.
    if (property.startsWith('border-') && value.startsWith('0px ')) continue
    if (property.startsWith('min-') && value === 'auto') continue
    if (INHERITED.has(property) && written.has(property)) {
      if (valueOf(parent!, above!, property) === value) continue
    } else if (!(INHERITED.has(property) && (!root || OF_THE_MACHINE.has(property)))) {
      if (defaults.of(el).get(property) === value) continue
    }
    out.push([property, value])
  }
  return out
}

/**
 * A board image drawn again, so that only its pixels go into the file: a photo carries where and
 * how it was made, and a drawing can hold script, links and paths. A JPEG stays a JPEG and
 * anything else becomes a PNG, a GIF as a still picture, never larger than its own pixels. A
 * drawing has none of its own: it gets twice the size it is shown at, as the PNG export has.
 */
async function redrawn(url: string, width: number, height: number): Promise<string> {
  const image = new Image()
  image.src = url
  await image.decode()
  const natural = { width: image.naturalWidth || width, height: image.naturalHeight || height }
  const drawing = url.startsWith('data:image/svg')
  const wanted = drawing
    ? Math.max((2 * width) / natural.width, (2 * height) / natural.height) || 1
    : 1
  const most = (drawing ? 4096 : 8192) / Math.max(natural.width, natural.height)
  const scale = Math.min(wanted, most)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(natural.width * scale))
  canvas.height = Math.max(1, Math.round(natural.height * scale))
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
  // A JPEG's first bytes, in base64, whatever the file was called.
  return /^data:[^,]*,\/9j\//.test(url)
    ? canvas.toDataURL('image/jpeg', 0.92)
    : canvas.toDataURL('image/png')
}

/** Only images carry a reference out of their element, and only as data. */
async function embedImage(el: Element): Promise<void> {
  for (const attribute of [...el.attributes]) {
    if (attribute.localName !== 'href') continue
    if (el.localName !== 'image' || !attribute.value.startsWith('data:image/')) {
      el.removeAttributeNode(attribute)
      continue
    }
    const size = [Number(el.getAttribute('width')), Number(el.getAttribute('height'))] as const
    try {
      attribute.value = await redrawn(attribute.value, ...size)
    } catch {
      // A picture that cannot be read draws nothing on the board either.
      el.removeAttributeNode(attribute)
    }
  }
}

type Measure = { held: number; left: number; right: number }

/** `measure` from the line's characters, or `null` when they cannot be told apart. */
function byCharacters(el: SVGTextContentElement): Measure | null {
  // The browser does not count a form feed as a character: it has no position to ask for.
  const counted = (el.textContent ?? '').replaceAll('\f', '')
  if (counted.length !== el.getNumberOfChars()) return null
  let held = el.getComputedTextLength()
  let left = Infinity
  let right = -Infinity
  let at = 0
  for (const char of counted) {
    if (xmlSafe(char)) {
      const box = el.getExtentOfChar(at)
      left = Math.min(left, box.x)
      right = Math.max(right, box.x + box.width)
    } else {
      held -= el.getSubStringLength(at, char.length)
    }
    at += char.length
  }
  return { held, left, right }
}

/**
 * What the file holds of the line `el` draws: its width and where it starts and ends. The
 * characters XML refuses are dropped from the file and take their room with them. Both edges are
 * read from the characters, because a line written right to left starts at its right edge. A line
 * that cannot be read that way gives its own box and drawn width.
 */
function measure(el: SVGTextContentElement): Measure {
  try {
    const read = byCharacters(el)
    if (read) return read
  } catch {
    // The line's box, below.
  }
  const box = el.getBBox()
  return { held: el.getComputedTextLength(), left: box.x, right: box.x + box.width }
}

/** The lines of `text`, each a `<text>` to stand in its place. `text` keeps its own children. */
function linesOf(text: Element, origins: ReadonlyMap<Element, Element>): Element[] {
  const spans = [...text.children]
  return (spans.length ? spans : [text]).flatMap((span) => {
    const from = origins.get(span) as SVGTextContentElement
    const style = getComputedStyle(from)
    // An empty line is drawn as a character nobody sees.
    if (style.fillOpacity === '0') return []
    const { held, left, right } = measure(from)
    // Nothing of it has room in the file.
    if (!(held > 0 && right >= left)) return []
    let line: Element = text
    if (span !== text) {
      line = text.cloneNode(false) as Element
      line.setAttribute('y', String(round(from.getStartPositionOfChar(0).y)))
      const css = [text.getAttribute('style'), span.getAttribute('style')].filter(Boolean)
      if (css.length) line.setAttribute('style', css.join(';'))
      line.append(...[...span.childNodes].map((node) => node.cloneNode(true)))
    }
    const x = { middle: (left + right) / 2, end: right }[style.textAnchor] ?? left
    line.setAttribute('x', String(round(x)))
    line.removeAttribute('dx')
    line.setAttribute('textLength', String(round(held)))
    line.setAttribute('lengthAdjust', 'spacingAndGlyphs')
    return [line]
  })
}

/**
 * Every line of text as a `<text>` of its own, with its width: Firefox keeps a `textLength` on a
 * `<text>` and ignores one on a `<tspan>`. A line stands where it was drawn, read from the element
 * it was copied from. Measuring may never stop the export: a text that cannot be read stays as
 * drawn.
 */
function splitLines(root: Element, origins: ReadonlyMap<Element, Element>): void {
  for (const text of [...root.querySelectorAll('text')]) {
    try {
      text.replaceWith(...linesOf(text, origins))
    } catch {
      // Left as drawn, without the width.
    }
  }
}

/**
 * A card's `<body>` as a `div`: an HTML page that holds the file inline would take that body's
 * styles for its own.
 */
function unbody(root: Element): void {
  for (const body of [...root.querySelectorAll('body')]) {
    const div = document.createElementNS(body.namespaceURI, 'div')
    for (const { name, value } of [...body.attributes]) {
      if (name !== 'xmlns') div.setAttribute(name, value)
    }
    div.append(...body.childNodes)
    body.replaceWith(div)
  }
}

/** FNV-1a: the same board gives the same file, and two boards in one page do not share an id. */
function hashOf(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0
  }
  return hash.toString(36)
}

const REFERENCE = /url\(\s*["']?#([^"')]+)["']?\s*\)/g

/**
 * Keeps the ids something points at and drops the rest, with the definitions only a dropped id
 * could reach. Returns the renaming of the kept ones, in the order they are met, to a prefix.
 */
function prefixIds(root: Element): (prefix: string) => void {
  const all = [root, ...root.querySelectorAll('*')]
  const pointing = all.flatMap((el) =>
    [...el.attributes]
      .filter((attribute) => attribute.value.match(REFERENCE))
      .map((attribute) => ({ attribute, value: attribute.value }))
  )
  const wanted = new Set(
    pointing.flatMap(({ value }) => [...value.matchAll(REFERENCE)].map((match) => match[1]))
  )
  const targets: { el: Element; id: string }[] = []
  for (const el of all) {
    const id = el.getAttribute('id')
    if (id !== null && wanted.has(id)) targets.push({ el, id })
    else if (el.parentElement?.localName === 'defs') el.remove()
    else el.removeAttribute('id')
  }
  return (prefix) => {
    const names = new Map(targets.map(({ id }, i) => [id, `${prefix}${i + 1}`]))
    for (const { el, id } of targets) el.setAttribute('id', names.get(id)!)
    for (const { attribute, value } of pointing) {
      attribute.value = value.replace(REFERENCE, (_, id: string) => `url(#${names.get(id)})`)
    }
  }
}

/**
 * A link chip's title in the file is the name drawn in it, and the planned model's is the words
 * drawn. The pane's titles are the whole address, path or model name, for their tooltips, and a
 * file holds only what is drawn. "+n" says its count, as it is.
 */
function nameChipsAsDrawn(pairs: readonly (readonly [Element, Element])[]): void {
  for (const [from, to] of pairs) {
    const chip = from.localName === 'title' ? from.parentElement : null
    if (!chip?.hasAttribute(LINK_CHIP) && !chip?.hasAttribute(RUN_WORDS)) continue
    to.textContent = chip.querySelector('text')?.textContent ?? ''
  }
}

/** X6 marks its layers with comments. */
function dropComments(root: Node): void {
  for (const child of [...root.childNodes]) {
    if (child.nodeType === Node.COMMENT_NODE) child.remove()
    else dropComments(child)
  }
}

/** Removes the groups left with nothing in them, the inner ones first. */
function prune(root: Element): void {
  for (const el of [...root.querySelectorAll('g, defs')].reverse()) {
    if (!el.firstElementChild) el.remove()
  }
}

/**
 * `copy` of the graph's SVG, its elements paired with those they were copied from (still on
 * screen, where their styles and widths are read), as the text of a file of its own.
 */
export async function svgFile(
  copy: SVGSVGElement,
  pairs: readonly (readonly [Element, Element])[],
  properties: (el: Element) => readonly string[]
): Promise<string> {
  const defaults = defaultsOf([...new Set(pairs.flatMap(([from]) => properties(from)))])
  const gone: Element[] = []
  let moves = false
  try {
    for (const [i, [from, to]] of pairs.entries()) {
      if (i > 0 && drawsNothing(from, getComputedStyle(from))) {
        gone.push(to)
        continue
      }
      const moving = from.matches(MOVING_LINE)
      const css = declarations(from, i === 0, properties, defaults)
        // The offset an animation stands at this instant is not the board's.
        .filter(([property]) => !(moving && property === 'stroke-dashoffset'))
        .map(([property, value]) => `${property}:${value}`)
        .join(';')
      for (const attribute of [...to.attributes]) {
        const { name, prefix } = attribute
        if (KEPT.has(name) || name === 'id' || name === 'xmlns' || prefix === 'xmlns') continue
        to.removeAttributeNode(attribute)
      }
      if (css) to.setAttribute('style', css)
      else to.removeAttribute('style')
      if (moving) {
        to.setAttribute('class', FLOW_CLASS)
        moves = true
      }
    }
  } finally {
    defaults.dispose()
  }
  for (const el of gone) el.remove()
  nameChipsAsDrawn(pairs)
  dropComments(copy)
  splitLines(copy, new Map(pairs.map(([from, to]) => [to, from])))
  unbody(copy)
  for (const el of copy.querySelectorAll('*')) await embedImage(el)
  prune(copy)
  const rename = prefixIds(copy)
  prune(copy)
  if (moves) {
    const style = document.createElementNS(SVG_NS, 'style')
    style.textContent = SVG_FLOW_STYLE
    copy.insertBefore(style, copy.firstChild)
  }
  const serialise = (): string => xmlSafe(new XMLSerializer().serializeToString(copy))
  rename('h-')
  rename(`h${hashOf(serialise())}-`)
  return serialise()
}
