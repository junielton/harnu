/**
 * How much work a board is to draw, counted from its file before anything of it is measured, routed or
 * drawn (design.md §6 "A board too big to draw at once"). One unit is about a microsecond of the
 * window, but it is a COUNT, never a time: the same file is judged the same on every computer.
 *
 * Every weight below was fitted to the drawing code as it runs in the built app, and leans to too much.
 * When that code gets faster or slower, measure again; nothing here changes how a board is drawn.
 */
import type { CanvasDocument, CanvasNode } from '../../../main/canvas-core'
import { defaultSizeOf } from '../components/canvas/canvas-cells'
import { rowsOf, type RouteBox } from '../components/canvas/canvas-route'

/** About a second of a busy computer. A board over it waits for the operator to ask. */
export const CANVAS_WORK_LIMIT = 1_000_000

/** Farther out than this a coordinate is a mistake, and X6 may step towards it for ever. */
const FARTHEST = 1_000_000

/*
 * What no ordinary board has is not weighed: over any of these a board waits, however small it is. An
 * ordinary board: the examples of the canvas skill, and plans of 60 steps in frames as `draw_canvas`
 * lays them out.
 */
/** The longest text drawn: a label may be no longer in the file. Ordinary: 42. */
const LONGEST_TEXT = 2000
/** The lines of one text. Ordinary: 1, a few by hand. */
const MOST_LINES = 100
/**
 * Characters of one text that take no room. Those that join the letter before them count only when they
 * are also more than half of the text. Ordinary: vowel signs, tone marks and the joiners of Persian and
 * emoji, a quarter of a Thai or Burmese text and up to 42% in other scripts.
 */
const MOST_WITHOUT_ROOM = 200
/** Control and format characters that stand on their own, each measured alone. Ordinary: 0. */
const ALONE = /(?![\t\n\r\u200c-\u200d\u{e0020}-\u{e007f}])[\p{Cc}\p{Cf}]/gu
/** The width or height of a shape. Ordinary: 1,436, a frame round 60 steps. */
const LONGEST_SIDE = 20_000
/** The ids in all frames together: a file holds no more shapes. Ordinary: 60, every shape once. */
const MOST_FRAMED = 2000
/** Shapes that lie on one another, in pairs, for a picture. Ordinary: 60, a frame and what is in it. */
const MOST_OVERLAPS = 20_000
/** Names of frames along the way of one arrow. Ordinary: 0. */
const MOST_NAMES = 4
/** What an SVG image draws through links to its own parts. Ordinary: the letters of a chart, hundreds. */
const MOST_COPIES = 10_000
/** The part of a shape its text may use; the other kinds draw a label as it is typed. */
const TEXT_PART: Readonly<Record<string, number>> = { box: 1, ellipse: 0.7, diamond: 0.5 }
/** The steps X6's search may take: ours (`canvas-routing.ts`), and its own for a router in the file. */
const SEARCH_STEPS = 100_000
const OWN_ROUTER_STEPS = 2000
/** The grid the search walks on. */
const STEP = 10

interface Box extends RouteBox {
  id: string
  shape: string
  frame: boolean
  around: unknown[]
}

const touch = (a: RouteBox, b: RouteBox): boolean =>
  a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height
const grown = (b: RouteBox, x: number, y = x): RouteBox => ({
  x: b.x - x,
  y: b.y - y,
  width: b.width + 2 * x,
  height: b.height + 2 * y
})
const middle = (b: RouteBox): [number, number] => [b.x + b.width / 2, b.y + b.height / 2]

/** Every character of the strings in a node's props: a card, a subtitle. */
function charsIn(value: unknown): number {
  if (typeof value === 'string') return value.length
  if (typeof value !== 'object' || value === null) return 0
  return Object.values(value).reduce((sum: number, inner) => sum + charsIn(inner), 0)
}

const oddText = (text: unknown): boolean =>
  typeof text === 'string' &&
  (text.length > LONGEST_TEXT ||
    (text.match(ALONE) ?? []).length > MOST_WITHOUT_ROOM ||
    (text.match(/[\p{Mn}\p{Me}\p{Cf}]/gu) ?? []).length >
      Math.max(MOST_WITHOUT_ROOM, text.length / 2) ||
    text.split(/\r\n|\r|\n/).length > MOST_LINES)

