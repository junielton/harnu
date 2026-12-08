/**
 * The identity claims the host pushed (T389 P1W3 §7.7). Pure module state: no Vue, no IPC.
 *
 * A claim says "the live PTY row `key` is session `sid`"; `act` says the host owns identity for
 * that row (mode `active`, tested CLI, live lease). The sessions store consults it at the
 * existing `session:added` migration. A claim never creates a row and never moves one by itself.
 * It only chooses WHICH of Harnu's own rows becomes a given transcript.
 *
 * T545 C4: `identity.bound` (ADR-0028 §2) speaks first. Harnu mints the id of every session it
 * launches, and the adapter binds the launching row to it before the process exists, so a binding
 * is an exact claim (`cause: 'spawn'`, `act: true`, `via: 'identity'`) that every lookup below
 * serves ahead of the host's. Every heuristic binder that already stands aside for an acting claim
 * (correlation, recency, the resolve window) therefore stands aside for a bound row too. A binding
 * is consumed when its row migrates ({@link forgetIdentity}) or main releases it (the PTY exited);
 * the host's claims govern the row after that. A host `/clear` or `/resume` claim for a bound row
 * that names another transcript releases the binding too, acting or in shadow: the PTY moved on
 * before the minted id ever got a transcript, and the binding would otherwise keep every legacy
 * binder away from the row for good (lesson synthetic-sessions/004).
 */

export type ClaimCause = 'spawn' | 'clear' | 'resume' | 'unknown'

/** Structural twin of the main-process `IdentityClaim` (the renderer imports no main code). */
export interface IdentityClaim {
  key: string
  sid: string
  cause: ClaimCause
  act: boolean
  /** `identity`: an `identity.bound` from the adapter router, not a claim the host pushed. */
  via?: 'identity'
}

const CAUSES: ReadonlySet<string> = new Set(['spawn', 'clear', 'resume', 'unknown'])

let current: readonly IdentityClaim[] = []

/** The most bindings kept (one per launch still waiting for its transcript); the oldest goes first. */
const BINDINGS_CAP = 1024
/** `identity.bound`: row key → native id, insertion-ordered for the cap. */
const bound = new Map<string, string>()

const asClaim = (key: string, sid: string): IdentityClaim => ({
  key,
  sid,
  cause: 'spawn',
  act: true,
  via: 'identity'
})

/** Record one `identity.bound`: the row `key` is the session `sid`. */
export function bindIdentity(key: string, sid: string): void {
  if (!key || !sid || key === sid) return
  bound.delete(key)
  bound.set(key, sid)
  if (bound.size > BINDINGS_CAP) bound.delete(bound.keys().next().value as string)
}

/** Replace every binding (the list main holds, on a renderer (re)load). Malformed entries are dropped. */
export function replaceIdentityBindings(list: readonly unknown[] | null | undefined): void {
  bound.clear()
  for (const raw of Array.isArray(list) ? list : []) {
    const b = raw as { harnuSessionId?: unknown; nativeId?: unknown } | null
    if (typeof b?.harnuSessionId === 'string' && typeof b.nativeId === 'string')
      bindIdentity(b.harnuSessionId, b.nativeId)
  }
}

/** The row `key` migrated (or closed): its binding is spent. */
export function forgetIdentity(key: string): void {
  bound.delete(key)
}

function boundClaimForSid(sid: string): IdentityClaim | undefined {
  for (const [key, s] of bound) if (s === sid) return asClaim(key, s)
  return undefined
}

function valid(c: unknown): c is IdentityClaim {
  if (typeof c !== 'object' || c === null) return false
  const x = c as Record<string, unknown>
  return (
    typeof x.key === 'string' &&
    x.key.length > 0 &&
    typeof x.sid === 'string' &&
    x.sid.length > 0 &&
    typeof x.act === 'boolean' &&
    CAUSES.has(String(x.cause))
  )
}

/** Replaces the whole list (main always pushes the full list). Malformed entries are dropped. */
export function replaceAll(list: readonly unknown[] | null | undefined): void {
  current = Array.isArray(list) ? list.filter(valid).map((c) => ({ ...c })) : []
  for (const c of current) {
    if (c.cause !== 'clear' && c.cause !== 'resume') continue
    const sid = bound.get(c.key)
    if (sid !== undefined && sid !== c.sid) bound.delete(c.key)
  }
}

export function allClaims(): readonly IdentityClaim[] {
  return current
}

/** The claim whose transcript is `sid`: a binding first, then the host's. */
export function claimFor(sid: string): IdentityClaim | undefined {
  return boundClaimForSid(sid) ?? current.find((c) => c.sid === sid)
}

/** The claim held by the live row `key`: a binding first, then the host's. */
export function claimOfKey(key: string): IdentityClaim | undefined {
  const sid = bound.get(key)
  return sid !== undefined ? asClaim(key, sid) : current.find((c) => c.key === key)
}

export function isClaimedKey(key: string): boolean {
  return claimOfKey(key) !== undefined
}

/**
 * The row `key` carries an ACTING claim for a transcript other than `sid`: the legacy heuristics
 * must not hand it `sid` (they stand aside for a row the host already placed).
 */
export function claimedAway(key: string, sid: string): boolean {
  const c = claimOfKey(key)
  return c !== undefined && c.act && c.sid !== sid
}

/** `sid` is the transcript of an ACTING claim held by a row other than `key`. */
export function sidClaimedByOther(sid: string, key: string): boolean {
  const b = boundClaimForSid(sid)
  if (b && b.key !== key) return true
  return current.some((c) => c.act && c.sid === sid && c.key !== key)
}
