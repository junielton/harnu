// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/no-empty-function -- xterm / ResizeObserver stubs are intentionally no-ops */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { nextTick } from 'vue'

/**
 * T628 (floating layout S-7) — expand to the window, and animate the layout.
 *
 * Tabs shell S-6: the helper stack is gone and every side pane is a tab of its folder's layout. Expand to window is
 * now a GROUP action: `pane.expandToWindow` expands the active group, which is drawn over the others as the maximized
 * one (`tabs.expandedGroupOf`), and the sidebar hides.
 *
 *  - AC-26 enter and exit: the `pane.expandToWindow` binding, Esc and ⌘⇧M (the existing maximize chord) exit; the
 *    `pane.expandToWindow` action exists and shares no chord with another action.
 *  - AC-27: expanding covers the other groups and hides the sidebar.
 *  - AC-28 no remount: the panes of the expanded group are never moved; their xterm and PTY are the same objects.
 *  - AC-29 ephemeral and focus ring: per folder, never persisted, reset on a folder switch, and the F6 ring holds
 *    only the expanded group.
 *  - AC-31 single reflow after motion: an xterm refits once, after the last frame of a motion.
 *  - AC-33 reduced motion: no layout transition, no flag, no browser freeze.
 *
 * jsdom has no layout engine, so the motion itself (AC-30, AC-32) is proven by captures in the real
 * app; here the controller, the CSS contract and the DOM hooks it is built from are asserted.
 */

// ── Leaf mocks for the REAL HelperPane (xterm + pty at the leaves) ─────────────
const hoisted = vi.hoisted(() => {
  const terminals: Array<{
    element: HTMLElement | null
    disposed: boolean
    cols: number
    rows: number
    resizes: number
  }> = []
  class FakeTerminal {
    options: Record<string, unknown>
    cols = 80
    rows = 24
    resizes = 0
    element: HTMLElement | null = null
    disposed = false
    constructor(opts: Record<string, unknown>) {
      this.options = opts ?? {}
      terminals.push(this)
    }
    loadAddon(): void {}
    attachCustomKeyEventHandler(): void {}
    open(host: HTMLElement): void {
      this.element = document.createElement('div')
      this.element.className = 'xterm-fake'
      host.appendChild(this.element)
    }
    onData(): { dispose(): void } {
      return { dispose() {} }
    }
    onResize(): { dispose(): void } {
      return { dispose() {} }
    }
    write(): void {}
    resize(c: number, r: number): void {
      this.cols = c
      this.rows = r
      this.resizes++
    }
    focus(): void {}
    refresh(): void {}
    registerLinkProvider(): { dispose(): void } {
      return { dispose() {} }
    }
    dispose(): void {
      this.disposed = true
    }
  }
  const dims = { cols: 80, rows: 24 }
  const observers: Array<{ cb: () => void; targets: Element[] }> = []
  const mode = { real: false }
  return { terminals, FakeTerminal, dims, observers, mode }
})

vi.mock('@xterm/xterm', () => ({ Terminal: hoisted.FakeTerminal }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
vi.mock('@xterm/addon-image', () => ({ ImageAddon: class {} }))
vi.mock('@renderer/lib/terminalMetrics', () => ({
  ensureTerminalFontLoaded: () => Promise.resolve(),
  measureCells: () => ({ ...hoisted.dims }),
  measureXtermCells: () => ({ ...hoisted.dims })
}))
vi.mock('../src/renderer/src/lib/terminalMetrics', () => ({
  ensureTerminalFontLoaded: () => Promise.resolve(),
  measureCells: () => ({ ...hoisted.dims }),
  measureXtermCells: () => ({ ...hoisted.dims })
}))

// The job under test is the LAYOUT around the panes: every pane type renders a probe (a focus region of its own,
// reporting the `concealed` prop the pane layer hands it), except when a test asks for the real pane components.
vi.mock('../src/renderer/src/lib/pane-components', async () => {
  const { defineComponent, h, ref, onMounted, onBeforeUnmount, onUnmounted } = await import('vue')
  const { registerFocusRegion } = await import('../src/renderer/src/composables/useTerminalFocus')
  const actual = await vi.importActual<typeof import('../src/renderer/src/lib/pane-components')>(
    '../src/renderer/src/lib/pane-components'
  )
  const probe = { mounted: 0, unmounted: 0 }
  ;(globalThis as unknown as { __probe: typeof probe }).__probe = probe
  const Probe = defineComponent({
    props: { pane: { type: Object, required: true }, worktreePath: String, concealed: Boolean },
    emits: ['open-file'],
    setup(props) {
      const id = (props.pane as { id: string }).id
      const root = ref<HTMLElement | null>(null)
      let off: (() => void) | null = null
      onMounted(() => {
        probe.mounted++
        if (root.value) {
          off = registerFocusRegion({ id, el: root.value, focus: () => root.value?.focus() })
        }
      })
      onBeforeUnmount(() => off?.())
      onUnmounted(() => {
        probe.unmounted++
      })
      return () =>
        h('div', {
          ref: root,
          class: 'probe-pane',
          tabindex: -1,
          'data-probe-id': id,
          'data-focus-region': id,
          'data-concealed': String(props.concealed)
        })
    }
  })
  return {
    paneComponents: new Proxy(
      {},
      {
        get: (_t, type: string) =>
          hoisted.mode.real ? (actual.paneComponents as Record<string, unknown>)[type] : Probe
      }
    )
  }
})

// useShortcuts matches chords through useMagicKeys, which jsdom cannot drive faithfully; capture the
// binding list App registers and call a binding's handler as the chord would.
interface CapturedBinding {
  id: string
  handler: () => void
}
vi.mock('../src/renderer/src/composables/useShortcuts', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../src/renderer/src/composables/useShortcuts')>()
  return {
    ...actual,
    useShortcuts: (bindings: CapturedBinding[], ...rest: unknown[]) => {
      ;(globalThis as unknown as { __bindings: CapturedBinding[] }).__bindings = bindings
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (actual.useShortcuts as any)(bindings, ...rest)
    }
  }
})
const binding = (id: string): CapturedBinding => {
  const found = (globalThis as unknown as { __bindings: CapturedBinding[] }).__bindings.find(
    (b) => b.id === id
  )
  expect(found, `${id} is registered`).toBeDefined()
  return found as CapturedBinding
}

import { i18n } from '@renderer/i18n'
import App from '../src/renderer/src/App.vue'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import SettingsDialog from '../src/renderer/src/components/SettingsDialog.vue'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useSettingsStore } from '../src/renderer/src/stores/settings'
import * as layoutModule from '../src/renderer/src/stores/layout'
import { useLayoutStore } from '../src/renderer/src/stores/layout'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import {
  closeTab,
  createLayout,
  focusTab,
  openTab,
  splitGroup,
  type TabLayout
} from '../src/renderer/src/lib/tab-layout'
import { focusRegion, focusedRegionId } from '../src/renderer/src/composables/useTerminalFocus'
import { KEYBINDINGS } from '../src/main/keybindings-core'

