/**
 * The memory graph as a canvas document (memory U4, design.md §6 "Memory pane", the graph tab):
 * one box per page, one arrow per link. Each connected group is laid out on its own (a force layout
 * with no randomness) and the groups are then packed in rows, so the same input gives the same
 * document, byte for byte. Pure: no DOM, and type-only imports from main.
 */
import type { CanvasDocument, CanvasEdge, CanvasNode } from '../../../main/canvas-core'
import type { MemoryGraph } from '../../../preload'

export type MemoryGraphData = MemoryGraph

/** The node tone of each page kind; a kind not listed is `default`. */
const TONES: Record<string, string> = {
  decisions: 'accent',
  decision: 'accent',
  gotcha: 'accent',
  rule: 'accent',
  concept: 'accent',
  'global-rule': 'amber',
  'global-gotcha': 'amber',
  hot: 'green',
  session: 'muted',
  archive: 'muted',
  learning: 'muted'
}

const LABEL_MAX = 40
const NODE_HEIGHT = 32
const CHAR_WIDTH = 7
const NODE_PADDING = 24
const NODE_MIN_WIDTH = 64
/** How far the glyphs may run past `CHAR_WIDTH` a character before the box grows. */
const WIDTH_SLACK = NODE_PADDING / 2
/**
 * What a 12px glyph takes, by kind, at the widest of the interface fonts' faces; the first that
 * matches counts. Anything else is narrow text.
 */
const GLYPH_WIDTHS: [RegExp, number][] = [
  // Marks and joiners sit on the glyph before them.
  [/[\p{M}\u200D]/u, 0],
  [/\s/u, 4],
  [/\p{Extended_Pictographic}/u, 16],
  // East Asian wide and fullwidth: CJK, kana, Hangul.
  [
    /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/u,
    12.5
  ],
  [/[\u{20000}-\u{3FFFD}]/u, 12.5],
  [/[W@…]/u, 12],
  [/[Mm%]/u, 11.5],
  [/[wOQGD]/u, 9.5],
  [/[\p{Lu}0-9]/u, 7.5]
]
const NARROW_WIDTH = 6

/** The force layout: how many passes, and how much work (pairs weighed) between two yields. */
const ITERATIONS = 200
const SLICE_WORK = 400_000
/** The distance two linked pages settle at, before the horizontal stretch. */
const IDEAL = 70
/** Boxes are wide and low, so the picture is worked out square and then stretched sideways. */
const STRETCH = 1.4
const GRAVITY = 2

/** Room kept between two boxes, so an arrow between them shows. */
const GAP_X = 28
const GAP_Y = 20
/** The grid a covered box is moved on to find a free spot, nearest first. */
const STEP_X = 24
const STEP_Y = 16
const RING = 90
/** Boxes placed between two yields. */
const PLACE_SLICE = 25

/** A group this big gets the force layout; smaller ones are set down by hand, in a block. */
const BIG_GROUP = 4
/** Clear space between two groups, and between two of the small ones. */
const GROUP_GAP = 96
const SMALL_GAP = 56
/** Room between the boxes of a small group, for the arrow. */
const PAIR_GAP = 40
/** The rows of groups aim at a picture this much wider than tall. */
const ASPECT = 1.8

/** A label is 12px: under this zoom it is under 9px on screen and cannot be read. */
export const MEMORY_GRAPH_MIN_ZOOM = 0.75

export function memoryGraphLabel(title: string): string {
  const chars = [...title]
  return chars.length > LABEL_MAX ? `${chars.slice(0, LABEL_MAX - 1).join('')}…` : title
}

const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/**
 * The width of a box for `label`: `CHAR_WIDTH` a character, which ordinary text stays within, or
 * what the glyphs take when they are wide ones.
 */
function boxWidth(label: string): number {
  const chars = [...label]
  const plain = chars.length * CHAR_WIDTH
  const glyphs = chars.reduce(
    (sum, char) => sum + (GLYPH_WIDTHS.find(([kind]) => kind.test(char))?.[1] ?? NARROW_WIDTH),
    0
  )
  const text = glyphs > plain + WIDTH_SLACK ? Math.ceil(glyphs) : plain
  return Math.max(NODE_MIN_WIDTH, text + NODE_PADDING)
}

interface Body {
  id: string
  w: number
  /** The centre of the box. */
  x: number
  y: number
}

