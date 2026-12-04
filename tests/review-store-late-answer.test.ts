// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useReviewStore } from '../src/renderer/src/stores/review'
import type { ReviewSnapshot } from '../src/main/review-ipc'

const A = '/home/u/repo-a'
const B = '/home/u/repo-b'

function snapshotOf(folder: string): ReviewSnapshot {
  return {
    folder,
    files: [],
    viewed: { files: { [`${folder}/file.ts`]: 'viewed' } },
    evidence: { sensitivePaths: [] }
  } as unknown as ReviewSnapshot
}

/**
 * Tabs shell S-8: each folder has its own Review tab and a folder switch mounts the other folder's Review on the
 * one store (the pane resets it on unmount). A diff of the folder left behind that comes back late must not replace
 * the next folder's diff, nor what it marks as read.
 */
describe('a late diff of another folder', () => {
  let resolvers: Map<string, (s: ReviewSnapshot) => void>

  beforeEach(() => {
    setActivePinia(createPinia())
    resolvers = new Map()
    vi.stubGlobal(
      'window',
      Object.assign(globalThis.window, {
        api: {
          reviewLoad: vi.fn(
            ({ folder }: { folder: string }) =>
              new Promise<ReviewSnapshot>((resolve) => resolvers.set(folder, resolve))
          ),
          reviewBlastRadius: vi.fn(async () => ({ globs: [] }))
        }
      })
    )
  })

  it('never replaces the diff of the folder opened after it', async () => {
    const store = useReviewStore()
    const a = store.load(A)
    store.reset()
    const b = store.load(B)

    resolvers.get(B)!(snapshotOf(B))
    await b
    resolvers.get(A)!(snapshotOf(A))
    await a

    expect(store.snapshot?.folder).toBe(B)
    expect(Object.keys(store.viewedFiles)).toEqual([`${B}/file.ts`])
  })

  it('does not end the loading of the folder opened after it', async () => {
    const store = useReviewStore()
    const a = store.load(A)
    store.reset()
    void store.load(B)

    resolvers.get(A)!(snapshotOf(A))
    await a

    expect(store.loading).toBe(true)
    expect(store.snapshot).toBe(null)
  })

  it('writes nothing once the Review it was read for has closed', async () => {
    const store = useReviewStore()
    const a = store.load(A)
    store.reset()

    resolvers.get(A)!(snapshotOf(A))
    await a

    expect(store.snapshot).toBe(null)
  })
})
