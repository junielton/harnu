/**
 * T545 D1: an experimental client's adapter exists only while the `experimentalClients` flag
 * names it. With the flag off the registry behaves exactly as before D1: Claude only.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

import { adapterFor, knownProviders, resetAdaptersForTests } from '../src/main/adapter-registry'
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
