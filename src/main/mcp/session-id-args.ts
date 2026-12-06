/**
 * T545 C3: the MCP edge reads a provider-qualified session id (spec §5.5, ADR-0028 §2).
 *
 * Every verb argument that names a session (`sessionId`, `ownerSessionId`, `sessionIds[]`, and the
 * `ref` of a `session` link) may arrive as `provider:nativeId`. Harnu stores and matches a Claude
 * session by its bare UUID (mission files, arms, the task-state maps, the fleet), so `claude:<uuid>` is
 * read as `<uuid>` here, once, before any handler, gate or queue sees the arguments. Another provider's
 * id keeps its prefix: it is that provider's canonical form. A bare id is untouched, so every call that
 * worked before works the same way.
 *
 * This is naming, not authentication: the MCP transport has no per-session identity (ADR-0013).
 *
 * Pure: no Node or Electron import.
 */

import { canonicalSessionId } from '../../shared/session-id'

/** Argument fields that hold one session id. */
const SESSION_ID_FIELDS = ['sessionId', 'ownerSessionId'] as const

/** `{ kind: 'session', ref }` with `ref` canonical, or the same object when nothing changes. */
function canonicalLink(link: unknown): unknown {
  if (link === null || typeof link !== 'object' || Array.isArray(link)) return link
  const rec = link as Record<string, unknown>
  if (rec.kind !== 'session' || typeof rec.ref !== 'string') return link
  const ref = canonicalSessionId(rec.ref)
  return ref === rec.ref ? link : { ...rec, ref }
}

/**
 * The arguments with every session id in its canonical form. Returns the SAME object when nothing
 * changed, so a caller keyed on the arguments' identity (the terminal and browser write queues) is
 * unaffected for every call that names no qualified Claude id.
 */
export function canonicalizeSessionIdArgs(args: Record<string, unknown>): Record<string, unknown> {
  let out: Record<string, unknown> | null = null
  const set = (key: string, value: unknown): void => {
    out ??= { ...args }
    out[key] = value
  }
  for (const key of SESSION_ID_FIELDS) {
    const v = args[key]
    if (typeof v !== 'string') continue
    const c = canonicalSessionId(v)
    if (c !== v) set(key, c)
  }
  const ids = args.sessionIds
  if (Array.isArray(ids)) {
    const next = ids.map((v) => (typeof v === 'string' ? canonicalSessionId(v) : v))
    if (next.some((v, i) => v !== ids[i])) set('sessionIds', next)
  }
  if (args.link !== undefined) {
    const link = canonicalLink(args.link)
    if (link !== args.link) set('link', link)
  }
  const links = args.links
  if (Array.isArray(links)) {
    const next = links.map(canonicalLink)
    if (next.some((v, i) => v !== links[i])) set('links', next)
  }
  return out ?? args
}
