/**
 * Automations P3 S-4: the engine. The decisions are checked against `plan` with a fake clock; the
 * blocks named "in the app" drive the Scheduler shell on a throwaway `userData`, with a fake `claude`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { applyPlan, plan, type Plan, type PlanReason } from '../../src/main/automations/engine-core'
import type { StoredAutomation } from '../../src/main/automations/store'
import type { Run } from '../../src/main/automations/types'
import { realTmpdir } from '../helpers/tmp'

const h = vi.hoisted(() => ({
  userDataDir: '',
  spawn: vi.fn(),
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
    beat(
      now: number,
      opts: { reason?: PlanReason; running?: string[]; missing?: string[] } = {}
    ): Plan {
      const p = plan(
        w.automations,
        { reason: opts.reason ?? 'beat', missing: new Set(opts.missing) },
        now,
        TZ,
        opts.running ?? []
      )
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

let stopShell: (() => void) | null = null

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
  shell.registerScheduler(() => null, { dispatch: vi.fn(async () => ({})) } as never)
  stopShell = shell.stopSchedulerTicker
  await shell.whenSchedulerLoaded()
  await shell.listWorkersForAgent() // waits for the boot to finish
  return {
    shell,
    runs: (id = 'a1') => store.loadRuns(id) as Promise<Run[]>,
    beat: async (ms = BEAT): Promise<void> => {
      vi.setSystemTime(Date.now() + ms)
      await shell.runEngine('beat')
    }
  }
}

async function tmpUserData(): Promise<void> {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-engine-'))
}

afterEach(() => {
  stopShell?.()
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

  it('in the app: the resume event starts the missed run once', async () => {
    await tmpUserData()
    const local = (day: number, hour: number, min: number): number =>
      new Date(2026, 11, day, hour, min).getTime()
    const app = await bootApp(local(7, 8, 0), [
      morning({ folders: [h.userDataDir], perFolder: { [h.userDataDir]: ran(local(4, 8, 30)) } })
    ])

    vi.setSystemTime(local(7, 10, 0))
    h.power.get('resume')!()
    await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(1))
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
