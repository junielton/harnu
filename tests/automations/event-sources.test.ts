import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createEventSources,
  type CardLite,
  type EventSourceDeps
} from '../../src/main/automations/event-sources'
import type { AutomationEvent } from '../../src/main/automations/events-core'
import type { HookTaskEvent } from '../../src/main/detect/task-state-hub'
import type { Automation, Trigger } from '../../src/main/automations/types'

const FOLDER = '/work/org/repo'
const SID = '0b5e1c2d-1111-4222-8333-944455556666'
const TICK = '9f9f9f9f-1111-4222-8333-944455556666'

type StepsFn = Parameters<EventSourceDeps['observeSteps']>[0]

function fakes(): {
  deps: EventSourceDeps
  emitted: AutomationEvent[]
  task: (ev: Partial<HookTaskEvent>) => void
  steps: StepsFn
  cards: Map<string, { seed: (c: CardLite[]) => void; card: (c: CardLite) => void }>
  files: Map<string, (rel: string, mtimeMs: number) => void>
  live: { tasks: number; steps: number }
  bound: Map<string, string>
} {
  const emitted: AutomationEvent[] = []
  const live = { tasks: 0, steps: 0 }
  let taskFn: ((ev: HookTaskEvent) => void) | null = null
  let stepsFn: StepsFn | null = null
  const cards = new Map<string, { seed: (c: CardLite[]) => void; card: (c: CardLite) => void }>()
  const files = new Map<string, (rel: string, mtimeMs: number) => void>()
  const bound = new Map<string, string>()
  const deps: EventSourceDeps = {
    emit: (ev) => emitted.push(ev),
    now: () => 42,
    tickSessions: () => new Set([TICK]),
    sessionFolder: (sid) => bound.get(sid),
    missionRoot: (f) => f,
    observeTasks: (fn) => {
      live.tasks++
      taskFn = fn
      return () => {
        live.tasks--
        taskFn = null
      }
    },
    observeSteps: (fn) => {
      live.steps++
      stepsFn = fn
      return () => {
        live.steps--
        stepsFn = null
      }
    },
    watchCards: (folder, handlers) => {
      cards.set(folder, handlers)
      return () => cards.delete(folder)
    },
    watchPath: (folder, path, onChange) => {
      files.set(`${folder}|${path}`, onChange)
      return () => files.delete(`${folder}|${path}`)
    }
  }
  return {
    deps,
    emitted,
    task: (ev) =>
      taskFn?.({
        sessionId: SID,
        taskState: 'idle',
        event: 'Stop',
        ts: 1,
        payload: { cwd: FOLDER },
        ...ev
      } as HookTaskEvent),
    steps: (root, id, states, now) => stepsFn?.(root, id, states, now),
    cards,
    files,
    live,
    bound
  }
}

const auto = (triggers: Trigger[], over: Partial<Automation> = {}): Automation =>
  ({ enabled: true, triggers, folders: [FOLDER], perFolder: {}, ...over }) as Automation

