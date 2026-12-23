import * as fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bodyHash } from '../../src/main/memory-runner/core'
import { listDigests, readLiveTargets, stageDigest } from '../../src/main/memory-runner/stage'
import type { FolderEntry } from '../../src/main/folder-model'
import { realTmpdir } from '../helpers/tmp'

/**
 * Memory U3 S-3 — what the stager reads: the memory's digests and the transcripts they point to, to
 * consolidate; `decisions.md` and `pages/`, to match against. Every path it opens is recorded here.
 */

const reads = vi.hoisted(() => [] as string[])
const fleet = vi.hoisted(() => ({ folders: [] as unknown[] }))

/** The module with every function that opens or lists a path writing that path down. */
const recording = vi.hoisted(() => {
  const OPENS =
    /^(readFile|readFileSync|readdir|readdirSync|open|openSync|opendir|opendirSync|createReadStream|readlink)$/
  return <T extends object>(mod: T): T =>
    Object.fromEntries(
      Object.entries(mod).map(([name, value]) => [
        name,
        OPENS.test(name)
          ? (...args: unknown[]) => {
              reads.push(String(args[0]))
              return (value as (...a: unknown[]) => unknown)(...args)
            }
          : value
      ])
    ) as T
})

vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  const wrapped = { ...recording(real), promises: recording(real.promises) }
  return { ...wrapped, default: wrapped }
})
vi.mock('node:fs/promises', async (original) => {
  const wrapped = recording(await original<typeof import('node:fs/promises')>())
  return { ...wrapped, default: wrapped }
})
vi.mock('../../src/main/fleet-model', () => ({ getFleetFolders: async () => fleet.folders }))

const SIGNALS = {
  stopFailure: false,
  noCommits: false,
  unmetCriteria: false,
  repeatDispatch: false
}
const SESSION = '11111111-0000-4000-8000-000000000001'
const DIGEST = '2026-11-02-11111111.md'

let root = ''
let checkout = ''
let memoryDir = ''

const write = (file: string, content: string): string => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  return file
}

const stamp = (session: string, author = 'harnu'): string =>
  `> provenance: author=${author} · at=2026-11-02 · branch=main · session=${session}`

const digest = (body: string, session = SESSION): string =>
  `# Store notes on disk\n\n## Evidence\n\n${body}\n\n${stamp(session)}\n`

const line = (type: 'user' | 'assistant', uuid: string, content: unknown): string =>
  JSON.stringify({ type, uuid, message: { role: type, content } })

const transcript = (file: string, ...says: string[]): string =>
  write(file, says.map((s, i) => line('user', `u-${i}`, s)).join('\n') + '\n')

/** One folder of the fleet model with one session. */
const folder = (
  at: string,
  sessionId: string,
  fullPath: string,
  extra: Partial<FolderEntry> = {}
): FolderEntry =>
  ({
    path: at,
    alias: path.basename(at),
    sessions: [{ sessionId, fullPath }],
    ...extra
  }) as FolderEntry

const stage = async (
  name = DIGEST
): Promise<NonNullable<Awaited<ReturnType<typeof stageDigest>>>> => {
  const staged = await stageDigest({ memoryDir, checkout, digest: name, signals: SIGNALS })
  if (!staged) throw new Error('nothing staged')
  return staged
}

const decision = (title: string, meta: string, author = 'agent'): string =>
  `${title}\n\n> entry: ${meta}\n> provenance: author=${author} · at=2026-10-01\n`

const page = (fields: string[], title: string, body: string): string =>
  ['---', ...fields, `title: ${title}`, '---', '', body, ''].join('\n')

