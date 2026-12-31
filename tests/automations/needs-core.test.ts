/**
 * Automations P4 S-3 (AC-7): the Needs you rows, from the stored automations alone.
 *
 * One problem is one row, whatever the number of automations and projects it stops; red before
 * amber, then oldest first; a row leaves when its cause does. Choose folder and Remove it here are
 * planned here as the new automations, so the shell only writes what this module decided.
 */
import { describe, expect, it } from 'vitest'
import {
  needsRows,
  planNeedsAct,
  type NeedsInput,
  type NeedsRow
} from '../../src/main/automations/needs-core'
import type { Automation, BotProposal, FolderState } from '../../src/main/automations/types'

const T = Date.UTC(2026, 11, 9, 9, 0, 0)
const MIN = 60_000

function auto(id: string, folders: string[], extra: Partial<Automation> = {}): Automation {
  return {
    id,
    name: `Automation ${id}`,
    enabled: true,
    subject: 'upkeep',
    origin: { by: 'operator' },
    triggers: [{ kind: 'interval', everyMinutes: 30 }],
    conditions: [],
    do: { kind: 'prompt', prompt: 'look' },
    folders,
    mode: 'observe',
    model: 'haiku',
    effort: 'low',
    timeoutSeconds: 300,
    carryLastResult: false,
    ifMissed: 'skip',
    runOnBoot: false,
    notifyOn: 'silent',
    perFolder: {},
    ...extra
  }
}

const state = (paused?: FolderState['paused'], extra: Partial<FolderState> = {}): FolderState => ({
  failureStreak: 0,
  seenKeys: [],
  ...(paused ? { paused } : {}),
  ...extra
})

/** `a` with each named folder paused as given. */
function pause(a: Automation, paused: Record<string, FolderState['paused']>): Automation {
  const perFolder = { ...a.perFolder }
  for (const [f, p] of Object.entries(paused)) perFolder[f] = state(p)
  return { ...a, perFolder }
}

const signIn = (since: number, service: 'gh' | 'claude' = 'gh'): FolderState['paused'] => ({
  why: 'sign-in',
  since,
  service
})
const failures = (since: number): FolderState['paused'] => ({ why: 'failures', since })
const gone = (since: number): FolderState['paused'] => ({ why: 'folder-gone', since })

const rows = (input: NeedsInput): NeedsRow[] => needsRows(input)
const ids = (r: NeedsRow[]): string[] => r.map((x) => x.id)

