/**
 * The operator's import of digests for a folder's older sessions: the real engine, reader, git probe
 * and memory write over a real repository and invented transcripts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  chmodSync,
  promises as fsp,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  realpathSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'
import { ghToken } from './helpers/secret-fixtures'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir, getVersion: () => '0.0.0', on: (): void => {} },
  ipcMain: { handle: (): void => {}, on: (): void => {} },
  BrowserWindow: { getAllWindows: (): unknown[] => [] }
}))

import { scanFoldersUncached } from '../src/main/claude-reader'
import type { DigestState } from '../src/main/mcp/digest-state'
import {
  digestRefusal,
  sessionDigestSetting,
  setCaptureByDefault,
  setSessionDigests
} from '../src/main/session-digests'
import { createDigestEngine, type DigestEngine } from '../src/main/mcp/digest-engine'
import {
  commitFileStats,
  gatherGitEvidence,
  listSubagentTranscripts,
  readTranscriptFacts,
  readTranscriptTruth
} from '../src/main/mcp/digest-io'
import {
  folderExists,
  hasDigest,
  heldBrief,
  indexImported,
  memoryCheckout,
  writeDigest
} from '../src/main/memory-digest'
import {
  createDigestImporter,
  importFirstOpen,
  importSessions,
  keepsLocal,
  noteMemory,
  type DigestImporter,
  type FirstOpenDeps,
  type FirstOpenNotice,
  type ImporterDeps,
  type ImportState
} from '../src/main/mcp/digest-import'
import { memoryDirFor } from '../src/main/mcp/memory-core'
import { clearGitProbeCache } from '../src/main/git-probe'
import { ownersOfRemovedFolders } from '../src/main/mcp/removed-folder-owner'
import { createHandoffWriter } from '../src/main/memory-handoff'
import { digestRefusal as refusalOf, sessionDigestsStamp } from '../src/main/session-digests'
import { createPromptIndex } from '../src/main/mcp/prompt-index'
import { digestMark } from '../src/main/mcp/handoff-core'
import { mergeRollup } from '../src/main/memory-runner/core'
import { historyDirFor, historyStatus, snapshotMemory } from '../src/main/mcp/memory-history-core'
import { quitMemoryHistory } from '../src/main/memory-history'
import { restoreMemory } from '../src/main/memory-history-restore'
import { archiveDigest, updateRollupPage } from '../src/main/mcp/memory-store'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const NOW = Date.parse('2026-12-23T12:00:00.000Z')
/** Every git command line the code under test ran, and what a test does to one of them. */
const git$ = vi.hoisted(() => ({
  calls: [] as string[][],
  /** A command with this word in it times out. */
  down: null as string | null,
  onCall: null as ((args: readonly string[]) => void) | null
}))
vi.mock('../src/main/spawn-runner', async (original) => {
  const real = await original<typeof import('../src/main/spawn-runner')>()
  return {
    ...real,
    runFile: (...call: Parameters<typeof real.runFile>) => {
      const args = call[1]
      git$.calls.push([...args])
      git$.onCall?.(args)
      if (git$.down && args.includes(git$.down)) {
        return Promise.reject(Object.assign(new Error('timed out'), { killed: true }))
      }
      return real.runFile(...call)
    }
  }
})

const MARCH = '2026-03-04T10:00:00.000Z'
const APRIL = '2026-04-09T10:00:00.000Z'

let tmp: string
let repo: string
let projects: string
let live: Set<string>
let engine: DigestEngine
/** Run between two sessions of a run. */
let between: () => Promise<void> | void
/** Every transcript written, by session id. */
let transcripts: Map<string, string>
/** The folder the engine is told a session runs in, when not the repository. */
const folderOf = new Map<string, string>()

const git = (dir: string, args: string[], at?: string): string =>
  execFileSync(
    'git',
    [
      '-C',
      dir,
      '-c',
      'user.name=Dev',
      '-c',
      'user.email=dev@example.test',
      '-c',
      'commit.gpgsign=false',
      ...args
    ],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, ...(at ? { GIT_COMMITTER_DATE: at, GIT_AUTHOR_DATE: at } : {}) }
    }
  )

const commit = (dir: string, subject: string, at: string): void =>
  void git(dir, ['commit', '-q', '--allow-empty', '-m', subject], at)

/** Run as the engine is about to read a session's git evidence. */
let beforeGit: () => void

/** What the engine handed to the state file, one entry per write. */
let saved: DigestState[]

beforeEach(() => {
  saved = []
  tmp = mkRealTmp('digest-import-')
  userData.dir = join(tmp, 'userData')
  repo = join(tmp, 'proj')
  projects = join(tmp, 'projects')
  mkdirSync(repo)
  mkdirSync(projects)
  git(repo, ['init', '-q', '-b', 'main'])
  commit(repo, 'chore: start', '2026-01-01T00:00:00.000Z')
  live = new Set()
  between = () => undefined
  beforeGit = () => undefined
  Object.assign(git$, { calls: [], down: null, onCall: null })
  transcripts = new Map()
  folderOf.clear()
  engine = createDigestEngine({
    resolveSession: async (id) => {
      const path = transcripts.get(id)
      return path ? { transcriptPath: path, folder: folderOf.get(id) ?? repo } : null
    },
    readFacts: readTranscriptFacts,
    readTruth: readTranscriptTruth,
    gatherGit: (...args) => {
      beforeGit()
      return gatherGitEvidence(...args)
    },
    heldBrief,
    writeDigest,
    captureRefusal: digestRefusal,
    writeHandoff: async () => undefined,
    memoryCheckout,
    folderExists,
    subagentTranscripts: async (id) => listSubagentTranscripts(transcripts.get(id)!, id),
    commitFileStats,
    hasDigest,
    keptLocal: (session) => keepsLocal(userData.dir, session),
    saveState: (state) => void saved.push(state),
    now: () => NOW,
    setTimer: () => 0,
    clearTimer: () => undefined
  })
})

afterEach(() => {
  engine.close()
  rmSync(tmp, { recursive: true, force: true })
})

interface Spec {
  folder?: string
  branch?: string
  at?: string
  turns?: number
  first?: string
  last?: string
  /** A `git commit` tool call of the session, at this time. */
  committed?: string
  entrypoint?: string
  sidechain?: boolean
  /** Lines carry a `uuid`, as a real transcript's do: a typed prompt is then one. */
  typed?: true
}

/** An id whose first eight characters are unique per `n`. */
const sid = (n: number): string => `${String(n).padStart(8, 'a')}-0000-4000-8000-000000000000`

