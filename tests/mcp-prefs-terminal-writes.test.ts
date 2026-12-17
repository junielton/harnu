import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let userDataDir = ''

vi.mock('electron', () => ({
  app: { getPath: () => userDataDir }
}))

import { readAgentTerminalWrites, writeAgentTerminalWrites } from '../src/main/mcp/prefs'
import { realTmpdir } from './helpers/tmp'

/**
 * The typing kill-switch must bite the moment the operator flips it, not once the prefs file
 * is saved: the gate reads the in-memory value, and a send queued behind another re-checks it
 * after its wait. If memory flipped only after the disk write, that send would type through.
 */
describe('agent terminal writes kill-switch', () => {
  beforeEach(() => {
    userDataDir = mkdtempSync(join(realTmpdir(), 'harnu-mcp-prefs-'))
  })
  afterEach(() => {
    rmSync(userDataDir, { recursive: true, force: true })
  })

  it('reads off as soon as the write starts, before the save resolves', async () => {
    expect(await readAgentTerminalWrites()).toBe(true)
    const saving = writeAgentTerminalWrites(false)
    expect(await readAgentTerminalWrites()).toBe(false)
    await saving
    expect(await readAgentTerminalWrites()).toBe(false)
  })

  it('reads on again after switching typing back on', async () => {
    await writeAgentTerminalWrites(false)
    const saving = writeAgentTerminalWrites(true)
    expect(await readAgentTerminalWrites()).toBe(true)
    await saving
  })

  it('stays off when switching typing back on fails to save', async () => {
    await writeAgentTerminalWrites(false)
    // A directory where the prefs file should be makes the save fail on every platform.
    const prefsFile = join(userDataDir, 'mcp-prefs.json')
    rmSync(prefsFile)
    mkdirSync(prefsFile)
    await expect(writeAgentTerminalWrites(true)).rejects.toThrow()
    expect(await readAgentTerminalWrites()).toBe(false)
  })
})
