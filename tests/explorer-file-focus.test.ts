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
 * Tabs shell S-10, AC-37, with the REAL Explorer pane: File… puts the keyboard in the Explorer's search wherever the
 * Explorer is (not open yet, in front, behind another tab of its group, in another group, in a maximized group), twice
 * in a row, and with text already typed in the search (selected, so typing replaces it).
 *
 * jsdom focuses an element whatever its CSS; Chromium does not focus one under `display: none` (a pane tab behind
 * another is `v-show`n away). The focus below follows Chromium, so a search focused while its tab is still hidden
 * stays unfocused, as it does in the app.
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
vi.mock('../src/renderer/src/components/MarkdownPane.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ name: 'MarkdownStub', setup: () => () => h('div') }) }
})

const A = '/work/acme'
const BIG = { width: 4000, height: 4000 }

let env: ShellEnv | null = null
const nativeFocus = HTMLElement.prototype.focus

beforeEach(() => {
  vi.resetModules()
  resetShell(
    fakeApi({
      explorerListDir: vi.fn(async () => ({ entries: [], truncated: false })),
      explorerSearch: vi.fn(async () => ({ entries: [], truncated: false }))
    })
  )
  HTMLElement.prototype.focus = function (this: HTMLElement, opts?: FocusOptions) {
    for (let el: HTMLElement | null = this; el; el = el.parentElement) {
      if (el.style.display === 'none' || el.hidden) return
    }
    nativeFocus.call(this, opts)
  }
})

afterEach(async () => {
  env?.wrapper.unmount()
  env = null
  await settle()
  HTMLElement.prototype.focus = nativeFocus
  delete (window as unknown as { api?: unknown }).api
})

/** The search field of the Explorer pane `paneId`. */
function searchOf(paneId: string): HTMLInputElement {
  const el = document.querySelector<HTMLInputElement>(
    `[data-tab-pane][data-pane-id="${paneId}"] input[type="search"], [data-tab-pane][data-pane-id="${paneId}"] input`
  )
  if (!el) throw new Error(`no search field in ${paneId}`)
  return el
}

async function file(groupId: string): Promise<string> {
  // The keyboard is elsewhere when File… is picked (the fake terminal never takes it, so take it off the search).
  ;(document.activeElement as HTMLElement | null)?.blur()
  await openStripMenu(stripOf(groupId), 'new')
  await pickMenuItem('file')
  await settle(30)
  const explorer = tabsOfKind(env!, A, 'explorer')
  expect(explorer).toHaveLength(1)
  return explorer[0]!.id
}

async function terminal(groupId: string): Promise<void> {
  await openStripMenu(stripOf(groupId), 'new')
  await pickMenuItem('terminal')
  await settle(30)
}

/** acme on screen, one group showing session a1. */
async function oneGroup(): Promise<ShellEnv> {
  const e = await bootShell({ [A]: ['a1'] })
  env = e
  e.sessions.select('a1')
  await settle()
  return e
}

describe('File… puts the keyboard in the Explorer search (AC-37, real pane)', () => {
  it('when the Explorer is not open yet', async () => {
    await oneGroup()
    const id = await file('g-1')
    expect(document.activeElement).toBe(searchOf(id))
  })

  it('when the Explorer is already in front', async () => {
    const e = await oneGroup()
    const id = await file('g-1')
    await file('g-1')
    expect(e.tabs.layoutOf(A).groups['g-1']!.activeTabId).toBe(id)
    expect(document.activeElement).toBe(searchOf(id))
  })

  it('when the Explorer is behind another tab of its group, twice in a row', async () => {
    const e = await oneGroup()
    const id = await file('g-1')
    await terminal('g-1')
    expect(e.tabs.layoutOf(A).groups['g-1']!.activeTabId).not.toBe(id)
    await file('g-1')
    expect(e.tabs.layoutOf(A).groups['g-1']!.activeTabId).toBe(id)
    expect(document.activeElement).toBe(searchOf(id))

    await terminal('g-1')
    await file('g-1')
    expect(document.activeElement).toBe(searchOf(id))
  })

  it('with text in the search: it is focused and selected, so typing replaces it', async () => {
    await oneGroup()
    const id = await file('g-1')
    const input = searchOf(id)
    input.value = 'spec'
    input.dispatchEvent(new Event('input'))
    await terminal('g-1')
    await file('g-1')
    expect(document.activeElement).toBe(input)
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 4])
  })

  it('when the Explorer is behind a tab of another group', async () => {
    const e = await oneGroup()
    expect(e.sync.splitGroupOf(A, 'g-1', 'row', BIG)).toBe('split')
    await settle()
    const right = e.tabs.layoutOf(A).activeGroupId
    const id = await file(right)
    expect(groupOf(e, A, id)?.id).toBe(right)
    await terminal(right)
    // From the strip of the other group: the one Explorer of the folder comes to the front where it is.
    await file('g-1')
    expect(groupOf(e, A, id)?.id).toBe(right)
    expect(e.tabs.layoutOf(A).groups[right]!.activeTabId).toBe(id)
    expect(document.activeElement).toBe(searchOf(id))
  })

  it('when its group is maximized and the Explorer is behind', async () => {
    const e = await oneGroup()
    expect(e.sync.splitGroupOf(A, 'g-1', 'row', BIG)).toBe('split')
    await settle()
    const right = e.tabs.layoutOf(A).activeGroupId
    const id = await file(right)
    await terminal(right)
    e.tabs.toggleMaximize(A, right)
    await settle()
    expect(e.tabs.maximizedGroupOf(A)).toBe(right)
    await file(right)
    expect(document.activeElement).toBe(searchOf(id))
  })
})
