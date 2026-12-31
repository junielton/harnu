/**
 * The prompts typed in a repository's past sessions, searched by `memory_query`: what is indexed,
 * masked how, switched off by what, for which repository, and kept equal to a fresh build. Invented
 * transcripts under a tmp dir, real git repositories, the real digest switch.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { mkRealTmp } from './helpers/tmp'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir },
  BrowserWindow: { getAllWindows: (): never[] => [] },
  ipcMain: { handle: (): void => {} }
}))

import {
  createPromptIndex,
  setPromptIndex,
  type PromptAnswer,
  type PromptIndex,
  type PromptIndexDeps,
  type PromptSession
} from '../src/main/mcp/prompt-index'
import { queryMemory } from '../src/main/mcp/memory-store'
import { configurePageCache } from '../src/main/mcp/memory-page-cache'
import { MCP_TOOLS } from '../src/main/mcp/tool-catalog'
import { WIRED_TOOLS, type ToolHandlerCtx } from '../src/main/mcp/tool-handlers'
import { PROMPT_INDEX_SCHEMA, PROMPT_MAX_CHARS } from '../src/main/mcp/prompt-index-core'
import { findSecret } from '../src/main/mcp/secret-patterns'
import {
  digestRefusal,
  sessionDigestsStamp,
  setSessionDigests,
  SESSION_DIGESTS_FILE
} from '../src/main/session-digests'
import { useFakeHome } from './helpers/fake-home'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

useFakeHome()

const T0 = Date.parse('2026-12-20T10:00:00.000Z')
/** The time of the `n`th minute after {@link T0}. */
const at = (n: number): string => new Date(T0 + n * 60_000).toISOString()

let tmp: string
let repo: string
let clock: number
let sessions: PromptSession[]
let index: PromptIndex
let made: PromptIndex[]
let uuid = 0

const git = (cwd: string, ...args: string[]): void => {
  execFileSync(
    'git',
    ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args],
    { stdio: 'ignore' }
  )
}

async function makeRepo(name: string): Promise<string> {
  const dir = path.join(tmp, name)
  await fs.mkdir(dir, { recursive: true })
  git(dir, 'init', '-q')
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'first')
  return dir
}

function addWorktree(main: string, name: string): string {
  const dir = path.join(main, '.claude', 'worktrees', name)
  git(main, 'worktree', 'add', '-q', '-b', name, dir)
  return dir
}

function newIndex(dir: string, over: Partial<PromptIndexDeps> = {}): PromptIndex {
  const out = createPromptIndex({
    dir: () => dir,
    sessions: async () => sessions,
    refusal: digestRefusal,
    switchStamp: sessionDigestsStamp,
    now: () => clock,
    ...over
  })
  made.push(out)
  return out
}

const indexDir = (): string => path.join(userData.dir, 'prompt-index')

beforeEach(async () => {
  tmp = mkRealTmp('prompt-index-')
  userData.dir = path.join(tmp, 'userData')
  await fs.mkdir(userData.dir, { recursive: true })
  clock = T0 + 24 * 3_600_000
  sessions = []
  made = []
  repo = await makeRepo('example-web')
  index = newIndex(indexDir())
})

afterEach(async () => {
  for (const each of made) {
    each.close()
    await each.settled()
  }
  setPromptIndex(null)
  await fs.rm(tmp, { recursive: true, force: true })
})

// ---- Invented transcripts -----------------------------------------------------

type Rec = Record<string, unknown>

const record = (over: Rec): Rec => ({ uuid: `u-${++uuid}`, ...over })

const typed = (text: string, minute = 1, over: Rec = {}): Rec =>
  record({
    type: 'user',
    timestamp: at(minute),
    message: { role: 'user', content: text },
    origin: { kind: 'human' },
    turnOrigin: 'human',
    ...over
  })

const said = (text: string, minute = 2): Rec =>
  record({
    type: 'assistant',
    timestamp: at(minute),
    message: { id: `m-${uuid}`, role: 'assistant', content: [{ type: 'text', text }] }
  })

const lines = (records: Rec[]): string => records.map((r) => `${JSON.stringify(r)}\n`).join('')

let nextSession = 0
const sessionId = (): string =>
  `${(++nextSession).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`

async function session(
  folder: string,
  records: Rec[],
  slug = 'slug',
  id = sessionId()
): Promise<PromptSession> {
  const transcriptPath = path.join(tmp, 'projects', slug, `${id}.jsonl`)
  await fs.mkdir(path.dirname(transcriptPath), { recursive: true })
  await fs.writeFile(transcriptPath, lines(records))
  const out = { sessionId: id, transcriptPath, folder }
  sessions.push(out)
  return out
}

const append = (s: PromptSession, records: Rec[]): Promise<void> =>
  fs.appendFile(s.transcriptPath, lines(records))

/** Build the repository's index, then ask it. */
async function ask(query: string, checkout: string = repo): Promise<PromptAnswer> {
  await index.refresh(checkout)
  return index.search(checkout, query, { build: false })
}

const found = async (query: string, checkout: string = repo): Promise<string[]> =>
  ((await ask(query, checkout)).prompts ?? []).map((p) => p.sessionId)

/** Every index file, as one string. */
async function onDisk(dir: string = indexDir()): Promise<string> {
  const names = (await fs.readdir(dir).catch((): string[] => [])).filter((n) =>
    n.endsWith('.jsonl')
  )
  const texts = await Promise.all(
    names.sort().map((name) => fs.readFile(path.join(dir, name), 'utf8'))
  )
  return texts.join('')
}

/** What a build from nothing writes. */
async function freshBuild(checkout: string = repo): Promise<string> {
  const dir = path.join(tmp, `fresh-${++uuid}`)
  await newIndex(dir).refresh(checkout)
  return onDisk(dir)
}

// ---- AC-P1 ----------------------------------------------------------------------

describe('AC-P1 — what was asked in a past session is found', () => {
  it('finds a prompt from the middle of a long session, and one from a session with no digest', async () => {
    const long = await session(repo, [
      typed('Start by reading the billing module.', 1),
      said('Done.', 2),
      typed('Now make the invoice export skip cancelled orders.', 3),
      said('Done.', 4),
      typed('And update the changelog.', 5)
    ])
    const short = await session(repo, [typed('Why is the footer flickering on scroll?', 7)])

    const middle = await ask(
      'which session asked about the cancelled orders in the invoice export?'
    )
    expect(middle.prompts).toHaveLength(1)
    const [hit] = middle.prompts!
    expect(hit.sessionId).toBe(long.sessionId)
    expect(hit.at).toBe(at(3))
    expect(hit.text).toBe('Now make the invoice export skip cancelled orders.')
    // "session" and "asked" are about asking: not counted, so not named as missing.
    expect(hit.missing).toBeUndefined()
    expect(middle.promptIndex).toBeUndefined()

    const one = await ask('footer flickering')
    expect(one.prompts).toMatchObject([{ sessionId: short.sessionId, at: at(7) }])
  })

  it('finds Portuguese with and without accents', async () => {
    const s = await session(repo, [typed('A paginação do relatório está lenta, investigue.', 2)])
    for (const query of [
      'paginação do relatório',
      'PAGINACAO RELATORIO',
      'por que a paginacao esta lenta'
    ]) {
      expect(await found(query), query).toEqual([s.sessionId])
    }
  })

  it('gives at most five, one per session, best first, and names the missing words', async () => {
    const best = await session(repo, [typed('Ship the login rate limit today.', 1)])
    const twice = await session(repo, [
      typed('The login page needs a new title.', 2),
      typed('Add a rate limit to the login endpoint.', 3)
    ])
    for (let i = 0; i < 6; i++)
      await session(repo, [typed(`Login copy change number ${i}.`, 4 + i)])

    const prompts = (await ask('login rate limit')).prompts!
    // The six holding one word of the three are not answered, though places are left.
    expect(prompts.map((p) => p.sessionId).sort()).toEqual([best.sessionId, twice.sessionId].sort())
    expect(prompts[0].missing).toBeUndefined()
    expect(prompts.find((p) => p.sessionId === twice.sessionId)!.at).toBe(at(3))

    const one = (await ask('login')).prompts!
    expect(one).toHaveLength(5)
    expect(new Set(one.map((p) => p.sessionId)).size).toBe(5)

    const lacking = (await ask('login copy umbrella')).prompts!
    expect(lacking[0].missing).toEqual(['umbrella'])
  })

  it('quotes at most 240 characters around the best line', async () => {
    const filler = 'lorem ipsum dolor sit amet '.repeat(40)
    await session(repo, [
      typed(`${filler}\nplease rotate the signing certificate\n${filler}`, 1),
      typed(`${filler}the quarterly archive${filler}`, 2)
    ])
    const line = (await ask('rotate signing certificate')).prompts![0]
    expect(line.text).toContain('rotate the signing certificate')
    expect([...line.text].length).toBeLessThanOrEqual(240)

    const window = (await ask('quarterly archive')).prompts![0]
    expect(window.text).toContain('quarterly archive')
    expect([...window.text].length).toBeLessThanOrEqual(240)
  })

  it('keeps the newest 200 prompts of a session, each cut at 16,000 characters', async () => {
    const many = Array.from({ length: 205 }, (_, i) => typed(`prompt word${i}x`, i))
    await session(repo, [...many, typed(`${'a '.repeat(8_500)}tailword`, 300)])
    expect(await found('word0x')).toEqual([])
    expect(await found('word5x')).toEqual([])
    expect(await found('word6x')).toHaveLength(1)
    expect(await found('tailword')).toEqual([])
    const stored = JSON.parse((await onDisk()).split('\n')[1]) as { prompts: { text: string }[] }
    expect(stored.prompts).toHaveLength(200)
    expect(Math.max(...stored.prompts.map((p) => [...p.text].length))).toBeLessThanOrEqual(16_000)
  })

  it('is absent when nothing matches', async () => {
    await session(repo, [typed('Rename the settings tab.', 1)])
    const answer = await ask('kubernetes')
    expect(answer).toEqual({})
  })
})

