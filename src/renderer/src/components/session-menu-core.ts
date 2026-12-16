import type { TaskState } from '../../../preload'
import type { Session } from '../stores/sessions'

/**
 * Inputs the "Restart session" menu item's visibility decision needs.
 * Pure and side-effect-free so it's unit-testable without mounting
 * `SessionMenu.vue` or standing up the full sessions Pinia store.
 */
export interface RestartVisibilityInput {
  isSynthetic: boolean
  isLive: boolean
  taskState: TaskState | undefined
}

/**
 * Whether the "Restart session" menu item should be shown.
 *
 * Synthetic sessions never show it — they have their own Retry/Dismiss
 * recovery pair (see `SessionMenu.vue`'s `entries` computed) since a
 * synthetic has no JSONL on disk to resume from.
 *
 * A real (disk-backed) session shows it when live (kill + respawn in place,
 * the original behavior) OR once it has ended — `taskState` is `'failed'`
 * or `'completed'`. The ended case exists because reselecting an ended
 * session's sidebar row does NOT respawn it on its own: the session's
 * cached `LiveTerminal` is reattached (frozen scrollback), not recreated —
 * only an explicit Restart disposes it and spawns fresh. Any other
 * `taskState` (`'idle'`, `'working'`, `'needs-input'`, `'stopped'`, or
 * `undefined` for a dormant disk session never opened this app run) means
 * there's nothing this action would meaningfully change over just selecting
 * the row, so it stays hidden.
 */
export function shouldShowRestart(input: RestartVisibilityInput): boolean {
  if (input.isSynthetic) return false
  if (input.isLive) return true
  return input.taskState === 'failed' || input.taskState === 'completed'
}

/**
 * Inputs the "does a restart cut work off?" decision needs. Derived from `Session` so a renamed
 * field is a type error here, not a gate that silently stops firing.
 */
export interface SessionBusyInput {
  taskState?: Session['taskState']
  agents?: ReadonlyArray<Pick<NonNullable<Session['agents']>[number], 'status'>>
  /** Background agents no hook has reported as ended: quiet ones too, which `agents` reads as done. */
  backgroundAgents?: ReadonlyArray<string>
}

/**
 * Whether restarting the session would cut off work in flight: its turn is running or waiting on
 * the operator, or one of its subagents (Task-tool agents) is still running. A busy session asks
 * before Restart; every other one restarts at once (T936).
 */
export function isSessionBusy(input: SessionBusyInput): boolean {
  if (input.taskState === 'working' || input.taskState === 'needs-input') return true
  if (input.backgroundAgents?.length) return true
  return input.agents?.some((agent) => agent.status === 'running') === true
}
