/**
 * Memory U3 S-4 — the runner at run time (ADR-0031). It looks every few seconds for a repository
 * that is due, and for one that is: waits while someone works there, takes the oldest digest past
 * the watermark, checks the daily budgets, stages it, makes ONE closed call, writes what may be
 * written and keeps a report of what happened. One call at a time across every repository.
 *
 * Nothing here runs for a repository unless the operator turned consolidation on for it.
 *
 * State lives in Harnu's own store (`<userData>/memory-runner/state.json`), keyed by the
 * repository's memory directory, never in the repository.
 */

import { app } from 'electron'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import type { HookTaskEvent } from '../detect/task-state-hub'
import { retractedIds } from '../mcp/memory-entries'
import { markPageSuperseded, parseTypedPage } from '../mcp/memory-pages-core'
import { parseDigestMeta, type DigestMeta } from '../mcp/memory-core'
import {
  archiveDigest,
  archiveName,
  indexAfterWrite,
  readyArchive,
  regenerateIndex,
  resolveMemoryLocation,
  rewritePage,
  updateRollupPage,
  withPageFileLock
} from '../mcp/memory-store'
import { MemoryNotFollowedError } from '../mcp/memory-folder-link'
import {
  PROPOSALS_MAX,
  applyDecision,
  bodyHash,
  liveOn,
  matchSupersede,
  mergeRollup,
  planRollup,
  rollupLinks,
  validateProposal,
  type RawProposal,
  type StagedInput,
  type TickSignals
} from './core'
import { repoActivity } from './idle'
import {
  appendLines,
  highestId,
  asProposal,
  laneCounts,
  loggedDigests,
  locked,
  stateOf,
  takenBack,
  logProblem,
  pagesByProposal,
  pagesFrom,
  unsettled,
  writePage,
  type NewLine,
  type Proposal
} from './proposals'
import {
  CLOSED_CALL_TIMEOUT_MS,
  closedCallArgv,
  closedCallDir,
  closedCallEnv,
  closedCallRouting
} from './policy'
import { nameOf, usesAnotherProvider, type OtherProvider } from './provider'
import { parseReply } from './reply'
import {
  digestMark,
  addTaskEventObserver,
  atomicWriteFile,
  getUserProjectMemoryApproval,
  getUserProjectMemoryConsolidation,
  isFolderDenied,
  parseCard,
  readMissionsDeduped,
  readUserProjects,
  getFleetFolders,
  digestRefusal,
  resolveClaudePath,
  setUserProjectMemoryConsolidation,
  spawnChild,
  rawRm
} from './seam'
import {
  listDigests,
  readStandingTargets,
  sessionOf,
  foldersOfSession,
  lastMessageOfSession,
  stageDigest,
  originCheck
} from './stage'

/** How often the runner looks for a due repository. */
const POLL_MS = 5_000
/** A repository already on when the app starts waits this long for its first tick. */
const FIRST_LOOK_MS = 60_000
/** The beat (D-3): when the next tick is due after one that left nothing waiting, or a skip. */
export const BEAT_MS = 60 * 60_000
/** While digests wait, the next tick is due this long after the last one ended. */
export const DRAIN_MS = 2 * 60_000
/** How often a running call checks that nobody started working in its repository. */
const CANCEL_CHECK_MS = 2_000
/** Days of history the first ticks after turn-on look back over (D-8). */
const BACKFILL_DAYS = 30
/** Charged before a call starts, and the least a call that did not end `ok` costs (AC-20). */
const RESERVE_TOKENS = 500_000
const REPO_DAILY_TOKENS = 4_000_000
const GLOBAL_DAILY_TOKENS = 10_000_000
/** The most digests one rollup pass moves; the rest move the next day. */
export const ROLLUP_PASS_MAX = 5_000
/** Past this much output, what a call prints is not a reply. */
const MAX_REPLY_CHARS = 5_000_000

const BUDGET_NOTICE = 'Memory consolidation paused for today: daily budget reached'
const STATE_NOTICE = 'Memory consolidation paused for today: its saved state could not be read'
const LOG_NOTICE = 'Memory consolidation paused: its proposal log cannot be read or written'
const ROLLUP_NOTICE = 'Old session summaries moved into weekly pages'

export type SkipReason =
  | 'nothing-new'
  | 'repo-working'
  | 'repo-recently-active'
  | 'runner-busy'
  | 'daily-budget'
  | 'global-budget'
  | 'consolidation-off'
  | 'blocked'
  | 'state-unreadable'
  | 'other-provider'
  | 'settings-unreadable'
  | 'transcripts-unreadable'
  | 'digests-off'
  | 'digests-unreadable'
  | 'check-failed'
  | 'log-unreadable'

export type TickStatus = 'ok' | 'error' | 'timeout' | 'stopped'

export type TickReport = {
  /** How many sessions were left out: not answered by Anthropic directly, or unreadable. */
  otherModel?: number
} & (
  | {
      kind: 'memory-sweep'
      at: string
      sessionId: string
      digest: string
      status: TickStatus
      proposed: number
      applied: number
      parked: number
      refused: number
      tokens: number
      costUsd: number
      /** The last digest consolidation is done with, after this tick. */
      watermark: string | null
    }
  | {
      kind: 'memory-sweep'
      at: string
      skipped: SkipReason
      /**
       * With `other-provider` or `settings-unreadable`: the worktree, as the sidebar names it.
       * With `transcripts-unreadable`: the path of the folder that cannot be opened.
       * With `digests-unreadable`: the path of the digest switch file.
       */
      folder?: string
    }
)

/** What the Memory pane shows of a repository's consolidation. */
export interface ConsolidationView {
  enabled: boolean
  /** The main checkout of the folder's repository: whose switch this is. */
  checkout: string
  /** The operator accepts every proposal before it is written. */
  approval: boolean
  /** Proposals parked for the operator. */
  waiting: number
  /** Applied proposals that can still be reverted. */
  applied: number
  lastReport: TickReport | null
  /** The date of the oldest digest still to consolidate. */
  oldestPending: string | null
  pending: number
  /** The part of the proposal log that cannot be read or written. */
  unreadable: string | null
  /** A file or folder that keeps old digests from moving, until a pass gets past it. */
  rollupStuck: string | null
}

interface Counted {
  date: string
  tokens: number
}

interface RepoState {
  lastDigest: string | null
  /** The digests of the watermark's date already done: a later one of that date may sort first. */
  done: string[]
  failures: { digest: string; count: number } | null
  /** The digests the switch keeps back: they wait, also once the watermark is past them. */
  held?: string[]
  proposalSeq: { date: string; n: number }
  spent: Counted
  lastNoticeDate: string | null
  lastReport: TickReport | null
  /** When consolidation was first turned on, and how far back it then looks (D-8). */
  enabledAt: string
  backfillFrom: string
  /** The day this entry was found unreadable and started over: no call for it until the next. */
  heldDate?: string
  /** The sessions left out: not answered by Anthropic directly, or their transcript unreadable. */
  otherModel?: string[]
  /** The day of the last rollup pass that finished and moved something: at most one a day. */
  rolledUp?: string
  /** Set from a pass's first write until the index is rebuilt. */
  unindexed?: boolean
  /** The weeks a rollup could not move: the day it tried, and the file or folder in the way. */
  rollupStuck?: Record<string, { date: string; at: string }>
  /**
   * The size each consolidated digest had when it was read, until it rolls up. A larger one gained
   * text nobody has read, and stays in `sessions/`.
   */
  consolidated?: Record<string, number>
}

