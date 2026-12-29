// @vitest-environment jsdom
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { MenuItemConstructorOptions } from 'electron'
import { i18n } from '@renderer/i18n'
import App from '../src/renderer/src/App.vue'
import KeybindingsPane from '../src/renderer/src/components/KeybindingsPane.vue'
import {
  RIGHT_SIDEBAR_WIDTH_DEFAULT,
  RIGHT_SIDEBAR_WIDTH_MAX,
  RIGHT_SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_DEFAULT,
  useLayoutStore
} from '../src/renderer/src/stores/layout'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { buildAppMenu } from '../src/main/menu'

/**
 * The right sidebar's shell (design.md §6 "Right sidebar"): its width and collapsed flag in the layout store, and how
 * the shell shows it.
 */

vi.mock('electron', () => ({
  Menu: { buildFromTemplate: (t: unknown) => t, setApplicationMenu: () => {} },
  app: { name: 'Harnu', quit: () => {} },
  BrowserWindow: class {}
}))

// Pinned to Linux before `menu.ts` loads, so the menu under test does not follow the machine running the suite.
const realPlatform = vi.hoisted(() => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: 'linux' })
  return descriptor
})
afterAll(() => {
  Object.defineProperty(process, 'platform', realPlatform)
})

const WIDTH_KEY = 'om2tab.rightSidebarWidth'
const COLLAPSED_KEY = 'om2tab.rightSidebarCollapsed'

/** A restart: the same `localStorage`, fresh stores. */
function restart(): ReturnType<typeof useLayoutStore> {
  setActivePinia(createPinia())
  return useLayoutStore()
}

/** The shortcut listener `useShortcuts` hands the preload: what the native menu drives. */
let fireMenu: (actionId: string) => void = () => {}

