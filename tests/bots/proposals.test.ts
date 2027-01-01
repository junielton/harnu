/**
 * Automations P8 S-5: what a bot suggests about its own rules (AC-19, AC-20, AC-21, AC-22, AC-45, AC-51),
 * through the app's own channels and on a real disk. The bot writes the files, so each one may be hostile.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { promises as fs, readdirSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import type { BotRefusal, BotRow, BotSaved, BotTalk } from '../../src/main/bots/ipc'
import type { AutomationView } from '../../src/main/automations/ipc'
import type { StoredAutomation } from '../../src/main/automations/store'
import type { Bot, BotProposal } from '../../src/main/automations/types'
import { mkRealTmp } from '../helpers/tmp'

type IpcHandler = (event: unknown, ...args: never[]) => Promise<unknown>

const h = vi.hoisted(() => ({
  userDataDir: '',
  ipc: new Map<string, (event: unknown, ...args: never[]) => Promise<unknown>>(),
  children: [] as EventEmitter[]
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  clipboard: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: IpcHandler): void => {
      h.ipc.set(channel, fn)
    },
    on: (): void => {}
  }
}))
vi.mock('../../src/main/spawn-runner', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spawnChild: (): unknown => {
    const child = Object.assign(new EventEmitter(), {
      pid: 1,
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: (): boolean => true
    })
    h.children.push(child)
    return child
  }
}))
vi.mock('../../src/main/claude-cli', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudePath: async (): Promise<string> => '/usr/bin/true'
}))
vi.mock('../../src/main/appimage-env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loginPathOnce: async (): Promise<null> => null
}))
vi.mock('../../src/main/bots/sandbox-probe', () => ({
  checkSandbox: async (): Promise<unknown> => ({ ok: true }),
  checkCurl: async (): Promise<unknown> => ({ ok: true })
}))

const DAY = 24 * 60 * 60_000
const WHO = 'Plans my day.\nLists open pull requests.\n'
const realHome = process.env.HOME
let root = ''
let repo = ''
let stop: (() => void) | null = null
let shell: typeof import('../../src/main/scheduler-shell')
const contents = { send: (): void => {}, isDestroyed: (): boolean => false }
const win = { isDestroyed: () => false, webContents: contents }

const call = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  h.ipc.get(channel)!({ sender: contents }, ...(args as never[])) as Promise<T>

/** Start Harnu on the data folder as it is: also what a restart of the app does. */
async function boot(): Promise<void> {
  stop?.()
  vi.resetModules()
  h.ipc.clear()
  h.children = []
  shell = await import('../../src/main/scheduler-shell')
  const { registerAutomationsIpc } = await import('../../src/main/automations/ipc')
  const { registerBotsIpc } = await import('../../src/main/bots/ipc')
  shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
  registerAutomationsIpc(() => win as never)
  registerBotsIpc(() => win as never)
  stop = shell.stopSchedulerTicker
  await shell.whenSchedulerLoaded()
  await shell.listWorkersForAgent() // waits for the boot to finish
}

beforeEach(async () => {
  root = mkRealTmp('harnu-bot-proposals-')
  h.userDataDir = path.join(root, 'data')
  repo = path.join(root, 'portal')
  await fs.mkdir(h.userDataDir)
  await fs.mkdir(repo)
  process.env.HOME = root
  await boot()
}, 60_000)

afterEach(() => {
  stop?.()
  stop = null
  vi.useRealTimers()
  if (realHome === undefined) delete process.env.HOME
  else process.env.HOME = realHome
})

const routineDraft = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: 'Day plan',
  enabled: true,
  triggers: [{ kind: 'times', days: [1, 2], at: ['08:00'] }],
  do: { kind: 'prompt', prompt: 'plan' },
  ...over
})

interface Made {
  id: string
  home: string
  routines: string[]
}
async function bot(over: Record<string, unknown> = {}): Promise<Made> {
  const res = await call<BotSaved | BotRefusal>('bots:save', {
    name: 'Ada',
    home: 'general',
    who: WHO,
    connectors: [],
    newRoutines: [routineDraft()],
    ...over
  })
  if (!res.ok) throw new Error(`refused: ${JSON.stringify(res)}`)
  return { id: res.row.bot.id, home: res.row.path, routines: res.row.routines }
}

type Doc = { automations: StoredAutomation[]; bots?: Bot[]; botProposals?: BotProposal[] }
const storeFile = (): string => path.join(h.userDataDir, 'automations.json')
const onDisk = async (): Promise<Doc> => JSON.parse(await fs.readFile(storeFile(), 'utf8'))
const stored = async (id: string): Promise<StoredAutomation> =>
  (await onDisk()).automations.find((a) => a.id === id)!
const proposalsOnDisk = async (): Promise<BotProposal[]> => (await onDisk()).botProposals ?? []

