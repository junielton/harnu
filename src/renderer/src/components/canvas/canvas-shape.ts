/**
 * Shaping a path by hand (arrows spec, S-6; `design.md` §6 "Shaping a path"): which kind of
 * shaping an arrow takes, where its dots are, and what a drag, a release and a double press
 * make of its bends or runs. Pure, in board units; distances the operator feels are given in
 * screen pixels with the zoom. No DOM and no library here.
 */
import {
  MAX_ARROW_BENDS,
  MAX_ARROW_RUNS,
  type CanvasBend,
  type CanvasRun
} from '../../../../main/canvas-path'
import { pointAt } from './canvas-route'
import { nearestOnLine } from './canvas-arrow'
import {
  drawsPath,
  linePoints,
  type DrawnRun,
  type LinePath,
  type LinePoint,
  type LineShaping
} from './canvas-line'

/** Neighbours this far apart on screen have a dot between them that adds a bend. */
const ADD_APART = 70
/** A run this long on screen has a dot in its middle. */
const RUN_LONG = 24
/** A dragged run this near the next one the same way joins it. */
export const RUN_SNAP = 6
/** A bend released this near the straight line between its neighbours is removed. */
export const BEND_FLAT = 6
/** How far a dot keeps from the label. */
const LABEL_CLEAR = 10
/** A stretch this far off level or upright is neither, in board units. */
const SQUARE = 0.5

/** What of a drawn arrow a drag can take hold of. */
export type Drawn =
  | {
      by: 'bends'
      bends: CanvasBend[]
      /** The drawn line between each pair of neighbours (ends and bends), as points. */
      gaps: LinePoint[][]
    }
  | {
      by: 'runs'
      /** The list the path is drawn through; `null` when it is drawn by none. */
      runs: CanvasRun[] | null
      pieces: DrawnRun[]
    }

export interface ShapeDot {
  /** A bend, the place of a new one, or a run. */
  kind: 'bend' | 'add' | 'run'
  /** The bend, the gap or the piece it stands for. */
  at: number
  /** Where that is on the line. */
  x: number
  y: number
  /** It holds something the operator put there: hollow, and a double press takes it away. */
  kept: boolean
}

/** What a drag changes, decided when it starts. */
export type ShapePlan =
  | { by: 'bends'; bends: CanvasBend[]; index: number; offset: LinePoint }
  | { by: 'runs'; runs: CanvasRun[]; pieces: DrawnRun[]; piece: number }

/** What a gesture leaves the arrow with; an empty list means none. */
export type Shaped = { bends: CanvasBend[] } | { runs: CanvasRun[] }

const distance = (a: LinePoint, b: LinePoint): number => Math.hypot(a.x - b.x, a.y - b.y)

/** The nearest point of the segment `a`–`b` to `p`. */
function onSegment(p: LinePoint, a: LinePoint, b: LinePoint): LinePoint {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length = dx * dx + dy * dy
  const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0
  return { x: a.x + dx * t, y: a.y + dy * t }
}

const axisOf = (a: LinePoint, b: LinePoint): 'h' | 'v' | null =>
  Math.abs(a.y - b.y) < SQUARE ? 'h' : Math.abs(a.x - b.x) < SQUARE ? 'v' : null

/** The stretches of a drawn polyline, when it is made of level and upright ones only. */
export function runsOfPoints(points: readonly LinePoint[]): DrawnRun[] | null {
  const runs: DrawnRun[] = []
  for (let i = 1; i < points.length; i++) {
    const [from, to] = [points[i - 1], points[i]]
    if (distance(from, to) < SQUARE) continue
    const axis = axisOf(from, to)
    if (!axis) return null
    const last = runs.at(-1)
    if (last?.axis === axis) last.to = to
    else runs.push({ axis, from, to, index: null, slot: 0 })
  }
  return runs
}

/**
 * What a drag takes hold of. An arrow that draws through bends, or is `straight` or `curve`,
 * bends; one that draws through runs, or is `elbow`, moves runs. An automatic arrow nobody
 * shaped moves runs when what Harnu drew is level and upright runs with a corner.
 *
 * `path` is what `canvas-line.ts` draws. Without one, Harnu routed the arrow: `corners` are
 * the ends and turns of its route, and `line` is the line as it is on screen.
 */