const none = (): (() => void) => () => {}
let helpersSets: unknown[] = []
let layoutSets: Array<[string, TabLayout]> = []
let storedLayouts: Record<string, TabLayout> = {}
let ptyCounter = 0
let browserDrag: ReturnType<typeof vi.fn>
let ptyResize: ReturnType<typeof vi.fn>

function stubApi(persisted: Record<string, unknown> = {}): void {
  browserDrag = vi.fn()
  ptyResize = vi.fn()
  ptyCounter = 0
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {
      settingsDefaultPath: vi.fn(async () => '/default/settings.json'),
      settingsLoad: vi.fn(async (path: string) => ({
        path,
        data: { terminalFontSize: 13, uiZoom: 1, ...persisted }
      })),
      uiZoomApply: vi.fn(),
      claudeChangelogGet: vi.fn(async () => ({
        releases: [],
        lastReadVersion: '',
        lastFetchedAt: 0
      })),
      helpersGet: vi.fn(async () => null),
      helpersSet: vi.fn(async (...args: unknown[]) => {
        helpersSets.push(args)
      }),
      // Tabs shell S-6: the layout (the side panes among its tabs) is saved to `tab-layouts.json`.
      tabLayoutsGet: vi.fn(async (folder: string) => storedLayouts[folder] ?? null),
      tabLayoutsSet: vi.fn((folder: string, layout: TabLayout) => {
        layoutSets.push([folder, layout])
      }),
      ptyCreate: vi.fn(async () => `pty-${++ptyCounter}`),
      ptyDestroy: vi.fn(),
      ptyWrite: vi.fn(),
      ptyResize,
      browserDrag,
      // The file-backed panes read through these; a refusal renders their own error state.
      markdownRead: vi.fn(async () => ({ ok: false, code: 'not-found' })),
      canvasRead: vi.fn(async () => ({ ok: false, code: 'not-found' })),
      explorerListDir: vi.fn(async () => ({ entries: [], error: 'read-failed' })),
      explorerSearch: vi.fn(async () => ({ results: [], truncated: false }))
    } as Record<string, unknown>,
    {
      get: (target, key: string) => {
        if (key in target) return target[key]
        return key.startsWith('on') ? none : vi.fn(async () => null)
      }
    }
  )
}

const FOLDER = '/repo/alpha'
const OTHER = '/repo/beta'
let wrapper: VueWrapper | null = null

function seedFolder(path: string, sessionId: string): void {
  const sessions = useSessionsStore()
  sessions.folders.push({
    path,
    alias: path.split('/').pop(),
    expanded: true,
    sessions: [
      {
        sessionId,
        projectPath: path,
        summary: '',
        firstPrompt: '',
        modified: new Date().toISOString(),
        resumable: true
      }
    ]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
}

const ROOT = resolve(__dirname, '..')
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), 'utf8')

// jsdom's CSS parser drops a unitless-zero flex basis (`1 1 0`); remember the raw string Vue assigns so a test can
// read back what the layout asked for.
const rawFlex = new WeakMap<object, string>()
let flexDescriptor: PropertyDescriptor | undefined
beforeAll(() => {
  const proto = Object.getPrototypeOf(document.createElement('div').style) as object
  flexDescriptor = Object.getOwnPropertyDescriptor(proto, 'flex')
  if (!flexDescriptor?.get || !flexDescriptor.set) return
  const { get, set } = flexDescriptor
  Object.defineProperty(proto, 'flex', {
    configurable: true,
    get() {
      return rawFlex.get(this) ?? get.call(this)
    },
    set(v: string) {
      rawFlex.set(this, String(v))
      set.call(this, v)
    }
  })
})
afterAll(() => {
  const proto = Object.getPrototypeOf(document.createElement('div').style) as object
  if (flexDescriptor) Object.defineProperty(proto, 'flex', flexDescriptor)
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  i18n.global.locale.value = 'en'
  localStorage.clear()
  helpersSets = []
  layoutSets = []
  storedLayouts = {}
  hoisted.terminals.length = 0
  hoisted.observers.length = 0
  hoisted.dims.cols = 80
  hoisted.dims.rows = 24
  hoisted.mode.real = false
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    cb: () => void
    targets: Element[] = []
    constructor(cb: () => void) {
      this.cb = cb
      hoisted.observers.push(this)
    }
    observe(el: Element): void {
      this.targets.push(el)
    }
    unobserve(): void {}
    disconnect(): void {}
  }
  const probe = (globalThis as unknown as { __probe?: { mounted: number; unmounted: number } })
    .__probe
  if (probe) {
    probe.mounted = 0
    probe.unmounted = 0
  }
  setActivePinia(createPinia())
  stubApi()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/* ---------------------------------------------------------------------------------------------- */

const APP_STUBS = Object.fromEntries(
  [
    'Sidebar',
    'Topbar',
    'StatusFooter',
    'EmptyState',
    'FolderView',
    'CloudSessionPanel',
    'Onboarding',
    'TakeoverHost',
    'TerminalPane',
    'SessionPreview',
    'FolderPreview',
    'SessionMenu',
    'FolderMenu',
    'SidebarHiddenPopover',
    'AddFolderDialog',
    'SettingsDialog',
    'ClaudeBootDialog',
    'NewSessionDialog',
    'RemoveWorktreeDialog',
    'NewWorktreeDialog',
    'NewFolderDialog',
    'OpenSubfolderDialog',
    'RenameFolderDialog',
    'RenameRepoDialog',
    'MemoryLocationDialog',
    'CommandPalette',
    'McpConfirmOverlay',
    'ToastStack'
  ].map((n) => [n, true])
)

/** Let the folder's layout load, the pane tabs land and the group bodies register. */
async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await flushPromises()
    await nextTick()
  }
}

/** The group of `folder` holding tab `tabId`. */
function groupOf(tabId: string, folder = FOLDER): string {
  const l = useTabsStore().layoutOf(folder)
  const g = Object.values(l.groups).find((x) => x.tabOrder.includes(tabId))
  expect(g, `a group holds ${tabId}`).toBeDefined()
  return g!.id
}

/** The tab group element `groupId` of the folder on screen. */
const groupEl = (groupId: string): HTMLElement =>
  document.querySelector(`[data-group-id="${groupId}"]`) as HTMLElement

/** The box a group takes in the layout: it holds the island and what is drawn over its border. */
const groupBox = (groupId: string): HTMLElement => groupEl(groupId).parentElement!

/** The pane wrapper the pane layer teleports into its group's body. */
const paneEl = (id: string): HTMLElement =>
  document.querySelector(`[data-tab-pane][data-pane-id="${id}"]`) as HTMLElement

/**
 * Mount the App shell with one folder, its session and two shell panes as tabs. With `split` (the default) the second
 * pane moves to a group of its own, so the folder holds two groups side by side: `a` shown in the first, `b` in the
 * second, which is the active one. Returns the pane ids.
 */
