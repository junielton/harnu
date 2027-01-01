/**
 * T545 F8: a saved posture counts from the first moment Harnu runs. Which postures a client takes is
 * known only once it was probed, some seconds after the window opens: a session started before that waits
 * for the probe, and one whose probe fails is refused. It never starts with the choice left out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  saved: {} as Record<string, unknown>,
  probes: [] as string[],
  answer: null as null | (() => Promise<unknown>)
}))
vi.mock('electron', () => ({ app: { getPath: () => '/ud', getVersion: () => '9.9.9' } }))
vi.mock('../src/main/claude-config', async (original) => ({
  ...(await original<object>()),
  resolveClientLaunchConfig: async (_p: string, _c: unknown, _cwd: string, once: unknown) => ({
    ...h.saved,
    ...((once as object | undefined) ?? {})
  })
}))

import type { AgentAdapter, CapabilityManifest, LaunchRequest } from '../src/shared/agent-adapter'
import { registerFactoryForTests } from '../src/main/adapter-registry'
import { resolveAgentLaunch } from '../src/main/agent-launch'
import {
  loadExperimentalClients,
  resetExperimentalClientsForTests
} from '../src/main/experimental-clients'
import { ANTIGRAVITY_LAUNCH_CATALOG } from '../src/main/providers/antigravity/launch-catalog'
import { ANTIGRAVITY_MANIFEST_DEFAULTS } from '../src/main/providers/antigravity/adapter'
import { CODEX_LAUNCH_CATALOG } from '../src/main/providers/codex/launch-catalog'
import { CODEX_MANIFEST_DEFAULTS } from '../src/main/providers/codex/adapter'
import { COPILOT_LAUNCH_CATALOG } from '../src/main/providers/copilot/launch-catalog'
import { COPILOT_MANIFEST_DEFAULTS } from '../src/main/providers/copilot/adapter'

const CLIENTS = [
  ['codex', 'Codex CLI', CODEX_MANIFEST_DEFAULTS, CODEX_LAUNCH_CATALOG, 'read-only'],
  ['copilot', 'Copilot CLI', COPILOT_MANIFEST_DEFAULTS, COPILOT_LAUNCH_CATALOG, 'plan'],
  [
    'antigravity',
    'Antigravity CLI',
    ANTIGRAVITY_MANIFEST_DEFAULTS,
    ANTIGRAVITY_LAUNCH_CATALOG,
    'plan'
  ]
] as const

let launched: LaunchRequest[]
const undo: Array<() => void> = []

beforeEach(async () => {
  launched = []
  h.saved = {}
  h.probes = []
  h.answer = null
  await loadExperimentalClients(async () => CLIENTS.map(([id]) => id), {})
  for (const [id, displayName, defaults, launch] of CLIENTS) {
    const manifest = { ...defaults, cliVersion: '1.0.0' } as CapabilityManifest
    const adapter = {
      id,
      displayName,
      probe: () => (h.probes.push(id), h.answer ? h.answer() : Promise.resolve(manifest)),
      start: async () => {},
      dispose: async () => {},
      release: async () => {},
      launch: async (req: LaunchRequest) => {
        launched.push(req)
        return {
          nativeId: 'n',
          spec: { command: 'c', args: [], cwd: '/w', env: {}, secretEnv: [] }
        }
      }
    } as unknown as AgentAdapter
    undo.push(
      registerFactoryForTests(id, {
        make: () => adapter,
        defaults,
        statics: {
          displayName,
          installCommand: null,
          resumeCommand: null,
          settings: { launch, config: null }
        } as never
      })
    )
  }
})
afterEach(() => {
  for (const u of undo.splice(0).reverse()) u()
  resetExperimentalClientsForTests()
})

const go = (provider: string, options?: unknown): Promise<unknown> =>
  resolveAgentLaunch({ provider, cwd: '/w', harnuSessionId: 'row', options })

describe.each(CLIENTS)('a new %s session right after Harnu opened', (id, name, _d, _c, posture) => {
  it('waits for the probe and has the saved posture', async () => {
    h.saved = { posture }
    await go(id)
    expect(launched[0].posture).toBe(posture)
  })

  it('so has one chosen in the New session dialog', async () => {
    await go(id, { posture })
    expect(launched[0].posture).toBe(posture)
  })

  it('is refused when the probe fails: the choice is never left out in silence', async () => {
    h.saved = { posture }
    h.answer = () => Promise.reject(new Error('it hangs'))
    await expect(go(id)).rejects.toThrow(
      `Harnu could not find out what ${name} can do, so it did not start the session without the posture you chose. Try again.`
    )
    expect(launched).toEqual([])
  })

  it('with nothing saved that depends on it, a failed probe stops nothing', async () => {
    h.answer = () => Promise.reject(new Error('it hangs'))
    await go(id)
    expect(launched).toHaveLength(1)
  })
})