/** Fruchterman–Reingold on a fixed cooling schedule, with a pull to the centre. */
function* forces(
  bodies: Body[],
  links: [number, number][],
  meter: { work: number }
): Generator<void, void> {
  const n = bodies.length
  const radius = (IDEAL * n) / (2 * Math.PI)
  const xs = new Float64Array(n)
  const ys = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const angle = (2 * Math.PI * i) / n
    xs[i] = radius * Math.cos(angle)
    ys[i] = radius * Math.sin(angle)
  }
  const hot = (IDEAL * Math.sqrt(n)) / 2
  const dx = new Float64Array(n)
  const dy = new Float64Array(n)

  for (let it = 0; it < ITERATIONS; it++) {
    dx.fill(0)
    dy.fill(0)
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const ox = xs[i] - xs[j]
        const oy = ys[i] - ys[j]
        const d2 = Math.max(ox * ox + oy * oy, 1)
        const push = (IDEAL * IDEAL) / d2
        dx[i] += ox * push
        dy[i] += oy * push
        dx[j] -= ox * push
        dy[j] -= oy * push
      }
    }
    for (const [a, b] of links) {
      const ox = xs[a] - xs[b]
      const oy = ys[a] - ys[b]
      const pull = Math.sqrt(ox * ox + oy * oy) / IDEAL
      dx[a] -= ox * pull
      dy[a] -= oy * pull
      dx[b] += ox * pull
      dy[b] += oy * pull
    }
    const limit = hot * (1 - it / ITERATIONS)
    for (let i = 0; i < n; i++) {
      const mx = dx[i] - xs[i] * GRAVITY
      const my = dy[i] - ys[i] * GRAVITY
      const length = Math.sqrt(mx * mx + my * my)
      if (length === 0) continue
      const move = Math.min(length, limit) / length
      xs[i] += mx * move
      ys[i] += my * move
    }
    meter.work += (n * (n - 1)) / 2 + links.length
    if (meter.work >= SLICE_WORK) {
      meter.work = 0
      yield
    }
  }
  for (let i = 0; i < n; i++) {
    bodies[i].x = xs[i] * STRETCH
    bodies[i].y = ys[i]
  }
}

/** Grid offsets, the nearest first. */
let offsets: [number, number][] | null = null
function spiral(): [number, number][] {
  if (offsets) return offsets
  const all: [number, number][] = []
  for (let j = -RING; j <= RING; j++) {
    for (let i = -RING; i <= RING; i++) all.push([i * STEP_X, j * STEP_Y])
  }
  all.sort(
    (a, b) => a[0] * a[0] + a[1] * a[1] - b[0] * b[0] - b[1] * b[1] || a[1] - b[1] || a[0] - b[0]
  )
  offsets = all
  return all
}

/**
 * Move each box that covers another to the nearest free spot, from the middle out, so the picture
 * keeps its shape and no box hides a title.
 */
function* separate(bodies: Body[]): Generator<void, void> {
  const CELL_X = 360
  const CELL_Y = NODE_HEIGHT + GAP_Y
  const grid = new Map<string, Body[]>()
  const cells = (x: number, y: number, w: number): string[] => {
    const out: string[] = []
    const left = Math.floor((x - w / 2 - GAP_X) / CELL_X)
    const right = Math.floor((x + w / 2 + GAP_X) / CELL_X)
    for (let cx = left; cx <= right; cx++) {
      for (let cy = Math.floor(y / CELL_Y) - 1; cy <= Math.floor(y / CELL_Y) + 1; cy++) {
        out.push(`${cx},${cy}`)
      }
    }
    return out
  }
  const free = (body: Body, x: number, y: number): boolean =>
    cells(x, y, body.w).every((key) =>
      (grid.get(key) ?? []).every(
        (other) =>
          Math.abs(other.x - x) >= (other.w + body.w) / 2 + GAP_X ||
          Math.abs(other.y - y) >= NODE_HEIGHT + GAP_Y
      )
    )

  const order = [...bodies].sort(
    (a, b) => a.x * a.x + a.y * a.y - (b.x * b.x + b.y * b.y) || byCode(a.id, b.id)
  )
  let lowest = 0
  for (let i = 0; i < order.length; i++) {
    const body = order[i]
    const at = spiral().find(([ox, oy]) => free(body, body.x + ox, body.y + oy))
    if (at) {
      body.x += at[0]
      body.y += at[1]
    } else {
      // Nothing free within reach: a row of its own under everything placed.
      body.y = lowest + NODE_HEIGHT + GAP_Y
    }
    lowest = Math.max(lowest, body.y)
    for (const key of cells(body.x, body.y, body.w)) {
      const held = grid.get(key)
      if (held) held.push(body)
      else grid.set(key, [body])
    }
    if ((i + 1) % PLACE_SLICE === 0) yield
  }
}

