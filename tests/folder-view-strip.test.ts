// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  bootShell,
  fakeApi,
  openStripMenu,
  pickMenuItem,
  resetShell,
  settle,
  tabsOfKind,
  type ShellEnv
} from './helpers/tab-shell-env'

vi.mock('@xterm/xterm', async () => ({
  Terminal: (await import('./helpers/tab-shell-env')).FakeTerminal
}))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
vi.mock('@xterm/addon-image', () => ({ ImageAddon: class {} }))
vi.mock('../src/renderer/src/lib/terminalMetrics', () => ({
  ensureTerminalFontLoaded: async () => {},
  measureCells: () => ({ cols: 80, rows: 24 }),
  measureXtermCells: () => ({ cols: 80, rows: 24 })
}))
vi.mock('../src/renderer/src/lib/terminal-gpu-renderer', () => ({
  acquireGpuRenderer: () => {},
  releaseGpuRenderer: () => {}
}))
vi.mock('../src/renderer/src/lib/terminal-file-links', () => ({
  registerFileLinkProvider: () => () => {}
}))
vi.mock('../src/renderer/src/lib/terminalKeymap', () => ({ installTerminalKeymap: () => {} }))
vi.mock('../src/renderer/src/lib/notes', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  openTodayNote: vi.fn(async () => true),
  openAllNotes: vi.fn()
}))

/** Every pane and view drawn as an empty stub: what they do inside is not this slice. */
async function stub(name: string) {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ name, setup: () => () => h('div', { 'data-stub': name }) }) }
}
vi.mock('../src/renderer/src/components/RoadmapBoard.vue', () => stub('roadmap'))
vi.mock('../src/renderer/src/components/PrStackCanvas.vue', () => stub('pr-stack'))
vi.mock('../src/renderer/src/components/ReviewPane.vue', () => stub('review'))
vi.mock('../src/renderer/src/components/ExplorerPane.vue', () => stub('explorer'))
vi.mock('../src/renderer/src/components/WalksPane.vue', () => stub('walks'))
vi.mock('../src/renderer/src/components/BrowserPane.vue', () => stub('browser'))
vi.mock('../src/renderer/src/components/HelperPane.vue', () => stub('helper'))
vi.mock('../src/renderer/src/components/MarkdownPane.vue', () => stub('markdown'))

/**
 * Tabs shell S-10, G-3 (no action of the Topbar is lost): with only a folder on screen (its Folder View, or a folder
 * with nothing open) there is no tab strip, so the window strip above the Folder View carries the same `+` and dots
 * menus, acting on that folder: what they open goes to the folder's active group and its tabs come on screen. With no
 * folder at all the window strip has only the show-sidebar button and the drag area.
 */

const A = '/work/acme'
const ROOT = join(__dirname, '..')
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

let env: ShellEnv | null = null
let api: Record<string, ReturnType<typeof vi.fn>>

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  api = fakeApi({
    browserOpen: vi.fn(async () => ({ ok: true, paneId: `bp-${Math.random()}` }))
  }) as Record<string, ReturnType<typeof vi.fn>>
  resetShell(api)
})

afterEach(async () => {
  env?.wrapper.unmount()
  env = null
  await settle()
  delete (window as unknown as { api?: unknown }).api
})

/** acme selected as a folder (its Folder View), nothing open in it, and the window strip mounted for it. */
async function folderOnly(
  folder: string | undefined
): Promise<{ env: ShellEnv; strip: HTMLElement }> {
  const e = await bootShell({ [A]: ['a1'] })
  env = e
  e.sessions.selectFolder(A)
  await settle()
  const { mount } = await import('@vue/test-utils')
  const { i18n } = await import('../src/renderer/src/i18n')
  const TabWindowStrip = (await import('../src/renderer/src/components/TabWindowStrip.vue')).default
  const w = mount(TabWindowStrip, {
    props: folder ? { folder } : {},
    attachTo: document.body,
    global: { plugins: [e.pinia, i18n] }
  })
  const unmountShell = e.wrapper.unmount.bind(e.wrapper)
  e.wrapper.unmount = () => {
    w.unmount()
    unmountShell()
  }
  await settle()
  const strip = w.element as HTMLElement
  return { env: e, strip }
}

