/**
 * T545 D7: delivering a message to a session of any client (spec §5.15, plan Task 4).
 *
 * Harnu's side of delivery, for a recipient whose client has no structured inbox (Copilot CLI):
 *
 * - the body store `message_read` serves, to the recipient's credential only;
 * - the queue of messages waiting for that recipient to be idle at its prompt (plan D-6, D-8). It is
 *   event-driven: one task-state observer looks at the edges of recipients that have something
 *   queued, and one timer is armed for the earliest deadline (re-armed, never an interval);
 * - the {@link PromptPort} the adapters receive in their context: the hub's hook-set state, and a
 *   paste through the renderer's user-turn path that targets exactly one session.
 *
 * The adapter builds the line it pastes from the envelope (`providers/<client>/message-line.ts`);
 * nothing here formats text for a prompt, and the body never leaves the store except as a
 * `message_read` result. Claude's socket delivery does not pass through the queue: its inbox holds
 * the message itself (`messageSessionHandler`).
 */
import * as path from 'node:path'
import type { DeliveryResult, PromptPort, SessionRef, SessionState } from '../shared/agent-adapter'
import type { MessageEnvelope } from '../shared/message-envelope'
import { parseSessionId } from '../shared/session-id'
import {
  adapterBindings,
  addRouterSink,
  readsHooks,
  sessionAddress,
  type RoutedEvent
} from './adapter-router'
import { adapterFor, unsupportedReason } from './adapter-registry'
import { addTaskEventObserver, getTaskState, type HookTaskEvent } from './detect/task-state-hub'
import { isHibernated } from './hibernation'
import { appendAudit } from './mcp/audit-log'
import { isBlockedForAgents } from './mcp/folder-block'
import { createMessageQueue, type MessageQueue } from './message-queue-core'
import { createMessageStore, type MessageStore } from './message-store'
import { bodyHashPrefix } from './messaging-socket'
import {
  livePtyIdForSession,
  messageToolGap,
  operatorWritesTo,
  sessionOwnedByHarnu,
  sessionScreenFor,
  writeHarnuBytes
} from './pty'
import { isClientEnabled } from './experimental-clients'
import { createNoticeGuard, type NoticeHoldReason } from './message-notice-guard'

// ---- the body store ------------------------------------------------------------

let store: MessageStore | null = null

/** The process-wide body store. */
export function sharedMessageStore(): MessageStore {
  store ??= createMessageStore({ now: () => Date.now() })
  return store
}

// ---- the queue -------------------------------------------------------------------

/**
 * How long until a message the renderer could not paste is tried again while its session stays idle
 * (review of #563): an unsent draft, or the operator still typing. A session that is not idle needs no
 * timer: its next idle edge flushes it.
 */
export const MESSAGE_RETRY_MS = 15_000

/**
 * Why a queued message is waiting (plan D-13). `unknown`: no hook has said what the session is doing.
 * The `prompt-…` ones are an idle session whose prompt could not take the notice yet (review of #528):
 * it holds unsent text, Harnu cannot read it on the screen, or anything else (the operator is typing,
 * the window did not answer).
 */
export type WaitingFor =
  | 'working'
  | 'needs-input'
  | 'unknown'
  | 'parked'
  | 'prompt-not-empty'
  | 'prompt-unreadable'
  | 'prompt-busy'

/** A message waiting for its recipient's next idle edge. */
interface Pending {
  envelope: MessageEnvelope
  /** The recipient's canonical row id (`copilot:<uuid>`), the key the hub reports its state under. */
  recipient: string
  ref: SessionRef
  folder: string
  label: string
  chars: number
  hash: string
  sentAt: number
  expiresAt: number
}

export type SendOutcome =
  | { status: 'delivered' }
  | { status: 'queued'; waitingFor: WaitingFor; expiresAt: number }
  | {
      status: 'refused'
      reason: string
      /** The notice may be at the recipient's prompt, so the body stays readable until it expires. */
      bodyKept?: true
    }

export interface SendRequest {
  recipient: string
  ref: SessionRef
  envelope: MessageEnvelope
  body: string
  /** The recipient's folder, for the audit and Activity rows. */
  folder: string
  /** A label the operator recognizes: folder basename and a short id. */
  label: string
  /** A parked recipient is queued, never woken (plan D-7). */
  parked: boolean
}

