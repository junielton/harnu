/**
 * The memory graph as a canvas document (memory U4, design.md §6 "Memory pane", the graph tab):
 * one box per page, one arrow per link, placed by a force layout with no randomness, so the same
 * input gives the same document, byte for byte. Pure: no DOM, and type-only imports from main.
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

/** The force layout: how many passes, and how many between two yields. */
const ITERATIONS = 200
const SLICE = 10
/** The distance two linked pages settle at, before the horizontal stretch. */
const IDEAL = 90
/** Boxes are wide and low, so the picture is worked out square and then stretched sideways. */
const STRETCH = 2.4
const GRAVITY = 0.9

/** Room kept between two boxes, so an arrow between them shows. */
const GAP_X = 28
const GAP_Y = 20
/** The grid a covered box is moved on to find a free spot, nearest first. */
const STEP_X = 24
const STEP_Y = 16
const RING = 90
/** Boxes placed between two yields. */
const PLACE_SLICE = 25

export function memoryGraphLabel(title: string): string {
  const chars = [...title]
  return chars.length > LABEL_MAX ? `${chars.slice(0, LABEL_MAX - 1).join('')}…` : title
}

const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

interface Body {
  id: string
  w: number
  /** The centre of the box. */
  x: number
  y: number
}

/** Fruchterman–Reingold on a fixed cooling schedule, with a pull to the centre. */
function* forces(bodies: Body[], links: [number, number][]): Generator<void, void> {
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
    if ((it + 1) % SLICE === 0) yield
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

function* build(data: MemoryGraphData): Generator<void, CanvasDocument> {
  // The layout runs over the ids in order, whatever order the pages and links arrive in.
  const bodies: Body[] = data.nodes
    .map((node) => ({
      id: node.id,
      w: Math.max(
        NODE_MIN_WIDTH,
        [...memoryGraphLabel(node.title)].length * CHAR_WIDTH + NODE_PADDING
      ),
      x: 0,
      y: 0
    }))
    .sort((a, b) => byCode(a.id, b.id))
  const index = new Map(bodies.map((b, i) => [b.id, i]))
  const links = [...data.edges]
    .sort((a, b) => byCode(a.from, b.from) || byCode(a.to, b.to))
    .map((e): [number, number] => [index.get(e.from)!, index.get(e.to)!])

  yield* forces(bodies, links)
  yield* separate(bodies)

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
