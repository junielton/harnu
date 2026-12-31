// What a worktree's PR binding leads to (spec `docs/specs/2026-12-09-clean-worktree-on-pr-merge`).
// Pure: the gather hands in the bundles it built, the bindings the `gh pr create` hook recorded and
// what it read about the sessions; this module decides, and the persisting gather acts.
//
//  - A bound PR that MERGED, strongly, at the local tip releases the worktree exactly as
//    `release_worktree` would (S-2, R-2): the grace window no longer applies, every other rule does.
//  - A bound PR that CLOSED unmerged at the local tip marks the bundle for an early shelve: the
//    shelving cycle lifts its `too-recent` refusal and nothing else (S-4, R-7).
//  - In both cases the idle session that opened the PR is archived when it is the one thing left in
//    the way (R-3), at most once per PR. Any other open session, or any sign that the opener is still
//    in use, spares it.
//
// Nothing here deletes anything: the clean stays the autopilot's and the shelve the shelving cycle's.

import {
  botCode,
  bucketOf,
  canonicalPathKey,
  type CanonicalPath,
  type WorktreeBundle
} from './bundle-core'
import type { BranchFacts, PrFacts } from '../reaper/reaper-core'
import type { PrBinding, ReleasedFrom } from './gc-prefs'

/** The PR a bundle is bound to, as `list_cleanup` shows it: `state` is null until a scan reads it. */
export interface BundlePr {
  number: number
  state: PrFacts['state'] | null
}

/** One session open (a live process) in a bound worktree or any folder under it. */
export interface OpenSession {
  sessionId: string
  /** Working or waiting for input (a permission prompt included): never archived. */
  busy: boolean
  /** The operator's Your move queue holds an open card for it. */
  openCard: boolean
  /** Its transcript's latest activity, epoch ms; null when unknown (then it is never archived). */
  lastActivityAt: number | null
}

export interface PrBindingInput {
  bundles: readonly WorktreeBundle[]
  bindings: Readonly<Record<string, PrBinding>>
  /** The facts each bundle's fate was judged on, by item id (the Reaper's last scan). */
  fateInputs: ReadonlyMap<string, { facts: BranchFacts; localTip: string | null }>
  canonical: CanonicalPath
  /**
   * When the last scan of this repo (main checkout) began, epoch ms; null when unknown. A binding
   * recorded since is newer than the branch its bundle shows, so it is never judged on it.
   */
  scanStartedAt: (repoPath: string) => number | null
  now: number
  /**
   * False for an agent's read-only gather: the PR field is still filled in, but nothing is
   * released, archived or marked for an early shelve.
   */
  persisting: boolean
  /** The per-repo "Clean up worktrees when their PR merges or closes" switch, by main checkout. */
  switchOn: (repoPath: string) => boolean
  /** The autopilot is on, its first report was acknowledged, and autonomy is not paused. */
  autopilotActive: boolean
  /** Shelving is on, its first report was acknowledged, and autonomy is not paused (D-5). */
  shelvingActive: boolean
  /** Release marks already in the prefs (id → when), and the tip each was made at. */
  released: Readonly<Record<string, number>>
  releasedFrom: Readonly<Record<string, ReleasedFrom>>
  /** The sessions open in a worktree (its folder and every folder under it); null when unknown. */
  openSessions: (worktreePath: string) => readonly OpenSession[] | null
  /**
   * Whether shelving would still refuse this bundle with its session gone (Keep, stack, nested…).
   * The opener of a closed PR is archived only when nothing else would stop the shelve.
   * Absent: nothing else stops it.
   */
  shelveBlocked?: (b: WorktreeBundle) => boolean
  /**
   * Folders on the shelved list. One that also stands on disk was brought back without its entry being
   * forgotten yet (a restore under way, or `git worktree add` by hand). Absent: none.
   */
  shelvedPaths?: ReadonlySet<string>
}

/** A new release the gather persists, as `release_worktree` would record it. */
export interface PrRelease {
  id: string
  prNumber: number
  branch: string
  at: number
  from: ReleasedFrom
}

/** The idle session that opened a merged or closed PR, to archive (reversible). */
export interface PrArchive {
  id: string
  sessionId: string
  /** The binding this was decided on: the archive happens, and is remembered, only while it stands. */
  binding: PrBinding
  why: 'merged' | 'closed'
  folderPath: string
  /**
   * The bundle as it was judged with the session still open. The gather puts it back when the
   * archive does not happen (refused at commit, or the session's process does not end).
   */
  before: WorktreeBundle
}