describe('createEventSources', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('runs the session source only while a session trigger is live (AC-11)', () => {
    const f = fakes()
    const s = createEventSources(f.deps)
    s.reconcile([auto([{ kind: 'interval', everyMinutes: 5 }])])
    expect(f.live.tasks).toBe(0)
    s.reconcile([auto([{ kind: 'session', on: 'stopped' }])])
    expect(f.live.tasks).toBe(1)
    s.reconcile([auto([{ kind: 'session', on: 'stopped' }], { enabled: false })])
    expect(f.live.tasks).toBe(0)
  })

  it("emits an operator session's stop and never a run's session (AC-4, R-7)", () => {
    const f = fakes()
    createEventSources(f.deps).reconcile([auto([{ kind: 'session', on: 'stopped' }])])
    f.task({ ts: 5 })
    f.task({ sessionId: TICK, ts: 6 })
    f.task({ sessionId: TICK, taskState: 'failed', event: 'StopFailure', ts: 7 })
    f.task({ sessionId: TICK, taskState: 'needs-input', event: 'Notification', ts: 8 })
    expect(f.emitted.map((e) => e.key)).toEqual([`session:${SID}:stopped:5`])
  })

  it('emits a stop the companion reports without a cwd, from the folder the session is bound to', () => {
    const f = fakes()
    createEventSources(f.deps).reconcile([auto([{ kind: 'session', on: 'stopped' }])])
    f.bound.set(SID, FOLDER)
    f.bound.set(TICK, FOLDER)
    f.task({ payload: undefined, ts: 5 })
    f.task({ sessionId: TICK, payload: undefined, ts: 6 })
    // A session nothing knows the folder of still emits nothing.
    f.task({ sessionId: '1c1c1c1c-1111-4222-8333-944455556666', payload: undefined, ts: 7 })
    expect(f.emitted.map((e) => [e.key, e.folder])).toEqual([[`session:${SID}:stopped:5`, FOLDER]])
  })

  it("drops every event of the turn a run's message causes, and nothing of an operator's turn (AC-4, S-12)", () => {
    const f = fakes()
    const held: string[] = []
    f.deps.heldTurn = (ev) => {
      held.push(`${ev.event}:${ev.prev ?? '-'}>${ev.next}`)
      return ev.ts >= 10 && ev.ts < 20
    }
    createEventSources(f.deps).reconcile([
      auto([
        { kind: 'session', on: 'stopped' },
        { kind: 'session', on: 'needs-input' },
        { kind: 'session', on: 'failed' }
      ])
    ])
    f.task({ taskState: 'working', event: 'UserPromptSubmit', ts: 10 })
    f.task({ taskState: 'needs-input', event: 'Notification', ts: 11 })
    f.task({ taskState: 'working', event: 'PreToolUse', ts: 12 })
    f.task({ taskState: 'failed', event: 'StopFailure', ts: 13 })
    f.task({ taskState: 'working', event: 'UserPromptSubmit', ts: 20 })
    f.task({ taskState: 'needs-input', event: 'Notification', ts: 21 })
    f.task({ taskState: 'idle', event: 'Stop', ts: 22 })
    expect(f.emitted.map((e) => e.on)).toEqual(['needs-input', 'stopped'])
    // Every event reached the mark, in order and with the state it moved from.
    expect(held[0]).toBe('UserPromptSubmit:->working')
    expect(held[1]).toBe('Notification:working>needs-input')
    expect(held).toHaveLength(7)
  })

  it('fires needs-input once per move into it, remembering the folder', () => {
    const f = fakes()
    createEventSources(f.deps).reconcile([auto([{ kind: 'session', on: 'needs-input' }])])
    f.task({ taskState: 'working', event: 'UserPromptSubmit', ts: 1 })
    f.task({ taskState: 'needs-input', event: 'Notification', ts: 2, payload: {} })
    f.task({ taskState: 'needs-input', event: 'PermissionRequest', ts: 3 })
    expect(f.emitted.map((e) => [e.on, e.folder])).toEqual([['needs-input', FOLDER]])
  })

  it('sets a mission baseline on the first pass and emits a step moving into done', () => {
    const f = fakes()
    createEventSources(f.deps).reconcile([auto([{ kind: 'mission', on: 'step-done' }])])
    f.steps(FOLDER, 'mnt-0a1b2c3d', { 'stp-1': 'running' }, 10)
    f.steps('/work/org/elsewhere', 'mnt-11111111', { 'stp-1': 'running' }, 10)
    f.steps('/work/org/elsewhere', 'mnt-11111111', { 'stp-1': 'done' }, 11)
    expect(f.emitted).toEqual([])
    f.steps(FOLDER, 'mnt-0a1b2c3d', { 'stp-1': 'done' }, 12)
    expect(f.emitted.map((e) => e.key)).toEqual(['mission:mnt-0a1b2c3d#stp-1:step-done:done'])
  })

  it('watches the board of a project with a card trigger, from a baseline', () => {
    const f = fakes()
    const s = createEventSources(f.deps)
    s.reconcile([auto([{ kind: 'card', on: 'moved', to: 'review' }])])
    const board = f.cards.get(FOLDER)
    expect(board).toBeDefined()
    board?.seed([{ id: 'T12', slug: 't12', status: 'ready' }])
    board?.card({ id: 'T13', slug: 't13', status: 'backlog' })
    board?.card({ id: 'T12', slug: 't12', status: 'review' })
    board?.card({ id: 'T12', slug: 't12', status: 'review' })
    expect(f.emitted.map((e) => [e.subject, e.from, e.to])).toEqual([
      ['card:T12', 'ready', 'review']
    ])
    s.reconcile([])
    expect(f.cards.size).toBe(0)
  })

  it('debounces a burst of file changes into one event 2 s after the last', () => {
    const f = fakes()
    const s = createEventSources(f.deps)
    s.reconcile([auto([{ kind: 'file', path: 'docs' }])])
    const change = f.files.get(`${FOLDER}|docs`)
    change?.('docs/a.md', 100)
    vi.advanceTimersByTime(1_500)
    change?.('docs/b.md', 200)
    vi.advanceTimersByTime(1_999)
    expect(f.emitted).toEqual([])
    vi.advanceTimersByTime(1)
    expect(f.emitted.map((e) => [e.key, e.facts.paths])).toEqual([
      ['file:docs:changed:200', ['docs/a.md', 'docs/b.md']]
    ])
  })

  it('stops a file watch and drops its pending change when the trigger goes', () => {
    const f = fakes()
    const s = createEventSources(f.deps)
    s.reconcile([auto([{ kind: 'file', path: 'docs' }])])
    f.files.get(`${FOLDER}|docs`)?.('docs/a.md', 1)
    s.reconcile([])
    vi.advanceTimersByTime(5_000)
    expect(f.files.size).toBe(0)
    expect(f.emitted).toEqual([])
  })

  it('skips a file trigger whose path is not a project path and still starts the rest', () => {
    const f = fakes()
    const s = createEventSources(f.deps)
    expect(() =>
      s.reconcile([
        auto([
          { kind: 'file', path: '/work/org/repo/docs' },
          { kind: 'file', path: '../elsewhere' },
          { kind: 'file', path: 42 as never },
          { kind: 'file', path: 'docs' },
          { kind: 'card', on: 'moved' }
        ])
      ])
    ).not.toThrow()
    expect([...f.files.keys()]).toEqual([`${FOLDER}|docs`])
    expect(f.cards.has(FOLDER)).toBe(true)
  })

  it('a file watch that throws as it starts never stops the reconcile', () => {
    const f = fakes()
    const watch = f.deps.watchPath
    f.deps.watchPath = (folder, path, onChange) => {
      if (path === 'boom') throw new Error('no watch')
      return watch(folder, path, onChange)
    }
    const s = createEventSources(f.deps)
    expect(() =>
      s.reconcile([
        auto([
          { kind: 'file', path: 'boom' },
          { kind: 'file', path: 'docs' },
          { kind: 'card', on: 'moved' }
        ])
      ])
    ).not.toThrow()
    expect([...f.files.keys()]).toEqual([`${FOLDER}|docs`])
    expect(f.cards.has(FOLDER)).toBe(true)
  })

  it('dispose stops every source', () => {
    const f = fakes()
    const s = createEventSources(f.deps)
    s.reconcile([
      auto([
        { kind: 'session', on: 'failed' },
        { kind: 'mission', on: 'step-done' },
        { kind: 'card', on: 'moved' },
        { kind: 'file', path: 'x' }
      ])
    ])
    s.dispose()
    expect(f.live).toEqual({ tasks: 0, steps: 0 })
    expect(f.cards.size + f.files.size).toBe(0)
  })
})

describe('the bus (P5 S-4)', () => {
  it('resolves once every listener kept the event, and answers false when one did not', async () => {
    const { onAutomationEvent, publishAutomationEvent } =
      await import('../../src/main/automations/event-sources')
    const ev = { key: 'k' } as AutomationEvent
    let release: () => void = () => {}
    const kept: string[] = []
    const off1 = onAutomationEvent(
      (e) =>
        new Promise<void>((r) => {
          release = () => {
            kept.push(e.key)
            r()
          }
        })
    )
    let done = false
    const answer = publishAutomationEvent(ev).then((ok) => {
      done = true
      return ok
    })
    await new Promise((r) => setTimeout(r, 0))
    expect(done).toBe(false)
    release()
    expect(await answer).toBe(true)
    expect(kept).toEqual(['k'])

    const off2 = onAutomationEvent(() => {
      throw new Error('boom')
    })
    const off3 = onAutomationEvent(() => Promise.reject(new Error('no store')))
    const second = publishAutomationEvent(ev)
    release()
    expect(await second).toBe(false)
    off1()
    off2()
    off3()
  })
})
