/**
 * Automations P5 S-3: the GitHub event sources (spec § Sources, the GitHub rows). The shared reader
 * reads what the live `pr` and `issue` triggers name; this turns its reads into
 * {@link AutomationEvent}s:
 *
 *  - PR reads become opened, merged, check red/green and updated-after-review, diffed against the
 *    source's OWN last-seen read per repo, only when the read is newer than it. Never against the
 *    reader's `previous`: once screens read through the reader too, two reads can land between beats,
 *    and a cache hit hands back the same pair again (review finding 3).
 *  - Notifications are only hints (R-12, stp-16): a review-requested or reply hint, for an `on` a
 *    live automation of that repo listens to, is confirmed by one read of the PR through the shared
 *    reader (`github-confirm.ts`) before it becomes events. The PR read gives them the head sha and
 *    the PR's author (D-6).
 *  - Issue reads become issue opened.
 *
 * PR reads are asked for by the repo's main checkout, so every worktree of a repo shares one read.
 * The notifications cursor is restored before the first demand (R-9). A hint whose read failed, or
 * whose events were not kept by the engine, waits in a list of its own, outside the joinable queue,
 * and is retried on every notifications beat until it confirms or is 24 hours old (then it is dropped
 * alone, with one log line). The cursor and the held hints are stored in one write after each read is
 * evaluated, in read order (R-1): a quit before that write reads the same notifications again, and
 * S-4's dedupe drops what was already kept. Matching events to automations is S-4. Every effect is
 * injected; the real ones are in `github-sources-wiring.ts`.
 */

import * as path from 'node:path'
import { holdsRuns } from '../scheduler-failure-core'
import { issueOpenedEvents, prDiffEvents, wantedGithub, type AutomationEvent } from './events-core'
import { confirmHint } from './github-confirm'
import {
  expiredHints,
  mergeHints,
  notificationHints,
  replyEvent,
  reviewRequestedEvent,
  type Hint,
  type HintOn
} from './github-confirm-core'
import type { GithubState } from './github-cursor-file'
import type {
  GithubReader,
  NotificationsRead,
  PrSnapshot,
  ReaderDemand,
  ReaderEvent
} from './github-reader'
import type { Automation } from './types'

/**
 * One reader, several consumers (P6): `setDemand` replaces the whole demand, so each consumer gets its
 * own view of the reader and the reader is asked for the union. A consumer's `stop` drops only its own
 * part. A repo two consumers name is still read once.
 */
export function shareDemand<R extends Pick<GithubReader, 'setDemand' | 'stop'>>(
  reader: R
): (consumer: string) => R {
  const parts = new Map<string, ReaderDemand>()
  const union = (pick: (d: ReaderDemand) => string[]): string[] => [
    ...new Set([...parts.values()].flatMap(pick))
  ]
  const push = (): void =>
    reader.setDemand({
      prRepos: union((d) => d.prRepos),
      issueRepos: union((d) => d.issueRepos),
      notificationRepos: union((d) => d.notificationRepos)
    })
  return (consumer) => ({
    ...reader,
    setDemand(demand: ReaderDemand) {
      parts.set(consumer, demand)
      push()
    },
    stop() {
      if (parts.delete(consumer)) push()
    }
  })
}

export interface GithubSourceDeps {
  reader: Pick<
    GithubReader,
    'setDemand' | 'onRead' | 'setNotificationCursor' | 'stop' | 'rest' | 'teams'
  >
  /**
   * Hand one event on. A promise answers whether it was kept (written to the pending queue, R-4);
   * a confirmed hint leaves the held list only once every one of its events was (R-1, R-12).
   */
  emit(ev: AutomationEvent): void | Promise<boolean>
  now(): number
  /** The main checkout of a project folder (a worktree's repo root). */
  mainCheckout(folder: string): string
  /** `org/repo` of the folder's origin remote, or `null` when it is not on GitHub. */
  repoName(folder: string): Promise<string | null>
  /** The operator's `gh` login, or `null` while it is not known. */
  viewer(): string | null
  /** The notifications cursor and the held hints, as stored (R-9, R-12). */
  loadState(): Promise<GithubState>
  /** Store both in one write. */
  saveState(state: { cursor: string; hints: Hint[] }): Promise<void>
  /** The reader's log (a hint dropped after 24 hours). */
  log?(line: string): void
}

export interface GithubSources {
  /** Restore the notifications cursor (R-9) and listen to the reader. Call once, before reconcile. */
  start(): Promise<void>
  /** Ask the reader for what the automations need now. */
  reconcile(automations: readonly Automation[]): Promise<void>
  dispose(): void
}

/** A project with a GitHub trigger: its folder, `org/repo` and the reader's key for its repo. */
interface Project {
  folder: string
  repo: string
  repoKey: string
}