/** Whether `doc` holds something no ordinary board has. */
function isOdd(doc: CanvasDocument): boolean {
  let framed = 0
  return (
    doc.edges.some((edge) => oddText(edge.label)) ||
    doc.nodes.some(({ width = 0, height = 0, label, props = {} }) => {
      framed += Array.isArray(props.around) ? props.around.length : 0
      return (
        Math.max(width, height) > LONGEST_SIDE ||
        framed > MOST_FRAMED ||
        [label, props.title, props.subtitle, props.status, props.body].some(oddText)
      )
    })
  )
}

/**
 * Whether one of the images read for a board draws itself over and over: an SVG can link to its own
 * parts, and those to others, so a file of 1 KB can hold a hundred thousand shapes.
 */
export function imagesTooBig(images: Readonly<Record<string, string>>): boolean {
  return Object.values(images).some((url) => {
    const svg = url.startsWith('data:image/svg+xml;base64,') ? atob(url.split(',')[1]) : ''
    if (!svg.includes('<use')) return false
    const file = new DOMParser().parseFromString(svg, 'image/svg+xml')
    const known = new Map<string, number>()
    const copies = (part: Element): number => {
      let sum = 1
      for (const use of [...(part.matches('use') ? [part] : []), ...part.querySelectorAll('use')]) {
        const id = (use.getAttribute('href') ?? use.getAttribute('xlink:href') ?? '').slice(1)
        if (!known.has(id)) {
          known.set(id, 0) // a part that links to itself is not drawn
          const linked = file.getElementById(id)
          if (linked) known.set(id, copies(linked))
        }
        sum += known.get(id)!
      }
      return sum
    }
    try {
      return copies(file.documentElement) > MOST_COPIES
    } catch {
      return true // a chain of links too long to follow
    }
  })
}

/** Wrapping `text` in `width` x `height`: the strings that get measured, by their length, and the lines. */
function textWork(text: string, width: number, height: number): { wrap: number; lines: number } {
  const perLine = Math.max(1, width / 6.5)
  const room = Math.max(1, height / 17)
  let wrap = text.length * 0.4
  let lines = 0
  for (const paragraph of text.split(/\r\n|\r|\n/)) {
    if (lines >= room) break
    const read = Math.min(paragraph.length, perLine * 1.6 * (room - lines + 1))
    let measured = 1
    // A line is measured again for every word on it, and for every letter of a word too long for one.
    if (paragraph.length > perLine * 0.6)
      for (const word of paragraph.slice(0, read).split(' '))
        measured += word.length > perLine * 0.6 ? word.length : 1
    wrap += measured * (6 + Math.min(perLine, read) * 0.06)
    lines += Math.max(1, (read / perLine) * 1.3)
  }
  return { wrap, lines: Math.min(lines, room) }
}

/** The steps X6's search takes from one box to another: the same walk, cheapest first, counted only. */
function searchSteps(from: Box, to: Box, boxes: readonly Box[], most: number): number {
  const idOf = (x: number, y: number): number => (x + 5e6) * 1e7 + y + 5e6
  const near = new Map<number, RouteBox[]>()
  const blocked = (x: number, y: number): boolean => {
    const key = idOf(Math.floor(x / 10), Math.floor(y / 10))
    let list = near.get(key)
    if (!list) {
      const [cx, cy] = [Math.floor(x / 10) * 10 * STEP, Math.floor(y / 10) * 10 * STEP]
      const area = { x: cx, y: cy, width: 10 * STEP, height: 10 * STEP }
      list = boxes.map((b) => grown(b, STEP)).filter((b) => touch(b, area))
      near.set(key, list)
    }
    return list.some((b) => touch(b, { x: x * STEP, y: y * STEP, width: 0, height: 0 }))
  }
  /** The free points just off a box's four sides. */
  const sides = (box: Box): [number, number][] => {
    const [mx, my] = middle(box).map((v) => Math.round(v / STEP))
    const { x, y, width, height } = grown(box, STEP)
    const points: [number, number][] = [
      [Math.ceil(x / STEP) - 1, my],
      [Math.floor((x + width) / STEP) + 1, my],
      [mx, Math.ceil(y / STEP) - 1],
      [mx, Math.floor((y + height) / STEP) + 1]
    ]
    return points.filter(([x, y]) => !blocked(x, y))
  }
  const ends = sides(to)
  if (ends.length === 0) return 0
  const left = (x: number, y: number): number =>
    Math.min(...ends.map(([a, b]) => Math.abs(a - x) + Math.abs(b - y)))
  const waiting = new Map<number, [number, number, number, number][]>()
  const best = new Map<number, number>()
  let low = Infinity
  const add = (x: number, y: number, cost: number, way: number): void => {
    const id = idOf(x, y)
    if ((best.get(id) ?? Infinity) <= cost) return
    best.set(id, cost)
    const total = cost + 2 * left(x, y)
    const same = waiting.get(total)
    if (same) same.push([x, y, cost, way])
    else waiting.set(total, [[x, y, cost, way]])
    low = Math.min(low, total)
  }
  for (const [x, y] of sides(from)) add(x, y, 0, -1)
  const ways = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1]
  ]
  let steps = 0
  while (steps < most && waiting.size > 0) {
    const list = waiting.get(low)
    if (!list) {
      low = Math.min(...waiting.keys())
      continue
    }
    const [x, y, cost, way] = list.pop()!
    if (list.length === 0) waiting.delete(low)
    if (best.get(idOf(x, y))! < cost) continue
    steps++
    if (left(x, y) === 0) break
    ways.forEach(([dx, dy], i) => {
      if ((way >= 0 && (i ^ 1) === way) || blocked(x + dx, y + dy)) return
      add(x + dx, y + dy, cost + 2 + (way >= 0 && way !== i ? 1 : 0), i)
    })
  }
  return steps
}

