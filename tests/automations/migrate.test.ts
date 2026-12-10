/**
 * Automations P3 S-3 (AC-4, PRD AC-8): the one-time move of `schedulers.json` into
 * `automations.json`.
 *
 * Boot-level, against a real userData dir with Electron mocked: what the AC promises is about the
 * two files and about what the Scheduler lists after a boot.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { Worker } from '../../src/main/scheduler-core'
import { realTmpdir } from '../helpers/tmp'

type IpcHandler = (event: unknown, ...args: never[]) => Promise<unknown>

const h = vi.hoisted(() => ({
  userDataDir: '',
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

const FOLDER = '/org/proj/www'

const full = {
  id: 'w-full',
  name: 'Nightly sweep',
  enabled: false,
  prompt: 'sweep the open pull requests',
  folder: FOLDER,
  everyMinutes: 7,
  runOnBoot: true,
  model: 'sonnet',
  effort: 'high',
  mode: 'act',
  timeoutSeconds: 900,
  carryLastResult: true,
  notifyOn: 'every',
  allowNetwork: true,
  systemPrompt: 'be terse',
  failureStreak: 2,
  pinnedAt: 123
}
const base = {
  enabled: true,
  folder: '/org/www',
  everyMinutes: 60,
  runOnBoot: false,
  model: 'haiku',
  effort: 'low',
  mode: 'observe',
  timeoutSeconds: 300,
  carryLastResult: false,
  failureStreak: 0
}
const paused = {
  ...base,
  id: 'w-paused',
  name: 'Paused one',
  prompt: 'check',
  notifyOn: 'failure',
  allowNetwork: false,
  failureStreak: 3,
  paused: { why: 'failures', since: 10 }
}
/** Saved before `allowNetwork` existed, with a URL in the prompt: the BUG-166 heal applies. */
const legacy = {
  ...base,
  id: 'w-legacy',
  name: 'Status page',
  prompt: 'read https://status.example.com',
  extraReadCommands: ['Bash(jj log:*)']
}
const watchdog = {
  ...base,
  id: 'w-dog',
  name: 'Delivery watchdog',
  prompt: '/harnu:delivery-watchdog',
  allowNetwork: false
}
const steward = (id: string, missionId: string): Record<string, unknown> => ({
  ...base,
  id,
  name: `Steward ${missionId}`,
  prompt: 'steward',
  mode: 'steward',
  category: 'steward',
  missionId,
  allowNetwork: false
})
const broken = { id: 'w-broken', name: 'No folder' }

const entries = [
  full,
  paused,
  steward('s-1', 'mnt-0a0a0a0a'),
  legacy,
  broken,
  watchdog,
  steward('s-2', 'mnt-0b0b0b0b')
]
/** Odd formatting on purpose: any rewrite, even of equal content, changes the bytes. */
const ORIGINAL = `{ "version":1,\n\n  "workers": ${JSON.stringify(entries)} }\n`

const HISTORY =
  [1000, 2000]
    .map((startedAt) =>
      JSON.stringify({
        workerId: 'w-full',
        startedAt,
        endedAt: startedAt + 1,
        durationMs: 1,
        status: 'ok',
        result: `run at ${startedAt}`,
        terminalReason: 'completed',
        numTurns: 1,
        costUsd: 0,
        tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 },
        denials: []
      })
    )
    .join('\n') + '\n'

const at = (...p: string[]): string => path.join(h.userDataDir, ...p)
const readText = (name: string): Promise<string> => fs.readFile(at(name), 'utf8')
const readAutomations = async (): Promise<{
  version: number
  automations: Array<Record<string, unknown>>
  unmigrated?: Array<{ raw: unknown; reason: string }>
  pendingNetworkNotice?: Array<{ id: string; name: string; folder: string }>
}> => JSON.parse(await readText('automations.json'))

let stop: (() => void) | null = null

/** A bridge that is never ready, so the owed notice stays owed and nothing clears it. */
const notReady = async (): Promise<never> => {
  throw new Error('NO_WINDOW')
}

