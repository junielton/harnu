// @vitest-environment jsdom
/**
 * Agent-pane badge: a click takes you to the new pane (docs/specs/2026-12-09-agent-pane-badge-click/spec.md, AC-1..3).
 * The repo-group header's badge counts the tabs that carry the "new" mark across the group's folders — the same set
 * as the dots on the tab strips — and a left click jumps to the newest one. Neutral vocabulary only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import RepoGroupHeader from '../src/renderer/src/components/RepoGroupHeader.vue'
import { useSessionsStore, type Folder, type Session } from '../src/renderer/src/stores/sessions'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { buildDispatchActions } from '../src/renderer/src/stores/command-dispatch'
import { installPaneTabSync, unseenAgentTabs } from '../src/renderer/src/lib/pane-tab-sync'
import { installTabSync } from '../src/renderer/src/lib/tab-sync'
import type { TreeFolder } from '../src/renderer/src/lib/sidebar-tree'
import { paneTabRecordApi, settlePaneTabs } from './helpers/pane-tab-record'

const MAIN = '/w/org-a/api-gateway'
const WT = '/w/org-a/wt/PROJ-231-rate-limit'

function makeSession(id: string, projectPath: string): Session {
  return {
    sessionId: id,
    fullPath: '',
    fileMtime: 0,
    firstPrompt: '',
    summary: id,
    messageCount: 0,
    created: '',
    modified: '2026-12-03T00:00:00.000Z',
    gitBranch: '',
    projectPath,
    isSidechain: false,
    status: 'active',
    resumable: true,
    bridged: false
  } as Session
}

function makeFolder(path: string, branch: string): Folder {
  return {
    path,
    alias: path.split('/').pop()!,
    gitBranch: branch,
    sessions: [makeSession(`s-${branch}`, path)],
    expanded: true,
    pinned: true
  } as Folder
}

let wrapper: VueWrapper | null = null

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

beforeEach(() => {
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = new Proxy(paneTabRecordApi().api, {
    get(t: Record<string, unknown>, p: string) {
      return p in t ? t[p] : () => () => {}
    }
  })
  installPaneTabSync()
  installTabSync()
})

async function boot(): Promise<{
  sessions: ReturnType<typeof useSessionsStore>
  tabs: ReturnType<typeof useTabsStore>
  tree: TreeFolder
}> {
  const sessions = useSessionsStore()
  const main = makeFolder(MAIN, 'main')
  const wt = makeFolder(WT, 'PROJ-231-rate-limit')
  sessions.folders = [main, wt]
  const tabs = useTabsStore()
  await tabs.load(MAIN)
  await tabs.load(WT)
  sessions.selectFolder(MAIN)
  await settlePaneTabs()
  const tree = {
    key: 'repo:api-gateway',
    group: { kind: 'folder-group', key: 'repo:api-gateway', folders: [main, wt] },
    label: 'api-gateway',
    open: true,
    git: true,
    primary: main,
    checkouts: [main, wt],
    idle: [],
    checkoutCount: 2,
    paths: [MAIN, WT]
  } as unknown as TreeFolder
  return { sessions, tabs, tree }
}

function mountHeader(tree: TreeFolder): VueWrapper {
  wrapper = mount(RepoGroupHeader, {
    props: { tree },
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  return wrapper
}

/** The agent opens a file in `WT` while the operator looks at `MAIN`; resolves to the new tab's id. */
async function agentOpens(name: string): Promise<string> {
  const id = buildDispatchActions().addMarkdownHelper(WT, `${WT}/${name}.md`, WT)
  await settlePaneTabs()
  return id
}

const badge = (w: VueWrapper) => w.find('[data-signal="agent-panes"]')

describe('the badge counts the tabs that carry the new mark (AC-3)', () => {
  it('shows one count per marked tab across the group, and keeps it after the folder is selected', async () => {
    const { sessions, tree } = await boot()
    const w = mountHeader(tree)
    const a = await agentOpens('one')
    const b = await agentOpens('two')
    expect(unseenAgentTabs.value.has(a) && unseenAgentTabs.value.has(b)).toBe(true)
    expect(badge(w).text()).toBe('2')

    // Selecting the folder is not seeing its tabs: no group is mounted here, so both dots stay and so does the count.
    sessions.selectFolder(WT)
    await settlePaneTabs()
    expect(unseenAgentTabs.value.has(a) && unseenAgentTabs.value.has(b)).toBe(true)
    expect(badge(w).text()).toBe('2')
  })
})

describe('a left click on the badge jumps to the newest new tab (AC-1, AC-2)', () => {
  it('selects the right folder, shows the tab, clears its dot and walks newest first', async () => {
    const { sessions, tabs, tree } = await boot()
    const w = mountHeader(tree)
    const oldest = await agentOpens('one')
    const middle = await agentOpens('two')
    const newest = await agentOpens('three')
    const activeTab = (): string | null => {
      const l = tabs.layoutOf(WT)
      return l.groups[l.activeGroupId]?.activeTabId ?? null
    }
    expect(sessions.selectedFolderPath).toBe(MAIN)
    expect(badge(w).element.tagName).toBe('BUTTON')

    await badge(w).trigger('click')
    await settlePaneTabs()
    expect(sessions.selectedFolderPath).toBe(WT)
    expect(activeTab()).toBe(newest)
    expect(unseenAgentTabs.value.has(newest)).toBe(false)
    expect(badge(w).text()).toBe('2')

    await badge(w).trigger('click')
    await settlePaneTabs()
    expect(activeTab()).toBe(middle)
    expect(badge(w).text()).toBe('1')

    await badge(w).trigger('click')
    await settlePaneTabs()
    expect(activeTab()).toBe(oldest)
    expect(badge(w).exists()).toBe(false)
  })
})

