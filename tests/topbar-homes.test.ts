// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  bootShell,
  fakeApi,
  openStripMenu,
  pickMenuItem,
  resetShell,
  settle,
  stripOf,
  tabsOfKind,
  type ShellEnv
} from './helpers/tab-shell-env'

/**
 * Tabs shell S-10 (spec "Where the Topbar goes", AC-35, AC-36, AC-38): the Topbar is gone and every one of its actions
 * is where the spec's table puts it. The inventory of the Topbar is the plan's (`docs/plans/2026-12-02-tabs-shell-s-10.md`
 * §1); each row below names its line of the table and checks the new home in the running components:
 *
 * - `+` of every strip: New session, Terminal, Browser (Shift+click a new browser), File… (AC-37's own test).
 * - The dots of every strip: Roadmap board, PR stack, Review, Walks, Explorer, Today's note.
 * - The folder's right-click menu: Open in editor, Open folder, Pull requests on GitHub, and All notes.
 * - Rename: a double click on the tab's title, the sidebar row's Rename and `session.rename`.
 * - The mission pill inside the session tab; its shortcut opens the dropdown with or without a pill (AC-36).
 * - The sidebar toggle in the sidebar toolbar, and at the start of the top-left strip while the sidebar is hidden,
 *   with the macOS window-button room and the drag area of the top strips (AC-38).
 * - The bell and the badges in the footer (S-9).
 * - Gone: the split orientation, the right panel toggle and session tuck, with no shortcut, setting or menu entry;
 *   a saved key binding of theirs is ignored without a warning.
 */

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

const A = '/work/acme'
const BIG = { width: 4000, height: 4000 }
const GITHUB = 'https://github.com/acme/portal/pulls'
const ROOT = join(__dirname, '..')
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')
/** A module this slice adds: imported by path at run time, so its absence fails the test that needs it, not the file. */
const late = <T>(rel: string): Promise<T> =>
  import(/* @vite-ignore */ join(ROOT, rel)) as Promise<T>

let env: ShellEnv | null = null
let api: Record<string, ReturnType<typeof vi.fn>>

function setPlatform(platform: string): void {
  Object.defineProperty(window.navigator, 'platform', { value: platform, configurable: true })
}

beforeEach(() => {
  vi.resetModules()
  setPlatform('Linux x86_64')
  api = fakeApi({
    browserOpen: vi.fn(async () => ({ ok: true, paneId: `bp-${Math.random()}` })),
    githubPullsUrl: vi.fn(async () => GITHUB),
    openInEditor: vi.fn(async () => ({ ok: true, mode: 'gui' })),
    openPath: vi.fn(async () => ''),
    shellOpenExternal: vi.fn(async () => undefined)
  }) as Record<string, ReturnType<typeof vi.fn>>
  resetShell(api)
})

afterEach(async () => {
  env?.wrapper.unmount()
  env = null
  await settle()
  delete (window as unknown as { api?: unknown }).api
})

/** acme on screen: g-1 shows session a1 and is active; an empty group sits on its right. */
async function twoGroups(): Promise<{ env: ShellEnv; right: string }> {
  const e = await bootShell({ [A]: ['a1', 'a2'] })
  env = e
  e.sessions.select('a1')
  await settle()
  expect(e.sync.splitGroupOf(A, 'g-1', 'row', BIG)).toBe('split')
  await settle()
  const right = e.tabs.layoutOf(A).activeGroupId
  e.sync.focusTabOf(A, e.groupsLib.sessionTabOf(e.tabs.layoutOf(A), 'a1')!.id)
  await settle()
  return { env: e, right }
}

