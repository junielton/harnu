import { describe, it, expect, vi } from 'vitest'
import { unlistedMembers } from '../src/main/gc/worktree-ghosts-core'

/**
 * T24 item 2: a worktree removed outside Harnu (`git worktree remove`, `rm -rf`) left its pinned
 * folder and session rows in the sidebar. The worktree tracker's git listing is the signal; these
 * cover the pure candidate rule and the shell's guards (missing on disk, not shelved, once).
 */

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../src/main/user-projects', () => ({
  isShelvedOnPurpose: async () => false,
  normalizePath: async (p: string) => p,
  removeGhostFoldersUnder: async () => []
}))
vi.mock('../src/main/fleet-model', () => ({ recheckDiskExistence: async () => [] }))

const { reconcileUnlistedWorktrees } = await import('../src/main/gc/worktree-ghosts')
type Deps = Parameters<typeof reconcileUnlistedWorktrees>[0]

describe('unlistedMembers', () => {
  it('keeps a member no listed worktree is or contains', () => {
    expect(unlistedMembers(['/r', '/r-wt', '/r-wt/api', '/old'], ['/r', '/r-wt'])).toEqual(['/old'])
  })

  it('matches by path segment: a sibling with a shared prefix is not inside', () => {
    expect(unlistedMembers(['/r-wt-2'], ['/r', '/r-wt'])).toEqual(['/r-wt-2'])
  })

  it('reports a member once', () => {
    expect(unlistedMembers(['/old', '/old'], ['/r'])).toEqual(['/old'])
  })
})

function deps(over: Partial<Deps> & { missing?: string[]; shelved?: string[] } = {}): Deps & {
  calls: string[]
} {
  const calls: string[] = []
  const missing = new Set(over.missing ?? [])
  const shelved = new Set(over.shelved ?? [])
  return {
    calls,
    canonicalize: async (p) => p,
    existence: async (p) => (missing.has(p) ? 'missing' : 'exists'),
    isShelved: async (p) => shelved.has(p),
    recheck: async (paths) => {
      calls.push(`recheck:${paths.join(',')}`)
    },
    reconcile: async (p) => {
      calls.push(`reconcile:${p}`)
    },
    ...over
  }
}

describe('reconcileUnlistedWorktrees', () => {
  it('tells the model first, then reconciles a member git dropped that is gone from disk', async () => {
    const d = deps({ missing: ['/r-wt'] })
    expect(await reconcileUnlistedWorktrees(d, ['/r', '/r-wt'], ['/r'])).toEqual(['/r-wt'])
    expect(d.calls).toEqual(['recheck:/r-wt', 'reconcile:/r-wt'])
  })

  it('leaves a member that still exists on disk', async () => {
    const d = deps()
    expect(await reconcileUnlistedWorktrees(d, ['/r', '/r-wt'], ['/r'])).toEqual([])
    expect(d.calls).toEqual([])
  })

  it('leaves a member whose existence cannot be told (a hung mount is not proof)', async () => {
    const d = deps({ existence: async () => 'unknown' })
    expect(await reconcileUnlistedWorktrees(d, ['/r-wt'], ['/r'])).toEqual([])
    expect(d.calls).toEqual([])
  })

  it('leaves a shelved worktree: its folder is gone on purpose and restores on demand', async () => {
    const d = deps({ missing: ['/r-wt'], shelved: ['/r-wt'] })
    expect(await reconcileUnlistedWorktrees(d, ['/r', '/r-wt'], ['/r'])).toEqual([])
    expect(d.calls).toEqual([])
  })

  it('leaves a member git still lists (a prunable entry is filtered out by the tracker)', async () => {
    const d = deps({ missing: ['/r-wt'] })
    expect(await reconcileUnlistedWorktrees(d, ['/r', '/r-wt'], ['/r', '/r-wt'])).toEqual([])
  })

  it('handles a removed folder once, and again after it came back and went away again', async () => {
    const missing = new Set(['/r-wt'])
    const d = deps({
      existence: async (p) => (missing.has(p) ? 'missing' : 'exists'),
      handled: new Set()
    })
    await reconcileUnlistedWorktrees(d, ['/r', '/r-wt'], ['/r'])
    await reconcileUnlistedWorktrees(d, ['/r', '/r-wt'], ['/r']) // a replayed listing
    expect(d.calls.filter((c) => c.startsWith('reconcile'))).toHaveLength(1)
    // Re-created: git lists it again.
    missing.delete('/r-wt')
    await reconcileUnlistedWorktrees(d, ['/r', '/r-wt'], ['/r', '/r-wt'])
    // Removed again.
    missing.add('/r-wt')
    await reconcileUnlistedWorktrees(d, ['/r', '/r-wt'], ['/r'])
    expect(d.calls.filter((c) => c.startsWith('reconcile'))).toHaveLength(2)
  })

  it('never throws: a failing reconcile is logged and reported as nothing done', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const d = deps({
      missing: ['/r-wt'],
      recheck: async () => {
        throw new Error('boom')
      }
    })
    await expect(reconcileUnlistedWorktrees(d, ['/r-wt'], ['/r'])).resolves.toEqual([])
    warn.mockRestore()
  })
})
