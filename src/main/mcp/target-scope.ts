/**
 * The one implementation of "a session Harnu spawned for an agent" (ADR-0013): shared by the
 * `orchestrator_arm` / `orchestrator_disarm` handlers and the companion command gate (T389 P2W1),
 * so the two cannot drift apart. Extracted unchanged from `tool-handlers.ts`; since T545 F6 it finds
 * another client's row as `message_session` does.
 */

import type { FolderEntry } from '../folder-model'
import { canonicalIdOf } from '../fleet-model-core'
import { recipientSessionKey } from '../message-delivery'
import { sessionOwnedByHarnu, spawnOriginForSession } from '../pty'
import { isMessageableOwner } from '../messaging-socket'
import { inFlightFolderFor } from './agent-inflight-registry'
import { listInflightSessions } from './inflight-session-registry'

/**
 * Shared target predicate (ADR-0013): resolve whether `sessionId` is known to
 * Harnu at all, and — if so — whether it is a session Harnu itself spawned for
 * an agent. Mirrors `message_session`'s steps 1/3/4 exactly (same imports, same
 * order), because the addressing decision this card made IS "reuse that
 * boundary" — see the ADR for why a second implementation was rejected.
 */
export function resolveAgentTarget(
  sessionId: string,
  folders: FolderEntry[]
): 'not_found' | 'not_harnu_spawned' | 'operator_owned' | 'ok' {
  // T545 D2: a row is addressed by its canonical id only (`copilot:<uuid>` for another client's
  // row): another client's bare uuid would read the default client's gates.
  const onDisk = folders.some((f) => f.sessions.some((sn) => canonicalIdOf(sn) === sessionId))
  const inflight =
    listInflightSessions().some((e) => e.syntheticId === sessionId) ||
    inFlightFolderFor(sessionId) !== undefined
  if (!onDisk && !inflight) return 'not_found'
  const key = recipientSessionKey(sessionId)
  if (!sessionOwnedByHarnu(key)) return 'not_harnu_spawned'
  if (!isMessageableOwner(spawnOriginForSession(key))) return 'operator_owned'
  return 'ok'
}

/**
 * The address of a session a caller names. One still starting is named by its launch id, which does
 * not say its client and so reads as the default client's; the in-flight entry does (review of #528).
 */
export function addressOfTarget(sessionId: string): string {
  const provider = listInflightSessions().find((e) => e.syntheticId === sessionId)?.provider
  return provider ? `${provider}:${sessionId.replace(/^synthetic-/, '')}` : sessionId
}
