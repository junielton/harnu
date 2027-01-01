/**
 * Automations P8 S-2: bots and their routines (AC-8, AC-40, AC-54), through the app's own channels.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { applyRoutineRules, lastUseful, todayRows, whenOf } from '../../src/main/bots/bots-core'
import type { BotRefusal, BotRow, BotSaved } from '../../src/main/bots/ipc'
import type { AutomationView } from '../../src/main/automations/ipc'
import type { StoredAutomation } from '../../src/main/automations/store'
import type { Bot, FolderState, Run, StartedBy } from '../../src/main/automations/types'
import { mkRealTmp } from '../helpers/tmp'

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

/** `vi.waitFor` gives up after 1 s by itself, too soon on a busy computer. */
const WAIT = 10_000
vi.setConfig({ testTimeout: 30_000 })

const realHome = process.env.HOME
let root = ''
let repo = ''
let other = ''
let stop: (() => void) | null = null
let shell: typeof import('../../src/main/scheduler-shell')
let pushed: string[] = []

const call = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  h.ipc.get(channel)!(null, ...(args as never[])) as Promise<T>

const routineDraft = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: 'Day plan',
  enabled: true,
  triggers: [{ kind: 'times', days: [0, 1, 2, 3, 4, 5, 6], at: ['08:00'] }],
  do: { kind: 'prompt', prompt: 'plan' },
  ...over
})

async function saveBot(over: Record<string, unknown> = {}): Promise<BotRow> {
  const res = await call<BotSaved | BotRefusal>('bots:save', {
    name: 'Ada',
    home: 'general',
    who: 'Plans my day.',
    connectors: [],
    newRoutines: [routineDraft()],
    ...over
  })
  if (!res.ok) throw new Error(`refused: ${JSON.stringify(res)}`)
  return res.row
}

const onDisk = async (): Promise<{
  version: number
  automations: StoredAutomation[]
  bots?: Bot[]
}> => JSON.parse(await fs.readFile(path.join(h.userDataDir, 'automations.json'), 'utf8'))

const stored = async (id: string): Promise<StoredAutomation> =>
  (await onDisk()).automations.find((a) => a.id === id)!

beforeEach(async () => {
  root = mkRealTmp('harnu-bots-core-')
  h.userDataDir = path.join(root, 'data')
  repo = path.join(root, 'portal')
  other = path.join(root, 'web-api')
  for (const d of [h.userDataDir, repo, other]) await fs.mkdir(d)
  process.env.HOME = root
  vi.resetModules()
  h.ipc.clear()
  const mine: string[] = []
  pushed = mine
  const win = {
    isDestroyed: () => false,
    webContents: { send: (channel: string) => mine.push(channel) }
  }
  shell = await import('../../src/main/scheduler-shell')
  const { registerAutomationsIpc } = await import('../../src/main/automations/ipc')
  const { registerBotsIpc } = await import('../../src/main/bots/ipc')
  shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
  registerAutomationsIpc(() => win as never)
  registerBotsIpc(() => win as never)
  stop = shell.stopSchedulerTicker
  await shell.whenSchedulerLoaded()
}, 60_000)

afterEach(() => {
  stop?.()
  stop = null
  if (realHome === undefined) delete process.env.HOME
  else process.env.HOME = realHome
})

