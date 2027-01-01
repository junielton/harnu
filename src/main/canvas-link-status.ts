/**
 * How linked work is going (canvas links S-4, spec
 * `docs/specs/2026-12-30-canvas-links-text/spec.md`).
 *
 * The state of a card link comes from the project's card files, and that of a pull request link from
 * the shared GitHub reader. A pane hands in the links it shows and is told which of their states
 * changed, for as long as it keeps them; one that is out of sight hands in none.
 *
 * The operator's GitHub quota is spent by one thing only: `readPrs`, asked once when a pane first
 * shows a pull request link of a project and again only when the age of that read has passed, however
 * many panes, boards and links ask.
 */
import { existsSync, statSync, watch as fsWatch, type FSWatcher } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { linkRefProblem } from '../shared/canvas-box-extras'
import type { PrRead, PrSnapshot } from './automations/github-reader'
import { checkState } from './pr-stack-core'
import type { ColumnKey, RoadmapCard } from './roadmap-core'
import { readCardFile } from './roadmap-watcher'

export type LinkState =
  | 'backlog'
  | 'ready'
  | 'in-progress'
  | 'review'
  | 'done'
  | 'not-on-board'
  | 'draft'
  | 'open'
  | 'draft-failing'
  | 'open-failing'
  | 'merged'
  | 'closed'
  | 'unknown'

/** A state in English, as `read_canvas` says it. The pane has its own words, in its language. */
export const LINK_STATE_WORDS: Readonly<Record<LinkState, string>> = {
  backlog: 'Backlog',
  ready: 'Ready',
  'in-progress': 'In Progress',
  review: 'Review',
  done: 'Done',
  'not-on-board': 'Not on the board',
  draft: 'Draft',
  open: 'Open',
  'draft-failing': 'Draft, checks failing',
  'open-failing': 'Open, checks failing',
  merged: 'Merged',
  closed: 'Closed',
  unknown: 'Status not known'
}

export interface LinkStateEntry {
  kind: 'card' | 'pr'
  ref: string
  state: LinkState
}

/** Where the states of a board's links are read from. */
export interface LinkSource {
  /** The main folder the shared read is asked by. */
  root: string
  cardDir: string
  /** The card folder of an earlier version, read (never written) while `cardDir` is not there. */
  legacyCardDir?: string
  /** `owner/name`, or `null`: then no pull request of it is asked about. */
  repo: string | null
}

/** The most different links one pane is answered for. */
const MAX_WATCHED = 1000
/** Card events are gathered this long before the folder is read. */
const GATHER_MS = 150
const LEAST_WAIT_MS = 1000

export function cardState(column: ColumnKey | undefined): LinkState {
  return column ?? 'not-on-board'
}

/** A pull request as the shared read lists it, or `undefined` for one that is in neither list. */
export function prState(pr: Record<string, unknown> | undefined): LinkState {
  const state = String(pr?.state ?? '').toUpperCase()
  if (state === 'MERGED') return 'merged'
  if (state === 'CLOSED') return 'closed'
  if (state !== 'OPEN') return 'unknown'
  const checks = Array.isArray(pr!.statusCheckRollup) ? (pr!.statusCheckRollup as unknown[]) : []
  const failing = checks.some(
    (check) =>
      typeof check === 'object' &&
      check !== null &&
      checkState(check as Record<string, unknown>) === 'failing'
  )
  if (pr!.isDraft === true) return failing ? 'draft-failing' : 'draft'
  return failing ? 'open-failing' : 'open'
}

// ---- the links and the cards -------------------------------------------------

type Link = Pick<LinkStateEntry, 'kind' | 'ref'>

const keyOf = (link: Link): string => `${link.kind}\0${link.ref}`

