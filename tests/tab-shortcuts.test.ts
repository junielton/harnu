// @vitest-environment jsdom
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { nextTick } from 'vue'

/**
 * Tabs shell S-11 (spec "Keyboard", AC-41, AC-42). The tab keys run through the REAL shield, the REAL key watcher and
 * the REAL forwarding rules of a browser page:
 *
 * - from the app (a key on the page body), from a terminal (a key in xterm's textarea, which never sees it) and from
 *   a browser page (main forwards the chord, the renderer runs the action it maps to), next, previous, close and
 *   reopen each run once;
 * - the terminal keeps `Cmd+W` (Ctrl+W deletes a word there), and a page keeps `Cmd+T` and `Ctrl+Tab`, which map to
 *   its own tab actions, and its copy and paste.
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
  dispatchForwardedChord,
  resetScopesForTests
} from '../src/renderer/src/composables/useShortcuts'
import { tabShortcutBindings } from '../src/renderer/src/composables/useTabShortcuts'
import { resolveKeybindings, type ResolvedKeybindings } from '../src/main/keybindings-core'
import { decideForward, type GuestInput } from '../src/main/browser/chord'
import { actionForChord, boundChordsFrom } from '../src/renderer/src/lib/browser-chords'

let resolved: ResolvedKeybindings = resolveKeybindings(null, { mac: false })
const run = {
  next: vi.fn(),
  prev: vi.fn(),
  close: vi.fn(),
  reopen: vi.fn(),
  splitRight: vi.fn(),
  splitDown: vi.fn(),
  newMenu: vi.fn()
}
const browserNewTab = vi.fn()
const browserNextTab = vi.fn()
const sessionClose = vi.fn()

beforeAll(() => {
  ;(window as unknown as { api: unknown }).api = { onShortcut: () => () => {} }
  const kb = (id: string): string | undefined => resolved.byId[id]?.keys ?? undefined
  useShortcuts(
    [
      ...tabShortcutBindings(kb, run),
      // What the spec leaves to the browser and the terminal, registered as App.vue does.
      {
        id: 'browser.tab.new',
        scope: 'browser',
        keys: kb('browser.tab.new'),
        handler: browserNewTab
      },
      {
        id: 'browser.tab.next',
        scope: 'browser',
        keys: kb('browser.tab.next'),
        handler: browserNextTab
      },
      {
        id: 'session.close',
        scope: 'global',
        keys: kb('session.close'),
        enabled: () => !document.activeElement?.classList.contains('xterm-helper-textarea'),
        handler: sessionClose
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
  for (const fn of [
    ...Object.values(run),
    browserNewTab,
    browserNextTab,
    sessionClose,
    terminalSaw
  ])
    fn.mockClear()
  resolved = resolveKeybindings(null, { mac: false })
  terminal = document.createElement('textarea')
  terminal.className = 'xterm-helper-textarea'
  terminal.addEventListener('keydown', terminalSaw)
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

/** A press and its release on `target`, the way a focused element gets them. */
async function type(target: EventTarget, init: KeyboardEventInit): Promise<KeyboardEvent> {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(e)
  await flush()
  target.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, ...init }))
  await flush()
  vi.setSystemTime((clock += 1_000))
  return e
}

/** A key typed in a focused browser page: main forwards it or leaves it, and the renderer runs what it maps to. */
function inPage(input: Partial<GuestInput> & { key: string }): string | null {
  const guest: GuestInput = {
    type: 'keyDown',
    control: false,
    alt: false,
    shift: false,
    meta: false,
    ...input
  }
  const bound = new Set(boundChordsFrom(resolved.list, false))
  const d = decideForward(guest, bound, false)
  if (!d.forward || !d.chord) return null
  const hit = actionForChord(resolved.list, d.chord, false)
  if (!hit) return null
  dispatchForwardedChord(hit.id)
  return hit.id
}

const KEYS = {
  next: { key: 'PageDown', code: 'PageDown', ctrlKey: true },
  prev: { key: 'PageUp', code: 'PageUp', ctrlKey: true },
  close: { key: 'W', code: 'KeyW', ctrlKey: true, shiftKey: true },
  reopen: { key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true }
} as const

