/**
 * Automations P8 S-2 (AC-40): the rows of today while a run is live, in the real Scheduler shell with
 * a fake `claude`.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { JOIN_MS } from '../../src/main/automations/engine-core'
import type { BotRow, BotSaved } from '../../src/main/bots/ipc'
import type { Run } from '../../src/main/automations/types'
import { mkRealTmp } from '../helpers/tmp'

type IpcHandler = (event: unknown, ...args: never[]) => Promise<unknown>

const h = vi.hoisted(() => ({
  userDataDir: '',
  spawn: vi.fn(),
  ipc: new Map<string, (event: unknown, ...args: never[]) => Promise<unknown>>()
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: IpcHandler): void => {
      h.ipc.set(channel, fn)
    },
    on: (): void => {}
  }
}))
// The rest is real: a bot's run asks git which repository it works in.
vi.mock('../../src/main/spawn-runner', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spawnChild: h.spawn
}))
vi.mock('../../src/main/claude-cli', () => ({ resolveClaudePath: async () => '/usr/bin/claude' }))
vi.mock('../../src/main/hook-bridge', () => ({ hookSettingsBlobJson: () => null }))
vi.mock('../../src/main/bundled-skills', () => ({
  stageSkillsForTick: async () => ({ staged: null, rejected: [] })
}))

class FakeChild extends EventEmitter {
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  kill = vi.fn()
}

const realHome = process.env.HOME
let repo = ''
let stop: (() => void) | null = null

const call = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  h.ipc.get(channel)!(null, ...(args as never[])) as Promise<T>

/** Today at this local time. */
const at = (hour: number): number => new Date(2026, 11, 24, hour).getTime()

beforeEach(async () => {
  const root = mkRealTmp('harnu-bots-live-')
  h.userDataDir = path.join(root, 'data')
  repo = path.join(root, 'portal')
  for (const d of [h.userDataDir, repo]) await fs.mkdir(d)
  process.env.HOME = root
  h.ipc.clear()
  h.spawn.mockReset()
  h.spawn.mockImplementation(() => new FakeChild())
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(at(7))
  vi.resetModules()
}, 60_000)

afterEach(() => {
  stop?.()
  stop = null
  vi.useRealTimers()
  if (realHome === undefined) delete process.env.HOME
  else process.env.HOME = realHome
})

type Shell = typeof import('../../src/main/scheduler-shell')
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6]
const eight = { kind: 'times', days: EVERY_DAY, at: ['08:00', '18:00'] }
const review = { kind: 'pr', on: 'review-requested' }

/** Start Harnu with one bot in the project, at 07:00, and one routine with these triggers. */
async function boot(
  triggers: unknown[],
  over: Record<string, unknown> = {}
): Promise<{ shell: Shell; id: string }> {
  const shell = await import('../../src/main/scheduler-shell')
  const { registerBotsIpc } = await import('../../src/main/bots/ipc')
  shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
  registerBotsIpc(() => null)
  stop = shell.stopSchedulerTicker
  await shell.whenSchedulerLoaded()
  await shell.listWorkersForAgent() // waits for the boot to finish
  const saved = await call<BotSaved>('bots:save', {
    name: 'Rex',
    home: 'repo',
    folder: repo,
    who: 'Reviews.',
    connectors: [],
    newRoutines: [
      {
        name: 'Review',
        enabled: true,
        triggers,
        do: { kind: 'prompt', prompt: 'review' },
        ...over
      }
    ]
  })
  return { shell, id: saved.row.routines[0] }
}

const day = async (): Promise<string[]> =>
  (await call<BotRow[]>('bots:list'))[0].today.map((r) =>
    `${new Date(r.at).getHours()} ${r.state} ${r.line ?? ''}`.trim()
  )

const runsOf = async (id: string): Promise<Run[]> => {
  const { loadRuns } = await import('../../src/main/scheduler-store')
  return (await loadRuns(id)) as Run[]
}

/** The run started last, or the nth, ends with this sentence, or fails with this error. */
async function finish(id: string, said: string, failed = false, nth = -1): Promise<void> {
  const had = (await runsOf(id)).length
  const child = h.spawn.mock.results.at(nth)!.value as FakeChild
  const result = failed ? said : `x\nresult: ${said}`
  child.stdout.emit('data', JSON.stringify({ type: 'result', result, is_error: failed }))
  child.emit('exit', failed ? 1 : 0)
  await vi.waitFor(async () => expect(await runsOf(id)).toHaveLength(had + 1))
}

/** Look at the clock at this moment; `spawned` runs have started by then, in all. */
async function beat(shell: Shell, now: number, spawned: number): Promise<void> {
  vi.setSystemTime(now)
  await shell.runEngine('beat')
  await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(spawned))
}

