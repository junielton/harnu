/**
 * Automations P5 S-2 and S-12, spec R-7: the Claude session ids of every session an automation run
 * started, so the session source never lets a run trigger an automation.
 *
 * Two records, one set:
 *
 * - **Run ids**: the run's own session. The engine mints it and notes it before the spawn (S-2); a
 *   tick's companion owner holds a worker id and a random run id, so the companion host's hello for a
 *   `tick` binding (and a later re-key after a `/clear`) feeds it too. Capped at
 *   {@link TICK_SESSIONS_CAP}, oldest out: Harnu never resumes a run's own session.
 * - **Withheld records** (S-12): sessions a _Make changes_ run started on its own credential, through
 *   `create_session` or a card its manifest stamped. Such a session gets no `harnu.mcp.json`, at its
 *   first spawn and at every resume, so it cannot start a third. Never evicted by count; a record
 *   leaves only when its transcript is gone (checked when the store loads), since nothing can resume
 *   that session any more.
 *
 * - **Worker sessions** (P6): a worker's own session is a withheld record that also names its job, so
 *   every spawn of it, resumes included, is given the credential of that job instead of nothing.
 *
 * Beside the set: the note `pty:create` takes to know a spawn is a run's ({@link noteRunSpawn}), and the
 * mark a run's `message_session` leaves on its recipient's next turn ({@link markMessagedTurn}).
 *
 * In memory first; persisted (0600, `<userData>/automation-run-sessions.json`) once the store is
 * configured. A broken file reads as empty and never breaks a spawn.
 */

import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { CompanionHostFacade } from '../companion/host-core'
import type { BindingView } from '../companion/session-table'
import { atomicWriteFile } from '../mcp/atomic-write'

/** Enough for a day of busy automations; the oldest run id leaves first. */
export const TICK_SESSIONS_CAP = 1_000

/** How long a message mark waits for its turn to start (S-12, "my call" in the spec). */
export const MESSAGE_MARK_TTL_MS = 10 * 60_000

const STORE_FILE = 'automation-run-sessions.json'
const STORE_MODE = 0o600

const runIds = new Set<string>()
const withheld = new Map<string, number>()
/** Which job a worker's own session belongs to. Always a subset of `withheld`. */
const workers = new Map<string, WorkerSessionRecord>()
/** The union of both records: what the session source reads. */
const all = new Set<string>()

let storeDir: string | undefined
let loaded: Promise<void> | undefined
let writing: Promise<void> = Promise.resolve()

function persist(): Promise<void> {
  const dir = storeDir
  if (!dir) return Promise.resolve()
  const body =
    JSON.stringify(
      {
        runIds: [...runIds],
        withheld: Object.fromEntries(withheld),
        workers: Object.fromEntries(workers)
      },
      null,
      2
    ) + '\n'
  writing = writing
    .then(async () => {
      await fs.mkdir(dir, { recursive: true, mode: 0o700 })
      await atomicWriteFile(path.join(dir, STORE_FILE), body, STORE_MODE)
    })
    .catch((err) => console.warn('[automations] could not persist the run sessions:', err))
  return writing
}

function addRunId(sid: string): void {
  runIds.add(sid)
  all.add(sid)
  if (runIds.size > TICK_SESSIONS_CAP) {
    const oldest = runIds.values().next().value
    if (oldest !== undefined) {
      runIds.delete(oldest)
      if (!withheld.has(oldest)) all.delete(oldest)
    }
  }
}

/** The run's own session id (S-2): capped, oldest out. */
export function noteTickSession(sid: string): void {
  if (!sid || runIds.has(sid)) return
  addRunId(sid)
  void persist()
}

/**
 * A session a run started on its own credential (S-12): in the set for good, and its config withheld
 * at every spawn. Resolves once the record is on disk (when the store is configured).
 */
export async function noteRunSpawnedSession(sid: string, now = Date.now()): Promise<void> {
  if (!sid) return
  await (loaded ?? Promise.resolve())
  if (withheld.has(sid)) return
  withheld.set(sid, now)
  all.add(sid)
  await persist()
}

/** What a worker session's credential is minted from. */
export interface WorkerSessionRecord {
  workerId: string
  /** The job's folder. */
  folder: string
}

/**
 * A worker's own session: withheld like a run's child, and recorded with its job so every spawn of it
 * holds that job's credential. Resolves once the record is on disk.
 */
