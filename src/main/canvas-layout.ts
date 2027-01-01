/**
 * Harnu sizes and places the nodes of a board (canvas map S-3,
 * `docs/specs/2026-12-22-canvas-map/spec.md`), so a session never works out a coordinate.
 *
 * Pure: no file, no window, no Electron, no dependency. The same board gives the same positions.
 * Frames are not nodes here: this places nodes, and the caller then sizes each frame around its own.
 *
 * - {@link nodeSize}: the size of a node from its label, subtitle, icon and shape.
 * - {@link fullLayout}: every node placed again, in `rows` or top to bottom (`down`).
 * - {@link makeRoom}: new nodes slotted into a board that keeps its arrangement.
 * - {@link overlapsOf}: the pairs of nodes that cover one another.
 */

import { ROW_HEIGHT } from '../shared/canvas-box-extras'

export type LayoutDirection = 'rows' | 'down'
export type LayoutMode = 'auto' | LayoutDirection

export interface LayoutNode {
  id: string
  x: number
  y: number
  width: number
  height: number
  /** A `text` shape: with no arrow it is stacked above the flow. */
  text?: boolean
}

export interface LayoutArrow {
  source: string
  target: string
  label?: string
}

export interface LayoutFrame {
  id: string
  around: readonly string[]
}

/** Nodes, arrows and frames, each in document order. */
export interface LayoutBoard {
  nodes: readonly LayoutNode[]
  arrows: readonly LayoutArrow[]
  frames: readonly LayoutFrame[]
}

export type Positions = Map<string, { x: number; y: number }>

/** A row in `rows` is this wide at most. */
const ROW_LIMIT = 1200
/** What a board laid out top to bottom has to fit for `auto` to pick it. */
const DOWN_LIMIT = 1470
const COLUMN_GAP = 60
const STACK_GAP = 32
const LANE_GAP = 72
const ROW_GAP = 96
const LEVEL_GAP = 48
const FRAMED_LEVEL_GAP = 68
/**
 * A clear band this wide ends a row: more than a lane gap, less than a row gap. The pane's
 * router reads it too, so the layout and the arrows agree on what a row is.
 */
export const ROW_BAND = 84
const TEXT_GAP = 12
const TEXT_ABOVE_GAP = 48
const PILL_CLEARANCE = 40
/** An arrow label's pill is this much wider than its text, here and as the pane draws it. */
export const PILL_PADDING = 22
/** What a frame's outline adds around the nodes it names; more on top, for its name. */
export const FRAME_MARGIN = 18
export const FRAME_MARGIN_TOP = 34

// ── sizes ───────────────────────────────────────────────────────────────────

/** `style.fontSize` in px (the pane's own table, `canvas-cells.ts`); 12 by default. */
const FONT_PX: Readonly<Record<string, number>> = { s: 11, m: 12, l: 15, xl: 20 }
const CHAR_WIDTH = 0.62
const LINE_HEIGHT = 1.4
const WRAP_WIDTH = 232
/** Arrow pills and box subtitles are drawn at 11px. */
const SMALL_FONT = 11
const SUBTITLE_HEIGHT = 15.4
/** From this height the pane draws a box's icon above its text. */
const ICON_ABOVE_HEIGHT = 120

/** The estimated width of a word at the subtitle's size, as `nodeSize` counts a subtitle. */
export const smallTextWidth = (text: string): number => text.length * CHAR_WIDTH * SMALL_FONT

/** Up to an even px; the rounding first keeps float error from adding two. */
const even = (n: number): number => Math.ceil(Math.round(n * 1000) / 2000) * 2
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n))

/** The length of each line: the label's own breaks, then word wrap at `max` characters. */
function lineLengths(label: string, max: number): number[] {
  return label.split('\n').flatMap((line) => {
    if (line.length <= max) return [line.length]
    const out: number[] = []
    let length = 0
    for (const word of line.split(' ')) {
      if (length > 0 && length + 1 + word.length <= max) {
        length += 1 + word.length
        continue
      }
      if (length > 0) out.push(length)
      length = word.length
      while (length > max) {
        out.push(max)
        length -= max
      }
    }
    if (length > 0) out.push(length)
    return out
  })
}

export interface NodeSizeInput {
  shape: string
  label?: string
  subtitle?: string
  icon?: boolean
  /** `style.fontSize`: `s`, `m`, `l` or `xl`. */
  fontSize?: string
  /** What the caller gave; only a dimension left out is computed. */
  width?: number
  height?: number
  /** Used by the shapes with no text to measure (image, card). */
  defaultSize: { width: number; height: number }
  /** A box with extras: the least width its bottom row needs (`leastRowWidth`). */
  row?: number
}

