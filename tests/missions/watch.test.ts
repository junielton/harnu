/**
 * Automations P2 S-1 — the mission watch rules (stalled, parked) and their keys.
 * Pure module: every input, `now` included, is built here.
 */
import { describe, it, expect } from 'vitest'
import type { MissionChildState } from '../../src/main/mcp/fleet-snapshot'
import type { MissionV4, StepState, StepV4 } from '../../src/main/missions/model'
import {
  WATCH_STALL_MS,
  silencesStall,
  watchMission,
  type WatchInput,
  type WorktreeProbe
} from '../../src/main/missions/watch'

const MIN = 60 * 1000
const NOW = Date.parse('2026-12-06T12:00:00.000Z')
const ago = (ms: number): string => new Date(NOW - ms).toISOString()

const LEADER = '11111111-1111-4111-8111-111111111111'
const WORKER = '22222222-2222-4222-8222-222222222222'
const OTHER = '33333333-3333-4333-8333-333333333333'
const WT = '/work/example-web/.claude/worktrees/importer'

function step(over: Partial<StepV4> = {}): StepV4 {
  return { id: 'stp-1', title: 'Ship the importer', acs: [], links: [], blockers: [], ...over }
}

function mission(steps: StepV4[], over: Partial<MissionV4> = {}): MissionV4 {
  return {
    schemaVersion: 4,
    id: 'mnt-0a1b2c3d',
    title: 'Notes search',
    doneWhen: 'Search finds every note',
    status: 'open',
    milestones: [],
    steps,
    sessions: [{ id: LEADER, role: 'leads', from: ago(600 * MIN), to: null }],
    links: [],
    blockers: [],
    ...over
  }
}

function child(sessionId: string, over: Partial<MissionChildState> = {}): MissionChildState {
  return {
    sessionId,
    known: true,
    status: 'idle',
    taskState: 'idle',
    modified: ago(61 * MIN),
    lastTransitionAt: ago(90 * MIN),
    pendingApprovals: 0,
    ...over
  }
}

function probe(over: Partial<WorktreeProbe> = {}): WorktreeProbe {
  return { ref: WT, head: 'a1b2c3d4e5f6', commitsPastBase: 3, clean: true, ...over }
}

function input(over: Partial<WatchInput> = {}): WatchInput {
  return {
    mission: mission([step({ links: [{ kind: 'session', ref: WORKER }] })]),
    stepStates: { 'stp-1': 'running' },
    sessions: [child(WORKER)],
    worktrees: [],
    now: NOW,
    ...over
  }
}

const kinds = (i: WatchInput): string[] => watchMission(i).map((f) => f.kind)