describe('keeps the bot without routines', () => {
  it('turning off or deleting its last routine keeps the bot', async () => {
    const { bot, routines } = await saveBot()
    expect(routines).toHaveLength(1)
    await call('automations:setEnabled', routines[0], false)
    expect((await call<BotRow[]>('bots:list'))[0]).toMatchObject({ bot, routines })
    await call('automations:delete', routines[0])
    expect((await call<BotRow[]>('bots:list'))[0]).toMatchObject({ bot, routines: [] })
    expect((await onDisk()).bots).toEqual([{ ...bot, real: bot.folder }])
  })

  it('removing a bot turns its routines off, keeps them its own, and leaves its folder', async () => {
    const ada = await saveBot({ newRoutines: [routineDraft(), routineDraft({ name: 'Close' })] })
    const eve = await saveBot({ name: 'Eve' })
    expect(await call('bots:remove', ada.bot.id)).toEqual({ ok: true })
    expect((await call<BotRow[]>('bots:list')).map((r) => r.bot.name)).toEqual(['Eve'])
    for (const id of ada.routines) {
      const a = await stored(id)
      expect(a.enabled).toBe(false)
      // Still the bot's, so switching it on never runs it as an ordinary automation.
      expect(a.ownerBot).toBe(ada.bot.id)
      expect((a as { offAt?: number }).offAt).toBeGreaterThan(0)
    }
    expect((await stored(eve.routines[0])).enabled).toBe(true)
    expect(await fs.readFile(path.join(ada.path, 'bot.md'), 'utf8')).toBe('Plans my day.')
    // Its folder is still there, so the name does not take it over.
    await expect(saveBot()).rejects.toThrow('homeTaken')

    expect(await call('bots:remove', ada.bot.id)).toEqual({ ok: false, error: 'gone' })
    expect(await call('bots:get', ada.bot.id)).toEqual({ ok: false, error: 'gone' })
    expect(await call('bots:get', eve.bot.id)).toMatchObject({
      who: 'Plans my day.',
      row: { bot: { name: 'Eve' } }
    })
  })

  it('tells the window that bots changed', async () => {
    await saveBot({ newRoutines: [] })
    await vi.waitFor(() => expect(pushed).toContain('bots:changed'), WAIT)
  })
})

describe('keeps routine rules', () => {
  const save = (over: Record<string, unknown>): Promise<AutomationView> =>
    call('automations:save', over)

  it('a routine of a repo bot works in its project, whatever door saves it', async () => {
    const { bot, routines } = await saveBot({ name: 'Rex', home: 'repo', folder: repo })
    const [id] = routines
    expect((await stored(id)).folders).toEqual([repo])

    await save({ id, folders: [other] })
    expect((await stored(id)).folders).toEqual([repo])
    await shell.updateAutomationForAgent({ id, set: { folders: [other, repo] } })
    expect((await stored(id)).folders).toEqual([repo])
    await shell.rewriteAutomations((all) => all.map((a) => ({ ...a, folders: [other] })))
    expect((await stored(id)).folders).toEqual([repo])

    const added = await save(routineDraft({ ownerBot: bot.id, folders: [other] }))
    expect(added.folders).toEqual([repo])
  })

  it('a routine of a general bot works in its home, or in projects', async () => {
    const { bot, path: home, routines } = await saveBot()
    const [id] = routines
    expect((await stored(id)).folders).toEqual([home])
    await save({ id, folders: [repo, other] })
    expect((await stored(id)).folders).toEqual([repo, other])
    await save({ id, folders: [home, repo] })
    expect((await stored(id)).folders).toEqual([repo])
    await save({ id, folders: [home] })
    expect((await stored(id)).folders).toEqual([home])
    const a = { ...(await stored(id)), folders: [] }
    expect(applyRoutineRules(a, [bot]).folders).toEqual([home])
  })

  it('Choose folder on a repo bot routine moves neither the routine nor its day counts', async () => {
    const { routines } = await saveBot({ name: 'Rex', home: 'repo', folder: repo })
    const [id] = routines
    // `claude` is missing here, so a run is recorded as failed without starting a process.
    await call('automations:runNow', id)
    await vi.waitFor(
      () => expect(Object.keys(shell.automationDays(id).projects)).toEqual([repo]),
      WAIT
    )
    await fs.rename(repo, `${repo}-moved`)
    await call('automations:runNow', id)
    await vi.waitFor(
      async () => expect((await stored(id)).perFolder[repo].paused?.why).toBe('folder-gone'),
      WAIT
    )
    await call('automations:needsAct', {
      rowId: `folder-gone:${repo}`,
      action: 'chooseFolder',
      folder: other
    })
    expect((await stored(id)).folders).toEqual([repo])
    expect(Object.keys(shell.automationDays(id).projects)).toEqual([repo])
  })

  it('a new one is Personal unless another subject was chosen', async () => {
    const { bot, routines } = await saveBot({
      newRoutines: [routineDraft(), routineDraft({ subject: 'alerts' })]
    })
    expect((await stored(routines[0])).subject).toBe('personal')
    expect((await stored(routines[1])).subject).toBe('alerts')
    const draft = { ...routineDraft(), folders: [repo] }
    expect((await save({ ...draft, ownerBot: bot.id })).subject).toBe('personal')
    expect((await save({ ...draft, ownerBot: bot.id, subject: 'prs' })).subject).toBe('prs')
    // An ordinary automation, and a later save, are as before.
    expect((await save(draft)).subject).toBe('upkeep')
    await save({ id: routines[0], subject: 'upkeep' })
    await save({ id: routines[0], name: 'x' })
    expect((await stored(routines[0])).subject).toBe('upkeep')
  })

  it('a new routine starts in read only, and a save cannot take it from its bot', async () => {
    const { bot, routines } = await saveBot()
    expect(await stored(routines[0])).toMatchObject({ mode: 'observe', ownerBot: bot.id })
    for (const ownerBot of [null, '', 'someone']) {
      await save({ id: routines[0], ownerBot })
      expect((await stored(routines[0])).ownerBot).toBe(bot.id)
    }
    await expect(save({ ...routineDraft({ ownerBot: 7 }), folders: [repo] })).rejects.toThrow(
      'AUTOMATION_INVALID'
    )
  })
})

