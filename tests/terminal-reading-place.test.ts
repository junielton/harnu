/**
 * A terminal redrawn from a snapshot keeps the reader's place (typing path S-5c): the screen is reset and
 * written again, which on its own puts the view at the end.
 */
import { describe, expect, it } from 'vitest'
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

  it('leaves a view that follows the output at the end', async () => {
    const term = await terminal()
    const restore = resetKeepingPlace(term)
    await write(term, lines(1, 130))
    restore()
    expect(onScreen(term).at(-1)).toBe('line 130')
  })
})
