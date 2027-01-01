/**
 * Past sessions in `memory_query`: what Claude answered and what commands printed are searched, and
 * both searches rank instead of refusing. Invented transcripts under a tmp dir, a real git
 * repository, the real digest switch.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { mkRealTmp } from './helpers/tmp'

const userData = vi.hoisted(() => ({ dir: '' }))
/** Set to make the search of the prompts fail. */
const broken = vi.hoisted(() => ({ prompts: false }))
vi.mock('../src/main/mcp/past-words-index', async (original) => {
  const real = await original<typeof import('../src/main/mcp/past-words-index')>()
  return {
    ...real,
    promptWords: (checkout: string) => {
      if (broken.prompts) throw new Error('the prompts fail')
      return real.promptWords(checkout)
    }
  }
})
/** How many whole replies of the repeated prompt were masked. */
const masked = vi.hoisted(() => ({ replies: 0, command: null as null | (() => void) }))
vi.mock('../src/main/mcp/prompt-mask-core', async (original) => {
  const real = await original<typeof import('../src/main/mcp/prompt-mask-core')>()
  return {
    ...real,
    maskCapture: (text: string): string => {
      if (text.startsWith('asking ') && text.length > 700) masked.replies++
      if (text.startsWith('echo ')) masked.command?.()
      return real.maskCapture(text)
    }
  }
})
/** Set, the command log is not read: what a search of it brings is what a test gives it. */
const logReads = vi.hoisted(() => ({ stuck: null as null | (() => Promise<CommandSearch>) }))
vi.mock('../src/main/mcp/command-log', async (original) => {
  const real = await original<typeof import('../src/main/mcp/command-log')>()
  return {
    ...real,
    createCommandLog: (...args: Parameters<typeof real.createCommandLog>) => {
      const log = real.createCommandLog(...args)
      const search: typeof log.search = (...asked) => logReads.stuck?.() ?? log.search(...asked)
      return { ...log, search }
    }
  }
})
/** Called at each piece of the word index that is looked up: a test moves its clock there. */
const lookUps = vi.hoisted(() => ({ each: null as null | (() => void) }))
vi.mock('../src/main/mcp/past-words-core', async (original) => {
  const real = await original<typeof import('../src/main/mcp/past-words-core')>()
  return {
    ...real,
    lookUp: (...args: Parameters<typeof real.lookUp>) => {
      lookUps.each?.()
      return real.lookUp(...args)
    }
  }
})
/** Called at each chunk of the command log that is read: a test moves its clock there. */
const scans = vi.hoisted(() => ({ each: null as null | (() => void) }))
vi.mock('../src/main/mcp/command-search-core', async (original) => {
  const real = await original<typeof import('../src/main/mcp/command-search-core')>()
  return {
    ...real,
    lineScanner: (words: readonly string[]) => {
      const scan = real.lineScanner(words)
      return (...args: Parameters<typeof scan>) => {
        scans.each?.()
        return scan(...args)
      }
    }
  }
})
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir },
  BrowserWindow: { getAllWindows: (): never[] => [] },
  ipcMain: { handle: (): void => {} }
}))

import type { CommandSearch } from '../src/main/mcp/command-log'
import {
  createPromptIndex,
  setPromptIndex,
  type PromptAnswer,
  type PromptIndex,
  type PromptIndexDeps,
  type PromptSession
} from '../src/main/mcp/prompt-index'
import { quotePrompt, searchPrompts, type IndexedSession } from '../src/main/mcp/prompt-index-core'
import {
  configurePastWords,
  pastBuilds,
  pastBytes,
  pastLogBytes,
  promptWords
} from '../src/main/mcp/past-words-index'
import { WIRED_TOOLS, type ToolHandlerCtx } from '../src/main/mcp/tool-handlers'
import { findSecret } from '../src/main/mcp/secret-patterns'
import {
  pageCacheBytes,
  pageCacheContents,
  releasePageCache
} from '../src/main/mcp/memory-page-cache'
import { digestRefusal, sessionDigestsStamp, setSessionDigests } from '../src/main/session-digests'
import { useFakeHome } from './helpers/fake-home'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

useFakeHome()

const T0 = Date.parse('2026-12-20T10:00:00.000Z')
const at = (n: number): string => new Date(T0 + n * 60_000).toISOString()

let tmp: string
let repo: string
let sessions: PromptSession[]
let index: PromptIndex
let made: PromptIndex[]
let uuid = 0
let nextSession = 0

const git = (cwd: string, ...args: string[]): void => {
  execFileSync(
    'git',
    ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args],
    { stdio: 'ignore' }
  )
}

const indexDir = (): string => path.join(userData.dir, 'prompt-index')

function newIndex(over: Partial<PromptIndexDeps> = {}): PromptIndex {
  const out = createPromptIndex({
    dir: indexDir,
    sessions: async () => sessions,
    refusal: digestRefusal,
    switchStamp: sessionDigestsStamp,
    now: () => T0 + 24 * 3_600_000,
    commandBudgetMs: 60_000,
    ...over
  })
  made.push(out)
  return out
}

beforeEach(async () => {
  tmp = mkRealTmp('past-search-')
  userData.dir = path.join(tmp, 'userData')
  await fs.mkdir(userData.dir, { recursive: true })
  sessions = []
  made = []
  repo = path.join(tmp, 'example-web')
  await fs.mkdir(repo)
  git(repo, 'init', '-q')
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'first')
  index = newIndex()
})

afterEach(async () => {
  for (const each of made) {
    each.close()
    await each.settled()
  }
  setPromptIndex(null)
  await pastBuilds()
  configurePastWords()
  await fs.rm(tmp, { recursive: true, force: true })
})

// ---- Invented transcripts -----------------------------------------------------

type Rec = Record<string, unknown>

const record = (over: Rec): Rec => ({ uuid: `u-${++uuid}`, ...over })

const typed = (text: string, minute = 1): Rec =>
  record({
    type: 'user',
    timestamp: at(minute),
    message: { role: 'user', content: text },
    origin: { kind: 'human' },
    turnOrigin: 'human'
  })

const said = (text: string, minute = 2): Rec =>
  record({
    type: 'assistant',
    timestamp: at(minute),
    message: { id: `m-${uuid}`, role: 'assistant', content: [{ type: 'text', text }] }
  })

/** A Bash call and its result. */
const ran = (command: string, output: string, minute = 1, folder = repo): Rec[] => {
  const id = `toolu_${++uuid}`
  return [
    record({
      type: 'assistant',
      timestamp: at(minute),
      cwd: folder,
      message: {
        id: `m-${id}`,
        role: 'assistant',
        content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }]
      }
    }),
    record({
      type: 'user',
      timestamp: at(minute),
      cwd: folder,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: id, content: output }]
      },
      toolUseResult: { stdout: output, stderr: '', interrupted: false }
    })
  ]
}

const lines = (records: Rec[]): string => records.map((r) => `${JSON.stringify(r)}\n`).join('')

