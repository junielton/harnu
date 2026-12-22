/**
 * T545 D7: whether an agent's session gets the message tool is read from the probed manifest. Before
 * the boot-time warm probe has run there is none, so the launch probes once instead of reading false
 * and leaving the session unreachable for its whole life (found in the live check).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  kept: null as { receivesMessages?: boolean; instructionInjection?: string } | null,
  probed: { receivesMessages: true } as {
    receivesMessages?: boolean
    instructionInjection?: string
  },
  probes: 0,
  failProbe: false
}))

vi.mock('../src/main/adapter-registry', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  clientInfos: () => [{ provider: 'copilot', manifest: h.kept }],
  probeManifest: async () => {
    h.probes++
    if (h.failProbe) throw new Error('probe failed')
    return h.probed
  }
}))

import { manifestInjectsInstructions, manifestReceivesMessages } from '../src/main/agent-launch'

beforeEach(() => {
  h.kept = null
  h.probed = { receivesMessages: true }
  h.probes = 0
  h.failProbe = false
})

describe('manifestReceivesMessages', () => {
  it('reads the kept manifest without probing', async () => {
    h.kept = { receivesMessages: true }
    expect(await manifestReceivesMessages('copilot')).toBe(true)
    expect(h.probes).toBe(0)
  })

  it('a kept manifest that says false is believed', async () => {
    h.kept = { receivesMessages: false }
    expect(await manifestReceivesMessages('copilot')).toBe(false)
    expect(h.probes).toBe(0)
  })

  it('no manifest kept yet (Harnu just started): probes once and uses the result', async () => {
    expect(await manifestReceivesMessages('copilot')).toBe(true)
    expect(h.probes).toBe(1)
  })

  it('a probe that fails answers false, never throws', async () => {
    h.failProbe = true
    expect(await manifestReceivesMessages('copilot')).toBe(false)
  })
})

// T545 E8: the same read decides whether a launch gets Harnu's environment doc.
describe('manifestInjectsInstructions', () => {
  it("is true only for 'append'", async () => {
    for (const [value, expected] of [
      ['append', true],
      ['replace', false],
      ['none', false]
    ] as const) {
      h.kept = { instructionInjection: value }
      expect(await manifestInjectsInstructions('copilot')).toBe(expected)
    }
    expect(h.probes).toBe(0)
  })

  it('no manifest kept yet: probes once and uses the result', async () => {
    h.probed = { instructionInjection: 'append' }
    expect(await manifestInjectsInstructions('copilot')).toBe(true)
    expect(h.probes).toBe(1)
  })

  it('a probe that fails answers false, never throws', async () => {
    h.failProbe = true
    expect(await manifestInjectsInstructions('copilot')).toBe(false)
  })
})
