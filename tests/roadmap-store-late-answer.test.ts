// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useRoadmapStore } from '../src/renderer/src/stores/roadmap'

const A = '/home/u/repo-a'
const B = '/home/u/repo-b'

type Load = { repoKey: string; cards: Array<{ slug: string }> }

/**
 * Tabs shell S-8: each folder has its own board tab and a folder switch mounts the other folder's board on the one
 * store. A scan of the folder left behind that comes back late must not replace the next folder's cards.
 */
describe('a late scan of another folder', () => {
  let resolvers: Map<string, (r: Load) => void>

  beforeEach(() => {
    setActivePinia(createPinia())
    resolvers = new Map()
    vi.stubGlobal(
      'window',
      Object.assign(globalThis.window, {
        api: {
          roadmapLoad: vi.fn(
            (path: string) => new Promise<Load>((resolve) => resolvers.set(path, resolve))
          )
        }
      })
    )
  })

  it('never replaces the cards of the folder opened after it', async () => {
    const store = useRoadmapStore()
    const a = store.open(A)
    const b = store.open(B)

    resolvers.get(B)!({ repoKey: 'repo-b', cards: [{ slug: 'b-card' }] })
    await b
    resolvers.get(A)!({ repoKey: 'repo-a', cards: [{ slug: 'a-card' }] })
    await a

    expect(store.folderPath).toBe(B)
    expect(store.repoKey).toBe('repo-b')
    expect(store.cards.map((c) => c.slug)).toEqual(['b-card'])
  })

  it('does not end the loading of the folder opened after it', async () => {
    const store = useRoadmapStore()
    const a = store.open(A)
    void store.open(B)

    resolvers.get(A)!({ repoKey: 'repo-a', cards: [{ slug: 'a-card' }] })
    await a

    expect(store.loading).toBe(true)
    expect(store.cards).toEqual([])
  })
})
