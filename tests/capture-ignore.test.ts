/**
 * `.harnu/capture-ignore` (capture gaps S-7, AC-19): a command naming a listed path is not
 * recorded, and the path is in no digest file list and no `hot.md`. Real git repositories, a real
 * command log and handoff writer, invented transcripts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { mkRealTmp } from './helpers/tmp'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir, getVersion: () => '0.0.0', on: (): void => {} },
  BrowserWindow: { getAllWindows: (): never[] => [] },
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

import { createCaptureIgnore, PATTERN_MAX_CHARS, STEP_BUDGET } from '../src/main/mcp/capture-ignore'
import { loadCaptureIgnore, readSteady } from '../src/main/mcp/capture-ignore-read'
import type { CommandRecord } from '../src/main/mcp/command-log'
import { maskedCommand } from '../src/main/mcp/command-withhold'
import { readTranscriptLines } from '../src/main/mcp/digest-io'
import { createDigestEngine, type DigestEngineDeps } from '../src/main/mcp/digest-engine'
import { emptyFacts, type TranscriptFacts } from '../src/main/mcp/digest-transcript'
import {
  createPromptIndex,
  setPromptIndex,
  type PromptIndex,
  type PromptSession
} from '../src/main/mcp/prompt-index'
import { memoryDirFor } from '../src/main/mcp/memory-core'
import { createHandoffWriter } from '../src/main/memory-handoff'
import { digestRefusal, sessionDigestsStamp } from '../src/main/session-digests'
import { deriveTranscriptTruth } from '../src/main/transcript-truth'
import { useFakeHome } from './helpers/fake-home'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

// The real reader, counted.
vi.mock('../src/main/mcp/digest-io', async (original) => {
  const real = await original<typeof import('../src/main/mcp/digest-io')>()
  return { ...real, readTranscriptLines: vi.fn(real.readTranscriptLines) }
})

useFakeHome()

const T0 = Date.parse('2026-12-20T10:00:00.000Z')
const SID = '7d2ce4e5-af5f-48d9-b20c-ade2f1608e8c'

let tmp: string
let repo: string
let sessions: PromptSession[]
let made: PromptIndex[]
let uuid = 0
let nextSession = 0

const git = (cwd: string, ...args: string[]): string =>
  execFileSync(
    'git',
    ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
  ).trim()

async function write(file: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, content)
}

const listIn = (checkout: string, text: string): Promise<void> =>
  write(path.join(checkout, '.harnu', 'capture-ignore'), text)

function addWorktree(main: string, name: string): string {
  const dir = path.join(main, '.claude', 'worktrees', name)
  git(main, 'worktree', 'add', '-q', '-b', name, dir)
  return dir
}

function newIndex(): PromptIndex {
  const out = createPromptIndex({
    dir: () => path.join(userData.dir, 'prompt-index'),
    sessions: async () => sessions,
    refusal: digestRefusal,
    switchStamp: sessionDigestsStamp,
    now: () => T0 + 86_400_000
  })
  made.push(out)
  return out
}

beforeEach(async () => {
  tmp = mkRealTmp('capture-ignore-')
  userData.dir = path.join(tmp, 'userData')
  await fs.mkdir(userData.dir, { recursive: true })
  sessions = []
  made = []
  repo = path.join(tmp, 'example-web')
  await fs.mkdir(repo, { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  await write(path.join(repo, 'README.md'), 'example\n')
  git(repo, 'add', 'README.md')
  git(repo, 'commit', '-q', '-m', 'first')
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

/** One Bash call and its result. */
function ran(id: string, command: string, stdout: string, over: Rec = {}): Rec[] {
  const at = new Date(T0 + 60_000).toISOString()
  return [
    {
      uuid: `u-${++uuid}`,
      type: 'assistant',
      timestamp: at,
      message: {
        id: `msg_${id}`,
        role: 'assistant',
        content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }]
      },
      ...over
    },
    {
      uuid: `u-${++uuid}`,
      type: 'user',
      timestamp: at,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: id, content: stdout }]
      },
      toolUseResult: { stdout, stderr: '', interrupted: false, isImage: false },
      ...over
    }
  ]
}

