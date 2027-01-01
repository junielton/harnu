/**
 * `props.path` of an arrow (arrows spec): what the operator or a session changed about its
 * line and label. The pane and `draw_canvas` both read it and change it here.
 *
 * A value this build cannot read is left where it is: it draws as if absent and stays in the
 * file.
 */

/** `MAX_CANVAS_LABEL_CHARS` of `canvas-core.ts`, mirrored for the renderer, which cannot load it. */
export const MAX_ARROW_LABEL_CHARS = 2000

/** How many bends an arrow holds at most. */
export const MAX_ARROW_BENDS = 20

/** How many runs a path holds at most: far past what a hand makes, and few enough to draw. */
export const MAX_ARROW_RUNS = 100

/**
 * How far from zero a coordinate of the board may be. A finite number is not enough: far past
 * this a line cannot be drawn or hit, and the pane hangs. A shape from a clipboard is held to it
 * too.
 */
export const MAX_BOARD_COORDINATE = 1_000_000

/** A point the operator or a session put on an arrow's path, on the board. */
export interface CanvasBend {
  x: number
  y: number
}

/** A level (`h`) or upright (`v`) stretch of a cornered path. */
export interface CanvasRun {
  axis: 'h' | 'v'
  /** The y of a level run, the x of an upright one. */
  at: number
  /** The operator moved this one; the others only keep their place. */
  moved: boolean
}

export interface CanvasPath {
  /** Where the label sits, as a share of the line's length. Absent: the router places it. */
  labelAt?: number
  /** The points the line is taken through, from its start to its end. */
  bends?: CanvasBend[]
  /** The level and upright stretches of a cornered line, from its start to its end. */
  runs?: CanvasRun[]
}

/**
 * A change to `props.path`, per key; `null` removes a key, or the whole path. A session sends
 * `labelAt` and `bends`; `runs` are the operator's only.
 */
export type CanvasPathPatch = {
  labelAt?: number | null
  bends?: CanvasBend[] | null
  runs?: CanvasRun[] | null
} | null

type Props = Record<string, unknown>

/** What a session may send. */
const PATH_KEYS = ['labelAt', 'bends'] as const

const isObject = (v: unknown): v is Props => !!v && typeof v === 'object' && !Array.isArray(v)

const isShare = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1

/** `NaN` fails the comparison too. */
const isCoordinate = (v: unknown): v is number =>
  typeof v === 'number' && Math.abs(v) <= MAX_BOARD_COORDINATE

const isBend = (v: unknown): v is CanvasBend =>
  isObject(v) && isCoordinate(v.x) && isCoordinate(v.y)

const isRun = (v: unknown): v is CanvasRun =>
  isObject(v) &&
  (v.axis === 'h' || v.axis === 'v') &&
  isCoordinate(v.at) &&
  typeof v.moved === 'boolean'

/** A list with nothing in it this build cannot read, something in it and no more than `most`. */
const listOf = <T>(v: unknown, is: (item: unknown) => item is T, most: number): T[] | undefined =>
  Array.isArray(v) && v.length > 0 && v.length <= most && v.every(is) ? v : undefined

/** The keys of `props.path` this build can read. */
export function readCanvasPath(props: unknown): CanvasPath {
  const path = isObject(props) ? props.path : undefined
  if (!isObject(path)) return {}
  const bends = listOf(path.bends, isBend, MAX_ARROW_BENDS)
  const runs = listOf(path.runs, isRun, MAX_ARROW_RUNS)
  return {
    ...(isShare(path.labelAt) ? { labelAt: path.labelAt } : {}),
    ...(bends ? { bends } : {}),
    ...(runs ? { runs } : {})
  }
}

/** Why a value a session sent as `bends` is refused, if it is. */
function refusedBends(bends: unknown): string | null {
  if (bends === null) return null
  if (!Array.isArray(bends) || !bends.every((p) => isBend(p) && Object.keys(p).length === 2)) {
    return 'path "bends" must be a list of points {x, y} with numbers from -1000000 to 1000000 (or null to remove them)'
  }
  if (bends.length > MAX_ARROW_BENDS) {
    return `path "bends" takes ${MAX_ARROW_BENDS} points at most — got ${bends.length}`
  }
  return null
}

/** What a session sent as `path`, checked: the patch, or why it is refused. */
export function checkCanvasPathPatch(
  path: unknown
): { patch: CanvasPathPatch } | { code: 'BAD_ARGS' | 'BAD_PROPS'; reason: string } {
  if (path === null) return { patch: null }
  if (!isObject(path)) return { code: 'BAD_PROPS', reason: '"path" must be an object or null' }
  const keys = Object.keys(path)
  if (keys.length === 0) return { code: 'BAD_ARGS', reason: '"path" must name at least one key' }
  const unknown = keys.filter((k) => !(PATH_KEYS as readonly string[]).includes(k))
  if (unknown.length > 0) {
    return {
      code: 'BAD_PROPS',
      reason: `an edge does not take path key ${unknown.map((k) => JSON.stringify(k)).join(', ')} — it takes ${PATH_KEYS.join(', ')}`
    }
  }
  const patch: CanvasPathPatch = {}
  if ('labelAt' in path) {
    if (path.labelAt !== null && !isShare(path.labelAt)) {
      return {
        code: 'BAD_PROPS',
        reason: `path "labelAt" must be a number from 0 to 1 (or null to remove it) — got ${String(JSON.stringify(path.labelAt))}`
      }
    }
    patch.labelAt = path.labelAt as number | null
  }
  if ('bends' in path) {
    const reason = refusedBends(path.bends)
    if (reason) return { code: 'BAD_PROPS', reason }
    patch.bends = path.bends as CanvasBend[] | null
  }
  return { patch }
}

