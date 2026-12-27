/**
 * T545 F4: Codex CLI in the adapter registry, hidden and off by default. `runFile` is a fake, so
 * nothing is ever spawned; the assertions say nothing was asked to be.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCodexAdapter, CODEX_MANIFEST_DEFAULTS } from '../src/main/providers/codex/adapter'
import {
  adapterExists,
  adapterFor,
  clientInfos,
  knownProviders,
  mintsSessionIdFor,
  resetAdaptersForTests
} from '../src/main/adapter-registry'
import { startAdapterRouter } from '../src/main/adapter-router'
import { runFile } from '../src/main/spawn-runner'
import type { LaunchRequest } from '../src/shared/agent-adapter'

const flag = vi.hoisted(() => ({ on: false }))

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
vi.mock('../src/main/providers/codex/adapter', async (original) => {
  const real = await original<typeof import('../src/main/providers/codex/adapter')>()
  return { ...real, createCodexAdapter: vi.fn(real.createCodexAdapter) }
})

beforeEach(() => {
  flag.on = false
  resetAdaptersForTests()
})

describe('Codex CLI in the registry', () => {
  it('with the flag off, no Codex adapter is built and nothing spawns', async () => {
    expect(knownProviders()).not.toContain('codex')
    expect(adapterExists('codex')).toBe(false)
    expect(() => adapterFor('codex')).toThrow(/No adapter for provider "codex"/)
    expect(clientInfos().map((c) => c.provider)).not.toContain('codex')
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
  })

  it('with the flag on, it is listed, ids are not minted and launch refuses', async () => {
    flag.on = true
    expect(knownProviders()).toContain('codex')
    expect(mintsSessionIdFor('codex')).toBe(false)
    const adapter = adapterFor('codex')
    expect(adapter.displayName).toBe('Codex CLI')
    await expect(adapter.launch({} as LaunchRequest)).rejects.toThrow(
      'Codex CLI sessions are not available yet.'
    )
  })

  it('the static defaults claim nothing F4 does not wire', () => {
    expect(CODEX_MANIFEST_DEFAULTS).toEqual({
      provider: 'codex',
      testedRange: { min: '0.180.0', max: '0.180.0' },
      withinTestedRange: true,
      mintsSessionId: false,
      resume: false,
      fork: false,
      transcriptTruth: false,
      usage: 'none',
      toolRestriction: 'none',
      toolRestrictionExact: false,
      toolCallGate: 'none',
      instructionInjection: 'none',
      mcpRegistration: 'none',
      headless: false,
      answersApprovals: false,
      externalSessions: 'none',
      receivesMessages: false,
      subagents: 'none',
      liveness: { firstEventMs: 10_000, countsFrom: 'launch' },
      launch: { models: 'free-text', effort: false, postures: [] },
      extensions: []
    })
  })
})