export async function noteWorkerSession(
  sid: string,
  record: WorkerSessionRecord,
  now = Date.now()
): Promise<void> {
  if (!sid) return
  await (loaded ?? Promise.resolve())
  workers.set(sid, { workerId: record.workerId, folder: record.folder })
  if (!withheld.has(sid)) withheld.set(sid, now)
  all.add(sid)
  await persist()
}

/** The job `sid` is a worker session of, whether or not the job is still live. */
export function workerSessionOf(sid: string): WorkerSessionRecord | undefined {
  return workers.get(sid)
}

/** Every session recorded as a worker's own, live or not. */
export const workerSessions = (): ReadonlyMap<string, WorkerSessionRecord> => workers

/** Resolves once what an earlier run of the app left in the store is read back. */
export function tickSessionsReady(): Promise<void> {
  return loaded ?? Promise.resolve()
}

export function isTickSession(sid: string): boolean {
  return all.has(sid)
}

/** Whether `sid` is a session a run started, whose `harnu.mcp.json` is withheld at every spawn. */
export function isWithheldSession(sid: string): boolean {
  return withheld.has(sid)
}

/** Every session id a run started or was: what the session source drops. */
export function tickSessions(): ReadonlySet<string> {
  return all
}

/** What the store asks the disk: whether a session's transcript is gone for certain. */
export interface TickSessionStoreDeps {
  transcriptGone(sid: string): Promise<boolean>
}

async function load(dir: string, deps: TickSessionStoreDeps): Promise<void> {
  let raw: string
  try {
    raw = await fs.readFile(path.join(dir, STORE_FILE), 'utf8')
  } catch {
    return
  }
  let parsed: { runIds?: unknown; withheld?: unknown; workers?: unknown }
  try {
    parsed = JSON.parse(raw) as typeof parsed
  } catch {
    return
  }
  if (Array.isArray(parsed.runIds)) {
    for (const sid of parsed.runIds) if (typeof sid === 'string' && sid) addRunId(sid)
  }
  let dropped = false
  if (parsed.withheld && typeof parsed.withheld === 'object') {
    for (const [sid, at] of Object.entries(parsed.withheld as Record<string, unknown>)) {
      if (!sid || withheld.has(sid)) continue
      if (await deps.transcriptGone(sid).catch(() => false)) {
        dropped = true
        continue
      }
      withheld.set(sid, typeof at === 'number' && Number.isFinite(at) ? at : 0)
      all.add(sid)
    }
  }
  if (parsed.workers && typeof parsed.workers === 'object') {
    for (const [sid, v] of Object.entries(parsed.workers as Record<string, unknown>)) {
      // Only beside its withheld record: that one is what says the transcript still exists.
      if (!withheld.has(sid) || !v || typeof v !== 'object') continue
      const { workerId, folder } = v as Record<string, unknown>
      if (typeof workerId === 'string' && workerId && typeof folder === 'string' && folder) {
        workers.set(sid, { workerId, folder })
      }
    }
  }
  if (dropped) void persist()
}

/** Persist to `<dir>/automation-run-sessions.json`, reading what an earlier run of the app left there. */
export function configureTickSessionStore(dir: string, deps: TickSessionStoreDeps): Promise<void> {
  storeDir = dir
  loaded = load(dir, deps)
  return loaded
}

// ---- A spawn a run asked for -------------------------------------------------------------------

const NOTE_TTL_MS = 120_000
/** A card's note is left by the drain right before its spawn, but a boot can queue. */
const CARD_NOTE_TTL_MS = 30 * 60_000

interface RunNote {
  run: string
  expires: number
  folder?: string
  prompt?: string
  agentOnly?: boolean
}

let notes: RunNote[] = []
const keyOf = (folder: string): string => path.resolve(folder)
const liveNotes = (now: number): RunNote[] => (notes = notes.filter((n) => n.expires > now))

/**
 * Leave the note `pty:create` takes for a spawn a run asked for: `create_session`'s is keyed by its
 * folder (`agentOnly`: only the agent-controlled spawn takes it), a drained card's by its boot prompt.
 * Returns the function that takes the note back.
 */
