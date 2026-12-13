/**
 * T545 E3: the Antigravity adapter launches and resumes. Every launch probes first (one `stat` of the
 * binary; the help runs once per version) and refuses what the probed manifest does not list before
 * any spec is built. A new launch is the returned-id path (E1): no native id, the row id in the
 * spec's environment, and only `session.started` naming the row. A resume names the conversation and
 * binds at spawn. Nothing here runs `agy`: the probe's deps are fakes over the 1.5.30 help.
 */
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AdapterContext, AdapterEvent } from '../src/shared/agent-adapter'
import {
  ANTIGRAVITY_MANIFEST_DEFAULTS,
  ANTIGRAVITY_ROW_ENV,
  createAntigravityAdapter
} from '../src/main/providers/antigravity/adapter'
import type { AntigravityProbeDeps } from '../src/main/providers/antigravity/probe'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

const TOP = readFileSync(join(__dirname, 'fixtures/antigravity/1.5.30/help.txt'), 'utf8')
const BIN = '/u/.local/bin/agy'
const ID = '16c52828-cdf5-4d3b-a5a2-6135902006f7'

function setup(opts: { help?: string; bin?: string | null } = {}): {
  adapter: ReturnType<typeof createAntigravityAdapter>
  events: AdapterEvent[]
} {
  let text: string | null = null
  const prober: AntigravityProbeDeps = {
    resolveCommand: async () => (opts.bin === undefined ? BIN : opts.bin),
    stamp: async (b) => `${b}|100|1`,
    readVersion: async () => '1.5.30',
    runHelp: async () => opts.help ?? TOP,
    store: {
      read: async () => text,
      write: async (t) => {
        text = t
      }
    }
  }
  const adapter = createAntigravityAdapter({ prober, log: () => {} })
  const events: AdapterEvent[] = []
  const ctx = {
    emit: (e: AdapterEvent) => events.push(e),
    log: { info: () => {}, warn: () => {}, error: () => {} }
  } as unknown as AdapterContext
  void adapter.start(ctx)
  return { adapter, events }
}

const dropLine = (flag: string): string => TOP.replace(new RegExp(`^ {2}${flag} .*$`, 'm'), '')

describe('the manifest E3 turns on', () => {
  it('resumes, takes effort and lists four postures; still never mints', () => {
    expect(ANTIGRAVITY_MANIFEST_DEFAULTS.resume).toBe(true)
    expect(ANTIGRAVITY_MANIFEST_DEFAULTS.mintsSessionId).toBe(false)
    expect(ANTIGRAVITY_MANIFEST_DEFAULTS.launch).toEqual({
      models: 'free-text',
      effort: true,
      postures: ['accept-edits', 'auto', 'plan', 'bypass']
    })
  })
})

describe('a new session', () => {
  it('starts agy with the row id in its env, no native id, and announces the row only', async () => {
    const { adapter, events } = setup()
    const r = await adapter.launch({
      harnuSessionId: 'row-1',
      cwd: '/w',
      model: 'gemini-3',
      effort: 'high',
      posture: 'auto',
      prompt: 'say hi'
    })
    expect(r.nativeId).toBeUndefined()
    expect(r.spec).toEqual({
      command: BIN,
      args: ['--model=gemini-3', '--effort=high', '--mode=auto', '--prompt-interactive=say hi'],
      cwd: '/w',
      env: { [ANTIGRAVITY_ROW_ENV]: 'row-1' },
      secretEnv: []
    })
    expect(ANTIGRAVITY_ROW_ENV).toBe('HARNU_ANTIGRAVITY_ROW')
    expect(events.map((e) => e.type)).toEqual(['session.started'])
    expect(events[0]!.ref).toEqual({ harnuSessionId: 'row-1' })
  })

  it('refuses a first prompt over the budget, and announces nothing', async () => {
    const { adapter, events } = setup()
    await expect(
      adapter.launch({ harnuSessionId: 'r', cwd: '/w', prompt: 'x'.repeat(24_001) })
    ).rejects.toThrow(/^PROMPT_TOO_LARGE: /)
    expect(events).toEqual([])
  })
})

describe('a resume', () => {
  it('names the conversation and binds the row at spawn', async () => {
    const { adapter, events } = setup()
    const r = await adapter.resume!({ harnuSessionId: 'row-2', cwd: '/w', nativeId: ID })
    expect(r.nativeId).toBe(ID)
    expect(r.spec.args).toEqual([`--conversation=${ID}`])
    expect(r.spec.env).toEqual({ [ANTIGRAVITY_ROW_ENV]: 'row-2' })
    expect(events.map((e) => e.type)).toEqual(['session.started', 'identity.bound'])
    expect(events[1]).toMatchObject({ harnuSessionId: 'row-2', nativeId: ID })
  })

  it('refuses a prompt before anything starts', async () => {
    const { adapter, events } = setup()
    await expect(
      adapter.resume!({ harnuSessionId: 'r', cwd: '/w', nativeId: ID, prompt: 'go on' })
    ).rejects.toThrow(/^RESUME_PROMPT_UNSUPPORTED: /)
    expect(events).toEqual([])
  })

  it('is refused when the installed help no longer lists --conversation', async () => {
    const { adapter, events } = setup({ help: dropLine('--conversation') })
    await expect(adapter.resume!({ harnuSessionId: 'r', cwd: '/w', nativeId: ID })).rejects.toThrow(
      /cannot resume/
    )
    expect(events).toEqual([])
  })
})

describe('refused before anything starts', () => {
  it('a posture the manifest does not list (ask waits for E4)', async () => {
    const { adapter, events } = setup()
    await expect(
      adapter.launch({ harnuSessionId: 'r', cwd: '/w', posture: 'ask' })
    ).rejects.toThrow(/"ask" posture/)
    expect(events).toEqual([])
  })

  it('every posture once the installed help drops --mode', async () => {
    const { adapter, events } = setup({ help: dropLine('--mode') })
    await expect(
      adapter.launch({ harnuSessionId: 'r', cwd: '/w', posture: 'plan' })
    ).rejects.toThrow(/"plan" posture/)
    expect(events).toEqual([])
    // With no posture asked, the launch still goes ahead.
    await expect(adapter.launch({ harnuSessionId: 'r', cwd: '/w' })).resolves.toBeDefined()
  })

  it('an effort once the installed help drops --effort', async () => {
    const { adapter, events } = setup({ help: dropLine('--effort') })
    await expect(
      adapter.launch({ harnuSessionId: 'r', cwd: '/w', effort: 'high' })
    ).rejects.toThrow(/takes no effort/)
    expect(events).toEqual([])
  })

  it('agy not installed', async () => {
    const { adapter, events } = setup({ bin: null })
    await expect(adapter.launch({ harnuSessionId: 'r', cwd: '/w' })).rejects.toThrow(
      /not installed/
    )
    expect(events).toEqual([])
  })
})
