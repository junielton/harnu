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
import type { HookDecision } from '../../hook-source'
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
  // T545 D7 (live check D-11): the recipient reading its own message. `--allow-tool` grants the call,
  // but Copilot still asks `permissionRequest` with a body that cannot be told apart, and a
  // `preToolUse` allow does not grant an MCP call. So the adapter PROPOSES its own allow, reported as
  // an event the fold moves no state for. The bridge uses it only for a session Harnu launched with
  // the recipient credential, in active mode; otherwise this stays an ordinary gated request.
  const answer =
    event === 'permissionRequest' && body.toolName === COPILOT_MESSAGE_READ_PERMISSION
      ? {
          event: MESSAGE_READ_EVENT,
          gate: 'PermissionRequest' as const,
          decision: { permissionDecision: 'allow' as const, by: 'harnu-message-read' }
        }
      : undefined
  // T545 stp-18: an MCP call is approved at `permissionRequest`, never at `preToolUse`.
  const mcp = isCopilotMcpTool(event, body.toolName)
  return {
    sessionId,
    event,
    ...(gate ? { gate } : {}),
    body: out,
    ...(answer ? { answer } : {}),
    ...(mcp ? { approvalGate: 'PermissionRequest' as const } : {})
  }
}

/**
 * Whether a hook's raw `toolName` is an MCP tool. A4 ("Tool names differ between the two approval
 * events"): an MCP tool is `<server>/<tool>` in `permissionRequest` and `<server>-<tool>` in
 * `preToolUse`; built-in tools are single words (`bash`, `view`, `web_fetch`). The slash is the sure
 * sign. The dash is the only sign `preToolUse` carries; no list of every built-in name exists, so a
 * built-in with a dash would be read as MCP. That errs safe: its `preToolUse` then answers `{}` and,
 * with no slash in its `permissionRequest`, Copilot's own prompt asks. It never grants a call.
 * A4 check 11 and the D-11 live check: a `preToolUse` allow does not grant an MCP call, and
 * `permissionRequest` still fires for it (A4: even under `--yolo`).
 */
export function isCopilotMcpTool(event: string, toolName: unknown): boolean {
  if (typeof toolName !== 'string') return false
  if (event === 'permissionRequest') return toolName.includes('/')
  if (event === 'preToolUse') return toolName.includes('-')
  return false
}

/** How `permissionRequest` names Harnu's `message_read` (`<server>/<tool>`, live 1.0.124). */
export const COPILOT_MESSAGE_READ_PERMISSION = 'harnu/message_read'

/** The event a granted message read is reported as; the fold knows no state for it. */
export const MESSAGE_READ_EVENT = 'harnuMessageRead'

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
