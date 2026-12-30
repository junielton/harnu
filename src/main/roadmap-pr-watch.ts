/**
 * T5 — move a dispatched card to Review when its PR opens (spec
 * `docs/specs/2026-12-06-card-review-on-pr-open/spec.md`).
 *
 * Two sources, one writer (`moveCardToReview`, `onlyFrom: 'in-progress'`):
 *
 * 1. The PR poll (any agent, PRs opened by hand). Per repo with an In Progress
 *    `worktree` card that has an `executedIn` branch (a branch Harnu cut for
 *    that card; A-13), it asks the mission facts' PR join (`findPrsForWorktrees`)
 *    for those branches and moves each card whose branch has an open PR. The join
 *    reads the app's shared GitHub reader (Automations P5 S-9), so a pass costs
 *    nothing while a mission, the PR Stack or an automation has just read the repo;
 *    alone, it costs one shared read (two `gh pr list` calls). No candidate card
 *    means no `gh` call; the cadence follows the GitHub budget.
 * 2. The hook fast path (Claude Code only). The bridge hands a `PostToolUse` /
 *    `Bash` payload to {@link handlePrCreateHook}; a `gh pr create` that printed
 *    a PR URL of the card's own repo moves the card bound to that session.
 *
 * Both honor the per-repo switch ("Move cards to Review when a PR opens", on by
 * default). Neither ever writes `done`, and a card not In Progress is a no-op.
 *
 * The hook has a second, independent step (spec
 * `docs/specs/2026-12-09-clean-worktree-on-pr-merge/spec.md`, S-1): when the session runs in a
 * non-main worktree, it records which PR that worktree opened (`prBindings` in the GC prefs),
 * card or no card, switch or no switch. Recording alone changes nothing; Cleanup reads it.
 */

import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { PrBinding } from './gc/gc-prefs'
import { memoryPlace, resolveMemoryLocation } from './mcp/memory-store'
import { moveCardToReview, resolveRoadmap } from './roadmap-ipc'
import { scanRoadmapDir } from './roadmap-watcher'
import { findPrsForWorktrees } from './pr-stack'
import { githubReadsPaused, throttleState } from './github-budget-tracker'
import {
  getUserProjectReviewOnPrOpen,
  readUserProjects,
  setUserProjectReviewOnPrOpen
} from './user-projects'
import { matchPrLinkToRemote } from './github-remote'
import { runFile } from './spawn-runner'
import { resolveSessionAlias } from './pty'
import {
  POLL_RECHECK_MS,
  candidateCards,
  cardForSession,
  moveNoticeTitle,
  openPrsForCard,
  pollDelayMs,
  prEvidence,
  prUrlFromHook,
  type WatchCard,
  type WatchPr
} from './roadmap-pr-watch-core'

/** One Activity notice, in the shape `notify.push` takes. */
export interface ReviewMoveNotice {
  folderPath: string
  title: string
  description: string
  kind: 'info'
}

/** Everything the two sources touch, injectable for tests. */
export interface PrWatchDeps {
  /** Folders whose repos may hold a board (the pinned projects). */
  listFolders(): Promise<string[]>
  /** A folder's board: its roadmap dir, a repo key to dedupe by, and its main checkout. */
  locate(folder: string): Promise<{ roadmapDir: string; repoKey: string; checkout: string }>
  scanCards(roadmapDir: string): Promise<WatchCard[]>
  enabled(checkout: string): Promise<boolean>
  findPrs(
    checkout: string,
    branches: readonly string[]
  ): Promise<{ ghAvailable: boolean | null; branches: Record<string, readonly WatchPr[]> }>
  move(
    folder: string,
    slug: string,
    evidence: string[]
  ): Promise<{ ok: true; moved: boolean } | { ok: false }>
  originRemote(folder: string): Promise<string | null>
  resolveAlias(sessionKey: string): string
  notify(notice: ReviewMoveNotice): void
  /**
   * The linked worktree `cwd` lies in: its root, its branch and its repo's main checkout. Null for
   * a main checkout, a detached HEAD, or a folder git does not answer for. Absent: no binding.
   */
  worktreeOf?(cwd: string): Promise<WorktreeOfCwd | null>
  /** Writes the binding into the GC prefs. Absent: no binding. */
  recordBinding?(binding: PrBinding): Promise<void>
  now?(): number
}

/** What {@link PrWatchDeps.worktreeOf} reads from git. */
export interface WorktreeOfCwd {
  path: string
  branch: string
  repoPath: string
}

let bindingRecorder: ((binding: PrBinding) => Promise<void>) | null = null

/** How a binding reaches the GC prefs; registered once the GC handlers own them. */
export function setPrBindingRecorder(fn: ((binding: PrBinding) => Promise<void>) | null): void {
  bindingRecorder = fn
}

/**
 * The linked worktree a folder lies in, read from git in one call. A main checkout (its git dir
 * IS the common dir), a detached HEAD or any git failure answers null.
 */
