/**
 * The provider Approval Inbox, imperative shell (T545 stp-18). Wires the pure inbox
 * (`provider-approvals-core.ts`) to the window, its IPC and the adapter router, and decides which
 * provider gates it holds: a Copilot or Antigravity `PreToolUse` whose client is on and whose
 * manifest says it answers approvals per call. Claude Code never reaches it: its `/hook` route
 * answers no decision (native interception stays removed for Claude).
 *
 * T545 F2: it also opens a row for a request a client raised over its own protocol (a routed
 * `approval.requested`) and sends the operator's click to that adapter's `answerApproval`.
 *
 * T545 F5: such a row stands only for a session Harnu runs. The PTY host knows which ones it runs and
 * which it is starting ({@link SessionHolds}), so a request is judged against it: opened, kept until the
 * launch in flight settles (or its client is probed, after boot), or refused. A refused request is not answered: the client's own prompt asks.
 */
import { ipcMain, type BrowserWindow } from 'electron'
import type {
  AdapterEvent,
  CapabilityManifest,
  ProviderId,
  SessionRef
} from '../shared/agent-adapter'
import { DEFAULT_SESSION_PROVIDER } from '../shared/session-id'
import { adapterBindings, addRouterSink, rowKeyOf, sessionAddress } from './adapter-router'
import {
  adapterFor,
  clientInfos,
  knownProviders,
  onClientsChanged,
  probeManifest
} from './adapter-registry'
import type { HookDecision, NormalizedHook } from './hook-source'
import { createApprovalInbox, type ApprovalInbox } from './provider-approvals-core'
import type { PendingApprovalWire } from './approval-parse'

/** How long a gate waits for a manifest that has not been probed yet before it lets the client ask. */
const MANIFEST_WAIT_MS = 1000

/** Whether a manifest holds every tool call for an answer from Harnu. */
export function holdsApprovals(m: CapabilityManifest | null | undefined): boolean {
  return m?.answersApprovals === true && m.toolCallGate === 'per-call'
}

/**
 * Whether the gates of `provider` go to the Inbox: never Claude, never a client that is off, and only
 * when its manifest says `answersApprovals` and `toolCallGate: 'per-call'`. A manifest not probed yet
 * is probed (cached per CLI version) for at most {@link MANIFEST_WAIT_MS}; past that the client asks.
 */
export async function providerHoldsApprovals(provider: string): Promise<boolean> {
  if (provider === DEFAULT_SESSION_PROVIDER || !knownProviders().includes(provider)) return false
  const cached = clientInfos().find((c) => c.provider === provider)?.manifest
  if (cached) return holdsApprovals(cached)
  const probed = await Promise.race([
    probeManifest(provider).catch(() => null),
    new Promise<null>((r) => setTimeout(() => r(null), MANIFEST_WAIT_MS).unref?.())
  ])
  return holdsApprovals(probed)
}

/**
 * T545 F2: whether a routed `approval.requested` of `provider` opens an Inbox row: never Claude, never
 * a client that is off, and only when its adapter takes answers and its cached manifest says
 * `answersApprovals`. Synchronous, on the router's stack: nothing here starts a probe. A request of a
 * client not probed yet (`undefined`) waits for the boot's own probe, because its client sends it once.
 */
export function providerAnswersByEvent(provider: string): boolean | undefined {
  if (provider === DEFAULT_SESSION_PROVIDER || !knownProviders().includes(provider)) return false
  if (!adapterFor(provider).answerApproval) return false
  const manifest = clientInfos().find((c) => c.provider === provider)?.manifest
  return manifest ? manifest.answersApprovals === true : undefined
}

/** The most row addresses kept; the oldest goes first. */
const ROW_ADDRESSES_CAP = 4096
/** The most requests kept while a launch is in flight or a client is not probed yet; the oldest goes first, and its client asks. */
const WAITING_CAP = 512

