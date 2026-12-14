import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { parseRevParse, buildGitMeta, slugFallbackRepoId } from '../src/main/git-probe'
import { mkRealTmp } from './helpers/tmp'

/** The two seams of the state table: what git answers, and a file read that fails. */
const runFileMock = vi.hoisted(() => vi.fn())
const faults = vi.hoisted(() => ({ unreadable: null as string | null }))

vi.mock('../src/main/spawn-runner', () => ({ runFile: runFileMock }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const readFile = (async (...args: Parameters<typeof actual.promises.readFile>) => {
    if (String(args[0]) === faults.unreadable) {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
    }
    return actual.promises.readFile(...args)
  }) as typeof actual.promises.readFile
  const promises = { ...actual.promises, readFile }
  return { ...actual, promises, default: { ...actual, promises } }
})

/**
 * Pure parsing/derivation for the per-folder git probe (folder-first model,
 * spec §4.2). The IO wrapper (execFile + realpath + cache) is thin and not
 * unit-tested here; these cover the logic that turns `git rev-parse` output
 * into a `GitMeta` and the slug-based fallback used when the probe fails.
 */
describe('parseRevParse', () => {
  it('splits the two output lines into branch + commonDir', () => {
    expect(parseRevParse('main\n/home/u/repo/.git\n')).toEqual({
      branch: 'main',
      commonDir: '/home/u/repo/.git'
    })
  })

  it('tolerates CRLF and missing trailing newline', () => {
    expect(parseRevParse('feat/x\r\n.git')).toEqual({ branch: 'feat/x', commonDir: '.git' })
  })

  it('returns empty strings for absent lines', () => {
    expect(parseRevParse('')).toEqual({ branch: '', commonDir: '' })
    expect(parseRevParse('HEAD\n')).toEqual({ branch: 'HEAD', commonDir: '' })
  })
})

describe('buildGitMeta', () => {
  it('main worktree: dirname(repoId) === folder ⇒ isMainWorktree true', () => {
    expect(buildGitMeta('main', '/home/u/repo/.git', '/home/u/repo')).toEqual({
      gitBranch: 'main',
      repoId: '/home/u/repo/.git',
      isMainWorktree: true
    })
  })

  it('linked worktree: dirname(repoId) !== folder ⇒ isMainWorktree false, repoId shared', () => {
    expect(
      buildGitMeta('feat/login', '/home/u/repo/.git', '/home/u/repo/.claude/worktrees/login')
    ).toEqual({
      gitBranch: 'feat/login',
      repoId: '/home/u/repo/.git',
      isMainWorktree: false
    })
  })

  it('detached HEAD ⇒ gitBranch omitted (not present as a key)', () => {
    const meta = buildGitMeta('HEAD', '/home/u/repo/.git', '/home/u/repo')
    expect('gitBranch' in meta).toBe(false)
    expect(meta).toEqual({ repoId: '/home/u/repo/.git', isMainWorktree: true })
  })

  it('empty branch ⇒ gitBranch omitted', () => {
    const meta = buildGitMeta('', '/home/u/repo/.git', '/home/u/repo')
    expect('gitBranch' in meta).toBe(false)
  })
})

describe('slugFallbackRepoId', () => {
  it('derives the parent repo .git from a .claude/worktrees path', () => {
    expect(slugFallbackRepoId('/home/u/repo/.claude/worktrees/login')).toBe('/home/u/repo/.git')
  })

  it('returns undefined for a plain (non-worktree) path', () => {
    expect(slugFallbackRepoId('/home/u/gym-photos')).toBeUndefined()
    expect(slugFallbackRepoId('/home/u/repo')).toBeUndefined()
  })

  it('handles Windows native (backslash) worktree paths', () => {
    expect(slugFallbackRepoId('C:\\Users\\u\\repo\\.claude\\worktrees\\login')).toBe(
      'C:\\Users\\u\\repo/.git'
    )
  })
})

type Probe = typeof import('../src/main/git-probe')

let root: string
let probe: Probe
let warn: ReturnType<typeof vi.spyOn>

/** A `.git` directory with just what the reader reads. */
function plantRepo(folder: string): string {
  const gitDir = path.join(folder, '.git')
  mkdirSync(path.join(gitDir, 'objects'), { recursive: true })
  mkdirSync(path.join(gitDir, 'refs'), { recursive: true })
  writeFileSync(path.join(gitDir, 'HEAD'), 'ref: refs/heads/main\n')
  return gitDir
}

