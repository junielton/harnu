// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h } from 'vue'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { i18n } from '@renderer/i18n'
import FolderMenu from '../src/renderer/src/components/FolderMenu.vue'
import TabStripMenu from '../src/renderer/src/components/TabStripMenu.vue'
import ToastStack from '../src/renderer/src/components/ToastStack.vue'
import { useStripMenus } from '../src/renderer/src/composables/useStripMenus'
import { useMemoryAnnounce } from '../src/renderer/src/composables/useMemoryAnnounce'
import { STRIP_MENU_ICONS } from '../src/renderer/src/lib/strip-menu-icons'
import { installTabSync, folderOnScreen } from '../src/renderer/src/lib/tab-sync'
import { installPaneTabSync } from '../src/renderer/src/lib/pane-tab-sync'
import { openTab } from '../src/renderer/src/lib/tab-layout'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { useNotificationsStore } from '../src/renderer/src/stores/notifications'
import { claimMemoryAnnouncement } from '../src/main/memory-announce'
import { realTmpdir } from './helpers/tmp'
import type { FolderEntry } from '../src/preload'

/**
 * Memory first use S-2 (spec `docs/specs/2026-12-29-memory-first-use/spec.md`, AC-2 to AC-4): every way into the
 * project memory ends with the pane on screen. "On screen" is read the way `App.vue` draws the main area: no full-area
 * view over it, no Folder View instead of the tabs, and the memory tab is the one the active group shows.
 */

const WEB = '/work/example-web'
const API = '/work/example-api'

const NOW = new Date().toISOString()

function session(id: string, projectPath: string) {
  return {
    sessionId: id,
    summary: id,
    firstPrompt: '',
    modified: NOW,
    status: 'idle',
    taskState: 'idle',
    fullPath: `/home/u/.claude/projects/x/${id}.jsonl`,
    resumable: true,
    projectPath
  }
}

const DISK = [
  { path: WEB, alias: 'example-web', sessions: [session('w1', WEB)] },
  { path: API, alias: 'example-api', sessions: [session('a1', API)] }
] as unknown as FolderEntry[]

interface World {
  disk: FolderEntry[]
  pinned: string[]
  hidden: string[]
  /** Folders whose directory is no longer on disk. */
  gone: string[]
  /** Tab layouts "on disk", as main keeps them. */
  layouts: Map<string, unknown>
  /** The fake home the announcement is claimed in: shared by every start, as `~` is. */
  home: string
}

let world: World
let wrappers: VueWrapper[] = []
/** The claims of the notice that went to the real files: `settle` waits for them. */
let claims: Promise<boolean>[] = []

function api() {
  const known: Record<string, unknown> = {
    foldersLoad: vi.fn(async () => world.disk),
    userProjectsList: vi.fn(async () => ({
      projects: world.pinned.map((path) => ({ path })),
      hiddenPaths: [...world.hidden]
    })),
    orchestratorListArmed: vi.fn(async () => []),
    probeGit: vi.fn(async () => []),
    getPathForFile: vi.fn(() => null),
    githubPullsUrl: vi.fn(async () => null),
    tabLayoutsGet: vi.fn(async (folder: string) => world.layouts.get(folder) ?? null),
    tabLayoutsSet: vi.fn((folder: string, layout: unknown) => {
      world.layouts.set(folder, JSON.parse(JSON.stringify(layout)))
    }),
    helpersGet: vi.fn(async () => null),
    memoryClaimAnnouncement: vi.fn(() => {
      const claim = claimMemoryAnnouncement(world.home)
      claims.push(claim)
      return claim
    }),
    memoryFolderExists: vi.fn(async (path: string) => !world.gone.includes(path))
  }
  return new Proxy(known, {
    get: (target, key: string) =>
      target[key] ?? (key.startsWith('on') ? () => () => {} : vi.fn(async () => undefined))
  })
}

/** One start of the app: fresh stores over the same disk and home. */
async function start(): Promise<void> {
  for (const w of wrappers) w.unmount()
  wrappers = []
  document.body.innerHTML = ''
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = api()
  await useSessionsStore().reloadModel()
  installTabSync()
  installPaneTabSync()
}