export function nodeSize(input: NodeSizeInput): { width: number; height: number } {
  const font = FONT_PX[input.fontSize ?? 'm'] ?? FONT_PX.m
  const { shape, width, height } = input
  const given = (w: number, h: number): { width: number; height: number } => ({
    width: width ?? even(w),
    height: height ?? even(h)
  })

  const wraps = shape === 'box' || shape === 'ellipse' || shape === 'diamond'
  if (!wraps && shape !== 'text') {
    return { width: width ?? input.defaultSize.width, height: height ?? input.defaultSize.height }
  }
  const max = wraps ? Math.floor(WRAP_WIDTH / (CHAR_WIDTH * font)) : Infinity
  const lines = lineLengths(input.label ?? '', max)
  const textWidth = Math.max(0, ...lines) * CHAR_WIDTH * font
  const textHeight = Math.max(1, lines.length) * LINE_HEIGHT * font

  if (shape === 'text') return given(textWidth + 8, textHeight + 8)
  if (shape === 'ellipse') {
    return given(Math.max(132, textWidth / 0.7), Math.max(64, textHeight / 0.7))
  }
  if (shape === 'diamond') {
    return given(Math.max(132, textWidth / 0.5), Math.max(80, textHeight / 0.5))
  }

  const subtitled = input.subtitle !== undefined && input.subtitle !== ''
  const wide = Math.max(textWidth, (input.subtitle?.length ?? 0) * CHAR_WIDTH * SMALL_FONT)
  const plain = Math.max(52, textHeight + 28 + (subtitled ? SUBTITLE_HEIGHT : 0))
  const above = input.icon === true && (height ?? plain) >= ICON_ABOVE_HEIGHT
  const beside = input.icon === true && !above
  const size = given(
    beside ? clamp(wide + 84, 132, 316) : clamp(wide + 48, 132, 280),
    above ? plain + 32 : plain
  )
  if (!input.row) return size
  // The row takes its own height under the text, and may need the box wider than the text does.
  return {
    width: width ?? Math.max(size.width, even(input.row)),
    height: height ?? size.height + ROW_HEIGHT
  }
}

/** The width of an arrow label's pill. */
function pillWidth(label: string): number {
  return even(Math.max(...lineLengths(label, Infinity)) * CHAR_WIDTH * SMALL_FONT + PILL_PADDING)
}

// ── shared ──────────────────────────────────────────────────────────────────

const right = (n: LayoutNode): number => n.x + n.width
const bottom = (n: LayoutNode): number => n.y + n.height
const centreX = (n: LayoutNode): number => n.x + n.width / 2
const centreY = (n: LayoutNode): number => n.y + n.height / 2

function frameIndex(frames: readonly LayoutFrame[]): Map<string, LayoutFrame> {
  const out = new Map<string, LayoutFrame>()
  for (const frame of frames) {
    for (const id of frame.around) if (!out.has(id)) out.set(id, frame)
  }
  return out
}

/** Turn a quarter: a `down` board is a `rows` board with x and y swapped. */
function turn(n: LayoutNode): void {
  ;[n.x, n.y] = [n.y, n.x]
  ;[n.width, n.height] = [n.height, n.width]
}

function widestPill(arrows: readonly LayoutArrow[]): number {
  return Math.max(0, ...arrows.map((a) => (a.label ? pillWidth(a.label) : 0)))
}

/** The pairs of nodes that share more than 1px in both directions, in document order. */
export function overlapsOf(nodes: readonly LayoutNode[]): [string, string][] {
  const out: [string, string][] = []
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i]
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j]
      if (
        Math.min(right(a), right(b)) - Math.max(a.x, b.x) > 1 &&
        Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y) > 1
      ) {
        out.push([a.id, b.id])
      }
    }
  }
  return out
}

// ── the full layout ─────────────────────────────────────────────────────────

/**
 * The arrows that close a loop: walk depth-first, in file order, from each node no arrow enters
 * (a group with none starts at its first node). One that reaches a node still on the path closes it.
 */
export function loopArrows(
  ids: readonly string[],
  arrows: readonly LayoutArrow[]
): Set<LayoutArrow> {
  const out = new Map<string, LayoutArrow[]>(ids.map((id) => [id, []]))
  const entered = new Set<string>()
  for (const a of arrows) {
    out.get(a.source)!.push(a)
    entered.add(a.target)
  }
  const loops = new Set<LayoutArrow>()
  const state = new Map<string, 'open' | 'done'>()
  const walk = (start: string): void => {
    if (state.has(start)) return
    state.set(start, 'open')
    const path = [{ id: start, next: 0 }]
    while (path.length > 0) {
      const here = path[path.length - 1]
      const arrow = out.get(here.id)![here.next++]
      if (!arrow) {
        state.set(here.id, 'done')
        path.pop()
      } else if (state.get(arrow.target) === 'open') {
        loops.add(arrow)
      } else if (!state.has(arrow.target)) {
        state.set(arrow.target, 'open')
        path.push({ id: arrow.target, next: 0 })
      }
    }
  }
  for (const id of ids) if (!entered.has(id)) walk(id)
  for (const id of ids) walk(id)
  return loops
}

