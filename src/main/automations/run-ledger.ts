/**
 * T90: the run ledger. It remembers what each automation run wrote, so an event a run caused for its
 * own automation never starts that automation again (spec
 * `docs/specs/2026-12-18-automation-self-trigger-guard/spec.md`).
 *
 * - **Runs and their sessions.** The engine mints a run's session id before the spawn and opens the run
 *   here ({@link beginRun}) with its automation and project. A session the run starts on its own
 *   credential (`create_session`, a card its manifest stamped) is linked to it ({@link linkRunSession}).
 *   Hooks from a run's subagents carry the parent session id, so they count as the run's.
 * - **Writes.** A file tool's `PostToolUse` from one of those sessions records the file's mtime after the
 *   write ({@link recordToolWrite}).
 * - **Intervals.** A shell call (`PreToolUse` to `PostToolUse` of `Bash`) and a Harnu verb called on a
 *   run credential record a time interval: a file whose mtime falls inside one, widened for mtime
 *   granularity, is the run's own (D-1). A call that never closes closes at the run's end.
 * - **Judgment.** {@link isOwn} says whether every probe of an event is the automation's own;
 *   {@link isBusy} whether a run of it is live in the project or ended less than {@link OWN_RUN_TAIL_MS}
 *   ago, which is when the engine holds its events.
 *
 * In memory only: after a restart nothing is the run's own, so a held event starts (it fails open), at
 * the cost of one extra run, never a loop. A finished run's records are dropped
 * {@link RETAIN_AFTER_END_MS} after it ended and stopped writing.
 */

import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { OwnProbe } from './types'

/** The file source's debounce (`event-sources.ts`), mirrored so this module imports no watcher code. */
const FILE_DEBOUNCE_MS = 2_000
/** D-2: how long after a run ends its automation's events are still held, then judged. */
export const OWN_RUN_TAIL_MS = FILE_DEBOUNCE_MS + 1_000
/** A shell interval is widened by this on each side, for filesystem mtime granularity (D-1). */
export const SHELL_SLACK_MS = 1_000
/** A finished run's records are kept this long after its last activity. */
export const RETAIN_AFTER_END_MS = 10 * 60_000
/** Never hold more than this many writes per run; the oldest leave first. */
const WRITES_CAP = 5_000
/** The tools whose `PostToolUse` names the file they wrote. */
export const FILE_TOOLS: readonly string[] = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']

interface Interval {
  from: number
  to?: number
}

interface RunRecord {
  automationId: string
  folder: string
  startedAt: number
  endedAt?: number
  /** The last write or interval end, so a session the run started keeps it alive. */
  touchedAt: number
  /** `<file>\0<mtime>` of every write a file tool reported. */
  writes: Set<string>
  /** Open and closed intervals by an id (a `tool_use_id`, or a verb call's own). */
  intervals: Map<string, Interval>
}

const runs = new Map<string, RunRecord>()
/** Every session that belongs to a run, its own included, to the run's session id. */
const sessions = new Map<string, string>()

let statFile = async (file: string): Promise<{ mtimeMs: number } | null> => {
  try {
    return await fs.stat(file)
  } catch {
    return null
  }
}
let realpath = async (file: string): Promise<string> => {
  try {
    return await fs.realpath(file)
  } catch {
    return path.resolve(file)
  }
}

const writeKey = (file: string, mtimeMs: number): string => `${file}\0${Math.round(mtimeMs)}`
const runOfSession = (sid: string): RunRecord | undefined => {
  const run = sessions.get(sid)
  return run === undefined ? undefined : runs.get(run)
}

/** Drop the records of runs that ended and went quiet more than {@link RETAIN_AFTER_END_MS} ago. */
function prune(now: number): void {
  for (const [sid, r] of runs) {
    if (r.endedAt === undefined) continue
    if (now - Math.max(r.endedAt, r.touchedAt) <= RETAIN_AFTER_END_MS) continue
    runs.delete(sid)
    for (const [s, owner] of sessions) if (owner === sid) sessions.delete(s)
  }
}