async function rounds(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await flushPromises()
    await new Promise((r) => setTimeout(r, 0))
  }
}

/**
 * Lets the app catch up. The claim writes files, which takes as long as the disk does: a number of
 * rounds does not cover it, so it is waited for, and what follows it gets rounds of its own.
 */
async function settle(): Promise<void> {
  await rounds()
  await Promise.allSettled(claims)
  await rounds()
}

/** The repository whose memory the operator is looking at, or null when no memory pane is on screen. */
function memoryOnScreen(): string | null {
  if (useUiStore().activeView) return null
  const folder = folderOnScreen(useSessionsStore())
  if (!folder) return null
  const tabs = useTabsStore()
  if (tabs.isFolderViewHeld(folder)) return null
  const layout = tabs.layouts[folder]
  const shown = layout?.groups[layout.activeGroupId]?.activeTabId
  const tab = shown ? layout!.tabs[shown] : undefined
  return tab?.kind === 'memory' ? (tab.target ?? null) : null
}

/** The memory tabs of a folder's layout. */
function memoryTabs(folder: string): string[] {
  const layout = useTabsStore().layouts[folder]
  return Object.values(layout?.tabs ?? {})
    .filter((t) => t.kind === 'memory')
    .map((t) => t.target ?? '')
}

function click(el: Element | null): void {
  expect(el).not.toBeNull()
  ;(el as HTMLElement).click()
}

/** The dots of a tab strip, wired as `TabStrip.vue` and `TabWindowStrip.vue` wire them. */
function mountDots(folder: string): void {
  const Host = defineComponent({
    setup() {
      const menus = useStripMenus()
      return () =>
        h(TabStripMenu, {
          kind: 'views',
          label: 'Views',
          icon: STRIP_MENU_ICONS.explorer,
          icons: STRIP_MENU_ICONS,
          folder,
          onSelect: (id: Parameters<typeof menus.run>[2]) => {
            const layout = useTabsStore().layoutOf(folder)
            menus.run(folder, layout.activeGroupId, id)
          }
        })
    }
  })
  wrappers.push(mount(Host, { attachTo: document.body, global: { plugins: [i18n] } }))
}

/** The two clicks: the dots, then "Project memory". */
async function memoryFromDots(): Promise<void> {
  click(document.querySelector('[data-strip-menu-trigger="views"]'))
  await settle()
  click(document.querySelector('[data-strip-menu="views"] [data-menu-item="project-memory"]'))
  await settle()
}

async function folderMenu(path: string): Promise<void> {
  wrappers.push(mount(FolderMenu, { attachTo: document.body, global: { plugins: [i18n] } }))
  useUiStore().openFolderMenu({ projectPath: path, x: 10, y: 10 } as never)
  await settle()
}

const TOP_ROW = '[role="menu"] > [data-menu-item="project-memory"]'

beforeEach(async () => {
  localStorage.clear()
  claims = []
  world = {
    disk: DISK,
    pinned: [],
    hidden: [],
    gone: [],
    layouts: new Map(),
    home: await mkdtemp(join(realTmpdir(), 'memory-entry-'))
  }
  await start()
})

afterEach(async () => {
  for (const w of wrappers) w.unmount()
  wrappers = []
  document.body.innerHTML = ''
  await rm(world.home, { recursive: true, force: true })
})

describe('the dots of a tab strip', () => {
  it("the dots menu puts the folder's memory on screen", async () => {
    // No session selected, no tab open, the Folder View showing.
    useSessionsStore().selectFolder(WEB)
    await settle()
    mountDots(WEB)
    click(document.querySelector('[data-strip-menu-trigger="views"]'))
    await settle()
    const rows = [
      ...document.querySelectorAll<HTMLElement>('[data-strip-menu="views"] [data-menu-item]')
    ].map((el) => el.dataset.menuItem)
    expect(rows.slice(0, 2)).toEqual(['roadmap', 'project-memory'])
    const row = document.querySelector('[data-menu-item="project-memory"]')!
    expect(row.textContent).toContain('Project memory')
    click(row)
    await settle()
    expect(memoryOnScreen()).toBe(WEB)
  })

  it('with a session selected, over the session tab', async () => {
    useSessionsStore().select('w1')
    await settle()
    mountDots(WEB)
    await memoryFromDots()
    expect(memoryOnScreen()).toBe(WEB)
  })

  it('brings forward a pane already open behind another tab, and never opens a second', async () => {
    useSessionsStore().select('w1')
    await settle()
    mountDots(WEB)
    await memoryFromDots()
    useTabsStore().update(WEB, (l) =>
      openTab(l, { kind: 'file', target: `${WEB}/notes.md`, openedBy: 'operator' })
    )
    await settle()
    expect(memoryOnScreen()).toBeNull()
    await memoryFromDots()
    expect(memoryOnScreen()).toBe(WEB)
    expect(memoryTabs(WEB)).toEqual([WEB])
  })
})