/** One finished or dropped delivery, for the audit log and Activity. */
export interface DeliveryNotice {
  outcome: 'delivered' | 'expired'
  recipient: string
  messageId: string
  folder: string
  label: string
  chars: number
  hash: string
  sentAt: number
  /** Why an expired message never reached the prompt. */
  why?: 'timeout' | 'session-ended' | 'quit' | 'refused'
  /** For `refused`: the adapter's reason. */
  reason?: string
}

export interface MessageDeliveryDeps {
  now(): number
  store: MessageStore
  /** The recipient's adapter's `deliverMessage`, if the operator still lets the message go. */
  deliver(
    ref: SessionRef,
    envelope: MessageEnvelope,
    body: string,
    folder: string
  ): Promise<DeliveryResult>
  stateOf(recipient: string): SessionState | undefined
  /** Why the last attempt since then wrote nothing at an idle prompt, when the guard said. */
  holdOf?(recipient: string, since: number): NoticeHoldReason | undefined
  /** A queued message reached the prompt, or expired: one audit row, and Activity for an expiry. */
  report(notice: DeliveryNotice): void
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(handle: unknown): void
}

export interface MessageDelivery {
  /** Whether one more message for `recipient` fits under the caps (checked before anything is charged). */
  hasRoom(recipient: string): boolean
  send(req: SendRequest): Promise<SendOutcome>
  /** A folded task-state edge from the hub. */
  onTaskEvent(ev: Pick<HookTaskEvent, 'sessionId' | 'taskState'>): void
  /** The session is over, by another word than a task-state edge: what waits for it expires. */
  onSessionEnd(recipient: string): void
  /** Harnu quits, and the queue with it: what waits for any session, a parked one too, expires. */
  onQuit(): void
  /** How many messages wait for `recipient`. */
  queued(recipient: string): number
  dispose(): void
}

function waitingForOf(
  state: SessionState | undefined,
  hold: NoticeHoldReason | undefined
): WaitingFor {
  if (state === 'working' || state === 'needs-input') return state
  if (state !== 'idle') return 'unknown'
  if (hold === 'not-empty') return 'prompt-not-empty'
  return hold === 'unreadable' ? 'prompt-unreadable' : 'prompt-busy'
}

