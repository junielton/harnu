/**
 * Automations P4, step "Interval triggers take days" (operator decision 2026-12-09): an
 * "every N minutes" trigger can hold `days` (0 to 6, Sunday is 0). Absent, or all seven, means every
 * day, and an every-day interval stores nothing new.
 *
 * The engine's decisions are checked against `plan` and `nextRunAt` with a fake clock; the save path
 * goes through the real `automations:*` channels over a throwaway `userData`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { applyPlan, nextRunAt, plan, type Plan } from '../../src/main/automations/engine-core'
import { fromWorker } from '../../src/main/automations/migrate'
import type { StoredAutomation } from '../../src/main/automations/store'
import type { AutomationView } from '../../src/main/automations/ipc'
import { newWorker } from '../../src/main/scheduler-core'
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

const UTC = 'UTC'
const MIN = 60_000
const WWW = '/org/proj/www'
const WEEKDAYS = [1, 2, 3, 4, 5]
/** 2026-12-07 is a Monday, 2026-12-11 a Friday, 2026-12-12 a Saturday. */
const MON = '2026-12-07'
const FRI = '2026-12-11'
const SAT = '2026-12-12'
const NEXT_MON = '2026-12-14'
const at = (hhmm: string, day = MON): number => Date.parse(`${day}T${hhmm}Z`)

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

const onDays = (days: number[] | undefined, everyMinutes = 30): StoredAutomation['triggers'] => [
  days === undefined ? { kind: 'interval', everyMinutes } : { kind: 'interval', everyMinutes, days }
]

const ran = (lastRunAt: number): StoredAutomation['perFolder'][string] => ({
  lastRunAt,
  failureStreak: 0,
  seenKeys: []
})

/** The engine's loop with the process taken out: plan, then keep what the plan says to keep. */
function world(tz: string, ...automations: StoredAutomation[]) {
  const w = {
    automations,
    lookedAt: undefined as number | undefined,
    beat(now: number): Plan {
      const p = plan(
        w.automations,
        { reason: 'beat', missing: new Set(), lookedAt: w.lookedAt },
        now,
        tz,
        []
      )
      w.lookedAt = now
      w.automations = applyPlan(w.automations, p)
      return p
    },
    of: () => w.automations[0]!.perFolder[WWW]
  }
  return w
}

const starts = (p: Plan): number => p.start.length