/** Each node's column: the longest path to it, never left of its `floor`. */
function columnsOf(
  ids: readonly string[],
  forward: readonly LayoutArrow[],
  floor: ReadonlyMap<string, number>
): Map<string, number> {
  const waiting = new Map<string, number>(ids.map((id) => [id, 0]))
  const out = new Map<string, string[]>(ids.map((id) => [id, []]))
  for (const a of forward) {
    waiting.set(a.target, waiting.get(a.target)! + 1)
    out.get(a.source)!.push(a.target)
  }
  const column = new Map<string, number>(ids.map((id) => [id, floor.get(id) ?? 0]))
  const ready = ids.filter((id) => waiting.get(id) === 0)
  for (let i = 0; i < ready.length; i++) {
    for (const next of out.get(ready[i])!) {
      column.set(next, Math.max(column.get(next)!, column.get(ready[i])! + 1))
      waiting.set(next, waiting.get(next)! - 1)
      if (waiting.get(next) === 0) ready.push(next)
    }
  }
  return column
}

/** The nodes that one arrow or more lead to, from any node of `from`. */
function reachedFrom(
  from: readonly string[],
  out: ReadonlyMap<string, readonly string[]>
): Set<string> {
  const reached = new Set<string>()
  const queue = [...from]
  for (let i = 0; i < queue.length; i++) {
    for (const next of out.get(queue[i]) ?? []) {
      if (!reached.has(next)) {
        reached.add(next)
        queue.push(next)
      }
    }
  }
  return reached
}

/**
 * Columns, with every frame that follows another (and is not followed by it) starting after all
 * of that one's columns. Empty columns are then closed up.
 */
function framedColumns(
  ids: readonly string[],
  forward: readonly LayoutArrow[],
  frames: readonly string[][]
): Map<string, number> {
  const out = new Map<string, string[]>()
  for (const a of forward) out.set(a.source, [...(out.get(a.source) ?? []), a.target])
  // One walk per frame: one per pair of frames froze the app on a board with hundreds.
  const follows = frames.map((from, i) => {
    const reached = reachedFrom(from, out)
    return frames.map((to, j) => i !== j && to.some((id) => reached.has(id)))
  })
  const floor = new Map<string, number>()
  let column = columnsOf(ids, forward, floor)
  // Bounded: frames that follow one another in a ring would push each other for ever.
  for (let pass = 0; pass <= frames.length; pass++) {
    let pushed = false
    frames.forEach((a, i) => {
      frames.forEach((b, j) => {
        if (!follows[i][j] || follows[j][i]) return
        const start = Math.max(...a.map((id) => column.get(id)!)) + 1
        if (Math.min(...b.map((id) => column.get(id)!)) >= start) return
        for (const id of b) floor.set(id, Math.max(floor.get(id) ?? 0, start))
        column = columnsOf(ids, forward, floor)
        pushed = true
      })
    })
    if (!pushed) break
  }
  const used = [...new Set(column.values())].sort((a, b) => a - b)
  return new Map(ids.map((id) => [id, used.indexOf(column.get(id)!)]))
}

const stackHeight = (nodes: readonly LayoutNode[]): number =>
  nodes.reduce((sum, n) => sum + n.height, 0) + STACK_GAP * Math.max(0, nodes.length - 1)

/** Something that takes a vertical slot of a row. */
interface Slot {
  height: number
  place: (top: number) => void
}

interface LaneGroup {
  frames: LayoutFrame[]
  first: number
  last: number
}

/**
 * Place the nodes that take part in the flow, from 0, 0, writing into them. With `down` the nodes
 * arrive already turned, the flow never wraps and the gaps are the ones of levels.
 * Returns whether a row was wrapped or a frame folded.
 */