/** The connected groups of `count` pages: the biggest first, equal sizes by their first page. */
function groupsOf(count: number, links: [number, number][]): number[][] {
  const parent = Array.from({ length: count }, (_, i) => i)
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  for (const [a, b] of links) {
    const [x, y] = [find(a), find(b)]
    if (x !== y) parent[Math.max(x, y)] = Math.min(x, y)
  }
  const groups = new Map<number, number[]>()
  for (let i = 0; i < count; i++) {
    const root = find(i)
    const held = groups.get(root)
    if (held) held.push(i)
    else groups.set(root, [i])
  }
  return [...groups.values()].sort((a, b) => b.length - a.length || a[0] - b[0])
}

/** Two or three pages: the one with most links on top, the others side by side under it. */
function setDown(bodies: Body[], links: [number, number][]): void {
  const degree = bodies.map((_, i) => links.filter(([a, b]) => a === i || b === i).length)
  const first = degree.indexOf(Math.max(...degree))
  bodies[first].x = 0
  bodies[first].y = 0
  const rest = bodies.filter((_, i) => i !== first)
  let left = -(rest.reduce((sum, b) => sum + b.w, 0) + GAP_X * (rest.length - 1)) / 2
  for (const body of rest) {
    body.x = left + body.w / 2
    body.y = NODE_HEIGHT + PAIR_GAP
    left += body.w + GAP_X
  }
}

interface Rect {
  left: number
  top: number
  right: number
  bottom: number
}

const around = (rects: Rect[]): Rect => ({
  left: Math.min(...rects.map((r) => r.left)),
  top: Math.min(...rects.map((r) => r.top)),
  right: Math.max(...rects.map((r) => r.right)),
  bottom: Math.max(...rects.map((r) => r.bottom))
})

/**
 * Move each laid out group to its place: the big ones in rows, biggest first, then the small ones
 * under them in a grid of equal columns.
 */
function pack(groups: Body[][]): void {
  const boxes = groups.map((bodies) => {
    const box = around(
      bodies.map((b) => ({
        left: b.x - b.w / 2,
        top: b.y - NODE_HEIGHT / 2,
        right: b.x + b.w / 2,
        bottom: b.y + NODE_HEIGHT / 2
      }))
    )
    return {
      bodies,
      left: box.left,
      top: box.top,
      width: Math.ceil(box.right - box.left),
      height: Math.ceil(box.bottom - box.top)
    }
  })
  const area = boxes.reduce((sum, b) => sum + (b.width + GROUP_GAP) * (b.height + GROUP_GAP), 0)
  const rowWidth = Math.ceil(Math.max(Math.sqrt(area * ASPECT), ...boxes.map((b) => b.width)))
  const move = (box: (typeof boxes)[number], x: number, y: number): void => {
    for (const body of box.bodies) {
      body.x += x - box.left
      body.y += y - box.top
    }
  }

  const big = boxes.filter((b) => b.bodies.length >= BIG_GROUP)
  let x = 0
  let y = 0
  let tallest = 0
  for (const box of big) {
    if (x > 0 && x + box.width > rowWidth) {
      x = 0
      y += tallest + GROUP_GAP
      tallest = 0
    }
    move(box, x, y)
    x += box.width + GROUP_GAP
    tallest = Math.max(tallest, box.height)
  }

  const small = boxes.filter((b) => b.bodies.length < BIG_GROUP)
  if (!small.length) return
  if (big.length) y += tallest + GROUP_GAP
  const column = Math.max(...small.map((b) => b.width))
  const columns = Math.max(1, Math.floor((rowWidth + SMALL_GAP) / (column + SMALL_GAP)))
  tallest = 0
  small.forEach((box, i) => {
    const at = i % columns
    if (at === 0 && i > 0) {
      y += tallest + SMALL_GAP
      tallest = 0
    }
    move(box, at * (column + SMALL_GAP) + Math.floor((column - box.width) / 2), y)
    tallest = Math.max(tallest, box.height)
  })
}

/** Every group laid out on its own, then packed. */
function* layout(bodies: Body[], links: [number, number][]): Generator<void, void> {
  const meter = { work: 0 }
  const groups = groupsOf(bodies.length, links).map((members) => {
    const at = new Map(members.map((body, i) => [body, i]))
    return {
      bodies: members.map((i) => bodies[i]),
      links: links
        .filter(([a]) => at.has(a))
        .map(([a, b]): [number, number] => [at.get(a)!, at.get(b)!])
    }
  })
  for (const group of groups) {
    if (group.bodies.length < BIG_GROUP) {
      setDown(group.bodies, group.links)
      continue
    }
    yield* forces(group.bodies, group.links, meter)
    yield* separate(group.bodies)
  }
  pack(groups.map((g) => g.bodies))
}

