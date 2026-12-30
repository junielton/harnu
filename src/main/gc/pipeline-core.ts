// Pure cleanup pipeline for one worktree bundle (design: workspace-gc §4, absorbs T321).
// Every side effect is an injected op, so the ordering and halt-on-failure rules are
// unit-tested in tests/gc-pipeline-core.test.ts without touching docker, git or disk.

import { canonicalPathKey, type WorktreeBundle } from './bundle-core'
import type { RemoteDeleteOutcome } from './gc-remote-delete'

export type GcStep =
  | 'reprobe'
  | 'stop-stack'
  | 'rm-containers'
  | 'rm-volumes'
  | 'archive'
  | 'drop-deps'
  | 'trash'
  | 'prune'
  | 'branch-delete'
  | 'detach'

export interface GcOps {
  /** Re-reads the facts the bucket was decided on; any drift since the scan refuses the clean. */
  reprobe(b: WorktreeBundle): Promise<{ ok: true } | { ok: false; reason: string }>
  stopStacks(ids: string[]): Promise<void>
  removeContainers(ids: string[]): Promise<void>
  /**
   * Re-lists who mounts each volume first: one a remaining container still mounts is
   * skipped, not removed, and reported so the operator sees what was left behind.
   */
  removeVolumes(names: string[]): Promise<void | { skipped: SkippedVolume[] }>
  /** Resolves to the bytes freed. */
  dropDeps(b: WorktreeBundle): Promise<number>
  /**
   * Re-reads presence, HEAD and the stacks touching the worktree, right before drop-deps and
   * again right before `cleanGit`: the docker steps and drop-deps take time, and a session
   * opened (in any subfolder), a commit made or a stack started meanwhile must stop the
   * removal of the deps, the archive and the trash. Any stack still touching the worktree
   * refuses, a scanned one included: by then the run removed every stack it may remove.
   */
  recheck(b: WorktreeBundle): Promise<{ ok: true } | { ok: false; reason: string }>
  /**
   * archive → trash → prune → branch-delete → (remote delete) → detach. The remote branch is only
   * deleted when `opts.deleteRemote` is set, which only an operator's manual clean ever does; its
   * outcome comes back instead of failing the clean (AC-D5).
   * May answer the bytes the folder held when it went to the OS trash; without an answer the
   * pipeline estimates them from the scan.
   */
  cleanGit(b: WorktreeBundle, opts?: CleanGitOptions): Promise<void | CleanGitOutcome>
}

export interface CleanGitOptions {
  deleteRemote?: boolean
}

export interface CleanGitOutcome {
  remoteDelete?: RemoteDeleteOutcome
  trashedBytes?: number
}

/** A volume the run left in place because a container still mounted it at execution time. */
export interface SkippedVolume {
  name: string
  reason: 'volume-in-use'
}

export interface GcItemResult {
  id: string
  ok: boolean
  haltedAt: GcStep | null
  error?: string
  /** Bytes actually deleted from disk: the dependency folders. Docker volumes count here too. */
  freedBytes: number
  /**
   * Bytes the checkout held when it moved to the OS trash. They are still on disk until the
   * trash is emptied, so they are never part of `freedBytes`. Absent on a result that trashed
   * nothing, and on a manual volume removal.
   */
  trashedBytes?: number
  /** Present only when non-empty, on success and on a later failure alike. */
  skippedVolumes?: SkippedVolume[]
  /** Present only when the operator asked for the remote branch to go too: what happened to it. */
  remoteDelete?: RemoteDeleteOutcome
}

/**
 * `cleanGit` wraps a monolithic executor, so a failure inside it would otherwise be
 * attributable only to "git". Throwing this names the exact step that failed.
 */
export class GcStepError extends Error {
  constructor(
    readonly step: GcStep,
    message: string,
    /**
     * What had already gone to the trash when the step failed: a halt after the trash (prune,
     * branch-delete) leaves the folder there, and the report must still say so.
     */
    readonly detail: { trashedBytes?: number } = {}
  ) {
    super(message)
    this.name = 'GcStepError'
  }
}

/** A byte count an op reported: finite and not negative, or nothing. */
const validBytes = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** The error of a probe that threw or answered in a shape no op is allowed to (delta 6, F3). */
const PROBE_FAILED = 'probe-failed'