/** The tab of session `id` on screen. */
function sessionTab(id: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-tab][data-session-id="${id}"]`)
  if (!el) throw new Error(`no tab for ${id}`)
  return el
}

function rect(r: { left: number; right: number; top: number; bottom: number }): DOMRect {
  return {
    ...r,
    x: r.left,
    y: r.top,
    width: r.right - r.left,
    height: r.bottom - r.top,
    toJSON: () => r
  } as DOMRect
}

describe('the homes of the Topbar (AC-35)', () => {
  // The first test of the file pays the one-time module transform (about 1.9 s) on top of its own run (about 1 s):
  // close to vitest's 5 s default on a loaded CI runner, where shard 4 once timed it out. Assertions unchanged.
  it('every topbar action has its home', { timeout: 15_000 }, async () => {
    const { env: e, right } = await twoGroups()
    const kinds = (): string[] => Object.values(e.tabs.layoutOf(A).tabs).map((t) => t.kind)

    // "New session, Terminal, Browser" → `+`, acting on the group it was opened from (not the active one).
    expect(await openStripMenu(stripOf(right), 'new')).toEqual([
      'new-session',
      'terminal',
      'browser',
      'file'
    ])
    await pickMenuItem('new-session')
    expect(e.ui.newSessionPath, 'New session opens the New session dialog').toBe(A)
    expect(e.ui.dialog).toBe('newSession')
    e.ui.closeDialog()

    await openStripMenu(stripOf(right), 'new')
    await pickMenuItem('terminal')
    const terminal = tabsOfKind(e, A, 'terminal')
    expect(terminal, 'Terminal opens a terminal tab').toHaveLength(1)
    expect(e.tabs.layoutOf(A).groups[right]!.tabOrder).toContain(terminal[0]!.id)

    const { useBrowserStore } = await import('../src/renderer/src/stores/browser')
    const browser = useBrowserStore()
    const open = vi.spyOn(browser, 'openFromNewMenu')
    await openStripMenu(stripOf(right), 'new')
    await pickMenuItem('browser')
    expect(open, 'Browser adds a page to the browser used last').toHaveBeenLastCalledWith(
      A,
      { shift: false },
      expect.any(Function)
    )
    await settle()
    expect(kinds()).toContain('browser')
    await openStripMenu(stripOf(right), 'new')
    await pickMenuItem('browser', { shiftKey: true })
    expect(open, 'Shift+click on Browser opens a new browser').toHaveBeenLastCalledWith(
      A,
      { shift: true },
      expect.any(Function)
    )

    // "Roadmap, PR stack, Review, Walks, Explorer, Today's note" → the dots of every strip.
    const expected: Record<string, string> = {
      roadmap: 'roadmap',
      'pr-stack': 'pr-stack',
      review: 'review',
      walks: 'walks',
      explorer: 'explorer'
    }
    for (const [row, kind] of Object.entries(expected)) {
      await openStripMenu(stripOf('g-1'), 'views')
      await pickMenuItem(row)
      expect(kinds(), `${row} opens its tab`).toContain(kind)
    }
    const notes = await import('../src/renderer/src/lib/notes')
    await openStripMenu(stripOf('g-1'), 'views')
    await pickMenuItem('today-note')
    expect(notes.openTodayNote, "Today's note").toHaveBeenCalled()

    // "Open in editor, Open folder, Pull requests on GitHub" → the folder's right-click menu; "All notes" is there.
    const { mount } = await import('@vue/test-utils')
    const { i18n } = await import('../src/renderer/src/i18n')
    const FolderMenu = (await import('../src/renderer/src/components/FolderMenu.vue')).default
    const menu = mount(FolderMenu, {
      attachTo: document.body,
      global: { plugins: [e.pinia, i18n] }
    })
    try {
      e.ui.openFolderMenu({ projectPath: A, x: 10, y: 10 })
      await settle()
      const row = (id: string): HTMLElement | null =>
        document.querySelector<HTMLElement>(`[data-menu-item="${id}"]`)
      for (const id of ['open-in-editor', 'open-folder', 'github-pulls', 'notes']) {
        expect(row(id), `folder menu row ${id}`).not.toBeNull()
      }
      row('open-in-editor')!.click()
      await settle()
      expect(api.openInEditor).toHaveBeenCalledWith(A)
      e.ui.openFolderMenu({ projectPath: A, x: 10, y: 10 })
      await settle()
      row('open-folder')!.click()
      await settle()
      expect(api.openPath).toHaveBeenCalledWith(A)
      e.ui.openFolderMenu({ projectPath: A, x: 10, y: 10 })
      await settle()
      row('github-pulls')!.click()
      await settle()
      expect(api.shellOpenExternal).toHaveBeenCalledWith(GITHUB)
      e.ui.openFolderMenu({ projectPath: A, x: 10, y: 10 })
      await settle()
      row('notes')!.dispatchEvent(new MouseEvent('mouseenter'))
      await settle()
      expect(row('notes-all'), 'All notes is in the notes flyout').not.toBeNull()
    } finally {
      e.ui.closeFolderMenu()
      menu.unmount()
    }

    // "Rename the session" → a double click on the title of the tab.
    e.sync.focusTabOf(A, e.groupsLib.sessionTabOf(e.tabs.layoutOf(A), 'a1')!.id)
    await settle()
    const title = (): HTMLElement =>
      sessionTab('a1').querySelector<HTMLElement>('[data-tab-title]')!
    title().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await settle()
    expect(title().getAttribute('contenteditable')).toBe('true')
    expect(document.activeElement).toBe(title())
    title().textContent = 'Limiter rollout'
    title().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await settle()
    expect(e.sessions.findSessionById('a1')!.summary).toBe('Limiter rollout')
    expect(title().getAttribute('contenteditable')).not.toBe('true')
    // Esc puts the title back.
    title().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await settle()
    title().textContent = 'Something else'
    title().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await settle()
    expect(e.sessions.findSessionById('a1')!.summary).toBe('Limiter rollout')
    // `session.rename` (and the sidebar row's Rename, which runs the same signal) edits the focused session's tab.
    e.ui.triggerRenameFocus()
    await settle()
    expect(title().getAttribute('contenteditable')).toBe('true')
    expect(document.activeElement).toBe(title())
    expect(e.ui.requestRenameFocus).toBe(false)
    title().blur()
    await settle()
    expect(read('src/renderer/src/components/SessionMenu.vue')).toContain('ui.triggerRenameFocus()')

    // "Sidebar toggle" → the sidebar toolbar.
    const Sidebar = (await import('../src/renderer/src/components/Sidebar.vue')).default
    const side = mount(Sidebar, { global: { plugins: [e.pinia, i18n] } })
    try {
      const hide = side.get('[data-sidebar-hide]')
      expect(hide.attributes('title')).toBeTruthy()
      expect(hide.attributes('aria-label')).toBeTruthy()
      await hide.trigger('click')
      expect(e.layout.sidebarCollapsed).toBe(true)
    } finally {
      side.unmount()
      e.layout.toggleSidebar()
    }

    // "Activity bell", "Orchestrator and provider badges" → the footer (S-9).
    const footer = read('src/renderer/src/components/StatusFooter.vue')
    expect(footer).toContain('<ActivityBell')
    expect(footer).toContain('data-footer-badge')

    // Gone: the Topbar, its overflow menu and their words.
    for (const file of [
      'src/renderer/src/components/Topbar.vue',
      'src/renderer/src/components/TopbarOverflowMenu.vue',
      'src/renderer/src/lib/topbar-overflow.ts'
    ]) {
      expect(existsSync(join(ROOT, file)), file).toBe(false)
    }
    expect(read('src/renderer/src/App.vue')).not.toMatch(/Topbar/)
    const en = JSON.parse(read('src/renderer/src/i18n/en.json'))
    const pt = JSON.parse(read('src/renderer/src/i18n/pt-BR.json'))
    expect(en.topbar).toBeUndefined()
    expect(pt.topbar).toBeUndefined()

    // "Split orientation, right panel toggle, session tuck" → gone with their shortcuts, settings and menu entries.
    const core = await import('../src/main/keybindings-core')
    const retired = ['layout.cycleSplitOrientation', 'view.toggleHelper', 'session.toggleTuck']
    for (const id of retired) {
      expect(
        core.KEYBINDINGS.some((d) => d.id === id),
        id
      ).toBe(false)
      expect(read('src/main/menu.ts'), id).not.toContain(id)
      expect(read('src/renderer/src/App.vue'), id).not.toContain(id)
    }
    for (const file of [
      'src/renderer/src/stores/settings.ts',
      'src/main/settings.ts',
      'src/renderer/src/components/SettingsDialog.vue'
    ]) {
      expect(read(file), file).not.toMatch(/splitOrientation|sessionTuck|helperVisible/i)
    }
    // A user's own binding of a removed action is ignored, without a warning.
    const resolved = core.resolveKeybindings(
      [
        { command: 'view.toggleHelper', key: 'Ctrl+J' },
        { command: 'layout.cycleSplitOrientation', key: null },
        { command: '-session.toggleTuck' }
      ],
      { mac: false }
    )
    expect(resolved.warnings).toEqual([])
  })
})

describe('the mission dropdown (AC-36)', () => {
  it('mission dropdown opens without a pill', async () => {
    const MissionDropdown = (await import('../src/renderer/src/components/MissionDropdown.vue'))
      .default
    const e = await bootShell({ [A]: ['a1', 'a2'] }, [MissionDropdown])
    env = e
    const { installMissionAnchor } = await late<{ installMissionAnchor: () => void }>(
      'src/renderer/src/lib/mission-anchor.ts'
    )
    installMissionAnchor()
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })

    e.sessions.select('a1')
    await settle(30)
    // a1 is in no mission: its tab draws no pill, and the shortcut still has an anchor.
    expect(sessionTab('a1').querySelector('[data-mission-pill]')).toBeNull()
    expect(document.querySelector('[data-dsqa^="topbar-pill"]')).toBeNull()
    expect(e.ui.popoverAnchors.missionProgress).toBe(true)
    sessionTab('a1').getBoundingClientRect = () =>
      rect({ left: 300, right: 520, top: 0, bottom: 30 })

    // `view.missionProgress` (App.vue runs `ui.togglePopover('missionProgress')` while the anchor is there).
    e.ui.togglePopover('missionProgress')
    await settle()
    let dialog = document.querySelector<HTMLElement>('[data-test="mission-dropdown"]')
    expect(dialog, 'the dropdown opens for a session with no mission').not.toBeNull()
    expect(dialog!.style.top).toBe('36px')
    expect(dialog!.style.left).toBe('300px')
    expect(dialog!.className).toContain('w-[min(clamp(420px,45vw,760px),calc(100vw-16px))]')
    e.ui.closePopover('missionProgress')
    await settle()

    // A file opened in a group on the right takes the focus: a1 is still the focused session, and the dropdown still
    // hangs under its tab.
    expect(e.sync.splitGroupOf(A, 'g-1', 'row', BIG)).toBe('split')
    await settle()
    e.helpers.addMarkdownHelper(A, `${A}/notes.md`, A)
    await settle()
    const file = tabsOfKind(e, A, 'file')[0]!
    e.sync.focusTabOf(A, file.id)
    await settle()
    expect(e.tabs.layoutOf(A).groups[e.tabs.layoutOf(A).activeGroupId]!.activeTabId).toBe(file.id)
    expect(e.sessions.selectedId).toBe('a1')
    expect(e.ui.popoverAnchors.missionProgress).toBe(true)
    sessionTab('a1').getBoundingClientRect = () => rect({ left: 0, right: 240, top: 0, bottom: 30 })
    e.ui.togglePopover('missionProgress')
    await settle()
    dialog = document.querySelector<HTMLElement>('[data-test="mission-dropdown"]')
    expect(dialog, 'the dropdown opens while a file has the focus').not.toBeNull()
    expect(dialog!.style.left).toBe('8px')
    expect(dialog!.style.top).toBe('36px')
    e.ui.closePopover('missionProgress')
    await settle()

    // From a tab at the right edge of the window it stays inside: 8px clear of the edge.
    sessionTab('a1').getBoundingClientRect = () =>
      rect({ left: 1100, right: 1270, top: 0, bottom: 30 })
    e.ui.togglePopover('missionProgress')
    await settle()
    dialog = document.querySelector<HTMLElement>('[data-test="mission-dropdown"]')!
    const left = parseFloat(dialog.style.left)
    expect(left).toBeGreaterThanOrEqual(8)
    // The approved width at 1280px: 45% of the window, 576px.
    expect(left + 576).toBeLessThanOrEqual(1280 - 8)
    e.ui.closePopover('missionProgress')
    await settle()

    // App.vue mounts the dropdown once and installs the anchor.
    const app = read('src/renderer/src/App.vue')
    expect(app).toContain('<MissionDropdown')
    expect(app).toContain('installMissionAnchor()')
    expect(read('src/renderer/src/components/MissionPill.vue')).not.toContain('<MissionDropdown')
  })
})

describe('the window duties of the top strips (AC-38)', () => {
  it('top strip takes the window duties', async () => {
    // The corner group and the top groups of a layout.
    const groups = await import('../src/renderer/src/lib/tab-groups')
    const leaf = (groupId: string) => ({ type: 'group' as const, groupId })
    const split = (id: string, direction: 'row' | 'column', first: unknown, second: unknown) =>
      ({ type: 'split', id, direction, first, second, ratio: 0.5 }) as never
    const rowThenColumn = split(
      's1',
      'row',
      leaf('g1'),
      split('s2', 'column', leaf('g2'), leaf('g3'))
    )
    expect(groups.topGroupIds(rowThenColumn)).toEqual(['g1', 'g2'])
    expect(groups.cornerGroupId(rowThenColumn)).toBe('g1')
    const columnThenRow = split(
      's1',
      'column',
      split('s2', 'row', leaf('g1'), leaf('g2')),
      leaf('g3')
    )
    expect(groups.topGroupIds(columnThenRow)).toEqual(['g1', 'g2'])
    expect(groups.cornerGroupId(columnThenRow)).toBe('g1')
    expect(groups.topGroupIds(leaf('g1'))).toEqual(['g1'])

    // Linux: no room for window buttons and no drag area (the system title bar has both).
    let { env: e, right } = await twoGroups()
    const show = (id: string): Element | null =>
      stripOf(id).querySelector('[data-strip-show-sidebar]')
    const room = (id: string): Element | null =>
      stripOf(id).querySelector('[data-strip-window-room]')
    expect(show('g-1'), 'the sidebar is shown: no show button').toBeNull()
    e.layout.toggleSidebar()
    await settle()
    expect(e.layout.sidebarCollapsed).toBe(true)
    const first = stripOf('g-1').firstElementChild as HTMLElement
    expect(first.matches('[data-strip-show-sidebar]'), 'the corner strip starts with it').toBe(true)
    expect(first.getAttribute('title')).toBeTruthy()
    expect(first.getAttribute('aria-label')).toBeTruthy()
    expect(show(right), 'only the corner strip carries it').toBeNull()
    expect(room('g-1')).toBeNull()
    expect(stripOf('g-1').querySelector('.app-drag')).toBeNull()
    first.click()
    await settle()
    expect(e.layout.sidebarCollapsed).toBe(false)
    expect(show('g-1')).toBeNull()
    e.wrapper.unmount()
    env = null
    await settle()

    // macOS: the corner strip clears the window buttons while the sidebar is hidden, and the empty part of every
    // top strip drags the window; a group below another has no drag area.
    vi.resetModules()
    setPlatform('MacIntel')
    resetShell(fakeApi())
    ;({ env: e, right } = await twoGroups())
    const filler = (id: string): HTMLElement =>
      stripOf(id).querySelector<HTMLElement>('[data-strip-drag]')!
    expect(filler('g-1').classList.contains('app-drag')).toBe(true)
    expect(filler(right).classList.contains('app-drag')).toBe(true)
    expect(room('g-1'), 'the sidebar covers the window buttons').toBeNull()
    e.layout.toggleSidebar()
    await settle()
    const corner = stripOf('g-1')
    const roomEl = corner.firstElementChild as HTMLElement
    expect(roomEl.matches('[data-strip-window-room]')).toBe(true)
    expect(roomEl.style.width).toBe('78px')
    expect(roomEl.classList.contains('app-drag')).toBe(true)
    expect((roomEl.nextElementSibling as HTMLElement).matches('[data-strip-show-sidebar]')).toBe(
      true
    )
    expect(room(right)).toBeNull()
    // Split the left group down (an empty group has nothing to split): the group below is not a top strip.
    expect(e.sync.splitGroupOf(A, 'g-1', 'column', BIG)).toBe('split')
    await settle()
    const below = e.tabs.layoutOf(A).activeGroupId
    expect(below).not.toBe('g-1')
    expect(filler(below).classList.contains('app-drag')).toBe(false)
    expect(filler('g-1').classList.contains('app-drag')).toBe(true)
    expect(filler(right).classList.contains('app-drag')).toBe(true)
    // The controls of a strip never drag.
    const css = read('src/renderer/src/styles/main.css')
    expect(css).toMatch(/\.app-drag\s*\{[^}]*-webkit-app-region:\s*drag/)
    e.layout.toggleSidebar()

    // No strip on screen (no folder, the Folder View, a full-area view): the window strip keeps both duties.
    const { mount } = await import('@vue/test-utils')
    const { i18n } = await import('../src/renderer/src/i18n')
    const TabWindowStrip = (
      await late<{ default: unknown }>('src/renderer/src/components/TabWindowStrip.vue')
    ).default as never
    e.layout.toggleSidebar()
    const bar = mount(TabWindowStrip, { global: { plugins: [e.pinia, i18n] } })
    try {
      expect(bar.find('[data-strip-window-room]').exists()).toBe(true)
      expect(bar.find('[data-strip-show-sidebar]').exists()).toBe(true)
      expect(bar.find('.app-drag').exists()).toBe(true)
      await bar.get('[data-strip-show-sidebar]').trigger('click')
      expect(e.layout.sidebarCollapsed).toBe(false)
    } finally {
      bar.unmount()
    }
    expect(read('src/renderer/src/App.vue')).toMatch(
      /<TabWindowStrip[^>]*v-if="[^"]*tabsForeground/
    )
  })
})

describe('what the Topbar tests protected, in its new homes', () => {
  it('the folder menu keeps a disabled Pull requests on GitHub row for a folder whose origin is not on GitHub', async () => {
    api.githubPullsUrl.mockResolvedValue(null)
    const e = await bootShell({ [A]: ['a1'] })
    env = e
    const { mount } = await import('@vue/test-utils')
    const { i18n } = await import('../src/renderer/src/i18n')
    const FolderMenu = (await import('../src/renderer/src/components/FolderMenu.vue')).default
    const menu = mount(FolderMenu, {
      attachTo: document.body,
      global: { plugins: [e.pinia, i18n] }
    })
    try {
      e.ui.openFolderMenu({ projectPath: A, x: 10, y: 10 })
      await settle()
      expect(api.githubPullsUrl).toHaveBeenCalledWith(A)
      expect(document.querySelector('[data-menu-item="open-in-editor"]')).not.toBeNull()
      const row = document.querySelector<HTMLElement>('[data-menu-item="github-pulls"]')
      expect(row).not.toBeNull()
      expect(row!.getAttribute('aria-disabled')).toBe('true')
      row!.click()
      await settle()
      // A disabled row is never run: the menu stays open.
      expect(e.ui.folderMenu.open).toBe(true)
    } finally {
      e.ui.closeFolderMenu()
      menu.unmount()
    }
  })

  it('the Pull requests on GitHub row is there before the answer, disabled, and a late answer moves no row', async () => {
    let answer: (url: string | null) => void = () => undefined
    api.githubPullsUrl.mockImplementation(
      () => new Promise<string | null>((resolve) => (answer = resolve))
    )
    const B = '/work/acme-late'
    const e = await bootShell({ [B]: ['b1'] })
    env = e
    const { mount } = await import('@vue/test-utils')
    const { i18n } = await import('../src/renderer/src/i18n')
    const FolderMenu = (await import('../src/renderer/src/components/FolderMenu.vue')).default
    const menu = mount(FolderMenu, {
      attachTo: document.body,
      global: { plugins: [e.pinia, i18n] }
    })
    const ids = (): string[] =>
      [...document.querySelectorAll<HTMLElement>('[data-menu-index]')].map(
        (el) =>
          el.getAttribute('data-menu-item') ??
          el.parentElement?.getAttribute('data-menu-item') ??
          ''
      )
    try {
      e.ui.openFolderMenu({ projectPath: B, x: 10, y: 10 })
      await settle()
      const before = ids()
      const row = document.querySelector<HTMLElement>('[data-menu-item="github-pulls"]')
      expect(row).not.toBeNull()
      expect(row!.getAttribute('aria-disabled')).toBe('true')

      answer('https://github.com/owner/repo/pulls')
      await settle()
      expect(ids()).toEqual(before)
      const after = document.querySelector<HTMLElement>('[data-menu-item="github-pulls"]')
      expect(after!.getAttribute('aria-disabled')).not.toBe('true')
    } finally {
      e.ui.closeFolderMenu()
      menu.unmount()
    }
  })
})
