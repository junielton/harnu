/**
 * Automations P3 S-3: the `automations:*` channels, booted as `index.ts` wires them.
 *
 * `claude` is reported missing, so a run is recorded without ever starting a process.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type {
  AutomationList,
  AutomationsChange,
  AutomationView
} from '../../src/main/automations/ipc'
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
vi.mock('../../src/main/claude-cli', () => ({ resolveClaudePath: async () => null }))
const reader = vi.hoisted(() => ({ asked: [] as string[] }))
vi.mock('../../src/main/automations/github-reader', async (orig) => ({
  ...(await orig<object>()),
  githubReader: {
    collaborators: async (repo: string) => {
      reader.asked.push(repo)
      return { status: 'ok', logins: ['octocat', 'hubot'] }
    }
  }
}))

let stop: (() => void) | null = null
let pushes: AutomationsChange[] = []
let folder = ''

const call = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  h.ipc.get(channel)!(null, ...(args as never[])) as Promise<T>

const draft = (name: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  name,
  triggers: [{ kind: 'interval', everyMinutes: 30 }],
  do: { kind: 'prompt', prompt: 'look' },
  folders: [folder],
  ...extra
})

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 400))
const onDisk = (): Promise<string> =>
  fs.readFile(path.join(h.userDataDir, 'automations.json'), 'utf8')

/** Boot the Scheduler and the `automations:*` channels over a fresh module graph. */
async function boot(): Promise<void> {
  // One array per boot: a timer left by an earlier boot writes into its own.
  const mine: AutomationsChange[] = []
  pushes = mine
  vi.resetModules()
  h.ipc.clear()
  const shell = await import('../../src/main/scheduler-shell')
  const { registerAutomationsIpc } = await import('../../src/main/automations/ipc')
  shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
  registerAutomationsIpc(
    () =>
      ({
        isDestroyed: () => false,
        webContents: {
          send: (_channel: string, change: AutomationsChange) => mine.push(change)
        }
      }) as never
  )
  stop = shell.stopSchedulerTicker
  await shell.whenSchedulerLoaded()
}

beforeEach(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-automations-ipc-'))
  folder = h.userDataDir
  await boot()
})

afterEach(() => {
  stop?.()
  stop = null
})

