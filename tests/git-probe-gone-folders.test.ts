import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'

/**
 * Cold-boot git-probe cost (mission mnt-7fd17624, step stp-1). On a machine with
 * ~1,050 project dirs, 622 of 788 `git` spawns targeted folders that no longer
 * exist, and the batch ran in fixed chunks that each waited for their slowest probe.
 *
 * The spawn seam is `runFile` from spawn-runner; everything else is the real module.
 */
const runFileMock = vi.hoisted(() => vi.fn())
vi.mock('../src/main/spawn-runner', () => ({ runFile: runFileMock }))

import { clearGitProbeCache, probeGitMeta, probeGitMetaBatch } from '../src/main/git-probe'
import { realTmpdir } from './helpers/tmp'

const MAX_CONCURRENCY = 8

/** What a failed git call looks like to the caller: execFile rejects (exit 128). */
function gitFails(): Promise<never> {
  return Promise.reject(Object.assign(new Error('fatal: cannot change to dir'), { code: 128 }))
}

let root: string

beforeEach(() => {
  root = mkdtempSync(path.join(realTmpdir(), 'harnu-git-probe-'))
  // Identity is read from files unless git's discovery is overridden; these tests are about the git path.
  vi.stubEnv('GIT_CEILING_DIRECTORIES', root)
  runFileMock.mockReset()
  clearGitProbeCache()
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

describe('gone folders (AC-1, AC-2)', () => {
  it('AC-1: does not start git for a folder that no longer exists', async () => {
    runFileMock.mockImplementation(() => gitFails())
    const gone = path.join(root, 'deleted-project')

    await probeGitMeta(gone)

    expect(runFileMock).not.toHaveBeenCalled()
  })

  it('AC-1: does not start git when a parent segment is a file (ENOTDIR)', async () => {
    runFileMock.mockImplementation(() => gitFails())
    const file = path.join(root, 'not-a-dir')
    writeFileSync(file, 'x')

    await probeGitMeta(path.join(file, 'child'))

    expect(runFileMock).not.toHaveBeenCalled()
  })

  it('AC-1: a batch of gone folders spawns nothing, an existing one still probes git', async () => {
    runFileMock.mockImplementation(() => Promise.resolve({ stdout: 'main\n.git\n', stderr: '' }))
    const alive = path.join(root, 'alive')
    mkdirSync(alive)

    const out = await probeGitMetaBatch([
      path.join(root, 'gone-1'),
      alive,
      path.join(root, 'gone-2')
    ])

    expect(runFileMock).toHaveBeenCalledTimes(1)
    expect(runFileMock.mock.calls[0][1]).toContain(alive)
    expect(out.size).toBe(3)
  })

  it('AC-2: a gone plain folder gets {} (what the failed-git catch returned before)', async () => {
    runFileMock.mockImplementation(() => gitFails())

    expect(await probeGitMeta(path.join(root, 'gone-plain'))).toEqual({})
  })

  it('AC-2: a gone Claude worktree keeps the slug-based repoId, isMainWorktree false', async () => {
    runFileMock.mockImplementation(() => gitFails())
    // The repo itself is gone too, so realpath of `<repo>/.git` degrades to the input.
    const gone = path.join(root, 'repo', '.claude', 'worktrees', 'login')

    expect(await probeGitMeta(gone)).toEqual({
      repoId: path.join(root, 'repo') + '/.git',
      isMainWorktree: false
    })
  })

  it('AC-2: a gone worktree whose repo still exists gets the realpath of that .git', async () => {
    runFileMock.mockImplementation(() => gitFails())
    const repoGit = path.join(root, 'repo', '.git')
    mkdirSync(repoGit, { recursive: true })
    const gone = path.join(root, 'repo', '.claude', 'worktrees', 'login')

    expect(await probeGitMeta(gone)).toEqual({ repoId: repoGit, isMainWorktree: false })
  })
})

describe('probeGitMetaBatch sliding pool (AC-3)', () => {
  /** Deferred git results, resolved by the test, one per started probe (in start order). */
  function controllableGit() {
    const started: string[] = []
    const resolvers: Array<() => void> = []
    let inFlight = 0
    let peak = 0
    runFileMock.mockImplementation((_bin: string, args: string[]) => {
      started.push(args[1])
      inFlight++
      peak = Math.max(peak, inFlight)
      return new Promise((resolve) => {
        resolvers.push(() => {
          inFlight--
          resolve({ stdout: 'main\n.git\n', stderr: '' })
        })
      })
    })
    return { started, resolvers, peak: () => peak }
  }

  function makeFolders(n: number): string[] {
    return Array.from({ length: n }, (_, i) => {
      const dir = path.join(root, `f${i}`)
      mkdirSync(dir)
      return dir
    })
  }

  it('starts the next probe as soon as one finishes, without waiting for the slowest of its chunk', async () => {
    const git = controllableGit()
    const folders = makeFolders(MAX_CONCURRENCY + 2)

    const batch = probeGitMetaBatch(folders)
    await vi.waitFor(() => expect(git.started).toHaveLength(MAX_CONCURRENCY))

    // Finish ONE probe (not the first, not the last) while seven are still running.
    git.resolvers[2]()
    await vi.waitFor(() => expect(git.started).toHaveLength(MAX_CONCURRENCY + 1))
    expect(git.started[MAX_CONCURRENCY]).toBe(folders[MAX_CONCURRENCY])

    // Same for the next one.
    git.resolvers[5]()
    await vi.waitFor(() => expect(git.started).toHaveLength(MAX_CONCURRENCY + 2))

    // Drain everything (2 and 5 are already released; calling a resolver twice is harmless).
    for (let i = 0; i < folders.length; i++) {
      await vi.waitFor(() => expect(git.resolvers.length).toBeGreaterThan(i))
      git.resolvers[i]()
    }
    const out = await batch
    expect([...out.keys()].sort()).toEqual([...folders].sort())
  })

  it('never has more than MAX_CONCURRENCY probes in flight', async () => {
    const git = controllableGit()
    const folders = makeFolders(MAX_CONCURRENCY * 3)

    const batch = probeGitMetaBatch(folders)
    let released = 0
    while (released < folders.length) {
      await vi.waitFor(() => expect(git.resolvers.length).toBeGreaterThan(released))
      git.resolvers[released++]()
    }
    const out = await batch

    expect(git.peak()).toBeLessThanOrEqual(MAX_CONCURRENCY)
    expect(git.peak()).toBe(MAX_CONCURRENCY)
    expect(out.size).toBe(folders.length)
  })

  it('returns one entry per unique path and tolerates duplicates', async () => {
    runFileMock.mockImplementation(() => Promise.resolve({ stdout: 'main\n.git\n', stderr: '' }))
    const [a] = makeFolders(1)

    const out = await probeGitMetaBatch([a, a, path.join(root, 'gone')])

    expect(out.size).toBe(2)
  })
})
