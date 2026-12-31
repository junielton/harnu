/**
 * Automations P5 S-4 in the app: the real Scheduler shell on a throwaway `userData`, with a fake
 * `claude`. Events go on the same bus the sources publish on (`publishAutomationEvent`); the shell
 * writes them to the pending queue before anything else may forget them (R-4), starts their runs
 * when a slot is free (R-8), and never starts one event twice (AC-7).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { JOIN_MS } from '../../src/main/automations/engine-core'
import type { AutomationEvent } from '../../src/main/automations/events-core'
import type { StoredAutomation } from '../../src/main/automations/store'
import type { Run } from '../../src/main/automations/types'
import { realTmpdir } from '../helpers/tmp'

const h = vi.hoisted(() => ({
  userDataDir: '',
  spawn: vi.fn(),
  hooks: vi.fn((_opts?: unknown): string | null => null),
  power: new Map<string, () => void>()
}))

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: (): string => h.userDataDir },
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} },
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
vi.mock('../../src/main/hook-bridge', () => ({ hookSettingsBlobJson: h.hooks }))
vi.mock('../../src/main/bundled-skills', () => ({
  stageSkillsForTick: async () => ({ staged: null, rejected: [] })
}))

const BEAT = 30_000
const T0 = Date.parse('2026-12-07T10:00:00Z')

class FakeChild extends EventEmitter {
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  kill = vi.fn()
}

function automation(over: Partial<StoredAutomation>): StoredAutomation {
  return {
    id: 'a1',
    name: 'review',
    enabled: true,
    subject: 'prs',
    origin: { by: 'operator' },
    triggers: [{ kind: 'pr', on: 'review-requested' }],
    conditions: [],
    do: { kind: 'prompt', prompt: 'review it' },
    folders: [],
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

function prEv(folder: string, n: number, version: string): AutomationEvent {
  const subject = `pr:org/repo#${n}`
  return {
    kind: 'pr',
    on: 'review-requested',
    folder,
    subject,
    key: `${subject}:review-requested:${version}`,
    line: `Trigger: review requested · org/repo#${n} · ${version}`,
    facts: { login: 'teammate' },
    mine: false,
    at: Date.now()
  }
}

let stopShell: (() => void) | null = null
let folder = ''
const file = (): string => path.join(h.userDataDir, 'automations.json')

/** Boot the real shell at the fake time `now`, on `automations`, or on the file already there. */
async function bootApp(now: number, automations?: StoredAutomation[]) {
  stopShell?.()
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(now)
  vi.resetModules()
  h.power.clear()
  if (automations) {
    await fs.writeFile(file(), JSON.stringify({ version: 1, automations }))
  }
  const shell = await import('../../src/main/scheduler-shell')
  const bus = await import('../../src/main/automations/event-sources')
  const store = await import('../../src/main/scheduler-store')
  shell.registerScheduler(() => null, { dispatch: vi.fn(async () => ({})) } as never)
  stopShell = shell.stopSchedulerTicker
  await shell.whenSchedulerLoaded()
  await shell.listWorkersForAgent() // waits for the boot to finish
  return {
    shell,
    publish: bus.publishAutomationEvent,
    state: async (id = 'a1') =>
      (await shell.readAutomations()).automations.find((a) => a.id === id)!.perFolder[folder],
    onDisk: async (id = 'a1') =>
      JSON.parse(await fs.readFile(file(), 'utf8')).automations.find(
        (a: StoredAutomation) => a.id === id
      ).perFolder[folder],
    runs: (id = 'a1') => store.loadRuns(id) as Promise<Run[]>,
    beat: async (ms = BEAT): Promise<void> => {
      vi.setSystemTime(Date.now() + ms)
      await shell.runEngine('beat')
    }
  }
}

const argvOf = (i: number): string[] => h.spawn.mock.calls[i][1] as string[]
const child = (i: number): FakeChild => h.spawn.mock.results[i].value as FakeChild