async function mountApp(opts: { real?: boolean; split?: boolean; other?: boolean } = {}): Promise<{
  w: VueWrapper
  ids: string[]
}> {
  hoisted.mode.real = opts.real === true
  seedFolder(FOLDER, 's1')
  if (opts.other) seedFolder(OTHER, 's2')
  wrapper = mount(App, {
    attachTo: document.body,
    global: { plugins: [i18n], stubs: APP_STUBS }
  })
  useSessionsStore().select('s1')
  await settle()
  const helpers = useHelpersStore()
  const a = helpers.addShellHelper(FOLDER, FOLDER)
  await settle()
  const b = helpers.addShellHelper(FOLDER, FOLDER)
  await settle()
  if (opts.split !== false) {
    useTabsStore().update(FOLDER, (l) => splitGroup(l, l.activeGroupId, 'row'))
    await settle()
    expect(groupOf(a), 'the panes stand in two groups').not.toBe(groupOf(b))
  }
  return { w: wrapper, ids: [a, b] }
}

/** `pane.expandToWindow`, as its chord would run it. */
async function expandActiveGroup(): Promise<void> {
  binding('pane.expandToWindow').handler()
  await settle()
}

/* ---------------------------------------------------------------------------------------------- */

describe('enter and exit', () => {
  it('the store enters, toggles off, re-targets and exits explicitly', async () => {
    // Tabs shell S-6: expand is held per group by the tabs store, no longer per pane by the helpers store.
    const tabs = useTabsStore()
    expect(typeof tabs.toggleExpand, 'toggleExpand exists').toBe('function')
    expect(typeof tabs.exitExpand, 'exitExpand exists').toBe('function')
    let l = openTab(createLayout(), { kind: 'session', target: 's1' })
    l = openTab(l, { kind: 'session', target: 's2' })
    storedLayouts[FOLDER] = splitGroup(l, 'g-1', 'row')
    await tabs.load(FOLDER)
    const [a, b] = Object.keys(tabs.layoutOf(FOLDER).groups)
    expect(a).toBeDefined()
    expect(b).toBeDefined()

    expect(tabs.expandedGroupOf(FOLDER)).toBeNull()
    tabs.toggleExpand(FOLDER, a)
    expect(tabs.expandedGroupOf(FOLDER)).toBe(a)
    // The expanded group is drawn over the others exactly as the maximized one.
    expect(tabs.maximizedGroupOf(FOLDER)).toBe(a)
    // Another group re-targets directly, no exit first.
    tabs.toggleExpand(FOLDER, b)
    expect(tabs.expandedGroupOf(FOLDER)).toBe(b)
    // The same group again exits.
    tabs.toggleExpand(FOLDER, b)
    expect(tabs.expandedGroupOf(FOLDER)).toBeNull()

    tabs.toggleExpand(FOLDER, a)
    tabs.exitExpand(FOLDER)
    expect(tabs.expandedGroupOf(FOLDER)).toBeNull()
  })

  it('closing the expanded pane clears the expanded state', async () => {
    // Tabs shell S-6: the expanded group holds only that pane; closing it closes the group, and the expand goes.
    const { w, ids } = await mountApp()
    const tabs = useTabsStore()
    await expandActiveGroup()
    expect(tabs.expandedGroupOf(FOLDER)).toBe(groupOf(ids[1]))
    useHelpersStore().removeHelper(FOLDER, ids[1])
    await settle()
    expect(tabs.expandedGroupOf(FOLDER)).toBeNull()
    expect(w.get('[data-app-shell]').attributes('data-expand')).toBeUndefined()
  })

  it('the last tab of the only group closes: the expand goes and the window comes back', async () => {
    // Tabs shell S-11: the only group stays when its last tab closes, empty; an expand held on it would keep the
    // sidebar hidden over nothing (the expand entry is in the tab menu now, and no tab is left to open it).
    const tabs = useTabsStore()
    storedLayouts[FOLDER] = openTab(createLayout(), { kind: 'browser', openedBy: 'operator' })
    await tabs.load(FOLDER)
    const layout = tabs.layoutOf(FOLDER)
    const [only] = Object.keys(layout.groups)
    tabs.toggleExpand(FOLDER, only!)
    expect(tabs.expandedGroupOf(FOLDER)).toBe(only)
    const [tab] = Object.keys(layout.tabs)
    tabs.update(FOLDER, (l) => closeTab(l, tab!))
    expect(Object.keys(tabs.layoutOf(FOLDER).groups)).toEqual([only])
    expect(tabs.expandedGroupOf(FOLDER)).toBeNull()
  })

  it('pane.expandToWindow expands the group of an xterm pane and leaves it again', async () => {
    // Tabs shell S-6: the pane header's Expand button went; expand is the group's, reached by the binding.
    const { w, ids } = await mountApp({ real: true })
    const tabs = useTabsStore()
    const group = groupOf(ids[1])
    expect(useTabsStore().layoutOf(FOLDER).activeGroupId).toBe(group)

    await expandActiveGroup()
    expect(tabs.expandedGroupOf(FOLDER)).toBe(group)
    expect(w.get('[data-app-shell]').attributes('data-expand')).toBe('')
    expect(groupEl(group).hasAttribute('data-maximized'), 'drawn over the others').toBe(true)
    expect(paneEl(ids[1]).closest('[data-group-id]')).toBe(groupEl(group))
    await expandActiveGroup()
    expect(tabs.expandedGroupOf(FOLDER)).toBeNull()
    expect(groupEl(group).hasAttribute('data-maximized')).toBe(false)
  })

  it('every helper pane kind can be expanded to the window, and it toggles', async () => {
    hoisted.mode.real = true
    seedFolder(FOLDER, 's1')
    wrapper = mount(App, {
      attachTo: document.body,
      global: { plugins: [i18n], stubs: APP_STUBS }
    })
    useSessionsStore().select('s1')
    await settle()
    const helpers = useHelpersStore()
    const tabs = useTabsStore()
    const ids: Record<string, string> = {
      shell: helpers.addShellHelper(FOLDER, FOLDER),
      markdown: helpers.addMarkdownHelper(FOLDER, `${FOLDER}/README.md`, FOLDER),
      memory: helpers.addMemoryHelper(FOLDER, FOLDER),
      explorer: helpers.addExplorerHelper(FOLDER, FOLDER),
      canvas: helpers.addCanvasHelper(FOLDER, `${FOLDER}/board.harnucanvas.json`, FOLDER),
      browser: helpers.addBrowserHelper(FOLDER, {
        paneId: 'bp-test',
        name: '',
        url: 'about:blank',
        openedBy: 'operator',
        partition: 'operator',
        ownerSessionId: null
      })
    }
    await settle()
    expect(document.querySelectorAll('[data-tab-pane]')).toHaveLength(Object.keys(ids).length)
    for (const [kind, id] of Object.entries(ids)) {
      // Tabs shell S-6: the pane's tab is shown in its group, and the binding expands that group.
      tabs.update(FOLDER, (l) => focusTab(l, id))
      await settle()
      const wrap = paneEl(id)
      expect(wrap, `${kind}: pane is rendered`).toBeTruthy()
      expect(
        wrap.querySelector('button[aria-label="Expand to window"]'),
        `${kind}: the pane header carries no expand button of its own`
      ).toBeNull()
      expect(tabs.expandedGroupOf(FOLDER)).toBeNull()
      await expandActiveGroup()
      expect(tabs.expandedGroupOf(FOLDER), `${kind}: the binding expands its group`).toBe(
        groupOf(id)
      )
      const group = wrap.closest('[data-group-id]') as HTMLElement
      expect(group.hasAttribute('data-maximized'), `${kind}: its group is drawn over all`).toBe(
        true
      )
      expect(wrap.style.display, `${kind}: shown while expanded`).not.toBe('none')
      await expandActiveGroup()
      expect(tabs.expandedGroupOf(FOLDER), `${kind}: the binding exits it`).toBeNull()
    }
  })

  it('Esc exits the expanded view', async () => {
    await mountApp()
    const tabs = useTabsStore()
    await expandActiveGroup()
    expect(tabs.expandedGroupOf(FOLDER)).not.toBeNull()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(tabs.expandedGroupOf(FOLDER)).toBeNull()
  })

  it('Esc does nothing when no group is expanded and leaves a terminal its own Esc', async () => {
    const { w, ids } = await mountApp()
    const tabs = useTabsStore()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(tabs.expandedGroupOf(FOLDER)).toBeNull()

    await expandActiveGroup()
    const xterm = document.createElement('textarea')
    xterm.className = 'xterm-helper-textarea'
    const host = document.createElement('div')
    host.className = 'xterm'
    host.appendChild(xterm)
    w.element.appendChild(host)
    xterm.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(tabs.expandedGroupOf(FOLDER), 'a terminal keeps its Esc').toBe(groupOf(ids[1]))
  })

  it('the maximize chord (⌘⇧M) exits an expanded view instead of toggling maximize', async () => {
    await mountApp()
    const tabs = useTabsStore()
    await expandActiveGroup()
    expect(tabs.expandedGroupOf(FOLDER)).not.toBeNull()
    binding('pane.toggleMaximize').handler()
    await flushPromises()
    expect(tabs.expandedGroupOf(FOLDER)).toBeNull()
    expect(tabs.maximizedGroupOf(FOLDER), 'maximize was not toggled').toBeNull()
  })

  it('pane.expandToWindow is a bindable action with no default chord, and no chord is shared', () => {
    const row = KEYBINDINGS.find((k) => k.id === 'pane.expandToWindow')
    expect(row, 'pane.expandToWindow is in the keybindings table').toBeDefined()
    expect(row?.defaultKeys).toBeNull()
    const maximize = KEYBINDINGS.find((k) => k.id === 'pane.toggleMaximize')
    expect(maximize?.defaultKeys).toBe('Cmd+Shift+M')
    const sharing = KEYBINDINGS.filter((k) => k.defaultKeys === 'Cmd+Shift+M')
    expect(
      sharing.map((k) => k.id),
      'the maximize chord belongs to one action'
    ).toEqual(['pane.toggleMaximize'])
  })
})

