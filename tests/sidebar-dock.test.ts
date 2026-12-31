// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { nextTick } from 'vue'

/**
 * Sidebar redesign S-4 — the bottom dock and the end of the Fleet rail (design.md §6 "Bottom dock",
 * spec AC-17, AC-18, AC-19). jsdom has no box model: the geometry and the Floating panels islands
 * (AC-20) are measured and captured in the running app. Neutral vocabulary only.
 */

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
vi.mock('../src/renderer/src/lib/notification-sound', () => ({ playNotificationSound: vi.fn() }))

const bindings = (): CapturedBinding[] =>
  (globalThis as unknown as { __bindings: CapturedBinding[] }).__bindings
const binding = (id: string): CapturedBinding => {
  const found = bindings().find((b) => b.id === id)
  expect(found, `${id} is registered`).toBeDefined()
  return found as CapturedBinding
}

import { i18n } from '@renderer/i18n'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import App from '../src/renderer/src/App.vue'
import Sidebar from '../src/renderer/src/components/Sidebar.vue'
import { useSessionsStore, type Session } from '../src/renderer/src/stores/sessions'
import { useLayoutStore } from '../src/renderer/src/stores/layout'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { useYourMoveStore } from '../src/renderer/src/stores/your-move'
import { PARK_TTL_MS } from '../src/main/mcp/confirm-core'
import { DESCRIPTOR_BY_ID, KEYBINDINGS } from '../src/main/keybindings-core'
import type { CardView } from '../src/main/your-move/core'
import type { McpConfirmPending } from '../src/preload'

// jsdom has no CSS.escape; the sidebar's reveal-and-scroll watch uses it, a tick after the test.
;(globalThis as unknown as { CSS?: { escape: (value: string) => string } }).CSS ??= {
  escape: (value) => value
}

const FOLDER = '/w/org-a/api-gateway'
const MINUTE = 60_000

let cards: CardView[] = []
let activateInbox: (() => void) | null = null

function stubApi(): void {
  const none = (): (() => void) => () => {}
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {
      claudeChangelogGet: vi.fn(async () => ({
        releases: [],
        lastReadVersion: '',
        lastFetchedAt: 0
      })),
      claudeConfigGetResolved: vi.fn(async () => ({})),
      approvalsList: vi.fn(async () => []),
      mcpConfirmsList: vi.fn(async () => []),
      foldersLoad: vi.fn(async () => []),
      userProjectsList: vi.fn(async () => ({ projects: [], hiddenPaths: [] })),
      yourMoveList: vi.fn(async () => structuredClone(cards)),
      yourMovePrefsGet: vi.fn(async () => ({ mode: 'live' })),
      orchestratorListArmed: vi.fn(async () => []),
      onNotifyActivateInbox: (cb: () => void) => {
        activateInbox = cb
        return () => {}
      }
    } as Record<string, unknown>,
    {
      get: (target, key: string) => {
        if (key in target) return target[key]
        return key.startsWith('on') ? none : vi.fn(async () => null)
      }
    }
  )
}

