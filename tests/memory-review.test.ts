// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import en from '../src/renderer/src/i18n/en.json'
import MemoryPane from '../src/renderer/src/components/MemoryPane.vue'
import FolderMenu from '../src/renderer/src/components/FolderMenu.vue'
import SidebarNeedsYou from '../src/renderer/src/components/SidebarNeedsYou.vue'
import { useHelpersStore } from '@renderer/stores/helpers'
import { useLayoutStore } from '@renderer/stores/layout'
import { useUiStore } from '@renderer/stores/ui'
import { useMemoryStore } from '@renderer/stores/memory'
import { useSessionsStore } from '@renderer/stores/sessions'

/**
 * Memory first use S-4, the "review" tab: one place for what waits for a yes, the consolidation
 * switch where its result shows, and the two kept lists folded under it.
 */

const REPO = '/home/user/example-web'
const LINKED = '/home/user/example-web-search'
const ROOT = '/home/user/.harnu/global'

type Row = Record<string, unknown>

const parked = (id: string, over: Row = {}): Row => ({
  id,
  title: `Local ${id}`,
  body: `Body ${id}`,
  kind: 'rule',
  digest: 'sessions/2026-11-10-00000001',
  digestMissing: false,
  spans: ['d2'],
  duplicate: false,
  weak: false,
  replaces: null,
  replacedBy: null,
  reason: 'rule',
  ...over
})
const applied = (id: string, over: Row = {}): Row =>
  parked(id, { page: `pages/decision-${id}`, reason: undefined, ...over })
const pending = (id: string, over: Row = {}): Row => ({
  id,
  kind: 'gotcha',
  title: `Lesson ${id}`,
  slug: `lesson-${id}`,
  body: `Whole body of ${id}.\n\nSecond paragraph.`,
  note: null,
  originLabel: 'example-web',
  proposedBy: 'agent',
  proposedAt: '2026-12-02T10:00:00.000Z',
  version: `v-${id}`,
  ...over
})
const accepted = (slug: string): Row => ({
  page: `global/rules/${slug}`,
  kind: 'rule',
  title: `Accepted ${slug}`,
  originLabel: 'web-api',
  promotedAt: '2026-12-03T10:00:00.000Z',
  file: `${ROOT}/rules/${slug}.md`
})

/** What main holds: the pane reads copies of it, as over IPC. */
let lane: { parked: Row[]; applied: Row[]; unreadable?: string }
let global: { pending: Row[]; accepted: Row[] }
let enabled: boolean
let api: Record<string, ReturnType<typeof vi.fn>>
let onLane: (() => void)[]
let onGlobal: (() => void)[]
let wrappers: VueWrapper[] = []

