/**
 * Claude Code's hooks, in Harnu's words (T545 C4, ADR-0028 §3).
 *
 * The Claude adapter's hook source: one normalized hook POST ({@link HookInput}) in, the
 * {@link AdapterEvent}s it means out. The task-state fold lives here now, because which hook moves
 * which state is Claude's vocabulary (`PermissionRequest`, an `idle_prompt` Notification, a
 * subagent's `agent_id`). It is the same fold as before: {@link TaskStateRegistry} over
 * `reduceTaskState`, so the golden corpus's `task-state.json` and `hook-fanout.json` hold it.
 *
 * Every hook yields one `state.changed`, even when the state did not move: the renderer reads each
 * one as a sign of life. Around it:
 *  - a `StopFailure` is a `provider.error` first, its kind mapped from the bridge's
 *    `FailureReason` (`billing_error` reads `billing`; ADR-0028 §3);
 *  - a `SessionEnd` that is not a `/clear` is a `session.ended { reason: 'completed' }` after it.
 *
 * Pure apart from the fold's own memory, which `forget` drops when the session's process is gone.
 */
import type { AdapterEvent, ProviderErrorKind } from '../../../shared/agent-adapter'
import type { HookInput } from '../../hook-source'
import { TaskStateRegistry } from '../../detect/task-state-registry'

/** `FailureReason` (`hook-state.ts`) to the provider-neutral kind. */
export function providerErrorKindOf(failureReason: string | undefined): ProviderErrorKind {
  switch (failureReason) {
    case 'rate_limit':
    case 'overloaded':
      return failureReason
    case 'billing_error':
      return 'billing'
    default:
      return 'unknown'
  }
}

export interface ClaudeHookFold {
  fold(input: HookInput): AdapterEvent[]
  forget(nativeId: string): void
}

export function createClaudeHookFold(): ClaudeHookFold {
  const registry = new TaskStateRegistry()
  return {
    fold(input) {
      const ref = { nativeId: input.sessionId }
      const at = input.ts
      const out: AdapterEvent[] = []
      if (input.event === 'StopFailure') {
        out.push({
          ref,
          at,
          type: 'provider.error',
          kind: providerErrorKindOf(input.failureReason)
        })
      }
      const state = registry.fold(input.sessionId, {
        hookEventName: input.event,
        matcher: input.matcher,
        sessionId: input.sessionId,
        ...(input.agentId !== undefined ? { agentId: input.agentId } : {})
      })
      out.push({ ref, at, type: 'state.changed', state })
      if (input.event === 'SessionEnd' && input.matcher !== 'clear') {
        out.push({ ref, at, type: 'session.ended', reason: 'completed' })
      }
      return out
    },
    forget(nativeId) {
      registry.prune(nativeId)
    }
  }
}