/* ---------------------------------------------------------------------------------------------- */

describe('expanded layout', () => {
  it('keeps only the theme picker in Appearance', async () => {
    wrapper = mount(SettingsDialog, { global: { plugins: [i18n], stubs: { teleport: true } } })
    useUiStore().openSettings('appearance')
    await flushPromises()
    expect(wrapper.get('#set-theme').findAll('[role="radio"]').length).toBeGreaterThan(1)
    expect(wrapper.findAll('[role="dialog"] section')).toHaveLength(1)
  })

  it('keeps the expand action labels in both locales', () => {
    for (const name of ['en', 'pt-BR']) {
      const msgs = JSON.parse(read(`src/renderer/src/i18n/${name}.json`))
      expect(msgs.keybindings.actions.pane_expandToWindow, `${name} action label`).toBeTruthy()
      expect(msgs.helperPane.expand, `${name} helperPane.expand`).toBeTruthy()
      expect(msgs.helperPane.exitExpand, `${name} helperPane.exitExpand`).toBeTruthy()
    }
  })

  it('hides the sidebar and covers the other groups even with retired preferences on disk', async () => {
    stubApi({ floatingPanels: false, expandHides: 'session-only' })
    const settings = useSettingsStore()
    await settings.init()
    const { w, ids } = await mountApp()
    const [a, b] = ids
    expect(groupEl(groupOf(b)).hasAttribute('data-maximized')).toBe(false)
    await expandActiveGroup()
    expect(w.get('[data-app-shell]').attributes('data-expand')).toBe('')
    // Tabs shell S-6: the session area is the tab layout; the expanded group covers the other groups instead of the
    // area collapsing, and the panes under it are concealed (still mounted, still running).
    expect(groupEl(groupOf(b)).hasAttribute('data-maximized')).toBe(true)
    expect(groupBox(groupOf(b)).classList.contains('tab-group-max')).toBe(true)
    expect(groupEl(groupOf(a)).hasAttribute('data-maximized')).toBe(false)
    expect(document.querySelector(`[data-probe-id="${a}"]`)?.getAttribute('data-concealed')).toBe(
      'true'
    )
    expect(document.querySelector(`[data-probe-id="${b}"]`)?.getAttribute('data-concealed')).toBe(
      'false'
    )
    expect(w.get('sidebar-stub').classes()).toContain('lm-collapse-w')
    // The divider that touched the collapsed sidebar collapses with it.
    expect(w.get('[data-float-divider]').classes()).toContain('lm-collapse-w')
    // Topbar and footer are never collapsed.
    expect(w.findAll('[data-app-shell] > :last-child.lm-collapse')).toHaveLength(0)

    useTabsStore().exitExpand(FOLDER)
    await settle()
    expect(w.get('[data-app-shell]').attributes('data-expand')).toBeUndefined()
    expect(groupEl(groupOf(b)).hasAttribute('data-maximized')).toBe(false)
    expect(w.get('sidebar-stub').classes()).not.toContain('lm-collapse-w')
    expect(document.querySelector(`[data-probe-id="${a}"]`)?.getAttribute('data-concealed')).toBe(
      'false'
    )
    settings.dispose()
  })

  it('opening Needs you leaves an expand that hides the sidebar', async () => {
    const { w } = await mountApp()
    await expandActiveGroup()
    expect(w.get('[data-app-shell]').attributes('data-expand')).toBe('')

    useLayoutStore().openNeedsYou()
    await flushPromises()
    expect(w.get('[data-app-shell]').attributes('data-expand')).toBeUndefined()
  })

  it('the expanded group takes the whole layout and the others stay under it at their size', async () => {
    // Tabs shell S-6: the stack's per-pane flex collapse is gone. The expanded group is drawn over the whole layout
    // (`tab-group-max`), and the split around the covered group keeps its ratio: nothing under it resizes.
    const { ids } = await mountApp()
    const split = document.querySelector('[data-split-id]') as HTMLElement
    expect(split).toBeTruthy()
    const sides = [...split.children].filter((c) => !c.hasAttribute('data-split-divider'))
    const before = sides.map((s) => (s as HTMLElement).style.flex)
    expect(before[0]).toContain('1 0')
    await expandActiveGroup()
    expect(groupBox(groupOf(ids[1])).classList.contains('tab-group-max')).toBe(true)
    expect(groupBox(groupOf(ids[0])).classList.contains('tab-group-max')).toBe(false)
    expect(sides.map((s) => (s as HTMLElement).style.flex)).toEqual(before)
  })
})

