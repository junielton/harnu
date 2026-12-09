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

/** An adapter that reads the hook bridge. Its fold is synchronous and pure over its own memory. */
export interface HookSource {
  /** Translate one hook into the events it means. Never throws. */
  foldHook(input: HookInput): AdapterEvent[]
  /** Drop what the fold remembers for a native id (its process is gone). */
  forgetHook(nativeId: string): void
}

export function isHookSource(x: unknown): x is HookSource {
  return (
    typeof (x as Partial<HookSource> | null)?.foldHook === 'function' &&
    typeof (x as Partial<HookSource> | null)?.forgetHook === 'function'
  )
}