describe('automations channels', () => {
  it('saves a new automation with defaults and gives each project its next run', async () => {
    const saved = await call<AutomationView>(
      'automations:save',
      draft('first', {
        folders: [folder, '/org/www'],
        enabled: true,
        origin: { by: 'migrated' },
        pinnedAt: 1,
        perFolder: { [folder]: { failureStreak: 9, seenKeys: [] } }
      })
    )

    expect(saved).toMatchObject({ origin: { by: 'operator' }, ifMissed: 'skip', mode: 'observe' })
    expect(saved.pinnedAt).toBeUndefined()
    expect(saved.perFolder[folder]?.failureStreak ?? 0).toBe(0)
    expect(saved.projects).toEqual([
      { folder, nextRunAt: 0, running: false, usefulThisWeek: 0 },
      { folder: '/org/www', nextRunAt: 0, running: false, usefulThisWeek: 0 }
    ])
    const listed = await call<AutomationList>('automations:list')
    expect(listed).toEqual({ items: [saved] })
    expect(await call('automations:get', saved.id)).toEqual(saved)
    expect(await call('automations:get', 'nope')).toBeNull()
  })

  it('refuses a draft out of bounds and writes nothing', async () => {
    const interval = { kind: 'interval', everyMinutes: 30 }
    for (const bad of [
      draft('no project', { folders: [] }),
      draft('too many projects', { folders: Array.from({ length: 21 }, (_, i) => `/org/${i}`) }),
      draft('no trigger', { triggers: [] }),
      draft('six triggers', { triggers: Array(6).fill(interval) }),
      draft('no cadence', { triggers: [{ kind: 'interval', everyMinutes: 0 }] }),
      draft('nine conditions', { conditions: Array(9).fill({ kind: 'not-draft' }) }),
      draft('nothing to do', { do: { kind: 'prompt' } })
    ]) {
      await expect(call('automations:save', bad), String(bad.name)).rejects.toMatchObject({
        code: 'AUTOMATION_INVALID'
      })
    }
    await expect(onDisk()).rejects.toThrow()
  })

  it('turns one on and off and deletes it, rejecting an unknown id', async () => {
    const { id } = await call<AutomationView>('automations:save', draft('toggled'))
    await expect(call('automations:setEnabled', id, true)).resolves.toMatchObject({ enabled: true })
    await expect(call('automations:setEnabled', id, false)).resolves.toMatchObject({
      enabled: false
    })
    await expect(call('automations:setEnabled', 'nope', true)).rejects.toMatchObject({
      code: 'WORKER_NOT_FOUND'
    })
    await call('automations:delete', id)
    expect(await call('automations:list')).toEqual({ items: [] })
    await expect(call('automations:delete', id)).rejects.toMatchObject({
      code: 'WORKER_NOT_FOUND'
    })
  })

  it('pushes once for a burst, with only what changed', async () => {
    const a = await call<AutomationView>('automations:save', draft('a'))
    const b = await call<AutomationView>('automations:save', draft('b'))
    await settle()
    expect(pushes).toHaveLength(1)
    expect(pushes[0].items.map((x) => x.id)).toEqual([a.id, b.id])

    pushes.length = 0
    await call('automations:save', { id: b.id, name: 'b renamed' })
    await settle()
    expect(pushes).toEqual([{ items: [expect.objectContaining({ id: b.id })], removed: [] }])

    pushes.length = 0
    await call('automations:delete', a.id)
    await settle()
    expect(pushes).toEqual([{ items: [], removed: [a.id] }])
  })

  it('runs now in the driven project, and keeps the history', async () => {
    const { id } = await call<AutomationView>('automations:save', draft('run me'))
    expect(await call('automations:runNow', id, '/org/elsewhere')).toEqual([])
    expect(await call('automations:runNow', id)).toEqual([folder])
    await vi.waitFor(async () => {
      const runs = await call<Array<{ status: string }>>('automations:runs', id)
      expect(runs.map((r) => r.status)).toEqual(['error'])
    })
    await expect(call('automations:runNow', 'nope')).rejects.toMatchObject({
      code: 'WORKER_NOT_FOUND'
    })
    await call('automations:stopRun', id)
  })

  it('refuses times a trigger cannot hold: more than 12, or not written HH:MM (T25-1)', async () => {
    const times = (at: string[]): Record<string, unknown> =>
      draft('times', { triggers: [{ kind: 'times', days: [1], at }] })
    const thirteen = Array.from({ length: 13 }, (_, i) => `${String(i + 8).padStart(2, '0')}:00`)
    for (const at of [thirteen, [], ['8:30'], ['24:00'], ['09:60'], ['soon']]) {
      await expect(call('automations:save', times(at)), JSON.stringify(at)).rejects.toMatchObject({
        code: 'AUTOMATION_INVALID'
      })
    }
    await expect(onDisk()).rejects.toThrow()

    // The bound is inclusive: 12 well-formed times are saved.
    const twelve = thirteen.slice(0, 12)
    await expect(call('automations:save', times(twelve))).resolves.toMatchObject({
      triggers: [{ kind: 'times', at: twelve }]
    })
  })

  it('refuses a file trigger whose path is not a relative path inside the project', async () => {
    const file = (p: unknown): Record<string, unknown> =>
      draft('file', { triggers: [{ kind: 'file', path: p }] })
    for (const p of [undefined, 42, '/abs/docs', 'C:\\repo', '../x', 'a/../../x']) {
      await expect(call('automations:save', file(p)), JSON.stringify(p)).rejects.toMatchObject({
        code: 'AUTOMATION_INVALID'
      })
    }
    await expect(onDisk()).rejects.toThrow()

    await expect(call('automations:save', file('docs'))).resolves.toMatchObject({
      triggers: [{ kind: 'file', path: 'docs' }]
    })
  })

  it('refuses Make changes with a PR trigger and no people (R-10, AC-9)', async () => {
    const pr = (conditions: unknown[]): Record<string, unknown> =>
      draft('trust', { mode: 'act', triggers: [{ kind: 'pr', on: 'opened' }], conditions })
    await expect(call('automations:save', pr([]))).rejects.toMatchObject({
      code: 'AUTOMATION_INVALID',
      message: expect.stringContaining('TRIGGER_NEEDS_PEOPLE')
    })
    await expect(onDisk()).rejects.toThrow()

    await expect(
      call('automations:save', pr([{ kind: 'people', logins: ['octocat'] }]))
    ).resolves.toMatchObject({ mode: 'act' })
  })

  it('reads the people picker from the shared reader, per project (R-10, D-12)', async () => {
    reader.asked = []
    await expect(call('automations:collaborators', folder)).resolves.toEqual({
      status: 'ok',
      logins: ['octocat', 'hubot']
    })
    expect(reader.asked).toEqual([folder])
    await expect(call('automations:collaborators', 42)).resolves.toEqual({
      status: 'failed',
      logins: []
    })
    expect(reader.asked).toEqual([folder])
  })

  it('refuses days a times trigger cannot hold: none, out of 0 to 6, or repeated', async () => {
    const days = (d: unknown): Record<string, unknown> =>
      draft('days', { triggers: [{ kind: 'times', days: d, at: ['09:00'] }] })
    for (const d of [undefined, [], [7], [-1], [1.5], ['1'], [1, 1], [0, 1, 2, 3, 4, 5, 6, 0]]) {
      await expect(call('automations:save', days(d)), JSON.stringify(d)).rejects.toMatchObject({
        code: 'AUTOMATION_INVALID'
      })
    }
    await expect(onDisk()).rejects.toThrow()

    // Every day of the week, once each, is saved.
    const week = [0, 1, 2, 3, 4, 5, 6]
    await expect(call('automations:save', days(week))).resolves.toMatchObject({
      triggers: [{ kind: 'times', days: week }]
    })
  })

  it('drops a deleted automation from the window even before the first push (T25-6)', async () => {
    // An automation on disk at boot is read by the window and never pushed.
    await call('automations:save', draft('already there', { enabled: false }))
    const [{ id }] = (await call<AutomationList>('automations:list')).items
    await settle()
    stop?.()
    await boot()
    expect((await call<AutomationList>('automations:list')).items.map((a) => a.id)).toEqual([id])

    await call('automations:delete', id)
    await settle()
    expect(pushes).toEqual([{ items: [], removed: [id] }])
  })

  it('reads the runs of every automation in a project for the last days, newest first (S-6)', async () => {
    const { appendRun } = await import('../../src/main/scheduler-store')
    const here = await call<AutomationView>(
      'automations:save',
      draft('here', { folders: [folder] })
    )
    const both = await call<AutomationView>(
      'automations:save',
      draft('both', { folders: [folder, '/org/www'] })
    )
    const elsewhere = await call<AutomationView>(
      'automations:save',
      draft('elsewhere', { folders: ['/org/www'] })
    )
    const day = 24 * 60 * 60 * 1000
    const now = Date.now()
    const midnight = new Date(now).setHours(0, 0, 0, 0)
    const line = (workerId: string, startedAt: number, extra: Record<string, unknown> = {}) =>
      appendRun({
        workerId,
        startedAt,
        endedAt: startedAt + 1000,
        durationMs: 1000,
        status: 'ok',
        result: '',
        terminalReason: 'completed',
        numTurns: 1,
        costUsd: 0,
        tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 },
        denials: [],
        ...extra
      } as never)
    // In this project, inside the 7 local days (today and the 6 before).
    await line(here.id, now - 1000, { folder })
    await line(both.id, now - 2000, { folder })
    await line(here.id, midnight - 6 * day + 1000, { folder })
    // A run from before projects were named, of an automation that has only this project.
    await line(here.id, now - 3000)
    // Out: older than 7 days, another project, an automation elsewhere, and an unnamed run of an
    // automation with several projects (it cannot be told whose it was).
    await line(here.id, midnight - 6 * day - 1000, { folder })
    await line(both.id, now - 500, { folder: '/org/www' })
    await line(elsewhere.id, now - 400, { folder: '/org/www' })
    await line(both.id, now - 300)

    const runs = await call<Array<{ workerId: string; startedAt: number }>>(
      'automations:projectRuns',
      folder,
      7
    )
    expect(runs.map((r) => [r.workerId, r.startedAt])).toEqual([
      [here.id, now - 1000],
      [both.id, now - 2000],
      [here.id, now - 3000],
      [here.id, midnight - 6 * day + 1000]
    ])
    expect(await call('automations:projectRuns', '/org/nowhere', 7)).toEqual([])
    await expect(call('automations:projectRuns', '', 7)).rejects.toThrow()
    await expect(call('automations:projectRuns', folder, 0)).rejects.toThrow()
  })
  it('stamps offAt when an automation is turned off and clears it when it is turned on (S-6 delta 1)', async () => {
    const on = await call<AutomationView>('automations:save', draft('stamped', { enabled: true }))
    expect(on.offAt).toBeUndefined()

    const before = Date.now()
    const off = await call<AutomationView>('automations:setEnabled', on.id, false)
    expect(off.offAt).toBeGreaterThanOrEqual(before)
    expect(off.offAt).toBeLessThanOrEqual(Date.now())

    // Turning an off one off again, or saving it, keeps the first stamp.
    const again = await call<AutomationView>('automations:setEnabled', on.id, false)
    expect(again.offAt).toBe(off.offAt)
    const renamed = await call<AutomationView>('automations:save', { id: on.id, name: 'renamed' })
    expect(renamed.offAt).toBe(off.offAt)

    // It survives a restart.
    await settle()
    stop?.()
    await boot()
    const [read] = (await call<AutomationList>('automations:list')).items
    expect(read.offAt).toBe(off.offAt)

    const back = await call<AutomationView>('automations:setEnabled', on.id, true)
    expect(back.offAt).toBeUndefined()
    expect(JSON.parse(await onDisk()).automations[0]).not.toHaveProperty('offAt')

    // The dialog's save turns it off the same way, and a new automation born off is stamped.
    const saved = await call<AutomationView>('automations:save', { id: on.id, enabled: false })
    expect(saved.offAt).toBeGreaterThanOrEqual(before)
    const born = await call<AutomationView>('automations:save', draft('born off'))
    expect(born.enabled).toBe(false)
    expect(born.offAt).toBeGreaterThanOrEqual(before)
  })
})

