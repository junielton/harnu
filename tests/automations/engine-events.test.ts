/**
 * Automations P5 S-4: the engine takes events (spec R-2 to R-6, R-8; D-1, D-5). Checked against the
 * pure `plan` with a fake clock: the events a look admits, the per-subject queue it writes, and the
 * runs it starts once a join closes.
 */
import { describe, expect, it } from 'vitest'
import {
  JOIN_MS,
  SEEN_MAX,
  SEEN_MAX_AGE_MS,
  applyPlan,
  eventMatches,
  markSeen,
  plan,
  projectKey,
  runKey,
  type Plan,
  type PlanReason
} from '../../src/main/automations/engine-core'
import type { AutomationEvent } from '../../src/main/automations/events-core'
import type { StoredAutomation } from '../../src/main/automations/store'
import type { FolderState } from '../../src/main/automations/types'

const TZ = 'UTC'
const WWW = '/org/proj/www'
const T0 = Date.parse('2026-12-07T10:00:00Z')
const S = 1_000

function automation(over: Partial<StoredAutomation> = {}): StoredAutomation {
  return {
    id: 'a1',
    name: 'review',
    enabled: true,
    subject: 'prs',
    origin: { by: 'operator' },
    triggers: [{ kind: 'pr', on: 'review-requested' }],
    conditions: [],
    do: { kind: 'prompt', prompt: 'review it' },
    folders: [WWW],
    mode: 'observe',
    model: 'haiku',
    effort: 'low',
    timeoutSeconds: 300,
    carryLastResult: false,
    ifMissed: 'skip',
    runOnBoot: false,
    notifyOn: 'silent',
    perFolder: {},
    ...over
  }
}

/** A PR event on `org/repo#n`. `version` ends the key. */
function prEv(n: number, version: string, over: Partial<AutomationEvent> = {}): AutomationEvent {
  const subject = `pr:org/repo#${n}`
  const on = over.on ?? 'review-requested'
  return {
    kind: 'pr',
    on,
    folder: WWW,
    subject,
    key: `${subject}:${on}:${version}`,
    line: `Trigger: review requested · org/repo#${n} · ${version}`,
    facts: { login: 'teammate' },
    mine: false,
    at: T0,
    ...over
  }
}

/** The engine's loop with the process taken out: plan, then keep what the plan says to keep. */
function world(...automations: StoredAutomation[]) {
  const w = {
    automations,
    look(
      now: number,
      opts: {
        reason?: PlanReason
        events?: AutomationEvent[]
        running?: string[]
      } = {}
    ): Plan {
      const p = plan(
        w.automations,
        {
          reason: opts.reason ?? (opts.events ? 'event' : 'beat'),
          missing: new Set(),
          lookedAt: now - 30 * S,
          ...(opts.events ? { events: opts.events } : {})
        },
        now,
        TZ,
        opts.running ?? []
      )
      w.automations = applyPlan(w.automations, p)
      return p
    },
    of: (folder = WWW, id = 'a1'): FolderState =>
      w.automations.find((a) => a.id === id)!.perFolder[folder]
  }
  return w
}

const seenKeys = (s: FolderState): string[] => s.seenKeys.map((k) => k.key)

// ── R-2 ─────────────────────────────────────────────────────────────────────

