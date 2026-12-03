// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { usePrStackStore } from '../src/renderer/src/stores/pr-stack'
import type { PrStackSnapshot } from '../src/main/pr-stack-core'

const A = '/home/u/repo-a'
const B = '/home/u/repo-b'

function snapshotOf(repoPath: string): PrStackSnapshot {
  return {
    repoPath,
    defaultBranch: 'main',
    graph: { defaultBranch: 'main', nodes: [], chains: [] },
    placements: [],
    edges: [],
    worktrees: [],
    kpis: { open: 0, chains: 0, readyToMerge: 0, needsRetarget: 0, stagingTips: 0 },
    world: { width: 0, height: 0 },
    shape: `shape-${repoPath}`,
    fetchedAt: 1_700_000_000_000,
    ghAvailable: true,
    ghFailure: null,
    behind: {}
  }
}

/**
 * Tabs shell S-8: each folder has its own PR stack tab and a folder switch swaps which canvas is mounted, so the
 * one store starts on A, then on B. A read of A that comes back after B's must not paint A's graph on B's canvas.
 */
describe('a late answer of another repo', () => {
  let resolvers: Map<string, (s: PrStackSnapshot) => void>

  beforeEach(() => {
    setActivePinia(createPinia())
    resolvers = new Map()
    vi.stubGlobal(
      'window',
      Object.assign(globalThis.window, {
        api: {
          prStackLoad: vi.fn(
            (repoPath: string) =>
              new Promise<PrStackSnapshot>((resolve) => resolvers.set(repoPath, resolve))
          ),
          prStackPrefs: vi.fn(async () => ({ intervalMs: 60_000 }))
        }
      })
    )
  })

  it('never lands on the canvas of the repo opened after it', async () => {
    const store = usePrStackStore()
    store.start(A)
    store.stop()
    store.start(B)

    resolvers.get(B)!(snapshotOf(B))
    await vi.waitFor(() => expect(store.snapshot?.repoPath).toBe(B))
    resolvers.get(A)!(snapshotOf(A))
    await new Promise((r) => setTimeout(r, 0))

    expect(store.snapshot?.repoPath).toBe(B)
    expect(store.loading).toBe(false)
  })

  it('does not end the loading of the repo opened after it', async () => {
    const store = usePrStackStore()
    store.start(A)
    store.stop()
    store.start(B)

    resolvers.get(A)!(snapshotOf(A))
    await new Promise((r) => setTimeout(r, 0))
    expect(store.snapshot).toBe(null)
    expect(store.loading).toBe(true)
  })
})