async function session(records: Rec[], folder = repo): Promise<PromptSession> {
  const id = `${(++nextSession).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
  const transcriptPath = path.join(tmp, 'projects', 'slug', `${id}.jsonl`)
  await fs.mkdir(path.dirname(transcriptPath), { recursive: true })
  await fs.writeFile(transcriptPath, lines(records))
  const out = { sessionId: id, transcriptPath, folder }
  sessions.push(out)
  return out
}

async function ask(
  query: string,
  { also, denied }: { also?: string[]; denied?: (folder: string) => boolean } = {}
): Promise<PromptAnswer> {
  await index.refresh(repo)
  return index.search(repo, query, { build: false, also, denied })
}

/** Asks once and waits for what that asking has built, so the next one looks words up. */
async function warm(query: string): Promise<void> {
  await ask(query)
  await pastBuilds()
  expect(pastBytes()).toBeGreaterThan(0)
}

const commandsOf = (answer: PromptAnswer): string[] => (answer.commands ?? []).map((c) => c.command)
const textsOf = (answer: PromptAnswer): string[] => (answer.prompts ?? []).map((p) => p.text)

/** The `memory_query` verb, as an agent calls it. */
async function verb(args: Record<string, unknown>): Promise<PromptAnswer> {
  await index.refresh(repo)
  setPromptIndex(index)
  const handler = WIRED_TOOLS.find((t) => t.op === 'memory_query')!.handler!
  const res = await handler({ folder: repo, ...args }, {
    folder: repo,
    folders: [],
    denyFolders: [],
    bridge: undefined
  } as ToolHandlerCtx)
  return JSON.parse((res.content[0] as { text: string }).text) as PromptAnswer
}

const chars = (text: string): number => Array.from(text).length
/** A surrogate with no other half: a character cut in two. */
const CUT = /\p{Cs}/u

// ---- AC-11 ----------------------------------------------------------------------

describe('what Claude answered', () => {
  it('finds what was answered', async () => {
    const filler = 'The rest of the notes are about the yard 🚜 and the sheds. '.repeat(14)
    const key = ['sk', 'ant', 'api03', 'A'.repeat(40)].join('-')
    const s = await session([
      typed('Why does the frost alert ring twice?', 1),
      said(`${filler}\nThe handler keeps a bucket called sloe41. Its key was ${key} 🧊.\n${filler}`)
    ])

    const answer = await ask('which bucket is sloe41')
    expect(answer.prompts).toHaveLength(1)
    const [hit] = answer.prompts!
    expect(hit.sessionId).toBe(s.sessionId)
    // The excerpt of the prompt stays what it was; the reply is beside it.
    expect(hit.text).toBe('Why does the frost alert ring twice?')
    expect(hit.reply).toContain('bucket called sloe41')
    expect(chars(hit.reply!)).toBeLessThanOrEqual(240)
    expect(hit.reply).not.toMatch(CUT)
    expect(hit.reply).not.toContain(key)
    expect(findSecret(hit.reply!)).toBeNull()
    expect(hit.missing).toBeUndefined()

    // No word of the query in the reply: no reply field.
    expect((await ask('frost alert rings twice')).prompts![0].reply).toBeUndefined()
    // Another way of asking finds it too.
    expect((await verb({ query: 'sheaf counter', also: ['sloe41'] })).prompts![0].reply).toContain(
      'sloe41'
    )
    // A blocked folder never answers.
    expect(await ask('sloe41', { denied: (dir) => dir === repo })).toEqual({})

    // The transcript is gone: what was kept still answers.
    await fs.rm(s.transcriptPath)
    sessions = []
    expect((await ask('sloe41')).prompts![0].reply).toContain('sloe41')
  })

  it('keeps a precise prompt match at the top, above a match in a reply', async () => {
    const asked = await session([typed('Set the retry budget of the label printer.', 1)])
    const answered = await session([
      typed('Look at the printer.', 3),
      said('The retry budget of the label printer is 4.', 4)
    ])
    const found = (await ask('retry budget label printer')).prompts!
    expect(found.map((p) => p.sessionId)).toEqual([asked.sessionId, answered.sessionId])
  })
})

// ---- Ranking instead of refusing ------------------------------------------------

describe('both searches rank instead of refusing', () => {
  it('returns a record with fewer words when they are rare, and none that shares only common ones', async () => {
    const rare = await session([
      typed('Check the harvest export.', 1),
      said('The feed is called yarrow8.', 2)
    ])
    for (let i = 0; i < 12; i++) {
      await session([
        typed(`Run the tests of page ${i}.`, 3 + i),
        said('All tests passed on the page.', 3 + i),
        ...ran(`npm test -- page-${i}`, 'all tests passed', 3 + i)
      ])
    }
    // One word of four is in one record only.
    const prompts = (await ask('which delivery feed name is yarrow8')).prompts!
    expect(prompts[0].sessionId).toBe(rare.sessionId)
    expect(prompts).toHaveLength(1)
    expect(prompts[0].missing).toEqual(['delivery', 'name'])
    // Two words of three, both in every command: the third is what was asked for.
    await session(ran('npm test -- barn', 'the slowest suite was medlar-run', 1))
    expect(commandsOf(await ask('npm test slowest'))).toEqual(['npm test -- barn'])
  })

  it('lists commands best match first, then newest, at most three', async () => {
    await session([
      ...ran('make frost', 'café sensor calibration pangolin walrus', 1),
      ...Array.from({ length: 1_000 }, (_, i) =>
        ran(`echo ${i}`, 'sensor calibration', 10 + i)
      ).flat(),
      ...ran('echo two', 'calibration sensor pangolin', 2000),
      ...ran('echo one', 'calibration sensor pangolin', 2001)
    ])
    const answer = await ask('cafe sensor calibration pangolin walrus')
    expect(commandsOf(answer)).toEqual(['make frost', 'echo one', 'echo two'])
  })

  it('is not crowded out by what it may not answer, nor by one long session', async () => {
    const side = path.join(tmp, 'side')
    git(repo, 'worktree', 'add', '-q', '-b', 'side', side)
    await session(ran('echo mine', 'walrus', 1))
    await session(
      Array.from({ length: 80 }, (_, i) => ran(`echo ${i}`, 'walrus', 10 + i, side)).flat(),
      side
    )
    const answer = await ask('walrus', { denied: (dir) => dir === side })
    expect(commandsOf(answer)).toEqual(['echo mine'])

    for (let i = 0; i < 4; i++) await session([typed(`Feed walrus number ${i}.`, 200 + i)])
    await session(Array.from({ length: 80 }, (_, i) => typed(`Walk walrus ${i}.`, 300 + i)))
    expect((await ask('walrus', { denied: (dir) => dir === side })).prompts).toHaveLength(5)
  })

  it('searches the other ways of asking in `also`, merged with the query', async () => {
    await session([
      ...ran('du -sh barn', 'the granary holds 4 tonnes', 1),
      ...ran('ls barn', 'sacks', 2)
    ])
    expect((await verb({ query: 'silo weight' })).commands).toBeUndefined()
    const answer = await verb({ query: 'silo weight', also: ['granary tonnes'] })
    expect(commandsOf(answer)).toEqual(['du -sh barn'])
  })

  it('brings few quotes to questions that have no answer in the past sessions', async () => {
    let seed = 7
    const pick = (list: string[]): string => {
      seed = (seed * 48271) % 2147483647
      return list[seed % list.length]
    }
    const work =
      'invoice stock order barcode shipment refund report export queue retry cache sync server token filter search build release deploy schema column tax currency label printer timeout error log metric footer dialog theme layout branch commit review test file page name value list run fix add change check'.split(
        ' '
      )
    const sentence = (words: number): string =>
      Array.from({ length: words }, () => pick(work)).join(' ')
    for (let i = 0; i < 300; i++) {
      await session([typed(`Please ${sentence(9)}.`, i), said(`Done: ${sentence(40)}.`, i)])
    }
    const garden =
      'tomato seedling compost trellis pruning mulch harvest orchard greenhouse aphid frost soil clay shade watering rosemary basil graft rootstock blossom nectar hive pollen beetle'.split(
        ' '
      )
    const some = [...garden, 'file', 'name', 'page', 'list', 'change', 'check']
    const questions = Array.from(
      { length: 200 },
      () => `how do we ${pick(some)} the ${pick(garden)} ${pick(some)} before ${pick(some)}`
    )
    await index.refresh(repo)
    let quotes = 0
    for (const question of questions) {
      quotes += (await index.search(repo, question, { build: false })).prompts?.length ?? 0
    }
    // Today's rule, over the same sessions' prompts, as the measure.
    const today = sessions.map((s, i): IndexedSession => ({
      ...s,
      path: s.transcriptPath,
      size: 0,
      mtimeMs: 0,
      born: i,
      offset: 0,
      mark: '',
      firstAt: at(i),
      lastAt: at(i),
      prompts: []
    }))
    let before = 0
    for (const [i, s] of today.entries()) {
      const first = (await fs.readFile(s.path, 'utf8')).split('\n')[0]
      s.prompts = [
        { at: at(i), text: (JSON.parse(first) as { message: { content: string } }).message.content }
      ]
    }
    for (const question of questions) {
      before += Math.min(5, (await searchPrompts(today, question, async () => {})).length)
    }
    expect(quotes).toBeLessThanOrEqual(before + 20)
  }, 120_000)
})

// ---- AC-13 ----------------------------------------------------------------------

describe('what was erased', () => {
  const walrus = async (): Promise<PromptAnswer> => ask('walrus')
  const all = (answer: PromptAnswer): string => JSON.stringify(answer)

  it('never returns an erased record', async () => {
    const gone = await session([
      typed('Feed the gone-walrus.', 1),
      said('The gone-walrus was fed.', 1),
      ...ran('echo gone-walrus', 'walrus', 1)
    ])
    await session([typed('Feed the here-walrus.', 2), ...ran('echo here-walrus', 'walrus', 2)])
    await index.refresh(repo)
    expect(all(await walrus())).toContain('gone-walrus')
    await warm('walrus')

    // Forget, in this process and as a second one sees it.
    await fs.rm(gone.transcriptPath)
    sessions = sessions.filter((s) => s !== gone)
    await index.refresh(repo)
    await index.forget(repo)
    expect(all(await walrus())).not.toContain('gone-walrus')
    const second = newIndex()
    expect(all(await second.search(repo, 'walrus', { build: false }))).not.toContain('gone-walrus')
    expect(all(await walrus())).toContain('here-walrus')
    await warm('walrus')

    // The folder switch.
    await setSessionDigests(repo, false)
    expect(await index.search(repo, 'walrus', { build: false })).toEqual({})
  })

  it('never returns an erased record: the size trim', async () => {
    index = newIndex({ commandLogMaxBytes: 4_000 })
    const s = await session(ran('echo old-walrus', 'walrus', 1))
    await index.refresh(repo)
    expect(commandsOf(await walrus())).toEqual(['echo old-walrus'])
    await warm('walrus')
    const more = Array.from({ length: 60 }, (_, i) =>
      ran(`echo ${i}`, 'walrus '.repeat(20), 10 + i)
    ).flat()
    await fs.appendFile(s.transcriptPath, lines(more))
    expect(all(await walrus())).not.toContain('old-walrus')
  })

  it('never returns an erased record: a log rewritten while the query runs', async () => {
    let during: (() => Promise<void>) | null = null
    index = newIndex({
      pause: async () => {
        const work = during
        during = null
        await work?.()
      }
    })
    await session(ran('echo gone-walrus', 'walrus', 1))
    await index.refresh(repo)
    await warm('walrus')
    const dir = path.join(userData.dir, 'command-log')
    const [name] = (await fs.readdir(dir)).filter((n) => n.endsWith('.jsonl'))
    const file = path.join(dir, name)
    // Erased the way every erasing writes the log: a new file in the old one's place.
    during = async () => {
      const [head] = (await fs.readFile(file, 'utf8')).split('\n')
      await fs.writeFile(`${file}.tmp`, `${head}\n`, { mode: 0o600 })
      await fs.rename(`${file}.tmp`, file)
    }
    const answer = await index.search(repo, 'walrus', { build: false })
    expect(during).toBeNull()
    expect(answer.commands).toBeUndefined()
  })

  it('never returns an erased record: a blocked folder', async () => {
    await session([typed('Feed the walrus.', 1), ...ran('echo walrus', 'walrus', 1)])
    expect(await ask('walrus', { denied: (dir) => dir === repo })).toEqual({})
    expect(textsOf(await walrus())).toEqual(['Feed the walrus.'])
  })
})

// ---- The word index -------------------------------------------------------------

describe('the word index', () => {
  /** A small seeded generator, so the same words come out each run. */
  function random(seed: number): () => number {
    return () => {
      seed = (seed + 0x6d2b79f5) >>> 0
      let t = seed
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  const HASH = '9f2c4e1ab7d05c3e8a91f4b6c2d7e0a1'
  const WORDS = [
    ...'the a of and to is we it des über où frost yard walrus install installed installer'.split(
      ' '
    ),
    ...'why did offline queue retry café résumé façade naïve straße Ωmega привет 東京'.split(' '),
    ...'PTYManager sessionStore keepPages onDataChange memory_query GitHub getUserByID'.split(' '),
    ...'src/main/pty.ts BUG-363 3.14 0x1F a1b2c3 e.g. x I it’s İstanbul'.split(' '),
    HASH,
    `${HASH}0123`,
    'x'.repeat(70)
  ]
  /** Between words: what JSON escapes, and what only joins. */
  const GAPS = [' ', ' ', ' ', '\n', '\t', '"', '\\', '\\n', '/', '_', '-', '.', '', '\u0001']

  function invented(seed: number): { text: (words: number) => string; query: () => string } {
    const r = random(seed)
    const pick = <T>(list: readonly T[]): T => list[Math.floor(r() * list.length)]
    const word = (): string => {
      const out = pick(WORDS)
      const roll = r()
      return roll < 0.1
        ? out.toUpperCase()
        : roll < 0.15
          ? out.slice(0, 2 + ((roll * 97) % 5))
          : out
    }
    return {
      text: (words) =>
        Array.from({ length: 1 + Math.floor(r() * words) }, () => word() + pick(GAPS)).join(''),
      query: () => Array.from({ length: 1 + Math.floor(r() * (r() < 0.2 ? 9 : 4)) }, word).join(' ')
    }
  }

  async function answers(
    queries: { query: string; also?: string[] }[],
    denied?: (folder: string) => boolean
  ): Promise<Pick<PromptAnswer, 'prompts' | 'commands'>[]> {
    const out: Pick<PromptAnswer, 'prompts' | 'commands'>[] = []
    for (const { query, also } of queries) {
      const { prompts, commands } = await index.search(repo, query, {
        build: false,
        also,
        denied
      })
      out.push({ prompts, commands })
    }
    return out
  }

  /** Builds the index over the log as it stands: nothing is read into it again, as `ask` would. */
  async function build(): Promise<void> {
    await index.search(repo, 'walrus', { build: false })
    await pastBuilds()
    expect(pastLogBytes()).toBeGreaterThan(0)
  }

  async function invent(seed: number, count: number): Promise<void> {
    const made = invented(seed)
    for (let i = 0; i < count; i++) {
      await session([
        typed(made.text(12), 10 * i),
        said(made.text(60), 10 * i),
        ...ran(made.text(4), made.text(40), 10 * i + 1),
        ...ran(made.text(3), made.text(20), 10 * i + 2)
      ])
    }
    await index.refresh(repo)
  }

  const asked = (seed: number, count: number): { query: string; also?: string[] }[] => {
    const made = invented(seed)
    return Array.from({ length: count }, (_, i) => ({
      query: made.query(),
      also: i % 4 ? undefined : [made.query(), made.query()]
    }))
  }

  it('answers as reading the log does', async () => {
    configurePastWords({ piece: 4_000 })
    await invent(1, 120)
    const queries = asked(2, 500)

    configurePastWords({ ceiling: 0 })
    const read = await answers(queries)
    expect(pastBytes()).toBe(0)

    configurePastWords({ piece: 4_000 })
    await warm('walrus')
    expect(await answers(queries)).toEqual(read)
    expect(read.filter((a) => a.commands).length).toBeGreaterThan(300)
    expect(read.filter((a) => a.prompts).length).toBeGreaterThan(300)
  }, 300_000)

  it('answers as reading does with folders that may not be seen', async () => {
    const side = sideWorktree()
    const off = path.join(tmp, 'example-web-off')
    git(repo, 'worktree', 'add', '-q', off)
    const made = invented(11)
    for (let i = 0; i < 90; i++) {
      const folder = [repo, side, off][i % 3]
      await session(
        [
          typed(made.text(12), 10 * i),
          said(made.text(40), 10 * i),
          ...ran(made.text(4), made.text(40), 10 * i + 1, folder),
          ...ran(made.text(3), made.text(20), 10 * i + 2, [folder, side, off][i % 7 ? 0 : 1])
        ],
        folder
      )
    }
    await index.refresh(repo)
    await setSessionDigests(off, false)
    await setSessionDigests(off, true, Date.parse(at(400)))
    const denied = (dir: string): boolean => dir === side
    const queries = asked(12, 200)

    configurePastWords({ ceiling: 0 })
    const read = await answers(queries, denied)
    configurePastWords({ piece: 4_000 })
    await build()
    expect(await answers(queries, denied)).toEqual(read)
    expect(read.filter((a) => a.commands).length).toBeGreaterThan(100)
  }, 300_000)

  it('answers as reading does over a log with damaged bytes', async () => {
    configurePastWords({ piece: 4_000 })
    await invent(7, 60)
    const file = await logFile()
    const rows = (await fs.readFile(file)).toString('latin1').split('\n')
    const damaged = rows.map((row, i) => {
      if (!i || !row) return row
      // A byte that starts a character of two, before the end of a line.
      if (i % 3 === 0) return `${row}\xc3`
      const middle = row.indexOf('"output":"') + 30
      if (i % 5 === 0) return `${row.slice(0, middle)}\xc3\xff\x80\xe2${row.slice(middle + 4)}`
      // A torn line.
      if (i % 11 === 0) return row.slice(0, middle)
      return row
    })
    await fs.writeFile(`${file}.tmp`, Buffer.from(damaged.join('\n'), 'latin1'), { mode: 0o600 })
    await fs.rename(`${file}.tmp`, file)
    const queries = asked(8, 300)

    configurePastWords({ ceiling: 0 })
    const read = await answers(queries)
    configurePastWords({ piece: 4_000 })
    await build()
    expect(await answers(queries)).toEqual(read)
    expect(read.filter((a) => a.commands).length).toBeGreaterThan(100)
  }, 300_000)

  it('grows back once there is room again', async () => {
    await invent(3, 40)
    configurePastWords({ piece: 4_000 })
    await warm('walrus')
    const whole = pastLogBytes()
    const prompts = pastBytes() - whole
    configurePastWords({ piece: 4_000, bytes: prompts + whole / 4, least: 0 })
    await ask('walrus')
    await pastBuilds()
    expect(pastLogBytes()).toBeLessThanOrEqual(whole / 4)

    configurePastWords({ piece: 4_000 })
    await search('walrus')
    await pastBuilds()
    expect(pastLogBytes()).toBeGreaterThan(whole / 2)
  })

  it('finds what was appended after it was built', async () => {
    await session(ran('echo first-walrus', 'walrus', 1))
    await index.refresh(repo)
    await warm('walrus')
    await session(ran('echo later-walrus', 'walrus', 2))
    const both = ['echo later-walrus', 'echo first-walrus']
    expect(commandsOf(await ask('walrus'))).toEqual(both)
    await pastBuilds()
    expect(commandsOf(await ask('walrus'))).toEqual(both)
  })

  it('still finds what stayed after the log was written anew', async () => {
    const gone = await session(ran(`echo ${'gone '.repeat(30)}`, 'walrus', 1))
    await session(ran('echo here-walrus', 'walrus', 2))
    await index.refresh(repo)
    await warm('walrus')
    await fs.rm(gone.transcriptPath)
    sessions = sessions.filter((s) => s !== gone)
    await index.refresh(repo)
    await index.forget(repo)
    expect(commandsOf(await ask('walrus'))).toEqual(['echo here-walrus'])
    // And as written by another process: nothing in this one is told.
    const dir = path.join(userData.dir, 'command-log')
    const [name] = (await fs.readdir(dir)).filter((n) => n.endsWith('.jsonl'))
    const file = path.join(dir, name)
    await warm('walrus')
    const [head, kept] = (await fs.readFile(file, 'utf8')).split('\n')
    const other = kept.replace('echo here-walrus', 'echo moved-walrus and more besides')
    await fs.writeFile(`${file}.tmp`, `${head}\n${other}\n`, { mode: 0o600 })
    await fs.rename(`${file}.tmp`, file)
    expect(commandsOf(await index.search(repo, 'walrus', { build: false }))).toEqual([
      'echo moved-walrus and more besides'
    ])
  })

  it('quotes no record that is not where it was found', async () => {
    await session([
      ...ran('echo gone-walrus', 'walrus', 1),
      ...Array.from({ length: 30 }, (_, i) => ran(`echo ${i}`, 'filler '.repeat(40), 2 + i)).flat()
    ])
    await index.refresh(repo)
    await warm('walrus')
    const dir = path.join(userData.dir, 'command-log')
    const [name] = (await fs.readdir(dir)).filter((n) => n.endsWith('.jsonl'))
    const file = path.join(dir, name)
    // Changed in place, far from the end: neither the file nor its tail tells of it.
    const whole = await fs.readFile(file, 'utf8')
    const rows = whole.split('\n')
    const i = rows.findIndex((row) => row.includes('gone-walrus'))
    const other = rows[i].replaceAll('walrus', 'toucan').replace(at(1), at(3))
    expect(other).not.toBe(rows[i])
    rows[i] = other
    await fs.writeFile(file, `${rows.join('\n')}${rows.at(-2)}\n`, { flag: 'r+' })
    expect((await index.search(repo, 'walrus', { build: false })).commands).toBeUndefined()
  })

  it('answers the same with no room for it, only by reading', async () => {
    await invent(3, 40)
    const queries = asked(4, 60)
    configurePastWords({ piece: 4_000 })
    await warm('walrus')
    const all = await answers(queries)
    const logs = pastLogBytes()
    const prompts = pastBytes() - logs

    // Room for the prompts and half of the log, from the first build on: the oldest lines are read.
    configurePastWords({ piece: 4_000, bytes: prompts + logs / 2, least: 0 })
    index = newIndex()
    await warm('walrus')
    expect(await answers(queries)).toEqual(all)
    await pastBuilds()
    expect(pastLogBytes()).toBeGreaterThan(0)
    expect(pastLogBytes()).toBeLessThanOrEqual(logs / 2)

    configurePastWords({ ceiling: 0 })
    expect(await answers(queries)).toEqual(all)
    expect(pastBytes()).toBe(0)
  })

  it('gives way when pages need the room, and takes none of theirs', async () => {
    await invent(5, 30)
    configurePastWords({ piece: 4_000 })
    await warm('walrus')
    const logs = pastLogBytes()
    const prompts = pastBytes() - logs
    const pages = path.join(repo, '.harnu', 'memory', 'pages')
    await fs.mkdir(pages, { recursive: true })
    for (let i = 0; i < 60; i++) {
      await fs.writeFile(
        path.join(pages, `rule-${i}.md`),
        `# Rule ${i}\n\n${invented(i).text(400)}\n`
      )
    }
    const load = async (): Promise<number> => {
      await verb({ query: 'walrus', prompts: false })
      return pageCacheBytes()
    }
    const taken = await load()
    expect(taken).toBeGreaterThan(prompts + logs)
    releasePageCache()
    // With no page kept there is room for all of it; with these pages, for a quarter of the log.
    configurePastWords({ piece: 4_000, ceiling: taken * 1.1 + prompts + logs / 4, least: 0 })
    await warm('walrus')
    expect(pastLogBytes()).toBeGreaterThan(logs / 4)
    await load()
    // No search of past sessions was made: the pages' load alone did it.
    expect(pastLogBytes()).toBeGreaterThan(0)
    expect(pastLogBytes()).toBeLessThanOrEqual(logs / 4)
    expect(pageCacheContents()[0].pages).toHaveLength(60)
  })
})