describe('tab keys', () => {
  it('tab keys work from every focus', async () => {
    // The defaults of the spec's table; split and the new-tab menu are listed and unbound.
    expect(resolved.byId['tab.next']?.keys).toBe('Ctrl+PageDown')
    expect(resolved.byId['tab.prev']?.keys).toBe('Ctrl+PageUp')
    expect(resolved.byId['tab.close']?.keys).toBe('Cmd+Shift+W')
    expect(resolved.byId['tab.reopen']?.keys).toBe('Cmd+Shift+T')
    for (const id of ['tab.splitRight', 'tab.splitDown', 'tab.newMenu']) {
      expect(resolved.byId[id], id).toBeDefined()
      expect(resolved.byId[id]?.keys ?? null, id).toBeNull()
    }

    for (const [name, init] of Object.entries(KEYS) as Array<
      [keyof typeof KEYS, KeyboardEventInit]
    >) {
      // From the app.
      await type(document.body, init)
      expect(run[name], `${name} from the app`).toHaveBeenCalledTimes(1)
      // From a terminal: the shield takes it before xterm.
      terminal.focus()
      const e = await type(terminal, init)
      expect(run[name], `${name} from a terminal`).toHaveBeenCalledTimes(2)
      expect(e.defaultPrevented, name).toBe(true)
      expect(terminalSaw, name).not.toHaveBeenCalled()
      terminal.blur()
      // From a browser page.
      const page = {
        key: init.key!.length === 1 ? init.key!.toLowerCase() : init.key!,
        control: !!init.ctrlKey,
        shift: !!init.shiftKey
      }
      expect(inPage(page), `${name} from a page`).toBe(`tab.${name}`)
      expect(run[name], `${name} from a page`).toHaveBeenCalledTimes(3)
    }

    // The terminal keeps Cmd+W (Ctrl+W deletes the word before the cursor).
    terminal.focus()
    await type(terminal, { key: 'w', code: 'KeyW', ctrlKey: true })
    expect(terminalSaw).toHaveBeenCalledTimes(1)
    expect(sessionClose).not.toHaveBeenCalled()
    expect(run.close).toHaveBeenCalledTimes(3)
    terminal.blur()

    // A page keeps Cmd+T and Ctrl+Tab for its own tabs, and its copy and paste.
    expect(inPage({ key: 't', control: true })).toBe('browser.tab.new')
    expect(inPage({ key: 'Tab', control: true })).toBe('browser.tab.next')
    expect(inPage({ key: 'c', control: true })).toBeNull()
    expect(browserNewTab).toHaveBeenCalledTimes(1)
    expect(browserNextTab).toHaveBeenCalledTimes(1)
    expect(run.reopen).toHaveBeenCalledTimes(3)
    expect(run.next).toHaveBeenCalledTimes(3)
  })
})

/*
 * AC-42. F6 walks every group on screen, a browser page included: walking into a page's group hands the page the
 * keyboard, and walking out of a page takes the keyboard back to the app first (main forwards F6 from the page, so
 * the renderer knows which page held it). A real click in a page makes its group the active one.
 */
