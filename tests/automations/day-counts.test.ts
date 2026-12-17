/**
 * Automations P4 S-2 (AC-6): the day counts behind the 14-day bars, the right slot and "{n} useful
 * runs this week". Run files keep 200 records per automation, so the counts are kept on their own,
 * in `<userData>/automation-days.json`, and rebuilt from run files only when that file is missing
 * or unreadable.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fsSync from 'node:fs'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import {
  DAYS_KEPT,
  localDayKey,
  msUntilLocalMidnight,
  openDayCounts,
  recordRun,
  rebuildDayCounts,
  summarizeDays,
  type CountedRun,
  type DayCountsFile
} from '../../src/main/automations/day-counts'
import type { AutomationList, AutomationsChange } from '../../src/main/automations/ipc'
import { realTmpdir } from '../helpers/tmp'

type IpcHandler = (event: unknown, ...args: never[]) => Promise<unknown>

const h = vi.hoisted(() => ({
  userDataDir: '',
  ipc: new Map<string, (event: unknown, ...args: never[]) => Promise<unknown>>(),
  quit: [] as Array<() => void>
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir,
    on: (event: string, fn: () => void): void => {
      if (event === 'before-quit') h.quit.push(fn)
    }
  },
  dialog: {},
  clipboard: { writeText: (): void => {} },
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: IpcHandler): void => {
      h.ipc.set(channel, fn)
    },
    on: (): void => {}
  }
}))
vi.mock('../../src/main/claude-cli', () => ({ resolveClaudePath: async () => null }))

/** A local time: `day` days from 2026-12-01, at `hour`. */
const at = (day: number, hour = 10, minute = 0): number =>
  new Date(2026, 11, 1 + day, hour, minute).getTime()

const run = (over: Partial<CountedRun> & Pick<CountedRun, 'startedAt'>): CountedRun => ({
  workerId: 'a1',
  endedAt: over.startedAt + 1000,
  status: 'ok',
  asked: true,
  useful: false,
  ...over
})

const empty = (): DayCountsFile => ({ version: 1, automations: {} })

