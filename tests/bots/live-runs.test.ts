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
vi.mock('../../src/main/spawn-runner', () => ({ spawnChild: h.spawn }))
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

it('lists the day: a time that is done stays done while an event run is live', async () => {
  const shell = await import('../../src/main/scheduler-shell')
  const { publishAutomationEvent } = await import('../../src/main/automations/event-sources')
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
        triggers: [
          { kind: 'times', days: [0, 1, 2, 3, 4, 5, 6], at: ['08:00', '18:00'] },
          { kind: 'pr', on: 'review-requested' }
        ],
        do: { kind: 'prompt', prompt: 'review' }
      }
    ]
  })
  const [id] = saved.row.routines
  const day = async (): Promise<string[]> =>
    (await call<BotRow[]>('bots:list'))[0].today.map((r) =>
      `${new Date(r.at).getHours()} ${r.state} ${r.line ?? ''}`.trim()
    )

  // The run for 08:00, live and then finished.
  vi.setSystemTime(at(8) + 1000)
  await shell.runEngine('beat')
  expect(h.spawn).toHaveBeenCalledTimes(1)
  expect(await day()).toEqual(['8 running', '18 next'])
  const child = h.spawn.mock.results[0].value as FakeChild
  child.stdout.emit(
    'data',
    JSON.stringify({ type: 'result', subtype: 'success', result: 'x\nresult: Planned the day' })
  )
  child.emit('exit', 0)
  const { loadRuns } = await import('../../src/main/scheduler-store')
  await vi.waitFor(async () => expect((await loadRuns(id)) as Run[]).toHaveLength(1))
  const done = ['8 done Planned the day', '18 next']
  expect(await day()).toEqual(done)

  // A pull request at noon starts a run that is for no time.
  vi.setSystemTime(at(12))
  await publishAutomationEvent({
    kind: 'pr',
    on: 'review-requested',
    folder: repo,
    subject: 'pr:org/repo#418',
    key: 'pr:org/repo#418:review-requested:4be1c02',
    line: 'Trigger: review requested',
    facts: { login: 'teammate' },
    mine: false,
    at: Date.now()
  })
  vi.setSystemTime(at(12) + JOIN_MS)
  await shell.runEngine('beat')
  expect(h.spawn).toHaveBeenCalledTimes(2)
  expect(await day()).toEqual(done)
})