describe('R-2 match', () => {
  it('matches the same kind and on, in the project the event belongs to', () => {
    const a = automation()
    expect(eventMatches(a, WWW, prEv(1, 'v1'))).toBe(true)
    expect(eventMatches(a, WWW, prEv(1, 'v1', { on: 'merged' }))).toBe(false)
    expect(eventMatches(a, '/org/other', prEv(1, 'v1'))).toBe(false)
    expect(eventMatches(a, WWW, prEv(1, 'v1', { kind: 'issue' }))).toBe(false)
  })

  it('reads a PR trigger’s mine, a card’s to and a file’s path', () => {
    const mine = automation({ triggers: [{ kind: 'pr', on: 'check-red', mine: true }] })
    const red = (isMine: boolean): AutomationEvent =>
      prEv(1, 'failing-abc', { on: 'check-red', mine: isMine })
    expect(eventMatches(mine, WWW, red(true))).toBe(true)
    expect(eventMatches(mine, WWW, red(false))).toBe(false)
    expect(
      eventMatches(automation({ triggers: [{ kind: 'pr', on: 'check-red' }] }), WWW, red(false))
    ).toBe(true)

    const card = (to: string): AutomationEvent => ({
      kind: 'card',
      on: 'moved',
      folder: WWW,
      subject: 'card:T12',
      key: `card:T12:moved:${to}:1`,
      line: `Trigger: card moved · T12 · ready → ${to}`,
      facts: {},
      from: 'ready',
      to,
      at: T0
    })
    const toReview = automation({ triggers: [{ kind: 'card', on: 'moved', to: 'review' }] })
    expect(eventMatches(toReview, WWW, card('review'))).toBe(true)
    expect(eventMatches(toReview, WWW, card('done'))).toBe(false)
    const anyMove = automation({ triggers: [{ kind: 'card', on: 'moved' }] })
    expect(eventMatches(anyMove, WWW, card('done'))).toBe(true)

    const file = (p: string): AutomationEvent => ({
      kind: 'file',
      on: 'changed',
      folder: WWW,
      subject: `file:${p}`,
      key: `file:${p}:changed:1`,
      line: `Trigger: file changed · ${p}`,
      facts: { paths: [p] },
      path: p,
      at: T0
    })
    const docs = automation({ triggers: [{ kind: 'file', path: 'docs' }] })
    expect(eventMatches(docs, WWW, file('docs'))).toBe(true)
    expect(eventMatches(docs, WWW, file('src'))).toBe(false)
  })

  it('matches nothing when off, paused there, or with nothing to run', () => {
    expect(eventMatches(automation({ enabled: false }), WWW, prEv(1, 'v'))).toBe(false)
    const paused = automation({
      perFolder: {
        [WWW]: { failureStreak: 3, seenKeys: [], paused: { why: 'failures', since: T0 } }
      }
    })
    expect(eventMatches(paused, WWW, prEv(1, 'v'))).toBe(false)
    const empty = automation({ do: { kind: 'prompt', prompt: '  ' } })
    expect(eventMatches(empty, WWW, prEv(1, 'v'))).toBe(false)
  })
})

// ── R-3 ─────────────────────────────────────────────────────────────────────

describe('R-3 dedupe', () => {
  it('drops a key already seen and a key already queued', () => {
    const w = world(
      automation({
        perFolder: { [WWW]: { failureStreak: 0, seenKeys: [{ key: prEv(1, 'v1').key, at: T0 }] } }
      })
    )
    const p = w.look(T0, { events: [prEv(1, 'v1')] })
    expect(p.skip).toEqual([])
    expect(w.of().queue ?? []).toEqual([])

    w.look(T0, { events: [prEv(2, 'v1')] })
    w.look(T0 + 5 * S, { events: [prEv(2, 'v1', { at: T0 + 5 * S })] })
    expect(w.of().queue).toHaveLength(1)
    expect(w.of().queue![0].also).toEqual([])
  })

  it('keeps every key younger than 14 days, at most 2,000, oldest out first', () => {
    const old = { key: 'old', at: T0 - SEEN_MAX_AGE_MS - 1 }
    const fresh = { key: 'fresh', at: T0 - 1 }
    expect(markSeen([old, fresh], ['new'], T0).map((k) => k.key)).toEqual(['fresh', 'new'])

    const full = Array.from({ length: SEEN_MAX }, (_, i) => ({ key: `k${i}`, at: T0 - 1 }))
    const next = markSeen(full, ['last'], T0)
    expect(next).toHaveLength(SEEN_MAX)
    expect(next[0].key).toBe('k1')
    expect(next.at(-1)!.key).toBe('last')
    // A key seen again moves to the end, it is not counted twice.
    expect(markSeen([fresh], ['fresh'], T0)).toEqual([{ key: 'fresh', at: T0 }])
  })
})

// ── R-4 ─────────────────────────────────────────────────────────────────────