export function noteRunSpawn(
  note: { run: string; folder?: string; prompt?: string; agentOnly?: boolean },
  now = Date.now()
): () => void {
  const prompt = note.prompt?.trim()
  const folder = note.folder === undefined ? undefined : keyOf(note.folder)
  notes = liveNotes(now).filter((n) =>
    prompt ? n.prompt !== prompt : n.folder !== folder || n.prompt !== undefined
  )
  const added: RunNote = {
    run: note.run,
    expires: now + (prompt ? CARD_NOTE_TTL_MS : NOTE_TTL_MS),
    ...(folder !== undefined ? { folder } : {}),
    ...(prompt ? { prompt } : {}),
    ...(note.agentOnly ? { agentOnly: true } : {})
  }
  notes.push(added)
  return () => {
    notes = notes.filter((n) => n !== added)
  }
}

/**
 * Take (and forget) the note for a spawn in `folder`: the run it belongs to, or `undefined`. An
 * agent-controlled spawn (`create_session`) takes a folder note; any other agent spawn (a card the
 * drain dispatches) takes the note of its boot prompt.
 */
export function takeRunSpawn(
  folder: string,
  now = Date.now(),
  claim: { agentControlled?: boolean; prompt?: string } = {}
): string | undefined {
  const key = keyOf(folder)
  const waiting = liveNotes(now)
  const prompt = claim.prompt?.trim()
  const found = claim.agentControlled
    ? waiting.find((n) => n.folder === key && n.prompt === undefined)
    : prompt
      ? waiting.find((n) => n.prompt === prompt)
      : undefined
  if (found) notes = notes.filter((n) => n !== found)
  return found?.run
}

/** Forget a `create_session` note of `folder` whose spawn never happened. */
export function dropRunSpawn(folder: string): void {
  const key = keyOf(folder)
  notes = notes.filter((n) => n.folder !== key || n.prompt !== undefined)
}

// ---- The turn a run's message causes ----------------------------------------------------------

interface Mark {
  sentAt: number
  started: boolean
}

const marks = new Map<string, Mark>()

/** A run's `message_session` was sent to `sid`: its next turn fires no session event. */
export function markMessagedTurn(sid: string, now = Date.now()): void {
  if (sid) marks.set(sid, { sentAt: now, started: false })
}

/** The send failed: the recipient takes no turn from it. */
export function unmarkMessagedTurn(sid: string): void {
  marks.delete(sid)
}

/** One folded task-state event, as the session source sees it. */
export interface TurnEvent {
  sessionId: string
  event: string
  prev?: string
  next: string
  ts: number
}

const turnStarts = (ev: TurnEvent): boolean =>
  ev.event === 'UserPromptSubmit' ||
  (ev.next === 'working' && ev.prev !== 'working' && ev.prev !== 'needs-input')

const turnEnds = (ev: TurnEvent): boolean =>
  ev.event === 'Stop' ||
  ev.event === 'SessionEnd' ||
  ev.next === 'failed' ||
  ev.next === 'stopped' ||
  ev.next === 'completed'

/**
 * Whether the session source drops `ev` because it belongs to the turn a run's message caused (S-12,
 * D-4): every event of the first turn that starts after the send, the `needs-input` and `failed`
 * inside it and the stop that ends it. A mark whose turn has not started lapses after
 * {@link MESSAGE_MARK_TTL_MS}; a started one lasts until its turn ends, however long it runs. Call it
 * for every event of the session, in order: it is what moves the mark along.
 */
export function heldByMessagedTurn(ev: TurnEvent, now = Date.now()): boolean {
  const mark = marks.get(ev.sessionId)
  if (!mark) return false
  if (!mark.started) {
    if (now - mark.sentAt > MESSAGE_MARK_TTL_MS) {
      marks.delete(ev.sessionId)
      return false
    }
    if (ev.ts < mark.sentAt || !turnStarts(ev)) return false
    mark.started = true
    return true
  }
  if (turnEnds(ev)) marks.delete(ev.sessionId)
  return true
}

// ---- Tests and the companion ------------------------------------------------------------------

export function resetTickSessionsForTests(): void {
  runIds.clear()
  withheld.clear()
  workers.clear()
  all.clear()
  marks.clear()
  notes = []
  storeDir = undefined
  loaded = undefined
  writing = Promise.resolve()
}

const isTick = (b: BindingView): boolean => b.trust === 'tick' || b.owner?.kind === 'tick'

