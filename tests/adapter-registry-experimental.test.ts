/**
 * T545 D1: an experimental client's adapter exists only while the `experimentalClients` flag
 * names it. With the flag off the registry behaves exactly as before D1: Claude only.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

import {
  adapterExists,
  adapterFor,
  clientInfos,
  knownProviders,
  onClientsChanged,
  probeClientInstalled,
  recordManifest,
  resetAdaptersForTests
} from '../src/main/adapter-registry'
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
    await loadExperimentalClients(async () => ['codex'], {})
    expect(knownProviders()).toEqual(['claude'])
  })
})

/**
 * T545 E2: Antigravity is hidden while off (`listedWhenOff: false`). With the flag off Harnu behaves
 * byte for byte as before E2: no row in Settings → Clients, no adapter, no version check, and a
 * provider id that reads as unknown. Copilot keeps the default and stays listed while off (D4).
 */
describe('antigravity behind the flag (hidden while off)', () => {
  it('flag off: no adapter, unknown to every reader, and no row', async () => {
    expect(knownProviders()).not.toContain('antigravity')
    expect(adapterExists('antigravity')).toBe(false)
    expect(() => adapterFor('antigravity')).toThrow(/No adapter for provider "antigravity"/)
    expect(clientInfos().map((c) => c.provider)).toEqual(['claude', 'copilot'])
    // The on-demand install check does nothing: no stat, no process, no row.
    await probeClientInstalled('antigravity')
    expect(clientInfos().map((c) => c.provider)).toEqual(['claude', 'copilot'])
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
    const row = clientInfos().find((c) => c.provider === 'antigravity')
    expect(row).toMatchObject({
      displayName: 'Antigravity CLI',
      experimental: true,
      enabled: true,
      // Not probed yet: all-off until its probe lands (D2).
      manifest: null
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