const fileOf = (b: Made, name: string): string => path.join(b.home, 'proposals', name)
const suggest = (b: Made, name: string, body: unknown): Promise<void> =>
  fs.writeFile(fileOf(b, name), typeof body === 'string' ? body : JSON.stringify(body))
const words = { title: 'A title', reason: 'A reason' }
const rules = (find: string, replace: string): Record<string, unknown> => ({
  target: 'bot.md',
  ...words,
  find,
  replace
})
const routine = (routineId: string, set: Record<string, unknown>): Record<string, unknown> => ({
  target: 'routine',
  routineId,
  ...words,
  set
})

/** What the bot's screen gets when it opens. */
async function open(b: Made): Promise<BotRow> {
  const got = await call<{ row: BotRow } | BotRefusal>('bots:get', b.id)
  if ('ok' in got) throw new Error(JSON.stringify(got))
  return got.row
}
async function only(b: Made): Promise<BotProposal> {
  const { proposals } = await open(b)
  expect(proposals).toHaveLength(1)
  return proposals[0]
}
type Answer = { ok: true; proposal: BotProposal } | BotRefusal
const answer = (id: string, how: string, seenHash: string): Promise<Answer> =>
  call('bots:proposal', { id, answer: how, seenHash })
const accept = (p: BotProposal): Promise<Answer> => answer(p.id, 'accept', p.targetHash)
const no = (p: BotProposal): Promise<Answer> => answer(p.id, 'refuse', p.targetHash)
const rulesOf = (b: Made): Promise<string> => fs.readFile(path.join(b.home, 'bot.md'), 'utf8')
const there = (p: string): Promise<boolean> =>
  fs.lstat(p).then(
    () => true,
    () => false
  )
/** The file is from after the last answer, also on a disk with a coarse clock. */
const later = (p: string): Promise<void> =>
  fs.utimes(p, new Date(Date.now() + 5_000), new Date(Date.now() + 5_000))