describe('automations:save and the automation client (T545 D6)', () => {
  /** An automation an agent put on Copilot, which is off here (the default). */
  async function onCopilot(): Promise<AutomationView> {
    const saved = await call<AutomationView>('automations:save', draft('watch', { model: 'auto' }))
    await settle()
    stop?.()
    const file = JSON.parse(await onDisk()) as { automations: Array<Record<string, unknown>> }
    file.automations[0].provider = 'copilot'
    await fs.writeFile(path.join(h.userDataDir, 'automations.json'), JSON.stringify(file))
    await boot()
    return { ...saved, provider: 'copilot' }
  }

  it('an edit that leaves the client, mode, model and system prompt alone saves, and keeps the client', async () => {
    const a = await onCopilot()
    const saved = await call<AutomationView>('automations:save', { ...a, name: 'renamed' })
    expect(saved).toMatchObject({ name: 'renamed', provider: 'copilot' })
  })

  it('an edit the client would have to run is refused with its code, and nothing is written', async () => {
    const a = await onCopilot()
    const before = await onDisk()
    await expect(call('automations:save', { ...a, mode: 'act' })).rejects.toThrow(
      /^CLIENT_DISABLED: /
    )
    await expect(call('automations:save', { ...a, model: 'haiku' })).rejects.toThrow(
      /^CLIENT_DISABLED: /
    )
    expect(await onDisk()).toBe(before)
  })

  it('with a store from a newer Harnu, an edit the client would refuse says read-only first', async () => {
    const a = await onCopilot()
    stop?.()
    const file = JSON.parse(await onDisk()) as Record<string, unknown>
    await fs.writeFile(
      path.join(h.userDataDir, 'automations.json'),
      JSON.stringify({ ...file, version: 2 })
    )
    await boot()
    const before = await onDisk()
    const refused = call('automations:save', { ...a, mode: 'act' })
    await expect(refused).rejects.toThrow(/version 2, which this Harnu does not know/)
    await expect(refused).rejects.not.toThrow(/CLIENT_DISABLED/)
    expect(await onDisk()).toBe(before)
  })

  it('the dialog cannot move an automation to another client', async () => {
    const saved = await call<AutomationView>(
      'automations:save',
      draft('plain', { provider: 'copilot', model: 'auto' })
    )
    expect(saved.provider).toBeUndefined()
  })
})