function placeFlow(
  nodes: readonly LayoutNode[],
  arrows: readonly LayoutArrow[],
  frames: readonly LayoutFrame[],
  down: boolean
): boolean {
  if (nodes.length === 0) return false
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const frameOf = frameIndex(frames)
  const joined = new Set(arrows.flatMap((a) => [a.source, a.target]))
  const ids = nodes.filter((n) => joined.has(n.id)).map((n) => n.id)
  const loops = loopArrows(ids, arrows)
  const forward = arrows.filter((a) => !loops.has(a))
  const column = framedColumns(
    ids,
    forward,
    frames.map((f) => f.around.filter((id) => joined.has(id)))
  )
  // A framed node with no arrow goes to the bottom of its frame's last column.
  const unjoined = nodes.filter((n) => !joined.has(n.id))
  for (const n of unjoined) {
    const frame = frameOf.get(n.id)!
    column.set(n.id, Math.max(...frame.around.map((id) => (joined.has(id) ? column.get(id)! : 0))))
  }

  const count = Math.max(...column.values()) + 1
  const columns: LayoutNode[][] = Array.from({ length: count }, () => [])
  for (const n of nodes) if (joined.has(n.id)) columns[column.get(n.id)!].push(n)
  // Within a column: by where the nodes before it stack, then document order.
  const stackIndex = new Map<string, number>()
  const before = new Map<string, string[]>()
  for (const a of forward) before.set(a.target, [...(before.get(a.target) ?? []), a.source])
  for (const members of columns) {
    const weight = (n: LayoutNode): number => {
      const at = (before.get(n.id) ?? []).map((id) => stackIndex.get(id)!)
      return at.length ? at.reduce((s, i) => s + i, 0) / at.length : Number.MAX_SAFE_INTEGER
    }
    const weights = new Map(members.map((n) => [n.id, weight(n)]))
    members.sort((a, b) => weights.get(a.id)! - weights.get(b.id)!)
    members.forEach((n, i) => stackIndex.set(n.id, i))
  }
  for (const n of unjoined) columns[column.get(n.id)!].push(n)

  const range = (frame: LayoutFrame): [number, number] => {
    const at = frame.around.filter((id) => byId.has(id)).map((id) => column.get(id)!)
    return [Math.min(...at), Math.max(...at)]
  }
  // Frames that share a column, directly or through another, take one lane each in one group.
  const groups: LaneGroup[] = []
  for (const frame of [...frames].sort((a, b) => range(a)[0] - range(b)[0])) {
    const [first, last] = range(frame)
    const group = groups.find((g) => first <= g.last && last >= g.first)
    if (group) {
      group.frames.push(frame)
      group.first = Math.min(group.first, first)
      group.last = Math.max(group.last, last)
    } else groups.push({ frames: [frame], first, last })
  }
  for (const g of groups) g.frames.sort((a, b) => frames.indexOf(a) - frames.indexOf(b))

  const widths = columns.map((members) => Math.max(0, ...members.map((n) => n.width)))
  const framesAt = (c: number): string =>
    frames
      .filter((f) => range(f)[0] <= c && c <= range(f)[1])
      .map((f) => f.id)
      .join(' ')
  const gapAfter = (c: number): number => {
    if (down) return framesAt(c) === framesAt(c + 1) ? LEVEL_GAP : FRAMED_LEVEL_GAP
    const between = arrows.filter((a) => {
      const [s, t] = [column.get(a.source), column.get(a.target)]
      return (s === c && t === c + 1) || (s === c + 1 && t === c)
    })
    return Math.max(COLUMN_GAP, widestPill(between) + PILL_CLEARANCE)
  }
  const widthOf = (cs: readonly number[]): number =>
    cs.reduce((sum, c, i) => sum + widths[c] + (i ? gapAfter(c - 1) : 0), 0)

  // A row takes whole blocks: the columns of one lane group, or one column.
  const blocks: number[][] = []
  for (let c = 0; c < count; c++) {
    if (groups.some((g) => g.first < c && c <= g.last)) blocks[blocks.length - 1].push(c)
    else blocks.push([c])
  }
  const rows: number[][] = []
  let width = 0
  for (const block of blocks) {
    const gap = rows.length ? gapAfter(block[0] - 1) : 0
    if (rows.length && (down || width + gap + widthOf(block) <= ROW_LIMIT)) {
      rows[rows.length - 1].push(...block)
      width += gap + widthOf(block)
      continue
    }
    const row = rows[rows.length - 1]
    const fork = row?.[row.length - 1]
    // A fork moves to the new row together with its branches.
    const moves =
      fork !== undefined &&
      row.length > 1 &&
      !columns[fork].some((n) => frameOf.has(n.id)) &&
      columns[fork].some(
        (n) =>
          forward.filter((a) => a.source === n.id && column.get(a.target) === block[0]).length > 1
      )
    if (moves) row.pop()
    const next = moves ? [fork, ...block] : [...block]
    rows.push(next)
    width = widthOf(next)
  }

  let top = 0
  let folded = false
  for (const row of rows) {
    const left = new Map<number, number>()
    row.reduce((x, c) => {
      left.set(c, x)
      return x + widths[c] + gapAfter(c)
    }, 0)
    const put = (members: readonly LayoutNode[], c: number, y: number): void => {
      for (const n of members) {
        n.x = left.get(c)! + (widths[c] - n.width) / 2
        n.y = y
        y += n.height + STACK_GAP
      }
    }
    const slots: Slot[] = []
    const here = groups.filter((g) => row.includes(g.first))
    for (const group of here) {
      const own = row.filter((c) => c >= group.first && c <= group.last)
      // Wider than a row, the group folds: its columns go on in a new line of the same frames.
      const lines: number[][] = [own]
      if (!down && widthOf(own) > ROW_LIMIT) {
        const start = left.get(group.first)!
        lines.length = 0
        let used = 0
        for (const c of own) {
          const line = lines[lines.length - 1]
          const more = line ? gapAfter(c - 1) + widths[c] : widths[c]
          if (line && start + used + more <= ROW_LIMIT) {
            left.set(c, start + used + gapAfter(c - 1))
            line.push(c)
            used += more
          } else {
            left.set(c, start)
            lines.push([c])
            used = widths[c]
          }
        }
        folded ||= lines.length > 1
      }
      /** A lane, as tall as its lines; a line where it has no node takes no room. */
      const lane = (pick: (n: LayoutNode) => boolean, centred: boolean): Slot => {
        const filled = lines
          .map((line) => line.map((c) => ({ c, members: columns[c].filter(pick) })))
          .map((cells) => ({
            cells,
            height: Math.max(0, ...cells.map((cell) => stackHeight(cell.members)))
          }))
          .filter((line) => line.height > 0)
        return {
          height:
            filled.reduce((sum, line) => sum + line.height, 0) +
            ROW_GAP * Math.max(0, filled.length - 1),
          place: (y) => {
            for (const line of filled) {
              for (const { c, members } of line.cells) {
                put(members, c, y + (centred ? (line.height - stackHeight(members)) / 2 : 0))
              }
              y += line.height + ROW_GAP
            }
          }
        }
      }
      const lanes = group.frames.map((f) => lane((n) => frameOf.get(n.id) === f, true))
      const rest = lane((n) => !group.frames.includes(frameOf.get(n.id)!), false)
      if (rest.height > 0) lanes.push(rest)
      slots.push({
        height: lanes.reduce((sum, l) => sum + l.height, 0) + LANE_GAP * (lanes.length - 1),
        place: (y) => {
          for (const l of lanes) {
            l.place(y)
            y += l.height + LANE_GAP
          }
        }
      })
    }
    for (const c of row) {
      if (here.some((g) => c >= g.first && c <= g.last)) continue
      const members = columns[c]
      slots.push({ height: stackHeight(members), place: (y) => put(members, c, y) })
    }
    const height = Math.max(0, ...slots.map((s) => s.height))
    for (const slot of slots) slot.place(top + (height - slot.height) / 2)
    top += height + ROW_GAP
  }
  return rows.length > 1 || folded
}

