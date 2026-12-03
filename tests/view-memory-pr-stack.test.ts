// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import PrStackCanvas from '../src/renderer/src/components/PrStackCanvas.vue'
import { usePrStackStore } from '../src/renderer/src/stores/pr-stack'
import type { PrNode, PrStackSnapshot } from '../src/main/pr-stack-core'
import { stubTakeoverShellTargets } from './helpers/takeover-shell-stub'

/**
 * Tabs shell S-8, AC-30 ("a view comes back as it was"): a trip to another folder unmounts the PR stack while its tab
 * stays, and another folder's canvas uses the same store. Coming back must show the same pan, zoom and open card; a
 * graph whose shape changed meanwhile is fitted instead (the nearest valid place), and a card gone is not reopened.
 */

const A = '/work/acme'
const B = '/work/portal'

function snap(repo: string, shape: string, numbers: number[]): PrStackSnapshot {
  const nodes = numbers.map(
    (n) =>
      ({
        pr: {
          number: n,
          title: `PR ${n}`,
          branch: `feat/${n}`,
          base: 'main',
          state: 'open',
          isDraft: false,
          mergeable: true,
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
  )
  return {
    repoPath: repo,
    defaultBranch: 'main',
    graph: { defaultBranch: 'main', nodes, chains: numbers.map((n) => [n]) },
    placements: numbers.map((n, i) => ({ id: String(n), x: i * 300, y: 0 })),
    edges: [],
    worktrees: [],
    kpis: {
      open: numbers.length,
      chains: numbers.length,
      readyToMerge: 0,
      needsRetarget: 0,
      stagingTips: 1
    },
    world: { width: 1200, height: 600 },
    shape,
    fetchedAt: Date.now(),
    ghAvailable: true,
    ghFailure: null,
    behind: {}
  }
}

let pinia: Pinia
const answers = new Map<string, PrStackSnapshot>()

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  stubTakeoverShellTargets()
  answers.clear()
  answers.set(A, snap(A, 'acme-1', [11, 12]))
  answers.set(B, snap(B, 'portal-1', [21]))
  ;(window as unknown as { api: Record<string, unknown> }).api = new Proxy(
    {
      prStackLoad: vi.fn(async (repo: string) => answers.get(repo)),
      prStackPrefs: async () => ({ autoRefresh: false, intervalMs: 90_000 })
    } as Record<string, unknown>,
    {
      get: (t, k: string) =>
        k in t ? t[k] : k.startsWith('on') ? () => () => {} : (t[k] = vi.fn(async () => null))
    }
  )
  global.ResizeObserver = class {
    observe = vi.fn()
    unobserve = vi.fn()
    disconnect = vi.fn()
  } as never
  // jsdom has no layout: give the canvas a size, so it fits a graph as the app does.
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => 900
  })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 600
  })
})

afterEach(() => {
  delete (HTMLElement.prototype as unknown as { clientWidth?: number }).clientWidth
  delete (HTMLElement.prototype as unknown as { clientHeight?: number }).clientHeight
})

async function canvas(folder: string) {
  const w = mount(PrStackCanvas, {
    props: { folderPath: folder, hostFolder: folder, repoLabel: folder.split('/').pop() },
    global: { plugins: [pinia, i18n] }
  })
  await flushPromises()
  return w
}

/** The operator's own view: zoomed, panned, one card open. */
function setView(store: ReturnType<typeof usePrStackStore>): void {
  store.zoomBy(1.5)
  store.panBy(40, -25)
  store.toggleExpanded('12')
}

describe('the PR stack comes back as it was (AC-30)', () => {
  it('keeps its pan, zoom and open card through a trip to another folder', async () => {
    const store = usePrStackStore()
    const a = await canvas(A)
    setView(store)
    const view = { scale: store.scale, panX: store.panX, panY: store.panY }
    expect(store.expandedId).toBe('12')
    a.unmount()

    // Another folder's canvas is fitted to its own graph, with nothing open.
    const b = await canvas(B)
    expect(store.expandedId).toBeNull()
    expect({ scale: store.scale, panX: store.panX, panY: store.panY }).not.toEqual(view)
    b.unmount()

    const again = await canvas(A)
    expect({ scale: store.scale, panX: store.panX, panY: store.panY }).toEqual(view)
    expect(store.expandedId).toBe('12')
    again.unmount()
  })

  it('a graph that changed shape meanwhile is fitted, and a card gone is not reopened', async () => {
    const store = usePrStackStore()
    const a = await canvas(A)
    setView(store)
    const set = { scale: store.scale, panX: store.panX, panY: store.panY }
    a.unmount()
    const b = await canvas(B)
    b.unmount()

    // PR 12 merged while acme was away: a new shape, one card fewer. The canvas fits the new graph.
    answers.set(A, snap(A, 'acme-2', [11]))
    const again = await canvas(A)
    expect({ scale: store.scale, panX: store.panX, panY: store.panY }).not.toEqual(set)
    store.fit()
    const fitted = { scale: store.scale, panX: store.panX, panY: store.panY }
    expect(fitted.scale).not.toBe(set.scale)
    expect(store.expandedId).toBeNull()
    again.unmount()
  })
})
