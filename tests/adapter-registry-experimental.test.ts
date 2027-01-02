/**
 * T545 D1: an experimental client's adapter exists only while the `experimentalClients` flag
 * names it. With the flag off the registry behaves exactly as before D1: Claude only.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  version: vi.fn(async (): Promise<string | null> => '1.6.1'),
  make: vi.fn()
}))
vi.mock('electron', () => ({ app: { getPath: () => '' } }))
// The real install check would run the operator's `agy`.
vi.mock('../src/main/providers/antigravity/cli', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveAntigravityVersion: () => h.version()
}))
vi.mock('../src/main/providers/antigravity/adapter', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/main/providers/antigravity/adapter')>()
  h.make.mockImplementation(real.createAntigravityAdapter)
  return { ...real, createAntigravityAdapter: h.make }
})

import {
  adapterExists,
  adapterFor,
  clientInfos,
  knownProviders,
  onClientsChanged,
  probeClientInstalled,
  recordManifest,
  registerFactoryForTests,
  resetAdaptersForTests
} from '../src/main/adapter-registry'
import { startAdapterRouter } from '../src/main/adapter-router'
import type { AdapterContext, AgentAdapter } from '../src/shared/agent-adapter'
import {
  loadExperimentalClients,
  resetExperimentalClientsForTests
} from '../src/main/experimental-clients'

afterEach(() => {
  resetExperimentalClientsForTests()
  resetAdaptersForTests()
})

describe('the adapter registry and the experimental-clients flag', () => {
  it('flag off: only claude is known, and copilot has no adapter', () => {
    expect(knownProviders()).toEqual(['claude'])
    expect(() => adapterFor('copilot')).toThrow(/No adapter for provider "copilot"/)
  })

  it('flag on: copilot is known and has its adapter', async () => {
    await loadExperimentalClients(async () => ['copilot'], {})
    expect(knownProviders()).toEqual(['claude', 'copilot'])
    expect(adapterFor('copilot').id).toBe('copilot')
  })

  it('a flag naming a client Harnu has no adapter for adds nothing', async () => {
    await loadExperimentalClients(async () => ['nobody'], {})
    expect(knownProviders()).toEqual(['claude'])
  })
})

/**
 * T545 E7: Antigravity is listed while off, like Copilot (D4). Its row and switch show, but no
 * adapter is built, so nothing reads or writes `~/.gemini`, and a launch is refused.
 */
describe('antigravity behind the flag (listed while off)', () => {
  const antigravity = () => clientInfos().find((c) => c.provider === 'antigravity')!

  it('flag off: a row and its switch, but no adapter and not a known provider', () => {
    expect(clientInfos().map((c) => c.provider)).toEqual([
      'claude',
      'copilot',
      'antigravity',
      'codex'
    ])
    expect(antigravity()).toMatchObject({ experimental: true, enabled: false, hookFile: null })
    // Listed, so a launch gets past "no adapter" and is refused as CLIENT_DISABLED.
    expect(adapterExists('antigravity')).toBe(true)
    expect(knownProviders()).not.toContain('antigravity')
    expect(() => adapterFor('antigravity')).toThrow(/No adapter for provider "antigravity"/)
  })

  it('flag off: the install check runs the version check only, and builds no adapter', async () => {
    h.make.mockClear()
    h.version.mockClear()
    await probeClientInstalled('antigravity')
    expect(h.version).toHaveBeenCalledTimes(1)
    expect(h.make).not.toHaveBeenCalled()
    expect(antigravity()).toMatchObject({ installed: true, cliVersion: '1.6.1', hookFile: null })
  })

  it('flag off with no agy: not installed', async () => {
    h.version.mockResolvedValueOnce(null)
    await probeClientInstalled('antigravity')
    expect(antigravity()).toMatchObject({ installed: false, cliVersion: null })
  })

  it('flag off: copilot keeps the default and is still listed, disabled (D4 unchanged)', () => {
    const copilot = clientInfos().find((c) => c.provider === 'copilot')
    expect(copilot).toMatchObject({ experimental: true, enabled: false })
    expect(adapterExists('copilot')).toBe(true)
  })

  it('flag on: antigravity is known, listed and has its adapter', async () => {
    await loadExperimentalClients(async () => ['antigravity'], {})
    expect(knownProviders()).toEqual(['claude', 'antigravity'])
    expect(adapterExists('antigravity')).toBe(true)
    expect(adapterFor('antigravity').id).toBe('antigravity')
    expect(antigravity()).toMatchObject({
      displayName: 'Antigravity CLI',
      experimental: true,
      enabled: true,
      // Not probed yet: all-off until its probe lands (D2).
      manifest: null,
      // Not started yet, so the hooks file has not been read.
      hookFile: null
    })
  })

  it('the environment variable alone turns it on', async () => {
    await loadExperimentalClients(async () => undefined, {
      HARNU_EXPERIMENTAL_CLIENTS: 'antigravity'
    })
    expect(knownProviders()).toContain('antigravity')
  })
})

