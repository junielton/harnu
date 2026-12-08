/**
 * Automations P2 S-1 — the mission watch rules (spec `docs/specs/2026-12-04-automations-p2-missions`,
 * "Design › The findings"; PRD `docs/prds/automations.md` §5.6).
 *
 * Given one mission record, its derived step states, the live state of its linked sessions, the probes
 * of its linked worktrees and `now`, {@link watchMission} returns what Harnu should say about it:
 *
 * - **stalled** — a `running` step with no blocker that explains the wait (see {@link silencesStall}, on
 *   the step or the mission) whose judged sessions are all quiet (none `working`, `needs-input`,
 *   `hibernated`, `inflight` or holding an Approval Inbox row) and whose newest sign of life is over
 *   {@link WATCH_STALL_MS} old. A step with no `session` link is judged by the leader's session. Such a
 *   blocker already says why the step waits.
 * - **parked** — a step that is not `done`, whose `worktree` link has commits past its base and a clean
 *   tree, that has no `pr` link, and whose linked sessions are none `working` or `inflight`.
 *
 * Each finding carries a KEY that is the same on every pass while nothing changes, and new when
 * something does: the stall key embeds the newest activity time, the parked key the head SHA. The
 * observer (S-2) says a finding once per key.
 *
 * Pure: it reads no file, runs no process and has no clock of its own. Tests import it with nothing
 * mocked.
 */

import type { MissionChildState } from '../mcp/fleet-snapshot'
import type { BlockerV4, MissionV4, StepState, StepV4 } from './model'
import { activeBlockers } from './state'

/** A step is stalled once its newest sign of life is OVER this old (60 minutes). */
export const WATCH_STALL_MS = 60 * 60 * 1000

/** What a probe of one linked worktree found. The observer (S-2) builds these; this module reads them. */
export interface WorktreeProbe {
  /** The `ref` of the step's `worktree` link this probe answers (its path). */
  ref: string
  /** `git rev-parse HEAD`. */
  head: string
  /** Commits on `HEAD` past its merge base with the repo's default branch. */
  commitsPastBase: number
  /** True when `git status --porcelain` printed nothing. */
  clean: boolean
}

export interface WatchInput {
  mission: MissionV4
  /** The derived state of each step, by step id. A step missing here is not judged. */
  stepStates: Readonly<Record<string, StepState>>
  /**
   * The steps that carry an active blocker that explains the wait (the `blockers` of their derived
   * state, filtered by {@link silencesStall}). Such a step is not stalled: the blocker already says what
   * it waits for.
   */
  blockedStepIds?: readonly string[]
  /** The live state of the mission's linked sessions (the mission fleet projection), any order. */
  sessions: readonly MissionChildState[]
  /** Probes of the linked worktrees, any order. A worktree with no probe (gone, not probed) is skipped. */
  worktrees: readonly WorktreeProbe[]
  /** Epoch ms. */
  now: number
}

export interface StalledFinding {
  kind: 'stalled'
  missionId: string
  stepId: string
  /** `<missionId>/<stepId>:stalled@<since>`. */
  key: string
  /** ISO time of the newest sign of life the rule read. */
  since: string
  /** The sessions the step was judged by. */
  sessionIds: string[]
}

export interface ParkedFinding {
  kind: 'parked'
  missionId: string
  stepId: string
  /** `<missionId>/<stepId>:no-pr@<head>`. */
  key: string
  /** The worktree link `ref` that holds the unpushed-to-PR work. */
  worktree: string
  head: string
  commitsPastBase: number
}

export type WatchFinding = StalledFinding | ParkedFinding

/** The open leader of the mission, if any. */
function leaderOf(mission: MissionV4): string | undefined {
  return mission.sessions.find((s) => s.role === 'leads' && s.to === null)?.id
}

function linkRefs(step: StepV4, kind: 'session' | 'worktree' | 'pr'): string[] {
  return [...new Set(step.links.filter((l) => l.kind === kind).map((l) => l.ref))]
}

/**
 * True when an active blocker explains why a step is quiet: the operator owns it (the waiting list shows
 * it) or a fact will clear it (`clearsWhen`). An agent-owned blocker with neither is invisible to the
 * operator, so a step that raised one and went quiet must still read as stalled.
 */