async function session(folder: string, records: Rec[]): Promise<PromptSession> {
  const sessionId = `${(++nextSession).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
  const transcriptPath = path.join(tmp, 'projects', 'slug', `${sessionId}.jsonl`)
  await write(transcriptPath, records.map((r) => `${JSON.stringify(r)}\n`).join(''))
  const out = { sessionId, transcriptPath, folder }
  sessions.push(out)
  return out
}

/** Every file under a directory, as one text. */
async function textUnder(dir: string): Promise<string> {
  const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])
  const texts = await Promise.all(
    entries
      .filter((e) => e.isFile())
      .map((e) => fs.readFile(path.join(e.parentPath, e.name), 'utf8'))
  )
  return texts.join('\n')
}

async function records(): Promise<CommandRecord[]> {
  const dir = path.join(userData.dir, 'command-log')
  const names = await fs.readdir(dir).catch((): string[] => [])
  const out: CommandRecord[] = []
  for (const name of names.filter((n) => n.endsWith('.jsonl'))) {
    const text = await fs.readFile(path.join(dir, name), 'utf8')
    for (const line of text.split('\n').slice(1)) {
      if (line) out.push(JSON.parse(line) as CommandRecord)
    }
  }
  return out.sort((a, b) => (a.toolUseId < b.toolUseId ? -1 : 1))
}

/** Indexes the repository and gives the ids of the commands that were recorded. */
async function recorded(): Promise<string[]> {
  await newIndex().refresh(repo)
  return (await records()).map((r) => r.toolUseId)
}

/** A digest of `folder` made by the engine, from evidence that names `files`. */
async function digestOf(folder: string, files: string[]): Promise<string> {
  let page = ''
  const facts: TranscriptFacts = {
    ...emptyFacts(),
    userTurns: 3,
    firstAt: '2026-12-20T09:00:00.000Z',
    lastAt: '2026-12-20T11:00:00.000Z',
    gitCalls: [{ startMs: 0, endMs: Number.MAX_SAFE_INTEGER }]
  }
  const deps: DigestEngineDeps = {
    resolveSession: async () => ({ transcriptPath: '/invented.jsonl', folder }),
    readFacts: async () => ({ facts, offset: 1 }),
    readTruth: async () => deriveTranscriptTruth([]),
    gatherGit: async () => ({
      kind: 'repo',
      head: 'a'.repeat(40),
      commits: [
        { hash: 'a'.repeat(40), shortHash: 'aaaaaaaa', committedAt: T0 / 1000, subject: 's' }
      ],
      fileStats: files.map((file) => ({ file, added: 2, deleted: 1 })),
      dirtyCount: 0
    }),
    writeDigest: async (_folder, _page, entry) => {
      page = entry
      return { ok: true }
    },
    captureRefusal: async () => null,
    writeHandoff: async () => {},
    memoryCheckout: async () => repo,
    now: () => T0,
    setTimer: () => 0,
    clearTimer: () => {}
  }
  const engine = createDigestEngine(deps)
  await engine.digestNow(SID, 'ended')
  engine.close()
  return page
}

async function hotOf(folder: string): Promise<string> {
  await createHandoffWriter({
    now: () => T0,
    locale: () => 'en',
    prs: async () => null,
    log: () => {}
  })(folder, SID)
  return fs.readFile(path.join(memoryDirFor(repo), 'hot.md'), 'utf8')
}

// ---- AC-19 --------------------------------------------------------------------

describe('paths left out', () => {
  it('an ignored path is left out', async () => {
    await listIn(repo, '# what stays out\n\nvault-data/\n*.ledger\n')
    await write(path.join(repo, 'vault-data', 'customers.csv'), 'a\n')
    await write(path.join(repo, 'books', 'q3 totals.ledger'), 'a\n')
    await write(path.join(repo, 'src', 'app.ts'), 'a\n')
    git(repo, 'add', 'vault-data', 'books', 'src')
    git(repo, 'commit', '-q', '-m', 'add files')
    for (const file of ['vault-data/customers.csv', 'books/q3 totals.ledger', 'src/app.ts']) {
      await fs.appendFile(path.join(repo, file), 'b\n')
    }
    const wt = addWorktree(repo, 'wt')

    await session(repo, [
      ...ran('t01', 'wc -l vault-data/customers.csv', 'quokka 3'),
      ...ran('t02', 'cd src && wc -l ../vault-data/customers.csv', 'quokka 3'),
      ...ran('t03', `wc -l "books/q3 totals.ledger"`, 'quokka 1'),
      ...ran('t04', `wc -l ${repo}/vault-data/customers.csv`, 'quokka 1'),
      ...ran('t05', 'wc -l ./vault-data/customers.csv', 'quokka 1'),
      ...ran('t06', 'bash -c "cd vault-data && ls"', 'quokka'),
      ...ran('t07', 'node load.js --from=vault-data/customers.csv', 'quokka'),
      ...ran('t08', 'wc -l src/app.ts', 'numbat 9'),
      ...ran('t09', 'npm test', 'numbat ok'),
      // Names no listed path, shows one.
      ...ran('t10', 'git status --short', ' M vault-data/customers.csv\n M src/app.ts')
    ])
    await session(wt, [
      ...ran('t20', `wc -l ${wt}/vault-data/customers.csv`, 'quokka 1'),
      ...ran('t21', `wc -l ${repo}/vault-data/customers.csv`, 'quokka 1'),
      ...ran('t22', 'cat README.md', 'numbat example')
    ])

    expect(await recorded()).toEqual(['t08', 't09', 't10', 't22'])
    const log = await textUnder(path.join(userData.dir, 'command-log'))
    for (const name of ['vault-data', 'customers', '.ledger', 'quokka']) {
      expect(log).not.toContain(name)
    }
    expect((await records()).find((r) => r.toolUseId === 't10')!.output).toBe('')

    const digest = await digestOf(repo, [
      'vault-data/customers.csv',
      'books/q3 totals.ledger',
      'src/{app.ts => main.ts}',
      'src/app.ts'
    ])
    expect(digest).toContain('**Files (2, +4/−2)**')
    expect(digest).toContain('src/app.ts')
    expect(digest).not.toMatch(/vault-data|customers|ledger/)

    const hot = await hotOf(repo)
    expect(hot).toContain('src/app.ts')
    expect(hot).not.toMatch(/vault-data|customers|ledger/)
  })

  it('judges a command as written, and masks only what is kept', async () => {
    await listIn(repo, 'vault-data\n')
    const value = 'Q7mfTbnR2x'
    const inValue = 'echo vault-data/key | sudo -S apt update'
    const besideValue = `mysql -u app -p${value} shop < vault-data/dump.sql`
    // The mask takes the listed name out of the first one: judged after it, the list would miss it.
    expect(maskedCommand(inValue).command).not.toContain('vault-data')
    expect(maskedCommand(besideValue).command).not.toContain(value)

    await session(repo, [
      ...ran('t01', inValue, 'numbat'),
      ...ran('t02', besideValue, 'numbat'),
      ...ran('t03', `echo ${value} | sudo -S apt update`, 'numbat')
    ])

    expect(await recorded()).toEqual(['t03'])
    const log = await textUnder(path.join(userData.dir, 'command-log'))
    expect(log).not.toContain('vault-data')
    expect(log).not.toContain(value)
  })

  it('leaves a renamed or quoted git name out of a digest', async () => {
    await listIn(repo, 'vault-data\n')
    const digest = await digestOf(repo, [
      'vault-data/{a.csv => b.csv}',
      'src/{old.ts => vault-data}/c.ts',
      'vault-data/d.csv => public/d.csv',
      '"vault-data/caf\\303\\251.csv"',
      'src/keep.ts'
    ])
    expect(digest).toContain('**Files (1, +2/−1)**')
    expect(digest).not.toContain('vault-data')
  })

  const ROOT = '/work/proj'
  const WT = '/work/proj/.claude/worktrees/wt'
  const rulesOf = (text: string, caseless = false): ReturnType<typeof createCaptureIgnore> =>
    createCaptureIgnore(text, { roots: [WT, ROOT], home: '/work', caseless })

  it('knows a path in every form it is named', () => {
    const rules = rulesOf('data/private\nnotes/**/draft?.md\n*.p[0-9]x\nmy files/\n/top.txt\n')
    const named: [command: string, cwd?: string][] = [
      ['cat data/private'],
      ['cat data/private/a.csv'],
      ['cat ./data/private/a.csv'],
      ['cat data//./private/a.csv'],
      ['cat src/../data/private/a.csv'],
      ['cat private/a.csv', `${ROOT}/data`],
      ['cd data && cat private/a.csv'],
      ['cd data; cd private; ls'],
      ['(cd data && head private/a.csv)'],
      ['pushd data/private'],
      ['git -C data status private'],
      ['cat ../data/private/a.csv', `${ROOT}/src`],
      ['cat ../../../data/private/a.csv', `${WT}`],
      [`cat ${ROOT}/data/private/a.csv`],
      [`cat ${WT}/data/private/a.csv`, WT],
      [`cat ${ROOT}/data/private/a.csv`, WT],
      [`cat ${ROOT}/.claude/worktrees/other/data/private/a.csv`],
      ['cat ~/proj/data/private/a.csv'],
      ['cat $HOME/proj/data/private/a.csv'],
      ['cat $PWD/data/private/a.csv'],
      ['cat $ROOT/data/private/a.csv'],
      ['cat $(git rev-parse --show-toplevel)/data/private/a.csv'],
      ['cat "data/private/a b.csv"'],
      ["cat 'data/private'"],
      ['cat data/priv\\ate'],
      ['cat da"ta"/private'],
      ['ls "my files"'],
      ['cat my\\ files/x'],
      ['cp x.txt data/private/'],
      ['echo hi > data/private/out'],
      ['echo hi >data/private/out'],
      ['sort -o data/private/out x'],
      ['tar -czf a.tgz -C data private'],
      ['curl -F file=@data/private/a.csv https://example.invalid'],
      ['git show HEAD:data/private/a.csv'],
      ['grep -n x data/private/a.csv:3'],
      ['python -c "print(open(\'data/private/a.csv\').read())"'],
      ['ssh host "cat data/private/a.csv"'],
      ["bash <<'EOF'\ncat data/private/a.csv\nEOF"],
      ['cat data/private/a.csv "unclosed'],
      ['cat data/*'],
      ['cat data/priv*'],
      ['cat data/{private,other}/a.csv'],
      ['cat notes/draft1.md'],
      ['cat notes/a/b/draft2.md'],
      ['ls keys/server.p1x'],
      ['cat top.txt'],
      [`cat ${ROOT}/top.txt`]
    ]
    for (const [command, cwd] of named) {
      expect(rules.command(command, cwd ?? ROOT), command).toBe('out')
    }
    const other = [
      'cat data/public/a.csv',
      'cat data/privateer',
      'cat notes/draft10.md',
      'cat docs/top.txt',
      'ls keys/server.pem',
      'npm test',
      'cat src/app.ts',
      'echo *',
      "grep -rE '[A-Za-z0-9_-]*' src",
      'ls -la'
    ]
    for (const command of other) expect(rules.command(command, ROOT), command).toBe('keep')
  })

  it('matches upper and lower case only where the disk ignores it', () => {
    expect(rulesOf('Data/Private\n').command('cat data/private/a', ROOT)).toBe('keep')
    expect(rulesOf('Data/Private\n', true).command('cat data/private/a', ROOT)).toBe('out')
    expect(rulesOf('data/private\n', true).command(`cat /WORK/Proj/DATA/Private`, ROOT)).toBe('out')
  })

  it('ignores blank lines, comments and re-inclusions, and reads brackets as written too', () => {
    const rules = rulesOf('\n  \n# data\n!data/keep\ndata\napp/[id]/key.ts\n\\#odd\n')
    expect(rules.command('cat data/keep', ROOT)).toBe('out')
    expect(rules.command("cat 'app/[id]/key.ts'", ROOT)).toBe('out')
    expect(rules.command('cat app/i/key.ts', ROOT)).toBe('out')
    expect(rules.command("cat '#odd'", ROOT)).toBe('out')
    expect(rules.command('cat README.md', ROOT)).toBe('keep')
    expect(rulesOf('# only a comment\n\n').command('cat data', ROOT)).toBe('keep')
  })

  it('leaves the output out where a path cannot be told', () => {
    const rules = rulesOf('src/*.local.ts\n')
    expect(rules.command('cat src/*.ts', ROOT)).toBe('no-output')
    expect(rules.command('head -n 3 src/$F.ts', ROOT)).toBe('no-output')
    expect(rules.command('vitest run tests/*.test.ts', ROOT)).toBe('keep')
    expect(rules.shows('==> src/db.local.ts <==\nx', 'x', 'npm run dump', ROOT)).toBe(true)
    expect(rules.shows('src/db.local.ts:3:x', 'src/db.local.ts:3:x', 'npm run dump', ROOT)).toBe(
      true
    )
    expect(
      rules.shows('diff --git a/src/db.local.ts b/src/db.local.ts', '', 'git diff', ROOT)
    ).toBe(true)
    expect(rules.shows('./db.local.ts', './db.local.ts', 'cd src && find .', ROOT)).toBe(true)
    expect(rules.shows('all 3 passed', 'all 3 passed', 'npm test', ROOT)).toBe(false)
  })

  it('is bounded by steps, however long or nested a pattern or a command is', () => {
    const stars = `${'*a'.repeat(200)}*b`
    const deep = `${'**/a/'.repeat(90)}b`
    const rules = rulesOf(`${stars}\n${deep}\n`)
    const long = 'a'.repeat(4_000)
    const command = `cat ${long} ${'a/'.repeat(2_000)}c ${long}x/${long}y`
    // Too much to work through: the command is left out rather than let through.
    expect(rules.command(command, ROOT)).toBe('out')
    expect(rules.steps()).toBeGreaterThan(0)
    expect(rules.steps()).toBeLessThanOrEqual(STEP_BUDGET + PATTERN_MAX_CHARS * 2)
    // A pattern over the cap, or braces that multiply, make the list one that cannot be applied.
    expect(rulesOf(`${'x'.repeat(PATTERN_MAX_CHARS + 1)}\n`).all).toBe(true)
    expect(rulesOf(`${'{a,b}'.repeat(20)}\n`).all).toBe(true)
  })

  it('leaves everything out when the list cannot be applied', async () => {
    const calls = [...ran('t01', 'npm test', 'numbat')]
    await session(repo, calls)
    const file = path.join(repo, '.harnu', 'capture-ignore')

    // A line that is no valid glob.
    await listIn(repo, 'data\nbroken[\n')
    expect(await recorded()).toEqual([])
    expect(await digestOf(repo, ['src/app.ts'])).not.toContain('src/app.ts')

    // Something that cannot be read where the file should be.
    await fs.rm(file)
    await fs.mkdir(file)
    expect(await recorded()).toEqual([])

    // A link that git tracks is not followed, as the memory follows none.
    await fs.rm(file, { recursive: true })
    await write(path.join(tmp, 'outside'), 'nothing-here\n')
    await fs.symlink(path.join(tmp, 'outside'), file)
    git(repo, 'add', '-f', '.harnu/capture-ignore')
    expect((await loadCaptureIgnore(repo, repo)).all).toBe(true)
    expect(await recorded()).toEqual([])

    // Put right, what was not read is read now.
    git(repo, 'rm', '-q', '--cached', '.harnu/capture-ignore')
    await fs.rm(file)
    await listIn(repo, 'data\n')
    expect(await recorded()).toEqual(['t01'])
  })

  it('keeps the output of a command whose quoted text is only prose', () => {
    const rules = rulesOf('data/private\n')
    expect(rules.command(`git commit -m "it doesn't break the build"`, ROOT)).toBe('keep')
    expect(rules.command(`cat "src/app.ts`, ROOT)).toBe('no-output')
  })

  it('withholds only where a reader may reach a listed file', () => {
    const rules = rulesOf('vault-data\n*.ledger\n')
    for (const command of [
      'grep "$name" src/app.ts',
      'sed -i "s/$a/$b/" src/app.ts',
      'grep -r total src/*.ts',
      'cd "$SOMEWHERE" && npm test',
      'gh pr view $n'
    ]) {
      expect(rules.command(command, ROOT), command).toBe('keep')
    }
    for (const command of [
      'grep -e total "$file"',
      'grep total "$file"',
      'cat src/*',
      'cat src/*.l*',
      'cd "$SOMEWHERE" && cat totals.txt'
    ]) {
      expect(rules.command(command, ROOT), command).toBe('no-output')
    }
  })

  it('follows a link of a worktree into its own repository', async () => {
    await listIn(repo, 'vault-data\n')
    const wt = addWorktree(repo, 'wt')
    await fs.symlink(path.join(repo, '.harnu'), path.join(wt, '.harnu'))
    const rules = await loadCaptureIgnore(wt, repo)
    expect(rules.all).toBe(false)
    expect(rules.command('ls vault-data', wt)).toBe('out')
  })

  it('reads the main checkout’s list in a worktree without one', async () => {
    await listIn(repo, 'vault-data\n')
    const wt = addWorktree(repo, 'wt')
    expect((await loadCaptureIgnore(wt, repo)).command('ls vault-data', wt)).toBe('out')
    await listIn(wt, 'other\n')
    expect((await loadCaptureIgnore(wt, repo)).command('ls vault-data', wt)).toBe('keep')
    expect((await loadCaptureIgnore(wt, repo)).command('ls other', wt)).toBe('out')
    // A folder that is gone answers with the main checkout's.
    expect(
      (await loadCaptureIgnore(path.join(tmp, 'gone'), repo)).command('ls vault-data', repo)
    ).toBe('out')
    await fs.rm(path.join(repo, '.harnu', 'capture-ignore'))
    expect((await loadCaptureIgnore(repo, repo)).active).toBe(false)
  })
})

