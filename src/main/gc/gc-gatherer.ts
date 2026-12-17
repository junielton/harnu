/**
 * The gather's persistence, and the agent seam over it (design: workspace-gc §6, §10).
 *
 * `gc-ipc` wires the real I/O in; every decision about what a gather WRITES lives here, with no
 * electron import, so a test can run it with spies.
 *
 *  - {@link Gatherer.gather}: the timer's and the operator's gather. It feeds the Containers
 *    view, caches the result, clears outdated Keep and release marks and prunes the leftovers
 *    file. One at a time.
 *  - {@link Gatherer.peek}: a read-only gather for an agent's `list_cleanup`. It persists
 *    nothing, feeds nothing and caches nothing, so an observe read can never write.
 */

import { applyFailures, pruneFailures } from './autopilot-core'
import type { CycleState } from './gc-cycle'
import { pruneLeftovers, toDirMap, type LeftoverFile } from './gc-leftovers'
import {
  storedPrBinding,
  withOpenerArchived,
  withReleased,
  withoutPrBindings,
  withoutReleased,
  type GcPrefs,
  type ReleasedFrom
} from './gc-prefs'
import { prNotice } from './pr-binding-core'
import { withoutStaleKeeps } from './gc-keep'
import type { GcAgentService } from './gc-service-registry'
import type { GcGathered } from './gc-scan-shell'
import type { GcSnapshot } from './gc-wire'

export interface ArchivedSessions {
  /** Archived: out of the sidebar, until the operator restores them. */
  archived: ReadonlySet<string>
  /** Those of them whose process had not ended yet: the worktree still has an open session. */
  running: ReadonlySet<string>
}

export interface GathererDeps {
  prefs: () => GcPrefs
  /** Replaces the live prefs and writes them. */
  persistPrefs: (next: GcPrefs) => Promise<unknown>
  gatherGc: (
    prefs: GcPrefs,
    now: number,
    remembered: ReadonlyMap<string, readonly string[]>,
    /** Items with a pending failure note: kept in the gather even when their folder is gone. */
    keepGone: ReadonlySet<string>,
    /** False for an agent's read-only gather: nothing under the scan may write a file. */
    persisting: boolean
  ) => Promise<GcGathered>
  state: CycleState
  leftovers: { get: () => LeftoverFile; set: (next: LeftoverFile) => void }
  /**
   * Ids a gather that began at `startedAt` must not clear a Keep for: marks written since it
   * began, and marks still provisional. Absent protects none.
   */
  protectedKeeps?: (startedAt: number) => ReadonlySet<string>
  /** Hands the bundles' buckets to the Containers view. */
  feed: (g: GcGathered) => void
  now: () => number
  /**
   * Archives the idle sessions that opened a merged or closed PR, through the same store and the
   * same refusals as `archive_session`, and waits a moment for their processes to end. Absent:
   * nothing is archived.
   */
  archiveSessions?: (sessionIds: string[]) => Promise<ArchivedSessions>
  /** One Activity line (the operator's history). Absent: nothing is posted. */
  activity?: (n: { folderPath: string; title: string; description: string }) => void
}

export interface Gatherer {
  gather(): Promise<GcGathered>
  /**
   * Marks every gather now in flight as stale: what it read predates a change (a job just
   * removed worktrees). Its answer still goes to the callers that already hold it, but it is
   * neither cached nor fed nor persisted, and a `gather()` asked for from now on starts a new
   * one instead of sharing it.
   */
  invalidate(): void
  /** A gather that STARTS after this call: waits for the one in flight, which may predate it. */
  fresh(): Promise<GcGathered>
  peek(): Promise<GcGathered>
  /** The last persisting gather, or null before the first one. */
  cached(): GcGathered | null
}