/** A reprobe or recheck answer: `ok` must be a real boolean, never just truthy. */
const isProbeAnswer = (r: unknown): r is { ok: boolean; reason?: unknown } =>
  typeof r === 'object' && r !== null && typeof (r as { ok?: unknown }).ok === 'boolean'

const isStringList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((s) => typeof s === 'string')

/**
 * The fields runBundle reads before and between the ops. A stale, hand-built or corrupt
 * bundle missing one is refused up front instead of throwing halfway through a run.
 */
function wellFormed(b: unknown): b is WorktreeBundle {
  if (typeof b !== 'object' || b === null) return false
  const x = b as Partial<WorktreeBundle>
  return (
    typeof x.item === 'object' &&
    x.item !== null &&
    typeof x.item.id === 'string' &&
    isStringList(x.stackIds) &&
    isStringList(x.sharedStackIds) &&
    isStringList(x.ownedVolumes)
  )
}

/** removeVolumes answers nothing, or the volumes it skipped; anything else is unexpected. */
function skippedOf(r: unknown): SkippedVolume[] {
  if (r === undefined || r === null) return []
  const list = typeof r === 'object' ? (r as { skipped?: unknown }).skipped : undefined
  if (
    Array.isArray(list) &&
    list.every(
      (v) =>
        typeof v === 'object' &&
        v !== null &&
        typeof (v as SkippedVolume).name === 'string' &&
        (v as SkippedVolume).reason === 'volume-in-use'
    )
  ) {
    return list as SkippedVolume[]
  }
  throw new Error('removeVolumes answered an unexpected result')
}

export interface GcRunOptions {
  /** Also delete the branch on the remote. Set only by an operator's manual clean, never by the autopilot. */
  deleteRemote?: boolean
  removeVolumes: boolean
  /** The operator explicitly chose to clean `review` bundles too. Never set by default. */
  confirmReview?: boolean
}

/**
 * The main checkout told by its path rather than by the flag the scan set: a hand-built or
 * stale bundle can carry `isMainCheckout: false` for the repo's own folder.
 */
export function isMainCheckoutByPath(b: WorktreeBundle): boolean {
  const path = b.item.path
  if (!path) return false
  return (
    canonicalPathKey(path, process.platform) === canonicalPathKey(b.item.repoPath, process.platform)
  )
}

/**
 * Only a proven ready bundle runs, or a `review` bundle the operator explicitly confirmed. A
 * protection flag refuses whatever the bucket says, since a stale or hand-built bundle can
 * carry a ready bucket next to a flag set after the scan.
 *
 * A shared stack refuses even a confirmed `review`: the pipeline stops only the exclusive
 * stacks, so the folder would be trashed under a foreign stack that still runs from it.
 * Returns the refusal, or null when the bundle may run.
 */
export function refusalOf(b: WorktreeBundle, opts: GcRunOptions): string | null {
  if (b.isMainCheckout || b.neverClean || b.workerHold || b.keep || isMainCheckoutByPath(b)) {
    return 'not-ready'
  }
  // A shared stack a guided action is stopping is the cause being fixed, not a second refusal.
  const stopping = new Set(b.assume?.stoppedStacks ?? [])
  if (b.sharedStackIds.some((id) => !stopping.has(id))) return 'shared-stack'
  // A nested worktree refuses even a confirmed `review` (delta 6, F1). The reprobe sees this
  // repo's `git worktree list` and, since delta 7, every `.git` on disk inside the worktree,
  // but a nested folder known only as a known folder (no `.git` of its own) passes both. A
  // list that is missing or not a list cannot show there is none: the probe did not answer
  // (`check-failed`), which refuses just the same but is not "something lives inside".
  if (!Array.isArray(b.nestedWorktrees)) return 'check-failed'
  if (b.nestedWorktrees.length > 0) return 'nested-worktree'
  // So does a foreign checkout the scan found (delta 7), whatever the operator confirmed.
  if (!Array.isArray(b.foreignCheckouts)) return 'check-failed'
  if (b.foreignCheckouts.length > 0) return 'nested-worktree'
  const runs = b.bucket === 'ready' || (opts.confirmReview === true && b.bucket === 'review')
  return runs ? null : 'not-ready'
}

