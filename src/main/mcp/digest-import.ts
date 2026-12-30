/**
 * The import of digests for the sessions from before capture. The operator's: which sessions of a
 * memory qualify, what the run would do, and the run itself, one session at a time, stoppable.
 * Harnu's own ({@link importFirstOpen}): once per repository, the newest sessions into a memory
 * that holds no digest, kept local until a person asks for them. Either way the page is built and written by the digest engine
 * ({@link ./digest-engine}), through the same write door as a live digest.
 */

import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { promises as fs } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { FolderEntry } from '../folder-model'
import { probeGitMeta } from '../git-probe'
import { runFile } from '../spawn-runner'
import { atomicWriteFile } from './atomic-write'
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
import { resolveMemoryLocation, withPageFileLock } from './memory-store'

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
  /** The home folder, where the sessions kept local are noted; without it there are none. */
  home?: string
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
      /** It has a page of the fill's to take the mark off. */
      lift: boolean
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
      // One the fill kept local is asked for again here: importing it takes the mark off.
      const kept = deps.home !== undefined && (await isKeptLocal(deps.home, s.sessionId))
      // A brief page is no digest: the session is read, and it may have grown into a full one.
      const page =
        hasDigestFile(digests, s.sessionId) && (await hasSessionDigest(memoryDir, s.sessionId))
      const lift = kept && !!page
      if (page === true && !lift) add(skipped, 'has-digest')
      else if (unchecked) add(skipped, 'unchecked')
      else if (isRunning(s, live, deps.now())) add(skipped, 'running')
      else {
        const setting = await deps.setting(s.folder, removed ? checkout : undefined)
        if (!setting.enabled) add(skipped, 'off')
        else toRead.push({ s, gone: removed, setting, brief: page === 'brief', lift })
      }
    }

    const plan: { args: ImportArgs; lastAt: number; beforeOn: boolean }[] = []
    const total = toRead.length
    for (let i = 0; i < total && !job.stop; i++) {
      set(checkout, { phase: 'scanning', done: i, total })
      const { s, gone, setting, brief, lift } = toRead[i]!
      const { facts } = await readTranscriptFacts(s.transcriptPath)
      await deps.turn()
      // The live rule. A git call stands for a commit: whether it is its own is read at the write.
      const committed = facts.userTurns < DIGEST_GATE.minUserTurns && (await ranGit(s, facts))
      const { userTurns, answered } = facts
      const worth = digestWorth({ committed, userTurns, answered })
      const held = worth === 'brief' && brief ? await findBriefEntry(memoryDir, s.sessionId) : null
      // A brief page that no longer tells the session as it is gets rewritten.
      if (!lift && (!worth || (held && (held.full || held.from === briefSource(facts))))) {
        add(skipped, worth ? 'has-digest' : 'too-short')
        continue
      }
      const args = importArgs(s, checkout, gone)
      const lastMessageAt = (await readLastMessageAt(s.transcriptPath)) ?? undefined
      // A git call only guesses at a commit: the write is asked what it would do, so that the
      // number on screen is the number it writes.
      if (committed && !lift) {
        const outcome = await deps.importSession({ ...args, lastMessageAt, dryRun: true })
        if (outcome === 'too-short' || outcome === 'has-digest' || outcome === 'unchecked') {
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

    /** A session kept local loses its mark first; the pages it already has are then its import. */
    const importOne = async (args: ImportArgs): Promise<ImportOutcome> => {
      const { home } = deps
      // Asked for by name: from here on the session is an ordinary one.
      if (home !== undefined) await createOnce(askedFile(home, args.sessionId), '')
      const lift = home !== undefined && (await isKeptLocal(home, args.sessionId))
      if (lift) {
        const { memoryDir } = await resolveMemoryLocation(checkout)
        await liftLocal(home, memoryDir, args.sessionId)
      }
      const outcome = await deps.importSession(args)
      return lift && outcome === 'has-digest' ? 'written' : outcome
    }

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
          : await importOne(args)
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
/** A fill that was cut goes on at later starts: this many in all, the first one included. */
const FIRST_OPEN_STARTS = 3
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
  /** The home folder, where what was noted and done is kept. */
  home: string
  /** A folder nobody's past sessions are read from: a repository, or a session's own. */
  leftOut(folder: string): Promise<boolean>
  /** The app is closing: nothing further is written. */
  stopped(): boolean
  /** False when it could not be posted: the next start says it. */
  notify(notice: FirstOpenNotice): unknown
  /** The process filling; this one when not said. */
  self?: number
}

/** Under the home folder, which every instance of the app shares. */
const fillDir = (home: string): string => join(home, '.harnu', 'first-import')
const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex')
/** One name per repository: its note, its claim and its starts. */
const noteFile = (home: string, checkout: string): string => join(fillDir(home), hashOf(checkout))
/** One file per session the fill wrote and no person has asked for since. */
const localFile = (home: string, sessionId: string): string =>
  join(fillDir(home), 'local', hashOf(sessionId))

/** What the fill writes in a session's note. */
const BY_FILL = 'fill'

/** One file per session a person has asked for: the rules below no longer apply to it. */
const askedFile = (home: string, sessionId: string): string =>
  join(fillDir(home), 'asked', hashOf(sessionId))

/** Whether the session is noted as one whose pages are never sent. */
const isKeptLocal = (home: string, sessionId: string): Promise<boolean> =>
  exists(localFile(home, sessionId))

/** Creates the file unless it is there: true for the one caller that made it. */
async function createOnce(file: string, text: string): Promise<boolean> {
  await fs.mkdir(dirname(file), { recursive: true })
  try {
    await fs.writeFile(file, text, { flag: 'wx' })
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false
    // A disk that refused the words must not leave the name taken.
    await fs.rm(file, { force: true }).catch(() => {})
    throw err
  }
}

/** A person asked for the session: its pages, and the ones it gets from now on, are ordinary. */
async function liftLocal(home: string, memoryDir: string, sessionId: string): Promise<void> {
  for (const dir of ['sessions', 'archive']) {
    const names = await fs.readdir(join(memoryDir, dir)).catch((): string[] => [])
    for (const name of names.filter((n) => hasDigestFile([n], sessionId))) {
      const file = join(memoryDir, dir, name)
      await withPageFileLock(file, async () => {
        const page = await fs.readFile(file, 'utf8')
        const next = page.replace(/^(_Session .*?) · local only( · )/gm, '$1$2')
        if (next === page) return
        const { mode, atime, mtime } = await fs.stat(file)
        await atomicWriteFile(file, next, mode & 0o777)
        // The page keeps its session's time: pages are read newest first.
        await fs.utimes(file, atime, mtime)
      })
    }
  }
  await fs.rm(localFile(home, sessionId), { force: true })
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
    answer = (await createOnce(file, now)) ? now : await read()
  }
  return answer === 'empty' ? 'empty' : 'held'
}

/** A repository's fill: what its first start chose, and what became of each one. */
interface FillClaim {
  /** When the fill began, in epoch ms: what was said before it stays on this computer. */
  began?: number
  /** The sessions to fill from, newest first, never chosen again. */
  sessions: string[]
  /** `written`: a page of the fill's. `dropped`: none is due. The others are still to do. */
  settled: Record<string, 'written' | 'dropped'>
  done?: true
  /** Said, or nothing to say any more. */
  told?: true
}

const claimFile = (home: string, checkout: string): string => `${noteFile(home, checkout)}.fill`

async function readClaim(home: string, checkout: string): Promise<FillClaim | null> {
  let text: string
  try {
    text = await fs.readFile(claimFile(home, checkout), 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  try {
    const claim = JSON.parse(text) as FillClaim
    if (Array.isArray(claim.sessions) && claim.settled) return claim
  } catch {
    // Said below.
  }
  // A damaged claim ends the fill: a page twice is worse than one missing.
  return { sessions: [], settled: {}, done: true, told: true }
}

const saveClaim = (home: string, checkout: string, claim: FillClaim): Promise<void> =>
  atomicWriteFile(claimFile(home, checkout), JSON.stringify(claim), 0o600)

const writtenOf = (claim: FillClaim): number =>
  Object.values(claim.settled).filter((s) => s === 'written').length

/**
 * When the repository's fill began; null when it was never filled. One that ended without a page
 * filled nothing; one still going on counts as filled.
 */
async function fillBegan(home: string, checkout: string): Promise<number | null> {
  const claim = await readClaim(home, checkout)
  if (!claim) return null
  // A damaged claim says neither its time nor its pages: filled, as of the last time it was saved.
  if (claim.began === undefined) return (await fs.stat(claimFile(home, checkout))).mtimeMs
  return claim.done && writtenOf(claim) === 0 ? null : claim.began
}

/**
 * Whether the pages of this session are never sent (S-5): one the fill wrote, a fork of one at any
 * depth, and, in a repository the fill wrote a page in, one holding words from before the fill
 * began. Once true it is noted, so it holds for the session's later entries and for its own forks.
 * A person's request for the session ends it for that session.
 */
export async function keepsLocal(
  home: string,
  session: { sessionId: string; checkout: string; facts: TranscriptFacts }
): Promise<boolean> {
  const { sessionId, checkout, facts } = session
  if (await exists(askedFile(home, sessionId))) return false
  if (await isKeptLocal(home, sessionId)) return true
  let local = false
  for (const source of facts.requestedBy ?? []) {
    local ||= source !== sessionId && (await isKeptLocal(home, source))
  }
  if (!local) {
    const began = await fillBegan(home, checkout)
    const oldest = facts.earliestAt ?? facts.firstAt
    local = began !== null && oldest !== null && Date.parse(oldest) < began
  }
  if (local) await createOnce(localFile(home, sessionId), '')
  return local
}

const startFile = (home: string, checkout: string, n: number): string =>
  `${noteFile(home, checkout)}.start-${n}`

/**
 * When the process of this number started, as the system tells it: `''` where it cannot be asked,
 * null when there is none.
 */
async function startedAt(pid: number): Promise<string | null> {
  try {
    process.kill(pid, 0)
  } catch {
    return null
  }
  try {
    if (process.platform === 'linux') {
      const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8')
      // Field 22; the name before it may hold spaces and parentheses.
      return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? ''
    }
    if (process.platform !== 'win32') {
      // runFile() passes a missing limit on as none at all: Node's own 1 MiB is kept.
      const args = ['-o', 'lstart=', '-p', String(pid)]
      return (await runFile('ps', args, { maxBuffer: 1024 * 1024 })).stdout.trim()
    }
  } catch {
    // Not to be asked: the number alone answers.
  }
  return ''
}

/** The starts counted so far, and whether another process still runs the newest one. */
async function startsOf(
  home: string,
  checkout: string,
  self: number
): Promise<{ starts: number; elsewhere: boolean }> {
  for (let starts = FIRST_OPEN_STARTS; starts > 0; starts--) {
    const text = await fs.readFile(startFile(home, checkout, starts), 'utf8').catch(() => null)
    if (text === null) continue
    const [number = '', ...rest] = text.split(' ')
    const pid = Number(number)
    let elsewhere = false
    if (pid > 0 && pid !== self) {
      // A number another program has now says nothing about the one that wrote it.
      const then = rest.join(' ')
      const now = await startedAt(pid)
      elsewhere = now !== null && (!then || !now || now === then)
    }
    return { starts, elsewhere }
  }
  return { starts: 0, elsewhere: false }
}

/** A file in the memory itself, gone with it: an erased memory ends its fill. */
const begunFile = (memoryDir: string): string => join(memoryDir, '.index', 'first-import')

async function markBegun(memoryDir: string): Promise<void> {
  const dir = join(memoryDir, '.index')
  await fs.mkdir(dir, { recursive: true })
  // A link there could lead anywhere.
  if (!(await fs.lstat(dir)).isDirectory()) throw new Error('.index is not a directory')
  await createOnce(join(dir, '.gitignore'), '*\n')
  await createOnce(begunFile(memoryDir), '')
}

interface PastSession {
  s: ImportSession
  /** Its folder is no longer there. */
  gone: boolean
  /** Git did not say whose that removed folder was. */
  unchecked?: true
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
    const past: PastSession = { s, gone: !!owner }
    let checkouts = [present.get(s.folder)]
    if (owner?.kind === 'owner') checkouts = [owner.checkout]
    else if (owner?.kind === 'unchecked') {
      checkouts = owner.checkouts
      past.unchecked = true
    } else if (owner) checkouts = []
    for (const checkout of checkouts) {
      if (!checkout || (only && checkout !== only)) continue
      out.set(checkout, [...(out.get(checkout) ?? []), past])
    }
  }
  return out
}

/** One chosen session: what became of it, `pending` when a later start is to try again. */
async function fillSession(
  deps: FirstOpenDeps,
  checkout: string,
  past: PastSession | undefined
): Promise<'written' | 'dropped' | 'pending'> {
  // Its transcript is gone, or its removed folder turned out to be another's.
  if (!past) return 'dropped'
  if (past.unchecked) return 'pending'
  const { s, gone } = past
  if (isRunning(s, await deps.liveIds(), deps.now())) return 'dropped'
  if (await deps.leftOut(s.folder)) return 'dropped'
  const setting = await deps.setting(s.folder, gone ? checkout : undefined)
  // The file's time is never before the last activity, so this refuses none too early.
  if (!setting.enabled || (setting.since && s.mtimeMs < Date.parse(setting.since))) return 'dropped'
  const lastMessageAt = (await readLastMessageAt(s.transcriptPath)) ?? undefined
  // Noted before the write: no page of the fill's exists that is not known to be kept local.
  const mine = localFile(deps.home, s.sessionId)
  const fresh = await createOnce(mine, BY_FILL)
  // Its own note from an earlier try, not one a live digest made.
  const earlier = !fresh && (await fs.readFile(mine, 'utf8').catch(() => '')) === BY_FILL
  const outcome = await deps.importSession({
    ...importArgs(s, checkout, gone),
    lastMessageAt,
    automatic: true
  })
  // `has-digest` after an earlier try: its page was written and the start cut before saying so.
  if (outcome === 'written' || (outcome === 'has-digest' && earlier)) return 'written'
  if (outcome !== 'has-digest' && outcome !== 'too-short' && outcome !== 'off') return 'pending'
  if (fresh) await fs.rm(mine, { force: true })
  return 'dropped'
}

/**
 * Goes through what the claim chose until {@link FIRST_OPEN_SESSIONS} have their page, noting each
 * one as it goes. True when none is left for a later start.
 */
async function fillMemory(
  deps: FirstOpenDeps,
  at: { checkout: string; memoryDir: string },
  claim: FillClaim,
  sessions: readonly PastSession[]
): Promise<boolean> {
  const byId = new Map(sessions.map((p) => [p.s.sessionId, p]))
  let taken = 0
  let left = 0
  let written = 0
  for (const id of claim.sessions) {
    if (taken >= FIRST_OPEN_SESSIONS) break
    if (claim.settled[id]) {
      if (claim.settled[id] === 'written') taken++
      continue
    }
    if (deps.stopped()) {
      left++
      break
    }
    if (!(await exists(begunFile(at.memoryDir)))) {
      claim.told = true
      return true
    }
    const outcome = await fillSession(deps, at.checkout, byId.get(id)).catch((err) => {
      console.warn('[memory-digest] past session not imported', err)
      return 'pending' as const
    })
    // One that could not be written keeps its place, so a failing memory ends the pass.
    if (outcome !== 'dropped') taken++
    if (outcome === 'pending') left++
    else {
      claim.settled[id] = outcome
      if (outcome === 'written') written++
      await saveClaim(deps.home, at.checkout, claim)
    }
    await deps.turn()
  }
  if (written > 0) {
    await deps.indexImported(at.checkout).catch((err) => {
      console.warn('[memory-digest] link index not updated after the import', err)
    })
  }
  return left === 0
}

/**
 * One start of a repository's fill: the first one chooses, a later one goes on. Answers the pages
 * written now, or null when another instance is at it.
 */
async function fillRepository(
  deps: FirstOpenDeps,
  at: { checkout: string; memoryDir: string },
  sessions: readonly PastSession[]
): Promise<number | null> {
  const self = deps.self ?? process.pid
  let claim = await readClaim(deps.home, at.checkout)
  const { starts, elsewhere } = await startsOf(deps.home, at.checkout, self)
  if (elsewhere) return null
  if (claim?.done) return 0
  // A switch nobody can read stops every write: no start is counted, the next one asks again.
  await deps.setting(at.checkout)
  const start = starts + 1
  if (start <= FIRST_OPEN_STARTS) {
    if (
      !(await createOnce(
        startFile(deps.home, at.checkout, start),
        `${self} ${(await startedAt(self)) ?? ''}`
      ))
    )
      return null
  }
  if (!claim) {
    claim = {
      began: deps.now(),
      sessions: [...new Set(sessions.map((p) => p.s.sessionId))],
      settled: {}
    }
    await markBegun(at.memoryDir)
    await saveClaim(deps.home, at.checkout, claim)
  }
  const before = writtenOf(claim)
  const complete = start > FIRST_OPEN_STARTS || (await fillMemory(deps, at, claim, sessions))
  if (complete || (start === FIRST_OPEN_STARTS && !deps.stopped())) {
    claim.done = true
    await saveClaim(deps.home, at.checkout, claim)
  }
  return writtenOf(claim) - before
}

function firstOpenNotice(checkouts: readonly string[], count: number): FirstOpenNotice {
  const rest = checkouts.length - NAMED_REPOSITORIES
  const names = checkouts.slice(0, NAMED_REPOSITORIES).map((c) => basename(c))
  const folder = names.join(', ') + (rest > 0 ? ` +${rest}` : '')
  return {
    folderPath: checkouts[0]!,
    kind: 'info',
    title: 'Past sessions added to memory',
    description: `Past sessions of ${folder} added to its memory: ${count}. They were added on this computer only, no model read them. Open Project memory to read them.`,
    titleKey: 'scheduler.notice.memoryImportTitle',
    descriptionKey: 'scheduler.notice.memoryImportBody',
    params: { folder, count }
  }
}

/** One notice for every repository whose fill has ended with pages and was not said yet. */
async function sayFilled(deps: FirstOpenDeps, checkouts: readonly string[]): Promise<void> {
  const unsaid: { checkout: string; claim: FillClaim }[] = []
  let count = 0
  for (const checkout of checkouts) {
    const claim = await readClaim(deps.home, checkout)
    if (!claim?.done || claim.told || writtenOf(claim) === 0) continue
    unsaid.push({ checkout, claim })
    count += writtenOf(claim)
  }
  // A quit posts nothing: the next start says it.
  if (unsaid.length === 0 || deps.stopped()) return
  const names = unsaid.map((u) => u.checkout)
  if ((await deps.notify(firstOpenNotice(names, count))) === false) return
  for (const { checkout, claim } of unsaid) {
    await saveClaim(deps.home, checkout, { ...claim, told: true })
  }
}

/** The repositories being filled by this process: a pid says nothing within one. */
const filling = new Set<string>()

/**
 * Gives each listed repository whose memory holds no digest its past sessions: the
 * {@link FIRST_OPEN_SESSIONS} newest that pass the gate, marked `local only`, with no model call,
 * and one notice. What is to fill is fixed at a repository's first start; a fill cut by a quit, a
 * kill, git without an answer or a disk that refused goes on at the next ones, up to
 * {@link FIRST_OPEN_STARTS} in all, and never writes a page twice or brings a deleted one back.
 * With `folder`, only its repository. Answers the pages written.
 */
export async function importFirstOpen(deps: FirstOpenDeps, folder?: string): Promise<number> {
  const only = folder === undefined ? undefined : await checkoutOf(folder)
  const repositories = await byCheckout(deps, only)
  const empty: { checkout: string; memoryDir: string }[] = []
  for (const checkout of repositories.keys()) {
    try {
      // The memory's own folder is never created again, and never in an unsafe place.
      if (!digestTargetAllowed(checkout, homedir()) || !(await exists(checkout))) continue
      if (await deps.leftOut(checkout)) continue
      const { memoryDir } = await resolveMemoryLocation(checkout)
      const at = { checkout, memoryDir }
      if ((await noteMemory(at, deps.home)) === 'empty') empty.push(at)
    } catch (err) {
      console.warn('[memory-digest] memory not noted', err)
    }
    await deps.turn()
  }

  const held: string[] = []
  let written = 0
  try {
    for (const at of empty) {
      if (deps.stopped()) break
      await deps.turn()
      const key = `${deps.home}\0${at.checkout}`
      if (filling.has(key)) continue
      filling.add(key)
      try {
        const pages = await fillRepository(deps, at, repositories.get(at.checkout)!)
        if (pages !== null) held.push(at.checkout)
        else filling.delete(key)
        written += pages ?? 0
      } catch (err) {
        filling.delete(key)
        console.warn('[memory-digest] past sessions not imported', err)
      }
    }
    await sayFilled(deps, held)
  } finally {
    for (const checkout of held) filling.delete(`${deps.home}\0${checkout}`)
  }
  return written
}
