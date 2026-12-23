/** The per-folder switch of the boot handoff (memory U2, spec F-6). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir },
  ipcMain: { handle: (): void => {} }
}))

import {
  getUserProjectHandoffInjection,
  readUserProjects,
  setUserProjectHandoffInjection
} from '../src/main/user-projects'

let tmp: string
let repo: string
let worktree: string

beforeEach(() => {
  tmp = mkRealTmp('handoff-switch-')
  userData.dir = join(tmp, 'userData')
  repo = join(tmp, 'example-web')
  worktree = join(repo, '.claude', 'worktrees', 'card-one')
  mkdirSync(worktree, { recursive: true })
})

afterEach(() => rmSync(tmp, { recursive: true, force: true }))

describe('handoff injection switch', () => {
  it('is on until a folder says otherwise', async () => {
    await expect(getUserProjectHandoffInjection(repo)).resolves.toBe(true)
    await expect(getUserProjectHandoffInjection(worktree)).resolves.toBe(true)
  })

  it('is stored on the folder, and a worktree inherits its repo until it has its own', async () => {
    await setUserProjectHandoffInjection(repo, false)
    const stored = (await readUserProjects()).projects.find((p) => p.path === repo)
    expect(stored?.handoffInjection).toBe(false)
    await expect(getUserProjectHandoffInjection(repo)).resolves.toBe(false)
    await expect(getUserProjectHandoffInjection(worktree)).resolves.toBe(false)

    await setUserProjectHandoffInjection(worktree, true)
    await expect(getUserProjectHandoffInjection(worktree)).resolves.toBe(true)
    await expect(getUserProjectHandoffInjection(repo)).resolves.toBe(false)
  })
})