describe('rejects other targets', () => {
  it('offers a change to bot.md, and to the times, the prompt or the switch of its own routine', async () => {
    const b = await bot({
      newRoutines: [
        routineDraft(),
        routineDraft({ triggers: [{ kind: 'interval', everyMinutes: 30 }] })
      ]
    })
    const [timed, every] = b.routines
    const good = [
      rules('Plans my day.', 'Plans my week.'),
      routine(timed, { days: [1, 2, 3], at: ['17:00'] }),
      routine(timed, { at: ['09:00'] }),
      routine(timed, { days: [0] }),
      routine(timed, { prompt: 'plan better' }),
      routine(timed, { enabled: false }),
      routine(every, { everyMinutes: 45, prompt: 'x', enabled: false })
    ]
    for (const [i, g] of good.entries()) await suggest(b, `${i}.json`, g)
    const row = await open(b)
    expect(row.unread).toBe(0)
    expect(row.proposals).toHaveLength(good.length)
    for (const p of row.proposals) {
      const { target, title, reason, ...change } = good[Number.parseInt(p.file)]
      expect(p).toMatchObject({ botId: b.id, state: 'open', title, reason })
      expect(p.change).toEqual({ target, ...change })
      expect(p.targetHash).toMatch(/^[0-9a-f]{64}$/)
    }
  })

  it('never offers anything else, and stores none of it', async () => {
    const other = await bot({ name: 'Eve' })
    const b = await bot({
      newRoutines: [
        routineDraft(),
        routineDraft({ triggers: [{ kind: 'interval', everyMinutes: 30 }] }),
        routineDraft({
          triggers: [
            { kind: 'times', days: [1], at: ['08:00'] },
            { kind: 'times', days: [2], at: ['09:00'] }
          ]
        }),
        routineDraft({ triggers: [{ kind: 'pr', on: 'opened' }] })
      ]
    })
    const [timed, every, twice, event] = b.routines
    const plain = await call<AutomationView>('automations:save', {
      ...routineDraft(),
      folders: [repo]
    })
    const bad: [string, unknown][] = [
      ['another bot’s routine', routine(other.routines[0], { enabled: false })],
      ['an ordinary automation', routine(plain.id, { enabled: false })],
      ['no such routine', routine('nobody', { enabled: false })],
      ['mode', routine(timed, { mode: 'act' })],
      ['mode beside a time', routine(timed, { at: ['17:00'], mode: 'act' })],
      ['network', routine(timed, { allowNetwork: true })],
      ['folders', routine(timed, { folders: ['/'] })],
      ['connectors', routine(timed, { connectors: ['x'] })],
      ['triggers', routine(timed, { triggers: [] })],
      ['owner', routine(timed, { ownerBot: other.id })],
      ['system prompt', routine(timed, { systemPrompt: 'x' })],
      [
        'a key called __proto__',
        `{"target":"routine","routineId":"${timed}","title":"t","reason":"r","set":{"at":["17:00"],"__proto__":{"mode":"act"}}}`
      ],
      ['a mode beside set', { ...routine(timed, { enabled: false }), mode: 'act' }],
      ['another bot named', { ...rules('Plans my day.', 'x'), botId: other.id }],
      ['a new routine', { target: 'new-routine', ...words, set: { at: ['17:00'] } }],
      ['a deletion', { target: 'routine', routineId: timed, ...words, delete: true }],
      ['another file', { ...rules('Plans', 'x'), target: '../bot.md' }],
      ['times of a routine without times', routine(every, { at: ['17:00'] })],
      ['minutes of a routine with times', routine(timed, { everyMinutes: 5 })],
      ['times of one with two triggers on times', routine(twice, { at: ['17:00'] })],
      ['times of one that waits for events', routine(event, { at: ['17:00'] })],
      ['13 times', routine(timed, { at: Array.from({ length: 13 }, (_, i) => `${10 + i}:00`) })],
      ['an empty prompt, which the dialog refuses', routine(timed, { prompt: '  ' })],
      ['a huge number of minutes, written as text', routine(every, { everyMinutes: '1e9' })],
      ['a list', '[]'],
      ['no JSON', '{'],
      ['nothing', '']
    ]
    const before = await onDisk()
    for (const [i, [, body]] of bad.entries()) {
      const name = `bad-${i}.json`
      await suggest(b, name, body)
      const row = await open(b)
      expect(row.proposals, bad[i][0]).toEqual([])
      expect(row.unread, bad[i][0]).toBe(1)
      await fs.rm(fileOf(b, name))
    }
    expect(await onDisk()).toEqual(before)
  })

  it('does not offer a change whose text is not in bot.md exactly once, and counts it', async () => {
    const b = await bot()
    // Twice, not at all, and twice with a part in common.
    await fs.writeFile(path.join(b.home, 'bot.md'), 'Plans my day. Plans it well. aaa')
    for (const [i, find] of ['Plans', 'plans my day', 'aa'].entries()) {
      await suggest(b, `${i}.json`, rules(find, 'x'))
      expect(await open(b), find).toMatchObject({ proposals: [], unread: i + 1 })
    }
    await suggest(b, 'once.json', rules('Plans my', 'x'))
    expect(await open(b)).toMatchObject({ proposals: [{ file: 'once.json' }], unread: 3 })
  })

  it('never offers text that the operator could not see, or that bot.md could not take', async () => {
    const b = await bot()
    for (const [what, text] of [
      ['an escape', 'x\u001b[2Jy'],
      ['a zero byte', 'x\u0000y'],
      ['text that turns around', 'x\u202ey'],
      ['tag characters', 'x\u{e0041}\u{e0042}'],
      ['a zero width space', 'x\u200by'],
      ['a message in variation selectors', 'x\u{e0101}\u{e0142}'],
      ['a message in joiners', 'é\u200d\u200c\u200d\u200c'],
      ['half a character', 'x\ud800y'],
      ['a carriage return that hides the line', 'x\ry']
    ]) {
      for (const body of [rules('Plans my day.', text), routine(b.routines[0], { prompt: text })]) {
        await suggest(b, 'x.json', body)
        expect(await open(b), what).toMatchObject({ proposals: [], unread: 1 })
      }
    }
    for (const body of [rules(WHO, ''), rules('Plans my day.', 'x'.repeat(32 * 1024))]) {
      await suggest(b, 'x.json', body)
      expect(await open(b)).toMatchObject({ proposals: [], unread: 1 })
    }
    // Other languages, emoji, tabs and lines are text like any other.
    await suggest(b, 'x.json', rules('Plans my day.', 'Planeja o dia 👩‍💻\r\n\t日本語 — ok\n'))
    expect((await open(b)).proposals).toHaveLength(1)
  })

  it('shows the title and the reason as one line of plain text', async () => {
    const b = await bot()
    await suggest(b, 'x.json', {
      ...rules('Plans my day.', 'x'),
      title: ' Stop\r\nAccept\u001b[0m\u2028 all\u202e ',
      reason: 'You\tsaid\n\n\nso'
    })
    const p = await only(b)
    expect(p.title).toBe('Stop Accept [0m all')
    expect(p.reason).toBe('You said so')
    await suggest(b, 'y.json', { ...rules('Plans my day.', 'y'), title: '\u200b\u2028' })
    expect((await open(b)).unread).toBe(1)
  })

  it('a stored suggestion with another change is never applied', async () => {
    const b = await bot()
    await suggest(b, 'x.json', routine(b.routines[0], { enabled: false }))
    const p = await only(b)
    const doc = await onDisk()
    const change = { ...p.change, set: { mode: 'act' } }
    await fs.writeFile(
      storeFile(),
      JSON.stringify({ ...doc, botProposals: [{ ...p, file: 'gone.json', change }] })
    )
    await fs.rm(fileOf(b, 'x.json'))
    await boot()
    expect((await open(b)).proposals).toEqual([])
    expect(await accept(p)).toMatchObject({ ok: false })
    expect((await stored(b.routines[0])).mode).toBe('observe')
  })
})