describe('a new routine is read only', () => {
  it('unless the operator chooses otherwise, made with the bot or added to it', async () => {
    const { bot, routines } = await saveBot({
      newRoutines: [routineDraft(), routineDraft({ name: 'Fix', mode: 'act' })]
    })
    expect((await stored(routines[0])).mode).toBe('observe')
    expect((await stored(routines[1])).mode).toBe('act')
    const added = await call<AutomationView>('automations:save', {
      ...routineDraft(),
      folders: [repo],
      ownerBot: bot.id
    })
    expect((await stored(added.id)).mode).toBe('observe')
  })
})

// ---- The rows of today ----------------------------------------------------------------------

const TZ = 'UTC'
/** Thursday 2026-12-24. */
const at = (hhmm: string, day = 24): number => Date.parse(`2026-12-${day}T${hhmm}:00Z`)
const NOW = at('12:30')

function routine(id: string, over: Partial<StoredAutomation> = {}): StoredAutomation {
  return {
    id,
    name: id,
    enabled: true,
    subject: 'personal',
    origin: { by: 'operator' },
    triggers: [{ kind: 'times', days: [4], at: ['08:00'] }],
    conditions: [],
    do: { kind: 'prompt', prompt: 'p' },
    folders: ['/a'],
    mode: 'observe',
    model: 'haiku',
    effort: 'low',
    timeoutSeconds: 300,
    carryLastResult: false,
    ifMissed: 'run-once',
    runOnBoot: false,
    notifyOn: 'silent',
    ownerBot: 'b',
    perFolder: {},
    ...over
  }
}

function run(workerId: string, from: string, over: Partial<Run> = {}): Run {
  const startedAt = at(from)
  return {
    workerId,
    startedAt,
    endedAt: startedAt + 60_000,
    durationMs: 60_000,
    status: 'ok',
    result: 'the whole story',
    terminalReason: '',
    numTurns: 1,
    costUsd: 0,
    tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 },
    denials: [],
    folder: '/a',
    asked: true,
    useful: true,
    summary: 'Planned the day',
    ...over
  }
}

const today = (
  routines: StoredAutomation[],
  runs: Run[] = [],
  live: (StartedBy | undefined)[] = [],
  now = NOW
): ReturnType<typeof todayRows> =>
  todayRows({
    routines,
    runsOf: (id) => runs.filter((r) => r.workerId === id),
    // The first routine's.
    liveOf: (id) => (id === routines[0].id ? live : []),
    now,
    tz: TZ
  })

const times = (...hhmm: string[]): Partial<StoredAutomation> => ({
  triggers: [{ kind: 'times', days: [4], at: hhmm }]
})
const paused = { why: 'failures', since: 1 } as FolderState['paused']
const short = (rows: ReturnType<typeof todayRows>): string[] =>
  rows.map((r) => `${new Date(r.at).toISOString().slice(11, 16)} ${r.automationId} ${r.state}`)