/** What the PTY host knows about the sessions it runs, asked when a request is judged (T545 F5). */
export interface SessionHolds {
  /** A live process of Harnu's runs the session at this address. */
  runs(address: string): boolean
  /** A launch in flight resumes the session at this address. */
  resumes(address: string): boolean
  /** The row (`harnuSessionId`): its launch is in flight, its live process has an id, or none yet. */
  row(harnuSessionId: string): 'starting' | 'bound' | 'unbound' | 'none'
  /** A launch of this client is in flight. */
  starts(provider: ProviderId): boolean
}

let holds: SessionHolds | null = null

/** Installed once by the PTY host. Without it (no host), every request opens a row. */
export function setSessionHolds(h: SessionHolds): void {
  holds = h
}

/**
 * The clients that may run a session Harnu started and never learned the id of: a launch failed, or a
 * process ended before its id came. A shared server can still ask for it, under an id nobody knows.
 */
const strays = new Set<ProviderId>()

/**
 * Rows that stood for more than one session: bound to two, or started again after a launch that failed or
 * a process that ended before its id came. An event that names only the row does not say which one.
 */
const ambiguousRows = new Set<string>()

function noteAmbiguousRow(row: string): void {
  ambiguousRows.add(row)
  if (ambiguousRows.size > ROW_ADDRESSES_CAP)
    ambiguousRows.delete(ambiguousRows.values().next().value as string)
}

/**
 * T545 F5: `row` had a session whose id Harnu may never learn. From now on a request of `provider` for a
 * session Harnu never knew opens no row, and neither does one that names only this row.
 */
export function noteStraySession(provider: ProviderId, row: string): void {
  strays.add(provider)
  noteAmbiguousRow(row)
}

let inbox: ApprovalInbox | null = null
let unsubscribeRouter: (() => void) | null = null
let unsubscribeClients: (() => void) | null = null
let review: (() => void) | null = null

/**
 * The bridge's question for one provider gate: the operator's decision, or null for none (the
 * client's own prompt asks). Only the call's approval gate (`approvalGate`, `PreToolUse` when absent;
 * `PermissionRequest` for a Copilot MCP tool) of a client that holds approvals is parked, so one call
 * waits in one row.
 */
export async function askOperator(
  provider: string,
  n: NormalizedHook
): Promise<HookDecision | null> {
  if (!inbox || !n.gate || n.gate !== (n.approvalGate ?? 'PreToolUse')) return null
  if (!(await providerHoldsApprovals(provider))) return null
  const answer = await inbox.park(provider, n.body)
  return answer ? { permissionDecision: answer, by: 'approval-inbox' } : null
}

/** The request as the renderer reads it: named by the row its sidebar shows, and by the address. */
const forRow = (wire: PendingApprovalWire): PendingApprovalWire => ({
  ...wire,
  sessionId: rowKeyOf(wire.sessionId),
  address: wire.sessionId
})

type ApprovalRequested = Extract<AdapterEvent, { type: 'approval.requested' }>

/** Set `key` as the newest entry of a map that keeps the last {@link ROW_ADDRESSES_CAP}. */
function remember(map: Map<string, string>, key: string, value: string): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > ROW_ADDRESSES_CAP) map.delete(map.keys().next().value as string)
}

