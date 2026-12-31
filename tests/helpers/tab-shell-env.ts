import { vi } from 'vitest'

/**
 * Tabs shell S-10 test harness: the main area as `App.vue` draws it (the tab layout of the folder on screen) over the
 * real sessions, tabs, ui and helpers stores, tab sync, pane tab sync and view tabs. The caller mocks xterm, the font
 * metrics and the views it does not want to draw (see `tests/new-tab-menu.test.ts`); `window.api` is a stub that
 * answers the calls the session host, the tabs store and the panes make.
 */

/** xterm as the session host uses it, without a canvas. */
export class FakeTerminal {
  static all: FakeTerminal[] = []
  element: HTMLElement | undefined
  cols = 80
  rows = 24
  options: Record<string, unknown>
  refresh = vi.fn()
  focus = vi.fn()
  buffer = { active: { length: 0, baseY: 0, getLine: () => undefined } }
  constructor(opts: Record<string, unknown>) {
    this.options = { ...opts }
    FakeTerminal.all.push(this)
  }
  loadAddon(): void {
    // addons are not under test
  }
  open(el: HTMLElement): void {
    this.element = document.createElement('div')
    this.element.className = 'xterm'
    el.appendChild(this.element)
  }
  write(_data: string, cb?: () => void): void {
    cb?.()
  }
  resize(cols: number, rows: number): void {
    this.cols = cols
    this.rows = rows
  }
  onData(): { dispose: () => void } {
    return { dispose: () => {} }
  }
  onResize(): { dispose: () => void } {
    return { dispose: () => {} }
  }
  onTitleChange(): { dispose: () => void } {
    return { dispose: () => {} }
  }
  dispose(): void {
    this.element?.remove()
  }
}

class FakeResizeObserver {
  observe(): void {
    // jsdom has no layout: nothing to observe
  }
  disconnect(): void {
    // nothing was observed
  }
}

/** The slice of `window.api` the main area uses; anything else is a harmless stub, overridable per test. */
export function fakeApi(over: Record<string, unknown> = {}): Record<string, unknown> {
  let n = 0
  const saved = new Map<string, unknown>()
  const base: Record<string, unknown> = {
    ptyCreate: vi.fn(async () => `pty-${++n}`),
    ptyListLive: vi.fn(async () => [] as unknown[]),
    ptyReplay: vi.fn(async () => ({ data: '', seq: 0 })),
    hooksStatus: vi.fn(async () => ({ injectPerSession: false })),
    tabLayoutsGet: vi.fn(async (folder: string) => saved.get(folder) ?? null),
    tabLayoutsSet: vi.fn((folder: string, layout: unknown) => void saved.set(folder, layout)),
    helpersGet: vi.fn(async () => null),
    missionList: vi.fn(async () => ({ views: [], unreadable: [], shadowed: [] })),
    missionV4View: vi.fn(async () => ({ state: 'none', missions: [] })),
    ...over
  }
  return new Proxy(base, {
    get: (t, k: string) =>
      k in t ? t[k] : k.startsWith('on') ? () => () => {} : (t[k] = vi.fn(async () => null))
  })
}

export const settle = (ms = 10): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Fresh DOM and `window.api` for one test. */
export function resetShell(api: Record<string, unknown> = fakeApi()): void {
  FakeTerminal.all = []
  document.body.innerHTML = ''
  ;(window as unknown as { api: unknown }).api = api
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver
}

/** Folders and their session ids, as the sidebar would list them. */
export type ShellFolders = Record<string, string[]>

/** Everything `bootShell` mounts. One list, so `loadShell` cannot drift from it. */
async function shellModules() {
  const { createPinia, setActivePinia } = await import('pinia')
  const { mount } = await import('@vue/test-utils')
  const { defineComponent, h, computed } = await import('vue')
  const { i18n } = await import('../../src/renderer/src/i18n')
  const { useSessionsStore } = await import('../../src/renderer/src/stores/sessions')
  const { useTabsStore } = await import('../../src/renderer/src/stores/tabs')
  const { useUiStore } = await import('../../src/renderer/src/stores/ui')
  const { useHelpersStore } = await import('../../src/renderer/src/stores/helpers')
  const { useLayoutStore } = await import('../../src/renderer/src/stores/layout')
  const layoutLib = await import('../../src/renderer/src/lib/tab-layout')
  const groupsLib = await import('../../src/renderer/src/lib/tab-groups')
  const sync = await import('../../src/renderer/src/lib/tab-sync')
  const paneSync = await import('../../src/renderer/src/lib/pane-tab-sync')
  const viewTabs = await import('../../src/renderer/src/lib/view-tabs')
  const TabLayout = (await import('../../src/renderer/src/components/TabLayout.vue')).default
  return {
    ...{ createPinia, setActivePinia, mount, defineComponent, h, computed, i18n },
    ...{ useSessionsStore, useTabsStore, useUiStore, useHelpersStore, useLayoutStore },
    ...{ layoutLib, groupsLib, sync, paneSync, viewTabs, TabLayout }
  }
}

