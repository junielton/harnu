/**
 * The inspector: reads what a session wrote since its cursor, asks the judge, and stores
 * the verdict and the new cursor in ONE transaction.
 *
 * Invariants (plan "Global Constraints"):
 * - the cursor advances only when a verdict is stored, in the same atomic write; a judge or
 *   store failure leaves it where it was, so a crash re-inspects instead of skipping;
 * - never two judges for one session: a request during a run coalesces into one rerun;
 * - a session first seen at its Stop has its recent tail judged (recall over noise);
 * - mid-turn inspection moves only `shadowOffset`, so a later Stop judges the same text;
 * - a judged Stop (or manual) turn the operator typed in supersedes the session's older judge
 *   cards; a turn made only of agent work closes nothing (BUG-308);
 * - with a cutoff (`activeSince`, T848) no entry timestamped before it reaches the judge, the
 *   first-sight tail included; an entry with no readable timestamp is kept. A run that started
 *   at or before the cutoff files nothing, whatever its result: a verdict or a judge failure
 *   only moves its cursor, and any other failure is logged without a card. Such a run never moves
 *   a cursor past an entry dated at or after the cutoff: that text is the next Stop's to judge.
 *
 * The transcript text never leaves this module except to the judge calls: the inspection log
 * rows carry counts and outcomes only.
 */

import {
  advanceCursor,
  applyVerdict,
  followLive,
  openCardsFor,
  supersedeJudgeCards,
  type CardLane,
  type Verdict,
  type YourMoveMode,
  type YourMoveState
} from './core'
import type { JudgeRunner } from './judge'
import { entryTime, lastReplyIn } from './operator'
import { judgeSegment } from './pipeline'
import {
  buildSegment,
  hasOperatorEntry,
  isJudgeable,
  splitSegment,
  type SegmentEntry
} from './segment'
import type { YourMoveStore } from './store'
import type { readFrom, ReadResult } from './transcript'

export type Trigger = 'stop' | 'mid-turn' | 'manual'

export interface InspectRequest {
  sessionId: string
  folder: string
  transcriptPath: string
  trigger: Trigger
  /** The hook's own copy of the last reply, for when the transcript has not caught up yet. */
  lastAssistantMessage?: string
}

export type InspectOutcome = 'first-sight' | 'skipped' | 'empty' | 'judged' | 'failed'

export interface InspectorDeps {
  store: YourMoveStore
  read: typeof readFrom
  detect: JudgeRunner['detect']
  enrich: JudgeRunner['enrich']
  now(): number
  mintId(): string
  isBlocked(folder: string): boolean
  isArchived(id: string): boolean
  isFolderOff(folder: string): boolean
  mode(): YourMoveMode
  midTurnLive(): boolean
  /** The cutoff (epoch ms): entries before it are never judged. Undefined means none. */
  activeSince?(): number | undefined
  classify(lines: readonly unknown[]): 'interactive' | 'programmatic' | null
  /**
   * Does the transcript hold an operator entry? A session the operator never typed in is never
   * judged (BUG-300): its transcript is not read past this check and no judge is spawned.
   */
  hasOperator(sessionId: string, transcriptPath: string): Promise<boolean>
  onFailure?(req: InspectRequest, reason: string): void
  onSuccess?(req: InspectRequest): void
  appendInspection?(row: Record<string, unknown>): void
}

export const MAX_SEGMENT_CHARS = 300_000
/** How far back a session first seen at its Stop is read. */
const FIRST_SIGHT_TAIL_BYTES = 256 * 1024

export function laneFor(mode: YourMoveMode, trigger: Trigger, midTurnLive: boolean): CardLane {
  if (mode !== 'live') return 'observe'
  if (trigger === 'mid-turn') return midTurnLive ? 'live' : 'mid-turn'
  return 'live'
}

interface Fold {
  verdict: Verdict
  newIds: string[]
  hasOperatorEntry: boolean
}

