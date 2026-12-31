/**
 * Who started each Claude session, and whether Harnu saw it start and end (memory chapter 6, S-1).
 * Stored in `userData/session-records.json`, so an agent's session stays an agent's across a restart
 * (BUG-390).
 *
 * This is about rights, so a damaged or unreadable file never reads as "nobody was an agent":
 *  - each write puts the same text in the file and then in `.prev`, read when the file cannot be;
 *  - with neither readable the history is lost: from then on an id that is not named is `spawned`
 *    (no full server, no permission bypass), and the operator is told once;
 *  - a damaged file is kept as `.damaged`; a file that cannot be read is never written over;
 *  - a write that fails is tried again. While a loss or an agent's session is not on disk, an empty
 *    `.lost` file says so to the next start.
 */
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { adapterFor } from './adapter-registry'
import { atomicWriteFile } from './mcp/atomic-write'

/** `spawned` = `create_session`; `dispatched` = a card or a manifest. */
export type SessionOrigin = 'yours' | 'spawned' | 'dispatched'

export interface SessionRecord {
  origin: SessionOrigin
  startedAt?: string
  endedAt?: string
  /** The session whose process moved on to this id (`/clear`); closing that one ends this one. */
  of?: string
  /** A `create_session` child with no step: a resume or a fork of it reads memory again (S-2). */
  reader?: true
  /** It held less than the full server (a reader, a step, a run's): no copy of it gets more (S-2). */
  capped?: true
}

const ORIGINS = new Set<unknown>(['yours', 'spawned', 'dispatched'])
/** A session id that is safe as a file name: no separator, no dot. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/
export const isSafeSessionId = (id: string): boolean => SAFE_ID.test(id)

/** How long after a failed write it is tried again. */
export const RECORDS_RETRY_MS = 30_000
const NOTICE_MAX_TRIES = 30
const NOTICE_RETRY_MS = 2_000

/** What the operator is told: records were lost, or cannot be saved. */
export type RecordsProblem = 'lost' | 'unwritten'
/** Tell the operator; `true` once it reached them. */
export type RecordsNotifier = (problem: RecordsProblem) => Promise<boolean>

let file: string | undefined
const sessions = new Map<string, SessionRecord>()
let historyLost: string | undefined
/** The loss the operator has been told of, and the one a file on disk already states. */
let told: string | undefined
let savedLoss: string | undefined
/** Agents' sessions a file on disk names. */
let savedAgents = new Set<string>()
/** The file could not be read, or set aside: it is not written over until it can be. */
let blocked = false
let failures = 0
let retry: NodeJS.Timeout | undefined
let notifier: RecordsNotifier | undefined
const untold = new Set<RecordsProblem>()
/** Changes apply in the order asked, after the load; disk writes follow on their own chain. */
let changes: Promise<void> = Promise.resolve()
let writes: Promise<void> = Promise.resolve()
/** Ids started in this run: their transcript may not be written yet, so they are never pruned. */
const touched = new Set<string>()

const prevOf = (main: string): string => `${main}.prev`
const lostMarkOf = (main: string): string => `${main}.lost`
const now = (): string => new Date().toISOString()
const warn = (what: string, err?: unknown): void =>
  console.warn(`[session-records] ${what} (file: ${file})${err ? ` ${String(err)}` : ''}`)

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** An entry that does not say who started it is an agent's. */
function parseRecord(raw: unknown): SessionRecord {
  const r = isObject(raw) ? raw : {}
  return {
    origin: ORIGINS.has(r.origin) ? (r.origin as SessionOrigin) : 'spawned',
    ...(typeof r.startedAt === 'string' ? { startedAt: r.startedAt } : {}),
    ...(typeof r.endedAt === 'string' ? { endedAt: r.endedAt } : {}),
    ...(typeof r.of === 'string' ? { of: r.of } : {}),
    // A grant is read strictly, a cap generously.
    ...(r.reader === true ? { reader: true as const } : {}),
    ...(r.capped ? { capped: true as const } : {})
  }
}

function deliver(): void {
  const send = notifier
  if (!send) return
  for (const problem of untold) {
    untold.delete(problem)
    const loss = historyLost
    void send(problem)
      .then((delivered) => {
        if (!delivered || problem !== 'lost') return
        told = loss
        persist()
      })
      .catch((err) => console.warn('[session-records] notice failed', err))
  }
}

function tell(problem: RecordsProblem): void {
  untold.add(problem)
  deliver()
}

/** Where the notices go. What happened before this was set is delivered now. */
export function setSessionRecordsNotifier(next: RecordsNotifier): void {
  notifier = next
  deliver()
}