describe('R-4 join', () => {
  it('stp-6 ac-1: three events on one PR within 30 s start one run, named by the latest', () => {
    const w = world(automation())
    const a = prEv(418, 'e1', { at: T0 })
    const b = prEv(418, 'e2', { on: 'review-requested', at: T0 + 10 * S })
    const c = prEv(418, 'e3', { at: T0 + 20 * S })

    const first = w.look(T0, { events: [a] })
    // Written to the queue as it arrives, with its closing time, before anything starts.
    expect(first.start).toEqual([])
    expect(first.update).toHaveLength(1)
    expect(w.of().queue).toEqual([
      {
        subject: 'pr:org/repo#418',
        key: a.key,
        line: a.line,
        also: [],
        at: T0,
        closesAt: T0 + JOIN_MS
      }
    ])
    expect(w.look(T0 + 10 * S, { events: [b] }).start).toEqual([])
    expect(w.look(T0 + 20 * S, { events: [c] }).start).toEqual([])
    expect(w.look(T0 + 29 * S).start).toEqual([])

    const closed = w.look(T0 + 30 * S)
    expect(closed.start).toEqual([
      {
        automationId: 'a1',
        folder: WWW,
        subject: 'pr:org/repo#418',
        trigger: { key: c.key, line: c.line, also: [a.key, b.key] },
        startedBy: { by: 'event' }
      }
    ])
    expect(w.of().queue ?? []).toEqual([])
  })

  it('three events on three PRs start three runs, 2 at a time (D-1)', () => {
    const w = world(automation())
    w.look(T0, { events: [prEv(1, 'v'), prEv(2, 'v'), prEv(3, 'v')] })
    expect(w.of().queue).toHaveLength(3)

    const p = w.look(T0 + JOIN_MS)
    expect(p.start.map((s) => s.subject)).toEqual(['pr:org/repo#1', 'pr:org/repo#2'])
    expect(p.pending).toHaveLength(1)
    expect(w.of().queue!.map((q) => q.subject)).toEqual(['pr:org/repo#3'])

    const running = p.start.map((s) => runKey(s.automationId, s.folder, s.subject))
    expect(
      w.look(T0 + JOIN_MS + S, { reason: 'tick-end', running: running.slice(1) }).start
    ).toEqual([expect.objectContaining({ subject: 'pr:org/repo#3' })])
  })

  it('a boot look starts a join that closed while Harnu was closed', () => {
    const w = world(automation())
    w.look(T0, { events: [prEv(1, 'v')] })
    const p = w.look(T0 + 10 * 60 * S, { reason: 'boot' })
    expect(p.start.map((s) => s.subject)).toEqual(['pr:org/repo#1'])
  })

  it('a run on boot does not hide a closed join at boot', () => {
    const w = world(
      automation({ runOnBoot: true, triggers: [{ kind: 'pr', on: 'review-requested' }] })
    )
    w.look(T0, { events: [prEv(1, 'v')] })
    const p = w.look(T0 + 10 * 60 * S, { reason: 'boot' })
    expect(p.start.map((s) => s.subject ?? 'clock').sort()).toEqual(['clock', 'pr:org/repo#1'])
  })
})

// ── R-5 ─────────────────────────────────────────────────────────────────────

describe('R-5 conditions, then queue', () => {
  it('a bot event after a teammate’s is dropped and marked seen; the teammate’s runs', () => {
    const w = world(automation({ conditions: [{ kind: 'people', logins: ['teammate'] }] }))
    const mate = prEv(5, 'c1', { on: 'reply', facts: { login: 'teammate' } })
    const bot = prEv(5, 'c2', { on: 'reply', facts: { login: 'ci-bot' }, at: T0 + 2 * S })
    w.automations[0].triggers = [{ kind: 'pr', on: 'reply' }]

    w.look(T0, { events: [mate] })
    const p = w.look(T0 + 2 * S, { events: [bot] })
    expect(p.skip).toEqual([
      {
        automationId: 'a1',
        folder: WWW,
        skipReason: 'condition',
        trigger: { key: bot.key, line: bot.line }
      }
    ])
    expect(seenKeys(w.of())).toEqual([bot.key])
    expect(w.of().queue![0]).toMatchObject({ key: mate.key, also: [] })

    expect(w.look(T0 + JOIN_MS).start[0].trigger).toEqual({ key: mate.key, line: mate.line })
  })

  it('checks hours when the join closes', () => {
    const w = world(automation({ conditions: [{ kind: 'hours', from: '09:00', to: '10:00' }] }))
    // 09:59:50: inside the window when it arrives, outside it when the join closes.
    const at = Date.parse('2026-12-07T09:59:50Z')
    w.look(at, { events: [prEv(1, 'v', { at })] })
    expect(w.of().queue).toHaveLength(1)
    const p = w.look(at + JOIN_MS)
    expect(p.start).toEqual([])
    expect(p.skip).toEqual([
      expect.objectContaining({ skipReason: 'condition', trigger: expect.anything() })
    ])
    expect(seenKeys(w.of())).toEqual([prEv(1, 'v').key])
    expect(w.of().queue ?? []).toEqual([])
  })

  it('D-5: a clock run checks hours alone, so a people condition does not stop it', () => {
    const w = world(
      automation({
        triggers: [
          { kind: 'pr', on: 'review-requested' },
          { kind: 'interval', everyMinutes: 30 }
        ],
        conditions: [{ kind: 'people', logins: ['teammate'] }]
      })
    )
    expect(w.look(T0).start).toEqual([
      { automationId: 'a1', folder: WWW, startedBy: { by: 'interval' } }
    ])
  })

  it('an event look evaluates no clock trigger', () => {
    const w = world(
      automation({
        triggers: [{ kind: 'times', days: [0, 1, 2, 3, 4, 5, 6], at: ['10:00'] }],
        perFolder: { [WWW]: { failureStreak: 0, seenKeys: [], lastRunAt: T0 - 60 * S } }
      })
    )
    expect(w.look(T0, { events: [] }).start).toEqual([])
  })
})

