// @vitest-environment jsdom
/**
 * Agent-pane badge: a click takes you to the new pane (docs/specs/2026-12-09-agent-pane-badge-click/spec.md, AC-1..3).
 * The repo-group header's badge counts the tabs that carry the "new" mark across the group's folders — the same set
 * as the dots on the tab strips — and a left click jumps to the newest one. Neutral vocabulary only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import RepoGroupHeader from '../src/renderer/src/components/RepoGroupHeader.vue'
import { useSessionsStore, type Folder, type Session } from '../src/renderer/src/stores/sessions'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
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
    expect(sessions.selectedFolderPath).toBe(WT)
    expect(activeTab()).toBe(newest)
    expect(unseenAgentTabs.value.has(newest)).toBe(false)
    expect(badge(w).text()).toBe('2')

    await badge(w).trigger('click')
    expect(activeTab()).toBe(middle)
    expect(badge(w).text()).toBe('1')

    await badge(w).trigger('click')
    expect(activeTab()).toBe(oldest)
    expect(badge(w).exists()).toBe(false)
  })
})
