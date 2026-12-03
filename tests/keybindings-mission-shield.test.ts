// @vitest-environment jsdom
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { nextTick } from 'vue'

/**
 * Tabs shell S-10 delta 1: `view.missionProgress` (the Mission dropdown's shortcut, unbound by default) works from a
 * focused terminal once the operator binds it, and its keys never reach the program there (Claude Code). It uses
 * the mechanism other commands use from a terminal: the shield (T486 §7.4), the window CAPTURE listener that takes
 * a shielded action's resolved chord before xterm turns it into terminal input. Driven through the REAL shield and
 * the REAL `useMagicKeys` watcher, so a double fire would show.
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

const BOUND = [{ command: 'view.missionProgress', key: 'Alt+M' }]
let resolved: ResolvedKeybindings = resolveKeybindings(BOUND, { mac: false })
const toggle = vi.fn()

beforeAll(() => {
  ;(window as unknown as { api: unknown }).api = { onShortcut: () => () => {} }
  useShortcuts(
    [
      {
        id: 'view.missionProgress',
        scope: 'global',
        keys: resolved.byId['view.missionProgress']?.keys ?? undefined,
        handler: toggle
      }
    ],
    () => resolved
  )
})

let listener: ((e: KeyboardEvent) => void) | null = null
let terminal: HTMLTextAreaElement
const terminalSaw = vi.fn()
let clock = Date.parse('2026-12-03T00:00:00Z')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  clock += 10_000
  vi.setSystemTime(clock)
  resetScopesForTests()
  window.dispatchEvent(new Event('blur'))
  toggle.mockClear()
  terminalSaw.mockClear()
  resolved = resolveKeybindings(BOUND, { mac: false })
  // xterm's hidden textarea: the key starts here, the way a focused terminal gets it.
  terminal = document.createElement('textarea')
  terminal.className = 'xterm-helper-textarea'
  terminal.addEventListener('keydown', (e) => {
    terminalSaw(e)
    // xterm handles Alt+M (it sends ESC m) and stops the event, as it does in the app.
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

async function flush(): Promise<void> {
  await nextTick()
  await nextTick()
}

const ALT_M = { key: 'm', code: 'KeyM', altKey: true }

describe('the mission shortcut from a terminal (S-10 delta 1)', () => {
  it('is shielded, so Settings does not mark it "not in terminal"', () => {
    const d = KEYBINDINGS.find((k) => k.id === 'view.missionProgress')!
    expect(d.shield).toBe(true)
    expect(isNotInTerminal(d)).toBe(false)
  })

  it('opens the dropdown once, and the terminal never sees the key', async () => {
    press({ key: 'Alt', code: 'AltLeft', altKey: true })
    const e = press(ALT_M)
    await flush()
    release(ALT_M)
    release({ key: 'Alt', code: 'AltLeft' })
    await flush()
    expect(e.defaultPrevented).toBe(true)
    expect(terminalSaw.mock.calls.map(([ev]) => ev)).not.toContain(e)
    expect(toggle).toHaveBeenCalledTimes(1)
  })
})

function press(init: KeyboardEventInit): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  terminal.dispatchEvent(e)
  return e
}
function release(init: KeyboardEventInit): void {
  terminal.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, ...init }))
}