/** The box of a node as the router sees it: a `down` board is a `rows` board on its side. */
function boxOf(node: CanvasNode, down: boolean): Box {
  const size = defaultSizeOf(node.shape)
  const { x, y, width = size.width, height = size.height } = node
  const around = node.props?.around
  return {
    id: node.id,
    shape: node.shape,
    frame: node.shape === 'frame',
    around: Array.isArray(around) ? around : [],
    ...(down ? { x: y, y: x, width: height, height: width } : { x, y, width, height })
  }
}

/** About where a frame's name is drawn (`canvas-routing.ts`), which an arrow goes round. */
function nameOf({ x, y, width = 0, label = '' }: CanvasNode, down: boolean): RouteBox {
  const long = Math.min(label.length * 6.5, Math.max(0, width - 28))
  return down
    ? { x: y + 3, y: x + 14, width: 14, height: long }
    : { x: x + 14, y: y + 3, width: long, height: 14 }
}

/** Which ways an arrow can leave or reach a box past the others in its row, as the router runs it. */
function openings(
  box: Box,
  row: readonly Box[]
): Record<'up' | 'down' | 'aside' | 'before', boolean> {
  const [x, y] = middle(box)
  const free = (at: number, from: number, to: number): boolean =>
    !row.some(
      (b) => b !== box && b.x < at && b.x + b.width > at && b.y < to && b.y + b.height > from
    )
  return {
    up: free(x, -Infinity, box.y),
    down: free(x, box.y + box.height, Infinity),
    // Out by the right side and down; in by the left side from above.
    aside: free(box.x + box.width + 16, y, Infinity),
    before: free(box.x - 16, -Infinity, y)
  }
}

/**
 * The work of the longest step of drawing `doc`: in the `pane`, or for a `picture`, which also reads
 * every line back and checks it for problems. Stops counting once it is over the limit.
 */