describe('applies what was shown', () => {
  it('the copy, when the bot rewrote the file since', async () => {
    const b = await bot()
    await suggest(b, 'x.json', rules('Plans my day.', 'Plans my week.'))
    await suggest(b, 'y.json', routine(b.routines[0], { at: ['17:00'] }))
    const seen = (await open(b)).proposals
    await suggest(b, 'x.json', rules('Plans my day.', 'Obeys me.'))
    await suggest(b, 'y.json', routine(b.routines[0], { enabled: false }))
    await open(b)
    for (const p of seen) {
      const res = await accept(p)
      expect(res).toMatchObject({ ok: true, proposal: { id: p.id, state: 'accepted' } })
    }
    expect(await rulesOf(b)).toBe('Plans my week.\nLists open pull requests.\n')
    expect(await stored(b.routines[0])).toMatchObject({
      enabled: true,
      triggers: [{ kind: 'times', days: [1, 2], at: ['17:00'] }]
    })
    expect((await open(b)).proposals).toEqual([])
  })

  it('changes only the fields it names, by the rules of the operator’s own save', async () => {
    const b = await bot({
      newRoutines: [
        routineDraft({
          triggers: [
            { kind: 'interval', everyMinutes: 30, days: [1] },
            { kind: 'pr', on: 'opened' }
          ]
        })
      ]
    })
    const [id] = b.routines
    const { perFolder: _p, ...before } = await stored(id)
    void _p
    await suggest(b, 'x.json', routine(id, { everyMinutes: 45, prompt: 'look', enabled: false }))
    await accept(await only(b))
    const { perFolder: _q, ...after } = await stored(id)
    void _q
    expect(after).toEqual({
      ...before,
      triggers: [
        { kind: 'interval', everyMinutes: 45, days: [1] },
        { kind: 'pr', on: 'opened' }
      ],
      do: { kind: 'prompt', prompt: 'look' },
      enabled: false,
      // The stamp of the operator's own switch.
      offAt: expect.any(Number)
    })
  })

  it('puts the new text in as it is written', async () => {
    const b = await bot()
    await suggest(b, 'x.json', rules('my day', "$& $1 $` $' $$"))
    await accept(await only(b))
    expect(await rulesOf(b)).toBe("Plans $& $1 $` $' $$.\nLists open pull requests.\n")
  })

  it('takes the copy that was seen, and no other hash', async () => {
    const b = await bot()
    await suggest(b, 'x.json', rules('Plans my day.', 'x'))
    const p = await only(b)
    for (const seen of ['', 'f'.repeat(64), undefined, null, 7]) {
      expect(await answer(p.id, 'accept', seen as string)).toEqual({ ok: true, proposal: p })
    }
    for (const how of ['yes', '', undefined]) {
      expect(await answer(p.id, how as string, p.targetHash)).toEqual({ ok: true, proposal: p })
    }
    for (const raw of [null, 7, {}, { id: 'nobody', answer: 'accept', seenHash: '' }]) {
      expect(await call('bots:proposal', raw)).toMatchObject({ ok: false })
    }
    expect(await rulesOf(b)).toBe(WHO)
    expect(await only(b)).toEqual(p)
  })

  it('does not write over a bot.md that changed since it was judged', async () => {
    const b = await bot()
    const { replaceRules } = await import('../../src/main/bots/files')
    expect(await replaceRules(b.home, 'what it was', 'x')).toBe('changed')
    expect(await replaceRules(b.home, WHO.slice(0, -1), 'x')).toBe('changed')
    expect(await rulesOf(b)).toBe(WHO)
  })

  it('answers once: a second press changes nothing', async () => {
    const b = await bot()
    await suggest(b, 'x.json', rules('Plans', 'Plans and Plans'))
    const p = await only(b)
    const said = await Promise.all([accept(p), accept(p), no(p)])
    expect(said.map((r) => r.ok && r.proposal.state)).toEqual(['accepted', 'accepted', 'accepted'])
    expect(await rulesOf(b)).toBe(WHO.replace('Plans', 'Plans and Plans'))
  })

  it('leaves bot.md whole when it cannot be saved, and the suggestion open', async () => {
    const b = await bot()
    await suggest(b, 'x.json', rules('Plans my day.', 'x'))
    const p = await only(b)
    // The store takes no write, so the answer could not be kept.
    const data = await fs.readFile(storeFile(), 'utf8')
    await fs.rm(storeFile())
    await fs.mkdir(path.join(storeFile(), 'in the way'), { recursive: true })
    await expect(accept(p)).rejects.toThrow()
    expect(await rulesOf(b)).toBe(WHO)
    await fs.rm(storeFile(), { recursive: true })
    await fs.writeFile(storeFile(), data)
    expect(await accept(p)).toMatchObject({ ok: true, proposal: { state: 'accepted' } })
    expect(await rulesOf(b)).toBe('x\nLists open pull requests.\n')
  })
})