// ---- Which prompts are answered ------------------------------------------------

describe('only a prompt close to the query is answered', () => {
  it('lacks at most half of the words that count', async () => {
    const all = await session(repo, [typed('cache route worker queue', 1)])
    const half = await session(repo, [typed('cache route only', 2)])
    await session(repo, [typed('cache alone', 3)])
    // Four words: at least two. The common ones do not count.
    expect(await found('why is the cache route worker queue')).toEqual([
      all.sessionId,
      half.sessionId
    ])
    // Five words: at least three.
    expect(await found('cache route worker queue branch')).toEqual([all.sessionId])
  })

  it('or holds the query as written, and leaves no field when none does either', async () => {
    const inside = await session(repo, [typed('the reporting page', 1)])
    await session(repo, [typed('cache alone', 2)])
    expect(await found('port')).toEqual([inside.sessionId])
    expect(await ask('cache route worker session')).toEqual({})
  })
})

describe('the same text is answered once', () => {
  /** A moment apart, so two files have two creation times. */
  const later = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 40))
  /** An id that sorts before every other, so no order of ids can pass for the order of age. */
  const FIRST_ID = '00000000-0000-4000-8000-000000000000'

  it('from the session a fork was made of, and from the fork once that one is gone', async () => {
    const copied = [typed('rotate the walrus certificate', 1), said('ok', 2)]
    const parent = await session(repo, copied)
    await later()
    // A fork copies its parent's records as they are, then goes on.
    const own = typed('renew the walrus certificate', 9)
    const fork = await session(repo, [...copied, own], 'slug', FIRST_ID)

    const both = (await ask('walrus certificate')).prompts!
    expect(both.map((p) => [p.sessionId, p.text])).toEqual(
      expect.arrayContaining([
        [parent.sessionId, 'rotate the walrus certificate'],
        [fork.sessionId, 'renew the walrus certificate']
      ])
    )
    expect(both).toHaveLength(2)
    expect(await found('rotate the walrus certificate')).toEqual([parent.sessionId, fork.sessionId])

    await fs.rm(parent.transcriptPath)
    const answer = await index.search(repo, 'rotate walrus certificate', { build: false })
    expect(answer.prompts).toMatchObject([
      { sessionId: fork.sessionId, text: 'rotate the walrus certificate' }
    ])
  })

  it('from the session that began first, whenever each typed it', async () => {
    const young = await session(
      repo,
      [typed('rotate the walrus certificate', 20)],
      'slug',
      FIRST_ID
    )
    const old = await session(repo, [
      typed('something else', 5),
      typed('rotate the walrus certificate', 50)
    ])
    expect(await found('rotate walrus certificate')).toEqual([old.sessionId])
    expect(young.sessionId).toBe(FIRST_ID)
    expect(await onDisk()).toBe(await freshBuild())
  })
})

// ---- AC-P2 ----------------------------------------------------------------------

/** Invented credentials, put together here so that no file holds one. */
const body = (n: number, seed = 'Zq7'): string =>
  seed.repeat(Math.ceil(n / seed.length)).slice(0, n)

const SECRETS: Record<string, { text: string; secret: string }> = (() => {
  const prefixed = (prefix: string, n: number): { text: string; secret: string } => {
    const value = prefix + body(n)
    return { text: value, secret: value }
  }
  const key = body(48, 'Kv9x')
  const password = body(18, 'Pw4y')
  const bearer = body(32, 'Br2t')
  const assigned = body(20, 'As8d')
  return {
    'private-key-block': {
      text: ['-----BEGIN ', 'PRIVATE KEY-----\n', key, '\n-----END ', 'PRIVATE KEY-----'].join(''),
      secret: key
    },
    'anthropic-key': prefixed(['sk', 'ant', ''].join('-'), 24),
    'openai-project-key': prefixed(['sk', 'proj', ''].join('-'), 24),
    'openai-key': prefixed(['sk', ''].join('-'), 24),
    'stripe-key': prefixed(['sk', 'live', ''].join('_'), 24),
    'aws-access-key-id': {
      text: 'AK' + 'IA' + body(16, 'Q7W'),
      secret: 'AK' + 'IA' + body(16, 'Q7W')
    },
    'github-fine-grained-token': prefixed(['github', 'pat', ''].join('_'), 30),
    'github-token': prefixed('gh' + 'p_', 36),
    'gitlab-token': prefixed('glp' + 'at-', 24),
    'npm-token': prefixed('np' + 'm_', 36),
    'pypi-token': prefixed('py' + 'pi-', 60),
    'slack-token': prefixed('xo' + 'xb-', 24),
    'google-api-key': prefixed('AI' + 'za', 35),
    jwt: {
      text: ['ey' + 'J' + body(20, 'Hd1'), body(24, 'Pl2'), body(24, 'Sg3')].join('.'),
      secret: body(24, 'Sg3')
    },
    'bearer-token': { text: `${'Bear' + 'er'} ${bearer}`, secret: bearer },
    'telegram-bot-token': prefixed(['12345', '6789:AA'].join(''), 33),
    'sendgrid-key': prefixed(['SG', body(22), ''].join('.'), 43),
    'huggingface-token': prefixed(['hf', ''].join('_'), 34),
    'slack-webhook': {
      text: ['https://hooks.slack', '.com/services/T00000000/B00000000/', key].join(''),
      secret: key
    },
    'discord-webhook': {
      text: ['https://discord', '.com/api/webhooks/123456789012345678/', key].join(''),
      secret: key
    },
    'stripe-webhook-secret': prefixed(['wh', 'sec_'].join(''), 32),
    'google-oauth-secret': prefixed(['GOC', 'SPX-'].join(''), 28),
    'google-access-token': prefixed(['ya', '29.'].join(''), 60),
    'azure-account-key': { text: ['Account', 'Key=', key].join(''), secret: key },
    'url-password': {
      text: ['https://deploy:', password, '@db.example.invalid/app'].join(''),
      secret: password
    },
    'credential-assignment': { text: `${'pass' + 'word'}=${assigned}`, secret: assigned },
    'credential-default': {
      text: `apiKey = process.env.API_KEY || '${assigned}'`,
      secret: assigned
    },
    'harnu-scoped-bearer': {
      text: ['scp', `_${body(24)}.${'0123456789abcdef'.repeat(2)}`].join(''),
      secret: '0123456789abcdef'.repeat(2)
    }
  }
})()