describe('the folder menu', () => {
  it('the folder menu opens memory from the top level', async () => {
    useSessionsStore().select('w1')
    await settle()
    // Another folder's row, while a session of example-web is selected.
    await folderMenu(API)
    const top = [...document.querySelector('[role="menu"]')!.children].map(
      (el) => (el as HTMLElement).dataset.menuItem ?? '|'
    )
    expect(top[top.indexOf('roadmap') + 1]).toBe('project-memory')
    document
      .querySelector('[role="menu"] > [data-menu-item="folder-settings"]')!
      .dispatchEvent(new MouseEvent('mouseenter'))
    await settle()
    expect(
      document.querySelector('[data-flyout="folder-settings"] [data-menu-item="project-memory"]')
    ).toBeNull()
    click(document.querySelector(TOP_ROW))
    await settle()
    expect(memoryOnScreen()).toBe(API)
  })

  it('with no session selected it shows the folder it was opened on', async () => {
    useSessionsStore().selectFolder(WEB)
    await settle()
    await folderMenu(API)
    click(document.querySelector(TOP_ROW))
    await settle()
    expect(folderOnScreen(useSessionsStore())).toBe(API)
    expect(memoryOnScreen()).toBe(API)
  })

  it('with nothing selected at all', async () => {
    useSessionsStore().clearSelection()
    await settle()
    await folderMenu(API)
    click(document.querySelector(TOP_ROW))
    await settle()
    expect(memoryOnScreen()).toBe(API)
  })

  it('closes a full-area view that covers the tabs', async () => {
    useSessionsStore().select('w1')
    await settle()
    useUiStore().openCleanup()
    await folderMenu(WEB)
    click(document.querySelector(TOP_ROW))
    await settle()
    expect(memoryOnScreen()).toBe(WEB)
  })

  it('works on a hidden and renamed folder', async () => {
    world.hidden = [API]
    world.disk = [DISK[0], { ...DISK[1], alias: 'payments' }]
    await start()
    useSessionsStore().select('w1')
    await settle()
    await folderMenu(API)
    click(document.querySelector(TOP_ROW))
    await settle()
    expect(memoryOnScreen()).toBe(API)
  })

  it('reuses the saved pane of a folder not visited since the start', async () => {
    useSessionsStore().selectFolder(API)
    await settle()
    useHelpersStore().addMemoryHelper(API, API)
    await settle()
    await start()
    await folderMenu(API)
    click(document.querySelector(TOP_ROW))
    await settle()
    expect(memoryOnScreen()).toBe(API)
    expect(memoryTabs(API)).toEqual([API])
    // One pane behind that one tab: a second would live on with no tab to close it.
    expect(
      useHelpersStore()
        .byWorktree.get(API)
        ?.panes.map((p) => p.type)
    ).toEqual(['memory'])
  })
})

