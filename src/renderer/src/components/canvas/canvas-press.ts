// What a press on the board takes (arrows spec, S-2). The order lives here and nowhere else:
// the pane asks X6 what is near the pointer and hands plain values over, so the order can be
// tested as a table. Every distance is in SCREEN pixels, so zooming changes none of them.

export type ArrowEnd = 'source' | 'target'

/** How near a press must be to the dot on an end of the selected arrow. */
export const END_DOT_REACH = 10
/** How far a line can be taken from, on each side. */
export const LINE_REACH = 8
/** How far inside a shape's outline a text lying under it still takes the press. */
export const TEXT_UNDER_REACH = 12
/** Two lines this close to equally far are a tie, and the selected one wins it. */
const LINE_TIE = 0.5

export interface PressScene {
  /** The ends of the one selected arrow; empty when none or several are selected. */
  dots: { edge: string; end: ArrowEnd; distance: number }[]
  /** The other dots of that arrow, along its line. */
  pathDots?: { edge: string; index: number; distance: number }[]
  /** The arrow whose label is under the pointer. */
  label: string | null
  /** How far inside the outline of a shape drawn over that label the pointer is. */
  textDepth?: number
  /** A resize handle of the selected shape is under the pointer. */
  handle: boolean
  /** The shape whose port is under the pointer. */
  port: string | null
  /** The topmost shape under the pointer; never a frame. */
  shape: string | null
  /** The arrow lines near the pointer. */
  lines: { edge: string; distance: number; selected: boolean }[]
  /** The frame whose outline or name is under the pointer. */
  frame: string | null
}

export type PressTake =
  | { kind: 'end'; edge: string; end: ArrowEnd }
  | { kind: 'dot'; edge: string; index: number }
  | { kind: 'label'; edge: string }
  | { kind: 'handle' }
  | { kind: 'port'; node: string }
  | { kind: 'shape'; node: string }
  | { kind: 'line'; edge: string }
  | { kind: 'frame'; node: string }
  | { kind: 'blank' }

export function pressTakes(scene: PressScene): PressTake {
  const dot = scene.dots
    .filter((d) => d.distance <= END_DOT_REACH)
    .sort((a, b) => a.distance - b.distance)[0]
  if (dot) return { kind: 'end', edge: dot.edge, end: dot.end }
  const along = (scene.pathDots ?? [])
    .filter((d) => d.distance <= END_DOT_REACH)
    .sort((a, b) => a.distance - b.distance)[0]
  if (along) return { kind: 'dot', edge: along.edge, index: along.index }
  if (scene.label !== null && (scene.textDepth ?? 0) <= TEXT_UNDER_REACH) {
    return { kind: 'label', edge: scene.label }
  }
  if (scene.handle) return { kind: 'handle' }
  if (scene.port !== null) return { kind: 'port', node: scene.port }
  if (scene.shape !== null) return { kind: 'shape', node: scene.shape }
  const reached = scene.lines.filter((l) => l.distance <= LINE_REACH)
  if (reached.length > 0) {
    const nearest = Math.min(...reached.map((l) => l.distance))
    const tied = reached
      .filter((l) => l.distance - nearest <= LINE_TIE)
      .sort((a, b) => Number(b.selected) - Number(a.selected) || a.distance - b.distance)
    return { kind: 'line', edge: tied[0].edge }
  }
  if (scene.frame !== null) return { kind: 'frame', node: scene.frame }
  return { kind: 'blank' }
}