async function reviewRequested(shell: Shell, now: number, spawned: number): Promise<void> {
  const { publishAutomationEvent } = await import('../../src/main/automations/event-sources')
  vi.setSystemTime(now)
  await publishAutomationEvent({
    kind: 'pr',
    on: 'review-requested',
    folder: repo,
    subject: 'pr:org/repo#418',
    key: 'pr:org/repo#418:review-requested:4be1c02',
    line: 'Trigger: review requested',
    facts: { login: 'teammate' },
    mine: false,
    at: now
  })
  await beat(shell, now + JOIN_MS, spawned)
}

it('lists the day: a time that is done stays done while an event run is live', async () => {
  const { shell, id } = await boot([eight, review])
  await beat(shell, at(8) + 1000, 1)
  expect(await day()).toEqual(['8 running', '18 next'])
  await finish(id, 'Planned the day')
  const done = ['8 done Planned the day', '18 next']
  expect(await day()).toEqual(done)

  await reviewRequested(shell, at(12), 2)
  expect(await day()).toEqual(done)
  await finish(id, 'Reviewed it')
  expect(await day()).toEqual([done[0], '12 done Reviewed it', done[1]])
})

it('every run stores what started it, and a missed time keeps its row', async () => {
  vi.setSystemTime(at(4))
  const { shell, id } = await boot([eight, every(180), review], { ifMissed: 'run-once' })
  await beat(shell, at(7), 1)
  await finish(id, 'First look')
  // The computer slept through 08:00, and the interval is due as well: the run is for 08:00.
  await beat(shell, at(11), 2)
  expect(await day()).toEqual(['7 done First look', '8 running', '18 next'])
  await finish(id, 'Planned late')
  await reviewRequested(shell, at(12), 3)
  await finish(id, 'Reviewed it')
  vi.setSystemTime(at(13))
  await shell.runAutomationNow(id)
  await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(4))
  expect(await day()).toContain('13 running')
  await finish(id, 'On demand')

  expect((await runsOf(id)).map((r) => r.startedBy)).toEqual([
    { by: 'interval' },
    { by: 'time', at: at(8) },
    { by: 'event' },
    { by: 'now', at: at(13) }
  ])
  expect(await day()).toEqual([
    '7 done First look',
    '8 done Planned late',
    '12 done Reviewed it',
    '13 done On demand',
    '18 next'
  ])
})

it('Run now leaves a missed time missed, and one that is due its own run', async () => {
  const { shell, id } = await boot([eight], { ifMissed: 'skip' })
  await beat(shell, at(12), 0)
  await shell.runAutomationNow(id)
  await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(1))
  await finish(id, 'On demand')
  expect(await day()).toEqual(['8 missed', '12 done On demand', '18 next'])

  // Pressed at 18:00, before Harnu looked at the clock.
  vi.setSystemTime(at(18) + 5000)
  await shell.runAutomationNow(id)
  await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(2))
  await beat(shell, at(18) + 20_000, 2)
  await finish(id, 'Again')
  await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(3))
  await finish(id, 'Closed the day')
  expect(await day()).toEqual([
    '8 missed',
    '12 done On demand',
    '18 done Closed the day',
    '18 done Again'
  ])
})

/** Press Run now at `now`; `spawned` runs have started by then, in all. */
async function runNow(shell: Shell, id: string, now: number, spawned: number): Promise<void> {
  vi.setSystemTime(now)
  await shell.runAutomationNow(id)
  await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(spawned))
}
const every = (everyMinutes: number): unknown => ({ kind: 'interval', everyMinutes })
const causes = async (id: string): Promise<unknown[]> => (await runsOf(id)).map((r) => r.startedBy)

it('Run now does not use up a time that is due, also with an interval', async () => {
  const { shell, id } = await boot([eight, every(180)])
  await runNow(shell, id, at(8) + 5000, 1)
  await beat(shell, at(8) + 30_000, 1)
  await finish(id, 'On demand')
  await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(2))
  expect(await day()).toEqual(['8 running', '8 done On demand', '18 next'])
  await finish(id, 'Planned the day')
  await beat(shell, at(8) + 90_000, 2)
  expect(await causes(id)).toEqual([
    { by: 'now', at: at(8) + 5000 },
    { by: 'time', at: at(8) }
  ])
  expect(await day()).toEqual(['8 done Planned the day', '8 done On demand', '18 next'])
})

it('Run now does not use up a time that came while the project waits to retry', async () => {
  const { shell, id } = await boot([eight, every(59)])
  await beat(shell, at(8) - 60_000, 1)
  vi.setSystemTime(at(8) - 30_000)
  await finish(id, 'API Error: 529 Overloaded', true)
  // The retry is a minute later, so 08:00 cannot start yet.
  await beat(shell, at(8) + 5000, 1)
  await runNow(shell, id, at(8) + 10_000, 2)
  await finish(id, 'On demand')
  await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(3))
  await finish(id, 'Planned the day')
  await beat(shell, at(8) + 90_000, 3)
  expect((await causes(id)).slice(1)).toEqual([
    { by: 'now', at: at(8) + 10_000 },
    { by: 'time', at: at(8) }
  ])
  expect(await day()).toContain('8 done Planned the day')
})