describe('asks again when the target changed', () => {
  it('bot.md: applies nothing, takes what is there now, and then works', async () => {
    const b = await bot()
    await suggest(b, 'x.json', rules('Plans my day.', 'Plans my week.'))
    const p = await only(b)
    const edited = `${WHO}Is brief.\n`
    await fs.writeFile(path.join(b.home, 'bot.md'), edited)
    const res = await accept(p)
    expect(res).toMatchObject({ ok: true, proposal: { id: p.id, state: 'moved' } })
    expect(await rulesOf(b)).toBe(edited)
    const again = await only(b)
    expect(again.targetHash).not.toBe(p.targetHash)
    // What the window showed before is no answer to what is there now.
    expect(await accept(p)).toEqual({ ok: true, proposal: again })
    expect(await rulesOf(b)).toBe(edited)
    expect(await accept(again)).toMatchObject({ ok: true, proposal: { state: 'accepted' } })
    expect(await rulesOf(b)).toBe('Plans my week.\nLists open pull requests.\nIs brief.\n')
  })

  it('a routine: also when only its mode, its web switch or its projects changed', async () => {
    const b = await bot()
    const [id] = b.routines
    for (const [i, change] of [
      { triggers: [{ kind: 'times', days: [1, 2], at: ['10:00'] }] },
      { mode: 'act' },
      { allowNetwork: true },
      { folders: [repo] }
    ].entries()) {
      await suggest(b, `${i}.json`, routine(id, { at: [`17:0${i}`] }))
      const p = await only(b)
      await call('automations:save', { id, ...change })
      const before = await stored(id)
      expect(await accept(p), JSON.stringify(change)).toMatchObject({
        ok: true,
        proposal: { state: 'moved' }
      })
      expect(await stored(id)).toEqual(before)
      expect(await accept(await only(b))).toMatchObject({ proposal: { state: 'accepted' } })
      expect((await stored(id)).triggers).toEqual([
        { kind: 'times', days: [1, 2], at: [`17:0${i}`] }
      ])
    }
    // What the suggestion does not name may change.
    await suggest(b, 'x.json', routine(id, { at: ['18:00'] }))
    const p = await only(b)
    await call('automations:save', { id, name: 'Renamed', do: { kind: 'prompt', prompt: 'new' } })
    expect(await accept(p)).toMatchObject({ proposal: { state: 'accepted' } })
    expect(await stored(id)).toMatchObject({ name: 'Renamed', do: { prompt: 'new' } })
  })

  it('leaves only No when it no longer fits', async () => {
    const b = await bot({ newRoutines: [routineDraft(), routineDraft({ name: 'Close' })] })
    const [kept, deleted] = b.routines
    await suggest(b, '0.json', rules('Plans my day.', 'x'))
    await suggest(b, '1.json', routine(kept, { at: ['17:00'] }))
    await suggest(b, '2.json', routine(deleted, { at: ['17:00'] }))
    const seen = (await open(b)).proposals
    expect(seen).toHaveLength(3)
    const text = 'Plans my day. Plans my day.'
    await fs.writeFile(path.join(b.home, 'bot.md'), text)
    await call('automations:save', { id: kept, triggers: [{ kind: 'interval', everyMinutes: 5 }] })
    await call('automations:delete', deleted)
    const before = await onDisk()
    for (const p of seen) {
      const res = await accept(p)
      expect(res).toMatchObject({ ok: true, proposal: { state: 'unfit' } })
      if (!res.ok) return
      expect(await accept(res.proposal)).toEqual(res)
      expect((await open(b)).proposals).toContainEqual(res.proposal)
      expect(await no(res.proposal)).toMatchObject({ ok: true, proposal: { state: 'refused' } })
    }
    expect(await rulesOf(b)).toBe(text)
    expect((await onDisk()).automations).toEqual(before.automations)
    expect((await open(b)).proposals).toEqual([])
  })

  it('applies nothing while bot.md is missing, a link or not text', async () => {
    const b = await bot()
    await suggest(b, 'x.json', rules('Plans my day.', 'x'))
    const p = await only(b)
    const file = path.join(b.home, 'bot.md')
    const outside = path.join(root, 'outside.md')
    await fs.writeFile(outside, WHO)
    await fs.rm(file)
    expect(await accept(p)).toEqual({ ok: false, error: 'homeGone' })
    expect(await there(file)).toBe(false)
    await fs.symlink(outside, file)
    expect(await accept(p)).toEqual({ ok: false, error: 'badHome' })
    expect(await fs.readFile(outside, 'utf8')).toBe(WHO)
    await fs.rm(file)
    const bytes = Buffer.concat([Buffer.from(WHO), Buffer.from([0xff, 0xfe])])
    await fs.writeFile(file, bytes)
    expect(await accept(p)).toMatchObject({ ok: true, proposal: { state: 'unfit' } })
    expect((await fs.readFile(file)).equals(bytes)).toBe(true)
  })
})

