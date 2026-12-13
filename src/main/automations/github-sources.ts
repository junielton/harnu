/**
 * Automations P5 S-3: the GitHub event sources (spec § Sources, the GitHub rows). The shared reader
 * reads what the live `pr` and `issue` triggers name; this turns its reads into
 * {@link AutomationEvent}s:
 *
 *  - PR reads become opened, merged, check red/green and updated-after-review, diffed against the
 *    source's OWN last-seen read per repo, only when the read is newer than it. Never against the
 *    reader's `previous`: once screens read through the reader too, two reads can land between beats,
 *    and a cache hit hands back the same pair again (review finding 3).
 *  - Notifications become review-requested and reply; the PR read gives them the head sha.
 *  - Issue reads become issue opened.
 *
 * PR reads are asked for by the repo's main checkout, so every worktree of a repo shares one read.
 * The notifications cursor is restored before the first demand (R-9) and stored, in read order, only
 * once every event of its read was kept by the engine (R-1, R-4): a quit in between reads the same
 * notifications again, and S-4's dedupe drops what was already kept. Matching events to automations is S-4. Every effect is injected; the real ones are
 * in `github-sources-wiring.ts`.
 */

import * as path from 'node:path'
import {
  issueOpenedEvents,
  notificationEvents,
  prDiffEvents,
  wantedGithub,
  type AutomationEvent
} from './events-core'
import type { GithubReader, PrSnapshot, ReaderEvent } from './github-reader'
import type { Automation } from './types'

export interface GithubSourceDeps {
  reader: Pick<GithubReader, 'setDemand' | 'onRead' | 'setNotificationCursor' | 'stop'>
  /**
   * Hand one event on. A promise answers whether it was kept (written to the pending queue, R-4);
   * the notifications cursor is stored only after every event of its read was (R-1).
   */
  emit(ev: AutomationEvent): void | Promise<boolean>
  now(): number
  /** The main checkout of a project folder (a worktree's repo root). */
  mainCheckout(folder: string): string
  /** `org/repo` of the folder's origin remote, or `null` when it is not on GitHub. */
  repoName(folder: string): Promise<string | null>
  /** The operator's `gh` login, or `null` while it is not known. */
  viewer(): string | null
  loadCursor(): Promise<string | null>
  saveCursor(iso: string): Promise<void>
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
  /** Repo key to the last PR read this source diffed. */
  const seen = new Map<string, PrSnapshot>()
  let savedCursor: string | null = null
  /** The reads' cursors, stored one after the other once their events are kept. */
  let cursorChain: Promise<void> = Promise.resolve()
  /** A read whose events were not kept: no later cursor may be stored in this run. */
  let cursorHeld = false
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

  /** Store `cursor` once `kept` says the read's events are on disk, after every earlier read. */
  function storeCursorAfter(kept: Promise<boolean>, cursor: string | undefined): void {
    cursorChain = cursorChain.then(async () => {
      if (!(await kept)) {
        if (!cursorHeld) {
          console.warn(
            '[automations] events of a notifications read were not kept; the cursor stays'
          )
        }
        cursorHeld = true
      }
      if (cursorHeld || disposed || !cursor || cursor === savedCursor) return
      savedCursor = cursor
      await deps
        .saveCursor(cursor)
        .catch((err) => console.warn('[automations] could not store the notifications cursor', err))
    })
  }

  function onRead(e: ReaderEvent): void {
    if (disposed) return
    if (e.kind === 'prs') {
      const current = e.read.current
      if (e.read.status !== 'ok' || !current) return
      const projects = prProjects.filter((p) => p.repoKey === e.repo)
      if (projects.length === 0) return
      const last = seen.get(e.repo)
      if (last && current.at <= last.at) return
      seen.set(e.repo, current)
      if (!last) return // the first read is the baseline (R-9)
      for (const p of projects) void emitAll(prDiffEvents(last.prs, current.prs, where(p)))
    } else if (e.kind === 'issues') {
      if (e.read.status !== 'ok') return
      for (const p of issueProjects) {
        if (p.repoKey === e.repo) {
          void emitAll(issueOpenedEvents(e.read.items, e.read.since, where(p)))
        }
      }
    } else {
      if (e.read.status !== 'ok') return
      const kept = emitAll(
        notificationProjects.flatMap((p) =>
          notificationEvents(e.read.items, seen.get(p.repoKey)?.prs, where(p))
        )
      )
      storeCursorAfter(kept, e.read.cursor)
    }
  }

  return {
    async start() {
      let stored: string | null = null
      try {
        stored = await deps.loadCursor()
      } catch {
        stored = null
      }
      if (disposed) return
      // Before any demand: the reader's first notifications read asks from here (R-9).
      if (stored) {
        deps.reader.setNotificationCursor(stored)
        savedCursor = stored
      }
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
    }
  }
}
