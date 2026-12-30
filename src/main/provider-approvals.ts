/**
 * The provider Approval Inbox, imperative shell (T545 stp-18). Wires the pure inbox
 * (`provider-approvals-core.ts`) to the window, its IPC and the adapter router, and decides which
 * provider gates it holds: a Copilot or Antigravity `PreToolUse` whose client is on and whose
 * manifest says it answers approvals per call. Claude Code never reaches it: its `/hook` route
 * answers no decision (native interception stays removed for Claude).
 */
import { ipcMain, type BrowserWindow } from 'electron'
import type { CapabilityManifest } from '../shared/agent-adapter'
import { DEFAULT_SESSION_PROVIDER } from '../shared/session-id'
import { addRouterSink, rowKeyOf } from './adapter-router'
import { clientInfos, knownProviders, probeManifest } from './adapter-registry'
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

let inbox: ApprovalInbox | null = null
let unsubscribeEnded: (() => void) | null = null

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

/** Wire the inbox, its IPC and the session-ended cancel. Idempotent per boot. */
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
    }
  })
  // A session that ended takes its requests with it.
  unsubscribeEnded?.()
  unsubscribeEnded = addRouterSink(({ address, event }) => {
    if (event.type === 'session.ended') inbox?.cancelFor(address)
  })
  ipcMain.removeHandler?.('hook:respond')
  ipcMain.removeHandler?.('hook:approvals:list')
  // Input is validated before it touches the parked map (lesson security/001).
  ipcMain.handle('hook:respond', (_e, payload: { requestId?: unknown; decision?: unknown }) => {
    const requestId = payload?.requestId
    const decision = payload?.decision
    if (typeof requestId !== 'string' || requestId.length === 0) return { ok: false }
    if (decision !== 'allow' && decision !== 'deny') return { ok: false }
    return { ok: inbox?.respond(requestId, decision) ?? false }
  })
  ipcMain.handle('hook:approvals:list', (): PendingApprovalWire[] =>
    (inbox?.list() ?? []).map(forRow)
  )
}

/** Teardown: settle every parked gate with no decision, so each client asks. Idempotent. */
export function closeProviderApprovals(): void {
  inbox?.close()
  inbox = null
  unsubscribeEnded?.()
  unsubscribeEnded = null
}