/** The `beforeAll` limit for `loadShell`: the load it pays for has no business under a test's 5 s. */
export const SHELL_LOAD_TIMEOUT = 60_000

/**
 * Load the shell once, before the tests of a file. The first load transforms the whole renderer graph: it costs many
 * times a later boot, and on a loaded CI shard it outlasts a test's 5 s, whose boot then keeps importing into the
 * next test. A file whose own boot imports more loads that in the same `beforeAll`.
 */
export async function loadShell(): Promise<void> {
  resetShell()
  await shellModules()
}

/**
 * Mount the main area over fresh stores. `extra` renders beside the layout (a component that lives once in
 * `App.vue`, such as the Mission dropdown). Modules are imported after `vi.resetModules()` so each test gets its own
 * store instances.
 */
export async function bootShell(folders: ShellFolders, extra: unknown[] = []) {
  const {
    createPinia,
    setActivePinia,
    mount,
    defineComponent,
    h,
    computed,
    i18n,
    useSessionsStore,
    useTabsStore,
    useUiStore,
    useHelpersStore,
    useLayoutStore,
    layoutLib,
    groupsLib,
    sync,
    paneSync,
    viewTabs,
    TabLayout
  } = await shellModules()
  const pinia = createPinia()
  setActivePinia(pinia)
  i18n.global.locale.value = 'en'
  const sessions = useSessionsStore()
  for (const [folder, ids] of Object.entries(folders)) {
    sessions.folders.push({
      path: folder,
      alias: folder.split('/').pop(),
      expanded: false,
      sessions: ids.map((id) => ({
        sessionId: id,
        projectPath: folder,
        summary: `Session ${id}`,
        firstPrompt: id,
        fullPath: `/home/u/.claude/projects/x/${id}.jsonl`,
        resumable: true,
        modified: new Date().toISOString()
      }))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any)
  }
  sync.installTabSync()
  paneSync.installPaneTabSync()
  viewTabs.installViewTabs()
  const Root = defineComponent({
    setup() {
      const folder = computed(() => sync.folderOnScreen(sessions))
      return () =>
        h('div', { class: 'root' }, [
          ...(folder.value ? [h(TabLayout, { key: folder.value, folder: folder.value })] : []),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          ...extra.map((c) => h(c as any))
        ])
    }
  })
  const wrapper = mount(Root, { attachTo: document.body, global: { plugins: [pinia, i18n] } })
  return {
    wrapper,
    pinia,
    sessions,
    tabs: useTabsStore(),
    ui: useUiStore(),
    helpers: useHelpersStore(),
    layout: useLayoutStore(),
    layoutLib,
    groupsLib,
    sync
  }
}

export type ShellEnv = Awaited<ReturnType<typeof bootShell>>

/** The tabs of `kind` in `folder`'s layout. */
export function tabsOfKind(env: ShellEnv, folder: string, kind: string) {
  return Object.values(env.tabs.layoutOf(folder).tabs).filter((t) => t.kind === kind)
}

/** The group holding `tabId`. */
export function groupOf(env: ShellEnv, folder: string, tabId: string) {
  return Object.values(env.tabs.layoutOf(folder).groups).find((g) => g.tabOrder.includes(tabId))
}

/** The strip of group `groupId` on screen. */
export function stripOf(groupId: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(
    `[data-group-id="${groupId}"] [data-dsqa-part="tab-strip"]`
  )
  if (!el) throw new Error(`no strip for ${groupId}`)
  return el
}

/** Open the `+` (`new`) or dots (`views`) menu of a strip and return its rows' ids, in order. */
export async function openStripMenu(strip: HTMLElement, which: 'new' | 'views'): Promise<string[]> {
  const trigger = strip.querySelector<HTMLElement>(`[data-strip-menu-trigger="${which}"]`)
  if (!trigger) throw new Error(`no ${which} menu trigger`)
  trigger.click()
  await settle()
  const menu = document.querySelector<HTMLElement>(`[role="menu"][data-strip-menu="${which}"]`)
  if (!menu) throw new Error(`the ${which} menu did not open`)
  return [...menu.querySelectorAll<HTMLElement>('[data-menu-item]')].map(
    (el) => el.dataset.menuItem!
  )
}

/** Click row `id` of the open strip menu. */
export async function pickMenuItem(id: string, init: MouseEventInit = {}): Promise<void> {
  const row = document.querySelector<HTMLElement>(`[role="menu"] [data-menu-item="${id}"]`)
  if (!row) throw new Error(`no menu row ${id}`)
  row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }))
  await settle()
}