// ---- Edges ----------------------------------------------------------------------

const SHA = '9f2c4e1ab7d05c3e8a91f4b6c2d7e0a19f2c4e1a'

const promptHeld = (): number => pastBytes() - pastLogBytes()
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))
const search = (query: string, denied?: (folder: string) => boolean): Promise<PromptAnswer> =>
  index.search(repo, query, { build: false, denied })

async function logFile(): Promise<string> {
  const dir = path.join(userData.dir, 'command-log')
  const [name] = (await fs.readdir(dir)).filter((n) => n.endsWith('.jsonl'))
  return path.join(dir, name)
}

/** A second worktree of the repository. */
function sideWorktree(): string {
  const side = path.join(tmp, 'example-web-side')
  git(repo, 'worktree', 'add', '-q', side)
  return side
}

describe('past 512 K characters of prompts', () => {
  it('gives a hit to its own prompt, also for a word over 32 bytes', async () => {
    const pad = 'The yard and the sheds stay as they were. '.repeat(40)
    for (let s = 0; s < 20; s++) {
      await session(
        Array.from({ length: 20 }, (_, t) => [
          typed(`Question ${s}-${t}`, 100 * s + t),
          said(`${s === 17 && t === 3 ? `zebra ${SHA} . ` : ''}${pad}`, 100 * s + t)
        ]).flat()
      )
    }
    await session(ran(`echo zebra ${SHA}`, 'walrus', 1))
    await index.refresh(repo)
    const found = async (query: string, also?: string[]): Promise<void> => {
      const answer = await index.search(repo, query, { build: false, also })
      expect(textsOf(answer)).toEqual(['Question 17-3'])
      expect(answer.prompts![0].reply).toContain('zebra')
      expect(commandsOf(answer)).toEqual([`echo zebra ${SHA}`])
      expect(answer.promptIndex).toBeUndefined()
    }
    await found(`zebra ${SHA}`)
    await found('zebra', [SHA])
    configurePastWords({ ceiling: 0 })
    await found('zebra')
  }, 60_000)

  it('keeps the commands when the search of the prompts fails', async () => {
    await session([typed('Feed the walrus.', 1), ...ran('echo walrus', 'walrus', 1)])
    await index.refresh(repo)
    broken.prompts = true
    try {
      const answer = await search('walrus')
      expect(commandsOf(answer)).toEqual(['echo walrus'])
      expect(answer.prompts).toBeUndefined()
      expect(answer.promptIndex).toBe('unavailable')
    } finally {
      broken.prompts = false
    }
  })
})

