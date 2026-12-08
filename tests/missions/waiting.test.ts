/**
 * Automations P2 S-3 · AC-7 — the observer's stalled and parked findings are waiting items: they rank after
 * `unblock` and before `accept`, the parked one first, and each `ask` names the step and the action.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { clearRootCache } from '../../src/main/data-dir'
import {
  buildMissionRecordContent,
  type MissionV4,
  type StepV4
} from '../../src/main/missions/model'
import { missionGet } from '../../src/main/missions/verbs-read'
import type { WatchFinding } from '../../src/main/missions/watch'
import {
  setWatchFindingsReader,
  WAITING_ASK_MAX,
  WAITING_RANK,
  waitingListV4
} from '../../src/main/missions/waiting'
import { i18n } from '../../src/renderer/src/i18n'
import { OWED_RANK, waitingStepId, waitingText } from '../../src/renderer/src/lib/mission-pane-view'
import { realTmpdir } from '../helpers/tmp'
import { emptyState } from '../../src/main/your-move/core'
import { missionDrafts, reconcileMissions } from '../../src/main/your-move/source-mission'

const MID = 'mnt-0a1b2c3d'
const AT = '2026-12-06T10:00:00.000Z'

const step = (id: string, title: string): StepV4 =>
  ({
    id,
    title,
    acs: [{ id: 'ac-1', text: 'A second session checked it', by: 'session' }],
    links: [],
    blockers: []
  }) as unknown as StepV4

function mission(extra: Partial<MissionV4> = {}): MissionV4 {
  return {
    schemaVersion: 4,
    id: MID,
    title: 'A mission',
    doneWhen: 'It is done.',
    status: 'open',
    milestones: [],
    steps: [step('stp-1', 'Ship the importer'), step('stp-2', 'x'.repeat(50))],
    sessions: [],
    links: [],
    blockers: [],
    ...extra
  } as MissionV4
}

const stalled = (stepId: string): WatchFinding => ({
  kind: 'stalled',
  missionId: MID,
  stepId,
  key: `${MID}/${stepId}:stalled@${AT}`,
  since: AT,
  sessionIds: ['s-1']
})
const parked = (stepId: string): WatchFinding => ({
  kind: 'parked',
  missionId: MID,
  stepId,
  key: `${MID}/${stepId}:no-pr@abc123`,
  worktree: '/work/example-web',
  head: 'abc123',
  commitsPastBase: 3
})

describe('watch items', () => {
  it('rank after unblock and before accept, parked before stalled', () => {
    const u = WAITING_RANK.indexOf('unblock')
    const a = WAITING_RANK.indexOf('accept')
    const p = WAITING_RANK.indexOf('parked')
    const s = WAITING_RANK.indexOf('stalled')
    expect(u).toBeGreaterThanOrEqual(0)
    expect(p).toBe(u + 1)
    expect(s).toBe(p + 1)
    expect(a).toBe(s + 1)
  })

  it('the findings become items in that rank, between a blocker and the close', () => {
    const m = mission({
      blockers: [
        {
          id: 'blk-1',
          reason: 'Set HARNU_CORPUS_DIR to the folder with the test files',
          ask: 'Set HARNU_CORPUS_DIR to the test folder',
          unblocks: 'The scoring run starts',
          owner: 'operator'
        }
      ] as MissionV4['blockers'],
      closeRequested: { at: AT, by: 's-1' } as MissionV4['closeRequested']
    })
    const list = waitingListV4(m, {
      findings: [stalled('stp-1'), parked('stp-1'), stalled('stp-2')]
    })
    expect(list.items.map((i) => i.kind)).toEqual([
      'unblock',
      'parked',
      'stalled',
      'stalled',
      'close'
    ])
    expect(list.items[1]).toMatchObject({ kind: 'parked', stepId: 'stp-1', id: 'parked:stp-1' })
    expect(list.items[1].ask).toBe('Step "Ship the importer" has no PR: dispatch the shipper')
    expect(list.items[2]).toMatchObject({ kind: 'stalled', stepId: 'stp-1', id: 'stalled:stp-1' })
    expect(list.items[2].ask).toContain('"Ship the importer"')
    for (const i of list.items) expect(i.ask.length).toBeLessThanOrEqual(WAITING_ASK_MAX)
  })

  it('a finding is the next step when nothing ranks above it', () => {
    const list = waitingListV4(mission(), { findings: [parked('stp-2')] })
    expect(list.next?.kind).toBe('parked')
  })

  it('no findings, no watch items; a finding for a step the record lacks is dropped', () => {
    expect(waitingListV4(mission()).items).toEqual([])
    expect(waitingListV4(mission(), { findings: [stalled('stp-9')] }).items).toEqual([])
  })

  it('a closed mission owes nothing, findings or not', () => {
    const list = waitingListV4(mission({ status: 'closed' } as Partial<MissionV4>), {
      findings: [stalled('stp-1')]
    })
    expect(list.items).toEqual([])
  })

  it("Your move files them as the mission's one card, a do card keyed by the step", () => {
    const list = waitingListV4(mission(), { findings: [stalled('stp-2'), parked('stp-1')] })
    const view = {
      root: '/org/proj/www',
      mission: { id: MID, owner: { sessionId: 'sess-owner-1' } },
      you: list.items
    }
    expect(missionDrafts(view, 'live').map((d) => [d.kind, d.sourceKey])).toEqual([
      ['do', `${MID}:parked:stp-1`],
      ['do', `${MID}:stalled:stp-2`]
    ])
    let n = 0
    const state = reconcileMissions(
      emptyState(),
      { unreadable: [] },
      ['/org/proj/www'],
      'live',
      () => `card-${++n}`,
      1_000,
      new Map([['/org/proj/www', { views: [view], unreadable: false }]])
    )
    const open = state.cards.filter((c) => c.closedAt === undefined)
    expect(open).toHaveLength(1)
    expect(open[0]).toMatchObject({
      kind: 'do',
      sourceKey: `${MID}:parked:stp-1`,
      ask: 'Step "Ship the importer" has no PR: dispatch the shipper'
    })
  })
})

describe('mission_get carries the watch items', () => {
  let root = ''
  afterEach(() => {
    setWatchFindingsReader(null)
    if (root !== '') rmSync(root, { recursive: true, force: true })
  })

  it('the findings the observer registered reach the waiting list with no input passed', () => {
    setWatchFindingsReader((id) => (id === MID ? [parked('stp-1')] : []))
    expect(waitingListV4(mission()).items.map((i) => i.kind)).toEqual(['parked'])
    // An explicit input wins over the reader.
    expect(waitingListV4(mission(), { findings: [] }).items).toEqual([])
  })

  it("mission_get's waiting and next name a stalled and a parked step", async () => {
    clearRootCache()
    root = mkdtempSync(path.join(realTmpdir(), 'harnu-watch-waiting-'))
    const dir = path.join(root, '.harnu', 'missions-v4')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, `${MID}-a-mission.md`), buildMissionRecordContent(mission(), ''))
    setWatchFindingsReader((id) => (id === MID ? [stalled('stp-2'), parked('stp-1')] : []))
    const r = await missionGet(root, { kind: 'operator' }, { missionId: MID })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.waiting.items.map((i) => [i.kind, 'stepId' in i ? i.stepId : null])).toEqual([
      ['parked', 'stp-1'],
      ['stalled', 'stp-2']
    ])
    expect(r.next).toMatchObject({ kind: 'parked', stepId: 'stp-1' })
  })
})

describe('the dropdown words the watch items itself', () => {
  const t = i18n.global.t as never
  const detail = {
    steps: [{ id: 'stp-1', title: 'Ship the importer', criteria: [], blockers: [], links: [] }],
    blockers: []
  } as never

  it('ranks them as the server does', () => {
    expect([...OWED_RANK]).toEqual([...WAITING_RANK])
  })

  it("a parked and a stalled item name their step, open it, and say the action in the reader's words", () => {
    const list = waitingListV4(mission(), { findings: [parked('stp-1'), stalled('stp-1')] })
    const [p, s] = list.items
    expect(waitingStepId(p as never)).toBe('stp-1')
    expect(waitingStepId(s as never)).toBe('stp-1')
    expect(waitingText(t, detail, p as never)).toEqual({
      ask: 'Step “Ship the importer” has no PR: dispatch the shipper',
      why: '3 commits wait in its worktree with no pull request'
    })
    expect(waitingText(t, detail, s as never)).toEqual({
      ask: 'Step “Ship the importer” has stalled: look at its session',
      why: 'Its session has been quiet for over an hour'
    })
  })
})