function seedFolder(): void {
  useSessionsStore().folders.push({
    path: FOLDER,
    alias: 'api-gateway',
    expanded: true,
    sessions: [
      {
        sessionId: 's1',
        projectPath: FOLDER,
        summary: 'Rate limiter',
        firstPrompt: '',
        created: new Date().toISOString(),
        modified: new Date().toISOString(),
        status: 'idle',
        resumable: true
      } as Session
    ]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
}

const confirm = (): McpConfirmPending =>
  ({
    id: 'c1',
    prompt: 'create_worktree · api-gateway',
    permissionMode: 'default',
    nonDefaultFlags: [],
    commands: ['npm ci'],
    mode: 'parked',
    deadline: Date.now() + PARK_TTL_MS - 11 * MINUTE
  }) as McpConfirmPending

const moveCard = (id: string, minutes: number): CardView => ({
  id,
  sessionId: 's1',
  folder: FOLDER,
  kind: 'decide',
  ask: `Pick the cache backend ${id}`,
  source: 'judge',
  lane: 'live',
  openedAt: Date.now() - minutes * MINUTE,
  updatedAt: Date.now(),
  answerable: false,
  optionDeliverable: []
})

const STUBS = Object.fromEntries(
  [
    'Topbar',
    'StatusFooter',
    'EmptyState',
    'FolderView',
    'CloudSessionPanel',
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

let wrapper: VueWrapper | null = null

async function mountSidebar(): Promise<VueWrapper> {
  seedFolder()
  wrapper = mount(Sidebar, { global: { plugins: [i18n] }, attachTo: document.body })
  await useYourMoveStore().init()
  await flushPromises()
  return wrapper
}

async function mountApp(): Promise<VueWrapper> {
  seedFolder()
  wrapper = mount(App, { global: { plugins: [i18n], stubs: STUBS }, attachTo: document.body })
  await useYourMoveStore().init()
  await flushPromises()
  return wrapper
}

const section = (w: VueWrapper, id: 'needs-you' | 'return-here') => w.find(`[data-dock="${id}"]`)
const head = (w: VueWrapper, id: 'needs-you' | 'return-here') =>
  w.get(`[data-dock="${id}"] [data-dock-head]`)
const isOpen = (w: VueWrapper, id: 'needs-you' | 'return-here'): boolean =>
  head(w, id).attributes('aria-expanded') === 'true'

beforeEach(() => {
  i18n.global.locale.value = 'en'
  localStorage.clear()
  setActivePinia(createPinia())
  cards = []
  activateInbox = null
  stubApi()
})

afterEach(async () => {
  wrapper?.unmount()
  wrapper = null
  // Folding the sidebar in the mounted app starts a layout motion that a timer ends. Let it end while `window`
  // still exists: on a slow runner that timer fired after the environment was gone.
  const layout = useLayoutStore()
  await vi.waitUntil(() => !layout.layoutMotion, { timeout: 5000 })
  document.body.innerHTML = ''
})

describe('the bottom dock', () => {
  it('needs you and return here sit in the dock', async () => {
    cards = [moveCard('m1', 25), moveCard('m2', 5)]
    const w = await mountSidebar()
    const store = useSessionsStore()
    store.parkedConfirms = new Map([[confirm().id, confirm()]])
    await nextTick()

    // Above Add folder, below the list: Needs you, Return here, Add folder.
    const column = [...w.element.children] as HTMLElement[]
    const index = (selector: string): number => column.findIndex((c) => c.matches(selector))
    const list = index('[data-island="sidebar-list"]')
    expect(index('[data-dock="needs-you"]')).toBeGreaterThan(list)
    expect(index('[data-dock="return-here"]')).toBeGreaterThan(index('[data-dock="needs-you"]'))
    expect(index('[data-island="sidebar-dock"]')).toBeGreaterThan(
      index('[data-dock="return-here"]')
    )

    // Folded by default, with label, count and the oldest item's age.
    for (const id of ['needs-you', 'return-here'] as const) {
      expect(isOpen(w, id)).toBe(false)
      expect(w.get(`[data-dock="${id}"] [data-dock-body]`).attributes('style')).toContain(
        'display: none'
      )
    }
    expect(head(w, 'needs-you').text().replace(/\s+/g, ' ')).toBe('Needs you 1 11m')
    // Return here in mode Live counts sessions (both cards are one session's), not cards.
    expect(head(w, 'return-here').text().replace(/\s+/g, ' ')).toBe('Return here 1 25m')

    // The open bodies hold the confirm row and Your move cards.
    await head(w, 'needs-you').trigger('click')
    expect(isOpen(w, 'needs-you')).toBe(true)
    const needs = w.get('[data-dock="needs-you"] [data-dock-body]')
    expect(needs.text()).toContain('create_worktree · api-gateway')
    expect(needs.text()).not.toContain('npm ci')

    await head(w, 'return-here').trigger('click')
    const returns = w.get('[data-dock="return-here"] [data-dock-body]')
    // One row for the session, its oldest ask on the row; a lone session starts open, so the
    // other card is the row under it.
    expect(returns.findAll('[data-ym-session]')).toHaveLength(1)
    expect(returns.get('[data-ym-ask]').text()).toBe('Pick the cache backend m1')
    expect(returns.text()).toContain('Pick the cache backend m2')
  })

  // T922 — one dock row height (design.md §6 "Bottom dock"): the Add folder button and the dock
  // heads carry the same size class, and nothing pads the Add folder island taller than theirs.
  it('gives the Add folder button and the Return here head one height', async () => {
    cards = [moveCard('m1', 25)]
    const w = await mountSidebar()
    const addFolder = w.get('[data-island="sidebar-dock"] [data-dock-section] > button')
    expect(addFolder.text()).toBe('Add folder')
    for (const button of [head(w, 'return-here'), addFolder]) {
      expect(button.classes(), button.text()).toContain('h-[34px]')
    }
    const row = addFolder.element.parentElement as HTMLElement
    expect([row.style.paddingTop, row.style.paddingBottom]).toEqual(['0px', '0px'])
  })

  // T922 — Add folder touches its island border now, as the heads do, so its ring sits inside too.
  it('draws the Add folder focus ring inside its island', async () => {
    const w = await mountSidebar()
    const addFolder = w.get('[data-island="sidebar-dock"] [data-dock-section] > button')
    expect(addFolder.attributes('data-dock-add')).toBeDefined()
    const css = readFileSync('src/renderer/src/styles/main.css', 'utf8')
    expect(css).toMatch(
      /\[data-dock-add\]:focus-visible:not\(\.no-default-ring\)[^{}]*\{\s*outline-offset: -2px;/
    )
  })

  // The section's border-box height holds the head plus the island's two 1px borders.
  it('never squeezes a dock section below its head and borders', async () => {
    cards = [moveCard('m1', 25)]
    const w = await mountSidebar()
    expect(section(w, 'return-here').classes()).toContain('min-h-[36px]')
  })

  // The confirm starts with a 7px dot beside a 12.5px / 1.4 line: 5px down centres it (4px sat 1.25px high).
  it('centres the dot of a parked confirm on the first text line', async () => {
    const w = await mountSidebar()
    const store = useSessionsStore()
    store.parkedConfirms = new Map([[confirm().id, confirm()]])
    await nextTick()
    const dots = w.findAll('[data-dock="needs-you"] [data-dock-body] .rounded-full.bg-warning')
    expect(dots.map((dot) => (dot.element as HTMLElement).style.marginTop)).toEqual(['5px'])
  })

  it('renders nothing for an empty section and never reopens it by itself', async () => {
    const w = await mountSidebar()
    const store = useSessionsStore()
    expect(section(w, 'needs-you').exists()).toBe(false)
    expect(section(w, 'return-here').exists()).toBe(false)

    await nextTick()
    store.parkedConfirms = new Map([[confirm().id, confirm()]])
    await nextTick()
    // An arriving confirm never opens the section.
    expect(isOpen(w, 'needs-you')).toBe(false)
    await head(w, 'needs-you').trigger('click')
    store.parkedConfirms = new Map()
    await nextTick()
    expect(section(w, 'needs-you').exists()).toBe(false)

    store.parkedConfirms = new Map([[confirm().id, confirm()]])
    await nextTick()
    expect(isOpen(w, 'needs-you')).toBe(false)
  })
})

describe('the Fleet rail is gone', () => {
  it('the fleet rail does not render', async () => {
    const w = await mountApp()
    await flushPromises()

    const html = w.html()
    expect(w.find('[data-rail-column]').exists()).toBe(false)
    expect(w.find('[data-column="rail"]').exists()).toBe(false)
    expect(w.find('[data-dsqa^="fleet-rail"]').exists()).toBe(false)
    expect(w.find('[data-island^="rail-"]').exists()).toBe(false)
    for (const text of ['Would-have', 'Active missions', 'Fleet rail']) {
      expect(html).not.toContain(text)
    }
    // No fourth column: the sidebar, its divider and the main column are all the shell has.
    const columns = w.get('[data-columns]').element
    expect([...columns.children].map((c) => c.tagName)).toEqual(['ASIDE', 'DIV', 'MAIN'])

    for (const file of ['InboxRail.vue', 'FleetBoardCard.vue']) {
      expect(existsSync(`src/renderer/src/components/${file}`), file).toBe(false)
    }
  })
})

describe('reaching Needs you', () => {
  async function ready(): Promise<VueWrapper> {
    const w = await mountApp()
    await useSessionsStore().init()
    await flushPromises()
    seedFolder()
    useSessionsStore().parkedConfirms = new Map([[confirm().id, confirm()]])
    await flushPromises()
    return w
  }

  it('deep link and shortcut open needs you', async () => {
    const w = await ready()
    const layout = useLayoutStore()
    const fold = async (): Promise<void> => {
      if (isOpen(w, 'needs-you')) await head(w, 'needs-you').trigger('click')
      layout.setSidebarCollapsed(true)
      await flushPromises()
    }
    // Nothing opened it on its own.
    expect(isOpen(w, 'needs-you')).toBe(false)

    const gestures: [string, () => void][] = [
      ['OS notification', () => activateInbox!()],
      ['⌘⇧A', () => binding('inbox.toggle').handler()],
      ['palette "Open approvals"', () => binding('inbox.open').handler()]
    ]
    for (const [name, gesture] of gestures) {
      await fold()
      gesture()
      await flushPromises()
      expect(layout.sidebarCollapsed, name).toBe(false)
      expect(isOpen(w, 'needs-you'), name).toBe(true)
    }

    // Pressed again, the shortcut folds it.
    binding('inbox.toggle').handler()
    await flushPromises()
    expect(isOpen(w, 'needs-you')).toBe(false)
    // The deep link and the palette action only ever open.
    activateInbox!()
    activateInbox!()
    binding('inbox.open').handler()
    await flushPromises()
    expect(isOpen(w, 'needs-you')).toBe(true)

    // Commands that only drove the rail are gone.
    for (const id of ['view.fleetRail', 'inbox.toggleOrder', 'inbox.filter', 'inbox.showAll']) {
      expect(
        bindings().some((b) => b.id === id),
        id
      ).toBe(false)
      expect(
        KEYBINDINGS.some((k) => k.id === id),
        id
      ).toBe(false)
    }
    expect(DESCRIPTOR_BY_ID['inbox.toggle'].defaultKeys).toBe('Cmd+Shift+A')
  })

  it('the shortcut leaves a pane expanded to the window instead of folding what it hides', async () => {
    const w = await ready()
    const helpers = useHelpersStore()
    // jsdom has no scrollIntoView; selecting a session reveals its row with it.
    HTMLElement.prototype.scrollIntoView = vi.fn()
    useSessionsStore().select('s1')
    helpers.addShellHelper(FOLDER, FOLDER)
    await head(w, 'needs-you').trigger('click')
    await flushPromises()
    // Tabs shell S-6: the pane is a tab, and expand to window belongs to its group.
    const tabs = useTabsStore()
    const group = tabs.layoutOf(FOLDER).activeGroupId
    tabs.toggleExpand(FOLDER, group)
    await flushPromises()
    expect(tabs.expandedGroupOf(FOLDER)).toBe(group)

    binding('inbox.toggle').handler()
    await flushPromises()
    expect(tabs.expandedGroupOf(FOLDER)).toBeNull()
    expect(isOpen(w, 'needs-you')).toBe(true)
  })
})