export function createGatherer(deps: GathererDeps): Gatherer {
  let cache: GcGathered | null = null
  let gathering: Promise<GcGathered> | null = null
  /** Bumped by `invalidate`; a gather is stale when it began under an older number. */
  let generation = 0
  let queued: Promise<GcGathered> | null = null
  let peeking: Promise<GcGathered> | null = null

  /** The raw gather with the failure overlay on top: a halted item reads Needs review. */
  const read = async (persisting: boolean, isCurrent: () => boolean): Promise<GcGathered> => {
    const now = deps.now()
    // The notes this gather started with: only these may be pruned by what it saw. A note
    // recorded while it ran (a job halted after the trash) belongs to a world it never looked at.
    const startedWith = new Map(deps.state.failures)
    const g = await deps.gatherGc(
      deps.prefs(),
      now,
      toDirMap(deps.leftovers.get()),
      // A refusal changed nothing, so its folder gone since is just gone; a halt keeps the item.
      new Set([...startedWith].filter(([, f]) => f.step !== 'reprobe').map(([id]) => id)),
      persisting
    )
    // Pruning forgets failure notes for bundles it cannot see, so only a persisting gather does,
    // and only one that is still current: a stale gather would delete the note of an item the
    // job halted after that gather read the disk.
    if (persisting && isCurrent()) {
      const pruned = new Map(startedWith)
      pruneFailures(pruned, g.bundles, now)
      for (const id of startedWith.keys()) {
        // Same note still there: a note replaced meanwhile is a newer halt and stays.
        if (!pruned.has(id) && deps.state.failures.get(id) === startedWith.get(id)) {
          deps.state.failures.delete(id)
        }
      }
    }
    return {
      ...g,
      bundles: applyFailures(g.bundles, deps.state.failures, now, new Set(g.goneItemIds))
    }
  }

  /**
   * What the worktrees' PR bindings lead to (clean-worktree-on-pr-merge), from a persisting gather
   * only: archive the idle openers, record the releases as `release_worktree` would, drop the stale
   * bindings, then post one Activity line per release or archive. An archive that did not happen,
   * or whose process has not ended yet, puts its bundle back as it was judged with the session open.
   */
  const actOnPrBindings = async (g: GcGathered): Promise<GcGathered> => {
    const acts = g.prActions
    if (!acts) return g
    let sessions: ArchivedSessions = { archived: new Set(), running: new Set() }
    // A binding replaced or dropped since it was judged (the session opened another PR) archives nobody.
    const standing = acts.archives.filter((a) => storedPrBinding(deps.prefs(), a.binding))
    if (standing.length > 0 && deps.archiveSessions) {
      try {
        sessions = await deps.archiveSessions(standing.map((a) => a.sessionId))
      } catch (err) {
        console.error('[gc] archiving the PR opener failed', err)
      }
    }
    const { archived, running } = sessions
    const undone = new Map(
      acts.archives
        .filter((a) => !archived.has(a.sessionId) || running.has(a.sessionId))
        .map((a) => [a.id, a.before])
    )
    let out = g
    if (undone.size > 0) {
      const now = deps.now()
      const gone = new Set(g.goneItemIds)
      out = {
        ...g,
        bundles: g.bundles.map((b) => {
          const before = undone.get(b.item.id)
          return before ? (applyFailures([before], deps.state.failures, now, gone)[0] ?? b) : b
        })
      }
    }
    let next = deps.prefs()
    for (const r of acts.releases) next = withReleased(next, r.id, r.at, r.from)
    for (const a of standing) {
      if (archived.has(a.sessionId)) next = withOpenerArchived(next, a.binding, deps.now())
    }
    if (acts.staleBindings.length > 0) next = withoutPrBindings(next, acts.staleBindings)
    if (next !== deps.prefs()) await deps.persistPrefs(next)
    const fresh = new Set(acts.releases.map((r) => r.id))
    for (const n of acts.notices) {
      const sessionArchived = n.archivedSessionId !== null && archived.has(n.archivedSessionId)
      if (!fresh.has(n.id) && !sessionArchived) continue
      deps.activity?.({
        folderPath: n.repoPath,
        ...prNotice({ ...n, archivedSessionId: sessionArchived ? n.archivedSessionId : null })
      })
    }
    return out
  }

  /** The generation the gather now in flight began under. */
  let startedUnder = 0

  const self: Gatherer = {
    cached: () => cache,
    fresh: async () => {
      if (gathering) await gathering.catch(() => undefined)
      return self.gather()
    },
    invalidate: () => {
      generation++
    },
    gather: () => {
      // A gather in flight that began before an invalidate must not answer this call: queue a
      // fresh one behind it, shared by every caller that asks in the meantime.
      if (gathering && startedUnder !== generation) {
        queued ??= (async () => {
          try {
            await gathering?.catch(() => undefined)
          } finally {
            queued = null
          }
          return self.gather()
        })()
        return queued
      }
      gathering ??= (async () => {
        const mine = generation
        startedUnder = mine
        try {
          // Which release marks this gather judged: a release made while it ran is a newer
          // mark, and must survive the verdict on the one it replaced (as a Keep does).
          const startedAt = deps.now()
          const judgedReleases = { ...deps.prefs().released }
          let g = await read(true, () => mine === generation)
          // Invalidated while it ran: its callers get the answer, nothing else does.
          if (mine !== generation) return g
          g = await actOnPrBindings(g)
          // A project with no volume left in Docker has nothing to review. Only judged when
          // docker answered: an outage says nothing about what exists.
          if (g.dockerAvailable) {
            const current = deps.leftovers.get()
            const pruned = pruneLeftovers(
              current,
              g.housekeeping.volumes,
              new Set(g.leftoverProjectsAlive ?? [])
            )
            if (Object.keys(pruned.projects).length !== Object.keys(current.projects).length) {
              deps.leftovers.set(pruned)
            }
          }
          cache = g
          deps.feed(g)
          if (g.staleKeeps.length > 0)
            await deps.persistPrefs(
              withoutStaleKeeps(deps.prefs(), g.staleKeeps, deps.protectedKeeps?.(startedAt))
            )
          const staleReleases = g.staleReleases.filter(
            (id) => deps.prefs().released[id] === judgedReleases[id]
          )
          if (staleReleases.length > 0) {
            await deps.persistPrefs(withoutReleased(deps.prefs(), staleReleases))
          }
          return g
        } finally {
          gathering = null
        }
      })()
      return gathering
    },
    peek: () => {
      peeking ??= read(false, () => true).finally(() => {
        peeking = null
      })
      return peeking
    }
  }
  return self
}

export interface AgentServiceDeps {
  gatherer: Gatherer
  snapshotOf: (g: GcGathered) => GcSnapshot
  prefs: () => GcPrefs
  persistPrefs: (next: GcPrefs) => Promise<unknown>
}

/**
 * What an agent may do with the GC: read the current picture and mark a bundle released.
 * Reading serves the last gather; with none yet it takes one read-only gather. Nothing here
 * cleans, keeps or edits settings.
 */
export function createAgentService(deps: AgentServiceDeps): GcAgentService {
  return {
    snapshot: async () => deps.snapshotOf(deps.gatherer.cached() ?? (await deps.gatherer.peek())),
    release: async (bundleId: string, atMs: number, from: ReleasedFrom) => {
      await deps.persistPrefs(withReleased(deps.prefs(), bundleId, atMs, from))
      // The release changes the bucket, so refresh what the Cleanup surface reads.
      void deps.gatherer
        .gather()
        .catch((err) => console.error('[gc] refresh after release failed', err))
    }
  }
}
