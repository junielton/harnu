/**
 * Automations P8 S-2: a bot on disk (AC-5, AC-7, AC-48, AC-49).
 *
 * Against a real filesystem and the app's own channels: the promises here are about what is, and is
 * not, in the bot's folder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import {
  buildBotContext,
  JOURNAL_LIMIT,
  MEMORY_LINES,
  parseProposal,
  WHO_LIMIT,
  type MemoryNote
} from '../../src/main/bots/bots-core'
import { readBotContext, readHome } from '../../src/main/bots/files'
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
  shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
  registerBotsIpc(() => null)
  registerMarkdownReadHandlers()
  registerMarkdownWriteHandlers()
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
