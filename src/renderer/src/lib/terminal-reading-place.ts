/**
 * The reader's place across a redraw (spec 2026-12-09 typing path, S-5c). A terminal that comes back from a
 * snapshot is reset and written again, which puts its view at the end: a reader who had scrolled up would
 * lose the text they were reading.
 */
import type { Terminal } from '@xterm/xterm'

/** How many lines, ending at the bottom of the view, identify the place. */
const ANCHOR_LINES = 5
/** The most the search may hold the renderer's thread: this is the typing path. */
const SEARCH_BUDGET_MS = 4

type Readable = Pick<Terminal, 'reset' | 'scrollToLine' | 'rows' | 'buffer'>

const lineText = (term: Readable, line: number): string =>
  term.buffer.active.getLine(line)?.translateToString(true) ?? ''

/** The text of the `ANCHOR_LINES` lines that end at `last`. */
function textEndingAt(term: Readable, last: number): string {
  let text = ''
  for (let i = Math.max(0, last - ANCHOR_LINES + 1); i <= last; i++) {
    text += `${lineText(term, i)}\n`
  }
  return text
}

/**
 * The line where `text` ends, `bottom` being its last line: the nearest at or above `from`, else the
 * nearest below it. History is trimmed from the top, so text that moved while hidden moved up. Undefined
 * when it is not there, or not found within `SEARCH_BUDGET_MS`.
 */
function findPlace(term: Readable, from: number, bottom: string, text: string): number | undefined {
  const end = term.buffer.active.length - 1
  const deadline = performance.now() + SEARCH_BUDGET_MS
  for (const [first, step] of [
    [from, -1],
    [from + 1, 1]
  ]) {
    for (let line = first; line >= 0 && line <= end; line += step) {
      // One line is compared before the others are read.
      if (lineText(term, line) === bottom && textEndingAt(term, line) === text) return line
      if (performance.now() >= deadline) return undefined
    }
  }
  return undefined
}

/**
 * Resets `term`. Call the result once the new screen is written: a view that was scrolled up goes back to
 * the same text, found by what it says since old history may be gone, else to the same distance from the
 * end. A view that followed the output is left at the end.
 */
export function resetKeepingPlace(term: Readable): () => void {
  const buf = term.buffer?.active
  if (!buf || !(buf.viewportY < buf.baseY)) {
    term.reset()
    return () => {}
  }
  const last = buf.viewportY + term.rows - 1
  const below = buf.length - 1 - last
  const bottom = lineText(term, last)
  const text = textEndingAt(term, last)
  term.reset()
  return () => {
    const end = term.buffer.active.length - 1
    const at = findPlace(term, Math.min(last, end), bottom, text) ?? end - below
    term.scrollToLine(Math.max(0, at - term.rows + 1))
  }
}
