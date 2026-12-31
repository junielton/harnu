/**
 * Automations P3 S-4: the engine. The decisions are checked against `plan` with a fake clock; the
 * blocks named "in the app" drive the Scheduler shell on a throwaway `userData`, with a fake `claude`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import {
  JOIN_MS,
  applyPlan,
  nextRunAt,
  plan,
  projectKey,
  type OwnRunGuard,
  type Plan,
  type PlanReason
} from '../../src/main/automations/engine-core'
import {
  cardMovedEvent,
  fileChangedEvent,
  stepClosers,
  stepDoneEvents,
  type AutomationEvent
} from '../../src/main/automations/events-core'
import {
  OWN_RUN_TAIL_MS,
  beginRun,
  endRun,
  handleRunToolHook,
  isBusy,
  isOwn,
  linkRunSession,
  resetRunLedgerForTests,
  withRunInterval
} from '../../src/main/automations/run-ledger'
import { fromWorker } from '../../src/main/automations/migrate'
import { parseAutomationsFile, type StoredAutomation } from '../../src/main/automations/store'
import { newWorker } from '../../src/main/scheduler-core'
import type { Run } from '../../src/main/automations/types'
import { realTmpdir } from '../helpers/tmp'
import { workerCalls, type WorkerCalls } from '../helpers/worker-calls'

const h = vi.hoisted(() => ({
  userDataDir: '',
  spawn: vi.fn(),
  power: new Map<string, () => void>(),
  ipc: new Map<string, (...args: unknown[]) => unknown>()
}))

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: (): string => h.userDataDir },
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown): void => {
      h.ipc.set(channel, fn)
    },
    on: (): void => {}
  },
  powerMonitor: {
    on: (event: string, fn: () => void): void => {
      h.power.set(event, fn)
    },
    removeListener: (event: string): void => {
      h.power.delete(event)
    }
  }
}))
vi.mock('../../src/main/spawn-runner', () => ({ spawnChild: h.spawn }))
vi.mock('../../src/main/claude-cli', () => ({ resolveClaudePath: async () => '/usr/bin/claude' }))
vi.mock('../../src/main/hook-bridge', () => ({ hookSettingsBlobJson: () => null }))
vi.mock('../../src/main/bundled-skills', () => ({
  stageSkillsForTick: async () => ({ staged: null, rejected: [] })
}))

const TZ = 'UTC'
const MIN = 60_000
const BEAT = 30_000
const WWW = '/org/proj/www'
/** A Monday. */
const at = (hhmm: string, day = '2026-12-07'): number => Date.parse(`${day}T${hhmm}Z`)