describe('what may not be seen', () => {
  /** What the weights of these make of them changes as soon as hidden records are counted. */
  const seen = [
    ...ran('echo one', 'walrus', 1),
    ...['two', 'three', 'four', 'five'].flatMap((n, i) => ran(`echo ${n}`, 'yard frost', 2 + i)),
    ...Array.from({ length: 4 }, (_, i) => ran(`echo quiet ${i}`, 'nothing', 6 + i)).flat()
  ]
  const unseen = (side: string): Rec[] =>
    [
      ...Array.from({ length: 80 }, (_, i) => ran(`echo hid ${i}`, 'walrus', 100 + i, side)),
      ...Array.from({ length: 320 }, (_, i) => ran(`echo mute ${i}`, 'nothing', 200 + i, side))
    ].flat()

  it.each([
    ['blocked', false],
    ['switched off', true]
  ])('changes neither what answers nor its order: a %s folder', async (_how, off) => {
    const side = sideWorktree()
    await session(seen)
    await index.refresh(repo)
    const alone = commandsOf(await search('walrus yard frost'))
    expect(alone).toEqual(['echo one', 'echo five', 'echo four'])

    // Half of the matching ones in a session of the side folder; the rest, and what matches
    // nothing, run there by a session of this folder.
    await session(unseen(side).slice(0, 80), side)
    await session(unseen(side).slice(80))
    await index.refresh(repo)
    if (off) await setSessionDigests(side, false)
    const denied = off ? undefined : (dir: string): boolean => dir === side
    expect(commandsOf(await search('walrus yard frost', denied))).toEqual(alone)
    await pastBuilds()
    expect(pastLogBytes()).toBeGreaterThan(0)
    expect(commandsOf(await search('walrus yard frost', denied))).toEqual(alone)
    // Judged at each query: allowed again, they answer.
    if (off) await setSessionDigests(side, true, T0)
    expect(commandsOf(await search('walrus yard frost'))).not.toEqual(alone)
  })

  it('hides what was run before the switch was turned back on, and no more', async () => {
    const side = sideWorktree()
    await session(
      [...ran('echo early', 'walrus', 10, side), ...ran('echo late', 'walrus', 60, side)],
      side
    )
    await index.refresh(repo)
    await setSessionDigests(side, false)
    await setSessionDigests(side, true, Date.parse(at(50)))
    expect(commandsOf(await search('walrus'))).toEqual(['echo late'])
    await pastBuilds()
    expect(commandsOf(await search('walrus'))).toEqual(['echo late'])
  })
})

