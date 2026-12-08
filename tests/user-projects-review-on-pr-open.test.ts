import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'

/**
 * T5 — the per-repo "Move cards to Review when a PR opens" switch. On by default,
 * so only an off needs a record, and flipping it never pins or un-hides a folder
 * the operator did not ask for.
 */

const h = vi.hoisted(() => ({ userDataDir: '' }))
vi.mock('electron', () => ({
  app: { getPath: (): string => h.userDataDir },
  ipcMain: { handle: (): void => {} }
}))

import {
  getUserProjectReviewOnPrOpen,
  readUserProjects,
  setUserProjectReviewOnPrOpen,
  writeUserProjects
} from '../src/main/user-projects'
import { realTmpdir } from './helpers/tmp'

const REPO = '/repos/app'

describe('setUserProjectReviewOnPrOpen (T5)', () => {
  beforeEach(async () => {
    h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-uprev-'))
  })
  afterEach(async () => {
    await fs.rm(h.userDataDir, { recursive: true, force: true })
  })

  it('switching on with no record writes nothing (on is the default)', async () => {
    await setUserProjectReviewOnPrOpen(REPO, true)
    expect((await readUserProjects()).projects).toEqual([])
    expect(await getUserProjectReviewOnPrOpen(REPO)).toBe(true)
  })

  it('switching off a hidden checkout stores the value and keeps it hidden', async () => {
    await writeUserProjects({ version: 1, projects: [], hiddenPaths: [REPO] })
    await setUserProjectReviewOnPrOpen(REPO, false)
    const file = await readUserProjects()
    expect(file.hiddenPaths).toEqual([REPO])
    expect(await getUserProjectReviewOnPrOpen(REPO)).toBe(false)
  })

  it('switching back on keeps a hidden checkout hidden', async () => {
    await writeUserProjects({ version: 1, projects: [], hiddenPaths: [REPO] })
    await setUserProjectReviewOnPrOpen(REPO, false)
    await setUserProjectReviewOnPrOpen(REPO, true)
    expect((await readUserProjects()).hiddenPaths).toEqual([REPO])
    expect(await getUserProjectReviewOnPrOpen(REPO)).toBe(true)
  })
})
