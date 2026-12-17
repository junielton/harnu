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

const { reconcileUnlistedWorktrees, createWorktreeGhostReconciler } =
  await import('../src/main/gc/worktree-ghosts')
type Deps = Parameters<typeof reconcileUnlistedWorktrees>[0]

describe('unlistedMembers', () => {
  it('keeps a member no listed worktree is or contains', () => {
    expect(unlistedMembers(['/r', '/r-wt', '/r-wt/api', '/old'], ['/r', '/r-wt'])).toEqual(['/old'])
  })

  it('matches by path segment: a sibling with a shared prefix is not inside', () => {
    expect(unlistedMembers(['/r-wt-2'], ['/r', '/r-wt'])).toEqual(['/r-wt-2'])
  })

  it('lets the main worktree cover only itself for a folder git listed as a worktree before', () => {
    expect(
      unlistedMembers(['/r', '/r/.wt/a', '/r/.wt/b/api'], ['/r', '/r/.wt/b'], '/r', ['/r/.wt/a'])
    ).toEqual(['/r/.wt/a'])
  })

  it('treats a folder under .claude/worktrees of the main checkout as a worktree', () => {
    expect(unlistedMembers(['/r', '/r/.claude/worktrees/a/api'], ['/r'], '/r')).toEqual([
      '/r/.claude/worktrees/a/api'
    ])
  })

  it('keeps a plain subfolder of the main checkout: a branch switch can delete it, git never listed it', () => {
    expect(unlistedMembers(['/r', '/r/api'], ['/r'], '/r', ['/r', '/r/.wt/x'])).toEqual([])
  })

  it('keeps a sibling worktree outside the main checkout a candidate', () => {
    expect(unlistedMembers(['/r', '/r-wt', '/r/api'], ['/r'], '/r')).toEqual(['/r-wt'])
  })

  it('ignores a known worktree that is not inside the main checkout (a repo nested in another)', () => {
    // The outer repo's main `/a` is a known path too, and `/a/inner/api` lies inside it.
    expect(
      unlistedMembers(['/a/inner', '/a/inner/api'], ['/a/inner'], '/a/inner', ['/a', '/a/inner'])
    ).toEqual([])
  })

  it('lets a common-dir main (a submodule, a bare repo) cover nothing and offer only known worktrees', () => {
    const main = '/s/.git/modules/lib'
    expect(
      unlistedMembers(['/s/lib', '/s/lib/api', '/lib-wt'], [main], main, [main, '/lib-wt'], true)
    ).toEqual(['/lib-wt'])
  })

  it('reports a member once', () => {
    expect(unlistedMembers(['/old', '/old'], ['/r'])).toEqual(['/old'])
  })
})

function deps(
  over: Partial<Deps> & { missing?: string[]; shelved?: string[]; live?: string[] } = {}
): Deps & {
  calls: string[]
} {
  const calls: string[] = []
  const missing = new Set(over.missing ?? [])
  const shelved = new Set(over.shelved ?? [])
  const live = over.live ?? []
  const isMissing = (p: string): boolean =>
    [...missing].some((m) => p === m || p.startsWith(m + '/'))
  return {
    calls,
    canonicalize: async (p) => p,
    existence: async (p) => (isMissing(p) ? 'missing' : 'exists'),
    parentReadable: async (p) => !isMissing(p.slice(0, p.lastIndexOf('/')) || '/'),
    isLive: async (p) => live.some((l) => l === p || l.startsWith(p + '/')),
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

  it('leaves a member git still lists', async () => {
    const d = deps({ missing: ['/r-wt'] })
    expect(await reconcileUnlistedWorktrees(d, ['/r', '/r-wt'], ['/r', '/r-wt'])).toEqual([])
  })

  it('leaves a prunable worktree on an unmounted disk: the tracker drops it, but its parent is gone too', async () => {
    // Git marks it prunable and the tracker leaves it out of the listing, so only the missing
    // parent directory tells an unmounted drive from a removed worktree.
    const d = deps({ missing: ['/Volumes/ext'] })
    expect(await reconcileUnlistedWorktrees(d, ['/r', '/Volumes/ext/r-wt'], ['/r'])).toEqual([])
    expect(d.calls).toEqual([])
  })

  it('reconciles a folder inside a removed worktree along with it', async () => {
    const d = deps({ missing: ['/r/.wt/a'], knownWorktrees: new Set() })
    // A first listing that still held it, then the one without it.
    await reconcileUnlistedWorktrees(
      d,
      ['/r', '/r/.wt/a', '/r/.wt/a/api'],
      ['/r', '/r/.wt/a'],
      '/r'
    )
    expect(
      await reconcileUnlistedWorktrees(d, ['/r', '/r/.wt/a', '/r/.wt/a/api'], ['/r'], '/r')
    ).toEqual(['/r/.wt/a', '/r/.wt/a/api'])
  })

  it('leaves a pinned plain subfolder of the main checkout that a branch switch deleted', async () => {
    const d = deps({ missing: ['/r/api'] })
    await reconcileUnlistedWorktrees(d, ['/r', '/r/api'], ['/r'], '/r')
    expect(d.calls).toEqual([])
  })

  it('skips a folder a session still runs in, and retries it on a later listing', async () => {
    const live = ['/r-wt/api']
    const d = deps({ missing: ['/r-wt'], handled: new Set() })
    d.isLive = async (p) => live.some((l) => l === p || l.startsWith(p + '/'))
    expect(await reconcileUnlistedWorktrees(d, ['/r', '/r-wt'], ['/r'])).toEqual([])
    expect(d.calls).toEqual([])
    live.length = 0
    expect(await reconcileUnlistedWorktrees(d, ['/r', '/r-wt'], ['/r'])).toEqual(['/r-wt'])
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

describe('repos nested in one another', () => {
  it('keeps a pinned subfolder of a nested repo that a branch switch deleted', async () => {
    // Outer repo at /a, its own repo at /a/inner: the outer listing must not make /a/inner/api a
    // former worktree of the inner one.
    const d = deps({ missing: ['/a/inner/api'], handled: new Set(), knownWorktrees: new Set() })
    const ghosts = createWorktreeGhostReconciler(d)
    await ghosts.onListing('/a/.git', ['/a'], ['/a'], '/a')
    expect(
      await ghosts.onListing(
        '/a/inner/.git',
        ['/a/inner', '/a/inner/api'],
        ['/a/inner'],
        '/a/inner'
      )
    ).toEqual([])
    expect(d.calls).toEqual([])
  })

  it('keeps a pinned subfolder of a submodule, whose listed main is the common dir', async () => {
    const main = '/s/.git/modules/lib'
    const d = deps({
      missing: ['/s/lib/api', '/lib-wt'],
      handled: new Set(),
      knownWorktrees: new Set()
    })
    const ghosts = createWorktreeGhostReconciler(d)
    await ghosts.onListing('/s/.git', ['/s'], ['/s'], '/s')
    await ghosts.onListing(main, ['/s/lib', '/s/lib/api', '/lib-wt'], [main, '/lib-wt'], main)
    // The submodule's linked worktree goes away; the branch switch deletes /s/lib/api too.
    expect(await ghosts.onListing(main, ['/s/lib', '/s/lib/api', '/lib-wt'], [main], main)).toEqual(
      ['/lib-wt']
    )
    expect(d.calls.filter((c) => c.includes('/s/lib/api'))).toEqual([])
  })
})