describe('what was erased leaves the memory', () => {
  const pad = 'the yard and the sheds '.repeat(60)

  async function two(): Promise<PromptSession> {
    const gone = await session([
      typed('Feed the gone-walrus.', 1),
      said(`${pad} gone-walrus`, 1),
      ...ran('echo gone-walrus', 'walrus', 1)
    ])
    await session([typed('Feed the here-walrus.', 2), said('walrus', 2)])
    await index.refresh(repo)
    await warm('walrus')
    return gone
  }

  async function forget(gone: PromptSession): Promise<void> {
    await fs.rm(gone.transcriptPath)
    sessions = sessions.filter((s) => s !== gone)
    await index.refresh(repo)
    await index.forget(repo)
  }

  it('after a query with a word over 32 bytes', async () => {
    const gone = await two()
    const before = promptHeld()
    await forget(gone)
    await search(`walrus ${SHA}`)
    expect(promptHeld()).toBeLessThan(before)
  })

  it('at once when the log is written anew', async () => {
    const gone = await two()
    await forget(gone)
    expect(pastLogBytes()).toBe(0)
  })

  it('after the command log is gone', async () => {
    await two()
    await fs.rename(await logFile(), path.join(tmp, 'moved.jsonl'))
    await search('walrus')
    await pastBuilds()
    expect(pastLogBytes()).toBe(0)
  })

  it('after the kept prompts are gone', async () => {
    await two()
    const [name] = (await fs.readdir(indexDir())).filter((n) => n.endsWith('.kept.jsonl'))
    await fs.rm(path.join(indexDir(), name))
    await search('walrus')
    expect(promptHeld()).toBe(0)
  })

  it('of a session that is no longer asked', async () => {
    const side = sideWorktree()
    await session([typed('Feed the walrus.', 1), said(pad, 1)])
    await session([typed('Feed the side walrus.', 2), said(pad, 2)], side)
    await index.refresh(repo)
    await warm('walrus')
    const both = promptHeld()
    await search('walrus', (dir) => dir === side)
    expect(promptHeld()).toBeLessThan(both)
  })

  it('when idle: the log', async () => {
    configurePastWords({ idleMs: 500 })
    await session(ran('echo walrus', 'walrus', 1))
    await index.refresh(repo)
    await warm('walrus')
    await sleep(1_500)
    expect(pastLogBytes()).toBe(0)
  })

  it('when idle: each repository by itself', async () => {
    configurePastWords({ idleMs: 500 })
    const ask = async (checkout: string): Promise<void> => {
      const words = promptWords(checkout)
      await words.pieces(
        'session',
        [{ text: 'walrus' }],
        (p) => `${p.text}\n`,
        async () => {}
      )
      words.done()
    }
    await ask('/work/other')
    const one = promptHeld()
    await ask('/work/asked-once')
    for (let i = 0; i < 12; i++) {
      await sleep(100)
      await ask('/work/other')
    }
    expect(promptHeld()).toBe(one)
  })

  it('leaves out a prompt forgotten while the query runs', async () => {
    let during: (() => Promise<void>) | null = null
    index = newIndex({
      pause: async () => {
        const work = during
        during = null
        await work?.()
      }
    })
    const gone = await session([typed('Feed the gone-walrus.', 1)])
    await session([typed('Feed the here-walrus.', 2)])
    await index.refresh(repo)
    const other = newIndex()
    during = async () => {
      await fs.rm(gone.transcriptPath)
      sessions = sessions.filter((s) => s !== gone)
      await other.refresh(repo)
      await other.forget(repo)
    }
    const answer = await search('walrus')
    expect(during).toBeNull()
    expect(textsOf(answer)).toEqual(['Feed the here-walrus.'])
  })

  it('never returns an erased command, at whatever moment the log is written anew', async () => {
    let calls = 0
    let at_ = 0
    let during: (() => Promise<void>) | null = null
    index = newIndex({
      pause: async () => {
        if (++calls !== at_) return
        const work = during
        during = null
        await work?.()
      }
    })
    await session([typed('Feed the walrus.', 1), ...ran('echo gone-walrus', 'walrus', 1)])
    await index.refresh(repo)
    const file = await logFile()
    const whole = await fs.readFile(file)
    let rewritten = 0
    for (let moment = 1; moment <= 12; moment++) {
      await fs.writeFile(file, whole)
      await warm('walrus')
      during = async () => {
        rewritten++
        const head = whole.subarray(0, whole.indexOf(10) + 1)
        await fs.writeFile(`${file}.tmp`, head, { mode: 0o600 })
        await fs.rename(`${file}.tmp`, file)
      }
      calls = 0
      at_ = moment
      const answer = await search('walrus')
      if (!during) expect(answer.commands).toBeUndefined()
    }
    expect(rewritten).toBeGreaterThan(2)
  })
})