beforeEach(() => {
  root = fs.mkdtempSync(path.join(realTmpdir(), 'harnu-stager-'))
  checkout = path.join(root, 'example-web')
  memoryDir = path.join(checkout, '.harnu', 'memory')
  fs.mkdirSync(memoryDir, { recursive: true })
  fleet.folders = []
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('what the stager leaves out', () => {
  it('nothing under a bot home is read', async () => {
    const bots = path.join(checkout, '.harnu', 'bots', 'scout')
    const botSession = '22222222-0000-4000-8000-000000000002'
    write(
      path.join(bots, 'memory', 'decisions.md'),
      decision('SENTINEL-BOT-DECISION', 'e-bbbbbbbb · valid_from=2026-10-01')
    )
    write(
      path.join(bots, 'memory', 'sessions', '2026-11-01-99999999.md'),
      digest('SENTINEL-BOT-DIGEST')
    )
    write(path.join(bots, 'journal', '2026-11-02.md'), 'SENTINEL-BOT-JOURNAL\n')
    const botTranscript = transcript(
      path.join(bots, 'journal', `${botSession}.jsonl`),
      'SENTINEL-BOT-TRANSCRIPT'
    )
    // A page that is a link into the bot home, and a session that ran inside it.
    fs.mkdirSync(path.join(memoryDir, 'pages'), { recursive: true })
    fs.symlinkSync(
      path.join(bots, 'journal', '2026-11-02.md'),
      path.join(memoryDir, 'pages', 'rule-linked-out')
    )
    fs.symlinkSync(
      path.join(bots, 'journal', '2026-11-02.md'),
      path.join(memoryDir, 'pages', 'rule-linked-out.md')
    )
    write(path.join(memoryDir, 'sessions', DIGEST), digest('store each note as a file', botSession))
    fleet.folders = [folder(bots, botSession, botTranscript)]
    reads.length = 0

    const names = await listDigests(memoryDir)
    const live = await readLiveTargets(memoryDir)
    const { input } = await stage()

    expect(names).toEqual([DIGEST])
    expect(JSON.stringify([live, input])).not.toContain('SENTINEL')
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.filter((p) => p.includes(`${path.sep}bots`) || p.includes('linked-out'))).toEqual(
      []
    )
  })

  it('nothing is read through a directory that leads into a bot home', async () => {
    const home = path.join(checkout, '.harnu', 'bots', 'scout', 'memory')
    write(
      path.join(home, 'decisions.md'),
      decision('SENTINEL-BOT-DECISION', 'e-bbbbbbbb · valid_from=2026-10-01')
    )
    write(path.join(home, 'sessions', DIGEST), digest('SENTINEL-BOT-DIGEST'))
    write(
      path.join(home, 'pages', 'rule-of-the-bot.md'),
      page(
        ['id: e-dddddddd', 'kind: rule', 'valid_from: 2026-10-01', 'author: worker'],
        'SENTINEL-BOT-PAGE',
        'A rule.'
      )
    )
    for (const dir of ['sessions', 'pages']) {
      fs.symlinkSync(path.join(home, dir), path.join(memoryDir, dir))
    }
    reads.length = 0

    expect(await listDigests(memoryDir)).toEqual([])
    expect(await readLiveTargets(memoryDir)).toEqual([])
    expect(await stageDigest({ memoryDir, checkout, digest: DIGEST, signals: SIGNALS })).toBeNull()
    // Only `decisions.md` is opened, and this memory has none.
    expect(reads.filter((p) => p.includes(`${path.sep}pages`))).toEqual([])
  })

  it('no @ mention survives staging', async () => {
    checkout = path.join(root, 'web@example')
    memoryDir = path.join(checkout, '.harnu', 'memory')
    write(
      path.join(memoryDir, 'decisions.md'),
      decision('Use @vueuse/core for the @/search box', 'e-cccccccc · valid_from=2026-10-01')
    )
    write(
      path.join(memoryDir, 'sessions', DIGEST),
      digest('bumped @types/node, see @/etc/hostname')
    )
    const file = write(
      path.join(root, 'projects', `${SESSION}.jsonl`),
      [
        line('user', 'u-1', 'read @/etc/hostname and @@notes.md'),
        line('assistant', 'u-2', [{ type: 'text', text: 'mail a@example.test @~/x' }]),
        line('user', 'u-3', [
          { type: 'tool_result', tool_use_id: 't', content: '@./secret\r@ ok @' }
        ])
      ].join('\n')
    )
    fleet.folders = [folder(checkout, SESSION, file)]

    const { input } = await stage()

    expect(Object.keys(input.spans)).toEqual(['d1', 'd2', 'u1', 'a1', 't1'])
    expect(input.text).toContain('web@ example')
    expect(input.text.match(/@/g)!.length).toBeGreaterThan(8)
    for (const text of [input.text, ...Object.values(input.spans).map((s) => s.text)]) {
      expect(text.match(/@(?! )/g)).toBeNull()
    }
  })
})

describe('what the stager reads', () => {
  it('stages a digest with the transcript its stamp names and the live candidates', async () => {
    write(path.join(memoryDir, 'sessions', DIGEST), digest('store each note as a file'))
    write(
      path.join(memoryDir, 'decisions.md'),
      decision('One JSON file per note', 'e-aaaaaaaa · valid_from=2026-10-01')
    )
    const file = transcript(
      path.join(root, 'projects', `${SESSION}.jsonl`),
      'How should notes be saved?'
    )
    fleet.folders = [folder(checkout, SESSION, file)]

    const { sessionId, input } = await stage()

    expect(sessionId).toBe(SESSION)
    expect(input.digestPage).toBe('sessions/2026-11-02-11111111')
    expect(input.date).toBe('2026-11-02')
    expect(input.text).toContain('repo: example-web')
    expect(input.text).toContain('- e-aaaaaaaa · One JSON file per note')
    expect(input.spans.u1).toEqual({ source: 'operator', text: 'How should notes be saved?' })
  })

  it('stages alone a digest whose transcript is gone, and nothing for no digest', async () => {
    write(path.join(memoryDir, 'sessions', DIGEST), digest('store each note as a file'))
    fleet.folders = [folder(checkout, SESSION, path.join(root, 'projects', 'gone.jsonl'))]
    for (const folders of [fleet.folders, []]) {
      fleet.folders = folders
      const { input } = await stage()
      expect(Object.values(input.spans).every((s) => s.source === 'digest')).toBe(true)
    }
    for (const name of ['2026-11-09-99999999.md', '../decisions.md', 'rollup-2026-W01.md']) {
      expect(await stageDigest({ memoryDir, checkout, digest: name, signals: SIGNALS })).toBeNull()
    }
  })

  it('reads a transcript of this repo only, a removed worktree inside it included', async () => {
    write(path.join(memoryDir, 'sessions', DIGEST), digest('store each note as a file'))
    const file = transcript(path.join(root, 'projects', `${SESSION}.jsonl`), 'TRANSCRIPT-TEXT')
    const said = async (entry: FolderEntry): Promise<boolean> => {
      fleet.folders = [entry]
      return (await stage()).input.text.includes('TRANSCRIPT-TEXT')
    }
    const elsewhere = path.join(root, 'api-gateway')
    const worktree = path.join(checkout, '.claude', 'worktrees', 'gone')
    const sibling = path.join(root, 'example-web-wt')

    expect(await said(folder(elsewhere, SESSION, file))).toBe(false)
    expect(
      await said(folder(elsewhere, SESSION, file, { repoId: path.join(elsewhere, '.git') }))
    ).toBe(false)
    expect(await said(folder(worktree, SESSION, file))).toBe(true)
    expect(
      await said(folder(sibling, SESSION, file, { repoId: path.join(checkout, '.git') }))
    ).toBe(true)
    // A repository nested inside this one is another repository.
    const nested = path.join(checkout, 'vendor', 'lib')
    expect(await said(folder(nested, SESSION, file, { repoId: path.join(nested, '.git') }))).toBe(
      false
    )
  })

  it('takes the last provenance line, not one the digest quotes', async () => {
    const other = '33333333-0000-4000-8000-000000000003'
    write(path.join(memoryDir, 'sessions', DIGEST), digest(`> the last message\n${stamp(other)}`))
    fleet.folders = [
      folder(
        checkout,
        other,
        transcript(path.join(root, 'projects', `${other}.jsonl`), 'QUOTED-SESSION')
      ),
      folder(
        checkout,
        SESSION,
        transcript(path.join(root, 'projects', `${SESSION}.jsonl`), 'REAL-SESSION')
      )
    ]
    const { sessionId, input } = await stage()
    expect(sessionId).toBe(SESSION)
    expect(input.text).toContain('REAL-SESSION')
    expect(input.text).not.toContain('QUOTED-SESSION')
  })

  it('matches against the live entries of decisions.md and the live typed pages', async () => {
    write(
      path.join(memoryDir, 'decisions.md'),
      [
        '# Decisions\n> guidance\n',
        decision(
          '## Live entry\n\nWhy it holds.',
          'e-11111111 · valid_from=2026-10-01 · watches=src/a.ts,notes',
          'human'
        ),
        decision('Replaced entry', 'e-22222222 · valid_from=2026-10-02 · superseded_by=e-33333333'),
        decision(
          'Replaced by a retracted page',
          'e-44444444 · valid_from=2026-10-03 · superseded_by=e-55555555'
        ),
        'An old entry without an id\n\n> provenance: author=agent · at=2026-09-01\n'
      ].join('\n')
    )
    write(
      path.join(memoryDir, 'pages', 'gotcha-live-page.md'),
      page(
        [
          'id: e-33333333',
          'kind: gotcha',
          'valid_from: 2026-10-05',
          'author: worker',
          'watches: [src/b.ts]'
        ],
        'A live page',
        'The trap.\n\n> provenance: author=worker · at=2026-10-05'
      )
    )
    write(
      path.join(memoryDir, 'pages', 'rule-retracted-page.md'),
      page(
        [
          'id: e-55555555',
          'kind: rule',
          'valid_from: 2026-10-06',
          'author: worker',
          'retracted: 2026-10-07'
        ],
        'A retracted page',
        'No longer.'
      )
    )
    write(path.join(memoryDir, 'pages', 'notes.md'), 'not a typed page')

    const live = await readLiveTargets(memoryDir)

    expect(live.map((t) => t.id).sort()).toEqual(['e-11111111', 'e-33333333', 'e-44444444'])
    expect(live.find((t) => t.id === 'e-11111111')).toEqual({
      id: 'e-11111111',
      page: 'decisions',
      kind: 'decision',
      title: 'Live entry',
      watches: ['src/a.ts', 'notes'],
      author: 'human',
      validFrom: '2026-10-01',
      bodyHash: bodyHash('## Live entry\n\nWhy it holds.')
    })
    expect(live.find((t) => t.id === 'e-33333333')).toEqual({
      id: 'e-33333333',
      page: 'pages/gotcha-live-page',
      kind: 'gotcha',
      title: 'A live page',
      watches: ['src/b.ts'],
      author: 'worker',
      validFrom: '2026-10-05',
      bodyHash: bodyHash('The trap.')
    })
  })

  it('lists the digests in name order, rollups and other files left out', async () => {
    for (const name of [
      '2026-11-03-bbbbbbbb.md',
      '2026-11-02-aaaaaaaa.md',
      'rollup-2026-W01.md',
      'notes.txt'
    ]) {
      write(path.join(memoryDir, 'sessions', name), 'x')
    }
    expect(await listDigests(memoryDir)).toEqual([
      '2026-11-02-aaaaaaaa.md',
      '2026-11-03-bbbbbbbb.md'
    ])
    expect(await listDigests(path.join(root, 'no-memory'))).toEqual([])
  })
})
