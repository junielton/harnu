/**
 * Who a session belongs to (BUG-300): only a session whose transcript holds an operator entry is
 * worth a judge call. Sessions Claude or Harnu created to orchestrate work (dispatched
 * executors, verifiers, ticks, the judge's own runs) never carry one until the operator types
 * in them, and a card about such a session is a question nobody at the keyboard can answer.
 *
 * "An operator entry" is exactly what `segment.ts` tags `OPERATOR`: `origin.kind === 'human'`
 * that is not a `[Harnu ·` injection. The check is on the whole transcript, not the segment
 * since the cursor: the operator's one message may be many turns old.
 *
 * One entry does not count (BUG-308): the launch prompt of a session Harnu spawned FOR AN AGENT
 * lands in the transcript as a human entry. Such a session needs a human entry after that first
 * one. A session whose origin is unknown keeps its first entry (recall over noise).
 *
 * With a cutoff (`activeSince`, T848) an entry counts only when it was typed at or after it: a
 * session whose operator last typed before Your move was switched on is not looked at until the
 * operator types in it again. An entry with no readable timestamp counts (recall over noise).
 *
 * A scan remembers how far it got and what it saw (when the first human entry and the newest
 * later operator entry were typed), so every ask reads only what was appended since the last one,
 * whatever the cutoff is: an agent session with a long transcript is read once, not once per
 * Stop. Memory only: after a restart the first ask scans from the top.
 */

import { createReadStream, promises as fs } from 'node:fs'
import type { TranscriptLookup } from '../transcript-locator'
import { buildSegment, hasOperatorEntry } from './segment'
import type { YourMoveStore } from './store'

export interface OperatorGate {
  /**
   * Does the transcript at `path` hold an operator entry, typed at or after `since` when one is
   * given? Unreadable counts as no.
   */
  has(sessionId: string, path: string, since?: number): Promise<boolean>
  /** Like `has`, but tells a transcript read to the end with none (`no`) from one that could not be read. */
  status(sessionId: string, path: string, since?: number): Promise<'yes' | 'no' | 'unknown'>
  /** When the operator last typed in the transcript; null when never, or it cannot be read. */
  lastReplyAt(path: string): Promise<number | null>
}

/** When an operator entry among `lines` was typed, newest first; null when none says. */
export function lastReplyIn(lines: readonly Record<string, unknown>[]): number | null {
  let last: number | null = null
  for (const line of lines) {
    if (!hasOperatorEntry(buildSegment([line]))) continue
    const at = typeof line.timestamp === 'string' ? Date.parse(line.timestamp) : NaN
    if (!Number.isNaN(at) && (last === null || at > last)) last = at
  }
  return last
}

/** Remembered sessions: the oldest go first. */
const MAX_REMEMBERED = 5_000
const NEWLINE = 0x0a

/** What the scan of one transcript knows so far. */
interface Progress {
  /** Byte offset just past the last whole line looked at. */
  scannedTo: number
  /** The first human entry has been passed: it may be a launch prompt. */
  booted: boolean
  /** ...and it reads as the operator's (it is not a `[Harnu ·` injection). */
  bootIsOperator: boolean
  /** When the first human entry was typed; +Infinity when it says no readable time. */
  bootAt: number
  /**
   * When the newest operator entry after the first human one was typed: no launch prompt can
   * explain it. Null when there is none, +Infinity when one says no readable time.
   */
  lastAt: number | null
}

const NOTHING: Progress = {
  scannedTo: 0,
  booted: false,
  bootIsOperator: false,
  bootAt: Infinity,
  lastAt: null
}

/** A cheap pre-filter: only a line that says `human` can be an operator entry. */
const HUMAN = Buffer.from('human')

/** The line as a record, when it can be an operator entry at all. */
function humanRecord(line: Buffer): Record<string, unknown> | null {
  if (line.indexOf(HUMAN) === -1) return null
  try {
    const v: unknown = JSON.parse(line.toString('utf8'))
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
    return v as Record<string, unknown>
  } catch {
    return null // a malformed line is skipped, as the reader skips it
  }
}

/** When a transcript line says it was written; +Infinity when it does not say (it is kept). */
export function entryTime(line: Record<string, unknown>): number {
  const at = typeof line.timestamp === 'string' ? Date.parse(line.timestamp) : NaN
  return Number.isNaN(at) ? Infinity : at
}

/** What a transcript line is, as far as who typed it goes; null when no human entry. */
function humanLine(line: Buffer): { operator: boolean; at: number } | null {
  const record = humanRecord(line)
  if (!record) return null
  const entries = buildSegment([record])
  return entries.some((e) => e.from === 'human')
    ? { operator: hasOperatorEntry(entries), at: entryTime(record) }
    : null
}

/** The whole lines of `path` from byte `from`, with the bytes each one takes in the file. */
async function* wholeLines(path: string, from: number): AsyncGenerator<[Buffer, number]> {
  let carry: Buffer = Buffer.alloc(0)
  const stream = createReadStream(path, { start: from })
  try {
    for await (const chunk of stream) {
      const buf = carry.length === 0 ? (chunk as Buffer) : Buffer.concat([carry, chunk as Buffer])
      let start = 0
      for (let nl = buf.indexOf(NEWLINE, start); nl !== -1; nl = buf.indexOf(NEWLINE, start)) {
        yield [buf.subarray(start, nl), nl + 1 - start]
        start = nl + 1
      }
      carry = buf.subarray(start)
    }
  } finally {
    stream.destroy()
  }
}