describe('lists the day', () => {
  it('one row per time: done, did not run, running, next once in the whole bot, then later', () => {
    const rows = today(
      [
        routine('plan', times('18:00', '08:00', '10:00', '12:00')),
        routine('close', times('17:00', '20:00'))
      ],
      [run('plan', '08:01')],
      [undefined]
    )
    expect(short(rows)).toEqual([
      '08:00 plan done',
      '10:00 plan missed',
      '12:00 plan running',
      '17:00 close next',
      '18:00 plan later',
      '20:00 close later'
    ])
    expect(rows[0]).toMatchObject({ line: 'Planned the day', result: 'the whole story' })
  })

  it('a run that failed is done, with the failure as its line', () => {
    const failed = { useful: false, summary: undefined }
    const rows = today(
      [routine('plan', times('08:00', '09:00'))],
      [
        run('plan', '08:00', { ...failed, status: 'error', result: '\nAPI error\nmore' }),
        run('plan', '09:00', {
          ...failed,
          status: 'timeout',
          result: '{"half"',
          terminalReason: 'timeout'
        })
      ]
    )
    expect(rows).toMatchObject([
      { state: 'done', line: 'API error' },
      { state: 'done', line: 'timeout' }
    ])
  })

  it('marks the row of a run that failed, and no other', () => {
    const rows = today(
      [routine('plan', times('08:00', '09:00', '18:00'))],
      [
        run('plan', '08:00', { useful: false, status: 'timeout' }),
        run('plan', '09:00', { useful: false, summary: undefined, result: '' })
      ]
    )
    expect(rows.map((r) => [r.state, r.failed])).toEqual([
      ['done', true],
      ['done', undefined],
      ['next', undefined]
    ])
  })

  it('a run that said nothing is done without a line, and a skip is not a run', () => {
    const rows = today(
      [routine('plan', times('08:00', '09:00'))],
      [
        run('plan', '08:00', { useful: false, summary: undefined, result: '' }),
        run('plan', '09:00', { status: 'skipped', skipReason: 'condition' })
      ]
    )
    expect(rows).toEqual([
      { automationId: 'plan', at: at('08:00'), state: 'done' },
      { automationId: 'plan', at: at('09:00'), state: 'missed' }
    ])
  })

  it('a time that waits for its turn is still to come', () => {
    const waiting = { key: `time:${at('08:00')}`, line: 'times', at: at('08:00') }
    const a = routine('plan', {
      ...times('08:00', '14:00'),
      perFolder: { '/a': { failureStreak: 0, seenKeys: [], pending: waiting } }
    })
    expect(short(today([a]))).toEqual(['08:00 plan next', '14:00 plan later'])
    // And so is one that came this very moment, before the engine has looked.
    expect(short(today([routine('x', times('12:30'))]))).toEqual(['12:30 x next'])
  })

  it('off or paused, only the runs it had', () => {
    const runs = [run('plan', '08:00')]
    const t = times('08:00', '10:00', '18:00')
    const off = routine('plan', { ...t, enabled: false })
    const held = routine('plan', {
      ...t,
      perFolder: { '/a': { failureStreak: 3, seenKeys: [], paused } }
    })
    expect(short(today([off], runs))).toEqual(['08:00 plan done'])
    expect(short(today([held], runs))).toEqual(['08:00 plan done'])
  })

  it('every few minutes or on events: each useful run or failure, and nothing ahead', () => {
    const rows = today(
      [
        routine('watch', { triggers: [{ kind: 'interval', everyMinutes: 30 }] }),
        routine('review', { triggers: [{ kind: 'pr', on: 'opened' }] })
      ],
      [
        run('watch', '09:00'),
        run('watch', '09:30', { useful: false, summary: undefined }),
        run('watch', '10:00', {
          status: 'error',
          useful: false,
          summary: undefined,
          result: 'broke'
        }),
        run('watch', '10:30', { status: 'skipped' }),
        { ...run('watch', '09:00'), startedAt: at('09:00', 23), endedAt: at('09:01', 23) },
        run('review', '09:15')
      ],
      [{ by: 'interval' }]
    )
    expect(short(rows)).toEqual(['09:01 watch done', '09:16 review done', '10:01 watch done'])
    expect(rows[2].line).toBe('broke')
  })

  it('several projects share one row per time, with the last run to end', () => {
    const a = routine('plan', { ...times('08:00'), folders: ['/a', '/b'] })
    const runs = [
      run('plan', '08:00', { folder: '/a', endedAt: at('08:20'), summary: 'from a' }),
      run('plan', '08:01', { folder: '/b', endedAt: at('08:05'), summary: 'from b' })
    ]
    expect(today([a], runs)).toMatchObject([{ state: 'done', line: 'from a' }])
    expect(today([a], runs, [{ by: 'time', at: at('08:00') }])).toMatchObject([
      { state: 'running' }
    ])
  })

  /** A routine with a time, an interval and an event, and what each kind of run says. */
  const mixed = (over: Partial<StoredAutomation> = {}): StoredAutomation =>
    routine('plan', {
      triggers: [
        { kind: 'times', days: [4], at: ['08:00', '18:00'] },
        { kind: 'interval', everyMinutes: 60 },
        { kind: 'pr', on: 'opened' }
      ],
      ...over
    })
  const by = (startedBy: StartedBy, from: string, summary: string, over: Partial<Run> = {}): Run =>
    run('plan', from, { startedBy, summary, ...over })
  const lines = (rows: ReturnType<typeof todayRows>): string[] =>
    rows.map((r) =>
      `${new Date(r.at).toISOString().slice(11, 16)} ${r.state} ${r.line ?? ''}`.trim()
    )
  const forEight: StartedBy = { by: 'time', at: at('08:00') }

  it('a time takes only its own run; an interval or event run has its own row', () => {
    const own = [by(forEight, '08:00', 'planned')]
    const others = [
      by({ by: 'interval' }, '09:00', 'looked'),
      by({ by: 'interval' }, '10:00', '', { useful: false, summary: undefined }),
      by({ by: 'event' }, '11:00', 'reviewed'),
      by({ by: 'boot' }, '11:30', 'booted')
    ]
    const loose = ['09:01 done looked', '11:01 done reviewed', '11:31 done booted']
    expect(lines(today([mixed()], [...own, ...others]))).toEqual([
      '08:00 done planned',
      ...loose,
      '18:00 next'
    ])
    expect(lines(today([mixed()], others))).toEqual(['08:00 missed', ...loose, '18:00 next'])
    // While they are live they are for no time either.
    const live: StartedBy[] = [{ by: 'interval' }, { by: 'event' }]
    expect(lines(today([mixed()], own, live))).toEqual(['08:00 done planned', '18:00 next'])
    expect(lines(today([mixed()], [], [forEight]))).toEqual(['08:00 running', '18:00 next'])
  })

  it('a run made up later belongs to the time that was missed', () => {
    const a = routine('plan', times('08:00', '12:00'))
    const runs = [
      by(forEight, '12:20', 'late'),
      by({ by: 'time', at: at('12:00') }, '12:00', 'noon')
    ]
    expect(lines(today([a], runs))).toEqual(['08:00 done late', '12:00 done noon'])
    // One from yesterday is not in today.
    const old = [by({ by: 'time', at: at('23:00', 23) }, '00:10', 'old')]
    expect(lines(today([a], old))).toEqual(['08:00 missed', '12:00 missed'])
  })

  it('Run now has its own row at the time it was pressed, and changes no planned time', () => {
    const now: StartedBy = { by: 'now', at: at('12:10') }
    const pressed = by(now, '12:12', 'on demand')
    const quiet = by(now, '12:12', '', { useful: false, summary: undefined })
    const done = by(forEight, '08:00', 'planned')
    const a = routine('plan', times('08:00', '18:00'))
    expect(lines(today([a], [], [now]))).toEqual(['08:00 missed', '12:10 running', '18:00 next'])
    expect(lines(today([a], [pressed]))).toEqual([
      '08:00 missed',
      '12:10 done on demand',
      '18:00 next'
    ])
    expect(lines(today([a], [done, quiet]))).toEqual([
      '08:00 done planned',
      '12:10 done',
      '18:00 next'
    ])
    // The same without times, and switched off.
    for (const over of [{ triggers: [{ kind: 'interval' as const, everyMinutes: 30 }] }, {}]) {
      const other = routine('plan', { enabled: false, ...over })
      expect(lines(today([other], [quiet]))).toEqual(['12:10 done'])
      expect(lines(today([other], [], [now]))).toEqual(['12:10 running'])
    }
  })

  it('a time from before the routine was created has no row', () => {
    const t = times('08:00', '10:00', '12:00', '18:00')
    const created = (hhmm: string): string[] =>
      lines(today([routine('plan', { ...t, createdAt: at(hhmm) })]))
    expect(created('10:00')).toEqual(['10:00 missed', '12:00 missed', '18:00 next'])
    expect(created('10:01')).toEqual(['12:00 missed', '18:00 next'])
    expect(created('23:00')).toHaveLength(0)
    expect(lines(today([routine('plan', t)]))).toHaveLength(4)
  })

  it('a time taken off the routine keeps the run it had', () => {
    const runs = [by(forEight, '08:00', 'planned')]
    expect(lines(today([routine('plan', times('18:00'))], runs))).toEqual([
      '08:00 done planned',
      '18:00 next'
    ])
  })

  it('today is the local day, and a time of another weekday is not in it', () => {
    const a = routine('plan', { triggers: [{ kind: 'times', days: [3], at: ['23:00'] }] })
    expect(today([a])).toEqual([])
    // 12:30 on Thursday in UTC is 02:30 on Friday in Kiritimati.
    const fri = routine('plan', { triggers: [{ kind: 'times', days: [5], at: ['09:00'] }] })
    const rows = todayRows({
      routines: [fri],
      runsOf: () => [],
      liveOf: () => [],
      now: NOW,
      tz: 'Pacific/Kiritimati'
    })
    expect(short(rows)).toEqual(['19:00 plan next'])
  })

  it('a stored trigger that is not valid gives no row, and breaks nothing', () => {
    const bad = routine('bad', { triggers: [{ kind: 'times', days: [9], at: ['x'] }] })
    expect(short(today([bad, routine('plan', times('18:00'))]))).toEqual(['18:00 plan next'])
  })

  it('the last useful run skips the ones that had nothing to say', () => {
    expect(
      lastUseful([
        run('plan', '08:00', { summary: 'first' }),
        run('plan', '09:00', { summary: 'second' }),
        run('plan', '10:00', { useful: false, summary: undefined }),
        run('plan', '11:00', { status: 'error', useful: false, summary: undefined })
      ])
    ).toEqual({ at: at('09:01'), line: 'second' })
    expect(lastUseful([run('plan', '10:00', { summary: undefined })])).toBeUndefined()
  })

  it('bots:list reads them from the run files, with the counts of the home', async () => {
    const { routines, path: home } = await saveBot({
      newRoutines: [routineDraft({ triggers: [{ kind: 'interval', everyMinutes: 30 }] })]
    })
    const [id] = routines
    const now = Date.now()
    await fs.mkdir(path.join(h.userDataDir, 'scheduler-runs'), { recursive: true })
    const line = { ...run(id, '08:00'), folder: home, startedAt: now, endedAt: now }
    await fs.writeFile(
      path.join(h.userDataDir, 'scheduler-runs', `${id}.jsonl`),
      JSON.stringify(line) + '\n'
    )
    await fs.writeFile(path.join(home, 'memory', 'a.md'), 'x')
    await fs.writeFile(path.join(home, 'journal', '2026-12-24.md'), 'x')
    await fs.writeFile(path.join(home, 'proposals', 'bad.json'), '{}')
    const [row] = await call<BotRow[]>('bots:list')
    expect(row).toMatchObject({
      routines: [id],
      today: [{ automationId: id, at: now, state: 'done', line: 'Planned the day' }],
      lastUseful: { at: now, line: 'Planned the day' },
      notes: 1,
      journalDays: 1,
      proposals: [],
      unread: 1
    })
    expect(row.blocked).toBeUndefined()
  })
})

it('says when a routine runs, in the words a proposal uses', () => {
  expect(
    whenOf([
      { kind: 'times', days: [1, 2], at: ['08:00', '17:00'] },
      { kind: 'interval', everyMinutes: 30 },
      { kind: 'pr', on: 'opened' }
    ])
  ).toBe('days 1, 2 at 08:00, 17:00; every 30 minutes; on pr opened')
})