/** Fill rows from 0 across with `items`, centred on their row; returns where the next row goes. */
function placeInRows<T>(
  items: readonly T[],
  size: (item: T) => { width: number; height: number },
  place: (item: T, x: number, y: number) => void,
  gap: number,
  top: number
): number {
  let line: { item: T; x: number }[] = []
  let width = 0
  const flush = (): void => {
    if (line.length === 0) return
    const height = Math.max(...line.map((e) => size(e.item).height))
    for (const { item, x } of line) place(item, x, top + (height - size(item).height) / 2)
    top += height + ROW_GAP
    line = []
    width = 0
  }
  for (const item of items) {
    if (line.length && width + gap + size(item).width > ROW_LIMIT) flush()
    const x = line.length ? width + gap : 0
    line.push({ item, x })
    width = x + size(item).width
  }
  flush()
  return top
}

/** Every node placed, with the result's top left at 0, 0. */
function arrange(board: LayoutBoard, down: boolean): { nodes: LayoutNode[]; wrapped: boolean } {
  const nodes = board.nodes.map((n) => ({ ...n }))
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const arrows = board.arrows.filter((a) => byId.has(a.source) && byId.has(a.target))
  const joined = new Set(arrows.flatMap((a) => [a.source, a.target]))
  const frames = board.frames.map((f) => ({
    id: f.id,
    around: f.around.filter((id) => byId.has(id))
  }))
  const flowFrames = frames.filter((f) => f.around.some((id) => joined.has(id)))
  const frameOf = frameIndex(frames)
  const inFlow = new Set([...joined, ...flowFrames.flatMap((f) => f.around)])

  const flow = nodes.filter((n) => inFlow.has(n.id))
  if (down) flow.forEach(turn)
  const wrapped = placeFlow(flow, arrows, flowFrames, down)
  if (down) flow.forEach(turn)

  const loose = nodes.filter((n) => !inFlow.has(n.id))
  let above = -TEXT_ABOVE_GAP
  for (const t of loose.filter((n) => n.text && !frameOf.has(n.id)).reverse()) {
    above -= t.height
    t.x = 0
    t.y = above
    above -= TEXT_GAP
  }
  let top = flow.length ? Math.max(...flow.map(bottom)) + ROW_GAP : 0
  top = placeInRows(
    loose.filter((n) => !n.text && !frameOf.has(n.id)),
    (n) => n,
    (n, x, y) => {
      n.x = x
      n.y = y
    },
    COLUMN_GAP,
    top
  )
  // Frames whose nodes have no arrow come last, side by side, each a stack of its own nodes.
  const stacks = frames
    .filter((f) => !flowFrames.includes(f) && f.around.length > 0)
    .map((f) => nodes.filter((n) => f.around.includes(n.id)))
  placeInRows(
    stacks,
    (members) => ({
      width: Math.max(...members.map((n) => n.width)),
      height: stackHeight(members)
    }),
    (members, x, y) => {
      const width = Math.max(...members.map((n) => n.width))
      for (const n of members) {
        n.x = x + (width - n.width) / 2
        n.y = y
        y += n.height + STACK_GAP
      }
    },
    LANE_GAP,
    top
  )

  const minX = Math.min(0, ...nodes.map((n) => n.x))
  const minY = Math.min(...nodes.map((n) => n.y))
  for (const n of nodes) {
    n.x -= minX
    n.y -= minY
  }
  return { nodes, wrapped }
}

