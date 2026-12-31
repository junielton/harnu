/**
 * Automations phase 6, S-1: `<userData>/workers.json`, `{ version: 1, jobs }`.
 *
 * The rules of `store.ts` (`automations.json`): writes are queued and atomic, a write lands on disk
 * before it becomes the in-memory state, and a file this Harnu does not understand (an unknown
 * `version`, broken JSON, a read error) opens **read-only** and is never touched. A finished job is
 * kept 90 days. Electron-free on purpose.
 */

import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import { atomicWriteFile } from '../mcp/atomic-write'
import { FINISHED_KEPT_MS, type WorkerJob } from './jobs-types'
import type { UnmigratedEntry } from './types'

export interface JobsState {
  version: 1
  jobs: WorkerJob[]
  /** Entries that are not a job, kept as they were. */
  unreadable?: UnmigratedEntry[]
}

export class JobsReadOnlyError extends Error {
  readonly code = 'WORKERS_READ_ONLY'

  constructor(message: string) {
    super(message)
    this.name = 'JobsReadOnlyError'
  }
}

export interface JobsStore {
  /** Why every save is refused, or `undefined` when the store is writable. */
  readonly readOnly: string | undefined
  /** The committed state. Never mutate it: build a new one and commit it with {@link transact}. */
  state(): JobsState
  /**
   * Decide and commit in one serialized step: `decide` sees every earlier write. Returning the same
   * state writes nothing. Rejects with {@link JobsReadOnlyError} on a read-only store.
   */
  transact<T>(decide: (s: JobsState) => { next: JobsState; result: T }): Promise<T>
}

const empty = (): JobsState => ({ version: 1, jobs: [] })

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0

const isNum = (v: unknown): v is number => Number.isFinite(v)

const listOf = (v: unknown, ok: (x: Record<string, unknown>) => boolean): unknown[] =>
  Array.isArray(v) ? v.filter((x) => isObject(x) && ok(x)) : []

const isQueueItem = (q: Record<string, unknown>): boolean =>
  isText(q.key) &&
  ['event', 'message', 'reply', 'no-answer'].includes(q.kind as string) &&
  typeof q.line === 'string' &&
  isNum(q.at)

const isTreeFile = (f: Record<string, unknown>): boolean =>
  isText(f.path) && typeof f.hash === 'string'

const isAsk = (v: unknown): boolean => isObject(v) && isText(v.kind) && typeof v.text === 'string'

const STATES = ['working', 'asleep', 'needs-you', 'stopped', 'finished']
const FINISHES = ['pr', 'checks', 'step', 'card', 'confirm']

/** The optional parts: one that is not well formed is dropped, the job is kept. */
const OPTIONAL: ReadonlyArray<[string, (v: unknown) => boolean]> = [
  ['ask', isAsk],
  ['heldAsk', isAsk],
  ['turn', (v) => isObject(v) && isNum(v.startedAt) && Array.isArray(v.foreign)],
  ['talk', (v) => isObject(v) && isText(v.sessionId) && isNum(v.askedAt) && isNum(v.sent)],
  ['sending', (v) => isObject(v) && isText(v.key) && isNum(v.at)],
  ['current', (v) => isObject(v) && isQueueItem(v)],
  ['held', (v) => v === true],
  ['backoff', (v) => isObject(v) && isNum(v.attempts) && isNum(v.retryAt)],
  ['ended', (v) => isObject(v) && isNum(v.at)],
  ['contextPercent', isNum],
  ['failureStreak', isNum],
  ['wakeSent', isNum]
]

