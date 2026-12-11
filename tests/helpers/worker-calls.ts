/**
 * Automations P4 S-8 removed the old screen's `scheduler:list`, `:save`, `:delete`, `:runNow`,
 * `:tryAgain`, `:stop` and `:runs` channels (spec "Window to main"). The main-side tests that drove
 * a worker through them now call the functions those channels called, the same ones the
 * `automations:*` handlers call, so what they prove about the engine and the store is unchanged.
 *
 * `save` keeps the old channel's rule: a draft never moves the pin or the pause, a new id starts
 * from `newWorker`, and an automation a worker cannot describe is left alone.
 *
 * Pass the `scheduler-shell` module the test imported (after its own `vi.resetModules()`), so the
 * helper talks to that same instance.
 */
import { randomUUID } from 'node:crypto'
import type { Worker } from '../../src/main/scheduler-core'

type Shell = typeof import('../../src/main/scheduler-shell')

export interface WorkerCalls {
  list(): Promise<Worker[]>
  save(draft: Partial<Worker>): Promise<Worker[]>
  remove(id: string): Promise<Worker[]>
  runNow(id: string): Promise<void>
  stop(id: string): Promise<void>
  tryAgain(id: string): Promise<Worker[]>
  runs(id: string): Promise<Array<{ status: string; startedAt: number } & Record<string, unknown>>>
}

export async function workerCalls(shell: Shell): Promise<WorkerCalls> {
  const { fromWorker, toWorker } = await import('../../src/main/automations/migrate')
  const { newWorker } = await import('../../src/main/scheduler-core')
  const { loadRuns } = await import('../../src/main/scheduler-store')

  // The old channels awaited the whole boot (`ready`, which seeds `lastRunAt` after the load), not
  // only the load `readAutomations` waits for. `listWorkersForAgent` awaits `ready`.
  const list = async (): Promise<Worker[]> => {
    await shell.listWorkersForAgent()
    return (await shell.readAutomations()).automations.flatMap((a) => toWorker(a) ?? [])
  }

  return {
    list,
    async save(draft) {
      const id = draft.id && draft.id.length > 0 ? draft.id : randomUUID()
      const { pinnedAt: _pin, paused: _pause, ...plain } = draft
      void _pin
      void _pause
      await shell.putAutomation(id, (prev) => {
        if (!prev) return fromWorker({ ...newWorker(id), ...plain, id })
        const base = toWorker(prev)
        return base ? fromWorker({ ...base, ...plain, id }, prev) : prev
      })
      return list()
    },
    async remove(id) {
      await shell.deleteAutomation(id)
      return list()
    },
    async runNow(id) {
      if ((await shell.readAutomations()).automations.some((a) => a.id === id))
        await shell.runAutomationNow(id)
    },
    stop: (id) => shell.stopAutomationRun(id),
    tryAgain: (id) => shell.tryAgain(id),
    runs: async (id) => (await loadRuns(id)) as never
  }
}
