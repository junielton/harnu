/**
 * T545 D5 (plan Task 5, D-2): launch defaults per client live in `claude-boot.json`. Claude keeps
 * its top-level keys, so a Claude-only file is byte-identical; another client lives under
 * `clients.<id>`, and only what its catalog declares is ever read or written.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'

const h = vi.hoisted(() => ({ userDataDir: '' }))
vi.mock('electron', () => ({
  app: { getPath: (): string => h.userDataDir },
  ipcMain: { handle: (): void => {} }
}))

import {
  setGlobalConfig,
  setFolderConfig,
  getGlobalConfig,
  getClientLaunchConfig,
  setClientLaunchConfig,
  resolveClientLaunchConfig,
  saveEndpoint
} from '../src/main/claude-config'
import {
  sanitizeClientLaunchConfig,
  mergeClientLaunchConfig,
  type LaunchCatalog
} from '../src/shared/client-settings'
import { CODEX_LAUNCH_CATALOG } from '../src/main/providers/codex/launch-catalog'
import { realTmpdir } from './helpers/tmp'

const CATALOG: LaunchCatalog = {
  endpoints: false,
  reservedFlags: [],
  sections: [
    {
      eyebrow: 'model',
      rows: [
        { key: 'model', type: 'text', normalized: 'model', labelKey: 'x' },
        {
          key: 'posture',
          type: 'select',
          normalized: 'posture',
          labelKey: 'x',
          options: [
            { value: 'ask', posture: 'ask' },
            { value: 'plan', posture: 'plan' }
          ]
        }
      ]
    },
    {
      eyebrow: 'options',
      rows: [
        { key: 'addDirs', type: 'list', accumulate: true, labelKey: 'x' },
        { key: 'experimental', type: 'bool', negatable: true, labelKey: 'x' },
        { key: 'extraArgs', type: 'extra', normalized: 'extraArgs', labelKey: 'x' }
      ]
    }
  ]
}
const FOLDER = '/work/example-web'

const bootFile = (): string => path.join(h.userDataDir, 'claude-boot.json')

beforeEach(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-client-boot-'))
})

describe('sanitizeClientLaunchConfig', () => {
  it('keeps only declared keys with values of the declared type', () => {
    expect(
      sanitizeClientLaunchConfig(CATALOG, {
        model: 'gpt-5',
        posture: 'plan',
        addDirs: ['a', ' ', 'b'],
        experimental: false,
        extraArgs: '--debug',
        unknown: 'x',
        chrome: true
      })
    ).toEqual({
      model: 'gpt-5',
      posture: 'plan',
      addDirs: ['a', 'b'],
      experimental: false,
      extraArgs: '--debug'
    })
  })

  it('drops a value of the wrong type and a choice the catalog does not declare', () => {
    expect(
      sanitizeClientLaunchConfig(CATALOG, {
        model: ['gpt-5'],
        posture: 'bypass',
        addDirs: true,
        experimental: 'yes'
      })
    ).toEqual({})
  })

  it('reads anything that is not an object as empty', () => {
    expect(sanitizeClientLaunchConfig(CATALOG, null)).toEqual({})
    expect(sanitizeClientLaunchConfig(CATALOG, ['model'])).toEqual({})
  })
})

describe('mergeClientLaunchConfig', () => {
  it('lets the later scope win, and adds an accumulating list to the inherited one', () => {
    expect(
      mergeClientLaunchConfig(
        CATALOG,
        { model: 'a', addDirs: ['x'], experimental: true },
        { model: 'b', addDirs: ['y', 'x'], experimental: false }
      )
    ).toEqual({ model: 'b', addDirs: ['x', 'y'], experimental: false })
  })
})

describe('client launch defaults in claude-boot.json', () => {
  it("leaves Claude's part of the file byte-identical when another client is saved", async () => {
    await setGlobalConfig({ model: 'opus', chrome: true })
    await setFolderConfig(FOLDER, { effort: 'high' })
    const before = JSON.parse(await fs.readFile(bootFile(), 'utf8'))
    await setClientLaunchConfig('copilot', CATALOG, undefined, { model: 'gpt-5' })
    await setClientLaunchConfig('copilot', CATALOG, FOLDER, { posture: 'plan' })
    const after = JSON.parse(await fs.readFile(bootFile(), 'utf8'))
    expect({ ...after, clients: undefined }).toEqual({ ...before, clients: undefined })
    expect(after.clients).toEqual({
      copilot: { global: { model: 'gpt-5' }, folders: { [FOLDER]: { posture: 'plan' } } }
    })
  })

  it('writes no clients key for a Claude-only user', async () => {
    await setGlobalConfig({ model: 'opus' })
    const raw = await fs.readFile(bootFile(), 'utf8')
    expect(raw).not.toContain('clients')
  })

  it("keeps another client's defaults when Claude's are saved", async () => {
    await setClientLaunchConfig('copilot', CATALOG, undefined, { model: 'gpt-5' })
    await setGlobalConfig({ model: 'opus' })
    expect(await getClientLaunchConfig('copilot', CATALOG, undefined)).toEqual({ model: 'gpt-5' })
    expect(await getGlobalConfig()).toEqual({ model: 'opus' })
  })

  it('never writes a key the catalog does not declare, and drops a hand-edited one on read', async () => {
    await setClientLaunchConfig('copilot', CATALOG, undefined, {
      model: 'gpt-5',
      chrome: true
    } as Record<string, string | boolean>)
    const raw = JSON.parse(await fs.readFile(bootFile(), 'utf8'))
    expect(raw.clients.copilot.global).toEqual({ model: 'gpt-5' })
    raw.clients.copilot.global.posture = 'bypass'
    raw.clients.copilot.global.addDirs = 'not-a-list'
    await fs.writeFile(bootFile(), JSON.stringify(raw))
    expect(await getClientLaunchConfig('copilot', CATALOG, undefined)).toEqual({ model: 'gpt-5' })
  })

  it('removes a folder entry saved empty', async () => {
    await setClientLaunchConfig('copilot', CATALOG, FOLDER, { model: 'x' })
    await setClientLaunchConfig('copilot', CATALOG, FOLDER, {})
    expect(JSON.parse(await fs.readFile(bootFile(), 'utf8')).clients.copilot.folders).toEqual({})
  })

  it('loses no save when several land at once, for any client or scope', async () => {
    await Promise.all([
      setGlobalConfig({ model: 'opus' }),
      setFolderConfig(FOLDER, { effort: 'high' }),
      setClientLaunchConfig('copilot', CATALOG, undefined, { model: 'gpt-5' }),
      setClientLaunchConfig('copilot', CATALOG, FOLDER, { posture: 'plan' }),
      setClientLaunchConfig('copilot', CATALOG, '/work/api-gateway', { model: 'b' }),
      saveEndpoint({ id: 'ep', name: 'Local', baseUrl: 'http://localhost:4000' })
    ])
    const file = JSON.parse(await fs.readFile(bootFile(), 'utf8'))
    expect(file.global).toEqual({ model: 'opus' })
    expect(file.folders).toEqual({ [FOLDER]: { effort: 'high' } })
    expect(file.endpoints.map((e: { id: string }) => e.id)).toEqual(['ep'])
    expect(file.clients.copilot).toEqual({
      global: { model: 'gpt-5' },
      folders: { [FOLDER]: { posture: 'plan' }, '/work/api-gateway': { model: 'b' } }
    })
  })

  it('resolves global ⊕ folder ⊕ one-shot for a launch', async () => {
    await setClientLaunchConfig('copilot', CATALOG, undefined, { model: 'a', addDirs: ['g'] })
    await setClientLaunchConfig('copilot', CATALOG, FOLDER, { addDirs: ['f'], posture: 'plan' })
    expect(
      await resolveClientLaunchConfig('copilot', CATALOG, FOLDER, { model: 'b', addDirs: ['s'] })
    ).toEqual({ model: 'b', addDirs: ['g', 'f', 's'], posture: 'plan' })
    expect(await resolveClientLaunchConfig('copilot', CATALOG, '/other')).toEqual({
      model: 'a',
      addDirs: ['g']
    })
  })

  // A folder's Bypass hides a global Read only, and an agent's session gets no saved Bypass.
  it('for an agent’s session a choice that is the operator’s alone hides nothing (T545 stp-11)', async () => {
    const save = (cwd: string | undefined, posture: string): Promise<unknown> =>
      setClientLaunchConfig('codex', CODEX_LAUNCH_CATALOG, cwd, { posture })
    const posture = async (byAgent: boolean, once?: object): Promise<unknown> =>
      (await resolveClientLaunchConfig('codex', CODEX_LAUNCH_CATALOG, FOLDER, once, byAgent))
        .posture
    await save(undefined, 'read-only')
    await save(FOLDER, 'bypass')
    expect(await posture(false)).toBe('bypass')
    expect(await posture(true)).toBe('read-only')
    expect(await posture(true, { posture: 'bypass' })).toBe('read-only')
    await save(FOLDER, 'ask')
    expect(await posture(true)).toBe('ask')
  })
})
