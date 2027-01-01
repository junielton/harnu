/**
 * `props.path` of an arrow (arrows spec): what the operator or a session changed about its
 * line and label. The pane and `draw_canvas` both read it and change it here.
 *
 * A value this build cannot read is left where it is: it draws as if absent and stays in the
 * file.
 */

/** `MAX_CANVAS_LABEL_CHARS` of `canvas-core.ts`, mirrored for the renderer, which cannot load it. */
export const MAX_ARROW_LABEL_CHARS = 2000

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
}

/** A change to `props.path`, per key; `null` removes a key, or the whole path. */
export type CanvasPathPatch = { labelAt?: number | null } | null

type Props = Record<string, unknown>

const PATH_KEYS = ['labelAt'] as const

const isObject = (v: unknown): v is Props => !!v && typeof v === 'object' && !Array.isArray(v)

const isShare = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1

/** The keys of `props.path` this build can read. */
export function readCanvasPath(props: unknown): CanvasPath {
  const path = isObject(props) ? props.path : undefined
  if (!isObject(path)) return {}
  return isShare(path.labelAt) ? { labelAt: path.labelAt } : {}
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
  if (path.labelAt !== null && !isShare(path.labelAt)) {
    return {
      code: 'BAD_PROPS',
      reason: `path "labelAt" must be a number from 0 to 1 (or null to remove it) — got ${String(JSON.stringify(path.labelAt))}`
    }
  }
  return { patch: { labelAt: path.labelAt } }
}

/**
 * Merge `patch` into an arrow's props. An emptied `path` is removed, and so is a `props` that
 * this emptied, so an arrow put back is identical to one never touched. Pure.
 */
export function mergeCanvasPath(
  props: Props | undefined,
  patch: CanvasPathPatch
): Props | undefined {
  const now = props?.path
  let next: Props | undefined
  if (patch !== null) {
    if (patch.labelAt === undefined) return props
    if (patch.labelAt === null) {
      // Nothing of ours is there to remove.
      if (!isObject(now) || !('labelAt' in now)) return props
      const { labelAt: _labelAt, ...rest } = now
      void _labelAt
      if (Object.keys(rest).length > 0) next = rest
    } else {
      next = { ...(isObject(now) ? now : {}), labelAt: patch.labelAt }
    }
  }
  // Assigned in place so an existing `path` keeps its position among the props.
  if (next !== undefined) return { ...props, path: next }
  if (props === undefined || !('path' in props)) return props
  const { path: _path, ...rest } = props
  void _path
  return Object.keys(rest).length > 0 ? rest : undefined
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
 * is measured from the other end, so the label does not move on a line that does not. The heads
 * belong to the start and the end of the arrow, so they stay where they are in `props`.
 */
export function reverseArrow(arrow: ArrowEnds): ArrowEnds {
  const { labelAt } = readCanvasPath(arrow.props)
  // Rounded, so that two reversals give the number back.
  const from = labelAt === undefined ? undefined : Math.round((1 - labelAt) * 1e12) / 1e12
  const props = from === undefined ? arrow.props : mergeCanvasPath(arrow.props, { labelAt: from })
  return { source: arrow.target, target: arrow.source, ...(props ? { props } : {}) }
}