/* ---------------------------------------------------------------------------------------------- */

// BUG-334: the sidebar gestures, the strip's exit button and its empty part all lead out of the wide view.
describe('the way out of an expanded or maximized group', () => {
  const exits = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>('[data-strip-exit]')
  ]
  const inGroup = (groupId: string, selector: string): HTMLElement =>
    groupEl(groupId).querySelector(selector) as HTMLElement

  async function press(el: HTMLElement, type: 'click' | 'dblclick' = 'click'): Promise<void> {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, detail: type === 'click' ? 1 : 2 }))
    await settle()
  }

  for (const collapsed of [false, true]) {
    const before = collapsed ? 'collapsed' : 'open'

    it(`view.toggleSidebar leaves the expanded view and shows the sidebar (${before} before)`, async () => {
      const { w } = await mountApp()
      useLayoutStore().setSidebarCollapsed(collapsed)
      await expandActiveGroup()

      binding('view.toggleSidebar').handler()
      await settle()

      expect(useTabsStore().expandedGroupOf(FOLDER)).toBeNull()
      expect(useLayoutStore().sidebarCollapsed).toBe(false)
      expect(w.get('[data-app-shell]').attributes('data-expand')).toBeUndefined()
      expect(w.get('sidebar-stub').classes()).not.toContain('lm-collapse-w')
    })

    it(`the expanded strip's show-sidebar button does the same (${before} before)`, async () => {
      const { ids } = await mountApp()
      useLayoutStore().setSidebarCollapsed(collapsed)
      await expandActiveGroup()

      await press(inGroup(groupOf(ids[1]), '[data-strip-show-sidebar]'))

      expect(useTabsStore().expandedGroupOf(FOLDER)).toBeNull()
      expect(useLayoutStore().sidebarCollapsed).toBe(false)
    })
  }

  it('view.toggleSidebar still collapses and shows the sidebar when nothing is expanded', async () => {
    await mountApp()
    const layout = useLayoutStore()
    binding('view.toggleSidebar').handler()
    expect(layout.sidebarCollapsed).toBe(true)
    binding('view.toggleSidebar').handler()
    expect(layout.sidebarCollapsed).toBe(false)
  })

  it('only the expanded group has the exit button, and it returns to the split without a remount', async () => {
    const { ids } = await mountApp()
    const probe = (globalThis as unknown as { __probe: { mounted: number; unmounted: number } })
      .__probe
    const nodes = ids.map(paneEl)
    const mounted = probe.mounted
    expect(exits()).toHaveLength(0)

    await expandActiveGroup()
    expect(exits()).toHaveLength(1)
    const exit = inGroup(groupOf(ids[1]), '[data-strip-exit]')
    expect(exit.getAttribute('aria-label')).toBe('Exit expanded view')

    await press(exit)

    expect(useTabsStore().expandedGroupOf(FOLDER)).toBeNull()
    expect(useTabsStore().maximizedGroupOf(FOLDER)).toBeNull()
    expect(exits()).toHaveLength(0)
    expect(ids.map(paneEl)).toEqual(nodes)
    expect(probe.mounted).toBe(mounted)
    expect(probe.unmounted).toBe(0)
  })

  it('a maximized group has the button too: expanded over it returns to it, then to the split', async () => {
    const { ids } = await mountApp()
    const tabs = useTabsStore()
    const group = groupOf(ids[1])
    tabs.toggleMaximize(FOLDER, group)
    await settle()
    expect(inGroup(group, '[data-strip-exit]').getAttribute('aria-label')).toBe('Restore group')
    await expandActiveGroup()
    expect(inGroup(group, '[data-strip-exit]').getAttribute('aria-label')).toBe(
      'Exit expanded view'
    )

    await press(inGroup(group, '[data-strip-exit]'))
    expect(tabs.expandedGroupOf(FOLDER)).toBeNull()
    expect(tabs.maximizedGroupOf(FOLDER)).toBe(group)
    expect(inGroup(group, '[data-strip-exit]').getAttribute('aria-label')).toBe('Restore group')

    await press(inGroup(group, '[data-strip-exit]'))
    expect(tabs.maximizedGroupOf(FOLDER)).toBeNull()
    expect(exits()).toHaveLength(0)
    expect((globalThis as unknown as { __probe: { unmounted: number } }).__probe.unmounted).toBe(0)
  })

  it('a double click on the empty strip leaves the expanded view', async () => {
    const { ids } = await mountApp()
    const tabs = useTabsStore()
    const group = groupOf(ids[1])
    await expandActiveGroup()

    await press(inGroup(group, '[data-strip-drag]'), 'dblclick')

    expect(tabs.expandedGroupOf(FOLDER)).toBeNull()
    expect(tabs.maximizedGroupOf(FOLDER), 'it does not maximize on the way out').toBeNull()
  })

  it('a double click on an expanded strip over a maximized group goes back to the maximized one', async () => {
    const { ids } = await mountApp()
    const tabs = useTabsStore()
    const group = groupOf(ids[1])
    tabs.toggleMaximize(FOLDER, group)
    await expandActiveGroup()

    await press(inGroup(group, '[data-strip-drag]'), 'dblclick')

    expect(tabs.expandedGroupOf(FOLDER)).toBeNull()
    expect(tabs.maximizedGroupOf(FOLDER)).toBe(group)
  })
})

/* ---------------------------------------------------------------------------------------------- */