export function canvasWork(doc: CanvasDocument, use: 'pane' | 'picture'): number {
  if (isOdd(doc)) return Infinity
  let draw = 0
  // What only a picture does, in steps of its own: painting, and looking for problems.
  let paint = 0
  let look = 0
  const work = (): number => {
    const most = Math.max(draw, use === 'picture' ? Math.max(paint, look) : 0)
    return Number.isFinite(most) ? most : Infinity
  }

  const boxes = doc.nodes.map((node) => boxOf(node, doc.meta.layout === 'down'))
  let texts = doc.nodes.length
  /** The squares of X6's map of the board, filled again for every search. */
  let squares = 0
  for (const [i, node] of doc.nodes.entries()) {
    const box = boxes[i]
    if (Math.max(Math.abs(box.x), Math.abs(box.y), box.width, box.height) > FARTHEST)
      return Infinity
    squares += (box.width / 100 + 2) * (box.height / 100 + 2)
    const { width, height } = boxOf(node, false)
    const label = node.label ?? ''
    const subtitle = typeof node.props?.subtitle === 'string' ? node.props.subtitle : ''
    const part = Object.hasOwn(TEXT_PART, node.shape) ? TEXT_PART[node.shape] : 0
    const wrapped = part
      ? textWork(label, width * part, height * part)
      : { wrap: label.length * 0.5, lines: label.split(/\r\n|\r|\n/).length }
    const under = textWork(subtitle, width, 12)
    if (subtitle) texts++
    draw += 500 + wrapped.wrap * (subtitle ? 2 : 1) + under.wrap + charsIn(node.props) * 0.5
    draw += wrapped.lines * 10
    paint += 500 + wrapped.lines * 50 + (width + height) * 0.05
    if (node.shape === 'image') paint += 30_000
  }
  if (work() > CANVAS_WORK_LIMIT) return work()
  if (use === 'picture') {
    let overlaps = 0
    for (const [i, box] of boxes.entries())
      for (let j = 0; j < i; j++)
        if (touch(box, boxes[j]) && ++overlaps > MOST_OVERLAPS) return Infinity
  }

  const nodes = boxes.filter((box) => !box.frame)
  const names = doc.nodes
    .filter((n) => n.shape === 'frame' && n.label)
    .map((n) => nameOf(n, doc.meta.layout === 'down'))
  const byId = new Map(boxes.map((box) => [box.id, box]))
  const rowOf = rowsOf(nodes)
  const rows = new Map<number, Box[]>()
  for (const node of nodes) {
    const row = rowOf.get(node.id)!
    rows.set(row, [...(rows.get(row) ?? []), node])
  }
  const across =
    Math.max(...nodes.map((b) => b.x + b.width), 0) - Math.min(...nodes.map((b) => b.x), 0)
  const placed: { area: RouteBox; from: Box; to: Box; routed: boolean; samples: number }[] = []
  for (const edge of doc.edges) {
    const [from, to] = [byId.get(edge.source)!, byId.get(edge.target)!]
    const label = edge.label ?? ''
    if (label) texts++
    draw += 600 + (label ? 400 + label.length * 0.3 + label.split(/\r\n|\r|\n/).length * 10 : 0)
    const [x, y] = [Math.min(from.x, to.x), Math.min(from.y, to.y)]
    const span = {
      x,
      y,
      width: Math.max(from.x + from.width, to.x + to.width) - x,
      height: Math.max(from.y + from.height, to.y + to.height) - y
    }
    const area = grown(span, 30, 80)
    const [[ax, ay], [bx, by]] = [middle(from), middle(to)]
    const routed = edge.router === undefined && from !== to && !from.frame && !to.frame
    // A picture looks at a line every three units. Between two boxes that touch, a line goes round
    // them, and some that pass a row on their way go round the whole board.
    const passes = routed && Math.abs(rowOf.get(from.id)! - rowOf.get(to.id)!) > 1
    const round = (touch(from, to) ? from.width + from.height : 0) + (passes ? across / 5 : 0)
    const samples = (Math.abs(ax - bx) + Math.abs(ay - by) + 60 + round) / 3
    const others = boxes.filter((b) => !b.around.includes(from.id) && !b.around.includes(to.id))
    let most = OWN_ROUTER_STEPS
    if (routed) {
      const [a, b] = [rowOf.get(from.id)!, rowOf.get(to.id)!]
      const inBand = boxes.filter((b) => b.y <= area.y + area.height && b.y + b.height >= area.y)
      const before = placed.filter(
        (p) => p.routed && p.area.y <= area.y + area.height && p.area.y + p.area.height >= area.y
      )
      const beside = before.filter((p) => touch(p.area, area)).length
      draw += boxes.length
      draw +=
        a === b
          ? inBand.length * 2 + before.length * 8
          : inBand.length * 9 + before.length * 25 + beside * 140
      // The router finds a way through the lanes between rows, or straight across; else X6 searches.
      const [s, t] = [openings(from, rows.get(a)!), openings(to, rows.get(b)!)]
      const lane =
        a === b
          ? (s.up && t.up) || (s.down && t.down)
          : (s.down && t.up) || (b < a ? s.up && t.down : (s.down || s.aside) && (t.up || t.before))
      const between = {
        x: from.x + from.width,
        y: Math.min(ay, by),
        width: to.x - from.x - from.width,
        height: Math.abs(ay - by)
      }
      const straight =
        between.width >= 0 &&
        (a === b || between.width <= 260) &&
        !nodes.some((n) => n !== from && n !== to && touch(n, between))
      // Names over the whole way close it.
      const closed = names.filter((n) => touch(n, area) && n.width > area.width / 2).length
      most = (lane || straight) && closed <= MOST_NAMES ? 0 : SEARCH_STEPS
    }
    if (most > 0) {
      const steps = from === to ? most : searchSteps(from, to, others, most)
      draw += 300 + squares * 0.4 + steps * (3 + steps * 0.00006)
    }
    look += samples * (10 + (doc.nodes.length + texts) * 0.04)
    for (const p of placed)
      if (p.from !== from && p.to !== to && touch(p.area, area)) look += samples * p.samples * 0.01
    placed.push({ area, from, to, routed, samples })
    if (work() > CANVAS_WORK_LIMIT) break
  }
  return work()
}