async function boot(
  dispatch: (command: string, args: unknown) => Promise<unknown> = notReady
): Promise<typeof import('../../src/main/scheduler-shell')> {
  stop?.()
  vi.resetModules()
  h.ipc.clear()
  const shell = await import('../../src/main/scheduler-shell')
  shell.setNetworkNoticeRetryMs(10)
  shell.registerScheduler(() => null, { dispatch } as never)
  stop = shell.stopSchedulerTicker
  await shell.whenSchedulerLoaded()
  await call('scheduler:list')
  return shell
}

function call<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
  const handler = h.ipc.get(channel)
  if (!handler) throw new Error(`no handler for ${channel}`)
  return handler(null, ...(args as never[])) as Promise<T>
}

describe('migrates', () => {
  beforeEach(async () => {
    h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-automations-migrate-'))
    await fs.writeFile(at('schedulers.json'), ORIGINAL)
    await fs.mkdir(at('scheduler-runs'))
    await fs.writeFile(at('scheduler-runs', 'w-full.jsonl'), HISTORY)
  })

  afterEach(() => {
    stop?.()
    stop = null
  })

  it('every stored worker into an automation with equal fields', async () => {
    await boot()
    const file = await readAutomations()

    expect(file.version).toBe(1)
    expect(file.automations.map((a) => a.id)).toEqual(['w-full', 'w-paused', 'w-legacy', 'w-dog'])
    expect(file.automations[0]).toEqual({
      id: 'w-full',
      name: 'Nightly sweep',
      enabled: false,
      subject: 'upkeep',
      origin: { by: 'migrated' },
      triggers: [{ kind: 'interval', everyMinutes: 7 }],
      conditions: [],
      do: { kind: 'prompt', prompt: 'sweep the open pull requests' },
      folders: [FOLDER],
      mode: 'act',
      model: 'sonnet',
      effort: 'high',
      timeoutSeconds: 900,
      carryLastResult: true,
      allowNetwork: true,
      systemPrompt: 'be terse',
      ifMissed: 'run-once',
      runOnBoot: true,
      notifyOn: 'every',
      pinnedAt: 123,
      // S-4: the boot seeds `lastRunAt` from the run history.
      perFolder: { [FOLDER]: { failureStreak: 2, lastRunAt: 2000, seenKeys: [] } }
    })
    expect(file.automations[1]).toMatchObject({
      enabled: true,
      notifyOn: 'failure',
      runOnBoot: false,
      ifMissed: 'run-once',
      perFolder: {
        '/org/www': { failureStreak: 3, paused: { why: 'failures', since: 10 }, seenKeys: [] }
      }
    })
    expect(file.automations[2]).toMatchObject({
      allowNetwork: false,
      notifyOn: 'silent',
      extraReadCommands: ['Bash(jj log:*)']
    })
    expect(file.automations[3].subject).toBe('alerts')
  })

  it('so the Scheduler lists exactly the workers it listed before, with their history', async () => {
    const { parseWorkers } = await import('../../src/main/scheduler-store')
    const before = parseWorkers(ORIGINAL).filter((w) => w.category !== 'steward')
    await boot()

    expect(await call<Worker[]>('scheduler:list')).toEqual(before)
    const runs = await call<Array<{ startedAt: number }>>('scheduler:runs', 'w-full')
    expect(runs.map((r) => r.startedAt)).toEqual([1000, 2000])
    expect(await readText('scheduler-runs/w-full.jsonl')).toBe(HISTORY)
  })

  it('leaving schedulers.json byte-identical, though the BUG-166 heal applies', async () => {
    await boot()
    expect(await readText('schedulers.json')).toBe(ORIGINAL)
    // The heal reached the copy, and the notice it owes lives with it.
    const file = await readAutomations()
    expect(file.automations[2].allowNetwork).toBe(false)
    expect(file.pendingNetworkNotice).toEqual([
      { id: 'w-legacy', name: 'Status page', folder: '/org/www' }
    ])
  })

  it('clearing the delivered notice in automations.json only', async () => {
    const delivered: Array<{ command: string; args: unknown }> = []
    await boot(async (command, args) => {
      delivered.push({ command, args })
      return {}
    })
    await vi.waitFor(async () => {
      if ((await readAutomations()).pendingNetworkNotice !== undefined) throw new Error('owed')
    })
    expect(delivered).toHaveLength(1)
    expect(await readText('schedulers.json')).toBe(ORIGINAL)
  })

  it('every steward and the broken entry into unmigrated, the rest unharmed', async () => {
    await boot()
    const { unmigrated } = await readAutomations()
    expect(unmigrated).toEqual([
      { raw: steward('s-1', 'mnt-0a0a0a0a'), reason: 'steward-retired' },
      { raw: broken, reason: expect.stringContaining('folder') },
      { raw: steward('s-2', 'mnt-0b0b0b0b'), reason: 'steward-retired' }
    ])
  })

  it('once: a second boot changes nothing, even if an older Harnu has edited its file since', async () => {
    await boot()
    const migrated = await readText('automations.json')
    await boot()
    expect(await readText('automations.json')).toBe(migrated)
    expect(await readText('schedulers.json')).toBe(ORIGINAL)

    const edited = JSON.stringify({ version: 1, workers: [{ ...paused, id: 'w-later' }] })
    await fs.writeFile(at('schedulers.json'), edited)
    await boot()
    expect(await readText('automations.json')).toBe(migrated)
    expect(await readText('schedulers.json')).toBe(edited)
  })

  it('and no later change writes schedulers.json again', async () => {
    const shell = await boot()
    await call('scheduler:save', { id: 'w-paused', name: 'Renamed' })
    await call('scheduler:setPinned', 'w-legacy', true)
    await call('scheduler:delete', 'w-dog')
    await shell.createWorkerForAgent({
      folder: FOLDER,
      name: 'newcomer',
      prompt: 'look',
      everyMinutes: 30,
      mode: 'observe'
    })

    expect(await readText('schedulers.json')).toBe(ORIGINAL)
    const file = await readAutomations()
    expect(file.automations.map((a) => a.name)).toEqual([
      'Nightly sweep',
      'Renamed',
      'Status page',
      'newcomer'
    ])
    // An edit keeps what the Worker shape cannot say; a new one gets D-5's default.
    expect(file.automations[1]).toMatchObject({
      origin: { by: 'migrated' },
      ifMissed: 'run-once'
    })
    expect(file.automations[3]).toMatchObject({ origin: { by: 'session' }, ifMissed: 'skip' })
  })

  it('a schedulers.json that is not JSON is kept whole in unmigrated', async () => {
    await fs.writeFile(at('schedulers.json'), '{ half a fi')
    await boot()
    expect((await readAutomations()).unmigrated).toEqual([
      { raw: '{ half a fi', reason: expect.any(String) }
    ])
    expect(await readText('schedulers.json')).toBe('{ half a fi')
  })

  it('a first boot with no schedulers.json writes neither file', async () => {
    await fs.rm(at('schedulers.json'))
    await boot()
    await expect(fs.access(at('automations.json'))).rejects.toThrow()
    await expect(fs.access(at('schedulers.json'))).rejects.toThrow()
  })

  it('a schedulers.json that cannot be read is not migrated as empty', async () => {
    await fs.rm(at('schedulers.json'))
    await fs.mkdir(at('schedulers.json'))
    const shell = await boot()
    await expect(fs.access(at('automations.json'))).rejects.toThrow()
    await expect(
      shell.createWorkerForAgent({
        folder: FOLDER,
        name: 'newcomer',
        prompt: 'look',
        everyMinutes: 30,
        mode: 'observe'
      })
    ).rejects.toMatchObject({ code: 'AUTOMATIONS_READ_ONLY' })
    await expect(fs.access(at('automations.json'))).rejects.toThrow()
  })
})

describe('a Worker written back onto an automation', () => {
  it('never lists a project twice', async () => {
    const { fromWorker, toWorker } = await import('../../src/main/automations/migrate')
    const { newWorker } = await import('../../src/main/scheduler-core')
    const one = fromWorker({ ...newWorker('a'), folder: '/org/www' })
    const two = { ...one, folders: ['/org/www', '/org/proj/www'] }

    const moved = fromWorker({ ...toWorker(two)!, folder: '/org/proj/www' }, two)
    expect(moved.folders).toEqual(['/org/proj/www'])
  })
})