/** One stored entry, or the reason it is not a job. */
function readJob(raw: unknown): WorkerJob | string {
  if (!isObject(raw)) return 'not an object'
  if (!isText(raw.id)) return 'no id'
  if (!isText(raw.folder)) return 'no folder'
  if (typeof raw.goal !== 'string') return 'no goal'
  if (!isObject(raw.origin)) return 'no origin'
  if (!isObject(raw.finish) || !FINISHES.includes(raw.finish.kind as string)) return 'no finish'
  const limits = raw.limits
  if (!isObject(limits) || !isNum(limits.days) || !isNum(limits.wakes)) return 'no limits'
  if (!STATES.includes(raw.state as string)) return 'unknown state'
  if (!isNum(raw.startedAt)) return 'no start time'
  const out: Record<string, unknown> = {
    ...raw,
    brief: typeof raw.brief === 'string' ? raw.brief : '',
    wakes: listOf(raw.wakes, (t) => isText(t.kind)),
    queue: listOf(raw.queue, isQueueItem),
    seenKeys: listOf(raw.seenKeys, (s) => isText(s.key) && isNum(s.at)),
    sessions: listOf(raw.sessions, (s) => isText(s.id) && isNum(s.startedAt)),
    events: listOf(raw.events, (e) => isNum(e.at) && isText(e.kind)),
    facts: isObject(raw.facts) && isNum(raw.facts.at) ? raw.facts : { at: raw.startedAt },
    wakeCount: isNum(raw.wakeCount) ? raw.wakeCount : 0
  }
  for (const key of ['tree', 'asked']) {
    if (raw[key] !== undefined) out[key] = listOf(raw[key], isTreeFile)
  }
  for (const [key, ok] of OPTIONAL) {
    if (out[key] !== undefined && !ok(out[key])) delete out[key]
  }
  return out as unknown as WorkerJob
}

const expired = (j: WorkerJob, now: number): boolean =>
  j.state === 'finished' && j.ended !== undefined && now - j.ended.at >= FINISHED_KEPT_MS

/** Without the jobs finished 90 days ago or more; the same object when there is none. */
function prune(s: JobsState, now: number): JobsState {
  const jobs = s.jobs.filter((j) => !expired(j, now))
  return jobs.length === s.jobs.length ? s : { ...s, jobs }
}

/** The entries that read, and the ones that do not (never dropped). */
function readContents(doc: Record<string, unknown>): JobsState {
  const jobs: WorkerJob[] = []
  const unreadable: UnmigratedEntry[] = Array.isArray(doc.unreadable)
    ? [...(doc.unreadable as UnmigratedEntry[])]
    : []
  for (const raw of Array.isArray(doc.jobs) ? doc.jobs : []) {
    const read = readJob(raw)
    if (typeof read === 'string') unreadable.push({ raw, reason: read })
    else jobs.push(read)
  }
  return { version: 1, jobs, ...(unreadable.length > 0 ? { unreadable } : {}) }
}

const UNTOUCHED = 'The file was not changed.'

export function parseJobsFile(text: string): { state: JobsState; readOnly?: string } {
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch {
    return { state: empty(), readOnly: `workers.json is not valid JSON. ${UNTOUCHED}` }
  }
  if (!isObject(doc)) {
    return { state: empty(), readOnly: `workers.json has an unexpected shape. ${UNTOUCHED}` }
  }
  if (doc.version !== 1) {
    return {
      state: readContents(doc),
      readOnly:
        `workers.json is version ${String(doc.version)}, which this Harnu does not know. ` +
        `Workers are read-only until you update Harnu. ${UNTOUCHED}`
    }
  }
  if (!Array.isArray(doc.jobs)) {
    return { state: empty(), readOnly: `workers.json has no list of jobs. ${UNTOUCHED}` }
  }
  return { state: readContents(doc) }
}

const serialize = (s: JobsState): string => JSON.stringify(s, null, 2) + '\n'

export async function openJobsStore(
  filePath: string,
  now: () => number = Date.now
): Promise<JobsStore> {
  let state = empty()
  let readOnly: string | undefined
  try {
    ;({ state, readOnly } = parseJobsFile(await fs.readFile(filePath, 'utf8')))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      readOnly = `workers.json could not be read: ${messageOf(e)}. ${UNTOUCHED}`
    }
  }
  state = prune(state, now())

  let queue: Promise<unknown> = Promise.resolve()
  return {
    readOnly,
    state: () => state,
    transact: (decide) => {
      const work = async (): Promise<ReturnType<typeof decide>['result']> => {
        if (readOnly) throw new JobsReadOnlyError(readOnly)
        const { next, result } = decide(state)
        if (next !== state) {
          const body = serialize(prune(next, now()))
          if (body !== serialize(state)) {
            await fs.mkdir(dirname(filePath), { recursive: true })
            await atomicWriteFile(filePath, body, 0o600)
            // Memory is exactly what the file says, so a second boot reads what this one holds.
            state = parseJobsFile(body).state
          }
        }
        return result
      }
      const run = queue.then(work, work)
      queue = run.catch(() => undefined)
      return run
    }
  }
}
