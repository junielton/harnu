/**
 * A terminal redrawn from a snapshot keeps the reader's place (typing path S-5c): the screen is reset and
 * written again, which on its own puts the view at the end.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/headless'
import { resetKeepingPlace } from '../src/renderer/src/lib/terminal-reading-place'

const write = (term: Terminal, data: string): Promise<void> =>
  new Promise((resolve) => term.write(data, resolve))

const lines = (from: number, to: number): string =>
  Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`).join('\r\n')

/** The rows on screen, top to bottom. */
function onScreen(term: Terminal): string[] {
  const buf = term.buffer.active
  return Array.from(
    { length: term.rows },
    (_, i) => buf.getLine(buf.viewportY + i)?.translateToString(true) ?? ''
  )
}

async function terminal(scrollback = 1000): Promise<Terminal> {
  const term = new Terminal({ cols: 40, rows: 10, scrollback, allowProposedApi: true })
  await write(term, lines(1, 100))
  return term
}

/** The lines under the view. */
const linesBelow = (term: Terminal): number =>
  term.buffer.active.length - term.rows - term.buffer.active.viewportY

/**
 * `term` on a clock that moves only when a line is read, so that what a search costs does not depend on
 * this machine. xterm in Node reads one in 0.6 to 2 µs; the slow end is the default.
 */
function onLineClock(term: Terminal, msPerLine = 0.002) {
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  return {
    now: (): number => now,
    term: {
      rows: term.rows,
      reset: () => term.reset(),
      scrollToLine: (line: number) => term.scrollToLine(line),
      buffer: {
        get active() {
          const buf = term.buffer.active
          return {
            viewportY: buf.viewportY,
            baseY: buf.baseY,
            length: buf.length,
            getLine: (i: number) => {
              now += msPerLine
              return buf.getLine(i)
            }
          }
        }
      }
    } as unknown as Terminal
  }
}

afterEach(() => vi.restoreAllMocks())

describe('resetKeepingPlace', () => {
  it('keeps the line at the bottom of a scrolled-up view, output written while hidden included', async () => {
    const term = await terminal()
    term.scrollLines(-40)
    const bottom = onScreen(term).at(-1)!
    const restore = resetKeepingPlace(term)
    await write(term, lines(1, 130))
    restore()
    expect(onScreen(term).at(-1)).toBe(bottom)
  })

  it('finds the line again when the oldest history has been dropped meanwhile', async () => {
    const term = await terminal(100)
    term.scrollLines(-40)
    const bottom = onScreen(term).at(-1)!
    const restore = resetKeepingPlace(term)
    await write(term, lines(21, 130))
    restore()
    expect(onScreen(term).at(-1)).toBe(bottom)
  })

  it('gives up a search for text that is gone, and keeps the distance from the end', async () => {
    const term = await terminal(10_000)
    await write(term, `\r\n${lines(101, 6000)}`)
    term.scrollLines(-3000)
    const below = linesBelow(term)
    const clock = onLineClock(term)
    const restore = resetKeepingPlace(clock.term)
    await write(term, lines(20_001, 28_000))
    const began = clock.now()
    restore()
    // This is the typing path: the search may not hold the renderer thread.
    expect(clock.now() - began).toBeLessThanOrEqual(5)
    expect(linesBelow(term)).toBe(below)
  })

  it('finds text that history trimmed away while hidden moved 3,000 lines up', async () => {
    const term = await terminal(10_000)
    await write(term, `\r\n${lines(101, 10_010)}`)
    term.scrollLines(-4000)
    const bottom = onScreen(term).at(-1)!
    const clock = onLineClock(term, 0.001)
    const restore = resetKeepingPlace(clock.term)
    await write(term, lines(1, 13_010))
    const began = clock.now()
    restore()
    expect(onScreen(term).at(-1)).toBe(bottom)
    expect(clock.now() - began).toBeLessThanOrEqual(5)
  })

  it('leaves a view that follows the output at the end', async () => {
    const term = await terminal()
    const restore = resetKeepingPlace(term)
    await write(term, lines(1, 130))
    restore()
    expect(onScreen(term).at(-1)).toBe('line 130')
  })
})