describe('no remount', () => {
  it('the expanded pane keeps its DOM node and its component instance across enter and exit', async () => {
    // Tabs shell S-6: "no remount" is now the same teleported pane node in the same group body across the group expand.
    const { ids } = await mountApp()
    const probe = (globalThis as unknown as { __probe: { mounted: number; unmounted: number } })
      .__probe
    const node = paneEl(ids[1])
    const inner = node.firstElementChild
    const parent = node.parentElement
    const other = paneEl(ids[0])
    const mountedBefore = probe.mounted

    await expandActiveGroup()
    expect(paneEl(ids[1])).toBe(node)
    expect(node.firstElementChild).toBe(inner)
    expect(node.parentElement, 'never re-parented').toBe(parent)
    expect(paneEl(ids[0])).toBe(other)
    await expandActiveGroup()
    expect(paneEl(ids[1])).toBe(node)
    expect(node.firstElementChild).toBe(inner)
    expect(node.parentElement).toBe(parent)
    expect(probe.mounted).toBe(mountedBefore)
    expect(probe.unmounted).toBe(0)
  })

  it('an xterm pane keeps the same Terminal and the same PTY across enter and exit', async () => {
    await mountApp({ real: true })
    const created = (window.api.ptyCreate as unknown as ReturnType<typeof vi.fn>).mock.calls.length
    expect(created).toBe(2)
    const terms = [...hoisted.terminals]
    const elements = terms.map((t) => t.element)

    await expandActiveGroup()
    await expandActiveGroup()

    expect(hoisted.terminals).toHaveLength(2)
    expect(hoisted.terminals).toEqual(terms)
    for (const [i, term] of terms.entries()) {
      expect(term.disposed).toBe(false)
      expect(term.element).toBe(elements[i])
      expect(document.body.contains(term.element)).toBe(true)
    }
    expect((window.api.ptyCreate as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(
      created
    )
    expect(window.api.ptyDestroy as unknown as ReturnType<typeof vi.fn>).not.toHaveBeenCalled()
    expect(document.querySelectorAll('[data-tab-pane]')).toHaveLength(2)
  })
})

/* ---------------------------------------------------------------------------------------------- */

describe('ephemeral and focus ring', () => {
  it('never reaches the saved layout, helpers.json or localStorage', async () => {
    // Tabs shell S-6: the layout is saved to `tab-layouts.json`; `helpers.json` is never written any more.
    await mountApp()
    await vi.advanceTimersByTimeAsync(2000)
    const writesBefore = layoutSets.length
    await expandActiveGroup()
    await vi.advanceTimersByTimeAsync(2000)
    expect(useTabsStore().expandedGroupOf(FOLDER)).not.toBeNull()
    expect(JSON.stringify(layoutSets.slice(writesBefore))).not.toMatch(/expand/i)
    expect(JSON.stringify(useTabsStore().layoutOf(FOLDER))).not.toMatch(/expand/i)
    expect(helpersSets).toEqual([])
    expect(localStorage.length === 0 || !/expand/i.test(JSON.stringify({ ...localStorage }))).toBe(
      true
    )
  })

  it('resets on a folder switch, and is per folder', async () => {
    // Tabs shell S-6: the expand is held per folder by the tabs store. The folder's own session tab sits in the
    // expanded group here, so coming back to it does not change the active group on its own.
    const { w } = await mountApp({ other: true })
    const tabs = useTabsStore()
    const sessions = useSessionsStore()
    const s1Tab = Object.values(tabs.layoutOf(FOLDER).tabs).find((t) => t.target === 's1')!
    tabs.update(FOLDER, (l) => focusTab(l, s1Tab.id))
    await settle()
    const home = groupOf(s1Tab.id)
    await expandActiveGroup()
    expect(tabs.expandedGroupOf(FOLDER)).toBe(home)

    sessions.select('s2')
    await settle()
    expect(w.get('[data-app-shell]').attributes('data-expand')).toBeUndefined()
    expect(tabs.expandedGroupOf(OTHER)).toBeNull()
    // Expanding in the other folder does not touch the first one…
    await expandActiveGroup()
    expect(tabs.expandedGroupOf(OTHER)).not.toBeNull()
    expect(w.get('[data-app-shell]').attributes('data-expand')).toBe('')
    // …and coming back finds the first folder back in its normal layout.
    sessions.select('s1')
    await settle()
    expect(tabs.expandedGroupOf(FOLDER)).toBeNull()
    expect(w.get('[data-app-shell]').attributes('data-expand')).toBeUndefined()
  })

  // Tabs shell S-6: the pure `applyExpandToRing` went with the stack; the ring is App's walk over the groups,
  // asserted in the app below.
  it('in the app, F6 walks only the expanded group while a group is expanded', async () => {
    // Tabs shell S-6: the ring is App's walk over the groups; the groups under the expanded one are out of it.
    const { ids } = await mountApp()
    const [a, b] = ids
    const tabs = useTabsStore()
    expect(focusRegion(b)).toBe(true)
    await settle()
    expect(focusedRegionId()).toBe(b)
    // Sanity: with nothing expanded F6 reaches the other group.
    binding('pane.focusNext').handler()
    await settle()
    expect(focusedRegionId()).toBe(a)
    focusRegion(b)
    await settle()
    expect(tabs.layoutOf(FOLDER).activeGroupId).toBe(groupOf(b))

    await expandActiveGroup()
    expect(tabs.expandedGroupOf(FOLDER)).toBe(groupOf(b))
    for (const id of ['pane.focusNext', 'pane.focusPrev']) {
      binding(id).handler()
      await settle()
      expect(focusedRegionId(), `${id} stays in the expanded group`).toBe(b)
      expect(tabs.expandedGroupOf(FOLDER), `${id} keeps the expanded view`).toBe(groupOf(b))
    }
  })
})

/* ---------------------------------------------------------------------------------------------- */

describe('single reflow after motion', () => {
  const frames = (n: number, step: number, fn: () => void) => {
    for (let i = 0; i < n; i++) {
      fn()
      vi.advanceTimersByTime(step)
    }
  }

  it('the reflow gate refits once, after the last frame of a motion', () => {
    expect(typeof layoutModule.createReflowGate, 'createReflowGate exists').toBe('function')
    let motion = true
    const fit = vi.fn()
    const gate = layoutModule.createReflowGate({
      isMotion: () => motion,
      fit,
      delayMs: layoutModule.REFLOW_DELAY_MS,
      setTimer: (cb, ms) => setTimeout(cb, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
    })
    // ~220ms of animation observed at 60fps: a resize observation every frame.
    frames(14, 16, () => gate.observe())
    expect(fit, 'never per frame').not.toHaveBeenCalled()
    motion = false
    vi.advanceTimersByTime(layoutModule.REFLOW_DELAY_MS + 5)
    expect(fit).toHaveBeenCalledTimes(1)
  })

  it('outside a motion every observation refits at once (a drag stays live)', () => {
    expect(typeof layoutModule.createReflowGate).toBe('function')
    const fit = vi.fn()
    const gate = layoutModule.createReflowGate({
      isMotion: () => false,
      fit,
      delayMs: layoutModule.REFLOW_DELAY_MS,
      setTimer: (cb, ms) => setTimeout(cb, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
    })
    frames(5, 16, () => gate.observe())
    expect(fit).toHaveBeenCalledTimes(5)
  })

  it('a real xterm pane resizes its grid once for a whole animated expand', async () => {
    const { ids } = await mountApp({ real: true })
    const layout = useLayoutStore()
    expect(typeof layout.beginLayoutMotion).toBe('function')
    await vi.advanceTimersByTimeAsync(2000)
    // Tabs shell S-6: the expanded group's pane, found by where its terminal and its observer live.
    const wrap = paneEl(ids[1])
    const term = hoisted.terminals.find((t) => t.element && wrap.contains(t.element))!
    expect(term, 'the pane of the expanded group has a terminal').toBeDefined()
    const observer = hoisted.observers.find((o) => o.targets.some((el) => wrap.contains(el)))!
    expect(observer, 'the pane observes its host').toBeDefined()
    const before = term.resizes

    layout.beginLayoutMotion()
    binding('pane.expandToWindow').handler()
    await nextTick()
    // The grid takes 18 different sizes over the animation; the pane must not follow them.
    for (let i = 0; i < 18; i++) {
      hoisted.dims.cols = 80 + i * 3
      hoisted.dims.rows = 24 + i
      observer.cb()
      vi.advanceTimersByTime(12)
    }
    expect(term.resizes - before, 'no refit while the motion runs').toBe(0)
    vi.advanceTimersByTime(2000)
    expect(layout.layoutMotion).toBe(false)
    expect(term.resizes - before, 'one refit after it').toBe(1)
    expect(term.cols).toBe(80 + 17 * 3)
  })
})

/* ---------------------------------------------------------------------------------------------- */

describe('motion controller', () => {
  function controller(opts: { reduced?: boolean } = {}) {
    const log: string[] = []
    const motion = layoutModule.createLayoutMotion({
      durationMs: () => 220,
      reduced: () => opts.reduced === true,
      onChange: (on: boolean) => log.push(on ? 'flag-on' : 'flag-off'),
      freeze: (on: boolean) => log.push(on ? 'freeze' : 'thaw'),
      setTimer: (cb: () => void, ms: number) => setTimeout(cb, ms),
      clearTimer: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>)
    })
    return { motion, log }
  }

  it('freezes browser panes and sets the flag for one duration plus slack, then releases both once', () => {
    expect(typeof layoutModule.createLayoutMotion, 'createLayoutMotion exists').toBe('function')
    const { motion, log } = controller()
    expect(motion.begin()).toBe(true)
    expect(log).toEqual(['flag-on', 'freeze'])
    vi.advanceTimersByTime(200)
    expect(log).toEqual(['flag-on', 'freeze'])
    vi.advanceTimersByTime(220 - 200 + layoutModule.LAYOUT_MOTION_SLACK_MS + 1)
    expect(log).toEqual(['flag-on', 'freeze', 'flag-off', 'thaw'])
  })

  it('reads --dur-slow in either unit (220ms or 0.22s), and falls back when it is missing', () => {
    expect(typeof layoutModule.slowDurationMs, 'slowDurationMs exists').toBe('function')
    const root = document.documentElement
    root.style.setProperty('--dur-slow', '220ms')
    expect(layoutModule.slowDurationMs()).toBe(220)
    root.style.setProperty('--dur-slow', '0.22s')
    expect(layoutModule.slowDurationMs()).toBe(220)
    root.style.removeProperty('--dur-slow')
    expect(layoutModule.slowDurationMs()).toBe(220)
  })

  it('a second change during a motion extends it without freezing twice', () => {
    expect(typeof layoutModule.createLayoutMotion).toBe('function')
    const { motion, log } = controller()
    motion.begin()
    vi.advanceTimersByTime(150)
    motion.begin()
    vi.advanceTimersByTime(150)
    expect(log).toEqual(['flag-on', 'freeze'])
    vi.advanceTimersByTime(400)
    expect(log).toEqual(['flag-on', 'freeze', 'flag-off', 'thaw'])
  })

  it('does not end while a layout transition is still running, then ends once it is done', () => {
    expect(typeof layoutModule.createLayoutMotion).toBe('function')
    let running = true
    const log: string[] = []
    const motion = layoutModule.createLayoutMotion({
      durationMs: () => 220,
      reduced: () => false,
      onChange: (on: boolean) => log.push(on ? 'flag-on' : 'flag-off'),
      freeze: (on: boolean) => log.push(on ? 'freeze' : 'thaw'),
      setTimer: (cb: () => void, ms: number) => setTimeout(cb, ms),
      clearTimer: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>),
      busy: () => running
    })
    motion.begin()
    vi.advanceTimersByTime(220 + layoutModule.LAYOUT_MOTION_SLACK_MS + 200)
    expect(log, 'still frozen while a transition runs').toEqual(['flag-on', 'freeze'])
    running = false
    vi.advanceTimersByTime(120)
    expect(log).toEqual(['flag-on', 'freeze', 'flag-off', 'thaw'])
  })

  it('the layout store drives it: an expand starts a motion that freezes browser panes, then ends', async () => {
    await mountApp()
    const layout = useLayoutStore()
    expect(layout.layoutMotion).toBe(false)
    binding('pane.expandToWindow').handler()
    await flushPromises()
    expect(layout.layoutMotion).toBe(true)
    expect(document.querySelector('[data-app-shell]')?.getAttribute('data-layout-motion')).toBe(
      'on'
    )
    expect(browserDrag).toHaveBeenCalledWith(true)
    await vi.advanceTimersByTimeAsync(1500)
    expect(layout.layoutMotion).toBe(false)
    expect(document.querySelector('[data-app-shell]')?.hasAttribute('data-layout-motion')).toBe(
      false
    )
    expect(browserDrag).toHaveBeenLastCalledWith(false)
    expect(browserDrag).toHaveBeenCalledTimes(2)
  })

  it('maximize and sidebar collapse start a motion too; a divider drag does not', async () => {
    const { w, ids } = await mountApp()
    const layout = useLayoutStore()
    const tabs = useTabsStore()
    const motionAfter = async (fn: () => void): Promise<boolean> => {
      await vi.advanceTimersByTimeAsync(1500)
      fn()
      await flushPromises()
      const on = layout.layoutMotion
      await vi.advanceTimersByTimeAsync(1500)
      return on
    }
    // Tabs shell S-6: a pane maximizes with its group.
    expect(await motionAfter(() => tabs.toggleMaximize(FOLDER, groupOf(ids[0])))).toBe(true)
    expect(await motionAfter(() => tabs.toggleMaximize(FOLDER, groupOf(ids[0])))).toBe(true)
    expect(await motionAfter(() => layout.setSidebarCollapsed(true))).toBe(true)
    expect(await motionAfter(() => layout.setSidebarCollapsed(false))).toBe(true)
    await settle()

    // Dragging a divider changes a size on every move and never animates.
    const drag = async (el: Element, from: number, to: number): Promise<boolean> => {
      el.dispatchEvent(
        new MouseEvent('mousedown', { clientX: from, bubbles: true, cancelable: true })
      )
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: to, bubbles: true }))
      document.dispatchEvent(new MouseEvent('mouseup', { clientX: to, bubbles: true }))
      await flushPromises()
      return layout.layoutMotion
    }
    const widthBefore = layout.sidebarWidth
    expect(await drag(w.get('[data-float-divider]').element, 300, 340)).toBe(false)
    expect(layout.sidebarWidth, 'the sidebar divider did move').not.toBe(widthBefore)

    // Tabs shell S-6: the divider between two groups (the stack's divider went); jsdom has no layout, so the split
    // reports a box of its own.
    const split = document.querySelector('[data-split-id]') as HTMLElement
    vi.spyOn(split, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 600,
      width: 1000,
      height: 600,
      x: 0,
      y: 0,
      toJSON: () => ({})
    } as DOMRect)
    const root = () => tabs.layoutOf(FOLDER).root as { ratio?: number }
    const ratioBefore = root().ratio
    expect(await drag(w.get('[data-split-divider]').element, 500, 400)).toBe(false)
    expect(root().ratio, 'the split divider did move').not.toBe(ratioBefore)
  })
})

