/**
 * Automations P5 S-12 (R-7, AC-4): the drain's spawn of a card a run's manifest stamped leaves the note
 * `pty:create` turns into "withhold harnu.mcp.json and note the session"; a card no run stamped does not.
 */
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: (): string => realTmpdir(), isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

import { createCardFile } from '../../src/main/roadmap-ipc'
import { createDrainBinder } from '../../src/main/missions/dispatch'
import { resetTickSessionsForTests, takeRunSpawn } from '../../src/main/automations/tick-sessions'
import { realTmpdir } from '../helpers/tmp'

const RUN = 'run:77777777-7777-4777-8777-777777777777'

describe("the drain's note for a card a run stamped", () => {
  let folder: string
  beforeEach(async () => {
    resetTickSessionsForTests()
    folder = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-run-card-'))
  })
  afterEach(async () => {
    await fs.rm(folder, { recursive: true, force: true })
  })

  const card = async (slug: string, extra = ''): Promise<void> => {
    const res = await createCardFile(
      folder,
      slug,
      `---\nid: ${slug}\ntitle: ${slug}\nstatus: ready\nkind: feature\n${extra}---\nBody of ${slug}.`
    )
    expect(res.ok).toBe(true)
  }

  it('notes the spawn of a card with dispatchedBy, keyed by its boot prompt, and undo takes it back', async () => {
    await card('run-card', `dispatchedBy: ${RUN}\n`)
    const binder = createDrainBinder()
    binder.planned(folder, 'run-card')
    const undo = await binder.beforeSpawn(folder, 'Boot run-card')
    expect(takeRunSpawn(folder, Date.now(), { prompt: 'Boot run-card' })).toBe(RUN)

    binder.planned(folder, 'run-card')
    const undo2 = await binder.beforeSpawn(folder, 'Boot run-card')
    undo2()
    expect(takeRunSpawn(folder, Date.now(), { prompt: 'Boot run-card' })).toBeUndefined()
    undo()
  })

  it('leaves no run note for a card no run stamped', async () => {
    await card('plain-card')
    const binder = createDrainBinder()
    binder.planned(folder, 'plain-card')
    await binder.beforeSpawn(folder, 'Boot plain-card')
    expect(takeRunSpawn(folder, Date.now(), { prompt: 'Boot plain-card' })).toBeUndefined()
  })
})
