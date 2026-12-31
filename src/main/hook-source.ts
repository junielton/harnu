/**
 * What a hook-shaped adapter reads from Harnu's hook bridge (T545 C4, ADR-0028 §3).
 *
 * The bridge (`hook-bridge.ts`) is a loopback server every hook-shaped CLI posts to: Claude Code
 * today, Copilot and Antigravity later. It normalizes a POST into a {@link HookInput} and the
 * adapter of the CLI that posted it turns that into {@link AdapterEvent}s, in Harnu's words. The
 * event names in a `HookInput` are the CLI's own; only its adapter interprets them.
 *
 * Kept out of `src/shared/agent-adapter.ts` because it is an optional source an adapter may have,
 * not part of the interface every adapter implements. Types only.
 */
import type { AdapterEvent } from '../shared/agent-adapter'

/**
 * T545 F6: the largest call a guard hook may send. It holds a whole patch, so it is far above the other
 * hooks' limit; a hook script says itself that a call is larger, since the bridge just hangs up.
 */
export const TOOL_GUARD_MAX_BYTES = 8 << 20

/**
 * An answer to a gate hook, in Harnu's words; an adapter's `serializeDecision` writes it in its CLI's
 * shape. There is no resolver chain (main removed the native interceptor); the producers are an
 * adapter's own answer (T545 D7) and the operator's Allow or Deny on a Copilot or Antigravity gate in
 * the Approval Inbox (`provider-approvals.ts`, T545 stp-18). Claude Code's `/hook` gets neither.
 */
export interface HookDecision {
  /** allow/deny/ask for PreToolUse/PermissionRequest. */
  permissionDecision?: 'allow' | 'deny' | 'ask'
  reason?: string
  /** Injected context (UserPromptSubmit). */
  additionalContext?: string
  /** Rewritten tool input (generic). */
  updatedInput?: Record<string, unknown>
  /** Rewritten displayed text (generic). */
  displayContent?: string
  /** Who decided (for audit). Never serialized to the wire. */
  by: string
}

/** One hook POST, as the bridge normalized it. */
export interface HookInput {
  /** The CLI's own session id (`session_id`): the native id. */
  sessionId: string
  /** The CLI's event name (`hook_event_name`, from the URL). */
  event: string
  /** The URL tag, else the body's `reason` (SessionEnd) or `source` (SessionStart). */
  matcher?: string
  /** Set when a subagent's own tool call fired the hook. */
  agentId?: string
  /** The bridge's classification of a failed turn (`classifyFailure`), when the event is one. */
  failureReason?: string
  /** Epoch ms: when the bridge received it. */
  ts: number
}

/**
 * A hook body put in the bridge's words (T545 D1): `body` carries Claude's field names
 * (`session_id`, `tool_name`, `tool_input`, `cwd`), so the responder chain and the Approval Inbox
 * read it unchanged. `session_id` is the session's address; `sessionId` is the native id.
 */
export interface NormalizedHook {
  sessionId: string
  /** The CLI's own event name. */
  event: string
  /** Set for an event Harnu may decide: the responder's name for that gate. */
  gate?: 'PreToolUse' | 'PermissionRequest'
  /**
   * T545 E1: Harnu's row id, when the hook carried it (a client that returns its own id reads it from
   * the environment Harnu set at spawn). The router binds the row to `sessionId` with it, exactly.
   */
  harnuSessionId?: string
  body: Record<string, unknown>
  /**
   * A reply the adapter proposes without asking any resolver: no Inbox row, no shadow entry, reported
   * as `event` instead. Only for a call Harnu itself made safe (T545 D7: a session reading its own
   * message); the bridge uses it only when `ownAnswerAllowed` says so, and otherwise handles the hook
   * as the ordinary event above (a gate then goes to the Approval Inbox).
   */
  answer?: { event: string; gate: 'PreToolUse' | 'PermissionRequest'; decision: HookDecision }
  /**
   * T545 stp-18: the gate at which this tool call waits for the operator in the Approval Inbox.
   * Absent means `PreToolUse`. Copilot CLI sets `PermissionRequest` for an MCP tool, on both events:
   * its `preToolUse` allow does not grant an MCP call, so holding it there would ask twice. Any other
   * gate of the same call answers no decision.
   */
  approvalGate?: 'PreToolUse' | 'PermissionRequest'
}

/** An adapter that reads the hook bridge. Its fold is synchronous and pure over its own memory. */
export interface HookSource {
  /**
   * T545 E8: this client's hook reads Harnu's reply proof as a keyed hash of its nonce
   * (`shared/agent-reply-proof.ts`). Absent: it reads the nonce back (Copilot's).
   */
  readonly keyedReplyProof?: true
  /** Translate one hook into the events it means. Never throws. */
  foldHook(input: HookInput): AdapterEvent[]
  /** Drop what the fold remembers for a native id (its process is gone). */
  forgetHook(nativeId: string): void
  /**
   * A CLI that posts to the bridge's provider route (`/agent/<provider>/…`) names its fields its
   * own way and reads a different reply: these two translate. Claude Code posts to `/hook` and has
   * neither. Null: not a body Harnu can attribute to a session.
   */
  normalizeHook?(event: string, body: Record<string, unknown>): NormalizedHook | null
  /**
   * T545 E6: the reply to a POST `normalizeHook` returned null for, or null for `{}`. A client whose
   * `{}` lets a gated call run names the reply that asks its own user instead. Never an allow.
   */
  unreadableReply?(event: string): string | null
  /** The reply to a hook that is not a gate, when it carries data (T545 E8). Null: answer `{}`. */
  replyTo?(n: NormalizedHook): string | null
  /** The reply the CLI reads for a gate's decision; `{}` for none. Never throws. */
  serializeDecision?(
    gate: 'PreToolUse' | 'PermissionRequest',
    decision: HookDecision | null
  ): string
}

export function isHookSource(x: unknown): x is HookSource {
  return (
    typeof (x as Partial<HookSource> | null)?.foldHook === 'function' &&
    typeof (x as Partial<HookSource> | null)?.forgetHook === 'function'
  )
}

/**
 * T545 F6: an adapter whose hook only asks whether an orchestrator session may make a tool call. It is
 * no {@link HookSource}: it tells no state and nobody is asked.
 */
export interface ToolGuardSource {
  /**
   * The reply to one POST, or null for an event the adapter does not read. `armedFolderOf` says where a
   * session (`provider:nativeId`) was armed, null when it is not. A rejection is answered with an error,
   * on which the hook denies.
   */
  answerGuardHook(
    event: string,
    body: Record<string, unknown>,
    armedFolderOf: (address: string) => Promise<string | null>
  ): Promise<string | null>
}

export const isToolGuardSource = (x: unknown): x is ToolGuardSource =>
  typeof (x as Partial<ToolGuardSource> | null)?.answerGuardHook === 'function'