const list = (): HTMLElement | null => document.body.querySelector('[data-agent-pane-list]')
const rowIds = (): string[] =>
  Array.from(document.body.querySelectorAll<HTMLElement>('[data-agent-pane-row]')).map(
    (el) => el.dataset.tabId ?? ''
  )

describe('the list popover (AC-4)', () => {
  it('opens on right click, lists the new tabs newest first, and a row jumps there', async () => {
    const { sessions, tabs, tree } = await boot()
    const w = mountHeader(tree)
    const ui = useUiStore()
    const openMenu = vi.spyOn(ui, 'openFolderMenu')
    const first = await agentOpens('one')
    const second = await agentOpens('two')
    const third = await agentOpens('three')

    await badge(w).trigger('contextmenu')
    expect(openMenu).not.toHaveBeenCalled()
    expect(list()).not.toBeNull()
    expect(rowIds()).toEqual([third, second, first])
    expect(list()!.textContent).toContain('three.md')
    expect(list()!.textContent).toContain('PROJ-231-rate-limit')

    document.body.querySelector<HTMLElement>(`[data-tab-id="${second}"]`)!.click()
    await settlePaneTabs()
    expect(list()).toBeNull()
    expect(sessions.selectedFolderPath).toBe(WT)
    const layout = tabs.layoutOf(WT)
    expect(layout.groups[layout.activeGroupId]?.activeTabId).toBe(second)
    expect(unseenAgentTabs.value.has(second)).toBe(false)
    expect(badge(w).text()).toBe('2')
  })

  it('opens on Shift+Enter, and Esc closes it and gives the badge the keyboard back', async () => {
    const { tree } = await boot()
    const w = mountHeader(tree)
    await agentOpens('one')
    await agentOpens('two')
    const el = badge(w).element as HTMLButtonElement
    el.focus()

    await badge(w).trigger('keydown', { key: 'Enter', shiftKey: true })
    expect(list()).not.toBeNull()
    expect(el.getAttribute('aria-expanded')).toBe('true')

    list()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await settlePaneTabs()
    expect(list()).toBeNull()
    expect(document.activeElement).toBe(el)
  })

  it('a plain Enter on the badge is a click: it jumps and opens no list', async () => {
    const { sessions, tree } = await boot()
    const w = mountHeader(tree)
    await agentOpens('one')
    await agentOpens('two')
    await badge(w).trigger('keydown', { key: 'Enter' })
    await settlePaneTabs()
    expect(list()).toBeNull()
    // The button's own click is what Enter makes in a browser; the keydown alone changes nothing here.
    expect(sessions.selectedFolderPath).toBe(MAIN)
  })
})

describe('tooltip and aria-label (AC-5)', () => {
  it('read "Show newest new pane (n of N)" with title and branch, and the gesture line only with 2 or more', async () => {
    const { tree } = await boot()
    const w = mountHeader(tree)
    await agentOpens('one')
    expect(badge(w).attributes('title')).toBe(
      'Show newest new pane (1 of 1)\none.md · PROJ-231-rate-limit'
    )
    await agentOpens('two')
    const text =
      'Show newest new pane (1 of 2)\ntwo.md · PROJ-231-rate-limit\nRight-click for the list'
    expect(badge(w).attributes('title')).toBe(text)
    expect(badge(w).attributes('aria-label')).toBe(text)

    await badge(w).trigger('click')
    await settlePaneTabs()
    expect(badge(w).attributes('title')).toBe(
      'Show newest new pane (2 of 2)\none.md · PROJ-231-rate-limit'
    )
  })
})

describe('the badge is its own button in a lane that is always there (AC-6)', () => {
  it('has no button inside a button, and the lane is the same with and without the badge', async () => {
    const { tree } = await boot()
    const w = mountHeader(tree)
    const lane = (): Element => w.get('[data-agent-pane-lane]').element
    const bare = lane().className
    expect(badge(w).exists()).toBe(false)

    await agentOpens('one')
    expect(w.findAll('button button')).toHaveLength(0)
    expect(w.get('[data-folder-select]').find('[data-signal="agent-panes"]').exists()).toBe(false)
    expect(lane().contains(badge(w).element)).toBe(true)
    expect(lane().className).toBe(bare)

    await badge(w).trigger('click')
    await settlePaneTabs()
    expect(badge(w).exists()).toBe(false)
    expect(lane().className).toBe(bare)
  })
})

describe('focus after the last jump (AC-7)', () => {
  it('lands on the folder-name button when the badge unmounts', async () => {
    const { tree } = await boot()
    const w = mountHeader(tree)
    await agentOpens('one')
    const el = badge(w).element as HTMLButtonElement
    el.focus()
    expect(document.activeElement).toBe(el)

    await badge(w).trigger('click')
    await settlePaneTabs()
    await settlePaneTabs()
    expect(badge(w).exists()).toBe(false)
    expect(document.activeElement).toBe(w.get('[data-folder-select]').element)
  })
})