/** A run starts: `sid` is its own session, minted before the spawn. */
export function beginRun(
  sid: string,
  where: { automationId: string; folder: string },
  now = Date.now()
): void {
  if (!sid) return
  prune(now)
  runs.set(sid, {
    automationId: where.automationId,
    folder: path.resolve(where.folder),
    startedAt: now,
    touchedAt: now,
    writes: new Set(),
    intervals: new Map()
  })
  sessions.set(sid, sid)
}

/** A run ended. Every interval still open closes now. */
export function endRun(sid: string, now = Date.now()): void {
  const r = runs.get(sid)
  if (!r || r.endedAt !== undefined) return
  r.endedAt = now
  r.touchedAt = Math.max(r.touchedAt, now)
  for (const i of r.intervals.values()) if (i.to === undefined) i.to = now
}

/**
 * A session the run started on its own credential belongs to it. `run` is the run's session id, or
 * the `run:<sid>` form a credential names.
 */
export function linkRunSession(childSid: string, run: string): void {
  const parent = run.startsWith('run:') ? run.slice(4) : run
  const owner = sessions.get(parent)
  if (!childSid || owner === undefined) return
  sessions.set(childSid, owner)
}

/** The run `sid` belongs to, by its session id; for tests and the verb handlers. */
export function runSessionOf(sid: string): string | undefined {
  return sessions.get(sid)
}

/** A file tool of a run's session wrote `file`: record its mtime as it is now. */
export async function recordToolWrite(sid: string, file: string, now = Date.now()): Promise<void> {
  const r = runOfSession(sid)
  if (!r || !file) return
  const abs = await realpath(path.resolve(r.folder, file))
  const st = await statFile(abs)
  if (!st) return
  r.writes.add(writeKey(abs, st.mtimeMs))
  if (r.writes.size > WRITES_CAP) {
    const oldest = r.writes.values().next().value
    if (oldest !== undefined) r.writes.delete(oldest)
  }
  r.touchedAt = Math.max(r.touchedAt, now)
}

/** A shell call (or a verb call) of a run's session opens an interval. */
export function openInterval(sid: string, id: string, now = Date.now()): void {
  const r = runOfSession(sid)
  if (!r || !id || r.intervals.has(id)) return
  r.intervals.set(id, { from: now })
  r.touchedAt = Math.max(r.touchedAt, now)
}

/** The matching call ended. One that never opened opens and closes here, with no width. */
export function closeInterval(sid: string, id: string, now = Date.now()): void {
  const r = runOfSession(sid)
  if (!r || !id) return
  const i = r.intervals.get(id)
  if (i) i.to = now
  else r.intervals.set(id, { from: now, to: now })
  r.touchedAt = Math.max(r.touchedAt, now)
}

/**
 * Run `fn`, a Harnu verb called on a run credential (`run:<sid>`), inside an interval of that run: a
 * card or memory file it writes then counts as the run's own. Anything else runs as it is.
 */
export async function withRunInterval<T>(
  run: string | undefined,
  fn: () => Promise<T>
): Promise<T> {
  const sid = run?.startsWith('run:') ? run.slice(4) : undefined
  if (!sid || !runOfSession(sid)) return fn()
  const id = `verb:${Math.random().toString(36).slice(2)}`
  openInterval(sid, id)
  try {
    return await fn()
  } finally {
    closeInterval(sid, id)
  }
}

/**
 * Whether a run of `automationId` is live in `folder`, or ended less than {@link OWN_RUN_TAIL_MS} ago:
 * while it is, the engine holds that automation's events in that project.
 */
export function isBusy(automationId: string, folder: string, now = Date.now()): boolean {
  const at = path.resolve(folder)
  for (const r of runs.values()) {
    if (r.automationId !== automationId || r.folder !== at) continue
    if (r.endedAt === undefined || now - r.endedAt < OWN_RUN_TAIL_MS) return true
  }
  return false
}

/** When the last tail of a run of `automationId` in `folder` passes, if one has not yet. */
export function busyUntil(automationId: string, folder: string): number | undefined {
  const at = path.resolve(folder)
  let until: number | undefined
  for (const r of runs.values()) {
    if (r.automationId !== automationId || r.folder !== at || r.endedAt === undefined) continue
    until = Math.max(until ?? 0, r.endedAt + OWN_RUN_TAIL_MS)
  }
  return until
}

