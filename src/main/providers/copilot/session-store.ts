/**
 * Copilot CLI's sessions on disk (T545 D1, A4): `$COPILOT_HOME/session-state/<id>/` holds
 * `workspace.yaml` (id, cwd, name, branch, timestamps) and `events.jsonl` (the event log, whose
 * first line is `session.start` with `data.context.cwd`). Read-only, async, and never a state: a
 * listing says what sessions exist, not what they are doing (spec §9).
 */
import { open, readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { SessionSummary } from '../../../shared/agent-adapter'
import { sameFolder } from '../../../shared/same-folder'
import { adapterOwner, withOwner } from '../../monitor/stall-owner'
import { COPILOT_PROVIDER_ID } from './provider-id'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The most of `events.jsonl` a listing reads: enough for `session.start`, never the whole log. */
const EVENTS_HEAD_BYTES = 4096

export const LIST_LIMIT_DEFAULT = 200
/** Sessions summarized at once: a large store must not open every session's files together. */
export const LIST_CONCURRENCY = 16

/**
 * Sessions one batch of a refresh reads at most (P1). The first refresh after start reads every
 * session (10,000 on the reference fleet, about 1 s of CPU): in one go that kept the main thread busy
 * past 50 ms, a flood of short fs completions with no idle moment between them. A batch is at most
 * this many sessions and at most {@link FILL_SLICE_MS} of wall time, then the refresh pauses
 * {@link FILL_GAP_MS} so the loop goes idle before the next batch. The reference store fills in over
 * about a second; a refresh that only compares sizes and times (every 30 s) is a few batches.
 */
export const FILL_BATCH = 200
/** A batch starts no new session once this long has passed since it began (a slow or busy machine). */
export const FILL_SLICE_MS = 16
/** The pause between two batches: long enough for the loop to idle on both the app's probe and the suite's. */
export const FILL_GAP_MS = 8

export interface BatchOptions {
  batch?: number
  sliceMs?: number
  gapMs?: number
  concurrency?: number
  /** Called once per batch with how many items it ran (tests). */
  onBatch?(size: number): void
}

/**
 * `fn` over every item exactly once, in batches: at most `batch` items and `sliceMs` of wall time each,
 * at most `concurrency` at once inside a batch, with a `gapMs` pause between batches.
 */
export async function runInBatches<T>(
  items: readonly T[],
  fn: (item: T) => Promise<void>,
  opts: BatchOptions = {}
): Promise<void> {
  const batch = Math.max(1, opts.batch ?? FILL_BATCH)
  const sliceMs = opts.sliceMs ?? FILL_SLICE_MS
  const gapMs = opts.gapMs ?? FILL_GAP_MS
  const concurrency = Math.max(1, opts.concurrency ?? LIST_CONCURRENCY)
  let next = 0
  while (next < items.length) {
    const startedAt = performance.now()
    const end = Math.min(items.length, next + batch)
    let ran = 0
    const worker = async (): Promise<void> => {
      // The first item of a batch always runs, so a slow machine still makes progress.
      while (next < end && (ran === 0 || performance.now() - startedAt < sliceMs)) {
        const item = items[next++]
        ran++
        await fn(item)
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, end - next) }, worker))
    opts.onBatch?.(ran)
    if (next < items.length) await sleep(gapMs)
  }
}

export interface WorkspaceYaml {
  id?: string
  cwd?: string
  name?: string
  branch?: string
  updatedAt?: number
}

function unquote(raw: string): string {
  const v = raw.trim()
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'"))
    return v.slice(1, -1).replace(/''/g, "'")
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    try {
      return JSON.parse(v) as string
    } catch {
      return v.slice(1, -1)
    }
  }
  return v
}

/** Top-level scalars of `workspace.yaml` only, tolerant; no YAML dependency. */
export function readWorkspaceYaml(text: string): WorkspaceYaml {
  const out: WorkspaceYaml = {}
  for (const line of text.split(/\r?\n/)) {
    const m = /^([a-z_]+):[ \t]+(.+)$/.exec(line)
    if (!m) continue
    const value = unquote(m[2])
    if (value === '') continue
    switch (m[1]) {
      case 'id':
        out.id = value
        break
      case 'cwd':
        out.cwd = value
        break
      case 'name':
        out.name = value
        break
      case 'branch':
        out.branch = value
        break
      case 'updated_at': {
        const t = Date.parse(value)
        if (Number.isFinite(t)) out.updatedAt = t
        break
      }
    }
  }
  return out
}

const isMissing = (err: unknown): boolean =>
  (err as NodeJS.ErrnoException | null)?.code === 'ENOENT' ||
  (err as NodeJS.ErrnoException | null)?.code === 'ENOTDIR'

/**
 * A file that is not there reads as null. Any other error (EMFILE, EACCES, EIO) is thrown: the
 * refresh then skips that session without remembering it, so it is read again on the next refresh
 * instead of staying hidden until Copilot writes to it.
 */
const missingAsNull = <T>(p: Promise<T>): Promise<T | null> =>
  p.catch((err: unknown) => {
    if (isMissing(err)) return null
    throw err
  })