export async function readWorktreeOf(cwd: string): Promise<WorktreeOfCwd | null> {
  try {
    const { stdout } = await runFile(
      'git',
      [
        '-C',
        cwd,
        'rev-parse',
        '--path-format=absolute',
        '--show-toplevel',
        '--git-dir',
        '--git-common-dir',
        '--abbrev-ref',
        'HEAD'
      ],
      { timeout: 5_000 }
    )
    return parseWorktreeOf(stdout)
  } catch {
    return null
  }
}

/** The pure half of {@link readWorktreeOf}: four lines of `git rev-parse` output. */
export function parseWorktreeOf(stdout: string): WorktreeOfCwd | null {
  const [top, gitDir, commonDir, branch] = stdout.split(/\r?\n/).map((l) => l.trim())
  if (!top || !gitDir || !commonDir || !branch || branch === 'HEAD') return null
  if (path.resolve(gitDir) === path.resolve(commonDir)) return null // the main checkout
  return { path: top, branch, repoPath: path.dirname(path.resolve(commonDir)) }
}

let notifier: ((notice: ReviewMoveNotice) => unknown) | null = null

/** How a move reaches Activity; registered once by the shell that owns the command bridge. */
export function setReviewMoveNotifier(fn: ((notice: ReviewMoveNotice) => unknown) | null): void {
  notifier = fn
}

function notice(checkout: string, card: WatchCard, prNumber: number): ReviewMoveNotice {
  return {
    folderPath: checkout,
    title: moveNoticeTitle(card, prNumber),
    description: 'Its PR is open, so the card waits in Review. Close it once the PR is merged.',
    kind: 'info'
  }
}

/** The production dependencies. */
export function defaultPrWatchDeps(): PrWatchDeps {
  return {
    listFolders: async () => (await readUserProjects()).projects.map((p) => p.path),
    locate: async (folder) => {
      const [{ roadmapDir, repoKey }, loc] = await Promise.all([
        resolveRoadmap(folder),
        resolveMemoryLocation(folder)
      ])
      return { roadmapDir, repoKey, checkout: loc.checkout }
    },
    scanCards: (roadmapDir) => scanRoadmapDir(roadmapDir),
    enabled: (checkout) => getUserProjectReviewOnPrOpen(checkout),
    findPrs: async (checkout, branches) => {
      const join = await findPrsForWorktrees(checkout, { worktrees: [], branches, numbers: [] })
      return { ghAvailable: join.ghAvailable, branches: join.branches }
    },
    move: (folder, slug, evidence) =>
      moveCardToReview(folder, slug, evidence, { onlyFrom: 'in-progress' }),
    originRemote: async (folder) => {
      try {
        const { stdout } = await runFile('git', ['-C', folder, 'remote', 'get-url', 'origin'], {
          timeout: 5_000
        })
        return stdout.trim() || null
      } catch {
        return null
      }
    },
    resolveAlias: resolveSessionAlias,
    notify: (n) => {
      notifier?.(n)
    },
    worktreeOf: readWorktreeOf,
    recordBinding: async (b) => {
      if (!bindingRecorder) {
        console.warn('[roadmap-pr-watch] no binding recorder yet; PR binding not recorded')
        return
      }
      await bindingRecorder(b)
    },
    now: () => Date.now()
  }
}

/** How the panel reaches the per-repo switch; injectable for tests. */
export interface ReviewSwitchDeps {
  /** The repo's main checkout: the key the poll and the hook read the switch by. */
  checkoutOf(folder: string): Promise<string>
  get(checkout: string): Promise<boolean>
  set(checkout: string, enabled: boolean): Promise<void>
}

function defaultReviewSwitchDeps(): ReviewSwitchDeps {
  return {
    checkoutOf: async (folder) => (await memoryPlace(folder)).checkout,
    get: getUserProjectReviewOnPrOpen,
    set: async (checkout, enabled) => {
      await setUserProjectReviewOnPrOpen(checkout, enabled)
    }
  }
}

/**
 * The switch as the WIP chip panel reads it for a board's `folder`. Keyed by the
 * repo's main checkout, like the poll and the hook, so a board opened in any
 * worktree (inside `.claude/worktrees/` or not) shows the value that applies.
 */
export async function getReviewOnPrOpenFor(
  folder: string,
  deps: ReviewSwitchDeps = defaultReviewSwitchDeps()
): Promise<boolean> {
  return deps.get(await deps.checkoutOf(folder))
}

/** Set the switch for `folder`'s repo (its main checkout); returns the new value. */
export async function setReviewOnPrOpenFor(
  folder: string,
  enabled: boolean,
  deps: ReviewSwitchDeps = defaultReviewSwitchDeps()
): Promise<boolean> {
  const checkout = await deps.checkoutOf(folder)
  await deps.set(checkout, enabled)
  return deps.get(checkout)
}

/**
 * One poll pass over every known repo. Returns how many cards it moved. A repo
 * with no candidate card, or with the switch off, is skipped before `gh`.
 */
