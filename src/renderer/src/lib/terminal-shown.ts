import type { Terminal } from '@xterm/xterm'

/**
 * Resize a live terminal only while xterm draws it (S-12 delta 3).
 *
 * xterm 6 pauses its renderer while its screen is off the page: its own IntersectionObserver marks it paused when the
 * element leaves the page, and resumes it only once the element is seen again, a frame after it was put back. A
 * resize made in between reaches the buffer at once but not the renderer, which keeps the old canvas height. The
 * viewport then syncs the new line count against that old height, clamps its scroll position and scrolls the view
 * N rows above the live screen (N = old rows - new rows): the last lines and the prompt out of view until a key press.
 * Every place that puts a live terminal back on the page and fits it to its host hit this, one frame later included.
 *
 * `trackShown(term)` copies xterm's pause signal with an IntersectionObserver of its own on the same screen element.
 * It is created after `term.open()`, so it hears each change after xterm's own observer does. `resizeWhenShown`
 * resizes at once while the screen is drawn, or else once it is seen again; the last fit asked for wins, so the grid
 * changes once.
 *
 * A terminal shown again is fitted that way even when nothing asked for a fit meanwhile (a tab its group shows again,
 * whose pane refits only after a reflow): the last fit asked for is replayed.
 *
 * Until then xterm shows its last frame, at the old size, top-aligned. That one frame is held where the new one will
 * be: shifted by the row difference, so the bottom line stays where it lands after the resize and nothing jumps. The
 * shift is set before the frame is painted (the host's ResizeObserver runs before paint) and cleared in the task that
 * resizes.
 */

export interface GridSize {
  cols: number
  rows: number
}

interface Pending {
  measure: () => GridSize | null
  apply: (next: GridSize) => void
}

interface ShownState {
  drawn: boolean
  /** The fit to run once xterm draws the terminal again. */
  pending: Pending | null
  /** The last fit asked for: replayed when the terminal is shown again with no fit asked for meanwhile. */
  last: Pending | null
  /** Waiting for the pending fit to have run (`whenFitted`). */
  waiting: Array<() => void>
}

const states = new WeakMap<Terminal, ShownState>()

function screenOf(term: Terminal): HTMLElement | null {
  return term.element?.querySelector<HTMLElement>('.xterm-screen') ?? null
}

/**
 * Shift the screen's last frame by `rows` rows (0 clears the shift). Never animated: the app's reduced-motion reset
 * gives every element a 0.01ms transition of every property, which would paint the one held frame at its start value.
 */
function hold(term: Terminal, rows: number): void {
  const screen = screenOf(term)
  if (!screen) return
  if (rows === 0 || term.rows <= 0) {
    if (!screen.style.transform) return
    screen.style.removeProperty('transform')
    // Apply the cleared shift while transitions are still off, then give the transition rule back.
    void screen.offsetHeight
    screen.style.removeProperty('transition')
    return
  }
  const cell = screen.offsetHeight / term.rows
  screen.style.setProperty('transition', 'none', 'important')
  screen.style.transform = `translateY(${rows * cell}px)`
}

/** Hold the last frame where the grid `pending` will measure lands. */
function holdFor(term: Terminal, pending: Pending): void {
  const next = pending.measure()
  hold(term, next ? next.rows - term.rows : 0)
}

function fitNow(term: Terminal, { measure, apply }: Pending): void {
  const next = measure()
  if (!next || (next.cols === term.cols && next.rows === term.rows)) return
  apply(next)
}

/**
 * Follow whether xterm draws `term` (call once, right after `term.open()`). Returns the disposer that stops it. A
 * terminal not followed is fitted at once by `resizeWhenShown`, as before.
 */
export function trackShown(term: Terminal): () => void {
  const screen = screenOf(term)
  if (!screen || !term.element || states.has(term) || typeof IntersectionObserver === 'undefined')
    return () => {}
  // xterm starts drawing; its observer's first report, like this one's, says otherwise when the host is hidden.
  const state: ShownState = { drawn: true, pending: null, last: null, waiting: [] }
  const seen = new IntersectionObserver(
    (entries) => {
      const entry = entries[entries.length - 1]
      if (!entry) return
      // The same reading as xterm's RenderService._handleIntersectionChange.
      state.drawn =
        entry.isIntersecting === undefined ? entry.intersectionRatio > 0 : entry.isIntersecting
      if (state.drawn && state.pending) {
        const pending = state.pending
        state.pending = null
        hold(term, 0)
        fitNow(term, pending)
        fitted(state)
      }
    },
    { threshold: 0 }
  )
  seen.observe(screen)
  // The terminal's box gets its size the frame it is shown again, before that frame is painted and before the pane's
  // own fit (which may wait for a reflow): arm the last fit asked for and place the held frame.
  const placed =
    typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(() => {
          if (state.drawn) return
          state.pending ??= state.last
          if (state.pending) holdFor(term, state.pending)
        })
  placed?.observe(term.element)
  states.set(term, state)
  return () => {
    seen.disconnect()
    placed?.disconnect()
    hold(term, 0)
    states.delete(term)
  }
}

function fitted(state: ShownState): void {
  for (const done of state.waiting.splice(0)) done()
}

/** Run `done` now, or once the fit that waits for xterm to draw `term` has run. */
export function whenFitted(term: Terminal, done: () => void): void {
  const state = states.get(term)
  if (state?.pending) state.waiting.push(done)
  else done()
}

/**
 * Fit `term` to the grid `measure` returns (null: leave it as it is) by calling `apply`, now if xterm draws it,
 * otherwise as soon as it does. `apply` runs only when the grid changes.
 */
export function resizeWhenShown(
  term: Terminal,
  measure: () => GridSize | null,
  apply: (next: GridSize) => void
): void {
  const state = states.get(term)
  const pending: Pending = { measure, apply }
  if (state) state.last = pending
  if (!state || state.drawn) {
    if (state?.pending) {
      state.pending = null
      hold(term, 0)
    }
    fitNow(term, pending)
    if (state) fitted(state)
    return
  }
  state.pending = pending
  holdFor(term, pending)
}
