/**
 * Who started each Claude session, and whether Harnu saw it start and end (memory chapter 6, S-1).
 * Stored in `userData/session-records.json`, so an agent's session stays an agent's across a restart
 * (BUG-390).
 *
 * This is about rights, so a damaged or unreadable file never reads as "nobody was an agent": from
 * then on an id the file does not name is treated as `spawned` (no full server, no permission
 * bypass), and a warning says so. A damaged file is kept as `.damaged` and the loss is written into
 * the new file (`historyLost`), so it survives the next restart. A file that cannot be read is left
 * alone.
 */
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { atomicWriteFile } from './mcp/atomic-write'
import { listClaudeTranscriptIds } from './providers/claude/adapter'
import { claudeProjectsRoot } from './providers/claude/paths'
import { encodePathToSlug } from '../shared/claude-slug'

/** `spawned` = `create_session`; `dispatched` = a card or a manifest. */
export type SessionOrigin = 'yours' | 'spawned' | 'dispatched'

export interface SessionRecord {
  origin: SessionOrigin
  startedAt?: string
  endedAt?: string
  /** The session whose process moved on to this id (`/clear`); closing that one ends this one. */
  of?: string
}

const ORIGINS = new Set<unknown>(['yours', 'spawned', 'dispatched'])
/** A session id that is safe as a file name: no separator, no dot. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/
export const isSafeSessionId = (id: string): boolean => SAFE_ID.test(id)

let file: string | undefined
const sessions = new Map<string, SessionRecord>()
let historyLost: string | undefined
let writable = true
/** Changes apply in the order asked, after the load; disk writes follow on their own chain. */
let changes: Promise<void> = Promise.resolve()
let writes: Promise<void> = Promise.resolve()
/** Ids started in this run: their transcript may not be written yet, so they are never pruned. */
const touched = new Set<string>()

const now = (): string => new Date().toISOString()
const warn = (what: string, err?: unknown): void =>
  console.warn(
    `[session-records] ${what}: a session this file does not name is treated as an agent's` +
      ` (file: ${file})${err ? ` ${String(err)}` : ''}`
  )

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** An entry that does not say who started it is an agent's. */
function parseRecord(raw: unknown): SessionRecord {
  const r = isObject(raw) ? raw : {}
  return {
    origin: ORIGINS.has(r.origin) ? (r.origin as SessionOrigin) : 'spawned',
    ...(typeof r.startedAt === 'string' ? { startedAt: r.startedAt } : {}),
    ...(typeof r.endedAt === 'string' ? { endedAt: r.endedAt } : {}),
    ...(typeof r.of === 'string' ? { of: r.of } : {})
  }
}

function persist(): void {
  writes = writes
    .then(async () => {
      if (!file || !writable) return
      const body = { version: 1, historyLost, sessions: Object.fromEntries(sessions) }
      await fs.mkdir(path.dirname(file), { recursive: true })
      await atomicWriteFile(file, `${JSON.stringify(body)}\n`, 0o600)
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

async function load(from: string): Promise<void> {
  let raw: string
  try {
    raw = await fs.readFile(from, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
    writable = false
    historyLost = now()
    warn('cannot read the file', err)
    return
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isObject(parsed) || !isObject(parsed.sessions)) throw new Error('not a record file')
    if (typeof parsed.historyLost === 'string') historyLost = parsed.historyLost
    for (const [id, entry] of Object.entries(parsed.sessions)) sessions.set(id, parseRecord(entry))
    if (historyLost) warn(`records were lost on ${historyLost}`)
  } catch (err) {
    historyLost = now()
    warn('the file is damaged', err)
    try {
      await fs.writeFile(`${from}.damaged`, raw, { mode: 0o600 })
      persist()
    } catch (copyErr) {
      writable = false
      warn('the damaged file could not be kept aside, so it is not replaced', copyErr)
    }
  }
}

/** Drop the records of sessions whose transcript is gone. A failed or empty listing proves nothing. */
async function prune(loadedIds: string[]): Promise<void> {
  if (loadedIds.length === 0) return
  const held = await listClaudeTranscriptIds(claudeProjectsRoot())
  if (!held || held.size === 0) return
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
  historyLost = undefined
  writable = true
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
export function noteSessionStarted(id: string, origin: SessionOrigin): Promise<void> {
  return change(() => {
    const record = sessions.get(id) ?? { origin }
    if (origin === 'spawned') record.origin = 'spawned'
    return started(id, record)
  })
}

/**
 * Harnu resumes a session. Without a record, one is written only when the caller's word cannot give
 * it more than it has: `spawned`, or `yours` while no records were lost. A wake by a peer message
 * says `dispatched` of whatever it wakes, so it names nobody.
 */
export function noteSessionResumed(id: string, origin: SessionOrigin): Promise<void> {
  return change(() => {
    let record = sessions.get(id)
    if (!record) {
      if (origin === 'dispatched' || (origin === 'yours' && historyLost)) return false
      record = { origin }
    } else if (origin === 'spawned') record.origin = 'spawned'
    return started(id, record)
  })
}

/** A process moved on from session `of` to `id` (`/clear`): the new id inherits the origin. */
export function noteSessionContinued(
  id: string,
  of: string,
  otherwise: SessionOrigin
): Promise<void> {
  return change(() => {
    const record = sessions.get(id) ?? { origin: sessions.get(of)?.origin ?? otherwise, of }
    return started(id, record)
  })
}

/** A session that is already recorded started again (the hook's own word, no origin to add). */
export function noteRecordedStart(id: string): Promise<void> {
  return change(() => {
    const record = sessions.get(id)
    return record ? started(id, record) : false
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
 * The transcript of a session, from its id and folder only. The folder's own project directory is
 * looked at first; a session whose `cd` moved inside the project is found by its id in the others.
 * A transcript that is not written yet gets the path it would have. Undefined for an unsafe id.
 */
export async function transcriptOf(cwd: string, sessionId: string): Promise<string | undefined> {
  if (!isSafeSessionId(sessionId)) return undefined
  const root = claudeProjectsRoot()
  const name = `${sessionId}.jsonl`
  const expected = path.join(root, encodePathToSlug(cwd), name)
  const exists = (candidate: string): Promise<boolean> =>
    fs.access(candidate).then(
      () => true,
      () => false
    )
  if (await exists(expected)) return expected
  for (const project of await fs.readdir(root).catch(() => [])) {
    const candidate = path.join(root, project, name)
    if (await exists(candidate)) return candidate
  }
  return expected
}
