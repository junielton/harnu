import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'

/**
 * Repo identity from the files git writes, on real temp repos: every expected `repoId` is what real
 * `git rev-parse --git-common-dir` answers for the same folder.
 *
 * `spawns` counts the git processes the PROBE starts (the test's own git goes through
 * `child_process`, which is not mocked); it delegates to the real runner.
 */
const spawns = vi.hoisted(() => vi.fn())
const stats = vi.hoisted(() => ({ otherDevice: null as string | null }))

vi.mock('../src/main/spawn-runner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/spawn-runner')>()
  return {
    ...actual,
    runFile: (...args: Parameters<typeof actual.runFile>) => {
      spawns(...args)
      return actual.runFile(...args)
    }
  }
})

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const stat = (async (target: string) => {
    const result = await actual.promises.stat(target)
    if (stats.otherDevice === target) result.dev += 1
    return result
  }) as typeof actual.promises.stat
  const promises = { ...actual.promises, stat }
  return { ...actual, promises, default: { ...actual, promises } }
})

import {
  clearGitProbeCache,
  probeGitIdentity,
  readGitIdentity,
  resolveGitdir
} from '../src/main/git-probe'
import { mkRealTmp } from './helpers/tmp'

let root: string

function git(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))
  )
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...env,
      GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1'
    }
  }).trim()
}

/** What real git says the common dir of `folder` is, as a real path. */
function commonDirOf(folder: string): string {
  const real = realpathSync(folder)
  return realpathSync(path.resolve(real, git(real, 'rev-parse', '--git-common-dir')))
}

