// @vitest-environment jsdom
/**
 * T545 D6, D-10: the Scheduler names the client a worker runs on, only when it is not the default
 * one, and shows a save the client refuses inline instead of leaving the refused value on screen.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { workerClientName, clientRefusalText } from '../src/renderer/src/lib/scheduler-client'
import { useSchedulerStore } from '../src/renderer/src/stores/scheduler'
import type { Worker } from '../src/main/scheduler-core'

const COPILOT = { displayName: 'Copilot CLI', experimental: true }

describe('workerClientName', () => {
  it('is null for a worker with no provider: a Claude-only install renders as before', () => {
    expect(workerClientName(undefined, undefined)).toBeNull()
    expect(
      workerClientName('claude', { displayName: 'Claude Code', experimental: false })
    ).toBeNull()
  })
  it("names another client by its display name, or its id when the list doesn't know it", () => {
    expect(workerClientName('copilot', COPILOT)).toBe('Copilot CLI')
    expect(workerClientName('copilot', undefined)).toBe('copilot')
  })
})

describe('clientRefusalText', () => {
  it('reads the refusal out of an IPC rejection', () => {
    const err = new Error(
      'Error invoking remote method \'scheduler:save\': WorkerClientRefusedError: MODEL_NOT_RECOGNIZED: Copilot CLI does not take the model "haiku".'
    )
    expect(clientRefusalText(err)).toBe('Copilot CLI does not take the model "haiku".')
  })
  it('is null for any other error', () => {
    expect(clientRefusalText(new Error('EACCES: permission denied'))).toBeNull()
    expect(clientRefusalText('nope')).toBeNull()
  })
})

function makeWorker(overrides: Partial<Worker> = {}): Worker {
  return {
    id: 'w1',
    name: 'Worker One',
    enabled: true,
    prompt: 'do the thing',
    folder: '/repo',
    everyMinutes: 5,
    runOnBoot: false,
    model: 'auto',
    effort: 'low',
    mode: 'observe',
    timeoutSeconds: 60,
    carryLastResult: false,
    failureStreak: 0,
    provider: 'copilot',
    ...overrides
  }
}

describe('scheduler store and a worker client', () => {
  let schedulerSave: ReturnType<typeof vi.fn>
  let schedulerList: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    schedulerSave = vi.fn()
    schedulerList = vi.fn()
    ;(globalThis as unknown as { window: { api: unknown } }).window = {
      api: { schedulerSave, schedulerList }
    }
  })
  afterEach(() => {
    vi.useRealTimers()
    delete (globalThis as unknown as { window?: unknown }).window
  })

  it("keeps the worker's provider through a form save", async () => {
    const store = useSchedulerStore()
    store.workers = [makeWorker()]
    schedulerSave.mockResolvedValue([makeWorker({ name: 'Renamed' })])
    store.save('w1', { name: 'Renamed' })
    await vi.advanceTimersByTimeAsync(300)
    expect(schedulerSave).toHaveBeenCalledWith(expect.objectContaining({ provider: 'copilot' }))
  })

  it('a refused save shows the reason and puts back what main holds', async () => {
    const store = useSchedulerStore()
    store.workers = [makeWorker()]
    schedulerSave.mockRejectedValue(
      new Error(
        "Error invoking remote method 'scheduler:save': WorkerClientRefusedError: ACT_NOT_SUPPORTED: Copilot CLI runs observe workers only."
      )
    )
    schedulerList.mockResolvedValue([makeWorker()])
    store.save('w1', { mode: 'act' })
    expect(store.workers[0].mode).toBe('act')
    await vi.advanceTimersByTimeAsync(300)
    expect(store.saveRefusal('w1')).toBe('Copilot CLI runs observe workers only.')
    expect(store.workers[0].mode).toBe('observe')

    schedulerSave.mockResolvedValue([makeWorker({ name: 'ok' })])
    store.save('w1', { name: 'ok' })
    await vi.advanceTimersByTimeAsync(300)
    expect(store.saveRefusal('w1')).toBeNull()
  })
})