export async function runPrWatchPass(deps: PrWatchDeps): Promise<number> {
  let moved = 0
  const seen = new Set<string>()
  for (const folder of await deps.listFolders()) {
    try {
      await fs.access(folder)
      const loc = await deps.locate(folder)
      if (seen.has(loc.repoKey)) continue
      seen.add(loc.repoKey)
      const cands = candidateCards(await deps.scanCards(loc.roadmapDir))
      if (cands.length === 0) continue
      if (!(await deps.enabled(loc.checkout))) continue
      const branches = [...new Set(cands.map((c) => c.executedIn as string))]
      const prs = await deps.findPrs(loc.checkout, branches)
      if (prs.ghAvailable !== true) continue // absent, signed out, failed: try next pass
      for (const card of cands) {
        const numbers = openPrsForCard(card, prs.branches[card.executedIn as string] ?? [])
        if (numbers.length === 0) continue
        const res = await deps.move(loc.checkout, card.slug, prEvidence(numbers))
        if (res.ok && res.moved) {
          moved++
          deps.notify(notice(loc.checkout, card, numbers[0]))
        }
      }
    } catch (err) {
      console.warn('[roadmap-pr-watch] pass failed for a folder:', err)
    }
  }
  return moved
}

/**
 * The hook fast path: a `PostToolUse` / `Bash` payload. When the command was `gh pr create`, its
 * output holds a PR URL, and that URL is a PR of the folder's own `origin` repo, it
 *  1. records the PR as the worktree's binding when the session runs in a non-main worktree, card
 *     or no card ({@link recordPrBinding}); and
 *  2. moves the card bound to the session to Review, behind the Review switch, as before.
 * `true` when a card moved. Never throws.
 */
export async function handlePrCreateHook(
  body: Record<string, unknown>,
  deps: PrWatchDeps
): Promise<boolean> {
  try {
    const url = prUrlFromHook(body.tool_input, body.tool_response)
    if (!url) return false
    const sessionId = typeof body.session_id === 'string' ? body.session_id : ''
    const cwd = typeof body.cwd === 'string' ? body.cwd : ''
    if (!sessionId || !cwd) return false
    const remote = await deps.originRemote(cwd)
    const number = remote ? matchPrLinkToRemote(remote, url) : null
    if (number === null) return false // a PR of another repo is neither bound nor moves a card
    await recordPrBinding(cwd, sessionId, number, deps)
    const loc = await deps.locate(cwd)
    if (!(await deps.enabled(loc.checkout))) return false
    const card = cardForSession(await deps.scanCards(loc.roadmapDir), sessionId, deps.resolveAlias)
    if (!card || card.status !== 'in-progress') return false
    const res = await deps.move(loc.checkout, card.slug, prEvidence([number]))
    if (res.ok && res.moved) {
      deps.notify(notice(loc.checkout, card, number))
      return true
    }
    return false
  } catch (err) {
    console.warn('[roadmap-pr-watch] hook failed (ignored):', err)
    return false
  }
}

/**
 * Step 1 of the hook: the worktree's binding. Only a linked worktree with a branch records one; a
 * main checkout, a detached HEAD or a folder git does not answer for records nothing. A failure is
 * logged and never stops the card move.
 */
async function recordPrBinding(
  cwd: string,
  sessionId: string,
  prNumber: number,
  deps: PrWatchDeps
): Promise<void> {
  if (!deps.worktreeOf || !deps.recordBinding) return
  try {
    const wt = await deps.worktreeOf(cwd)
    if (!wt) return
    await deps.recordBinding({
      path: wt.path,
      branch: wt.branch,
      repoPath: wt.repoPath,
      prNumber,
      sessionId,
      at: deps.now?.() ?? Date.now()
    })
  } catch (err) {
    console.warn('[roadmap-pr-watch] PR binding not recorded:', err)
  }
}

let timer: ReturnType<typeof setTimeout> | null = null
let stopped = true

/** Start the poll loop. The first pass runs one cadence after start, so boot pays nothing. */
export function registerRoadmapPrWatch(deps: PrWatchDeps = defaultPrWatchDeps()): void {
  if (!stopped) return
  stopped = false
  const schedule = (ms: number): void => {
    if (stopped) return
    timer = setTimeout(() => void tick(), ms)
  }
  const tick = async (): Promise<void> => {
    const delay = pollDelayMs(throttleState(), githubReadsPaused())
    if (delay === null) return schedule(POLL_RECHECK_MS) // exhausted or paused: no `gh` at all
    try {
      await runPrWatchPass(deps)
    } catch (err) {
      console.warn('[roadmap-pr-watch] pass failed:', err)
    }
    schedule(pollDelayMs(throttleState(), githubReadsPaused()) ?? POLL_RECHECK_MS)
  }
  schedule(pollDelayMs(throttleState(), githubReadsPaused()) ?? POLL_RECHECK_MS)
}

/** Stop the poll loop (app quit). */
export function stopRoadmapPrWatch(): void {
  stopped = true
  if (timer) clearTimeout(timer)
  timer = null
}
