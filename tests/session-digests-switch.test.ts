/** The per-folder switch of the session digests: who it covers and what it says (O2, O4). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir },
  BrowserWindow: { getAllWindows: (): never[] => [] },
  ipcMain: { handle: (): void => {} }
}))
// The known folders are the pinned ones here; this machine's own session index is not read.
vi.mock('../src/main/claude-reader', async (original) => ({
  ...(await original<object>()),
  scanFolders: async () => []
}))

import {
  digestRefusal,
  sessionDigestSetting,
  setSessionDigests,
  SESSION_DIGESTS_FILE
} from '../src/main/session-digests'
import { removeUserProject, setUserProjectHandoffInjection } from '../src/main/user-projects'
import { readSessionDigests, writeSessionDigests } from '../src/main/memory-ipc'

const T0 = Date.parse('2026-12-23T12:00:00.000Z')
const before = '2026-12-23T11:00:00.000Z'
const after = '2026-12-23T13:00:00.000Z'

let tmp: string
let repo: string
let worktree: string

const enabled = async (folder: string, owner?: string): Promise<boolean> =>
  (await sessionDigestSetting(folder, owner)).enabled

beforeEach(() => {
  tmp = mkRealTmp('digest-switch-')
  userData.dir = join(tmp, 'userData')
  repo = join(tmp, 'example-web')
  worktree = join(repo, '.claude', 'worktrees', 'card-one')
  mkdirSync(worktree, { recursive: true })
})

afterEach(() => rmSync(tmp, { recursive: true, force: true }))

describe('the session digest switch', () => {
  it('is on until a folder says otherwise', async () => {
    await expect(enabled(repo)).resolves.toBe(true)
    await expect(enabled(worktree)).resolves.toBe(true)
  })

  it('is stored on the folder, and a worktree inherits its repo until it has its own', async () => {
    await setSessionDigests(repo, false)
    await expect(enabled(repo)).resolves.toBe(false)
    await expect(enabled(worktree)).resolves.toBe(false)

    await setSessionDigests(worktree, true)
    await expect(enabled(worktree)).resolves.toBe(true)
    await expect(enabled(repo)).resolves.toBe(false)
  })

  it('holds in a subfolder of the checkout, the nearest value winning', async () => {
    const deep = join(repo, 'src', 'lib')
    mkdirSync(join(repo, '.git'))
    mkdirSync(deep, { recursive: true })
    await setSessionDigests(repo, false)
    await expect(enabled(deep)).resolves.toBe(false)
    await setSessionDigests(join(repo, 'src'), true)
    await expect(enabled(deep)).resolves.toBe(true)
  })

  it('follows the main checkout for a worktree kept beside the repository', async () => {
    const main = join(tmp, 'api')
    const beside = join(tmp, 'api-worktrees', 'two')
    mkdirSync(main)
    const git = (...args: string[]): void => {
      execFileSync('git', ['-C', main, ...args], { stdio: 'ignore' })
    }
    git('init', '-q', '-b', 'main')
    git(
      '-c',
      'user.name=Dev',
      '-c',
      'user.email=dev@example.test',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'chore: start'
    )
    git('worktree', 'add', '-q', '-b', 'two', beside)

    await setSessionDigests(main, false)
    await expect(enabled(beside)).resolves.toBe(false)
  })

  // Cleanup removes a worktree and Harnu drops its sidebar record; the answer must not go with it.
  it('stays off for a removed worktree whose sidebar record is gone', async () => {
    await setUserProjectHandoffInjection(worktree, true) // the worktree has a sidebar record
    await setSessionDigests(worktree, false)
    rmSync(worktree, { recursive: true })
    await removeUserProject(worktree)
    await expect(enabled(worktree, repo)).resolves.toBe(false)
    await expect(enabled(repo)).resolves.toBe(true)
  })

  it('gives a removed folder with no value of its own its owning repository value', async () => {
    const gone = join(tmp, 'example-web-worktrees', 'three')
    await setSessionDigests(repo, false)
    await expect(enabled(gone, repo)).resolves.toBe(false)
  })

  it('refuses a session by the folder switch, then by when it was turned back on', async () => {
    const source = { folder: repo, lastAt: before }
    await expect(digestRefusal(source)).resolves.toBeNull()

    await setSessionDigests(repo, false, T0 - 1_000)
    await expect(digestRefusal(source)).resolves.toBe('off')

    await setSessionDigests(repo, true, T0)
    await expect(digestRefusal(source)).resolves.toBe('before-on')
    await expect(digestRefusal({ folder: worktree, lastAt: before })).resolves.toBe('before-on')
    await expect(digestRefusal({ folder: repo, lastAt: null })).resolves.toBe('before-on')
    await expect(digestRefusal({ folder: repo, lastAt: after })).resolves.toBeNull()

    // Turning on what is already on moves nothing.
    await setSessionDigests(repo, true, T0 + 7_200_000)
    await expect(digestRefusal({ folder: repo, lastAt: after })).resolves.toBeNull()
  })

  it('records the moment for a worktree turned on under a repository that is off', async () => {
    await setSessionDigests(repo, false)
    await setSessionDigests(worktree, true, T0)
    await expect(digestRefusal({ folder: worktree, lastAt: before })).resolves.toBe('before-on')
    await expect(digestRefusal({ folder: worktree, lastAt: after })).resolves.toBeNull()
  })

  it('does not read a broken file as on', async () => {
    mkdirSync(userData.dir, { recursive: true })
    writeFileSync(join(userData.dir, SESSION_DIGESTS_FILE), '{ not json')
    await expect(sessionDigestSetting(repo)).rejects.toThrow()
    await expect(setSessionDigests(repo, true)).rejects.toThrow()
  })
})

describe('the switch over IPC', () => {
  it('reads and writes a folder Harnu knows, and refuses one it does not', async () => {
    const stranger = join(tmp, 'stranger')
    const refused = { ok: false, code: 'outside-roots' }
    await expect(readSessionDigests(stranger)).resolves.toEqual(refused)
    await expect(writeSessionDigests(stranger, false)).resolves.toEqual(refused)
    await expect(enabled(stranger)).resolves.toBe(true)

    await setUserProjectHandoffInjection(repo, true) // pins the folder
    await expect(writeSessionDigests(repo, 'no' as unknown as boolean)).resolves.toEqual({
      ok: false,
      code: 'invalid-path'
    })
    await expect(readSessionDigests(repo)).resolves.toEqual({ ok: true, enabled: true })
    await expect(writeSessionDigests(repo, false)).resolves.toEqual({ ok: true, enabled: false })
    await expect(readSessionDigests(repo)).resolves.toEqual({ ok: true, enabled: false })
  })
})
