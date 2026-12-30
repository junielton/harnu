/** Scrolling the canvas board (design.md §6, "Diagram pane"). */

export interface WheelMove {
  deltaX: number
  deltaY: number
  deltaMode: number
  shiftKey: boolean
}

export function wheelDistance(_wheel: WheelMove, _paneHeight: number): { x: number; y: number } {
  return { x: 0, y: 0 }
}

export function isOverBoard(_target: EventTarget | null, _board: Element | null): boolean {
  return false
}