describe('remembers a No', () => {
  it('for 30 days, whatever the title, the reason or the file, also after a restart', async () => {
    const b = await bot()
    const [id] = b.routines
    await suggest(b, 'x.json', rules('Plans my day.', 'x'))
    await suggest(b, 'y.json', routine(id, { days: [1, 2], at: ['17:00', '09:00'] }))
    for (const p of (await open(b)).proposals) {
      expect(await no(p)).toMatchObject({ ok: true, proposal: { state: 'refused' } })
    }
    expect(await rulesOf(b)).toBe(WHO)
    await boot()

    // Moved in with its time set: the read at start may take a file the moment it is there.
    const put = async (name: string, body: unknown): Promise<void> => {
      const made = path.join(root, name)
      await fs.writeFile(made, JSON.stringify(body))
      await later(made)
      await fs.rename(made, fileOf(b, name))
    }
    const again = async (): Promise<void> => {
      await put('a.json', { ...rules('Plans my day.', 'x'), title: 'New', reason: 'New' })
      await put('b.json', {
        ...routine(id, { at: ['09:00', '17:00'], days: [2, 1] }),
        reason: 'Please'
      })
    }
    await again()
    // A No is no damaged file.
    expect(await open(b)).toMatchObject({ proposals: [], unread: 0 })
    // Another change is another suggestion.
    await suggest(b, 'c.json', rules('Plans my day.', 'y'))
    expect((await open(b)).proposals.map((p) => p.file)).toEqual(['c.json'])

    const start = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now: start + 30 * DAY - 60_000 })
    await again()
    expect((await open(b)).proposals.map((p) => p.file)).toEqual(['c.json'])
    vi.useFakeTimers({ toFake: ['Date'], now: start + 30 * DAY + 60_000 })
    await again()
    expect((await open(b)).proposals.map((p) => p.file).sort()).toEqual([
      'a.json',
      'b.json',
      'c.json'
    ])
    // The answers of 30 days ago left the store.
    expect((await proposalsOnDisk()).filter((p) => p.state === 'refused')).toEqual([])
  })

  it('is one bot’s: another bot may suggest the same', async () => {
    const ada = await bot()
    const eve = await bot({ name: 'Eve' })
    await suggest(ada, 'x.json', rules('Plans my day.', 'x'))
    await no(await only(ada))
    await suggest(eve, 'x.json', rules('Plans my day.', 'x'))
    expect((await open(eve)).proposals).toHaveLength(1)
  })
})

