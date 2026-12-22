/**
 * T545 E8: whether a launch carries Harnu's environment doc, through the real default deps. The answer
 * comes from a fresh probe: the manifest Harnu keeps is as old as the client's last launch, and the
 * operator may have switched Antigravity's hook group back on since.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  kept: 'none',
  fresh: 'append',
  probes: 0,
  failProbe: false,
  launched: [] as Array<{ instructions?: string }>
}))

vi.mock('electron', () => ({ app: { getPath: () => '' } }))
vi.mock('../src/main/experimental-clients', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isClientEnabled: () => true
}))
vi.mock('../src/main/adapter-registry', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  adapterExists: () => true,
  launchCatalogFor: () => null,
  clientInfos: () => [
    { provider: 'antigravity', manifest: { instructionInjection: h.kept } },
    { provider: 'copilot', manifest: { instructionInjection: 'none' } }
  ],
  probeManifest: async () => {
    h.probes++
    if (h.failProbe) throw new Error('probe failed')
    return { instructionInjection: h.fresh }
  },
  adapterFor: () => ({
    displayName: 'A client',
    launch: async (req: { instructions?: string }) => {
      h.launched.push(req)
      return { spec: { command: 'x', args: [], cwd: '/w', env: {}, secretEnv: [] } }
    }
  })
}))

import { resolveAgentLaunch } from '../src/main/agent-launch'

const DOC = 'the environment doc'
const launch = async (provider = 'antigravity'): Promise<string | undefined> => {
  await resolveAgentLaunch({
    provider,
    cwd: '/w',
    harnuSessionId: 'row-1',
    instructions: () => DOC
  })
  return h.launched.at(-1)!.instructions
}

beforeEach(() => {
  Object.assign(h, { kept: 'none', fresh: 'append', probes: 0, failProbe: false })
  h.launched.length = 0
})

describe('the environment doc through the default deps', () => {
  it('is passed when the client takes it now, whatever the kept manifest says', async () => {
    expect(await launch()).toBe(DOC)
    expect(h.probes).toBe(1)
  })

  it('is not passed when the client no longer takes it', async () => {
    h.kept = 'append'
    h.fresh = 'none'
    expect(await launch()).toBeUndefined()
  })

  it('is not passed when the probe fails: the launch still goes ahead', async () => {
    h.kept = 'append'
    h.failProbe = true
    expect(await launch()).toBeUndefined()
  })

  it('a client that declares no injection is not probed for it', async () => {
    expect(await launch('copilot')).toBeUndefined()
    expect(h.probes).toBe(0)
  })
})
