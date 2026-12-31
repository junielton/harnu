/**
 * T545 F5: the credential of one live session of another client. Harnu's own token stays with Harnu:
 * such a session's commands may be able to read what its process holds, so it gets a bearer that is
 * worth nothing once the session ended.
 *
 * Random, and known only to this process: a scoped bearer (`mission-scope.ts`) is derived from the
 * server secret, which outlives a restart, so the same input would be a valid token again. What is kept
 * is a hash, never the bearer.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { StepScope } from './scope'

export interface ClientSession {
  /** One launch of the session. Opened again, it is another one. */
  readonly id: string
  /** The session's address (`provider:nativeId`), once its client has named it. */
  address?: string
  /** T545 F7: Harnu started it for one step of a mission, so it holds that step's verbs and no others. */
  readonly step?: StepScope
}

const byHash = new Map<string, ClientSession>()
const hashOf = (bearer: string): string => createHash('sha256').update(bearer).digest('hex')

export function issueSessionBearer(step?: StepScope): { bearer: string; session: ClientSession } {
  const bearer = `ses_${randomBytes(32).toString('base64url')}`
  const session: ClientSession = { id: randomUUID(), ...(step ? { step } : {}) }
  byHash.set(hashOf(bearer), session)
  return { bearer, session }
}

/** The session a bearer belongs to, while it runs. */
export function sessionOfBearer(bearer: string): ClientSession | undefined {
  return byHash.get(hashOf(bearer))
}

export function isSessionLive(session: ClientSession): boolean {
  return [...byHash.values()].includes(session)
}

/** The bearer is worth nothing from here on, for good. */
export function revokeSessionBearer(session: ClientSession): void {
  for (const [hash, s] of byHash) if (s === session) byHash.delete(hash)
}