describe('the reply that is quoted', () => {
  it('is the newest one that holds a word of the query', async () => {
    const asked = 'How many retries does the printer get?'
    await session([typed(asked, 1), said('The printer gets 2 retries.', 1)])
    const later = await session([typed(asked, 5), said('The printer now gets 9 retries.', 5)])
    const answer = await ask('printer retries')
    expect(answer.prompts).toHaveLength(1)
    expect(answer.prompts![0].reply).toContain('9 retries')
    expect(answer.prompts![0].sessionId).toBe(later.sessionId)
  })

  it('is the older one when the newer holds no word of the query', async () => {
    const asked = 'How long does the label wait?'
    const first = await session([typed(asked, 1), said('It waits for the spooler 2 s.', 1)])
    await session([typed(asked, 5), said('Nine.', 5)])
    const answer = await ask('label spooler')
    expect(answer.prompts![0].reply).toContain('spooler')
    expect(answer.prompts![0].sessionId).toBe(first.sessionId)
  })

  it('is masked as it is quoted, whatever was kept', () => {
    const key = ['sk', 'ant', 'api03', 'B'.repeat(40)].join('-')
    const hit = quotePrompt(
      {
        session: { sessionId: 's', prompts: [] } as unknown as IndexedSession,
        prompt: { at: at(1), text: 'Feed it.', reply: `The walrus key is ${key} today.` },
        line: 0
      },
      'walrus'
    )
    expect(hit.reply).toContain('walrus')
    expect(findSecret(hit.reply!)).toBeNull()
  })

  it('is found again when the reply changes under the same prompt', async () => {
    const s = await session([typed('Feed it.', 1), said('With fish.', 1)])
    await index.refresh(repo)
    await warm('fish')
    await fs.writeFile(s.transcriptPath, lines([typed('Feed it.', 1), said('With squid.', 1)]))
    await index.refresh(repo)
    expect(textsOf(await search('squid'))).toEqual(['Feed it.'])
  })
})

