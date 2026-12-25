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

  it('counts only the workers it is not already showing', async () => {
    const { w, sessions } = await open()
    sessions.selectedId = 's-new'
    await flushPromises()
    expect(w.get('[data-test=workers-fold]').text()).toBe('Show 1 worker')
  })

  it('draws no fold when the only worker is already shown', async () => {
    const { w, sessions } = await open([worker({ sessionIds: ['s-new'] })])
    sessions.selectedId = 's-new'
    await flushPromises()
    expect(ids(w)).toContain('s-new')
    expect(w.find('[data-test=workers-fold]').exists()).toBe(false)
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

describe('the fold, the filter and the hidden counts', () => {
  const long = new Date(Date.now() - 90 * 86_400_000).toISOString()
  const age = (sessions: ReturnType<typeof seed>, ...ids: string[]): void => {
    for (const s of sessions.folders[0].sessions) {
      if (ids.includes(s.sessionId)) Object.assign(s, { modified: long, fileMtime: 0 })
    }
  }
  const rows = (sessions: ReturnType<typeof seed>): string[] =>
    sessions.sidebarSessionRows(sessions.folders[0]).rows.map((r) => r.session.sessionId)

  it('a filter that matches a worker session shows its row, and only that one', () => {
    const sessions = seed()
    sessions.filterQuery = 'Worker, now'
    expect(rows(sessions)).toContain('s-new')
    expect(rows(sessions)).not.toContain('s-old')
  })

  it('a worker session is never one of the "older" sessions; it stays in the fold', () => {
    const sessions = seed()
    sessions.sessionWindowMs = 86_400_000
    age(sessions, 's-mine', 's-old')
    expect(sessions.olderSessionCount(sessions.folders[0])).toBe(1)
    expect(sessions.sidebarSessionRows(sessions.folders[0]).workerCount).toBe(2)
  })

  it('an archived worker session is drawn when the archived ones are revealed', () => {
    const sessions = seed()
    sessions.archiveSession('s-old')
    const folder = sessions.folders[0]
    expect(sessions.archivedSessionCount(folder)).toBe(1)
    expect(sessions.sidebarSessionRows(folder).workerCount).toBe(1)
    sessions.toggleRevealArchived(folder.path)
    expect(rows(sessions)).toContain('s-old')
    expect(rows(sessions)).not.toContain('s-new')
  })

  const team = (workers?: WorkerView[]) => {
    const sessions = seed(
      workers ?? [worker({ sessionId: 'abcd1234-w', sessionIds: ['abcd1234-w'] })]
    )
    sessions.folders[0].sessions = [
      session('s-mine', 'My session'),
      session('abcd1234-w', 'Worker lead'),
      { ...session('s-mate', 'Helper'), teamName: 'session-abcd1234', agentName: 'helper' }
    ] as never
    return sessions
  }

  it("a worker's teammates are reachable once the fold is open", () => {
    const sessions = team()
    const of = () => sessions.sidebarSessionRows(sessions.folders[0])
    expect(rows(sessions)).toEqual(['s-mine'])
    sessions.toggleRevealWorkers(FOLDER)
    expect(rows(sessions)).toEqual(['s-mine', 'abcd1234-w'])
    expect(
      of()
        .teammatesByLeader.get('abcd1234-w')
        ?.map((s) => s.sessionId)
    ).toEqual(['s-mate'])
    expect(of().workerCount).toBe(1)
  })

  it('a selected teammate keeps its worker lead in view', () => {
    const sessions = team()
    sessions.selectedId = 's-mate'
    expect(rows(sessions)).toEqual(['s-mine', 'abcd1234-w'])
  })

  it('the keyboard cursor skips folded workers and walks them when open', () => {
    const sessions = seed()
    const cursor = (): string => JSON.stringify(sessions.sidebarCursorRows)
    expect(cursor()).toContain('s-mine')
    expect(cursor()).not.toContain('s-new')
    sessions.toggleRevealWorkers(FOLDER)
    expect(cursor()).toContain('s-new')
  })

  it('the fold is a button the keyboard reaches, between the rows', async () => {
    const sessions = seed()
    wrapper = mount(SidebarFolder, {
      props: { folder: sessions.folders[0] },
      global: { plugins: [i18n] }
    })
    await flushPromises()
    const fold = wrapper.get('[data-test=workers-fold]')
    expect(fold.element.tagName).toBe('BUTTON')
    expect(fold.attributes('tabindex')).toBeUndefined()
  })
})

describe('what the menu leaves out', () => {
  it('a row with nothing on disk yet is not offered a hand-off', async () => {
    const sessions = seed([])
    Object.assign(sessions.folders[0].sessions[0], { synthetic: true })
    useUiStore().menu = { open: true, x: 0, y: 0, sessionId: 's-mine' } as never
    wrapper = mount(SessionMenu, { global: { plugins: [i18n] }, attachTo: document.body })
    await flushPromises()
    expect(document.body.textContent).toContain('Rename')
    expect(document.body.textContent).not.toContain('Hand off to a worker…')
  })
})