/** Wire the inbox, its IPC and the router events that open and close its rows. Idempotent per boot. */
export function registerProviderApprovals(getWindow: () => BrowserWindow | null): void {
  inbox?.close()
  inbox = createApprovalInbox({
    send: (channel, payload) => {
      const win = getWindow()
      if (win && !win.isDestroyed())
        win.webContents.send(
          channel,
          channel === 'hook:approval:pending' ? forRow(payload as PendingApprovalWire) : payload
        )
    },
    answer: (provider, ref, adapterRequestId, answer) => {
      const adapter = adapterFor(provider)
      return adapter.answerApproval
        ? adapter.answerApproval(ref, adapterRequestId, answer)
        : Promise.reject(new Error('no answerApproval'))
    }
  })
  // Row id → the address it was bound to, for event rows. The router forgets a binding once the row is
  // re-keyed to its transcript, and then addresses an event that names only the row (the PTY host's
  // `session.ended`) by the row id, which no event row is held under.
  const rowAddresses = new Map<string, string>()
  /** Address → the row last bound to it: the sessions Harnu knew. */
  const addressRows = new Map<string, string>()
  /** Requests that wait for a launch in flight, or for a row's id, in the order they came. */
  let waiting: Array<{ provider: ProviderId; event: ApprovalRequested }> = []

  /** The address of an event's session. Only one that names no native id goes by its row. */
  const addressOf = (provider: ProviderId, ref: SessionRef): string => {
    if (ref.nativeId !== undefined) return sessionAddress(provider, ref.nativeId)
    const row = ref.harnuSessionId as string
    return rowAddresses.get(row) ?? row
  }

  /**
   * Whether the row's process, whose id the PTY host has not taken yet, is bound to the address. Only the
   * router knows: `rowAddresses` still holds the row's previous session, or its failed launch's.
   */
  const justBound = (row: string, address: string): boolean =>
    holds?.row(row) === 'unbound' &&
    adapterBindings().some(
      (b) => b.harnuSessionId === row && sessionAddress(b.provider, b.nativeId) === address
    )

  /** What to do with a client's request now: a row stands only for a session Harnu runs. */
  function verdict(provider: ProviderId, ref: SessionRef): 'open' | 'wait' | 'refuse' {
    if (!holds) return 'open'
    const row = ref.harnuSessionId
    const state = row === undefined ? undefined : holds.row(row)
    if (ref.nativeId === undefined) {
      if (state === 'starting') return 'wait'
      if (state === 'none' || ambiguousRows.has(row as string)) return 'refuse'
      // The process has no id yet, but the row had a session before it: either may be asking.
      const last = rowAddresses.get(row as string)
      const either = state === 'unbound' && last !== undefined && !justBound(row as string, last)
      return either ? 'refuse' : 'open'
    }
    const address = sessionAddress(provider, ref.nativeId)
    if (holds.runs(address)) return 'open'
    if (holds.resumes(address)) return 'wait'
    const owner = addressRows.get(address)
    if (owner !== undefined) {
      if (holds.row(owner) === 'starting') return 'wait'
      return justBound(owner, address) ? 'open' : 'refuse'
    }
    // An id Harnu never knew: a launch in flight, or a process that has no id yet, may still bring it.
    if (holds.starts(provider) || state === 'unbound') return 'wait'
    return state !== undefined || strays.has(provider) ? 'refuse' : 'open'
  }

  function request(provider: ProviderId, event: ApprovalRequested): void {
    const takesAnswers = providerAnswersByEvent(provider)
    if (takesAnswers === false) return
    if (takesAnswers === undefined) unsubscribeClients ??= onClientsChanged(judgeWaiting)
    const now = takesAnswers ? verdict(provider, event.ref) : 'wait'
    if (now === 'wait') {
      waiting.push({ provider, event })
      if (waiting.length > WAITING_CAP) waiting.shift()
    } else if (now === 'open') {
      inbox?.open({
        provider,
        address: addressOf(provider, event.ref),
        ref: event.ref,
        adapterRequestId: event.requestId,
        tool: event.tool,
        input: event.input,
        options: event.options,
        ...(event.sessionCwd !== undefined ? { sessionCwd: event.sessionCwd } : {}),
        ...(event.reason !== undefined ? { reason: event.reason } : {}),
        ...(event.access !== undefined ? { access: event.access } : {}),
        ...(event.mayLeaveSandbox ? { mayLeaveSandbox: true } : {}),
        ...(event.lastsTurn ? { lastsTurn: true } : {})
      })
    }
  }

  /** Drop what waits for a session: one request of it, or all of them. */
  function forgetWaiting(provider: ProviderId, address: string, requestId?: string): void {
    waiting = waiting.filter(
      (w) =>
        w.provider !== provider ||
        addressOf(provider, w.event.ref) !== address ||
        (requestId !== undefined && w.event.requestId !== requestId)
    )
  }

  function judgeWaiting(): void {
    const asked = waiting
    waiting = []
    for (const w of asked) request(w.provider, w.event)
  }

  review = () => {
    if (!holds) return
    for (const address of inbox?.eventAddresses() ?? []) {
      const owner = addressRows.get(address)
      if (owner === undefined || holds.runs(address) || holds.resumes(address)) continue
      if (holds.row(owner) === 'starting' || justBound(owner, address)) continue
      inbox?.cancelEventsFor(address)
    }
    judgeWaiting()
  }

  unsubscribeClients?.()
  unsubscribeClients = null
  unsubscribeRouter?.()
  unsubscribeRouter = addRouterSink(({ provider, address: routed, event }) => {
    if (event.type === 'identity.bound') {
      const row = event.harnuSessionId
      const previous = rowAddresses.get(row)
      remember(rowAddresses, row, routed)
      remember(addressRows, routed, row)
      if (previous !== undefined && previous !== routed) {
        noteAmbiguousRow(row)
        // The row now runs another session: an end that names the row can no longer reach the requests
        // of the one before. They stay while another process of Harnu's runs it, or is about to.
        if (!holds?.runs(previous) && !holds?.resumes(previous)) inbox?.cancelEventsFor(previous)
      }
      inbox?.rebind(row, routed)
      judgeWaiting()
      return
    }
    // Only an event that names no native id can be routed by its row id.
    const address =
      event.ref?.nativeId === undefined ? (rowAddresses.get(routed) ?? routed) : routed
    // A session that ended takes its requests with it. A hook row goes by the routed address only: a
    // re-keyed row's old process can exit while a reopened one holds a call at the bound address.
    if (event.type === 'session.ended') {
      // An end that names only the row is one process's (the PTY host's): another row may run the same
      // session, and then its requests stay. One that names the native id is the client's own.
      const byClient = event.ref?.nativeId !== undefined
      if (byClient) forgetWaiting(provider, address)
      if (byClient || !holds?.runs(routed)) inbox?.cancelFor(routed)
      if (address !== routed && !holds?.runs(address)) inbox?.cancelEventsFor(address)
    } else if (event.type === 'approval.requested') {
      request(provider, event)
    } else if (event.type === 'approval.resolved') {
      forgetWaiting(provider, address, event.requestId)
      inbox?.settledByClient(address, event.requestId, event.by)
    }
  })
  ipcMain.removeHandler?.('hook:respond')
  ipcMain.removeHandler?.('hook:approvals:list')
  // Input is validated before it touches the parked map (lesson security/001).
  ipcMain.handle('hook:respond', (_e, payload: { requestId?: unknown; decision?: unknown }) => {
    const requestId = payload?.requestId
    const decision = payload?.decision
    if (typeof requestId !== 'string' || requestId.length === 0) return { ok: false }
    if (decision !== 'allow' && decision !== 'deny') return { ok: false }
    // An event row's answer waits for its adapter and says why it did nothing. A hook row (or an id
    // nobody holds) settles at once; the renderer reads its missing reason as "timed out".
    if (inbox?.isEventRow(requestId)) return inbox.answer(requestId, decision)
    return { ok: inbox?.respond(requestId, decision) ?? false }
  })
  ipcMain.handle('hook:approvals:list', (): PendingApprovalWire[] =>
    (inbox?.list() ?? []).map(forRow)
  )
}

/**
 * BUG-24: drop the event rows of a session nothing holds any more. It answers nothing, and a held
 * hook call stays.
 */
export function cancelApprovalEvents(address: string): void {
  inbox?.cancelEventsFor(address)
}

/**
 * T545 F5: a launch settled or a process ended, so what Harnu runs may have changed. Drops the event rows
 * of every session Harnu knew and no longer runs, and judges again the requests that waited for it. It
 * answers nothing, and a held hook call stays.
 */
export function reviewApprovals(): void {
  review?.()
}

/** Teardown: every gate and event row leaves with no decision, so each client asks. Idempotent. */
export function closeProviderApprovals(): void {
  inbox?.close()
  inbox = null
  unsubscribeRouter?.()
  unsubscribeRouter = null
  unsubscribeClients?.()
  unsubscribeClients = null
  review = null
  strays.clear()
  ambiguousRows.clear()
}
