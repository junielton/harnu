/**
 * Who may be an orchestrator, for any client (T545 F6). `orchestrator-guard.ts` keeps the list of armed
 * sessions and Claude's hook; this says whether a session can be held to the guard at all, and names a
 * session of the sidebar the way that list does.
 *
 * Claude's gate is a fact of the client. Another client's can be a fact of one session, such as whether
 * the operator trusts Harnu's hook there, and it can change at any time. So it is asked now
 * ({@link AgentAdapter.toolGate}) before a session is armed, and never taken from what was last heard.
 */
import { DEFAULT_SESSION_PROVIDER, parseSessionId } from '../shared/session-id'
import type { ToolGateReading } from '../shared/agent-adapter'
import { adapterFor, knownProviders } from './adapter-registry'
import { canonicalIdOf } from './fleet-model-core'
import type { FolderEntry } from './folder-model'
import { arm, disarm, listArmedSessionIds } from './orchestrator-guard'
import { clientNameForSessionId, gatesForFleetRow, gatesForSessionId } from './session-gates'
import { signalSnapshot } from './session-signal'

/** What the session's client says of its gate now; null for a client that has none to ask. */
async function askToolGate(address: string): Promise<ToolGateReading | null> {
  const parsed = parseSessionId(address)
  if (!parsed || !knownProviders().includes(parsed.provider)) return null
  return (await adapterFor(parsed.provider).toolGate?.({ nativeId: parsed.nativeId })) ?? null
}

/** Why the session at `address` cannot be armed, as `CODE: detail`; null when it can. */
export async function armRefusal(address: string): Promise<string | null> {
  if (gatesForSessionId(address).orchestratorGuard.on) return null
  const gate = await askToolGate(address)
  if (gate === null) return `CLIENT_LACKS_CAPABILITY: ${clientNameForSessionId(address)}`
  return gate.on ? null : `GUARD_NOT_ENFORCED: ${gate.why}`
}

/** The address of a sidebar row, which has the session's bare id whatever its client. */
function addressOfRow(rowId: string, folders: FolderEntry[]): string {
  const row = folders.flatMap((f) => f.sessions).find((s) => s.sessionId === rowId)
  return row ? canonicalIdOf(row) : rowId
}

const rowIdOf = (address: string): string => parseSessionId(address)?.nativeId ?? address

/** "Promote to orchestrator". Rejects with the reason when the session cannot be held to the guard. */
export async function armRow(rowId: string, folder: string, folders: FolderEntry[]): Promise<void> {
  const address = addressOfRow(rowId, folders)
  const refusal = await armRefusal(address)
  if (refusal !== null) throw new Error(refusal)
  await arm(address, folder)
}

/** Demote a row. One the sidebar no longer has is found by its id in the list itself. */
export async function disarmRow(rowId: string, folders: FolderEntry[]): Promise<void> {
  const address = addressOfRow(rowId, folders)
  const armed = await listArmedSessionIds()
  const ids = armed.includes(address) ? [address] : armed.filter((id) => rowIdOf(id) === rowId)
  for (const id of ids) await disarm(id, 'demote')
}

/** The armed sessions, by the ids the sidebar has them under. */
export async function armedRowIds(): Promise<string[]> {
  return (await listArmedSessionIds()).map(rowIdOf)
}

/** Ask the row's client again, before its menu shows what the row can do. The answer comes as a signal. */
export async function refreshRowGate(rowId: string, folders: FolderEntry[]): Promise<void> {
  if (gatesForFleetRow(rowId, folders).orchestratorGuard.on) return
  await askToolGate(addressOfRow(rowId, folders))
}

/** The armed sessions the guard holds now: another client's only while it asks Harnu about its calls. */
export async function enforcedArmedIds(): Promise<Set<string>> {
  const gated = new Set(signalSnapshot().flatMap((s) => (s.toolGate ? [s.nativeId] : [])))
  const held = (id: string): boolean => {
    const parsed = parseSessionId(id)
    return !parsed || parsed.provider === DEFAULT_SESSION_PROVIDER || gated.has(parsed.nativeId)
  }
  return new Set((await listArmedSessionIds()).filter(held))
}
