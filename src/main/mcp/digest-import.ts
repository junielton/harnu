/**
 * The import of digests for the sessions from before capture. The operator's: which sessions of a
 * memory qualify, what the run would do, and the run itself, one session at a time, stoppable.
 * Harnu's own ({@link importFirstOpen}): once per repository, the newest sessions into a memory
 * that holds no digest. Either way the page is built and written by the digest engine
 * ({@link ./digest-engine}), through the same write door as a live digest.
 */

import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { promises as fs } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { FolderEntry } from '../folder-model'
import { probeGitMeta } from '../git-probe'
import { ownersOfRemovedFolders } from './removed-folder-owner'
import { DIGEST_GATE, briefSource, digestTargetAllowed, digestWorth } from './digest-core'
import { LONG_IDLE_MS, type ImportArgs, type ImportOutcome } from './digest-engine'
import { readLastMessageAt } from './digest-import-date'
import {
  findBriefEntry,
  hasSessionDigest,
  holdsDigest,
  listDigestNames,
  listSubagentTranscripts,
  readTranscriptFacts
} from './digest-io'
import { hasDigestFile } from './digest-state'
import type { TranscriptFacts } from './digest-transcript'
import { formatMemoryDate, resolveMemoryCheckout } from './memory-core'
import { resolveMemoryLocation } from './memory-store'

/** A session of the fleet model, as the import reads it. */
export interface ImportSession {
  sessionId: string
  transcriptPath: string
  folder: string
  branch: string | null
  title: string
  mtimeMs: number
  sidechain: boolean
}

/** The fleet model's sessions. It already leaves out automation runs and helper calls. */
export function importSessions(folders: readonly FolderEntry[]): ImportSession[] {
  const out: ImportSession[] = []
  for (const f of folders) {
    for (const s of f.sessions) {
      if (!s.fullPath || !s.projectPath || !Number.isFinite(s.fileMtime)) continue
      out.push({
        sessionId: s.sessionId,
        transcriptPath: s.fullPath,
        folder: s.projectPath,
        branch: s.gitBranch || null,
        title: s.summary || s.firstPrompt || '',
        mtimeMs: s.fileMtime,
        sidechain: !!s.isSidechain
      })
    }
  }
  return out
}

/** Why a session of this memory is not imported. */
export type ImportSkip =
  | 'has-digest'
  | 'running'
  | 'too-short'
  | 'off'
  | 'busy'
  /** Git did not answer whether its removed folder was this repository's. */
  | 'unchecked'

export interface ImportCounts {
  written: number
  failed: number
  skipped: Partial<Record<ImportSkip, number>>
}

/** Why a run ended before its last session. */
export type ImportStop = 'operator' | 'off' | 'switch-unreadable'

export type ImportState =
  /** `complete`: the last answer left no session waiting for a digest. */
  | { phase: 'idle'; complete?: true }
  /** Reading the sessions that may be imported; `total` is 0 until they are listed. */
  | { phase: 'scanning'; done: number; total: number }
  /** `folder` asked: the job is the checkout's, the switch that said no is the folder's. */
  | { phase: 'off'; folder: string }
  | { phase: 'nothing'; skipped: ImportCounts['skipped'] }
  | {
      phase: 'ready'
      count: number
      /** The dates of the oldest and newest session to import, `YYYY-MM-DD`. */
      from: string
      to: string
      /** How many ran in a folder that is gone. */
      gone: number
      /** How many ran before the folder's digests were last turned back on. */
      beforeOn: number
      skipped: ImportCounts['skipped']
    }
  | { phase: 'running'; done: number; total: number }
  | { phase: 'done'; total: number; counts: ImportCounts; stopped?: ImportStop; file?: string }
  /** `file` is the switch file that cannot be read, to name it as the rest of the pane does. */
  | { phase: 'error'; reason: 'switch-unreadable' | 'unsafe-root' | 'failed'; file?: string }