export function createMessageDelivery(deps: MessageDeliveryDeps): MessageDelivery {
  const queue: MessageQueue<Pending> = createMessageQueue<Pending>({ now: deps.now })
  /** Recipients with a delivery attempt in flight: one paste at a time per session. */
  const busy = new Set<string>()
  /** Those of them whose session ended meanwhile: what comes back from the attempt waits for nobody. */
  const endedMeanwhile = new Set<string>()
  /** One retry timer per recipient whose notice was refused while it stayed idle. */
  const retries = new Map<string, unknown>()
  let timer: unknown = null
  let timerAt: number | undefined
  let quitting = false

  function expired(
    entries: Array<{ item: Pending }>,
    why: 'timeout' | 'session-ended' | 'quit'
  ): void {
    for (const { item } of entries) {
      deps.store.drop(item.envelope.id)
      deps.report({ ...notice(item, 'expired'), why })
    }
  }

  function notice(item: Pending, outcome: DeliveryNotice['outcome']): DeliveryNotice {
    return {
      outcome,
      recipient: item.recipient,
      messageId: item.envelope.id,
      folder: item.folder,
      label: item.label,
      chars: item.chars,
      hash: item.hash,
      sentAt: item.sentAt
    }
  }

  /** Arm one timer for the earliest deadline, or none. */
  function arm(): void {
    const at = queue.earliestDeadline()
    if (at === timerAt) return
    if (timer !== null) deps.clearTimer(timer)
    timer = null
    timerAt = at
    if (at === undefined) return
    timer = deps.setTimer(
      () => {
        timer = null
        timerAt = undefined
        expired(queue.expire(), 'timeout')
        arm()
      },
      Math.max(0, at - deps.now())
    )
  }

  /** What holds a new message: found by its own try, or shortly before by one of a message ahead of it. */
  const holdFor = (item: Pending): NoticeHoldReason | undefined =>
    deps.holdOf?.(item.recipient, item.sentAt - 2 * MESSAGE_RETRY_MS)

  function enqueue(item: Pending, state: SessionState | undefined, parked: boolean): SendOutcome {
    if (queue.enqueue(item.recipient, item) === 'full') {
      deps.store.drop(item.envelope.id)
      return { status: 'refused', reason: 'MESSAGE_QUEUE_FULL' }
    }
    arm()
    // An idle session may have no edge to come: without this, what waits behind a refusal never goes.
    if (!parked) retryLater(item.recipient)
    return {
      status: 'queued',
      waitingFor: parked ? 'parked' : waitingForOf(state, holdFor(item)),
      expiresAt: item.expiresAt
    }
  }

  /** Try again later while the session is idle but the notice could not be pasted. */
  function retryLater(recipient: string): void {
    if (retries.has(recipient) || queue.count(recipient) === 0) return
    if (deps.stateOf(recipient) !== 'idle') return
    retries.set(
      recipient,
      deps.setTimer(() => {
        retries.delete(recipient)
        if (deps.stateOf(recipient) === 'idle') void flushOne(recipient)
      }, MESSAGE_RETRY_MS)
    )
  }

  /** The oldest queued message of `recipient` still in time; the expired ones are reported. */
  function nextLive(recipient: string): Pending | undefined {
    for (;;) {
      const item = queue.shift(recipient)
      if (!item || item.expiresAt > deps.now()) return item
      expired([{ item }], 'timeout')
    }
  }

  /** Nobody will read what waits for `recipient`: the operator is told now, not at its deadline. */
  function sessionEnded(recipient: string, why: 'session-ended' | 'quit' = 'session-ended'): void {
    if (busy.has(recipient)) endedMeanwhile.add(recipient)
    if (queue.count(recipient) === 0) return
    const retry = retries.get(recipient)
    if (retry !== undefined) deps.clearTimer(retry)
    retries.delete(recipient)
    expired(
      queue.clear(recipient).map((item) => ({ item })),
      why
    )
    arm()
  }

  /** Deliver the oldest queued message of `recipient`, once. */
  async function flushOne(recipient: string): Promise<void> {
    if (busy.has(recipient)) return
    const item = nextLive(recipient)
    if (!item) {
      arm()
      return
    }
    const body = deps.store.read(item.envelope.id, recipient)
    if (typeof body === 'string') {
      // The body was swept (24 h, or the store's cap): nothing left to deliver.
      deps.report({ ...notice(item, 'expired'), why: 'timeout' })
      arm()
      return
    }
    busy.add(recipient)
    try {
      const r = await deps.deliver(item.ref, item.envelope, body.body, item.folder)
      if (r.outcome === 'delivered') deps.report(notice(item, 'delivered'))
      else if (r.outcome === 'queued') {
        if (endedMeanwhile.has(recipient)) expired([{ item }], quitting ? 'quit' : 'session-ended')
        else queue.requeueFront(recipient, item)
      } else {
        if (!r.keepBody) deps.store.drop(item.envelope.id)
        deps.report({ ...notice(item, 'expired'), why: 'refused', reason: r.reason })
      }
    } finally {
      busy.delete(recipient)
      endedMeanwhile.delete(recipient)
      arm()
      // Whatever is left gets a timer: after a refusal the session stays idle, with no edge to come.
      retryLater(recipient)
    }
  }

  return {
    hasRoom: (recipient) => queue.hasRoom(recipient),

    async send(req): Promise<SendOutcome> {
      if (quitting) return { status: 'refused', reason: 'Harnu is quitting' }
      if (!queue.hasRoom(req.recipient)) return { status: 'refused', reason: 'MESSAGE_QUEUE_FULL' }
      const sentAt = deps.now()
      deps.store.put({
        envelope: req.envelope,
        recipient: req.recipient,
        body: req.body,
        sentAt
      })
      const item: Pending = {
        envelope: req.envelope,
        recipient: req.recipient,
        ref: req.ref,
        folder: req.folder,
        label: req.label,
        chars: req.body.length,
        hash: bodyHashPrefix(req.body),
        sentAt,
        expiresAt: queue.deadline()
      }
      const state = deps.stateOf(req.recipient)
      // Behind what already waits, so the order is the order of the calls; a parked session is
      // never woken for a message (D-7).
      if (req.parked || queue.count(req.recipient) > 0 || busy.has(req.recipient)) {
        return enqueue(item, state, req.parked)
      }
      busy.add(req.recipient)
      let r: DeliveryResult
      let ended: boolean
      try {
        r = await deps.deliver(req.ref, req.envelope, req.body, req.folder)
      } finally {
        busy.delete(req.recipient)
        ended = endedMeanwhile.delete(req.recipient)
      }
      if (ended && r.outcome === 'queued')
        r = { outcome: 'refused', reason: 'the session ended before the message reached it' }
      if (r.outcome === 'delivered') return { status: 'delivered' }
      if (r.outcome === 'queued') {
        // Ahead of anything that queued during the attempt: the order is the order of the calls.
        let out: SendOutcome
        if (queue.count(req.recipient) === 0)
          out = enqueue(item, deps.stateOf(req.recipient), false)
        else {
          queue.requeueFront(req.recipient, item)
          arm()
          out = {
            status: 'queued',
            waitingFor: waitingForOf(deps.stateOf(req.recipient), holdFor(item)),
            expiresAt: item.expiresAt
          }
        }
        retryLater(req.recipient)
        return out
      }
      if (r.keepBody) return { status: 'refused', reason: r.reason, bodyKept: true }
      deps.store.drop(req.envelope.id)
      return { status: 'refused', reason: r.reason }
    },

    onTaskEvent(ev) {
      if (ev.taskState === 'completed' || ev.taskState === 'stopped') sessionEnded(ev.sessionId)
      else if (ev.taskState === 'idle' && queue.count(ev.sessionId) > 0) void flushOne(ev.sessionId)
    },

    onSessionEnd: (recipient) => sessionEnded(recipient),

    onQuit() {
      quitting = true
      for (const recipient of new Set([...queue.recipients(), ...busy]))
        sessionEnded(recipient, 'quit')
    },

    queued: (recipient) => queue.count(recipient),

    dispose() {
      for (const t of retries.values()) deps.clearTimer(t)
      retries.clear()
      if (timer !== null) deps.clearTimer(timer)
      timer = null
      timerAt = undefined
    }
  }
}

