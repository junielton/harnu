/**
 * The one parser for session ids (T545 Track B4, spec §5.5).
 *
 * A session id is either bare (a Claude transcript UUID, a `synthetic-<uuid>` row id, or a companion's
 * hex sid) or provider-qualified, `provider:nativeId` (`claude:<uuid>`, `copilot:<uuid>`). A bare id
 * reads as `claude`. The three `isBare…` predicates reject a qualified id, exactly as the regexes they
 * replaced did: they guard Claude-only paths (a transcript file name, a temp image directory). Track C3
 * widened the MCP edge instead: {@link canonicalSessionId} reads `claude:<uuid>` as the bare UUID, and
 * {@link isProviderSessionId} accepts a caller's own id in either form or another provider's
 * `provider:nativeId`. A qualified id is naming, not authentication (ADR-0013).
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
/**
 * The native id of a provider other than Claude: letters, digits, `.`, `_` and `-`, starting with a
 * letter or digit, at most 128 characters. Wide enough for a UUID (Copilot), `ses…` (OpenCode 2) and a
 * `conversationId`, narrow enough that it never holds a path separator, a space or a colon.
 */
const NATIVE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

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

/** `provider:nativeId`, the qualified form of an id: `claude:<uuid>` for a bare one. Null when unparsable. */
export function qualifiedSessionId(raw: string): string | null {
  const p = parseSessionId(raw)
  return p === null ? null : `${p.provider}:${p.nativeId}`
}

/**
 * The form Harnu stores and matches an id in: bare for Claude (`claude:<uuid>` becomes `<uuid>`, so no
 * mission file, arm or task-state key changes), `provider:nativeId` for every other provider. Any input
 * this cannot parse comes back unchanged, so the caller's own validation still answers it.
 */
export function canonicalSessionId(raw: string): string {
  const p = parseSessionId(raw)
  if (p === null || !p.qualified) return raw
  return p.provider === DEFAULT_SESSION_PROVIDER ? p.nativeId : `${p.provider}:${p.nativeId}`
}

/**
 * A real session id of any provider, as a caller names its own session: a Claude UUID, bare or
 * `claude:`-qualified, or `provider:nativeId` for another provider. A `synthetic-…` row id is refused in
 * every form: it is not a session's id yet. With `knownProviders`, a provider outside that list is
 * refused too, so a typo such as `claud:<uuid>` is never stored as an id no session matches.
 */
export function isProviderSessionId(raw: unknown, knownProviders?: readonly string[]): boolean {
  const p = parseSessionId(asTested(raw))
  if (p === null || p.shape === 'synthetic') return false
  if (knownProviders !== undefined && !knownProviders.includes(p.provider)) return false
  if (p.provider === DEFAULT_SESSION_PROVIDER) return p.shape === 'uuid'
  return NATIVE_ID_RE.test(p.nativeId)
}