describe('a prompt asked many times', () => {
  const asked = 'continue the walrus work'
  const filler = 'the yard and the sheds stay as they were. '.repeat(20)

  /** `askings` of one prompt, 90 to a session, the newest last; then the masks of one search. */
  async function repeated(
    askings: number,
    reply: (n: number) => string
  ): Promise<{ answer: PromptAnswer; replies: number; longest: number }> {
    let stretch = 0
    let longest = 0
    let seen = 0
    index = newIndex({
      pause: () => {
        stretch = masked.replies - seen
        seen = masked.replies
        longest = Math.max(longest, stretch)
        return new Promise((resolve) => setImmediate(resolve))
      }
    })
    for (let n = 0; n < askings; n += 90) {
      const records: Rec[] = []
      for (let k = n; k < Math.min(askings, n + 90); k++) {
        records.push(typed(asked, k), said(`asking ${k} ${reply(k)} ${filler}`, k))
      }
      await session(records)
    }
    await index.refresh(repo)
    await index.settled()
    masked.replies = 0
    seen = 0
    longest = 0
    const answer = await search('walrus work')
    longest = Math.max(longest, masked.replies - seen)
    return { answer, replies: masked.replies, longest }
  }

  it('masks one reply when the newest holds a word', async () => {
    const { answer, replies } = await repeated(120, () => 'walrus done,')
    expect(answer.prompts![0].reply).toContain('asking 119 ')
    expect(replies).toBe(1)
  })

  it('looks at the newest 200 only when none holds a word, a few at a time', async () => {
    const { answer, replies, longest } = await repeated(270, () => 'done,')
    expect(textsOf(answer)).toEqual([asked])
    expect(answer.prompts![0].reply).toBeUndefined()
    expect(replies).toBe(200)
    expect(longest).toBeLessThanOrEqual(64)
  })

  it('masks a reply that many askings share once', async () => {
    const records: Rec[] = []
    for (let k = 0; k < 50; k++)
      records.push(typed(asked, k), said(`asking same done. ${filler}`, k))
    await session(records)
    await index.refresh(repo)
    await index.settled()
    masked.replies = 0
    await search('walrus work')
    expect(masked.replies).toBe(1)
  })
})

describe('a query that reads no past session', () => {
  /** `memory_query` without the past sessions, and nothing refreshed before it. */
  async function plain(): Promise<void> {
    setPromptIndex(index)
    const handler = WIRED_TOOLS.find((t) => t.op === 'memory_query')!.handler!
    await handler({ folder: repo, query: 'walrus', prompts: false }, {
      folder: repo,
      folders: [],
      denyFolders: [],
      bridge: undefined
    } as ToolHandlerCtx)
  }

  async function held(): Promise<number> {
    await session([typed('Feed the walrus.', 1), ...ran('echo walrus', 'walrus', 1)])
    await index.refresh(repo)
    await warm('walrus')
    return pastBytes()
  }

  it('keeps what is held while nothing changed', async () => {
    const before = await held()
    await plain()
    expect(pastBytes()).toBe(before)
  })

  it('lets it go once the switch is off', async () => {
    await held()
    await setSessionDigests(repo, false)
    await plain()
    expect(pastBytes()).toBe(0)
  })

  it('lets go of prompts whose kept file is gone', async () => {
    await held()
    for (const name of await fs.readdir(indexDir())) await fs.rm(path.join(indexDir(), name))
    await plain()
    expect(promptHeld()).toBe(0)
  })
})

describe("the chapter's switch and erase", () => {
  const sub = async (name: string): Promise<string> => {
    const dir = path.join(repo, name)
    await fs.mkdir(dir, { recursive: true })
    return dir
  }

  it('gives what is refused elsewhere no place among the commands of the session folder', async () => {
    const inside = await sub('api')
    const outside = path.join(tmp, 'portal')
    await fs.mkdir(outside)
    const newer = Array.from({ length: 70 }, (_, i) =>
      ran(`echo out ${i}`, 'walrus', 2 + i, outside)
    )
    await session([...ran('echo walrus inside', 'walrus', 1, inside), ...newer.flat()])
    await index.refresh(repo)
    await index.settled()
    const asking = newIndex({
      refusal: async (source) => (source.elsewhere ? 'off' : digestRefusal(source))
    })
    const answer = await asking.search(repo, 'walrus', { build: false })
    expect(commandsOf(answer)).toEqual(['echo walrus inside'])
  })

  it('neither answers nor calls out of date what the switch cannot tell', async () => {
    const lost = await sub('lost')
    await session([
      ...ran('echo walrus here', 'walrus', 1),
      ...ran('echo walrus lost', 'walrus', 2, lost)
    ])
    await index.refresh(repo)
    await index.settled()
    const asking = newIndex({
      refusal: async (source) => (source.folder === lost ? 'unknown' : digestRefusal(source))
    })
    // Its own build first: an index that never looked calls everything out of date.
    await asking.refresh(repo)
    await asking.settled()
    const answer = await asking.search(repo, 'walrus')
    expect(commandsOf(answer)).toEqual(['echo walrus here'])
    expect(answer.promptIndex).toBeUndefined()
  })

  /** A session whose transcript is gone, so its text is only here, and one that is still there. */
  async function goneAndKept(): Promise<void> {
    const gone = await session([
      typed('Feed the gone-walrus.', 1),
      said('The gone-walrus ate.', 1),
      ...ran('echo gone-walrus', 'walrus', 1)
    ])
    await session([typed('Feed the here-walrus.', 2), ...ran('echo here-walrus', 'walrus', 2)])
    await index.refresh(repo)
    await fs.rm(gone.transcriptPath)
    sessions = sessions.filter((s) => s !== gone)
    await index.refresh(repo)
    await index.settled()
  }

  it('holds nothing of past sessions once Forget has run', async () => {
    await goneAndKept()
    await warm('walrus')
    await index.forget(repo)
    expect(pastBytes()).toBe(0)
    const answer = await search('walrus')
    expect(textsOf(answer)).toEqual(['Feed the here-walrus.'])
    expect(commandsOf(answer)).toEqual(['echo here-walrus'])
  })

  it('holds nothing of past sessions once capture off has erased them', async () => {
    await goneAndKept()
    await warm('walrus')
    await setSessionDigests(repo, false)
    await index.eraseRefused()
    expect(pastBytes()).toBe(0)
    expect(await search('walrus')).toEqual({})
  })

  it('neither answers nor holds what Forget erases while a query runs', async () => {
    let calls = 0
    let at_ = 0
    let during: (() => Promise<unknown>) | null = null
    let forgotten = 0
    for (let moment = 1; moment <= 8; moment++) {
      index = newIndex({
        pause: async () => {
          if (++calls !== at_) return new Promise((resolve) => setImmediate(resolve))
          const work = during
          during = null
          await work?.()
        }
      })
      await goneAndKept()
      calls = 0
      at_ = moment
      during = async () => {
        forgotten++
        await index.forget(repo)
      }
      const answer = await search('walrus')
      await pastBuilds()
      if (!during) {
        expect(JSON.stringify(answer)).not.toContain('gone-walrus')
        expect(pastBytes() - pastLogBytes()).toBe(0)
      }
      sessions = []
    }
    expect(forgotten).toBeGreaterThan(3)
  })
})