describe('ac-1: an interval trigger can hold days and fires only on them', () => {
  it('fires on a chosen day once its cadence has passed', () => {
    const w = world(
      UTC,
      automation({ triggers: onDays(WEEKDAYS), perFolder: { [WWW]: ran(at('08:00')) } })
    )

    expect(starts(w.beat(at('08:29:30')))).toBe(0)
    expect(starts(w.beat(at('08:30')))).toBe(1)
  })

  it('does not fire on a day it does not hold, and fires again on the next chosen day', () => {
    const w = world(
      UTC,
      automation({ triggers: onDays(WEEKDAYS), perFolder: { [WWW]: ran(at('23:45', FRI)) } })
    )
    w.lookedAt = at('23:59:30', FRI)

    // Saturday and Sunday, a beat every 30 seconds would be the real loop; a few stand for it.
    for (const t of ['00:00', '00:15', '09:00', '23:59:30']) {
      w.lookedAt = at(t, SAT) - 30_000
      expect(starts(w.beat(at(t, SAT))), `Saturday ${t}`).toBe(0)
    }
    w.lookedAt = at('23:59:30', '2026-12-13')
    expect(starts(w.beat(at('00:00', NEXT_MON)))).toBe(1)
  })

  it('a run belongs to the day it starts: a cadence crossing midnight into an unchosen day waits', () => {
    // Friday 23:20, every 30 minutes: 23:50 is still Friday, 00:20 is already Saturday.
    const w = world(
      UTC,
      automation({ triggers: onDays(WEEKDAYS), perFolder: { [WWW]: ran(at('23:20', FRI)) } })
    )
    w.lookedAt = at('23:49:30', FRI)
    expect(starts(w.beat(at('23:50', FRI)))).toBe(1)
    w.lookedAt = at('00:19:30', SAT)
    expect(starts(w.beat(at('00:20', SAT)))).toBe(0)
  })

  it('reads the day in the computer’s time zone, as a days-and-times trigger does', () => {
    // 2026-12-12T01:00Z is Saturday in UTC but still Friday 22:00 in Sao Paulo (UTC-3).
    const now = Date.parse('2026-12-12T01:00:00Z')
    const fresh = (): StoredAutomation =>
      automation({ triggers: onDays(WEEKDAYS), perFolder: { [WWW]: ran(now - 30 * MIN) } })

    const sp = world('America/Sao_Paulo', fresh())
    sp.lookedAt = now - 30_000
    expect(starts(sp.beat(now))).toBe(1)

    const utc = world(UTC, fresh())
    utc.lookedAt = now - 30_000
    expect(starts(utc.beat(now))).toBe(0)

    // The same instant read by a times trigger on weekdays at 22:00 agrees with Sao Paulo.
    const times = automation({
      triggers: [{ kind: 'times', days: WEEKDAYS, at: ['22:00'] }],
      perFolder: { [WWW]: ran(now - 5 * MIN) }
    })
    const spTimes = world('America/Sao_Paulo', times)
    spTimes.lookedAt = now - 30_000
    expect(starts(spTimes.beat(now))).toBe(1)
  })

  it('next run: on an unchosen day it is the first minute of the next chosen day', () => {
    const a = automation({
      triggers: onDays(WEEKDAYS),
      perFolder: { [WWW]: ran(at('23:45', FRI)) }
    })

    // Saturday morning: due since Saturday 00:15, but the next chosen day is Monday.
    expect(nextRunAt(a, WWW, at('09:00', SAT), UTC)).toBe(at('00:00', NEXT_MON))
    // On a chosen day the cadence is unchanged.
    const monday = automation({
      triggers: onDays(WEEKDAYS),
      perFolder: { [WWW]: ran(at('08:00')) }
    })
    expect(nextRunAt(monday, WWW, at('08:10'), UTC)).toBe(at('08:30'))
    // A project that never ran is due on the next beat only on a chosen day.
    const never = automation({ triggers: onDays(WEEKDAYS) })
    expect(nextRunAt(never, WWW, at('08:10'), UTC)).toBe(0)
    expect(nextRunAt(never, WWW, at('09:00', SAT), UTC)).toBe(at('00:00', NEXT_MON))
    // In Sao Paulo, Monday starts at 03:00 UTC.
    expect(nextRunAt(a, WWW, at('09:00', SAT), 'America/Sao_Paulo')).toBe(
      Date.parse(`${NEXT_MON}T03:00:00Z`)
    )
  })

  it('If missed is unchanged: with Skip it, a sleep into a chosen day waits one period from the wake', () => {
    const w = world(
      UTC,
      automation({ triggers: onDays(WEEKDAYS), perFolder: { [WWW]: ran(at('17:00', FRI)) } })
    )
    // Asleep from Friday evening to Monday 09:00: the wake consumes, it does not run.
    w.lookedAt = at('17:00', FRI)
    expect(starts(w.beat(at('09:00', NEXT_MON)))).toBe(0)
    expect(w.of()?.lastRunAt).toBe(at('09:00', NEXT_MON))
    expect(starts(w.beat(at('09:30', NEXT_MON)))).toBe(1)
  })

  it('an update through update_worker keeps the interval’s days', () => {
    const prev = automation({ triggers: onDays(WEEKDAYS) })
    const worker = { ...newWorker({ name: 'sweep', prompt: 'look', folder: WWW }), id: 'a1' }
    const next = fromWorker({ ...worker, everyMinutes: 45 }, prev)

    expect(next.triggers).toEqual([{ kind: 'interval', everyMinutes: 45, days: WEEKDAYS }])
  })
})

