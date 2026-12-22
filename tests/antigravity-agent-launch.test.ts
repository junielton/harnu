/**
 * T545 E3: the PTY host's door launches Antigravity through its real adapter. A new session goes the
 * returned-id path (no native id at spawn, E1); a resume names its conversation and binds at spawn;
 * a refusal from the adapter starts nothing; with the flag off no adapter is asked. Nothing runs
 * `agy`: the probe's deps are fakes over the 1.5.30 help.
 */
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  AgentLaunchError,
  resolveAgentLaunch,
  type AgentLaunchDeps
} from '../src/main/agent-launch'
import {
  ANTIGRAVITY_MANIFEST_DEFAULTS,
  ANTIGRAVITY_ROW_ENV,
  createAntigravityAdapter
} from '../src/main/providers/antigravity/adapter'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

const TOP = readFileSync(join(__dirname, 'fixtures/antigravity/1.5.30/help.txt'), 'utf8')
const ID = '72aa3264-24e6-4307-bceb-b559157e4bac'

function deps(enabled = true): AgentLaunchDeps & { asked: () => number } {
  let asked = 0
  let text: string | null = null
  const adapter = createAntigravityAdapter({
    prober: {
      resolveCommand: async () => '/u/.local/bin/agy',
      stamp: async (b) => `${b}|1|1`,
      readVersion: async () => '1.5.30',
      runHelp: async () => TOP,
      store: { read: async () => text, write: async (t) => void (text = t) }
    },
    log: () => {}
  })
  return {
    asked: () => asked,
    hasAdapter: (p) => p === 'antigravity',
    isClientEnabled: () => enabled,
    adapterFor: (() => {
      asked++
      return adapter
    }) as unknown as AgentLaunchDeps['adapterFor'],
    repoDisablesHooks: async () => false,
    warn: () => {},
    mintsSessionId: () => ANTIGRAVITY_MANIFEST_DEFAULTS.mintsSessionId
  }
}

describe('Antigravity through resolveAgentLaunch', () => {
  it('a new session starts under no native id, with the row id in its env', async () => {
    const r = await resolveAgentLaunch(
      { provider: 'antigravity', cwd: '/w', harnuSessionId: 'row-1', prompt: 'say hi' },
      deps()
    )
    expect(r.nativeId).toBeNull()
    expect(r.spec.command).toBe('/u/.local/bin/agy')
    expect(r.spec.args).toEqual(['--prompt-interactive=say hi'])
    expect(r.spec.env).toEqual({ [ANTIGRAVITY_ROW_ENV]: 'row-1' })
  })

  it('a resume names the conversation and returns it as the native id', async () => {
    const r = await resolveAgentLaunch(
      { provider: 'antigravity', cwd: '/w', harnuSessionId: 'row-2', resumeNativeId: ID },
      deps()
    )
    expect(r.nativeId).toBe(ID)
    expect(r.spec.args).toEqual([`--conversation=${ID}`])
  })

  it('a resume with a prompt is refused, not dropped', async () => {
    await expect(
      resolveAgentLaunch(
        {
          provider: 'antigravity',
          cwd: '/w',
          harnuSessionId: 'r',
          resumeNativeId: ID,
          prompt: 'go on'
        },
        deps()
      )
    ).rejects.toThrow(/^RESUME_PROMPT_UNSUPPORTED: /)
  })

  it('a posture the manifest does not list is refused', async () => {
    await expect(
      resolveAgentLaunch(
        { provider: 'antigravity', cwd: '/w', harnuSessionId: 'r', posture: 'read-only' },
        deps()
      )
    ).rejects.toThrow(/"read-only" posture/)
  })

  it('Ask launches with the one --settings argument E7-1 pins', async () => {
    const launch = await resolveAgentLaunch(
      { provider: 'antigravity', cwd: '/w', harnuSessionId: 'r', posture: 'ask' },
      deps()
    )
    expect(launch.spec.args).toEqual([
      '--settings={"agentMode":"","toolPermission":"request-review"}'
    ])
  })

  it('with the flag off, no adapter is asked', async () => {
    const d = deps(false)
    const err = await resolveAgentLaunch(
      { provider: 'antigravity', cwd: '/w', harnuSessionId: 'r', prompt: 'x' },
      d
    ).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AgentLaunchError)
    expect((err as AgentLaunchError).code).toBe('CLIENT_DISABLED')
    expect(d.asked()).toBe(0)
  })
})
