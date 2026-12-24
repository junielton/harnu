// @vitest-environment jsdom
/**
 * Automations P6 S-8 — worker sessions in the sidebar (design.md §6 "Worker rows (sidebar)",
 * AC-32), and "Hand off to a worker…" on a session's menu.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import SidebarFolder from '../src/renderer/src/components/SidebarFolder.vue'
import SessionMenu from '../src/renderer/src/components/SessionMenu.vue'
import { i18n } from '../src/renderer/src/i18n'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useWorkersStore } from '../src/renderer/src/stores/workers'
import type { WorkerView } from '../src/preload'

const FOLDER = '/work/portal'

function session(sessionId: string, firstPrompt: string) {
  const at = new Date().toISOString()
  return {
    sessionId,
    fullPath: `/p/${sessionId}.jsonl`,
    fileMtime: Date.now(),
    firstPrompt,
    summary: '',
    messageCount: 1,
    created: at,
    modified: at,
    gitBranch: 'main',
    projectPath: FOLDER,
    isSidechain: false,
    status: 'idle',
    resumable: true
  }
}

const worker = (over: Partial<WorkerView> = {}): WorkerView =>
  ({
    id: 'wk-1',
    goal: 'Take #412 to merge',
    folder: FOLDER,
    state: 'needs-you',
    finish: { kind: 'confirm' },
    wakes: [],
    sessionId: 's-new',
    sessionIds: ['s-old', 's-new'],
    ...over
  }) as unknown as WorkerView

let wrapper: VueWrapper | null = null

function seed(workers: WorkerView[] = [worker()]) {
  const sessions = useSessionsStore()
  sessions.folders = [
    {
      path: FOLDER,
      alias: 'portal',
      expanded: true,
      pinned: true,
      sessions: [
        session('s-mine', 'My session'),
        session('s-old', 'Worker, first'),
        session('s-new', 'Worker, now')
      ]
    }
  ] as never
  useWorkersStore().items = workers
  return sessions
}

const ids = (w: VueWrapper): (string | undefined)[] =>
  w.findAll('[data-session-row]').map((r) => r.attributes('data-session-id'))

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {},
    { get: () => vi.fn(async () => null) }
  )
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('folded by default', () => {
  async function open(workers?: WorkerView[]) {
    const sessions = seed(workers)
    wrapper = mount(SidebarFolder, {
      props: { folder: sessions.folders[0] },
      global: { plugins: [i18n] }
    })
    await flushPromises()
    return { sessions, w: wrapper }
  }

  it('hides worker sessions, past ones too, under "Show 2 workers", even one that needs you', async () => {
    const { w } = await open()
    expect(ids(w)).toEqual(['s-mine'])
    const fold = w.get('[data-test=workers-fold]')
    expect(fold.text()).toBe('Show 2 workers')
    expect(fold.attributes('aria-expanded')).toBe('false')
  })

  it('reveals them with a worker badge on each, and folds them again', async () => {
    const { w } = await open()
    await w.get('[data-test=workers-fold]').trigger('click')
    expect(ids(w).sort()).toEqual(['s-mine', 's-new', 's-old'])
    expect(w.findAll('[data-worker-badge]').map((b) => b.text())).toEqual(['Worker', 'Worker'])
    expect(w.get('[data-test=workers-fold]').text()).toBe('Hide workers')
    await w.get('[data-test=workers-fold]').trigger('click')
    expect(ids(w)).toEqual(['s-mine'])
  })

  it('keeps the selected worker session in view without opening the rest', async () => {
    const { w, sessions } = await open()
    sessions.selectedId = 's-new'
    await flushPromises()
    expect(ids(w)).toEqual(['s-mine', 's-new'])
    expect(w.get('[data-test=workers-fold]').attributes('aria-expanded')).toBe('false')
  })

  it('draws no row in a folder with no worker', async () => {
    const { w } = await open([])
    expect(ids(w).sort()).toEqual(['s-mine', 's-new', 's-old'])
    expect(w.find('[data-test=workers-fold]').exists()).toBe(false)
  })
})

describe('Hand off to a worker…', () => {
  async function menu(sessionId: string, denied: string[] = []) {
    const sessions = seed()
    sessions.agentDeniedPaths = new Set(denied)
    const ui = useUiStore()
    ui.menu = { open: true, x: 0, y: 0, sessionId } as never
    wrapper = mount(SessionMenu, { global: { plugins: [i18n] }, attachTo: document.body })
    await flushPromises()
    return [...document.body.querySelectorAll<HTMLElement>('[role^=menuitem]')].find((el) =>
      el.textContent?.includes('Hand off to a worker…')
    )
  }

  it('opens the dialog on the session', async () => {
    const item = await menu('s-mine')
    item!.click()
    await flushPromises()
    expect(useWorkersStore().dialog).toMatchObject({ kind: 'handOff', sessionId: 's-mine' })
  })

  it("is not offered on a worker's own session", async () => {
    expect(await menu('s-old')).toBeUndefined()
  })

  it('is not offered in a blocked folder', async () => {
    expect(await menu('s-mine', ['/work'])).toBeUndefined()
  })
})
