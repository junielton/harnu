import type { DrawnRect } from './canvas-edit'

export type Direction = 'up' | 'down' | 'left' | 'right'

export function ghostPlaces(
  _from: DrawnRect,
  _size: { width: number; height: number },
  _direction: Direction,
  _count: number,
  _shapes: readonly DrawnRect[]
): DrawnRect[] | null {
  return null
}