// ---- the process-wide wiring -----------------------------------------------------

interface Bridge {
  dispatch(command: string, payload: unknown): Promise<unknown>
}

let bridge: Bridge | null = null

/** Wired once from `src/main/index.ts`, after the command bridge exists. */
export function setMessageDeliveryBridge(b: Bridge | null): void {
  bridge = b
}

/**
 * The key Harnu's PTY index and park registry know a row by. A Claude row is keyed by its own id; a
 * row of another client is keyed by its native id when Harnu resumed it, or by the synthetic id
 * Harnu launched it under, bound to the native id when the client announced it (the same lookup
 * `get_fleet`'s `owner` uses). Falls back to the row id.
 */
export function recipientSessionKey(rowId: string): string {
  const parsed = parseSessionId(rowId)
  if (!parsed?.qualified) return rowId
  const candidates = [
    parsed.nativeId,
    ...adapterBindings()
      .filter((b) => b.provider === parsed.provider && b.nativeId === parsed.nativeId)
      .map((b) => b.harnuSessionId)
  ]
  return (
    candidates.find((key) => sessionOwnedByHarnu(key)) ??
    candidates.find((key) => isHibernated(key)) ??
    rowId
  )
}

/**
 * How a notice reaches a terminal (review and re-review of #563): the renderer waits for the operator to
 * stop typing, then main pastes and submits it only while the client's own screen, read by its adapter,
 * shows an empty composer at an idle prompt. See `message-notice-guard.ts`.
 */
export const noticeGuard = createNoticeGuard({
  stateOf: (address) => getTaskState(address),
  ptyIdFor: livePtyIdForSession,
  screenOf: sessionScreenFor,
  composerOf: (address, screen) => {
    const provider = parseSessionId(address)?.provider
    const read = provider ? adapterFor(provider)?.readComposer : undefined
    return read ? read(screen) : { kind: 'unknown' }
  },
  operatorWrites: operatorWritesTo,
  write: writeHarnuBytes,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now()
})

