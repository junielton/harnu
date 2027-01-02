/**
 * The provider Approval Inbox, PURE CORE (T545 stp-18). Holds a Copilot or Antigravity `PreToolUse`
 * gate for the operator, for at most {@link APPROVAL_WINDOW_MS}, and settles it with their Allow or
 * Deny. No answer in time, a session that ended, a teardown: the gate settles with no decision, and
 * the bridge answers `{}` so the client's own prompt asks. Never an allow the operator did not give.
 *
 * It also holds **event rows** (T545 F2): a request a client raised over its own protocol
 * (`approval.requested`). The client holds that request, so the row has no Harnu timer. It leaves on
 * the operator's click, which goes to the adapter through `deps.answer`; when the client settles the
 * request itself; or with its session. Only the click ever reaches `deps.answer`.
 *
 * No electron here: the shell (`provider-approvals.ts`) wires `send` to the window and the IPC.
 */
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type {
  ApprovalAnswer as AdapterApprovalAnswer,
  ApprovalResolvedBy,
  SessionRef
} from '../shared/agent-adapter'
import {
  parseApprovalBody,
  parseEventApproval,
  type EventApprovalInput,
  type PendingApprovalWire
} from './approval-parse'

/**
 * How long a gate waits for the operator: the shared Inbox window the approval inbox used before
 * native interception was removed (`RESPONDER_DEADLINE_MS`, 3.5 s), the window T545 E4's live checks
 * measured against. Well inside each client's hook limit (curl gives up at 10 s).
 */
export const APPROVAL_WINDOW_MS = 3500

/** The operator's answer, or null for no decision (the client asks in its own UI). */
export type ApprovalAnswer = 'allow' | 'deny' | null

export type EventApproval = EventApprovalInput

/** What the operator's click did. */
export type AnswerOutcome =
  | { ok: true }
  | { ok: false; reason: 'expired' | 'closed' | 'answered-in-client' | 'not-offered' | 'failed' }

/** How many closed event rows are remembered, to tell a late click on one from an unknown id. */
const CLOSED_EVENTS_CAP = 200

export interface ApprovalInboxDeps {
  /** Post an event to the renderer (`hook:approval:pending` / `hook:approval:resolved`). */
  send: (channel: string, payload: unknown) => void
  windowMs?: number
  now?: () => number
  newId?: () => string
  /** Send an event row's answer to its adapter. Absent: event rows cannot be answered ('failed'). */
  answer?: (
    provider: string,
    ref: SessionRef,
    adapterRequestId: string,
    answer: AdapterApprovalAnswer
  ) => Promise<'allowed' | 'denied' | 'expired' | 'already-settled'>
}

export interface ApprovalInbox {
  /** Hold one gate until the operator answers, the window ends or the session ends. */
  park(provider: string, body: Record<string, unknown>): Promise<ApprovalAnswer>
  /**
   * The operator's click on a hook row. False when the request already settled (a late click answers
   * nothing), and for an event row, which only {@link answer} may answer.
   */
  respond(requestId: string, decision: 'allow' | 'deny'): boolean
  /** Settle every request of an ended session with no decision. Returns how many. */
  cancelFor(sessionId: string): number
  /**
   * Drop the event rows of a session, and only those: a hook row there keeps its own window. Answers
   * nothing. Returns how many.
   */
  cancelEventsFor(address: string): number
  /** The addresses that have an open event row. */
  eventAddresses(): string[]
  /** The live requests (re-hydrates the renderer queue after a reload). */
  list(): PendingApprovalWire[]
  /** Settle everything with no decision (teardown). */
  close(): void
  /**
   * Open an event row. Returns its Inbox id, or null for a replay: the same (address,
   * adapterRequestId) is open with the same tool, input and buttons. A client that reuses the id for
   * a different call gets a new row, and the old one closes as `superseded`: Allow never approves
   * a call its row did not show.
   */
  open(e: EventApproval): string | null
  /** The client settled a request itself. Closes the row; false when none was open. */
  settledByClient(address: string, adapterRequestId: string, by: ApprovalResolvedBy): boolean
  /** A row's identity was bound: its event rows, opened under the row id, move to the address. */
  rebind(harnuSessionId: string, address: string): void
  /** The operator's click, for both kinds of row. */
  answer(requestId: string, decision: 'allow' | 'deny'): Promise<AnswerOutcome>
  /** Whether the id is an event row, open or recently closed: its click goes to {@link answer}. */
  isEventRow(requestId: string): boolean
}

