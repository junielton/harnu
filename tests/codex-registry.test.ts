/**
 * T545 F4, F7: Codex CLI in the adapter registry: off by default, and listed while off like Copilot.
 * `runFile` is a fake, so nothing is ever spawned; the assertions say what was asked to be.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCodexAdapter, CODEX_MANIFEST_DEFAULTS } from '../src/main/providers/codex/adapter'
import {
  adapterExists,
  adapterFor,
  clientInfos,
  knownProviders,
  mintsSessionIdFor,
  probeClientInstalled,
  resetAdaptersForTests
} from '../src/main/adapter-registry'
import { startAdapterRouter } from '../src/main/adapter-router'
import { runFile } from '../src/main/spawn-runner'

const flag = vi.hoisted(() => ({ on: false }))
const cli = vi.hoisted(() => ({
  path: '/bin/codex' as string | null,
  run: vi.fn(async (..._: unknown[]) => 'codex-cli 0.180.0\n')
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/ud' },
  ipcMain: { handle: () => {}, on: () => {} }
}))
vi.mock('../src/main/experimental-clients', async (original) => ({
  ...(await original<typeof import('../src/main/experimental-clients')>()),
  isClientEnabled: (id: string) => id === 'codex' && flag.on
}))
vi.mock('../src/main/spawn-runner', async (original) => ({
  ...(await original<typeof import('../src/main/spawn-runner')>()),
  runFile: vi.fn(async () => ({ stdout: '', stderr: '' }))
}))
vi.mock('../src/main/providers/codex/cli', async (original) => ({
  ...(await original<typeof import('../src/main/providers/codex/cli')>()),
  resolveCodexPath: async () => cli.path,
  runCodex: cli.run
}))
vi.mock('../src/main/providers/codex/adapter', async (original) => {
  const real = await original<typeof import('../src/main/providers/codex/adapter')>()
  return { ...real, createCodexAdapter: vi.fn(real.createCodexAdapter) }
})

beforeEach(() => {
  flag.on = false
  cli.path = '/bin/codex'
  cli.run.mockClear()
  vi.mocked(createCodexAdapter).mockClear()
  resetAdaptersForTests()
})

describe('Codex CLI in the registry', () => {
  it('with the flag off, no Codex adapter is built and nothing spawns', async () => {
    expect(knownProviders()).not.toContain('codex')
    expect(() => adapterFor('codex')).toThrow(/No adapter for provider "codex"/)
    clientInfos()
    // What boot does: the router starts every known provider's adapter.
    await startAdapterRouter(knownProviders(), {
      dataDir: '/ud',
      log: { info: () => {}, warn: () => {}, error: () => {} },
      runFile: async () => ({ stdout: '', stderr: '' })
    })
    expect(createCodexAdapter).not.toHaveBeenCalled()
    const codexRuns = vi
      .mocked(runFile)
      .mock.calls.filter((c) => JSON.stringify(c).includes('codex'))
    expect(codexRuns).toEqual([])
    expect(cli.run).not.toHaveBeenCalled()
  })

  it('with the flag off, it has its row and its switch, like Copilot', () => {
    const row = (id: string) => clientInfos().find((c) => c.provider === id)
    expect(row('codex')).toMatchObject({
      displayName: 'Codex CLI',
      installCommand: 'npm install -g @openai/codex',
      experimental: true,
      enabled: false,
      installed: null
    })
    expect(row('copilot')).toMatchObject({ experimental: true, enabled: false, installed: null })
    // Listed, so a start gets past "no such client" and is refused as CLIENT_DISABLED.
    expect(adapterExists('codex')).toBe(true)
  })

  it('with the flag off, the install check asks its version in Harnu’s own home, and no more', async () => {
    await probeClientInstalled('codex')
    expect(cli.run.mock.calls).toEqual([
      [
        '/bin/codex',
        ['--version'],
        { codexHome: '/ud/codex/probe-home', home: '/ud/codex/probe-home/home' }
      ]
    ])
    expect(createCodexAdapter).not.toHaveBeenCalled()
    const row = clientInfos().find((c) => c.provider === 'codex')
    expect(row).toMatchObject({ installed: true, cliVersion: '0.180.0', enabled: false })
  })

  it('with the flag off and no Codex, it reads as not installed', async () => {
    cli.path = null
    await probeClientInstalled('codex')
    expect(cli.run).not.toHaveBeenCalled()
    expect(clientInfos().find((c) => c.provider === 'codex')).toMatchObject({ installed: false })
  })

  it('with the flag on, it is listed, and ids are not minted', () => {
    flag.on = true
    expect(knownProviders()).toContain('codex')
    expect(mintsSessionIdFor('codex')).toBe(false)
    expect(adapterFor('codex').displayName).toBe('Codex CLI')
  })

  it('the static defaults claim what F5 wires so far, and nothing else', () => {
    expect(CODEX_MANIFEST_DEFAULTS).toEqual({
      provider: 'codex',
      testedRange: { min: '0.180.0', max: '0.180.0' },
      withinTestedRange: true,
      mintsSessionId: false,
      resume: true,
      fork: true,
      transcriptTruth: false,
      usage: 'live',
      toolRestriction: 'sandbox',
      toolRestrictionExact: false,
      toolCallGate: 'none',
      instructionInjection: 'append',
      mcpRegistration: 'launch',
      headless: true,
      answersApprovals: true,
      externalSessions: 'all',
      receivesMessages: false,
      subagents: 'none',
      liveness: { firstEventMs: 5_000, countsFrom: 'launch' },
      launch: { models: 'free-text', effort: true, postures: ['ask', 'read-only', 'bypass'] },
      extensions: []
    })
  })
})