/* ---------------------------------------------------------------------------------------------- */

describe('reduced motion', () => {
  /** The motion block of main.css, between its two marker comments. */
  function motionCss(): string {
    const css = read('src/renderer/src/styles/main.css')
    const start = css.indexOf('/* layout-motion:start */')
    const end = css.indexOf('/* layout-motion:end */')
    expect(start, 'main.css has the layout-motion:start marker').toBeGreaterThanOrEqual(0)
    expect(end, 'main.css has the layout-motion:end marker').toBeGreaterThan(start)
    return css.slice(start, end)
  }

  it('transitions exist only under the transient flag and use --dur-slow and --ease', () => {
    const css = motionCss()
    const transitions = [...css.matchAll(/([^{}]+)\{([^{}]*transition[^{}]*)\}/g)]
    expect(transitions.length).toBeGreaterThan(0)
    for (const [, selector, body] of transitions) {
      expect(selector, 'a transition is scoped to the motion flag').toContain(
        '[data-layout-motion]'
      )
      expect(body).toContain('var(--dur-slow)')
      expect(body).toContain('var(--ease)')
    }
    // Nothing outside the flag animates, so a divider drag (which never sets it) is never eased.
    expect(css.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(
      /(^|\})\s*\[data-lm\][^{]*\{[^}]*transition/
    )
  })

  it('the existing reduce block turns every layout transition off', () => {
    const css = read('src/renderer/src/styles/main.css')
    const blocks = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/g)]
    const joined = blocks.map((b) => b[1]).join('\n')
    expect(joined).toMatch(/\[data-layout-motion\][^{]*\{[^}]*transition:\s*none\s*!important/)
    expect(css.match(/\/\* layout-motion:start \*\//g)).toHaveLength(1)
  })

  it('under prefers-reduced-motion the controller never sets the flag or freezes a browser pane', () => {
    expect(typeof layoutModule.createLayoutMotion).toBe('function')
    const log: string[] = []
    const motion = layoutModule.createLayoutMotion({
      durationMs: () => 220,
      reduced: () => true,
      onChange: (on: boolean) => log.push(`flag-${on}`),
      freeze: (on: boolean) => log.push(`freeze-${on}`),
      setTimer: (cb: () => void, ms: number) => setTimeout(cb, ms),
      clearTimer: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>)
    })
    expect(motion.begin()).toBe(false)
    vi.advanceTimersByTime(1000)
    expect(log).toEqual([])
  })

  it('the store honours the media query: no flag and no freeze when the OS asks for reduced motion', async () => {
    const matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {}
    }))
    vi.stubGlobal('matchMedia', matchMedia)
    const { ids } = await mountApp()
    const layout = useLayoutStore()
    await expandActiveGroup()
    // The layout still changes (the group is expanded), it just snaps.
    expect(useTabsStore().expandedGroupOf(FOLDER)).toBe(groupOf(ids[1]))
    expect(layout.layoutMotion).toBe(false)
    expect(browserDrag).not.toHaveBeenCalled()
  })
})