const TRIGGER_RANK: Record<Trigger, number> = { stop: 3, manual: 2, 'mid-turn': 1 }

function merge(a: InspectRequest, b: InspectRequest): InspectRequest {
  const stronger = TRIGGER_RANK[b.trigger] > TRIGGER_RANK[a.trigger] ? b : a
  return {
    ...b,
    trigger: stronger.trigger,
    lastAssistantMessage: b.lastAssistantMessage ?? a.lastAssistantMessage
  }
}

export function createInspector(deps: InspectorDeps): {
  request(r: InspectRequest): Promise<InspectOutcome>
  idle(): Promise<void>
} {
  interface Slot {
    next?: {
      req: InspectRequest
      promise: Promise<InspectOutcome>
      resolve(o: InspectOutcome): void
    }
  }
  const slots = new Map<string, Slot>()
  const inflight = new Set<Promise<unknown>>()

  const log = (
    req: InspectRequest,
    outcome: InspectOutcome,
    extra: Record<string, unknown> = {}
  ): void => {
    try {
      deps.appendInspection?.({
        at: deps.now(),
        sessionId: req.sessionId,
        trigger: req.trigger,
        outcome,
        ...extra
      })
    } catch {
      /* the log is best effort */
    }
  }

  /** Did the cutoff move to or past the moment this run started? */
  const cutoffMoved = (startedAt: number): boolean => {
    const since = deps.activeSince?.()
    return since !== undefined && startedAt <= since
  }

  const fail = (req: InspectRequest, reason: string, startedAt?: number): InspectOutcome => {
    if (startedAt !== undefined && cutoffMoved(startedAt)) {
      // What this run looked at is from before the cutoff: its failure is no card (AC-6).
      log(req, 'failed', { reason, cutoff: 'moved' })
      return 'failed'
    }
    log(req, 'failed', { reason })
    try {
      deps.onFailure?.(req, reason)
    } catch {
      /* a broken listener must not turn a failure into a crash */
    }
    return 'failed'
  }

  async function inspect(req: InspectRequest, startedAt: number): Promise<InspectOutcome> {
    const failed = (reason: string): InspectOutcome => fail(req, reason, startedAt)
    const mode = deps.mode()
    if (
      mode === 'off' ||
      deps.isBlocked(req.folder) ||
      deps.isArchived(req.sessionId) ||
      deps.isFolderOff(req.folder)
    ) {
      return 'skipped'
    }
    try {
      if (!(await deps.hasOperator(req.sessionId, req.transcriptPath))) {
        log(req, 'skipped', { reason: 'no-operator' })
        return 'skipped'
      }
    } catch (e) {
      return failed(`eligibility unreadable: ${(e as Error).message}`)
    }
    const field = req.trigger === 'mid-turn' ? 'shadowOffset' : 'offset'
    const cursor = deps.store.state().cursors[req.sessionId]
    // A session first seen mid-turn has a shadow cursor and no live one: its Stop still reads
    // the recent tail, so the text a mid-turn first sight skipped is judged there.
    const from =
      (field === 'shadowOffset' ? (cursor?.shadowOffset ?? cursor?.offset) : cursor?.offset) ?? null

    let res: ReadResult
    try {
      res = await deps.read(
        req.transcriptPath,
        from === null ? { tail: FIRST_SIGHT_TAIL_BYTES } : from
      )
    } catch (e) {
      return failed(`transcript unreadable: ${(e as Error).message}`)
    }
    if (deps.classify(res.lines) === 'programmatic') return 'skipped'

    /** A live inspection moves the live cursor and the shadow one with it; a mid-turn one, its own. */
    const moveCursor = (s: YourMoveState, to: number, at: number): YourMoveState =>
      field === 'offset'
        ? followLive(advanceCursor(s, req.sessionId, 'offset', to, at), req.sessionId, to)
        : advanceCursor(s, req.sessionId, 'shadowOffset', to, at)

    /**
     * May a run the cutoff overtook move its cursor? Only when nothing it read is dated at or after
     * the current cutoff: the cutoff can move between the start and the read, and text written
     * after it must reach the next Stop. Left in place, the next Stop drops the older dated
     * entries itself. An undated entry does not hold the cursor back: the filter keeps it, so it
     * would be judged again as new.
     */
    const overtakenMayMove = (): boolean => {
      const since = deps.activeSince?.()
      if (since === undefined) return true
      return !res.lines.some((l) => {
        const t = entryTime(l)
        return t !== Infinity && t >= since
      })
    }

    const sync = async (
      apply: Parameters<typeof deps.store.transact<void>>[0]
    ): Promise<boolean> => {
      try {
        await deps.store.transact(apply)
        return true
      } catch (e) {
        failed(`store write failed: ${(e as Error).message}`)
        return false
      }
    }

    if (res.shrunk) {
      // A file that was rewritten: start both cursors at its end.
      const end = res.nextOffset
      const ok = await sync((s) => ({
        next: advanceCursor(
          advanceCursor(s, req.sessionId, 'offset', end, deps.now()),
          req.sessionId,
          'shadowOffset',
          end,
          deps.now()
        ),
        result: undefined
      }))
      if (!ok) return 'failed'
      log(req, 'first-sight', { reason: 'shrunk' })
      return 'first-sight'
    }
    if (from === null && req.trigger === 'mid-turn') {
      // A long turn first seen mid-way is not judged from its middle. Only the shadow cursor
      // moves: the live cursor stays unset, so the Stop judges the recent tail (AC-7) and a
      // question written earlier in this turn is not lost.
      const end = res.nextOffset
      const ok = await sync((s) => ({
        next: advanceCursor(s, req.sessionId, 'shadowOffset', end, deps.now()),
        result: undefined
      }))
      if (!ok) return 'failed'
      log(req, 'first-sight')
      return 'first-sight'
    }

    // Nothing written before the cutoff is judged (T848). An entry that says no time is kept.
    const cutoff = deps.activeSince?.()
    const lines = cutoff === undefined ? res.lines : res.lines.filter((l) => entryTime(l) >= cutoff)

    let entries = buildSegment(lines)
    const hook = req.lastAssistantMessage?.trim()
    if (hook && !entries.some((e) => e.tag === 'ASSISTANT' && e.text.includes(hook))) {
      entries = [...entries, { tag: 'ASSISTANT', text: hook }]
    }

    if (!isJudgeable(entries)) {
      if (from !== null && res.nextOffset === from) {
        log(req, 'empty')
        return 'empty'
      }
      const ok = await sync((s) => ({
        next: moveCursor(s, res.nextOffset, deps.now()),
        result: undefined
      }))
      if (!ok) return 'failed'
      log(req, 'empty')
      return 'empty'
    }

    const lane = laneFor(mode, req.trigger, deps.midTurnLive())
    const parts: SegmentEntry[][] = splitSegment(entries, MAX_SEGMENT_CHARS)
    const folds: Fold[] = []
    let working = deps.store.state()
    let cost = 0
    let filed = 0
    let detectorFailures = 0
    let fallbacks = 0
    for (const part of parts) {
      const open = openCardsFor(working, req.sessionId, lane).map((c) => ({ id: c.id, ask: c.ask }))
      const outcome = await judgeSegment({ detect: deps.detect, enrich: deps.enrich }, open, part)
      if (!outcome.ok) {
        // A run the cutoff overtook moves past what it read, as a stale verdict does, so the
        // segment is never judged later as new, unless it read text from after the cutoff.
        // Best effort: the failure stays the outcome.
        if (cutoffMoved(startedAt) && overtakenMayMove()) {
          await deps.store
            .transact((s) => ({
              next: moveCursor(s, res.nextOffset, deps.now()),
              result: undefined
            }))
            .catch(() => undefined)
        }
        return failed(outcome.reason)
      }
      cost += outcome.costUsd
      detectorFailures += outcome.detectorFailures
      if (outcome.enrichment === 'fallback') fallbacks++
      // Ids are minted once per part so a re-fold at commit reuses them.
      const fold: Fold = {
        verdict: outcome.verdict,
        newIds: outcome.verdict.new.map(() => deps.mintId()),
        hasOperatorEntry: hasOperatorEntry(part)
      }
      folds.push(fold)
      filed += fold.verdict.new.length
      working = applyVerdict(working, {
        sessionId: req.sessionId,
        folder: req.folder,
        lane,
        now: deps.now(),
        ...fold
      })
    }

    // One write: every part's verdict, then the cursor. Folded again on the state as it is
    // now, so a card the operator closed while the judge ran stays closed.
    const now = deps.now()
    let stale = false
    const ok = await sync((s) => {
      // The cutoff moved while the run was under way (Start fresh, or Your move switched on): it
      // files and closes nothing. Its cursor advances only past text from before the cutoff.
      stale = cutoffMoved(startedAt)
      if (stale) {
        return {
          next: overtakenMayMove() ? moveCursor(s, res.nextOffset, now) : s,
          result: undefined
        }
      }
      let next = s
      for (const f of folds) {
        next = applyVerdict(next, {
          sessionId: req.sessionId,
          folder: req.folder,
          lane,
          now,
          ...f
        })
      }
      // A turn the operator typed in closes what the earlier ones left, whatever its verdict
      // (BUG-308). Agent work alone never does, and a mid-turn look is only part of a turn.
      if (req.trigger !== 'mid-turn' && hasOperatorEntry(entries)) {
        const own = new Set(
          folds.flatMap((f) => [...f.newIds, ...f.verdict.update.map((u) => u.id)])
        )
        // Everything read since the last Stop came after the older cards' text. When that is not
        // so (a first sight reads old turns; mid-turn cards are filed inside a turn), only the
        // cards older than the operator's last words close, and none when that time is unknown.
        const before =
          from === null || deps.midTurnLive() ? (lastReplyIn(lines) ?? -Infinity) : undefined
        next = supersedeJudgeCards(next, req.sessionId, own, now, before)
      }
      return {
        next: moveCursor(next, res.nextOffset, now),
        result: undefined
      }
    })
    if (!ok) return 'failed'
    log(req, 'judged', {
      parts: parts.length,
      filed: stale ? 0 : filed,
      ...(stale ? { reason: 'cutoff-moved' } : {}),
      costUsd: cost,
      detectorFailures,
      enrichFallbacks: fallbacks
    })
    try {
      deps.onSuccess?.(req)
    } catch {
      /* ignore */
    }
    return 'judged'
  }

  function start(slot: Slot, req: InspectRequest): Promise<InspectOutcome> {
    const startedAt = deps.now()
    const run = inspect(req, startedAt)
      .catch((e): InspectOutcome =>
        fail(req, `inspection crashed: ${(e as Error).message}`, startedAt)
      )
      .then((outcome) => {
        const next = slot.next
        slot.next = undefined
        if (!next) {
          slots.delete(req.sessionId)
        } else {
          const rerun = start(slot, next.req)
          void rerun.then(next.resolve)
        }
        return outcome
      })
    inflight.add(run)
    void run.finally(() => inflight.delete(run))
    return run
  }

  return {
    request(req) {
      const slot = slots.get(req.sessionId)
      if (!slot) {
        const fresh: Slot = {}
        slots.set(req.sessionId, fresh)
        return start(fresh, req)
      }
      if (slot.next) {
        slot.next.req = merge(slot.next.req, req)
        return slot.next.promise
      }
      let resolve!: (o: InspectOutcome) => void
      const promise = new Promise<InspectOutcome>((r) => (resolve = r))
      slot.next = { req, promise, resolve }
      inflight.add(promise)
      void promise.finally(() => inflight.delete(promise))
      return promise
    },
    async idle() {
      while (inflight.size > 0) await Promise.allSettled([...inflight])
    }
  }
}