describe('stalled', () => {
  it('a running step whose linked sessions are all quiet for 61 minutes is stalled', () => {
    const findings = watchMission(input())
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      kind: 'stalled',
      missionId: 'mnt-0a1b2c3d',
      stepId: 'stp-1',
      since: ago(61 * MIN),
      sessionIds: [WORKER]
    })
  })

  it('59 minutes of quiet is not a stall', () => {
    expect(kinds(input({ sessions: [child(WORKER, { modified: ago(59 * MIN) })] }))).toEqual([])
  })

  it('exactly the threshold is not a stall; one millisecond over is', () => {
    expect(kinds(input({ sessions: [child(WORKER, { modified: ago(WATCH_STALL_MS) })] }))).toEqual(
      []
    )
    expect(
      kinds(input({ sessions: [child(WORKER, { modified: ago(WATCH_STALL_MS + 1) })] }))
    ).toEqual(['stalled'])
  })

  it('the later of lastTransitionAt and modified counts', () => {
    const s = child(WORKER, { modified: ago(120 * MIN), lastTransitionAt: ago(30 * MIN) })
    expect(kinds(input({ sessions: [s] }))).toEqual([])
  })

  it.each<[string, Partial<MissionChildState>]>([
    ['working', { taskState: 'working' }],
    ['hibernated', { hibernated: true, taskState: undefined }],
    ['inflight', { inflight: true }],
    ['holding an approval', { pendingApprovals: 1 }],
    ['waiting on a question', { taskState: 'needs-input' }]
  ])('one %s session makes it not stalled', (_label, over) => {
    const m = mission([
      step({
        links: [
          { kind: 'session', ref: WORKER },
          { kind: 'session', ref: OTHER }
        ]
      })
    ])
    expect(kinds(input({ mission: m, sessions: [child(WORKER), child(OTHER, over)] }))).toEqual([])
  })

  it('a running step with an active blocker is not stalled: the blocker already says why', () => {
    expect(kinds(input({ blockedStepIds: ['stp-1'] }))).toEqual([])
    expect(kinds(input({ blockedStepIds: ['stp-2'] }))).toEqual(['stalled'])
  })

  it('a mission-level blocker stops every stalled finding', () => {
    const blocker = {
      id: 'blk-1',
      reason: 'Set the corpus folder before the next run',
      owner: 'operator' as const
    }
    const base = input()
    expect(kinds({ ...base, mission: { ...base.mission, blockers: [blocker] } })).toEqual([])
  })

  it('an agent-owned mission blocker does not hide a stall: the operator never sees it', () => {
    const blocker = {
      id: 'blk-1',
      reason: 'Waiting for the importer fixtures to land',
      owner: 'agent' as const
    }
    const base = input()
    expect(kinds({ ...base, mission: { ...base.mission, blockers: [blocker] } })).toEqual([
      'stalled'
    ])
  })

  it('an agent-owned blocker with a clearsWhen still hides the stall: a fact will clear it', () => {
    const blocker = {
      id: 'blk-1',
      reason: 'Waiting for the parent pull request to merge',
      owner: 'agent' as const,
      clearsWhen: 'pr-merged' as const
    }
    const base = input()
    expect(kinds({ ...base, mission: { ...base.mission, blockers: [blocker] } })).toEqual([])
  })

  it('silencesStall: only an operator-owned blocker or one with a clearsWhen explains a quiet step', () => {
    expect(silencesStall({ id: 'blk-1', reason: 'r', owner: 'operator' })).toBe(true)
    expect(
      silencesStall({ id: 'blk-1', reason: 'r', owner: 'agent', clearsWhen: 'ci-green' })
    ).toBe(true)
    expect(silencesStall({ id: 'blk-1', reason: 'r', owner: 'agent' })).toBe(false)
  })

  it('a blocker does not hide a parked step: its commits still need a pull request', () => {
    const m = mission([
      step({
        links: [
          { kind: 'session', ref: WORKER },
          { kind: 'worktree', ref: WT }
        ]
      })
    ])
    expect(kinds(input({ mission: m, worktrees: [probe()], blockedStepIds: ['stp-1'] }))).toEqual([
      'parked'
    ])
  })

  it('only a running step can stall', () => {
    for (const state of ['todo', 'waiting-review', 'done'] as StepState[]) {
      expect(kinds(input({ stepStates: { 'stp-1': state } }))).toEqual([])
    }
  })

  it('a step with no session link is judged by the leader', () => {
    const m = mission([step()])
    expect(watchMission(input({ mission: m, sessions: [child(LEADER)] }))[0]).toMatchObject({
      kind: 'stalled',
      sessionIds: [LEADER]
    })
    expect(
      kinds(input({ mission: m, sessions: [child(LEADER, { taskState: 'working' })] }))
    ).toEqual([])
  })

  it('a session the fleet does not know, or no leader at all, gives no finding', () => {
    expect(
      kinds(input({ sessions: [{ sessionId: WORKER, known: false, pendingApprovals: 0 }] }))
    ).toEqual([])
    const leaderless = mission([step()], { sessions: [] })
    expect(kinds(input({ mission: leaderless, sessions: [] }))).toEqual([])
  })

  it('a closed mission has no findings', () => {
    const closed = mission([step({ links: [{ kind: 'session', ref: WORKER }] })], {
      status: 'closed'
    })
    expect(kinds(input({ mission: closed }))).toEqual([])
  })
})