export function drawnShape(
  shaping: LineShaping,
  path: LinePath | null,
  routed: { corners: readonly LinePoint[]; line: readonly LinePoint[] }
): Drawn {
  const { line, runs } = shaping
  const bends = [...(shaping.bends ?? [])]
  if (path && drawsPath(shaping)) {
    const byBends = line === 'straight' || line === 'curve' || (line === 'auto' && bends.length > 0)
    if (!byBends) {
      return { by: 'runs', runs: runs?.length ? [...runs] : null, pieces: path.runs ?? [] }
    }
    let from = path.start
    const gaps = path.segments.map((segment) => {
      const points = linePoints({ ...path, start: from, segments: [segment] })
      from = segment.to
      return points
    })
    return { by: 'bends', bends, gaps }
  }
  const pieces = runsOfPoints(routed.corners)
  if (pieces && pieces.length > 1) return { by: 'runs', runs: null, pieces }
  return { by: 'bends', bends: [], gaps: [[...routed.line]] }
}

const middleOfRun = ({ from, to }: DrawnRun): LinePoint => ({
  x: (from.x + to.x) / 2,
  y: (from.y + to.y) / 2
})

/** The dots of the one selected arrow, besides those on its ends. */
export function shapeDots(drawn: Drawn, zoom: number): ShapeDot[] {
  if (drawn.by === 'runs') {
    return drawn.pieces.flatMap((piece, at) => {
      if (distance(piece.from, piece.to) * zoom < RUN_LONG) return []
      const kept = piece.index !== null && !!drawn.runs?.[piece.index]?.moved
      return [{ kind: 'run', at, ...middleOfRun(piece), kept }]
    })
  }
  const dots: ShapeDot[] = drawn.bends.map(({ x, y }, at) => ({
    kind: 'bend',
    at,
    x,
    y,
    kept: true
  }))
  if (drawn.bends.length >= MAX_ARROW_BENDS) return dots
  drawn.gaps.forEach((gap, at) => {
    const apart = distance(gap[0], gap[gap.length - 1]) * zoom
    if (drawn.bends.length > 0 && apart < ADD_APART) return
    dots.push({ kind: 'add', at, ...pointAt(gap, 0.5), kept: false })
  })
  return dots
}

/**
 * Where to draw a dot so that it keeps clear of the label: the nearest place along the line
 * that does, or under the label when there is none. The dot moves, what it stands for does not.
 */
export function clearOfLabel(
  dot: LinePoint,
  label: { x: number; y: number; width: number; height: number } | null,
  line: readonly LinePoint[],
  zoom: number
): LinePoint {
  const clear = LABEL_CLEAR / zoom
  if (!label) return dot
  const off = (p: LinePoint): number =>
    Math.hypot(
      Math.max(label.x - p.x, 0, p.x - label.x - label.width),
      Math.max(label.y - p.y, 0, p.y - label.y - label.height)
    )
  if (off(dot) >= clear) return { x: dot.x, y: dot.y }
  const here = nearestOnLine(line, dot)
  const length = line.slice(1).reduce((sum, p, i) => sum + distance(line[i], p), 0)
  if (here && length > 0) {
    // One screen pixel at a time, both ways.
    for (let step = 1 / zoom; step <= length; step += 1 / zoom) {
      for (const sign of [1, -1]) {
        const share = here.share + (sign * step) / length
        if (share < 0 || share > 1) continue
        const p = pointAt(line, share)
        if (off(p) >= clear) return p
      }
    }
  }
  return { x: label.x + label.width / 2, y: label.y + label.height + clear }
}

/**
 * The list an arrow with none takes when a run is first dragged: the runs it is drawn with,
 * less the first and the last, which then stay where they are.
 */
function takeRuns(pieces: readonly DrawnRun[]): { runs: CanvasRun[]; pieces: DrawnRun[] } {
  const runs = pieces.slice(1, -1).map(({ axis, from }) => ({
    axis,
    at: axis === 'h' ? from.y : from.x,
    moved: false
  }))
  return {
    runs,
    pieces: pieces.map((piece, i) => {
      const inner = i > 0 && i < pieces.length - 1
      const slot = Math.max(0, Math.min(i - 1, runs.length))
      return { ...piece, index: inner ? i - 1 : null, slot }
    })
  }
}

/** Start a bend in gap `at`, on the point of the line given. */
function newBend(
  drawn: Extract<Drawn, { by: 'bends' }>,
  at: number,
  anchor: LinePoint,
  press: LinePoint
): ShapePlan | null {
  if (drawn.bends.length >= MAX_ARROW_BENDS) return null
  const bends = [...drawn.bends]
  bends.splice(at, 0, { x: anchor.x, y: anchor.y })
  return {
    by: 'bends',
    bends,
    index: at,
    offset: { x: anchor.x - press.x, y: anchor.y - press.y }
  }
}