export interface ImporterDeps {
  sessions(): Promise<ImportSession[]>
  /** The sessions with a running process now. */
  liveIds(): Promise<ReadonlySet<string>>
  /** The folder's digest switch; throws when the switch file cannot be read. */
  setting(folder: string, ownerRepo?: string): Promise<{ enabled: boolean; since?: string }>
  importSession(args: ImportArgs): Promise<ImportOutcome>
  /** Brings up to date what the writes of a run left for its end: the memory's link index. */
  indexImported(checkout: string): Promise<void>
  now(): number
  /** Gives the rest of the app its turn between two sessions. */
  turn(): Promise<void>
}

export interface DigestImporter {
  /** Counts what an import of this memory would do. Writes nothing. */
  scan(folder: string): Promise<void>
  /** Runs the import last counted; resolves when it ends. */
  start(folder: string): Promise<void>
  /** Ends the count, or the run after the session being written. */
  stop(folder: string): Promise<void>
  /** Puts a finished or unstarted answer away. A count or a run in progress stays. */
  dismiss(folder: string): Promise<void>
  state(folder: string): Promise<ImportState>
  onChange(listener: (checkout: string, state: ImportState) => void): () => void
}

interface Job {
  state: ImportState
  plan: ImportArgs[]
  skipped: ImportCounts['skipped']
  stop: boolean
  complete?: boolean
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.stat(path)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ENOENT'
  }
}

/** The checkout whose memory serves `folder`, without touching the folder. */
async function checkoutOf(folder: string): Promise<string> {
  return resolveMemoryCheckout(folder, (await probeGitMeta(folder)).repoId)
}

/** Whether the session, or a subagent of it, ran a git command that can change history. */
async function ranGit(s: ImportSession, facts: TranscriptFacts): Promise<boolean> {
  const inFacts = (f: TranscriptFacts): boolean =>
    f.gitCalls.length > 0 || f.pending.some((p) => p.kind === 'git')
  if (inFacts(facts)) return true
  for (const path of await listSubagentTranscripts(s.transcriptPath, s.sessionId)) {
    if (inFacts((await readTranscriptFacts(path)).facts)) return true
  }
  return false
}

/** Whether no session is left that a later import could still give its digest. */
const nothingLeft = (skipped: ImportCounts['skipped']): boolean =>
  !skipped.running && !skipped.busy && !skipped.off && !skipped.unchecked

const add = (to: ImportCounts['skipped'], why: ImportSkip): void => {
  to[why] = (to[why] ?? 0) + 1
}

/** A session still running, or too fresh to tell: the live digest is the one to write it. */
const isRunning = (
  s: { sessionId: string; mtimeMs: number },
  live: ReadonlySet<string>,
  now: number
): boolean => live.has(s.sessionId) || now - s.mtimeMs < LONG_IDLE_MS

/** What the engine is asked to import: the session into the memory of `checkout`. */
const importArgs = (s: ImportSession, checkout: string, gone: boolean): ImportArgs => ({
  sessionId: s.sessionId,
  transcriptPath: s.transcriptPath,
  folder: s.folder,
  memoryFolder: checkout,
  gone,
  branch: s.branch,
  title: s.title,
  mtimeMs: s.mtimeMs
})