async function lastReplyAt(path: string): Promise<number | null> {
  let last: number | null = null
  try {
    for await (const [line] of wholeLines(path, 0)) {
      const record = humanRecord(line)
      const at = record ? lastReplyIn([record]) : null
      if (at !== null && (last === null || at > last)) last = at
    }
  } catch {
    return null // unreadable: nothing is known, so nothing is closed on it
  }
  return last
}

/** Scan the whole lines appended since `at` stopped. Null when the file could not be read. */
async function scanFrom(path: string, at: Progress): Promise<Progress | null> {
  let size: number
  try {
    size = (await fs.stat(path)).size
  } catch {
    return null
  }
  // A rewritten file: what was said before is not there any more.
  const out: Progress = size < at.scannedTo ? { ...NOTHING } : { ...at }
  // Nothing appended: nothing to read.
  if (size === out.scannedTo) return out
  for await (const [line, bytes] of wholeLines(path, out.scannedTo)) {
    const entry = humanLine(line)
    out.scannedTo += bytes
    if (!entry) continue
    if (!out.booted) {
      out.booted = true
      out.bootIsOperator = entry.operator
      out.bootAt = entry.at
    } else if (entry.operator) {
      out.lastAt = out.lastAt === null ? entry.at : Math.max(out.lastAt, entry.at)
    }
  }
  return out
}

export function createOperatorGate(
  deps: {
    /** Whether Harnu spawned the session for an agent. Only a sure answer is `true`. */
    agentSpawned?(sessionId: string): Promise<boolean>
  } = {}
): OperatorGate {
  /** id → how far each transcript was scanned and what it held. */
  const progress = new Map<string, Progress>()
  /** One scan per session at a time: a burst of hooks shares it. */
  const running = new Map<string, Promise<Progress | null>>()

  const remember = (id: string, value: Progress): void => {
    progress.delete(id)
    progress.set(id, value)
    if (progress.size > MAX_REMEMBERED) progress.delete(progress.keys().next().value as string)
  }

  const isAgent = async (sessionId: string): Promise<boolean> => {
    try {
      return (await deps.agentSpawned?.(sessionId)) ?? false
    } catch {
      return false // unknown: the entry counts
    }
  }

  async function scan(sessionId: string, path: string): Promise<Progress | null> {
    try {
      const next = await scanFrom(path, progress.get(sessionId) ?? NOTHING)
      // Unreadable now: nothing remembered, asked again at the next trigger.
      if (next === null) return null
      remember(sessionId, next)
      return next
    } catch (e) {
      console.error(`[your-move] operator check failed for ${sessionId}: ${(e as Error).message}`)
      return null
    }
  }

  /** Reads what was appended since the last ask; concurrent asks share one read. */
  const refresh = (sessionId: string, path: string): Promise<Progress | null> => {
    const live = running.get(sessionId)
    if (live) return live
    const run = scan(sessionId, path).finally(() => running.delete(sessionId))
    running.set(sessionId, run)
    return run
  }

  const counts = (at: number, since: number | undefined): boolean =>
    since === undefined || at >= since

  async function status(
    sessionId: string,
    path: string,
    since?: number
  ): Promise<'yes' | 'no' | 'unknown'> {
    const p = await refresh(sessionId, path)
    if (p === null) return 'unknown'
    if (p.lastAt !== null && counts(p.lastAt, since)) return 'yes'
    if (!p.bootIsOperator || !counts(p.bootAt, since)) return 'no'
    return (await isAgent(sessionId)) ? 'no' : 'yes'
  }

  return {
    status,
    has: async (sessionId, path, since) => (await status(sessionId, path, since)) === 'yes',
    lastReplyAt
  }
}

export interface CleanupDeps {
  store: YourMoveStore
  gate: OperatorGate
  lookup(sessionId: string): Promise<TranscriptLookup>
  now(): number
}

/**
 * Closes the open judge cards of sessions the operator never typed in, through the store's own
 * `transact`: the queue drops to operator sessions only. A card closes only when the session's
 * transcript is known to be absent (the whole projects tree was listed) or was read to the end
 * with no operator entry. A lookup that failed, threw or could not read the file keeps the
 * card: a false alarm beats a lost question. Death, mission and human-gate cards point at
 * items the operator owns and are left alone; a verb card is an agent handing the ball over
 * on purpose.
 */
export async function closeIneligibleCards(deps: CleanupDeps): Promise<number> {
  const ids = new Set<string>()
  for (const c of deps.store.state().cards) {
    if (c.closedAt === undefined && (c.source === 'judge' || c.source === 'judge-failure')) {
      ids.add(c.sessionId)
    }
  }
  const ineligible: string[] = []
  for (const id of ids) {
    try {
      const found = await deps.lookup(id)
      if (found.state === 'missing') ineligible.push(id)
      else if (found.state === 'found' && (await deps.gate.status(id, found.path)) === 'no') {
        ineligible.push(id)
      }
    } catch {
      /* could not tell: the card stays (a false alarm beats a lost question) */
    }
  }
  if (ineligible.length === 0) return 0
  const set = new Set(ineligible)
  return deps.store.transact((s) => {
    const now = deps.now()
    let closed = 0
    const cards = s.cards.map((c) => {
      if (
        c.closedAt !== undefined ||
        !set.has(c.sessionId) ||
        (c.source !== 'judge' && c.source !== 'judge-failure')
      ) {
        return c
      }
      closed++
      return { ...c, closedAt: now, closedBy: 'source-resolved' as const }
    })
    return { next: closed > 0 ? { ...s, cards } : s, result: closed }
  })
}