function ownWrite(r: RunRecord, file: string, mtimeMs: number): boolean {
  if (r.writes.has(writeKey(file, mtimeMs))) return true
  for (const i of r.intervals.values()) {
    const to = i.to ?? Number.POSITIVE_INFINITY
    if (mtimeMs >= i.from - SHELL_SLACK_MS && mtimeMs <= to + SHELL_SLACK_MS) return true
  }
  return false
}

/**
 * Whether an event of `automationId` in `folder` is the run's own: it has probes, and every one is a
 * write or a settle of one of that automation's runs in that project. Never another automation's.
 */
export function isOwn(
  automationId: string,
  folder: string,
  probes: readonly OwnProbe[],
  now = Date.now()
): boolean {
  prune(now)
  if (probes.length === 0) return false
  const at = path.resolve(folder)
  const mine = [...runs.entries()].filter(
    ([, r]) => r.automationId === automationId && r.folder === at
  )
  if (mine.length === 0) return false
  return probes.every((p) => {
    if (p.kind === 'settle') {
      const run = sessions.get(p.by)
      return run !== undefined && mine.some(([sid]) => sid === run)
    }
    return mine.some(([, r]) => ownWrite(r, p.file, p.mtimeMs))
  })
}

// ---- A worker's turns (Automations P6) ------------------------------------------------------------

/**
 * One file tool or shell call, as its hook reported it. A worker is told of these to keep the list of
 * its own uncommitted changes (`jobs-folder.ts`).
 */
export interface ToolUse {
  sessionId: string
  phase: 'shell-open' | 'shell-close' | 'write'
  /** The call's `tool_use_id`. */
  id: string
  /** `write`: the file the tool wrote. */
  file?: string
}

const toolObservers = new Set<(use: ToolUse) => void>()

/**
 * Hear of every file write and shell call a run's tool hooks report, in the order they arrive and
 * before anything here awaits. Returns the unsubscribe.
 */
export function observeTools(fn: (use: ToolUse) => void): () => void {
  toolObservers.add(fn)
  return () => void toolObservers.delete(fn)
}

function toolUseOf(event: string, body: Record<string, unknown>): ToolUse | undefined {
  const sessionId = str(body.session_id)
  const tool = str(body.tool_name)
  if (!sessionId || !tool) return undefined
  const id = str(body.tool_use_id) ?? ''
  if (tool === 'Bash') {
    if (event === 'PreToolUse') return { sessionId, phase: 'shell-open', id }
    if (event === 'PostToolUse' || event === 'PostToolUseFailure') {
      return { sessionId, phase: 'shell-close', id }
    }
    return undefined
  }
  if (event !== 'PostToolUse' || !FILE_TOOLS.includes(tool)) return undefined
  const input = body.tool_input
  if (!input || typeof input !== 'object') return undefined
  const rec = input as Record<string, unknown>
  const file = str(rec.file_path) ?? str(rec.notebook_path)
  return file ? { sessionId, phase: 'write', id, file } : undefined
}

// ---- The Hook Bridge -----------------------------------------------------------------------------

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)

/**
 * One tool hook of the run-only set (`hook-settings-blob.ts`, tag `run_tool`): a `Bash` call opens an
 * interval at `PreToolUse` and closes it at `PostToolUse` or `PostToolUseFailure`; a file tool's
 * `PostToolUse` records the file it wrote. The observers hear of it first; the ledger itself ignores
 * a session that is no run's.
 */
export async function handleRunToolHook(
  event: string,
  body: Record<string, unknown>,
  now = Date.now()
): Promise<void> {
  const use = toolUseOf(event, body)
  if (!use) return
  for (const fn of toolObservers) fn(use)
  const { sessionId: sid, phase, id, file } = use
  if (!runOfSession(sid)) return
  if (phase === 'shell-open') openInterval(sid, id, now)
  else if (phase === 'shell-close') closeInterval(sid, id, now)
  else if (file) await recordToolWrite(sid, file, now)
}

// ---- Tests -------------------------------------------------------------------------------------

export function resetRunLedgerForTests(
  seams: {
    stat?: (file: string) => Promise<{ mtimeMs: number } | null>
    realpath?: (file: string) => Promise<string>
  } = {}
): void {
  runs.clear()
  sessions.clear()
  if (seams.stat) statFile = seams.stat
  if (seams.realpath) realpath = seams.realpath
}