export function createDigestImporter(deps: ImporterDeps): DigestImporter {
  const jobs = new Map<string, Job>()
  const listeners = new Set<(checkout: string, state: ImportState) => void>()

  const jobOf = (checkout: string): Job => {
    let job = jobs.get(checkout)
    if (!job) {
      job = { state: { phase: 'idle' }, plan: [], skipped: {}, stop: false }
      jobs.set(checkout, job)
    }
    return job
  }

  const set = (checkout: string, state: ImportState): void => {
    jobOf(checkout).state = state
    for (const listener of listeners) listener(checkout, state)
  }

  /** The folder's switch, or why nothing may be imported. */
  const gate = async (folder: string): Promise<'on' | 'off' | { file: string | undefined }> => {
    try {
      return (await deps.setting(folder)).enabled ? 'on' : 'off'
    } catch (err) {
      return { file: (err as { file?: string }).file }
    }
  }
  const unreadable = (file: string | undefined): ImportState => ({
    phase: 'error',
    reason: 'switch-unreadable',
    file
  })

  async function count(checkout: string): Promise<void> {
    const job = jobOf(checkout)
    const all = await deps.sessions()
    const live = await deps.liveIds()

    // One look per folder: many sessions share one. The removed ones are all asked about together,
    // so that a repository's history is walked once.
    const present = new Map<string, Promise<string>>()
    const gone: string[] = []
    for (const folder of new Set(all.map((s) => s.folder))) {
      if (job.stop) break
      if (await exists(folder)) present.set(folder, checkoutOf(folder))
      else gone.push(folder)
    }
    const owners = await ownersOfRemovedFolders(gone, { of: checkout, cancelled: () => job.stop })
    if (job.stop) return set(checkout, { phase: 'idle' })

    // Listed once for the whole count; the engine asks again right before each write.
    const { memoryDir } = await resolveMemoryLocation(checkout)
    const digests = await listDigestNames(memoryDir)
    const skipped: ImportCounts['skipped'] = {}
    const seen = new Set<string>()
    // First what costs nothing to tell, so the progress counts only the transcripts to be read.
    const toRead: {
      s: ImportSession
      gone: boolean
      setting: { enabled: boolean; since?: string }
      /** Its brief page is already written. */
      brief: boolean
    }[] = []
    for (const s of all) {
      if (job.stop) break
      if (s.sidechain || seen.has(s.sessionId)) continue
      const owner = owners.get(s.folder)
      const removed = !!owner
      // Git did not say: counted here, where it may belong, and imported nowhere this time.
      const unchecked = owner?.kind === 'unchecked' && owner.checkouts.includes(checkout)
      const mine = removed
        ? owner.kind === 'owner' && owner.checkout === checkout
        : (await present.get(s.folder)) === checkout
      if (!mine && !unchecked) continue
      seen.add(s.sessionId)
      // A brief page is no digest: the session is read, and it may have grown into a full one.
      const page =
        hasDigestFile(digests, s.sessionId) && (await hasSessionDigest(memoryDir, s.sessionId))
      if (page === true) add(skipped, 'has-digest')
      else if (unchecked) add(skipped, 'unchecked')
      else if (isRunning(s, live, deps.now())) add(skipped, 'running')
      else {
        const setting = await deps.setting(s.folder, removed ? checkout : undefined)
        if (!setting.enabled) add(skipped, 'off')
        else toRead.push({ s, gone: removed, setting, brief: page === 'brief' })
      }
    }

    const plan: { args: ImportArgs; lastAt: number; beforeOn: boolean }[] = []
    const total = toRead.length
    for (let i = 0; i < total && !job.stop; i++) {
      set(checkout, { phase: 'scanning', done: i, total })
      const { s, gone, setting, brief } = toRead[i]!
      const { facts } = await readTranscriptFacts(s.transcriptPath)
      await deps.turn()
      // The live rule. A git call stands for a commit: whether it is its own is read at the write.
      const committed = facts.userTurns < DIGEST_GATE.minUserTurns && (await ranGit(s, facts))
      const { userTurns, answered } = facts
      const worth = digestWorth({ committed, userTurns, answered })
      const held = worth === 'brief' && brief ? await findBriefEntry(memoryDir, s.sessionId) : null
      // A brief page that no longer tells the session as it is gets rewritten.
      if (!worth || (held && (held.full || held.from === briefSource(facts)))) {
        add(skipped, worth ? 'has-digest' : 'too-short')
        continue
      }
      const args = importArgs(s, checkout, gone)
      const lastMessageAt = (await readLastMessageAt(s.transcriptPath)) ?? undefined
      // A git call only guesses at a commit: the write is asked what it would do, so that the
      // number on screen is the number it writes.
      if (committed) {
        const outcome = await deps.importSession({ ...args, lastMessageAt, dryRun: true })
        if (outcome === 'too-short' || outcome === 'has-digest') {
          add(skipped, outcome)
          continue
        }
      }
      const lastAt = lastMessageAt ?? (Date.parse(facts.lastAt ?? '') || s.mtimeMs)
      plan.push({
        args,
        lastAt,
        beforeOn: !!setting.since && lastAt < Date.parse(setting.since)
      })
    }
    if (job.stop) return set(checkout, { phase: 'idle' })
    if (total > 0) set(checkout, { phase: 'scanning', done: total, total })

    // Oldest first, so a run that is stopped leaves a continuous history behind.
    plan.sort((a, b) => a.lastAt - b.lastAt)
    job.plan = plan.map((p) => p.args)
    job.skipped = skipped
    job.complete = plan.length === 0 && nothingLeft(skipped)
    if (plan.length === 0) return set(checkout, { phase: 'nothing', skipped })
    set(checkout, {
      phase: 'ready',
      count: plan.length,
      from: formatMemoryDate(plan[0]!.lastAt),
      to: formatMemoryDate(plan[plan.length - 1]!.lastAt),
      gone: plan.filter((p) => p.args.gone).length,
      beforeOn: plan.filter((p) => p.beforeOn).length,
      skipped
    })
  }

  async function scan(folder: string): Promise<void> {
    const checkout = await checkoutOf(folder)
    const phase = jobOf(checkout).state.phase
    if (phase === 'scanning' || phase === 'running') return
    if (!digestTargetAllowed(checkout, homedir())) {
      return set(checkout, { phase: 'error', reason: 'unsafe-root' })
    }
    // The job is taken before the first wait, so a second count finds it taken, and a stop or a
    // dismissal from here on is about this one.
    const job = jobOf(checkout)
    job.stop = false
    job.complete = false
    set(checkout, { phase: 'scanning', done: 0, total: 0 })
    const switched = await gate(folder)
    if (job.stop) return set(checkout, { phase: 'idle' })
    if (switched === 'off') return set(checkout, { phase: 'off', folder })
    if (switched !== 'on') return set(checkout, unreadable(switched.file))
    try {
      await count(checkout)
    } catch (err) {
      console.error('[memory-digest] import count failed', err)
      const now = await gate(folder)
      set(
        checkout,
        typeof now === 'object' ? unreadable(now.file) : { phase: 'error', reason: 'failed' }
      )
    }
  }

  async function start(folder: string): Promise<void> {
    const checkout = await checkoutOf(folder)
    const job = jobOf(checkout)
    if (job.state.phase !== 'ready') return
    const { plan } = job
    const total = plan.length
    const counts: ImportCounts = { written: 0, failed: 0, skipped: { ...job.skipped } }
    let stopped: ImportStop | undefined
    let file: string | undefined
    job.stop = false
    set(checkout, { phase: 'running', done: 0, total })

    for (let i = 0; i < total; i++) {
      if (i > 0) await deps.turn()
      const switched = await gate(folder)
      if (typeof switched === 'object') {
        stopped = 'switch-unreadable'
        file = switched.file
      } else if (switched === 'off') stopped = 'off'
      else if (job.stop) stopped = 'operator'
      if (stopped) break

      const counted = plan[i]!
      // Read again: the session may have been talked in since the count.
      const lastMessageAt = (await readLastMessageAt(counted.transcriptPath)) ?? undefined
      const args = { ...counted, lastMessageAt }
      let outcome: ImportOutcome | 'running'
      try {
        outcome = isRunning(args, await deps.liveIds(), deps.now())
          ? 'running'
          : await deps.importSession(args)
      } catch (err) {
        console.error('[memory-digest] import failed', err)
        outcome = 'failed'
      }
      if (outcome === 'written') counts.written++
      else if (outcome === 'failed') counts.failed++
      else add(counts.skipped, outcome)
      set(checkout, { phase: 'running', done: i + 1, total })
    }

    if (counts.written > 0) {
      await deps.indexImported(checkout).catch((err) => {
        // The index is a cache the next read brings up to date: the run is not failed for it.
        console.warn('[memory-digest] link index not updated after the import', err)
      })
    }
    job.plan = []
    job.complete = !stopped && counts.failed === 0 && nothingLeft(counts.skipped)
    set(checkout, {
      phase: 'done',
      total,
      counts,
      ...(stopped ? { stopped } : {}),
      ...(file ? { file } : {})
    })
  }

  return {
    scan,
    start,
    async stop(folder) {
      const job = jobOf(await checkoutOf(folder))
      job.stop = true
    },
    async dismiss(folder) {
      const checkout = await checkoutOf(folder)
      const { state, complete } = jobOf(checkout)
      if (state.phase === 'scanning' || state.phase === 'running') return
      set(checkout, complete ? { phase: 'idle', complete: true } : { phase: 'idle' })
    },
    async state(folder) {
      return jobOf(await checkoutOf(folder)).state
    },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}

// ---- A new repository gets its past sessions (capture gaps S-5) ---------------

/** How many sessions an empty memory is given, newest first (D-7). */
export const FIRST_OPEN_SESSIONS = 25
/** The repositories the notice names; the rest are counted. */
const NAMED_REPOSITORIES = 3

export interface FirstOpenNotice {
  folderPath: string
  kind: 'info'
  title: string
  description: string
  titleKey: string
  descriptionKey: string
  params: { folder: string; count: number }
}

export type FirstOpenDeps = Pick<
  ImporterDeps,
  'sessions' | 'liveIds' | 'setting' | 'importSession' | 'indexImported' | 'now' | 'turn'
> & {
  /** The home folder, where what was noted is kept. */
  home: string
  /** A folder nobody's past sessions are read from. `repository`: asked of a whole one. */
  leftOut(folder: string, repository: boolean): Promise<boolean>
  /** The app is closing: no further repository is begun. */
  stopped(): boolean
  notify(notice: FirstOpenNotice): void
}

/** One file per repository under the home folder, which every instance of the app shares. */
const noteFile = (home: string, checkout: string): string =>
  join(home, '.harnu', 'first-import', createHash('sha256').update(checkout).digest('hex'))

/** Creates the file unless it is there: true for the one caller that made it. */
async function createOnce(file: string, text: string): Promise<boolean> {
  try {
    await fs.writeFile(file, text, { flag: 'wx' })
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw err
  }
}

/**
 * What the memory held the first time Harnu looked, answered the same ever after. Asked before
 * every digest write, so that Harnu's own first page does not make a new memory look used.
 */
export async function noteMemory(
  at: { checkout: string; memoryDir: string },
  home: string
): Promise<'empty' | 'held'> {
  const file = noteFile(home, at.checkout)
  const read = (): Promise<string | null> => fs.readFile(file, 'utf8').catch(() => null)
  let answer = await read()
  if (answer === null) {
    const now = (await holdsDigest(at.memoryDir)) ? 'held' : 'empty'
    await fs.mkdir(dirname(file), { recursive: true })
    answer = (await createOnce(file, now)) ? now : await read()
  }
  return answer === 'empty' ? 'empty' : 'held'
}

interface PastSession {
  s: ImportSession
  /** Its folder is no longer there. */
  gone: boolean
}

/** The listed sessions by the checkout whose memory serves them, the newest first. */
async function byCheckout(
  deps: FirstOpenDeps,
  only: string | undefined
): Promise<Map<string, PastSession[]>> {
  const all = (await deps.sessions())
    .filter((s) => !s.sidechain)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
  const present = new Map<string, string>()
  const gone: string[] = []
  for (const folder of new Set(all.map((s) => s.folder))) {
    if (deps.stopped()) break
    if (await exists(folder)) present.set(folder, await checkoutOf(folder))
    else gone.push(folder)
  }
  const owners = await ownersOfRemovedFolders(gone, { of: only, cancelled: deps.stopped })
  const out = new Map<string, PastSession[]>()
  for (const s of all) {
    const owner = owners.get(s.folder)
    const checkout = owner?.kind === 'owner' ? owner.checkout : present.get(s.folder)
    if (!checkout || (only && checkout !== only)) continue
    const list = out.get(checkout) ?? []
    list.push({ s, gone: !!owner })
    out.set(checkout, list)
  }
  return out
}

/** Writes the newest sessions that pass the digest gate; answers how many pages it wrote. */
async function fillMemory(
  deps: FirstOpenDeps,
  checkout: string,
  sessions: readonly PastSession[]
): Promise<number> {
  const seen = new Set<string>()
  let taken = 0
  let written = 0
  for (const { s, gone } of sessions) {
    if (taken >= FIRST_OPEN_SESSIONS || deps.stopped()) break
    if (seen.has(s.sessionId)) continue
    seen.add(s.sessionId)
    try {
      if (isRunning(s, await deps.liveIds(), deps.now())) continue
      if (await deps.leftOut(s.folder, false)) continue
      const setting = await deps.setting(s.folder, gone ? checkout : undefined)
      // The file's time is never before the last activity, so this refuses none too early.
      if (!setting.enabled || (setting.since && s.mtimeMs < Date.parse(setting.since))) continue
      const lastMessageAt = (await readLastMessageAt(s.transcriptPath)) ?? undefined
      const outcome = await deps.importSession({
        ...importArgs(s, checkout, gone),
        lastMessageAt,
        automatic: true
      })
      if (outcome === 'written') written++
      // One that could not be written still has its place, so a failing memory ends the fill.
      if (outcome !== 'too-short' && outcome !== 'off') taken++
    } catch (err) {
      console.warn('[memory-digest] past session not imported', err)
      taken++
    }
    await deps.turn()
  }
  if (written > 0) {
    await deps.indexImported(checkout).catch((err) => {
      console.warn('[memory-digest] link index not updated after the import', err)
    })
  }
  return written
}

function firstOpenNotice(checkouts: readonly string[], count: number): FirstOpenNotice {
  const rest = checkouts.length - NAMED_REPOSITORIES
  const names = checkouts.slice(0, NAMED_REPOSITORIES).map((c) => basename(c))
  const folder = names.join(', ') + (rest > 0 ? ` +${rest}` : '')
  return {
    folderPath: checkouts[0]!,
    kind: 'info',
    title: 'Past sessions added to memory',
    description: `Past sessions of ${folder} added to its memory: ${count}. Open Project memory to read them.`,
    titleKey: 'scheduler.notice.memoryImportTitle',
    descriptionKey: 'scheduler.notice.memoryImportBody',
    params: { folder, count }
  }
}

/**
 * Gives each listed repository whose memory holds no digest its past sessions, once for good:
 * the {@link FIRST_OPEN_SESSIONS} newest that pass the gate, marked `local only`, with no model
 * call, and one notice for all of them. Each repository is noted first and claimed right before it
 * is filled, so a quit leaves the ones not reached for the next start and never fills one twice.
 * With `folder`, only its repository. Answers the pages written.
 */
export async function importFirstOpen(deps: FirstOpenDeps, folder?: string): Promise<number> {
  const only = folder === undefined ? undefined : await checkoutOf(folder)
  const repositories = await byCheckout(deps, only)
  const empty: string[] = []
  for (const checkout of repositories.keys()) {
    try {
      // The memory's own folder is never created again, and never in an unsafe place.
      if (!digestTargetAllowed(checkout, homedir()) || !(await exists(checkout))) continue
      if (await deps.leftOut(checkout, true)) continue
      const at = await resolveMemoryLocation(checkout)
      if ((await noteMemory(at, deps.home)) === 'empty') empty.push(checkout)
    } catch (err) {
      console.warn('[memory-digest] memory not noted', err)
    }
    await deps.turn()
  }

  const filled: string[] = []
  let written = 0
  for (const checkout of empty) {
    if (deps.stopped()) break
    await deps.turn()
    try {
      // A switch nobody can read stops every write: nothing is claimed, the next start asks again.
      await deps.setting(checkout)
      if (!(await createOnce(`${noteFile(deps.home, checkout)}.done`, ''))) continue
      const pages = await fillMemory(deps, checkout, repositories.get(checkout)!)
      if (pages > 0) filled.push(checkout)
      written += pages
    } catch (err) {
      console.warn('[memory-digest] past sessions not imported', err)
    }
  }
  if (written > 0) deps.notify(firstOpenNotice(filled, written))
  return written
}
