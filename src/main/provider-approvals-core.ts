/**
 * The provider Approval Inbox, PURE CORE (T545 stp-18). Holds a Copilot or Antigravity `PreToolUse`
 * gate for the operator, for at most {@link APPROVAL_WINDOW_MS}, and settles it with their Allow or
 * Deny. No answer in time, a session that ended, a teardown: the gate settles with no decision, and
 * the bridge answers `{}` so the client's own prompt asks. Never an allow the operator did not give.
 *
 * No electron here: the shell (`provider-approvals.ts`) wires `send` to the window and the IPC.
 */
import { randomUUID } from 'node:crypto'
import type { ApprovalResolvedBy } from '../shared/agent-adapter'
import { parseApprovalBody, type PendingApprovalWire } from './approval-parse'

/**
 * How long a gate waits for the operator: the shared Inbox window the approval inbox used before
 * native interception was removed (`RESPONDER_DEADLINE_MS`, 3.5 s), the window T545 E4's live checks
 * measured against. Well inside each client's hook limit (curl gives up at 10 s).
 */
export const APPROVAL_WINDOW_MS = 3500

/** The operator's answer, or null for no decision (the client asks in its own UI). */
export type ApprovalAnswer = 'allow' | 'deny' | null

export interface ApprovalInboxDeps {
  /** Post an event to the renderer (`hook:approval:pending` / `hook:approval:resolved`). */
  send: (channel: string, payload: unknown) => void
  windowMs?: number
  now?: () => number
  newId?: () => string
}

export interface ApprovalInbox {
  /** Hold one gate until the operator answers, the window ends or the session ends. */
  park(provider: string, body: Record<string, unknown>): Promise<ApprovalAnswer>
  /** The operator's click. False when the request already settled (a late click answers nothing). */
  respond(requestId: string, decision: 'allow' | 'deny'): boolean
  /** Settle every request of an ended session with no decision. Returns how many. */
  cancelFor(sessionId: string): number
  /** The live requests (re-hydrates the renderer queue after a reload). */
  list(): PendingApprovalWire[]
  /** Settle everything with no decision (teardown). */
  close(): void
}

interface Parked {
  wire: PendingApprovalWire
  settle: (answer: ApprovalAnswer, by: ApprovalResolvedBy) => void
}

export function createApprovalInbox(deps: ApprovalInboxDeps): ApprovalInbox {
  const windowMs = deps.windowMs ?? APPROVAL_WINDOW_MS
  const now = deps.now ?? Date.now
  const newId = deps.newId ?? randomUUID
  const pending = new Map<string, Parked>()

  function send(channel: string, payload: unknown): void {
    try {
      deps.send(channel, payload)
    } catch (err) {
      console.error('[provider-approvals] send failed', err)
    }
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
        pending.set(requestId, { wire, settle })
        send('hook:approval:pending', wire)
      })
    },
    respond(requestId, decision) {
      const p = pending.get(requestId)
      if (!p) return false
      p.settle(decision, 'harnu')
      return true
    },
    cancelFor(sessionId) {
      let n = 0
      for (const p of [...pending.values()]) {
        if (p.wire.sessionId !== sessionId) continue
        p.settle(null, 'cancelled')
        n++
      }
      return n
    },
    list() {
      return [...pending.values()].map((p) => p.wire)
    },
    close() {
      for (const p of [...pending.values()]) p.settle(null, 'timeout')
    }
  }
}