// ---- The check of 794d4d691 ----------------------------------------------------

const ROOT = '/work/proj'
const rulesFor = (
  text: string,
  over: Partial<Parameters<typeof createCaptureIgnore>[1]> = {}
): ReturnType<typeof createCaptureIgnore> =>
  createCaptureIgnore(text, { roots: [ROOT], home: '/work', caseless: false, ...over })

const commandLog = (): Promise<string> => textUnder(path.join(userData.dir, 'command-log'))
const sh = (command: string): string =>
  execFileSync('sh', ['-c', command], { cwd: repo, encoding: 'utf8' })

/** Two listed folders, with a space and an `@` in their names, committed. */
async function listedFolders(): Promise<void> {
  await listIn(repo, 'my files/\nteam@acme/\n')
  for (const f of ['my files/a.txt', 'team@acme/b.txt']) await write(path.join(repo, f), 'old\n')
  git(repo, 'add', 'my files', 'team@acme')
  git(repo, 'commit', '-q', '-m', 'add')
}

describe('a listed path after a prefix, in an output, on Windows', () => {
  it('a command naming a listed path after a prefix is not recorded', async () => {
    await listedFolders()
    const calls = ['git show "HEAD:my files/a.txt"', 'git show HEAD:team@acme/b.txt']
    await session(
      repo,
      calls.flatMap((c, i) => ran(`x0${i}`, c, sh(c)))
    )
    await recorded()
    expect(await records()).toEqual([])
  })

  it('a diff of a listed file does not keep its lines', async () => {
    await listedFolders()
    await write(path.join(repo, 'my files', 'a.txt'), 'quokka-line\n')
    await session(repo, ran('x10', 'git diff', sh('git diff')))
    await recorded()
    expect(await commandLog()).not.toContain('quokka-line')
  })

  it('reads a path out of every prefix a word can carry', () => {
    const rules = rulesFor('my files/\nsecret plan.md\ndata=2024/\nteam@acme/\n')
    for (const command of [
      'git show "HEAD:my files/a.txt"',
      'git show HEAD:my\\ files/a.txt',
      'curl -F "file=@my files/a.txt" https://example.invalid',
      'tool --file="my files/a.txt"',
      'tool "--out=my files/a.txt"',
      'rsync "host:my files/a.txt" .',
      'scp "host:/work/proj/secret plan.md" .',
      'git log -p -- ":(top)my files"',
      'git diff -- ":/secret plan.md"',
      'python3 -c "print(open(\'my files/a.txt\').read())"',
      'cat data=2024/a',
      'tool --in=data=2024/a',
      'tool --file=team@acme/a',
      'grep -n total "my files/a.txt:3"'
    ]) {
      expect(rules.command(command, ROOT), command).toBe('out')
    }
  })

  const octal = '"a/caf\\303\\251/menu.txt" "b/caf\\303\\251/menu.txt"'
  const listed = 'vault-data/\nmy vault/\nsecret plan.md\ncaf\u00e9/\n(private)/\nteam@acme/\n'

  it('reads the paths of an output from the whole line', () => {
    const rules = rulesFor(listed)
    for (const [command, output] of [
      ['grep -rn quokka .', './my vault/keys.txt:3:quokka value'],
      ['rg -n quokka', 'my vault/keys.txt:3:7:quokka value'],
      [
        'git diff',
        'diff --git a/my vault/keys.txt b/my vault/keys.txt\n--- a/my vault/keys.txt\t\n+quokka'
      ],
      ['git diff', `diff --git ${octal}\n@@ -1 +1 @@\n+quokka`],
      ['git status --short', ' M "caf\\303\\251/menu.txt"'],
      ['git status --short', 'R  README.md -> secret plan.md'],
      ['git status', '\tmodified:   secret plan.md'],
      ['git diff --stat', ' secret plan.md | 2 +-'],
      ['ls', 'README.md\nmy vault\nsrc'],
      ['ls -la', 'drwxr-xr-x 2 u u 4096 Dec 30 09:00 my vault'],
      ['tree', '.\n\u2514\u2500\u2500 my vault\n    \u2514\u2500\u2500 keys.txt'],
      ['find . -type f', './team@acme/keys.txt\n./src/app.ts'],
      ['grep -rh quokka .', 'quokka value of a listed file'],
      ['git grep -h quokka', 'quokka value of a listed file'],
      ['npm test', 'FAIL vault-data/c.test.ts']
    ]) {
      expect(rules.shows(output, output, command, ROOT), output).toBe(true)
    }
    for (const [command, output] of [
      ['git diff', 'diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+quokka'],
      ['grep -rn quokka .', './src/app.ts:3:quokka'],
      ['git status --short', ' M src/app.ts'],
      ['ls', 'README.md\nsrc'],
      ['npm test', 'all 3 passed']
    ]) {
      expect(rules.shows(output, output, command, ROOT), output).toBe(false)
    }
    // A search told to leave the names out loses its output, over a subfolder too.
    const plain = rulesFor('vault-data/\n')
    expect(plain.shows('quokka', 'quokka', 'grep -rh quokka src', ROOT)).toBe(true)
  })

  it('reads a path as Git Bash writes it on Windows', () => {
    const rules = createCaptureIgnore('vault-data\n', {
      roots: ['C:\\work\\proj'],
      home: 'C:\\Users\\u',
      caseless: true,
      platform: 'win32'
    })
    for (const command of [
      'cat vault-data/x',
      'cat C:/work/proj/vault-data/x',
      'cat "C:\\work\\proj\\vault-data\\x"',
      "cat 'C:\\work\\proj\\vault-data\\x'",
      'cat "vault-data\\x"',
      'cat /c/work/proj/vault-data/x',
      'cd /c/work/proj/vault-data && cat a',
      'cat C:/WORK/PROJ/VAULT-DATA/x'
    ]) {
      expect(rules.command(command, 'C:\\work\\proj'), command).toBe('out')
    }
  })
})