describe('ac-2: an interval with no days stored runs every day as before', () => {
  it('fires on a Saturday and a Sunday', () => {
    const w = world(UTC, automation({ perFolder: { [WWW]: ran(at('08:00', SAT)) } }))
    expect(starts(w.beat(at('08:30', SAT)))).toBe(1)
    w.lookedAt = at('08:59:30', '2026-12-13')
    expect(starts(w.beat(at('09:00', '2026-12-13')))).toBe(1)
  })

  it('all seven days behave exactly like no days', () => {
    const last = ran(at('23:45', FRI))
    const none = automation({ perFolder: { [WWW]: last } })
    const seven = automation({
      triggers: onDays([0, 1, 2, 3, 4, 5, 6]),
      perFolder: { [WWW]: last }
    })
    const now = at('09:00', SAT)

    expect(nextRunAt(seven, WWW, now, UTC)).toBe(nextRunAt(none, WWW, now, UTC))
    const a = world(UTC, none)
    const b = world(UTC, seven)
    expect(starts(b.beat(now))).toBe(starts(a.beat(now)))
    expect(starts(b.beat(now))).toBe(0)
  })
})

// ── the save path ───────────────────────────────────────────────────────────

let stop: (() => void) | null = null

const call = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  h.ipc.get(channel)!(null, ...(args as never[])) as Promise<T>

const draft = (triggers: unknown[]): Record<string, unknown> => ({
  name: 'sweep',
  triggers,
  do: { kind: 'prompt', prompt: 'look' },
  folders: [h.userDataDir]
})

const file = (): string => path.join(h.userDataDir, 'automations.json')
const onDisk = async (): Promise<{ automations: Array<{ id: string; triggers: unknown[] }> }> =>
  JSON.parse(await fs.readFile(file(), 'utf8'))

async function boot(): Promise<void> {
  vi.resetModules()
  h.ipc.clear()
  const shell = await import('../../src/main/scheduler-shell')
  const { registerAutomationsIpc } = await import('../../src/main/automations/ipc')
  shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
  registerAutomationsIpc(() => null)
  stop = shell.stopSchedulerTicker
  await shell.whenSchedulerLoaded()
}

describe('saving an interval with days', () => {
  beforeEach(async () => {
    h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-interval-days-'))
    await boot()
  })

  afterEach(() => {
    stop?.()
    stop = null
  })

  it('ac-1: keeps the chosen days, in order', async () => {
    const saved = await call<AutomationView>(
      'automations:save',
      draft([{ kind: 'interval', everyMinutes: 30, days: [5, 1, 3] }])
    )
    expect(saved.triggers).toEqual([{ kind: 'interval', everyMinutes: 30, days: [1, 3, 5] }])
    const stored = (await onDisk()).automations.find((a) => a.id === saved.id)!
    expect(stored.triggers).toEqual([{ kind: 'interval', everyMinutes: 30, days: [1, 3, 5] }])
  })

  it('ac-2: an every-day interval stores no days, and all seven are stored as none', async () => {
    const plain = await call<AutomationView>(
      'automations:save',
      draft([{ kind: 'interval', everyMinutes: 30 }])
    )
    const seven = await call<AutomationView>(
      'automations:save',
      draft([{ kind: 'interval', everyMinutes: 30, days: [6, 5, 4, 3, 2, 1, 0] }])
    )
    for (const id of [plain.id, seven.id]) {
      const stored = (await onDisk()).automations.find((a) => a.id === id)!
      expect(stored.triggers).toEqual([{ kind: 'interval', everyMinutes: 30 }])
      expect(Object.keys(stored.triggers[0] as object)).toEqual(['kind', 'everyMinutes'])
    }
  })

  it('ac-2: a file written before days existed reads back with no days', async () => {
    const saved = await call<AutomationView>(
      'automations:save',
      draft([{ kind: 'interval', everyMinutes: 30 }])
    )
    stop?.()
    await boot()
    const again = await call<AutomationView | null>('automations:get', saved.id)
    expect(again?.triggers).toEqual([{ kind: 'interval', everyMinutes: 30 }])
  })

  it.each([
    ['an empty list', []],
    ['a day out of range', [1, 7]],
    ['a negative day', [-1]],
    ['a day that is not whole', [1.5]],
    ['a day twice', [1, 1]],
    ['not a list', 'weekdays']
  ])('refuses %s', async (_name, days) => {
    await expect(
      call('automations:save', draft([{ kind: 'interval', everyMinutes: 30, days }]))
    ).rejects.toThrow(/AUTOMATION_INVALID/)
  })
})