/** Two clock automations in the same project that start a run each on the first beat. */
const busy = (): StoredAutomation[] =>
  ['b1', 'b2'].map((id) =>
    automation({
      id,
      triggers: [{ kind: 'interval', everyMinutes: 60 }],
      folders: [folder]
    })
  )

beforeEach(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-engine-events-'))
  folder = path.join(h.userDataDir, 'www')
  await fs.mkdir(folder)
  h.spawn.mockReset()
  h.spawn.mockImplementation(() => new FakeChild())
  h.hooks.mockClear()
})

afterEach(() => {
  stopShell?.()
  stopShell = null
  vi.useRealTimers()
})

describe('in the app: events start runs', () => {
  it('stp-6 ac-2 (AC-6): an event during 2 runs is on disk at once and starts after them', async () => {
    const app = await bootApp(T0, [automation({ folders: [folder] }), ...busy()])
    await app.beat()
    expect(h.spawn).toHaveBeenCalledTimes(2)

    const ev = prEv(folder, 418, '4be1c02')
    expect(await app.publish(ev)).toBe(true)
    // Kept the moment the bus answers: written to the queue on disk, with its closing time.
    expect((await app.onDisk()).queue).toEqual([
      expect.objectContaining({ subject: ev.subject, key: ev.key, closesAt: Date.now() + JOIN_MS })
    ])

    await app.beat(JOIN_MS)
    expect(h.spawn).toHaveBeenCalledTimes(2)

    child(0).stdout.emit('data', JSON.stringify({ type: 'result', result: 'ok' }))
    child(0).emit('exit', 0)
    await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(3))
    expect(argvOf(2).at(-1)).toBe(`${ev.line}\n\nreview it`)
    expect((await app.state()).queue).toBeUndefined()
  })

  it('a store this Harnu may not write does not keep an event: the bus answers false', async () => {
    await fs.writeFile(
      file(),
      JSON.stringify({ version: 3, automations: [automation({ folders: [folder] })] })
    )
    const app = await bootApp(T0)
    expect(await app.publish(prEv(folder, 418, '4be1c02'))).toBe(false)
    expect(h.spawn).not.toHaveBeenCalled()
  })

  it('AC-6: an event waiting for a slot is not lost across a restart', async () => {
    const app = await bootApp(T0, [automation({ folders: [folder] }), ...busy()])
    await app.beat()
    const ev = prEv(folder, 418, '4be1c02')
    await app.publish(ev)

    // Quit while 2 runs go and the event waits; open Harnu again 5 minutes later.
    await bootApp(Date.now() + 5 * 60_000)
    await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(3))
    expect(argvOf(2).at(-1)).toBe(`${ev.line}\n\nreview it`)
  })

  it('stp-6 ac-3 (AC-7): the same event again, also after a restart, starts no second run', async () => {
    const app = await bootApp(T0, [automation({ folders: [folder] })])
    const ev = prEv(folder, 7, 'abc1234')
    await app.publish(ev)
    await app.publish(ev)
    await app.beat(JOIN_MS)
    expect(h.spawn).toHaveBeenCalledTimes(1)
    child(0).stdout.emit('data', JSON.stringify({ type: 'result', result: 'looked' }))
    child(0).emit('exit', 0)
    await vi.waitFor(async () => expect(await app.runs()).toHaveLength(1))

    const again = await bootApp(Date.now() + 60_000)
    await again.publish(ev)
    await again.beat(JOIN_MS)
    await again.beat()
    expect(h.spawn).toHaveBeenCalledTimes(1)
    expect((await again.state()).seenKeys.map((k) => k.key)).toEqual([ev.key])
  })

  it('R-6: the run line stores the trigger, and three joined events start one run', async () => {
    const app = await bootApp(T0, [automation({ folders: [folder] })])
    const evs = [prEv(folder, 5, 'aaaaaaa'), prEv(folder, 5, 'bbbbbbb'), prEv(folder, 5, 'ccccccc')]
    for (const ev of evs) {
      await app.publish(ev)
      vi.setSystemTime(Date.now() + 5_000)
    }
    await app.beat(JOIN_MS)
    expect(h.spawn).toHaveBeenCalledTimes(1)
    child(0).stdout.emit('data', JSON.stringify({ type: 'result', result: 'reviewed' }))
    child(0).emit('exit', 0)
    await vi.waitFor(async () => expect(await app.runs()).toHaveLength(1))
    expect((await app.runs())[0]).toMatchObject({
      folder,
      trigger: { key: evs[2].key, line: evs[2].line, also: [evs[0].key, evs[1].key] }
    })
  })

  it('R-5: an event whose people condition fails leaves one condition skip with its trigger', async () => {
    const app = await bootApp(T0, [
      automation({ folders: [folder], conditions: [{ kind: 'people', logins: ['someone'] }] })
    ])
    const ev = prEv(folder, 3, 'abc1234')
    await app.publish(ev)
    expect(await app.runs()).toMatchObject([
      { status: 'skipped', skipReason: 'condition', trigger: { key: ev.key, line: ev.line } }
    ])
    await app.beat(JOIN_MS)
    expect(h.spawn).not.toHaveBeenCalled()
  })
})

