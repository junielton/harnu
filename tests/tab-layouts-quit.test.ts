/**
 * Tabs shell S-1 (AC-3) — a layout changed right before quitting is written at quit, not after the save delay: the
 * app's `before-quit` handler flushes the tab layouts once the quit guard has let the quit through.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('quitting writes the tab layouts', () => {
  it("index.ts flushes the tab layouts in before-quit, after the guard's early return", () => {
    const src = readFileSync(join(__dirname, '../src/main/index.ts'), 'utf8')
    const start = src.indexOf("app.on('before-quit'")
    expect(start).toBeGreaterThan(-1)
    const handler = src.slice(start, src.indexOf("app.on('window-all-closed'", start))
    const guard = handler.indexOf('if (event.defaultPrevented) return')
    const flush = handler.indexOf('flushTabLayouts()')
    expect(guard).toBeGreaterThan(-1)
    expect(flush).toBeGreaterThan(guard)
  })
})