describe('commands read before the word index stands', () => {
  /** Some 3.4 MB of log, with the word searched for in its oldest and its newest command only. */
  async function longLog(): Promise<void> {
    const filler = Array.from({ length: 1600 }, (_, i) =>
      ran(`echo filler ${i}`, 'x '.repeat(950), 3)
    )
    await session([
      ...ran('echo oldest-walrus', 'walrus', 1),
      ...filler.flat(),
      ...ran('echo newest-walrus', 'walrus', 5)
    ])
    await index.refresh(repo)
    await index.settled()
  }

  /** Asks with time for two chunks of the log, however fast the machine is. */
  async function askShort(asking: PromptIndex, build: boolean): Promise<PromptAnswer> {
    let clock = 0
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    // The budget is 60 s: the third chunk is past it.
    scans.each = () => (clock += 40_000)
    try {
      return await asking.search(repo, 'walrus', { build })
    } finally {
      scans.each = null
      spy.mockRestore()
    }
  }

  const both = ['echo newest-walrus', 'echo oldest-walrus']

  it('leaves out the oldest, not the newest, while there is no index', async () => {
    await longLog()
    // One that never looked, so that it says what a first search of a session says.
    const asking = newIndex()
    const early = await askShort(asking, true)
    expect(commandsOf(early)).toEqual(['echo newest-walrus'])
    expect(early.promptIndex).toBe('building')
    await pastBuilds()
    await asking.settled()
    const whole = await asking.search(repo, 'walrus')
    expect(commandsOf(whole)).toEqual(both)
    expect(whole.promptIndex).toBeUndefined()
  }, 60_000)

  it('looks the newest lines up before it reads those the index has no room for', async () => {
    await longLog()
    configurePastWords({ piece: 64_000 })
    await warm('walrus')
    configurePastWords({ piece: 64_000, bytes: pastLogBytes() / 4, least: 0 })
    const early = await askShort(index, false)
    expect(pastLogBytes()).toBeGreaterThan(0)
    expect(commandsOf(early)).toEqual(['echo newest-walrus'])
    expect(early.promptIndex).toBe('unavailable')
    await pastBuilds()
    expect(commandsOf(await index.search(repo, 'walrus', { build: false }))).toEqual(both)
  }, 60_000)

  it('looks the newest pieces up first, so that out of time the oldest are left out', async () => {
    await longLog()
    await warm('walrus')
    let clock = 0
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    // The budget is 60 s: a second piece is the last there is time for.
    lookUps.each = () => (clock += 40_000)
    try {
      expect(commandsOf(await search('walrus'))).toEqual(['echo newest-walrus'])
    } finally {
      lookUps.each = null
      spy.mockRestore()
    }
    expect(commandsOf(await search('walrus'))).toEqual(both)
  }, 60_000)

  /**
   * Asks with 100 ms for commands. The reading is past them after two chunks, and `over` ms more
   * than them have passed by the time the first command found is put into the answer.
   */
  async function askSlowToAnswer(over: number): Promise<PromptAnswer> {
    const asking = newIndex({ commandBudgetMs: 100 })
    let clock = 0
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    scans.each = () => (clock += 60)
    masked.command = () => {
      masked.command = null
      vi.advanceTimersByTime(100 + over)
    }
    try {
      return await asking.search(repo, 'walrus', { build: false })
    } finally {
      masked.command = null
      scans.each = null
      vi.useRealTimers()
      spy.mockRestore()
    }
  }

  it('answers what it found in time, though putting it together ran over', async () => {
    await longLog()
    const answer = await askSlowToAnswer(400)
    expect(commandsOf(answer)).toEqual(['echo newest-walrus'])
    expect(answer.promptIndex).toBe('unavailable')
  }, 60_000)

  it('gives the commands up once waiting for them would cost the whole answer', async () => {
    await longLog()
    const answer = await askSlowToAnswer(800)
    expect(answer.commands).toBeUndefined()
    expect(answer.promptIndex).toBe('unavailable')
  }, 60_000)

  it('gives a read up in time for memory_query, however long the prompts took', async () => {
    await session([
      typed('Feed the walrus.', 1),
      said('The walrus ate.', 1),
      ...ran('echo walrus', 'walrus', 1)
    ])
    await index.refresh(repo)
    await index.settled()
    let comeBack!: (found: CommandSearch) => void
    const read = new Promise<CommandSearch>((resolve) => (comeBack = resolve))
    let asked!: () => void
    const reading = new Promise<void>((resolve) => (asked = resolve))
    // With the budgets of the app.
    const asking = newIndex({ commandBudgetMs: undefined })
    let clock = 0
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    logReads.stuck = () => {
      asked()
      return read
    }
    try {
      // The prompts take 1.4 s: longer than the commands have to be read in.
      const answer = asking.search(repo, 'walrus', {
        build: false,
        denied: () => {
          if (!clock) vi.advanceTimersByTime((clock = 1_400))
          return false
        }
      })
      await reading
      // memory_query waits 2 s for past sessions: the read is given up with 300 ms of them left,
      // for what is still to be done with the prompts. Then it comes back.
      vi.advanceTimersByTime(300)
      const hit = { sessionId: 's', at: at(1), command: 'echo too late', output: '', failed: false }
      comeBack({ commands: [hit], stale: false, incomplete: false })
      const out = await answer
      expect(textsOf(out)).toEqual(['Feed the walrus.'])
      expect(out.commands).toBeUndefined()
      expect(out.promptIndex).toBe('unavailable')
    } finally {
      logReads.stuck = null
      vi.useRealTimers()
      spy.mockRestore()
    }
  })

  it('keeps the later of two at the same time first, read or looked up', async () => {
    const later = ['echo walrus c', 'echo walrus b', 'echo walrus a']
    await session(['a', 'b', 'c'].flatMap((name) => ran(`echo walrus ${name}`, 'walrus', 1)))
    await index.refresh(repo)
    await index.settled()
    configurePastWords({ ceiling: 0 })
    expect(commandsOf(await search('walrus'))).toEqual(later)
    configurePastWords()
    await warm('walrus')
    expect(commandsOf(await search('walrus'))).toEqual(later)
    await session(ran('echo walrus d', 'walrus', 1))
    expect(commandsOf(await ask('walrus'))).toEqual(['echo walrus d', ...later.slice(0, 2)])
  })
})