/**
 * One Activity notice per released worktree; an archive made on a later scan gets its own. For a
 * closed PR it tells of the archive alone: the shelve comes later, if at all, with its own notice.
 */
export interface PrNotice {
  why: 'merged' | 'closed'
  /** The bundle the notice is about. */
  id: string
  folderPath: string
  repoPath: string
  prNumber: number
  branch: string
  archivedSessionId: string | null
}

export interface PrBindingOutcome {
  bundles: WorktreeBundle[]
  releases: PrRelease[]
  archives: PrArchive[]
  notices: PrNotice[]
  /**
   * Bindings to drop: a newer scan shows another named branch there (a detached HEAD is not one), or
   * the PR had already ended when the worktree came back from being shelved.
   */
  outdated: PrBinding[]
}

const keyOf = (p: string, canonical: CanonicalPath): string[] => {
  const platform = process.platform
  return [canonicalPathKey(p, platform), canonicalPathKey(canonical(p).path, platform)]
}

/** The binding recorded for this bundle's folder, whatever branch it names. */
function bindingAt(
  b: WorktreeBundle,
  byKey: ReadonlyMap<string, PrBinding>,
  canonical: CanonicalPath
): PrBinding | undefined {
  if (!b.item.path) return undefined
  for (const k of keyOf(b.item.path, canonical)) {
    const hit = byKey.get(k)
    if (hit) return hit
  }
  return undefined
}

function timeOf(iso: string | null | undefined): number | null {
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : null
}

/**
 * The PR merged or closed while the worktree was shelved. Acting on it now would clean or shelve again
 * a folder the operator has just brought back, so from here on today's rules apply to it. An end time
 * GitHub did not give counts as before.
 */
function endedBeforeRestore(
  binding: PrBinding,
  pr: PrFacts,
  shelvedPaths: ReadonlySet<string> | undefined
): boolean {
  if (pr.state === 'OPEN') return false
  if (shelvedPaths && includesPath(shelvedPaths, binding.path)) return true
  if (binding.restoredAt === undefined) return false
  const endedAt = timeOf(pr.state === 'MERGED' ? pr.mergedAt : pr.closedAt)
  return endedAt === null || endedAt <= binding.restoredAt
}

const includesPath = (paths: ReadonlySet<string>, p: string): boolean => {
  const key = canonicalPathKey(p, process.platform)
  return [...paths].some((x) => canonicalPathKey(x, process.platform) === key)
}

/**
 * The opener to archive, or null. It must be the ONLY session open in the worktree, the one that
 * opened the PR, idle (not working or waiting for input, no open Your move card), and quiet since
 * the PR merged or closed (`lastActivityAt <= since`). Any doubt spares it.
 */
export function archivableOpener(
  sessions: readonly OpenSession[] | null,
  openerId: string,
  since: number | null
): OpenSession | null {
  if (!sessions || sessions.length !== 1 || since === null) return null
  const s = sessions[0]!
  if (s.sessionId !== openerId) return null
  if (s.busy || s.openCard) return null
  if (s.lastActivityAt === null || s.lastActivityAt > since) return null
  return s
}

/**
 * Applies the bindings to one gather. Every bundle with a binding at its folder and branch carries
 * `pr`; the rest are unchanged. A read-only gather (`persisting: false`) stops there.
 */
export function applyPrBindings(input: PrBindingInput): PrBindingOutcome {
  const byKey = new Map<string, PrBinding>()
  for (const binding of Object.values(input.bindings)) {
    for (const k of keyOf(binding.path, input.canonical)) if (!byKey.has(k)) byKey.set(k, binding)
  }
  const out: PrBindingOutcome = {
    bundles: [],
    releases: [],
    archives: [],
    notices: [],
    outdated: []
  }

  for (const b of input.bundles) {
    const binding = bindingAt(b, byKey, input.canonical)
    if (!binding) {
      out.bundles.push(b)
      continue
    }
    if (b.item.kind !== 'worktree' || b.item.branch !== binding.branch) {
      // Only another named branch tells that the worktree moved on. A detached HEAD does not: that is
      // how git lists a worktree in the middle of a rebase or a bisect, and the binding does nothing
      // until its own branch is back. When the scan that shows the other branch began after the
      // binding was recorded, the binding is about the past; otherwise the scan is, and the next one
      // tells.
      const movedOn = b.item.branch !== undefined && b.item.branch !== binding.branch
      const scannedAt = input.scanStartedAt(b.item.repoPath)
      if (movedOn && scannedAt !== null && scannedAt > binding.at) out.outdated.push(binding)
      out.bundles.push(b)
      continue
    }
    const pr = input.fateInputs.get(b.item.id)?.facts.pr ?? null
    const own = pr !== null && pr.number === binding.prNumber ? pr : null
    let next: WorktreeBundle = { ...b, pr: { number: binding.prNumber, state: own?.state ?? null } }

    if (input.persisting && own && endedBeforeRestore(binding, own, input.shelvedPaths)) {
      out.outdated.push(binding)
      out.bundles.push(next)
      continue
    }

    const tip = b.localTip ?? null
    const atTip = own !== null && tip !== null && own.headRefOid !== null && own.headRefOid === tip
    const on = input.persisting && input.switchOn(b.item.repoPath)

    if (on && input.autopilotActive && atTip && own.state === 'MERGED') {
      next = releaseOnMerge(next, binding, own, input, out)
    } else if (on && input.shelvingActive && atTip && own.state === 'CLOSED') {
      next = markEarlyShelve(next, binding, own, input, out)
    }
    out.bundles.push(next)
  }
  return out
}