const positionsOf = (nodes: readonly LayoutNode[], origin: { x: number; y: number }): Positions =>
  new Map(
    nodes.map((n) => [
      n.id,
      // the small addition keeps float error from rounding a whole number down
      { x: Math.floor(origin.x + n.x + 1e-6), y: Math.floor(origin.y + n.y + 1e-6) }
    ])
  )

/**
 * Every node placed again. `auto` reads left to right when the flow fits one row; otherwise top to
 * bottom when that fits {@link DOWN_LIMIT} both ways, and in several rows when it does not.
 */
export function fullLayout(
  board: LayoutBoard,
  mode: LayoutMode,
  origin: { x: number; y: number }
): { direction: LayoutDirection; positions: Positions } {
  if (board.nodes.length === 0) {
    return { direction: mode === 'down' ? 'down' : 'rows', positions: new Map() }
  }
  let direction: LayoutDirection = mode === 'down' ? 'down' : 'rows'
  let result = arrange(board, direction === 'down')
  if (mode === 'auto' && result.wrapped) {
    const down = arrange(board, true)
    const fits =
      Math.max(...down.nodes.map(right)) <= DOWN_LIMIT &&
      Math.max(...down.nodes.map(bottom)) <= DOWN_LIMIT
    if (fits) {
      direction = 'down'
      result = down
    }
  }
  return { direction, positions: positionsOf(result.nodes, origin) }
}

// ── making room ─────────────────────────────────────────────────────────────

/** Groups of nodes with no clear band of {@link ROW_BAND} or more running through them. */
function rowsOf(nodes: readonly LayoutNode[]): LayoutNode[][] {
  const out: LayoutNode[][] = []
  let end = -Infinity
  for (const n of [...nodes].sort((a, b) => a.y - b.y)) {
    if (out.length === 0 || n.y - end >= ROW_BAND) out.push([n])
    else out[out.length - 1].push(n)
    end = Math.max(end, bottom(n))
  }
  return out
}

const sameColumn = (a: LayoutNode, b: LayoutNode): boolean => Math.abs(centreX(a) - centreX(b)) < 1

/**
 * A new node can be wider than the column it joins. Where it comes closer than the column gap to a
 * node of another column that it meets, room is made: what is on its right moves right; for one on
 * its left, its own column and everything after it does. Column mates stay together.
 */
function makeColumnRoom(
  n: LayoutNode,
  row: readonly LayoutNode[],
  meets: (m: LayoutNode) => boolean,
  gapTo: (m: LayoutNode) => number
): void {
  const near = row.filter((m) => !sameColumn(m, n) && meets(m))
  const onTheRight = (m: LayoutNode): boolean => !sameColumn(m, n) && centreX(m) > centreX(n)

  const before = near.filter((m) => centreX(m) < centreX(n))
  const short = Math.ceil(Math.max(0, ...before.map((m) => right(m) + gapTo(m) - n.x)))
  if (short > 0) {
    const moving = [n, ...row.filter((m) => sameColumn(m, n) || onTheRight(m))]
    for (const m of moving) m.x += short
  }

  const after = near.filter(onTheRight)
  const missing = Math.ceil(Math.max(0, ...after.map((m) => right(n) + gapTo(m) - m.x)))
  if (missing > 0) for (const m of row.filter(onTheRight)) m.x += missing
}

