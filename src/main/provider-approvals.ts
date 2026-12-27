/**
 * The provider Approval Inbox, imperative shell (T545 stp-18). Wires the pure inbox
 * (`provider-approvals-core.ts`) to the window, its IPC and the adapter router, and decides which
 * provider gates it holds: a Copilot or Antigravity `PreToolUse` whose client is on and whose
 * manifest says it answers approvals per call. Claude Code never reaches it: its `/hook` route
 * answers no decision (native interception stays removed for Claude).
 *
 * T545 F2: it also opens a row for a request a client raised over its own protocol (a routed
 * `approval.requested`) and sends the operator's click to that adapter's `answerApproval`.
 */
import { ipcMain, type BrowserWindow } from 'electron'
import type { CapabilityManifest } from '../shared/agent-adapter'
import { DEFAULT_SESSION_PROVIDER } from '../shared/session-id'
import { addRouterSink, rowKeyOf } from './adapter-router'
import { adapterFor, clientInfos, knownProviders, probeManifest } from './adapter-registry'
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
 * `answersApprovals`. Synchronous, on the router's stack: a client not probed yet asks in its own
 * prompt, and nothing here starts a probe.
 */
export function providerAnswersByEvent(provider: string): boolean {
  if (provider === DEFAULT_SESSION_PROVIDER || !knownProviders().includes(provider)) return false
  if (!adapterFor(provider).answerApproval) return false
  const manifest = clientInfos().find((c) => c.provider === provider)?.manifest
  return manifest?.answersApprovals === true
}

/** The most row addresses kept; the oldest goes first. */
const ROW_ADDRESSES_CAP = 4096

let inbox: ApprovalInbox | null = null
let unsubscribeRouter: (() => void) | null = null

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

/** The request as the renderer reads it: named by the row its sidebar shows, not by the address. */
const forRow = (wire: PendingApprovalWire): PendingApprovalWire => ({
  ...wire,
  sessionId: rowKeyOf(wire.sessionId)
})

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
  unsubscribeRouter?.()
  unsubscribeRouter = addRouterSink(({ provider, address: routed, event }) => {
    if (event.type === 'identity.bound') {
      const previous = rowAddresses.get(event.harnuSessionId)
      rowAddresses.delete(event.harnuSessionId)
      rowAddresses.set(event.harnuSessionId, routed)
      if (rowAddresses.size > ROW_ADDRESSES_CAP)
        rowAddresses.delete(rowAddresses.keys().next().value as string)
      // The row now runs another session: an end that names the row can no longer reach the requests
      // of the one before.
      if (previous !== undefined && previous !== routed) inbox?.cancelEventsFor(previous)
      inbox?.rebind(event.harnuSessionId, routed)
      return
    }
    // Only an event that names no native id can be routed by its row id.
    const address =
      event.ref?.nativeId === undefined ? (rowAddresses.get(routed) ?? routed) : routed
    // A session that ended takes its requests with it. A hook row goes by the routed address only: a
    // re-keyed row's old process can exit while a reopened one holds a call at the bound address.
    if (event.type === 'session.ended') {
      inbox?.cancelFor(routed)
      if (address !== routed) inbox?.cancelEventsFor(address)
    } else if (event.type === 'approval.requested') {
      if (!providerAnswersByEvent(provider)) return
      inbox?.open({
        provider,
        address,
        ref: event.ref,
        adapterRequestId: event.requestId,
        tool: event.tool,
        input: event.input,
        options: event.options
      })
    } else if (event.type === 'approval.resolved')
      inbox?.settledByClient(address, event.requestId, event.by)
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

/** Teardown: every gate and event row leaves with no decision, so each client asks. Idempotent. */
export function closeProviderApprovals(): void {
  inbox?.close()
  inbox = null
  unsubscribeRouter?.()
  unsubscribeRouter = null
}
