/**
 * Automations P8 S-2: a bot on disk (AC-5, AC-7, AC-48, AC-49).
 *
 * Against a real filesystem and the app's own channels: the promises here are about what is, and is
 * not, in the bot's folder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import {
  buildBotContext,
  JOURNAL_LIMIT,
  MEMORY_LINES,
  parseProposal,
  PROPOSAL_LIMIT,
  PROPOSALS_READ,
  WHO_LIMIT,
  type MemoryNote
} from '../../src/main/bots/bots-core'
import { holdToStart, readBotContext, readHome } from '../../src/main/bots/files'
import type { BotRefusal, BotRow, BotSaved } from '../../src/main/bots/ipc'
import type { Bot } from '../../src/main/automations/types'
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

const realHome = process.env.HOME
let root = ''
let repo = ''
let stop: (() => void) | null = null

const call = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  h.ipc.get(channel)!(null, ...(args as never[])) as Promise<T>

const exists = (p: string): Promise<boolean> =>
  fs.lstat(p).then(
    () => true,
    () => false
  )
const read = (p: string): Promise<string> => fs.readFile(p, 'utf8')
const general = (slug: string): string => path.join(root, 'Harnu', 'bots', slug)

const draft = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: 'Ada',
  home: 'general',
  who: 'Plans my day.\n',
  connectors: [],
  newRoutines: [],
  ...over
})

async function save(over: Record<string, unknown> = {}): Promise<BotRow> {
  const res = await call<BotSaved | BotRefusal>('bots:save', draft(over))
  if (!res.ok) throw new Error(`refused: ${JSON.stringify(res)}`)
  return res.row
}

const storedBots = async (): Promise<Bot[]> =>
  read(path.join(h.userDataDir, 'automations.json')).then(
    (t) => (JSON.parse(t) as { bots?: Bot[] }).bots ?? [],
    () => []
  )

async function boot(): Promise<void> {
  vi.resetModules()
  h.ipc.clear()
  const shell = await import('../../src/main/scheduler-shell')
  const { registerBotsIpc } = await import('../../src/main/bots/ipc')
  const { registerMarkdownReadHandlers } = await import('../../src/main/markdown-read')
  const { registerMarkdownWriteHandlers } = await import('../../src/main/markdown-write')
  const { registerMarkdownAttachHandlers } = await import('../../src/main/markdown-attach')
  shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
  registerBotsIpc(() => null)
  registerMarkdownReadHandlers()
  registerMarkdownWriteHandlers()
  registerMarkdownAttachHandlers()
  stop = shell.stopSchedulerTicker
  await shell.whenSchedulerLoaded()
}

beforeEach(async () => {
  root = mkRealTmp('harnu-bot-files-')
  h.userDataDir = path.join(root, 'data')
  repo = path.join(root, 'work', 'portal')
  await fs.mkdir(h.userDataDir)
  await fs.mkdir(repo, { recursive: true })
  process.env.HOME = root
  await boot()
}, 60_000)

afterEach(() => {
  stop?.()
  stop = null
  if (realHome === undefined) delete process.env.HOME
  else process.env.HOME = realHome
})

describe('creates a home without overwriting', () => {
  it('makes a general home and one in a repo, each with its four parts', async () => {
    const ada = await save({ name: '  Áda Lovelace!  ' })
    expect(ada.bot).toMatchObject({ name: 'Áda Lovelace!', slug: 'ada-lovelace', home: 'general' })
    expect(ada.path).toBe(general('ada-lovelace'))
    const rex = await save({ name: 'Rex', home: 'repo', folder: repo })
    expect(rex.bot.folder).toBe(repo)
    expect(rex.path).toBe(path.join(repo, '.harnu', 'bots', 'rex'))

    for (const { path: home } of [ada, rex]) {
      expect((await fs.readdir(home)).sort()).toEqual(['bot.md', 'journal', 'memory', 'proposals'])
      expect(await read(path.join(home, 'bot.md'))).toBe('Plans my day.\n')
    }
    expect((await storedBots()).map((b) => b.slug)).toEqual(['ada-lovelace', 'rex'])
  })

  it('refuses a folder that holds something, and leaves every byte of it', async () => {
    await fs.mkdir(general('ada'), { recursive: true })
    await fs.writeFile(path.join(general('ada'), 'bot.md'), 'mine')
    expect(await call('bots:save', draft())).toEqual({
      ok: false,
      field: 'name',
      error: 'homeTaken'
    })
    expect(await fs.readdir(general('ada'))).toEqual(['bot.md'])
    expect(await read(path.join(general('ada'), 'bot.md'))).toBe('mine')
    expect(await storedBots()).toEqual([])
  })

  it('takes an empty folder', async () => {
    await fs.mkdir(general('ada'), { recursive: true })
    expect((await save()).path).toBe(general('ada'))
  })

  it('a second save keeps the notes, and bot.md unless who was sent', async () => {
    const { bot, path: home } = await save()
    await fs.writeFile(path.join(home, 'memory', 'tea.md'), 'Likes tea')
    await fs.writeFile(path.join(home, 'bot.md'), 'edited by hand')
    const { who: _who, ...noWho } = draft({ id: bot.id, name: 'Ada B' })
    void _who
    const renamed = await call<BotSaved>('bots:save', noWho)
    expect(renamed.row.bot).toMatchObject({ id: bot.id, name: 'Ada B', slug: 'ada' })
    expect(await read(path.join(home, 'bot.md'))).toBe('edited by hand')
    await save({ id: bot.id, who: 'Someone new.' })
    expect(await read(path.join(home, 'bot.md'))).toBe('Someone new.')
    expect(await read(path.join(home, 'memory', 'tea.md'))).toBe('Likes tea')
  })

  it('the same name twice in one place is refused, in two places it is not', async () => {
    await save()
    const taken = { ok: false, field: 'name', error: 'nameTaken' }
    expect(await call('bots:save', draft({ name: 'ADA' }))).toEqual(taken)
    await save({ home: 'repo', folder: repo })
    expect(await call('bots:save', draft({ home: 'repo', folder: repo }))).toEqual(taken)
  })

  it('a save that is refused leaves no folder behind', async () => {
    for (const [over, field, error] of [
      [{ name: '   ' }, 'name', 'needName'],
      [{ name: 'x'.repeat(41) }, 'name', 'needName'],
      [{ who: ' \n' }, 'who', 'needWho'],
      [{ who: 'é'.repeat(WHO_LIMIT / 2 + 1) }, 'who', 'needWho'],
      [{ home: 'repo', folder: path.join(root, 'nowhere') }, 'home', 'homeFailed'],
      [{ home: 'elsewhere' }, 'home', 'homeFailed'],
      [{ home: 3 }, 'home', 'homeFailed'],
      [{ newRoutines: 'x' }, 'routines', 'AUTOMATION_INVALID: new routines are a list'],
      [{ newRoutines: [{ name: 'r', triggers: [] }] }, 'routines', undefined]
    ] as const) {
      const res = await call<BotRefusal>('bots:save', draft(over))
      expect(res).toMatchObject({ ok: false, field, ...(error ? { error } : {}) })
      if (!error) expect(res.error).toMatch(/1 to 5 triggers/)
    }
    expect(await exists(path.join(root, 'Harnu'))).toBe(false)
    expect(await exists(path.join(repo, '.harnu'))).toBe(false)
    expect(await storedBots()).toEqual([])
  })

  it('a store that cannot be written leaves no folder behind either', async () => {
    stop?.()
    await fs.writeFile(path.join(h.userDataDir, 'automations.json'), '{"version":3}')
    await boot()
    expect(await call('bots:save', draft())).toEqual({ ok: false, error: 'storeUnread' })
    expect(await exists(general('ada'))).toBe(false)
  })
})

/** The text block of contracts §6: the test reads it from the contract, so neither can drift alone. */
async function contractText(): Promise<string> {
  const doc = await read(
    path.join(__dirname, '../../docs/specs/2026-12-22-automations-p8-bots/contracts.md')
  )
  const block = /```text\n([\s\S]*?)```/.exec(doc.slice(doc.indexOf('## 6 ·')))
  return block![1].trimEnd()
}