function releaseOnMerge(
  b: WorktreeBundle,
  binding: PrBinding,
  pr: PrFacts,
  input: PrBindingInput,
  out: PrBindingOutcome
): WorktreeBundle {
  // The same proof `release_worktree` asks for, and the GitHub merge itself: no weaker signal.
  if (!(b.fate.fate === 'merged' && b.fate.strong && b.fate.signal === 'gh-merged')) return b
  // A bot needs it: nothing to release until the operator removes the bot, and then this does.
  if (botCode(b)) return b
  const tip = b.localTip as string
  const markTip = input.releasedFrom[b.item.id]?.localTip
  const already = input.released[b.item.id] !== undefined && markTip === tip
  const releasedAt = already ? (input.released[b.item.id] as number) : input.now
  // A release lifts the grace window and nothing else; the release time stands in for a sign of
  // life only when there is none, exactly as `buildBundles` does for a stored mark.
  let facts: WorktreeBundle = {
    ...b,
    graceDays: 0,
    lastSignOfLifeAt: b.lastSignOfLifeAt ?? releasedAt
  }
  let judged = bucketOf(facts, input.now, 0)
  facts = { ...facts, ...judged }
  if (!already) {
    out.releases.push({
      id: b.item.id,
      prNumber: binding.prNumber,
      branch: binding.branch,
      at: input.now,
      from: { repoPath: b.item.repoPath, path: b.item.path as string, localTip: tip }
    })
  }

  let archived: string | null = null
  if (judged.bucket === 'review' && judged.reason?.code === 'open-idle-session') {
    // Archive only when the opener is the one thing left: with it gone the bundle is ready.
    // Once per PR: an opener archived before and restored since is one the operator wants open.
    const without = bucketOf({ ...facts, session: 'none' }, input.now, 0)
    const opener =
      without.bucket === 'ready' && binding.openerArchivedAt === undefined
        ? archivableOpener(
            input.openSessions(b.item.path as string),
            binding.sessionId,
            timeOf(pr.mergedAt)
          )
        : null
    if (opener) {
      archived = opener.sessionId
      out.archives.push({
        id: b.item.id,
        sessionId: opener.sessionId,
        binding,
        why: 'merged',
        folderPath: b.item.path as string,
        before: facts
      })
      judged = without
      facts = { ...facts, session: 'none', ...judged }
    }
  }
  if (!already || archived !== null) {
    out.notices.push({
      why: 'merged',
      id: b.item.id,
      folderPath: b.item.path as string,
      repoPath: b.item.repoPath,
      prNumber: binding.prNumber,
      branch: binding.branch,
      archivedSessionId: archived
    })
  }
  return facts
}

function markEarlyShelve(
  b: WorktreeBundle,
  binding: PrBinding,
  pr: PrFacts,
  input: PrBindingInput,
  out: PrBindingOutcome
): WorktreeBundle {
  const next: WorktreeBundle = {
    ...b,
    earlyShelve: { prNumber: binding.prNumber, headRefOid: pr.headRefOid as string }
  }
  // Shelving refuses any bundle with an open session, so the opener goes first, under the same
  // rules as for a merge, with the close time in place of the merge time, and only when nothing
  // else would stop the shelve.
  if (b.session !== 'open-idle') return next
  // Archived once for this PR already and restored since: the operator wants it open.
  if (binding.openerArchivedAt !== undefined) return next
  const without: WorktreeBundle = { ...next, session: 'none' }
  if (input.shelveBlocked?.(without) ?? false) return next
  const opener = archivableOpener(
    input.openSessions(b.item.path as string),
    binding.sessionId,
    timeOf(pr.closedAt)
  )
  if (!opener) return next
  out.archives.push({
    id: b.item.id,
    sessionId: opener.sessionId,
    binding,
    why: 'closed',
    folderPath: b.item.path as string,
    before: next
  })
  out.notices.push({
    why: 'closed',
    id: b.item.id,
    folderPath: b.item.path as string,
    repoPath: b.item.repoPath,
    prNumber: binding.prNumber,
    branch: binding.branch,
    archivedSessionId: opener.sessionId
  })
  const archived: WorktreeBundle = {
    ...without,
    earlyShelve: { ...next.earlyShelve!, archivedSessionId: opener.sessionId }
  }
  return { ...archived, ...bucketOf(archived, input.now, b.graceDays ?? 0) }
}