function automation(over: Partial<StoredAutomation> = {}): StoredAutomation {
  return {
    id: 'a1',
    name: 'sweep',
    enabled: true,
    subject: 'upkeep',
    origin: { by: 'operator' },
    triggers: [{ kind: 'interval', everyMinutes: 30 }],
    conditions: [],
    do: { kind: 'prompt', prompt: 'look' },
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

const weekdaysAt = (...times: string[]): StoredAutomation['triggers'] => [
  { kind: 'times', days: [1, 2, 3, 4, 5], at: times }
]

const ran = (lastRunAt: number): StoredAutomation['perFolder'][string] => ({
  lastRunAt,
  failureStreak: 0,
  seenKeys: []
})

/** The engine's loop with the process taken out: plan, then keep what the plan says to keep. */
function world(...automations: StoredAutomation[]) {
  const w = {
    automations,
    lookedAt: undefined as number | undefined,
    beat(
      now: number,
      opts: {
        reason?: PlanReason
        running?: string[]
        missing?: string[]
        worksIn?: string
      } = {}
    ): Plan {
      const p = plan(
        w.automations,
        {
          reason: opts.reason ?? 'beat',
          missing: new Set(opts.missing),
          lookedAt: w.lookedAt,
          workerIn: (folder) => folder === opts.worksIn
        },
        now,
        TZ,
        opts.running ?? []
      )
      w.lookedAt = now
      w.automations = applyPlan(w.automations, p)
      return p
    },
    of: (folder = WWW, id = 'a1') => w.automations.find((a) => a.id === id)!.perFolder[folder]
  }
  return w
}

const starts = (p: Plan): string[] => p.start.map((s) => `${s.automationId} ${s.folder}`)

// ── the app ─────────────────────────────────────────────────────────────────

class FakeChild extends EventEmitter {
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  kill = vi.fn()
}

let stopShell: (() => Promise<void>) | null = null

/** Boot the real shell on an `automations.json` holding `automations`, at the fake time `now`. */
async function bootApp(
  now: number,
  automations: StoredAutomation[],
  opts: { runs?: Run[]; file?: string } = {}
) {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(now)
  vi.resetModules()
  h.spawn.mockReset()
  h.spawn.mockImplementation(() => new FakeChild())
  h.power.clear()
  await fs.writeFile(
    path.join(h.userDataDir, 'automations.json'),
    opts.file ?? JSON.stringify({ version: 1, automations })
  )
  for (const run of opts.runs ?? []) {
    await fs.mkdir(path.join(h.userDataDir, 'scheduler-runs'), { recursive: true })
    await fs.appendFile(
      path.join(h.userDataDir, 'scheduler-runs', `${run.workerId}.jsonl`),
      JSON.stringify(run) + '\n'
    )
  }
  const shell = await import('../../src/main/scheduler-shell')
  const store = await import('../../src/main/scheduler-store')
  const dispatch = vi.fn(async () => ({}))
  shell.registerScheduler(() => null, { dispatch } as never)
  stopShell = async () => {
    shell.stopSchedulerTicker()
    // A run still on its way would spawn into the next test's `h.spawn` (BUG-22).
    await shell.whenSchedulerSettled()
  }
  await shell.whenSchedulerLoaded()
  await shell.listWorkersForAgent() // waits for the boot to finish
  const folderState = async (folder: string, id = 'a1') =>
    (await shell.readAutomations()).automations.find((a) => a.id === id)!.perFolder[folder]
  return {
    shell,
    dispatch,
    folderState,
    runs: (id = 'a1') => store.loadRuns(id) as Promise<Run[]>,
    beat: async (ms = BEAT): Promise<void> => {
      vi.setSystemTime(Date.now() + ms)
      await shell.runEngine('beat')
    }
  }
}

/** The project folders the fake `claude` was started in, from spawn call `from` on. */
const spawnedIn = (from = 0): string[] =>
  h.spawn.mock.calls.slice(from).map((c) => (c[2] as { cwd: string }).cwd)

/** Runs started by the same look spawn in no fixed order. */
const inAnyOrder = (folders: string[]): string[] => [...folders].sort()

const finished = new Set<FakeChild>()

/** End every live fake process, failing the ones in `failing`, and wait for their runs. */
async function finishAll(app: Awaited<ReturnType<typeof bootApp>>, failing: string[] = []) {
  const live = h.spawn.mock.results
    .map((r, i) => ({ child: r.value as FakeChild, cwd: spawnedIn()[i] }))
    .filter((c) => !finished.has(c.child))
  if (live.length === 0) return
  const before = (await app.runs()).length
  for (const { child, cwd } of live) {
    finished.add(child)
    const failed = failing.includes(cwd)
    child.stdout.emit('data', JSON.stringify({ type: 'result', result: failed ? 'boom' : 'ok' }))
    child.emit('exit', failed ? 1 : 0)
  }
  await app.shell.whenSchedulerSettled()
  expect((await app.runs()).length).toBe(before + live.length)
}

async function projectFolders(...names: string[]): Promise<string[]> {
  const folders = names.map((n) => path.join(h.userDataDir, n))
  for (const f of folders) await fs.mkdir(f)
  return folders
}

async function tmpUserData(): Promise<void> {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-engine-'))
}

afterEach(async () => {
  await stopShell?.()
  stopShell = null
  vi.useRealTimers()
})

// ── AC-8 ────────────────────────────────────────────────────────────────────

describe('condition fails', () => {
  const morning = automation({
    triggers: weekdaysAt('08:30'),
    conditions: [{ kind: 'hours', from: '09:00', to: '10:00' }],
    perFolder: { [WWW]: ran(at('08:30', '2026-12-04')) }
  })

  it('starts nothing and consumes the slot with one condition skip', () => {
    const w = world(morning)
    const p = w.beat(at('08:30:10'))

    expect(p.start).toEqual([])
    expect(p.skip).toEqual([{ automationId: 'a1', folder: WWW, skipReason: 'condition' }])
    expect(w.of().lastRunAt).toBe(at('08:30'))
  })

  it('writes nothing more for that slot over 10 beats', () => {
    const w = world(morning)
    w.beat(at('08:30:10'))

    for (let i = 1; i <= 10; i++) {
      expect(w.beat(at('08:30:10') + i * BEAT)).toMatchObject({ start: [], skip: [], update: [] })
    }
  })

  it('in the app: no process, one skipped run in the history, nothing after 10 beats', async () => {
    await tmpUserData()
    const now = at('12:00')
    const local = (ms: number): string => new Date(ms).toTimeString().slice(0, 5)
    const app = await bootApp(now, [
      automation({
        folders: [h.userDataDir],
        conditions: [{ kind: 'hours', from: local(now + 60 * MIN), to: local(now + 120 * MIN) }]
      })
    ])

    for (let i = 0; i < 11; i++) await app.beat()

    expect(h.spawn).not.toHaveBeenCalled()
    expect(await app.runs()).toMatchObject([
      { status: 'skipped', skipReason: 'condition', folder: h.userDataDir, durationMs: 0 }
    ])
  })
})

// ── AC-9 ────────────────────────────────────────────────────────────────────

describe('resume', () => {
  const morning = (over: Partial<StoredAutomation> = {}): StoredAutomation =>
    automation({
      triggers: weekdaysAt('08:30'),
      ifMissed: 'run-once',
      perFolder: { [WWW]: ran(at('08:30', '2026-12-04')) },
      ...over
    })

  it('starts one run at the resume and none at the next beat', () => {
    const w = world(morning())

    expect(starts(w.beat(at('10:00'), { reason: 'resume' }))).toEqual([`a1 ${WWW}`])
    expect(w.beat(at('10:00:30'))).toMatchObject({ start: [], skip: [], update: [] })
  })

  it('starts one run when the beat comes before the resume', () => {
    const w = world(morning())

    expect(starts(w.beat(at('10:00')))).toEqual([`a1 ${WWW}`])
    expect(w.beat(at('10:00:01'), { reason: 'resume' })).toMatchObject({ start: [], update: [] })
  })

  it.each(['beat', 'resume'] as const)(
    'with Skip it starts none and writes no run, %s first',
    (first) => {
      const w = world(morning({ ifMissed: 'skip' }))
      const second = first === 'beat' ? 'resume' : 'beat'

      expect(w.beat(at('10:00'), { reason: first })).toMatchObject({ start: [], skip: [] })
      expect(w.beat(at('10:00:30'), { reason: second })).toMatchObject({ start: [], skip: [] })
      expect(w.of().lastRunAt).toBe(at('08:30'))
    }
  )

  it('a beat starts a slot at most 60 seconds late, also with Skip it', () => {
    const onTime = world(morning({ ifMissed: 'skip' }))
    expect(starts(onTime.beat(at('08:31:00')))).toEqual([`a1 ${WWW}`])

    const late = world(morning({ ifMissed: 'skip' }))
    expect(late.beat(at('08:31:01')).start).toEqual([])
  })

  it('a project that never ran does not catch up a time from before the engine first saw it', () => {
    const w = world(morning({ perFolder: {} }))

    expect(w.beat(at('10:00'), { reason: 'resume' }).start).toEqual([])
    expect(w.of().lastRunAt).toBe(at('10:00'))
    expect(starts(w.beat(at('08:30:05', '2026-12-08')))).toEqual([`a1 ${WWW}`])
  })

  it('an interval that slept past a whole period: Skip it waits one period from the wake', () => {
    const w = world(automation({ perFolder: { [WWW]: ran(at('08:00')) } }))

    expect(w.beat(at('10:00'), { reason: 'resume' })).toMatchObject({ start: [], skip: [] })
    expect(w.beat(at('10:29:30')).start).toEqual([])
    expect(starts(w.beat(at('10:30')))).toEqual([`a1 ${WWW}`])
  })

  it('an interval only a little late still runs with Skip it', () => {
    const w = world(automation({ perFolder: { [WWW]: ran(at('08:00')) } }))

    expect(starts(w.beat(at('09:00')))).toEqual([`a1 ${WWW}`])
  })

  it('with Skip it, its own run outlasting two periods is not a sleep: it is due as soon as it ends', () => {
    const w = world(automation({ perFolder: { [WWW]: ran(at('08:00')) } }))
    const own = [projectKey('a1', WWW)]
    w.beat(at('08:00:30'), { running: own })
    for (let t = at('08:01'); t <= at('09:30'); t += BEAT) w.beat(t, { running: own })

    expect(starts(w.beat(at('09:30:30')))).toEqual([`a1 ${WWW}`])
  })

  it('with Skip it, a sleep in the middle of the day is still a miss', () => {
    const w = world(automation({ perFolder: { [WWW]: ran(at('08:00')) } }))
    w.beat(at('08:00:30'))

    expect(w.beat(at('10:00')).start).toEqual([])
    expect(w.of().lastRunAt).toBe(at('10:00'))
  })

  it('in the app: a run ending right after a wake does not hide the sleep', async () => {
    await tmpUserData()
    const folders = await projectFolders('www', 'api-gateway', 'portal')
    const app = await bootApp(at('08:00'), [
      automation({ id: 'long', folders, triggers: [{ kind: 'interval', everyMinutes: 720 }] }),
      automation({ folders: [folders[0]], perFolder: { [folders[0]]: ran(at('08:00')) } })
    ])
    await app.beat()
    expect(h.spawn).toHaveBeenCalledTimes(2)

    // Asleep for two hours; one of the two runs ends before the first beat after the wake.
    vi.setSystemTime(at('10:00'))
    ;(h.spawn.mock.results[0].value as FakeChild).emit('exit', 0)
    await app.shell.whenSchedulerSettled()
    expect(h.spawn).toHaveBeenCalledTimes(3)
    const beatAt = Date.now() + BEAT
    await app.beat()

    const skipIt = await app.folderState(folders[0])
    expect(skipIt.pending).toBeUndefined()
    expect(skipIt.lastRunAt).toBe(beatAt)
  })

  it('in the app: the resume event starts the missed run once', async () => {
    await tmpUserData()
    const local = (day: number, hour: number, min: number): number =>
      new Date(2026, 11, day, hour, min).getTime()
    const app = await bootApp(local(7, 8, 0), [
      morning({ folders: [h.userDataDir], perFolder: { [h.userDataDir]: ran(local(4, 8, 30)) } })
    ])

    vi.setSystemTime(local(7, 10, 0))
    h.power.get('resume')!()
    await app.shell.whenSchedulerSettled()
    expect(h.spawn).toHaveBeenCalledTimes(1)
    await app.beat()

    expect(h.spawn).toHaveBeenCalledTimes(1)
  })

  it('in the app: saving or switching on days and times runs nothing from before', async () => {
    await tmpUserData()
    const local = (hour: number, min: number): number => new Date(2026, 11, 7, hour, min).getTime()
    const app = await bootApp(local(10, 0), [
      morning({ id: 'off', enabled: false, folders: [h.userDataDir], perFolder: {} })
    ])

    await app.shell.putAutomation('off', (prev) => ({ ...prev!, enabled: true }))
    await app.shell.putAutomation('new', () => morning({ id: 'new', folders: [h.userDataDir] }))
    await app.beat()

    expect(h.spawn).not.toHaveBeenCalled()
    const { automations } = await app.shell.readAutomations()
    for (const a of automations) expect(a.perFolder[h.userDataDir].lastRunAt).toBe(local(10, 0))
  })
})

// ── AC-10 ───────────────────────────────────────────────────────────────────

describe('per project', () => {
  const [A, B, C] = ['/org/proj/www', '/org/api-gateway', '/org/portal']
  const three = (over: Partial<StoredAutomation> = {}): StoredAutomation =>
    automation({ folders: [A, B, C], ifMissed: 'run-once', ...over })

  it('each project is due on its own lastRunAt', () => {
    const w = world(three({ perFolder: { [A]: ran(at('08:00')), [B]: ran(at('08:20')) } }))

    expect(starts(w.beat(at('08:35')))).toEqual([`a1 ${A}`, `a1 ${C}`])
    expect(starts(w.beat(at('08:50')))).toEqual([`a1 ${B}`])
    expect([w.of(A), w.of(B), w.of(C)].map((s) => s.lastRunAt)).toEqual([
      at('08:35'),
      at('08:50'),
      at('08:35')
    ])
  })

  it('a project whose folder is gone pauses alone, and resumes when the folder returns', () => {
    const w = world(three({ folders: [A, B], perFolder: {} }))

    expect(starts(w.beat(at('08:00'), { missing: [B] }))).toEqual([`a1 ${A}`])
    expect(w.of(B).paused).toEqual({ why: 'folder-gone', since: at('08:00') })
    expect(w.beat(at('08:00:30'), { missing: [B] })).toMatchObject({ start: [], update: [] })

    expect(starts(w.beat(at('08:01')))).toEqual([`a1 ${B}`])
    expect(w.of(B).paused).toBeUndefined()
  })

  it('a missing folder never replaces a pause only the operator lifts, nor pauses what is off', () => {
    const failed = {
      failureStreak: 3,
      seenKeys: [],
      paused: { why: 'failures', since: 1 } as const
    }
    const w = world(
      three({ folders: [A], perFolder: { [A]: failed } }),
      three({ id: 'off', enabled: false, folders: [A] })
    )

    w.beat(at('08:00'), { missing: [A] })

    expect(w.of(A).paused?.why).toBe('failures')
    expect(w.of(A, 'off')).toBeUndefined()
  })

  it('next run per project: its own time, its pause, or nothing', () => {
    const a = three({
      triggers: weekdaysAt('08:30'),
      perFolder: {
        [A]: ran(at('08:30')),
        [B]: { ...ran(at('08:30')), paused: { why: 'failures', since: 1 } },
        [C]: { ...ran(at('08:30')), paused: { why: 'transient', since: 1, retryAt: at('09:00') } }
      }
    })
    const now = at('08:45')
    const tomorrow = at('08:30', '2026-12-08')

    expect(nextRunAt(a, A, now, TZ)).toBe(tomorrow)
    expect(nextRunAt(a, B, now, TZ)).toBeUndefined()
    expect(nextRunAt(a, C, now, TZ)).toBe(at('09:00'))
    expect(nextRunAt({ ...a, enabled: false }, A, now, TZ)).toBeUndefined()
    // A clock moved back an hour: the time already run is not offered again.
    expect(nextRunAt(a, A, at('07:45'), TZ)).toBe(tomorrow)
    expect(nextRunAt(three(), A, now, TZ)).toBe(0)
    expect(nextRunAt(three({ perFolder: { [A]: ran(now) } }), A, now, TZ)).toBe(now + 30 * MIN)
  })

  it('in the app: one run per project, and three real failures pause that project only', async () => {
    await tmpUserData()
    const folders = await projectFolders('www', 'api-gateway', 'portal')
    const [www] = folders
    const app = await bootApp(at('08:00'), [three({ folders })])

    /** A cadence later: two beats, so a project over the cap of 2 has its turn. */
    const cycle = async (): Promise<string[]> => {
      const from = h.spawn.mock.calls.length
      await app.beat(30 * MIN)
      await finishAll(app, [www])
      await app.beat()
      await finishAll(app, [www])
      return spawnedIn(from).sort()
    }

    for (let i = 0; i < 3; i++) expect(await cycle()).toEqual([...folders].sort())
    expect(new Set((await app.runs()).map((r) => r.folder))).toEqual(new Set(folders))
    expect((await app.folderState(www)).paused?.why).toBe('failures')
    for (const f of folders.slice(1)) {
      expect(await app.folderState(f)).toMatchObject({ failureStreak: 0 })
      expect((await app.folderState(f)).paused).toBeUndefined()
      expect((await app.folderState(f)).lastRunAt).toBeGreaterThan(at('08:00'))
    }

    expect(await cycle()).toEqual(folders.slice(1).sort())
  })

  it('in the app: a gone folder pauses that project, says so once, and resumes by itself', async () => {
    await tmpUserData()
    const folders = await projectFolders('www', 'api-gateway')
    const [www, api] = folders
    const app = await bootApp(at('08:00'), [three({ folders })])
    await fs.rm(api, { recursive: true })

    await app.beat()
    await app.beat()

    expect(spawnedIn()).toEqual([www])
    expect((await app.folderState(api)).paused?.why).toBe('folder-gone')
    expect(app.dispatch).toHaveBeenCalledTimes(1)
    expect(app.dispatch).toHaveBeenCalledWith(
      'notify.push',
      expect.objectContaining({ folderPath: api })
    )
    expect((await app.shell.readAutomations()).automations[0].enabled).toBe(true)

    await fs.mkdir(api)
    await app.beat()

    expect(spawnedIn()).toEqual([www, api])
    expect((await app.folderState(api)).paused).toBeUndefined()
  })

  it('in the app: two projects started in the same millisecond have their own run ids', async () => {
    await tmpUserData()
    const folders = await projectFolders('www', 'api-gateway')
    const app = await bootApp(at('08:00'), [three({ folders })])
    const runIds: string[] = []
    app.shell.setSchedulerCompanionProvider(async () => ({
      pluginDir: '/plugin',
      mintToken: (owner) => {
        if (owner.kind === 'tick') runIds.push(owner.runId)
        return 'token'
      }
    }))

    await app.beat()

    expect(runIds).toHaveLength(2)
    expect(new Set(runIds).size).toBe(2)
  })

  it('in the app: removing a gone project clears its pause', async () => {
    await tmpUserData()
    const [www] = await projectFolders('www')
    const gone = path.join(h.userDataDir, 'gone')
    const app = await bootApp(at('08:00'), [three({ folders: [www, gone] })])
    await app.beat()
    expect((await app.folderState(gone)).paused?.why).toBe('folder-gone')

    await app.shell.putAutomation('a1', (prev) => ({ ...prev!, folders: [www] }))

    expect((await app.folderState(gone)).paused).toBeUndefined()
  })

  it('in the app: Run now, Try again and the sign-in check each reach the right project', async () => {
    await tmpUserData()
    const folders = await projectFolders('www', 'api-gateway')
    const [www, api] = folders
    const app = await bootApp(at('08:00'), [
      three({
        folders,
        perFolder: {
          [www]: ran(at('08:00')),
          [api]: { ...ran(at('08:00')), paused: { why: 'sign-in', since: 1, service: 'claude' } }
        }
      })
    ])

    expect(await app.shell.runAutomationNow('a1', api)).toEqual([api])
    await app.shell.whenSchedulerSettled()
    expect(spawnedIn()).toEqual([api])
    await finishAll(app)

    await app.shell.putAutomation('a1', (prev) => ({
      ...prev!,
      perFolder: {
        ...prev!.perFolder,
        [api]: { ...ran(at('08:00')), paused: { why: 'sign-in', since: 1, service: 'claude' } }
      }
    }))
    app.shell.setSignInCheck(async () => true)
    expect(await app.shell.checkSignInPauses()).toEqual(['a1'])
    expect((await app.folderState(api)).paused).toBeUndefined()
    expect((await app.folderState(api)).lastRunAt).toBeUndefined()

    await app.shell.putAutomation('a1', (prev) => ({
      ...prev!,
      perFolder: {
        ...prev!.perFolder,
        [api]: { ...ran(at('08:00')), failureStreak: 3, paused: { why: 'failures', since: 1 } }
      }
    }))
    await app.shell.tryAgain('a1')
    await app.shell.whenSchedulerSettled()
    expect(spawnedIn()).toEqual([api, api])
    expect(await app.folderState(api)).toMatchObject({ failureStreak: 0 })
  })
})

// ── AC-11 ───────────────────────────────────────────────────────────────────

describe('queue', () => {
  const busy = [projectKey('x', '/org/portal'), projectKey('y', '/org/portal')]
  const due = (over: Partial<StoredAutomation> = {}): StoredAutomation =>
    automation({ perFolder: { [WWW]: ran(at('08:00')) }, ifMissed: 'run-once', ...over })

  it('a due slot waits while 2 ticks run, writing no run, and starts when one ends', () => {
    const w = world(due())

    const first = w.beat(at('08:30'), { running: busy })
    expect(first).toMatchObject({ start: [], skip: [] })
    expect(w.of()).toMatchObject({
      lastRunAt: at('08:30'),
      pending: { at: at('08:30'), line: 'interval' }
    })

    for (let i = 1; i <= 10; i++) {
      expect(w.beat(at('08:30') + i * BEAT, { running: busy })).toMatchObject({
        start: [],
        skip: [],
        update: []
      })
    }

    const freed = w.beat(at('08:36'), { reason: 'tick-end', running: busy.slice(1) })
    expect(starts(freed)).toEqual([`a1 ${WWW}`])
    expect(w.of().pending).toBeUndefined()
    // The interval counts from the start, as it does today.
    expect(w.of().lastRunAt).toBe(at('08:36'))
  })

  it("a routine of a bot waits for a worker's turn in its folder, and no run of it is lost", () => {
    const w = world(due({ ownerBot: 'rex' }), due({ id: 'a2' }))
    // Only the bot's: an operator's automation starts beside a worker as it did.
    expect(starts(w.beat(at('08:30'), { worksIn: WWW }))).toEqual([`a2 ${WWW}`])
    expect(w.of()).toMatchObject({ pending: { at: at('08:30'), line: 'interval' } })
    expect(w.beat(at('08:31'), { worksIn: WWW })).toMatchObject({ start: [], skip: [] })
    expect(starts(w.beat(at('08:32')))).toEqual([`a1 ${WWW}`])
    expect(w.of().pending).toBeUndefined()
  })

  it('a new due instant while one waits is consumed with one queued skip', () => {
    const w = world(due())
    w.beat(at('08:30'), { running: busy })

    expect(w.beat(at('09:00'), { running: busy })).toMatchObject({
      start: [],
      skip: [{ automationId: 'a1', folder: WWW, skipReason: 'queued' }]
    })
    expect(w.beat(at('09:00:30'), { running: busy }).skip).toEqual([])
    expect(w.of()).toMatchObject({ lastRunAt: at('09:00'), pending: { at: at('08:30') } })
  })

  it('the oldest waiting run starts first', () => {
    const w = world(
      due({ id: 'late', perFolder: { [WWW]: { ...ran(at('08:20')) } } }),
      due({ id: 'early' })
    )
    w.beat(at('08:30'), { running: busy })
    w.beat(at('08:50'), { running: busy })

    expect(starts(w.beat(at('08:51'), { reason: 'tick-end', running: busy.slice(1) }))).toEqual([
      `early ${WWW}`
    ])
  })

  it('only 2 of 3 due projects start at once; the third waits', () => {
    const w = world(automation({ folders: ['/org/a', '/org/b', '/org/c'] }))

    expect(starts(w.beat(at('08:00')))).toEqual(['a1 /org/a', 'a1 /org/b'])
    expect(w.of('/org/c').pending).toBeDefined()
  })

  it('a waiting run is checked again before it starts', () => {
    const w = world(due({ conditions: [{ kind: 'hours', from: '08:00', to: '09:00' }] }))
    w.beat(at('08:30'), { running: busy })

    expect(w.beat(at('09:05'), { reason: 'tick-end' })).toMatchObject({
      start: [],
      skip: [{ skipReason: 'condition' }]
    })
    expect(w.of().pending).toBeUndefined()
  })

  it('switching the automation off drops what waits', () => {
    const w = world(due())
    w.beat(at('08:30'), { running: busy })
    w.automations = w.automations.map((a) => ({ ...a, enabled: false }))

    expect(w.beat(at('08:31')).start).toEqual([])
    expect(w.of().pending).toBeUndefined()
  })

  it('a project still running its own tick: an interval waits as it does today', () => {
    const w = world(due())

    expect(w.beat(at('08:30'), { running: [projectKey('a1', WWW)] })).toMatchObject({
      start: [],
      skip: [],
      update: []
    })
  })

  it('a project still running its own tick: a clock time waits in the queue', () => {
    const w = world(
      due({
        triggers: weekdaysAt('08:30'),
        ifMissed: 'skip',
        perFolder: { [WWW]: ran(at('07:00')) }
      })
    )

    expect(w.beat(at('08:30'), { running: [projectKey('a1', WWW)] }).start).toEqual([])
    expect(starts(w.beat(at('08:40'), { reason: 'tick-end' }))).toEqual([`a1 ${WWW}`])
  })

  it('in the app: the third project waits with no run line and starts when a tick ends', async () => {
    await tmpUserData()
    const folders = await projectFolders('www', 'api-gateway', 'portal')
    const app = await bootApp(at('08:00'), [automation({ folders })])

    await app.beat()
    expect(inAnyOrder(spawnedIn())).toEqual(inAnyOrder(folders.slice(0, 2)))
    await app.beat()
    expect(await app.runs()).toEqual([])
    expect((await app.folderState(folders[2])).pending).toBeDefined()

    const child = h.spawn.mock.results[0].value as FakeChild
    child.emit('exit', 0)

    await app.shell.whenSchedulerSettled()
    expect(inAnyOrder(spawnedIn())).toEqual(inAnyOrder(folders))
    expect((await app.folderState(folders[2])).pending).toBeUndefined()
    expect((await app.runs()).map((r) => r.status)).not.toContain('skipped')
  })

  it('in the app: Run now over 3 projects runs each once, 2 at a time, even switched off', async () => {
    await tmpUserData()
    const folders = await projectFolders('www', 'api-gateway', 'portal')
    const app = await bootApp(at('08:00'), [automation({ folders, enabled: false })])

    const firstTwo = inAnyOrder(folders.slice(0, 2))
    expect(await app.shell.runAutomationNow('a1')).toEqual(folders)
    await app.shell.whenSchedulerSettled()
    expect(inAnyOrder(spawnedIn())).toEqual(firstTwo)
    await app.beat()
    expect(inAnyOrder(spawnedIn())).toEqual(firstTwo)

    const child = h.spawn.mock.results[0].value as FakeChild
    child.emit('exit', 0)

    await app.shell.whenSchedulerSettled()
    expect(inAnyOrder(spawnedIn())).toEqual(inAnyOrder(folders))
  })
})

// ── AC-12 ───────────────────────────────────────────────────────────────────

describe('unchanged', () => {
  /** What `schedulers.json` held, as the migration turns it into an automation. */
  const migrated = (everyMinutes: number, over: Record<string, unknown> = {}): StoredAutomation => {
    const worker = {
      ...newWorker('a1'),
      name: 'sweep',
      folder: WWW,
      prompt: 'look',
      enabled: true,
      everyMinutes,
      ...over
    }
    return fromWorker(worker, undefined, { by: 'migrated' })
  }

  /** The rule before the engine: on a beat, due once `lastRunAt + everyMinutes` has passed. */
  function today(beats: number[], everyMinutes: number, lastRunAt?: number): number[] {
    return beats.filter((t) => {
      if (lastRunAt !== undefined && t < lastRunAt + everyMinutes * MIN) return false
      lastRunAt = t
      return true
    })
  }

  const span = (from: number, to: number): number[] =>
    Array.from({ length: Math.floor((to - from) / BEAT) + 1 }, (_, i) => from + i * BEAT)
  // The app opens at 08:00, the computer sleeps at 09:30 and wakes at 14:00.
  const BEATS = [...span(at('08:00:30'), at('09:30')), ...span(at('14:00:10'), at('16:00'))]

  const cases = [1, 7, 45, 720].flatMap((every) => [
    { every, last: undefined, kind: 'never run' },
    { every, last: at('07:58'), kind: 'run before the update' }
  ])

  it.each(cases)(
    'an interval of $every minutes ($kind) starts at the same instants, sleep included',
    ({ every, last }) => {
      for (const resumeFirst of [true, false]) {
        const w = world({
          ...migrated(every),
          perFolder: last === undefined ? {} : { [WWW]: ran(last) }
        })
        const started: number[] = []
        const look = (t: number, reason: PlanReason = 'beat'): void => {
          if (w.beat(t, { reason }).start.length > 0) started.push(t)
        }
        look(at('08:00'), 'boot')
        for (const t of BEATS) {
          if (t === at('14:00:10') && resumeFirst) look(at('14:00'), 'resume')
          look(t)
          if (t === at('14:00:10') && !resumeFirst) look(at('14:00:11'), 'resume')
        }

        expect(started).toEqual(today(BEATS, every, last))
      }
    }
  )

  it.each([
    ['an overdue interval', migrated(30, { runOnBoot: true }), ran(at('05:00'))],
    ['a worker that never ran', migrated(30, { runOnBoot: true }), undefined],
    [
      'a missed clock time',
      { ...migrated(30, { runOnBoot: true }), triggers: weekdaysAt('07:00') },
      ran(at('07:00', '2026-12-04'))
    ]
  ] as const)('runOnBoot starts once at boot, not twice: %s', (_name, a, state) => {
    const w = world({ ...a, perFolder: state ? { [WWW]: { ...state } } : {} })

    expect(starts(w.beat(at('08:00'), { reason: 'boot' }))).toEqual([`a1 ${WWW}`])
    for (const t of span(at('08:00:30'), at('08:20'))) expect(w.beat(t).start).toEqual([])
  })

  it('every runOnBoot project starts at boot, also past the cap of 2, as before', () => {
    const folders = ['/org/a', '/org/b', '/org/c']
    const w = world({ ...migrated(30, { runOnBoot: true }), folders })

    expect(w.beat(at('08:00'), { reason: 'boot' }).start).toHaveLength(3)
  })

  it('a paused or switched-off runOnBoot worker does not start at boot', () => {
    const paused = world({
      ...migrated(30, { runOnBoot: true }),
      perFolder: {
        [WWW]: { failureStreak: 3, seenKeys: [], paused: { why: 'failures', since: 1 } }
      }
    })
    const off = world(migrated(30, { runOnBoot: true, enabled: false }))

    expect(paused.beat(at('08:00'), { reason: 'boot' }).start).toEqual([])
    expect(off.beat(at('08:00'), { reason: 'boot' }).start).toEqual([])
  })

  it('a run left waiting at quit does not come back as a second one', () => {
    const waiting = { key: `time:${at('07:30')}`, line: 'interval', at: at('07:30') }
    const interval = world({
      ...migrated(30),
      perFolder: { [WWW]: { ...ran(at('07:30')), pending: waiting } }
    })

    expect(interval.beat(at('08:00'), { reason: 'boot' }).start).toEqual([])
    expect(interval.of().pending).toBeUndefined()
    expect(starts(interval.beat(at('08:00:30')))).toEqual([`a1 ${WWW}`])
  })

  it('a clock time left waiting at quit still runs once with Run once', () => {
    const waiting = { key: `time:${at('07:00')}`, line: 'times', at: at('07:00') }
    const perFolder = { [WWW]: { ...ran(at('07:00')), pending: waiting } }
    const base = { ...migrated(30), triggers: weekdaysAt('07:00'), perFolder }

    expect(starts(world(base).beat(at('08:00'), { reason: 'boot' }))).toEqual([`a1 ${WWW}`])
    expect(
      world({ ...base, ifMissed: 'skip' }).beat(at('08:00'), { reason: 'boot' }).start
    ).toEqual([])
  })

  const history = (folder: string, startedAt: number, status: Run['status'] = 'ok'): Run => ({
    workerId: 'a1',
    folder,
    startedAt,
    endedAt: startedAt,
    durationMs: 0,
    status,
    result: '',
    terminalReason: '',
    numTurns: 0,
    costUsd: 0,
    tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 },
    denials: []
  })

  it('in the app: the clock continues from the run history', async () => {
    await tmpUserData()
    const app = await bootApp(
      at('08:00'),
      [automation({ folders: [h.userDataDir], ifMissed: 'run-once' })],
      { runs: [history(h.userDataDir, at('07:40'))] }
    )

    expect((await app.folderState(h.userDataDir)).lastRunAt).toBe(at('07:40'))
    await app.beat(10 * MIN - BEAT)
    expect(h.spawn).not.toHaveBeenCalled()
    await app.beat()
    expect(h.spawn).toHaveBeenCalledTimes(1)
  })

  it('in the app: an overdue runOnBoot worker starts once', async () => {
    await tmpUserData()
    const app = await bootApp(
      at('08:00'),
      [automation({ folders: [h.userDataDir], runOnBoot: true, ifMissed: 'run-once' })],
      { runs: [history(h.userDataDir, at('05:00'))] }
    )

    await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(1))
    await finishAll(app)
    for (let i = 0; i < 5; i++) await app.beat()

    expect(h.spawn).toHaveBeenCalledTimes(1)
  })
})

