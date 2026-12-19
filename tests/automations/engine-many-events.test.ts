/**
 * Automations P5 S-5: over 20 queued runs (R-8, R-11) and the engine's trust guard (R-10), on the
 * pure `plan` with a fake clock.
 */
import { describe, expect, it } from 'vitest'
import {
  JOIN_MS,
  MANY_EVENTS_AFTER,
  MANY_EVENTS_KEEP,
  answerManyEvents,
  applyPlan,
  plan,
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
    triggers: [{ kind: 'pr', on: 'opened' }],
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

function prEv(n: number, at = T0, over: Partial<AutomationEvent> = {}): AutomationEvent {
  const subject = `pr:org/repo#${n}`
  return {
    kind: 'pr',
    on: 'opened',
    folder: WWW,
    subject,
    key: `${subject}:opened:sha${n}`,
    line: `Trigger: PR opened · org/repo#${n} · sha${n}`,
    facts: { login: 'teammate' },
    mine: false,
    at,
    ...over
  }
}

function world(...automations: StoredAutomation[]) {
  const w = {
    automations,
    look(
      now: number,
      opts: { reason?: PlanReason; events?: AutomationEvent[]; running?: string[] } = {}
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

const fifty = (at = T0): AutomationEvent[] => Array.from({ length: 50 }, (_, i) => prEv(i + 1, at))
const held = (s: FolderState): number => (s.queue ?? []).filter((q) => q.held).length
const subjectsOf = (p: Plan): string[] => p.start.map((x) => x.subject ?? '')

describe('R-11 many events', () => {
  it('pins the numbers the spec names', () => {
    expect(MANY_EVENTS_AFTER).toBe(20)
    expect(MANY_EVENTS_KEEP).toBe(5)
  })

  it('50 PR events queue one run per PR, mark the project once and hold all but the newest 5 (AC-8)', () => {
    const w = world(automation())
    w.look(T0, { events: fifty() })
    const s = w.of()
    expect(s.queue).toHaveLength(50)
    expect(s.manyEvents).toEqual({ since: T0 })
    expect(held(s)).toBe(45)
    // The newest 5 are the last 5 that arrived.
    expect(
      (s.queue ?? [])
        .filter((q) => !q.held)
        .map((q) => q.subject)
        .sort()
    ).toEqual([
      'pr:org/repo#46',
      'pr:org/repo#47',
      'pr:org/repo#48',
      'pr:org/repo#49',
      'pr:org/repo#50'
    ])
  })

  it('20 queued runs raise nothing and hold nothing', () => {
    const w = world(automation())
    w.look(T0, { events: fifty().slice(0, 20) })
    expect(w.of().manyEvents).toBeUndefined()
    expect(held(w.of())).toBe(0)
  })

  it('starts the 5 newest, 2 at a time, and never a held one, while the row stands', () => {
    const w = world(automation())
    w.look(T0, { events: fifty() })
    const started: string[] = []
    let now = T0 + JOIN_MS
    for (let i = 0; i < 6; i++) {
      started.push(...subjectsOf(w.look(now, { reason: 'tick-end' })))
      now += S
    }
    expect(started).toHaveLength(5)
    expect(started.every((s) => Number(s.split('#')[1]) > 45)).toBe(true)
    expect(held(w.of())).toBe(45)
    expect(w.of().manyEvents).toEqual({ since: T0 })
  })

  it('keeps holding when a burst arrives across several looks', () => {
    const w = world(automation())
    const all = fifty()
    w.look(T0, { events: all.slice(0, 21) })
    expect(held(w.of())).toBe(16)
    w.look(T0 + S, { events: all.slice(21).map((e) => ({ ...e, at: T0 + S })) })
    expect(w.of().queue).toHaveLength(50)
    expect(held(w.of())).toBe(45)
    expect(w.of().manyEvents).toEqual({ since: T0 })
  })

  it('Only the newest 5 leaves 5, marks the dropped keys seen and clears the row (AC-8)', () => {
    const w = world(automation())
    w.look(T0, { events: fifty() })
    const next = answerManyEvents(w.of(), 'newest', T0 + S)
    expect(next.queue).toHaveLength(5)
    expect(next.manyEvents).toBeUndefined()
    expect(next.queue!.every((q) => !q.held)).toBe(true)
    const seen = next.seenKeys.map((k) => k.key)
    expect(seen).toHaveLength(45)
    expect(seen).toContain('pr:org/repo#1:opened:sha1')
    expect(seen).not.toContain('pr:org/repo#50:opened:sha50')
  })

  it('a dropped event read again starts nothing', () => {
    const w = world(automation())
    w.look(T0, { events: fifty() })
    w.automations = w.automations.map((a) => ({
      ...a,
      perFolder: { [WWW]: answerManyEvents(a.perFolder[WWW], 'newest', T0 + S) }
    }))
    w.look(T0 + 2 * S, { events: [prEv(1, T0 + 2 * S)] })
    expect(w.of().queue).toHaveLength(5)
  })

  it('Run all releases every held run and keeps the row away until the queue is 20 or fewer', () => {
    const w = world(automation())
    w.look(T0, { events: fifty() })
    const answered = answerManyEvents(w.of(), 'all', T0 + S)
    expect(held(answered)).toBe(0)
    expect(answered.queue).toHaveLength(50)
    expect(answered.manyEvents).toEqual({ since: T0, answer: 'all' })
    w.automations = w.automations.map((a) => ({ ...a, perFolder: { [WWW]: answered } }))

    // More events while the answer stands hold nothing.
    w.look(T0 + 2 * S, { events: [prEv(51, T0 + 2 * S)] })
    expect(held(w.of())).toBe(0)

    // Drained to 20 or fewer, the answer is forgotten, so a new burst asks again.
    let now = T0 + JOIN_MS + 3 * S
    while ((w.of().queue ?? []).length > 20) {
      w.look(now, { reason: 'tick-end' })
      now += S
    }
    w.look(now, { reason: 'tick-end' })
    expect(w.of().manyEvents).toBeUndefined()
  })

  it('Run all on a queue already back to 20 or fewer clears the mark at once', () => {
    const state: FolderState = {
      failureStreak: 0,
      seenKeys: [],
      manyEvents: { since: T0 },
      queue: [{ subject: 's', key: 'k', line: 'l', also: [], at: T0, closesAt: T0, held: true }]
    }
    const next = answerManyEvents(state, 'all', T0)
    expect(next.manyEvents).toBeUndefined()
    expect(next.queue![0].held).toBeUndefined()
  })

  it('an automation turned off drops its queue and its row', () => {
    const w = world(automation())
    w.look(T0, { events: fifty() })
    w.automations = w.automations.map((a) => ({ ...a, enabled: false }))
    w.look(T0 + S)
    expect(w.of().queue).toBeUndefined()
    expect(w.of().manyEvents).toBeUndefined()
  })
})

describe('R-10 in the engine', () => {
  it('admits no event from a trigger others can cause when Make changes has no people', () => {
    // A hand-edited store: the verbs and the form refuse this automation.
    const w = world(automation({ mode: 'act' }))
    const p = w.look(T0, { events: [prEv(1)] })
    expect(w.of()?.queue).toBeUndefined()
    expect(p.skip).toEqual([])
  })

  it('admits it with people, and a check on your own PR without them', () => {
    const w = world(
      automation({ mode: 'act', conditions: [{ kind: 'people', logins: ['teammate'] }] }),
      automation({
        id: 'a2',
        mode: 'act',
        triggers: [{ kind: 'pr', on: 'check-red', mine: true }]
      })
    )
    w.look(T0, {
      events: [
        prEv(1),
        prEv(2, T0, {
          on: 'check-red',
          key: 'pr:org/repo#2:check-red:FAILURE:sha2',
          mine: true
        })
      ]
    })
    expect(w.of(WWW, 'a1').queue).toHaveLength(1)
    expect(w.of(WWW, 'a2').queue).toHaveLength(1)
  })
})