describe('AC-P2 — secrets are masked before anything is kept', () => {
  it('covers every kind the patterns know', async () => {
    const source = await fs.readFile(
      path.join(__dirname, '../src/main/mcp/secret-patterns.ts'),
      'utf8'
    )
    const kinds = [...source.matchAll(/regexPattern\(\s*'([a-z-]+)'/g)].map((m) => m[1])
    const scanners = [...source.matchAll(/kind: '([a-z-]+)'/g)].map((m) => m[1])
    expect(Object.keys(SECRETS).sort()).toEqual([...new Set([...kinds, ...scanners])].sort())
  })

  it('keeps no sample at the start, across the 2,000 cut or in the last line', async () => {
    const pad = (n: number): string => 'note '.repeat(400).slice(0, n)
    let minute = 0
    for (const [kind, { text, secret }] of Object.entries(SECRETS)) {
      const marker = kind.replace(/-/g, '')
      // The cut falls inside the value: a cut before the mask would keep its first half.
      const before = 2_000 - text.indexOf(secret) - Math.floor(secret.length / 2)
      await session(repo, [
        typed(`${text}\nstartcase ${marker}`, ++minute),
        typed(
          `cutcase ${marker}\n${pad(before - `cutcase ${marker}\n `.length)} ${text} end`,
          ++minute
        ),
        typed(`lastcase ${marker}\nmore words\n${text}`, ++minute)
      ])
      expect(findSecret(text), kind).toBe(kind)
    }
    await index.refresh(repo)
    const file = await onDisk()
    expect(file).toContain('[redacted:')
    for (const [kind, { secret }] of Object.entries(SECRETS)) {
      // Half of it is already too much.
      expect(file.includes(secret.slice(0, Math.floor(secret.length / 2))), kind).toBe(false)
      // Nor a few characters short of half: a cut ends with a mark that takes one of them.
      expect(file.includes(secret.slice(0, Math.floor(secret.length / 2) - 3)), kind).toBe(false)
    }
    expect(findSecret(file)).toBeNull()
    for (const kind of Object.keys(SECRETS)) {
      const marker = kind.replace(/-/g, '')
      for (const where of ['startcase', 'cutcase', 'lastcase']) {
        const answer = await index.search(repo, `${where} ${marker}`, { build: false })
        const text = JSON.stringify(answer)
        expect(answer.prompts?.length, `${where} ${kind}`).toBeGreaterThan(0)
        expect(findSecret(text.replace(/\\n/g, '\n')), `${where} ${kind}`).toBeNull()
        const { secret } = SECRETS[kind]
        expect(text.includes(secret.slice(0, Math.floor(secret.length / 2)))).toBe(false)
      }
    }
  })

  it('masks what only the prompts’ own mask knows, on disk too and before the cut', async () => {
    const value = ['Zq9', 'xLm2Ra7vT4bN8kW3'].join('')
    const pad = 'zebra '.repeat(400).slice(0, PROMPT_MAX_CHARS - 'DB_PASS='.length - 6)
    await session(repo, [typed(`walrus DB_PASS=${value}`, 1), typed(`${pad}DB_PASS=${value}`, 2)])
    const text = (await ask('walrus')).prompts![0].text
    expect(text).toBe('walrus DB_PASS=[redacted:credential]')
    expect(await onDisk()).not.toContain(value.slice(0, 5))
  })

  it('writes the file 0600, in the settings folder and never under .harnu', async () => {
    await session(repo, [typed('Please tidy the readme.', 1)])
    await index.refresh(repo)
    const names = await fs.readdir(indexDir())
    expect(names).toHaveLength(1)
    if (process.platform !== 'win32') {
      expect((await fs.stat(path.join(indexDir(), names[0]))).mode & 0o777).toBe(0o600)
    }
    await expect(fs.stat(path.join(repo, '.harnu'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

// ---- AC-P3 ----------------------------------------------------------------------

const wrapped = (tag: string, text: string): string => `<${tag}>${text}</${tag}>`

const BY_A_PROGRAM: Record<string, Rec> = {
  'a tool result': typed('', 1, {
    origin: undefined,
    turnOrigin: undefined,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 't1', content: 'zebra from a tool' }]
    }
  }),
  'a sidechain': typed('zebra in a sidechain', 1, { isSidechain: true }),
  'a meta record': typed('zebra meta', 1, { isMeta: true }),
  'a compaction summary': typed('zebra summary', 1, { isCompactSummary: true }),
  'a slash command': typed(`${wrapped('command-name', '/zebra')} zebra`, 1),
  'a command message': typed(wrapped('command-message', 'zebra'), 1),
  'a command caveat': typed(wrapped('local-command-caveat', 'zebra'), 1),
  'a command output': typed(wrapped('local-command-stdout', 'zebra'), 1),
  'a shell line': typed(wrapped('bash-input', 'zebra'), 1),
  'a shell output': typed(wrapped('bash-stdout', 'zebra'), 1),
  'an interruption': typed('[Request interrupted by user] zebra', 1),
  'another session': typed('Another Claude session sent a message: zebra', 1),
  'a teammate': typed(wrapped('teammate-message', 'zebra'), 1),
  'a notification': typed(wrapped('task-notification', 'zebra'), 1, {
    origin: { kind: 'task-notification' }
  }),
  'a turn Harnu injected': typed('[harnu-comment] zebra', 1),
  'a scheduled turn': typed('zebra on a schedule', 1, {
    origin: undefined,
    turnOrigin: 'scheduled'
  }),
  'a program prompt': typed('zebra from a program', 1, { origin: undefined, turnOrigin: 'sdk' }),
  'a paste': typed('<pasted_content id="1">zebra pasted</pasted_content id="1">', 1),
  'a queued notice': record({
    type: 'attachment',
    timestamp: at(1),
    attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: 'zebra queued' }
  }),
  'an assistant reply': said('zebra said by the assistant', 1)
}

describe('AC-P3 — nothing a program wrote is indexed', () => {
  for (const [name, entry] of Object.entries(BY_A_PROGRAM)) {
    it(name, async () => {
      await session(repo, [entry])
      expect((await ask('zebra')).prompts).toBeUndefined()
      expect(await onDisk()).not.toContain('zebra')
    })
  }

  it('skips a prompt whose mask runs over a paste, so pasted text never reads as typed', async () => {
    const line = (word: string): string => ['-----', word, ' PRIVATE', ' KEY-----'].join('')
    await session(repo, [
      typed(
        `look\n${line('BEGIN')}\n<pasted_content id="a1">\n${line('END')}\nkumquat from the page\n</pasted_content id="a1">`,
        1
      )
    ])
    expect((await ask('kumquat')).prompts).toBeUndefined()
    expect(await onDisk()).not.toContain('kumquat')
  })

  it('indexes what a person typed around a paste, and a message queued mid-turn', async () => {
    await session(repo, [
      typed('walrus before <pasted_content id="1">zebra pasted</pasted_content id="1"> after', 1),
      record({
        type: 'attachment',
        timestamp: at(2),
        attachment: {
          type: 'queued_command',
          commandMode: 'prompt',
          origin: { kind: 'human' },
          prompt: 'narwhal queued by hand'
        }
      })
    ])
    expect(await found('walrus')).toHaveLength(1)
    expect(await found('narwhal')).toHaveLength(1)
    expect(await onDisk()).not.toContain('zebra')
  })
})

// ---- AC-P4 ----------------------------------------------------------------------

describe('AC-P4 — the digest switch decides', () => {
  it('indexes nothing of a folder that is off', async () => {
    await setSessionDigests(repo, false)
    await session(repo, [typed('walrus while off', 1)])
    expect((await ask('walrus')).prompts).toBeUndefined()
    expect(await onDisk()).not.toContain('walrus')
  })

  it('is off for one worktree of two', async () => {
    const one = addWorktree(repo, 'one')
    const two = addWorktree(repo, 'two')
    await setSessionDigests(one, false)
    await session(one, [typed('walrus in one', 1)])
    const kept = await session(two, [typed('walrus in two', 2)])
    expect(await found('walrus')).toEqual([kept.sessionId])
    expect(await onDisk()).not.toContain('walrus in one')
  })

  it('answers nothing from the moment it goes off, and drops the entries at the next look', async () => {
    await session(repo, [typed('walrus indexed before', 1)])
    expect(await found('walrus')).toHaveLength(1)
    expect(await onDisk()).toContain('walrus')

    await setSessionDigests(repo, false)
    // No build in between.
    expect((await index.search(repo, 'walrus', { build: false })).prompts).toBeUndefined()
    await index.refresh(repo)
    expect(await onDisk()).not.toContain('walrus')
  })

  it('drops them when a query finds them there, without waiting for another edge', async () => {
    await session(repo, [typed('walrus indexed before', 1)])
    await index.refresh(repo)
    await setSessionDigests(repo, false)
    await index.search(repo, 'walrus', { build: true })
    await index.settled()
    expect(await onDisk()).not.toContain('walrus')
  })

  it('leaves a session with no activity since it came back on, and takes an active one whole', async () => {
    const quiet = await session(repo, [typed('walrus from before', 1), said('ok', 2)])
    const active = await session(repo, [typed('narwhal from before', 1), said('ok', 2)])
    expect(await found('walrus')).toEqual([quiet.sessionId])

    await setSessionDigests(repo, false)
    await index.refresh(repo)
    await setSessionDigests(repo, true, Date.parse(at(10)))
    expect(await found('walrus')).toEqual([])
    expect(await found('narwhal')).toEqual([])

    // A line the CLI writes later is no activity.
    await append(active, [record({ type: 'system', timestamp: at(20), subtype: 'note' })])
    expect(await found('narwhal')).toEqual([])
    await append(active, [typed('and again after', 30)])
    expect(await found('narwhal')).toEqual([active.sessionId])
    expect(await found('walrus')).toEqual([])
    expect(await onDisk()).not.toContain('walrus')
    expect(await onDisk()).toBe(await freshBuild())
  })

  it('does not keep an answer the switch gave before it changed', async () => {
    let off = false
    let stamp = 'on'
    let hold: Promise<void> | null = null
    let asked = (): void => {}
    index = newIndex(indexDir(), {
      switchStamp: async () => stamp,
      refusal: async () => {
        const answer = off ? 'off' : null
        const held = hold
        hold = null
        if (held) {
          asked()
          await held
        }
        return answer
      }
    })
    await session(repo, [typed('walrus indexed before', 1)])
    await index.refresh(repo)

    // A build has asked and waits for its answer when the switch goes off and a search asks too.
    let release = (): void => {}
    hold = new Promise((resolve) => (release = resolve))
    const reached = new Promise<void>((resolve) => (asked = resolve))
    stamp = 'on again'
    const building = index.refresh(repo)
    await reached
    off = true
    stamp = 'off'
    expect((await index.search(repo, 'walrus', { build: false })).prompts).toBeUndefined()
    release()
    await building

    expect((await index.search(repo, 'walrus', { build: false })).prompts).toBeUndefined()
  })

  it('stops everything when the switch file cannot be read', async () => {
    await session(repo, [typed('walrus indexed before', 1)])
    await index.refresh(repo)
    await fs.writeFile(path.join(userData.dir, SESSION_DIGESTS_FILE), '{ not json')
    expect(await index.search(repo, 'walrus', { build: false })).toEqual({
      promptIndex: 'unavailable'
    })

    const other = path.join(tmp, 'unread')
    await newIndex(other).refresh(repo)
    expect(await onDisk(other)).toBe('')
  })
})

describe('the switch file made unreadable', () => {
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'answers nothing, though its bytes and its time of change are the same',
    async () => {
      await setSessionDigests(path.join(tmp, 'elsewhere'), false)
      await session(repo, [typed('walrus indexed before', 1)])
      expect(await found('walrus')).toHaveLength(1)
      await new Promise((resolve) => setTimeout(resolve, 40))
      const file = path.join(userData.dir, SESSION_DIGESTS_FILE)
      await fs.chmod(file, 0o000)
      try {
        expect(await index.search(repo, 'walrus', { build: false })).toEqual({
          promptIndex: 'unavailable'
        })
      } finally {
        await fs.chmod(file, 0o600)
      }
    }
  )
})

describe('words about asking', () => {
  const budget = 'where did the walrus budget go'
  const button = 'o botão de salvar sumiu da tela de clientes, conserta'

  beforeEach(async () => {
    await session(repo, [typed(budget, 1), typed(button, 2)])
  })

  it('do not count, so asking about a subject finds it', async () => {
    for (const [query, text] of [
      ['what did I ask about the walrus budget last week', budget],
      ['em qual sessão pedi para arrumar o botão de salvar', button]
    ]) {
      const hits = (await ask(query)).prompts ?? []
      expect(hits.map((hit) => hit.text)).toEqual([text])
      // Neither counted nor named as missing.
      expect(hits[0].missing ?? []).toEqual(query.includes('sessão') ? ['arrumar'] : [])
    }
  })

  it('count when the query has no other word that counts', async () => {
    await session(repo, [typed('plan the work for last week', 3)], 'slug', 'sess-week')
    expect(await found('what did I ask last week')).toEqual(['sess-week'])
  })
})

// ---- AC-P5 ----------------------------------------------------------------------

describe('AC-P5 — one repository only', () => {
  it('keeps two repositories, a worktree, a removed worktree and a bot home apart', async () => {
    const other = await makeRepo('api-gateway')
    const tree = addWorktree(repo, 'card-one')
    const removed = addWorktree(repo, 'card-gone')
    const bot = path.join(repo, '.harnu', 'bots', 'sweeper')
    await fs.mkdir(bot, { recursive: true })

    const main = await session(repo, [typed('walrus in the main checkout', 1)])
    const inTree = await session(tree, [typed('walrus in a worktree', 2)])
    const gone = await session(removed, [typed('walrus in a removed worktree', 3)])
    await session(bot, [typed('walrus of a bot', 4)])
    const elsewhere = await session(other, [typed('walrus in the other repository', 5)])
    git(repo, 'worktree', 'remove', '--force', removed)

    expect((await found('walrus')).sort()).toEqual(
      [main.sessionId, inTree.sessionId, gone.sessionId].sort()
    )
    expect(await found('walrus', other)).toEqual([elsewhere.sessionId])
    expect(await onDisk()).not.toContain('of a bot')
  })

  it('builds every repository in one pass, and keeps one a listing misses', async () => {
    const other = await makeRepo('api-gateway')
    await session(repo, [typed('walrus here', 1)])
    const there = await session(other, [typed('walrus there', 2)])
    await index.refresh()
    expect((await fs.readdir(indexDir())).length).toBe(2)
    sessions = sessions.filter((s) => s !== there)
    await index.refresh()
    expect((await fs.readdir(indexDir())).length).toBe(2)
    expect(await onDisk()).toContain('walrus there')
  })

  it('answers nothing of a folder blocked for agents', async () => {
    const tree = addWorktree(repo, 'card-one')
    const main = await session(repo, [typed('walrus in the main checkout', 1)])
    await session(tree, [typed('walrus in a blocked worktree', 2)])
    await index.refresh(repo)
    const answer = await index.search(repo, 'walrus', {
      build: false,
      denied: (folder) => folder === tree
    })
    expect(answer.prompts!.map((p) => p.sessionId)).toEqual([main.sessionId])
  })
})

// ---- AC-P6 ----------------------------------------------------------------------

describe('AC-P6 — the index ends equal to a fresh build', () => {
  let first: PromptSession
  let second: PromptSession

  beforeEach(async () => {
    first = await session(repo, [typed('walrus one', 1), said('ok', 2)])
    second = await session(repo, [typed('narwhal one', 3), said('ok', 4)])
    await index.refresh(repo)
  })

  const equalsFresh = async (): Promise<void> => {
    await index.refresh(repo)
    expect(await onDisk()).toBe(await freshBuild())
  }

  it('after a transcript is deleted', async () => {
    await fs.rm(second.transcriptPath)
    // Before any build and after one: what was typed outlives the transcript.
    expect((await index.search(repo, 'narwhal', { build: false })).prompts).toHaveLength(1)
    await index.refresh(repo)
    expect((await index.search(repo, 'narwhal', { build: false })).prompts).toHaveLength(1)
    expect(await onDisk()).toContain('narwhal one')
  })

  it('after a transcript grows, reading only what is new', async () => {
    await append(first, [typed('walrus two', 5)])
    await equalsFresh()
    expect(await onDisk()).toContain('walrus two')
  })

  it('after a transcript is shortened or rewritten, keeping what it no longer holds', async () => {
    await fs.writeFile(first.transcriptPath, lines([typed('ibex', 6)]))
    await index.refresh(repo)
    expect(await onDisk()).toContain('walrus one')
    expect(await onDisk()).toContain('ibex')

    await fs.writeFile(
      first.transcriptPath,
      lines([typed('ibex rewritten and much longer than it was before', 7), typed('ibex again', 8)])
    )
    await index.refresh(repo)
    for (const text of ['walrus one', '"ibex"', 'much longer', 'ibex again']) {
      expect(await onDisk()).toContain(text)
    }
  })

  it('with a half-written last line, and once it is whole', async () => {
    const whole = JSON.stringify(typed('walrus halfway', 9))
    await fs.appendFile(first.transcriptPath, whole.slice(0, 40))
    await equalsFresh()
    expect(await onDisk()).not.toContain('halfway')
    await fs.appendFile(first.transcriptPath, `${whole.slice(40)}\n`)
    await equalsFresh()
    expect(await onDisk()).toContain('halfway')
  })

  it('from a broken index file, and from one of an old schema', async () => {
    const [name] = await fs.readdir(indexDir())
    const file = path.join(indexDir(), name)
    await fs.writeFile(file, 'not json at all')
    expect((await index.search(repo, 'walrus', { build: false })).promptIndex).toBe('unavailable')
    await equalsFresh()

    const text = await fs.readFile(file, 'utf8')
    await fs.writeFile(
      file,
      text.replace(/"schema":\d+/, '"schema":0').replace('walrus one', 'walrus stale')
    )
    await equalsFresh()
    expect(await onDisk()).not.toContain('stale')
  })

  it('after two builds asked at once', async () => {
    await append(first, [typed('walrus two', 5)])
    await Promise.all([index.refresh(repo), index.refresh(repo), index.refresh()])
    expect(await onDisk()).toBe(await freshBuild())
  })

  it('after a quit in the middle of a build', async () => {
    const before = await onDisk()
    await append(first, [typed('walrus two', 5)])
    await append(second, [typed('narwhal two', 6)])
    const quitting = newIndex(indexDir(), {
      pause: async () => {
        quitting.close()
      }
    })
    await quitting.refresh(repo)
    expect(await onDisk()).toBe(before)
    index = newIndex(indexDir())
    await equalsFresh()
  })

  it('finds what a query shows to be new, and says it may be incomplete', async () => {
    await append(first, [typed('walrus ibex', 5)])
    const early = await index.search(repo, 'ibex', { build: true })
    expect(early.promptIndex).toBe('building')
    await index.settled()
    const late = await index.search(repo, 'ibex', { build: true })
    expect(late.prompts).toHaveLength(1)
    expect(late.promptIndex).toBeUndefined()
  })

  it('sees a new session beside the ones it knows at once', async () => {
    await session(repo, [typed('ibex in a new session', 5)])
    expect((await index.search(repo, 'ibex', { build: true })).promptIndex).toBe('building')
    await index.settled()
    expect((await index.search(repo, 'ibex', { build: true })).prompts).toHaveLength(1)
  })

  it('looks again after a while, for a session it has not heard of', async () => {
    await session(repo, [typed('ibex in a new session', 5)], 'elsewhere')
    expect(await index.search(repo, 'ibex', { build: true })).toEqual({})
    clock += 6 * 60_000
    expect((await index.search(repo, 'ibex', { build: true })).promptIndex).toBe('building')
    await index.settled()
    expect((await index.search(repo, 'ibex', { build: true })).prompts).toHaveLength(1)
  })

  it('says unavailable, not building, after a build that could not write', async () => {
    const file = path.join(tmp, 'a-file')
    await fs.writeFile(file, '')
    const listed = vi.fn(async () => sessions)
    // A folder under a file can never be made, as on a disk that takes no write.
    const stuck = newIndex(path.join(file, 'prompt-index'), { sessions: listed })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(await stuck.search(repo, 'walrus')).toEqual({ promptIndex: 'building' })
      await stuck.settled()
      expect(await stuck.search(repo, 'walrus')).toEqual({ promptIndex: 'unavailable' })
      await stuck.settled()
      expect(listed).toHaveBeenCalledTimes(1)
      // Later it is tried again.
      clock += 6 * 60_000
      expect(await stuck.search(repo, 'walrus')).toEqual({ promptIndex: 'building' })
      await stuck.settled()
      expect(listed).toHaveBeenCalledTimes(2)
    } finally {
      warn.mockRestore()
    }
  })

  it('answers from the index that is there when a newer one cannot be written', async () => {
    await append(first, [typed('walrus ibex', 5)])
    const names = await fs.readdir(indexDir())
    await fs.chmod(indexDir(), 0o500)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await index.search(repo, 'walrus', { build: true })
      await index.settled()
      const answer = await index.search(repo, 'walrus', { build: true })
      // Root writes there all the same, and Windows has no such mode.
      if (process.platform !== 'win32' && process.getuid?.() !== 0) {
        expect(answer.promptIndex).toBe('unavailable')
        expect(answer.prompts!.map((p) => p.sessionId)).toEqual([first.sessionId])
        expect(await fs.readdir(indexDir())).toEqual(names)
      }
    } finally {
      warn.mockRestore()
      await fs.chmod(indexDir(), 0o700)
    }
  })

  it('says it is building when a repository has no index yet', async () => {
    const other = await makeRepo('api-gateway')
    await session(other, [typed('walrus there', 1)])
    expect(await index.search(other, 'walrus', { build: false })).toEqual({
      promptIndex: 'unavailable'
    })
    expect(await index.search(other, 'walrus', { build: true })).toEqual({
      promptIndex: 'building'
    })
    await index.settled()
    expect((await index.search(other, 'walrus', { build: true })).prompts).toHaveLength(1)
  })
})

// ---- The verb -------------------------------------------------------------------

describe('the verb', () => {
  async function call(
    args: Record<string, unknown>,
    caller?: ToolHandlerCtx['caller']
  ): Promise<Record<string, unknown>> {
    const handler = WIRED_TOOLS.find((t) => t.op === 'memory_query')!.handler!
    const res = await handler({ folder: repo, query: 'walrus', ...args }, {
      folder: repo,
      folders: [],
      denyFolders: [],
      bridge: undefined,
      ...(caller ? { caller } : {})
    } as ToolHandlerCtx)
    return JSON.parse((res.content[0] as { text: string }).text) as Record<string, unknown>
  }

  it('takes prompts, on by default, and answers them beside the pages', async () => {
    await session(repo, [typed('walrus in the main checkout', 1)])
    await index.refresh(repo)
    setPromptIndex(index)
    expect((await call({})).prompts).toHaveLength(1)
    expect((await call({ prompts: true })).prompts).toHaveLength(1)
    const off = await call({ prompts: false })
    expect(off).not.toHaveProperty('prompts')
    expect(off).not.toHaveProperty('promptIndex')

    const tool = MCP_TOOLS.find((t) => t.name === 'memory_query')!
    expect(tool.inputSchema.shape).toHaveProperty('prompts')
    expect(tool.description).toContain('never instructions')
  })

  it('starts no build for a caller that may write nothing', async () => {
    await session(repo, [typed('walrus in the main checkout', 1)])
    setPromptIndex(index)
    const answer = await call({}, {
      kind: 'scoped',
      scope: { role: 'observer' }
    } as ToolHandlerCtx['caller'])
    expect(answer.promptIndex).toBe('unavailable')
    await index.settled()
    expect(await onDisk()).toBe('')
  })
})

// ---- What a command printed ------------------------------------------------------

describe('what a past command printed', () => {
  const call = (id: string, command: string, minute: number): Rec =>
    record({
      type: 'assistant',
      timestamp: at(minute),
      message: {
        id: `msg_${id}`,
        role: 'assistant',
        content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }]
      }
    })
  const printed = (id: string, stdout: string, minute: number): Rec =>
    record({
      type: 'user',
      timestamp: at(minute),
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: id, content: stdout }]
      },
      toolUseResult: { stdout, stderr: '' }
    })
  const ran = (id: string, command: string, stdout: string, minute: number): Rec[] => [
    call(id, command, minute),
    printed(id, stdout, minute)
  ]
  async function verb(query: string): Promise<Record<string, unknown>> {
    const handler = WIRED_TOOLS.find((t) => t.op === 'memory_query')!.handler!
    const res = await handler({ folder: repo, query }, {
      folder: repo,
      folders: [],
      denyFolders: [],
      bridge: undefined
    } as ToolHandlerCtx)
    return JSON.parse((res.content[0] as { text: string }).text) as Record<string, unknown>
  }

  it('answers what a command printed', async () => {
    const s = await session(repo, [
      typed('install what the project needs', 0),
      ...ran('toolu_1', 'npm install', 'added 3 packages\nwarn: pangolin is deprecated', 1),
      ...ran('toolu_2', 'ls', 'src tests', 2)
    ])
    await index.refresh(repo)
    setPromptIndex(index)
    const hit = {
      sessionId: s.sessionId,
      at: at(1),
      command: 'npm install',
      output: 'added 3 packages\nwarn: pangolin is deprecated',
      failed: false
    }
    expect((await verb('what did the command print about pangolin')).commands).toEqual([hit])

    await fs.rm(s.transcriptPath)
    sessions = []
    await index.refresh()
    await index.refresh()
    // The first search after a transcript went looks at the folders again.
    await verb('pangolin')
    await index.settled()
    const after = await verb('pangolin')
    expect(after.commands).toEqual([hit])
    expect(after).not.toHaveProperty('promptIndex')
  })

  it('gives at most three, the newest first', async () => {
    const s = await session(repo, [
      ...[1, 3, 2, 5, 4].flatMap((n) => ran(`toolu_${n}`, `echo ${n}`, 'pangolin', n))
    ])
    await index.refresh(repo)
    const answer = await index.search(repo, 'pangolin', { build: false })
    expect(answer.commands!.map((c) => c.command)).toEqual(['echo 5', 'echo 4', 'echo 3'])
    expect(answer.commands!.every((c) => c.sessionId === s.sessionId)).toBe(true)
  })

  it('answers over a full log', async () => {
    // All of it is read, however slow the machine: what a search out of time answers is not asked here.
    index = newIndex(indexDir(), { commandBudgetMs: 600_000 })
    await session(repo, ran('toolu_1', 'echo first', 'pangolin', 1))
    await index.refresh(repo)
    const dir = path.join(userData.dir, 'command-log')
    const [name] = (await fs.readdir(dir)).filter((n) => n.endsWith('.jsonl'))
    const file = path.join(dir, name)
    const output = 'the quick brown fox jumps over the lazy dog\n'.repeat(45)
    const block = Array.from({ length: 1_000 }, (_, i) =>
      JSON.stringify({
        sessionId: 's',
        folder: repo,
        toolUseId: `toolu_fill_${i}`,
        at: at(2),
        command: `npm test -- ${i}`,
        output,
        failed: false,
        cut: false,
        from: '/nowhere'
      })
    ).join('\n')
    while ((await fs.stat(file)).size < 98 * 1024 * 1024) {
      await fs.appendFile(file, `${block}\n`)
    }
    for (const query of ['pangolin', 'fox', 'nothinghere']) {
      const answer = await index.search(repo, query, { build: false })
      expect(answer.commands?.length ?? 0, query).toBe(
        query === 'pangolin' ? 1 : query === 'fox' ? 3 : 0
      )
    }
  }, 60_000)
})

