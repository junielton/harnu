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

import {
  createCaptureIgnore,
  loadCaptureIgnore,
  PATTERN_MAX_CHARS,
  STEP_BUDGET
} from '../src/main/mcp/capture-ignore'
import type { CommandRecord } from '../src/main/mcp/command-log'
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

    // A link that leads out of the project is not followed.
    await fs.rm(file, { recursive: true })
    await write(path.join(tmp, 'outside'), 'nothing-here\n')
    await fs.symlink(path.join(tmp, 'outside'), file)
    expect(loadCaptureIgnore(repo, repo).all).toBe(true)
    expect(await recorded()).toEqual([])

    // Put right, what was not read is read now.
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
    const rules = loadCaptureIgnore(wt, repo)
    expect(rules.all).toBe(false)
    expect(rules.command('ls vault-data', wt)).toBe('out')
  })

  it('reads the main checkout’s list in a worktree without one', async () => {
    await listIn(repo, 'vault-data\n')
    const wt = addWorktree(repo, 'wt')
    expect(loadCaptureIgnore(wt, repo).command('ls vault-data', wt)).toBe('out')
    await listIn(wt, 'other\n')
    expect(loadCaptureIgnore(wt, repo).command('ls vault-data', wt)).toBe('keep')
    expect(loadCaptureIgnore(wt, repo).command('ls other', wt)).toBe('out')
    // A folder that is gone answers with the main checkout's.
    expect(loadCaptureIgnore(path.join(tmp, 'gone'), repo).command('ls vault-data', repo)).toBe(
      'out'
    )
    await fs.rm(path.join(repo, '.harnu', 'capture-ignore'))
    expect(loadCaptureIgnore(repo, repo).active).toBe(false)
  })
})