/** Feed the set from the companion host. Returns the unsubscribe. */
export function watchTickSessions(
  host: Pick<CompanionHostFacade, 'bus' | 'onBindingChange'>
): () => void {
  const note = (b: BindingView): void => {
    if (isTick(b)) noteTickSession(b.sid)
  }
  const offs = [host.bus.on('hello', note), host.onBindingChange(note)]
  return () => offs.forEach((off) => off())
}

// ---- A worker's own session (Automations P6) ----------------------------------------------------

/** What `pty:create` holds while it starts a worker's session. */
export interface WorkerSpawnClaim {
  /** The job this session is for, when the start named it. */
  job?: WorkerSessionRecord
  /** The process exists under this id. `false`: the start was given up meanwhile, so end it. */
  spawned(sessionId: string): boolean
}

/** What the start holds of the note it left. */
export interface WorkerSpawnNote {
  /** The session's id once its process exists; `null` once refused. */
  readonly spawned: Promise<string | null>
  /** The synthetic row of this start: what the window answered, or what spawned first. */
  readonly row: string | undefined
  /** The synthetic row the window answered the dispatch with. */
  bind(row: string): void
  /** No spawn of this start may happen from now on. */
  refuse(): void
}

interface WorkerNote {
  job?: WorkerSessionRecord
  prompt: string
  expires: number
  row?: string
  refused: boolean
  resolve: (sessionId: string | null) => void
}

/** A boot can queue behind others before its spawn. A refused note stays until it expires. */
let workerSpawns: WorkerNote[] = []
/** Rows of worker starts that were given up or are done: refused by name while Harnu runs. */
const refusedRows = new Set<string>()
const REFUSED_ROWS_MAX = 200

function refuseRow(row: string): void {
  refusedRows.add(row)
  if (refusedRows.size > REFUSED_ROWS_MAX) {
    refusedRows.delete(refusedRows.values().next().value as string)
  }
}

/**
 * Leave the note `pty:create` takes for a new worker session, keyed by its first prompt. The session
 * it takes is then recorded with {@link noteWorkerSession}: in the set for good, so it never fires a
 * session trigger, and with the credential of `job` instead of `harnu.mcp.json` at every spawn.
 */
export function noteWorkerSpawn(
  prompt: string,
  now = Date.now(),
  job?: WorkerSessionRecord
): WorkerSpawnNote {
  let resolve: WorkerNote['resolve'] = () => undefined
  const spawned = new Promise<string | null>((r) => (resolve = r))
  const note: WorkerNote = {
    ...(job ? { job } : {}),
    prompt: prompt.trim(),
    expires: now + CARD_NOTE_TTL_MS,
    refused: false,
    resolve
  }
  workerSpawns = [...workerSpawns.filter((n) => n.expires > now), note]
  return {
    spawned,
    get row() {
      return note.row
    },
    bind(row) {
      note.row = row
      if (note.refused) refuseRow(row)
    },
    refuse() {
      note.refused = true
      if (note.row) refuseRow(note.row)
      note.resolve(null)
    }
  }
}

/**
 * What a spawn under `row` with this first prompt is: a worker's (a claim), one that must not happen
 * (`'refused'`), or neither.
 */
export function takeWorkerSpawn(
  prompt: string | undefined,
  row: string | undefined,
  now = Date.now()
): WorkerSpawnClaim | 'refused' | undefined {
  if (row && refusedRows.has(row)) return 'refused'
  const key = prompt?.trim()
  if (!key) return undefined
  const same = workerSpawns.filter((n) => n.expires > now && n.prompt === key)
  if (same.length === 0) return undefined
  const mine = same.filter((n) => !n.row || n.row === row)
  const note = [...mine].reverse().find((n) => !n.refused)
  if (!note) return 'refused'
  // The spawn may land before the dispatch answers, or without it ever answering.
  note.row ??= row
  return {
    ...(note.job ? { job: note.job } : {}),
    spawned(sessionId) {
      if (note.refused) return false
      // Harnu wakes a worker's session by its own id. Its row, which keeps the prompt until a
      // transcript exists, may never start another: that one would be an ordinary session.
      if (row) refuseRow(row)
      workerSpawns = workerSpawns.filter((n) => n !== note)
      note.resolve(sessionId)
      return true
    }
  }
}
