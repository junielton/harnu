// @vitest-environment jsdom
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { nextTick } from 'vue'

/**
 * `view.toggleRightSidebar` works while a terminal holds focus (explorer sidebar S-1, delta 1), so its keys never
 * reach the program there. It uses the shield (T486 §7.4), the window CAPTURE listener that takes a shielded
 * action's resolved chord before xterm turns it into terminal input. The action is menu-backed, so off macOS the
 * shield only stops the key and leaves it UNHANDLED, and Electron then runs the native accelerator. Driven through
 * the REAL shield and the REAL `useMagicKeys` watchers, with both of the outside parties stood in for: a terminal
 * that takes the key as xterm does, and a menu that runs only for a key the page left unhandled.
 */

vi.mock('vue', async (orig) => ({
  ...(await orig<typeof import('vue')>()),
  onBeforeUnmount: () => {}
}))

vi.mock('../src/renderer/src/lib/platform', () => ({
  isMac: false,
  macWindowControlsInset: 0
}))

import {
  useShortcuts,
  createShieldListener,
  resetScopesForTests
} from '../src/renderer/src/composables/useShortcuts'
import {
  KEYBINDINGS,
  isNotInTerminal,
  resolveKeybindings,
  type ResolvedKeybindings
} from '../src/main/keybindings-core'

const ID = 'view.toggleRightSidebar'
let resolved: ResolvedKeybindings = resolveKeybindings(null, { mac: false })
let folderOnScreen = true
const toggle = vi.fn()
let menu: (id: string) => void = () => {}

beforeAll(() => {
  ;(window as unknown as { api: unknown }).api = {
    onShortcut: (cb: (id: string) => void) => {
      menu = cb
      return () => {}
    }
  }
  useShortcuts(
    [
      {
        id: ID,
        scope: 'global',
        keys: resolved.byId[ID]?.keys ?? undefined,
        enabled: () => folderOnScreen,
        handler: toggle
      }
    ],
    () => resolved
  )
})

let listener: ((e: KeyboardEvent) => void) | null = null
let terminal: HTMLTextAreaElement
const terminalSaw = vi.fn()
let clock = Date.parse('2026-12-23T00:00:00Z')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  clock += 10_000
  vi.setSystemTime(clock)
  resetScopesForTests()
  window.dispatchEvent(new Event('blur'))
  toggle.mockClear()
  terminalSaw.mockClear()
  folderOnScreen = true
  resolved = resolveKeybindings(null, { mac: false })
  // xterm's hidden textarea: the key starts here, the way a focused terminal gets it. xterm handles the chord
  // (Ctrl+Alt+B is sent as ESC ^B) and stops the event.
  terminal = document.createElement('textarea')
  terminal.className = 'xterm-helper-textarea'
  terminal.addEventListener('keydown', (e) => {
    terminalSaw(e)
    e.preventDefault()
    e.stopPropagation()
  })
  document.body.appendChild(terminal)
  listener = createShieldListener(() => resolved)
  window.addEventListener('keydown', listener, true)
})

afterEach(() => {
  if (listener) window.removeEventListener('keydown', listener, true)
  listener = null
  document.body.innerHTML = ''
  vi.useRealTimers()
})

const CTRL_ALT_B = { key: 'b', code: 'KeyB', ctrlKey: true, altKey: true }
const CTRL_B = { key: 'b', code: 'KeyB', ctrlKey: true }
const ALT_K = { key: 'k', code: 'KeyK', altKey: true }

/** One press and release on `target`. Electron runs the menu accelerator for a key the page left unhandled. */
async function press(target: HTMLElement, init: KeyboardEventInit): Promise<KeyboardEvent> {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(e)
  if (!e.defaultPrevented) menu(ID)
  await nextTick()
  target.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, ...init }))
  window.dispatchEvent(new Event('blur'))
  await nextTick()
  return e
}

describe('the right sidebar shortcut from a terminal (S-1 delta 1)', () => {
  it('is shielded and keeps its menu item', () => {
    const d = KEYBINDINGS.find((k) => k.id === ID)!
    expect(d.shield).toBe(true)
    expect(d.menu).toBe(true)
    expect(isNotInTerminal(d)).toBe(false)
  })

  it('toggles once per press, and the terminal never sees the key', async () => {
    const e = await press(terminal, CTRL_ALT_B)
    expect(terminalSaw).not.toHaveBeenCalled()
    // Left unhandled, so the native accelerator is what runs it.
    expect(e.defaultPrevented).toBe(false)
    expect(toggle).toHaveBeenCalledTimes(1)
    await press(terminal, CTRL_ALT_B)
    expect(toggle).toHaveBeenCalledTimes(2)
    expect(terminalSaw).not.toHaveBeenCalled()
  })

  it('still toggles once with the focus outside a terminal', async () => {
    await press(document.body, CTRL_ALT_B)
    expect(toggle).toHaveBeenCalledTimes(1)
  })

  it('moves with a rebind, and gives the old chord back to the terminal', async () => {
    resolved = resolveKeybindings([{ command: ID, key: 'Alt+K' }], { mac: false })
    await press(terminal, ALT_K)
    expect(terminalSaw).not.toHaveBeenCalled()
    expect(toggle).toHaveBeenCalledTimes(1)
    const old = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...CTRL_ALT_B })
    terminal.dispatchEvent(old)
    expect(terminalSaw).toHaveBeenCalledWith(old)
  })

  it('leaves the key to the terminal with no folder on screen', async () => {
    folderOnScreen = false
    await press(terminal, CTRL_ALT_B)
    expect(terminalSaw).toHaveBeenCalledTimes(1)
    expect(toggle).not.toHaveBeenCalled()
  })

  it('does not take Ctrl+B from the terminal', async () => {
    await press(terminal, CTRL_B)
    expect(terminalSaw).toHaveBeenCalledTimes(1)
  })
})