/* ---------------------------------------------------------------------------------------------- */

/**
 * Tabs shell S-6: the pane shortcuts act on the tab they name. A terminal behind another tab of its group is shown by
 * the terminal toggle, and ⌘W with a pane tab focused closes that tab, never a session tab hidden behind it.
 */
describe('the pane shortcuts on pane tabs', () => {
  it('the terminal toggle shows a terminal tab that sits behind another tab', async () => {
    const { ids } = await mountApp({ split: false })
    const [a, b] = ids
    const tabs = useTabsStore()
    const g = groupOf(a)
    expect(tabs.layoutOf(FOLDER).groups[g].activeTabId, 'the second shell is shown').toBe(b)
    ;(document.activeElement as HTMLElement | null)?.blur()
    binding('terminal.toggle').handler()
    await settle()
    expect(tabs.layoutOf(FOLDER).groups[g].activeTabId, 'the first shell is shown').toBe(a)
  })

  it('⌘W with a pane tab focused closes that tab, not the session tab behind it', async () => {
    const { ids } = await mountApp({ split: false })
    const [, b] = ids
    const tabs = useTabsStore()
    const sessionTab = Object.values(tabs.layoutOf(FOLDER).tabs).find((t) => t.kind === 'session')
    expect(sessionTab, 'the session has its tab').toBeDefined()
    // The pane's own root holds the focus (not its xterm, so the chord is not the terminal's Ctrl+W).
    const root = document.querySelector(`[data-focus-region="${b}"]`) as HTMLElement
    root.focus()
    expect(focusedRegionId()).toBe(b)
    binding('session.close').handler()
    await settle()
    expect(tabs.layoutOf(FOLDER).tabs[b], 'the focused pane tab closed').toBeUndefined()
    expect(tabs.layoutOf(FOLDER).tabs[sessionTab!.id], 'the session tab stays').toBeDefined()
  })
})

describe('a pane under the restoring cover', () => {
  it('while a shelved worktree restores for a clicked session, the pane tabs on screen are concealed', async () => {
    const { ids } = await mountApp()
    const [, b] = ids
    const probe = (): string | null | undefined =>
      document.querySelector(`[data-probe-id="${b}"]`)?.getAttribute('data-concealed')
    expect(probe(), 'shown before the restore').toBe('false')
    // The restore never ends in this test: the "Restoring worktree" cover stays over the session area.
    ;(window.api as unknown as Record<string, unknown>).gcRestoreShelved = () =>
      new Promise(() => undefined)
    const member = {
      id: 'shelved-1',
      label: 'feat/old',
      repoPath: FOLDER,
      worktreePath: '/repo/alpha-old'
    }
    void useSessionsStore().restoreShelvedWorktree(member as never, 's9')
    await settle()
    expect(useSessionsStore().shelvedRestoringLabel).toBe('feat/old')
    expect(probe(), 'a native page view never paints over the cover').toBe('true')
  })
})