// ── R-8 and AC-7 ────────────────────────────────────────────────────────────

describe('R-8 queue', () => {
  it('stp-6 ac-2: a closed join waits while 2 runs go and starts when one ends', () => {
    const w = world(automation())
    const others = [projectKey('b1', '/x'), projectKey('b2', '/y')]
    w.look(T0, { events: [prEv(7, 'v')], running: others })
    const p = w.look(T0 + JOIN_MS, { running: others })
    expect(p.start).toEqual([])
    expect(p.pending).toEqual([{ automationId: 'a1', folder: WWW }])
    expect(w.of().queue).toHaveLength(1)

    const freed = w.look(T0 + JOIN_MS + 5 * S, { reason: 'tick-end', running: others.slice(1) })
    expect(freed.start.map((s) => s.subject)).toEqual(['pr:org/repo#7'])
  })

  it('an event on a PR whose run is going waits for that run', () => {
    const w = world(automation())
    const live = runKey('a1', WWW, 'pr:org/repo#7')
    w.look(T0, { events: [prEv(7, 'second')], running: [live] })
    expect(w.look(T0 + JOIN_MS, { running: [live] }).start).toEqual([])
    expect(w.look(T0 + JOIN_MS + S, { reason: 'tick-end' }).start).toHaveLength(1)
  })

  it('a clock slot is untouched by event runs: still one, and a second due time is skipped', () => {
    const w = world(
      automation({
        triggers: [
          { kind: 'pr', on: 'review-requested' },
          { kind: 'interval', everyMinutes: 1 }
        ]
      })
    )
    const others = [projectKey('b1', '/x'), projectKey('b2', '/y')]
    w.look(T0, { events: [prEv(1, 'v')], running: others })
    w.look(T0 + 60 * S, { running: others })
    expect(w.of().pending).toBeDefined()
    expect(w.of().queue).toHaveLength(1)
    const p = w.look(T0 + 120 * S, { running: others })
    expect(p.skip).toEqual([{ automationId: 'a1', folder: WWW, skipReason: 'queued' }])
  })

  it('drops what waits once the automation is off, and marks nothing seen', () => {
    const w = world(automation())
    w.look(T0, { events: [prEv(1, 'v')] })
    w.automations = w.automations.map((a) => ({ ...a, enabled: false }))
    expect(w.look(T0 + JOIN_MS).start).toEqual([])
    expect(w.of().queue ?? []).toEqual([])
    expect(w.of().seenKeys).toEqual([])
  })
})

describe('AC-7 once', () => {
  it('stp-6 ac-3: every key of a started run is seen, so the same events again start nothing', () => {
    const w = world(automation())
    const evs = [prEv(9, 'a'), prEv(9, 'b', { at: T0 + S })]
    w.look(T0, { events: evs })
    expect(w.look(T0 + JOIN_MS).start).toHaveLength(1)
    expect(seenKeys(w.of()).sort()).toEqual(evs.map((e) => e.key).sort())

    // Two polls, or a restart reading the same notifications again.
    w.look(T0 + JOIN_MS + S, { events: evs })
    expect(w.of().queue ?? []).toEqual([])
    expect(w.look(T0 + 2 * JOIN_MS + S, { reason: 'boot' }).start).toEqual([])
  })
})