interface RunnerState {
  repos: Record<string, RepoState>
  spentAll: Counted
  /** The day an unreadable state was set aside: no call for the rest of it. */
  heldDate?: string
}

interface Location {
  memoryDir: string
  checkout: string
}

export interface NoticeBridge {
  dispatch(command: string, payload: unknown): Promise<unknown>
}

interface Pending {
  name: string
  alone: boolean
  bytes: number
  signals: TickSignals
}

interface Job {
  repo: string
  location: Location
  digest: string
  /** The digest's size as read for this call. */
  bytes: number
  sessionId: string
  staged: StagedInput
  binary: string
  /** Staged without a word of the transcript. */
  alone: boolean
  /** The digests this look found kept back by the digest switch. */
  kept: string[]
}

let notices: NoticeBridge | null = null
let timer: ReturnType<typeof setInterval> | null = null
let unobserve: (() => void) | null = null
let polling: Promise<void> | null = null
let running: { repo: string; done: Promise<void>; stop: (why: StopReason) => void } | null = null
/** The rollup pass under way, so that turning its repository off stops it between two files. */
let rolling: { repo: string; off: boolean } | null = null
/** Repository → when its next tick is due (epoch ms). */
const due = new Map<string, number>()
/** Digest file of before turn-on → whether it was left out, so no pass judges it a second time. */
const judged = new Map<string, boolean>()
/**
 * Digest file → the size it had when it was seen to be marked `brief` or `local only`. The view
 * then need not open it again; one that grew is not known any more.
 */
const markedAt = new Map<string, number>()
/** Sessions whose last hub event carried a failure (the `stopFailure` signal). */
const failed = new Set<string>()

export function setMemoryRunnerNoticeBridge(bridge: NoticeBridge): void {
  notices = bridge
}

// ---- dates -------------------------------------------------------------------

const two = (n: number): string => String(n).padStart(2, '0')

/** `YYYY-MM-DD` in local time: budgets reset at the operator's midnight. */
function localDate(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}

function daysBefore(at: number, days: number): string {
  const d = new Date(at)
  d.setDate(d.getDate() - days)
  return localDate(d.getTime())
}

const dayAfter = (date: string): string => {
  const [y, m, d] = date.split('-').map(Number)
  return localDate(new Date(y, m - 1, d + 1).getTime())
}

/**
 * Whether a count is today's. One dated tomorrow is too: the clock, or the time zone, went back a
 * day, and that gives no fresh budget. A date further ahead was a wrong clock, and is not kept.
 */
const counts = (counted: Counted, date: string): boolean =>
  counted.date === date || counted.date === dayAfter(date)

const spentOn = (counted: Counted, date: string): number =>
  counts(counted, date) ? counted.tokens : 0

const charged = (counted: Counted, date: string, tokens: number): Counted => ({
  date: counts(counted, date) ? counted.date : date,
  tokens: spentOn(counted, date) + tokens
})

// ---- state -------------------------------------------------------------------

const stateFile = (): string => path.join(app.getPath('userData'), 'memory-runner', 'state.json')

const emptyState = (): RunnerState => ({ repos: {}, spentAll: { date: '', tokens: 0 } })

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isRepoState = (r: unknown): boolean =>
  isObject(r) && Array.isArray(r.done) && isObject(r.spent) && isObject(r.proposalSeq)

/**
 * The state a file holds, or null when it does not hold one. An entry that holds none is replaced
 * by a new one held for the day, and `dropped` says so.
 */
function parseState(text: string): { state: RunnerState; dropped: boolean } | null {
  let read: unknown
  try {
    read = JSON.parse(text)
  } catch {
    return null
  }
  if (!isObject(read) || !isObject(read.repos) || !isObject(read.spentAll)) return null
  const state = read as unknown as RunnerState
  const bad = Object.keys(state.repos).filter((dir) => !isRepoState(state.repos[dir]))
  const now = Date.now()
  for (const dir of bad) state.repos[dir] = { ...newRepoState(now), heldDate: localDate(now) }
  return { state, dropped: bad.length > 0 }
}

async function writeState(state: RunnerState): Promise<void> {
  await fs.mkdir(path.dirname(stateFile()), { recursive: true })
  await atomicWriteFile(stateFile(), JSON.stringify(state, null, 2) + '\n', 0o600)
}

/**
 * The stored state. No file is a new start. A file that holds no state is kept aside under another
 * name, never written over, and the runner calls no model for the rest of the day: the watermark,
 * the skipped digests and today's spend are in it. A file that could not be read at all throws.
 */
