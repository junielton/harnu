/**
 * T545 D2, D-2: what the renderer learns about each client. `clientInfos()` reads only what is
 * cached: a disabled experimental client is described from its static defaults, and its adapter is
 * never built.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

const fakeCopilot = {
  id: 'copilot',
  displayName: 'Copilot CLI',
  probe: vi.fn(async () => ({ ...COPILOT_MANIFEST_DEFAULTS, cliVersion: '1.0.124' }))
}
vi.mock('../src/main/providers/copilot/adapter', async (orig) => {
  const real = await orig<typeof import('../src/main/providers/copilot/adapter')>()
  return { ...real, createCopilotAdapter: vi.fn(() => fakeCopilot) }
})

import {
  clientInfos,
  onClientsChanged,
  probeManifest,
  resetAdaptersForTests
} from '../src/main/adapter-registry'
import {
  COPILOT_MANIFEST_DEFAULTS,
  createCopilotAdapter
} from '../src/main/providers/copilot/adapter'
import {
  loadExperimentalClients,
  resetExperimentalClientsForTests
} from '../src/main/experimental-clients'

afterEach(() => {
  resetExperimentalClientsForTests()
  resetAdaptersForTests()
  vi.mocked(createCopilotAdapter).mockClear()
})

const info = (p: string) => clientInfos().find((c) => c.provider === p)

describe('clientInfos', () => {
  it('flag off: copilot is listed disabled, from its defaults, and no adapter is built', () => {
    const copilot = info('copilot')
    expect(copilot).toMatchObject({
      enabled: false,
      experimental: true,
      installed: null,
      cliVersion: null
    })
    expect(copilot?.manifest?.fork).toBe(false)
    expect(createCopilotAdapter).not.toHaveBeenCalled()
  })

  it('claude is enabled and described by its defaults before any probe', () => {
    expect(info('claude')).toMatchObject({ enabled: true, experimental: false, installed: null })
    expect(info('claude')?.manifest?.fork).toBe(true)
  })

  it('an enabled client not probed yet has no manifest, so its rows read all-off', async () => {
    await loadExperimentalClients(async () => ['copilot'], {})
    expect(info('copilot')).toMatchObject({ enabled: true, manifest: null, installed: null })
  })

  it('a probe fills the manifest and tells the listeners', async () => {
    await loadExperimentalClients(async () => ['copilot'], {})
    const heard = vi.fn()
    const off = onClientsChanged(heard)
    await probeManifest('copilot')
    off()
    expect(info('copilot')).toMatchObject({ installed: true, cliVersion: '1.0.124' })
    expect(info('copilot')?.manifest?.approvalInbox).toBeUndefined()
    expect(info('copilot')?.manifest?.answersApprovals).toBe(true)
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('names how to resume each client, with {id} for the native id', () => {
    expect(info('claude')?.resumeCommand).toBe('claude --resume {id}')
    expect(info('copilot')?.resumeCommand).toBe('copilot --resume {id}')
  })
})