describe('focus', () => {
  it('focus walks and follows the groups', async () => {
    const { paneRing, focusPaneStep } = await import('../src/renderer/src/lib/pane-ring')
    const { currentRegion, focusRegionWithPage, followPagePointer } =
      await import('../src/renderer/src/lib/tab-focus')
    const { createPinia, setActivePinia } = await import('pinia')
    const { useTabsStore } = await import('../src/renderer/src/stores/tabs')
    const { createLayout, openTab, splitGroup } = await import('../src/renderer/src/lib/tab-layout')

    // Three groups on screen: a session host, a browser page, a file.
    const ring = paneRing({
      mainForeground: true,
      mainRegions: ['host-g-1', 'bp-1', 'f-1'],
      stackShown: false,
      helperCollapsed: false,
      paneIds: [],
      maximizedId: null
    })
    expect(ring).toEqual(['host-g-1', 'bp-1', 'f-1'])

    const log: string[] = []
    let appHasKeyboard = true
    let pageWithKeyboard: string | null = null
    let domRegion: string | null = 'host-g-1'
    const page = {
      hasFocus: () => appHasKeyboard,
      pageWithKeyboard: () => pageWithKeyboard,
      isPage: (id: string) => id.startsWith('bp-'),
      focusApp: async () => {
        log.push('app')
        appHasKeyboard = true
        pageWithKeyboard = null
      },
      focusPage: async (id: string) => {
        log.push(`page:${id}`)
        appHasKeyboard = false
        pageWithKeyboard = id
      },
      focusRegion: (id: string) => {
        log.push(`region:${id}`)
        domRegion = id
        return true
      }
    }
    let pending: Promise<void> = Promise.resolve()
    const deps = {
      ring: () => ring,
      current: () => currentRegion(page, domRegion),
      focus: (id: string) => void (pending = focusRegionWithPage(page, id)),
      close: () => false,
      worktree: () => '/work/example-web',
      panes: () => [],
      maximizedId: () => null,
      toggleMaximize: () => {},
      addShell: () => {},
      setHelperCollapsed: () => {},
      closeCoveringTakeover: () => {},
      blur: () => {},
      afterRender: (fn: () => void) => fn()
    }

    // F6 from the session: into the page, which takes the keyboard.
    focusPaneStep(deps, 1)
    await pending
    expect(log).toEqual(['region:bp-1', 'page:bp-1'])
    expect(appHasKeyboard).toBe(false)
    // F6 from the page (forwarded): the app takes the keyboard back, then the next group gets it.
    log.length = 0
    focusPaneStep(deps, 1)
    await pending
    expect(log).toEqual(['app', 'region:f-1'])
    expect(appHasKeyboard).toBe(true)
    // Shift+F6 back into the page, and Shift+F6 out of it to the session.
    log.length = 0
    focusPaneStep(deps, -1)
    await pending
    focusPaneStep(deps, -1)
    await pending
    expect(log).toEqual(['region:bp-1', 'page:bp-1', 'app', 'region:host-g-1'])

    // A real click in a page makes its group the active one; an unknown page changes nothing.
    setActivePinia(createPinia())
    ;(window as unknown as { api: unknown }).api = {
      onShortcut: () => () => {},
      tabLayoutsSet: vi.fn()
    }
    let l = createLayout()
    l = openTab(l, { id: 'f-a', kind: 'file', target: '/work/example-web/a.md' })
    l = openTab(l, { id: 'bp-1', kind: 'browser', payload: { url: 'http://localhost:5173/' } })
    l = splitGroup(l, 'g-1', 'row', { tabId: 'bp-1' })
    l = { ...l, activeGroupId: 'g-1' }
    const tabs = useTabsStore()
    tabs.layouts['/work/example-web'] = l
    followPagePointer('bp-gone')
    expect(tabs.layoutOf('/work/example-web').activeGroupId).toBe('g-1')
    followPagePointer('bp-1')
    expect(tabs.layoutOf('/work/example-web').activeGroupId).toBe('g-2')
  })
})

/*
 * Measured live (xvfb, Electron 39): while a page holds the keyboard the app's document still says it has the
 * focus. The page a chord is forwarded from is the one that holds it, whatever `document.hasFocus()` says, and
 * leaving it takes the keyboard back to the app first.
 */
describe('focus, when the document claims it', () => {
  it('a forwarded F6 leaves the page though the document says it has the focus', async () => {
    const { currentRegion, focusRegionWithPage } = await import('../src/renderer/src/lib/tab-focus')
    const log: string[] = []
    const d = {
      hasFocus: () => true,
      pageWithKeyboard: () => 'bp-1',
      isPage: (id: string) => id.startsWith('bp-'),
      focusApp: async () => void log.push('app'),
      focusPage: async (id: string) => void log.push(`page:${id}`),
      focusRegion: (id: string) => (log.push(`region:${id}`), true)
    }
    expect(currentRegion(d, 'host-g-1')).toBe('bp-1')
    await focusRegionWithPage(d, 'host-g-1')
    expect(log).toEqual(['app', 'region:host-g-1'])
    // From the app (no page forwarding), the document's region stands, and no app focus is asked.
    log.length = 0
    const app = { ...d, pageWithKeyboard: () => null }
    expect(currentRegion(app, 'host-g-1')).toBe('host-g-1')
    await focusRegionWithPage(app, 'f-1')
    expect(log).toEqual(['region:f-1'])
  })

  it('the browser store names the page a chord is forwarded from, during that chord only', async () => {
    const { createPinia, setActivePinia } = await import('pinia')
    const { useBrowserStore } = await import('../src/renderer/src/stores/browser')
    setActivePinia(createPinia())
    const browser = useBrowserStore()
    const seen: Array<string | null> = []
    const { useShortcuts: register } = await import('../src/renderer/src/composables/useShortcuts')
    register(
      [
        {
          id: 'pane.focusPrev',
          scope: 'global',
          keys: 'Shift+F6',
          handler: () => void seen.push(browser.forwardingFrom())
        }
      ],
      () => resolved
    )
    browser.onChord('bp-7', 'Shift+F6')
    expect(seen).toEqual(['bp-7'])
    expect(browser.forwardingFrom()).toBeNull()
  })
})