export function createGithubSources(deps: GithubSourceDeps): GithubSources {
  /** Folder to `org/repo`; only a found name is kept, so a remote added later is seen. */
  const names = new Map<string, string>()
  let prProjects: Project[] = []
  let notificationProjects: Project[] = []
  let issueProjects: Project[] = []
  /** Folder to the notification `on`s its live automations listen to (R-12: only those are read). */
  let listening = new Map<string, Set<HintOn>>()
  /** Repo key to the last PR read this source diffed and whose events were all kept. */
  const seen = new Map<string, PrSnapshot>()
  /**
   * Repo key to the PR read waiting while one of that repo is being diffed (`null`: none waits). Only
   * the newest waits: it is diffed from the same base, so the ones it replaced lose nothing.
   */
  const diffing = new Map<string, PrSnapshot | null>()
  let savedCursor: string | null = null
  /** The unconfirmed hints (R-12), as last stored beside the cursor. */
  let held: Hint[] = []
  /** The notifications reads, evaluated and stored one after the other. */
  let chain: Promise<void> = Promise.resolve()
  const log = deps.log ?? ((line: string) => console.warn(line))
  let off: (() => void) | null = null
  let disposed = false

  async function nameOf(folder: string): Promise<string | null> {
    const hit = names.get(folder)
    if (hit !== undefined) return hit
    let name: string | null = null
    try {
      name = await deps.repoName(folder)
    } catch {
      name = null
    }
    if (name !== null) names.set(folder, name)
    return name
  }

  async function projectsOf(folders: Iterable<string>): Promise<Project[]> {
    const out: Project[] = []
    for (const folder of folders) {
      const repo = await nameOf(folder)
      if (repo === null) continue // no GitHub remote: no reads, no events
      out.push({ folder, repo, repoKey: path.resolve(deps.mainCheckout(folder)) })
    }
    return out
  }

  const where = (
    p: Project
  ): { folder: string; repo: string; viewer: string | null; at: number } => ({
    folder: p.folder,
    repo: p.repo,
    viewer: deps.viewer(),
    at: deps.now()
  })

  /** Hand every event on; answers whether all of them were kept. */
  function emitAll(events: AutomationEvent[]): Promise<boolean> {
    const answers = events.map(async (ev) => {
      try {
        return (await deps.emit(ev)) !== false
      } catch {
        return false
      }
    })
    return Promise.all(answers).then((kept) => kept.every(Boolean))
  }

  const sameRepo = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

  /** The projects of `repo` whose live automations listen to `on`. */
  const listeners = (repo: string, on: HintOn): Project[] =>
    notificationProjects.filter(
      (p) => sameRepo(p.repo, repo) && listening.get(p.folder)?.has(on) === true
    )

  /**
   * Confirm one hint and hand its events to every project listening. Answers whether the hint is
   * done: its read succeeded and every event was kept. Anything else keeps it held.
   */
  async function confirmOne(hint: Hint, me: string): Promise<boolean> {
    const projects = listeners(hint.repo, hint.on)
    if (projects.length === 0) return true
    const found = await confirmHint(deps.reader, hint, me)
    if (!found.ok) return false
    const prs = projects.map((p) => seen.get(p.repoKey)?.prs.find((x) => x.number === hint.number))
    // The PR the hint names is not in this source's read yet: no event may go out with no author
    // (D-6), so the hint stays held until a read has it, or until it expires.
    if (prs.some((pr) => pr === undefined)) return false
    const events = projects.flatMap((p, i) => {
      const pr = prs[i]
      const w = where(p)
      if ('request' in found) {
        return found.request ? [reviewRequestedEvent(pr, hint.number, found.request, w)] : []
      }
      return found.replies.map((r) => replyEvent(pr, hint.number, r, w))
    })
    return emitAll(events)
  }

  /**
   * One notifications read, in read order: its hints join the held ones; hints 24 hours old or that
   * nobody listens to leave; every held hint is confirmed; then the cursor and the hints still held
   * are stored together (R-1, R-12). A 304 beat stores nothing new but still retries the held hints.
   */
  async function onNotifications(read: NotificationsRead): Promise<void> {
    if (disposed) return
    const before = held
    const now = deps.now()
    if (read.status === 'ok') {
      const fresh = notificationHints(
        read.items,
        (repo, on) => listeners(repo, on).length > 0,
        read.since,
        now
      )
      held = mergeHints(held, fresh)
    }
    const expired = new Set(expiredHints(held, now))
    for (const h of expired) {
      log(
        `[github-reader] dropped an unconfirmed ${h.on} hint on ${h.repo}#${h.number} after 24 hours`
      )
    }
    held = held.filter((h) => !expired.has(h) && listeners(h.repo, h.on).length > 0)
    const me = deps.viewer()
    if (me !== null && read.status !== 'paused' && held.length > 0) {
      const still: Hint[] = []
      for (const h of held) {
        if (disposed) return
        if (!(await confirmOne(h, me))) still.push(h)
      }
      held = still
    }
    if (disposed) return
    const cursor = read.status === 'ok' && read.cursor ? read.cursor : savedCursor
    const changed =
      held.length !== before.length ||
      held.some((h, i) => h !== before[i]) ||
      cursor !== savedCursor
    if (!cursor || !changed) return
    try {
      await deps.saveState({ cursor, hints: held })
      savedCursor = cursor
    } catch (err) {
      console.warn('[automations] could not store the notifications cursor', err)
    }
  }

  /** One PR read of `repo`: diffed now, or after the one being diffed (then only the newest). */
  function takePrs(repo: string, current: PrSnapshot): void {
    if (diffing.has(repo)) {
      const waiting = diffing.get(repo)
      if (!waiting || current.at > waiting.at) diffing.set(repo, current)
      return
    }
    diffing.set(repo, null)
    void diffPrs(repo, current)
      .catch((err) => console.warn('[automations] a PR read failed to settle', err))
      .finally(() => {
        const next = diffing.get(repo)
        diffing.delete(repo)
        if (next && !disposed) takePrs(repo, next)
      })
  }

  /**
   * Diff one PR read against this source's own last-seen read. The first read is the baseline (R-9).
   * The base moves only once every project's events were kept (R-4), and not while the login is
   * unknown (`mine` would be wrong): a read that was not kept is diffed again from the same base
   * next time, and S-4's dedupe drops what was already kept.
   */
  async function diffPrs(repo: string, current: PrSnapshot): Promise<void> {
    const projects = prProjects.filter((p) => p.repoKey === repo)
    if (projects.length === 0) return
    const last = seen.get(repo)
    if (last && current.at <= last.at) return
    if (!last) {
      seen.set(repo, current)
      return
    }
    if (deps.viewer() === null) return
    const kept = await Promise.all(
      projects.map((p) => emitAll(prDiffEvents(last.prs, current.prs, where(p))))
    )
    // Not moved when a reconcile dropped the repo meanwhile (its next read is a new baseline).
    if (!disposed && kept.every(Boolean) && seen.get(repo) === last) seen.set(repo, current)
  }

  function onRead(e: ReaderEvent): void {
    if (disposed) return
    if (e.kind === 'prs') {
      const current = e.read.current
      if (e.read.status !== 'ok' || !current) return
      takePrs(e.repo, current)
    } else if (e.kind === 'issues') {
      if (e.read.status !== 'ok') return
      for (const p of issueProjects) {
        if (p.repoKey === e.repo) {
          void emitAll(issueOpenedEvents(e.read.items, e.read.since, where(p)))
        }
      }
    } else {
      const read = e.read
      chain = chain
        .then(() => onNotifications(read))
        .catch((err) => console.warn('[automations] a notifications read failed to settle', err))
    }
  }

  return {
    async start() {
      let stored: GithubState = { cursor: null, hints: [] }
      try {
        stored = await deps.loadState()
      } catch {
        stored = { cursor: null, hints: [] }
      }
      if (disposed) return
      // Before any demand: the reader's first notifications read asks from here (R-9).
      if (stored.cursor) {
        deps.reader.setNotificationCursor(stored.cursor)
        savedCursor = stored.cursor
      }
      held = [...stored.hints]
      off = deps.reader.onRead(onRead)
    },

    async reconcile(automations) {
      const wanted = wantedGithub(automations)
      const [pr, notifications, issues] = await Promise.all([
        projectsOf(wanted.pr),
        projectsOf(wanted.notifications),
        projectsOf(wanted.issues)
      ])
      if (disposed) return
      prProjects = pr
      notificationProjects = notifications
      issueProjects = issues
      listening = notificationOns(automations)
      const prRepos = new Set(pr.map((p) => p.repoKey))
      for (const key of [...seen.keys()]) if (!prRepos.has(key)) seen.delete(key)
      deps.reader.setDemand({
        prRepos: [...prRepos],
        issueRepos: [...new Set(issues.map((p) => p.repoKey))],
        notificationRepos: [...new Set(notifications.map((p) => p.repo.toLowerCase()))]
      })
    },

    dispose() {
      disposed = true
      off?.()
      off = null
      deps.reader.stop()
      seen.clear()
      diffing.clear()
    }
  }
}

/** Folder to the notification `on`s that its enabled automations listen to, in unpaused projects. */
function notificationOns(
  automations: readonly Pick<Automation, 'enabled' | 'triggers' | 'folders' | 'perFolder'>[]
): Map<string, Set<HintOn>> {
  const out = new Map<string, Set<HintOn>>()
  for (const a of automations) {
    if (!a.enabled) continue
    for (const folder of a.folders) {
      if (holdsRuns(a.perFolder[folder]?.paused)) continue
      for (const t of a.triggers) {
        if (t.kind !== 'pr' || (t.on !== 'review-requested' && t.on !== 'reply')) continue
        const ons = out.get(folder) ?? new Set<HintOn>()
        ons.add(t.on)
        out.set(folder, ons)
      }
    }
  }
  return out
}