it('Run now leaves a time that waits for its turn waiting', async () => {
  const { shell, id } = await boot([eight, every(180)])
  vi.setSystemTime(at(8) + 60_000)
  const pending = { key: `time:${at(8)}`, line: 'times', at: at(8) }
  await shell.putAutomation(id, (prev) => ({
    ...prev!,
    perFolder: { [repo]: { lastRunAt: at(8), failureStreak: 0, seenKeys: [], pending } }
  }))
  await runNow(shell, id, at(8) + 70_000, 1)
  await finish(id, 'On demand')
  await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(2))
  await finish(id, 'Planned the day')
  expect(await day()).toEqual(['8 done Planned the day', '8 done On demand', '18 next'])
})

it('Run now in many projects: one without a free slot keeps the time it is owed', async () => {
  const { shell, id } = await boot([eight])
  const folders = ['a', 'b', 'c'].map((n) => path.join(path.dirname(repo), n))
  for (const f of folders) await fs.mkdir(f)
  const [stored] = (await shell.readAutomations()).automations
  await shell.putAutomation('many', () => {
    const { ownerBot: _bot, ...plain } = stored
    void _bot
    return { ...plain, id: 'many', folders, perFolder: {} }
  })
  await shell.putAutomation(id, (prev) => ({ ...prev!, enabled: false }))

  await runNow(shell, 'many', at(8) + 5000, 2)
  for (let i = 0; i < 5; i++) {
    await vi.waitFor(() => expect(h.spawn.mock.results.length).toBeGreaterThan(i))
    await finish('many', 'done', false, i)
  }
  await beat(shell, at(8) + 60_000, 5)
  const forEight = (await runsOf('many')).filter((r) => r.startedBy?.by === 'time')
  expect(forEight.map((r) => r.folder).sort()).toEqual(folders)
})

it.each([
  ['a time that is owed', 'run-once', { by: 'time', at: at(8) }, '8 done Planned the day'],
  ['nothing', 'skip', { by: 'now', at: at(12) }, '12 done Planned the day']
])('Try again starts one run, for %s', async (_name, ifMissed, startedBy, row) => {
  const { shell, id } = await boot([eight, every(600)], { ifMissed })
  await shell.putAutomation(id, (prev) => ({
    ...prev!,
    perFolder: {
      [repo]: {
        lastRunAt: at(7),
        failureStreak: 3,
        seenKeys: [],
        paused: { why: 'failures', since: at(7) }
      }
    }
  }))
  await beat(shell, at(8) + 5000, 0)
  vi.setSystemTime(at(12))
  await shell.tryAgain(id)
  await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(1))
  await finish(id, 'Planned the day')
  await beat(shell, at(12) + 60_000, 1)
  expect(await causes(id)).toEqual([startedBy])
  expect(await day()).toContain(row)
})

it('a retry is for the time that failed', async () => {
  const { shell, id } = await boot([eight])
  await beat(shell, at(8) + 1000, 1)
  await finish(id, 'API Error: 529 Overloaded', true)
  expect((await day())[0]).toContain('8 done API Error')
  await beat(shell, at(8) + 180_000, 2)
  await finish(id, 'Planned the day')
  expect((await runsOf(id)).map((r) => r.startedBy)).toEqual([
    { by: 'time', at: at(8) },
    { by: 'time', at: at(8) }
  ])
  expect(await day()).toEqual(['8 done Planned the day', '18 next'])
})

it('a run on boot is for the time it makes up, or for none', async () => {
  const { plan } = await import('../../src/main/automations/engine-core')
  const a = (ifMissed: 'run-once' | 'skip'): never =>
    ({
      id: 'a',
      enabled: true,
      triggers: [eight],
      conditions: [],
      do: { kind: 'prompt', prompt: 'p' },
      folders: [repo],
      ifMissed,
      runOnBoot: true,
      perFolder: { [repo]: { lastRunAt: at(7), failureStreak: 0, seenKeys: [] } }
    }) as never
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const startedBy = (ifMissed: 'run-once' | 'skip'): unknown =>
    plan([a(ifMissed)], { reason: 'boot', missing: new Set() }, at(9), tz, []).start[0].startedBy
  expect(startedBy('run-once')).toEqual({ by: 'time', at: at(8) })
  expect(startedBy('skip')).toEqual({ by: 'boot' })
})

it('stores when a routine was created, and no later save changes it', async () => {
  const { shell, id } = await boot([eight])
  const created = async (): Promise<unknown> =>
    (
      JSON.parse(await fs.readFile(path.join(h.userDataDir, 'automations.json'), 'utf8')) as {
        automations: { createdAt?: number }[]
      }
    ).automations[0].createdAt
  expect(await created()).toBe(at(7))
  vi.setSystemTime(at(9))
  await shell.putAutomation(id, (prev) => ({ ...prev!, name: 'New name' }))
  expect(await created()).toBe(at(7))
})

it('a routine created at noon did not miss the morning', async () => {
  vi.setSystemTime(at(12))
  await boot([eight])
  expect(await day()).toEqual(['18 next'])
})