const without = (rows: Row[], key: string, value: string): Row[] =>
  rows.filter((r) => r[key] !== value)

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  i18n.global.locale.value = 'en'
  lane = { parked: [], applied: [] }
  global = { pending: [], accepted: [] }
  enabled = true
  onLane = []
  onGlobal = []
  const subscribe =
    (list: (() => void)[]) =>
    (cb: () => void): (() => void) => {
      list.push(cb)
      return () => void list.splice(list.indexOf(cb), 1)
    }
  api = {
    memoryRead: vi.fn(async () => ({
      ok: true,
      data: { exists: true, hot: '# Hot', decisions: null, timeline: [], index: null }
    })),
    memoryProposals: vi.fn(async () => ({ ok: true, data: structuredClone(lane) })),
    memoryProposalAccept: vi.fn(async (args: { id: string }) => {
      lane.parked = without(lane.parked, 'id', args.id)
      return { ok: true }
    }),
    memoryProposalReject: vi.fn(async (_: string, id: string) => {
      lane.parked = without(lane.parked, 'id', id)
      return { ok: true }
    }),
    memoryProposalRevert: vi.fn(async (_: string, id: string) => {
      lane.applied = without(lane.applied, 'id', id)
      return { ok: true }
    }),
    memoryPageRead: vi.fn(async () => ({ ok: true, content: '# A page' })),
    onMemoryProposalsChanged: vi.fn(subscribe(onLane)),
    memoryGlobalList: vi.fn(async () => ({ ok: true, data: structuredClone(global) })),
    memoryGlobalAccept: vi.fn(async (id: string) => {
      global.pending = without(global.pending, 'id', id)
      return { ok: true, data: { page: 'global/gotchas/x' } }
    }),
    memoryGlobalReject: vi.fn(async (id: string) => {
      global.pending = without(global.pending, 'id', id)
      return { ok: true, data: { id, file: `${ROOT}/rejected/${id}.md` } }
    }),
    memoryGlobalRetire: vi.fn(async (page: string) => {
      global.accepted = without(global.accepted, 'page', page)
      return { ok: true, data: { page, file: `${ROOT}/retired/x.md` } }
    }),
    onMemoryGlobalChanged: vi.fn(subscribe(onGlobal)),
    memoryConsolidationView: vi.fn(async () => ({
      ok: true,
      data: {
        enabled,
        checkout: REPO,
        approval: false,
        waiting: lane.parked.length,
        applied: lane.applied.length,
        lastReport: null,
        oldestPending: null,
        pending: 0,
        unreadable: null,
        rollupStuck: null
      }
    })),
    memoryConsolidationSet: vi.fn(async (_: string, on: boolean) => {
      enabled = on
      return { ok: true, enabled: on }
    }),
    // The pane asks which checkout its folder belongs to, whatever folder it was opened on.
    memoryImport: vi.fn(async () => ({ ok: true, checkout: REPO, state: { phase: 'idle' } })),
    onMemoryImportChanged: vi.fn(() => () => undefined),
    foldersLoad: vi.fn(async () => []),
    userProjectsList: vi.fn(async () => ({ projects: [], hiddenPaths: [] }))
  }
  ;(window as unknown as { api: unknown }).api = api
})

afterEach(() => {
  wrappers.forEach((w) => w.unmount())
  wrappers = []
  document.body.innerHTML = ''
})