function runPlan(drawn: Extract<Drawn, { by: 'runs' }>, piece: number): ShapePlan {
  const taken = drawn.runs ? { runs: drawn.runs, pieces: drawn.pieces } : takeRuns(drawn.pieces)
  return { by: 'runs', ...taken, piece }
}

/** What a drag from a dot changes. */
export function planFromDot(drawn: Drawn, dot: ShapeDot, press: LinePoint): ShapePlan | null {
  if (drawn.by === 'runs') return runPlan(drawn, dot.at)
  if (dot.kind === 'add') return newBend(drawn, dot.at, dot, press)
  const bend = drawn.bends[dot.at]
  return {
    by: 'bends',
    bends: drawn.bends,
    index: dot.at,
    offset: { x: bend.x - press.x, y: bend.y - press.y }
  }
}

/** What a drag of the line itself changes: the piece that was pressed, at that point. */
export function planFromLine(drawn: Drawn, press: LinePoint): ShapePlan | null {
  if (drawn.by === 'runs') {
    const away = drawn.pieces.map((p) => distance(press, onSegment(press, p.from, p.to)))
    return away.length ? runPlan(drawn, away.indexOf(Math.min(...away))) : null
  }
  const found = drawn.gaps.map((gap) => {
    const nearest = nearestOnLine(gap, press)!
    return { nearest, away: distance(press, nearest) }
  })
  const at = found.reduce((best, f, i) => (f.away < found[best].away ? i : best), 0)
  return newBend(drawn, at, found[at].nearest, press)
}

/** The list with run `piece` at the pointer, joined to the next one the same way if near. */
function movedRuns(
  plan: Extract<ShapePlan, { by: 'runs' }>,
  pointer: LinePoint,
  zoom: number
): CanvasRun[] {
  const { pieces, piece } = plan
  const dragged = pieces[piece]
  const { axis } = dragged
  const where = (p: DrawnRun): number => (axis === 'h' ? p.from.y : p.from.x)
  let at = Math.round(axis === 'h' ? pointer.y : pointer.x)
  // Its entries of the list, or the place it takes in it.
  const span = (p: DrawnRun): [number, number] =>
    p.index === null ? [p.slot, p.slot] : [p.index, p.index + 1]
  let [from, to] = span(dragged)
  const next = [-1, 1]
    .map((step) => {
      for (let i = piece + step; i >= 0 && i < pieces.length; i += step) {
        if (pieces[i].axis === axis) return pieces[i]
      }
      return undefined
    })
    .filter((p): p is DrawnRun => !!p && Math.abs(where(p) - at) * zoom <= RUN_SNAP)
    .sort((a, b) => Math.abs(where(a) - at) - Math.abs(where(b) - at))[0]
  if (next) {
    at = where(next)
    const [a, b] = span(next)
    from = Math.min(from, a)
    to = Math.max(to, b)
  }
  const runs = [...plan.runs]
  runs.splice(from, to - from, { axis, at, moved: true })
  // A list too long to read back would take the whole path with it.
  return runs.length > MAX_ARROW_RUNS ? plan.runs : runs
}

/** The arrow with the pointer where it is now. */
export function shapedAt(plan: ShapePlan, pointer: LinePoint, zoom: number): Shaped {
  if (plan.by === 'runs') return { runs: movedRuns(plan, pointer, zoom) }
  const bends = [...plan.bends]
  bends[plan.index] = {
    x: Math.round(pointer.x + plan.offset.x),
    y: Math.round(pointer.y + plan.offset.y)
  }
  return { bends }
}

/** What a release keeps: a bend brought back to the straight line of its neighbours goes. */
export function released(
  plan: ShapePlan,
  shaped: Shaped,
  ends: Pick<LinePath, 'start' | 'end'>,
  zoom: number
): Shaped {
  if (plan.by !== 'bends' || !('bends' in shaped)) return shaped
  const { bends } = shaped
  const i = plan.index
  const bend = bends[i]
  const flat = onSegment(bend, bends[i - 1] ?? ends.start, bends[i + 1] ?? ends.end)
  return distance(bend, flat) * zoom <= BEND_FLAT
    ? { bends: bends.filter((_, at) => at !== i) }
    : shaped
}

/** A double press on a bend or a moved run takes it away; `null` on any other dot. */
export function removed(drawn: Drawn, dot: ShapeDot): Shaped | null {
  if (!dot.kept) return null
  if (drawn.by === 'bends') return { bends: drawn.bends.filter((_, i) => i !== dot.at) }
  const entry = drawn.pieces[dot.at].index
  const runs = (drawn.runs ?? []).filter((_, i) => i !== entry)
  // With no run of the operator's left, the arrow draws by its line again.
  return { runs: runs.some((run) => run.moved) ? runs : [] }
}