export function silencesStall(b: BlockerV4): boolean {
  return b.owner === 'operator' || b.clearsWhen !== undefined
}

/** True when the session is doing something, or is waiting for a reason the operator already sees. */
function isBusyForStall(s: MissionChildState): boolean {
  return (
    s.taskState === 'working' ||
    s.taskState === 'needs-input' ||
    s.hibernated === true ||
    s.inflight === true ||
    s.pendingApprovals > 0
  )
}

function isWorking(s: MissionChildState): boolean {
  return s.taskState === 'working' || s.inflight === true
}

/** The later of `lastTransitionAt` and `modified` across the sessions, as epoch ms; null when none parses. */
function newestActivity(sessions: readonly MissionChildState[]): number | null {
  let best: number | null = null
  for (const s of sessions) {
    for (const stamp of [s.lastTransitionAt, s.modified]) {
      const t = Date.parse(stamp ?? '')
      if (Number.isFinite(t) && (best === null || t > best)) best = t
    }
  }
  return best
}

function stalledFinding(
  input: WatchInput,
  step: StepV4,
  byId: ReadonlyMap<string, MissionChildState>
): StalledFinding | null {
  if (input.stepStates[step.id] !== 'running') return null
  if (input.blockedStepIds?.includes(step.id)) return null
  // A mission-level blocker's `clearsWhen` is ignored, as in the waiting list: a fact belongs to a step.
  if (activeBlockers(input.mission.blockers ?? [], {}).some(silencesStall)) return null
  const linked = linkRefs(step, 'session')
  const leader = leaderOf(input.mission)
  const judgedIds = linked.length > 0 ? linked : leader !== undefined ? [leader] : []
  if (judgedIds.length === 0) return null
  // Only rows the fleet knows carry evidence; an unknown id says nothing either way.
  const judged = judgedIds.flatMap((id) => {
    const row = byId.get(id)
    return row && row.known ? [row] : []
  })
  if (judged.length === 0) return null
  if (judged.some(isBusyForStall)) return null
  const newest = newestActivity(judged)
  if (newest === null) return null
  if (input.now - newest <= WATCH_STALL_MS) return null
  const since = new Date(newest).toISOString()
  return {
    kind: 'stalled',
    missionId: input.mission.id,
    stepId: step.id,
    key: `${input.mission.id}/${step.id}:stalled@${since}`,
    since,
    sessionIds: judged.map((s) => s.sessionId)
  }
}

function parkedFinding(
  input: WatchInput,
  step: StepV4,
  byId: ReadonlyMap<string, MissionChildState>,
  probes: ReadonlyMap<string, WorktreeProbe>
): ParkedFinding | null {
  const state = input.stepStates[step.id]
  if (state === undefined || state === 'done') return null
  if (linkRefs(step, 'pr').length > 0) return null
  const someoneWorking = linkRefs(step, 'session').some((id) => {
    const row = byId.get(id)
    return row !== undefined && isWorking(row)
  })
  if (someoneWorking) return null
  for (const ref of linkRefs(step, 'worktree')) {
    const probe = probes.get(ref)
    if (!probe || !probe.clean || probe.commitsPastBase < 1 || probe.head === '') continue
    return {
      kind: 'parked',
      missionId: input.mission.id,
      stepId: step.id,
      key: `${input.mission.id}/${step.id}:no-pr@${probe.head}`,
      worktree: ref,
      head: probe.head,
      commitsPastBase: probe.commitsPastBase
    }
  }
  return null
}

/**
 * The findings for one mission, in plan order; on one step the parked finding comes first (it names
 * the action). A closed mission has none.
 */
export function watchMission(input: WatchInput): WatchFinding[] {
  if (input.mission.status !== 'open') return []
  const byId = new Map(input.sessions.map((s) => [s.sessionId, s]))
  const probes = new Map(input.worktrees.map((w) => [w.ref, w]))
  const out: WatchFinding[] = []
  for (const step of input.mission.steps) {
    const parked = parkedFinding(input, step, byId, probes)
    if (parked) out.push(parked)
    const stalled = stalledFinding(input, step, byId)
    if (stalled) out.push(stalled)
  }
  return out
}