async function pane(folder = REPO, id = 'h1'): Promise<VueWrapper> {
  const wrapper = mount(MemoryPane, {
    props: { pane: { id, type: 'memory', folder }, worktreePath: folder } as never,
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}

const tabs = (w: VueWrapper): ReturnType<VueWrapper['findAll']> => w.findAll('[role="tab"]')
const tabNames = (w: VueWrapper): string[] => tabs(w).map((t) => t.text().split(/\s+/)[0])
const reviewTab = (w: VueWrapper): ReturnType<VueWrapper['findAll']>[number] => tabs(w)[4]
const count = (w: VueWrapper): string => {
  const n = reviewTab(w).find('[data-testid="memory-review-count"]')
  return n.exists() ? n.text() : ''
}
async function review(folder = REPO, id = 'h1'): Promise<VueWrapper> {
  const w = await pane(folder, id)
  await reviewTab(w).trigger('click')
  await flushPromises()
  return w
}
const rowOf = (w: VueWrapper, key: string): ReturnType<VueWrapper['find']> =>
  w.find(`[data-proposal="${key}"]`)
const rows = (w: VueWrapper): (string | undefined)[] =>
  w.findAll('[data-proposal]').map((r) => r.attributes('data-proposal'))
const act = async (w: VueWrapper, key: string, action: string): Promise<void> => {
  await rowOf(w, key).find(`[data-act="${action}"]`).trigger('click')
  await flushPromises()
}
const fold = async (w: VueWrapper, which: 'applied' | 'shared'): Promise<void> => {
  await w.find(`[data-testid="memory-fold-${which}"]`).trigger('click')
  await flushPromises()
}
/** The row the focus is in. */
const focused = (): string | null | undefined =>
  document.activeElement?.closest('[data-proposal]')?.getAttribute('data-proposal')

describe('the review tab', () => {
  it('one tab holds both waiting lists and counts them', async () => {
    enabled = false
    const empty = await pane()
    // Always five, also where nothing consolidates and nothing waits.
    expect(tabNames(empty)).toEqual(['now', 'decisions', 'sessions', 'graph', 'review'])
    expect(count(empty)).toBe('')
    empty.unmount()
    wrappers = []

    enabled = true
    lane.parked = [parked('p1')]
    global.pending = [pending('p-aaaaaaaa'), pending('p-bbbbbbbb')]
    const w = await pane()
    // The number is there before the tab is opened, and it says what it counts.
    expect(count(w)).toBe('3')
    expect(reviewTab(w).find('[data-testid="memory-review-count"]').attributes('title')).toBe(
      '3 to review'
    )

    await reviewTab(w).trigger('click')
    await flushPromises()
    expect(rows(w)).toEqual(['p1', 'p-aaaaaaaa', 'p-bbbbbbbb'])
    const heading = w.findAll('h3').filter((h) => h.text() === en.memoryPane.proposed.waiting)
    expect(heading).toHaveLength(1)
    expect(w.text()).not.toContain(en.memoryPane.review.nothing)

    // This project's row keeps its actions.
    expect(rowOf(w, 'p1').text()).toContain(en.memoryPane.review.thisProject)
    for (const a of ['accept', 'edit', 'reject']) {
      expect(rowOf(w, 'p1').find(`[data-act="${a}"]`).exists(), a).toBe(true)
    }
    // A lesson for every project is shown whole before Accept.
    const lesson = rowOf(w, 'p-aaaaaaaa')
    expect(lesson.element.textContent).toContain('Whole body of p-aaaaaaaa.\n\nSecond paragraph.')
    expect(lesson.text()).toContain(
      'Every project · from example-web · saves as global/gotchas/lesson-p-aaaaaaaa'
    )
    expect(lesson.find('[data-act="toggle"]').element.tagName).not.toBe('BUTTON')
    expect(lesson.find('[data-act="accept"]').exists()).toBe(true)
    expect(lesson.find('[data-act="reject"]').exists()).toBe(true)
  })

  it('puts the focus on the next row across the two lists, and the number follows', async () => {
    lane.parked = [parked('p1'), parked('p2')]
    global.pending = [pending('p-aaaaaaaa'), pending('p-bbbbbbbb')]
    const w = await review()

    await act(w, 'p1', 'accept')
    expect(focused()).toBe('p2')
    expect(count(w)).toBe('3')
    // The last of this project's rows: the first lesson is the next row.
    await act(w, 'p2', 'reject')
    expect(focused()).toBe('p-aaaaaaaa')
    expect(document.activeElement).toBe(rowOf(w, 'p-aaaaaaaa').element)
    expect(count(w)).toBe('2')
    await act(w, 'p-bbbbbbbb', 'reject')
    expect(focused()).toBe('p-aaaaaaaa')
    await act(w, 'p-aaaaaaaa', 'accept')
    expect(count(w)).toBe('')
    expect(w.text()).toContain(en.memoryPane.review.nothing)
    // Nothing left: the keyboard stays in the tab's body.
    expect(w.element.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(document.body)
  })

  it('goes back to the row before, of the other list, on the last row', async () => {
    lane.parked = [parked('p1')]
    global.pending = [pending('p-aaaaaaaa')]
    const w = await review()

    await act(w, 'p-aaaaaaaa', 'reject')

    expect(focused()).toBe('p1')
    expect(document.activeElement).toBe(rowOf(w, 'p1').find('[data-act="toggle"]').element)
  })

  it('follows an answer given in another pane or by a session', async () => {
    lane.parked = [parked('p1')]
    global.pending = [pending('p-aaaaaaaa')]
    const one = await review(REPO, 'h1')
    const two = await review(LINKED, 'h2')

    await act(one, 'p1', 'accept')
    onLane.forEach((cb) => cb())
    await flushPromises()
    expect([count(one), count(two)]).toEqual(['1', '1'])
    expect(rowOf(two, 'p1').exists()).toBe(false)

    // A session proposes a lesson: the number moves with no pane reopened.
    global.pending = [...global.pending, pending('p-bbbbbbbb')]
    onGlobal.forEach((cb) => cb())
    await flushPromises()
    expect([count(one), count(two)]).toEqual(['2', '2'])
    expect(useMemoryStore().globalList?.pending).toHaveLength(2)
  })

  it('names a log it cannot read instead of saying nothing waits', async () => {
    lane.unreadable = 'proposals/2026-10.jsonl'
    const w = await review()

    expect(w.text()).toContain('proposals/2026-10.jsonl')
    expect(w.text()).not.toContain(en.memoryPane.review.nothing)
    expect(w.find('[data-testid="memory-fold-applied"]').exists()).toBe(false)
    expect(w.find('[data-testid="memory-fold-shared"]').exists()).toBe(true)
  })

  it('consolidation is switched from the tab', async () => {
    enabled = false
    const menu = mount(FolderMenu, { global: { plugins: [i18n] }, attachTo: document.body })
    wrappers.push(menu)
    // A linked worktree's pane: what is switched is the repository's main checkout.
    const w = await review(LINKED)
    const line = (): ReturnType<VueWrapper['find']> => w.find('[data-testid="memory-sweep-line"]')
    const press = async (test: string): Promise<void> => {
      document.body.querySelector<HTMLButtonElement>(`[data-test="${test}"]`)!.click()
      await flushPromises()
    }
    expect(line().text()).toContain(en.memoryPane.review.off)
    expect(line().text()).not.toContain(en.memoryPane.sweep.never)

    await line().find('[data-act="consolidation-on"]').trigger('click')
    await flushPromises()
    expect(useSessionsStore().consolidationPrompt).toBe(REPO)
    expect(document.body.textContent).toContain(en.folderMenu.memoryConsolidationDisclosure)
    expect(api.memoryConsolidationSet).not.toHaveBeenCalled()

    await press('consolidation-confirm')
    expect(api.memoryConsolidationSet).toHaveBeenLastCalledWith(REPO, true)
    expect(line().text()).toContain(en.memoryPane.sweep.never)
    const off = line().find('[data-act="consolidation-off"]')
    expect(off.text()).toBe(en.memoryPane.review.turnOff)
    expect(document.activeElement).toBe(off.element)

    await off.trigger('click')
    await flushPromises()
    expect(api.memoryConsolidationSet).toHaveBeenLastCalledWith(REPO, false)
    expect(line().text()).toContain(en.memoryPane.review.off)
    expect(document.activeElement).toBe(line().find('[data-act="consolidation-on"]').element)
  })

  it.each([
    ['is refused', async () => ({ ok: false, code: 'outside-roots' })],
    [
      'throws',
      async () => {
        throw new Error('EACCES')
      }
    ]
  ])('says so and keeps the button when a switch %s', async (_, answer) => {
    api.memoryConsolidationSet.mockImplementation(answer)
    const w = await review()
    const line = (): ReturnType<VueWrapper['find']> => w.find('[data-testid="memory-sweep-line"]')

    await line().find('[data-act="consolidation-off"]').trigger('click')
    await flushPromises()

    expect(line().find('[role="alert"]').text()).toBe(en.memoryPane.review.turnFailed)
    expect(line().find('[data-act="consolidation-off"]').exists()).toBe(true)

    // The next press takes the words away when it works.
    api.memoryConsolidationSet.mockImplementation(async (_f: string, on: boolean) => {
      enabled = on
      return { ok: true, enabled: on }
    })
    await line().find('[data-act="consolidation-off"]').trigger('click')
    await flushPromises()
    expect(line().find('[role="alert"]').exists()).toBe(false)
  })

  it('the kept lists fold and still answer', async () => {
    const w = await pane()
    // The proposals row of Needs you selects this tab, in an open pane too.
    useMemoryStore().proposedAsked = REPO
    await flushPromises()
    expect(reviewTab(w).attributes('aria-selected')).toBe('true')
    expect(w.text()).toContain(en.memoryPane.review.nothing)

    const head = (which: string): ReturnType<VueWrapper['find']> =>
      w.find(`[data-testid="memory-fold-${which}"]`)
    expect(head('applied').text()).toBe(`${en.memoryPane.review.appliedHere}0`)
    expect(head('shared').text()).toBe(`${en.memoryPane.review.shared}0`)
    await fold(w, 'applied')
    await fold(w, 'shared')
    expect(w.text()).toContain(en.memoryPane.review.appliedEmpty)
    expect(w.text()).toContain(en.memoryPane.review.sharedEmpty)
    await fold(w, 'applied')
    await fold(w, 'shared')

    lane.applied = [applied('a1', { replaces: { id: 'e-1', title: 'The old one' } }), applied('a2')]
    global.accepted = [accepted('newer'), accepted('older')]
    onLane.forEach((cb) => cb())
    onGlobal.forEach((cb) => cb())
    await flushPromises()
    expect(head('applied').text()).toBe(`${en.memoryPane.review.appliedHere}2`)
    expect(head('shared').text()).toBe(`${en.memoryPane.review.shared}2`)
    // Folded: nothing of them is on screen, and they are not what waits.
    expect(rows(w)).toEqual([])
    expect(count(w)).toBe('')
    expect(head('applied').attributes('aria-expanded')).toBe('false')

    await fold(w, 'applied')
    expect(head('applied').attributes('aria-expanded')).toBe('true')
    expect(rowOf(w, 'a1').text()).toContain('The old one')
    await act(w, 'a1', 'revert')
    expect(api.memoryProposalRevert).toHaveBeenCalledWith(REPO, 'a1')
    expect(focused()).toBe('a2')
    await act(w, 'a2', 'revert')
    expect(document.activeElement).toBe(head('applied').element)

    await fold(w, 'shared')
    await act(w, 'global/rules/newer', 'retire')
    expect(api.memoryGlobalRetire).toHaveBeenCalledWith('global/rules/newer')
    // Never on a button that answers: the row itself.
    expect(document.activeElement).toBe(rowOf(w, 'global/rules/older').element)
    await act(w, 'global/rules/older', 'retire')
    expect(document.activeElement).toBe(head('shared').element)
  })

  it('shows a page in the place of the lists, and comes back to where it was', async () => {
    lane.parked = [parked('p1')]
    lane.applied = [applied('a1')]
    global.pending = [pending('p-aaaaaaaa')]
    const w = await review()
    await fold(w, 'applied')

    await act(w, 'a1', 'open')

    expect(w.find('[data-testid="memory-page-view"]').exists()).toBe(true)
    const shown = (selector: string): boolean => w.find(selector).isVisible()
    expect(shown('[data-testid="memory-sweep-line"]')).toBe(false)
    expect(shown('[data-proposal="p1"]')).toBe(false)
    expect(shown('[data-proposal="p-aaaaaaaa"]')).toBe(false)
    expect(shown('[data-testid="memory-fold-shared"]')).toBe(false)

    await w.find('[data-act="back"]').trigger('click')
    await flushPromises()
    expect(shown('[data-proposal="p1"]')).toBe(true)
    expect(shown('[data-testid="memory-fold-shared"]')).toBe(true)
    expect(document.activeElement).toBe(rowOf(w, 'a1').find('[data-act="open"]').element)
  })
})

describe('a page opened from a kept list', () => {
  it('hides an unfolded shared list too', async () => {
    lane.applied = [applied('a1')]
    global.accepted = [accepted('retry-once')]
    const w = await review()
    await fold(w, 'applied')
    await fold(w, 'shared')

    await act(w, 'a1', 'open')

    expect(w.find('[data-testid="memory-page-view"]').isVisible()).toBe(true)
    expect(rowOf(w, 'global/rules/retry-once').isVisible()).toBe(false)

    await w.find('[data-act="back"]').trigger('click')
    await flushPromises()
    expect(rowOf(w, 'global/rules/retry-once').isVisible()).toBe(true)
  })
})

describe('the lessons row in Needs you', () => {
  const OTHER = '/home/user/web-api'
  /** Directories that are gone from disk. */
  let gone: string[]

  beforeEach(() => {
    gone = []
    api.memoryProposalsWaiting = vi.fn(async () => ({ ok: true, data: [] }))
    api.memoryFolderExists = vi.fn(async (path: string) => !gone.includes(path))
  })

  function folders(...list: [path: string, pinned: boolean][]): void {
    const sessions = useSessionsStore()
    for (const [path, pinned] of list)
      sessions.folders.push({ path, alias: path, expanded: true, sessions: [], pinned } as never)
  }

  async function needsYou(): Promise<VueWrapper> {
    useLayoutStore().needsYouOpen = true
    const w = mount(SidebarNeedsYou, { global: { plugins: [i18n] }, attachTo: document.body })
    wrappers.push(w)
    await flushPromises()
    return w
  }
  const row = (w: VueWrapper): ReturnType<VueWrapper['find']> => w.find('[data-needs-you-lessons]')
  const changed = async (): Promise<void> => {
    onGlobal.forEach((cb) => cb())
    await flushPromises()
  }

  it('needs you counts lessons for every project', async () => {
    folders([OTHER, false], [REPO, true])
    const w = await needsYou()
    expect(row(w).exists()).toBe(false)

    // Nothing else waits, and no memory pane is open.
    global.pending = [
      pending('p1', { originLabel: 'web-api' }),
      pending('p2', { proposedAt: '2026-12-04T10:00:00.000Z' })
    ]
    await changed()
    expect(row(w).text()).toContain('2 lessons to share with every project wait for you')
    expect(row(w).text()).toContain('from web-api')
    expect(row(w).attributes('aria-label')).toBe('Open the lessons waiting for you')
    expect(useSessionsStore().inboxCount).toBe(1)

    // Over the Automations screen: the screen closes and the first pinned folder's pane is asked for.
    useUiStore().openScheduler()
    const add = vi.spyOn(useHelpersStore(), 'addMemoryHelper')
    await row(w).trigger('click')
    await flushPromises()
    expect(useUiStore().activeView).toBeNull()
    expect(add).toHaveBeenCalledWith(REPO, REPO)
    expect(useSessionsStore().selectedFolderPath).toBe(REPO)
    expect(useMemoryStore().proposedAsked).toBe(REPO)

    // The selected folder comes before a pinned one.
    useSessionsStore().selectFolder(OTHER)
    await row(w).trigger('click')
    await flushPromises()
    expect(add).toHaveBeenLastCalledWith(OTHER, OTHER)

    global.pending = [pending('p2', { originLabel: 'another repo' })]
    await changed()
    expect(row(w).text()).toContain('1 lesson to share with every project waits for you')
    expect(row(w).text()).toContain('from another repo')

    global.pending = []
    await changed()
    expect(row(w).exists()).toBe(false)
    expect(useSessionsStore().inboxCount).toBe(0)
  })

  it('says what to do when there is no folder to open the pane on', async () => {
    folders([REPO, true])
    gone = [REPO]
    global.pending = [pending('p1')]
    const w = await needsYou()
    const add = vi.spyOn(useHelpersStore(), 'addMemoryHelper')

    await row(w).trigger('click')
    await flushPromises()
    expect(add).not.toHaveBeenCalled()
    expect(row(w).text()).toContain('Add a folder to review them.')

    // A folder added to the sidebar takes the sentence away, before any new click.
    folders([OTHER, true])
    await flushPromises()
    expect(row(w).text()).toContain('from example-web')

    // The directory is back: the same click opens the pane, and the row says where it came from.
    gone = []
    await row(w).trigger('click')
    await flushPromises()
    expect(add).toHaveBeenCalledWith(REPO, REPO)
    expect(row(w).text()).toContain('from example-web')
  })

  it('a proposals row opens its pane over the Automations screen too', async () => {
    api.memoryProposalsWaiting = vi.fn(async () => ({
      ok: true,
      data: [{ folder: REPO, alias: 'example-web', count: 2, since: Date.now() }]
    }))
    folders([REPO, true])
    const w = await needsYou()
    useUiStore().openScheduler()
    const add = vi.spyOn(useHelpersStore(), 'addMemoryHelper')

    await w.find('[data-needs-you-memory]').trigger('click')
    await flushPromises()

    expect(useUiStore().activeView).toBeNull()
    expect(add).toHaveBeenCalledWith(REPO, REPO)
  })
})

/** What the check of this slice found (F-S-4). */
describe('when something cannot be read, or changes elsewhere', () => {
  const unreadableLessons = (): void => {
    api.memoryGlobalList.mockImplementation(async () => ({ ok: false, error: 'FAILED' }))
  }

  it('says nothing about lessons it could not read', async () => {
    lane.applied = [applied('a1')]
    unreadableLessons()
    const w = await review()

    expect(w.text()).toContain(en.memoryPane.global.unreadable)
    expect(w.text()).not.toContain(en.memoryPane.review.nothing)
    expect(w.find('[data-testid="memory-fold-shared"]').exists()).toBe(false)
    expect(w.find('[data-testid="memory-fold-applied"]').exists()).toBe(true)
    expect(count(w)).toBe('')
  })

  it('stops saying there is nothing once a later read of the lessons fails', async () => {
    const w = await review()
    expect(w.text()).toContain(en.memoryPane.review.nothing)

    unreadableLessons()
    onGlobal.forEach((cb) => cb())
    await flushPromises()

    expect(w.text()).toContain(en.memoryPane.global.unreadable)
    expect(w.text()).not.toContain(en.memoryPane.review.nothing)
    expect(w.find('[data-testid="memory-fold-shared"]').exists()).toBe(false)
  })

  it('counts what changed while the pane shows another tab', async () => {
    const w = await pane()
    expect(count(w)).toBe('')

    global.pending = [pending('p1')]
    onGlobal.forEach((cb) => cb())
    await flushPromises()
    expect(count(w)).toBe('1')

    lane.parked = [parked('l1')]
    onLane.forEach((cb) => cb())
    await flushPromises()
    expect(count(w)).toBe('2')
  })

  it('says a refused switch also in a linked worktree pane', async () => {
    api.memoryConsolidationSet.mockImplementation(async () => ({ ok: false, enabled: true }))
    const w = await review(LINKED)

    await w.find('[data-act="consolidation-off"]').trigger('click')
    await flushPromises()

    expect(api.memoryConsolidationSet).toHaveBeenCalledWith(REPO, false)
    expect(w.find('[role="alert"]').text()).toBe(en.memoryPane.review.turnFailed)
  })

  it('leaves a lesson with no valid date out of the age, never out of the list', async () => {
    api.memoryProposalsWaiting = vi.fn(async () => ({
      ok: true,
      data: [{ folder: REPO, alias: 'example-web', count: 1, since: Date.now() - 5 * 60_000 }]
    }))
    global.pending = [pending('p1', { proposedAt: '' }), pending('p2', { proposedAt: 'no date' })]
    useLayoutStore().needsYouOpen = true
    const w = mount(SidebarNeedsYou, { global: { plugins: [i18n] }, attachTo: document.body })
    wrappers.push(w)
    await flushPromises()

    expect(w.text()).not.toContain('NaN')
    expect(w.text()).toContain('05m')
    expect(w.find('[data-needs-you-lessons]').text()).toContain('2 lessons')
  })
})
