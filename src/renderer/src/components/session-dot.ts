import type { TaskState, TranscriptState } from '../../../preload'
import type { Session, SessionStatus } from '../stores/sessions'
import type { CapabilityGates } from '../../../shared/capability-gates'
import { isNeedsInput, type FleetActivity } from '../stores/fleet-state'

/**
 * The single visible sidebar dot for a session (design.md §6 — Session status).
 *
 * Hook-only sticky states (needs-input, failed, completed) and the archived
 * lifecycle flag override the live-activity axis. The working/stuck/idle decision
 * is NO LONGER made here from `status` alone — it comes from the canonical
 * `resolveActivity` (`fleet-state.ts`), the SAME derivation the Fleet board reads,
 * so the two surfaces can never disagree again (the BUG-13 grey-vs-green split).
 * `stuck` is the state that used to have no name: a `working` session gone quiet
 * past the threshold (`resolveActivity` returns it; the old code turned it grey).
 * `needs-input` is the headline — sticky, never auto-relaxed.
 */
export type Dot =
  | 'working'
  | 'stuck'
  | 'needs-input'
  | 'failed'
  | 'completed'
  | 'archived'
  | 'idle'
  | 'no-signal'
  | 'unknown'

/**
 * What the adapter layer says about a session beyond its task state (T545 C5, ADR-0028 §3 and §5).
 * `no-signal` is the router's verdict that the event channel missed its deadline; `unknown` is the
 * adapter saying it cannot know. Either one means Harnu has no confident state to paint.
 */
export type SessionSignal = 'no-signal' | 'unknown'

/** The flags main streams (`adapter:signal`), as one signal. No signal wins: it holds over any state. */
export function signalOf(
  flags: { noSignal?: boolean; unknown?: boolean } | undefined
): SessionSignal | undefined {
  if (flags?.noSignal) return 'no-signal'
  if (flags?.unknown) return 'unknown'
  return undefined
}

/** What a session's row shows in its glyph slot: a cloud, a moon (parked), or its dot. */
export type RowGlyph = Dot | 'cloud' | 'parked'

/** The slice of the sessions store {@link rowGlyph} reads. */
export interface RowGlyphSource {
  isArchived(sessionId: string): boolean
  activityOf(s: Session, nowMs: number): FleetActivity
  nowTick: number
  /** The adapter layer's signal for a session, if any (T545 C5). */
  sessionSignal?(sessionId: string): SessionSignal | undefined
  /** The gates of the session's client (T545 D2). Absent: today's rule. */
  gatesOf?(s: Session): CapabilityGates
}

/**
 * The one decision behind a session's glyph, read by its sidebar row and by its tab so the two never disagree. A
 * session with no local transcript shows the cloud and a parked one the moon, before any dot: a parked session runs
 * nothing, whatever task state it had when it was parked. Then archive, then {@link dotFor}.
 */
export function rowGlyph(s: Session, store: RowGlyphSource): RowGlyph {
  const gates = store.gatesOf?.(s)
  // T545 D2: the cloud is Claude's "no local transcript". Another client's `resumable` comes from its
  // own listing (a Copilot session with no prompt yet), so its row falls through to the dot.
  if (!s.resumable && (gates === undefined || gates.taskStateAfterRestart.on)) return 'cloud'
  if (s.hibernated) return 'parked'
  // Archive is an explicit user state that overrides the activity/hook heuristic.
  if (store.isArchived(s.sessionId)) return 'archived'
  return dotFor(
    s.taskState,
    s.status,
    store.activityOf(s, store.nowTick),
    s.transcriptState,
    store.sessionSignal?.(s.sessionId),
    gates
  )
}

/**
 * The glyph of a folder terminal (T544): the dashed `unknown` ring while it is Unmanaged (a CLI Harnu
 * has no adapter for runs there and the setting is on), else none, which keeps today's terminal
 * icon. Under ADR-0028 §8 an unmanaged CLI's state is never shown as idle or any other confident
 * guess. Reads only {@link unmanagedClientOf}, so it needs no fake adapter signal.
 */
export function terminalGlyph(
  s: Pick<Session, 'sessionId'>,
  store: { unmanagedClientOf(id: string): string | undefined }
): 'unknown' | null {
  return store.unmanagedClientOf(s.sessionId) !== undefined ? 'unknown' : null
}

/**
 * Project the (taskState, transcriptState, status, resolved activity) tuple onto
 * one dot. The caller resolves `activity` via `resolveActivity(...)` so the dot
 * and the board agree by construction. Terminal / lifecycle states win first;
 * then the activity axis paints working / stuck / idle. `needs-input` comes from
 * the canonical {@link isNeedsInput} so a session blocked on an
 * `AskUserQuestion`/`ExitPlanMode` — read from its transcript, no hook needed —
 * still shows the amber dot (T91).
 *
 * T545 C5: a `signal` (no signal, unknown) comes right after the two states that need the
 * operator and are proven without the event channel (needs-input read from the transcript, a
 * failure Harnu itself recorded). It beats every state the activity axis would paint, so a session
 * Harnu cannot hear never reads as idle, working or stuck, and an `unknown` never reads as one of
 * them either (ADR-0028 §8: never a confident wrong answer).
 */
export function dotFor(
  taskState: TaskState | undefined,
  status: SessionStatus,
  activity: FleetActivity,
  transcriptState?: TranscriptState,
  signal?: SessionSignal,
  gates?: CapabilityGates
): Dot {
  if (isNeedsInput({ taskState, transcriptState })) return 'needs-input'
  if (taskState === 'failed') return 'failed'
  if (signal) return signal
  if (taskState === 'completed') return 'completed'
  if (status === 'archived') return 'archived'
  // T545 D2: with no transcript to read and no live state yet, the activity axis is a guess.
  if (gates && !gates.taskStateAfterRestart.on && taskState === undefined) return 'unknown'
  if (activity === 'stuck') return 'stuck'
  if (activity === 'working') return 'working'
  return 'idle'
}