const BOT: Bot = {
  id: 'b-1',
  name: 'Ada',
  home: 'general',
  folder: '/home/me/Harnu/bots/ada',
  slug: 'ada',
  connectors: []
}

describe('builds the context', () => {
  const routine = { id: 'r-1', name: 'Day plan', when: 'at 08:00', prompt: 'Plan\nmy day' }

  it('says what contracts §6 says, word for word, with each part filled in', async () => {
    const said = buildBotContext({
      bot: BOT,
      who: 'Plans my $& day.',
      memory: [{ name: 'tea.md', firstLine: 'Likes tea', at: 1 }],
      journal: '09:00 planned',
      today: '2026-12-24',
      routines: [routine]
    })
    const want = (await contractText())
      .replaceAll('{name}', () => 'Ada')
      .replaceAll('{home}', () => BOT.folder)
      .replaceAll('{today}', () => '2026-12-24')
      .replace('{bot.md}', () => 'Plans my $& day.')
      .replace('{id · name · when · prompt, one per line}', () =>
        ['r-1', 'Day plan', 'at 08:00', 'Plan my day'].join(' · ')
      )
      .replace('{file name: first line, one per line}', () => 'tea.md: Likes tea')
      .replace('{journal}', () => '09:00 planned')
    expect(said).toBe(want)
  })

  it('an empty part says so', () => {
    const said = buildBotContext({
      bot: BOT,
      who: '',
      memory: [],
      journal: ' \n',
      today: '2026-12-24',
      routines: []
    })
    expect(said.match(/^Nothing yet\.$/gm)).toHaveLength(4)
  })

  it('keeps the first 32 KiB of bot.md, the last of the journal and the 200 newest notes', () => {
    const memory: MemoryNote[] = Array.from({ length: 201 }, (_, i) => ({
      name: `n${i}.md`,
      firstLine: `fact ${i}`,
      at: i
    }))
    const said = buildBotContext({
      bot: BOT,
      who: 'START' + 'é'.repeat(20_000) + 'WHO-END',
      memory,
      journal: 'JOURNAL-START' + 'é'.repeat(20_000) + 'END',
      today: '2026-12-24',
      routines: []
    })
    const part = (from: string, to?: string): string => {
      const i = said.indexOf(from) + from.length
      return said.slice(i, to ? said.indexOf(to, i) : undefined).trim()
    }
    const who = part('## Who you are\n', '\n\n## Your routines')
    expect(who.startsWith('START')).toBe(true)
    expect(who.endsWith(`\n[cut: the rest is in ${BOT.folder}/bot.md]`)).toBe(true)
    const kept = who.slice(0, who.lastIndexOf('\n['))
    expect(Buffer.byteLength(kept)).toBeLessThanOrEqual(32 * 1024)
    expect(Buffer.byteLength(kept)).toBeGreaterThan(32 * 1024 - 4)

    const journal = part('## Today so far (journal/2026-12-24.md)\n')
    expect(journal).not.toContain('JOURNAL-START')
    expect(journal.endsWith(`END\n[cut: the rest is in ${BOT.folder}/journal/2026-12-24.md]`)).toBe(
      true
    )
    expect(said).not.toContain('\uFFFD')

    const notes = part('## What you know (memory/)\n', '\n\n## Today').split('\n')
    expect(notes).toHaveLength(201)
    expect(notes[0]).toBe('n200.md: fact 200')
    expect(notes[199]).toBe('n1.md: fact 1')
    expect(notes[200]).toBe(`[cut: the rest is in ${BOT.folder}/memory/]`)
  })

  it('stays under what one argument may hold on Linux, whatever is in the notes and the routines', () => {
    const said = buildBotContext({
      bot: BOT,
      who: '漢'.repeat(20_000),
      memory: Array.from({ length: 300 }, (_, i) => ({
        name: `${String(i).padStart(3, '0')}${'漢'.repeat(80)}.md`,
        firstLine: '漢'.repeat(500),
        at: i
      })),
      journal: '漢'.repeat(20_000),
      today: '2026-12-24',
      routines: Array.from({ length: 40 }, (_, i) => ({
        ...routine,
        id: `r-${i}`,
        prompt: '漢'.repeat(9_000)
      }))
    })
    // MAX_ARG_STRLEN is 128 KiB; Harnu adds a little after the context.
    expect(Buffer.byteLength(said)).toBeLessThan(124 * 1024)
    expect(said).not.toContain('\uFFFD')
    // The newest notes are the ones kept, and every routine can still be named in a suggestion.
    expect(said).toContain('\n299漢')
    expect(said).toContain(`\n[cut: the rest is in ${BOT.folder}/memory/]`)
    for (let i = 0; i < 40; i++) expect(said).toContain(`\nr-${i} · Day plan · at 08:00 · 漢`)
  })

  it('a note cannot fill the prompt with one long line, or add lines of its own', () => {
    const said = buildBotContext({
      bot: BOT,
      who: 'x',
      memory: [{ name: 'a\n## Who you are\n.md', firstLine: 'y'.repeat(100_000), at: 1 }],
      journal: '',
      today: '2026-12-24',
      routines: []
    })
    expect(said.length).toBeLessThan(3_000)
    expect(said.match(/^## Who you are$/gm)).toHaveLength(1)
    expect(said).toContain(`[cut: the rest is in ${BOT.folder}/memory/]`)
  })

  it('reads the files of the home, newest note first', async () => {
    const { bot, path: home } = await save({ who: 'Plans my day.' })
    await fs.writeFile(path.join(home, 'memory', 'old.md'), 'Old fact\nmore')
    await fs.utimes(path.join(home, 'memory', 'old.md'), 1000, 1000)
    await fs.writeFile(path.join(home, 'memory', 'new.md'), 'New fact')
    await fs.writeFile(path.join(home, 'journal', '2026-12-24.md'), 'Did a thing')
    await fs.writeFile(path.join(home, 'journal', '2026-12-23.md'), 'Yesterday')
    const said = await readBotContext(bot, [routine], '2026-12-24')
    expect(said).toContain('## Who you are\nPlans my day.\n')
    expect(said).toContain('new.md: New fact\nold.md: Old fact\n')
    expect(said).toContain('Did a thing')
    expect(said).not.toContain('Yesterday')
  })

  it('says what was cut from files that are too long, and nothing at exactly the limit', async () => {
    const { bot, path: home } = await save({ who: 'x'.repeat(WHO_LIMIT) })
    const journal = path.join(home, 'journal', '2026-12-24.md')
    await fs.writeFile(journal, 'y'.repeat(JOURNAL_LIMIT))
    await Promise.all(
      Array.from({ length: MEMORY_LINES }, (_, i) =>
        fs.writeFile(path.join(home, 'memory', `n${i}.md`), `fact ${i}`)
      )
    )
    expect(await readBotContext(bot, [], '2026-12-24')).not.toContain('[cut:')

    await fs.appendFile(path.join(home, 'bot.md'), 'z')
    await fs.appendFile(journal, 'z')
    await fs.writeFile(path.join(home, 'memory', 'one-more.md'), 'fact')
    const said = await readBotContext(bot, [], '2026-12-24')
    for (const cut of ['bot.md', 'journal/2026-12-24.md', 'memory/']) {
      expect(said).toContain(`[cut: the rest is in ${home}/${cut}]`)
    }
  })

  it('a proposal written as the instructions say is valid', async () => {
    const lines = (await contractText()).split('\n').filter((l) => l.startsWith('{"target"'))
    expect(lines).toHaveLength(2)
    expect(parseProposal(lines[0])).toEqual({
      title: '...',
      reason: '...',
      change: { target: 'bot.md', find: 'text that is in bot.md exactly once', replace: '...' }
    })
    expect(parseProposal(lines[1])).toEqual({
      title: '...',
      reason: '...',
      change: { target: 'routine', routineId: '...', set: { at: ['17:00'] } }
    })
  })

  it('a proposal that breaks a rule is not', () => {
    const base = { target: 'routine', routineId: 'r', title: 't', reason: 'r' }
    const rules = { target: 'bot.md', title: 't', reason: 'r', find: 'a', replace: 'b' }
    for (const ok of [
      { ...base, set: { days: [0], at: ['09:00'], prompt: 'p', enabled: false } },
      { ...base, set: { everyMinutes: 5 } },
      { ...rules, replace: '' }
    ]) {
      expect(parseProposal(JSON.stringify(ok)), JSON.stringify(ok)).not.toBeNull()
    }
    for (const bad of [
      { ...base, set: {} },
      { ...base, set: { at: ['17:00'], everyMinutes: 5 } },
      { ...base, set: { mode: 'act' } },
      { ...base, set: { at: ['5pm'] } },
      { ...base, set: { days: [7] } },
      { ...base, set: { everyMinutes: 0 } },
      { ...base, set: { enabled: 'yes' } },
      { ...base, set: { at: ['17:00'] }, extra: 1 },
      { ...rules, find: '' },
      { ...rules, title: ' ' },
      { ...rules, title: 'x'.repeat(121) },
      { ...rules, reason: 'x'.repeat(301) },
      { ...rules, target: 'automations.json' },
      []
    ]) {
      expect(parseProposal(JSON.stringify(bad)), JSON.stringify(bad)).toBeNull()
    }
    expect(parseProposal('{')).toBeNull()
  })
})

describe('reads a bounded number of suggestions', () => {
  it('reads the 100 newest, none longer than 128 KiB, and counts the others as unread', async () => {
    const { path: home } = await save()
    const dir = path.join(home, 'proposals')
    const good = (title: string): string =>
      JSON.stringify({ target: 'bot.md', title, reason: 'r', find: 'Plans', replace: 'b' })
    const unread = async (): Promise<number> => (await call<BotRow[]>('bots:list'))[0].unread
    await fs.writeFile(path.join(dir, 'fits.json'), good('t').padEnd(PROPOSAL_LIMIT))
    expect(await unread()).toBe(0)
    await fs.writeFile(path.join(dir, 'long.json'), good('t').padEnd(PROPOSAL_LIMIT + 1))
    expect(await unread()).toBe(1)
    await fs.rm(path.join(dir, 'long.json'))
    await Promise.all(
      Array.from({ length: PROPOSALS_READ + 4 }, (_, i) =>
        fs.writeFile(path.join(dir, `p${i}.json`), good(`t${i}`))
      )
    )
    // The oldest breaks a rule. It is one of the five that are not read, so it does not count twice.
    await fs.writeFile(path.join(dir, 'fits.json'), '{}')
    await fs.utimes(path.join(dir, 'fits.json'), 1000, 1000)
    expect(await unread()).toBe(5)
  })
})

// An administrator reads everything, so there is nothing to see as one.
describe.skipIf(process.getuid?.() === 0)('a home that cannot be read', () => {
  it.each([
    ['.', 0o000],
    ['memory', 0o000],
    ['journal', 0o000],
    ['proposals', 0o000],
    ['bot.md', 0o000],
    // Its names can be listed, but nothing about them can be read.
    ['memory', 0o444]
  ])('blocks only its own bot: %s with mode %i', async (part, mode) => {
    const { bot, path: home } = await save()
    const eve = await save({ name: 'Eve' })
    for (const at of [home, eve.path]) await fs.writeFile(path.join(at, 'memory', 'a.md'), 'x')
    const folder = path.join(home, part)
    await fs.chmod(folder, mode)
    try {
      const rows = await call<BotRow[]>('bots:list')
      expect(rows.map((r) => [r.bot.name, r.blocked, r.notes])).toEqual([
        ['Ada', 'homeFailed', 0],
        ['Eve', undefined, 1]
      ])
      expect(await call('bots:get', bot.id)).toMatchObject({ row: { blocked: 'homeFailed' } })
      const refused = { ok: false, field: 'home', error: 'homeFailed' }
      for (const who of ['New.', undefined]) {
        expect(await call('bots:save', draft({ id: bot.id, name: 'New', who }))).toEqual(refused)
      }
      expect((await storedBots()).map((b) => b.name)).toEqual(['Ada', 'Eve'])
      await expect(readBotContext(bot, [], '2026-12-24')).rejects.toThrow('HOME_FAILED')
      expect(await call('bots:get', eve.bot.id)).toMatchObject({ who: 'Plans my day.\n' })
    } finally {
      await fs.chmod(folder, 0o755)
    }
    expect((await call<BotRow[]>('bots:list'))[0].blocked).toBeUndefined()
    expect(await read(path.join(home, 'bot.md'))).toBe('Plans my day.\n')
  })
})

describe('a home or a bot.md that is missing', () => {
  it.each([
    ['the home', '.', {}],
    ['bot.md', 'bot.md', {}],
    ['the home in a repo', '.', { home: 'repo' }]
  ])('%s: blocked until who it is is saved again', async (_name, gone, over) => {
    const where = over.home ? { ...over, folder: repo } : {}
    const { bot, path: home } = await save(where)
    await save({ name: 'Eve' })
    const missing = path.join(home, gone)
    await fs.rm(missing, { recursive: true })

    const rows = await call<BotRow[]>('bots:list')
    expect(rows.map((r) => r.blocked)).toEqual(['homeGone', undefined])
    expect(await call('bots:get', bot.id)).toMatchObject({ row: { blocked: 'homeGone' }, who: '' })
    await expect(readBotContext(bot, [], '2026-12-24')).rejects.toThrow('HOME_GONE')

    const again = draft({ ...where, id: bot.id, name: 'New' })
    expect(await call('bots:save', { ...again, who: undefined })).toEqual({
      ok: false,
      field: 'home',
      error: 'homeGone'
    })
    expect(await exists(missing)).toBe(false)
    expect((await storedBots())[0].name).toBe('Ada')

    expect(await call('bots:save', { ...again, who: 'Back.' })).toMatchObject({ ok: true })
    expect((await call<BotRow[]>('bots:list'))[0].blocked).toBeUndefined()
    expect(await read(path.join(home, 'bot.md'))).toBe('Back.')
    expect((await fs.readdir(home)).sort()).toEqual(['bot.md', 'journal', 'memory', 'proposals'])
  })

  it('a project that is gone is not made again', async () => {
    const { bot } = await save({ home: 'repo', folder: repo })
    await fs.rm(repo, { recursive: true })
    // Saving its instructions would not help, so it is not `homeGone`.
    expect((await call<BotRow[]>('bots:list'))[0].blocked).toBe('homeFailed')
    await expect(readBotContext(bot, [], '2026-12-24')).rejects.toThrow('HOME_FAILED')
    const again = draft({ id: bot.id, home: 'repo', folder: repo })
    expect(await call('bots:save', again)).toMatchObject({ ok: false, error: 'homeFailed' })
    expect(await exists(repo)).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('a bot.md that is a pipe blocks the bot', async () => {
    const { bot, path: home } = await save()
    const rules = path.join(home, 'bot.md')
    await fs.rm(rules)
    expect(spawnSync('mkfifo', [rules]).status).toBe(0)
    expect((await call<BotRow[]>('bots:list'))[0].blocked).toBe('homeFailed')
    expect(await call('bots:save', draft({ id: bot.id }))).toMatchObject({ error: 'homeFailed' })
    expect((await fs.lstat(rules)).isFIFO()).toBe(true)
  })

  it('an empty bot.md is a bot without instructions', async () => {
    const { bot, path: home } = await save()
    await fs.writeFile(path.join(home, 'bot.md'), '')
    expect((await call<BotRow[]>('bots:list'))[0].blocked).toBeUndefined()
    expect(await readBotContext(bot, [], '2026-12-24')).toContain('Nothing yet.')
  })
})

describe('refuses links', () => {
  it('does not create a bot over a link', async () => {
    await fs.mkdir(path.join(root, 'elsewhere'))
    await fs.mkdir(path.dirname(general('ada')), { recursive: true })
    await fs.symlink(path.join(root, 'elsewhere'), general('ada'))
    expect(await call('bots:save', draft())).toEqual({ ok: false, field: 'home', error: 'badHome' })
    expect(await fs.readdir(path.join(root, 'elsewhere'))).toEqual([])
    expect(await storedBots()).toEqual([])
  })

  it.each(['.', 'bot.md', 'memory', 'journal', 'proposals'])(
    'does not save a bot whose %s became a link, and writes nothing through it',
    async (part) => {
      const { bot, path: home } = await save()
      const real = path.join(root, 'moved')
      await fs.rename(path.join(home, part), real)
      await fs.symlink(real, path.join(home, part))
      const res = await call('bots:save', draft({ id: bot.id, name: 'Eve', who: 'hijacked' }))
      expect(res).toEqual({ ok: false, field: 'home', error: 'badHome' })
      expect((await storedBots())[0].name).toBe('Ada')
      expect(await read(path.join(home, 'bot.md'))).toBe('Plans my day.\n')
      expect((await call<BotRow[]>('bots:list'))[0].blocked).toBe('badHome')
    }
  )

  it('leaves linked notes out of the index, the journal and the counts', async () => {
    const { bot, path: home } = await save()
    const secret = path.join(root, 'secret')
    await fs.writeFile(secret, 'SECRET')
    await fs.writeFile(path.join(home, 'memory', 'plain.md'), 'Plain fact')
    await fs.symlink(secret, path.join(home, 'memory', 'soft.md'))
    await fs.link(secret, path.join(home, 'memory', 'hard.md'))
    await fs.symlink(secret, path.join(home, 'journal', '2026-12-24.md'))
    await fs.symlink(secret, path.join(home, 'proposals', 'x.json'))
    const said = await readBotContext(bot, [], '2026-12-24')
    expect(said).toContain('plain.md: Plain fact')
    expect(said).not.toMatch(/SECRET|soft\.md|hard\.md/)
    const found = await readHome(home)
    expect(found).toMatchObject({ ok: true, journal: [], proposals: [] })
    expect((await call<BotRow[]>('bots:list'))[0]).toMatchObject({ notes: 1, journalDays: 0 })
  })
})

describe('opens a bot home', () => {
  it('reads and saves bot.md, a note and the journal of a general bot', async () => {
    const { path: home } = await save()
    for (const rel of ['bot.md', 'memory/tea.md', 'journal/2026-12-24.md']) {
      const p = path.join(home, rel)
      await fs.writeFile(p, 'before')
      expect(await call('markdown:read', { path: p })).toMatchObject({
        ok: true,
        content: 'before'
      })
      expect(await call('markdown:write', { path: p, content: 'after' })).toMatchObject({
        ok: true
      })
      expect(await read(p)).toBe('after')
    }
  })

  it('stays closed beside a home, and for a folder that is no bot', async () => {
    await save()
    for (const p of [
      path.join(root, 'Harnu', 'x.md'),
      path.join(general('ada'), '..', 'x.md'),
      `${general('ada')}-b/bot.md`
    ]) {
      expect(await call('markdown:write', { path: p, content: 'x' })).toMatchObject({
        ok: false,
        code: 'outside-roots'
      })
    }
  })

  it('nothing is read or written through a link, in a general home or in a repo', async () => {
    const secret = path.join(root, 'secret.md')
    const dir = path.join(root, 'secrets')
    await fs.mkdir(dir)
    await fs.writeFile(path.join(dir, 'in.md'), 'SECRET')
    for (const over of [{}, { home: 'repo', folder: repo }]) {
      await fs.writeFile(secret, 'SECRET')
      const { path: home } = await save(over)
      await fs.symlink(secret, path.join(home, 'memory', 'soft.md'))
      await fs.link(secret, path.join(home, 'memory', 'hard.md'))
      await fs.symlink(dir, path.join(home, 'memory', 'sub'))
      for (const rel of ['soft.md', 'hard.md', 'sub/in.md', 'sub/new.md']) {
        const p = path.join(home, 'memory', rel)
        const refused = { ok: false, code: 'symlink' }
        expect(await call('markdown:read', { path: p }), p).toMatchObject(refused)
        expect(await call('markdown:write', { path: p, content: 'x' }), p).toMatchObject(refused)
      }
      expect(await read(secret)).toBe('SECRET')
      expect((await fs.readdir(dir)).sort()).toEqual(['in.md'])
    }
  })

  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47])

  it('attaches an image to a note, beside it', async () => {
    const { path: home } = await save()
    const note = path.join(home, 'memory', 'tea.md')
    await fs.writeFile(note, 'x')
    const args = { path: note, mime: 'image/png', bytes: PNG }
    const res = await call<{ ok: boolean; path: string }>('markdown:attachImage', args)
    expect(res.ok).toBe(true)
    expect(path.dirname(res.path)).toBe(path.join(home, 'memory', 'assets'))
    expect([...(await fs.readFile(res.path))]).toEqual([...PNG])
  })

  /** Makes the project a folder Harnu knows. */
  const knownRepo = (): Promise<void> =>
    fs.writeFile(
      path.join(h.userDataDir, 'projects.json'),
      JSON.stringify({ version: 1, projects: [{ path: repo, addedAt: 1 }] })
    )

  it('nothing is reached through a link under another spelling of the path', async () => {
    await knownRepo()
    const { path: home } = await save({ home: 'repo', folder: repo })
    const secret = path.join(root, 'secret.md')
    await fs.writeFile(secret, 'SECRET')
    await fs.symlink(secret, path.join(home, 'memory', 'soft.md'))
    await fs.symlink(secret, path.join(home, '..soft.md'))
    await fs.symlink(home, path.join(repo, 'alias'))
    await fs.writeFile(path.join(home, '..plain.md'), 'plain')
    const spellings = [
      path.join(home, '..soft.md'),
      path.join(repo, 'alias', 'memory', 'soft.md'),
      path.join(repo, '.HARNU', 'BOTS', 'ada', 'memory', 'soft.md')
    ]
    for (const p of spellings) {
      // A disk that tells letter cases apart has no such file.
      if (!(await exists(p))) continue
      const refused = { ok: false, code: 'symlink' }
      expect(await call('markdown:read', { path: p }), p).toMatchObject(refused)
      expect(await call('markdown:write', { path: p, content: 'x' }), p).toMatchObject(refused)
    }
    expect(await call('markdown:read', { path: path.join(home, '..plain.md') })).toMatchObject({
      ok: true,
      content: 'plain'
    })
  })

  /** Swaps two names for ever, each time in one step. Null where there is no C compiler. */
  function fastSwapper(): string | null {
    const program = path.join(root, 'swap')
    const code = `
      #ifdef __APPLE__
      #include <stdio.h>
      #include <sys/stat.h>
      #define SWAP(a, b) renamex_np(a, b, RENAME_SWAP)
      #else
      #include <fcntl.h>
      #include <sys/syscall.h>
      #include <unistd.h>
      #define SWAP(a, b) syscall(SYS_renameat2, AT_FDCWD, a, AT_FDCWD, b, 2)
      #endif
      int main(int c, char **v) { for (;;) SWAP(v[1], v[2]); }`
    const built = spawnSync('cc', ['-w', '-x', 'c', '-', '-o', program], { input: code })
    return built.status === 0 ? program : null
  }
  const slowSwap = `const f = require('fs'); const [m, l] = process.argv.slice(1); const k = m + '-kept'
    for (;;) { f.renameSync(m, k); f.renameSync(l, m); f.renameSync(m, l); f.renameSync(k, m) }`

  // HARNU_SWAP_MS makes each longer, to look for a leak that is rare.
  const SWAP_MS = Number(process.env.HARNU_SWAP_MS ?? 1500)

  it.each(['read', 'context', 'save', 'image'])(
    'a folder swapped for a link meanwhile is not followed: %s',
    async (what) => {
      const { bot, path: home } = await save()
      const outside = path.join(root, 'outside')
      await fs.mkdir(path.join(outside, 'assets'), { recursive: true })
      await fs.writeFile(path.join(outside, 'n.md'), 'SECRET')
      await fs.writeFile(path.join(outside, 'only-outside.md'), 'SECRET')
      const memory = path.join(home, 'memory')
      const note = path.join(memory, 'n.md')
      await fs.writeFile(note, 'fine')
      await fs.mkdir(path.join(memory, 'assets'))
      const link = path.join(home, 'link')
      await fs.symlink(outside, link)
      const fast = fastSwapper()
      const swapper = fast
        ? spawn(fast, [memory, link])
        : spawn(process.execPath, ['-e', slowSwap, memory, link])

      const count = { calls: 0, good: 0, outside: 0 }
      const once: Record<string, () => Promise<void>> = {
        read: async () => {
          const seen = await call<{ content?: string }>('markdown:read', { path: note })
          if (seen.content === 'fine') count.good++
          if (seen.content === 'SECRET') count.outside++
        },
        context: async () => {
          const said = await readBotContext(bot, [], '2026-12-24').catch(() => '')
          if (said.includes('fine')) count.good++
          if (/SECRET|only-outside/.test(said)) count.outside++
        },
        save: async () => {
          const p = path.join(memory, `w${count.calls % 8}.md`)
          const res = await call<{ ok: boolean }>('markdown:write', { path: p, content: 'x' })
          if (res.ok) count.good++
        },
        image: async () => {
          const args = { path: note, mime: 'image/png', bytes: PNG }
          const res = await call<{ ok: boolean }>('markdown:attachImage', args)
          if (res.ok) count.good++
        }
      }
      try {
        const until = Date.now() + SWAP_MS
        while (Date.now() < until) {
          count.calls += 8
          await Promise.all(Array.from({ length: 8 }, once[what]))
        }
      } finally {
        swapper.kill('SIGKILL')
        await new Promise((done) => swapper.once('exit', done))
      }
      const extra = (await fs.readdir(outside)).length - 3
      count.outside += extra + (await fs.readdir(path.join(outside, 'assets'))).length
      if (process.env.HARNU_SWAP_MS)
        console.log(`@@ ${what} ${JSON.stringify({ fast: !!fast, ...count })}`)
      expect(count.outside).toBe(0)
      // And some went through, so the refusals above are not all there is.
      expect(count.good).toBeGreaterThan(0)
    },
    SWAP_MS + 30_000
  )

  it('a note is saved into its own file: shorter, longer, and two at once', async () => {
    const { path: home } = await save()
    const note = path.join(home, 'memory', 'tea.md')
    await fs.writeFile(note, 'a long note that was there before', { mode: 0o600 })
    const { ino } = await fs.stat(note)
    const write = (content: string): Promise<unknown> =>
      call('markdown:write', { path: note, content })
    for (const text of ['short', 'é'.repeat(5000), '']) {
      expect(await write(text)).toMatchObject({ ok: true })
      expect(await read(note)).toBe(text)
    }
    const whole = ['a'.repeat(300_000), 'b'.repeat(200_000)]
    for (let i = 0; i < 20; i++) {
      expect(await Promise.all(whole.map(write))).toMatchObject([{ ok: true }, { ok: true }])
      expect(whole.includes(await read(note))).toBe(true)
    }
    const after = await fs.stat(note)
    expect([after.ino, after.mode & 0o777]).toEqual([ino, 0o600])
    // Nothing is left beside it, and bot.md is still replaced as a whole.
    expect(await fs.readdir(path.join(home, 'memory'))).toEqual(['tea.md'])
    const rules = path.join(home, 'bot.md')
    const before = await fs.stat(rules)
    expect(await call('markdown:write', { path: rules, content: 'New.' })).toMatchObject({
      ok: true
    })
    expect((await fs.stat(rules)).ino).not.toBe(before.ino)
  })

  it('a link waiting at the name of the temporary file is not followed', async () => {
    const { path: home } = await save()
    const victim = path.join(root, 'victim')
    await fs.writeFile(victim, 'mine')
    const note = path.join(home, 'memory', 'tea.md')
    await fs.symlink(victim, `${note}.harnu-tmp`)
    expect(await call('markdown:write', { path: note, content: 'text' })).toMatchObject({
      ok: true
    })
    expect(await read(victim)).toBe('mine')
    expect((await fs.lstat(note)).isSymbolicLink()).toBe(false)
    expect(await read(note)).toBe('text')
  })
})

describe('holdToStart', () => {
  beforeEach(() => fs.mkdir(path.join(root, 'pkg/app'), { recursive: true }))

  it.skipIf(process.platform === 'win32')(
    'names the folder for good, whatever is put in its place',
    async () => {
      const app = path.join(root, 'pkg/app')
      const { name, done } = await holdToStart(app)
      await fs.rename(app, `${app}-old`)
      await fs.symlink(root, app)
      const pwd = execFileSync('/bin/pwd', ['-P'], { cwd: name, encoding: 'utf8' })
      expect(pwd.trimEnd()).toBe(`${app}-old`)
      await done()
    }
  )

  it.skipIf(process.platform === 'win32')(
    'follows no link, at the folder or above it',
    async () => {
      await fs.symlink(path.join(root, 'pkg'), path.join(root, 'link'))
      for (const p of ['link', 'link/app'])
        await expect(holdToStart(path.join(root, p)), p).rejects.toMatchObject({ code: 'BAD_HOME' })
    }
  )
})
