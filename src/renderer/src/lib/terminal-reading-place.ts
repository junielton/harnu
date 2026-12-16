/**
 * The reader's place across a redraw (spec 2026-12-09 typing path, S-5c). A terminal that comes back from a
 * snapshot is reset and written again, which puts its view at the end: a reader who had scrolled up would
 * lose the text they were reading.
 */
import type { Terminal } from '@xterm/xterm'

/** How many lines, ending at the bottom of the view, identify the place. */
const ANCHOR_LINES = 5

type Readable = Pick<Terminal, 'reset' | 'scrollToLine' | 'rows' | 'buffer'>

/** The text of the `ANCHOR_LINES` lines that end at `last`. */
function textEndingAt(term: Readable, last: number): string {
  const buf = term.buffer.active
  let text = ''
  for (let i = Math.max(0, last - ANCHOR_LINES + 1); i <= last; i++) {
    text += `${buf.getLine(i)?.translateToString(true) ?? ''}\n`
  }
  return text
}

/**
 * Resets `term`. Call the result once the new screen is written: a view that was scrolled up goes back to
 * the same text, found by what it says since old history may be gone, else by its line number. A view that
 * followed the output is left at the end.
 */
export function resetKeepingPlace(term: Readable): () => void {
  const buf = term.buffer?.active
  if (!buf || !(buf.viewportY < buf.baseY)) {
    term.reset()
    return () => {}
  }
  const last = buf.viewportY + term.rows - 1
  const text = textEndingAt(term, last)
  term.reset()
  return () => {
    const end = term.buffer.active.length - 1
    let at = Math.min(last, end)
    // Nearest first: the same text can be on screen more than once.
    for (let away = 0; away <= Math.max(last, end - last); away++) {
      const found = [last - away, last + away].find(
        (line) => line >= 0 && line <= end && textEndingAt(term, line) === text
      )
      if (found !== undefined) {
        at = found
        break
      }
    }
    term.scrollToLine(Math.max(0, at - term.rows + 1))
  }
}