/** Put one new node next to the placed node its arrows join it to, and push what is in the way. */
function insert(
  n: LayoutNode,
  placed: LayoutNode[],
  arrows: readonly LayoutArrow[],
  points: (source: string, target: string) => boolean,
  frameOf: ReadonlyMap<string, LayoutFrame>,
  down: boolean
): void {
  const rowOf = (m: LayoutNode): LayoutNode[] => rows.find((row) => row.includes(m))!
  const sameFrame = (m: LayoutNode): boolean => frameOf.get(m.id) === frameOf.get(n.id)
  const outsideFrameOf = (m: LayoutNode): boolean => frameOf.has(m.id) && !sameFrame(m)
  const tied = placed.filter((m) => points(m.id, n.id) || points(n.id, m.id))
  const whole = new Set(tied.filter(outsideFrameOf).map((m) => frameOf.get(m.id)!))
  const rows = rowsOf(placed)
  const gaps = rows.map((row, i) =>
    i === 0 ? 0 : Math.min(...row.map((m) => m.y)) - Math.max(...rows[i - 1].map(bottom))
  )
  const stackGap = (m: LayoutNode): number => (sameFrame(m) ? STACK_GAP : LANE_GAP)
  /** Across the reading direction: closer than a stack gap, or `n` on another frame's outline. */
  const meets = (m: LayoutNode): boolean => {
    if (n.y < bottom(m) + STACK_GAP && m.y < bottom(n) + STACK_GAP) return true
    if (!outsideFrameOf(m)) return false
    const own = frameNodes(m)
    const top = Math.min(...own.map((o) => o.y)) - (down ? FRAME_MARGIN : FRAME_MARGIN_TOP)
    return n.y <= Math.max(...own.map(bottom)) + FRAME_MARGIN && bottom(n) >= top
  }
  const frameNodes = (m: LayoutNode): LayoutNode[] =>
    placed.filter((o) => frameOf.get(o.id) === frameOf.get(m.id))
  /** Whose edges stand in for `m`'s own: outside its frame, the frame's, on every line of it. */
  const standIns = (m: LayoutNode): LayoutNode[] => (outsideFrameOf(m) ? frameNodes(m) : [m])
  const leftOf = (m: LayoutNode): number => Math.min(...standIns(m).map((o) => o.x))
  const rightOf = (m: LayoutNode): number => Math.max(...standIns(m).map(right))
  const bottomOf = (m: LayoutNode): number => Math.max(...standIns(m).map(bottom))
  const gapTo = (others: readonly LayoutNode[]): number => {
    if (down) return others.every(sameFrame) ? LEVEL_GAP : FRAMED_LEVEL_GAP
    const ids = new Set(others.map((m) => m.id))
    const between = arrows.filter(
      (a) => (a.source === n.id && ids.has(a.target)) || (a.target === n.id && ids.has(a.source))
    )
    return Math.max(COLUMN_GAP, widestPill(between) + PILL_CLEARANCE)
  }

  /** A line of the board, with the other lines of the frames `n` stands outside of. */
  const reaching = (line: LayoutNode[]): LayoutNode[] =>
    placed.filter((m) => rowOf(m) === line || whole.has(frameOf.get(m.id)!))

  // the line the new node joins
  let row: LayoutNode[]
  let beside: LayoutNode | undefined
  let after: LayoutNode | undefined
  const pointing = placed.filter((m) => points(m.id, n.id))
  if (pointing.length > 0) {
    const p = pointing.reduce((a, b) => (rightOf(b) > rightOf(a) ? b : a))
    row = rowOf(p)
    const taken = reaching(row).filter(
      (q) => q.x >= right(p) && points(p.id, q.id) && !points(n.id, q.id)
    )
    if (taken.length > 0) {
      beside = taken.reduce((a, b) => (bottom(b) > bottom(a) ? b : a))
      n.x = Math.floor(centreX(beside) - n.width / 2)
      n.y = Math.ceil(bottomOf(beside) + stackGap(beside))
    } else {
      after = p
      n.x = Math.ceil(rightOf(p) + gapTo(standIns(p)))
      n.y = Math.floor(centreY(p) - n.height / 2)
    }
  } else {
    const s = placed
      .filter((m) => points(n.id, m.id))
      .reduce((a, b) => (leftOf(b) < leftOf(a) ? b : a))
    row = rowOf(s)
    n.x = Math.floor(leftOf(s))
    n.y = Math.floor(centreY(s) - n.height / 2)
  }

  if (beside) {
    // Down: what sits under it in the same column moves, a framed node with its whole frame.
    const anchorBottom = bottomOf(beside)
    // under a whole frame, the line joined is its last one
    row = rowOf(standIns(beside).reduce((a, b) => (bottom(b) > bottom(a) ? b : a)))
    const under = row.filter((m) => m.y >= anchorBottom - 1 && sameColumn(m, beside))
    const missing = Math.max(
      0,
      ...under.map((m) => bottom(n) + stackGap(m) - Math.min(...standIns(m).map((o) => o.y)))
    )
    const moving = new Set(under.flatMap((m) => standIns(m)))
    for (const m of moving) m.y += Math.ceil(missing)
  } else {
    // Sideways: nothing moves unless `n` meets something closer than its gap. Then what starts at
    // or after it, or under it, moves right, column mates together.
    // A frame that is pushed goes as one, so what stands on any of its lines is in reach.
    const lines = new Set([
      row,
      ...rows.filter((line) => line.some((m) => whole.has(frameOf.get(m.id)!)))
    ])
    const others = placed.filter((m) => lines.has(rowOf(m)) && m !== after)
    const inWay = others.filter(
      (m) => m.x >= n.x || (right(m) > n.x && m.x < right(n) && bottom(m) > n.y && m.y < bottom(n))
    )
    if (inWay.some((m) => meets(m) && m.x - right(n) < gapTo([m]))) {
      const nearest = Math.min(...inWay.map((m) => m.x))
      const missing = right(n) + gapTo(inWay.filter((m) => m.x - nearest < 1)) - nearest
      if (missing > 0) {
        const moving = others.filter((m) => inWay.some((o) => o === m || sameColumn(o, m)))
        for (const m of moving) m.x += Math.ceil(missing)
      }
    }
  }

  makeColumnRoom(n, reaching(row), meets, (m) => gapTo([m]))

  // Rows: the row that grew, and those below, move down until each gap is what it was.
  row.push(n)
  for (let i = Math.max(1, rows.indexOf(row)); i < rows.length; i++) {
    const missing =
      Math.max(...rows[i - 1].map(bottom)) + gaps[i] - Math.min(...rows[i].map((m) => m.y))
    if (missing > 0) for (const m of rows[i]) m.y += Math.ceil(missing)
  }
  placed.push(n)
}

