/**
 * Antigravity CLI's hooks in Harnu's words (T545 E4; payloads probed on 1.5.30, E0 P-6). Pure.
 *
 *  - `normalizeAntigravityHook` reads the body Harnu's script posts, `{"harnuRow": <row id>,
 *    "event": <agy's JSON>}` (`hook-script.ts`), and puts it in the Claude-named fields the bridge
 *    already reads (`session_id`, `tool_name`, `tool_input`, `cwd`). `session_id` is the session's
 *    address (`antigravity:<conversationId>`). The row id rides as `harnuSessionId`, so the router
 *    binds the row on the first hook (the returned-id path, ADR-0028 §2, E1).
 *  - Each event's body has a pinned shape ({@link checkAntigravityShape}, T545 E6). A body that
 *    fails it is not read at all: `agy` ships often and closed source, so a changed payload must not
 *    be half-read into an Inbox row. A gate is then asked in `agy` itself
 *    ({@link antigravityUnreadableReply}), never allowed.
 *  - `toolCall.name` is the tool's name as `agy` matches it (`run_command`); `toolCall.args` its input.
 *  - The fold sees only the event name, so a `Stop` that is not `fullyIdle` is renamed
 *    {@link STOP_NOT_IDLE_EVENT}, which moves no state. The fold keeps no memory: a resumed
 *    conversation that fires a hook twice (E0 P-9) folds to the same state twice.
 *  - `serializeAntigravityDecision` writes plan D-5's replies: Allow is `auto_approve` (the only
 *    reply that grants past `request-review`, E0; it also overrides the operator's own `ask` rules,
 *    A6 check 7), Deny is `deny` with a reason, anything else `{}` (since 1.5.30: `agy`'s own rules).
 *  - `antigravityInjectReply` is the one reply that carries data: Harnu's environment doc at
 *    `SessionStart` (T545 E8).
 */
import type { AdapterEvent } from '../../../shared/agent-adapter'
import type { HookInput, NormalizedHook } from '../../hook-source'
import type { HookDecision } from '../../hook-source'
import { ANTIGRAVITY_DECLARED_HOOK_EVENTS } from './contract/contract'
import { ANTIGRAVITY_PROVIDER_ID } from './provider-id'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The row ids the script lets through (`[A-Za-z0-9-]`). */
const ROW_RE = /^[A-Za-z0-9-]+$/

/** The event a `Stop` that leaves the agent working is reported as. The fold moves nothing for it. */
export const STOP_NOT_IDLE_EVENT = 'StopNotIdle'

export function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/** The vendor's "always prompt the user": the reply to a gate Harnu cannot read (T545 E6). */
export const ANTIGRAVITY_FORCE_ASK = '{"decision":"force_ask"}'

/**
 * The path of the first field of `ev` that fails `event`'s pinned shape (the E0 payloads of 1.5.30),
 * or null. An event outside the six Harnu declares has no pinned shape.
 */
export function checkAntigravityShape(event: string, ev: Record<string, unknown>): string | null {
  if (!ANTIGRAVITY_DECLARED_HOOK_EVENTS.some((h) => h.event === event)) return null
  if (typeof ev.conversationId !== 'string' || !UUID_RE.test(ev.conversationId)) {
    return 'conversationId'
  }
  if (event === 'Stop') return typeof ev.fullyIdle === 'boolean' ? null : 'fullyIdle'
  if (event !== 'PreToolUse' && event !== 'PostToolUse') return null
  const call = objectOf(ev.toolCall)
  if (!call) return 'toolCall'
  if (typeof call.name !== 'string' || call.name === '') return 'toolCall.name'
  return event === 'PreToolUse' && !objectOf(call.args) ? 'toolCall.args' : null
}

/** The reply to a body Harnu could not read: only the gate gets one. */
export function antigravityUnreadableReply(event: string): string | null {
  return event === 'PreToolUse' ? ANTIGRAVITY_FORCE_ASK : null
}

export function normalizeAntigravityHook(
  event: string,
  body: Record<string, unknown>
): NormalizedHook | null {
  const wrapped = 'harnuRow' in body || 'event' in body
  const ev = wrapped ? objectOf(body.event) : body
  if (!ev || checkAntigravityShape(event, ev)) return null
  const id = ev.conversationId
  if (typeof id !== 'string' || !UUID_RE.test(id)) return null
  const out: Record<string, unknown> = { session_id: `${ANTIGRAVITY_PROVIDER_ID}:${id}` }
  const call = objectOf(ev.toolCall)
  if (call && typeof call.name === 'string') out.tool_name = call.name
  const args = objectOf(call?.args)
  if (args) out.tool_input = args
  if (typeof ev.cwd === 'string') out.cwd = ev.cwd
  const row = wrapped && typeof body.harnuRow === 'string' && ROW_RE.test(body.harnuRow)
  const name = event === 'Stop' && ev.fullyIdle !== true ? STOP_NOT_IDLE_EVENT : event
  return {
    sessionId: id,
    event: name,
    ...(event === 'PreToolUse' ? { gate: 'PreToolUse' as const } : {}),
    ...(row ? { harnuSessionId: body.harnuRow as string } : {}),
    body: out
  }
}

const STATE_OF: Record<string, 'idle' | 'working'> = {
  SessionStart: 'working',
  PreInvocation: 'working',
  PreToolUse: 'working',
  Stop: 'idle'
}

export interface AntigravityHookFold {
  fold(input: HookInput): AdapterEvent[]
  forget(nativeId: string): void
}

export function createAntigravityHookFold(): AntigravityHookFold {
  return {
    fold(input) {
      const state = STATE_OF[input.event]
      // PostToolUse, PostInvocation, a Stop that is not idle and any unknown event move nothing.
      return state
        ? [{ ref: { nativeId: input.sessionId }, at: input.ts, type: 'state.changed', state }]
        : []
    },
    forget() {
      // Nothing remembered.
    }
  }
}

/**
 * The reply to `SessionStart` that puts `doc` in the conversation as one system message (T545 E8; the
 * shape E0 pinned as `session-start-inject-steps`). `harnu-hook.sh` accepts exactly this form.
 */
export function antigravityInjectReply(doc: string): string {
  return JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: doc } }] })
}

const DENIED_IN_HARNU = 'Denied in Harnu'

export function serializeAntigravityDecision(
  _gate: 'PreToolUse' | 'PermissionRequest',
  decision: HookDecision | null
): string {
  const d = decision?.permissionDecision
  if (d === 'allow') return JSON.stringify({ decision: 'auto_approve' })
  if (d === 'deny') {
    return JSON.stringify({ decision: 'deny', reason: decision?.reason || DENIED_IN_HARNU })
  }
  return '{}'
}
