// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import App from '../src/renderer/src/App.vue'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useLayoutStore, SIDEBAR_WIDTH_DEFAULT } from '../src/renderer/src/stores/layout'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'

/** The sidebar gap remains a drag target while the sidebar is open. */

const none = (): (() => void) => () => {}
function stubApi(): void {
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {
      claudeChangelogGet: vi.fn(async () => ({
        releases: [],
        lastReadVersion: '',
        lastFetchedAt: 0
      })),
      helpersGet: vi.fn(async () => null)
    } as Record<string, unknown>,
    {
      get: (target, key: string) => {
        if (key in target) return target[key]
        return key.startsWith('on') ? none : vi.fn(async () => null)
      }
    }
  )
}

const STUBS = Object.fromEntries(
  [
    'Sidebar',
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

const FOLDER = '/repo/alpha'
let wrapper: VueWrapper | null = null

/** A session is selected and the folder holds one side pane (a tab since S-6). */
async function mountWithPane(): Promise<VueWrapper> {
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
  sessions.select('s1')
  useHelpersStore().addShellHelper(FOLDER, FOLDER)
  wrapper = mount(App, { attachTo: document.body, global: { plugins: [i18n], stubs: STUBS } })
  await flushPromises()
  return wrapper
}

const separators = (w: VueWrapper) => w.findAll('[role="separator"][aria-orientation="vertical"]')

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

afterEach(async () => {
  wrapper?.unmount()
  wrapper = null
  // Collapsing the sidebar in the mounted app starts a layout motion that a timer ends. Let it end while `window`
  // still exists, or it can fire after the environment is gone.
  const layout = useLayoutStore()
  await vi.waitUntil(() => !layout.layoutMotion, { timeout: 5000 })
  document.body.innerHTML = ''
})

describe('divider hit area and reset', () => {
  it('renders one sidebar resize handle with a centered decorative grip', async () => {
    const w = await mountWithPane()
    const seps = separators(w)
    expect(seps).toHaveLength(1)
    expect(seps[0].attributes('data-float-divider')).toBe('')
    expect(seps[0].classes()).toEqual(
      expect.arrayContaining(['cursor-col-resize', 'shrink-0', 'items-center', 'justify-center'])
    )
    expect(seps[0].get('div').attributes('aria-hidden')).toBe('true')
  })

  it('sidebar: drag resizes, double-click resets', async () => {
    const w = await mountWithPane()
    const layout = useLayoutStore()
    const [sidebar] = separators(w)
    const start = layout.sidebarWidth
    drag(sidebar.element, 300, 340)
    expect(layout.sidebarWidth).toBe(start + 40)
    await sidebar.trigger('dblclick')
    expect(layout.sidebarWidth).toBe(SIDEBAR_WIDTH_DEFAULT)
  })

  it('a collapsed sidebar renders no divider (AC-4, structural)', async () => {
    const w = await mountWithPane()
    useLayoutStore().setSidebarCollapsed(true)
    await flushPromises()
    expect(separators(w)).toHaveLength(0)
  })
})