/** The card and pull request links of `links`, each one once. */
function statedLinks(links: unknown): Link[] {
  const found = new Map<string, Link>()
  for (const link of Array.isArray(links) ? links : []) {
    const { kind, ref } = (link ?? {}) as { kind?: unknown; ref?: unknown }
    if ((kind !== 'card' && kind !== 'pr') || typeof ref !== 'string') continue
    found.set(keyOf({ kind, ref }), { kind, ref })
    if (found.size === MAX_WATCHED) break
  }
  return [...found.values()]
}

/** The cards of a folder, by file name. */
type Cards = ReadonlyMap<string, RoadmapCard>

const isCardName = (name: string): boolean => name.endsWith('.md') && !name.startsWith('.')

/**
 * The cards in `source`'s folder now. A file that is half written or broken keeps the card `before`
 * had from it, and so does a folder that cannot be listed for another reason than not being there.
 */
async function readCards(source: LinkSource, before: Cards): Promise<Cards> {
  let dir = source.cardDir
  let names: string[] = []
  for (const candidate of [source.cardDir, source.legacyCardDir]) {
    if (!candidate) continue
    try {
      names = await readdir(candidate)
      dir = candidate
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return before
    }
  }
  const cards = new Map<string, RoadmapCard>()
  for (const name of names.filter(isCardName).sort()) {
    const read = await readCardFile(dir, name)
    const known = before.get(name)
    const card = (!read || read.malformed) && known ? known : read
    if (card) cards.set(name, card)
  }
  return cards
}

function stateOf(link: Link, source: LinkSource, cards: Cards, prs: PrSnapshot | null): LinkState {
  const sound = linkRefProblem(link.kind, link.ref) === null
  if (link.kind === 'card') {
    const card = sound ? [...cards.values()].find((c) => c.id === link.ref) : undefined
    return cardState(card?.column)
  }
  if (!sound || source.repo === null) return 'unknown'
  const number = Number(link.ref)
  return prState(prs?.prs.find((pr) => pr.number === number) as Record<string, unknown> | undefined)
}

// ---- one answer --------------------------------------------------------------

export interface LinkReads {
  readPrs(root: string): Promise<PrRead>
  lastPrs(root: string): PrSnapshot | null
}

/**
 * The states of `links` as they stand, waiting at most `waitMs` for the shared read when a pull
 * request is among them. A read that fails or takes longer leaves the last one to answer with.
 */
export async function linkStatesOnce(
  source: LinkSource,
  links: unknown,
  reads: LinkReads,
  waitMs: number
): Promise<LinkStateEntry[]> {
  const wanted = statedLinks(links)
  const cards = wanted.some((l) => l.kind === 'card')
    ? await readCards(source, new Map())
    : new Map<string, RoadmapCard>()
  if (source.repo !== null && wanted.some((l) => l.kind === 'pr')) {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      reads.readPrs(source.root).catch(() => undefined),
      new Promise<void>((done) => (timer = setTimeout(done, waitMs)))
    ])
    clearTimeout(timer)
  }
  const prs = reads.lastPrs(source.root)
  return wanted.map((link) => ({ ...link, state: stateOf(link, source, cards, prs) }))
}

// ---- the watch ---------------------------------------------------------------

export interface LinkStatusDeps extends LinkReads {
  /** Where the board at `boardPath` reads from; `null` when it is no board of a known folder. */
  locate(boardPath: unknown): Promise<LinkSource | null>
  /** The age the read is asked with. */
  ageMs(): number
  /** Every read of the shared reader, whoever asked for it. */
  onRead(listener: (root: string, read: PrRead) => void): () => void
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  /** Watch the files of one folder, there or not. Throws when the system has no watcher to give. */
  watchDir(dir: string, changed: () => void, failed: () => void): { close(): void }
}

export interface LinkStatusWatch {
  /**
   * `key` now shows `links` of the board at `boardPath` (none: it lets go). The answer is their
   * states; `send` is given those that change until the next call for `key`.
   */
  watch(
    key: string,
    boardPath: unknown,
    links: unknown,
    send: (changed: LinkStateEntry[]) => void
  ): Promise<LinkStateEntry[]>
  drop(key: string): void
  /** Drop every pane of a window that is gone: its keys start with `sender:`. */
  dropSender(sender: number): void
  closeAll(): void
  open(): { panes: number; watchers: number; timers: number }
}