/**
 * Place the `added` nodes of a board that keeps its arrangement, moving only what must move. At
 * least one node of the board is not in `added`. Returns the position of every node.
 */
export function makeRoom(
  board: LayoutBoard,
  added: readonly string[],
  direction: LayoutDirection
): Positions {
  const down = direction === 'down'
  const nodes = board.nodes.map((n) => ({ ...n }))
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const arrows = board.arrows.filter((a) => byId.has(a.source) && byId.has(a.target))
  const frameOf = frameIndex(board.frames)
  const pending = added.map((id) => byId.get(id)!)
  const placed = nodes.filter((n) => !pending.includes(n))

  const pairs = new Set(arrows.map((a) => `${a.source}\0${a.target}`))
  const points = (source: string, target: string): boolean => pairs.has(`${source}\0${target}`)
  const neighbours = new Map<string, string[]>()
  for (const { source, target } of arrows) {
    neighbours.set(source, [...(neighbours.get(source) ?? []), target])
    neighbours.set(target, [...(neighbours.get(target) ?? []), source])
  }
  const onBoard = new Set(placed.map((n) => n.id))

  if (down) nodes.forEach(turn)
  for (;;) {
    const at = pending.findIndex((n) => neighbours.get(n.id)?.some((id) => onBoard.has(id)))
    if (at < 0) break
    const next = pending.splice(at, 1)[0]
    insert(next, placed, arrows, points, frameOf, down)
    onBoard.add(next.id)
  }
  if (down) nodes.forEach(turn)

  // Joined to nothing on the board: a block of its own, under the board at its left edge.
  if (pending.length > 0) {
    const origin = {
      x: Math.min(...placed.map((n) => n.x)),
      y: Math.max(...placed.map(bottom)) + ROW_GAP
    }
    const block = fullLayout(
      { nodes: pending, arrows, frames: board.frames },
      direction,
      origin
    ).positions
    for (const n of pending) Object.assign(n, block.get(n.id))
  }
  return new Map(nodes.map((n) => [n.id, { x: n.x, y: n.y }]))
}
