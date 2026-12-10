/**
 * Copilot CLI's hooks in Harnu's words (T545 D1, A4 study "Also observed"). Pure.
 *
 *  - `normalizeCopilotHook` turns a hook body into the Claude-named fields the bridge already reads
 *    (`session_id`, `tool_name`, `tool_input`, `cwd`), so `parseHookRequest` and the Approval Inbox
 *    work unchanged. `session_id` is the session's address (`copilot:<uuid>`), the key the Inbox and
 *    the router's `session.ended` cancel share.
 *  - An MCP tool is `<server>-<tool>` in `preToolUse` and `<server>/<tool>` in `permissionRequest`;
 *    both normalize to the dash form, the form `--available-tools` takes.
 *  - The fold maps each event to a state. It keeps no memory: every event names its own state.
 *  - `serializeCopilotDecision` writes the reply Copilot reads: `permissionDecision` for
 *    `preToolUse`, `behavior` for `permissionRequest`, `{}` for no decision (Copilot then asks in its
 *    own UI). Who decided never reaches the wire.
 */
import type { AdapterEvent } from '../../../shared/agent-adapter'
import type { HookInput, NormalizedHook } from '../../hook-source'
import type { HookDecision } from '../../responder-dispatch'
import { COPILOT_PROVIDER_ID } from './provider-id'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const GATES: Record<string, NormalizedHook['gate']> = {
  preToolUse: 'PreToolUse',
  permissionRequest: 'PermissionRequest'
}

/** `server/tool` → `server-tool`; any other name unchanged. */
export function normalizeMcpToolName(name: string): string {
  return name.replace(/\//g, '-')
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return undefined
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function normalizeCopilotHook(
  event: string,
  body: Record<string, unknown>
): NormalizedHook | null {
  const sessionId = body.sessionId
  if (typeof sessionId !== 'string' || !UUID_RE.test(sessionId)) return null
  const out: Record<string, unknown> = { session_id: `${COPILOT_PROVIDER_ID}:${sessionId}` }
  if (typeof body.toolName === 'string') out.tool_name = normalizeMcpToolName(body.toolName)
  const input = objectOf(event === 'permissionRequest' ? body.toolInput : body.toolArgs)
  if (input) out.tool_input = input
  if (typeof body.cwd === 'string') out.cwd = body.cwd
  if (typeof body.prompt === 'string') out.prompt = body.prompt
  const gate = GATES[event]
  return { sessionId, event, ...(gate ? { gate } : {}), body: out }
}

const STATE_OF: Record<string, 'idle' | 'working' | 'needs-input'> = {
  sessionStart: 'idle',
  userPromptSubmitted: 'working',
  preToolUse: 'working',
  postToolUse: 'working',
  permissionRequest: 'needs-input',
  agentStop: 'idle'
}

export interface CopilotHookFold {
  fold(input: HookInput): AdapterEvent[]
  forget(nativeId: string): void
}

export function createCopilotHookFold(): CopilotHookFold {
  return {
    fold(input) {
      const ref = { nativeId: input.sessionId }
      const at = input.ts
      if (input.event === 'sessionEnd')
        return [{ ref, at, type: 'session.ended', reason: 'completed' }]
      const state = STATE_OF[input.event]
      // An event this version does not know moves nothing (tolerant reader).
      return state ? [{ ref, at, type: 'state.changed', state }] : []
    },
    forget() {
      // Nothing remembered.
    }
  }
}

const DENIED_IN_HARNU = 'Denied in Harnu'

export function serializeCopilotDecision(
  gate: 'PreToolUse' | 'PermissionRequest',
  decision: HookDecision | null
): string {
  const d = decision?.permissionDecision
  if (d !== 'allow' && d !== 'deny') return '{}'
  // Copilot prints the reason beside the denied call; without one it says "No reason provided".
  const reason = decision?.reason || (d === 'deny' ? DENIED_IN_HARNU : undefined)
  if (gate === 'PreToolUse') {
    return JSON.stringify({
      permissionDecision: d,
      ...(reason ? { permissionDecisionReason: reason } : {})
    })
  }
  return JSON.stringify({
    behavior: d,
    ...(d === 'deny' && reason ? { message: reason } : {})
  })
}
