/**
 * The inset around a terminal grid: a session tab and a terminal tab use the same one, so a prompt
 * never touches the divider on its left. It sits on the element the grid is measured from
 * (`measureCells` subtracts it), so the column count always leaves room for it.
 */
export const TERMINAL_INSET = { top: 14, x: 24 } as const

/** The inset as a `padding` value, with `top` raised for a header drawn over the grid. */
export function terminalInsetStyle(top: number = TERMINAL_INSET.top): string {
  return `padding: ${top}px ${TERMINAL_INSET.x}px 0`
}