/**
 * Clean one bundle in a fixed order: reprobe, stop stacks, remove containers, remove
 * volumes, recheck, drop deps, recheck, then the git side. The order is what makes it safe: nothing
 * under the checkout is touched until the stack running from it is gone, and nothing is
 * removed at all unless the reprobe still agrees with the scan.
 *
 * Anything but a proven ready bundle (or a confirmed `review`), and anything with a shared stack,
 * is refused before any op runs.
 * The first failing step halts this bundle; later steps never run. Never rejects: a throw or
 * an unexpected answer from any op, or a malformed bundle, halts this item and nothing else
 * (delta 6, F3), so `runBatch` always reaches the items after it.
 */
export async function runBundle(
  b: WorktreeBundle,
  ops: GcOps,
  opts: GcRunOptions
): Promise<GcItemResult> {
  // Where the run is, so a throw nobody expected still reports the step it happened in and
  // the bytes already freed, never "nothing was touched" after the docker steps ran.
  const progress: Progress = { step: 'reprobe', freedBytes: 0, trashedBytes: 0 }
  try {
    return await runChecked(b, ops, opts, progress)
  } catch {
    const id = (b as Partial<WorktreeBundle> | null | undefined)?.item?.id
    return {
      id: typeof id === 'string' ? id : 'unknown',
      ok: false,
      haltedAt: progress.step,
      error: PROBE_FAILED,
      freedBytes: progress.freedBytes,
      ...trashedOf(progress.trashedBytes)
    }
  }
}

interface Progress {
  step: GcStep
  freedBytes: number
  trashedBytes: number
}

/** The optional field, present only when something went to the trash. */
const trashedOf = (bytes: number): Pick<GcItemResult, 'trashedBytes'> =>
  bytes > 0 ? { trashedBytes: bytes } : {}

async function runChecked(
  b: WorktreeBundle,
  ops: GcOps,
  opts: GcRunOptions,
  progress: Progress
): Promise<GcItemResult> {
  // Throws on a malformed bundle, which runBundle reports as probe-failed at the reprobe.
  if (!wellFormed(b)) throw new TypeError('malformed bundle')
  const refused = refusalOf(b, opts)
  if (refused) {
    return { id: b.item.id, ok: false, haltedAt: 'reprobe', error: refused, freedBytes: 0 }
  }
  let freedBytes = 0
  let trashedBytes = 0
  let skippedVolumes: SkippedVolume[] = []
  const skipped = (): Pick<GcItemResult, 'skippedVolumes'> =>
    skippedVolumes.length > 0 ? { skippedVolumes } : {}
  const fail = (haltedAt: GcStep, error: string): GcItemResult => ({
    id: b.item.id,
    ok: false,
    haltedAt,
    error,
    freedBytes,
    ...trashedOf(trashedBytes),
    ...skipped()
  })
  /** Runs one step; returns the failure when it throws, null otherwise. */
  const step = async (name: GcStep, fn: () => Promise<void>): Promise<GcItemResult | null> => {
    progress.step = name
    try {
      await fn()
      return null
    } catch (err) {
      return fail(name, messageOf(err))
    }
  }

  let probe: unknown
  try {
    probe = await ops.reprobe(b)
  } catch (err) {
    return fail('reprobe', messageOf(err))
  }
  // Only a real `ok: true` is a green light; any other shape is a probe that did not answer.
  if (!isProbeAnswer(probe)) return fail('reprobe', PROBE_FAILED)
  if (probe.ok !== true) {
    return fail('reprobe', typeof probe.reason === 'string' ? probe.reason : PROBE_FAILED)
  }

  let halted: GcItemResult | null
  if (b.stackIds.length > 0) {
    halted = await step('stop-stack', () => ops.stopStacks(b.stackIds))
    if (halted) return halted
    halted = await step('rm-containers', () => ops.removeContainers(b.stackIds))
    if (halted) return halted
    if (opts.removeVolumes && b.ownedVolumes.length > 0) {
      halted = await step('rm-volumes', async () => {
        skippedVolumes = skippedOf(await ops.removeVolumes(b.ownedVolumes))
      })
      if (halted) return halted
    }
  }

  // The docker steps take time: a session that opened meanwhile, in the worktree or any
  // folder under it, must keep its deps. dehydrateItem's own live check matches the exact
  // folder only, so the full recheck runs first.
  progress.step = 'drop-deps'
  const beforeDeps = await rechecked(ops, b)
  if (beforeDeps) return fail('drop-deps', beforeDeps)

  // Accepted spec §4 deviation: cleanItem is one call, and its archive skips the ignored dirs.
  halted = await step('drop-deps', async () => {
    const bytes: unknown = await ops.dropDeps(b)
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
      throw new Error('dropDeps answered an unexpected result')
    }
    freedBytes = bytes
    progress.freedBytes = bytes
  })
  if (halted) return halted

  // The deps are already gone, so their bytes stay counted whatever the recheck says.
  progress.step = 'archive'
  const beforeGit = await rechecked(ops, b)
  if (beforeGit) return fail('archive', beforeGit)

  // The checkout is moved to the OS trash, not deleted: its bytes are reported apart from what the
  // deps freed. The executor's own measurement wins; without one the scan's disk size, less the
  // deps just dropped, stands in for it.
  const estimate = Math.max(0, (b.item.diskBytes ?? 0) - freedBytes)
  let remoteDelete: RemoteDeleteOutcome | undefined
  try {
    const out = await ops.cleanGit(
      b,
      opts.deleteRemote === true ? { deleteRemote: true } : undefined
    )
    const answer = out && typeof out === 'object' ? out : undefined
    if (answer?.remoteDelete) remoteDelete = answer.remoteDelete
    const reported = (answer as { trashedBytes?: unknown } | undefined)?.trashedBytes
    trashedBytes = validBytes(reported) ? reported : estimate
    progress.trashedBytes = trashedBytes
  } catch (err) {
    // The deps are already gone, so their bytes stay counted; so are the bytes of a folder that
    // reached the trash before the step failed.
    if (err instanceof GcStepError && validBytes(err.detail.trashedBytes)) {
      trashedBytes = err.detail.trashedBytes
    }
    return fail(err instanceof GcStepError ? err.step : 'archive', messageOf(err))
  }
  return {
    id: b.item.id,
    ok: true,
    haltedAt: null,
    freedBytes,
    trashedBytes,
    ...skipped(),
    ...(remoteDelete ? { remoteDelete } : {})
  }
}

