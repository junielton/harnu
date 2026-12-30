/**
 * A named pipe where git keeps a small file: a plain read of it waits for ever and takes one of the few threads
 * all file calls of the app share. A bot can make one in its project, so the readers of these files answer instead.
 */
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readGitIdentity } from '../src/main/git-probe'
import { resolveGitDirs, UNSURE } from '../src/main/git/refs'
import { createWorktreeProber } from '../src/main/missions/watch-probe'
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
})