function folder(...parts: string[]): string {
  const target = path.join(root, ...parts)
  mkdirSync(target, { recursive: true })
  return target
}

function gitAnswers(commonDir: string): void {
  runFileMock.mockImplementation(async () => ({ stdout: `main\n${commonDir}\n`, stderr: '' }))
}

function gitRejects(error: Record<string, unknown>): void {
  runFileMock.mockImplementation(async () => {
    throw Object.assign(new Error('git failed'), error)
  })
}

/** Turns any folder into a git-fallback case. */
function forceFallback(): void {
  vi.stubEnv('GIT_CEILING_DIRECTORIES', path.join(root, 'ceiling'))
}

/** A fresh module per test: the once-per-path log and the cache are module state. */
async function setUp(): Promise<void> {
  root = mkRealTmp('harnu-git-states-')
  for (const name of ['GIT_DIR', 'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM']) {
    vi.stubEnv(name, undefined)
  }
  runFileMock.mockReset()
  faults.unreadable = null
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.resetModules()
  probe = await import('../src/main/git-probe')
}

function tearDown(): void {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  warn.mockRestore()
  rmSync(root, { recursive: true, force: true })
}

interface Row {
  name: string
  arrange: () => string
  expected: () => Awaited<ReturnType<Probe['probeGitIdentity']>>
}

const known = (): { repoId: string; isMainWorktree: boolean; gitBranch: string } => ({
  repoId: path.join(root, 'repo', '.git'),
  isMainWorktree: true,
  gitBranch: 'main'
})

function fallbackRow(error: Record<string, unknown>, withDotGit: boolean): () => string {
  return () => {
    const target = folder('repo')
    if (withDotGit) plantRepo(target)
    forceFallback()
    gitRejects(error)
    return target
  }
}

const rows: Row[] = [
  {
    name: 'a .git directory is known',
    arrange: () => {
      plantRepo(folder('repo'))
      return folder('repo')
    },
    expected: () => ({ state: 'known', meta: known() })
  },
  {
    name: 'no .git up to the root is not a repo',
    arrange: () => folder('plain'),
    expected: () => ({ state: 'not-a-repo', meta: {} })
  },
  {
    name: 'a git-fallback case git answers is known',
    arrange: () => {
      plantRepo(folder('repo'))
      forceFallback()
      gitAnswers(path.join(root, 'repo', '.git'))
      return folder('repo')
    },
    expected: () => ({ state: 'known', meta: known() })
  },
  {
    name: 'git exit 128 with no .git found is not a repo',
    arrange: fallbackRow({ code: 128 }, false),
    expected: () => ({ state: 'not-a-repo', meta: {} })
  },
  {
    name: 'git exit 128 with a .git found is unknown',
    arrange: fallbackRow({ code: 128 }, true),
    expected: () => ({ state: 'unknown', meta: {}, reason: 'exit-128' })
  },
  {
    name: 'a .git file whose gitdir is missing is unknown',
    arrange: () => {
      const target = folder('pruned')
      writeFileSync(path.join(target, '.git'), `gitdir: ${path.join(root, 'gone')}\n`)
      return target
    },
    expected: () => ({ state: 'unknown', meta: {}, reason: 'gitdir-missing' })
  },
  {
    name: 'a missing folder is unknown',
    arrange: () => path.join(root, 'deleted'),
    expected: () => ({ state: 'unknown', meta: {}, reason: 'path-missing' })
  },
  {
    name: 'a git timeout is unknown',
    arrange: fallbackRow({ killed: true, signal: 'SIGTERM', code: null }, true),
    expected: () => ({ state: 'unknown', meta: {}, reason: 'timeout' })
  },
  {
    name: 'a spawn helper error is unknown',
    arrange: fallbackRow({ code: 'SPAWN_HELPER_EXITED' }, true),
    expected: () => ({ state: 'unknown', meta: {}, reason: 'helper-error' })
  },
  {
    name: 'a missing git binary is unknown',
    arrange: fallbackRow({ code: 'ENOENT' }, true),
    expected: () => ({ state: 'unknown', meta: {}, reason: 'git-missing' })
  },
  {
    name: 'any other file-read error is unknown',
    arrange: () => {
      faults.unreadable = path.join(plantRepo(folder('repo')), 'HEAD')
      return folder('repo')
    },
    expected: () => ({ state: 'unknown', meta: {}, reason: 'read-error' })
  }
]