// ── Delta 1 (leader): what S-3 promised stays true ──────────────────────────

describe('delta 1', () => {
  // P4 S-8: the old screen's `scheduler:*` channels are gone; these call what they called.
  const calls = (app: { shell: Parameters<typeof workerCalls>[0] }): Promise<WorkerCalls> =>
    workerCalls(app.shell)

  it('a read-only store plans nothing', () => {
    const p = plan(
      [automation({ runOnBoot: true })],
      { reason: 'boot', missing: new Set(), readOnly: true },
      at('08:00'),
      TZ,
      []
    )

    expect(p).toEqual({ start: [], skip: [], pending: [], gone: [], update: [] })
  })

  it('in the app: a read-only store starts nothing and saves nothing', async () => {
    await tmpUserData()
    const file = JSON.stringify({
      version: 99,
      automations: [automation({ folders: [h.userDataDir], runOnBoot: true })]
    })
    const app = await bootApp(at('08:00'), [], { file })

    await app.beat()
    h.power.get('resume')!()
    await app.beat(60 * MIN)
    await expect(app.shell.runAutomationNow('a1')).rejects.toThrow(/version 99/)
    const c = await calls(app)
    await expect(c.save({ id: 'a1', name: 'x' })).rejects.toThrow(/version 99/)
    // The only run on boot has no stagger delay, so by now its start would be under way: wait for it.
    await app.shell.whenSchedulerSettled()

    expect(h.spawn).not.toHaveBeenCalled()
    expect(await fs.readFile(path.join(h.userDataDir, 'automations.json'), 'utf8')).toBe(file)
  })

  const records = [
    { lastRunAt: at('07:00'), failureStreak: 0, seenKeys: [{ key: 'seen-www', at: at('07:00') }] },
    { lastRunAt: at('06:00'), failureStreak: 1, seenKeys: [{ key: 'seen-api', at: at('06:00') }] }
  ]
  async function twoProjects() {
    await tmpUserData()
    const folders = await projectFolders('www', 'api-gateway')
    const original = automation({
      folders,
      ifMissed: 'run-once',
      origin: { by: 'session', sessionId: 'session-1' },
      triggers: [{ kind: 'interval', everyMinutes: 30 }, ...weekdaysAt('23:00')],
      conditions: [{ kind: 'hours', from: '00:00', to: '23:59' }],
      perFolder: { [folders[0]]: records[0], [folders[1]]: records[1] }
    })
    const app = await bootApp(at('12:00'), [original])
    const stored = async () => (await app.shell.readAutomations()).automations[0]
    return { app, folders, original, stored }
  }

  it('in the app: nothing the engine or a worker-shaped write loses', async () => {
    const { app, original, folders, stored } = await twoProjects()

    await app.beat()
    await finishAll(app)
    const c = await calls(app)
    await c.save({ id: 'a1', name: 'renamed' })
    await app.shell.setWorkerPinned('a1', true)
    await c.tryAgain('a1')

    const after = await stored()
    expect(after).toMatchObject({
      name: 'renamed',
      folders,
      ifMissed: 'run-once',
      origin: original.origin,
      triggers: original.triggers,
      conditions: original.conditions
    })
    folders.forEach((f, i) => expect(after.perFolder[f].seenKeys).toEqual(records[i].seenKeys))
  })

  it('in the app: moving the first project onto a listed one keeps that project’s record', async () => {
    const { app, folders, stored } = await twoProjects()
    const [, api] = folders

    await (await calls(app)).save({ id: 'a1', folder: api })

    const after = await stored()
    expect(after.folders).toEqual([api])
    expect(after.perFolder[api]).toEqual(records[1])
  })

  it('in the app: a days-and-times automation fires, and a delete removes it', async () => {
    await tmpUserData()
    const local = (day: number, hour: number, min: number): number =>
      new Date(2026, 11, day, hour, min).getTime()
    const app = await bootApp(local(7, 8, 0), [
      automation({
        folders: [h.userDataDir],
        triggers: weekdaysAt('08:30'),
        perFolder: { [h.userDataDir]: ran(local(4, 8, 30)) }
      })
    ])

    await app.beat(30 * MIN)

    expect(h.spawn).toHaveBeenCalledTimes(1)
    await finishAll(app)
    await app.shell.deleteAutomation('a1')
    expect((await app.shell.readAutomations()).automations).toEqual([])
  })
})