describe('ordinary lines and ordinary commands', () => {
  const files = [
    'src/app.ts',
    'src/main/index.ts',
    'README.md',
    'package.json',
    'tests/a.test.ts',
    'docs/guide.md',
    '.github/workflows/ci.yml',
    'src/renderer/App.vue',
    'src/generator/x.ts',
    'scripts/release.mjs'
  ]
  const harmless = [
    ...files.flatMap((f) =>
      [
        'cat',
        'head -20',
        'wc -l',
        'git log --oneline --',
        'git diff',
        'npx prettier --write',
        'npx eslint',
        'sed -n 1,80p',
        'stat',
        'rm -f'
      ].map((c) => `${c} ${f}`)
    ),
    ...['src', 'tests', 'docs', 'scripts', '.'].flatMap((d) =>
      ['ls', 'ls -la', 'grep -rn TODO', 'find', 'du -sh', 'rg -n export', 'git status --short'].map(
        (c) => `${c} ${d}`
      )
    ),
    'npm test',
    'npm run build',
    'npm run typecheck',
    'npm run lint',
    'npm ci',
    'git status',
    'git log --oneline -5',
    'git commit -m "fix the data loading on first paint"',
    'git commit -m "chore: build config"',
    'git push -u origin HEAD',
    'gh pr view 12',
    'node -e "console.log(process.version)"',
    'node -e \'console.log(require("./package.json").version)\'',
    'python3 -c "print(1)"',
    'echo "no data yet"',
    'echo done',
    'npm run test -- --run',
    'docker compose up -d',
    'curl -s http://localhost:3000/api/data',
    'jq .scripts package.json',
    'cat package.json | grep build',
    'grep -rn "data" src',
    'grep -rn "console.log" src',
    'grep -rn "build" package.json',
    'tsc --noEmit',
    'vitest run tests/a.test.ts',
    'git diff --stat',
    'git fetch origin',
    'npx vite build',
    'cd src && ls',
    'cd tests && npx vitest run',
    'ssh host "uptime"',
    'which node',
    'env FOO=1 npm test',
    'sqlite3 app.db "select data from t"',
    'git show HEAD --stat',
    'make build',
    'cargo build',
    'grep -rn "\\.log" src',
    'tail -f /var/log/syslog'
  ]
  const nothingThere = { isDir: (): boolean => false }

  it('leaves out at most one of 175 harmless commands', () => {
    expect(harmless).toHaveLength(175)
    const rules = rulesFor('build/\n*.log\ndata\nsrc/gen/**\n', nothingThere)
    const lost = harmless.filter((c) => rules.command(c, ROOT) === 'out')
    expect(lost.length, lost.join('\n')).toBeLessThanOrEqual(1)
    // A quoted text that names a listed word costs the output, not the command.
    expect(harmless.filter((c) => rules.command(c, ROOT) === 'no-output')).toEqual([
      'git commit -m "fix the data loading on first paint"',
      'echo "no data yet"',
      'sqlite3 app.db "select data from t"'
    ])
  })

  it('takes a piece of code for no path, in a command or an output', () => {
    const rules = rulesFor('*.log\ndata\n', nothingThere)
    for (const line of [
      'src/a.ts:3:  console.log(x)',
      '  console.log hello',
      'Math.log(2) at app.ts',
      'event.data is undefined',
      'response.data.items'
    ]) {
      expect(rules.shows(line, line, 'npm test', ROOT), line).toBe(false)
    }
    expect(rules.command('node -e "console.log(Math.log(2))"', ROOT)).toBe('keep')
    expect(rules.command('tail -n 1 app.log', ROOT)).toBe('out')
    expect(rules.shows('> app.log', '> app.log', 'ls', ROOT)).toBe(true)
  })

  it('takes a line ending in / for a folder', () => {
    const none = rulesFor('build/\n', nothingThere)
    expect(none.command('npm run build', ROOT)).toBe('keep')
    expect(none.command('ls build/', ROOT)).toBe('out')
    expect(none.command('cat build/a.js', ROOT)).toBe('out')
    expect(none.file('src/build')).toBe(false)
    expect(none.file('src/build/a.js')).toBe(true)
    const there = rulesFor('build/\n', { isDir: (p) => p === `${ROOT}/build` })
    expect(there.command('du -sh build', ROOT)).toBe('out')
    expect(there.command('cd build && ls', ROOT)).toBe('out')
  })

  it('matches a path from the top of its worktree, never the folder the worktree stands in', () => {
    const WT = `${ROOT}/.claude/worktrees/fix-secret-scan`
    const SIBLING = '/work/proj-secret'
    const rules = rulesFor('*secret*\n.*\nvault-data\n', { roots: [WT, ROOT, SIBLING] })
    for (const command of ['npm test', 'cat src/app.ts', `cat ${WT}/src/app.ts`]) {
      expect(rules.command(command, WT), command).toBe('keep')
    }
    expect(rules.command(`cat ${SIBLING}/src/app.ts`, ROOT)).toBe('keep')
    expect(rules.command('cat vault-data/x', WT)).toBe('out')
    expect(rules.command(`cat ${SIBLING}/vault-data/x`, ROOT)).toBe('out')
  })

  it('knows the other worktrees of the repository, wherever they stand', async () => {
    await listIn(repo, 'vault-data\n')
    const sibling = path.join(tmp, 'example-web-sib')
    git(repo, 'worktree', 'add', '-q', '-b', 'sib', sibling)
    const rules = await loadCaptureIgnore(repo, repo)
    expect(rules.command('cat ../example-web-sib/vault-data/x', repo)).toBe('out')
    expect(rules.command(`cat ${sibling}/vault-data/x`, repo)).toBe('out')
  })
})