interface HookRow {
  kind: 'hook'
  wire: PendingApprovalWire
  settle: (answer: ApprovalAnswer, by: ApprovalResolvedBy) => void
}

interface EventRow {
  kind: 'event'
  wire: PendingApprovalWire
  provider: string
  ref: SessionRef
  adapterRequestId: string
  /** The call as the row shows it (a copy), to tell a replay from a reused id. */
  tool: string
  input: unknown
  answers: ReadonlyArray<'allow' | 'deny'>
}

/**
 * A client's input, copied: an object the client changes later must not change what an open row
 * stands for. One that cannot be copied is undefined, which the row cannot show, so it offers no Allow.
 */
function copyInput(input: unknown): unknown {
  try {
    return structuredClone(input)
  } catch {
    return undefined
  }
}

/** Whether a row takes this answer: a wire that names none takes both. */
const offers = (wire: PendingApprovalWire, decision: 'allow' | 'deny'): boolean =>
  wire.answers?.includes(decision) ?? true

const adapterKey = (address: string, adapterRequestId: string): string =>
  `${address}\u0000${adapterRequestId}`

export function createApprovalInbox(deps: ApprovalInboxDeps): ApprovalInbox {
  const windowMs = deps.windowMs ?? APPROVAL_WINDOW_MS
  const now = deps.now ?? Date.now
  const newId = deps.newId ?? randomUUID
  const pending = new Map<string, HookRow | EventRow>()
  /** (address, adapter request id) → Inbox id, for the open event rows. */
  const byAdapter = new Map<string, string>()
  /** The last closed event rows, oldest first. */
  const closedEvents = new Set<string>()

  function send(channel: string, payload: unknown): void {
    try {
      deps.send(channel, payload)
    } catch (err) {
      console.error('[provider-approvals] send failed', err)
    }
  }

  /** Take an event row out of the queue. It answers nothing: only `answer` calls the adapter. */
  function closeEvent(row: EventRow, by: ApprovalResolvedBy): void {
    const { requestId, sessionId } = row.wire
    pending.delete(requestId)
    byAdapter.delete(adapterKey(sessionId, row.adapterRequestId))
    closedEvents.add(requestId)
    if (closedEvents.size > CLOSED_EVENTS_CAP)
      closedEvents.delete(closedEvents.values().next().value as string)
    send('hook:approval:resolved', { requestId, by })
  }

  function respond(requestId: string, decision: 'allow' | 'deny'): boolean {
    const p = pending.get(requestId)
    if (p?.kind !== 'hook' || !offers(p.wire, decision)) return false
    p.settle(decision, 'harnu')
    return true
  }

  return {
    park(provider, body) {
      const createdAtMs = now()
      const requestId = newId()
      const wire = parseApprovalBody(body, {
        requestId,
        provider,
        createdAtMs,
        deadlineMs: createdAtMs + windowMs
      })
      return new Promise<ApprovalAnswer>((resolve) => {
        const settle = (answer: ApprovalAnswer, by: ApprovalResolvedBy): void => {
          if (!pending.has(requestId)) return // already settled: click vs. deadline race
          pending.delete(requestId)
          clearTimeout(timer)
          send('hook:approval:resolved', { requestId, by })
          resolve(answer)
        }
        const timer = setTimeout(() => settle(null, 'timeout'), windowMs)
        timer.unref?.()
        pending.set(requestId, { kind: 'hook', wire, settle })
        send('hook:approval:pending', wire)
      })
    },
    respond,
    cancelFor(sessionId) {
      let n = 0
      for (const p of [...pending.values()]) {
        if (p.wire.sessionId !== sessionId) continue
        if (p.kind === 'hook') p.settle(null, 'cancelled')
        else closeEvent(p, 'cancelled')
        n++
      }
      return n
    },
    cancelEventsFor(address) {
      let n = 0
      for (const p of [...pending.values()]) {
        if (p.kind !== 'event' || p.wire.sessionId !== address) continue
        closeEvent(p, 'cancelled')
        n++
      }
      return n
    },
    eventAddresses() {
      const events = [...pending.values()].filter((p) => p.kind === 'event')
      return [...new Set(events.map((p) => p.wire.sessionId))]
    },
    list() {
      return [...pending.values()].map((p) => p.wire)
    },
    close() {
      for (const p of [...pending.values()]) {
        if (p.kind === 'hook') p.settle(null, 'timeout')
        else closeEvent(p, 'cancelled')
      }
    },
    open(e) {
      const key = adapterKey(e.address, e.adapterRequestId)
      const requestId = newId()
      const input = copyInput(e.input)
      const wire = parseEventApproval({ ...e, input }, { requestId, createdAtMs: now() })
      const open = pending.get(byAdapter.get(key) ?? '')
      if (open?.kind === 'event') {
        const replay =
          open.tool === e.tool &&
          isDeepStrictEqual(open.input, input) &&
          isDeepStrictEqual(open.answers, wire.answers)
        if (replay) return null
        closeEvent(open, 'superseded')
      }
      pending.set(requestId, {
        kind: 'event',
        wire,
        provider: e.provider,
        ref: e.ref,
        adapterRequestId: e.adapterRequestId,
        tool: e.tool,
        input,
        answers: wire.answers ?? []
      })
      byAdapter.set(key, requestId)
      send('hook:approval:pending', wire)
      return requestId
    },
    settledByClient(address, adapterRequestId, by) {
      const requestId = byAdapter.get(adapterKey(address, adapterRequestId))
      const row = requestId === undefined ? undefined : pending.get(requestId)
      if (row?.kind !== 'event') return false
      closeEvent(row, by)
      return true
    },
    rebind(harnuSessionId, address) {
      if (harnuSessionId === address) return
      for (const [requestId, row] of [...pending]) {
        if (row.kind !== 'event' || row.wire.sessionId !== harnuSessionId) continue
        const key = adapterKey(address, row.adapterRequestId)
        byAdapter.delete(adapterKey(harnuSessionId, row.adapterRequestId))
        const taken = pending.get(byAdapter.get(key) ?? '')
        if (taken?.kind === 'event') closeEvent(taken, 'superseded')
        row.wire = { ...row.wire, sessionId: address }
        byAdapter.set(key, requestId)
        send('hook:approval:pending', row.wire)
      }
    },
    async answer(requestId, decision) {
      const row = pending.get(requestId)
      if (row?.kind !== 'event') {
        if (row && !offers(row.wire, decision)) return { ok: false, reason: 'not-offered' }
        if (respond(requestId, decision)) return { ok: true }
        return { ok: false, reason: closedEvents.has(requestId) ? 'closed' : 'expired' }
      }
      if (!row.answers.includes(decision)) return { ok: false, reason: 'not-offered' }
      closeEvent(row, 'harnu')
      try {
        if (!deps.answer) throw new Error('no answer route')
        const outcome = await deps.answer(
          row.provider,
          row.ref,
          row.adapterRequestId,
          decision === 'allow' ? 'allow-once' : 'deny'
        )
        if (outcome === 'already-settled') return { ok: false, reason: 'answered-in-client' }
        if (outcome === 'expired') return { ok: false, reason: 'expired' }
        return { ok: true }
      } catch (err) {
        // Never the tool input: only the client and the error's own message.
        console.error(
          '[provider-approvals] answer failed',
          row.provider,
          err instanceof Error ? err.message : String(err)
        )
        return { ok: false, reason: 'failed' }
      }
    },
    isEventRow(requestId) {
      return pending.get(requestId)?.kind === 'event' || closedEvents.has(requestId)
    }
  }
}