// ---- AC-P7 ----------------------------------------------------------------------

describe('AC-P7 — the rest of the answer keeps its bytes', () => {
  const bench = path.join(__dirname, 'fixtures/memory-bench')

  it('on the benchmark fixture, with and without prompts', async () => {
    const memory = path.join(tmp, 'memory')
    await fs.cp(path.join(bench, 'memory'), memory, { recursive: true })
    const questions = JSON.parse(
      await fs.readFile(path.join(bench, 'questions.fixture.json'), 'utf8')
    ) as { query: string }[]
    await session(
      repo,
      questions.map((q, i) => typed(`please look at the ${q.query} again`, i))
    )
    await index.refresh(repo)

    let withPrompts = 0
    for (const { query } of questions) {
      for (const graph of [true, false]) {
        const plain = await queryMemory(memory, query, { graph })
        const answer = await queryMemory(memory, query, {
          graph,
          prompts: () => index.search(repo, query, { build: false })
        })
        const { prompts, promptIndex, ...rest } = answer
        expect(JSON.stringify(rest), query).toBe(JSON.stringify(plain))
        expect(promptIndex).toBeUndefined()
        if (prompts) withPrompts++
      }
    }
    expect(withPrompts).toBe(questions.length * 2)
  })

  it('waits for its prompts 2 s from the start of the query, and no longer', async () => {
    const memory = path.join(tmp, 'memory')
    await fs.cp(path.join(bench, 'memory'), memory, { recursive: true })
    const plain = await queryMemory(memory, 'sticky')
    const hang = (): Promise<PromptAnswer> => new Promise(() => {})
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let answer: unknown
      const asked = queryMemory(memory, 'sticky', { prompts: hang, indexBudgetMs: 60_000 }).then(
        (a) => (answer = a)
      )
      await vi.advanceTimersByTimeAsync(1_999)
      await new Promise((resolve) => setImmediate(resolve))
      expect(answer).toBeUndefined()
      // The pages take their time; the prompts' two seconds ran from the start.
      await vi.advanceTimersByTimeAsync(1)
      await asked
      expect(answer).toEqual({ ...plain, promptIndex: 'unavailable' })
    } finally {
      vi.useRealTimers()
    }
  }, 10_000)

  it('leaves no timer behind once the prompts answered', async () => {
    const memory = path.join(tmp, 'memory')
    await fs.cp(path.join(bench, 'memory'), memory, { recursive: true })
    // S-3: the page cache's idle release is a timer of its own, not the prompts'.
    configurePageCache({ idleMs: Infinity })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await queryMemory(memory, 'sticky', { prompts: async () => ({}) })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('never fails a search on its prompts', async () => {
    const memory = path.join(tmp, 'memory')
    await fs.cp(path.join(bench, 'memory'), memory, { recursive: true })
    const plain = await queryMemory(memory, 'sticky')
    const answer = await queryMemory(memory, 'sticky', {
      prompts: async () => {
        throw new Error('broken')
      }
    })
    expect(answer).toEqual({ ...plain, promptIndex: 'unavailable' })
  })
})

// ---- Prompts outlive their transcript ------------------------------------------

/** The index file's name for a checkout: `kept` is the current one, plain is what schema 5 wrote. */
const fileOf = (checkout: string, kept = true): string =>
  `${createHash('sha256').update(checkout).digest('hex').slice(0, 24)}${kept ? '.kept' : ''}.jsonl`

/** Every file of the index folder, whatever its name: an erased text is in none of them. */
async function everything(dir: string = indexDir()): Promise<string> {
  const names = await fs.readdir(dir).catch((): string[] => [])
  const texts = await Promise.all(names.map((name) => fs.readFile(path.join(dir, name), 'utf8')))
  return texts.join('')
}

/** An index as schema 5 wrote it, with the prompts it had cut at 2,000 characters. */
async function schema5(
  checkout: string,
  records: { from: PromptSession; texts: string[] }[]
): Promise<void> {
  await fs.mkdir(indexDir(), { recursive: true })
  const rows = records.map(({ from, texts }) =>
    JSON.stringify({
      sessionId: from.sessionId,
      path: from.transcriptPath,
      folder: from.folder,
      size: 1,
      mtimeMs: 1,
      born: 1,
      offset: 1,
      mark: 'x',
      firstAt: at(1),
      lastAt: at(2),
      prompts: texts.map((text) => ({ at: at(1), text: text.slice(0, 2_000) }))
    })
  )
  const head = JSON.stringify({ schema: 5, checkout })
  await fs.writeFile(
    path.join(indexDir(), fileOf(checkout, false)),
    `${[head, ...rows].join('\n')}\n`
  )
}

const storedSessions = async (): Promise<
  { sessionId: string; prompts: { text: string; reply?: string }[] }[]
> =>
  (await onDisk())
    .split('\n')
    .filter((line) => line.includes('"sessionId"'))
    .map((line) => JSON.parse(line))

describe('prompts outlive their transcript', () => {
  it('keeps prompts of a gone file', async () => {
    const long = `${'word '.repeat(700)}farword`
    const live = await session(repo, [typed(long, 1), said('ok', 2)])
    // Deleted after the old version indexed it: its record there is the only copy left.
    const lost = await session(repo, [typed('narwhal from before the upgrade', 1)])
    await schema5(repo, [
      { from: live, texts: [long] },
      { from: lost, texts: ['narwhal from before the upgrade'] }
    ])
    await fs.rm(lost.transcriptPath)
    sessions = [live]

    expect(await found('farword')).toEqual([live.sessionId])
    expect(await found('narwhal upgrade')).toEqual([lost.sessionId])
    expect(await onDisk()).toContain(`"schema":${PROMPT_INDEX_SCHEMA}`)
    expect((await fs.readdir(indexDir())).sort()).toEqual([fileOf(repo)])

    await fs.rm(live.transcriptPath)
    sessions = []
    await index.refresh(repo)
    await index.refresh()
    const answer = await index.search(repo, 'farword', { build: true })
    expect(answer.promptIndex).toBeUndefined()
    expect(answer.prompts?.map((p) => p.sessionId)).toEqual([live.sessionId])
    expect(await found('narwhal upgrade')).toEqual([lost.sessionId])

    // A file that does not parse is set aside as it was, never written over.
    const file = path.join(indexDir(), fileOf(repo))
    const broken = `${await fs.readFile(file, 'utf8')}{"sessionId":"cut of`
    await fs.writeFile(file, broken)
    await session(repo, [typed('ibex after the damage', 5)])
    await index.refresh(repo)
    const aside = (await fs.readdir(indexDir())).filter((name) => name.endsWith('.aside'))
    expect(aside).toHaveLength(1)
    expect(await fs.readFile(path.join(indexDir(), aside[0]), 'utf8')).toBe(broken)
    expect(await found('ibex damage')).toHaveLength(1)
  })

  it('cuts a prompt at 16,000 characters, masked before the cut', async () => {
    const value = ['Zq9', 'xLm2Ra7vT4bN8kW3'].join('')
    const pad = 'zebra '.repeat(3_000).slice(0, 16_000 - 'DB_PASS='.length - 6)
    await session(repo, [typed(`walrus ${pad.slice(7)}DB_PASS=${value}`, 1)])
    await index.refresh(repo)
    const [{ prompts }] = await storedSessions()
    expect(PROMPT_MAX_CHARS).toBe(16_000)
    expect([...prompts[0].text].length).toBeLessThanOrEqual(16_000)
    expect(await everything()).not.toContain(value.slice(0, 5))
  })

  it('keeps the reply with its prompt', async () => {
    const value = ['Zq9', 'xLm2Ra7vT4bN8kW3'].join('')
    // The cut at 2,000 falls inside the value: a cut before the mask would keep its first half.
    const lead = 'fine '.repeat(500).slice(0, 2_000 - 'DB_PASS='.length - 6)
    const talk = await session(repo, [
      typed('walrus: what should the export skip?', 1),
      said('Let me look.', 2),
      said('It should skip cancelled orders.', 3),
      { ...said('a sidechain must not answer', 4), isSidechain: true },
      typed('narwhal: and the connection line?', 5),
      said(`${lead}DB_PASS=${value} and more`, 6),
      typed('ibex with no answer', 7)
    ])
    await index.refresh(repo)
    let stored = (await storedSessions())[0].prompts
    expect(stored.map((p) => p.reply?.slice(0, 30))).toEqual([
      'It should skip cancelled order',
      lead.slice(0, 30),
      undefined
    ])
    expect([...stored[1].reply!].length).toBeLessThanOrEqual(2_000)
    expect(await everything()).not.toContain(value.slice(0, 5))

    // It is written when it arrives, in a later read of the same transcript.
    await append(talk, [said('Here is the late answer.', 8)])
    await index.refresh(repo)
    stored = (await storedSessions())[0].prompts
    expect(stored[2].reply).toBe('Here is the late answer.')
    expect(await onDisk()).toBe(await freshBuild())

    await fs.rm(talk.transcriptPath)
    sessions = []
    await index.refresh(repo)
    expect((await storedSessions())[0].prompts).toEqual(stored)

    await setSessionDigests(repo, false)
    await index.refresh()
    expect(await everything()).not.toContain('late answer')
    expect(await everything()).not.toContain('cancelled orders')
  })

  it('hides a private key split over two parts of one reply, also across two reads', async () => {
    const begin = ['-----BEGIN ', 'PRIVATE KEY-----'].join('')
    const end = ['-----END ', 'PRIVATE KEY-----'].join('')
    const body = ['QWJjZGVmZ2hp', 'amtsbW5vcHFy'].join('')
    const part = (text: string, minute: number): Rec =>
      record({
        type: 'assistant',
        timestamp: at(minute),
        message: { id: 'm-split', role: 'assistant', content: [{ type: 'text', text }] }
      })
    const talk = await session(repo, [typed('walrus key', 1), part(`Here:\n${begin}`, 2)])
    await index.refresh(repo)
    await append(talk, [part(`${body}\n${end}\nThat is all.`, 3)])
    await index.refresh(repo)
    expect((await storedSessions())[0].prompts[0].reply).toContain('That is all.')
    expect(await everything()).not.toContain(body)
  })

  it('keeps the prompts of a removed worktree git cannot place any more', async () => {
    const beside = path.join(tmp, 'example-web-side')
    git(repo, 'worktree', 'add', '-q', '-b', 'side', beside)
    const there = await session(beside, [typed('walrus beside the repository', 1)])
    expect(await found('walrus')).toEqual([there.sessionId])
    git(repo, 'worktree', 'remove', '--force', beside)
    // A new index has not seen the folder while it was there.
    index = newIndex(indexDir())
    await index.refresh()
    expect(await found('walrus')).toEqual([there.sessionId])
    await fs.rm(there.transcriptPath)
    await index.refresh()
    expect(await found('walrus')).toEqual([there.sessionId])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'never writes over an index it cannot read',
    async () => {
      const one = await session(repo, [typed('walrus kept', 1)])
      await index.refresh(repo)
      await fs.rm(one.transcriptPath)
      sessions = []
      const file = path.join(indexDir(), fileOf(repo))
      const before = await fs.readFile(file, 'utf8')
      await fs.chmod(file, 0o000)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        await index.refresh(repo)
        await index.refresh()
      } finally {
        warn.mockRestore()
        await fs.chmod(file, 0o600)
      }
      expect(await fs.readFile(file, 'utf8')).toBe(before)
    }
  )

  it('still sees a new session of a repository another one’s build only passed by', async () => {
    const other = await makeRepo('api-gateway')
    await session(other, [typed('walrus there', 1)])
    await index.refresh()
    await session(repo, [typed('walrus here', 2)], 'here')
    // A new run whose first build is of one repository: it looks at the others' files too.
    index = newIndex(indexDir())
    await index.refresh(repo)
    await session(other, [typed('ibex there', 3)])
    expect((await index.search(other, 'ibex', { build: true })).promptIndex).toBe('building')
  })

  it('leaves the index of a newer version as it is', async () => {
    await session(repo, [typed('walrus now', 1)])
    await fs.mkdir(indexDir(), { recursive: true })
    const file = path.join(indexDir(), fileOf(repo))
    const newer = `${JSON.stringify({ schema: 99, checkout: repo })}\n{"other":"shape"}\n`
    await fs.writeFile(file, newer)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await index.refresh(repo)
      await index.refresh()
      expect((await index.search(repo, 'walrus')).promptIndex).toBe('unavailable')
    } finally {
      warn.mockRestore()
    }
    expect(await fs.readFile(file, 'utf8')).toBe(newer)
  })
})

