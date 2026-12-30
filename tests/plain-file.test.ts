/**
 * A named pipe where git keeps a small file: a plain read of it waits for ever and takes one of the few threads
 * all file calls of the app share. A bot can make one in its project, so the readers of these files answer instead.
 */
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGitGuided } from '../src/main/gc/gc-guided'
import { readGitIdentity } from '../src/main/git-probe'
import { resolveGitDirs, UNSURE } from '../src/main/git/refs'
import { createWorktreeProber } from '../src/main/missions/watch-probe'
import { readPlain, readPlainSync } from '../src/main/plain-file'
import { findAdminDir } from '../src/main/reaper/worktree-admin-shell'
import { endsWith, makePipe } from './helpers/pipe'
import { mkRealTmp } from './helpers/tmp'

let at = ''
beforeEach(async () => {
  at = mkRealTmp('harnu-plain-')
  await fs.mkdir(path.join(at, 'dir'))
  await fs.writeFile(path.join(at, '.git'), 'gitdir: dir\n')
})
afterEach(() => fs.rm(at, { recursive: true, force: true }))

describe('a named pipe holds up none of the readers', () => {
  it.each(['.git', 'dir/commondir', 'dir/HEAD', 'dir/config'])(
    'the git probe, at %s',
    async (name) => {
      execFileSync('git', ['init', '-q', '--bare', path.join(at, 'dir')])
      const pipe = path.join(at, name)
      await makePipe(pipe)
      const said = await endsWith(readGitIdentity(at), [pipe])
      expect(said).toMatchObject({ kind: 'unknown', reason: 'read-error' })
    }
  )

  it.each(['dir/commondir', 'dir/config'])('the reader of refs, at %s', async (name) => {
    const pipe = path.join(at, name)
    await makePipe(pipe)
    expect(await endsWith(resolveGitDirs(at), [pipe])).toBe(UNSURE)
  })

  it('the watch of a mission’s worktrees', async () => {
    const pipe = path.join(at, '.git')
    await makePipe(pipe)
    expect(await endsWith(createWorktreeProber().probe(at, 0), [pipe])).toBeNull()
  })

  describe('Cleanup, in what git keeps of a worktree', () => {
    const git = async (repo: string, args: string[]): Promise<string> =>
      execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
    const [repo, one, two] = ['repo', 'one', 'two'].map((n) => () => path.join(at, n))
    const kept = (name: string, file: string): string =>
      path.join(repo(), '.git', 'worktrees', name, file)
    beforeEach(async () => {
      await fs.mkdir(repo())
      await git(repo(), ['init', '-q'])
      const who = ['-c', 'user.name=t', '-c', 'user.email=t@t']
      await git(repo(), [...who, 'commit', '-q', '--allow-empty', '-m', 'x'])
      for (const w of [one(), two()]) await git(repo(), ['worktree', 'add', '-q', w])
    })

    it('its `gitdir`: that worktree is not found, and the others are', async () => {
      const pipe = kept('one', 'gitdir')
      await makePipe(pipe)
      expect(await endsWith(findAdminDir(repo(), one(), git), [pipe])).toBeNull()
      expect(await endsWith(findAdminDir(repo(), two(), git), [pipe])).toBe(
        path.dirname(kept('two', 'gitdir'))
      )
    })

    it.each<['gitdir' | 'locked', 'identityOf' | 'lockReason', null | undefined]>([
      ['gitdir', 'identityOf', null],
      ['locked', 'lockReason', undefined]
    ])('its `%s`, made after the worktree was found: %s ends', async (file, ask, said) => {
      const pipe = kept('one', file)
      await fs.writeFile(kept('one', 'locked'), 'usb\n')
      expect(await createGitGuided(git)[ask](repo(), one())).toBeTruthy()
      // Between the search for it and the read: the search ends with the real path of the last worktree.
      const realpath = fs.realpath.bind(fs)
      let looks = 0
      const spy = vi.spyOn(fs, 'realpath').mockImplementation((async (p: string) => {
        const found = await realpath(p)
        if (p === two() && ++looks === 1) await makePipe(pipe)
        return found
      }) as never)
      const answer = await endsWith(createGitGuided(git)[ask](repo(), one()), [pipe])
      spy.mockRestore()
      expect([looks, answer]).toEqual([1, said])
    })
  })
})

describe('what is no plain file', () => {
  it('a folder keeps the code the system gives for one, and a pipe has none', async () => {
    const pipe = path.join(at, 'pipe')
    await makePipe(pipe)
    for (const read of [readPlain, async (p: string) => readPlainSync(p)]) {
      await expect(read(path.join(at, 'dir'))).rejects.toMatchObject({ code: 'EISDIR' })
      const e = (await read(pipe).catch((err) => err)) as NodeJS.ErrnoException
      expect([e.message, e.code]).toEqual([`not a plain file: ${pipe}`, undefined])
    }
  })
})
