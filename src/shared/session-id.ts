/**
 * The one parser for session ids (T545 Track B4, spec §5.5).
 *
 * A session id is either bare (a Claude transcript UUID, a `synthetic-<uuid>` row id, or a companion's
 * hex sid) or provider-qualified, `provider:nativeId` (`claude:<uuid>`, `copilot:<uuid>`). A bare id
 * reads as `claude`. Nothing accepts the qualified form yet: widening the call sites is Track C3. Every
 * predicate below therefore rejects a qualified id, exactly as the regexes it replaced did.
 *
 * Pure: no Node or Electron import, so the main process, the pure cores and (later) the renderer can
 * share it.
 */

/** The provider a bare id belongs to. */
export const DEFAULT_SESSION_PROVIDER = 'claude'

const UUID_SOURCE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
/** A UUID in any letter case, fully anchored. */
const UUID_RE = new RegExp(`^${UUID_SOURCE}$`, 'i')
/** A synthetic row id: `synthetic-<uuid>`, the prefix in any letter case too. */
const SYNTHETIC_RE = new RegExp(`^synthetic-${UUID_SOURCE}$`, 'i')
/** The loose companion sid: 8 to 64 hex digits and dashes, either case. */
const COMPANION_SID_RE = /^[0-9a-fA-F-]{8,64}$/
/** A provider name in a qualified id. */
const PROVIDER_RE = /^[a-z][a-z0-9-]*$/

/** What the native part of an id looks like. */
export type SessionIdShape = 'uuid' | 'synthetic' | 'other'

export interface ParsedSessionId {
  /** `claude` for a bare id. */
  provider: string
  /** The id without its provider prefix; the whole input for a bare id. */
  nativeId: string
  /** True when the input carried a `provider:` prefix. */
  qualified: boolean
  shape: SessionIdShape
}

/**
 * Parse a session id. Null for an empty string, or for a colon-bearing string that is not a valid
 * `provider:nativeId` (an empty or malformed provider, or an empty native part).
 */
export function parseSessionId(raw: string): ParsedSessionId | null {
  if (raw === '') return null
  const colon = raw.indexOf(':')
  let provider = DEFAULT_SESSION_PROVIDER
  let nativeId = raw
  const qualified = colon !== -1
  if (qualified) {
    provider = raw.slice(0, colon)
    nativeId = raw.slice(colon + 1)
    if (!PROVIDER_RE.test(provider) || nativeId === '') return null
  }
  const shape: SessionIdShape = UUID_RE.test(nativeId)
    ? 'uuid'
    : SYNTHETIC_RE.test(nativeId)
      ? 'synthetic'
      : 'other'
  return { provider, nativeId, qualified, shape }
}

/**
 * The string `RegExp.prototype.test` would have tested. The regexes these predicates replaced were
 * called on values the type system says are strings but that arrive from IPC, JSON or disk; `test`
 * converted a non-string with ToString (so `[uuid]` passed) and threw on a Symbol. Kept exactly.
 */
function asTested(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (typeof raw === 'symbol') throw new TypeError('Cannot convert a Symbol value to a string')
  return String(raw)
}

/** A bare session UUID, any letter case. Rejects `synthetic-…` and every qualified id. */
export function isBareSessionUuid(raw: unknown): boolean {
  const p = parseSessionId(asTested(raw))
  return p !== null && !p.qualified && p.shape === 'uuid'
}

/** A bare session UUID or a bare `synthetic-<uuid>` row id. Rejects every qualified id. */
export function isBareSessionUuidOrSynthetic(raw: unknown): boolean {
  const p = parseSessionId(asTested(raw))
  return p !== null && !p.qualified && (p.shape === 'uuid' || p.shape === 'synthetic')
}

/**
 * The loose companion sid the review-selection IPC accepts: 8 to 64 hex digits and dashes, either
 * case. A colon is not in that alphabet, so a qualified id is rejected.
 */
export function isBareCompanionSid(raw: unknown): boolean {
  const p = parseSessionId(asTested(raw))
  return p !== null && !p.qualified && COMPANION_SID_RE.test(p.nativeId)
}