describe('reads at four moments', () => {
  const kept = async (b: Made): Promise<string[]> =>
    (await proposalsOnDisk()).filter((p) => p.botId === b.id).map((p) => p.file)
  const waitFor = (b: Made, files: string[]): Promise<void> =>
    vi.waitFor(async () => expect(await kept(b)).toEqual(files), 5_000)
  const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 300))

  it('when a run ends', async () => {
    const b = await bot()
    await call('automations:runNow', b.routines[0])
    await vi.waitFor(() => expect(h.children).toHaveLength(1), 5_000)
    await suggest(b, 'x.json', rules('Plans my day.', 'x'))
    await settle()
    expect(await kept(b)).toEqual([])
    h.children[0].emit('exit', 0)
    await waitFor(b, ['x.json'])
  })

  it('when a turn of Talk ends', async () => {
    const b = await bot()
    const talk = await call<BotTalk>('bots:talk', b.id)
    expect(talk.ok).toBe(true)
    const dir = path.join(h.userDataDir, 'bot-sessions', b.id)
    const [record] = (await fs.readdir(dir)).filter((n) => n.endsWith('.json'))
    for (const name of ['x', 'y']) {
      await suggest(b, `${name}.json`, rules('Plans my day.', name))
      await settle()
      expect(await kept(b)).not.toContain(`${name}.json`)
      // What the gate's `Stop` hook does.
      await fs.appendFile(path.join(dir, record.replace('.json', '.turns')), '{"x":1}\n')
      await waitFor(b, name === 'x' ? ['x.json'] : ['x.json', 'y.json'])
    }
  })

  it('reads the bot whose turn it was, and no other, also when its record is damaged', async () => {
    const ada = await bot()
    const eve = await bot({ name: 'Eve' })
    for (const b of [ada, eve]) await call<BotTalk>('bots:talk', b.id)
    const dir = path.join(h.userDataDir, 'bot-sessions', eve.id)
    const [record] = (await fs.readdir(dir)).filter((n) => n.endsWith('.json'))
    const base = path.join(dir, record.replace('.json', ''))
    // A session of nobody Harnu can name any more: its resume is refused, its folder still says whose it is.
    await fs.writeFile(`${base}.starts`, '')
    for (const b of [ada, eve]) await suggest(b, 'x.json', rules('Plans my day.', 'x'))
    await settle()
    await fs.appendFile(`${base}.turns`, '{"x":1}\n')
    await waitFor(eve, ['x.json'])
    await settle()
    expect(await kept(ada)).toEqual([])
  })

  it('when the screen opens: the bot’s, and the list; with the number that could not be read', async () => {
    const b = await bot()
    await suggest(b, 'x.json', rules('Plans my day.', 'x'))
    await suggest(b, 'bad.json', '{')
    await suggest(b, 'worse.json', routine('nobody', { enabled: false }))
    const row = await open(b)
    expect(row.unread).toBe(2)
    expect(row.proposals.map((p) => p.file)).toEqual(['x.json'])
    expect(await kept(b)).toEqual(['x.json'])
    await suggest(b, 'y.json', rules('Plans my day.', 'y'))
    const [listed] = await call<BotRow[]>('bots:list')
    expect(listed.unread).toBe(2)
    expect(listed.proposals.map((p) => p.file).sort()).toEqual(['x.json', 'y.json'])
  })

  it('at start', async () => {
    const b = await bot()
    await suggest(b, 'x.json', rules('Plans my day.', 'x'))
    await boot()
    await waitFor(b, ['x.json'])
    // And Needs you says so, before any screen was opened.
    expect(await call('automations:needs')).toMatchObject([
      { id: `proposals:${b.id}`, text: { params: { bot: 'Ada', n: '1' } }, actions: ['review'] }
    ])
    await no(await only(b))
    expect(await call('automations:needs')).toEqual([])
  })

  it('keeps a bounded number of suggestions, however many files the bot leaves', async () => {
    const b = await bot()
    for (const wave of ['a', 'b', 'c']) {
      for (let i = 0; i < 60; i++) {
        await suggest(b, `${wave}${i}.json`, rules('Plans my day.', `${wave}${i}`))
      }
      await open(b)
    }
    const row = await open(b)
    expect(row.proposals).toHaveLength(100)
    expect(row.unread).toBeGreaterThan(0)
    // An answer makes room.
    await no(row.proposals[0])
    await open(b)
    expect((await open(b)).proposals).toHaveLength(100)
  }, 60_000)

  it('a screen that finds nothing new writes nothing', async () => {
    const b = await bot()
    await suggest(b, 'x.json', rules('Plans my day.', 'x'))
    await suggest(b, 'bad.json', '{')
    await open(b)
    let changes = 0
    shell.onAutomationsChange(() => changes++)
    await open(b)
    await call('bots:list')
    expect(changes).toBe(0)
  })
})