/** The paste half of the prompt port: the renderer's user-turn path, exact session only. */
async function pasteAt(
  ref: SessionRef,
  line: string
): Promise<'pasted' | 'busy' | 'stranded' | 'no-pty' | 'refused'> {
  if (!bridge) return 'no-pty'
  if (ref.harnuSessionId === undefined) return 'refused'
  const sessionId = recipientSessionKey(ref.harnuSessionId)
  noticeGuard.arm(sessionId, ref.harnuSessionId)
  const ack = await bridge
    .dispatch('session.userTurn', { sessionId, folder: '', text: line, source: 'message' })
    .catch(() => null)
    .finally(() => noticeGuard.disarm(sessionId))
  const a = (typeof ack === 'object' && ack !== null ? ack : {}) as Record<string, unknown>
  if (a.delivered === true) return 'pasted'
  if (a.busy === true) return 'busy'
  if (a.stranded === true) return 'stranded'
  if (a.parked === true || a.held === true) return 'no-pty'
  // No answer, or an error for one (the bridge timed out, the window is closed). If the notice was
  // already typed it may still be at the prompt: `stranded`. If not, nothing was sent, so it stays
  // queued and is tried again (review of #528).
  return noticeGuard.typed(sessionId) ? 'stranded' : 'busy'
}

/** `message:deliverNotice`: the renderer hands a notice to {@link noticeGuard} once the operator is quiet. */
export function registerMessageNoticeIpc(
  handle: (channel: string, fn: (...args: unknown[]) => unknown) => void
): void {
  handle('message:deliverNotice', async (_e, raw) => {
    const a = (raw ?? {}) as { sessionKey?: unknown; ptyId?: unknown; line?: unknown }
    if (
      typeof a.sessionKey !== 'string' ||
      typeof a.ptyId !== 'string' ||
      typeof a.line !== 'string'
    )
      return 'gone'
    return noticeGuard.deliver(a.sessionKey, a.ptyId, a.line)
  })
}

/** The {@link PromptPort} every adapter's context carries. */
export const messagePromptPort: PromptPort = {
  stateOf: (ref) =>
    ref.harnuSessionId === undefined ? undefined : getTaskState(ref.harnuSessionId),
  paste: pasteAt
}

/** Why a message waited out its hour, and what gets the session messages again where that takes a step. */
function expiredWhy(recipient: string, sentAt: number): string {
  // Only the first conversation gets messages. After a bare /new its row still has the ended terminal,
  // and a restart opens it; after a prompt there, a restart opens the new one.
  if (wasLeft(recipient))
    return 'The terminal of the session went to another conversation, for example with /new, and Harnu delivers no message there. To get messages again, quit it and open the first conversation from its own row. If that row still shows the ended terminal, choose Restart session in its right-click menu.'
  if (messageToolGap(recipientSessionKey(recipient)) === 'moved')
    return "The terminal of the session went to another conversation, and may have come back. The session may have lost Harnu's message tool meanwhile. To get messages again, quit it and choose Restart session in the row's right-click menu."
  // The last try can be long ago, or older than this message: then it does not say why.
  const triedNow =
    getTaskState(recipient) === 'idle' && !isHibernated(recipientSessionKey(recipient))
  switch (triedNow ? noticeGuard.lastHold(recipient, sentAt) : undefined) {
    case 'unreadable':
      return "Harnu could not find an empty prompt on the session's screen: a picker or dialog stayed open, the pane was too narrow to show the whole prompt, or this Copilot version draws it in a way Harnu does not read."
    case 'not-empty':
      return 'The prompt kept holding text that was not sent.'
    default:
      return 'It waited 60 minutes, and Harnu found no moment to deliver it: the session has to be awake, idle and free of open requests, and Harnu has to know which conversation its terminal shows.'
  }
}

function reportNotice(n: DeliveryNotice): void {
  appendAudit({
    ts: Date.now(),
    tool: 'message_session',
    folder: n.folder,
    verdict: 'allow',
    disclosedPayloadSummary:
      `message_session → ${n.recipient} (${n.messageId}) ${n.outcome}` +
      `${n.why ? ` (${n.why})` : ''}, ${n.chars} chars, sha256:${n.hash}`,
    result: n.outcome === 'delivered' ? 'ok' : 'expired'
  })
  if (n.outcome !== 'expired' || !bridge) return
  void bridge
    .dispatch('notify.push', {
      folderPath: n.folder,
      title:
        n.why === 'refused'
          ? `Message to ${n.label} could not be delivered`
          : `Message to ${n.label} expired and was not delivered`,
      description:
        n.why === 'refused'
          ? `Harnu could not deliver it: ${n.reason ?? 'the delivery was refused'}.`
          : n.why === 'session-ended'
            ? 'The session ended before the message reached its prompt.'
            : n.why === 'quit'
              ? 'Harnu quit before the message reached its prompt.'
              : expiredWhy(n.recipient, n.sentAt),
      kind: 'warning',
      sessionId: n.recipient
    })
    .catch(() => {})
}