/**
 * The notices as Activity rows, through the command bridge's `notify.push`. The bridge refuses until
 * the window has announced itself, so it is asked again for a minute.
 */
export function sessionRecordsNotice(
  dispatch: (command: string, payload: unknown) => Promise<unknown>,
  folderPath: string,
  wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
): RecordsNotifier {
  const texts = {
    lost: {
      key: 'recordsLost',
      title: 'Harnu lost track of which sessions agents opened',
      description:
        "Older sessions now resume without Harnu's tools and without the permission flags. A new session has everything."
    },
    unwritten: {
      key: 'recordsUnwritten',
      title: 'Harnu cannot save which sessions agents opened',
      description:
        'Agent sessions opened since saving failed may resume with your rights after a restart. Harnu keeps trying: check the disk space and the permissions of its data folder.'
    }
  }
  return async (problem) => {
    const { key, title, description } = texts[problem]
    for (let attempt = 0; attempt < NOTICE_MAX_TRIES; attempt++) {
      try {
        await dispatch('notify.push', {
          folderPath,
          title,
          description,
          titleKey: `scheduler.notice.${key}Title`,
          descriptionKey: `scheduler.notice.${key}`,
          kind: 'warning'
        })
        return true
      } catch {
        await wait(NOTICE_RETRY_MS)
      }
    }
    return false
  }
}

interface Stored {
  text: string
  sessions: Array<[string, SessionRecord]>
  historyLost?: string
  told?: string
}

type Read =
  | { kind: 'ok'; stored: Stored }
  | { kind: 'missing' }
  | { kind: 'damaged'; text: string; err: unknown }
  | { kind: 'unreadable'; err: unknown }