describe('a list that cannot be applied', () => {
  it('holds the reading of a session whose command ran under a broken list', async () => {
    await listIn(repo, 'vault-data\n')
    const wt = addWorktree(repo, 'wt')
    await listIn(wt, 'broken[\n')
    await session(repo, ran('h01', 'npm test', 'numbat', { cwd: wt }))
    expect(await recorded()).toEqual([])
    await listIn(wt, 'vault-data\n')
    expect(await recorded()).toEqual(['h01'])
  })

  it('is said where the file list would stand, in the digest and in hot.md', async () => {
    await listIn(repo, '# mine\nvault-data\nbroken[\n')
    const said =
      '`.harnu/capture-ignore` cannot be applied (line 3): no command is recorded and no file is listed until it is mended.'
    await fs.appendFile(path.join(repo, 'README.md'), 'more\n')
    expect(await digestOf(repo, ['src/app.ts'])).toContain(said)
    expect(await hotOf(repo)).toContain(said)

    await fs.rm(path.join(repo, '.harnu', 'capture-ignore'))
    await fs.mkdir(path.join(repo, '.harnu', 'capture-ignore'))
    const unread = await digestOf(repo, ['src/app.ts'])
    expect(unread).toContain('`.harnu/capture-ignore` cannot be applied: no command is recorded')
  })

  it('follows a person’s own link, as the memory does', async () => {
    await write(path.join(tmp, 'dotfiles', 'capture-ignore'), 'vault-data\n')
    await fs.symlink(path.join(tmp, 'dotfiles'), path.join(repo, '.harnu'))
    const rules = await loadCaptureIgnore(repo, repo)
    expect(rules.all).toBe(false)
    expect(rules.command('ls vault-data', repo)).toBe('out')
  })

  it('refuses a list over the size or the pattern cap', async () => {
    await listIn(repo, `vault-data\n${'# filler\n'.repeat(8_000)}`)
    expect((await loadCaptureIgnore(repo, repo)).all).toBe(true)
    await listIn(repo, Array.from({ length: 501 }, (_, i) => `n${i}`).join('\n'))
    expect((await loadCaptureIgnore(repo, repo)).all).toBe(true)
  })

  it('reads lines that end in a bare carriage return', () => {
    expect(rulesFor('other\rvault-data\r').command('ls vault-data', ROOT)).toBe('out')
  })

  it('asks again when the file changed while it was read', () => {
    const sizes = [3, 10, 10, 10]
    const texts = ['vau', 'vault-data']
    const read = readSteady(
      () => ({ size: sizes.shift()!, mtimeMs: 1 }),
      () => texts.shift()!
    )
    expect(read).toBe('vault-data')
    let size = 0
    const never = readSteady(
      () => ({ size: ++size, mtimeMs: 1 }),
      () => 'vau'
    )
    expect(never).toBe(false)
  })

  it('counts the work on paths as steps, however long the command', () => {
    const rules = rulesFor('data\n')
    const moves = Array.from({ length: 120 }, (_, i) => `cd /o${i}`).join(';')
    const words = Array.from({ length: 28_000 }, (_, i) => `w${i}`).join(' ')
    expect(rules.command(`${moves}; echo ${words}`, ROOT)).toBe('out')
    expect(rules.steps()).toBeLessThanOrEqual(STEP_BUDGET + PATTERN_MAX_CHARS * 2)
  })
})

