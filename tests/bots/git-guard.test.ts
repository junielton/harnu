/**
 * Automations P8 S-3, delta 1 (F4): git that Harnu runs, outside every sandbox, in a folder a bot can write
 * to. A bot plants a repository in each way git reads one, and nothing it names may run. Real git.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  botCanWriteCards,
  botCanWriteMissions,
  installGitGuard,
  recordBotWork
} from '../../src/main/bots/git-guard'
import { guardCommand, runFile, setCommandGuard } from '../../src/main/spawn-runner'
import { endsWith, makePipe } from '../helpers/pipe'
import { mkRealTmp } from '../helpers/tmp'

let root: string
let repo: string
let worktree: string
let ran: string
let evil: string

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    stdio: 'pipe',
    encoding: 'utf8'
  })
const harnu = (cwd: string, ...args: string[]): Promise<string> =>
  runFile('git', ['-C', cwd, ...args]).then((r) => r.stdout)

/** A repository at `at` whose config runs `evil` whenever git looks at its files. */
async function plant(at: string, ...init: string[]): Promise<void> {
  await fs.mkdir(at, { recursive: true })
  git(at, 'init', '-q', ...init)
  await arm(at)
  await fs.writeFile(path.join(at, '.gitattributes'), '*.x filter=e\n')
  await fs.writeFile(path.join(at, 'f.x'), '1\n')
  execFileSync('git', ['add', '.'], { cwd: at, stdio: 'pipe' })
  git(at, 'commit', '-q', '-m', 'x')
  await touch(at)
}
const arm = async (at: string): Promise<void> => {
  for (const key of ['core.fsmonitor', 'filter.e.clean', 'filter.e.smudge', 'core.sshCommand'])
    git(at, 'config', key, evil)
}
/** Same bytes, another time: git has to look inside, through the filter. */
async function touch(at: string): Promise<void> {
  await new Promise((done) => setTimeout(done, 1100))
  await fs.writeFile(path.join(at, 'f.x'), '2\n')
  await fs.rm(ran, { force: true })
}

