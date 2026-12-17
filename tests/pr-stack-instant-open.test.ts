// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { watch } from 'vue'
import { i18n } from '@renderer/i18n'
import en from '../src/renderer/src/i18n/en.json'
import PrStackCanvas from '../src/renderer/src/components/PrStackCanvas.vue'
import { asOfTime } from '../src/renderer/src/components/pr-stack-format'
import { usePrStackStore } from '../src/renderer/src/stores/pr-stack'
import type { PrNode, PrStackSnapshot } from '../src/main/pr-stack-core'
import { stubTakeoverShellTargets } from './helpers/takeover-shell-stub'

/**
 * T83 — the PR stack opens on what is already known, marked with its age, and changes in place when
 * GitHub answers.
 */
const REPO = '/repos/proj'
const NOW = new Date(2026, 11, 17, 11, 0).getTime()
const AT_1042 = new Date(2026, 11, 17, 10, 42).getTime()

function snap(fetchedAt: number, ids: number[], over: Partial<PrStackSnapshot> = {}) {
  const node = (number: number): PrNode =>
    ({
      pr: {
        number,
        title: `Change ${number}`,
        branch: `feat/${number}`,
        base: 'main',
        state: 'OPEN',
        isDraft: false,
        reviewDecision: null,
        ci: 'passing',
        checks: [],
        url: 'u',
        author: 'a',
        updatedAt: null
      },
      baseKind: 'default',
      isStagingTip: true,
      isMergeNext: false
    }) as unknown as PrNode
  return {
    repoPath: REPO,
    defaultBranch: 'main',
    graph: { defaultBranch: 'main', nodes: ids.map(node), chains: ids.map((i) => [i]) },
    placements: ids.map((i, n) => ({ id: String(i), x: n * 300, y: 0 })),
    edges: [],
    worktrees: [],
    kpis: { open: ids.length, chains: 1, readyToMerge: 0, needsRetarget: 0, stagingTips: 1 },
    world: { width: 400, height: 400 },
    shape: ids.join(','),
    fetchedAt,
    ghAvailable: true,
    ghFailure: null,
    behind: {},
    ...over
  } as PrStackSnapshot
}

/** One load the test answers when it wants to. */
let loads: { resolve: (s: PrStackSnapshot) => void; reject: (e: Error) => void }[]
let last: ReturnType<typeof vi.fn>
let load: ReturnType<typeof vi.fn>
const settle = (): Promise<unknown> => flushPromises()

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(NOW)
  localStorage.clear()
  setActivePinia(createPinia())
  stubTakeoverShellTargets()
  global.ResizeObserver = class {
    observe = vi.fn()
    unobserve = vi.fn()
    disconnect = vi.fn()
  } as never
  loads = []
  last = vi.fn(async () => null)
  load = vi.fn(() => new Promise((resolve, reject) => loads.push({ resolve, reject })))
  ;(window as unknown as { api: Record<string, unknown> }).api = {
    prStackLoad: load,
    prStackLast: last,
    prStackPrefs: async () => ({ autoRefresh: true, intervalMs: 90_000 })
  }
})
afterEach(() => vi.useRealTimers())