/** `data.context.cwd` of the log's first line, from at most its first 4 KiB. */
async function cwdFromEvents(path: string): Promise<string | undefined> {
  // The log can go between the caller's `stat` and this `open`: that skips the session, never the
  // whole listing. Any other error is thrown (see `missingAsNull`).
  const h = await missingAsNull(open(path, 'r'))
  if (!h) return undefined
  try {
    const buf = Buffer.alloc(EVENTS_HEAD_BYTES)
    const { bytesRead } = await h.read(buf, 0, EVENTS_HEAD_BYTES, 0)
    return cwdFromFirstLine(buf.subarray(0, bytesRead).toString('utf8'))
  } finally {
    await h.close()
  }
}

/** A log whose first line is not JSON names no folder. */
function cwdFromFirstLine(text: string): string | undefined {
  try {
    const first = text.split('\n')[0]
    const ev = JSON.parse(first) as { type?: unknown; data?: { context?: { cwd?: unknown } } }
    const cwd = ev.type === 'session.start' ? ev.data?.context?.cwd : undefined
    return typeof cwd === 'string' && cwd !== '' ? cwd : undefined
  } catch {
    return undefined
  }
}

/** What a session's two files look like on disk: a change in either means read it again. */
async function signature(dir: string): Promise<string> {
  const part = (st: { mtimeMs: number; size: number } | null): string =>
    st ? `${st.mtimeMs}:${st.size}` : '-'
  const [events, yaml] = await Promise.all([
    stat(join(dir, 'events.jsonl')).catch(() => null),
    stat(join(dir, 'workspace.yaml')).catch(() => null)
  ])
  return `${part(events)}|${part(yaml)}`
}

async function summarize(root: string, id: string): Promise<SessionSummary | null> {
  const dir = join(root, id)
  const events = join(dir, 'events.jsonl')
  const [yamlText, eventsStat, dirStat] = await Promise.all([
    missingAsNull(readFile(join(dir, 'workspace.yaml'), 'utf8')),
    missingAsNull(stat(events)),
    missingAsNull(stat(dir))
  ])
  if (!dirStat?.isDirectory()) return null
  const yaml = yamlText !== null ? readWorkspaceYaml(yamlText) : {}
  const cwd = yaml.cwd ?? (eventsStat ? await cwdFromEvents(events) : undefined)
  if (cwd === undefined) return null
  return {
    nativeId: id,
    cwd,
    ...(yaml.name !== undefined ? { title: yaml.name } : {}),
    ...(yaml.branch !== undefined ? { branch: yaml.branch } : {}),
    modifiedAt: Math.round((eventsStat ?? dirStat).mtimeMs),
    resumable: eventsStat !== null
  }
}

/**
 * The newest sessions every refresh looks at again: as many as Harnu's listing shows
 * (`MAX_SESSIONS` in `adapter-sessions.ts`).
 */
export const INDEX_HOT = 1_000
/** The rest are looked at again a slice at a time: each one at least every this many refreshes. */
export const INDEX_COLD_ROUNDS = 10

interface IndexEntry {
  sig: string
  summary: SessionSummary | null
}

/**
 * What one store root held at the last refresh (P13: discovery works from what changed). A refresh
 * lists the root once, reads a new session in full, and for the others only compares the two files'
 * size and time: every one of the newest {@link INDEX_HOT}, every folder that had nothing listable
 * yet (a session caught half-written shows as soon as its files are), and a rotating tenth of the rest. A
 * session that comes back to life outside Harnu after sitting past the newest 1,000 shows within
 * {@link INDEX_COLD_ROUNDS} refreshes; one Harnu starts or resumes is a new folder or a hot one. The
 * first refresh after start reads the whole store once, in batches ({@link runInBatches}), so the
 * sessions fill in over about a second and no batch holds the main thread. A listing that arrives
 * while it runs waits for it and one follow-up refresh: no session is listed twice, and one started
 * during the fill is in the answer.
 */
class SessionIndex {
  private readonly entries = new Map<string, IndexEntry>()
  private coldAt = 0
  private inFlight: Promise<SessionSummary[]> | null = null
  private followUp: Promise<SessionSummary[]> | null = null

  constructor(private readonly root: string) {}

  /**
   * Every session the store holds, unsorted. A call while a refresh runs (a listing that lands during
   * the first fill) gets one more refresh after it, shared by every such call: the running one listed
   * the store before the call, so a session started meanwhile would otherwise wait for the next tick.
   * The follow-up reads only what changed.
   */
  refresh(): Promise<SessionSummary[]> {
    if (this.inFlight) {
      this.followUp ??= this.inFlight
        .catch(() => undefined)
        .then(() => {
          this.followUp = null
          return this.refresh()
        })
      return this.followUp
    }
    this.inFlight = this.run().finally(() => (this.inFlight = null))
    return this.inFlight
  }