/** A repo with one commit on `main`. */
function makeRepo(name: string): string {
  const repo = path.join(root, name)
  mkdirSync(repo, { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'one')
  return repo
}

function addWorktree(from: string, target: string, branch: string): string {
  git(from, 'worktree', 'add', '-q', '-b', branch, target)
  return target
}

function makeSubmodule(): string {
  const library = makeRepo('library')
  const superRepo = makeRepo('super')
  git(superRepo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', library, 'dep')
  return path.join(superRepo, 'dep')
}

beforeEach(() => {
  root = mkRealTmp('harnu-git-files-')
  writeFileSync(
    path.join(root, 'gitconfig'),
    '[user]\n\tname = Test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n'
  )
  for (const name of ['GIT_DIR', 'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM']) {
    vi.stubEnv(name, undefined)
  }
  spawns.mockClear()
  stats.otherDevice = null
  clearGitProbeCache()
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

interface Layout {
  name: string
  make: () => string
  isMainWorktree: boolean
  /** What the reader answers for the branch; git's own word for a detached HEAD is `HEAD`. */
  branch: string
}

const layouts: Layout[] = [
  { name: 'a main checkout', make: () => makeRepo('repo'), isMainWorktree: true, branch: 'main' },
  {
    name: 'a linked worktree',
    make: () => addWorktree(makeRepo('repo'), path.join(root, 'linked'), 'topic'),
    isMainWorktree: false,
    branch: 'topic'
  },
  {
    name: 'a worktree added from inside a linked worktree',
    make: () => {
      const first = addWorktree(makeRepo('repo'), path.join(root, 'first'), 'first')
      return addWorktree(first, path.join(root, 'second'), 'second')
    },
    isMainWorktree: false,
    branch: 'second'
  },
  {
    name: 'a subfolder of a worktree',
    make: () => {
      const linked = addWorktree(makeRepo('repo'), path.join(root, 'linked'), 'topic')
      const sub = path.join(linked, 'src', 'deep')
      mkdirSync(sub, { recursive: true })
      return sub
    },
    isMainWorktree: false,
    branch: 'topic'
  },
  {
    name: 'a subfolder of a main checkout',
    make: () => {
      const sub = path.join(makeRepo('repo'), 'src')
      mkdirSync(sub)
      return sub
    },
    isMainWorktree: false,
    branch: 'main'
  },
  { name: 'a submodule', make: makeSubmodule, isMainWorktree: false, branch: 'main' },
  {
    name: 'a worktree of a bare repository',
    make: () => {
      const bare = path.join(root, 'bare.git')
      git(root, 'clone', '-q', '--bare', makeRepo('repo'), bare)
      return addWorktree(bare, path.join(root, 'of-bare'), 'topic')
    },
    isMainWorktree: false,
    branch: 'topic'
  },
  {
    name: 'a symlinked path',
    make: () => {
      const link = path.join(root, 'link')
      symlinkSync(makeRepo('repo'), link, 'junction')
      return link
    },
    isMainWorktree: true,
    branch: 'main'
  },
  {
    name: 'a detached HEAD',
    make: () => {
      const repo = makeRepo('repo')
      git(repo, 'checkout', '-q', '--detach')
      return repo
    },
    isMainWorktree: true,
    branch: 'HEAD'
  },
  {
    name: 'an unborn branch',
    make: () => {
      const repo = path.join(root, 'empty')
      mkdirSync(repo)
      git(repo, 'init', '-q', '-b', 'trunk')
      return repo
    },
    isMainWorktree: true,
    branch: 'trunk'
  },
  {
    name: 'a branch name containing a slash',
    make: () => addWorktree(makeRepo('repo'), path.join(root, 'linked'), 'feat/a/b'),
    isMainWorktree: false,
    branch: 'feat/a/b'
  }
]

describe('matches git rev-parse on every layout', () => {
  it.each(layouts)('$name', async ({ make, isMainWorktree, branch }) => {
    const folder = make()
    const repoId = commonDirOf(folder)

    const probe = await probeGitIdentity(folder)

    expect(probe).toEqual({
      state: 'known',
      meta: { repoId, isMainWorktree, ...(branch === 'HEAD' ? {} : { gitBranch: branch }) }
    })
    expect(await readGitIdentity(folder)).toMatchObject({ kind: 'repo', repoId, branch })
    expect(spawns).not.toHaveBeenCalled()
  })
})

describe('edge layouts', () => {
  function linkedWorktree(): { repo: string; linked: string; gitdir: string } {
    const repo = makeRepo('repo')
    const linked = addWorktree(repo, path.join(root, 'linked'), 'topic')
    return { repo, linked, gitdir: path.join(repo, '.git', 'worktrees', 'linked') }
  }

  async function expectReadFromFiles(folder: string, repoId: string): Promise<void> {
    expect((await probeGitIdentity(folder)).meta.repoId).toBe(repoId)
    expect(spawns).not.toHaveBeenCalled()
  }

  it('resolves a relative gitdir against the directory holding the .git file', async () => {
    const { linked, gitdir } = linkedWorktree()
    writeFileSync(path.join(linked, '.git'), `gitdir: ${path.relative(linked, gitdir)}\n`)
    const sub = path.join(linked, 'sub')
    mkdirSync(sub)

    await expectReadFromFiles(sub, commonDirOf(linked))
  })

  it('resolves a relative commondir against the gitdir', async () => {
    const { linked, gitdir } = linkedWorktree()
    expect(readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim()).toBe('../..')

    await expectReadFromFiles(linked, commonDirOf(linked))
  })

  it('takes an absolute commondir as it is', async () => {
    const { repo, linked, gitdir } = linkedWorktree()
    writeFileSync(path.join(gitdir, 'commondir'), `${path.join(repo, '.git')}\n`)

    await expectReadFromFiles(linked, commonDirOf(linked))
  })

  it('treats a gitdir with no commondir as its own common dir', async () => {
    const folder = path.join(root, 'separate')
    mkdirSync(folder)
    git(root, 'init', '-q', '-b', 'main', '--separate-git-dir', path.join(root, 'store'), folder)

    await expectReadFromFiles(folder, path.join(root, 'store'))
    expect(commonDirOf(folder)).toBe(path.join(root, 'store'))
  })

  it('reads a submodule from files though its config sets core.worktree back to it', async () => {
    const dep = makeSubmodule()
    expect(git(dep, 'config', 'core.worktree')).not.toBe('')

    await expectReadFromFiles(dep, commonDirOf(dep))
  })

  // git answers `fatal` in each, so the folder is not known to belong to any repository.
  it.each([
    ['missing', null],
    ['empty', ''],
    ['cut short', '..']
  ])('answers unknown for a linked worktree whose commondir is %s', async (_state, content) => {
    const { linked, gitdir } = linkedWorktree()
    if (content === null) rmSync(path.join(gitdir, 'commondir'))
    else writeFileSync(path.join(gitdir, 'commondir'), content)
    expect(() => commonDirOf(linked)).toThrow()

    expect((await probeGitIdentity(linked)).state).toBe('unknown')
    expect(await readGitIdentity(linked)).toEqual({ kind: 'unknown', reason: 'gitdir-missing' })
  })

  async function expectGitFallback(folder: string): Promise<void> {
    expect(await readGitIdentity(folder)).toMatchObject({ kind: 'git-fallback' })
    expect((await probeGitIdentity(folder)).meta.repoId).toBe(commonDirOf(folder))
    expect(spawns).toHaveBeenCalledTimes(1)
  }

  it('asks git when core.worktree points somewhere else', async () => {
    const repo = makeRepo('repo')
    const elsewhere = path.join(root, 'elsewhere')
    mkdirSync(elsewhere)
    git(repo, 'config', 'core.worktree', elsewhere)

    await expectGitFallback(repo)
  })

  it('asks git when GIT_DIR is set', async () => {
    const repo = makeRepo('repo')
    vi.stubEnv('GIT_DIR', path.join(repo, '.git'))

    expect(await readGitIdentity(repo)).toMatchObject({ kind: 'git-fallback' })
    await probeGitIdentity(repo)
    expect(spawns).toHaveBeenCalledTimes(1)
  })

  it('asks git when GIT_CEILING_DIRECTORIES is set', async () => {
    const repo = makeRepo('repo')
    vi.stubEnv('GIT_CEILING_DIRECTORIES', path.join(root, 'ceiling'))

    await expectGitFallback(repo)
  })

  it('asks git when GIT_DISCOVERY_ACROSS_FILESYSTEM is set', async () => {
    const repo = makeRepo('repo')
    vi.stubEnv('GIT_DISCOVERY_ACROSS_FILESYSTEM', '1')

    await expectGitFallback(repo)
  })

  it('asks git for a bare repo', async () => {
    const bare = path.join(root, 'bare.git')
    git(root, 'clone', '-q', '--bare', makeRepo('repo'), bare)

    await expectGitFallback(bare)
  })

  it('stops at a filesystem boundary, as git does', async () => {
    const mount = path.join(makeRepo('repo'), 'mount')
    mkdirSync(mount)
    expect(await readGitIdentity(mount)).toMatchObject({ kind: 'repo' })

    stats.otherDevice = path.dirname(mount)

    expect(await readGitIdentity(mount)).toEqual({ kind: 'not-a-repo' })
    expect(await probeGitIdentity(mount)).toEqual({ state: 'not-a-repo', meta: {} })
    expect(spawns).not.toHaveBeenCalled()
  })

  it.each([
    ['an absolute gitdir', 'gitdir: C:/r/.git/worktrees/w\n'],
    ['a relative gitdir', 'gitdir: ../.git/worktrees/w\r\n']
  ])('resolves %s with Windows path rules', (_name, content) => {
    expect(resolveGitdir(content, 'C:\\r\\w', path.win32)).toBe('C:\\r\\.git\\worktrees\\w')
  })
})
