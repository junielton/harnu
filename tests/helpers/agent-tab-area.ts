import { vi } from 'vitest'

/**
 * Tabs shell S-7 — the main area as App.vue draws it (the real `TabLayout` and `TabGroup` over the real tabs and
 * session stores, covered while the folder's Folder View is on screen), for the tests of what the operator really
 * sees. Only xterm, the font metrics and the PTY bridge are faked, as in `tests/tab-groups-terminals.test.ts`. One
 * scenario per test file: the mounted app keeps module state that a second boot in the same file would inherit.
 */

const fakes = vi.hoisted(() => {
  class FakeTerminal {
    element: HTMLElement | undefined
    cols = 80
    rows = 24
    options: Record<string, unknown>
    refresh = vi.fn()
    buffer = { active: { length: 0, baseY: 0, getLine: () => undefined } }
    constructor(opts: Record<string, unknown>) {
      this.options = { ...opts }
    }
    loadAddon(): void {
      // addons are not under test
    }
    open(el: HTMLElement): void {
      this.element = document.createElement('div')
      this.element.className = 'xterm'
      // The keyboard of a terminal lives in its helper textarea, as in xterm.
      const input = document.createElement('textarea')
      input.className = 'xterm-helper-textarea'
      this.element.appendChild(input)
      el.appendChild(this.element)
    }
    focus(): void {
      this.element?.querySelector('textarea')?.focus()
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
  return { FakeTerminal }
})

vi.mock('@xterm/xterm', () => ({ Terminal: fakes.FakeTerminal }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
vi.mock('@xterm/addon-image', () => ({ ImageAddon: class {} }))
vi.mock('../../src/renderer/src/lib/terminalMetrics', () => ({
  ensureTerminalFontLoaded: async () => {},
  measureCells: () => ({ cols: 80, rows: 24 }),
  measureXtermCells: () => ({ cols: 80, rows: 24 })
}))
vi.mock('../../src/renderer/src/lib/terminal-gpu-renderer', () => ({
  acquireGpuRenderer: () => {},
  releaseGpuRenderer: () => {}
}))
vi.mock('../../src/renderer/src/lib/terminal-file-links', () => ({
  registerFileLinkProvider: () => () => {}
}))
// The file's contents are not under test, only its tab: the viewer draws nothing.
vi.mock('../../src/renderer/src/components/MarkdownPane.vue', () => ({
  default: { name: 'MarkdownPane', render: () => null }
}))
vi.mock('../../src/renderer/src/lib/terminalKeymap', () => ({ installTerminalKeymap: () => {} }))

class FakeResizeObserver {
  observe(): void {
    // jsdom has no layout: nothing to observe
  }
  disconnect(): void {
    // nothing was observed
  }
}

export const A = '/repo/a'

/** Two painted frames: what is on screen now has been drawn at least once. */
export const frames = async (n = 3): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(() => r(undefined)))
  await new Promise((r) => setTimeout(r, 5))
}

function fakeApi(): Record<string, unknown> {
  const saved = new Map<string, unknown>()
  let n = 0
  const api: Record<string, unknown> = {
    ptyCreate: vi.fn(async () => `pty-${++n}`),
    ptyListLive: vi.fn(async () => [] as unknown[]),
    ptyReplay: vi.fn(async () => ({ data: '', seq: 0 })),
    hooksStatus: vi.fn(async () => ({ injectPerSession: false })),
    tabLayoutsGet: vi.fn(async (folder: string) => saved.get(folder) ?? null),
    tabLayoutsSet: vi.fn((folder: string, layout: unknown) => void saved.set(folder, layout)),
    helpersGet: vi.fn(async () => null),
    helpersSet: vi.fn(async () => {}),
    markdownRead: vi.fn(async () => ({ ok: true, content: '# Report\n', mtimeMs: 1 }))
  }
  // Every other bridge call answers with nothing, and a subscription with its unsubscribe.
  return new Proxy(api, {
    get(t, p: string) {
      if (p in t) return t[p]
      if (p.startsWith('on')) return () => () => {}
      return vi.fn(async () => null)
    }
  })
}

let unmount: (() => void) | null = null

/** Unmount what `bootTabArea` mounted. */
export function teardownTabArea(): void {
  unmount?.()
  unmount = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.resetModules()
}

export async function bootTabArea() {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  ;(window as unknown as { api: unknown }).api = fakeApi()
  const { createPinia, setActivePinia } = await import('pinia')
  const pinia = createPinia()
  setActivePinia(pinia)
  const { mount } = await import('@vue/test-utils')
  const { defineComponent, h, computed } = await import('vue')
  const { i18n } = await import('../../src/renderer/src/i18n')
  const { useSessionsStore } = await import('../../src/renderer/src/stores/sessions')
  const { useTabsStore } = await import('../../src/renderer/src/stores/tabs')
  const tabSync = await import('../../src/renderer/src/lib/tab-sync')
  const paneSync = await import('../../src/renderer/src/lib/pane-tab-sync')
  const hold = await import('../../src/renderer/src/lib/folder-view-hold')
  const { buildDispatchActions } = await import('../../src/renderer/src/stores/command-dispatch')
  const { useHelpersStore } = await import('../../src/renderer/src/stores/helpers')
  const TabLayout = (await import('../../src/renderer/src/components/TabLayout.vue')).default
  const sessions = useSessionsStore()
  sessions.folders.push({
    path: A,
    alias: 'a',
    expanded: true,
    pinned: true,
    sessions: [
      {
        sessionId: 's-a',
        projectPath: A,
        summary: 's-a',
        firstPrompt: 's-a',
        fullPath: '/home/u/.claude/projects/x/s-a.jsonl',
        resumable: true,
        modified: new Date().toISOString()
      }
    ]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  tabSync.installTabSync()
  paneSync.installPaneTabSync()
  const tabs = useTabsStore()
  // The main area as App.vue draws it: the folder's layout, covered while its Folder View is on screen.
  const coveredByTest = { value: false }
  const Root = defineComponent({
    setup() {
      const folder = computed(() => tabSync.folderOnScreen(sessions) ?? sessions.selectedFolderPath)
      return () =>
        h(
          'div',
          { class: 'root' },
          folder.value
            ? [
                h(TabLayout, {
                  key: folder.value,
                  folder: folder.value,
                  covered: hold.folderViewOnScreen(folder.value) || coveredByTest.value
                })
              ]
            : []
        )
    }
  })
  const wrapper = mount(Root, { attachTo: document.body, global: { plugins: [pinia, i18n] } })
  unmount = () => wrapper.unmount()
  return {
    wrapper,
    sessions,
    tabs,
    hold,
    unseen: paneSync.unseenAgentTabs,
    agentOpensFile: () => buildDispatchActions().addMarkdownHelper(A, `${A}/report.md`, A),
    /** The operator opens a terminal tab in the folder. */
    openTerminal: () => useHelpersStore().addShellHelper(A, A),
    /** The pane goes, as when an agent closes it (`browser_close`) or main drops it. */
    closePane: (paneId: string) => useHelpersStore().removeHelper(A, paneId)
  }
}