describe('in the app: T90, a run never starts its own automation again', () => {
  const sessionOf = (i: number): string => {
    const argv = argvOf(i)
    return argv[argv.indexOf('--session-id') + 1]
  }
  const watcher = (): StoredAutomation =>
    automation({
      subject: 'files',
      triggers: [
        { kind: 'interval', everyMinutes: 60 },
        { kind: 'file', path: 'notes.md' }
      ],
      folders: [folder]
    })

  it('a run that writes the watched file starts no second run; the history says it was its own', async () => {
    const app = await bootApp(T0, [watcher()])
    const ledger = await import('../../src/main/automations/run-ledger')
    const events = await import('../../src/main/automations/events-core')
    await app.beat()
    expect(h.spawn).toHaveBeenCalledTimes(1)
    // The run asks for the run ledger's tool hooks, and not for those of a bot's session.
    expect(h.hooks).toHaveBeenCalledWith({ runTools: true, bot: false })

    // The run writes the file its automation watches; its Write hook reaches the ledger.
    const notes = path.join(folder, 'notes.md')
    await fs.writeFile(notes, 'edited by the run')
    await ledger.handleRunToolHook('PostToolUse', {
      session_id: sessionOf(0),
      tool_name: 'Write',
      tool_input: { file_path: notes }
    })
    const { mtimeMs } = await fs.stat(notes)
    // The file source sees the change and publishes it while the run is still working.
    await app.publish(
      events.fileChangedEvent({
        folder,
        triggerPath: 'notes.md',
        changed: 'notes.md',
        mtimeMs,
        at: Date.now(),
        writes: [{ file: notes, mtimeMs }]
      })
    )

    child(0).stdout.emit('data', JSON.stringify({ type: 'result', result: 'edited' }))
    child(0).emit('exit', 0)
    await vi.waitFor(async () => expect(await app.runs()).toHaveLength(1))
    // Past the join window and the run's tail.
    await app.beat(JOIN_MS + ledger.OWN_RUN_TAIL_MS)
    await app.beat()

    await vi.waitFor(async () =>
      expect((await app.runs()).map((r) => r.skipReason)).toContain('own-run')
    )
    expect(h.spawn).toHaveBeenCalledTimes(1)
  })

  it('a spawn that throws ends the run, so its automation is not held', async () => {
    const app = await bootApp(T0, [watcher()])
    const ledger = await import('../../src/main/automations/run-ledger')
    h.spawn.mockImplementationOnce(() => {
      throw new Error('spawn EINVAL')
    })
    await app.beat().catch(() => undefined)
    await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(1))
    expect(ledger.isBusy('a1', folder, Date.now() + ledger.OWN_RUN_TAIL_MS + 1)).toBe(false)
  })
})