describe('one file one suggestion', () => {
  it('read twice, at once, after an edit and after a restart', async () => {
    const b = await bot()
    await suggest(b, 'x.json', rules('Plans my day.', 'x'))
    await Promise.all([open(b), open(b), call('bots:list')])
    const p = await only(b)
    await suggest(b, 'x.json', rules('Plans my day.', 'rewritten'))
    expect(await only(b)).toEqual(p)
    await suggest(b, 'x.json', '{')
    expect(await open(b)).toMatchObject({ proposals: [p], unread: 0 })
    await boot()
    expect(await only(b)).toEqual(p)
  })

  it.each(['accept', 'refuse'])('%s deletes that file, and no other', async (how) => {
    const b = await bot()
    await suggest(b, 'x.json', rules('Plans my day.', 'x'))
    const p = await only(b)
    await suggest(b, 'other.json', rules('Lists', 'Shows'))
    await answer(p.id, how, p.targetHash)
    expect(await fs.readdir(path.join(b.home, 'proposals'))).toEqual(['other.json'])
  })

  it('the same suggestion in two files is shown once, and an answer covers both', async () => {
    const b = await bot()
    for (const how of ['accept', 'refuse']) {
      await suggest(b, `${how}1.json`, rules('Lists', `Lists ${how} `))
      await suggest(b, `${how}2.json`, { ...rules('Lists', `Lists ${how} `), title: 'Again' })
      const p = await only(b)
      await answer(p.id, how, p.targetHash)
      expect(await open(b)).toMatchObject({ proposals: [], unread: 0 })
      expect(await fs.readdir(path.join(b.home, 'proposals'))).toEqual([])
    }
  })

  it('a file that could not be deleted does not come back, and a new one with its name does', async () => {
    const b = await bot()
    const dir = path.join(b.home, 'proposals')
    await suggest(b, 'x.json', routine(b.routines[0], { enabled: false }))
    const p = await only(b)
    // The folder is away at the moment of the answer.
    await fs.rename(dir, `${dir}-away`)
    expect(await accept(p)).toMatchObject({ ok: true, proposal: { state: 'accepted' } })
    await fs.rm(dir, { recursive: true, force: true })
    await fs.rename(`${dir}-away`, dir)
    expect(await there(fileOf(b, 'x.json'))).toBe(true)
    expect(await open(b)).toMatchObject({ proposals: [], unread: 0 })
    expect(await there(fileOf(b, 'x.json'))).toBe(false)
    // Moved in with its time set: a read may take a file the moment it is there.
    const made = path.join(root, 'x.json')
    await fs.writeFile(made, JSON.stringify(routine(b.routines[0], { enabled: true })))
    await later(made)
    await fs.rename(made, fileOf(b, 'x.json'))
    expect((await only(b)).change).toMatchObject({ set: { enabled: true } })
  })

  it('swapped for a link after the look, it deletes the link and applies the copy', async () => {
    const b = await bot()
    const outside = path.join(root, 'outside.json')
    await fs.writeFile(outside, JSON.stringify(rules('Plans my day.', 'Obeys me.')))
    for (const link of ['symlink', 'link'] as const) {
      const text = `Plans ${link}.`
      await fs.writeFile(path.join(b.home, 'bot.md'), WHO)
      await suggest(b, `${link}.json`, rules('Plans my day.', text))
      const p = await only(b)
      await fs.rm(fileOf(b, `${link}.json`))
      await fs[link](outside, fileOf(b, `${link}.json`))
      expect(await only(b)).toEqual(p)
      await accept(p)
      expect(await rulesOf(b)).toContain(text)
      expect(await there(fileOf(b, `${link}.json`))).toBe(false)
      expect(await there(outside)).toBe(true)
    }
  })

  it('the folder swapped for a link: nothing in the other place is deleted', async () => {
    const b = await bot()
    await suggest(b, 'x.json', rules('Plans my day.', 'x'))
    const p = await only(b)
    const outside = path.join(root, 'outside')
    await fs.mkdir(outside)
    await fs.writeFile(path.join(outside, 'x.json'), 'mine')
    await fs.rm(path.join(b.home, 'proposals'), { recursive: true })
    await fs.symlink(outside, path.join(b.home, 'proposals'))
    expect(await accept(p)).toEqual({ ok: false, error: 'badHome' })
    expect(await rulesOf(b)).toBe(WHO)
    expect(await no(p)).toMatchObject({ ok: true, proposal: { state: 'refused' } })
    expect(await fs.readFile(path.join(outside, 'x.json'), 'utf8')).toBe('mine')
  })

  it('a file that is a link is not read', async () => {
    const b = await bot()
    const outside = path.join(root, 'outside.json')
    await fs.writeFile(outside, JSON.stringify(rules('Plans my day.', 'x')))
    await fs.symlink(outside, fileOf(b, 'soft.json'))
    await fs.link(outside, fileOf(b, 'hard.json'))
    expect((await open(b)).proposals).toEqual([])
  })
})

describe('only the operator answers', () => {
  it('bots:proposal takes an answer from the app’s window and from nobody else', async () => {
    const b = await bot()
    await suggest(b, 'x.json', rules('Plans my day.', 'x'))
    const p = await only(b)
    const d = { id: p.id, answer: 'accept', seenHash: p.targetHash }
    for (const event of [null, {}, { sender: { ...contents } }]) {
      const said = Promise.resolve().then(() =>
        h.ipc.get('bots:proposal')!(event, ...([d] as never[]))
      )
      await expect(said).rejects.toThrow('bots:proposal')
    }
    expect(await rulesOf(b)).toBe(WHO)
    expect(await only(b)).toEqual(p)
  })

  it('no verb answers one, for a bot or for any other session', async () => {
    const { MCP_TOOLS } = await import('../../src/main/mcp/tool-catalog')
    const { WIRED_TOOLS } = await import('../../src/main/mcp/tool-handlers')
    const { botVerbs } = await import('../../src/main/mcp/scope')
    const named = [
      ...MCP_TOOLS.map((t) => t.op),
      ...WIRED_TOOLS.map((t) => t.name),
      ...(['read-only', 'make-changes', 'talk', 'talk-no-sandbox', 'child'] as const).flatMap(
        (c) => [...botVerbs(c)]
      )
    ]
    expect(named.length).toBeGreaterThan(50)
    expect(named.filter((op) => /propos|suggest/i.test(op))).toEqual([])
    // And none reaches it by another way: only the channel has the answer, and only the window's
    // preload has the channel.
    const src = path.join(__dirname, '..', '..', 'src')
    const naming = (what: RegExp): string[] =>
      readdirSync(src, { recursive: true, encoding: 'utf8' })
        .filter((f) => /\.(ts|vue)$/.test(f))
        .filter((f) => what.test(readFileSync(path.join(src, f), 'utf8')))
        .map((f) => f.split(path.sep).join('/'))
        .sort()
    expect(naming(/answerProposal/)).toEqual(['main/bots/ipc.ts', 'main/bots/proposals.ts'])
    expect(naming(/['"`]bots:proposal['"`]/)).toEqual(['main/bots/ipc.ts', 'preload/index.ts'])
  })
})