  private async run(): Promise<SessionSummary[]> {
    const names = (await readdir(this.root)).filter((n) => UUID_RE.test(n))
    const present = new Set(names)
    for (const id of [...this.entries.keys()]) if (!present.has(id)) this.entries.delete(id)
    const fresh = names.filter((n) => !this.entries.has(n))
    const known = withOwner(adapterOwner(COPILOT_PROVIDER_ID, 'list'), 'job', () => this.toCheck())
    await runInBatches([...fresh, ...known], async (id) => {
      const dir = join(this.root, id)
      const sig = await signature(dir)
      const had = this.entries.get(id)
      if (had && had.sig === sig) return
      // A transient error reading one session skips it this time and caches nothing, so the next
      // refresh reads it again; it never fails the listing.
      const summary = await summarize(this.root, id).catch(() => undefined)
      if (summary !== undefined) this.entries.set(id, { sig, summary })
    })
    const out: SessionSummary[] = []
    for (const e of this.entries.values()) if (e.summary) out.push(e.summary)
    return out
  }

  /** The known sessions this refresh compares again: the hot ones, and the next cold slice. */
  private toCheck(): string[] {
    const known = [...this.entries.entries()]
    known.sort(
      (a, b) =>
        (b[1].summary?.modifiedAt ?? 0) - (a[1].summary?.modifiedAt ?? 0) || (a[0] < b[0] ? -1 : 1)
    )
    // A folder with nothing listable yet (Copilot is still writing it, or it is not a session) is
    // looked at on every refresh: a brand-new session must show at once, not when the rotation
    // reaches it. Two `stat`s each; such folders are few.
    const pending = known.filter(([, e]) => e.summary === null).map(([id]) => id)
    const listed = known.filter(([, e]) => e.summary !== null)
    const hot = [...listed.slice(0, INDEX_HOT).map(([id]) => id), ...pending]
    const cold = listed.slice(INDEX_HOT).map(([id]) => id)
    cold.sort()
    if (cold.length === 0) return hot
    const slice = Math.ceil(cold.length / INDEX_COLD_ROUNDS)
    const start = this.coldAt % cold.length
    this.coldAt = start + slice
    const picked = cold.slice(start, start + slice)
    if (picked.length < slice) picked.push(...cold.slice(0, slice - picked.length))
    return [...hot, ...picked]
  }
}

/** One index per store root; a few at most (tests make many roots, the app one). */
const INDEX_ROOTS_MAX = 8
const indexes = new Map<string, SessionIndex>()

function indexFor(root: string): SessionIndex {
  let ix = indexes.get(root)
  if (ix) {
    indexes.delete(root) // most recently used goes last
  } else {
    ix = new SessionIndex(root)
    if (indexes.size >= INDEX_ROOTS_MAX) indexes.delete(indexes.keys().next().value as string)
  }
  indexes.set(root, ix)
  return ix
}

const cursorOf = (s: SessionSummary): string => `${s.modifiedAt}:${s.nativeId}`

/** Newest first, then by id; a cursor is the last `modifiedAt:id` of the previous page. */
function before(s: SessionSummary, cursor: string): boolean {
  const i = cursor.indexOf(':')
  const at = Number(cursor.slice(0, i))
  const id = cursor.slice(i + 1)
  return s.modifiedAt < at || (s.modifiedAt === at && s.nativeId > id)
}

/**
 * One page of Copilot's sessions under `root` (`$COPILOT_HOME/session-state`). A missing root is
 * an empty page; a root Harnu cannot read throws, so a caller can tell "none" from "could not look".
 */
export async function listCopilotSessions(
  root: string,
  req: { cwd?: string; cursor?: string; limit?: number }
): Promise<{ sessions: SessionSummary[]; cursor: string }> {
  let summaries: SessionSummary[]
  try {
    summaries = await indexFor(root).refresh()
  } catch (err) {
    if (isMissing(err)) {
      indexes.delete(root)
      return { sessions: [], cursor: '' }
    }
    throw err
  }
  // T545 D8: the sort over the whole store is the listing's one synchronous segment (P9).
  return withOwner(adapterOwner(COPILOT_PROVIDER_ID, 'list'), 'job', () => {
    const all = summaries
      .filter((s) => req.cwd === undefined || sameFolder(s.cwd, req.cwd, process.platform))
      .sort((a, b) => b.modifiedAt - a.modifiedAt || a.nativeId.localeCompare(b.nativeId))
    const after = req.cursor ? all.filter((s) => before(s, req.cursor as string)) : all
    const page = after.slice(0, Math.max(1, req.limit ?? LIST_LIMIT_DEFAULT))
    return { sessions: page, cursor: page.length > 0 ? cursorOf(page[page.length - 1]) : '' }
  })
}

/** Whether Copilot has a resumable session `id` under `root`; `unknown` when the root cannot be read. */
export async function copilotSessionExists(root: string, id: string): Promise<boolean | 'unknown'> {
  if (!UUID_RE.test(id)) return false
  try {
    await readdir(root)
  } catch (err) {
    return isMissing(err) ? false : 'unknown'
  }
  try {
    return (await stat(join(root, id, 'events.jsonl'))).isFile()
  } catch (err) {
    return isMissing(err) ? false : 'unknown'
  }
}