function stubApi(): void {
  const base: Record<string, unknown> = {
    claudeChangelogGet: vi.fn(async () => ({
      releases: [],
      lastReadVersion: '',
      lastFetchedAt: 0
    })),
    helpersGet: vi.fn(async () => null),
    onShortcut: (cb: (actionId: string) => void) => {
      fireMenu = cb
      return () => {}
    }
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(base, {
    get: (target, key: string) => {
      if (key in target) return target[key]
      return key.startsWith('on') ? () => () => {} : vi.fn(async () => null)
    }
  })
}

/** Everything the shell draws that is not a sidebar, a divider or the tab layout. */
const STUBS = Object.fromEntries(
  [
    'Sidebar',
    'StatusFooter',
    'EmptyState',
    'FolderView',
    'Onboarding',
    'TakeoverHost',
    'TabPaneLayer',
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

const FOLDER = '/repo/alpha'
let wrapper: VueWrapper | null = null

/** The shell with a folder on screen (a session of it is selected), or with none. */
async function mountShell(opts: { folder?: boolean } = {}): Promise<VueWrapper> {
  const sessions = useSessionsStore()
  sessions.folders.push({
    path: FOLDER,
    alias: 'alpha',
    expanded: true,
    sessions: [
      {
        sessionId: 's1',
        projectPath: FOLDER,
        summary: '',
        firstPrompt: '',
        modified: new Date().toISOString(),
        resumable: true
      }
    ]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  if (opts.folder !== false) sessions.select('s1')
  wrapper = mount(App, { attachTo: document.body, global: { plugins: [i18n], stubs: STUBS } })
  await flushPromises()
  return wrapper
}

const rightSidebar = (w: VueWrapper) => w.find('[data-column="right-sidebar"]')
const dividers = (w: VueWrapper) => w.findAll('[data-float-divider]')

/** Shown = drawn, not collapsed to nothing and reachable. */
function isShown(w: VueWrapper): boolean {
  const aside = rightSidebar(w)
  // jsdom has no `inert` property, so Vue writes the attribute there with the boolean as its value.
  return (
    aside.exists() &&
    !aside.classes().includes('lm-collapse-w') &&
    aside.attributes('inert') !== 'true'
  )
}

function drag(el: Element, fromX: number, toX: number): void {
  el.dispatchEvent(new MouseEvent('mousedown', { clientX: fromX, bubbles: true, cancelable: true }))
  document.dispatchEvent(new MouseEvent('mousemove', { clientX: toX, bubbles: true }))
  document.dispatchEvent(new MouseEvent('mouseup', { clientX: toX, bubbles: true }))
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  localStorage.clear()
  setActivePinia(createPinia())
  stubApi()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('right sidebar state', () => {
  it('clamps, persists and resets the width', async () => {
    const layout = useLayoutStore()
    expect([RIGHT_SIDEBAR_WIDTH_MIN, RIGHT_SIDEBAR_WIDTH_DEFAULT, RIGHT_SIDEBAR_WIDTH_MAX]).toEqual(
      [200, 280, 560]
    )
    expect(layout.rightSidebarWidth).toBe(280)

    layout.setRightSidebarWidth(50)
    expect(layout.rightSidebarWidth).toBe(200)
    layout.setRightSidebarWidth(5000)
    expect(layout.rightSidebarWidth).toBe(560)
    layout.setRightSidebarWidth(430)
    await nextTick()
    expect(localStorage.getItem(WIDTH_KEY)).toBe('430')
    expect(restart().rightSidebarWidth, 'survives a restart').toBe(430)

    for (const [stored, loaded] of [
      ['9999', 560],
      ['1', 200],
      ['garbage', 280]
    ] as const) {
      localStorage.setItem(WIDTH_KEY, stored)
      expect(restart().rightSidebarWidth, stored).toBe(loaded)
    }

    // A double click on its divider resets it, and leaves the left sidebar alone.
    localStorage.clear()
    restart()
    const w = await mountShell()
    const live = useLayoutStore()
    live.toggleRightSidebar()
    live.setSidebarWidth(320)
    live.setRightSidebarWidth(500)
    await flushPromises()
    await dividers(w)[1].trigger('dblclick')
    expect(live.rightSidebarWidth).toBe(280)
    expect(live.sidebarWidth).toBe(320)
  })

  it('starts collapsed and keeps its state', async () => {
    const layout = useLayoutStore()
    expect(layout.rightSidebarCollapsed).toBe(true)
    await nextTick()
    expect(localStorage.getItem(COLLAPSED_KEY), 'the default is not written').toBeNull()

    layout.toggleRightSidebar()
    await nextTick()
    expect(localStorage.getItem(COLLAPSED_KEY)).toBe('false')
    expect(restart().rightSidebarCollapsed, 'open survives a restart').toBe(false)

    useLayoutStore().setRightSidebarCollapsed(true)
    await nextTick()
    expect(restart().rightSidebarCollapsed, 'collapsed survives a restart').toBe(true)

    localStorage.setItem(COLLAPSED_KEY, 'garbage')
    expect(restart().rightSidebarCollapsed).toBe(true)

    // A fresh install draws neither the sidebar nor its divider.
    localStorage.clear()
    restart()
    const w = await mountShell()
    expect(rightSidebar(w).exists()).toBe(false)
    expect(dividers(w)).toHaveLength(1)
  })
})

describe('right sidebar in the shell', () => {
  it('the toggle command flips the collapsed state', async () => {
    const w = await mountShell()
    const layout = useLayoutStore()

    fireMenu('view.toggleRightSidebar')
    await flushPromises()
    expect(layout.rightSidebarCollapsed).toBe(false)
    expect(isShown(w)).toBe(true)
    expect(dividers(w)).toHaveLength(2)
    expect(rightSidebar(w).attributes('style')).toContain('width: 280px')
    expect(rightSidebar(w).attributes('aria-label')).toBe('Right sidebar')
    expect(layout.sidebarCollapsed, 'the left sidebar is not touched').toBe(false)

    fireMenu('view.toggleRightSidebar')
    await flushPromises()
    expect(layout.rightSidebarCollapsed).toBe(true)
    expect(isShown(w)).toBe(false)
    expect(rightSidebar(w).exists(), 'it stays mounted, so its content keeps its state').toBe(true)
    expect(dividers(w)).toHaveLength(1)

    // The native menu entry that fires it.
    const send = vi.fn()
    const template = buildAppMenu(
      () => ({ webContents: { send } }) as never
    ) as unknown as MenuItemConstructorOptions[]
    const view = template.find((m) => m.label === '&View')!
    const item = (view.submenu as MenuItemConstructorOptions[]).find(
      (i) => i.label === 'Toggle Right Sidebar'
    )!
    expect(item.accelerator).toBe('CmdOrCtrl+Alt+B')
    ;(item.click as unknown as () => void)()
    expect(send).toHaveBeenCalledWith('shortcut:fired', 'view.toggleRightSidebar')

    // Settings → Keyboard lists it with its chord.
    const pane = mount(KeybindingsPane, { global: { plugins: [i18n] } })
    await flushPromises()
    const row = pane.get('[data-kb-row="view.toggleRightSidebar"]')
    expect(row.text()).toContain('Toggle the right sidebar')
    expect(row.text()).toContain('Alt')
    pane.unmount()
  })

  it('does nothing with no folder on screen, and keeps the stored flag', async () => {
    localStorage.setItem(COLLAPSED_KEY, 'false')
    const w = await mountShell({ folder: false })
    const layout = useLayoutStore()
    expect(rightSidebar(w).exists()).toBe(false)
    expect(dividers(w)).toHaveLength(1)
    fireMenu('view.toggleRightSidebar')
    await flushPromises()
    expect(layout.rightSidebarCollapsed).toBe(false)

    // The folder arrives on screen: the sidebar comes with it, and goes with it.
    const sessions = useSessionsStore()
    sessions.select('s1')
    await flushPromises()
    expect(isShown(w)).toBe(true)
    sessions.selectedId = null
    await flushPromises()
    expect(isShown(w)).toBe(false)
    expect(dividers(w)).toHaveLength(1)
  })

  it('hides while a group is expanded to the window', async () => {
    const w = await mountShell()
    const layout = useLayoutStore()
    const tabs = useTabsStore()
    fireMenu('view.toggleRightSidebar')
    await flushPromises()
    expect(isShown(w)).toBe(true)

    tabs.toggleExpand(FOLDER, tabs.layoutOf(FOLDER).activeGroupId)
    await flushPromises()
    expect(w.get('[data-app-shell]').attributes('data-expand')).toBe('')
    expect(isShown(w)).toBe(false)
    expect(rightSidebar(w).classes()).toContain('lm-collapse-w')
    for (const d of dividers(w)) expect(d.classes()).toContain('lm-collapse-w')
    expect(w.get('sidebar-stub').classes()).toContain('lm-collapse-w')
    expect(layout.rightSidebarCollapsed, 'hidden, not collapsed').toBe(false)

    tabs.exitExpand(FOLDER)
    await flushPromises()
    expect(isShown(w)).toBe(true)
    for (const d of dividers(w)) expect(d.classes()).not.toContain('lm-collapse-w')
  })

  it('drags each sidebar away from its own edge', async () => {
    const w = await mountShell()
    const layout = useLayoutStore()
    fireMenu('view.toggleRightSidebar')
    await flushPromises()
    const [left, right] = dividers(w)

    drag(right.element, 900, 860)
    expect(layout.rightSidebarWidth).toBe(RIGHT_SIDEBAR_WIDTH_DEFAULT + 40)
    expect(layout.sidebarWidth).toBe(SIDEBAR_WIDTH_DEFAULT)

    drag(left.element, 300, 340)
    expect(layout.sidebarWidth).toBe(SIDEBAR_WIDTH_DEFAULT + 40)
    expect(layout.rightSidebarWidth).toBe(RIGHT_SIDEBAR_WIDTH_DEFAULT + 40)
    await left.trigger('dblclick')
    expect(layout.sidebarWidth).toBe(SIDEBAR_WIDTH_DEFAULT)
  })

  it('animates a toggle like the left sidebar does', async () => {
    const w = await mountShell()
    const layout = useLayoutStore()
    fireMenu('view.toggleRightSidebar')
    await nextTick()
    expect(layout.layoutMotion).toBe(true)
    await flushPromises()
    for (const el of [rightSidebar(w), dividers(w)[1]]) {
      expect(el.attributes('data-lm')).toBe('')
    }
  })
})