/** T545 E6: an adapter tells the host its manifest changed, and the host records it at once. */
describe('recordManifest', () => {
  it('is what clientInfos reports, synchronously, and tells the listeners once per change', async () => {
    await loadExperimentalClients(async () => ['copilot'], {})
    const listener = vi.fn()
    const off = onClientsChanged(listener)
    const manifest = {
      ...(await import('../src/main/providers/copilot/adapter')).COPILOT_MANIFEST_DEFAULTS,
      cliVersion: '9.9.9'
    }

    recordManifest('copilot', manifest)
    expect(clientInfos().find((c) => c.provider === 'copilot')?.manifest).toEqual(manifest)
    expect(listener).toHaveBeenCalledTimes(1)

    recordManifest('copilot', structuredClone(manifest))
    expect(listener).toHaveBeenCalledTimes(1)
    off()
  })
})

describe('a file the client writes outside Harnu (T545 E7)', () => {
  const HOOK_FILE = { path: '~/hooks.json', state: 'installed' as const }

  it('carries what a started adapter reports, and nothing for one never built', async () => {
    let ctx: AdapterContext | null = null
    const fake = {
      id: 'fake',
      start: async (c: AdapterContext) => {
        ctx = c
      },
      probe: async () => ({ liveness: { firstEventMs: 1 } }),
      hookFile: () => HOOK_FILE
    } as unknown as AgentAdapter
    const remove = registerFactoryForTests('fake', {
      make: () => fake,
      defaults: { liveness: { firstEventMs: 1, countsFrom: 'launch' } } as never
    })
    try {
      const row = () => clientInfos().find((c) => c.provider === 'fake')!
      expect(row().hookFile).toBeNull()
      await startAdapterRouter(['fake'], {} as never)
      expect(row().hookFile).toEqual(HOOK_FILE)

      // The adapter says its row changed, and the listeners hear it.
      const heard = vi.fn()
      const off = onClientsChanged(heard)
      ;(ctx as unknown as AdapterContext).clientChanged!()
      expect(heard).toHaveBeenCalledTimes(1)
      off()
    } finally {
      remove()
    }
  })
})

// T545 E10 (D-13): Antigravity's Windows code has not run on a Windows machine.
describe('a platform Harnu has not checked a client on', () => {
  const unverifiedOn = (platform: NodeJS.Platform): Record<string, boolean> => {
    const spy = vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
    try {
      return Object.fromEntries(clientInfos().map((c) => [c.provider, c.unverifiedHere]))
    } finally {
      spy.mockRestore()
    }
  }

  it('is Windows, for Antigravity only', () => {
    expect(unverifiedOn('win32')).toEqual({
      claude: false,
      copilot: false,
      antigravity: true,
      codex: false
    })
  })

  it('is neither macOS nor Linux', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      expect(unverifiedOn(platform)).toEqual({
        claude: false,
        copilot: false,
        antigravity: false,
        codex: false
      })
    }
  })
})