// ── a store someone edited by hand ──────────────────────────────────────────

describe('hand-edited store', () => {
  it('a cadence that is not a number never runs; one under a minute counts as a minute', () => {
    const broken = world(
      automation({
        triggers: [{ kind: 'interval', everyMinutes: 'often' as unknown as number }],
        perFolder: { [WWW]: ran(at('07:00')) }
      })
    )
    expect(broken.beat(at('08:00')).start).toEqual([])

    const zero = world(
      automation({
        triggers: [{ kind: 'interval', everyMinutes: 0 }],
        perFolder: { [WWW]: ran(at('08:00')) }
      })
    )
    expect(zero.beat(at('08:00:30')).start).toEqual([])
  })

  it('a days-and-times trigger that is not valid is ignored, the rest still runs', () => {
    const w = world(
      automation({ triggers: [{ kind: 'times', days: [], at: ['25:99'] }] }),
      automation({ id: 'a2' })
    )

    expect(starts(w.beat(at('08:00')))).toEqual([`a2 ${WWW}`])
  })

  it('a lastRunAt or a waiting run that is not one is dropped on reading', () => {
    const perFolder = {
      [WWW]: { lastRunAt: 'yesterday', pending: { line: 'times' }, failureStreak: 0, seenKeys: [] }
    }
    const { state } = parseAutomationsFile(
      JSON.stringify({ version: 1, automations: [{ ...automation(), perFolder }] })
    )

    expect(state.automations[0].perFolder[WWW]).toEqual({ failureStreak: 0, seenKeys: [] })
  })
})

