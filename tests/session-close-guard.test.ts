import { describe, it, expect } from 'vitest'
import { sessionCloseEnabled } from '../src/renderer/src/lib/session-close-guard'

/**
 * T-4.5: when `session.close` (Cmd+W on macOS, Ctrl+W elsewhere) fires. On macOS the chord means nothing to a
 * terminal, so it closes the tab even while a terminal has the focus; on Linux and Windows a focused terminal keeps
 * Ctrl+W (delete the word before the cursor). A focused browser chrome always takes it.
 */
describe('sessionCloseEnabled', () => {
  const base = { browserChromeFocused: false, terminalFocused: false, hasTarget: true }

  it('closes the tab from a focused terminal on macOS', () => {
    expect(sessionCloseEnabled({ ...base, isMac: true, terminalFocused: true })).toBe(true)
  })

  it('leaves Ctrl+W to a focused terminal on Linux and Windows', () => {
    expect(sessionCloseEnabled({ ...base, isMac: false, terminalFocused: true })).toBe(false)
  })

  it('closes the tab when no terminal has the focus, on every platform', () => {
    expect(sessionCloseEnabled({ ...base, isMac: true })).toBe(true)
    expect(sessionCloseEnabled({ ...base, isMac: false })).toBe(true)
  })

  it('does nothing when there is nothing to close', () => {
    expect(sessionCloseEnabled({ ...base, isMac: true, hasTarget: false })).toBe(false)
    expect(sessionCloseEnabled({ ...base, isMac: false, hasTarget: false })).toBe(false)
  })

  it('always fires while a browser pane chrome has the focus', () => {
    for (const isMac of [true, false]) {
      expect(
        sessionCloseEnabled({
          isMac,
          browserChromeFocused: true,
          terminalFocused: true,
          hasTarget: false
        })
      ).toBe(true)
    }
  })
})