/** What a gather learned about bound worktrees that may have been cleaned. */
export interface BindingGone {
  /** Repos the Reaper snapshot covered. */
  scannedRepos: ReadonlySet<string>
  /** Bound folders confirmed absent from disk (a missing file, not an unreadable one). */
  missingPaths: ReadonlySet<string>
  /** Folders on the shelved list: missing on purpose. Null when the list could not be read. */
  shelvedPaths: ReadonlySet<string> | null
  /** The last known state of the bound PR; null when no scan says. */
  prState: (b: PrBinding) => PrFacts['state'] | null
}

/**
 * Bindings to drop after a gather, by the rules `staleReleases` applies to a release mark: its
 * folder is gone after a scan of its repo (it was cleaned), or the gather found it `outdated`.
 * Absence alone proves nothing.
 *
 * A shelved worktree's folder is gone on purpose and may come back, so its binding stays while the PR
 * is open or its state is unknown, and goes once the PR is known to have merged or closed: kept, it
 * would shelve or release the worktree again right after a restore. With the shelved list unreadable
 * any missing folder may be a shelved one, so none is dropped for being gone.
 */
export function staleBindings(
  bindings: Readonly<Record<string, PrBinding>>,
  outdated: readonly PrBinding[],
  gone: BindingGone
): PrBinding[] {
  const platform = process.platform
  const norm = (p: string): string => canonicalPathKey(p, platform)
  const scanned = new Set([...gone.scannedRepos].map(norm))
  const missing = new Set([...gone.missingPaths].map(norm))
  const drop = new Set(outdated.map((b) => b.path))
  return Object.values(bindings).filter((b) => {
    if (drop.has(b.path)) return true
    if (!scanned.has(norm(b.repoPath)) || !missing.has(norm(b.path))) return false
    if (gone.shelvedPaths === null) return false
    if (!includesPath(gone.shelvedPaths, b.path)) return true
    const state = gone.prState(b)
    return state === 'CLOSED' || state === 'MERGED'
  })
}

/** The Activity line for a release: "PR #N merged: released `branch` for cleanup." */
export function releaseNotice(n: PrNotice): { title: string; description: string } {
  return {
    title: `PR #${n.prNumber} merged: released \`${n.branch}\` for cleanup.`,
    description: n.archivedSessionId
      ? `The idle session that opened it (${n.archivedSessionId}) was archived so the worktree can be cleaned. It can be restored from the sidebar.`
      : 'Cleanup removes the worktree on its next cycle if nothing else holds it.'
  }
}

/** The Activity line for the opener of a PR that closed unmerged, archived before any shelve. */
export function openerArchivedNotice(n: PrNotice): { title: string; description: string } {
  return {
    title: `PR #${n.prNumber} closed without merging: archived the session that opened it.`,
    description: `The session (${n.archivedSessionId}) was idle. Cleanup shelves \`${n.branch}\` next if nothing else holds it. The session can be restored from the sidebar.`
  }
}

/** The Activity line for what a gather did about a PR. */
export const prNotice = (n: PrNotice): { title: string; description: string } =>
  n.why === 'closed' ? openerArchivedNotice(n) : releaseNotice(n)

/** The Activity line for an early shelve: "PR #N closed without merging: shelved `branch`." */
export function shelveOnCloseNotice(n: {
  prNumber: number
  branch: string | null
  archivedSessionId?: string
}): { title: string; description: string } {
  const branch = n.branch ?? 'detached worktree'
  return {
    title: `PR #${n.prNumber} closed without merging: shelved \`${branch}\`.`,
    description: n.archivedSessionId
      ? `The idle session that opened it (${n.archivedSessionId}) was archived first. The branch and its work are kept; Restore in Cleanup brings the folder back.`
      : 'The branch and its work are kept; Restore in Cleanup brings the folder back.'
  }
}
