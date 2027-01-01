/**
 * BUG-43: Codex CLI does not run on Windows yet, so there Harnu refuses it at every door with that
 * reason, and never runs `codex` at all, whatever the operator's flag says. The platform is injected;
 * the last block checks that macOS and Linux are as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'

let userData = ''
const cli = vi.hoisted(() => ({
  resolve: vi.fn(async () => '/bin/codex' as string | null),
  run: vi.fn(async (..._: unknown[]) => 'codex-cli 0.180.0\n')
}))
vi.mock('electron', () => ({
  app: { getPath: () => userData, isPackaged: false, getAppPath: () => process.cwd() },
  ipcMain: { handle: () => {}, on: () => {} },
  BrowserWindow: class {},
  dialog: {},
  shell: {}
}))
vi.mock('../src/main/spawn-runner', async (original) => ({
  ...(await original<object>()),
  runFile: vi.fn(async () => ({ stdout: '', stderr: '' }))
}))
vi.mock('../src/main/providers/codex/cli', async (original) => ({
  ...(await original<object>()),
  resolveCodexPath: cli.resolve,
  runCodex: cli.run
}))
vi.mock('../src/main/providers/codex/adapter', async (original) => {
  const real = await original<typeof import('../src/main/providers/codex/adapter')>()
  return { ...real, createCodexAdapter: vi.fn(real.createCodexAdapter) }
})

import { createCodexAdapter } from '../src/main/providers/codex/adapter'
import {
  adapterExists,
  adapterFor,
  clientInfos,
  knownProviders,
  probeClientInstalled,
  resetAdaptersForTests
} from '../src/main/adapter-registry'
import { startAdapterRouter } from '../src/main/adapter-router'
import { resolveAgentLaunch } from '../src/main/agent-launch'
import { setClientEnabled } from '../src/main/clients-ipc'
import {
  loadExperimentalClients,
  resetExperimentalClientsForTests
} from '../src/main/experimental-clients'
import { checkClient } from '../src/main/mcp/create-session-core'
import { createCardFile, planDispatchWithClient, readCard } from '../src/main/roadmap-ipc'
import { MANIFEST_BOOT_LABELS } from '../src/main/roadmap-core'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { clientRefusalForCreate } from '../src/main/scheduler-shell'
import { LIVE_CLIENT_CHECK_DEPS } from '../src/main/session-gates'
import { runFile } from '../src/main/spawn-runner'

const REASON = 'Codex CLI does not run on Windows yet'
const codex = () => clientInfos().find((c) => c.provider === 'codex')!
const on = (platform: NodeJS.Platform): void => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
}
const settingsFile = (): string => join(userData, 'settings.json')

beforeEach(() => {
  userData = mkdtempSync(join(realTmpdir(), 'harnu-codex-windows-'))
  resetAdaptersForTests()
  vi.mocked(createCodexAdapter).mockClear()
  vi.mocked(runFile).mockClear()
  cli.resolve.mockClear()
  cli.run.mockClear()
})
afterEach(() => {
  vi.restoreAllMocks()
  resetExperimentalClientsForTests()
  resetAdaptersForTests()
})

const boot = (): Promise<unknown> =>
  Promise.resolve(
    startAdapterRouter(knownProviders(), {
      dataDir: userData,
      log: { info: () => {}, warn: () => {}, error: () => {} },
      runFile: async () => ({ stdout: '', stderr: '' })
    })
  )

describe.each([
  ['off', [] as string[]],
  ['on', ['codex']]
])('BUG-43: Codex on Windows, its switch saved as %s', (_name, saved) => {
  beforeEach(async () => {
    on('win32')
    await loadExperimentalClients(async () => saved, {})
  })

  it('is listed as off, with the system it does not run on', () => {
    expect(codex()).toMatchObject({
      unsupportedHere: 'Windows',
      enabled: false,
      enabledAfterRestart: false,
      installed: null,
      cliVersion: null
    })
    expect(adapterExists('codex')).toBe(true)
    expect(knownProviders()).toEqual(['claude'])
    expect(() => adapterFor('codex')).toThrow()
  })

  it('never looks for codex or runs it: not at boot, not for the version', async () => {
    await boot()
    await probeClientInstalled('codex')
    expect(codex().installed).toBeNull()
    expect(createCodexAdapter).not.toHaveBeenCalled()
    expect(cli.resolve).not.toHaveBeenCalled()
    expect(cli.run).not.toHaveBeenCalled()
    expect(JSON.stringify(vi.mocked(runFile).mock.calls)).not.toContain('codex')
  })

  it('create_session is refused with the reason, not told to turn it on', () => {
    const check = checkClient('codex', { prePrompt: 'go' }, LIVE_CLIENT_CHECK_DEPS)
    expect(check).toMatchObject({ ok: false, code: 'CLIENT_UNSUPPORTED_HERE' })
    const text = JSON.stringify(check)
    expect(text).toContain(REASON)
    expect(text).not.toContain('turns it on')
  })

  it('a manifest and a card are refused whole, and nothing is stamped', async () => {
    const card = '---\nid: fix\ntitle: Fix\nstatus: ready\nprovider: codex\n---\nDo it.'
    await createCardFile(userData, 'fix', card)
    const reason = `CLIENT_UNSUPPORTED_HERE: card "fix" asks for codex. ${REASON}`
    const submit = WIRED_TOOLS.find((t) => t.op === 'submit_manifest')!.handler!
    const res = await submit(
      { folder: userData, cards: [{ slug: 'fix' }] },
      { folders: [], denyFolders: [], bridge: undefined, folder: userData }
    )
    expect(res.isError).toBe(true)
    expect(JSON.stringify(res.content)).toContain(JSON.stringify(reason).slice(1, -1))
    const found = await readCard(userData, 'fix')
    expect(found.ok && found.card.approved).toBeFalsy()
    expect(await planDispatchWithClient(userData, 'fix', MANIFEST_BOOT_LABELS)).toMatchObject({
      ok: false,
      code: 'client-refused',
      message: reason
    })
  })

  it.each([
    ['a new session', {}],
    ['a resume', { resumeNativeId: 't-1' }],
    ['a fork', { forkFromNativeId: 't-1' }]
  ])('%s is refused before anything is built or written', async (_what, extra) => {
    const launch = resolveAgentLaunch({
      provider: 'codex',
      cwd: userData,
      harnuSessionId: 'synthetic-w',
      ...extra
    })
    await expect(launch).rejects.toMatchObject({
      code: 'CLIENT_UNSUPPORTED_HERE',
      message: expect.stringContaining(REASON)
    })
    expect(createCodexAdapter).not.toHaveBeenCalled()
    expect(existsSync(join(userData, 'codex'))).toBe(false)
  })

  it('an automation is refused with the reason', async () => {
    const refusal = await clientRefusalForCreate({
      mode: 'observe',
      provider: 'codex',
      model: 'gpt-5'
    } as never)
    expect(refusal).toMatchObject({ code: 'CLIENT_UNSUPPORTED_HERE' })
    expect(refusal?.message).toContain(REASON)
  })

  it('its switch cannot be turned on, and a saved choice stays in the file', async () => {
    const before = JSON.stringify({ experimentalClients: saved, other: 1 })
    writeFileSync(settingsFile(), before)
    expect(await setClientEnabled('codex', true)).toEqual({
      ok: false,
      error: 'CLIENT_UNSUPPORTED_HERE'
    })
    expect(readFileSync(settingsFile(), 'utf8')).toBe(before)
    expect(await setClientEnabled('copilot', true)).toEqual({ ok: true })
    const after = JSON.parse(readFileSync(settingsFile(), 'utf8'))
    expect(after.experimentalClients).toEqual([...saved, 'copilot'])
  })
})

it('BUG-43: the environment flag does not turn Codex on there either', async () => {
  on('win32')
  await loadExperimentalClients(async () => undefined, { HARNU_EXPERIMENTAL_CLIENTS: 'codex' })
  expect(codex()).toMatchObject({ enabled: false, enabledAfterRestart: false })
  expect(knownProviders()).toEqual(['claude'])
})

it('BUG-43: on Windows only Codex is refused', () => {
  on('win32')
  expect(clientInfos().map((c) => [c.provider, c.unsupportedHere])).toEqual([
    ['claude', null],
    ['copilot', null],
    ['antigravity', null],
    ['codex', 'Windows']
  ])
})

describe.each(['darwin', 'linux'] as const)('BUG-43: Codex on %s is as before', (platform) => {
  beforeEach(() => on(platform))

  it('off: its row, its version check and CLIENT_DISABLED', async () => {
    await probeClientInstalled('codex')
    expect(cli.run).toHaveBeenCalledTimes(1)
    expect(codex()).toMatchObject({
      unsupportedHere: null,
      enabled: false,
      installed: true,
      cliVersion: '0.180.0'
    })
    expect(checkClient('codex', { prePrompt: 'go' }, LIVE_CLIENT_CHECK_DEPS)).toMatchObject({
      code: 'CLIENT_DISABLED'
    })
    await expect(
      resolveAgentLaunch({ provider: 'codex', cwd: userData, harnuSessionId: 'synthetic-m' })
    ).rejects.toMatchObject({ code: 'CLIENT_DISABLED' })
    expect(await setClientEnabled('codex', true)).toEqual({ ok: true })
    expect(codex().enabledAfterRestart).toBe(true)
  })

  it('on: it has its adapter and a start is allowed', async () => {
    await loadExperimentalClients(async () => ['codex'], {})
    expect(knownProviders()).toEqual(['claude', 'codex'])
    expect(adapterFor('codex').id).toBe('codex')
    expect(codex()).toMatchObject({ enabled: true, enabledAfterRestart: true })
    expect(checkClient('codex', { prePrompt: 'go' }, LIVE_CLIENT_CHECK_DEPS)).toEqual({
      ok: true,
      provider: 'codex'
    })
  })
})