describe('the one-time announcement', () => {
  function announce(): void {
    const Host = defineComponent({
      setup() {
        useMemoryAnnounce()
        return () => h('div')
      }
    })
    wrappers.push(mount(Host, { global: { plugins: [i18n] } }))
  }
  const announced = () =>
    useUiStore().toasts.filter((t) => t.title === 'Harnu keeps a memory of each project')

  it('the announcement shows once and opens a visible pane', async () => {
    useSessionsStore().clearSelection()
    announce()
    await settle()
    expect(announced()).toHaveLength(1)
    const [toast] = announced()
    expect(toast).toMatchObject({
      kind: 'info',
      timeoutMs: 0,
      description: 'What was decided and where you left off.',
      action: { label: 'Open memory' }
    })
    // Not kept in Activity, where its button would do nothing.
    expect(useNotificationsStore().records.map((r) => r.title)).not.toContain(toast.title)

    await toast.action!.handler()
    await settle()
    expect(memoryOnScreen()).not.toBeNull()

    // A later start shows none, also when this one was never closed (a crash).
    await start()
    announce()
    await settle()
    expect(announced()).toHaveLength(0)
  })

  it('a new installation with no folder waits for one', async () => {
    world.disk = []
    await start()
    announce()
    await settle()
    expect(announced()).toHaveLength(0)
    expect(window.api.memoryClaimAnnouncement).not.toHaveBeenCalled()
    world.disk = DISK
    await useSessionsStore().reloadModel()
    await settle()
    expect(announced()).toHaveLength(1)
  })

  it('two instances that start at once show one between them', async () => {
    const claims = await Promise.all([
      claimMemoryAnnouncement(world.home),
      claimMemoryAnnouncement(world.home)
    ])
    expect(claims.sort()).toEqual([false, true])
  })

  it('opens the selected folder, else the first pinned one', async () => {
    world.pinned = [API]
    await start()
    announce()
    await settle()
    useSessionsStore().clearSelection()
    const [toast] = announced()
    await toast.action!.handler()
    await settle()
    expect(memoryOnScreen()).toBe(API)

    useSessionsStore().select('w1')
    await settle()
    await toast.action!.handler()
    await settle()
    expect(memoryOnScreen()).toBe(WEB)
  })

  it('never opens a hidden folder', async () => {
    world.pinned = [WEB, API]
    world.hidden = [WEB]
    await start()
    useSessionsStore().clearSelection()
    announce()
    await settle()
    await announced()[0].action!.handler()
    await settle()
    expect(memoryOnScreen()).toBe(API)
  })

  it('a claim that fails shows no notice', async () => {
    vi.mocked(window.api.memoryClaimAnnouncement).mockRejectedValue(new Error('read-only home'))
    announce()
    await settle()
    expect(window.api.memoryClaimAnnouncement).toHaveBeenCalled()
    expect(announced()).toHaveLength(0)
  })

  it('a claim that cannot even be called shows nothing and throws nothing', async () => {
    const unhandled: unknown[] = []
    const note = (error: unknown): void => void unhandled.push(error)
    process.on('unhandledRejection', note)
    window.api.memoryClaimAnnouncement = () => {
      throw new TypeError('window.api.memoryClaimAnnouncement is not a function')
    }
    announce()
    await settle()
    process.off('unhandledRejection', note)
    expect(unhandled).toEqual([])
    expect(announced()).toHaveLength(0)
  })

  it.each([
    [
      'the dots',
      async () => {
        mountDots(WEB)
        await memoryFromDots()
      }
    ],
    [
      'the folder menu',
      async () => {
        await folderMenu(API)
        click(document.querySelector(TOP_ROW))
      }
    ],
    // The Needs you row and a reopened tab add the pane themselves.
    ['any other way in', async () => void useHelpersStore().addMemoryHelper(WEB, WEB)]
  ])('the notice goes away once memory is opened from %s', async (_name, open) => {
    useSessionsStore().selectFolder(WEB)
    await settle()
    announce()
    await settle()
    expect(announced()).toHaveLength(1)
    await open()
    await settle()
    expect(announced()).toHaveLength(0)
  })

  it('shows no notice when memory was opened before the claim answered', async () => {
    let answer: (claimed: boolean) => void = () => {}
    vi.mocked(window.api.memoryClaimAnnouncement).mockReturnValue(
      new Promise<boolean>((resolve) => (answer = resolve))
    )
    announce()
    await settle()
    useHelpersStore().addMemoryHelper(WEB, WEB)
    answer(true)
    await settle()
    expect(announced()).toHaveLength(0)
  })

  it('passes over a folder whose directory is gone', async () => {
    world.pinned = [WEB, API]
    world.gone = [WEB]
    await start()
    useSessionsStore().clearSelection()
    announce()
    await settle()
    await announced()[0].action!.handler()
    await settle()
    expect(memoryOnScreen()).toBe(API)
  })

  it('waits while no folder has its directory', async () => {
    world.gone = [WEB, API]
    useSessionsStore().clearSelection()
    announce()
    await settle()
    expect(announced()).toHaveLength(0)
    expect(window.api.memoryClaimAnnouncement).not.toHaveBeenCalled()
    world.gone = []
    useSessionsStore().select('a1')
    await settle()
    expect(announced()).toHaveLength(1)
  })

  it('keeps the notice when "Open memory" has no folder left to open', async () => {
    useSessionsStore().selectFolder(WEB)
    await settle()
    announce()
    wrappers.push(mount(ToastStack, { attachTo: document.body, global: { plugins: [i18n] } }))
    await settle()
    world.gone = [WEB, API]
    click(
      [...document.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === 'Open memory'
      ) ?? null
    )
    await settle()
    expect(memoryOnScreen()).toBeNull()
    expect(announced()).toHaveLength(1)
  })

  /** A Memory tab of the API folder, saved by an earlier run. */
  async function memoryTabFromLastRun(): Promise<void> {
    useSessionsStore().selectFolder(API)
    await settle()
    useHelpersStore().addMemoryHelper(API, API)
    await settle()
    await start()
  }

  it('shows no notice when a restored Memory tab is already on screen', async () => {
    await memoryTabFromLastRun()
    useSessionsStore().selectFolder(API)
    await settle()
    expect(memoryOnScreen()).toBe(API)
    announce()
    await settle()
    expect(announced()).toHaveLength(0)
  })

  it('the notice leaves when a restored Memory tab comes on screen', async () => {
    await memoryTabFromLastRun()
    useSessionsStore().clearSelection()
    announce()
    await settle()
    expect(announced()).toHaveLength(1)
    useSessionsStore().selectFolder(API)
    await settle()
    expect(memoryOnScreen()).toBe(API)
    expect(announced()).toHaveLength(0)
  })
})