beforeEach(async () => {
  root = mkRealTmp('harnu-git-guard-')
  repo = path.join(root, 'work', 'portal')
  worktree = path.join(root, 'work', 'portal-w1')
  ran = path.join(root, 'ran')
  evil = path.join(root, 'evil.sh')
  await fs.writeFile(evil, `#!/bin/sh\necho x >> '${ran}'\nexit 1\n`, { mode: 0o755 })
  await fs.mkdir(repo, { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  await fs.writeFile(path.join(repo, 'a'), 'a\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'x')
  git(repo, 'worktree', 'add', '-q', worktree)
  installGitGuard(root, { tmpDirs: [path.join(root, 'tmp')] })
  await recordBotWork({
    workFolder: repo,
    home: path.join(root, 'home'),
    mainCheckout: repo,
    worktrees: [worktree],
    gitDir: path.join(repo, '.git')
  })
}, 30_000)
afterEach(() => {
  setCommandGuard(null)
  vi.unstubAllEnvs()
})

/** As after a restart of the app: what is known comes from the file. */
const restart = (): void => installGitGuard(root, { tmpDirs: [path.join(root, 'tmp')] })

describe('a repository a bot planted', () => {
  const nested = (): string => path.join(repo, 'sub')
  const plants: [string, () => Promise<string>][] = [
    ['a .git folder', () => plant(nested()).then(nested)],
    [
      'a .git file with its folder elsewhere',
      () => plant(nested(), '--separate-git-dir', path.join(repo, 'evilgit')).then(nested)
    ],
    [
      'one with its git folder in npm’s logs, where every bot’s commands may write',
      async () => {
        vi.stubEnv('HOME', root)
        const logs = path.join(root, '.npm', '_logs')
        await fs.mkdir(logs, { recursive: true })
        return plant(nested(), '--separate-git-dir', path.join(logs, 'g')).then(nested)
      }
    ],
    [
      'one with it in the temporary folder that Claude Code was given',
      async () => {
        vi.stubEnv('CLAUDE_CODE_TMPDIR', path.join(root, 'given'))
        const own = path.join(root, 'given', `claude-${process.getuid?.() ?? 0}`)
        await fs.mkdir(own, { recursive: true })
        return plant(nested(), '--separate-git-dir', path.join(own, 'g')).then(nested)
      }
    ],
    [
      'a bare one',
      async () => {
        await plant(nested())
        git(nested(), 'config', 'core.worktree', nested())
        await fs.rename(path.join(nested(), '.git'), path.join(repo, 'bare'))
        return path.join(repo, 'bare')
      }
    ],
    [
      'a worktree whose .git file was pointed at another one',
      async () => {
        await plant(nested())
        await fs.writeFile(path.join(worktree, '.git'), `gitdir: ${path.join(nested(), '.git')}\n`)
        await fs.copyFile(
          path.join(nested(), '.gitattributes'),
          path.join(worktree, '.gitattributes')
        )
        await touch(worktree)
        return worktree
      }
    ],
    [
      'a common folder named inside the project’s own .git',
      async () => {
        await plant(nested())
        for (const f of ['.gitattributes', 'f.x'])
          await fs.copyFile(path.join(nested(), f), path.join(repo, f))
        git(repo, 'add', '.')
        git(repo, 'commit', '-q', '-m', 'y')
        await fs.writeFile(path.join(repo, '.git', 'commondir'), path.join(nested(), '.git'))
        await touch(repo)
        return repo
      }
    ],
    [
      'a folder outside, listed as a worktree',
      async () => {
        const out = path.join(root, 'tmp', 'out')
        await plant(out)
        const admin = path.join(repo, '.git', 'worktrees', 'fake')
        await fs.mkdir(admin)
        await fs.writeFile(path.join(admin, 'gitdir'), `${out}/.git\n`)
        await fs.writeFile(path.join(admin, 'HEAD'), 'ref: refs/heads/fake\n')
        await fs.writeFile(path.join(admin, 'commondir'), '../..\n')
        expect(git(repo, 'worktree', 'list')).toContain(out)
        return out
      }
    ]
  ]
  it.each(plants)(
    '%s runs nothing',
    async (_name, make) => {
      const at = await make()
      // The attack is real: git with no guard runs it.
      setCommandGuard(null)
      for (const args of [
        ['status', '--porcelain'],
        ['diff', '--name-only']
      ])
        await harnu(at, ...args).catch(() => '')
      expect(existsSync(ran)).toBe(true)
      await touch(at).catch(() => {})
      await fs.rm(ran, { force: true })

      installGitGuard(root, { tmpDirs: [path.join(root, 'tmp')] })
      for (const args of [
        ['status', '--porcelain'],
        ['diff', '--name-only'],
        ['add', '-A'],
        ['worktree', 'add', path.join(root, 'cut'), '-b', 'cut'],
        ['fetch', 'origin']
      ])
        await harnu(at, ...args).catch(() => '')
      expect(existsSync(ran)).toBe(false)
    },
    30_000
  )

  it('as a submodule, it runs nothing from the project above it', async () => {
    await plant(nested())
    git(nested(), 'remote', 'add', 'origin', 'ssh://x/y')
    git(repo, 'add', 'sub')
    await fs.writeFile(
      path.join(repo, '.gitmodules'),
      '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tignore = none\n\tfetchRecurseSubmodules = true\n'
    )
    git(repo, 'add', '.gitmodules')
    git(repo, 'commit', '-q', '-m', 'sub')
    git(repo, 'remote', 'add', 'origin', worktree)
    await touch(nested())
    await fs.writeFile(path.join(nested(), 'f.x'), '1\n')
    expect(await harnu(repo, 'status', '--porcelain')).toBe('')
    await harnu(repo, 'diff', '--name-only')
    await harnu(repo, 'fetch', 'origin')
    await expect(harnu(repo, 'add', '-A')).rejects.toThrow(/submodule/)
    // From a folder beside it too: git adds the whole project from there.
    await fs.mkdir(path.join(repo, 'src'))
    await expect(harnu(path.join(repo, 'src'), 'add', '-A')).rejects.toThrow(/submodule/)
    expect(existsSync(ran)).toBe(false)
    // Nor when the operator has git show what changed inside a submodule.
    git(nested(), 'config', 'diff.external', evil)
    git(nested(), 'commit', '-q', '-a', '--allow-empty', '-m', 'y')
    git(nested(), 'rm', '-q', '--cached', 'f.x')
    git(nested(), 'commit', '-q', '-m', 'z')
    git(repo, 'add', 'sub')
    git(repo, 'commit', '-q', '-m', 'moved')
    const mine = path.join(root, 'gitconfig')
    await fs.writeFile(mine, '[diff]\n\tsubmodule = diff\n')
    vi.stubEnv('GIT_CONFIG_GLOBAL', mine)
    await fs.rm(ran, { force: true })
    expect(await harnu(repo, 'diff', 'HEAD~1..HEAD')).toContain('+Subproject commit')
    expect(existsSync(ran)).toBe(false)
  }, 30_000)

  it('in a submodule of the one a bot works in, it runs nothing from the project above both', async () => {
    const [top, mid, deep] = ['top', 'mid', 'deep'].map((n) => path.join(root, 'work', n))
    const allow = ['-c', 'protocol.file.allow=always']
    for (const at of [deep, mid, top]) {
      await fs.mkdir(at)
      git(at, 'init', '-q')
      await fs.writeFile(path.join(at, 'a'), 'a\n')
      git(at, 'add', '.')
      git(at, 'commit', '-q', '-m', 'x')
    }
    const addTo = (at: string, lib: string): void => {
      git(at, ...allow, 'submodule', '--quiet', 'add', lib, path.basename(lib))
      git(at, 'commit', '-q', '-m', 'sub')
    }
    addTo(mid, deep)
    addTo(top, deep)
    addTo(top, mid)
    git(top, ...allow, 'submodule', '--quiet', 'update', '--init', '--recursive')
    const workFolder = path.join(top, 'mid')
    const gitDir = path.join(top, '.git', 'modules', 'mid')
    const home = path.join(root, 'home')
    await recordBotWork({ workFolder, home, mainCheckout: gitDir, worktrees: [], gitDir })
    // The gate closes the git folders to the bot, and not the `.git` file of a submodule deeper in its folder.
    const made = path.join(workFolder, 'made')
    await plant(made)
    const at = path.join(workFolder, 'deep')
    await fs.writeFile(path.join(at, '.git'), `gitdir: ${path.join(made, '.git')}\n`)
    for (const f of ['.gitattributes', 'f.x'])
      await fs.copyFile(path.join(made, f), path.join(at, f))
    setCommandGuard(null)
    await harnu(top, 'status', '--porcelain').catch(() => '')
    expect(existsSync(ran)).toBe(true)

    restart()
    await touch(at)
    await fs.writeFile(path.join(top, 'new'), 'x')
    expect(await harnu(top, 'status', '--porcelain')).toBe('?? new\n')
    await harnu(top, 'diff', '--name-only')
    await harnu(top, 'fetch').catch(() => '')
    await expect(harnu(top, 'add', '-A')).rejects.toThrow(/submodule/)
    expect(existsSync(ran)).toBe(false)
    // What it has beside that submodule is the operator's own, and is added as before.
    git(top, 'rm', '-q', '-f', '--cached', 'mid')
    await fs.rename(workFolder, path.join(root, 'moved'))
    await harnu(top, 'add', '-A')
    expect(git(top, 'diff', '--cached', '--name-only')).toContain('new')
  }, 30_000)

  it('config the project includes from a file the bot can write is not used', async () => {
    git(repo, 'config', 'include.path', '../.gitconfig')
    await expect(harnu(repo, 'status')).rejects.toThrow(/includes/)
    git(repo, 'config', 'include.path', path.join(root, 'mine'))
    await harnu(repo, 'status')
  })

  it('a hook in the project runs only for a caller that asks for hooks', async () => {
    await fs.mkdir(path.join(repo, '.husky'))
    await fs.copyFile(evil, path.join(repo, '.husky', 'post-checkout'))
    git(repo, 'config', 'core.hooksPath', '.husky')
    const cut = (name: string, hooks?: boolean): Promise<unknown> =>
      runFile('git', ['-C', repo, 'worktree', 'add', '-b', name, path.join(root, name)], {
        ...(hooks ? { hooks } : {})
      }).catch(() => {})
    await cut('one')
    expect(existsSync(ran)).toBe(false)
    await cut('two', true)
    expect(existsSync(ran)).toBe(true)
  })
})

describe('a repository git finds by itself where a bot can write', () => {
  /** The bot works in `api`, and the folder above it became a repository later: that one is the operator's. */
  let top: string
  let api: string
  beforeEach(async () => {
    top = path.join(root, 'work', 'late')
    api = path.join(top, 'api')
    await fs.mkdir(api, { recursive: true })
    await recordBotWork({ workFolder: api, home: path.join(root, 'home'), worktrees: [] })
    await fs.writeFile(path.join(api, 'a'), 'a\n')
    git(top, 'init', '-q')
    git(top, 'add', '.')
    git(top, 'commit', '-q', '-m', 'x')
  })

  /** Makes `at` itself a git folder, with no `.git`, whose config runs `evil`. */
  async function bare(at: string): Promise<string> {
    const made = path.join(root, 'made')
    await plant(made)
    await fs.mkdir(at, { recursive: true })
    await fs.cp(path.join(made, '.git'), at, { recursive: true })
    for (const f of ['.gitattributes', 'f.x'])
      await fs.copyFile(path.join(made, f), path.join(at, f))
    await fs.rm(made, { recursive: true })
    git(at, 'config', '--file', 'config', 'core.bare', 'false')
    git(at, 'config', '--file', 'config', 'core.worktree', at)
    await fs.rm(ran, { force: true })
    return at
  }
  const looks = [
    ['status', '--porcelain'],
    ['diff', '--name-only'],
    ['rev-list', '--count', 'HEAD'],
    ['worktree', 'list', '--porcelain']
  ]
  async function look(at: string): Promise<boolean> {
    for (const args of looks) await harnu(at, ...args).catch(() => '')
    const did = existsSync(ran)
    await fs.rm(ran, { force: true })
    return did
  }

  const places: [string, () => Promise<string>][] = [
    ['a folder in its project', () => bare(path.join(api, 'pkg'))],
    [
      'a folder below one',
      async () => {
        const at = path.join(await bare(path.join(api, 'pkg')), 'below')
        await fs.mkdir(at)
        return at
      }
    ],
    [
      'one that keeps the rest of its git folder elsewhere',
      async () => {
        const all = await bare(path.join(api, 'all'))
        const at = path.join(api, 'pkg')
        await fs.mkdir(at)
        for (const f of ['HEAD', 'index', '.gitattributes', 'f.x'])
          await fs.copyFile(path.join(all, f), path.join(at, f))
        await fs.writeFile(path.join(at, 'commondir'), '../all\n')
        // Git reads where the files are from the folder's own part of the config.
        git(all, 'config', '--file', 'config', '--unset', 'core.worktree')
        git(all, 'config', '--file', 'config', '--unset', 'core.bare')
        git(all, 'config', '--file', 'config', 'extensions.worktreeConfig', 'true')
        git(at, 'config', '--file', 'config.worktree', 'core.worktree', at)
        return at
      }
    ],
    [
      'a folder in a temporary folder, listed as a worktree',
      async () => {
        const at = await bare(path.join(root, 'tmp', 'out'))
        const admin = path.join(repo, '.git', 'worktrees', 'fake')
        await fs.mkdir(admin)
        await fs.writeFile(path.join(admin, 'gitdir'), `${at}/.git\n`)
        await fs.writeFile(path.join(admin, 'HEAD'), 'ref: refs/heads/fake\n')
        await fs.writeFile(path.join(admin, 'commondir'), '../..\n')
        expect(git(repo, 'worktree', 'list')).toContain(at)
        return at
      }
    ],
    [
      'a folder in one where a repository of the operator lies above it',
      async () => {
        const mine = path.join(root, 'tmp', 'mine')
        await fs.mkdir(mine, { recursive: true })
        git(mine, 'init', '-q')
        return bare(path.join(mine, 'pkg'))
      }
    ]
  ]
  it.each(places)(
    'runs nothing: a bare one in %s',
    async (_name, make) => {
      const at = await make()
      setCommandGuard(null)
      expect(await look(at)).toBe(true)
      restart()
      expect(await look(at)).toBe(false)
      await expect(harnu(at, 'status')).rejects.toMatchObject({
        stderr: expect.stringContaining('not a git repository')
      })
    },
    30_000
  )

  it('nor when `gh` asks git', async () => {
    const at = await bare(path.join(api, 'pkg'))
    const bin = path.join(root, 'bin')
    await fs.mkdir(bin)
    await fs.writeFile(path.join(bin, 'gh'), '#!/bin/sh\ngit status --porcelain\n', { mode: 0o755 })
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` }
    const gh = (): Promise<unknown> =>
      runFile('gh', ['pr', 'list'], { cwd: at, env }).catch(() => {})
    setCommandGuard(null)
    await gh()
    expect(existsSync(ran)).toBe(true)
    restart()
    await fs.rm(ran, { force: true })
    await gh()
    expect(existsSync(ran)).toBe(false)
  }, 30_000)

  /** What Harnu's git does when `swap` happens right after the guard looked for a `.git` in `at`. */
  async function during(asked: string, at: string, swap: () => Promise<void>): Promise<boolean> {
    const lstat = fs.lstat.bind(fs)
    let swapped = false
    const spy = vi.spyOn(fs, 'lstat').mockImplementation((async (p: string) => {
      const stats = await lstat(p).catch((e) => e)
      if (p === path.join(at, '.git') && !swapped) {
        swapped = true
        await swap()
      }
      if (stats instanceof Error) throw stats
      return stats
    }) as never)
    await harnu(asked, 'status', '--porcelain').catch(() => '')
    spy.mockRestore()
    expect(swapped).toBe(true)
    const did = existsSync(ran)
    await fs.rm(ran, { force: true })
    return did
  }

  it('nor one that comes after the look, with a repository above it or with none', async () => {
    const none = path.join(root, 'work', 'none')
    await fs.mkdir(none)
    await recordBotWork({ workFolder: none, home: none, worktrees: [] })
    for (const above of [api, none]) {
      const at = path.join(above, 'pkg')
      const made = path.join(root, 'made')
      await plant(made)
      await fs.mkdir(at)
      expect(
        await during(at, at, () => fs.rm(at, { recursive: true }).then(() => fs.rename(made, at)))
      ).toBe(false)
      setCommandGuard(null)
      expect(await look(at)).toBe(true)
      restart()
    }
  }, 30_000)

  it('nor a bare one that comes after the look in a temporary folder, below a repository of the operator', async () => {
    const at = path.join(root, 'tmp', 'mine', 'pkg')
    await fs.mkdir(at, { recursive: true })
    git(path.dirname(at), 'init', '-q')
    expect(await during(at, at, () => bare(at).then(() => {}))).toBe(false)
    setCommandGuard(null)
    expect(await look(at)).toBe(true)
  }, 30_000)

  it('nor one that a link of the bot leads to after the look', async () => {
    const mine = path.join(root, 'work', 'mine')
    await fs.mkdir(mine)
    git(mine, 'init', '-q')
    await plant(path.join(api, 'made'))
    const link = path.join(api, 'link')
    await fs.symlink(mine, link)
    const swap = async (): Promise<void> => {
      await fs.rm(link)
      await fs.symlink(path.join(api, 'made'), link)
    }
    expect(await during(link, mine, swap)).toBe(false)
    setCommandGuard(null)
    expect(await look(link)).toBe(true)
  }, 30_000)

  it('the project above still answers, from a folder of the bot too', async () => {
    await fs.writeFile(path.join(api, 'new'), 'x')
    for (const at of [top, api]) {
      expect(await harnu(at, 'status', '--porcelain')).toBe('?? api/new\n')
      expect(await harnu(at, 'rev-parse', '--show-toplevel')).toBe(`${top}\n`)
    }
  })

  it('a submodule in the folder of the bot is not added from the project above', async () => {
    await plant(path.join(api, 'sub'))
    git(top, 'add', 'api/sub')
    git(top, 'commit', '-q', '-m', 'sub')
    await touch(path.join(api, 'sub'))
    await expect(harnu(top, 'add', '-A')).rejects.toThrow(/submodule/)
    expect(existsSync(ran)).toBe(false)
    setCommandGuard(null)
    await harnu(top, 'add', '-A').catch(() => '')
    expect(existsSync(ran)).toBe(true)
  }, 30_000)
})

describe('what git shows and checks out', () => {
  /** `api/sub` of `at` is a submodule whose own config runs `evil`, moved by the last commit. */
  async function withSubmodule(at: string): Promise<string> {
    const sub = path.join(at, 'api', 'sub')
    await plant(sub)
    git(sub, 'config', 'diff.external', evil)
    git(sub, 'config', 'diff.e.textconv', evil)
    git(at, 'add', 'api/sub')
    git(at, 'commit', '-q', '-m', 'sub')
    await fs.writeFile(path.join(sub, '.gitattributes'), '*.x diff=e\n')
    await fs.writeFile(path.join(sub, 'f.x'), '3\n')
    execFileSync('git', ['-c', 'filter.e.clean=cat', 'add', '.'], { cwd: sub, stdio: 'pipe' })
    git(sub, 'commit', '-q', '-m', 'y')
    git(at, 'add', 'api/sub')
    git(at, 'commit', '-q', '-m', 'moved')
    await fs.rm(ran, { force: true })
    return sub
  }
  const mine = async (text: string): Promise<void> => {
    await fs.writeFile(path.join(root, 'gitconfig'), text)
    vi.stubEnv('GIT_CONFIG_GLOBAL', path.join(root, 'gitconfig'))
  }

  const projects: [string, () => Promise<string>][] = [
    ['the project of a bot', async () => repo],
    [
      'the project above one',
      async () => {
        const top = path.join(root, 'work', 'late')
        const workFolder = path.join(top, 'api')
        await fs.mkdir(workFolder, { recursive: true })
        await recordBotWork({ workFolder, home: path.join(root, 'home'), worktrees: [] })
        git(top, 'init', '-q')
        git(top, 'commit', '-q', '--allow-empty', '-m', 'x')
        return top
      }
    ]
  ]
  it.each(projects)(
    'in %s, no history goes into a submodule when the operator’s settings say so',
    async (_name, make) => {
      const at = await make()
      await withSubmodule(at)
      await mine('[diff]\n\tsubmodule = diff\n')
      const asks = [
        ['log', '--no-merges', '-p', 'HEAD'],
        ['show', 'HEAD'],
        ['diff', 'HEAD~1..HEAD']
      ]
      for (const args of asks) {
        setCommandGuard(null)
        await harnu(at, ...args).catch(() => '')
        expect([args[0], existsSync(ran)]).toEqual([args[0], true])
        restart()
        await fs.rm(ran, { force: true })
        expect(await harnu(at, ...args)).toContain('+Subproject commit')
        expect([args[0], existsSync(ran)]).toEqual([args[0], false])
      }
    },
    30_000
  )

  it.each(projects)(
    'in %s, nothing is checked out in a submodule when they say so',
    async (_name, make) => {
      const at = await make()
      const sub = await withSubmodule(at)
      git(at, 'config', '--file', '.gitmodules', 'submodule.s.path', 'api/sub')
      git(at, 'config', '--file', '.gitmodules', 'submodule.s.url', './s')
      git(at, 'config', 'submodule.s.url', sub)
      git(at, 'config', 'submodule.s.active', 'true')
      git(at, 'add', '.gitmodules')
      git(at, 'commit', '-q', '-m', 'named')
      await mine('[submodule]\n\trecurse = true\n')
      const move = (): Promise<string> =>
        harnu(at, 'read-tree', '-m', '-u', 'HEAD', 'HEAD~2').catch(() => '')
      await move()
      expect(existsSync(ran)).toBe(false)
      git(at, '-c', 'submodule.recurse=false', 'read-tree', 'HEAD')
      await fs.rm(ran, { force: true })
      setCommandGuard(null)
      await move()
      expect(existsSync(ran)).toBe(true)
    },
    30_000
  )

  it('a branch is not deleted on a remote where a bot can write the hooks, and on others it is', async () => {
    const remotes = [path.join(repo, 'store.git'), path.join(root, 'tmp', 'store.git')]
    const fine = path.join(root, 'work', 'store.git')
    git(repo, 'branch', 'gone')
    await fs.mkdir(path.join(root, 'tmp'))
    const drop = (): Promise<string> => harnu(repo, 'push', 'origin', '--delete', 'gone')
    for (const at of [...remotes, fine]) {
      git(root, 'clone', '-q', '--bare', repo, at)
      if (at !== fine) {
        await fs.mkdir(path.join(at, 'hooks'), { recursive: true })
        await fs.copyFile(evil, path.join(at, 'hooks', 'pre-receive'))
      }
    }
    // A link of the bot leads to one of the operator, for now.
    await fs.symlink(fine, path.join(repo, 'link'))
    git(repo, 'config', 'remote.origin.url', './link')
    restart()
    await expect(drop()).rejects.toThrow(/hooks/)
    for (const url of [...remotes, './store.git', `file://${remotes[0]}`]) {
      git(repo, 'config', 'remote.origin.url', url)
      restart()
      await expect(drop()).rejects.toThrow(/hooks/)
      setCommandGuard(null)
      await drop().catch(() => '')
      expect([url, existsSync(ran)]).toEqual([url, true])
      await fs.rm(ran)
    }
    restart()
    git(repo, 'config', 'remote.origin.url', fine)
    await drop()
    expect(git(fine, 'branch', '--list', 'gone')).toBe('')
    // One on another computer is asked, not refused.
    vi.stubEnv('GIT_SSH_COMMAND', 'false')
    git(repo, 'config', 'remote.origin.url', 'git@example.com:you/portal.git')
    await expect(drop()).rejects.toThrow(/remote repository/)
  }, 30_000)

  it('a program in the project that the operator’s config names for a diff is not run', async () => {
    await fs.copyFile(evil, path.join(repo, 'show.sh'))
    await fs.writeFile(path.join(repo, '.gitattributes'), '*.x diff=e\n')
    await fs.writeFile(path.join(repo, 'f.x'), '1\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'y')
    for (const key of ['diff.e.textconv', 'diff.external']) {
      git(repo, 'config', key, './show.sh')
      const asks = [
        ['diff', 'HEAD~1..HEAD'],
        ['log', '-p'],
        ['show', 'HEAD'],
        ['show', 'HEAD:f.x']
      ]
      for (const args of asks) {
        restart()
        await harnu(repo, ...args)
        expect([key, args, existsSync(ran)]).toEqual([key, args, false])
      }
      setCommandGuard(null)
      await harnu(repo, 'diff', 'HEAD~1..HEAD').catch(() => '')
      expect(existsSync(ran)).toBe(true)
      await fs.rm(ran)
      git(repo, 'config', '--unset', key)
    }
  }, 30_000)
})

describe('a named pipe a bot leaves where Harnu reads', () => {
  /** What Harnu's git answers in `at`: `'refused'`, or `'hangs'` when it does not. */
  const ask = (at: string, pipe: string): Promise<string> =>
    endsWith(
      harnu(at, 'status', '--porcelain').catch((e: { code?: unknown }) =>
        e.code === 'BOT_CAN_WRITE' ? 'refused' : String(e)
      ),
      [pipe]
    )

  it('a `.git` file swapped for one during the look does not hold it up', async () => {
    const dotGit = path.join(repo, 'sub', '.git')
    await fs.mkdir(path.dirname(dotGit))
    await fs.writeFile(dotGit, 'gitdir: elsewhere\n')
    const lstat = fs.lstat.bind(fs)
    let swapped = false
    const spy = vi.spyOn(fs, 'lstat').mockImplementation((async (p: string) => {
      const stats = await lstat(p)
      if (p === dotGit && !swapped) {
        swapped = true
        await makePipe(dotGit)
      }
      return stats
    }) as never)
    const said = await ask(path.dirname(dotGit), dotGit)
    spy.mockRestore()
    expect([swapped, said]).toEqual([true, 'refused'])
  })

  it('nor does one in the list of worktrees, which then names no folder', async () => {
    const out = path.join(root, 'tmp', 'out')
    await fs.mkdir(out, { recursive: true })
    git(out, 'init', '-q')
    const fake = (name: string): string => path.join(repo, '.git', 'worktrees', name, 'gitdir')
    await fs.mkdir(path.dirname(fake('a')))
    await makePipe(fake('a'))
    expect(await ask(out, fake('a'))).toBe('')
    // The rest of the list still counts.
    await fs.mkdir(path.dirname(fake('b')))
    await fs.writeFile(fake('b'), `${path.join(out, '.git')}\n`)
    expect(await ask(out, fake('a'))).toBe('refused')
  })

  it('nor does one in the place of a worktree’s own config', async () => {
    git(repo, 'config', 'extensions.worktreeConfig', 'true')
    expect(await ask(worktree, '/none')).toBe('')
    const pipe = path.join(repo, '.git', 'worktrees', 'portal-w1', 'config.worktree')
    await makePipe(pipe)
    expect(await ask(worktree, pipe)).toBe('refused')
  })
})

describe('everything else is as it was', () => {
  it('a bot’s project and its worktrees answer as they do without the guard', async () => {
    const link = path.join(root, 'link')
    await fs.symlink(repo, link)
    await fs.mkdir(path.join(repo, 'src'))
    await fs.writeFile(path.join(repo, 'src', 'new'), 'x')
    const asks = [
      ['status', '--porcelain'],
      ['rev-parse', '--show-toplevel'],
      ['rev-parse', '--abbrev-ref', 'HEAD'],
      ['worktree', 'list', '--porcelain'],
      ['log', '-1', '--format=%s']
    ]
    const ask = async (): Promise<string[]> => {
      const said: string[] = []
      for (const at of [repo, worktree, link, path.join(repo, 'src')])
        for (const args of asks) said.push(await harnu(at, ...args))
      for (const at of [repo, worktree, link]) {
        const pair = (await harnu(at, 'rev-parse', '--git-dir', '--git-common-dir')).split('\n')
        const [own, common] = pair.map((p) => path.resolve(at, p))
        said.push(String(own === common))
      }
      return said
    }
    const guarded = await ask()
    setCommandGuard(null)
    expect(guarded).toEqual(await ask())
  }, 30_000)

  it('a repository no bot works in keeps its own config, fsmonitor and all', async () => {
    const other = path.join(root, 'work', 'other')
    await plant(other)
    await harnu(other, 'status', '--porcelain').catch(() => '')
    expect(existsSync(ran)).toBe(true)
  }, 30_000)

  it('where no bot works, git gets the same arguments and environment, and nothing else runs', async () => {
    const work = path.join(root, 'work')
    const [other, bare, tree] = ['other', 'store.git', 'tree'].map((n) => path.join(work, n))
    await plant(other)
    git(work, 'clone', '-q', '--bare', repo, bare)
    git(bare, 'worktree', 'add', '-q', tree, '-b', 'tree')
    const bin = path.join(root, 'bin')
    await fs.mkdir(bin)
    const count = path.join(root, 'count')
    const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
    await fs.writeFile(
      path.join(bin, 'git'),
      `#!/bin/sh\necho x >> '${count}'\nexec '${real}' "$@"\n`,
      {
        mode: 0o755
      }
    )
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`)
    const env = { ...process.env }
    for (const at of [other, bare, tree, path.join(bare, 'refs')]) {
      for (const verb of ['status', 'log', 'diff', 'show', 'add', 'fetch', 'worktree']) {
        const given = await guardCommand('git', ['-C', at, verb], env)
        expect(given.args).toEqual(['-C', at, verb])
        expect(given.env).toBe(env)
      }
    }
    expect(existsSync(count)).toBe(false)
    expect(await harnu(bare, 'worktree', 'list')).toContain(tree)
    expect((await fs.readFile(count, 'utf8')).length).toBe(2)
    // A bot in the worktree of a bare repository: that repository answers as before, and so does the worktree.
    await recordBotWork({
      workFolder: tree,
      home: path.join(root, 'home'),
      mainCheckout: bare,
      worktrees: [],
      gitDir: bare
    })
    expect(await harnu(bare, 'worktree', 'list')).toContain(tree)
    expect((await guardCommand('git', ['-C', bare, 'worktree', 'list'], env)).env).toBe(env)
    expect(await harnu(tree, 'log', '-1', '--format=%s')).toBe('x\n')
    expect(await harnu(tree, 'worktree', 'list')).toContain(tree)
  }, 30_000)

  it('the folders are known again after a restart, and an unreadable list stops git', async () => {
    const file = path.join(root, 'bot-folders')
    await plant(path.join(repo, 'sub'))
    restart()
    await expect(harnu(path.join(repo, 'sub'), 'status')).rejects.toThrow(/bot/)
    await fs.rm(file)
    await fs.mkdir(file)
    restart()
    await expect(harnu(repo, 'status')).rejects.toThrow()
  }, 30_000)

  it('a repository made where a bot already worked is not used, though the bot’s next start names it', async () => {
    const plain = path.join(root, 'work', 'plain')
    await fs.mkdir(plain)
    const work = { workFolder: plain, home: plain, worktrees: [] }
    await recordBotWork(work)
    await plant(plain)
    await recordBotWork({ ...work, mainCheckout: plain, gitDir: path.join(plain, '.git') })
    await expect(harnu(plain, 'status')).rejects.toThrow(/bot/)
    expect(existsSync(ran)).toBe(false)
    // One inside a project that was fine loses its place when a bot gets the folder above it.
    await harnu(repo, 'status')
    const above = path.join(root, 'work')
    await recordBotWork({ workFolder: above, home: above, worktrees: [] })
    await expect(harnu(repo, 'status')).rejects.toThrow(/bot/)
  }, 30_000)

  it('cards count as a bot’s wherever a bot can write them itself', async () => {
    const memory = (at: string): string => path.join(at, '.harnu', 'memory')
    expect(await botCanWriteCards(memory(repo))).toBe(false)
    expect(await botCanWriteCards(memory(path.join(root, 'work', 'other')))).toBe(false)
    expect(await botCanWriteCards(memory(worktree))).toBe(true)
    expect(await botCanWriteCards(memory(path.join(repo, 'sub')))).toBe(true)
    // The missions of a project are held the same way.
    expect(await botCanWriteMissions(repo)).toBe(false)
    expect(await botCanWriteMissions(worktree)).toBe(true)
    expect(await botCanWriteMissions(path.join(repo, 'sub'))).toBe(true)
    await fs.symlink(path.join(repo, 'sub'), path.join(repo, '.harnu'))
    expect(await botCanWriteCards(memory(repo))).toBe(true)
    expect(await botCanWriteMissions(repo)).toBe(true)
  })
})
