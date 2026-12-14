/**
 * T545 D4, D-6: Settings → Clients turns an experimental client on or off by writing
 * `experimentalClients` in Harnu's settings.json, keeping every other key. The running app keeps the
 * value it booted with (`enabled`); `enabledAfterRestart` reads what was saved. "Installed" is probed
 * on demand through the client's own version check, even for a client that is off.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'

let userData = ''
const h = vi.hoisted(() => ({ version: vi.fn(async (): Promise<string | null> => '1.0.124') }))
vi.mock('electron', () => ({
  app: { getPath: () => userData },
  ipcMain: { handle: () => undefined },
  dialog: {},
  shell: {}
}))
vi.mock('../src/main/providers/copilot/cli', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveCopilotVersion: () => h.version()
}))

import {
  readExperimentalClientsSetting,
  writeExperimentalClientsSetting
} from '../src/main/settings'
import { loadExperimentalClients, isClientEnabled } from '../src/main/experimental-clients'
import { clientInfos, resetAdaptersForTests } from '../src/main/adapter-registry'
import { probeClientInstalled, setClientEnabled } from '../src/main/clients-ipc'
import { ensureHarnuGroup } from '../src/main/providers/antigravity/hook-file'

const settingsFile = (): string => join(userData, 'settings.json')
const copilot = () => clientInfos().find((c) => c.provider === 'copilot')!

describe('writeExperimentalClientsSetting', () => {
  beforeEach(() => {
    userData = mkdtempSync(join(realTmpdir(), 'harnu-clients-'))
  })

  it('writes the list and keeps every other key byte for byte', async () => {
    const before = { terminalFontSize: 14, editor: { id: 'zed' }, someFutureKey: [1, 'two'] }
    writeFileSync(settingsFile(), JSON.stringify(before, null, 2) + '\n')
    await writeExperimentalClientsSetting(['copilot'])
    const after = JSON.parse(readFileSync(settingsFile(), 'utf8'))
    expect(after).toEqual({ ...before, experimentalClients: ['copilot'] })
    await writeExperimentalClientsSetting([])
    expect(readFileSync(settingsFile(), 'utf8')).toBe(JSON.stringify(before, null, 2) + '\n')
  })

  it('leaves a file it cannot read alone instead of replacing it (only a missing file is new)', async () => {
    const before = { terminalFontSize: 14 }
    writeFileSync(settingsFile(), JSON.stringify(before))
    chmodSync(settingsFile(), 0o000)
    try {
      await expect(writeExperimentalClientsSetting(['copilot'])).rejects.toMatchObject({
        code: 'EACCES'
      })
    } finally {
      chmodSync(settingsFile(), 0o644)
    }
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual(before)
  })

  it('creates the file when there is none', async () => {
    await writeExperimentalClientsSetting(['copilot'])
    expect(await readExperimentalClientsSetting()).toEqual(['copilot'])
  })
})

describe('setClientEnabled', () => {
  beforeEach(async () => {
    userData = mkdtempSync(join(realTmpdir(), 'harnu-clients-'))
    writeFileSync(settingsFile(), JSON.stringify({ terminalFontSize: 13 }, null, 2) + '\n')
    await loadExperimentalClients(readExperimentalClientsSetting, {})
    resetAdaptersForTests()
  })

  it('turning Copilot on saves it; the running app keeps its boot value until a restart', async () => {
    expect(await setClientEnabled('copilot', true)).toEqual({ ok: true })
    expect(await readExperimentalClientsSetting()).toEqual(['copilot'])
    expect(isClientEnabled('copilot')).toBe(false)
    expect(copilot()).toMatchObject({ enabled: false, enabledAfterRestart: true })
    expect(await setClientEnabled('copilot', false)).toEqual({ ok: true })
    // An empty list removes the key, so the file is back to what it was.
    expect(await readExperimentalClientsSetting()).toBeUndefined()
    expect(copilot().enabledAfterRestart).toBe(false)
  })

  it('turning Antigravity off removes the hook group the marker names (T545 E4, D-1)', async () => {
    await loadExperimentalClients(async () => ['antigravity'], {})
    resetAdaptersForTests()
    const hooksFile = join(userData, 'fake-home', 'hooks.json')
    const plain = '{\n  "other": {}\n}\n'
    mkdirSync(join(userData, 'fake-home'), { recursive: true })
    writeFileSync(hooksFile, plain)
    await ensureHarnuGroup(hooksFile, '/ud/antigravity/harnu-hook.sh')
    mkdirSync(join(userData, 'antigravity'), { recursive: true })
    const marker = join(userData, 'antigravity', 'hook-group.json')
    writeFileSync(marker, JSON.stringify({ hooksFile }))
    expect(await setClientEnabled('antigravity', false)).toEqual({ ok: true })
    expect(readFileSync(hooksFile, 'utf8')).toBe(plain)
    expect(existsSync(marker)).toBe(false)
  })

  it('refuses Claude and an unknown client, writing nothing', async () => {
    expect(await setClientEnabled('claude', false)).toMatchObject({ ok: false })
    expect(await setClientEnabled('nope', true)).toMatchObject({ ok: false })
    expect(await readExperimentalClientsSetting()).toBeUndefined()
  })
})

describe('probeClientInstalled', () => {
  beforeEach(async () => {
    userData = mkdtempSync(join(realTmpdir(), 'harnu-clients-'))
    await loadExperimentalClients(async () => undefined, {})
    resetAdaptersForTests()
    h.version.mockClear()
  })

  it('reads a client that is off through its version check, without building its adapter', async () => {
    expect(copilot().installed).toBeNull()
    await probeClientInstalled('copilot')
    expect(h.version).toHaveBeenCalledTimes(1)
    expect(copilot()).toMatchObject({ enabled: false, installed: true, cliVersion: '1.0.124' })
  })

  it('a missing CLI reads not installed', async () => {
    h.version.mockResolvedValueOnce(null)
    await probeClientInstalled('copilot')
    expect(copilot()).toMatchObject({ installed: false, cliVersion: null })
  })
})
