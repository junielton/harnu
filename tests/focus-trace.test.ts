/** BUG-3 diagnostic: the focus trace stays off unless HARNU_DEBUG_FOCUS=1, and then records who called focus. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { written, appListeners, FakeWindow } = vi.hoisted(() => {
  class FakeWindow {
    focus(): string {
      return 'focused'
    }
  }
  return {
    written: [] as string[],
    appListeners: new Map<string, (...a: unknown[]) => void>(),
    FakeWindow
  }
})

vi.mock('electron', () => ({
  app: {
    getPath: () => '/tmp/harnu-focus-trace',
    on: (ev: string, fn: (...a: unknown[]) => void) => void appListeners.set(ev, fn)
  },
  BrowserWindow: Object.assign(FakeWindow, { getFocusedWindow: () => null })
}))
vi.mock('node:fs', () => ({
  appendFileSync: (_f: string, line: string) => void written.push(line)
}))

import { installFocusTrace } from '../src/main/browser/focus-trace'

beforeEach(() => {
  written.length = 0
})

describe('focus trace (BUG-3 diagnostic)', () => {
  it('is off without the variable and patches nothing', () => {
    expect(installFocusTrace({})).toBeNull()
    expect(written).toEqual([])
    expect(appListeners.size).toBe(0)
  })

  it('records window and web contents focus calls with a stack, and app activation', () => {
    const trace = installFocusTrace({ HARNU_DEBUG_FOCUS: '1' })
    expect(trace).not.toBeNull()
    trace!.note('another Harnu is already running')
    expect(written.at(-1)).toContain('another Harnu is already running')
    expect(new FakeWindow().focus()).toBe('focused')
    expect(written.some((l) => l.includes('BrowserWindow.focus()'))).toBe(true)

    const wcFocus = vi.fn()
    const wc = {
      id: 7,
      focus: wcFocus,
      getType: () => 'browserView',
      getURL: () => 'https://a.test/'
    }
    appListeners.get('web-contents-created')!({}, wc)
    wc.focus()
    expect(wcFocus).toHaveBeenCalledTimes(1)
    expect(written.some((l) => l.includes('webContents.focus() id=7 type=browserView'))).toBe(true)

    appListeners.get('did-become-active')!()
    expect(written.at(-1)).toContain('[harnu-inactive] APP BECAME ACTIVE')
  })
})
