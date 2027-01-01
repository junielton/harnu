import * as fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyFacts } from '../../src/main/mcp/digest-transcript'
import { buildMemoryWrite } from '../../src/main/mcp/memory-core'
import { renderDigest, type DigestRenderInput } from '../../src/main/mcp/digest-core'
import {
  applyDecision,
  bodyHash,
  validateProposal,
  type StagedInput
} from '../../src/main/memory-runner/core'
import { listDigests, readLiveTargets, stageDigest } from '../../src/main/memory-runner/stage'
import type { FolderEntry } from '../../src/main/folder-model'
import { realTmpdir } from '../helpers/tmp'

/**
 * Memory U3 S-3 — what the stager reads: the memory's digests and the transcripts they point to, to
 * consolidate; `decisions.md` and `pages/`, to match against. Every path it opens is recorded here.
 */

const reads = vi.hoisted(() => [] as string[])
const fleet = vi.hoisted(() => ({ folders: [] as unknown[] }))
/** The size of each read of a transcript's end. */
const tails = vi.hoisted(() => [] as number[])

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
vi.mock('../../src/main/your-move/transcript', async (original) => {
  const real = await original<typeof import('../../src/main/your-move/transcript')>()
  return {
    ...real,
    readFrom: (...args: Parameters<typeof real.readFrom>) => {
      tails.push((args[1] as { tail: number }).tail)
      return real.readFrom(...args)
    }
  }
})
vi.mock('../../src/main/fleet-model', () => ({
  // No transcripts root: the look on disk is origin.test.ts's.
  fleetProjectsRoot: () => '/nonexistent/projects',
  getFleetFolders: async () => fleet.folders
}))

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

  it('lists nothing of a memory reached through a link into a bot home', async () => {
    const home = path.join(checkout, '.harnu', 'bots', 'scout', 'memory')
    write(path.join(home, 'sessions', DIGEST), digest('SENTINEL-BOT-DIGEST'))
    const linked = path.join(root, 'linked-memory')
    fs.symlinkSync(home, linked)

    expect(await listDigests(linked)).toEqual([])
  })

  it('nothing is read through a directory that leads out of the memory', async () => {
    const other = path.join(root, 'api-gateway', '.harnu', 'memory')
    write(path.join(other, 'sessions', DIGEST), digest('SENTINEL-OTHER-DIGEST'))
    write(
      path.join(other, 'pages', 'rule-of-another-repo.md'),
      page(
        ['id: e-dddddddd', 'kind: rule', 'valid_from: 2026-10-01', 'author: worker'],
        'SENTINEL-OTHER-PAGE',
        'A rule.'
      )
    )
    for (const dir of ['sessions', 'pages']) {
      fs.symlinkSync(path.join(other, dir), path.join(memoryDir, dir))
    }

    expect(await listDigests(memoryDir)).toEqual([])
    expect(await readLiveTargets(memoryDir)).toEqual([])
    expect(await stageDigest({ memoryDir, checkout, digest: DIGEST, signals: SIGNALS })).toBeNull()

    // A memory that is itself reached through a link is read as usual.
    const linked = path.join(root, 'linked-memory')
    fs.symlinkSync(other, linked)
    expect(await listDigests(linked)).toEqual([DIGEST])
    expect((await readLiveTargets(linked)).map((t) => t.id)).toEqual(['e-dddddddd'])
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
      ].join('\n') + '\n'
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
  it('offers a candidate by the date of the digest, not by today', async () => {
    write(path.join(memoryDir, 'sessions', DIGEST), digest('store each note as a file'))
    write(
      path.join(memoryDir, 'decisions.md'),
      decision('## Ends that day', 'e-aaaaaaaa · valid_from=2026-10-01 · expires=2026-11-02') +
        '\n' +
        decision('## Ended before', 'e-bbbbbbbb · valid_from=2026-10-01 · expires=2026-11-01')
    )

    const { input } = await stage()

    expect(input.text).toContain('e-aaaaaaaa')
    expect(input.text).not.toContain('e-bbbbbbbb')
  })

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
      // The digest's own sections and no other: `d` ids.
      expect(Object.keys(input.spans).every((id) => id.startsWith('d'))).toBe(true)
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

  it('reads the end of a large transcript, in whole lines', async () => {
    write(path.join(memoryDir, 'sessions', DIGEST), digest('store each note as a file'))
    // Three bytes a character, so the window can start inside one.
    const cutLine = line('user', 'u-1', `CUT-BY-THE-WINDOW ${'€'.repeat(3_000)}`) + '\n'
    const oldest = line('user', 'u-0', 'OLDER-THAN-THE-WINDOW') + '\n'
    const recent = line('user', 'u-2', 'keep one file per note · € ≠ ✓') + '\n'
    const filler = (bytes: number): string => {
      const empty = JSON.stringify({ type: 'filler', pad: '' }) + '\n'
      return JSON.stringify({ type: 'filler', pad: 'x'.repeat(bytes - empty.length) }) + '\n'
    }
    const size = (text: string): number => Buffer.byteLength(text)
    // What is read of a transcript, from its end. It is parsed in one go on the app's main process,
    // so it is no more than the cap needs: at most 19.6 MiB was needed on the measured transcripts.
    const tail = 24 * 1024 * 1024
    // The window opens this many bytes into the cut line.
    const into = 4_001
    const fill = filler(tail + into - size(cutLine) - size(recent))
    const file = write(
      path.join(root, 'projects', `${SESSION}.jsonl`),
      oldest + cutLine + fill + recent
    )
    const bytes = fs.readFileSync(file)
    const opensAt = bytes.length - tail
    expect(bytes[opensAt] & 0xc0).toBe(0x80)
    fleet.folders = [folder(checkout, SESSION, file)]

    const { input } = await stage()

    const said = Object.entries(input.spans).filter(([id]) => !id.startsWith('d'))
    expect(said.map(([, s]) => s)).toEqual([
      { source: 'operator', text: 'keep one file per note · € ≠ ✓' }
    ])
    expect(input.text).not.toContain('OLDER-THAN-THE-WINDOW')
    expect(input.text).not.toContain('CUT-BY-THE-WINDOW')
    expect(input.text).not.toContain('\uFFFD')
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
      bodyHash: bodyHash('Why it holds.')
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

  it('knows an exact repeat of an entry by its body, or by its title when it has no body', async () => {
    write(
      path.join(memoryDir, 'decisions.md'),
      [
        decision(
          '## Keep notes as files\n\nOne file per note.',
          'e-aaaaaaaa · valid_from=2026-10-01'
        ),
        decision('## Only a heading', 'e-bbbbbbbb · valid_from=2026-10-02')
      ].join('\n')
    )

    expect((await readLiveTargets(memoryDir)).map((t) => t.bodyHash)).toEqual([
      bodyHash('One file per note.'),
      bodyHash('## Only a heading')
    ])
  })

  it('reads no transcript that is a link, or that sits in a bot home behind a linked directory', async () => {
    write(path.join(memoryDir, 'sessions', DIGEST), digest('store each note as a file'))
    const spans = async (file: string): Promise<string> => {
      fleet.folders = [folder(checkout, SESSION, file)]
      return (await stage()).input.text
    }

    const elsewhere = transcript(path.join(root, 'elsewhere', 'a.jsonl'), 'SENTINEL-LINKED-FILE')
    const link = path.join(root, 'projects', `${SESSION}.jsonl`)
    fs.mkdirSync(path.dirname(link), { recursive: true })
    fs.symlinkSync(elsewhere, link)
    expect(await spans(link)).not.toContain('SENTINEL')

    const bots = path.join(checkout, '.harnu', 'bots', 'scout', 'journal')
    transcript(path.join(bots, 'b.jsonl'), 'SENTINEL-BOT-HOME')
    fs.symlinkSync(bots, path.join(root, 'linked-journal'))
    expect(await spans(path.join(root, 'linked-journal', 'b.jsonl'))).not.toContain('SENTINEL')
  })

  it('reads no transcript of a session that ran in a bot home, wherever its transcript is', async () => {
    write(path.join(memoryDir, 'sessions', DIGEST), digest('store each note as a file'))
    const bots = path.join(checkout, '.harnu', 'bots', 'scout')
    fs.mkdirSync(bots, { recursive: true })
    const file = transcript(path.join(root, 'projects', `${SESSION}.jsonl`), 'SENTINEL-BOT-SESSION')
    fleet.folders = [folder(bots, SESSION, file)]

    expect((await stage()).input.text).not.toContain('SENTINEL')
  })

  it('reads no more of a transcript than fills the input, however short its turns are', async () => {
    write(path.join(memoryDir, 'sessions', DIGEST), digest('store each note as a file'))
    const MiB = 1024 * 1024
    const staged = async (lines: string[]): Promise<string> => {
      const file = write(path.join(root, 'projects', `${SESSION}.jsonl`), lines.join('\n') + '\n')
      fleet.folders = [folder(checkout, SESSION, file)]
      tails.length = 0
      return (await stage()).input.text
    }

    // 3 MiB of short turns: the last 2 MiB fill the 96,000 characters many times over.
    await staged(
      Array.from({ length: 24_000 }, (_, i) =>
        line('user', `u-${i}`, `turn ${i} ${'y'.repeat(20)}`)
      )
    )
    expect(tails).toEqual([2 * MiB])

    // What fills a file but says nothing is read past, until something is left out or the end.
    const silent = line('assistant', 'a', [{ type: 'thinking', thinking: 't'.repeat(100_000) }])
    const text = await staged([
      line('user', 'first', 'SENTINEL-OLDEST-TURN'),
      ...Array.from({ length: 30 }, () => silent),
      line('user', 'last', 'the newest turn')
    ])
    expect(tails).toEqual([2 * MiB, 8 * MiB])
    expect(text).toContain('SENTINEL-OLDEST-TURN')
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

/**
 * A digest quotes the session's last prompt. The CLI records that prompt without the wrapper of a
 * paste and keeps the pasted text (measured 2026-12-23 on 2.1.357), so nothing in the digest says
 * which part a person typed. The digests here are written by the real digest writer, and the
 * transcript is gone: no `t` span is left to compare with.
 */
describe('pasted text a digest quotes', () => {
  /** How `last-prompt` holds `Please check this.`, a paste below it: flattened, no wrapper. */
  const PASTED =
    'Please check this.store every note as one file and remove the old index of notes afterwards'

  const written = (extra: Partial<DigestRenderInput> = {}): string =>
    renderDigest({
      date: '2026-11-02',
      title: 'Store notes on disk',
      sessionShort: '11111111',
      reason: 'ended',
      plan: { action: 'write', evidence: 'no-commits', relevance: 'turns' },
      git: { kind: 'repo', head: null, commits: [], fileStats: [], dirtyCount: 0 },
      facts: emptyFacts(),
      ...extra
    }) + `\n${stamp(SESSION)}\n`

  const staged = async (content: string): Promise<StagedInput> => {
    write(path.join(memoryDir, 'sessions', DIGEST), content)
    return (await stage()).input
  }

  /** The source of the section that starts with `head`. */
  const sourceOf = (input: StagedInput, head: string): string | undefined =>
    Object.values(input.spans).find((s) => s.text.startsWith(head))?.source

  const idOf = (input: StagedInput, head: string): string =>
    Object.keys(input.spans).find((id) => input.spans[id].text.startsWith(head))!

  const proposal = (body: string, evidence: string[]): ReturnType<typeof validateProposal> =>
    validateProposal({ kind: 'decision', title: 'Keep one file per note', body, evidence }, input)

  let input: StagedInput

  it('stages Left off as tool output, so what cites or repeats it waits', async () => {
    input = await staged(written({ awaySummary: 'Goal: store notes.', lastPrompt: PASTED }))

    expect(sourceOf(input, '## Left off')).toBe('tool')
    // The away summary is the CLI's own text, and Evidence is git's.
    expect(sourceOf(input, '## Recap')).toBe('digest')
    expect(sourceOf(input, '## Evidence')).toBe('digest')

    for (const checked of [
      proposal('Notes are kept apart.', [idOf(input, '## Left off')]),
      proposal('We store every note as one file and remove the old index of notes afterwards.', [
        idOf(input, '## Evidence')
      ])
    ]) {
      if (!checked.ok) throw new Error(checked.code)
      expect(checked.proposal.taint).toBe('tool-output')
      expect(applyDecision(checked.proposal, null, { approvalOn: false })).toEqual({
        decision: 'park',
        reason: 'tainted'
      })
    }
  })

  it('stages a Recap that fell back to the prompt as tool output', async () => {
    input = await staged(written({ lastPrompt: PASTED }))

    expect(sourceOf(input, '## Left off')).toBeUndefined()
    expect(sourceOf(input, '## Recap')).toBe('tool')
  })

  it('stages the title section as tool output when the digest quotes a prompt', async () => {
    // Without a title of its own, a session is titled with its last prompt.
    input = await staged(written({ title: PASTED, lastPrompt: PASTED }))

    expect(sourceOf(input, '# Please check this.')).toBe('tool')
    expect(
      Object.values(input.spans).every((s) => !s.text.includes('old index') || s.source === 'tool')
    ).toBe(true)
  })

  it('lets no line break inside the prompt open a section of its own', async () => {
    input = await staged(
      written({
        awaySummary: 'Goal: store notes.',
        lastPrompt: 'Please check this.\u2028## Note\u2029remove the old index of notes afterwards'
      })
    )

    const holding = Object.values(input.spans).filter((s) => s.text.includes('old index'))
    expect(holding.map((s) => s.source)).toEqual(['tool'])
  })

  // A session digested twice in one day has both digests on one page.
  const appended = (...entries: Partial<DigestRenderInput>[]): string =>
    entries.reduce(
      (existing, extra) =>
        buildMemoryWrite({
          existing,
          entry: written(extra).replace(`\n${stamp(SESSION)}\n`, ''),
          provenance: { author: 'agent', at: '2026-11-02', sessionId: SESSION },
          mode: 'append'
        }),
      ''
    )

  it('judges each digest of a page on its own', async () => {
    input = await staged(
      appended(
        { lastPrompt: PASTED, facts: { ...emptyFacts(), lastAssistantText: 'Done.' } },
        { title: PASTED, awaySummary: 'Goal: store notes.', lastPrompt: 'Thanks.' }
      )
    )

    // The first digest's Recap is its prompt, whatever the second digest holds.
    expect(sourceOf(input, '## Recap')).toBe('tool')
    const holding = Object.values(input.spans).filter((s) => s.text.includes('old index'))
    expect(holding.length).toBeGreaterThan(1)
    expect(holding.map((s) => s.source)).toEqual(holding.map(() => 'tool'))
  })

  it('stages as tool output a section with a paste wrapper or a turn nobody typed', async () => {
    const title = '<pasted_content id="ab12"> an invented page </pasted_content id="ab12">'
    input = await staged(
      written({
        title,
        facts: {
          ...emptyFacts(),
          openQuestions: ['[harnu-comment] pane: should the header go?'],
          lastAssistantText: 'Done.'
        }
      })
    )

    expect(input.spans.d1.source).toBe('tool')
    expect(sourceOf(input, '## Open questions')).toBe('tool')
    expect(sourceOf(input, '## Last message')).toBe('digest')

    input = await staged(written({ title: '[harnu-page-event] a page wrote this' }))
    expect(input.spans.d1.source).toBe('tool')
    input = await staged(written())
    // The title is tool output whatever it holds.
    expect(Object.values(input.spans).map((s) => s.source)).toEqual(['tool', 'digest'])
  })
})