describe('rows and actions', () => {
  it('gives one row for a sign-in that pauses 5 automations', () => {
    const automations = ['a', 'b', 'c', 'd', 'e'].map((id, i) =>
      pause(auto(id, [`/w/${id}`]), { [`/w/${id}`]: signIn(T + i * MIN) })
    )
    const out = rows({ automations })
    expect(ids(out)).toEqual(['signin:gh'])
    const [row] = out
    expect(row.tone).toBe('red')
    expect(row.since).toBe(T)
    expect(row.subjects.map((s) => s.automationId)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(row.text).toEqual({
      key: 'automations.needs.signInMany',
      params: { service: 'GitHub', n: '5' }
    })
    expect(row.command).toBe('gh auth login')
    expect(row.actions).toEqual(['open', 'copyCommand'])
  })

  it('names the automation when one sign-in pauses only one', () => {
    const a = pause(auto('a', ['/w/x', '/w/y']), {
      '/w/x': signIn(T, 'claude'),
      '/w/y': signIn(T + MIN, 'claude')
    })
    const [row] = rows({ automations: [a] })
    expect(row.id).toBe('signin:claude')
    expect(row.text).toEqual({
      key: 'automations.needs.signIn',
      params: { service: 'Claude', name: 'Automation a' }
    })
    expect(row.ask).toBe('Claude sign-in expired, so Automation a is paused')
    expect(row.command).toBe('claude auth login')
  })

  it('gives one row for one automation paused by failures in 3 projects', () => {
    const a = pause(auto('a', ['/w/x', '/w/y', '/w/z']), {
      '/w/x': failures(T + 2 * MIN),
      '/w/y': failures(T),
      '/w/z': failures(T + MIN)
    })
    const out = rows({ automations: [a] })
    expect(ids(out)).toEqual(['failures:a'])
    expect(out[0]).toMatchObject({
      tone: 'red',
      since: T,
      actions: ['open', 'tryAgain'],
      text: { key: 'automations.needs.failuresMany', params: { name: 'Automation a', n: '3' } },
      subjects: [{ automationId: 'a', folders: ['/w/x', '/w/y', '/w/z'] }]
    })
  })

  it('names the project when failures pause one', () => {
    const a = pause(auto('a', ['/w/x', '/w/y']), { '/w/y': failures(T) })
    const [row] = rows({ automations: [a] })
    expect(row.text).toEqual({
      key: 'automations.needs.failures',
      params: { name: 'Automation a', project: 'y' }
    })
    expect(row.ask).toBe('Automation a failed 3 times in y')
  })

  it('gives one row for a folder missing from 3 automations', () => {
    const automations = ['a', 'b', 'c'].map((id, i) =>
      pause(auto(id, ['/w/gone', `/w/${id}`]), { '/w/gone': gone(T + i * MIN) })
    )
    const out = rows({ automations })
    expect(ids(out)).toEqual(['folder-gone:/w/gone'])
    expect(out[0]).toMatchObject({
      tone: 'amber',
      since: T,
      folder: '/w/gone',
      actions: ['removeHere', 'chooseFolder'],
      text: { key: 'automations.needs.folderGone', params: { project: 'gone' } }
    })
    expect(out[0].subjects.map((s) => s.automationId)).toEqual(['a', 'b', 'c'])
    expect(out[0].lastOf).toEqual([])
  })

  it('says when the missing folder is the only project of an automation', () => {
    const a = pause(auto('a', ['/w/gone']), { '/w/gone': gone(T) })
    const b = pause(auto('b', ['/w/gone', '/w/b']), { '/w/gone': gone(T) })
    const [row] = rows({ automations: [a, b] })
    expect(row.lastOf).toEqual(['a'])
    expect(row.text).toEqual({
      key: 'automations.needs.folderGoneLast',
      params: { project: 'gone', name: 'Automation a' }
    })
    expect(row.ask).toBe(
      'gone was not found, and it is the only project of Automation a. Delete Automation a or choose a folder.'
    )
    // Remove it here still helps b.
    expect(row.actions).toEqual(['removeHere', 'chooseFolder'])
    // With nothing it could remove, the row offers only the folder.
    const [alone] = rows({ automations: [a] })
    expect(alone.actions).toEqual(['chooseFolder'])
  })

  it('gives the watchdogs row while phase 2’s offer is open', () => {
    const out = rows({ automations: [], watchdogs: { n: 2, since: T } })
    expect(out).toEqual([
      expect.objectContaining({
        id: 'watchdogs',
        tone: 'amber',
        since: T,
        actions: ['keep', 'review'],
        text: { key: 'automations.update.row', params: { n: '2' } }
      })
    ])
    expect(rows({ automations: [], watchdogs: null })).toEqual([])
  })

  it('orders red before amber, then oldest first', () => {
    const automations = [
      pause(auto('late-fail', ['/w/1']), { '/w/1': failures(T + 5 * MIN) }),
      pause(auto('old-gone', ['/w/2', '/w/9']), { '/w/2': gone(T - 60 * MIN) }),
      pause(auto('signed-out', ['/w/3']), { '/w/3': signIn(T + MIN, 'claude') }),
      pause(auto('early-fail', ['/w/4']), { '/w/4': failures(T) })
    ]
    const out = rows({ automations, watchdogs: { n: 1, since: T - 120 * MIN } })
    expect(ids(out)).toEqual([
      'failures:early-fail',
      'signin:claude',
      'failures:late-fail',
      'watchdogs',
      'folder-gone:/w/2'
    ])
  })

  it('has no row once its cause is gone, nor for a transient pause or an automation off', () => {
    const paused = pause(auto('a', ['/w/x']), { '/w/x': failures(T) })
    expect(ids(rows({ automations: [paused] }))).toEqual(['failures:a'])
    const lifted = { ...paused, perFolder: { '/w/x': state() } }
    expect(rows({ automations: [lifted] })).toEqual([])
    const transient = pause(auto('t', ['/w/x']), {
      '/w/x': { why: 'transient', since: T, retryAt: T + MIN, attempts: 1 }
    })
    // Under 24 hours old (stp-12 makes an older one a row, `needs-rows-owed.test.ts`).
    expect(rows({ automations: [transient], now: T + MIN })).toEqual([])
    // Failures and sign-in clear when the automation is turned off.
    const off = pause(auto('o', ['/w/x', '/w/y']), { '/w/x': failures(T), '/w/y': signIn(T) })
    expect(rows({ automations: [{ ...off, enabled: false }] })).toEqual([])
    // A paused state left behind for a folder no longer in the list is no row.
    const stale = pause(auto('s', ['/w/y']), { '/w/x': gone(T) })
    expect(rows({ automations: [stale] })).toEqual([])
  })

  it('Choose folder replaces the folder in every named automation, without a duplicate', () => {
    const a = pause(auto('a', ['/w/one', '/w/gone', '/w/two']), {
      '/w/gone': gone(T)
    })
    a.perFolder['/w/gone'] = { ...a.perFolder['/w/gone'], lastRunAt: T - MIN, seenKeys: ['k'] }
    const b = pause(auto('b', ['/w/gone', '/w/new']), { '/w/gone': gone(T) })
    b.perFolder['/w/new'] = state(undefined, { lastRunAt: T - 2 * MIN })
    const untouched = auto('c', ['/w/elsewhere'])
    const input: NeedsInput = { automations: [a, b, untouched] }

    const plan = planNeedsAct(input, {
      rowId: 'folder-gone:/w/gone',
      action: 'chooseFolder',
      folder: '/w/new'
    })
    if (!('write' in plan)) throw new Error(`expected a write, got ${JSON.stringify(plan)}`)
    const byId = new Map(plan.write.map((x) => [x.id, x]))
    expect([...byId.keys()].sort()).toEqual(['a', 'b'])
    // In place, in the same position.
    expect(byId.get('a')!.folders).toEqual(['/w/one', '/w/new', '/w/two'])
    expect(byId.get('a')!.perFolder['/w/gone']).toBeUndefined()
    expect(byId.get('a')!.perFolder['/w/new']).toEqual({
      failureStreak: 0,
      seenKeys: ['k'],
      lastRunAt: T - MIN
    })
    // b already had the picked folder: the missing one is just dropped.
    expect(byId.get('b')!.folders).toEqual(['/w/new'])
    expect(byId.get('b')!.perFolder).toEqual({
      '/w/new': state(undefined, { lastRunAt: T - 2 * MIN })
    })
    for (const x of plan.write) {
      expect(new Set(x.folders).size).toBe(x.folders.length)
      expect(Object.keys(x.perFolder).every((f) => x.folders.includes(f))).toBe(true)
    }
    // The row is gone once the plan is written.
    const after = [...plan.write, untouched]
    expect(rows({ automations: after })).toEqual([])
  })

  it('Remove it here leaves an automation whose last folder it is', () => {
    const last = pause(auto('last', ['/w/gone']), { '/w/gone': gone(T) })
    const more = pause(auto('more', ['/w/gone', '/w/keep']), { '/w/gone': gone(T) })
    const plan = planNeedsAct(
      { automations: [last, more] },
      { rowId: 'folder-gone:/w/gone', action: 'removeHere' }
    )
    if (!('write' in plan)) throw new Error(`expected a write, got ${JSON.stringify(plan)}`)
    expect(plan.write.map((x) => x.id)).toEqual(['more'])
    expect(plan.write[0].folders).toEqual(['/w/keep'])
    expect(plan.write[0].perFolder['/w/gone']).toBeUndefined()
    // The row stays for `last`, and now says to delete it or choose a folder.
    const [row] = rows({ automations: [last, plan.write[0]] })
    expect(row.subjects.map((s) => s.automationId)).toEqual(['last'])
    expect(row.text.key).toBe('automations.needs.folderGoneLast')
  })

  it('plans Try again, Copy command and Keep them, and refuses what is not the row’s', () => {
    const automations = [
      pause(auto('a', ['/w/x', '/w/y']), { '/w/x': failures(T), '/w/y': failures(T) }),
      pause(auto('s', ['/w/s']), { '/w/s': signIn(T) }),
      pause(auto('g', ['/w/gone', '/w/g']), { '/w/gone': gone(T) })
    ]
    const input: NeedsInput = { automations, watchdogs: { n: 1, since: T } }
    expect(planNeedsAct(input, { rowId: 'failures:a', action: 'tryAgain' })).toEqual({
      tryAgain: ['a']
    })
    expect(planNeedsAct(input, { rowId: 'signin:gh', action: 'copyCommand' })).toEqual({
      copy: 'gh auth login'
    })
    expect(planNeedsAct(input, { rowId: 'watchdogs', action: 'keep' })).toEqual({
      keepWatchdogs: true
    })
    expect(planNeedsAct(input, { rowId: 'failures:nope', action: 'tryAgain' })).toEqual({
      error: 'ROW_NOT_FOUND'
    })
    expect(planNeedsAct(input, { rowId: 'signin:gh', action: 'tryAgain' })).toEqual({
      error: 'NOT_AN_ACTION'
    })
    // Open and Review are the window's own: main has nothing to do for them.
    expect(planNeedsAct(input, { rowId: 'watchdogs', action: 'review' })).toEqual({
      error: 'NOT_AN_ACTION'
    })
    expect(planNeedsAct(input, { rowId: 'folder-gone:/w/gone', action: 'chooseFolder' })).toEqual({
      error: 'BAD_FOLDER'
    })
    expect(
      planNeedsAct(input, {
        rowId: 'folder-gone:/w/gone',
        action: 'chooseFolder',
        folder: '/w/gone'
      })
    ).toEqual({ error: 'BAD_FOLDER' })
  })
})

describe('one row per bot', () => {
  const said = (botId: string, state: BotProposal['state'], readAt: number): BotProposal => ({
    id: `${botId}-${readAt}`,
    botId,
    file: `${readAt}.json`,
    title: 'Stop',
    reason: 'You said so',
    change: { target: 'bot.md', find: 'a', replace: 'b' },
    targetHash: 'x',
    state,
    readAt
  })
  const bots = [
    { id: 'b1', name: 'Ada' },
    { id: 'b2', name: 'Eve' },
    { id: 'b3', name: 'Max' }
  ]
  const input: NeedsInput = {
    automations: [],
    bots,
    proposals: [
      said('b2', 'open', T + 5),
      said('b1', 'moved', T + 3),
      said('b1', 'open', T + 1),
      said('b1', 'unfit', T + 2),
      // Answered, and of a bot that is gone: nothing waits.
      said('b1', 'accepted', T),
      said('b3', 'refused', T),
      said('gone', 'open', T)
    ]
  }

  it('with suggestions that wait, with their number and Review', () => {
    expect(needsRows(input)).toEqual([
      {
        id: 'proposals:b1',
        kind: 'proposals',
        tone: 'amber',
        since: T + 1,
        subjects: [],
        actions: ['review'],
        text: { key: 'automations.needs.proposals', params: { bot: 'Ada', n: '3' } },
        ask: 'Ada suggests 3 changes'
      },
      {
        id: 'proposals:b2',
        kind: 'proposals',
        tone: 'amber',
        since: T + 5,
        subjects: [],
        actions: ['review'],
        text: { key: 'automations.needs.proposals', params: { bot: 'Eve', n: '1' } },
        ask: 'Eve suggests 1 change'
      }
    ])
  })

  it('answers nothing itself: Review is the window’s', () => {
    expect(planNeedsAct(input, { rowId: 'proposals:b1', action: 'review' })).toEqual({
      error: 'NOT_AN_ACTION'
    })
  })
})

describe('no curl for the hooks of a bot', () => {
  it('is a row while there is a bot', () => {
    const input = { automations: [], noCurl: { since: T } }
    expect(needsRows({ ...input, bots: [{ id: 'b1', name: 'Ada' }] })).toMatchObject([
      // No package manager Harnu knows: no command to copy.
      { id: 'no-curl', since: T, actions: ['tryAgain'] }
    ])
    expect(needsRows({ ...input, bots: [] })).toEqual([])
    expect(needsRows(input)).toEqual([])
  })
})