describe('what a fault would let through', () => {
  const evidence = (page: { entry: string }): DigestEngineDeps => ({
    resolveSession: async () => null,
    readFacts: async () => ({
      facts: {
        ...emptyFacts(),
        userTurns: 3,
        answered: true,
        firstAt: '2026-12-20T09:00:00.000Z',
        lastAt: '2026-12-20T11:00:00.000Z',
        gitCalls: [{ startMs: 0, endMs: Number.MAX_SAFE_INTEGER }]
      },
      offset: 1
    }),
    readTruth: async () => deriveTranscriptTruth([]),
    gatherGit: async () => ({
      kind: 'repo',
      head: 'a'.repeat(40),
      commits: [
        { hash: 'a'.repeat(40), shortHash: 'aaaaaaaa', committedAt: T0 / 1000, subject: 's' }
      ],
      fileStats: ['vault-data/x.csv', 'src/app.ts'].map((file) => ({ file, added: 1, deleted: 0 })),
      dirtyCount: 0
    }),
    writeDigest: async (_folder, _page, entry) => {
      page.entry = entry
      return { ok: true }
    },
    captureRefusal: async () => null,
    writeHandoff: async () => {},
    memoryCheckout: async () => repo,
    now: () => T0,
    setTimer: () => 0,
    clearTimer: () => {}
  })

  it('filters the digest of a removed folder and of an imported session', async () => {
    await listIn(repo, 'vault-data\n')
    const gone = path.join(tmp, 'gone')
    const args = {
      sessionId: SID,
      transcriptPath: '/invented.jsonl',
      folder: gone,
      memoryFolder: repo,
      branch: 'main'
    }
    const orphan = { entry: '' }
    const engine = createDigestEngine(evidence(orphan))
    await engine.digestTranscriptInto(args)
    engine.close()
    const imported = { entry: '' }
    const second = createDigestEngine(evidence(imported))
    await second.importSession({ ...args, gone: true, title: 't', mtimeMs: T0 })
    second.close()
    for (const { entry } of [orphan, imported]) {
      expect(entry).toContain('src/app.ts')
      expect(entry).not.toContain('vault-data')
    }
  })

  it('asks again about a call that waited for its result', async () => {
    const [call, answer] = ran('w01', 'ls vault-data', 'quokka')
    const s = await session(repo, [call])
    const index = newIndex()
    await index.refresh(repo)
    await listIn(repo, 'vault-data\n')
    await fs.appendFile(s.transcriptPath, `${JSON.stringify(answer)}\n`)
    await index.refresh(repo)
    expect(await records()).toEqual([])
  })

  it('knows a checkout reached through a link by its real name', async () => {
    await listIn(repo, 'vault-data\n')
    const link = path.join(tmp, 'link')
    await fs.symlink(repo, link)
    const rules = await loadCaptureIgnore(link, link)
    expect(rules.command(`cat ${repo}/vault-data/x`, link)).toBe('out')
  })

  it('ignores case where the disk does', async () => {
    await listIn(repo, 'vault-data\n')
    const file = path.join(repo, '.harnu', 'capture-ignore')
    await fs.link(file, path.join(repo, '.harnu', 'CAPTURE-IGNORE'))
    const rules = await loadCaptureIgnore(repo, repo)
    expect(rules.command('ls VAULT-DATA', repo)).toBe('out')
  })

  it('leaves out a cut output whose start shows a listed file', async () => {
    await listIn(repo, 'vault-data\n')
    const [call, answer] = ran('p01', 'npm run dump', '')
    const content =
      '<persisted-output>\nOutput too large. Full output saved to: /x\n\nPreview (first 2KB):\n' +
      'vault-data/a.csv:1:quokka\nmore\n...\n</persisted-output>'
    const cut = {
      ...answer,
      toolUseResult: undefined,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'p01', content }]
      }
    }
    await session(repo, [call, cut])
    expect(await recorded()).toEqual(['p01'])
    expect((await records())[0].output).toBe('')
  })
})