function* build(data: MemoryGraphData): Generator<void, CanvasDocument> {
  // The layout runs over the ids in order, whatever order the pages and links arrive in.
  const bodies: Body[] = data.nodes
    .map((node) => ({
      id: node.id,
      w: boxWidth(memoryGraphLabel(node.title)),
      x: 0,
      y: 0
    }))
    .sort((a, b) => byCode(a.id, b.id))
  const index = new Map(bodies.map((b, i) => [b.id, i]))
  const links = [...data.edges]
    .sort((a, b) => byCode(a.from, b.from) || byCode(a.to, b.to))
    .map((e): [number, number] => [index.get(e.from)!, index.get(e.to)!])

  yield* layout(bodies, links)

  const nodes: CanvasNode[] = data.nodes.map((node) => {
    const body = bodies[index.get(node.id)!]
    return {
      id: node.id,
      shape: 'box',
      x: Math.round(body.x - body.w / 2),
      y: Math.round(body.y - NODE_HEIGHT / 2),
      width: body.w,
      height: NODE_HEIGHT,
      label: memoryGraphLabel(node.title),
      origin: 'agent',
      props: { style: { tone: TONES[node.kind] ?? 'default' } }
    }
  })
  // A colon is in no page id, so an arrow's id is never a node's.
  const edges: CanvasEdge[] = data.edges.map((e, i) => ({
    id: `link:${i}`,
    source: e.from,
    target: e.to,
    origin: 'agent',
    // Straight: routing around boxes costs seconds at a thousand arrows.
    router: 'normal',
    props: { style: { tone: 'muted' } }
  }))
  return { capycanvas: 1, meta: {}, nodes, edges }
}

/** The whole document in one go. */
export function buildMemoryGraphDocument(data: MemoryGraphData): CanvasDocument {
  const steps = build(data)
  let step = steps.next()
  while (!step.done) step = steps.next()
  return step.value
}

/**
 * The same document, giving the window a turn between slices of the layout: `pause` resolves once
 * the turn is over, with `false` when nobody waits for the picture any more (then `null`).
 */
export async function buildMemoryGraphDocumentInSlices(
  data: MemoryGraphData,
  pause: () => Promise<boolean>
): Promise<CanvasDocument | null> {
  const steps = build(data)
  let step = steps.next()
  while (!step.done) {
    if (!(await pause())) return null
    step = steps.next()
  }
  return step.value
}

/** How the view opens: the whole picture, or a readable zoom around a point of it. */
export type MemoryGraphViewport = { fit: true } | { fit: false; zoom: number; x: number; y: number }

/**
 * Fit the whole picture when its labels stay readable in a board of `size`. When they would not,
 * open at {@link MEMORY_GRAPH_MIN_ZOOM} on the biggest group, without showing more than `padding`
 * of nothing past the edge of the picture.
 */
export function memoryGraphView(
  doc: CanvasDocument,
  size: { width: number; height: number },
  padding = 40
): MemoryGraphViewport {
  if (!doc.nodes.length) return { fit: true }
  const rects = doc.nodes.map((n) => ({
    left: n.x,
    top: n.y,
    right: n.x + (n.width ?? 0),
    bottom: n.y + (n.height ?? 0)
  }))
  const all = around(rects)
  const scale = Math.min(
    (size.width - 2 * padding) / (all.right - all.left),
    (size.height - 2 * padding) / (all.bottom - all.top)
  )
  if (scale >= MEMORY_GRAPH_MIN_ZOOM) return { fit: true }

  const index = new Map(doc.nodes.map((n, i) => [n.id, i]))
  const links = doc.edges.map((e): [number, number] => [index.get(e.source)!, index.get(e.target)!])
  const group = around(groupsOf(doc.nodes.length, links)[0].map((i) => rects[i]))
  const margin = padding / MEMORY_GRAPH_MIN_ZOOM
  const centre = (from: number, to: number, lo: number, hi: number, span: number): number => {
    const wanted = (from + to) / 2
    // A group wider than the board is shown from its middle.
    if (to - from >= span) return Math.round(wanted)
    const min = lo - margin + span / 2
    const max = hi + margin - span / 2
    if (min > max) return Math.round((lo + hi) / 2)
    return Math.round(Math.min(Math.max(wanted, min), max))
  }
  return {
    fit: false,
    zoom: MEMORY_GRAPH_MIN_ZOOM,
    x: centre(group.left, group.right, all.left, all.right, size.width / MEMORY_GRAPH_MIN_ZOOM),
    y: centre(group.top, group.bottom, all.top, all.bottom, size.height / MEMORY_GRAPH_MIN_ZOOM)
  }
}
