import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import {
  applyProviderSessions,
  getFleetFolders,
  requestFullRescan,
  __resetFleetModelForTests,
  __setDebounceMsForTests,
  __setRootDirForTests
} from '../src/main/fleet-model'
import { summaryToEntry } from '../src/main/adapter-sessions'
import { realTmpdir } from './helpers/tmp'

/** T545 D2: another client's rows live beside Claude's in the fleet model. */
const ROW = summaryToEntry('copilot', {
  nativeId: '0b8f2c4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f',
  cwd: '/w/example-web',
  title: 'Fix',
  modifiedAt: 1000,
  resumable: true
})

function copilotRows(folders: Awaited<ReturnType<typeof getFleetFolders>>): string[] {
  return folders.flatMap((f) =>
    f.sessions.filter((s) => s.provider === 'copilot').map((s) => s.sessionId)
  )
}

describe('fleet model with another client', () => {
  let root: string
  beforeEach(async () => {
    root = await fs.mkdtemp(join(realTmpdir(), 'harnu-fleet-providers-'))
    await __resetFleetModelForTests()
    __setRootDirForTests(root)
    __setDebounceMsForTests(5)
  })
  afterEach(async () => {
    await __resetFleetModelForTests()
    await fs.rm(root, { recursive: true, force: true })
  })

  it('a listing that arrives before boot is applied once the boot scan seals', async () => {
    applyProviderSessions('copilot', [ROW])
    expect(copilotRows(await getFleetFolders())).toEqual([ROW.sessionId])
  })

  it('a full rescan of Claude keeps the client rows', async () => {
    await getFleetFolders()
    applyProviderSessions('copilot', [ROW])
    expect(copilotRows(await requestFullRescan())).toEqual([ROW.sessionId])
  })

  it('the client row lands under its own working directory', async () => {
    await getFleetFolders()
    applyProviderSessions('copilot', [ROW])
    const folders = await getFleetFolders()
    expect(folders.find((f) => f.path === '/w/example-web')?.sessions[0].provider).toBe('copilot')
  })
})