async function loadState(): Promise<RunnerState> {
  let text: string
  try {
    text = await fs.readFile(stateFile(), 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return emptyState()
    throw err
  }
  const parsed = parseState(text)
  if (parsed && !parsed.dropped) return parsed.state
  await fs.rename(stateFile(), `${stateFile()}.unreadable-${Date.now()}`)
  const next = parsed?.state ?? { ...emptyState(), heldDate: localDate(Date.now()) }
  await writeState(next)
  return next
}

function newRepoState(now: number): RepoState {
  return {
    lastDigest: null,
    done: [],
    failures: null,
    proposalSeq: { date: '', n: 0 },
    spent: { date: '', tokens: 0 },
    lastNoticeDate: null,
    lastReport: null,
    enabledAt: localDate(now),
    backfillFrom: daysBefore(now, BACKFILL_DAYS)
  }
}

let writes: Promise<unknown> = Promise.resolve()

/** One thing at a time on the state file. */
function queued<T>(work: () => Promise<T>): Promise<T> {
  const next = writes.then(work)
  writes = next.catch(() => undefined)
  return next
}

const readState = (): Promise<RunnerState> => queued(loadState)

/** Reads, changes and writes the state, one change at a time. */
function updateState<T>(
  memoryDir: string,
  change: (repo: RepoState, all: RunnerState) => T
): Promise<T> {
  return queued(async () => {
    const state = await loadState()
    const repo = (state.repos[memoryDir] ??= newRepoState(Date.now()))
    const result = change(repo, state)
    await writeState(state)
    return result
  })
}

// ---- which digest ------------------------------------------------------------

/** A held digest the 30-day window has passed: never sent, and no longer waited for. */
const isLetGo = (name: string, repo: RepoState): boolean =>
  !!repo.held?.includes(name) && name.slice(0, 10) < daysBefore(Date.now(), BACKFILL_DAYS)

function isPending(name: string, repo: RepoState): boolean {
  if (isLetGo(name, repo)) return false
  if (!repo.lastDigest || repo.held?.includes(name)) return true
  const date = name.slice(0, 10)
  const watermark = repo.lastDigest.slice(0, 10)
  return date > watermark || (date === watermark && !repo.done.includes(name))
}

/** Moves the watermark past one digest. */
function advance(repo: RepoState, name: string): void {
  const date = name.slice(0, 10)
  const watermark = repo.lastDigest?.slice(0, 10)
  repo.held = repo.held?.filter((waiting) => waiting !== name)
  repo.failures = null
  // One that was kept back behind the watermark moves nothing else.
  if (watermark && date < watermark) return
  if (watermark !== date) repo.done = []
  repo.done.push(name)
  if (!repo.lastDigest || name > repo.lastDigest) repo.lastDigest = name
}

const readOrNull = (file: string): Promise<string | null> =>
  fs.readFile(file, 'utf8').catch(() => null)

const markdownIn = async (dir: string): Promise<string[]> =>
  (await fs.readdir(dir).catch((): string[] => [])).filter((f) => f.endsWith('.md')).sort()

/** What the retrospective signals need from the missions and the cards: the sessions they name. */
interface Board {
  unmet: Set<string>
  redispatched: Set<string>
}

/** Reads the missions and every card once. There can be thousands of cards. */
async function readBoard(at: Location): Promise<Board> {
  const unmet = new Set<string>()
  const { missions } = await readMissionsDeduped([at.checkout], { includeClosed: true })
  for (const { mission } of missions) {
    for (const step of mission.steps) {
      if (step.verifiedBy?.verdict !== 'unmet') continue
      for (const link of step.links) if (link.kind === 'session') unmet.add(link.ref)
    }
  }
  const redispatched = new Set<string>()
  const cards = path.join(at.memoryDir, 'roadmap')
  for (const file of await markdownIn(cards)) {
    const text = await readOrNull(path.join(cards, file))
    if (!text || (text.match(/^dispatched-with:/gm)?.length ?? 0) < 2) continue
    const { session } = parseCard(text, file.slice(0, -3))
    if (session) redispatched.add(session)
  }
  return { unmet, redispatched }
}

/** The board of one pass: read when the first digest needs it, and only then. */
function boardOf(at: Location): () => Promise<Board> {
  let board: Promise<Board> | null = null
  return () => (board ??= readBoard(at))
}

/** The retrospective signals of a digest's session (memory PRD T265). */
export function signalsOf(digestText: string, board: Board): TickSignals {
  const sessionId = sessionOf(digestText)
  return {
    stopFailure: failed.has(sessionId),
    noCommits:
      /^\*\*Commits \(0\)\*\*/m.test(digestText) && !/^\*\*Commits \([1-9]/m.test(digestText),
    unmetCriteria: board.unmet.has(sessionId),
    repeatDispatch: board.redispatched.has(sessionId)
  }
}

const digestFile = (at: Location, name: string): string => path.join(at.memoryDir, 'sessions', name)

const sizeOf = (file: string): Promise<number | null> =>
  fs.stat(file).then(
    (s) => s.size,
    () => null
  )

/**
 * Whether a digest is left out: older than the backfill window, marked as never sent, or written
 * before turn-on with no retrospective signal (D-8). A digest of after turn-on is opened only for
 * its mark, and only by a pass that may send it (`open`); one of before is judged once while the
 * app runs.
 */
async function isLeftOut(
  at: Location,
  repo: RepoState,
  name: string,
  board: () => Promise<Board>,
  open: boolean
): Promise<boolean | 'marked'> {
  const date = name.slice(0, 10)
  if (date < repo.backfillFrom) return true
  const file = digestFile(at, name)
  const before = date < repo.enabledAt
  const known = before ? judged.get(file) : undefined
  if (known !== undefined) return known
  const marked = markedAt.get(file)
  if (marked !== undefined && marked === (await sizeOf(file))) return 'marked'
  if (!before && !open) return false
  const text = await readOrNull(file)
  // One that could not be read is not remembered: of before turn-on it is left out of this pass.
  if (text === null) return before
  if (digestMark(text) !== null) {
    markedAt.set(file, Buffer.byteLength(text))
    return 'marked'
  }
  if (!before) return false
  const left = !Object.values(signalsOf(text, await board())).some(Boolean)
  judged.set(file, left)
  return left
}

/**
 * The digests still to consolidate, oldest first, and those left out before the first of them: the
 * watermark may pass those, and no other. A marked page of today can still grow into a full one
 * under the same name, so the watermark does not pass it yet.
 */
async function sortDigests(
  at: Location,
  repo: RepoState,
  board: () => Promise<Board>,
  open = true
): Promise<{ pending: string[]; leave: string[] }> {
  const pending: string[] = []
  const leave: string[] = []
  const today = localDate(Date.now())
  for (const name of await listDigests(at.memoryDir)) {
    if (!isPending(name, repo)) continue
    const left = await isLeftOut(at, repo, name, board, open)
    if (!left) pending.push(name)
    else if (pending.length === 0 && !(left === 'marked' && name.slice(0, 10) >= today)) {
      leave.push(name)
    }
  }
  return { pending, leave }
}

/**
 * The window counts for a held digest too: past it, it is let go like any digest outside the
 * window. The watermark passes one only while nothing older still waits.
 */
async function letGoHeld(at: Location): Promise<void> {
  if (!(await readState()).repos[at.memoryDir]?.held?.length) return
  const names = await listDigests(at.memoryDir)
  await updateState(at.memoryDir, (repo) => {
    for (const name of names) {
      if (isLetGo(name, repo)) advance(repo, name)
      else if (isPending(name, repo)) break
    }
  })
}

// ---- half-done supersedes ----------------------------------------------------

/**
 * A crash between writing a page and marking what it replaces leaves both live. Completes the mark
 * before anything is staged, for pages the runner wrote on both sides: what a person or a session
 * wrote is never retired here (D-7).
 */
async function completeSupersedes(memoryDir: string): Promise<void> {
  const dir = path.join(memoryDir, 'pages')
  const files: { page: string; content: string }[] = []
  for (const name of await markdownIn(dir)) {
    const content = await readOrNull(path.join(dir, name))
    if (content !== null) files.push({ page: `pages/${name.slice(0, -3)}`, content })
  }
  const retracted = retractedIds(files)
  const pages = files.flatMap((f) => {
    const page = parseTypedPage(f.content)
    return page ? [{ file: path.join(memoryDir, `${f.page}.md`), fields: page.fields }] : []
  })
  let marked = false
  for (const { fields } of pages) {
    if (fields.author !== 'worker' || !fields.supersedes || fields.retracted) continue
    const old = pages.find((p) => p.fields.id === fields.supersedes)
    if (!old || old.fields.author !== 'worker') continue
    await withPageFileLock(old.file, async () => {
      const content = await readOrNull(old.file)
      const next = content === null ? null : markPageSuperseded(content, fields.id, retracted)
      if (next === null) return
      await rewritePage(memoryDir, old.file, next)
      marked = true
    })
  }
  if (marked) await indexAfterWrite(memoryDir, Date.now())
}

// ---- reports -----------------------------------------------------------------

async function skip(at: Location, reason: SkipReason, where?: { folder: string }): Promise<void> {
  await updateState(at.memoryDir, (repo) => {
    const now = new Date().toISOString()
    repo.lastReport = { kind: 'memory-sweep', at: now, skipped: reason, ...where }
  })
}

/** A skip that lasts the day, told to the operator once per repository. */
async function pausedSkip(
  folder: string,
  at: Location,
  reason: 'daily-budget' | 'global-budget' | 'state-unreadable' | 'log-unreadable',
  file?: string
): Promise<void> {
  const today = localDate(Date.now())
  const tell = await updateState(at.memoryDir, (repo) => {
    repo.lastReport = { kind: 'memory-sweep', at: new Date().toISOString(), skipped: reason }
    if (repo.lastNoticeDate === today) return false
    repo.lastNoticeDate = today
    return true
  })
  if (!tell || !notices) return
  await notices
    .dispatch('notify.push', {
      folderPath: folder,
      title:
        reason === 'state-unreadable'
          ? STATE_NOTICE
          : reason === 'log-unreadable'
            ? LOG_NOTICE
            : BUDGET_NOTICE,
      ...(file ? { description: file } : {}),
      kind: 'warning'
    })
    .catch(() => undefined)
}

// ---- the digest switch -------------------------------------------------------

/** Why the digest switch keeps a session back: off where it ran, or nobody can read it. */
type DigestHold =
  | { why: 'digests-off'; where?: { folder: string } }
  | { why: 'digests-unreadable'; where: { folder: string } }

/**
 * The digest switch of the folder a session ran in, asked as a digest write asks it. Held where it
 * is off: a removed worktree keeps its own value, and a session no folder lists goes by the
 * repository's. `alone` where the session was last talked in before digests were turned on again,
 * so only its digest may be sent.
 */
async function digestGate(
  sessionId: string,
  checkout: string
): Promise<DigestHold | 'alone' | null> {
  const known = await foldersOfSession(sessionId)
  const folders = known.length > 0 ? known : [checkout]
  const ask = (folder: string, lastAt: string | null): ReturnType<typeof digestRefusal> =>
    digestRefusal({ folder, ownerRepo: checkout, lastAt })
  try {
    let turnedOnAgain = false
    for (const folder of folders) {
      const refused = await ask(folder, null)
      // Not known holds it too: what cannot be told to be on is not sent.
      if (refused === 'off' || refused === 'unknown') {
        // With the repository itself off the line names no folder.
        if ((await ask(checkout, null)) === 'off') return { why: 'digests-off' }
        const name = await nameOf(folder, await getFleetFolders())
        return { why: 'digests-off', where: { folder: name } }
      }
      turnedOnAgain ||= refused === 'before-on'
    }
    if (!turnedOnAgain) return null
    const said = await lastMessageOfSession(sessionId, checkout)
    const lastAt = said === null ? null : new Date(said).toISOString()
    for (const folder of folders) if (await ask(folder, lastAt)) return 'alone'
    return null
  } catch (err) {
    // The switch names its file when it cannot be read; anything else is a failed check.
    const file = (err as { file?: unknown }).file
    if (typeof file !== 'string') throw err
    return { why: 'digests-unreadable', where: { folder: file } }
  }
}

// ---- the call ----------------------------------------------------------------

/** Why the operator's settings say no call may run for a folder, and nothing be written for it. */
type Refusal = 'consolidation-off' | 'blocked'

type StopReason = Refusal | 'repo-working' | 'repo-recently-active' | 'quit'

/** Why a call was not sent at all: its process never started. */
type NotSent =
  | StopReason
  | 'other-provider'
  | 'settings-unreadable'
  | 'digests-off'
  | 'digests-unreadable'
  /** Turned on again since it was staged: the next look stages it anew. */
  | 'digests-switched'
  | 'check-failed'

/** The skip a held repository reports. */
const heldAs = ({
  folder,
  unreadable
}: OtherProvider): { why: NotSent & SkipReason; where?: { folder: string } } => ({
  why: unreadable ? 'settings-unreadable' : 'other-provider',
  where: folder ? { folder } : undefined
})

/** Whether the repository's memory has closed since it was last asked. */
const closedSince = (folder: string): Promise<boolean> =>
  resolveMemoryLocation(folder).then(
    () => false,
    (err) => {
      if (err instanceof MemoryNotFollowedError) return true
      throw err
    }
  )

async function refusal(folder: string): Promise<Refusal | null> {
  if (!(await getUserProjectMemoryConsolidation(folder))) return 'consolidation-off'
  const denied = (await readUserProjects()).projects.filter((p) => p.agentDenied).map((p) => p.path)
  return isFolderDenied(folder, denied, os.homedir()) ? 'blocked' : null
}

interface Ending {
  how: 'exit' | 'timeout' | 'stopped' | 'overflow' | 'no-start' | 'not-sent'
  why?: NotSent
  where?: { folder: string }
  code: number
  stdout: string
}

const NOT_STARTED: Ending = { how: 'no-start', code: 1, stdout: '' }

/** One closed call in an empty directory, the staged input on its standard input. */
async function closedCall(
  job: Job,
  onStop: (stop: (why: StopReason) => void) => void
): Promise<Ending> {
  const { checkout } = job.location
  const routing = await closedCallRouting(checkout)
  const cwd = closedCallDir(app.getPath('userData'))
  await rawRm(cwd, { recursive: true, force: true })
  await fs.mkdir(cwd, { recursive: true })

  // The last look before the process exists: a stop asked for from here on finds it. The slow
  // question first, then the switch and the block, with nothing awaited after them.
  let asked: StopReason | null = null
  let stop = (why: StopReason): void => {
    asked = why
  }
  onStop((why) => stop(why))
  const notSent = (why: NotSent, where?: { folder: string }): Ending => {
    return { how: 'not-sent', why, where, code: 1, stdout: '' }
  }
  let other: OtherProvider | null
  let no: Refusal | null
  let gate: DigestHold | 'alone' | null
  try {
    other = await usesAnotherProvider(job.repo, checkout)
    gate = await digestGate(job.sessionId, checkout)
    no = await refusal(job.repo)
  } catch {
    return notSent('check-failed')
  }
  const stopped = asked ?? no
  if (stopped) return notSent(stopped)
  if (gate === 'alone') {
    if (!job.alone) return notSent('digests-switched')
  } else if (gate) {
    return notSent(gate.why, gate.where)
  }
  if (other) {
    const held = heldAs(other)
    return notSent(held.why, held.where)
  }

  return new Promise((resolve) => {
    let stdout = ''
    let printed = 0
    let settled = false
    const child = spawnChild(job.binary, closedCallArgv(routing), {
      cwd,
      env: closedCallEnv(process.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      priority: os.constants.priority.PRIORITY_LOW
    })
    const end = (how: Ending['how'], code = 1, why?: StopReason): void => {
      if (settled) return
      settled = true
      clearTimeout(limit)
      clearInterval(watch)
      if (how !== 'exit') child.kill('SIGKILL')
      resolve({ how, why, code, stdout: how === 'exit' ? stdout : '' })
    }
    const limit = setTimeout(() => end('timeout'), CLOSED_CALL_TIMEOUT_MS)
    // A look that fails says nothing: the next one is two seconds away.
    const watch = setInterval(() => {
      void refusal(job.repo)
        .then(async (no) => no ?? (await repoActivity(checkout, Date.now())))
        .then((why) => why && end('stopped', 1, why))
        .catch(() => undefined)
    }, CANCEL_CHECK_MS)
    child.on('error', () => end('no-start'))
    child.on('close', (code: number | null) => end('exit', code ?? 1))
    // Both streams are read so the process never blocks on a full pipe. One that goes on printing
    // is not replying, and is stopped.
    const heard = (chunk: { length: number }): boolean => {
      printed += chunk.length
      if (printed > MAX_REPLY_CHARS) end('overflow')
      return !settled
    }
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      if (heard(chunk)) stdout += chunk
    })
    child.stderr?.on('data', heard)
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(job.staged.text)
    stop = (reason) => end('stopped', 1, reason)
  })
}

interface Tally {
  proposed: number
  applied: number
  parked: number
  refused: number
}

/** The next `n` proposal ids of a repository, `p-<date>-<seq>`. */
async function mintIds(memoryDir: string, n: number): Promise<string[]> {
  const today = localDate(Date.now())
  // The saved counter can be gone, and the log cannot say an id twice.
  const logged = await highestId(memoryDir, today)
  const first = await updateState(memoryDir, (repo) => {
    const last = Math.max(repo.proposalSeq.date === today ? repo.proposalSeq.n : 0, logged)
    repo.proposalSeq = { date: today, n: last + n }
    return last + 1
  })
  return Array.from({ length: n }, (_, i) => `p-${today}-${String(first + i).padStart(4, '0')}`)
}

const digestPage = (name: string): string => `sessions/${name.slice(0, -3)}`

/**
 * Writes or parks every proposal the log holds as `proposed`, all judged against one snapshot
 * (AC-21). The switch and the block are read again before each: `halted` says which one ended it,
 * and what is left stays `proposed` for the next tick.
 */
async function settleProposals(
  folder: string,
  memoryDir: string,
  pending: Proposal[]
): Promise<Omit<Tally, 'proposed'> & { halted: Refusal | null }> {
  const done = { applied: 0, parked: 0, refused: 0 }
  if (pending.length === 0) return { ...done, halted: null }
  const own = await pagesFrom(memoryDir, new Set(pending.map((p) => p.content.digest!)))
  const standing = (await readStandingTargets(memoryDir)).filter((t) => !own.has(t.page))
  // A page with no log line yet is one a restart cut off right after it was written.
  const written = await pagesByProposal(memoryDir)
  const settle = async (p: Proposal): Promise<void> => {
    // A read of the lane may have finished it since it was listed.
    const state = await stateOf(memoryDir, p.id)
    if (state !== 'proposed') {
      if (state === 'applied') done.applied++
      return
    }
    const { content } = p
    const about = {
      id: p.id,
      actor: 'runner' as const,
      digest: content.digest,
      spans: content.spans
    }
    const proposal = asProposal(content)
    const match = matchSupersede(proposal, liveOn(standing, content.date!))
    const refuse = async (code: 'DUPLICATE' | 'WRITE_FAILED'): Promise<void> => {
      done.refused++
      await appendLines(memoryDir, [
        { id: p.id, actor: 'runner', state: 'refused', code, digest: content.digest }
      ])
    }
    let page = written.get(p.id)
    if (!page) {
      if (match && 'duplicate' in match) {
        await refuse('DUPLICATE')
        return
      }
      const approvalOn = await getUserProjectMemoryApproval(folder)
      const decided = applyDecision(proposal, match, {
        approvalOn,
        takenBack: isTakenBack(proposal)
      })
      if (decided.decision === 'park') {
        done.parked++
        const { kind, title, body } = content
        await appendLines(memoryDir, [
          { ...about, state: 'parked', reason: decided.reason, kind, title, body }
        ])
        return
      }
      const result = await writePage(memoryDir, p, {
        author: 'worker',
        supersedes: match?.target.id,
        now: Date.now()
      }).catch(() => ({ ok: false }) as const)
      if (!result.ok) {
        await refuse('WRITE_FAILED')
        return
      }
      page = result.page
    }
    done.applied++
    await appendLines(memoryDir, [{ ...about, state: 'applied', page }])
  }
  const isTakenBack = await takenBack(memoryDir)
  for (const p of pending) {
    const halted = await refusal(folder)
    if (halted) return { ...done, halted }
    // The page and its line are one step, so a read of the lane cannot log the page in between.
    await locked(memoryDir, () => settle(p))
  }
  return { ...done, halted: await refusal(folder) }
}

/**
 * Checks a reply, logs every proposal of it in one write, then settles them. A reply that reaches
 * the log is never asked for again; one of a repository turned off or blocked by now reaches
 * nothing.
 */
async function apply(
  job: Job,
  raw: RawProposal[]
): Promise<{ tally: Tally; halted: Refusal | null }> {
  const tally: Tally = { proposed: raw.length, applied: 0, parked: 0, refused: 0 }
  const { memoryDir } = job.location
  const digest = job.staged.digestPage
  const live = liveOn(await readStandingTargets(memoryDir), job.staged.date)
  const seen = new Set<string>()
  const lines: Omit<NewLine, 'id'>[] = []
  for (const [index, proposal] of raw.entries()) {
    // Checking one is synchronous work over the whole staged input: typing gets a turn between two.
    await nextTurn()
    const refused = (code: NewLine['code']): void => {
      tally.refused++
      lines.push({ actor: 'runner', state: 'refused', code, digest })
    }
    const checked = index < PROPOSALS_MAX ? validateProposal(proposal, job.staged) : null
    if (!checked?.ok) {
      refused(checked ? checked.code : 'PROPOSAL_LIMIT')
      continue
    }
    const p = checked.proposal
    const twin = [p.kind, p.title.toLowerCase(), bodyHash(p.body)].join('\n')
    const match = matchSupersede(p, live)
    if (seen.has(twin) || (match && 'duplicate' in match)) {
      refused('DUPLICATE')
      continue
    }
    seen.add(twin)
    const { evidence, ...text } = p
    lines.push({
      actor: 'runner',
      state: 'proposed',
      digest,
      spans: evidence,
      ...text,
      date: job.staged.date,
      sessionId: job.sessionId
    })
  }
  const off = await refusal(job.repo)
  if (off) return { tally, halted: off }
  const ids = await mintIds(memoryDir, lines.length)
  await appendLines(
    memoryDir,
    lines.map((line, i) => ({ ...line, id: ids[i] }))
  )
  const mine = new Set(ids)
  const done = await settleProposals(
    job.repo,
    memoryDir,
    (await unsettled(memoryDir)).filter((p) => mine.has(p.id))
  )
  tally.applied = done.applied
  tally.parked = done.parked
  tally.refused += done.refused
  return { tally, halted: done.halted }
}

/** The call of one job, its charge, what it wrote and its report. Returns when the next is due. */
export async function tick(
  job: Job,
  onStop: (stop: (why: StopReason) => void) => void
): Promise<number> {
  const { memoryDir } = job.location
  const started = localDate(Date.now())
  // Charged before the call, so a quit or a crash in the middle of it still counts.
  await updateState(memoryDir, (repo, all) => {
    repo.spent = charged(repo.spent, started, RESERVE_TOKENS)
    all.spentAll = charged(all.spentAll, started, RESERVE_TOKENS)
  })

  const ended = await closedCall(job, onStop).catch(() => NOT_STARTED)
  if (ended.how === 'not-sent') {
    // Nothing was spent, and the digest waits. A quit, or digests turned on again since it was
    // staged, leaves the last report as it is.
    await updateState(memoryDir, (repo, all) => {
      repo.spent = charged(repo.spent, started, -RESERVE_TOKENS)
      all.spentAll = charged(all.spentAll, started, -RESERVE_TOKENS)
      const why = ended.why as NotSent
      if (why === 'quit' || why === 'digests-switched') return
      const now = new Date().toISOString()
      repo.lastReport = { kind: 'memory-sweep', at: now, skipped: why, ...ended.where }
    })
    return ended.why === 'digests-switched' ? DRAIN_MS : BEAT_MS
  }
  // The app is quitting: the charge stays, and the report is still the last tick's.
  if (ended.why === 'quit') return BEAT_MS

  const reply = parseReply(ended.stdout)
  const ok = ended.how === 'exit' && ended.code === 0 && reply.ok
  const status: TickStatus = ok
    ? 'ok'
    : ended.how === 'timeout'
      ? 'timeout'
      : ended.how === 'stopped'
        ? 'stopped'
        : 'error'
  // A process that never started spent nothing, and says nothing about the digest.
  const ran = ended.how !== 'no-start'
  const tokens = ok ? reply.tokens : ran ? Math.max(reply.tokens, RESERVE_TOKENS) : 0
  // The call can be long: the memory is asked again before anything of it is read or written.
  if (await closedSince(job.repo)) {
    await updateState(memoryDir, (repo, all) => {
      repo.spent = charged(repo.spent, started, tokens - RESERVE_TOKENS)
      all.spentAll = charged(all.spentAll, started, tokens - RESERVE_TOKENS)
      const at = new Date().toISOString()
      repo.lastReport = { kind: 'memory-sweep', at, skipped: 'check-failed' }
    })
    return BEAT_MS
  }
  // The log broke while the model was answering: nothing is written from a reply it cannot hold.
  const unreadable = await logProblem(memoryDir)
  if (unreadable) {
    await updateState(memoryDir, (repo, all) => {
      repo.spent = charged(repo.spent, started, tokens - RESERVE_TOKENS)
      all.spentAll = charged(all.spentAll, started, tokens - RESERVE_TOKENS)
    })
    await pausedSkip(job.repo, job.location, 'log-unreadable', unreadable)
    return BEAT_MS
  }
  const none = { proposed: 0, applied: 0, parked: 0, refused: 0 }
  const { tally, halted } = ok
    ? await apply(job, reply.proposals)
    : {
        tally: none,
        halted: ended.why === 'consolidation-off' || ended.why === 'blocked' ? ended.why : null
      }
  /** What this tick leaves behind it in the queue. */
  const settle = (repo: RepoState): void => {
    // Turned off or blocked: the digest waits.
    if (halted) return
    if (ok) {
      advance(repo, job.digest)
      // What was read, so that a rollup leaves a digest that grew after it.
      repo.consolidated = { ...repo.consolidated, [job.digest]: job.bytes }
    } else if (ran && status !== 'stopped') {
      const count = repo.failures?.digest === job.digest ? repo.failures.count + 1 : 1
      if (count >= 2) advance(repo, job.digest)
      else repo.failures = { digest: job.digest, count }
    }
  }
  // Read before the report is written: whoever reads it finds the runner about to be free.
  const before = (await readState()).repos[memoryDir]
  // The second failure of a digest gives it up, and the log says so.
  if (!ok && !halted && ran && status !== 'stopped' && before?.failures?.digest === job.digest) {
    const [id] = await mintIds(memoryDir, 1)
    await appendLines(memoryDir, [
      {
        id,
        actor: 'runner',
        state: 'refused',
        code: 'TICK_FAILED',
        digest: digestPage(job.digest)
      }
    ])
  }
  const ahead = structuredClone(before)
  settle(ahead)
  const more =
    ran &&
    (await sortDigests(job.location, ahead, boardOf(job.location))
      // One found kept back just now is no reason to look again soon.
      .then(({ pending }) => pending.some((name) => !job.kept.includes(name)))
      .catch(() => false))

  await updateState(memoryDir, (repo, all) => {
    repo.spent = charged(repo.spent, started, tokens - RESERVE_TOKENS)
    all.spentAll = charged(all.spentAll, started, tokens - RESERVE_TOKENS)
    settle(repo)
    // The report of a halted tick says which of the two halted it.
    if (halted) {
      repo.lastReport = { kind: 'memory-sweep', at: new Date().toISOString(), skipped: halted }
      return
    }
    repo.lastReport = {
      kind: 'memory-sweep',
      at: new Date().toISOString(),
      sessionId: job.sessionId,
      digest: job.digest,
      status,
      ...tally,
      tokens,
      costUsd: reply.costUsd,
      watermark: repo.lastDigest
    }
  })
  return more ? DRAIN_MS : BEAT_MS
}

// ---- weekly rollups ----------------------------------------------------------

/** What a pass moves: each eligible week and its digests, oldest first, up to the bound. */
async function rollupWeeks(
  at: Location,
  repo: RepoState,
  skipped: (week: string) => boolean
): Promise<Array<{ week: string; stems: string[] }>> {
  const metas = (await listDigests(at.memoryDir)).map((name) => parseDigestMeta(name, ''))
  const weeks = planRollup(metas, {
    today: localDate(Date.now()),
    watermark: repo.lastDigest,
    backfillFrom: repo.backfillFrom
  })
  const out: Array<{ week: string; stems: string[] }> = []
  let room = ROLLUP_PASS_MAX
  for (const { week, digests } of weeks) {
    const stems = digests.map((page) => page.slice('sessions/'.length))
    // Behind the watermark by name, yet written late on its date: it still waits for its call.
    const waits = stems.some(
      (stem) => stem.slice(0, 10) >= repo.backfillFrom && isPending(`${stem}.md`, repo)
    )
    if (waits || room === 0 || skipped(week)) continue
    out.push({ week, stems: stems.slice(0, room) })
    room -= out[out.length - 1].stems.length
  }
  return out
}

/** A path as the operator knows it: from the repository's checkout when it is inside. */
function shownPath(at: Location, file: string): string {
  const inside = path.relative(at.checkout, file)
  return inside.startsWith('..') ? file : inside
}

/**
 * The digests the weekly pages list that are in `archive/`, and the pages listing them. Read off
 * the disk, so that a pass that was stopped is counted too.
 */
async function rolledSoFar(at: Location): Promise<{ digests: number; pages: number }> {
  const dir = path.join(at.memoryDir, 'sessions')
  const archived = new Set(await markdownIn(path.join(at.memoryDir, 'archive')))
  let digests = 0
  let pages = 0
  for (const name of await markdownIn(dir)) {
    if (!name.startsWith('rollup-')) continue
    const listed = rollupLinks((await readOrNull(path.join(dir, name))) ?? '').filter((link) =>
      archived.has(`${link.slice('archive/'.length)}.md`)
    ).length
    digests += listed
    if (listed > 0) pages++
  }
  return { digests, pages }
}

/** The one word about the move, after a repository's first. */
async function tellRollup(
  folder: string,
  at: Location,
  moved: { digests: number; pages: number }
): Promise<void> {
  const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`
  await notices
    ?.dispatch('notify.push', {
      folderPath: folder,
      title: ROLLUP_NOTICE,
      description: `${moved.digests} session ${moved.digests === 1 ? 'summary' : 'summaries'} went into ${count(moved.pages, 'weekly page')}. Nothing was deleted; the originals are in ${shownPath(at, path.join(at.memoryDir, 'archive'))}.`,
      kind: 'info'
    })
    .catch(() => undefined)
}

/** A digest's text, or null when it is gone or is no file. Any other failure is the week's. */
const digestOrGone = (file: string): Promise<string | null> =>
  fs.readFile(file, 'utf8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT' || err.code === 'EISDIR') return null
    throw err
  })

/**
 * The file or folder a failed week points the operator to: what the error names, or `working` when
 * it names none. A name that was never made stands for the folder it could not be made in.
 */
async function inTheWay(at: Location, err: unknown, working: string): Promise<string> {
  const { dest, path: source } = err as NodeJS.ErrnoException & { dest?: string }
  const file = dest ?? source ?? working
  const there = await fs.lstat(file).catch(() => null)
  return shownPath(at, there ? file : path.dirname(file))
}

/**
 * Folds old digests into their week's page and moves them to `archive/`, with no call. The page
 * is written before its first move, so a pass that stops anywhere is finished by the next one.
 * It answers why it stopped early, and null otherwise.
 */
async function rollUp(folder: string, at: Location): Promise<SkipReason | 'quit' | null> {
  // Made when missing: a repository held back from its call may have no entry yet.
  const before = await updateState(at.memoryDir, (repo) => repo)
  const today = localDate(Date.now())
  // As with the budgets, a clock set back a day still counts as the same day.
  if (before.rolledUp === today || before.rolledUp === dayAfter(today)) return null

  const pass = (rolling = { repo: folder, off: false })
  let checked = Date.now()
  /** Why the pass must stop before its next file. */
  const halted = async (): Promise<SkipReason | 'quit' | null> => {
    await nextTurn()
    if (!timer) return 'quit'
    if (pass.off) return 'consolidation-off'
    if (Math.abs(Date.now() - checked) < CANCEL_CHECK_MS) return null
    checked = Date.now()
    return (await refusal(folder)) ?? (await repoActivity(at.checkout, Date.now()))
  }

  // A week that failed is tried again the next day, and holds nothing else back.
  const failedToday = (date: string): boolean => date === today || date === dayAfter(today)

  const gone: string[] = []
  let stopped: SkipReason | 'quit' | null = null
  try {
    const plan = await rollupWeeks(at, before, (week) =>
      failedToday(before.rollupStuck?.[week]?.date ?? '')
    )
    weeks: for (const { week, stems } of plan) {
      let working = path.join(at.memoryDir, 'sessions')
      try {
        const found: Array<{ name: string; stem: string; as: string; meta: DigestMeta }> = []
        for (const stem of stems) {
          if ((stopped = await halted())) break weeks
          const name = `${stem}.md`
          working = digestFile(at, name)
          const text = await digestOrGone(working)
          // Grown since it was consolidated: what was added has not been read.
          if (
            text === null ||
            Buffer.byteLength(text) > (before.consolidated?.[name] ?? Infinity)
          ) {
            continue
          }
          const as = await archiveName(at.memoryDir, stem)
          const meta = { ...parseDigestMeta(name, text), file: `sessions/${as}.md` }
          found.push({ name, stem, as, meta })
        }
        if (found.length > 0) {
          working = path.join(at.memoryDir, 'archive')
          await readyArchive(at.memoryDir)
          await updateState(at.memoryDir, (repo) => {
            repo.unindexed = true
          })
          const metas = found.map((d) => d.meta)
          working = path.join(at.memoryDir, 'sessions', `rollup-${week}.md`)
          await updateRollupPage(at.memoryDir, week, (page) =>
            mergeRollup(page, week, metas, today)
          )
          for (const { name, stem, as } of found) {
            if ((stopped = await halted())) break weeks
            working = path.join(at.memoryDir, 'archive', `${as}.md`)
            await archiveDigest(at.memoryDir, stem, as)
            gone.push(name)
          }
        }
        await updateState(at.memoryDir, (repo) => {
          delete repo.rollupStuck?.[week]
        })
      } catch (err) {
        console.warn(`[memory-runner] rollup of ${week} failed:`, (err as Error).message)
        const blocked = { date: today, at: await inTheWay(at, err, working) }
        await updateState(at.memoryDir, (repo) => {
          repo.rollupStuck = { ...repo.rollupStuck, [week]: blocked }
        })
      }
    }

    const wrote = (await readState()).repos[at.memoryDir].unindexed === true
    if (wrote) await regenerateIndex(at.memoryDir, Date.now())
    // A pass that moved nothing leaves no day behind: `rolledUp` is unset until a first move.
    const moved = wrote && !stopped ? await rolledSoFar(at) : null
    const done = moved !== null && moved.digests > 0
    if (done && before.rolledUp === undefined) await tellRollup(folder, at, moved)
    await updateState(at.memoryDir, (repo) => {
      delete repo.unindexed
      for (const name of gone) delete repo.consolidated?.[name]
      if (done) repo.rolledUp = today
      // After a whole pass, a week not tried today is one that is no longer to be moved.
      for (const [week, { date }] of Object.entries(repo.rollupStuck ?? {})) {
        if (!stopped && !failedToday(date)) delete repo.rollupStuck?.[week]
      }
    })
  } catch (err) {
    // A pass that fails is tried again at the next look; it must not keep the ticks from running.
    console.warn('[memory-runner] rollup failed:', (err as Error).message)
  } finally {
    rolling = null
  }
  return stopped
}

/** Everything that comes before a call: the reasons not to make one, then the staged input. */
async function prepare(folder: string, at: Location): Promise<Job | null> {
  const no = await refusal(folder)
  if (no) {
    await skip(at, no)
    return null
  }
  await letGoHeld(at)
  const saved = await readState()
  const day = localDate(Date.now())
  if (saved.heldDate === day || saved.repos[at.memoryDir]?.heldDate === day) {
    await pausedSkip(folder, at, 'state-unreadable')
    return null
  }
  const busy = await repoActivity(at.checkout, Date.now())
  if (busy) {
    await skip(at, busy)
    return null
  }

  // Nothing is decided, or paid for, over a log that cannot say what it already holds.
  const unreadable = await logProblem(at.memoryDir)
  if (unreadable) {
    await pausedSkip(folder, at, 'log-unreadable', unreadable)
    return null
  }

  await completeSupersedes(at.memoryDir)
  // What a quit, or a switch flipped in the middle of a tick, left half done: finished with no call.
  const left = await settleProposals(folder, at.memoryDir, await unsettled(at.memoryDir))
  if (left.halted) {
    await skip(at, left.halted)
    return null
  }
  // A rollup calls nothing and sends nothing, so it does not wait for what only the call needs.
  const rolled = async (): Promise<boolean> => {
    const stopped = await rollUp(folder, at)
    if (stopped && stopped !== 'quit') await skip(at, stopped)
    return !stopped
  }
  // After what takes no call: with another provider only the call stops.
  const other = await usesAnotherProvider(folder, at.checkout)
  if (other) {
    if (!(await rolled())) return null
    const held = heldAs(other)
    await skip(at, held.why, held.where)
    return null
  }
  const logged = await loggedDigests(at.memoryDir)

  const before = await updateState(at.memoryDir, (repo) => repo)
  const board = boardOf(at)
  const { pending, leave } = await sortDigests(at, before, board)
  let next: Pending | undefined
  const elsewhere: string[] = []
  const held: string[] = []
  let offIn: { folder: string } | undefined
  let switchDown: Extract<DigestHold, { why: 'digests-unreadable' }> | undefined
  const originOf = originCheck()
  let closed: string | undefined
  for (const name of pending) {
    // Its reply is in the log already: the watermark passes it without a call.
    if (logged.has(digestPage(name))) {
      leave.push(name)
      continue
    }
    const text = await readOrNull(digestFile(at, name))
    if (text !== null) {
      // One Anthropic did not answer directly, or that cannot be read, is done with and never sent.
      const session = sessionOf(text)
      // Asked first: a transcript of a folder that is off is not even read.
      const gate = await digestGate(session, at.checkout)
      if (gate && gate !== 'alone') {
        if (gate.why === 'digests-unreadable') {
          switchDown = gate
          break
        }
        if (held.length === 0) offIn = gate.where
        held.push(name)
        continue
      }
      const origin = await originOf(session)
      // Nobody could look: this one and what follows it wait, with the watermark behind them.
      if (typeof origin === 'object') {
        closed = origin.closed
        break
      }
      if (origin === 'direct') {
        const bytes = Buffer.byteLength(text)
        const signals = signalsOf(text, await board())
        next = { name, bytes, alone: gate === 'alone', signals }
        break
      }
      elsewhere.push(session)
    }
    leave.push(name)
  }
  if (leave.length > 0 || held.length > 0) {
    await updateState(at.memoryDir, (repo) => {
      // Recorded before anything moves past them.
      if (held.length > 0) repo.held = [...new Set([...(repo.held ?? []), ...held])]
      leave.forEach((name) => advance(repo, name))
      if (elsewhere.length > 0) {
        repo.otherModel = [...new Set([...(repo.otherModel ?? []), ...elsewhere])]
      }
    })
  }
  // Old weeks fold into their page whether or not there is anything to call about.
  if (!(await rolled())) return null
  if (closed) {
    await skip(at, 'transcripts-unreadable', { folder: closed })
    return null
  }
  if (switchDown) {
    await skip(at, switchDown.why, switchDown.where)
    return null
  }
  if (!next) {
    await skip(at, held.length > 0 ? 'digests-off' : 'nothing-new', offIn)
    return null
  }

  const state = await readState()
  const today = localDate(Date.now())
  const mine = spentOn(state.repos[at.memoryDir].spent, today)
  if (mine + RESERVE_TOKENS > REPO_DAILY_TOKENS) {
    await pausedSkip(folder, at, 'daily-budget')
    return null
  }
  if (spentOn(state.spentAll, today) + RESERVE_TOKENS > GLOBAL_DAILY_TOKENS) {
    await pausedSkip(folder, at, 'global-budget')
    return null
  }

  const binary = await resolveClaudePath()
  const staged = await stageDigest({
    memoryDir: at.memoryDir,
    checkout: at.checkout,
    digest: next.name,
    signals: next.signals,
    alone: next.alone
  })
  if (!staged || !binary) {
    await updateState(at.memoryDir, (repo) => {
      // A digest that cannot be staged is left behind; a missing CLI waits for the next beat.
      if (!staged) advance(repo, next.name)
      repo.lastReport = {
        kind: 'memory-sweep',
        at: new Date().toISOString(),
        sessionId: staged?.sessionId ?? '',
        digest: next.name,
        status: 'error',
        proposed: 0,
        applied: 0,
        parked: 0,
        refused: 0,
        tokens: 0,
        costUsd: 0,
        watermark: repo.lastDigest
      }
    })
    return null
  }
  // Staging takes a while: someone may have come back, or turned it off.
  const back = (await refusal(folder)) ?? (await repoActivity(at.checkout, Date.now()))
  if (back) {
    await skip(at, back)
    return null
  }
  return {
    repo: folder,
    location: at,
    digest: next.name,
    bytes: next.bytes,
    sessionId: staged.sessionId,
    staged: staged.input,
    binary,
    alone: next.alone,
    kept: held
  }
}

// ---- the loop ----------------------------------------------------------------

/** The repositories the operator turned consolidation on for. */
const enabledRepos = async (): Promise<string[]> =>
  (await readUserProjects()).projects
    .filter((p) => p.memoryConsolidation === true)
    .map((p) => p.path)

const locate = async (folder: string): Promise<Location> => {
  const { memoryDir, checkout } = await resolveMemoryLocation(folder)
  return { memoryDir, checkout }
}

async function look(): Promise<void> {
  const repos = await enabledRepos()
  for (const repo of due.keys()) if (!repos.includes(repo)) due.delete(repo)
  const now = Date.now()
  for (const repo of repos) {
    const at = due.get(repo)
    if (at === undefined) due.set(repo, now + FIRST_LOOK_MS)
    // Nothing is ever due further off than a beat, unless the clock went back.
    else if (at - now > BEAT_MS) due.set(repo, now + BEAT_MS)
  }

  const ready = repos.filter((r) => due.get(r)! <= now && r !== running?.repo)
  for (const repo of ready.sort((a, b) => due.get(a)! - due.get(b)!)) {
    let at: Location | null = null
    try {
      at = await locate(repo)
      if (running) {
        await skip(at, 'runner-busy')
        due.set(repo, Date.now() + DRAIN_MS)
        continue
      }
      const job = await prepare(repo, at)
      if (!job || !timer) {
        due.set(repo, Date.now() + BEAT_MS)
        continue
      }
      start(job)
    } catch (err) {
      console.warn('[memory-runner] tick failed to start:', (err as Error).message)
      due.set(repo, Date.now() + BEAT_MS)
      // The pane says so: a queue that stops in silence looks like one with nothing to do.
      if (at) await skip(at, 'check-failed').catch(() => undefined)
    }
  }
}

function start(job: Job): void {
  let stop: ((why: StopReason) => void) | null = null
  let asked: StopReason | null = null
  const done = tick(job, (end) => {
    stop = end
    if (asked) end(asked)
  })
    .catch((err) => {
      console.warn('[memory-runner] tick failed:', (err as Error).message)
      return BEAT_MS
    })
    .then((wait) => {
      if (due.has(job.repo)) due.set(job.repo, Date.now() + wait)
      running = null
    })
  running = {
    repo: job.repo,
    done,
    // Asked for before the process exists, the stop is held until it does.
    stop: (why) => {
      asked = why
      stop?.(why)
    }
  }
}

function poll(): void {
  if (polling) return
  polling = look()
    .catch((err) => console.warn('[memory-runner] look failed:', (err as Error).message))
    .finally(() => {
      polling = null
    })
}

function onTaskEvent(ev: HookTaskEvent): void {
  if (ev.agentId !== undefined) return
  if (ev.failureReason) failed.add(ev.sessionId)
  else failed.delete(ev.sessionId)
}

export function startMemoryRunner(): void {
  if (timer) return
  unobserve = addTaskEventObserver(onTaskEvent)
  timer = setInterval(poll, POLL_MS)
}

/** Stops the beat and kills a running call. */
export async function closeMemoryRunner(): Promise<void> {
  if (timer) clearInterval(timer)
  timer = null
  unobserve?.()
  unobserve = null
  running?.stop('quit')
  await polling
  await running?.done
  await writes
  due.clear()
  judged.clear()
  markedAt.clear()
  failed.clear()
  notices = null
}

// ---- what the app asks -------------------------------------------------------

/** Turns a repository's consolidation on or off. Returns the value now in force. */
export async function setMemoryConsolidation(folder: string, on: boolean): Promise<boolean> {
  await setUserProjectMemoryConsolidation(folder, on)
  const repos = await enabledRepos()
  if (on) {
    // Creating the entry dates the turn-on; a repository turned on before keeps its watermark.
    // A closed memory keeps the switch; its date is taken when it is next looked at.
    const at = await locate(folder).catch((err: unknown) => {
      if (err instanceof MemoryNotFollowedError) return null
      throw err
    })
    if (at) await updateState(at.memoryDir, () => undefined)
    const now = Date.now()
    for (const repo of repos) if (!due.has(repo)) due.set(repo, now)
  } else {
    for (const repo of due.keys()) if (!repos.includes(repo)) due.delete(repo)
    if (running && !repos.includes(running.repo)) running.stop('consolidation-off')
    if (rolling && !repos.includes(rolling.repo)) rolling.off = true
  }
  return getUserProjectMemoryConsolidation(folder)
}

export async function memoryConsolidationView(folder: string): Promise<ConsolidationView> {
  const at = await locate(folder)
  // The switch is the repository's: a linked worktree, wherever it is, has no entry of its own.
  const enabled = await getUserProjectMemoryConsolidation(at.checkout)
  const repo = (await readState()).repos[at.memoryDir]
  const pending = enabled
    ? (await sortDigests(at, repo ?? newRepoState(Date.now()), boardOf(at), false)).pending
    : []
  const otherModel = repo?.otherModel?.length
  const last = repo?.lastReport ?? null
  const { waiting, applied, unreadable } = await laneCounts(at.memoryDir)
  return {
    enabled,
    checkout: at.checkout,
    approval: await getUserProjectMemoryApproval(at.checkout),
    waiting,
    applied,
    unreadable,
    lastReport: last && otherModel ? { ...last, otherModel } : last,
    oldestPending: pending[0]?.slice(0, 10) ?? null,
    pending: pending.length,
    rollupStuck: (enabled && Object.values(repo?.rollupStuck ?? {})[0]?.at) || null
  }
}