// ── who is due (the cases `dueWorkers` held before the engine) ──────────────

describe('who is due', () => {
  it('an interval is due once its cadence has passed, and not before', () => {
    const w = world(automation({ perFolder: { [WWW]: ran(at('08:00')) } }))

    expect(w.beat(at('08:29:30')).start).toEqual([])
    expect(starts(w.beat(at('08:30')))).toEqual([`a1 ${WWW}`])
  })

  it.each([
    ['switched off', { enabled: false }],
    ['with no prompt', { do: { kind: 'prompt', prompt: '' } }],
    ['with a blank prompt', { do: { kind: 'prompt', prompt: '   \n\t ' } }]
  ] as const)('never an automation %s, and it holds no slot', (_name, over) => {
    const w = world(
      automation(over as Partial<StoredAutomation>),
      automation({ id: 'a2' }),
      automation({ id: 'a3' })
    )

    expect(starts(w.beat(at('08:00')))).toEqual([`a2 ${WWW}`, `a3 ${WWW}`])
  })

  it('a configured automation that never ran is due on the first beat', () => {
    expect(starts(world(automation()).beat(at('08:00')))).toEqual([`a1 ${WWW}`])
  })

  it('a transient retry runs at its retry time, before its cadence', () => {
    const w = world(
      automation({
        perFolder: {
          [WWW]: {
            ...ran(at('08:00')),
            paused: { why: 'transient', since: at('08:00'), retryAt: at('08:01'), attempts: 1 }
          }
        }
      })
    )

    expect(w.beat(at('08:00:59')).start).toEqual([])
    expect(starts(w.beat(at('08:01')))).toEqual([`a1 ${WWW}`])
  })

  it.each(['sign-in', 'failures'] as const)('a %s pause blocks a due automation', (why) => {
    const w = world(
      automation({
        perFolder: { [WWW]: { failureStreak: 0, seenKeys: [], paused: { why, since: 0 } } }
      })
    )

    expect(w.beat(at('08:00')).start).toEqual([])
  })
})