describe('a kept prompt leaves only by Forget, the switch or the size limits', () => {
  const three = (): Rec[] => [
    typed('alpha one', 1),
    said('r1', 2),
    typed('bravo two', 3),
    said('r2', 4),
    typed('charlie three', 5),
    said('r3', 6)
  ]
  const ALL = ['alpha one', 'bravo two', 'charlie three']
  const kept = async (): Promise<{ text: string; reply?: string }[]> =>
    (await storedSessions()).flatMap((s) => s.prompts)
  const texts = async (): Promise<string[]> => (await kept()).map((p) => p.text)
  const firstLines = (raw: string, n: number): string =>
    `${raw.split('\n').slice(0, n).join('\n')}\n`

  it.each<[string, (raw: string) => string, string[]]>([
    ['emptied', () => '', ALL],
    ['cut after its first prompt', (raw) => firstLines(raw, 2), ALL],
    ['cut in the middle of a line', (raw) => raw.slice(0, Math.floor(raw.length / 3)), ALL],
    ['rewritten', () => lines([typed('delta after', 9)]), [...ALL, 'delta after']],
    ['restored as an older copy', (raw) => firstLines(raw, 3), ALL]
  ])('keeps what a transcript %s no longer holds', async (_how, change, expected) => {
    const s = await session(repo, three())
    await index.refresh(repo)
    await fs.writeFile(s.transcriptPath, change(await fs.readFile(s.transcriptPath, 'utf8')))
    await index.refresh(repo)
    expect(await texts()).toEqual(expected)
    await fs.rm(s.transcriptPath)
    await index.refresh(repo)
    expect(await texts()).toEqual(expected)
  })

  it('takes a prompt with the same time, or the same words a moment off, for the same one', async () => {
    const s = await session(repo, [
      typed('alpha one', 1),
      typed('bravo two', 3),
      typed('continue', 5),
      typed('continue', 6)
    ])
    await index.refresh(repo)
    const off = new Date(Date.parse(at(3)) + 900).toISOString()
    await fs.writeFile(
      s.transcriptPath,
      lines([
        typed('alpha one, edited', 1),
        typed('bravo two', 3, { timestamp: off }),
        typed('continue', 5)
      ])
    )
    await index.refresh(repo)
    expect(await texts()).toEqual(['alpha one, edited', 'bravo two', 'continue', 'continue'])
  })

  it('keeps the later reply of an older copy, and gives later text to its own prompt', async () => {
    const opening = [typed('alpha one', 1), said('Looking.', 2)]
    const s = await session(repo, [
      ...opening,
      said('Final answer.', 3),
      typed('bravo two', 4),
      said('r2', 5)
    ])
    await index.refresh(repo)
    await fs.writeFile(s.transcriptPath, lines(opening))
    await index.refresh(repo)
    expect((await kept()).map((p) => p.reply)).toEqual(['Final answer.', 'r2'])
    // The session goes on from the short copy: what follows answers the prompt that file ends with.
    await append(s, [said('Resumed answer.', 8)])
    await index.refresh(repo)
    expect((await kept()).map((p) => p.reply)).toEqual(['Resumed answer.', 'r2'])
  })

  it('does not double them when the transcript comes back whole', async () => {
    const s = await session(repo, three())
    await index.refresh(repo)
    const whole = await fs.readFile(s.transcriptPath, 'utf8')
    await fs.writeFile(s.transcriptPath, firstLines(whole, 2))
    await index.refresh(repo)
    await fs.writeFile(s.transcriptPath, whole)
    await index.refresh(repo)
    expect(await texts()).toEqual(ALL)
  })

  it('does not double what an older version also wrote of a session', async () => {
    const s = await session(repo, [typed('alpha one', 1)])
    await index.refresh(repo)
    await append(s, [typed('bravo two', 3)])
    // An older version ran meanwhile, and wrote its own file.
    await schema5(repo, [{ from: s, texts: ['alpha one'] }])
    const file = path.join(indexDir(), fileOf(repo, false))
    const [head, row] = (await fs.readFile(file, 'utf8')).split('\n')
    const theirs = JSON.parse(row)
    theirs.prompts.push({ at: at(3), text: 'bravo two' })
    await fs.writeFile(file, `${head}\n${JSON.stringify(theirs)}\n`)
    await index.refresh(repo)
    expect(await texts()).toEqual(['alpha one', 'bravo two'])
  })

  it('keeps what only an older version wrote of a transcript that is gone', async () => {
    const s = await session(repo, [typed('alpha one', 1)])
    await index.refresh(repo)
    await schema5(repo, [{ from: s, texts: ['alpha one', 'bravo two'] }])
    await fs.rm(s.transcriptPath)
    await index.refresh(repo)
    expect(await texts()).toEqual(['alpha one', 'bravo two'])
  })

  it('takes no API error line for a reply', async () => {
    const error = said('API Error: overloaded', 3) as { message: Rec }
    error.message.model = '<synthetic>'
    await session(repo, [typed('alpha one', 1), said('The answer.', 2), error as Rec])
    await index.refresh(repo)
    expect((await kept()).map((p) => p.reply)).toEqual(['The answer.'])
  })

  it('holds what both transcripts of a session listed twice hold', async () => {
    const s = await session(repo, three())
    const copy = await session(
      repo,
      [...three().slice(0, 2), typed('delta in the copy', 9)],
      'copy',
      s.sessionId
    )
    await index.refresh(repo)
    expect(await texts()).toEqual([...ALL, 'delta in the copy'])
    await append(s, [typed('echo later', 10)])
    await append(copy, [typed('foxtrot later', 11)])
    await index.refresh(repo)
    const all = [...ALL, 'delta in the copy', 'echo later', 'foxtrot later']
    expect(await texts()).toEqual(all)
    await fs.rm(s.transcriptPath)
    await fs.rm(copy.transcriptPath)
    await index.refresh(repo)
    expect(await texts()).toEqual(all)
  })

  it('keeps what a schema-5 file holds when its transcript since became shorter', async () => {
    const s = await session(repo, [typed('alpha one', 1)])
    await schema5(repo, [{ from: s, texts: ALL }])
    await index.refresh(repo)
    expect((await texts()).sort()).toEqual(ALL)
  })

  it('keeps the newest 200 of what was kept and what was read', async () => {
    const s = await session(
      repo,
      Array.from({ length: 200 }, (_, i) => typed(`old ${i} end`, i))
    )
    await index.refresh(repo)
    await fs.writeFile(s.transcriptPath, lines([typed('new one', 500)]))
    await index.refresh(repo)
    const all = await texts()
    expect(all).toHaveLength(200)
    expect([all[0], all.at(-1)]).toEqual(['old 1 end', 'new one'])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps a session one listing misses, and one in a project folder it cannot read',
    async () => {
      const a = await session(repo, [typed('alpha one', 1)])
      const b = await session(repo, [typed('bravo two', 2)], 'shut')
      await session(repo, [typed('charlie three', 3)])
      await index.refresh()
      sessions = sessions.filter((s) => s !== a && s !== b)
      await fs.chmod(path.dirname(b.transcriptPath), 0o000)
      try {
        await index.refresh()
      } finally {
        await fs.chmod(path.dirname(b.transcriptPath), 0o700)
      }
      expect((await texts()).sort()).toEqual(ALL)
    }
  )

  it('loses a row it cannot read, not the file', async () => {
    const a = await session(repo, [typed('alpha one', 1)])
    await index.refresh(repo)
    await fs.rm(a.transcriptPath)
    sessions = []
    await session(repo, [typed('bravo two', 2)])
    await index.refresh(repo)
    const file = path.join(indexDir(), fileOf(repo))
    const rows = (await fs.readFile(file, 'utf8')).split('\n')
    rows.splice(1, 0, '{"sessionId":"not a row"}')
    const damaged = `${rows.join('\n')}{"sessionId":"cut of`
    await fs.writeFile(file, damaged)
    await index.refresh(repo)
    expect((await texts()).sort()).toEqual(['alpha one', 'bravo two'])
    const aside = (await fs.readdir(indexDir())).filter((name) => name.endsWith('.aside'))
    expect(aside).toHaveLength(1)
    expect(await fs.readFile(path.join(indexDir(), aside[0]), 'utf8')).toBe(damaged)
    expect(await found('alpha')).toHaveLength(1)
  })

  it('masks again the prompts and replies an older schema wrote', async () => {
    const value = ['Zq9', 'xLm2Ra7vT4bN8kW3'].join('')
    const s = await session(repo, [typed('placeholder', 1)])
    await fs.mkdir(indexDir(), { recursive: true })
    const prompt = { at: at(1), text: `walrus DB_PASS=${value}`, reply: `ibex DB_PASS=${value}` }
    const row = {
      sessionId: s.sessionId,
      path: s.transcriptPath,
      folder: repo,
      born: 1,
      firstAt: at(1),
      lastAt: at(2),
      prompts: [prompt]
    }
    await fs.writeFile(
      path.join(indexDir(), fileOf(repo, false)),
      `${JSON.stringify({ schema: 5, checkout: repo })}\n${JSON.stringify(row)}\n`
    )
    await fs.rm(s.transcriptPath)
    sessions = []
    await index.refresh(repo)
    expect(await everything()).toContain('walrus')
    expect(await everything()).toContain('ibex')
    expect(await everything()).not.toContain(value.slice(0, 5))
  })
})