interface Pane {
  project: Project
  links: Link[]
  states: Map<string, LinkState>
  send(changed: LinkStateEntry[]): void
}

/** One project: its card files and its pull requests, however many panes show them. */
interface Project {
  source: LinkSource
  cards: Cards
  /** The card reads, one after another. */
  reading: Promise<void>
  watcher: { close(): void } | null
  gather: unknown
  timer: unknown
  asking: boolean
  /** No read is asked before this. */
  nextAt: number
}

export function createLinkStatus(deps: LinkStatusDeps): LinkStatusWatch {
  const panes = new Map<string, Pane>()
  const projects = new Map<string, Project>()
  /** The latest call of each key: an earlier one that is still reading is passed by. */
  const latest = new Map<string, number>()
  let calls = 0
  let unheard: (() => void) | null = null

  const projectOf = (source: LinkSource): Project => {
    const key = `${source.root}\0${source.cardDir}`
    let project = projects.get(key)
    if (!project) {
      project = {
        source,
        cards: new Map(),
        reading: Promise.resolve(),
        watcher: null,
        gather: null,
        timer: null,
        asking: false,
        nextAt: 0
      }
      projects.set(key, project)
    }
    project.source = source
    return project
  }

  const reread = (project: Project): Promise<void> => {
    project.reading = project.reading.then(async () => {
      project.cards = await readCards(project.source, project.cards)
    })
    return project.reading
  }

  const statesOf = (project: Project, links: Link[]): LinkStateEntry[] => {
    const prs = deps.lastPrs(project.source.root)
    return links.map((link) => ({
      ...link,
      state: stateOf(link, project.source, project.cards, prs)
    }))
  }

  /** Tell each pane of `project` the states that are no longer what it was told. */
  const tell = (project: Project): void => {
    for (const pane of panes.values()) {
      if (pane.project !== project) continue
      const changed = statesOf(project, pane.links).filter(
        (entry) => pane.states.get(keyOf(entry)) !== entry.state
      )
      if (changed.length === 0) continue
      for (const entry of changed) pane.states.set(keyOf(entry), entry.state)
      pane.send(changed)
    }
  }

  const shows = (project: Project, kind: Link['kind']): boolean =>
    [...panes.values()].some(
      (pane) => pane.project === project && pane.links.some((link) => link.kind === kind)
    )

  const asksFor = (project: Project): boolean =>
    project.source.repo !== null && shows(project, 'pr')

  const stopTimer = (project: Project): void => {
    if (project.timer !== null) deps.clearTimeout(project.timer)
    project.timer = null
  }

  /** The age of a read runs from when it landed; after one that did not run, from now. */
  const age = (project: Project, read: PrRead | null): void => {
    const at = read?.status === 'ok' && read.current ? read.current.at : deps.now()
    project.nextAt = Math.max(at + deps.ageMs(), deps.now() + LEAST_WAIT_MS)
  }

  /** Ask now if the age has passed, else set the one timer of the project to when it has. */
  const schedule = (project: Project): void => {
    stopTimer(project)
    if (project.asking || !asksFor(project)) return
    const wait = project.nextAt - deps.now()
    if (wait > 0) {
      project.timer = deps.setTimeout(() => {
        project.timer = null
        schedule(project)
      }, wait)
      return
    }
    project.asking = true
    void deps
      .readPrs(project.source.root)
      .catch(() => null)
      .then((read) => {
        project.asking = false
        age(project, read)
        tell(project)
        schedule(project)
      })
  }

  const cardsChanged = (project: Project): void => {
    if (project.gather !== null) deps.clearTimeout(project.gather)
    project.gather = deps.setTimeout(() => {
      project.gather = null
      void reread(project).then(() => tell(project))
    }, GATHER_MS)
  }

  const stopWatching = (project: Project): void => {
    if (project.gather !== null) deps.clearTimeout(project.gather)
    project.gather = null
    project.watcher?.close()
    project.watcher = null
  }

  /** Another screen's read of a project a pane shows is that pane's news too. */
  const heard = (root: string, read: PrRead): void => {
    for (const project of projects.values()) {
      if (project.asking || resolve(project.source.root) !== root || !asksFor(project)) continue
      age(project, read)
      tell(project)
      schedule(project)
    }
  }

  /** Bring a project's watcher and timer in line with the panes that show it. */
  const settle = (project: Project): void => {
    if (!shows(project, 'card')) stopWatching(project)
    else if (!project.watcher) {
      try {
        project.watcher = deps.watchDir(
          project.source.cardDir,
          () => cardsChanged(project),
          () => stopWatching(project)
        )
      } catch {
        // No watcher to be had: the states are read when a board opens or comes back.
      }
    }
    schedule(project)
    if (panes.size > 0) unheard ??= deps.onRead(heard)
    else {
      unheard?.()
      unheard = null
    }
  }

  const drop = (key: string): void => {
    latest.delete(key)
    const pane = panes.get(key)
    if (!pane) return
    panes.delete(key)
    settle(pane.project)
  }

  return {
    async watch(key, boardPath, links, send) {
      const wanted = statedLinks(links)
      if (wanted.length === 0) {
        drop(key)
        return []
      }
      const mine = ++calls
      latest.set(key, mine)
      const source = await deps.locate(boardPath)
      if (latest.get(key) !== mine) return []
      if (!source) {
        drop(key)
        return []
      }
      const project = projectOf(source)
      if (wanted.some((link) => link.kind === 'card')) await reread(project)
      if (latest.get(key) !== mine) return []

      const before = panes.get(key)?.project
      // Other panes of the project hear of what this read of the cards found.
      tell(project)
      const states = statesOf(project, wanted)
      panes.set(key, {
        project,
        links: wanted,
        states: new Map(states.map((entry) => [keyOf(entry), entry.state])),
        send
      })
      if (before && before !== project) settle(before)
      settle(project)
      return states
    },
    drop,
    dropSender(sender) {
      for (const key of new Set([...latest.keys(), ...panes.keys()])) {
        if (key.startsWith(`${sender}:`)) drop(key)
      }
    },
    closeAll() {
      for (const key of [...panes.keys()]) drop(key)
      latest.clear()
    },
    open: () => ({
      panes: panes.size,
      watchers: [...projects.values()].filter((p) => p.watcher).length,
      timers: [...projects.values()].filter((p) => p.timer !== null).length
    })
  }
}

/**
 * Watch `dir` for changes of the files in it, whether or not it is there yet: until it is, the
 * nearest folder above it is watched for it to appear. One watcher at a time.
 */
export function watchDir(dir: string, changed: () => void, failed: () => void): { close(): void } {
  let watcher: FSWatcher | null = null
  /** The folder watched now, by its path and inode: one made anew under the same name is another. */
  let at = ''

  const nearest = (): string => {
    let here = dir
    while (!existsSync(here) && dirname(here) !== here) here = dirname(here)
    return here
  }

  const close = (): void => {
    watcher?.close()
    watcher = null
    at = ''
  }

  const attach = (): void => {
    const target = nearest()
    const id = `${target}\0${statSync(target).ino}`
    if (id === at) return
    watcher?.close()
    at = id
    watcher = fsWatch(target, { persistent: false }, () => {
      try {
        attach()
      } catch {
        close()
        failed()
        return
      }
      changed()
    })
    watcher.on('error', () => {
      close()
      failed()
    })
    // What was made between the look and the watch is not announced: look once more.
    if (nearest() !== target) attach()
  }

  try {
    attach()
  } catch (error) {
    close()
    throw error
  }
  return { close }
}