async function readStore(from: string): Promise<Read> {
  let text: string
  try {
    text = await fs.readFile(from, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' }
    return { kind: 'unreadable', err }
  }
  try {
    const parsed: unknown = JSON.parse(text)
    if (!isObject(parsed) || !isObject(parsed.sessions)) throw new Error('not a record file')
    return {
      kind: 'ok',
      stored: {
        text,
        sessions: Object.entries(parsed.sessions).map(([id, r]) => [id, parseRecord(r)]),
        ...(typeof parsed.historyLost === 'string' ? { historyLost: parsed.historyLost } : {}),
        ...(typeof parsed.told === 'string' ? { told: parsed.told } : {})
      }
    }
  } catch (err) {
    return { kind: 'damaged', text, err }
  }
}

/** Take in a file's records. What is already held stays; an agent's session stays an agent's. */
function take(stored: Stored): void {
  for (const [id, record] of stored.sessions) {
    const held = sessions.get(id)
    if (!held) sessions.set(id, record)
    else if (record.origin === 'spawned') held.origin = 'spawned'
  }
  historyLost ??= stored.historyLost
  told ??= stored.told
}

const agentsNow = (): string[] =>
  [...sessions].filter(([, r]) => r.origin === 'spawned').map(([id]) => id)

/** Keep a damaged file for the operator. `false` leaves the file where it is, never written over. */
async function setAside(from: string, text: string): Promise<boolean> {
  try {
    await fs.writeFile(`${from}.damaged`, text, { mode: 0o600 })
    return true
  } catch (err) {
    warn('the damaged file could not be kept aside, so it is not replaced', err)
    return false
  }
}

async function writeNow(to: string): Promise<void> {
  if (blocked) {
    const again = await readStore(to)
    if (again.kind === 'unreadable') throw again.err
    if (again.kind === 'ok') take(again.stored)
    else if (again.kind === 'damaged' && !(await setAside(to, again.text))) throw again.err
    blocked = false
  }
  const agents = agentsNow()
  const loss = historyLost
  const body = `${JSON.stringify({ version: 1, historyLost, told, sessions: Object.fromEntries(sessions) })}\n`
  await fs.mkdir(path.dirname(to), { recursive: true })
  await atomicWriteFile(to, body, 0o600)
  // The copy never stops the file. One that cannot be written is removed: left behind, it would
  // lack the newest records without saying so.
  await atomicWriteFile(prevOf(to), body, 0o600).catch(() =>
    fs.rm(prevOf(to), { force: true }).catch(() => {})
  )
  savedAgents = new Set(agents)
  savedLoss = loss
  await fs.rm(lostMarkOf(to), { force: true }).catch(() => {})
}

function persist(): void {
  writes = writes
    .then(async () => {
      const to = file
      if (!to) return
      try {
        await writeNow(to)
        failures = 0
        clearTimeout(retry)
        retry = undefined
      } catch (err) {
        console.warn('[session-records] not written', err)
        // Something is missing from the disk that the next start would read as the operator's.
        if (historyLost !== savedLoss || agentsNow().some((id) => !savedAgents.has(id)))
          await fs.writeFile(lostMarkOf(to), '', { mode: 0o600 }).catch(() => {})
        if (++failures === 2) tell('unwritten')
        retry ??= setTimeout(() => {
          retry = undefined
          persist()
        }, RECORDS_RETRY_MS)
        retry.unref?.()
      }
    })
    .catch((err) => console.warn('[session-records] not written', err))
}

/** Apply a change in turn; `true` from it means there is something to write. */
function change(apply: () => boolean): Promise<void> {
  changes = changes
    .then(() => {
      if (apply()) persist()
    })
    .catch((err) => console.warn('[session-records] change failed', err))
  return changes
}

function lose(why: string, err?: unknown): void {
  historyLost = now()
  warn(`${why}: a session that is not named is treated as an agent's`, err)
}

async function load(from: string): Promise<void> {
  const main = await readStore(from)
  const unfinished = await fs.access(lostMarkOf(from)).then(
    () => true,
    () => false
  )
  let read = main.kind === 'ok'
  let stale = false
  if (main.kind === 'ok') {
    take(main.stored)
    // A stop or a failure between the two writes left the copy behind.
    const copy = await fs.readFile(prevOf(from), 'utf8').catch(() => undefined)
    stale = copy !== main.stored.text
  } else {
    const prev = await readStore(prevOf(from))
    if (prev.kind === 'ok') {
      take(prev.stored)
      read = true
      warn(`the file is ${main.kind}, so its copy is read`)
    } else if (main.kind !== 'missing' || prev.kind !== 'missing') {
      lose(`the file is ${main.kind} and its copy is ${prev.kind}`)
    }
    if (main.kind === 'unreadable') blocked = true
    if (main.kind === 'damaged') blocked = !(await setAside(from, main.text))
  }
  savedAgents = new Set(read ? agentsNow() : [])
  savedLoss = read ? historyLost : undefined
  if (unfinished) lose('the last run could not save everything')
  if (historyLost && told !== historyLost) tell('lost')
  // Put a good file back, or write down what this load found out.
  const restore = main.kind !== 'ok' && (main.kind !== 'missing' || read)
  if (unfinished || restore || stale || historyLost !== savedLoss) persist()
}

/** Drop the records of sessions whose transcript is gone. A failed or empty listing proves nothing. */
async function prune(loadedIds: string[]): Promise<void> {
  if (loadedIds.length === 0) return
  const listed = await adapterFor().transcriptIds?.()
  if (!listed || listed.length === 0) return
  const held = new Set(listed)
  void change(() => {
    let dropped = false
    for (const id of loadedIds) {
      const record = sessions.get(id)
      if (record && !touched.has(id) && !held.has(id)) dropped = sessions.delete(id) || dropped
    }
    return dropped
  })
  await changes
}

/** Load the store of this user-data directory. Call it before the first spawn. */
export function configureSessionRecords(dir: string): Promise<void> {
  const from = path.join(dir, 'session-records.json')
  file = from
  const loaded = changes.then(() => load(from))
  changes = loaded.catch((err) => console.warn('[session-records] load failed', err))
  writes = writes.then(async () => {
    await changes
    await prune([...sessions.keys()]).catch(() => {})
  })
  return changes
}

/** The changes and writes asked for so far. */
export async function sessionRecordsSettled(): Promise<void> {
  let last: Promise<void>
  // A pruning load asks for one more write while it is being waited for.
  do {
    last = writes
    await changes
    await writes
  } while (last !== writes)
}

/** Test-only: forget everything, as a new process would. */
export function resetSessionRecordsForTest(): void {
  file = undefined
  sessions.clear()
  touched.clear()
  untold.clear()
  historyLost = told = savedLoss = notifier = undefined
  savedAgents = new Set()
  blocked = false
  failures = 0
  clearTimeout(retry)
  retry = undefined
  changes = Promise.resolve()
  writes = Promise.resolve()
}

export async function sessionRecord(id: string): Promise<SessionRecord | undefined> {
  await changes
  const record = sessions.get(id)
  return record && { ...record }
}

/** Every record, for a reader that looks across sessions (S-5). */
export async function listSessionRecords(): Promise<Array<SessionRecord & { id: string }>> {
  await sessionRecordsSettled()
  return [...sessions].map(([id, record]) => ({ id, ...record }))
}

/** Who started a session. Unrecorded is the operator's, unless records were lost. */
export async function sessionOrigin(id: string): Promise<SessionOrigin> {
  await changes
  return sessions.get(id)?.origin ?? (historyLost ? 'spawned' : 'yours')
}

/** Put a started mark on a record. `spawned`, the strictest, is never written over. */
function started(id: string, record: SessionRecord): boolean {
  touched.add(id)
  delete record.endedAt
  record.startedAt = now()
  sessions.set(id, record)
  return true
}

/** Harnu saw this session start; `origin` is used when there is no record yet. */
export function noteSessionStarted(
  id: string,
  origin: SessionOrigin,
  holds: { reader?: boolean; capped?: boolean } = {}
): Promise<void> {
  return change(() => {
    const record = sessions.get(id) ?? { origin }
    delete record.of
    if (origin === 'spawned') record.origin = 'spawned'
    if (holds.reader) record.reader = true
    if (holds.capped) record.capped = true
    return started(id, record)
  })
}

/**
 * Harnu resumes a session. Without a record, one is written only when the caller's word cannot give
 * it more than it has: `spawned`; `yours` while no records were lost; or `dispatched` of a session
 * that holds less than the full server. A wake by a peer message says `dispatched` of whatever it
 * wakes, so of a session that holds the full server it names nobody.
 */
export function noteSessionResumed(
  id: string,
  origin: SessionOrigin,
  capped = false
): Promise<void> {
  return change(() => {
    let record = sessions.get(id)
    if (!record) {
      // A session that holds less than the full server is written down, or nothing keeps it so. After
      // lost records a missing one already reads as `spawned`, which is stricter than any of these.
      if ((origin === 'dispatched' && !capped) || (origin !== 'spawned' && historyLost))
        return false
      record = { origin }
    } else if (origin === 'spawned') record.origin = 'spawned'
    if (capped) record.capped = true
    delete record.of
    return started(id, record)
  })
}

/** From the fewest rights to the most: a `create_session` one, a card's, yours. */
const RIGHTS: SessionOrigin[] = ['spawned', 'dispatched', 'yours']

/**
 * The process of session `of` moved on to `id`. The new id takes the origin of that pane
 * (`otherwise` when it has no record). A `/branch` passes `from`, the conversation on screen, which
 * `/resume` may have made another: the copy then takes whichever of the two has the fewer rights.
 */
export function noteSessionContinued(
  id: string,
  of: string,
  otherwise: SessionOrigin,
  from: string = of
): Promise<void> {
  return change(() => {
    const paneRecord = sessions.get(of)
    const screenRecord = sessions.get(from)
    const pane = paneRecord?.origin ?? otherwise
    const screen =
      from === of ? pane : (screenRecord?.origin ?? (historyLost ? 'spawned' : 'yours'))
    const origin = RIGHTS[Math.min(RIGHTS.indexOf(pane), RIGHTS.indexOf(screen))]
    // A side that is an agent's or capped, and no reader, reads nothing: fewer rights than a reader.
    const readsNothing = (side: SessionOrigin, record?: SessionRecord): boolean =>
      (side === 'spawned' || !!record?.capped) && !record?.reader
    const reader =
      !!(paneRecord?.reader || screenRecord?.reader) &&
      !readsNothing(pane, paneRecord) &&
      !readsNothing(screen, screenRecord)
    const record = sessions.get(id) ?? { origin, of, ...(reader ? { reader: true as const } : {}) }
    if (paneRecord?.capped || screenRecord?.capped) record.capped = true
    return started(id, record)
  })
}

/**
 * A session that is already recorded started again (the hook's own word, no origin to add). Chosen
 * `again`, it is no longer the continuation of the pane it came from.
 */
export function noteRecordedStart(id: string, again = false): Promise<void> {
  return change(() => {
    const record = sessions.get(id)
    if (!record) return false
    if (again) delete record.of
    return started(id, record)
  })
}

/** Harnu saw the end of a session, and of whatever its process had moved on to. */
export function noteSessionEnded(id: string): Promise<void> {
  return change(() => {
    let ended = false
    for (const [key, record] of sessions) {
      if ((key === id || record.of === id) && !record.endedAt) {
        record.endedAt = now()
        ended = true
      }
    }
    return ended
  })
}

/**
 * The transcript of a session, from its id and folder only (the adapter says where it looks).
 * Undefined for an unsafe id.
 */
export async function transcriptOf(cwd: string, sessionId: string): Promise<string | undefined> {
  if (!isSafeSessionId(sessionId)) return undefined
  return adapterFor().transcriptPath?.(cwd, sessionId)
}