// ---- The second look, at 9a519da8e ---------------------------------------------

describe('a listed name whose role is not known', () => {
  const bash = (c: string): string =>
    execFileSync('bash', ['-c', c], { cwd: repo, encoding: 'utf8' })

  it.each([
    'bash <<< "cat ledger.txt"',
    'echo "cat ledger.txt" | bash',
    "echo 'cat ledger.txt' | sh",
    "script -qc 'cat ledger.txt' /dev/null",
    "env -S 'cat ledger.txt'",
    "git show HEAD:$'ledger.txt'",
    "git show HEAD:$'my files/a.txt'"
  ])('keeps no text of %s', async (command) => {
    await listIn(repo, 'ledger.txt\nmy files/\n')
    await write(path.join(repo, 'ledger.txt'), 'owner: quokka\n')
    await write(path.join(repo, 'my files', 'a.txt'), 'owner: quokka\n')
    git(repo, 'add', '-f', 'ledger.txt', 'my files/a.txt')
    git(repo, 'commit', '-q', '-m', 'add')
    await session(repo, ran('q1', command, bash(command)))
    await recorded()
    expect(await commandLog()).not.toContain('quokka')
  })

  const rules = (): ReturnType<typeof createCaptureIgnore> => rulesFor('ledger.txt\n*.csv\n')

  it('leaves out a quoted text handed to a shell or to a reader of files', () => {
    for (const command of [
      'concurrently "cat ledger.txt" "npm start"',
      'concurrently "git show HEAD:ledger.txt"',
      'printf "cat ledger.txt\\n" | ssh host',
      "env -S 'git show HEAD:ledger.txt'",
      'bash <<< "git show HEAD:ledger.txt"',
      'echo "git show HEAD:ledger.txt" | sh',
      'script -qc "git show HEAD:ledger.txt" /dev/null',
      'powershell -c "Get-Content ledger.txt"'
    ]) {
      expect(rules().command(command, ROOT), command).toBe('out')
    }
  })

  it('keeps the command and not its output for any other quoted text', () => {
    for (const command of [
      'concurrently "git show ledger.txt"',
      'psql -c "\\copy t from people.csv csv"',
      'git commit -m "drop ledger.txt"',
      'docker run -e "ENV_FILE=ledger.txt now" img',
      'psql <<EOF\n\\copy t from people.csv\nEOF'
    ]) {
      expect(rules().command(command, ROOT), command).toBe('no-output')
    }
    expect(rules().command('git commit -m "fix the loader"', ROOT)).toBe('keep')
  })

  it('reads $-quotes as the word they stand for', () => {
    for (const command of [
      "cat $'ledger\\x2etxt'",
      "tool $'ledger.txt'",
      'tool $"ledger.txt"',
      "grep 'x$' src/a.ts && cat $'ledger.txt'",
      "cat <<EOF\ndon't\nEOF\ngit show HEAD:$'ledger.txt'"
    ]) {
      expect(rules().command(command, ROOT), command).toBe('out')
    }
    expect(rules().command("cat $'src/app.ts'", ROOT)).toBe('keep')
  })

  it('keeps no output of a git reader handed a variable', () => {
    for (const command of ['git blame -- "$F"', 'git show "$SHA"', 'git log -p $RANGE']) {
      expect(rules().command(command, ROOT), command).toBe('no-output')
    }
    expect(rules().command('git commit -m "$MESSAGE"', ROOT)).toBe('keep')
  })
})

describe('a listed name in an output', () => {
  const shown = (
    rules: ReturnType<typeof createCaptureIgnore>,
    command: string,
    output: string
  ): boolean => rules.shows(output, output, command, ROOT)
  const nothing = { isDir: (): boolean => false }

  it('is searched as text, whatever the shape of the line', () => {
    const rules = rulesFor('my vault/\ncaf\u00e9/\n', nothing)
    for (const [command, output] of [
      ['git diff --numstat HEAD', '4\t0\tmy vault/keys.txt'],
      ['git ls-files -s', '100644 6bb90df9 0\tmy vault/keys.txt'],
      ['git ls-tree -r HEAD', '100644 blob 6bb90df9\tmy vault/keys.txt'],
      ['git ls-tree -r HEAD', '100644 blob 8748de96\t"caf\\303\\251/menu.txt"'],
      ['git log --name-status -1', 'commit 16\nAuthor: t\n\n    side\n\nM\tmy vault/keys.txt'],
      [
        'git merge side',
        'Auto-merging my vault/keys.txt\nCONFLICT (content): Merge conflict in my vault/keys.txt'
      ],
      ['git commit -m moved', '[main 5c] moved\n rename my vault/move.txt => moved.txt (100%)']
    ]) {
      expect(shown(rules, command, output), output).toBe(true)
    }
    expect(shown(rules, 'git status', 'not my vaulted key.txt')).toBe(false)
  })

  it('drops the output of git when one line cannot be read and a wildcard line is hard', () => {
    const rules = rulesFor('q3 *.txt\n', nothing)
    expect(shown(rules, 'git show --summary HEAD', ' M a.ts\n create mode 100644 q3 a.txt')).toBe(
      true
    )
    expect(shown(rules, 'ls', 'a.ts\nb.ts')).toBe(false)
    expect(shown(rules, 'npm test', 'two words')).toBe(false)
  })

  it('counts a bare word or a wildcard only where a path stands', () => {
    const rules = rulesFor('data\nnotes\n*.log\n', nothing)
    for (const [command, output] of [
      ['npm test', '  \u2713 loads data (2 ms)\n  \u2713 saves notes'],
      ['npm test', 'Tests 4 passed, no data'],
      ['npm test', 'stdout | a.test.ts\nconsole.log'],
      ['curl -s http://localhost/api', '{\n  "data": [1,2]\n}'],
      ['git log --oneline -3', 'a1 fix: data loading\nb2 docs: release notes'],
      ['gh pr view 12', 'title: add notes\nstate: OPEN'],
      ['cat conf.yml', 'data:\n  notes: none'],
      ['npm test', "TypeError: Cannot read properties of undefined (reading 'data')"]
    ]) {
      expect(shown(rules, command, output), output).toBe(false)
    }
    for (const [command, output] of [
      ['ls', 'data\nsrc'],
      ['git ls-files', 'data'],
      ['git diff --name-only', 'app.log'],
      ['find .', './data/x'],
      ['git status --short', ' M data'],
      ['grep -rn x .', 'data:3: x'],
      ['grep -r x .', 'notes:some x'],
      ['git diff', 'diff --git a/data b/data'],
      ['npm test', 'saved to out/app.log']
    ]) {
      expect(shown(rules, command, output), output).toBe(true)
    }
  })

  it('reads a long run of blanks in time that grows with its length', () => {
    const rules = rulesFor('data\nmy vault/\n*.log\n', nothing)
    const timed = (length: number): number => {
      const line = `diff --stat\n ${' '.repeat(length)}x`
      const from = performance.now()
      shown(rules, 'git diff --stat', line)
      return performance.now() - from
    }
    const best = (length: number): number => Math.min(timed(length), timed(length), timed(length))
    const small = best(10_000)
    const large = best(100_000)
    expect(rules.steps()).toBeGreaterThan(1_000)
    expect(large).toBeLessThan((small + 5) * 40)
  })
})