/** `path` with one key set, or removed where the value is nothing to keep. */
function withKey(path: Props, key: keyof CanvasPath, value: unknown): Props {
  if (value === null || (Array.isArray(value) && value.length === 0)) {
    // Nothing of ours is there to remove.
    if (!(key in path)) return path
    const rest = { ...path }
    delete rest[key]
    return rest
  }
  return { ...path, [key]: value }
}

/**
 * Merge `patch` into an arrow's props. An emptied `path` is removed, and so is a `props` that
 * this emptied, so an arrow put back is identical to one never touched. Bends take the place
 * of runs. Pure: props that nothing changes are given back as they were.
 */
export function mergeCanvasPath(
  props: Props | undefined,
  patch: CanvasPathPatch
): Props | undefined {
  const now = props?.path
  const old = isObject(now) ? now : {}
  let path = old
  if (patch !== null) {
    for (const key of ['labelAt', 'bends', 'runs'] as const) {
      if (patch[key] !== undefined) path = withKey(path, key, patch[key])
    }
    if (patch.bends?.length) path = withKey(path, 'runs', null)
    if (path === old) return props
  }
  // Assigned in place so an existing `path` keeps its position among the props.
  if (patch !== null && Object.keys(path).length > 0) return { ...props, path }
  if (props === undefined || !('path' in props)) return props
  const { path: _path, ...rest } = props
  void _path
  return Object.keys(rest).length > 0 ? rest : undefined
}

/** What else can change about an arrow, as it bears on a path shaped by hand (S-6). */
export type PathChange =
  | { kind: 'moved'; source: CanvasBend; target: CanvasBend }
  | { kind: 'end' }
  | { kind: 'reversed' }
  | { kind: 'line'; line: 'auto' | 'straight' | 'curve' | 'elbow' }
  | { kind: 'layout' }

/** Closer than this, two moves are the same move. */
const SAME = 0.5

/** What of the two lists a change of the line takes away. */
const LOST_BY_LINE = {
  auto: ['bends', 'runs'],
  straight: ['runs'],
  curve: ['runs'],
  elbow: ['bends']
} as const

/**
 * The table of S-6: what happens to bends and runs when something else changes. One function
 * for the pane and for a session's ops. Pure; a path it cannot read stays as it is, and props
 * that nothing changes are given back as they were.
 */
export function changePath(props: Props | undefined, change: PathChange): Props | undefined {
  const { labelAt, bends, runs } = readCanvasPath(props)
  if (change.kind === 'reversed') {
    if (labelAt === undefined && !bends && !runs) return props
    // Not through the merge: bends sent there take the place of runs.
    const path = { ...(props!.path as Props) }
    // Rounded, so that two reversals give the number back.
    if (labelAt !== undefined) path.labelAt = Math.round((1 - labelAt) * 1e12) / 1e12
    if (bends) path.bends = [...bends].reverse()
    if (runs) path.runs = [...runs].reverse()
    return { ...props, path }
  }
  if (!bends && !runs) return props
  switch (change.kind) {
    case 'end':
      return runs ? mergeCanvasPath(props, { runs: null }) : props
    case 'line': {
      const lost = LOST_BY_LINE[change.line].filter((key) => (key === 'bends' ? bends : runs))
      return lost.length
        ? mergeCanvasPath(props, Object.fromEntries(lost.map((key) => [key, null])))
        : props
    }
    case 'layout':
      return mergeCanvasPath(props, {
        labelAt: null,
        ...(bends ? { bends: null } : {}),
        ...(runs ? { runs: null } : {})
      })
    case 'moved': {
      const { source, target } = change
      const together = Math.abs(source.x - target.x) < SAME && Math.abs(source.y - target.y) < SAME
      if (!together || (source.x === 0 && source.y === 0)) return props
      const path = { ...(props!.path as Props) }
      if (bends) path.bends = bends.map((p) => ({ ...p, x: p.x + source.x, y: p.y + source.y }))
      if (runs) {
        path.runs = runs.map((run) => ({
          ...run,
          at: run.at + (run.axis === 'h' ? source.y : source.x)
        }))
      }
      return { ...props, path }
    }
  }
}

/** What reversing needs of an arrow, in the file or on the board. */
export interface ArrowEnds {
  source: string
  target: string
  props?: Props
}

/**
 * The arrow turned round: it leaves the shape it reached and reaches the one it left. The one
 * function behind "Reverse arrow" and behind a session that swaps both ends. A stored label place
 * is measured from the other end, so the label does not move on a line that does not, and bends
 * and runs go in the opposite order. The heads belong to the start and the end of the arrow, so
 * they stay where they are in `props`.
 */
export function reverseArrow(arrow: ArrowEnds): ArrowEnds {
  const props = changePath(arrow.props, { kind: 'reversed' })
  return { source: arrow.target, target: arrow.source, ...(props ? { props } : {}) }
}