// ── T90: a run's own changes ────────────────────────────────────────────────

describe('T90 own-run guard', () => {
  const T = at('10:00')
  const FILE = `${WWW}/notes.md`
  const CARD = `${WWW}/.harnu/memory/roadmap/T1-x.md`
  let disk: Map<string, number>

  beforeEach(() => {
    disk = new Map()
    resetRunLedgerForTests({
      stat: async (file) => (disk.has(file) ? { mtimeMs: disk.get(file)! } : null),
      realpath: async (file) => file
    })
  })

  const guard = (now: number): OwnRunGuard => ({
    busy: (id, folder) => isBusy(id, folder, now),
    own: (id, folder, probes) => isOwn(id, folder, probes, now)
  })

  /** One look with events, the ledger as the guard and `running` as the live run keys. */
  function eventWorld(...automations: StoredAutomation[]) {
    const w = {
      automations,
      look(now: number, events: AutomationEvent[] = [], running: string[] = []): Plan {
        const p = plan(
          w.automations,
          {
            reason: 'event',
            missing: new Set(),
            lookedAt: now - BEAT,
            events,
            guard: guard(now)
          },
          now,
          TZ,
          running
        )
        w.automations = applyPlan(w.automations, p)
        return p
      },
      of: (id = 'a1') => w.automations.find((a) => a.id === id)!.perFolder[WWW]
    }
    return w
  }

  const fileAuto = (id = 'a1'): StoredAutomation =>
    automation({ id, mode: 'act', triggers: [{ kind: 'file', path: 'notes.md' }] })
  const fileEv = (mtimeMs: number, now: number): AutomationEvent =>
    fileChangedEvent({
      folder: WWW,
      triggerPath: 'notes.md',
      changed: 'notes.md',
      mtimeMs,
      at: now,
      writes: [{ file: FILE, mtimeMs }]
    })
  async function runWrites(sid: string, file: string, mtimeMs: number, now: number) {
    disk.set(file, mtimeMs)
    await handleRunToolHook(
      'PostToolUse',
      { session_id: sid, tool_name: 'Write', tool_input: { file_path: file }, tool_use_id: 't' },
      now
    )
  }
  const skips = (p: Plan) => p.skip.map((s) => s.skipReason)

  it('own file write is skipped', async () => {
    const w = eventWorld(fileAuto())
    beginRun('r1', { automationId: 'a1', folder: WWW }, T)
    await runWrites('r1', FILE, T + 1_000, T + 1_000)
    endRun('r1', T + 2_000)

    const now = T + 2_000 + OWN_RUN_TAIL_MS
    const p = w.look(now, [fileEv(T + 1_000, now)])
    expect(p.start).toEqual([])
    expect(p.skip).toEqual([
      expect.objectContaining({
        automationId: 'a1',
        skipReason: 'own-run',
        trigger: expect.objectContaining({ line: 'Trigger: file changed · notes.md' })
      })
    ])
    // Seen, so the same change never fires again.
    expect(w.of().seenKeys.map((k) => k.key)).toContain(fileEv(T + 1_000, now).key)
    expect(w.of().queue).toBeUndefined()
  })

  it('own card and step are skipped', async () => {
    const cardAuto = automation({
      id: 'a1',
      mode: 'act',
      triggers: [{ kind: 'card', on: 'moved', to: 'review' }]
    })
    const stepAuto = automation({
      id: 'a2',
      triggers: [{ kind: 'mission', on: 'step-done' }]
    })
    const w = eventWorld(cardAuto, stepAuto)
    beginRun('r1', { automationId: 'a1', folder: WWW }, T)
    beginRun('r2', { automationId: 'a2', folder: WWW }, T)
    // a1's run moves the card through a verb on its credential (the verb's interval reads the clock).
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T + 2_000)
    let cardMtime = 0
    try {
      await withRunInterval('run:r1', async () => {
        cardMtime = Date.now()
      })
    } finally {
      vi.useRealTimers()
    }
    // a2's run started a verifier, whose settle closed the step.
    linkRunSession('verifier', 'run:r2')
    endRun('r1', T + 5_000)
    endRun('r2', T + 5_000)

    const now = T + 5_000 + OWN_RUN_TAIL_MS
    const card = cardMovedEvent(
      { status: 'in-progress' },
      { id: 'T1', slug: 'T1-x', status: 'review', mtimeMs: cardMtime, file: CARD },
      WWW,
      now
    )!
    const closers = stepClosers([
      {
        id: 'stp-1',
        acs: [{ by: 'session', settled: { at: new Date(T + 4_000).toISOString(), by: 'verifier' } }]
      }
    ])
    const [step] = stepDoneEvents(
      { 'stp-1': 'running' },
      { 'stp-1': 'done' },
      { folder: WWW, missionId: 'mnt-0a1b2c3d', at: now },
      closers
    )
    const p = w.look(now, [card, step])
    expect(p.start).toEqual([])
    expect(p.skip.map((s) => `${s.automationId} ${s.skipReason}`).sort()).toEqual([
      'a1 own-run',
      'a2 own-run'
    ])
  })

  it('holds events during own run', async () => {
    const w = eventWorld(fileAuto())
    beginRun('r1', { automationId: 'a1', folder: WWW }, T)
    await runWrites('r1', FILE, T + 1_000, T + 1_000)
    const running = [projectKey('a1', WWW)]

    // The run is live: the event is held, even past its join.
    let p = w.look(T + 3_000, [fileEv(T + 1_000, T + 3_000)], running)
    expect(p.start).toEqual([])
    expect(p.skip).toEqual([])
    expect(w.of().queue).toEqual([expect.objectContaining({ ownHold: expect.anything() })])
    p = w.look(T + 60_000, [], running)
    expect(p.start).toEqual([])

    // A late hook: the run writes again, and that write's hook lands after the event.
    disk.set(FILE, T + 61_000)
    p = w.look(T + 63_000, [fileEv(T + 61_000, T + 63_000)], running)
    await runWrites('r1', FILE, T + 61_000, T + 64_000)

    // The run ends; inside the tail it still holds.
    endRun('r1', T + 65_000)
    p = w.look(T + 65_000 + OWN_RUN_TAIL_MS - 1)
    expect(p.start).toEqual([])
    expect(w.of().queue).toHaveLength(1)

    // After the tail every held event is judged: both writes were the run's.
    p = w.look(T + 65_000 + OWN_RUN_TAIL_MS)
    expect(p.start).toEqual([])
    expect(skips(p)).toEqual(['own-run'])
    expect(w.of().queue).toBeUndefined()
  })

  it('other writers still start it', async () => {
    // An operator write after the run's (another mtime), during the run: held, then started.
    const w = eventWorld(fileAuto(), fileAuto('a2'))
    beginRun('r1', { automationId: 'a1', folder: WWW }, T)
    await runWrites('r1', FILE, T + 1_000, T + 1_000)
    w.look(T + 4_000, [fileEv(T + 3_500, T + 4_000)], [projectKey('a1', WWW)])
    endRun('r1', T + 10_000)
    const after = T + 10_000 + OWN_RUN_TAIL_MS + JOIN_MS
    const p = w.look(after)
    // a1 starts for the operator's write; a2 starts for every write: a1's run is not a2's.
    expect(p.start.map((s) => s.automationId).sort()).toEqual(['a1', 'a2'])
    expect(p.skip).toEqual([])
  })

  it('a run of another automation starts it', async () => {
    const w = eventWorld(fileAuto('a2'))
    beginRun('r1', { automationId: 'a1', folder: WWW }, T)
    await runWrites('r1', FILE, T + 1_000, T + 1_000)
    endRun('r1', T + 2_000)
    const now = T + 2_000 + OWN_RUN_TAIL_MS
    w.look(now, [fileEv(T + 1_000, now)])
    const p = w.look(now + JOIN_MS)
    expect(p.start.map((s) => s.automationId)).toEqual(['a2'])
  })

  it('fact step-done still starts', () => {
    const stepAuto = automation({ triggers: [{ kind: 'mission', on: 'step-done' }] })
    const w = eventWorld(stepAuto)
    beginRun('r1', { automationId: 'a1', folder: WWW }, T)
    linkRunSession('verifier', 'run:r1')
    // A fact criterion closed it (a PR merged): no closer, so no probe.
    const closers = stepClosers([
      {
        id: 'stp-1',
        acs: [
          { by: 'session', settled: { at: new Date(T).toISOString(), by: 'verifier' } },
          { by: 'fact' }
        ]
      }
    ])
    expect(closers).toEqual({})
    const [step] = stepDoneEvents(
      { 'stp-1': 'running' },
      { 'stp-1': 'done' },
      { folder: WWW, missionId: 'mnt-0a1b2c3d', at: T + 1_000 },
      closers
    )
    // While a run of it is live: not held, it waits for its join like any event.
    w.look(T + 1_000, [step], [projectKey('a1', WWW)])
    expect(w.of().queue).toEqual([expect.not.objectContaining({ ownHold: expect.anything() })])
    const p = w.look(T + 1_000 + JOIN_MS, [], [projectKey('a1', WWW)])
    expect(p.start).toEqual([
      expect.objectContaining({ automationId: 'a1', subject: step.subject })
    ])
  })

  it('a look with no guard holds and judges nothing', () => {
    const w = world(fileAuto())
    const p = plan(
      w.automations,
      { reason: 'event', missing: new Set(), lookedAt: T, events: [fileEv(T, T)] },
      T,
      TZ,
      [projectKey('a1', WWW)]
    )
    w.automations = applyPlan(w.automations, p)
    expect(w.of().queue).toEqual([expect.not.objectContaining({ ownHold: expect.anything() })])
  })
})