describe('parked', () => {
  const parkedStep = (extra: StepV4['links'] = []): StepV4 =>
    step({
      links: [{ kind: 'worktree', ref: WT }, { kind: 'session', ref: WORKER }, ...extra]
    })
  const parkedInput = (over: Partial<WatchInput> = {}): WatchInput =>
    input({
      mission: mission([parkedStep()]),
      stepStates: { 'stp-1': 'running' },
      sessions: [child(WORKER, { modified: ago(5 * MIN) })],
      worktrees: [probe()],
      ...over
    })

  it('commits past base, a clean tree, no pr link and nobody working is parked', () => {
    const findings = watchMission(parkedInput())
    expect(findings).toEqual([
      {
        kind: 'parked',
        missionId: 'mnt-0a1b2c3d',
        stepId: 'stp-1',
        key: 'mnt-0a1b2c3d/stp-1:no-pr@a1b2c3d4e5f6',
        worktree: WT,
        head: 'a1b2c3d4e5f6',
        commitsPastBase: 3
      }
    ])
  })

  it('a dirty tree makes it not parked', () => {
    expect(kinds(parkedInput({ worktrees: [probe({ clean: false })] }))).toEqual([])
  })

  it('a pr link makes it not parked', () => {
    const m = mission([parkedStep([{ kind: 'pr', ref: '48' }])])
    expect(kinds(parkedInput({ mission: m }))).toEqual([])
  })

  it('a working or inflight session makes it not parked', () => {
    expect(kinds(parkedInput({ sessions: [child(WORKER, { taskState: 'working' })] }))).toEqual([])
    expect(kinds(parkedInput({ sessions: [child(WORKER, { inflight: true })] }))).toEqual([])
  })

  it('no commit past base, or no probe, makes it not parked', () => {
    expect(kinds(parkedInput({ worktrees: [probe({ commitsPastBase: 0 })] }))).toEqual([])
    expect(kinds(parkedInput({ worktrees: [] }))).toEqual([])
  })

  it('a done step is never parked; a waiting-review one can be', () => {
    expect(kinds(parkedInput({ stepStates: { 'stp-1': 'done' } }))).toEqual([])
    expect(kinds(parkedInput({ stepStates: { 'stp-1': 'waiting-review' } }))).toEqual(['parked'])
  })

  it('a step both stalled and parked lists parked first', () => {
    expect(kinds(parkedInput({ sessions: [child(WORKER)] }))).toEqual(['parked', 'stalled'])
  })
})

describe('keys', () => {
  it('the same situation gives the same key on every pass', () => {
    const stalled = input()
    const parked = input({
      mission: mission([
        step({
          links: [
            { kind: 'worktree', ref: WT },
            { kind: 'session', ref: WORKER }
          ]
        })
      ]),
      worktrees: [probe()]
    })
    const first = watchMission(parked).map((f) => f.key)
    expect(first).toEqual([
      'mnt-0a1b2c3d/stp-1:no-pr@a1b2c3d4e5f6',
      `mnt-0a1b2c3d/stp-1:stalled@${ago(61 * MIN)}`
    ])
    for (const later of [NOW + 5 * MIN, NOW + 60 * MIN, NOW + 24 * 60 * MIN]) {
      expect(watchMission({ ...parked, now: later }).map((f) => f.key)).toEqual(first)
    }
    expect(watchMission(stalled)[0].key).toBe(watchMission({ ...stalled, now: NOW + MIN })[0].key)
  })

  it('new session activity gives a new stall key', () => {
    const before = watchMission(input())[0].key
    const after = watchMission(
      input({
        sessions: [child(WORKER, { lastTransitionAt: ago(10 * MIN) })],
        now: NOW + 70 * MIN
      })
    )[0].key
    expect(after).not.toBe(before)
    expect(after).toBe(`mnt-0a1b2c3d/stp-1:stalled@${ago(10 * MIN)}`)
  })

  it('a new commit gives a new parked key', () => {
    const base = input({
      mission: mission([step({ links: [{ kind: 'worktree', ref: WT }] })]),
      stepStates: { 'stp-1': 'todo' },
      worktrees: [probe()]
    })
    const before = watchMission(base)[0].key
    const after = watchMission({
      ...base,
      worktrees: [probe({ head: 'ffee00112233', commitsPastBase: 4 })]
    })[0].key
    expect(before).toBe('mnt-0a1b2c3d/stp-1:no-pr@a1b2c3d4e5f6')
    expect(after).toBe('mnt-0a1b2c3d/stp-1:no-pr@ffee00112233')
  })
})