/** The parts of the strip, left to right. */
function parts(strip: HTMLElement): string[] {
  return [...strip.children].map((el) => {
    const h = el as HTMLElement
    if (h.hasAttribute('data-strip-show-sidebar')) return 'show-sidebar'
    if (h.hasAttribute('data-strip-drag')) return 'drag'
    if (h.hasAttribute('data-strip-window-room')) return 'room'
    const trigger =
      h.querySelector<HTMLElement>('[data-strip-menu-trigger]') ??
      (h.matches('[data-strip-menu-trigger]') ? h : null)
    return trigger ? `menu:${trigger.dataset.stripMenuTrigger}` : 'other'
  })
}

describe('the window strip above the Folder View (G-3)', () => {
  it('a folder with nothing open: +, then the drag area, and the dots at the end', async () => {
    const { env: e, strip } = await folderOnly(A)
    expect(e.layout.sidebarCollapsed).toBe(false)
    expect(parts(strip).filter((p) => p !== 'other')).toEqual(['menu:new', 'drag', 'menu:views'])
    expect(strip.querySelector('[data-tab]')).toBeNull()
  })

  it('with the sidebar hidden it starts with the show-sidebar button', async () => {
    const { env: e, strip } = await folderOnly(A)
    if (!e.layout.sidebarCollapsed) e.layout.toggleSidebar()
    await settle()
    expect(parts(strip).filter((p) => p !== 'other')).toEqual([
      'show-sidebar',
      'menu:new',
      'drag',
      'menu:views'
    ])
  })

  it('the same menus: + and the dots hold the rows of every strip', async () => {
    const { strip } = await folderOnly(A)
    expect(await openStripMenu(strip, 'new')).toEqual([
      'new-session',
      'terminal',
      'browser',
      'file',
      'today-note'
    ])
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await settle()
    expect(await openStripMenu(strip, 'views')).toEqual([
      'roadmap',
      'project-memory',
      'pr-stack',
      'review',
      'walks',
      'explorer',
      'open-in-editor',
      'github-pulls'
    ])
  })

  it('Browser opens in the folder’s active group and the hold on the Folder View ends', async () => {
    const { env: e, strip } = await folderOnly(A)
    e.tabs.holdFolderView(A)
    const active = e.tabs.layoutOf(A).activeGroupId
    await openStripMenu(strip, 'new')
    await pickMenuItem('browser')
    expect(api.browserOpen).toHaveBeenCalled()
    const browsers = tabsOfKind(e, A, 'browser')
    expect(browsers.length).toBe(1)
    expect(e.tabs.layoutOf(A).groups[active]!.tabOrder).toContain(browsers[0]!.id)
    expect(e.tabs.isFolderViewHeld(A)).toBe(false)
  })

  it('Walks and Explorer open as tabs of that folder', async () => {
    const { env: e, strip } = await folderOnly(A)
    await openStripMenu(strip, 'views')
    await pickMenuItem('walks')
    await openStripMenu(strip, 'views')
    await pickMenuItem('explorer')
    const kinds = Object.values(e.tabs.layoutOf(A).tabs).map((t) => t.kind)
    expect(kinds.length).toBeGreaterThanOrEqual(2)
  })

  it('no folder at all: only the show-sidebar button and the drag area', async () => {
    const { env: e, strip } = await folderOnly(undefined)
    if (!e.layout.sidebarCollapsed) e.layout.toggleSidebar()
    await settle()
    expect(parts(strip).filter((p) => p !== 'other')).toEqual(['show-sidebar', 'drag'])
    expect(strip.querySelector('[data-strip-menu-trigger]')).toBeNull()
  })

  it('App.vue shows it above the Folder View, for the folder on screen', () => {
    const app = read('src/renderer/src/App.vue')
    const tag = app.match(/<TabWindowStrip[\s\S]*?\/>/)?.[0] ?? ''
    expect(tag).toMatch(/showFolder|folderStrip/)
    expect(tag).toMatch(/:folder="/)
  })
})
