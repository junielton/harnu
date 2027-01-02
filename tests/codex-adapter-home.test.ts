/**
 * T545 F4: the adapter's own wiring of the probe home. The CLI module is a fake, so nothing runs
 * Codex; what is checked is which home the adapter hands to every run.
 */
import { describe, expect, it, vi } from 'vitest'
import { createCodexAdapter } from '../src/main/providers/codex/adapter'
import { runCodex } from '../src/main/providers/codex/cli'

vi.mock('electron', () => ({ app: { getPath: () => '/ud' } }))
vi.mock('../src/main/providers/probe-store', () => ({
  providerProbeStore: { read: async () => null, write: async () => {} }
}))
vi.mock('../src/main/providers/codex/cli', () => ({
  resolveCodexPath: async () => '/b/codex',
  codexBinaryStamp: async () => '/b/codex|1|1',
  runCodex: vi.fn(async (_bin: string, args: string[]) =>
    args[0] === '--version' ? 'codex-cli 0.180.0\n' : 'Options:\n      --version\n'
  )
}))

describe('the Codex adapter and the operator’s ~/.codex', () => {
  it('hands every probe run a home inside Harnu’s own data', async () => {
    await createCodexAdapter({ log: () => {} }).probe()
    const calls = vi.mocked(runCodex).mock.calls
    expect(calls.map((c) => c[1].join(' '))).toEqual([
      '--version',
      '--help',
      'app-server --help',
      'exec --help',
      'resume --help'
    ])
    for (const [, , probeHome] of calls) {
      expect(probeHome).toEqual({
        codexHome: '/ud/codex/probe-home',
        home: '/ud/codex/probe-home/home'
      })
    }
  })
})