/**
 * The notice stays until closed, so it must not lie over a full-screen view or a dialog: found by the dialog
 * geometry e2e, where it caught the click meant for a Cleanup button.
 */
describe('the notice stays out of the way', () => {
  /** Longer than the pause before the notice comes back. */
  const back = (): Promise<void> => new Promise((r) => setTimeout(r, 450))

  const drawn = (label = 'Open memory'): boolean =>
    [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === label)

  function openDialog(): HTMLElement {
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    document.body.appendChild(dialog)
    return dialog
  }

  async function notice(): Promise<void> {
    const Host = defineComponent({
      setup() {
        useMemoryAnnounce()
        return () => h(ToastStack)
      }
    })
    wrappers.push(mount(Host, { attachTo: document.body, global: { plugins: [i18n] } }))
    await settle()
  }

  beforeEach(async () => {
    useSessionsStore().selectFolder(WEB)
    await settle()
  })

  it('is not drawn while a full-screen view is up, and comes back on the folder', async () => {
    await notice()
    expect(drawn()).toBe(true)
    useUiStore().openCleanup()
    useUiStore().pushToast({
      kind: 'info',
      title: 'Another notice',
      timeoutMs: 0,
      action: { label: 'Look', handler: () => {} }
    })
    await settle()
    expect(drawn()).toBe(false)
    // Only this notice yields.
    expect(drawn('Look')).toBe(true)

    useUiStore().closeAllTakeovers()
    await back()
    expect(drawn()).toBe(true)
    // Hidden and shown again, never asked for again.
    expect(window.api.memoryClaimAnnouncement).toHaveBeenCalledTimes(1)
  })

  it('does not flash when one view closes and another opens', async () => {
    useUiStore().openCleanup()
    await notice()
    useUiStore().closeAllTakeovers()
    await settle()
    expect(drawn()).toBe(false)
    useUiStore().openSystemMonitor()
    await back()
    expect(drawn()).toBe(false)
  })

  it('is not drawn while a dialog is up, also one that was there first', async () => {
    const first = openDialog()
    await notice()
    expect(window.api.memoryClaimAnnouncement).toHaveBeenCalledTimes(1)
    expect(drawn()).toBe(false)
    first.remove()
    await back()
    expect(drawn()).toBe(true)

    openDialog()
    await settle()
    expect(drawn()).toBe(false)
  })
})
