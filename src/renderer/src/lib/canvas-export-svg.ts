/**
 * A board as an SVG file that stands alone (canvas export S-2). `canvas-picture.ts` copies the
 * graph's SVG, the same copy the PNG is painted from; here that copy is made into a file for a
 * machine that has nothing of Harnu: only what draws it is kept, every reference stays inside it,
 * each line of text carries the width it was drawn with, and the moving arrows move by the file's
 * own style.
 */

import { xmlSafe } from '../components/canvas/canvas-xml'

/**
 * The movement of a `flow` arrow, the pane's `canvas-flow` (`main.css`) under a name of the file's
 * own. A parity test holds the two together.
 */
export const SVG_FLOW_STYLE =
  '@keyframes harnu-flow{to{stroke-dashoffset:-24}}' +
  '.harnu-flow{animation:harnu-flow 1.1s linear infinite}' +
  '@media (prefers-reduced-motion:reduce){.harnu-flow{animation:none}}'

const FLOW_CLASS = 'harnu-flow'
/** The paths the pane animates: the router marks the first eight `flow` arrows of the file. */
const MOVING_PATH = ".x6-edge.canvas-flow path[stroke-dasharray='10 14']"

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

const SHAPES = new Set(['path', 'rect', 'ellipse', 'circle', 'polygon', 'polyline', 'line'])

/** A colour that paints nothing: `none`, or no alpha at all. */
const unpainted = (value: string): boolean =>
  value === 'none' || value === 'transparent' || /^rgba\([^)]*,\s*0\)$/.test(value)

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
    const value = style.getPropertyValue(property)
    if (!value || isAuto(el, property)) continue
    // A border of no width, and a minimum left to the layout, say nothing.
    if (property.startsWith('border-') && value.startsWith('0px ')) continue
    if (property.startsWith('min-') && value === 'auto') continue
    if (INHERITED.has(property) && written.has(property)) {
      if (above!.getPropertyValue(property) === value) continue
    } else if (!(INHERITED.has(property) && (!root || OF_THE_MACHINE.has(property)))) {
      if (defaults.of(el).get(property) === value) continue
    }
    out.push([property, value])
  }
  return out
}

/** A board image that is itself an SVG, as a PNG: a drawing can hold script, links and paths. */
async function rasterised(url: string, width: number, height: number): Promise<string> {
  const image = new Image()
  image.src = url
  await image.decode()
  const natural = { width: image.naturalWidth || width, height: image.naturalHeight || height }
  // Twice the size it is shown at, as the PNG export has.
  const wanted = Math.max((2 * width) / natural.width, (2 * height) / natural.height) || 1
  const scale = Math.min(wanted, 4096 / Math.max(natural.width, natural.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(natural.width * scale))
  canvas.height = Math.max(1, Math.round(natural.height * scale))
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/png')
}

/** Only images carry a reference out of their element, and only as data. */
async function embedImage(el: Element): Promise<void> {
  for (const attribute of [...el.attributes]) {
    if (attribute.localName !== 'href') continue
    if (el.localName !== 'image' || !attribute.value.startsWith('data:image/')) {
      el.removeAttributeNode(attribute)
    } else if (attribute.value.startsWith('data:image/svg')) {
      const size = [Number(el.getAttribute('width')), Number(el.getAttribute('height'))] as const
      try {
        attribute.value = await rasterised(attribute.value, ...size)
      } catch {
        // A drawing that cannot be read draws nothing on the board either.
        el.removeAttributeNode(attribute)
      }
    }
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
      const moving = from.matches(MOVING_PATH)
      const css = declarations(from, i === 0, properties, defaults)
        // The offset an animation stands at this instant is not the board's.
        .filter(([property]) => !(moving && property === 'stroke-dashoffset'))
        .map(([property, value]) => `${property}:${value}`)
        .join(';')
      const lines = from.localName === 'tspan' || from.localName === 'text'
      if (lines && from.namespaceURI === SVG_NS && !from.querySelector('tspan')) {
        const width = (from as SVGTextContentElement).getComputedTextLength()
        if (width > 0) {
          to.setAttribute('textLength', String(Math.round(width * 100) / 100))
          to.setAttribute('lengthAdjust', 'spacingAndGlyphs')
        }
      }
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
  dropComments(copy)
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