/** Writes an invented transcript where Claude Code would, its mtime at the session's last line. */
function transcript(id: string, spec: Spec = {}): string {
  const folder = spec.folder ?? repo
  const at = Date.parse(spec.at ?? MARCH)
  const iso = (offset: number): string => new Date(at + offset * 1000).toISOString()
  const base = {
    cwd: folder,
    sessionId: id,
    gitBranch: spec.branch ?? 'main',
    entrypoint: spec.entrypoint ?? 'cli',
    ...(spec.sidechain ? { isSidechain: true } : {})
  }
  const lines: unknown[] = []
  for (let i = 0; i < (spec.turns ?? 3); i++) {
    const content = i === 0 ? (spec.first ?? `Please do thing ${id.slice(0, 8)}`) : `Turn ${i}`
    lines.push({ ...base, type: 'user', timestamp: iso(i), message: { role: 'user', content } })
  }
  if (spec.committed) {
    lines.push(
      {
        ...base,
        type: 'assistant',
        timestamp: spec.committed,
        message: {
          id: 'm1',
          content: [
            { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'git commit -m x' } }
          ]
        }
      },
      {
        ...base,
        type: 'user',
        timestamp: spec.committed,
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1' }] }
      }
    )
  }
  lines.push({
    ...base,
    type: 'assistant',
    timestamp: iso(60),
    message: { id: 'm2', content: [{ type: 'text', text: spec.last ?? 'All done.' }] }
  })
  if (spec.typed) lines.forEach((l, i) => Object.assign(l as object, { uuid: `${id}-${i}` }))
  const dir = join(projects, folder.replace(/[^A-Za-z0-9]/g, '-'))
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${id}.jsonl`)
  writeFileSync(path, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  utimesSync(path, (at + 60_000) / 1000, (at + 60_000) / 1000)
  transcripts.set(id, path)
  return path
}

function importer(over: Partial<ImporterDeps> = {}): DigestImporter {
  return createDigestImporter({
    sessions: async () =>
      importSessions(await scanFoldersUncached({ rootDir: projects, fullScrape: true })),
    liveIds: async () => live,
    setting: sessionDigestSetting,
    importSession: (args) => engine.importSession(args),
    indexImported,
    now: () => NOW,
    turn: async () => between(),
    ...over
  })
}

async function run(
  subject = importer(),
  folder = repo,
  /** Set as `between` once the sessions are counted, so it runs in the import itself. */
  during?: () => Promise<void> | void
): Promise<ImportState> {
  await subject.scan(folder)
  if (during) between = during
  await subject.start(folder)
  return subject.state(folder)
}

const sessionsDir = (checkout = repo): string => join(memoryDirFor(checkout), 'sessions')
const pages = (checkout = repo): string[] =>
  existsSync(sessionsDir(checkout)) ? readdirSync(sessionsDir(checkout)).sort() : []
const page = (name: string): string => readFileSync(join(sessionsDir(), name), 'utf8')

describe('I1: the action says what it would do, then says what it did', () => {
  it('counts the sessions and their dates before writing anything', async () => {
    transcript(sid(1), { at: MARCH })
    transcript(sid(2), { at: APRIL })
    const subject = importer()
    await subject.scan(repo)
    expect(await subject.state(repo)).toMatchObject({
      phase: 'ready',
      count: 2,
      from: '2026-03-04',
      to: '2026-04-09'
    })
    expect(pages()).toEqual([])
  })

  it('ends with what was written, skipped and why, and failed', async () => {
    transcript(sid(1))
    transcript(sid(2), { turns: 2 })
    expect(await run()).toMatchObject({
      phase: 'done',
      total: 1,
      counts: { written: 1, failed: 0, skipped: { 'too-short': 1 } }
    })
  })

  it('rewrites a brief page the session has moved past, and counts no other', async () => {
    transcript(sid(1), { turns: 1, typed: true })
    expect(await run()).toMatchObject({ counts: { written: 1 } })
    const name = pages()[0]!
    const first = page(name)
    expect(first).toContain(' · brief · ')

    const same = importer()
    await same.scan(repo)
    expect(await same.state(repo)).toMatchObject({ phase: 'nothing' })

    transcript(sid(1), { turns: 2, typed: true, last: 'It is in limits.ts.' })
    expect(await run()).toMatchObject({ total: 1, counts: { written: 1 } })
    expect(pages()).toEqual([name])
    expect(page(name)).toContain('It is in limits.ts.')
    expect(page(name).match(/^_Session /gm)).toHaveLength(1)
  })

  it('keeps a brief entry whose provenance line a person edited', async () => {
    transcript(sid(1), { turns: 1, typed: true })
    await run()
    const name = pages()[0]!
    const mine = page(name).replace(/^> provenance: .*$/m, '$& · checked by me')
    writeFileSync(join(sessionsDir(), name), mine)

    transcript(sid(1), { turns: 2, typed: true, last: 'It is in limits.ts.' })
    expect(await run(importer())).toMatchObject({ counts: { written: 1 } })
    expect(page(name)).toContain('· checked by me')
    expect(page(name)).toContain('It is in limits.ts.')
    expect(page(name).match(/^_Session /gm)).toHaveLength(2)
  })

  it('masks a brief page and still rewrites its one entry', async () => {
    // Built at run time: no text shaped like a credential is kept in a file.
    const value = ['hunter2', 'hunter2x9'].join('')
    const bearer = `${['scp', ''].join('_')}${'A'.repeat(20)}.${'ab12'.repeat(10)}`
    const last = `Use os.getenv("API_KEY", "${value}") with ${bearer} here.`
    transcript(sid(1), { turns: 1, typed: true, last })
    expect(await run()).toMatchObject({ counts: { written: 1 } })
    const name = pages()[0]!

    transcript(sid(1), { turns: 2, typed: true, last: `${last} Done.` })
    expect(await run(importer())).toMatchObject({ counts: { written: 1 } })
    const text = page(name)
    expect(text).toContain('Done.')
    expect(text).toContain('[redacted:')
    expect(text).not.toContain(value)
    expect(text).not.toContain(bearer)
    expect(text.match(/^_Session /gm)).toHaveLength(1)
  })

  it('says there is nothing to import', async () => {
    const subject = importer()
    await subject.scan(repo)
    expect(await subject.state(repo)).toMatchObject({ phase: 'nothing' })
  })

  it('shows how far the count is, over the sessions it has to read', async () => {
    transcript(sid(1))
    transcript(sid(2))
    mkdirSync(sessionsDir(), { recursive: true })
    transcript(sid(3))
    writeFileSync(join(sessionsDir(), '2025-01-01-aaaaaaa3.md'), '# T\n')
    const subject = importer()
    const seen: string[] = []
    subject.onChange((_checkout, s) => {
      if (s.phase === 'scanning') seen.push(`${s.done}/${s.total}`)
    })
    await subject.scan(repo)
    expect(seen).toEqual(['0/0', '0/2', '1/2', '2/2'])
  })

  it('ends a count that is cancelled, with nothing written', async () => {
    transcript(sid(1))
    transcript(sid(2))
    const subject = importer()
    between = () => void subject.stop(repo)
    await subject.scan(repo)
    expect(await subject.state(repo)).toEqual({ phase: 'idle' })
    expect(pages()).toEqual([])
  })

  it('reports each step of the run', async () => {
    transcript(sid(1))
    transcript(sid(2))
    const subject = importer()
    const seen: string[] = []
    subject.onChange((_checkout, s) => {
      if (s.phase === 'running') seen.push(`${s.done}/${s.total}`)
    })
    await run(subject)
    expect(seen).toContain('0/2')
    expect(seen).toContain('1/2')
    expect(seen).toContain('2/2')
  })
})

describe('one count at a time', () => {
  const sessions = async (): ReturnType<ImporterDeps['sessions']> =>
    importSessions(await scanFoldersUncached({ rootDir: projects, fullScrape: true }))

  it('starts one count when asked for twice at once', async () => {
    transcript(sid(1))
    let counts = 0
    const subject = importer({
      sessions: async () => {
        counts++
        return sessions()
      }
    })
    await Promise.all([subject.scan(repo), subject.scan(repo)])
    expect(counts).toBe(1)
    expect(await subject.state(repo)).toMatchObject({ phase: 'ready', count: 1 })
  })

  /** An importer whose switch is slow: `during` runs while the count reads it. */
  const slowSwitch = (during: (subject: DigestImporter) => Promise<void>): DigestImporter => {
    let asked = false
    const subject: DigestImporter = importer({
      setting: async (folder, ownerRepo) => {
        if (!asked) {
          asked = true
          await during(subject)
        }
        return sessionDigestSetting(folder, ownerRepo)
      }
    })
    return subject
  }

  it('ends a count stopped while its switch is being read', async () => {
    transcript(sid(1))
    const subject = slowSwitch((s) => s.stop(repo))
    await subject.scan(repo)
    expect(await subject.state(repo)).toEqual({ phase: 'idle' })
  })

  it('keeps a count dismissed while its switch is being read', async () => {
    transcript(sid(1))
    const seen: string[] = []
    const subject = slowSwitch((s) => s.dismiss(repo))
    subject.onChange((_, state) => seen.push(state.phase))
    await subject.scan(repo)
    expect(seen).not.toContain('idle')
    expect(await subject.state(repo)).toMatchObject({ phase: 'ready' })
  })
})

describe('I1: putting the answer away', () => {
  it('goes back to the one line once dismissed', async () => {
    transcript(sid(1))
    const subject = importer()
    await run(subject)
    await subject.dismiss(repo)
    expect(await subject.state(repo)).toEqual({ phase: 'idle', complete: true })
  })
})

// Refreshing the index lists and stats every page of the memory: once a session, it made an import
// into a memory of two thousand pages twice as slow.
describe('the link index and an import', () => {
  const indexed = (): string[] => {
    const file = join(memoryDirFor(repo), '.index', 'links.json')
    if (!existsSync(file)) return []
    const { pages: all } = JSON.parse(readFileSync(file, 'utf8')) as { pages: object }
    return Object.keys(all).filter((p) => p.startsWith('sessions/'))
  }

  it('is brought up to date once, when the run ends', async () => {
    transcript(sid(1))
    transcript(sid(2), { at: APRIL })
    const during: number[] = []

    await run(importer(), repo, () => void during.push(indexed().length))

    expect(during).toEqual([0])
    expect(indexed()).toHaveLength(2)
  })
})

describe('I2: an imported digest carries the session’s own date', () => {
  it('names, heads, stamps and dates the page by the last activity', async () => {
    transcript(sid(1), { at: MARCH, branch: 'feat/old' })
    await run()
    expect(pages()).toEqual(['2026-03-04-aaaaaaa1.md'])
    const text = page(pages()[0]!)
    expect(text).toContain('imported, last active 2026-03-04 · auto-digest')
    expect(text).toContain('at=2026-03-04')
    expect(text).toContain('branch=feat/old')
    const mtime = statSync(join(sessionsDir(), pages()[0]!)).mtimeMs
    expect(Math.round(mtime / 1000)).toBe(Math.round((Date.parse(MARCH) + 60_000) / 1000))
  })

  it('changes neither hot.md nor what the next handoff says', async () => {
    const hot = join(memoryDirFor(repo), 'hot.md')
    const now = Date.parse('2026-12-23T11:00:00.000Z')
    transcript(sid(1), { at: new Date(now).toISOString(), last: 'The importer is done.' })
    await engine.digestNow(sid(1), 'ended')
    const write = createHandoffWriter({
      now: () => NOW,
      locale: () => 'en',
      prs: async () => null,
      log: () => undefined
    })
    await write(repo, sid(9))
    const before = readFileSync(hot, 'utf8')
    expect(before).toContain('The importer is done.')

    // Older sessions, on the current branch and on branches long gone.
    transcript(sid(2), { at: MARCH, last: 'An old conclusion.' })
    transcript(sid(3), { at: APRIL, branch: 'feat/long-gone' })
    const s = await run()
    expect(s).toMatchObject({ counts: { written: 2 } })
    expect(readFileSync(hot, 'utf8')).toBe(before)

    await write(repo, sid(9))
    expect(readFileSync(hot, 'utf8')).toBe(before)
  })
})

describe('I2: what the next handoff quotes', () => {
  it('quotes nothing from an imported digest, even where nothing else can be quoted', async () => {
    const write = createHandoffWriter({
      now: () => NOW,
      locale: () => 'en',
      prs: async () => null,
      log: () => undefined
    })
    const hot = join(memoryDirFor(repo), 'hot.md')
    await write(repo, sid(9))
    const before = readFileSync(hot, 'utf8')
    git(repo, ['branch', 'feat/still-here'])
    transcript(sid(2), { at: APRIL, last: 'An old conclusion.' })
    transcript(sid(3), { at: MARCH, branch: 'feat/still-here', last: 'Another old one.' })
    expect(await run()).toMatchObject({ counts: { written: 2 } })
    await write(repo, sid(9))
    expect(readFileSync(hot, 'utf8')).toBe(before)
  })
})

describe('a removed worktree’s recovered digest carries the session’s own stamp', () => {
  const gone = (): string => join(repo, '.claude', 'worktrees', 'removed')

  /** Cleanup's orphan pass over one old session of the removed worktree. */
  const recover = (branch: string | null, path?: string): Promise<void> =>
    engine.digestTranscriptInto({
      sessionId: sid(1),
      transcriptPath:
        path ??
        transcript(sid(1), {
          folder: gone(),
          branch: branch ?? 'HEAD',
          at: MARCH,
          last: 'An old conclusion.'
        }),
      folder: gone(),
      memoryFolder: repo,
      branch,
      mtimeMs: Date.parse(MARCH) + 60_000
    })

  it('dates, stamps and times the page by the last activity, on its own branch', async () => {
    await recover('feat/old')
    expect(pages()).toEqual(['2026-03-04-aaaaaaa1.md'])
    const text = page(pages()[0]!)
    expect(text).toContain('· branch `feat/old` · recovered from a removed folder ·')
    expect(text).toContain('at=2026-03-04')
    expect(text).toContain('branch=feat/old')
    expect(text).not.toContain('2026-12-23')
    const mtime = statSync(join(sessionsDir(), pages()[0]!)).mtimeMs
    expect(mtime).toBe(Date.parse(MARCH) + 60_000)
  })

  it.each([null, 'HEAD'])(
    'stamps no branch, never the one checked out today, for a branch of %s',
    async (branch) => {
      await recover(branch)
      const text = page(pages()[0]!)
      expect(text).not.toContain('branch')
    }
  )

  it('falls back to the transcript’s file time when no line says when', async () => {
    const path = transcript(sid(1), { folder: gone() })
    writeFileSync(path, readFileSync(path, 'utf8').replace(/"timestamp":"[^"]*",/g, ''))
    await recover('feat/old', path)
    expect(pages()).toEqual(['2026-03-04-aaaaaaa1.md'])
  })

  it('leaves what the handoff of a session on main says', async () => {
    const write = createHandoffWriter({
      now: () => NOW,
      locale: () => 'en',
      prs: async () => null,
      log: () => undefined
    })
    const hot = join(memoryDirFor(repo), 'hot.md')
    await write(repo, sid(9))
    const before = readFileSync(hot, 'utf8')
    await recover('feat/old')
    expect(pages()).toHaveLength(1)
    await write(repo, sid(9))
    expect(readFileSync(hot, 'utf8')).toBe(before)
  })
})

describe('a page whose file time cannot be set', () => {
  it('counts as written, because it is', async () => {
    transcript(sid(1))
    const failing = vi.spyOn(fsp, 'utimes').mockRejectedValue(new Error('EPERM'))
    try {
      expect(await run()).toMatchObject({ counts: { written: 1, failed: 0 } })
      expect(pages()).toEqual(['2026-03-04-aaaaaaa1.md'])
    } finally {
      failing.mockRestore()
    }
  })
})

describe('I3: never twice', () => {
  it('skips a session digested under any date, in sessions or in the archive', async () => {
    transcript(sid(1))
    transcript(sid(2))
    transcript(sid(3))
    mkdirSync(sessionsDir(), { recursive: true })
    writeFileSync(join(sessionsDir(), '2025-01-01-aaaaaaa1.md'), '# T\n')
    const archive = join(memoryDirFor(repo), 'archive')
    mkdirSync(archive)
    writeFileSync(join(archive, '2025-01-02-aaaaaaa2-2.md'), '# T\n')
    expect(await run()).toMatchObject({
      total: 1,
      counts: { written: 1, skipped: { 'has-digest': 2 } }
    })
    expect(pages()).toEqual(['2025-01-01-aaaaaaa1.md', '2026-03-04-aaaaaaa3.md'])
  })

  it('writes no second page when stopped and run again', async () => {
    for (let i = 1; i <= 3; i++) transcript(sid(i))
    const subject = importer()
    const stop = (): void => void subject.stop(repo)
    expect(await run(subject, repo, stop)).toMatchObject({
      phase: 'done',
      stopped: 'operator',
      counts: { written: 1 }
    })
    between = () => undefined
    expect(await run(subject)).toMatchObject({ total: 2, counts: { written: 2 } })
    expect(pages()).toHaveLength(3)
    expect(page(pages()[0]!).match(/> provenance:/g)).toHaveLength(1)
  })

  it('writes one page when a session is asked for twice at once', async () => {
    const path = transcript(sid(1))
    const args = {
      sessionId: sid(1),
      transcriptPath: path,
      folder: repo,
      memoryFolder: repo,
      gone: false,
      branch: 'main',
      title: '',
      mtimeMs: Date.parse(MARCH)
    }
    const both = await Promise.all([engine.importSession(args), engine.importSession(args)])
    expect(both.sort()).toEqual(['busy', 'written'])
    expect(page(pages()[0]!).match(/> provenance:/g)).toHaveLength(1)
  })
})

describe('I3: an imported session that is resumed later', () => {
  it('gets a second page under the new day, the imported one untouched, and no third', async () => {
    const path = transcript(sid(1), { at: MARCH, last: 'Where March ended.' })
    await run()
    const imported = join(sessionsDir(), '2026-03-04-aaaaaaa1.md')
    const before = readFileSync(imported, 'utf8')
    const beforeTime = statSync(imported).mtimeMs

    // Resumed today: the same transcript grows, and the live path digests it.
    const at = new Date(NOW - 60_000).toISOString()
    const base = { cwd: repo, sessionId: sid(1), gitBranch: 'main', entrypoint: 'cli' }
    const more = [
      { ...base, type: 'user', timestamp: at, message: { role: 'user', content: 'Go on' } },
      {
        ...base,
        type: 'assistant',
        timestamp: at,
        message: { id: 'm9', content: [{ type: 'text', text: 'Where today ended.' }] }
      }
    ]
    appendFileSync(path, more.map((l) => JSON.stringify(l)).join('\n') + '\n')
    utimesSync(path, (NOW - 60_000) / 1000, (NOW - 60_000) / 1000)
    await engine.digestNow(sid(1), 'ended')

    expect(pages()).toEqual(['2026-03-04-aaaaaaa1.md', '2026-12-23-aaaaaaa1.md'])
    expect(readFileSync(imported, 'utf8')).toBe(before)
    expect(statSync(imported).mtimeMs).toBe(beforeTime)
    expect(page('2026-12-23-aaaaaaa1.md')).toContain('Where today ended.')

    // Hours later, so the session no longer counts as running.
    const later = importer({ now: () => NOW + 86_400_000 })
    await later.scan(repo)
    expect(await later.state(repo)).toEqual({ phase: 'nothing', skipped: { 'has-digest': 1 } })
  })
})

describe('I4: which sessions', () => {
  it('takes the folder and its worktrees, and leaves out the rest', async () => {
    const tree = join(repo, '.claude', 'worktrees', 'feat')
    git(repo, ['worktree', 'add', '-q', '-b', 'feat/search', tree])
    const other = join(tmp, 'other')
    mkdirSync(other)
    transcript(sid(1))
    transcript(sid(2), { folder: tree, branch: 'feat/search' })
    transcript(sid(3), { folder: other })
    transcript(sid(4), { entrypoint: 'sdk-cli' })
    transcript(sid(5), { sidechain: true })
    transcript(sid(6))
    live.add(sid(6))
    transcript(sid(7), { at: new Date(NOW - 120_000).toISOString() })

    const done = await run()
    expect(done).toMatchObject({ total: 2 })
    // Exactly: an automation run or a sidechain is not even counted as left out.
    // The sidechain has no turn of the operator, so it never qualifies.
    expect(done).toHaveProperty('counts', {
      written: 2,
      failed: 0,
      skipped: { running: 2, 'too-short': 1 }
    })
    expect(pages()).toEqual(['2026-03-04-aaaaaaa1.md', '2026-03-04-aaaaaaa2.md'])
    expect(pages(other)).toEqual([])
  })

  it('does not count a row the fleet model already knows is a sidechain', async () => {
    const path = transcript(sid(1))
    const row = { sessionId: sid(1), transcriptPath: path, folder: repo, branch: 'main' }
    const subject = importer({
      sessions: async () => [{ ...row, title: '', mtimeMs: Date.parse(MARCH), sidechain: true }]
    })
    await subject.scan(repo)
    expect(await subject.state(repo)).toEqual({ phase: 'nothing', skipped: {} })
  })

  it('gives a removed worktree’s session the orphan digest in its repository', async () => {
    const gone = join(repo, '.claude', 'worktrees', 'removed')
    const elsewhere = join(tmp, 'other-worktrees', 'x')
    transcript(sid(1), { folder: gone, branch: 'main' })
    transcript(sid(2), { folder: elsewhere })
    const subject = importer()
    await subject.scan(repo)
    expect(await subject.state(repo)).toMatchObject({ count: 1, gone: 1 })
    await subject.start(repo)
    expect(page(pages()[0]!)).toContain('evidence: orphan')
    expect(existsSync(gone)).toBe(false)
  })
})

describe('I5: secrets are masked as in a live digest', () => {
  it('masks the first prompt, the last message, the branch and a commit subject', async () => {
    const inPrompt = ghToken(36)
    const inLast = `${ghToken(30)}Zz`
    const inBranch = `feat/${ghToken(32)}`
    const inSubject = `${ghToken(34)}Qq`
    git(repo, ['checkout', '-q', '-b', inBranch])
    commit(repo, `fix: drop ${inSubject}`, '2026-03-04T10:00:30.000Z')
    transcript(sid(1), {
      branch: inBranch,
      first: `Use ${inPrompt} please`,
      last: `Stored ${inLast} for you.`,
      committed: '2026-03-04T10:00:30.000Z'
    })
    expect(await run()).toMatchObject({ counts: { written: 1, failed: 0 } })
    const text = page(pages()[0]!)
    for (const secret of [inPrompt, inLast, inBranch.slice(5), inSubject]) {
      expect(text).not.toContain(secret)
    }
    expect(text).toContain('[redacted:')
    expect(text).toContain('**Commits (1)**')
  })
})

describe('I6: commits of the session’s own time', () => {
  it('claims the commit of its window, however many landed since', async () => {
    commit(repo, 'feat: the session’s work', '2026-03-04T10:00:30.000Z')
    commit(repo, 'feat: somebody else’s', '2026-03-04T10:00:50.000Z')
    for (let i = 0; i < 100; i++) commit(repo, `chore: later ${i}`, '2026-06-01T00:00:00.000Z')
    transcript(sid(1), { committed: '2026-03-04T10:00:30.000Z' })
    await run()
    const text = page(pages()[0]!)
    expect(text).toContain('**Commits (1)**')
    expect(text).toContain('feat: the session’s work')
    expect(text).not.toContain('somebody else')
    expect(text).not.toContain('later 0')
    expect(text).not.toContain('uncommitted')
  }, 60_000)

  it('claims nothing when the branch is gone', async () => {
    commit(repo, 'feat: on main at that time', '2026-03-04T10:00:30.000Z')
    transcript(sid(1), { branch: 'feat/deleted', committed: '2026-03-04T10:00:30.000Z' })
    await run()
    const text = page(pages()[0]!)
    expect(text).toContain('no commits are claimed')
    expect(text).not.toContain('**Commits')
    expect(text).not.toContain('on main at that time')
    expect(text).toContain('evidence: no-commits')
  })

  /** A branch with one commit of the session's time, then rewritten long after, as a rebase does. */
  const rewritten = (): void => {
    git(repo, ['checkout', '-q', '-b', 'feat/rebased'])
    commit(repo, 'feat: rebased since', '2026-03-04T10:00:30.000Z')
    git(repo, ['commit', '-q', '--amend', '--allow-empty', '--no-edit'], APRIL)
    git(repo, ['checkout', '-q', 'main'])
  }

  it('never says there were none when a session that ran git has none on its branch', async () => {
    rewritten()
    transcript(sid(1), { branch: 'feat/rebased', committed: '2026-03-04T10:00:30.000Z' })
    await run()
    const text = page(pages()[0]!)
    expect(text).toContain('none are claimed')
    expect(text).not.toContain('none in this session')
    expect(text).not.toContain('**Commits')
  })

  it('says the same when it was a subagent that ran git', async () => {
    rewritten()
    const path = transcript(sid(1), { branch: 'feat/rebased' })
    const dir = join(dirname(path), sid(1), 'subagents')
    mkdirSync(dir, { recursive: true })
    const at = '2026-03-04T10:00:30.000Z'
    const call = [
      {
        type: 'assistant',
        timestamp: at,
        message: {
          id: 's1',
          content: [
            { type: 'tool_use', id: 't9', name: 'Bash', input: { command: 'git commit -m x' } }
          ]
        }
      },
      {
        type: 'user',
        timestamp: at,
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't9' }] }
      }
    ]
    writeFileSync(join(dir, 'agent-a.jsonl'), call.map((l) => JSON.stringify(l)).join('\n'))
    await run()
    expect(page(pages()[0]!)).toContain('none are claimed')
  })

  it('still says none for a session that ran no git', async () => {
    transcript(sid(1))
    await run()
    expect(page(pages()[0]!)).toContain('**Commits (0)** — none in this session')
  })

  it('digests a folder outside git with no git evidence', async () => {
    const notes = join(tmp, 'notes')
    mkdirSync(notes)
    transcript(sid(1), { folder: notes, branch: '' })
    await run(importer(), notes)
    const text = readFileSync(join(sessionsDir(notes), pages(notes)[0]!), 'utf8')
    expect(text).toContain('evidence: no-git')
  })
})

describe('the digest state file', () => {
  it('gets nothing from an import: only a live digest keeps a scan there', async () => {
    transcript(sid(1))
    await run()
    expect(pages()).toHaveLength(1)
    expect(saved).toEqual([])

    transcript(sid(2), { at: '2026-04-09T10:00:00.000Z' })
    await engine.digestNow(sid(2), 'ended')
    expect(Object.keys(saved.at(-1)!.sessions)).toEqual([sid(2)])
  })
})

describe('a removed worktree’s switch, for a session started below its root', () => {
  const tree = (): string => join(repo, '.claude', 'worktrees', 'quiet')

  /** One old session of a folder inside a worktree that is gone now. */
  function removedBelow(): void {
    git(repo, ['worktree', 'add', '-q', tree(), '-b', 'feat/quiet'])
    const below = join(tree(), 'packages', 'api')
    mkdirSync(below, { recursive: true })
    transcript(sid(1), { folder: below, branch: 'feat/quiet' })
    rmSync(tree(), { recursive: true, force: true })
    git(repo, ['worktree', 'prune'])
  }

  it('leaves the session out of the count', async () => {
    removedBelow()
    await setSessionDigests(tree(), false)
    const subject = importer()
    await subject.scan(repo)
    expect(await subject.state(repo)).toMatchObject({ phase: 'nothing', skipped: { off: 1 } })
  })

  it('refuses its page when the value turns off after the count', async () => {
    removedBelow()
    // An older session of the repository, written first: the switch turns off after it.
    transcript(sid(2), { at: '2026-02-01T10:00:00.000Z' })
    const result = await run(importer(), repo, () => setSessionDigests(tree(), false))
    expect(result).toMatchObject({ counts: { written: 1, skipped: { off: 1 } } })
    expect(pages()).toEqual(['2026-02-01-aaaaaaa2.md'])
  })
})

describe('I8: the switch', () => {
  it('says the folder is off and imports nothing', async () => {
    transcript(sid(1))
    await setSessionDigests(repo, false)
    const subject = importer()
    await subject.scan(repo)
    // The job is the checkout's, the switch is the folder's: the answer says whose it is.
    expect(await subject.state(repo)).toEqual({ phase: 'off', folder: repo })
    await subject.start(repo)
    expect(pages()).toEqual([])
  })

  it('counts and imports the sessions from before it was turned back on', async () => {
    transcript(sid(1))
    await setSessionDigests(repo, false, Date.parse('2026-02-01T00:00:00.000Z'))
    await setSessionDigests(repo, true, Date.parse('2026-05-01T00:00:00.000Z'))
    const subject = importer()
    await subject.scan(repo)
    expect(await subject.state(repo)).toMatchObject({ phase: 'ready', count: 1, beforeOn: 1 })
    await subject.start(repo)
    expect(pages()).toHaveLength(1)
  })

  it('skips the sessions of a worktree whose own digests are off', async () => {
    const tree = join(repo, '.claude', 'worktrees', 'quiet')
    git(repo, ['worktree', 'add', '-q', '-b', 'feat/quiet', tree])
    transcript(sid(1))
    transcript(sid(2), { folder: tree, branch: 'feat/quiet' })
    await setSessionDigests(tree, false)
    expect(await run()).toMatchObject({ total: 1, counts: { written: 1, skipped: { off: 1 } } })
    expect(pages()).toEqual(['2026-03-04-aaaaaaa1.md'])
  })

  it('stops and says why when the switch goes off during a run', async () => {
    for (let i = 1; i <= 3; i++) transcript(sid(i))
    const off = (): Promise<void> => setSessionDigests(repo, false)
    expect(await run(importer(), repo, off)).toMatchObject({
      phase: 'done',
      stopped: 'off',
      counts: { written: 1 }
    })
    expect(pages()).toHaveLength(1)
  })

  it('imports nothing when the switch file cannot be read', async () => {
    transcript(sid(1))
    mkdirSync(userData.dir, { recursive: true })
    writeFileSync(join(userData.dir, 'session-digests.json'), '{ not json')
    const subject = importer()
    await subject.scan(repo)
    expect(await subject.state(repo)).toEqual({
      phase: 'error',
      reason: 'switch-unreadable',
      file: join(userData.dir, 'session-digests.json')
    })
    await subject.start(repo)
    expect(pages()).toEqual([])
  })

  it('stops when the switch file turns unreadable during a run', async () => {
    for (let i = 1; i <= 3; i++) transcript(sid(i))
    const file = join(userData.dir, 'session-digests.json')
    const garble = (): void => {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, '{ not json')
    }
    expect(await run(importer(), repo, garble)).toMatchObject({
      stopped: 'switch-unreadable',
      file,
      counts: { written: 1 }
    })
    expect(pages()).toHaveLength(1)
  })

  it('keeps and logs no word of a session whose folder is off, counted or refused', async () => {
    const tree = join(repo, '.claude', 'worktrees', 'quiet')
    git(repo, ['worktree', 'add', '-q', tree, '-b', 'feat/quiet'])
    const words = 'zebraquartz'
    transcript(sid(1))
    transcript(sid(2), { folder: tree, branch: 'feat/quiet', first: words, last: `${words} done` })
    const said: unknown[] = []
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args) => void said.push(args.map(String)))
    )
    const states: ImportState[] = []
    try {
      // Off when counted.
      await setSessionDigests(tree, false)
      const subject = importer()
      subject.onChange((_, state) => states.push(state))
      await run(subject)
      // On when counted, off by the time it is written: refused at the write door.
      rmSync(memoryDirFor(repo), { recursive: true, force: true })
      await setSessionDigests(tree, true)
      expect(await run(subject, repo, () => setSessionDigests(tree, false))).toMatchObject({
        counts: { skipped: { off: 1 } }
      })
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
    const written = readdirSync(tmp, { recursive: true, encoding: 'utf8' })
      .filter((f) => !f.startsWith('projects') && !f.includes('.git'))
      .map((f) => join(tmp, f))
      .filter((f) => statSync(f).isFile())
      .filter((f) => readFileSync(f, 'utf8').includes(words))
    expect(written).toEqual([])
    expect(JSON.stringify([said, states])).not.toContain(words)
  })

  it('leaves a live digest refused for a session from before the switch went back on', async () => {
    transcript(sid(1))
    await setSessionDigests(repo, false)
    await setSessionDigests(repo, true, NOW)
    await engine.digestNow(sid(1), 'ended')
    expect(pages()).toEqual([])
  })
})

/** A commit made inside the three minutes of a session dated {@link MARCH}. */
const IN_MARCH = '2026-03-04T10:00:30.000Z'

/** A linked worktree of the repository with one session that committed in it. */
function worktreeSession(path: string, branch: string, n: number): void {
  git(repo, ['worktree', 'add', '-q', '-b', branch, path])
  commit(path, `feat: from ${branch}`, IN_MARCH)
  transcript(sid(n), { folder: path, branch, committed: IN_MARCH })
}

const removeWorktree = (path: string): void =>
  void git(repo, ['worktree', 'remove', '--force', path])

describe('a worktree removed once its sessions are counted', () => {
  const beside = (): string => join(tmp, 'proj-late')

  /** No folder again, its pages in the repository, and words that are true of a removed folder. */
  function removedAndSaidSo(folders: string[]): void {
    for (const folder of folders) expect(existsSync(folder)).toBe(false)
    const names = pages()
    expect(names).toHaveLength(folders.length)
    for (const name of names) {
      expect(page(name)).not.toContain('Not a git repository')
      expect(page(name)).toContain('evidence: orphan')
      expect(page(name)).toContain('feat: from')
    }
  }

  for (const [when, forget] of [
    ['after the git probe has forgotten it', true],
    ['inside the 60 s the git probe remembers it', false]
  ] as const) {
    it(`is not created again, ${when}`, async () => {
      worktreeSession(beside(), 'feat/late', 1)
      const subject = importer()
      await subject.scan(repo)
      removeWorktree(beside())
      if (forget) clearGitProbeCache()
      await subject.start(repo)
      expect(await subject.state(repo)).toMatchObject({ counts: { written: 1, failed: 0 } })
      removedAndSaidSo([beside()])
    })
  }

  it('is not created again when removed between two sessions of a run', async () => {
    const second = join(tmp, 'proj-second')
    worktreeSession(beside(), 'feat/late', 1)
    worktreeSession(second, 'feat/second', 2)
    let removed = false
    const result = await run(importer(), repo, () => {
      if (removed) return
      removed = true
      removeWorktree(beside())
      removeWorktree(second)
    })
    expect(result).toMatchObject({ counts: { written: 2, failed: 0 } })
    expect(existsSync(beside())).toBe(false)
    expect(existsSync(second)).toBe(false)
    expect(pages()).toHaveLength(2)
    for (const name of pages()) expect(page(name)).not.toContain('Not a git repository')
  })

  it('says it was removed when it went while git was reading it', async () => {
    worktreeSession(beside(), 'feat/late', 1)
    const subject = importer()
    await subject.scan(repo)
    beforeGit = () => {
      beforeGit = () => undefined
      removeWorktree(beside())
    }
    await subject.start(repo)
    removedAndSaidSo([beside()])
  })

  it('says it was removed when it was under .claude/worktrees', async () => {
    const tree = join(repo, '.claude', 'worktrees', 'late')
    worktreeSession(tree, 'feat/late', 1)
    const subject = importer()
    await subject.scan(repo)
    removeWorktree(tree)
    await subject.start(repo)
    removedAndSaidSo([tree])
  })

  it('still obeys its own switch, turned off after the count', async () => {
    worktreeSession(beside(), 'feat/late', 1)
    const subject = importer()
    await subject.scan(repo)
    await setSessionDigests(beside(), false)
    removeWorktree(beside())
    clearGitProbeCache()
    await subject.start(repo)
    expect(await subject.state(repo)).toMatchObject({ counts: { written: 0, skipped: { off: 1 } } })
    expect(existsSync(beside())).toBe(false)
    expect(pages()).toEqual([])
  })

  it('writes nothing where the memory’s own folder is gone', async () => {
    const notes = join(tmp, 'notes')
    mkdirSync(notes)
    transcript(sid(1), { folder: notes })
    const subject = importer()
    await subject.scan(notes)
    rmSync(notes, { recursive: true })
    clearGitProbeCache()
    await subject.start(notes)
    expect(await subject.state(notes)).toMatchObject({ counts: { written: 0, failed: 1 } })
    expect(existsSync(notes)).toBe(false)
  })
})

describe('a removed folder goes only to the repository that can be shown to have had it', () => {
  const WORDS = 'WORDS OF THE OTHER PROJECT'

  /** A repository below `parent`, with a session in a worktree kept beside it, then removed. */
  function otherRepoBelow(parent: string): { other: string; tree: string } {
    const other = join(parent, 'other')
    mkdirSync(other, { recursive: true })
    git(other, ['init', '-q', '-b', 'main'])
    commit(other, 'chore: start', '2026-01-01T00:00:00.000Z')
    const tree = join(parent, 'other-feature')
    git(other, ['worktree', 'add', '-q', '-b', 'feat/x', tree])
    transcript(sid(2), { folder: tree, branch: 'feat/x', at: APRIL, last: WORDS })
    return { other, tree }
  }

  /** The import of `folder` took only its own session. */
  async function onlyItsOwn(folder: string): Promise<void> {
    const subject = importer()
    await subject.scan(folder)
    expect(await subject.state(folder)).toMatchObject({ phase: 'ready', count: 1, gone: 0 })
    await subject.start(folder)
    expect(pages(folder)).toEqual(['2026-03-04-aaaaaaa1.md'])
  }

  it('a plain folder takes no removed folder below it', async () => {
    const org = join(tmp, 'org')
    const old = join(org, 'old-project')
    mkdirSync(old, { recursive: true })
    transcript(sid(1), { folder: org })
    transcript(sid(2), { folder: old, at: APRIL, last: WORDS })
    rmSync(old, { recursive: true })
    await onlyItsOwn(org)
  })

  it('a plain folder takes nothing of a repository below it that is off', async () => {
    const org = join(tmp, 'org')
    mkdirSync(org)
    transcript(sid(1), { folder: org })
    const { other, tree } = otherRepoBelow(org)
    await setSessionDigests(other, false)
    git(other, ['worktree', 'remove', '--force', tree])
    clearGitProbeCache()
    await onlyItsOwn(org)
  })

  it('a checkout takes no removed worktree of a repository below it', async () => {
    transcript(sid(1))
    const { other, tree } = otherRepoBelow(repo)
    await setSessionDigests(other, false)
    git(other, ['worktree', 'remove', '--force', tree])
    clearGitProbeCache()
    await onlyItsOwn(repo)
  })

  it('nor one under that repository’s own .claude/worktrees', async () => {
    transcript(sid(1))
    const other = join(repo, 'other')
    mkdirSync(other)
    git(other, ['init', '-q', '-b', 'main'])
    transcript(sid(2), {
      folder: join(other, '.claude', 'worktrees', 'x'),
      at: APRIL,
      last: WORDS
    })
    await onlyItsOwn(repo)
  })

  it('nor one where another repository stands now, though its history had the path', async () => {
    transcript(sid(1))
    const lib = join(repo, 'lib')
    mkdirSync(join(lib, 'src'), { recursive: true })
    writeFileSync(join(lib, 'src', 'a.ts'), 'export {}\n')
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-q', '-m', 'feat: lib'])
    git(repo, ['rm', '-q', '-r', 'lib'])
    git(repo, ['commit', '-q', '-m', 'chore: drop lib'])
    mkdirSync(lib)
    git(lib, ['init', '-q', '-b', 'main'])
    transcript(sid(2), { folder: join(lib, 'src'), at: APRIL, last: WORDS })
    await onlyItsOwn(repo)
  })

  it('takes a removed worktree kept in its -worktrees folder', async () => {
    const tree = join(tmp, 'proj-worktrees', 'late')
    worktreeSession(tree, 'feat/late', 1)
    removeWorktree(tree)
    clearGitProbeCache()
    expect(await run()).toMatchObject({ counts: { written: 1 } })
  })

  it('nor a repository it held as a submodule', async () => {
    transcript(sid(1))
    const head = git(repo, ['rev-parse', 'HEAD']).trim()
    git(repo, ['update-index', '--add', '--cacheinfo', `160000,${head},vendor`])
    git(repo, ['commit', '-q', '-m', 'chore: add the submodule'])
    transcript(sid(2), { folder: join(repo, 'vendor'), at: APRIL, last: WORDS })
    await onlyItsOwn(repo)
  })

  it('takes a removed subfolder its history knows', async () => {
    const api = join(repo, 'packages', 'api')
    mkdirSync(api, { recursive: true })
    writeFileSync(join(api, 'index.ts'), 'export {}\n')
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-q', '-m', 'feat: api'])
    transcript(sid(1), { folder: api })
    git(repo, ['rm', '-q', '-r', 'packages'])
    git(repo, ['commit', '-q', '-m', 'chore: drop the api'])
    expect(existsSync(api)).toBe(false)
    expect(await run()).toMatchObject({ counts: { written: 1 } })
  })

  it('takes a worktree kept inside it that git still lists', async () => {
    const tree = join(repo, 'tree-inside')
    worktreeSession(tree, 'feat/inside', 1)
    rmSync(tree, { recursive: true })
    expect(await run()).toMatchObject({ counts: { written: 1 } })
  })
})

describe('a short session that committed is imported, as it is digested live', () => {
  it('counts and writes it, with its commit', async () => {
    commit(repo, 'feat: done by one prompt', IN_MARCH)
    transcript(sid(1), { turns: 1, committed: IN_MARCH })
    const subject = importer()
    await subject.scan(repo)
    expect(await subject.state(repo)).toMatchObject({ phase: 'ready', count: 1 })
    await subject.start(repo)
    expect(page(pages()[0]!)).toContain('feat: done by one prompt')
  })

  it('counts and writes one whose subagent committed', async () => {
    commit(repo, 'feat: done by a subagent', IN_MARCH)
    const path = transcript(sid(1), { turns: 1 })
    const dir = join(dirname(path), sid(1), 'subagents')
    mkdirSync(dir, { recursive: true })
    const at = { timestamp: IN_MARCH, cwd: repo, sessionId: sid(1), isSidechain: true }
    writeFileSync(
      join(dir, 'agent-1.jsonl'),
      [
        {
          ...at,
          type: 'assistant',
          message: {
            id: 'a1',
            content: [
              { type: 'tool_use', id: 's1', name: 'Bash', input: { command: 'git commit -m x' } }
            ]
          }
        },
        {
          ...at,
          type: 'user',
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 's1' }] }
        }
      ]
        .map((l) => JSON.stringify(l))
        .join('\n') + '\n'
    )
    expect(await run()).toMatchObject({ counts: { written: 1 } })
  })

  it('reports one whose commit cannot be found as too short, not as failed', async () => {
    // There when it is counted, gone before the run. A commit that never was is not counted.
    commit(repo, 'feat: dropped before the run', IN_MARCH)
    transcript(sid(1), { turns: 1, committed: IN_MARCH })
    const subject = importer()
    await subject.scan(repo)
    expect(await subject.state(repo)).toMatchObject({ phase: 'ready', count: 1 })
    git(repo, ['reset', '-q', '--hard', 'HEAD~1'])
    await subject.start(repo)
    expect(await subject.state(repo)).toMatchObject({
      counts: { written: 0, failed: 0, skipped: { 'too-short': 1 } }
    })
    expect(pages()).toEqual([])
  })
})

describe('an imported digest that finds only other commits', () => {
  it('says none are claimed, not that the session made none', async () => {
    commit(repo, 'feat: by a script', IN_MARCH)
    transcript(sid(1))
    await run()
    const text = page(pages()[0]!)
    expect(text).toContain('none are claimed')
    expect(text).not.toContain('none in this session')
    expect(text).toContain('1 other commit landed')
  })
})

describe('the date of an imported digest', () => {
  it('is the last message’s, not that of a line written later', async () => {
    const path = transcript(sid(1))
    const later = { type: 'system', timestamp: '2026-09-01T10:00:00.000Z', sessionId: sid(1) }
    appendFileSync(path, `${JSON.stringify(later)}\n`)
    utimesSync(path, Date.parse(MARCH) / 1000, Date.parse(MARCH) / 1000)
    const subject = importer()
    await subject.scan(repo)
    expect(await subject.state(repo)).toMatchObject({ from: '2026-03-04', to: '2026-03-04' })
    await subject.start(repo)
    expect(pages()).toEqual(['2026-03-04-aaaaaaa1.md'])
    expect(page(pages()[0]!)).toContain('last active 2026-03-04')
  })
})

describe('what a run refuses to do twice', () => {
  it('writes no second page when a live digest lands after the count', async () => {
    transcript(sid(1))
    const subject = importer()
    await subject.scan(repo)
    await engine.digestNow(sid(1), 'ended')
    await subject.start(repo)
    expect(await subject.state(repo)).toMatchObject({
      counts: { written: 0, skipped: { 'has-digest': 1 } }
    })
    expect(pages()).toHaveLength(1)
  })

  it('leaves a finished answer alone when asked to start again', async () => {
    transcript(sid(1))
    const subject = importer()
    await subject.scan(repo)
    await subject.start(repo)
    await subject.start(repo)
    expect(await subject.state(repo)).toMatchObject({ phase: 'done', counts: { written: 1 } })
  })
})

describe('once everything has its digest', () => {
  const idleAfter = async (subject: DigestImporter): Promise<ImportState> => {
    await subject.dismiss(repo)
    return subject.state(repo)
  }

  it('says so after a full run and after an answer of nothing', async () => {
    transcript(sid(1))
    const subject = importer()
    await run(subject)
    expect(await idleAfter(subject)).toEqual({ phase: 'idle', complete: true })
    await subject.scan(repo)
    expect(await idleAfter(subject)).toEqual({ phase: 'idle', complete: true })
  })

  it('does not say so while a session is still left to import', async () => {
    transcript(sid(1))
    transcript(sid(2))
    live.add(sid(2))
    const subject = importer()
    await run(subject)
    expect(await idleAfter(subject)).toEqual({ phase: 'idle' })
  })
})

/** A removed worktree kept at `path`, with one session that ran in `below` of it. */
function removedTree(path: string, n: number, below = ''): string {
  git(repo, ['worktree', 'add', '-q', '-b', `feat/${n}`, path])
  if (below) mkdirSync(join(path, below), { recursive: true })
  transcript(sid(n), { folder: join(path, below), branch: `feat/${n}`, at: APRIL })
  removeWorktree(path)
  clearGitProbeCache()
  return path
}

/** What the count of `folder` says it would import. */
async function counted(folder = repo): Promise<ImportState> {
  const subject = importer()
  await subject.scan(folder)
  return subject.state(folder)
}

/** A subfolder the history of the repository has, gone from disk, with one session. */
function droppedSubfolder(name: string, n: number): string {
  const dir = join(repo, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'index.ts'), 'export {}\n')
  git(repo, ['add', '-A'])
  git(repo, ['commit', '-q', '-m', `feat: ${n}`])
  transcript(sid(n), { folder: dir })
  rmSync(dir, { recursive: true })
  return dir
}

describe('every possible owner of a removed folder is asked, in order', () => {
  const beside = (...rest: string[]): string => join(tmp, 'proj-worktrees', ...rest)

  it('asks the repository past a plain parent that ran a session of its own', async () => {
    transcript(sid(1), { folder: tmp })
    removedTree(beside('w'), 2)
    expect(await run()).toMatchObject({ counts: { written: 1 } })
    expect(pages()).toEqual([`${APRIL.slice(0, 10)}-aaaaaaa2.md`])
  })

  it('asks it past a parent that is a git checkout', async () => {
    git(tmp, ['init', '-q', '-b', 'main'])
    transcript(sid(1), { folder: tmp })
    removedTree(beside('w'), 2)
    clearGitProbeCache()
    expect(await run()).toMatchObject({ counts: { written: 1 } })
  })

  it('finds the -worktrees folder two levels up', async () => {
    removedTree(beside('team', 'w'), 2)
    expect(await run()).toMatchObject({ counts: { written: 1 } })
  })

  it('takes a session started below the root of a removed sibling worktree', async () => {
    removedTree(beside('w'), 2, join('packages', 'api'))
    expect(await run()).toMatchObject({ counts: { written: 1 } })
  })

  it('gives nobody a -worktrees folder whose repository is gone', async () => {
    git(tmp, ['init', '-q', '-b', 'main'])
    transcript(sid(1), { folder: tmp })
    transcript(sid(2), { folder: join(tmp, 'gone-worktrees', 'w'), at: APRIL })
    clearGitProbeCache()
    expect(await counted(tmp)).toMatchObject({ phase: 'ready', count: 1, gone: 0 })
    expect(await counted()).toMatchObject({ phase: 'nothing' })
  })

  it('gives nobody one whose <repo> is a plain folder', async () => {
    const plain = join(tmp, 'plain')
    mkdirSync(plain)
    transcript(sid(1), { folder: plain })
    transcript(sid(2), { folder: join(tmp, 'plain-worktrees', 'w'), at: APRIL })
    expect(await counted(plain)).toMatchObject({ phase: 'ready', count: 1, gone: 0 })
  })

  it('leaves to another repository what stood in it, kept inside the -worktrees folder', async () => {
    const other = beside('other')
    mkdirSync(other, { recursive: true })
    git(other, ['init', '-q', '-b', 'main'])
    transcript(sid(2), { folder: join(other, 'gone'), at: APRIL })
    expect(await counted()).toMatchObject({ phase: 'nothing' })
  })

  // A backslash is an ordinary letter in a name here, and an escape to a git pattern.
  it.skipIf(process.platform === 'win32')(
    'takes a removed subfolder whose name a git pattern would read otherwise',
    async () => {
      droppedSubfolder('lib\\[1]*', 1)
      expect(await run()).toMatchObject({ counts: { written: 1 } })
    }
  )

  it('asks the next checkout out when the nearest says no', async () => {
    const tree = join(repo, 'tree-inside')
    git(repo, ['worktree', 'add', '-q', '-b', 'feat/inside', tree])
    // Never committed: the worktree's history has nothing there, but git lists the worktree.
    transcript(sid(1), { folder: join(tree, 'scratch') })
    clearGitProbeCache()
    expect(await run()).toMatchObject({ counts: { written: 1 } })
  })

  it('looks through a repository’s history once for all its removed folders', async () => {
    droppedSubfolder('one', 1)
    droppedSubfolder('two', 2)
    expect(await run()).toMatchObject({ counts: { written: 2 } })
    expect(git$.calls.filter((args) => args.includes('--diff-filter=A'))).toHaveLength(1)
  })
})

describe('a git look that gets no answer is not a no', () => {
  it('never calls a session too short when git could not be read', async () => {
    commit(repo, 'feat: it', MARCH)
    transcript(sid(1), { turns: 1, committed: MARCH })
    git$.down = 'log'
    const subject = importer()
    await subject.scan(repo)
    expect(await subject.state(repo)).toEqual({ phase: 'nothing', skipped: { unchecked: 1 } })
    await subject.dismiss(repo)
    expect(await subject.state(repo)).toEqual({ phase: 'idle' })
    git$.down = null
    expect(await run(subject)).toMatchObject({ counts: { written: 1 } })
  })

  for (const look of ['log', 'worktree']) {
    it(`counts the session apart and keeps the line, when ${look} times out`, async () => {
      droppedSubfolder('api', 1)
      git$.down = look
      const subject = importer()
      await subject.scan(repo)
      expect(await subject.state(repo)).toEqual({ phase: 'nothing', skipped: { unchecked: 1 } })
      await subject.dismiss(repo)
      expect(await subject.state(repo)).toEqual({ phase: 'idle' })
      git$.down = null
      expect(await run(subject)).toMatchObject({ counts: { written: 1 } })
    })
  }
})

describe('Cancel while removed folders are placed', () => {
  it('is read before the history is looked at', async () => {
    droppedSubfolder('api', 1)
    const subject = importer()
    git$.onCall = (args) => {
      if (args.includes('worktree')) void subject.stop(repo)
    }
    await subject.scan(repo)
    expect(await subject.state(repo)).toEqual({ phase: 'idle' })
    expect(git$.calls.filter((args) => args.includes('--diff-filter=A'))).toEqual([])
  })

  it('is read between two folders', async () => {
    let asked = 0
    const found = await ownersOfRemovedFolders([join(tmp, 'a'), join(tmp, 'b')], {
      cancelled: () => asked++ > 0
    })
    expect(found.size).toBe(1)
  })
})

describe('a count that was put away', () => {
  it('is not run by a start that comes late', async () => {
    transcript(sid(1))
    const subject = importer()
    await subject.scan(repo)
    await subject.dismiss(repo)
    await subject.start(repo)
    expect(await subject.state(repo)).toEqual({ phase: 'idle' })
    expect(pages()).toEqual([])
  })
})

describe('a history too long to read at once', () => {
  /** Removed folders of the repository, their owners asked with room for almost no output. */
  async function ask(
    ...names: string[]
  ): Promise<Map<string, Awaited<ReturnType<typeof ownersOfRemovedFolders>>>> {
    const folders = names.map((name) => join(repo, name))
    const found = await ownersOfRemovedFolders(folders, { maxOutput: 64 })
    return new Map(names.map((name, i) => [name, found.get(folders[i]!)])) as never
  }

  beforeEach(() => {
    mkdirSync(join(repo, 'heavy'))
    for (let i = 0; i < 8; i++) {
      writeFileSync(join(repo, 'heavy', `a-file-with-a-long-name-${i}.ts`), 'export {}\n')
    }
    mkdirSync(join(repo, 'lib'))
    writeFileSync(join(repo, 'lib', 'index.ts'), 'export {}\n')
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-q', '-m', 'feat: heavy and light'])
    rmSync(join(repo, 'heavy'), { recursive: true })
    rmSync(join(repo, 'lib'), { recursive: true })
  })

  it('does not let one heavy folder decide for the others', async () => {
    const owner = { kind: 'owner', checkout: realpathSync(repo) }
    const found = await ask('heavy', 'lib', 'never-there')
    expect(found.get('heavy')).toEqual(owner)
    expect(found.get('lib')).toEqual(owner)
    expect(found.get('never-there')).toEqual({ kind: 'nobody' })
  })
})

// The two looks into a history must say the same of every folder. A limit of one byte sends each
// question to the look at one folder.
describe.each([
  ['in one walk', undefined],
  ['one folder at a time', 1]
])('what a history knows, read %s', (_, maxOutput) => {
  const save = (dir: string): void => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'index.ts'), 'export {}\n')
    git(repo, ['add', '-A'])
  }

  /** Whose the removed `name` of the repository is said to be. */
  async function whose(name: string): Promise<string> {
    const folder = join(repo, name)
    rmSync(folder, { recursive: true, force: true })
    const found = await ownersOfRemovedFolders([folder], { maxOutput })
    return found.get(folder)!.kind
  }

  afterEach(() => {
    const oneLooks = git$.calls.filter((args) => args.includes('--format=%H'))
    expect(oneLooks.length > 0).toBe(maxOutput !== undefined)
  })

  it('has a folder added and removed inside a branch since merged and deleted', async () => {
    git(repo, ['checkout', '-q', '-b', 'side'])
    save(join(repo, 'api'))
    git(repo, ['commit', '-q', '-m', 'feat: api'])
    git(repo, ['rm', '-q', '-r', 'api'])
    git(repo, ['commit', '-q', '-m', 'chore: drop the api'])
    git(repo, ['checkout', '-q', 'main'])
    commit(repo, 'chore: main', '2026-01-03T00:00:00.000Z')
    git(repo, ['merge', '-q', '--no-ff', '--no-edit', 'side'])
    git(repo, ['branch', '-q', '-D', 'side'])
    expect(await whose('api')).toBe('owner')
  })

  it('has files that came in only through a merge commit', async () => {
    git(repo, ['checkout', '-q', '-b', 'side'])
    commit(repo, 'chore: side', '2026-01-02T00:00:00.000Z')
    git(repo, ['checkout', '-q', 'main'])
    commit(repo, 'chore: main', '2026-01-03T00:00:00.000Z')
    git(repo, ['merge', '-q', '--no-ff', '--no-commit', 'side'])
    // As `git subtree add` leaves them: in the merge commit and in neither parent.
    save(join(repo, 'vendored'))
    git(repo, ['commit', '-q', '-m', 'merge: bring the api in'])
    expect(await whose('vendored')).toBe('owner')
  })

  it('has nothing under a submodule link', async () => {
    const head = git(repo, ['rev-parse', 'HEAD']).trim()
    git(repo, ['update-index', '--add', '--cacheinfo', `160000,${head},module`])
    git(repo, ['commit', '-q', '-m', 'chore: add the submodule'])
    expect(await whose('module')).toBe('nobody')
  })

  // A backslash, a bracket and a star are letters in a name, and marks in a git pattern.
  it.skipIf(process.platform === 'win32')('reads a name as a name', async () => {
    save(join(repo, 'lib'))
    save(join(repo, 'odd\\[1]*'))
    git(repo, ['commit', '-q', '-m', 'feat: two'])
    expect(await whose('odd\\[1]*')).toBe('owner')
    expect(await whose('l?b')).toBe('nobody')
  })
})

describe('counts what it will write, not what a git call suggests', () => {
  it('leaves out of the count a short session whose git call made no commit', async () => {
    // Two turns, no answered prompt, a `git commit` that left nothing on the branch.
    transcript(sid(1), { turns: 2, committed: MARCH })
    const subject = importer()
    await subject.scan(repo)
    expect(await subject.state(repo)).toEqual({ phase: 'nothing', skipped: { 'too-short': 1 } })
    expect(pages()).toEqual([])
  })

  it('counts the same session when its commit is there', async () => {
    commit(repo, 'feat: it', MARCH)
    transcript(sid(1), { turns: 2, committed: MARCH })
    const subject = importer()
    await subject.scan(repo)
    expect(await subject.state(repo)).toMatchObject({ phase: 'ready', count: 1 })
    await subject.start(repo)
    expect(await subject.state(repo)).toMatchObject({ counts: { written: 1 } })
  })
})

describe('S-5: a new repository gets its past sessions', () => {
  let notices: FirstOpenNotice[]

  beforeEach(() => {
    notices = []
  })

  const deps = (over: Partial<FirstOpenDeps> = {}): FirstOpenDeps => ({
    sessions: async () =>
      importSessions(await scanFoldersUncached({ rootDir: projects, fullScrape: true })),
    liveIds: async () => live,
    setting: sessionDigestSetting,
    importSession: (args) => engine.importSession(args),
    indexImported,
    now: () => NOW,
    turn: async () => between(),
    home: userData.dir,
    leftOut: async () => false,
    stopped: () => false,
    notify: (notice) => void notices.push(notice),
    ...over
  })
  const fill = (over: Partial<FirstOpenDeps> = {}, folder?: string): Promise<number> =>
    importFirstOpen(deps(over), folder)

  /** A day of March or April, one later per `n`. */
  const day = (n: number): string => new Date(Date.parse(MARCH) + n * 86_400_000).toISOString()
  const id8 = (name: string): string => name.slice(11, 19)
  const short = (...ns: number[]): string[] => ns.map((n) => sid(n).slice(0, 8)).sort()
  const taken = (checkout = repo): string[] => pages(checkout).map(id8).sort()

  function otherRepo(name = 'other'): string {
    const dir = join(tmp, name)
    mkdirSync(dir)
    git(dir, ['init', '-q', '-b', 'main'])
    commit(dir, 'chore: start', '2026-01-01T00:00:00.000Z')
    return dir
  }

  // Capture gaps S-6: a folder not turned on is neither filled nor counted.
  it('takes nothing while the default is off and the folder was not turned on', async () => {
    transcript(sid(1), { at: MARCH })
    await setCaptureByDefault(false)
    const subject = importer()
    await subject.scan(repo)
    expect(await subject.state(repo)).toMatchObject({ phase: 'off' })
    expect(await fill()).toBe(0)
    expect(pages()).toEqual([])
    expect(notices).toEqual([])
    // On again: what ended while it was off stays out of the fill.
    await setCaptureByDefault(true, Date.parse(MARCH) + 86_400_000)
    const other = otherRepo()
    transcript(sid(2), { at: MARCH, folder: other })
    expect(await fill({}, other)).toBe(0)
    expect(pages(other)).toEqual([])
  })

  it('an empty memory fills once', async () => {
    // Twenty-six that pass, and the newest of all too short for a page.
    for (let n = 1; n <= 26; n++) transcript(sid(n), { at: day(n) })
    transcript(sid(27), { at: day(27), turns: 2 })

    expect(await fill()).toBe(25)
    expect(taken()).toEqual(short(...Array.from({ length: 25 }, (_, i) => i + 2)))
    for (const name of pages()) {
      expect(page(name)).toContain(' · local only · imported, last active ')
      expect(digestMark(page(name))).toBe('local only')
    }
    expect(notices).toEqual([
      {
        folderPath: realpathSync(repo),
        kind: 'info',
        title: 'Past sessions added to memory',
        description:
          'Past sessions of proj added to its memory: 25. They were added on this computer only, no model read them. Open Project memory to read them.',
        titleKey: 'scheduler.notice.memoryImportTitle',
        descriptionKey: 'scheduler.notice.memoryImportBody',
        params: { folder: 'proj', count: 25 }
      }
    ])

    // A second start adds nothing, and pages a person deletes do not come back.
    expect(await fill()).toBe(0)
    rmSync(sessionsDir(), { recursive: true })
    expect(await fill()).toBe(0)
    expect(pages()).toEqual([])
    expect(notices).toHaveLength(1)
  }, 60_000)

  it('leaves a memory with digests alone, also after its pages are deleted', async () => {
    transcript(sid(1))
    mkdirSync(sessionsDir(), { recursive: true })
    writeFileSync(join(sessionsDir(), '2025-01-01-bbbbbbbb.md'), '# T\n')
    expect(await fill()).toBe(0)
    rmSync(sessionsDir(), { recursive: true })
    expect(await fill()).toBe(0)
    expect(pages()).toEqual([])
    expect(notices).toEqual([])
  })

  it('counts a memory that holds only brief pages as empty', async () => {
    transcript(sid(1), { turns: 1, typed: true, at: MARCH })
    await engine.importSession({
      sessionId: sid(1),
      transcriptPath: transcripts.get(sid(1))!,
      folder: repo,
      memoryFolder: repo,
      gone: false,
      branch: 'main',
      title: 't',
      mtimeMs: Date.parse(MARCH)
    })
    expect(page(pages()[0]!)).toContain(' · brief · ')
    rmSync(join(userData.dir, '.harnu'), { recursive: true, force: true })
    transcript(sid(2), { at: APRIL })
    expect(await fill()).toBe(1)
    expect(taken()).toEqual(short(1, 2))
  })

  it('marks a short session’s page brief and local only, and it stays brief', async () => {
    transcript(sid(1), { turns: 1, typed: true })
    expect(await fill()).toBe(1)
    expect(page(pages()[0]!)).toContain(' · brief · local only · ')
    expect(digestMark(page(pages()[0]!))).toBe('brief')
    // Nothing new in it: a later look, the catch-up's say, does not rewrite it unmarked.
    await engine.digestNow(sid(1), 'ended')
    expect(pages()).toHaveLength(1)
    expect(page(pages()[0]!)).toContain(' · brief · local only · ')
    expect(page(pages()[0]!).match(/^_Session /gm)).toHaveLength(1)
  })

  it('gives a session with a commit and too few turns its full page', async () => {
    commit(repo, 'feat: it', MARCH)
    transcript(sid(1), { turns: 1, committed: MARCH })
    expect(await fill()).toBe(1)
    expect(page(pages()[0]!)).not.toContain(' · brief · ')
  })

  it('writes nothing for a folder that is off', async () => {
    transcript(sid(1))
    await setSessionDigests(repo, false)
    expect(await fill()).toBe(0)
    expect(pages()).toEqual([])
    expect(notices).toEqual([])
  })

  it('leaves out a session that ran while its folder was off', async () => {
    const old = transcript(sid(1), { at: MARCH })
    transcript(sid(2), { at: APRIL })
    await setSessionDigests(repo, false, Date.parse('2026-03-20T00:00:00.000Z'))
    await setSessionDigests(repo, true, Date.parse('2026-04-01T00:00:00.000Z'))
    // A line written since, a rename say, moves the file's time and no activity.
    utimesSync(old, Date.parse(APRIL) / 1000, Date.parse(APRIL) / 1000)
    expect(await fill()).toBe(1)
    expect(taken()).toEqual(short(2))
  })

  it('leaves out the folders that are blocked or left out, each by its own path', async () => {
    const tree = join(repo, '.claude', 'worktrees', 'blocked')
    git(repo, ['worktree', 'add', '-q', '-b', 'feat/blocked', tree])
    transcript(sid(1))
    transcript(sid(2), { folder: tree, branch: 'feat/blocked', at: APRIL })
    clearGitProbeCache()
    expect(await fill({ leftOut: async (folder) => folder === tree })).toBe(1)
    expect(taken()).toEqual(short(1))
  })

  it('leaves a repository that is left out for a later start', async () => {
    transcript(sid(1))
    expect(await fill({ leftOut: async () => true })).toBe(0)
    expect(await fill()).toBe(1)
  })

  it('leaves running sessions to the live digest', async () => {
    transcript(sid(1))
    transcript(sid(2), { at: new Date(NOW - 120_000).toISOString() })
    transcript(sid(3), { at: APRIL })
    live.add(sid(3))
    expect(await fill()).toBe(1)
    expect(taken()).toEqual(short(1))
  })

  it('takes the sessions of a removed worktree', async () => {
    transcript(sid(1))
    transcript(sid(2), { folder: join(repo, '.claude', 'worktrees', 'removed'), at: APRIL })
    expect(await fill()).toBe(2)
    expect(existsSync(join(repo, '.claude', 'worktrees', 'removed'))).toBe(false)
  })

  it('notes what a memory held before the engine’s first write to it', async () => {
    transcript(sid(1), { at: APRIL })
    transcript(sid(2), { at: MARCH })
    // A session ends before the app has looked at the repository.
    await engine.digestNow(sid(1), 'ended')
    expect(pages()).toHaveLength(1)
    expect(await fill()).toBe(1)
    expect(taken()).toEqual(short(1, 2))
  })

  it('imports once when two instances start together', async () => {
    transcript(sid(1))
    transcript(sid(2), { at: APRIL })
    const written = await Promise.all([fill(), fill()])
    expect(written.sort()).toEqual([0, 2])
    expect(pages()).toHaveLength(2)
    expect(notices).toHaveLength(1)
  })

  it('leaves for the next start a repository it did not reach', async () => {
    const other = otherRepo()
    transcript(sid(1), { at: APRIL })
    transcript(sid(2), { folder: other, at: MARCH })
    let done = 0
    const first = await fill({
      importSession: async (args) => {
        done++
        return engine.importSession(args)
      },
      stopped: () => done >= 1
    })
    expect(first).toBe(1)
    expect(await fill()).toBe(1)
    expect([...taken(), ...taken(other)].sort()).toEqual(short(1, 2))
  })

  it('claims nothing while the switch cannot be read', async () => {
    transcript(sid(1))
    const broken = async (): Promise<never> => {
      throw new Error('unreadable')
    }
    expect(await fill({ setting: broken })).toBe(0)
    expect(await fill()).toBe(1)
  })

  it('goes on past a session that cannot be imported', async () => {
    transcript(sid(1), { at: MARCH })
    transcript(sid(2), { at: APRIL })
    const written = await fill({
      importSession: async (args) => {
        if (args.sessionId === sid(2)) throw new Error('broken')
        return engine.importSession(args)
      }
    })
    expect(written).toBe(1)
    expect(taken()).toEqual(short(1))
  })

  it('says it once for several repositories, with the pages written', async () => {
    const other = otherRepo()
    transcript(sid(1), { at: APRIL })
    transcript(sid(2), { folder: other, at: MARCH })
    expect(await fill()).toBe(2)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ params: { folder: 'proj, other', count: 2 } })
  })

  it('names three repositories and counts the rest', async () => {
    transcript(sid(1), { at: day(9) })
    for (let n = 2; n <= 5; n++) transcript(sid(n), { folder: otherRepo(`r${n}`), at: day(9 - n) })
    expect(await fill()).toBe(5)
    expect(notices[0]).toMatchObject({ params: { folder: 'proj, r2, r3 +2', count: 5 } })
  })

  it('fills only the repository of the folder it is asked about', async () => {
    const other = otherRepo()
    transcript(sid(1))
    transcript(sid(2), { folder: other })
    expect(await fill({}, other)).toBe(1)
    expect(taken(other)).toEqual(short(2))
    expect(pages()).toEqual([])
  })

  it('never writes into the home directory', async () => {
    transcript(sid(1))
    vi.stubEnv('HOME', repo)
    try {
      expect(await fill()).toBe(0)
      expect(existsSync(join(repo, '.harnu'))).toBe(false)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  /** Every entry header of the repository's pages. */
  const heads = (): string[] =>
    pages()
      .flatMap((name) => page(name).split('\n'))
      .filter((line) => line.startsWith('_Session '))
  /** The characters a consolidation sweep would send: a marked page is left out. Nothing is sent. */
  const sendable = (): number =>
    pages()
      .map(page)
      .reduce((n, text) => n + (digestMark(text) === null ? text.length : 0), 0)

  /** The session is gone on with: a new question and answer, a minute ago. */
  function resume(id: string): void {
    const path = transcripts.get(id)!
    const at = new Date(NOW - 60_000).toISOString()
    const base = { cwd: repo, sessionId: id, gitBranch: 'main', entrypoint: 'cli' }
    const more = [
      { ...base, type: 'user', timestamp: at, message: { role: 'user', content: 'Go on' } },
      {
        ...base,
        type: 'assistant',
        timestamp: at,
        message: { id: `m-${Math.random()}`, content: [{ type: 'text', text: 'Went on.' }] }
      }
    ]
    appendFileSync(path, more.map((l) => JSON.stringify(l)).join('\n') + '\n')
    utimesSync(path, (NOW - 60_000) / 1000, (NOW - 60_000) / 1000)
  }

  describe('local only belongs to the session', () => {
    const BEFORE = 'Words from before Harnu.'

    it('keeps a filled session local only when it is opened and closed', async () => {
      transcript(sid(1), { at: MARCH, last: BEFORE })
      expect(await fill()).toBe(1)
      await engine.digestNow(sid(1), 'ended')
      expect(heads()).toHaveLength(2)
      for (const head of heads()) expect(head).toContain(' · local only · ')
      expect(sendable()).toBe(0)
    })

    it('keeps it local only when it goes on, also after its pages are deleted', async () => {
      transcript(sid(1), { at: new Date(NOW - 3_600_000).toISOString(), last: BEFORE })
      expect(await fill()).toBe(1)
      resume(sid(1))
      await engine.digestNow(sid(1), 'ended')
      expect(heads()).toHaveLength(2)
      for (const head of heads()) expect(head).toContain(' · local only · ')
      expect(sendable()).toBe(0)

      rmSync(sessionsDir(), { recursive: true })
      resume(sid(1))
      await engine.digestNow(sid(1), 'ended')
      expect(heads()).toHaveLength(1)
      expect(sendable()).toBe(0)
    })

    it('keeps the page recovered from its removed folder local only', async () => {
      const gone = join(repo, '.claude', 'worktrees', 'removed')
      const path = transcript(sid(1), { folder: gone, last: BEFORE })
      expect(await fill()).toBe(1)
      rmSync(sessionsDir(), { recursive: true })
      await engine.digestTranscriptInto({
        sessionId: sid(1),
        transcriptPath: path,
        folder: gone,
        memoryFolder: repo,
        branch: 'main',
        mtimeMs: Date.parse(MARCH) + 60_000
      })
      expect(heads()).toHaveLength(1)
      expect(sendable()).toBe(0)
    })

    it('takes the mark off only when a person asks for the session', async () => {
      transcript(sid(1), { at: MARCH, last: BEFORE })
      expect(await fill()).toBe(1)
      await engine.digestNow(sid(1), 'ended')
      expect(sendable()).toBe(0)

      const subject = importer({ home: userData.dir })
      await subject.scan(repo)
      expect(await subject.state(repo)).toMatchObject({ phase: 'ready', count: 1 })
      await subject.start(repo)
      expect(await subject.state(repo)).toMatchObject({ phase: 'done', counts: { written: 1 } })
      expect(pages()).toHaveLength(2)
      for (const head of heads()) expect(head).not.toContain('local only')
      expect(sendable()).toBeGreaterThan(BEFORE.length)
      expect(statSync(join(sessionsDir(), '2026-03-04-aaaaaaa1.md')).mtimeMs).toBe(
        Date.parse(MARCH) + 60_000
      )
      // Asked once: what it says next is an ordinary session's.
      resume(sid(1))
      await engine.digestNow(sid(1), 'ended')
      for (const head of heads()) expect(head).not.toContain('local only')
    })

    it('does not quote a filled session where the next session reads', async () => {
      transcript(sid(1), { at: MARCH, last: BEFORE })
      expect(await fill()).toBe(1)
      await engine.digestNow(sid(1), 'ended')
      const write = createHandoffWriter({
        now: () => NOW,
        locale: () => 'en',
        prs: async () => null,
        log: () => undefined
      })
      const hot = join(memoryDirFor(repo), 'hot.md')
      // Its own ending, then another session's, which borrows from what was captured.
      for (const id of [sid(1), sid(9)]) {
        await write(repo, id)
        expect(readFileSync(hot, 'utf8')).not.toContain(BEFORE)
      }
    })
  })

  describe('the mark follows the text', () => {
    const BEFORE = 'Words from before Harnu.'
    /** Past the moment the fill began. */
    const AFTER = new Date(NOW + 60_000).toISOString()

    /** A question and its answer, as the lines of a session. */
    const exchange = (id: string, at: string, over: object = {}): object[] => {
      const base = { cwd: repo, sessionId: id, gitBranch: 'main', entrypoint: 'cli' }
      return ['Go on', 'And then?', 'Once more'].flatMap((content, i) => [
        { ...base, type: 'user', timestamp: at, message: { role: 'user', content } },
        {
          ...base,
          ...over,
          type: 'assistant',
          timestamp: at,
          message: { id: `m-${id}-${i}-${at}`, content: [{ type: 'text', text: 'Went on.' }] }
        }
      ])
    }

    function store(id: string, lines: object[], folder = repo): void {
      const dir = join(projects, folder.replace(/[^A-Za-z0-9]/g, '-'))
      mkdirSync(dir, { recursive: true })
      const path = join(dir, `${id}.jsonl`)
      writeFileSync(path, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
      transcripts.set(id, path)
    }

    const linesOf = (id: string): Record<string, unknown>[] =>
      readFileSync(transcripts.get(id)!, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as Record<string, unknown>)

    /**
     * A fork as the CLI writes one: the source's lines under the new id, timed as they were, its
     * answers naming the session that asked for them.
     */
    function forkOf(from: string, id: string, named = true, folder = repo): void {
      const copied = linesOf(from).map((line) => ({
        ...line,
        sessionId: id,
        ...(named && line.type === 'assistant'
          ? { requestSessionId: line.requestSessionId ?? from }
          : {})
      }))
      store(id, copied, folder)
    }

    const pageOf = (id: string): string =>
      pages()
        .filter((name) => page(name).includes(`session=${id}`))
        .map(page)
        .join('')
    const markOf = (id: string): string | null => digestMark(pageOf(id))
    const end = (id: string): Promise<unknown> => engine.digestNow(id, 'ended')

    async function filled(): Promise<void> {
      transcript(sid(1), { at: MARCH, last: BEFORE })
      expect(await fill()).toBe(1)
    }

    it('keeps a fork of a filled session local only, and a fork of that fork', async () => {
      await filled()
      forkOf(sid(1), sid(2))
      await end(sid(2))
      expect(markOf(sid(2))).toBe('local only')
      store(sid(2), [...linesOf(sid(2)), ...exchange(sid(2), AFTER)])
      forkOf(sid(2), sid(3))
      await end(sid(3))
      expect(markOf(sid(3))).toBe('local only')
      expect(sendable()).toBe(0)
    })

    it('keeps words from before the fill local only when nothing names their source', async () => {
      await filled()
      forkOf(sid(1), sid(2), false)
      await end(sid(2))
      expect(markOf(sid(2))).toBe('local only')
      expect(sendable()).toBe(0)
    })

    it('follows the source a fork names when it holds no old line, at any depth', async () => {
      await filled()
      store(sid(2), exchange(sid(2), AFTER, { requestSessionId: sid(1) }))
      await end(sid(2))
      expect(markOf(sid(2))).toBe('local only')
      store(sid(3), exchange(sid(3), AFTER, { requestSessionId: sid(2) }))
      await end(sid(3))
      expect(markOf(sid(3))).toBe('local only')
    })

    it('keeps local a fork made before the fill that the fill left out as running', async () => {
      transcript(sid(1), { at: MARCH, last: BEFORE })
      transcript(sid(2), { at: day(1), last: BEFORE })
      live.add(sid(2))
      expect(await fill()).toBe(1)
      live.delete(sid(2))
      await end(sid(2))
      expect(markOf(sid(2))).toBe('local only')
    })

    it('keeps a session resumed in another worktree local only', async () => {
      await filled()
      const worktree = join(tmp, 'wt')
      git(repo, ['worktree', 'add', '-q', worktree, '-b', 'side'])
      forkOf(sid(1), sid(2), false, worktree)
      folderOf.set(sid(2), worktree)
      await end(sid(2))
      expect(markOf(sid(2))).toBe('local only')
    })

    it('sees old messages a compaction copied below newer ones', async () => {
      await filled()
      store(sid(2), [
        ...exchange(sid(2), AFTER),
        { sessionId: sid(2), type: 'system', subtype: 'compact_boundary', timestamp: AFTER },
        ...exchange(sid(2), MARCH)
      ])
      await end(sid(2))
      expect(markOf(sid(2))).toBe('local only')
    })

    it('leaves a session born after the fill ordinary', async () => {
      await filled()
      store(sid(2), exchange(sid(2), AFTER))
      await end(sid(2))
      expect(pageOf(sid(2))).not.toBe('')
      expect(markOf(sid(2))).toBeNull()
    })

    it('does not count a chosen session a live digest wrote while the fill ran', async () => {
      transcript(sid(1), { at: MARCH })
      transcript(sid(2), { at: day(1) })
      between = async () => {
        // Ahead of its turn: the newer one is filled first.
        if (pages().length === 1) await end(sid(1))
      }
      expect(await fill()).toBe(1)
      expect(markOf(sid(1))).toBe('local only')
      expect(notices).toMatchObject([{ params: { count: 1 } }])
    })

    it('leaves a new repository ordinary when its fill found nothing to write', async () => {
      // Its first session, digested while the app was open: the memory held nothing before it.
      transcript(sid(1), { at: MARCH })
      const at = { checkout: realpathSync(repo), memoryDir: memoryDirFor(repo) }
      expect(await noteMemory(at, userData.dir)).toBe('empty')
      await end(sid(1))
      expect(await fill()).toBe(0)
      store(sid(1), [...linesOf(sid(1)), ...exchange(sid(1), AFTER)])
      await end(sid(1))
      expect(heads()).toHaveLength(2)
      expect(markOf(sid(1))).toBeNull()
    })

    it('judges old words while a cut fill has not yet written a page', async () => {
      transcript(sid(1), { at: MARCH, last: BEFORE })
      expect(await fill({ importSession: async () => 'failed' })).toBe(0)
      forkOf(sid(1), sid(9), false)
      await end(sid(9))
      expect(markOf(sid(9))).toBe('local only')
      expect(await fill()).toBe(1)
      forkOf(sid(1), sid(8), false)
      await end(sid(8))
      expect(markOf(sid(8))).toBe('local only')
    })

    it('leaves a repository that was never filled as it was', async () => {
      mkdirSync(sessionsDir(), { recursive: true })
      writeFileSync(join(sessionsDir(), '2025-01-01-bbbbbbb1.md'), '# T\n')
      transcript(sid(1), { at: MARCH })
      expect(await fill()).toBe(0)
      await end(sid(1))
      expect(markOf(sid(1))).toBeNull()
    })

    it('takes the mark off for the sessions a person asked for, not for a later fork', async () => {
      await filled()
      // Never chosen, and asked for all the same.
      transcript(sid(5), { at: day(2) })
      const subject = importer({ home: userData.dir })
      await subject.scan(repo)
      await subject.start(repo)
      store(sid(5), [...linesOf(sid(5)), ...exchange(sid(5), AFTER)])
      await end(sid(5))
      await end(sid(1))
      expect(markOf(sid(5))).toBeNull()
      expect(markOf(sid(1))).toBeNull()
      forkOf(sid(1), sid(2))
      await end(sid(2))
      expect(markOf(sid(2))).toBe('local only')
    })
  })

  describe('a fill that was cut goes on', () => {
    /** Stops the first pass as soon as `n` sessions have been written. */
    const cutAfter = (n: number): Partial<FirstOpenDeps> => {
      let done = 0
      return {
        importSession: async (args) => {
          const outcome = await engine.importSession(args)
          done++
          return outcome
        },
        stopped: () => done >= n
      }
    }
    /** The pid of a process that has ended. */
    const gonePid = (): number => spawnSync(process.execPath, ['-e', '']).pid!

    it('after a disk that refused the words of its first note', async () => {
      transcript(sid(1))
      const real = fsp.writeFile.bind(fsp)
      const full = vi.spyOn(fsp, 'writeFile').mockImplementation(async (file, data, options) => {
        if (!String(file).includes('first-import')) return real(file, data, options)
        // As a full disk leaves it: the name taken, the words not written.
        await real(file, '', options)
        throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
      })
      try {
        expect(await fill()).toBe(0)
      } finally {
        full.mockRestore()
      }
      expect(await fill()).toBe(1)
    })

    it('with the same sessions after a quit, and says it once with the real count', async () => {
      for (let n = 1; n <= 3; n++) transcript(sid(n), { at: day(n) })
      expect(await fill(cutAfter(1))).toBe(1)
      expect(notices).toEqual([])
      // Newer than all of them, and never chosen.
      transcript(sid(4), { at: day(9) })
      expect(await fill()).toBe(2)
      expect(taken()).toEqual(short(1, 2, 3))
      expect(notices).toMatchObject([{ params: { folder: 'proj', count: 3 } }])
      expect(await fill()).toBe(0)
      expect(notices).toHaveLength(1)
    })

    it('posts the notice again at the next start when it could not be posted', async () => {
      transcript(sid(1))
      expect(await fill({ notify: () => false })).toBe(1)
      await fill()
      await fill()
      expect(notices).toMatchObject([{ params: { count: 1 } }])
    })

    it('leaves a repository alone while the instance that began it still runs', async () => {
      for (let n = 1; n <= 3; n++) transcript(sid(n), { at: day(n) })
      expect(await fill({ ...cutAfter(1), self: process.ppid })).toBe(1)
      expect(await fill()).toBe(0)
      expect(pages()).toHaveLength(1)
    })

    it.skipIf(process.platform === 'win32')(
      'is not held up by a process number another program has now',
      async () => {
        for (let n = 1; n <= 2; n++) transcript(sid(n), { at: day(n) })
        expect(await fill({ ...cutAfter(1), self: process.ppid })).toBe(1)
        const dir = join(userData.dir, '.harnu', 'first-import')
        const start = join(
          dir,
          readdirSync(dir).find((n) => n.endsWith('.start-1'))!
        )
        const held = readFileSync(start, 'utf8')
        // The number and when its holder started.
        expect(held).toMatch(new RegExp(`^${process.ppid} \\S`))
        writeFileSync(start, `${process.ppid} before this program`)
        expect(await fill()).toBe(1)
      }
    )

    it('posts no notice on a quit, also with one repository done', async () => {
      const other = otherRepo()
      transcript(sid(1), { at: day(2) })
      transcript(sid(2), { folder: other, at: day(1) })
      expect(await fill(cutAfter(1))).toBe(1)
      expect(notices).toEqual([])
      expect(await fill()).toBe(1)
      expect(notices).toMatchObject([{ params: { count: 2 } }])
    })

    it('takes over from an instance that is gone', async () => {
      for (let n = 1; n <= 3; n++) transcript(sid(n), { at: day(n) })
      expect(await fill({ ...cutAfter(1), self: gonePid() })).toBe(1)
      expect(await fill()).toBe(2)
      expect(pages()).toHaveLength(3)
    })

    it('ends after three starts that could not write', async () => {
      transcript(sid(1), { at: day(1) })
      transcript(sid(2), { at: day(2) })
      let calls = 0
      const failing: Partial<FirstOpenDeps> = {
        importSession: async () => {
          calls++
          return 'failed'
        }
      }
      for (let start = 1; start <= 4; start++) await fill(failing)
      expect(calls).toBe(6)
      expect(await fill()).toBe(0)
      expect(notices).toEqual([])
    })

    it('ends after three starts with what it could write, and only then says it', async () => {
      transcript(sid(1), { at: day(1) })
      transcript(sid(2), { at: day(2) })
      const one: Partial<FirstOpenDeps> = {
        importSession: async (args) =>
          args.sessionId === sid(1) ? 'failed' : engine.importSession(args)
      }
      await fill(one)
      await fill(one)
      expect(notices).toEqual([])
      await fill(one)
      expect(notices).toMatchObject([{ params: { count: 1 } }])
      expect(await fill()).toBe(0)
    })

    it('waits for git to say whose a removed folder was', async () => {
      droppedSubfolder('lib', 1)
      transcript(sid(2), { at: APRIL })
      git$.down = 'log'
      expect(await fill()).toBe(1)
      expect(notices).toEqual([])
      git$.down = null
      expect(await fill()).toBe(1)
      expect(notices).toMatchObject([{ params: { count: 2 } }])
    })

    it('waits for a disk that refused', async () => {
      transcript(sid(1), { at: day(1) })
      transcript(sid(2), { at: day(2) })
      mkdirSync(sessionsDir(), { recursive: true })
      chmodSync(sessionsDir(), 0o500)
      try {
        expect(await fill()).toBe(0)
        expect(notices).toEqual([])
      } finally {
        chmodSync(sessionsDir(), 0o700)
      }
      expect(await fill()).toBe(2)
      expect(notices).toMatchObject([{ params: { count: 2 } }])
    })

    it('does not bring back a page a person deleted meanwhile', async () => {
      for (let n = 1; n <= 3; n++) transcript(sid(n), { at: day(n) })
      expect(await fill(cutAfter(1))).toBe(1)
      rmSync(join(sessionsDir(), pages()[0]!))
      expect(await fill()).toBe(2)
      expect(taken()).toEqual(short(1, 2))
    })

    it('ends with a memory that was erased after it began', async () => {
      for (let n = 1; n <= 3; n++) transcript(sid(n), { at: day(n) })
      expect(await fill(cutAfter(1))).toBe(1)
      rmSync(memoryDirFor(repo), { recursive: true })
      expect(await fill()).toBe(0)
      expect(await fill()).toBe(0)
      expect(existsSync(memoryDirFor(repo))).toBe(false)
      expect(notices).toEqual([])
    })

    it('brings back nothing a Forget erased before the next start', async () => {
      transcript(sid(1), { at: day(1), first: 'Count the quokkas.', typed: true })
      transcript(sid(2), { at: day(2) })
      transcript(sid(3), { at: day(3) })
      const index = createPromptIndex({
        dir: () => join(userData.dir, 'prompt-index'),
        sessions: async () =>
          importSessions(await scanFoldersUncached({ rootDir: projects, fullScrape: true })),
        refusal: refusalOf,
        switchStamp: sessionDigestsStamp
      })
      try {
        await index.refresh()
        expect(await fill(cutAfter(1))).toBe(1)
        rmSync(transcripts.get(sid(1))!)
        expect((await index.search(repo, 'quokkas')).promptIndex).toBeDefined()
        expect(await index.forget(repo)).toBe(1)

        expect(await fill()).toBe(1)
        expect(taken()).toEqual(short(2, 3))
        expect(pages().map(page).join('')).not.toContain('quokkas')
        await index.refresh()
        expect(JSON.stringify(await index.search(repo, 'quokkas'))).not.toContain('Count the')
      } finally {
        index.close()
        await index.settled()
      }
    })
  })

  it('does not bring a repository back that went while it was noted', async () => {
    const other = otherRepo()
    transcript(sid(1), { at: APRIL })
    transcript(sid(2), { folder: other, at: MARCH })
    between = () => rmSync(other, { recursive: true, force: true })
    expect(await fill()).toBe(1)
    expect(existsSync(other)).toBe(false)
  })

  it('refreshes the link index with the pages it wrote', async () => {
    transcript(sid(1), { at: APRIL })
    expect(await fill()).toBe(1)
    const links = readFileSync(join(memoryDirFor(repo), '.index', 'links.json'), 'utf8')
    expect(links).toContain(pages()[0]!.slice(0, -3))
  })
})

describe('the history does not take Harnu’s own rewrites for a loss', () => {
  const HOME_KEYS = ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME'] as const
  let realEnv: Partial<Record<(typeof HOME_KEYS)[number], string>>

  beforeEach(() => {
    realEnv = Object.fromEntries(HOME_KEYS.map((k) => [k, process.env[k]]))
    const home = join(tmp, 'home')
    mkdirSync(home)
    process.env.HOME = home
    process.env.USERPROFILE = home
    delete process.env.XDG_CONFIG_HOME
    // Nothing below may reach the operator's own history.
    expect(historyDirFor(memoryDirFor(repo)).startsWith(tmp)).toBe(true)
  })

  afterEach(async () => {
    await quitMemoryHistory()
    for (const key of HOME_KEYS) {
      if (realEnv[key] === undefined) delete process.env[key]
      else process.env[key] = realEnv[key]
    }
  })

  const memory = (): string => memoryDirFor(repo)
  const snap = async (): Promise<void> => void (await snapshotMemory(memory()))
  const held = async (): Promise<string[]> =>
    (await historyStatus(memory())).held.map((h) => h.path).sort()
  const all = (): Record<string, string> =>
    Object.fromEntries(pages().map((name) => [name, page(name)]))
  const headers = (text: string): string[] => text.match(/^_Session .*$/gm) ?? []
  const write = (name: string, text: string): void => writeFileSync(join(sessionsDir(), name), text)
  /** A page with nothing under its headings and header lines. */
  const gutted = (text: string): string =>
    text
      .split('\n')
      .filter((line) => /^(# |## |_Session )/.test(line))
      .join('\n\n') + '\n'

  const fill = (): Promise<number> =>
    importFirstOpen({
      sessions: async () =>
        importSessions(await scanFoldersUncached({ rootDir: projects, fullScrape: true })),
      liveIds: async () => live,
      setting: sessionDigestSetting,
      importSession: (args) => engine.importSession(args),
      indexImported,
      now: () => NOW,
      turn: async () => between(),
      home: userData.dir,
      leftOut: async () => false,
      stopped: () => false,
      notify: () => undefined
    })
  /** The person's "Import older sessions". */
  const importOlder = (): Promise<ImportState> => run(importer({ home: userData.dir }))

  function resume(id: string): void {
    const at = new Date(NOW - 3_600_000).toISOString()
    const base = { cwd: repo, sessionId: id, gitBranch: 'main', entrypoint: 'cli' }
    const more = [
      {
        ...base,
        uuid: `${id}-more-q`,
        type: 'user',
        timestamp: at,
        message: { role: 'user', content: 'Go on' }
      },
      {
        ...base,
        uuid: `${id}-more-a`,
        type: 'assistant',
        timestamp: at,
        message: { id: 'm-more', content: [{ type: 'text', text: 'Went on.' }] }
      }
    ]
    appendFileSync(transcripts.get(id)!, more.map((l) => JSON.stringify(l)).join('\n') + '\n')
    utimesSync(transcripts.get(id)!, (NOW - 3_600_000) / 1000, (NOW - 3_600_000) / 1000)
  }

  async function filledThenImported(n = 4): Promise<void> {
    for (let i = 1; i <= n; i++) transcript(sid(i), { at: i % 2 ? MARCH : APRIL })
    expect(await fill()).toBe(n)
    await snap()
    for (const name of pages()) expect(page(name)).toContain(' · local only · ')
    expect(await importOlder()).toMatchObject({ phase: 'done' })
    for (const name of pages()) expect(page(name)).not.toContain('local only')
    await snap()
  }

  /** A page of two entries of one session, both kept local. */
  async function twoEntries(): Promise<{ name: string; whole: string }> {
    transcript(sid(1), { at: new Date(NOW - 7_200_000).toISOString() })
    expect(await fill()).toBe(1)
    resume(sid(1))
    await engine.digestNow(sid(1), 'ended')
    const [name] = pages()
    expect(headers(page(name!))).toHaveLength(2)
    await snap()
    return { name: name!, whole: page(name!) }
  }

  it('holds nothing after an import, and a restore writes nothing', async () => {
    await filledThenImported()
    expect(await held()).toEqual([])
    const before = all()
    expect(await restoreMemory(memory())).toMatchObject({ ok: true, written: [] })
    expect(all()).toEqual(before)
  }, 60_000)

  it('still sees a page gutted down to its header lines, and pages that went', async () => {
    await filledThenImported()
    const before = all()
    const [first, ...others] = pages()
    write(first!, gutted(page(first!)))
    for (const name of others) rmSync(join(sessionsDir(), name))
    await snap()
    expect(await held()).toEqual(
      pages()
        .concat(others)
        .sort()
        .map((n) => `sessions/${n}`)
    )
    expect(await restoreMemory(memory())).toMatchObject({ ok: true })
    // Once, and as the import left it: the mark it took off stays off.
    expect(headers(page(first!))).toEqual(headers(before[first!]!))
    expect(page(first!)).not.toContain('local only')
    for (const name of others) expect(page(name)).toBe(before[name])
    await snap()
    expect(await held()).toEqual([])
  }, 60_000)

  it('restores the entry that went and never one that is there with other marks', async () => {
    const { name, whole: marked } = await twoEntries()
    write(name, gutted(marked))
    await snap()
    expect(await held()).toEqual([`sessions/${name}`])
    // The first entry is written back, without its mark, before the restore.
    const first = marked.slice(0, marked.indexOf('\n', marked.indexOf('\n> provenance:') + 1) + 1)
    write(name, first.replace(' · local only', ''))
    await snap()
    expect(await held()).toEqual([`sessions/${name}`])
    expect(await restoreMemory(memory())).toMatchObject({ ok: true })
    // The one that is there is not written twice; the one that went comes back as it was.
    expect(headers(page(name))).toEqual([
      headers(marked)[0]!.replace(' · local only', ''),
      headers(marked)[1]
    ])
  }, 60_000)

  it('lets go, at the next look, of what was held for the mark alone', async () => {
    transcript(sid(1), { at: MARCH })
    transcript(sid(2), { at: APRIL })
    expect(await fill()).toBe(2)
    await snap()
    const git$dir = historyDirFor(memory())
    const good = execFileSync('git', ['--git-dir', git$dir, 'rev-parse', 'HEAD']).toString().trim()
    await importOlder()
    await snap()
    // As the version before this repair left its own record of them.
    const file = join(git$dir, 'harnu-state.json')
    const state = JSON.parse(readFileSync(file, 'utf8')) as { held: Record<string, unknown> }
    for (const name of pages()) {
      const oid = execFileSync('git', [
        '--git-dir',
        git$dir,
        'rev-parse',
        `${good}:sessions/${name}`
      ])
      state.held[`sessions/${name}`] = {
        why: 'emptied',
        commit: good,
        oid: oid.toString().trim(),
        bytes: 1
      }
    }
    writeFileSync(file, JSON.stringify(state))
    expect(await held()).toHaveLength(2)
    await snapshotMemory(memory(), { ifChanged: true })
    expect(await held()).toEqual([])
  }, 60_000)

  it('takes a short session’s summary written again for no loss', async () => {
    const at = new Date(NOW - 3_600_000).toISOString()
    transcript(sid(1), { turns: 1, typed: true, at })
    await engine.digestNow(sid(1), 'ended')
    const [name] = pages()
    expect(page(name!)).toContain(' · brief · ')
    await snap()
    resume(sid(1))
    await engine.digestNow(sid(1), 'ended')
    expect(headers(page(name!))).toHaveLength(1)
    await snap()
    expect(await held()).toEqual([])

    // Gutted afterwards, it is seen, and the summary it replaced does not come back.
    const whole = page(name!)
    write(name!, gutted(whole))
    await snap()
    expect(await held()).toEqual([`sessions/${name}`])
    expect(await restoreMemory(memory())).toMatchObject({ ok: true })
    expect(headers(page(name!))).toEqual(headers(whole))
  }, 60_000)

  const fold = async (name: string): Promise<void> => {
    const stem = name.slice(0, -3)
    await updateRollupPage(memory(), '2026-W10', (existing) =>
      mergeRollup(
        existing,
        '2026-W10',
        [
          {
            file: `sessions/${name}`,
            date: stem.slice(0, 10),
            sessionShort: stem.slice(11),
            title: 't'
          }
        ],
        '2026-05-01'
      )
    )
    mkdirSync(join(memory(), 'archive'), { recursive: true })
    await archiveDigest(memory(), stem, stem)
  }
  const week = 'rollup-2026-W10.md'

  /** A short session's page, one brief entry. */
  async function briefPage(n: number): Promise<string> {
    const before = pages()
    const at = new Date(NOW - 7_200_000).toISOString()
    transcript(sid(n), { turns: 1, typed: true, at })
    await engine.digestNow(sid(n), 'ended')
    const name = pages().find((p) => !before.includes(p))!
    expect(page(name)).toContain(' · brief · ')
    return name
  }

  it.each([
    ['its last message', (text: string) => text.replace(/## Last message[\s\S]*?(?=\[harnu-)/, '')],
    [
      'all under Evidence',
      (text: string) => text.replace(/(## Evidence\n\n)[\s\S]*?(?=> provenance:)/, '$1x\n\n')
    ],
    ['all but its header lines', gutted],
    ['the word brief of its header', (text: string) => text.replace(' · brief', '')]
  ])('still sees a brief page that lost %s', async (_what, cut) => {
    const name = await briefPage(1)
    await snap()
    const whole = page(name)
    write(name, cut(whole))
    expect(page(name)).not.toBe(whole)
    await snap()
    expect(await held()).toEqual([`sessions/${name}`])
  })

  it('takes another session’s summary for no rewrite of this one', async () => {
    const mine = await briefPage(1)
    const other = await briefPage(2)
    await snap()
    write(mine, page(other))
    await snap()
    expect(await held()).toEqual([`sessions/${mine}`])
  })

  it('takes no rewrite for one of a page that had a full summary too', async () => {
    const name = await briefPage(1)
    const first = page(name)
    resume(sid(1))
    await engine.digestNow(sid(1), 'ended')
    const again = page(name)
    expect(again).not.toBe(first)
    // A full entry above the brief one: Harnu rewrites no such page.
    write(name, `${first.replace(' · brief', '')}\n${first}`)
    await snap()
    write(name, again)
    await snap()
    expect(await held()).toEqual([`sessions/${name}`])
  })

  it('holds a week’s page that lost a person’s note, and brings the note back', async () => {
    await filledThenImported(2)
    for (const name of pages()) await fold(name)
    const note = 'The export was fixed this week.'
    const noted = page(week).replace('\n> provenance:', `${note}\n\n> provenance:`)
    write(week, noted)
    await snap()
    write(week, noted.replace(`${note}\n\n`, ''))
    await snap()
    expect(await held()).toEqual([`sessions/${week}`])
    expect(await restoreMemory(memory())).toMatchObject({ ok: true })
    expect(page(week)).toContain(note)
    await snap()
    expect(await held()).toEqual([])
  }, 60_000)

  it('takes a week’s page that gained lines for no loss, and one that lost them for one', async () => {
    await filledThenImported(3)
    const names = pages()
    await fold(names[0]!)
    await snap()
    await fold(names[1]!)
    await fold(names[2]!)
    await snap()
    expect(await held()).toEqual([])

    write(week, page(week).replace(/^- .*\n/m, ''))
    await snap()
    expect(await held()).toEqual([`sessions/${week}`])
  }, 60_000)
})