describe('three states follow the table', () => {
  beforeEach(setUp)
  afterEach(tearDown)

  it.each(rows)('$name', async ({ arrange, expected }) => {
    const target = arrange()

    const result = await probe.probeGitIdentity(target)

    expect(result).toEqual(expected())
    probe.clearGitProbeCache()
    expect(await probe.probeGitMeta(target)).toEqual(result.meta)
  })

  it('gives an unknown claude-worktree path the repoId derived from its path', async () => {
    const repoGit = plantRepo(folder('repo'))
    const gone = path.join(root, 'repo', '.claude', 'worktrees', 'login')

    expect(await probe.probeGitIdentity(gone)).toEqual({
      state: 'unknown',
      meta: { repoId: repoGit, isMainWorktree: false },
      reason: 'path-missing'
    })
  })

  it.each([
    ['known', () => plantRepo(folder('target')), 'known', 'not-a-repo'],
    ['not a repo', () => folder('target'), 'not-a-repo', 'known']
  ])('caches %s for 60 s', async (_name, arrange, cached, after) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    arrange()
    const target = folder('target')
    expect((await probe.probeGitIdentity(target)).state).toBe(cached)

    if (cached === 'known') rmSync(path.join(target, '.git'), { recursive: true })
    else plantRepo(target)
    vi.advanceTimersByTime(59_000)
    expect((await probe.probeGitIdentity(target)).state).toBe(cached)

    vi.advanceTimersByTime(2_000)
    expect((await probe.probeGitIdentity(target)).state).toBe(after)
  })

  it('never caches unknown', async () => {
    const target = path.join(root, 'late')
    expect((await probe.probeGitIdentity(target)).state).toBe('unknown')

    plantRepo(folder('late'))

    expect((await probe.probeGitIdentity(target)).state).toBe('known')
  })

  it('counts what one batch read, asked git and could not answer', async () => {
    plantRepo(folder('repo'))
    plantRepo(folder('pinned'))
    await probe.probeGitIdentityBatch([folder('repo'), path.join(root, 'gone')])
    expect(probe.gitProbeCounters()).toMatchObject({
      folders: 2,
      gitFallbacks: 0,
      spawns: 0,
      unknown: 1
    })
    expect(probe.gitProbeCounters().fileReads).toBeGreaterThan(0)

    forceFallback()
    gitAnswers(path.join(root, 'pinned', '.git'))
    await probe.probeGitIdentityBatch([folder('pinned'), folder('pinned')])

    expect(probe.gitProbeCounters()).toMatchObject({
      folders: 1,
      gitFallbacks: 1,
      spawns: 1,
      unknown: 0
    })
  })
})

describe('logs failure reason once per path', () => {
  beforeEach(setUp)
  afterEach(tearDown)

  it('warns once for a path and reason, and again for another reason on that path', async () => {
    const target = path.join(root, 'late')
    await probe.probeGitIdentity(target)
    await probe.probeGitIdentity(target)
    expect(warn.mock.calls).toEqual([['[git-probe]', 'path-missing', target]])

    writeFileSync(path.join(folder('late'), '.git'), 'gitdir: nowhere\n')
    await probe.probeGitIdentity(target)

    expect(warn.mock.calls[1]).toEqual(['[git-probe]', 'gitdir-missing', target])
  })

  it('never logs a folder that is not a repo', async () => {
    await probe.probeGitIdentity(folder('plain'))

    expect(warn).not.toHaveBeenCalled()
  })

  it('stops after 1000 pairs with one line saying the log is full', async () => {
    const gone = Array.from({ length: 1003 }, (_, i) => path.join(root, `gone-${i}`))

    await probe.probeGitIdentityBatch(gone)

    expect(warn).toHaveBeenCalledTimes(1001)
    expect(warn.mock.calls[1000]).toEqual(['[git-probe] failure log full'])
    await probe.probeGitIdentity(path.join(root, 'one-more'))
    expect(warn).toHaveBeenCalledTimes(1001)
  })
})
