// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useSchedulerStore } from '../src/renderer/src/stores/scheduler'
import type { AutomationsChange, AutomationView, Worker } from '../src/preload'
import { asAutomation, automationApi } from './helpers/automation-api'

function makeWorker(overrides: Partial<Worker> = {}): Worker {
  return {
    id: 'w1',
    name: 'Worker One',
    enabled: true,
    prompt: 'do the thing',
    folder: '/repo',
    everyMinutes: 5,
    runOnBoot: false,
    model: 'sonnet',
    effort: 'low',
    mode: 'observe',
    timeoutSeconds: 60,
    carryLastResult: false,
    failureStreak: 0,
    ...overrides
  }
}

const view = (over: Partial<Worker> = {}): AutomationView => asAutomation(makeWorker(over))
const every = (minutes: number): AutomationView['triggers'] => [
  { kind: 'interval', everyMinutes: minutes }
]
const stubWindow = (api: object): void => {
  ;(globalThis as unknown as { window: { api: unknown } }).window = { api }
}

let automationsSave: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.useFakeTimers()
  setActivePinia(createPinia())
  automationsSave = vi.fn(async (draft: { id: string }) => ({ ...view(), ...draft }))
  stubWindow({ automationsSave })
})

afterEach(() => {
  vi.useRealTimers()
  delete (globalThis as unknown as { window?: unknown }).window
})

describe('scheduler renderer store', () => {
  it('coalesces rapid edits to a single worker into one IPC call after 300ms', async () => {
    const store = useSchedulerStore()
    store.automations = [view()]

    store.save('w1', { name: 'a' })
    await vi.advanceTimersByTimeAsync(100)
    store.save('w1', { name: 'ab' })
    await vi.advanceTimersByTimeAsync(100)
    store.save('w1', { name: 'abc' })
    await vi.advanceTimersByTimeAsync(300)

    expect(automationsSave).toHaveBeenCalledTimes(1)
    expect(automationsSave).toHaveBeenCalledWith({ id: 'w1', name: 'abc' })
  })

  it('sends only what changed, every change of the burst', async () => {
    const store = useSchedulerStore()
    store.automations = [view()]

    store.save('w1', { name: 'a' })
    store.save('w1', { runOnBoot: true })
    await vi.advanceTimersByTimeAsync(300)

    expect(automationsSave).toHaveBeenCalledWith({ id: 'w1', name: 'a', runOnBoot: true })
  })

  it('re-syncs from the IPC response, not from the optimistic local patch', async () => {
    const store = useSchedulerStore()
    store.automations = [view({ everyMinutes: 5 })]

    // Main answers a cadence the window's patch (which only touched `name`) could not know.
    const echo = { ...view({ name: 'Renamed' }), triggers: every(15) }
    automationsSave.mockResolvedValue(echo)

    store.save('w1', { name: 'Renamed' })
    expect(store.automations[0].triggers).toEqual(every(5))

    await vi.advanceTimersByTimeAsync(300)
    expect(store.automations).toEqual([echo])
  })

  it('keys debounce timers per worker id: editing two workers produces two calls', async () => {
    const store = useSchedulerStore()
    store.automations = [view({ id: 'w1' }), view({ id: 'w2', name: 'Worker Two' })]

    store.save('w1', { name: 'edited-1' })
    await vi.advanceTimersByTimeAsync(50)
    store.save('w2', { name: 'edited-2' })
    await vi.advanceTimersByTimeAsync(300)

    expect(automationsSave).toHaveBeenCalledTimes(2)
    expect(automationsSave).toHaveBeenCalledWith({ id: 'w1', name: 'edited-1' })
    expect(automationsSave).toHaveBeenCalledWith({ id: 'w2', name: 'edited-2' })
  })

  it('says why a save was refused, and goes back to what main holds', async () => {
    automationsSave.mockRejectedValue(
      new Error(
        "Error invoking remote method 'automations:save': AutomationInvalidError: AUTOMATION_INVALID: it needs 1 to 20 projects"
      )
    )
    stubWindow({ automationsSave, automationsList: vi.fn(async () => ({ items: [view()] })) })
    const store = useSchedulerStore()
    store.automations = [view()]

    store.save('w1', { name: 'nope' })
    await vi.advanceTimersByTimeAsync(300)

    expect(store.saveError).toBe('it needs 1 to 20 projects')
    expect(store.automations[0].name).toBe('Worker One')
  })

  it('on a read-only store, a refused save gives the reason main listed', async () => {
    const readOnly = 'written by a newer Harnu'
    automationsSave.mockRejectedValue(new Error('refused'))
    stubWindow({
      automationsSave,
      automationsList: vi.fn(async () => ({ items: [view()], readOnly })),
      automationsRuns: vi.fn(async () => []),
      onAutomationsChanged: vi.fn(() => () => {})
    })
    const store = useSchedulerStore()
    await store.init()
    expect(store.readOnly).toBe(readOnly)

    store.save('w1', { name: 'nope' })
    await vi.advanceTimersByTimeAsync(300)
    expect(store.saveError).toBe(readOnly)
  })
})

describe('scheduler renderer store — run history for every worker (T590 AC-5)', () => {
  let changed: ((c: AutomationsChange) => void) | null
  let api: ReturnType<typeof automationApi>

  beforeEach(() => {
    changed = null
    api = automationApi({
      workers: () => [makeWorker({ id: 'a' }), makeWorker({ id: 'b' })],
      runs: (id) => [{ workerId: id, status: 'ok', startedAt: 1 } as never]
    })
    stubWindow({
      ...api,
      onAutomationsChanged: vi.fn((cb: typeof changed) => {
        changed = cb
        return () => {}
      })
    })
  })

  it('init() loads the last runs of EVERY worker, not only a selected one', async () => {
    const store = useSchedulerStore()
    await store.init()
    expect(api.automationsRuns).toHaveBeenCalledTimes(2)
    expect(Object.keys(store.runsByWorker).sort()).toEqual(['a', 'b'])
  })

  it('takes a pushed change: loads its runs, adds the new, drops the removed', async () => {
    const store = useSchedulerStore()
    await store.init()
    api.automationsRuns.mockClear()

    changed?.({ items: [view({ id: 'c' })], removed: ['a'] })
    await Promise.resolve()

    expect(api.automationsRuns.mock.calls.map((c) => c[0])).toEqual(['c'])
    expect(store.automations.map((a) => a.id)).toEqual(['b', 'c'])
    expect(Object.keys(store.runsByWorker).sort()).toEqual(['b', 'c'])
  })

  it('a push never takes back what the operator is still typing', async () => {
    const store = useSchedulerStore()
    await store.init()
    store.save('a', { name: 'half typed' })
    changed?.({ items: [view({ id: 'a' })], removed: [] })
    expect(store.automations.find((a) => a.id === 'a')?.name).toBe('half typed')
  })

  it('loadAllRuns() refreshes every worker', async () => {
    const store = useSchedulerStore()
    await store.init()
    api.automationsRuns.mockClear()
    await store.loadAllRuns()
    expect(api.automationsRuns).toHaveBeenCalledTimes(2)
  })
})
