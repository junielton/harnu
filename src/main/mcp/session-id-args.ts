/**
 * T545 C3: the MCP edge reads a provider-qualified session id (spec §5.5, ADR-0028 §2).
 *
 * Every verb argument that names a session (`sessionId`, `ownerSessionId`, `sessionIds[]`, and the
 * `ref` of a `session` link, top-level or in a step's `links`) may arrive as `provider:nativeId`. Harnu stores and matches a Claude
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

/** The verbs whose `sessionId` is the caller's own. In every other verb it names the session asked about. */
export const CALLER_SESSION_OPS: ReadonlySet<string> = new Set([
  'create_session',
  'create_worktree',
  'submit_manifest',
  'notify',
  'speak',
  'your_move',
  'walk_open',
  'mission_create',
  'mission_get',
  'mission_add_milestone',
  'mission_add_step',
  'mission_update_step',
  'mission_add_ac',
  'mission_link',
  'mission_log',
  'mission_set_blocker',
  'mission_clear_blocker',
  'mission_set_done_when',
  'mission_settle_ac',
  'mission_request_close',
  'mission_attach',
  'rebase_stack'
])

/** The verbs whose `ownerSessionId` says who opens or types. In a listing it is a filter. */
export const OWNER_SESSION_OPS: ReadonlySet<string> = new Set([
  'spawn_terminal',
  'send_terminal',
  'browser_open'
])

/**
 * T545 F5: the arguments of a caller whose credential proves which session it is. Where a verb takes
 * the caller's own id, it is that one, whatever the call says; the ids of other sessions stay.
 */
export function withCallersOwnId(
  op: string,
  args: Record<string, unknown>,
  own: string
): Record<string, unknown> {
  if (CALLER_SESSION_OPS.has(op)) return { ...args, sessionId: own }
  if (op === 'message_session') return { ...args, fromSessionId: own }
  // Left out, the pane is nobody's, as for any caller.
  if (OWNER_SESSION_OPS.has(op) && args.ownerSessionId !== undefined) {
    return { ...args, ownerSessionId: own }
  }
  return args
}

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
  const links = canonicalLinks(args.links)
  if (links !== args.links) set('links', links)
  // `mission_create` carries links per step too: a builder named there must be stored bare, or
  // `isBuilderOf` stops seeing it and its own settle stops being a self-check.
  const steps = args.steps
  if (Array.isArray(steps)) {
    const next = steps.map(canonicalStep)
    if (next.some((v, i) => v !== steps[i])) set('steps', next)
  }
  return out ?? args
}

/** A `links` array with every session link canonical, or the same value when nothing changes. */
function canonicalLinks(links: unknown): unknown {
  if (!Array.isArray(links)) return links
  const next = links.map(canonicalLink)
  return next.some((v, i) => v !== links[i]) ? next : links
}

/** A step with its `links` canonical, or the same object when nothing changes. */
function canonicalStep(step: unknown): unknown {
  if (step === null || typeof step !== 'object' || Array.isArray(step)) return step
  const rec = step as Record<string, unknown>
  const links = canonicalLinks(rec.links)
  return links === rec.links ? step : { ...rec, links }
}