let delivery: MessageDelivery | null = null
let unsubscribe: (() => void) | null = null

/**
 * T545 F10: a client with hooks says itself that its session ended, and the hub passes that on. For one
 * without them (Codex) the end is Harnu's own: its process exited, or its server is lost for good. A
 * parked session keeps what waits for it.
 */
function endsHooklessSession({ provider, event }: RoutedEvent): boolean {
  const over =
    (event.type === 'session.ended' && event.reason !== 'park') ||
    (event.type === 'provider.error' && event.kind === 'disconnected')
  return over && !readsHooks(provider)
}

/**
 * Row → the conversations its terminal was on (`/new` starts another), the one it is on last. An end is
 * the end for all of them. A conversation belongs to the row that opened it last. Kept here because the
 * router knows a row's latest one alone, and none once the row is re-keyed to its transcript.
 */
const conversations = new Map<string, Set<string>>()
addRouterSink(({ provider, event }) => {
  if (event.type !== 'identity.bound' || readsHooks(provider)) return
  const address = sessionAddress(provider, event.nativeId)
  for (const held of conversations.values()) held.delete(address)
  const own = conversations.get(event.harnuSessionId) ?? new Set()
  conversations.set(event.harnuSessionId, own.add(address))
})

/** Whether the terminal that had this conversation went on with another. */
function wasLeft(address: string): boolean {
  return [...conversations.values()].some((c) => c.has(address) && [...c].at(-1) !== address)
}

/** Why a message may not go any more, asked at the moment it would: the operator may have changed it. */
async function noLongerAllowed(recipient: string, folder: string): Promise<string | undefined> {
  const provider = parseSessionId(recipient)?.provider ?? ''
  if (!isClientEnabled(provider)) return 'its client is turned off'
  const unsupported = unsupportedReason(provider)
  if (unsupported !== null) return unsupported
  return (await isBlockedForAgents(folder)) ? 'its folder is blocked for agents' : undefined
}

/** The process-wide delivery, subscribed to the task-state hub on first use. */
export function sharedMessageDelivery(): MessageDelivery {
  if (delivery) return delivery
  const d = createMessageDelivery({
    now: () => Date.now(),
    store: sharedMessageStore(),
    deliver: async (ref, envelope, body, folder) => {
      const recipient = ref.harnuSessionId ?? ''
      const reason = await noLongerAllowed(recipient, folder)
      if (reason !== undefined) return { outcome: 'refused', reason }
      // Back in it or not, the session may not have the tool any more: it waits, as a new one is refused.
      if (messageToolGap(recipientSessionKey(recipient)) === 'moved') return { outcome: 'queued' }
      const provider = parseSessionId(recipient)?.provider
      const adapter = provider ? adapterFor(provider) : undefined
      if (!adapter?.deliverMessage) return { outcome: 'refused', reason: 'no delivery path' }
      return adapter.deliverMessage(ref, envelope, body)
    },
    stateOf: (recipient) => getTaskState(recipient),
    holdOf: (recipient, since) => noticeGuard.lastHold(recipient, since),
    report: reportNotice,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
  })
  const offStates = addTaskEventObserver((ev) => d.onTaskEvent(ev))
  const offEnds = addRouterSink((routed) => {
    const row = routed.event.ref.harnuSessionId
    if (row === undefined || !endsHooklessSession(routed)) return
    const over = conversations.get(row) ?? []
    conversations.delete(row)
    for (const address of over) d.onSessionEnd(address)
  })
  unsubscribe = () => {
    offStates()
    offEnds()
  }
  delivery = d
  return d
}

/** A step of the quit, while the window can still show it: the queue is in memory, so what waits is lost. */
export function reportMessagesAtQuit(): void {
  delivery?.onQuit()
}

/** A label the operator recognizes in Activity: the folder's basename and a short id. */
export function recipientLabel(folder: string, rowId: string): string {
  const id = parseSessionId(rowId)?.nativeId ?? rowId
  return `${path.basename(folder) || 'session'} · ${id.slice(0, 8)}`
}

/** Tests only. */
export function resetMessageDeliveryForTests(): void {
  delivery?.dispose()
  unsubscribe?.()
  delivery = null
  unsubscribe = null
  store = null
  bridge = null
}