describe('opening (store)', () => {
  it('paints the last known canvas while the one fresh read runs, then replaces it in place', async () => {
    last.mockResolvedValue(snap(AT_1042, [1, 2]))
    const store = usePrStackStore()
    store.setViewport(800, 600)
    store.start(REPO)
    expect(store.loading).toBe(true)
    await settle()
    expect(store.snapshot?.fetchedAt).toBe(AT_1042)
    expect(store.loading).toBe(false)
    expect(store.refreshing).toBe(true)
    expect(store.awaitingFresh).toBe(true)

    store.zoomBy(2)
    const view = [store.scale, store.panX, store.panY]
    loads[0].resolve(snap(NOW, [1, 2]))
    await settle()
    expect(store.snapshot?.fetchedAt).toBe(NOW)
    expect(store.awaitingFresh).toBe(false)
    expect(store.refreshing).toBe(false)
    expect([store.scale, store.panX, store.panY]).toEqual(view)
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('still loads when nothing is known, and when that question fails', async () => {
    for (const answer of [async () => null, () => Promise.reject(new Error('x'))]) {
      setActivePinia(createPinia())
      last.mockImplementation(answer)
      const store = usePrStackStore()
      store.start(REPO)
      await settle()
      expect(store.loading).toBe(true)
      expect(store.error).toBeNull()
      loads.at(-1)!.resolve(snap(NOW, [1]))
      await settle()
      expect(store.snapshot?.fetchedAt).toBe(NOW)
      store.stop()
    }
  })

  it('never puts the known canvas over the fresh one, nor on another repo', async () => {
    const answers: ((s: PrStackSnapshot) => void)[] = []
    last.mockImplementation(() => new Promise((r) => answers.push(r)))
    const store = usePrStackStore()
    store.start(REPO)
    loads[0].resolve(snap(NOW, [1]))
    await settle()
    answers[0](snap(AT_1042, [9]))
    await settle()
    expect(store.snapshot?.fetchedAt).toBe(NOW)
    expect(store.awaitingFresh).toBe(false)

    store.start('/repos/other')
    store.start('/repos/third')
    answers[1](snap(AT_1042, [9], { repoPath: '/repos/other' }))
    await settle()
    expect(store.snapshot).toBeNull()
  })

  it('a failed fresh read keeps the known canvas, its age and the reason', async () => {
    last.mockResolvedValue(snap(AT_1042, [1]))
    const store = usePrStackStore()
    store.start(REPO)
    await settle()
    loads[0].resolve(snap(NOW, [], { ghFailure: 'timeout' }))
    await settle()
    expect(store.snapshot?.fetchedAt).toBe(AT_1042)
    expect(store.awaitingFresh).toBe(true)
    expect(store.refreshFailure).toBe('timeout')
  })

  it('keeps the moved cards a saved list does not hold', async () => {
    localStorage.setItem(
      'om2tab.prStack.overrides',
      JSON.stringify({ [REPO]: { '7': { x: 5, y: 5 }, '99': { x: 1, y: 1 } } })
    )
    last.mockResolvedValue(snap(AT_1042, [1]))
    const store = usePrStackStore()
    store.start(REPO)
    await settle()
    loads[0].resolve(snap(NOW, [1, 7]))
    await settle()
    expect(Object.keys(store.overrides)).toEqual(['7'])
  })

  it('brings back the view it was left in once the fresh graph has its shape', async () => {
    last.mockResolvedValue(snap(AT_1042, [1])) // a PR was opened since this list was saved
    const store = usePrStackStore()
    store.setViewport(800, 600)
    const view = { repo: REPO, shape: '1,2', scale: 0.7, panX: 11, panY: 22 }
    store.start(REPO, [], { ...view, expandedId: '2', trayOpen: false })
    await settle()
    loads[0].resolve(snap(NOW, [1, 2]))
    await settle()
    expect([store.scale, store.panX, store.panY, store.expandedId]).toEqual([0.7, 11, 22, '2'])
  })

  it('lets the view memory keep a zoom made during the wait, once the fresh canvas lands', async () => {
    last.mockResolvedValue(snap(AT_1042, [1]))
    const store = usePrStackStore()
    store.setViewport(800, 600)
    const kept: number[] = []
    // As the canvas does: in step with the store, and not while a view still waits for its graph.
    watch(
      () => [store.snapshot, store.scale],
      () => void (store.viewPending() || kept.push(store.scale)),
      { flush: 'sync' }
    )
    const gone = { repo: REPO, shape: '1,2,3', scale: 0.7, panX: 11, panY: 22 }
    store.start(REPO, [], { ...gone, expandedId: null, trayOpen: false })
    await settle()
    store.zoomBy(0.5)
    const zoomed = store.scale
    expect(kept).toEqual([])
    loads[0].resolve(snap(NOW, [1]))
    await settle()
    expect(kept.at(-1)).toBe(zoomed)
  })

  it('a PR link waits for the fresh read instead of trusting the known canvas', async () => {
    last.mockResolvedValue(snap(AT_1042, [1]))
    const store = usePrStackStore()
    store.setViewport(800, 600)
    store.focusPr(2, REPO)
    store.start(REPO)
    await settle()
    expect(store.pendingFocus).toBe(2)
    expect(store.holdsOpenPr(REPO, 1)).toBe(false)
    loads[0].resolve(snap(NOW, [1, 2]))
    await settle()
    expect(store.highlightedId).toBe('2')
    expect(store.holdsOpenPr(REPO, 1)).toBe(true)
  })

  it('a tab shown again takes a newer known read, and keeps its own canvas over an older one', async () => {
    const store = usePrStackStore()
    store.start(REPO)
    loads[0].resolve(snap(AT_1042, [1]))
    await settle()
    store.stop()
    vi.setSystemTime(NOW + 3_600_000)
    last.mockResolvedValue(snap(NOW, [1, 2]))
    store.start(REPO)
    await settle()
    expect(store.snapshot?.fetchedAt).toBe(NOW)
    expect(store.awaitingFresh).toBe(true)
    store.stop()

    last.mockResolvedValue(snap(AT_1042, [3]))
    store.start(REPO)
    await settle()
    expect(store.snapshot?.fetchedAt).toBe(NOW)
  })
})

describe('Refresh and the interval (store)', () => {
  it('Refresh keeps the cards it has and asks for nothing but the fresh read', async () => {
    const store = usePrStackStore()
    store.start(REPO)
    loads[0].resolve(snap(AT_1042, [1]))
    await settle()
    last.mockClear()
    void store.load(REPO)
    expect(store.refreshing).toBe(true)
    expect(store.loading).toBe(false)
    expect(store.snapshot?.fetchedAt).toBe(AT_1042)
    expect(last).not.toHaveBeenCalled()
  })

  it('never goes back to an older canvas while the budget pauses the interval', async () => {
    last.mockResolvedValue(snap(AT_1042, [1, 2]))
    const store = usePrStackStore()
    store.start(REPO)
    await settle()
    loads[0].resolve(snap(NOW, [], { ghFailure: 'rateLimit' }))
    await settle()
    // Main hands back the last canvas it served, from before the read on screen.
    void store.load(REPO, [], { background: true })
    loads[1].resolve(snap(AT_1042 - 3_600_000, [1]))
    await settle()
    expect(store.snapshot?.fetchedAt).toBe(AT_1042)
    expect(store.refreshing).toBe(false)
  })
})

describe('the age on the canvas', () => {
  let wrapper: VueWrapper
  const open = async (): Promise<VueWrapper> => {
    wrapper = mount(PrStackCanvas, {
      props: { folderPath: REPO, repoLabel: 'proj' },
      global: { plugins: [i18n] }
    })
    await settle()
    return wrapper
  }
  const button = (): ReturnType<VueWrapper['find']> =>
    wrapper.find('button[aria-label="Refresh from GitHub"]')
  afterEach(() => wrapper.unmount())

  it('reads "as of 10:42" with the cards until GitHub answers, then the age of the fresh read', async () => {
    last.mockResolvedValue(snap(AT_1042, [1]))
    await open()
    expect(wrapper.text()).toContain('Change 1')
    expect(button().text()).toBe('as of 10:42')
    expect(button().attributes('aria-busy')).toBe('true')

    loads[0].resolve(snap(NOW, [1, 2]))
    await settle()
    expect(wrapper.text()).toContain('Change 2')
    expect(button().text()).toBe('now')
    expect(button().attributes('aria-busy')).toBe('false')
  })

  it('a known list with no pull requests says so with its age, not a blank canvas', async () => {
    last.mockResolvedValue(snap(AT_1042, []))
    await open()
    expect(wrapper.text()).toContain(en.prStack.emptyState)
    expect(button().text()).toBe('as of 10:42')
  })

  it('keeps the age when the fresh read fails, and says why', async () => {
    last.mockResolvedValue(snap(AT_1042, [1]))
    await open()
    loads[0].resolve(snap(NOW, [], { ghFailure: 'timeout' }))
    await settle()
    expect(wrapper.text()).toContain('Change 1')
    const stale = wrapper.get('[data-dsqa="pr-stack-refresh--stale"]')
    expect(stale.text()).toBe('as of 10:42')
  })

  it('names the day when the list is not from today', () => {
    expect(asOfTime(AT_1042, NOW, 'en')).toBe('10:42')
    expect(asOfTime(AT_1042 - 86_400_000, NOW, 'en')).toBe('Dec 16, 10:42')
    expect(asOfTime(AT_1042 - 86_400_000, NOW, 'pt-BR')).toMatch(/16 de dez\.?, 10:42/)
  })
})
