// Per-run shell deps: who is running (so the journal line says whether the autopilot or the
// operator removed something) and what is protected right now. Pure over its inputs, so the
// stamping and the live-prefs read are unit-tested in tests/gc-actor.test.ts.

import { workerHeldFolders } from '../automations/worker-holds'
import { isInside } from '../containers/containers-core'
import { isProtectedNow } from './autopilot-core'
import { canonicalPathKey } from './bundle-core'
import { resolveRealPaths } from './gc-shell'
import type { GcShellDeps } from './gc-shell'
import type { GcPrefs } from './gc-prefs'

export function withActor(
  base: GcShellDeps,
  actor: 'operator' | 'autopilot',
  prefs: () => GcPrefs
): GcShellDeps {
  return {
    ...base,
    // Only an operator's own click may delete a remote branch (AC-D5); the autopilot never.
    allowRemoteDelete: actor === 'operator',
    // The live prefs, not the flags the bundle was built with: the operator may have pressed
    // Keep or listed a path since the scan, and the reprobe asks this before it does anything.
    isProtectedNow: async (b) => {
      const live = prefs()
      // Real paths of the worktree, its repo and every neverClean entry, read now: an entry
      // added under a symlinked spelling is the same folder, and prefs can change any time.
      // Live workers too (Automations P6): one may have started after the scan, and asleep it
      // has no session for any scan to see.
      const held = workerHeldFolders()
      const paths = [b.item.path, b.item.repoPath, ...live.neverClean, ...held].filter(
        (p): p is string => !!p
      )
      const canonical = await resolveRealPaths(paths, async (p) => {
        const real = await base.realpath(p)
        if (real === null) throw new Error(`cannot resolve ${p}`)
        return real
      })
      // The worktree's own path must resolve: one that does not may be anyone's.
      if (b.item.path && !canonical(b.item.path).resolved) return true
      if (b.item.path) {
        const key = (p: string): string => canonicalPathKey(canonical(p).path, process.platform)
        const own = key(b.item.path)
        if (held.some((folder) => key(folder) === own || isInside(key(folder), own))) return true
      }
      return isProtectedNow(b, live, canonical)
    },
    executor: {
      ...base.executor,
      // The actor lands in the journal line cleanItem writes, which is how an unattended run
      // is told apart from a click.
      appendTombstone: (t) => base.executor.appendTombstone({ ...t, actor })
    }
  }
}
