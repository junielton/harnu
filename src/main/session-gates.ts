/**
 * The gates of a session's client, in the main process (T545 D2, ADR-0028 §8).
 *
 * A verb or resolver that must decide whether a feature applies to a session asks here instead of
 * asking which client the session runs. A bare id is the default client's (`parseSessionId`); an
 * id naming a client that is unknown, turned off, or not probed yet reads all-off, so it never
 * borrows the default client's features (Review Focus 1 and 3).
 */
import type { ProviderId } from '../shared/agent-adapter'
import { ALL_OFF_MANIFEST, capabilityGates, type CapabilityGates } from '../shared/capability-gates'
import { parseSessionId } from '../shared/session-id'
import { clientInfos } from './adapter-registry'
import { providerOf } from './fleet-model-core'
import type { FolderEntry } from './folder-model'

/** The gates of a client, by provider id: all-off for one that is unknown, disabled or unprobed. */
export function gatesForProvider(provider: ProviderId): CapabilityGates {
  const info = clientInfos().find((c) => c.provider === provider)
  const manifest = info?.enabled ? (info.manifest ?? ALL_OFF_MANIFEST) : ALL_OFF_MANIFEST
  return capabilityGates(manifest)
}

/** The gates of the session `id` names (bare or `provider:nativeId`); all-off for an unreadable id. */
export function gatesForSessionId(id: string): CapabilityGates {
  const parsed = parseSessionId(id)
  return gatesForProvider(parsed ? parsed.provider : '')
}

/** The display name of the client a session id names, for a refusal's message. */
export function clientNameForSessionId(id: string): string {
  const provider = parseSessionId(id)?.provider ?? ''
  return clientInfos().find((c) => c.provider === provider)?.displayName ?? provider
}

/**
 * The gates of a row the sidebar addresses by its bare id. The renderer holds another client's row
 * by its native id, so the id alone would read as the default client's: look the row up instead.
 */
export function gatesForFleetRow(sessionId: string, folders: FolderEntry[]): CapabilityGates {
  for (const f of folders) {
    const row = f.sessions.find((s) => s.sessionId === sessionId)
    if (row) return gatesForProvider(providerOf(row))
  }
  return gatesForSessionId(sessionId)
}
