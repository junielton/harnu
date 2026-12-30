// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  bootShell,
  fakeApi,
  groupOf,
  openStripMenu,
  pickMenuItem,
  resetShell,
  settle,
  stripOf,
  tabsOfKind,
  type ShellEnv
} from './helpers/tab-shell-env'

/**
 * Tabs shell S-10, AC-37 (spec "Where the Topbar goes": "(new) File… — `+`. Opens the Explorer tab with its search
 * field focused; the file picked opens as a tab."): File… in the `+` menu of a strip opens the Explorer tab in that
 * strip's group, with its search focused, also when another group is the active one. The file picked in the Explorer
 * opens as a tab, and picked again it focuses the tab that shows it.
 *
 * The real `TabLayout`, `TabGroup`, `TabStrip` and `TabPaneLayer` run over the real stores; xterm is faked, and the
 * Explorer is a stub that reports whether its search was asked to take the focus and picks a file on a click.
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

const PICKED = '/work/acme/docs/spec.md'

vi.mock('../src/renderer/src/components/ExplorerPane.vue', async () => {
  const { defineComponent, h } = await import('vue')
  const { useHelpersStore } = await import('../src/renderer/src/stores/helpers')
  return {
    default: defineComponent({
      name: 'ExplorerStub',
      props: { pane: { type: Object, required: true } },
      emits: ['openFile'],
      setup(props, { emit }) {
        const helpers = useHelpersStore()
        // What the real pane reads to focus its search field on open.
        const focused = helpers.explorerFocusRequest === (props.pane as { id: string }).id
        return () =>
          h('button', {
            'data-explorer-stub': '',
            'data-search-focused': String(focused),
            onClick: () => emit('openFile', { path: PICKED, name: 'spec.md', isDir: false })
          })
      }
    })
  }
})
vi.mock('../src/renderer/src/components/MarkdownPane.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ name: 'MarkdownStub', setup: () => () => h('div') }) }
})

const A = '/work/acme'
const BIG = { width: 4000, height: 4000 }

let env: ShellEnv | null = null

beforeEach(() => {
  vi.resetModules()
  resetShell(fakeApi({ markdownRead: vi.fn(async () => ({ ok: true, content: '# Spec' })) }))
})

afterEach(async () => {
  env?.wrapper.unmount()
  env = null
  await settle()
  delete (window as unknown as { api?: unknown }).api
})

/** acme on screen with two groups: g-1 shows session a1 and is the active one; the group on its right is empty. */
async function twoGroups(): Promise<{ env: ShellEnv; right: string }> {
  const e = await bootShell({ [A]: ['a1', 'a2'] })
  env = e
  e.sessions.select('a1')
  await settle()
  expect(e.sync.splitGroupOf(A, 'g-1', 'row', BIG)).toBe('split')
  await settle()
  const right = e.tabs.layoutOf(A).activeGroupId
  expect(right).not.toBe('g-1')
  e.sync.focusTabOf(A, e.groupsLib.sessionTabOf(e.tabs.layoutOf(A), 'a1')!.id)
  await settle()
  expect(e.tabs.layoutOf(A).activeGroupId).toBe('g-1')
  return { env: e, right }
}

describe('the + menu of a strip (AC-37)', () => {
  it('file opens through the explorer search', async () => {
    const { env: e, right } = await twoGroups()

    // The `+` menu of the group on the right, which is not the active one: its five rows, in the approved order.
    const rows = await openStripMenu(stripOf(right), 'new')
    expect(rows).toEqual(['new-session', 'terminal', 'browser', 'file', 'today-note'])

    // File… opens the Explorer tab in that group, focused, with its search asked to take the keyboard.
    await pickMenuItem('file')
    let layout = e.tabs.layoutOf(A)
    const explorer = tabsOfKind(e, A, 'explorer')
    expect(explorer).toHaveLength(1)
    expect(groupOf(e, A, explorer[0]!.id)?.id).toBe(right)
    expect(layout.activeGroupId).toBe(right)
    expect(layout.groups[right]!.activeTabId).toBe(explorer[0]!.id)
    const stub = document.querySelector<HTMLElement>('[data-explorer-stub]')!
    expect(stub.dataset.searchFocused).toBe('true')
    // The menu closed.
    expect(document.querySelector('[role="menu"][data-strip-menu="new"]')).toBeNull()

    // The file picked opens as a tab, focused.
    stub.click()
    await settle()
    layout = e.tabs.layoutOf(A)
    const files = tabsOfKind(e, A, 'file')
    expect(files).toHaveLength(1)
    expect(files[0]!.target).toBe(PICKED)
    const fileGroup = groupOf(e, A, files[0]!.id)!.id
    expect(layout.groups[fileGroup]!.activeTabId).toBe(files[0]!.id)

    // The operator goes back to the session; picked again, the file focuses the tab that shows it, and no second
    // tab opens.
    e.sync.focusTabOf(A, e.groupsLib.sessionTabOf(layout, 'a1')!.id)
    await settle()
    expect(e.tabs.layoutOf(A).activeGroupId).toBe('g-1')
    // File… again focuses the Explorer it already has, with its search asked for the keyboard again.
    await openStripMenu(stripOf('g-1'), 'new')
    await pickMenuItem('file')
    expect(tabsOfKind(e, A, 'explorer')).toHaveLength(1)
    expect(e.helpers.explorerFocusRequest).toBe(explorer[0]!.id)
    document.querySelector<HTMLElement>('[data-explorer-stub]')!.click()
    await settle()
    layout = e.tabs.layoutOf(A)
    expect(tabsOfKind(e, A, 'file')).toHaveLength(1)
    expect(layout.activeGroupId).toBe(fileGroup)
    expect(layout.groups[fileGroup]!.activeTabId).toBe(files[0]!.id)
  })

  it('the dots hold the six views of the folder, then the two ways out of Harnu (T4)', async () => {
    const { right } = await twoGroups()
    expect(await openStripMenu(stripOf(right), 'views')).toEqual([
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
})