describe('persist and rebuild', () => {
  describe('the counts', () => {
    it('counts each kind on the local day the run started, today last', () => {
      const now = at(13, 18)
      let file = empty()
      file = recordRun(file, run({ startedAt: at(13, 9), useful: true }), '/p')
      file = recordRun(file, run({ startedAt: at(13, 10) }), '/p')
      file = recordRun(file, run({ startedAt: at(12, 10), status: 'error', useful: false }), '/p')
      file = recordRun(file, run({ startedAt: at(12, 11), status: 'skipped' }), '/p')
      file = recordRun(
        file,
        run({ startedAt: at(11, 11), asked: undefined, useful: undefined }),
        '/p'
      )
      const s = summarizeDays(file, 'a1', now)
      expect(s.days).toHaveLength(DAYS_KEPT)
      expect(s.days.at(-1)).toEqual({
        date: localDayKey(now),
        useful: 1,
        nothing: 1,
        failed: 0,
        skipped: 0,
        unknown: 0
      })
      expect(s.days.at(-2)).toMatchObject({ failed: 1, skipped: 1, useful: 0 })
      expect(s.days.at(-3)).toMatchObject({ unknown: 1, useful: 0, nothing: 0 })
      expect(s.days[0].date).toBe(localDayKey(at(0)))
      expect(s.lastUsefulAt).toBe(at(13, 9) + 1000)
      expect(s.usefulThisWeek).toBe(1)
    })

    it('a day of only runs from before the update is unknown, never useful', () => {
      let file = empty()
      for (let i = 0; i < 5; i++) {
        file = recordRun(
          file,
          { workerId: 'a1', startedAt: at(13, i), endedAt: at(13, i), status: 'ok' },
          '/p'
        )
      }
      const s = summarizeDays(file, 'a1', at(13, 20))
      expect(s.days.at(-1)).toMatchObject({ unknown: 5, useful: 0, nothing: 0 })
      expect(s.lastUsefulAt).toBeUndefined()
      expect(s.usefulThisWeek).toBe(0)
    })

    it('sums projects for the automation, keeps each project its own week', () => {
      let file = empty()
      file = recordRun(file, run({ startedAt: at(13), useful: true, folder: '/a' }), '/a')
      file = recordRun(file, run({ startedAt: at(13), useful: true, folder: '/b' }), '/a')
      file = recordRun(file, run({ startedAt: at(12), useful: true }), '/a')
      // Eight days ago: in the bars, not in the week.
      file = recordRun(file, run({ startedAt: at(5), useful: true, folder: '/b' }), '/a')
      const s = summarizeDays(file, 'a1', at(13, 20))
      expect(s.days.at(-1)?.useful).toBe(2)
      expect(s.days.at(-9)?.useful).toBe(1)
      expect(s.usefulThisWeek).toBe(3)
      expect(s.projects).toEqual({ '/a': { usefulThisWeek: 2 }, '/b': { usefulThisWeek: 1 } })
    })

    it('forgets what is older than 14 days', () => {
      let file = empty()
      file = recordRun(file, run({ startedAt: at(0), useful: true }), '/p')
      expect(summarizeDays(file, 'a1', at(13)).days[0].useful).toBe(1)
      const later = summarizeDays(file, 'a1', at(14))
      expect(later.days.every((d) => d.useful === 0)).toBe(true)
      expect(later.days[0].date).toBe(localDayKey(at(1)))
    })

    it('an automation with no runs has 14 empty days', () => {
      const s = summarizeDays(empty(), 'none', at(13))
      expect(s.days).toHaveLength(DAYS_KEPT)
      expect(
        s.days.every((d) => d.useful + d.nothing + d.failed + d.skipped + d.unknown === 0)
      ).toBe(true)
      expect(s).toMatchObject({ usefulThisWeek: 0, projects: {} })
      expect(s.lastUsefulAt).toBeUndefined()
    })

    it('rebuilds from run files, each line in its project, old lines unknown', () => {
      const file = rebuildDayCounts(
        [
          {
            id: 'a1',
            firstFolder: '/a',
            runs: [
              { workerId: 'a1', startedAt: at(13), endedAt: at(13), status: 'ok' },
              run({ startedAt: at(13, 11), useful: true, folder: '/b' })
            ]
          }
        ],
        at(13, 20)
      )
      const s = summarizeDays(file, 'a1', at(13, 20))
      expect(s.days.at(-1)).toMatchObject({ unknown: 1, useful: 1 })
      expect(s.projects).toEqual({ '/a': { usefulThisWeek: 0 }, '/b': { usefulThisWeek: 1 } })
    })

    it('the next local midnight is never now, and never more than a day away', () => {
      expect(msUntilLocalMidnight(at(3, 23, 59))).toBe(60_000)
      expect(msUntilLocalMidnight(at(3, 0, 0))).toBe(24 * 3600_000)
    })
  })

  describe('the file', () => {
    let dir = ''
    let file = ''
    beforeEach(async () => {
      dir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-days-'))
      file = path.join(dir, 'automation-days.json')
    })
    afterEach(async () => {
      await fs.rm(dir, { recursive: true, force: true })
    })

    const noRuns = async (): Promise<[]> => []

    it('survives a restart unchanged, without reading a run file', async () => {
      const now = (): number => at(13, 20)
      const first = await openDayCounts(file, noRuns, { now })
      first.record(run({ startedAt: at(13), useful: true }), '/p')
      first.record(run({ startedAt: at(12), status: 'timeout' }), '/p')
      await first.flush()
      const before = first.summary('a1')
      first.close()

      const rebuild = vi.fn(noRuns)
      const second = await openDayCounts(file, rebuild, { now })
      expect(second.rebuilt).toBeUndefined()
      expect(rebuild).not.toHaveBeenCalled()
      expect(second.summary('a1')).toEqual(before)
      second.close()
    })

    it('writes at most once a minute, and at quit', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const store = await openDayCounts(file, noRuns, { now: () => at(13, 20) })
        await fs.rm(file, { force: true })
        store.record(run({ startedAt: at(13), useful: true }), '/p')
        store.record(run({ startedAt: at(13) }), '/p')
        expect(fsSync.existsSync(file)).toBe(false)
        await vi.advanceTimersByTimeAsync(59_000)
        expect(fsSync.existsSync(file)).toBe(false)
        await vi.advanceTimersByTimeAsync(1_000)
        await vi.waitFor(() => expect(fsSync.existsSync(file)).toBe(true))
        const onDisk = JSON.parse(await fs.readFile(file, 'utf8')) as DayCountsFile
        expect(Object.keys(onDisk.automations)).toEqual(['a1'])

        store.record(run({ startedAt: at(13), status: 'error' }), '/p')
        store.flushSync()
        const atQuit = JSON.parse(await fs.readFile(file, 'utf8')) as DayCountsFile
        expect(atQuit).toEqual(store.state())
        store.close()
      } finally {
        vi.useRealTimers()
      }
    })

    it('rebuilds from run files when the file is missing', async () => {
      const store = await openDayCounts(
        file,
        async () => [
          { id: 'a1', firstFolder: '/p', runs: [run({ startedAt: at(13), useful: true })] }
        ],
        { now: () => at(13, 20) }
      )
      expect(store.rebuilt).toBe('missing')
      expect(store.summary('a1').usefulThisWeek).toBe(1)
      // Written at once, so the next boot does not rebuild again.
      expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual(store.state())
      store.close()
    })

    it('moves a present but unreadable file aside and rebuilds', async () => {
      for (const bad of ['{ not json', JSON.stringify({ version: 9, automations: {} })]) {
        await fs.writeFile(file, bad)
        const store = await openDayCounts(
          file,
          async () => [{ id: 'a1', firstFolder: '/p', runs: [run({ startedAt: at(13) })] }],
          { now: () => at(13, 20) }
        )
        expect(store.rebuilt).toBe('corrupt')
        expect(await fs.readFile(`${file}.corrupt`, 'utf8')).toBe(bad)
        expect(store.summary('a1').days.at(-1)?.nothing).toBe(1)
        expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual(store.state())
        store.close()
      }
    })

    it('drops an automation, moves a project to the chosen folder, drops a project', async () => {
      const store = await openDayCounts(file, noRuns, { now: () => at(13, 20) })
      store.record(run({ workerId: 'a1', startedAt: at(13), useful: true, folder: '/old' }), '/old')
      store.record(run({ workerId: 'a1', startedAt: at(13), useful: true, folder: '/new' }), '/old')
      store.record(run({ workerId: 'a2', startedAt: at(13), useful: true, folder: '/old' }), '/old')
      store.record(run({ workerId: 'a3', startedAt: at(13), useful: true, folder: '/x' }), '/x')

      // Choose folder: every named automation's `/old` counts go to `/new`, summed.
      store.moveFolder('/old', '/new', ['a1', 'a2'])
      expect(store.summary('a1').projects).toEqual({ '/new': { usefulThisWeek: 2 } })
      expect(store.summary('a2').projects).toEqual({ '/new': { usefulThisWeek: 1 } })
      expect(store.summary('a1').usefulThisWeek).toBe(2)

      // Remove it here.
      store.dropFolder('a1', '/new')
      expect(store.summary('a1').projects).toEqual({})
      expect(store.summary('a1').usefulThisWeek).toBe(0)

      // Delete.
      store.removeAutomation('a3')
      expect(store.state().automations.a3).toBeUndefined()
      await store.flush()
      const onDisk = JSON.parse(await fs.readFile(file, 'utf8')) as DayCountsFile
      expect(Object.keys(onDisk.automations).sort()).toEqual(['a2'])
      store.close()
    })

    it('a 5-minute automation in 3 projects keeps 14 days after its run file rolled over', async () => {
      const folders = ['/p1', '/p2', '/p3']
      const now = (): number => at(13, 23, 55)
      const store = await openDayCounts(file, noRuns, { now })
      const all: CountedRun[] = []
      for (let t = at(0, 0, 0); t <= now(); t += 5 * 60_000) {
        for (const folder of folders) {
          const r = run({ startedAt: t, folder, useful: new Date(t).getMinutes() === 0 })
          all.push(r)
          store.record(r, '/p1')
        }
      }
      await store.flush()
      const kept = store.summary('a1')
      store.close()
      expect(kept.days.every((d) => d.useful === 72 && d.nothing === 792)).toBe(true)

      // The run file holds only its last 200 lines: a rebuild from it could not give 14 days...
      const rolledOver = async (): Promise<
        Array<{ id: string; firstFolder: string; runs: CountedRun[] }>
      > => [{ id: 'a1', firstFolder: '/p1', runs: all.slice(-200) }]
      expect(
        summarizeDays(rebuildDayCounts(await rolledOver(), now()), 'a1', now()).days[0].nothing
      ).toBe(0)
      // ...and the kept counts do not need one.
      const reopened = await openDayCounts(file, rolledOver, { now })
      expect(reopened.rebuilt).toBeUndefined()
      expect(reopened.summary('a1')).toEqual(kept)
      reopened.close()
    })
  })

  describe('automations:list', () => {
    let pushes: AutomationsChange[] = []
    let stop: (() => void) | null = null
    let folders: string[] = []

    const call = <T>(channel: string, ...args: unknown[]): Promise<T> =>
      h.ipc.get(channel)!(null, ...(args as never[])) as Promise<T>

    const daysFile = (): string => path.join(h.userDataDir, 'automation-days.json')
    const runsFile = (id: string): string =>
      path.join(h.userDataDir, 'scheduler-runs', `${id}.jsonl`)

    async function boot(): Promise<void> {
      const mine: AutomationsChange[] = []
      pushes = mine
      vi.resetModules()
      h.ipc.clear()
      h.quit.length = 0
      const shell = await import('../../src/main/scheduler-shell')
      const { registerAutomationsIpc } = await import('../../src/main/automations/ipc')
      shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
      registerAutomationsIpc(
        () =>
          ({
            isDestroyed: () => false,
            webContents: { send: (_c: string, change: AutomationsChange) => mine.push(change) }
          }) as never
      )
      stop = shell.stopSchedulerTicker
      await shell.whenSchedulerLoaded()
    }

    /** What `before-quit` does, then a fresh process. */
    async function restart(): Promise<void> {
      for (const fn of h.quit) fn()
      stop?.()
      await boot()
    }

    beforeEach(async () => {
      h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-days-ipc-'))
      folders = ['a', 'b', 'c'].map((n) => path.join(h.userDataDir, n))
      for (const f of folders) await fs.mkdir(f)
      await boot()
    })

    afterEach(() => {
      stop?.()
      stop = null
      vi.useRealTimers()
    })

    const save = (name: string, extra: Record<string, unknown> = {}): Promise<{ id: string }> =>
      call('automations:save', {
        name,
        triggers: [{ kind: 'interval', everyMinutes: 30 }],
        do: { kind: 'prompt', prompt: 'look' },
        folders: [folders[0]],
        ...extra
      })

    it('returns days, lastUsefulAt and usefulThisWeek, and reads no run file', async () => {
      const { id } = await save('counted', { folders: [folders[0], folders[1]] })
      // `claude` is missing, so each run is recorded as a failure without a process.
      await call('automations:runNow', id)
      await vi.waitFor(async () => {
        const [a] = (await call<AutomationList>('automations:list')).items
        expect(a.days.at(-1)?.failed).toBe(2)
      })
      const reads = vi.spyOn(fs, 'readFile')
      const [a] = (await call<AutomationList>('automations:list')).items
      expect(reads.mock.calls.filter(([p]) => String(p).includes('scheduler-runs'))).toEqual([])
      reads.mockRestore()
      expect(a.days).toHaveLength(DAYS_KEPT)
      expect(a.days.at(-1)).toMatchObject({ date: localDayKey(Date.now()), failed: 2, useful: 0 })
      expect(a.usefulThisWeek).toBe(0)
      expect(a.lastUsefulAt).toBeUndefined()
      expect(a.projects.map((p) => p.usefulThisWeek)).toEqual([0, 0])
    })

    it('keeps the counts over a restart, even with the run file gone', async () => {
      const { id } = await save('kept')
      await call('automations:runNow', id)
      await vi.waitFor(async () => {
        const [a] = (await call<AutomationList>('automations:list')).items
        expect(a.days.at(-1)?.failed).toBe(1)
      })
      const before = (await call<AutomationList>('automations:list')).items[0].days
      await fs.rm(runsFile(id))
      await restart()
      expect((await call<AutomationList>('automations:list')).items[0].days).toEqual(before)
    })

    it('rebuilds from run files when the file is missing; old runs count as unknown', async () => {
      const { id } = await save('old')
      const now = Date.now()
      await fs.mkdir(path.dirname(runsFile(id)), { recursive: true })
      const old = {
        workerId: id,
        folder: folders[0],
        startedAt: now,
        endedAt: now,
        durationMs: 0,
        status: 'ok',
        result: 'PR 292 opened',
        terminalReason: '',
        numTurns: 1,
        costUsd: 0,
        tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 },
        denials: []
      }
      await fs.writeFile(runsFile(id), `${JSON.stringify(old)}\n${JSON.stringify(old)}\n`)
      for (const fn of h.quit) fn()
      await fs.rm(daysFile(), { force: true })
      stop?.()
      await boot()
      const [a] = (await call<AutomationList>('automations:list')).items
      expect(a.days.at(-1)).toMatchObject({ unknown: 2, useful: 0, nothing: 0 })
      expect(a.usefulThisWeek).toBe(0)
      expect(a.lastUsefulAt).toBeUndefined()
      expect(fsSync.existsSync(daysFile())).toBe(true)

      // Unreadable: moved aside, rebuilt the same way.
      for (const fn of h.quit) fn()
      stop?.()
      await fs.writeFile(daysFile(), 'garbage')
      await boot()
      expect(await fs.readFile(`${daysFile()}.corrupt`, 'utf8')).toBe('garbage')
      expect((await call<AutomationList>('automations:list')).items[0].days.at(-1)?.unknown).toBe(2)
    })

    it('deleting an automation removes its counts', async () => {
      const { id } = await save('gone')
      await call('automations:runNow', id)
      await vi.waitFor(async () => {
        const [a] = (await call<AutomationList>('automations:list')).items
        expect(a.days.at(-1)?.failed).toBe(1)
      })
      await call('automations:delete', id)
      for (const fn of h.quit) fn()
      const onDisk = JSON.parse(await fs.readFile(daysFile(), 'utf8')) as DayCountsFile
      expect(onDisk.automations[id]).toBeUndefined()
    })

    // Delta 2: every door that deletes an automation drops its counts, the agent ones included.
    it.each([
      // P4 S-8: the old `scheduler:delete` went with the old screen; the window deletes here.
      ['automations:delete', (id: string): Promise<unknown> => call('automations:delete', id)],
      [
        'delete_worker (deleteWorkerForAgent)',
        async (id: string): Promise<unknown> =>
          (await import('../../src/main/scheduler-shell')).deleteWorkerForAgent(id)
      ],
      [
        'delete_automation (deleteAutomationForAgent)',
        async (id: string): Promise<unknown> =>
          (await import('../../src/main/scheduler-shell')).deleteAutomationForAgent(id)
      ]
    ])('deleting through %s removes its counts (delta 2)', async (_door, del) => {
      const { id } = await save('gone')
      await call('automations:runNow', id)
      await vi.waitFor(async () => {
        const [a] = (await call<AutomationList>('automations:list')).items
        expect(a.days.at(-1)?.failed).toBe(1)
      })
      await del(id)
      for (const fn of h.quit) fn()
      const onDisk = JSON.parse(await fs.readFile(daysFile(), 'utf8')) as DayCountsFile
      expect(onDisk.automations[id]).toBeUndefined()
    })

    it('Choose folder moves a project’s counts, Remove it here drops them', async () => {
      const shell = await import('../../src/main/scheduler-shell')
      const { id } = await save('moved', { folders: [folders[0], folders[1]] })
      await call('automations:runNow', id)
      await vi.waitFor(async () => {
        const [a] = (await call<AutomationList>('automations:list')).items
        expect(a.days.at(-1)?.failed).toBe(2)
      })
      shell.moveAutomationDays(folders[0], folders[2], [id])
      shell.dropAutomationDays(id, folders[1])
      for (const fn of h.quit) fn()
      const onDisk = JSON.parse(await fs.readFile(daysFile(), 'utf8')) as DayCountsFile
      expect(Object.keys(onDisk.automations[id])).toEqual([folders[2]])
    })

    /** Run every project of `id` once and wait until `n` runs are counted today. */
    async function runAndCount(id: string, n: number): Promise<void> {
      await call('automations:runNow', id)
      await vi.waitFor(async () => {
        const a = (await call<AutomationList>('automations:list')).items.find((x) => x.id === id)
        const today = a?.days.at(-1)
        expect((today?.failed ?? 0) + (today?.skipped ?? 0)).toBe(n)
      })
    }

    /**
     * Delete `folder` and run it once, so its project pauses and a folder-gone row appears. A run is
     * counted before its tick has ended, and Run now skips a project that is still busy: ask again
     * until it names the folder among those it will run.
     */
    async function goneRow(id: string, folder: string): Promise<string> {
      await fs.rm(folder, { recursive: true, force: true })
      await vi.waitFor(async () => {
        expect(await call<string[]>('automations:runNow', id, folder)).toContain(folder)
      })
      const rowId = `folder-gone:${folder}`
      await vi.waitFor(async () => {
        const rows = await call<Array<{ id: string }>>('automations:needs')
        expect(rows.map((r) => r.id)).toContain(rowId)
      })
      return rowId
    }

    const onDisk = async (): Promise<DayCountsFile> => {
      for (const fn of h.quit) fn()
      return JSON.parse(await fs.readFile(daysFile(), 'utf8')) as DayCountsFile
    }

    it('needsAct Choose folder moves the counts to the picked folder (delta 1)', async () => {
      const [a, b, picked] = folders
      const { id } = await save('chosen', { folders: [a, b] })
      await runAndCount(id, 2)
      const rowId = await goneRow(id, b)

      expect(
        await call('automations:needsAct', { rowId, action: 'chooseFolder', folder: picked })
      ).toEqual({ ok: true })
      const kept = (await onDisk()).automations[id]
      expect(Object.keys(kept).sort()).toEqual([a, picked].sort())
      expect(Object.values(kept[picked].days)[0]).toMatchObject({ failed: 1 })
    })

    it('needsAct Remove it here drops that project’s counts (delta 1)', async () => {
      const [a, b] = folders
      const { id } = await save('removed', { folders: [a, b] })
      await runAndCount(id, 2)
      const rowId = await goneRow(id, b)

      expect(await call('automations:needsAct', { rowId, action: 'removeHere' })).toEqual({
        ok: true
      })
      expect(Object.keys((await onDisk()).automations[id])).toEqual([a])
    })

    it('rolls the day over at local midnight with one push', async () => {
      stop?.()
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
        shouldAdvanceTime: true
      })
      vi.setSystemTime(new Date(2026, 11, 9, 23, 59, 30))
      await boot()
      await save('nightly', { enabled: false })
      await vi.advanceTimersByTimeAsync(300)
      await vi.waitFor(() => expect(pushes.length).toBeGreaterThan(0))
      const before = (await call<AutomationList>('automations:list')).items[0].days.at(-1)?.date
      pushes.length = 0

      await vi.advanceTimersByTimeAsync(31_000)
      await vi.waitFor(() => expect(pushes).toHaveLength(1))
      await vi.advanceTimersByTimeAsync(1_000)
      expect(pushes).toHaveLength(1)
      const [item] = pushes[0].items
      expect(before).toBe('2026-12-09')
      expect(item.days.at(-1)?.date).toBe('2026-12-10')
      expect(item.days.at(-2)?.date).toBe('2026-12-09')
    })
  })
})