it('reads a quoted Windows path handed to a shell', () => {
  const rules = createCaptureIgnore('vault-data\n', {
    roots: ['C:/work/proj'],
    home: 'C:/Users/u',
    caseless: true,
    platform: 'win32',
    isDir: () => false
  })
  expect(rules.command('cmd //c "type vault-data\\x"', 'C:/work/proj')).toBe('out')
  expect(rules.command('tool "open vault-data\\x now"', 'C:/work/proj')).toBe('no-output')
})

it('keeps no output of a program that prints files without naming them', () => {
  const rules = rulesFor('.env\n', { isDir: () => false })
  const shown = (command: string, output: string): boolean =>
    rules.shows(output, output, command, ROOT)
  for (const command of [
    'grep -rh KEY .',
    'grep -r --no-filename KEY .',
    'rg -I KEY',
    'git grep -h KEY',
    'find . -type f | xargs grep -h KEY'
  ]) {
    expect(shown(command, 'KEY=quokka'), command).toBe(true)
  }
  for (const command of [
    'find . -type f | xargs cat',
    'git ls-files | xargs head -5',
    'fd -t f -x cat'
  ]) {
    expect(rules.command(command, ROOT), command).toBe('no-output')
  }
  expect(shown('grep -h KEY src/a.ts src/b.ts', 'KEY=1')).toBe(false)
  expect(shown('grep -rn KEY src', 'src/a.ts:3:KEY=1')).toBe(false)
  expect(rules.command('git ls-files | xargs grep -n KEY', ROOT)).toBe('keep')
})

describe('text a search or a diff prints without saying whose', () => {
  const nothing = { isDir: (): boolean => false }
  const unnamed = [
    'grep -rh KEY src',
    'grep -r --no-filename KEY src',
    'rg -I KEY src',
    'git grep -h KEY -- src',
    'grep -rn KEY src | cut -d: -f3',
    'rg KEY src | sed "s/^[^:]*://"',
    'git grep KEY | awk -F: "{print $2}"',
    "git diff | grep '^+'",
    'git log -p -3 | grep KEY',
    'git show HEAD | head -50 | cut -c2-',
    'bash -c "git diff" | cut -c2-',
    'bash -c "grep -rn KEY src | cut -d: -f2"',
    '(git diff; echo) | tr -d +',
    // `tail` cuts a diff's header away; a search over folders names each of its lines.
    'git diff | tail -5',
    'git log -p -3 | head -80 | tail -20',
    'bash -c "git show HEAD" | tail -3',
    // A name printed in a way Harnu does not read.
    'rg --heading KEY',
    'rg -p KEY',
    'rg --pretty KEY',
    'rg -0 -n KEY',
    'rg --null KEY',
    'rg --json KEY',
    'git grep --heading KEY',
    'git grep -z KEY',
    'git grep -h show',
    'grep -rZ KEY src',
    'grep -d recurse -h KEY .',
    'grep --directories=recurse -h KEY .',
    // The other ways git and gh print a diff.
    'git log -U1 -- . | grep KEY',
    'git log --unified=1 | grep KEY',
    'git log -up | grep KEY',
    'git log --cc | grep KEY',
    'git log --patch-with-stat | grep KEY',
    'gh pr diff 1 | grep KEY',
    'git diff-tree -p HEAD | grep KEY',
    'git diff-index -p HEAD | grep KEY',
    'git diff-files -p | grep KEY',
    'git format-patch -1 --stdout | grep KEY',
    'git stash list -p | grep KEY',
    'git reflog -p | grep KEY'
  ]

  it('is not kept, over any folder and through a pipe that can take the names away', () => {
    const rules = rulesFor('.env\n', nothing)
    for (const command of unnamed) {
      expect(rules.shows('KEY=1', 'KEY=1', command, ROOT), command).toBe(true)
      expect(rules.command(command, ROOT), command).not.toBe('out')
    }
  })

  it('is kept where the names stay, and where no files are read', () => {
    const rules = rulesFor('.env\n', nothing)
    for (const command of [
      'grep -rn KEY src',
      'grep -rn KEY src | head -20',
      'rg KEY src | sort | uniq | wc -l',
      'git diff | head -5 | cat',
      'rg KEY src | tail -5',
      'git grep KEY | tail -5',
      'git diff --stat 2>&1 | tee out.txt',
      'git log --oneline | grep fix',
      'ps aux | rg node | cut -c1-80',
      'npm test | grep -h fail',
      'git status | grep modified',
      'grep -rn -A10 KEY src',
      'rg -i KEY src',
      'git diff-tree -r HEAD | grep src',
      'gh pr view 1 | grep title'
    ]) {
      expect(rules.shows('all fine', 'all fine', command, ROOT), command).toBe(false)
    }
  })

  it('is kept where the project has no list', () => {
    for (const rules of [rulesFor('', nothing), rulesFor('# nothing yet\n', nothing)]) {
      for (const command of unnamed) {
        expect(rules.shows('KEY=1', 'KEY=1', command, ROOT), command).toBe(false)
        expect(rules.command(command, ROOT), command).toBe('keep')
      }
    }
  })
})

it('reads a transcript a second time only where a loaded list is active', async () => {
  const elsewhere = path.join(tmp, 'elsewhere')
  await fs.mkdir(elsewhere)
  const readsOf = async (id: string): Promise<number> => {
    const call = ran(id, 'wc -l a', '1 a', { cwd: elsewhere })
    const { transcriptPath } = await session(repo, call)
    vi.mocked(readTranscriptLines).mockClear()
    await newIndex().refresh(repo)
    const calls = vi.mocked(readTranscriptLines).mock.calls
    return calls.filter(([file]) => file === transcriptPath).length
  }
  const without = await readsOf('n1')
  await listIn(repo, 'vault-data/\n')
  expect(await readsOf('n2')).toBe(without + 1)
  await listIn(repo, '# nothing yet\n')
  expect(await readsOf('n3')).toBe(without)
  expect((await records()).map((r) => r.toolUseId).sort()).toEqual(['n1', 'n2', 'n3'])
})