/** The one refusal a recheck may name itself: the operator's confirmed work changed mid-run. */
export const WORK_CHANGED = 'work-changed-since-confirm'

/**
 * Null only for a recheck that answered a real `ok: true`. One that throws, or answers in any
 * other shape, cannot show nothing changed, so it is not a green light: the error is
 * `changed-mid-run`, or `work-changed-since-confirm` when the recheck says the uncommitted
 * work moved (the force path's own check).
 */
async function rechecked(ops: GcOps, b: WorktreeBundle): Promise<string | null> {
  try {
    const r: unknown = await ops.recheck(b)
    if (isProbeAnswer(r) && r.ok === true) return null
    return isProbeAnswer(r) && r.reason === WORK_CHANGED ? WORK_CHANGED : 'changed-mid-run'
  } catch {
    return 'changed-mid-run'
  }
}

/** Observers for a batch in flight: progress streams from these, the batch itself is unchanged. */
export interface BatchHooks {
  onStart?(b: WorktreeBundle): void
  onItem?(result: GcItemResult, b: WorktreeBundle): void
}

/** Sequential on purpose: docker and git are shared resources, and one failure never stops the rest. */
export async function runBatch(
  bs: WorktreeBundle[],
  ops: GcOps,
  opts: GcRunOptions,
  hooks: BatchHooks = {}
): Promise<GcItemResult[]> {
  const results: GcItemResult[] = []
  for (const b of bs) {
    hooks.onStart?.(b)
    // runBundle never rejects; this guard keeps one bad item from aborting the rest even so.
    let result: GcItemResult
    try {
      result = await runBundle(b, ops, opts)
    } catch {
      const id = (b as Partial<WorktreeBundle> | null | undefined)?.item?.id
      result = {
        id: typeof id === 'string' ? id : 'unknown',
        ok: false,
        haltedAt: 'reprobe',
        error: PROBE_FAILED,
        freedBytes: 0
      }
    }
    results.push(result)
    hooks.onItem?.(result, b)
  }
  return results
}
