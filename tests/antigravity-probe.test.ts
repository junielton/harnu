/**
 * T545 E2: the probed Antigravity manifest and its version watch. A probe is keyed by the binary's
 * stamp (path, size, mtime): an unchanged binary runs no process at all, not even `--version`; a
 * binary replaced in place (P-13) is probed once more. A declared flag missing from the installed
 * help switches its capability off. Nothing here runs `agy`: every dep is a fake.
 */
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  ANTIGRAVITY_CLIENT_STATICS,
  ANTIGRAVITY_MANIFEST_DEFAULTS,
  createAntigravityAdapter
} from '../src/main/providers/antigravity/adapter'
import {
  applyAntigravityGates,
  createAntigravityProber,
  type AntigravityProbeDeps,
  type ProbeStore
} from '../src/main/providers/antigravity/probe'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

const TOP = readFileSync(join(__dirname, 'fixtures/antigravity/1.5.30/help.txt'), 'utf8')
/** A help that lists the flag 1.6.0 added. */
const TOP_SERVER = TOP.replace(
  /^( {2}--model .*)$/m,
  '$1\n  --no-server                     Run standalone'
)

function memoryStore(initial: string | null = null): ProbeStore & { text: string | null } {
  return {
    text: initial,
    async read() {
      return this.text
    },
    async write(t) {
      this.text = t
    }
  }
}

interface Fake {
  deps: AntigravityProbeDeps
  calls: string[]
  setStamp(s: string | null): void
  setVersion(v: string | null): void
  setHelp(h: string): void
  store: ReturnType<typeof memoryStore>
}

function fake(over: Partial<AntigravityProbeDeps> = {}): Fake {
  let stamp: string | null = '/u/.local/bin/agy|100|1'
  let version: string | null = '1.5.30'
  let help = TOP
  const calls: string[] = []
  const store = memoryStore()
  return {
    calls,
    store,
    setStamp: (s) => (stamp = s),
    setVersion: (v) => (version = v),
    setHelp: (h) => (help = h),
    deps: {
      resolveCommand: async () => '/u/.local/bin/agy',
      stamp: async () => stamp,
      readVersion: async () => {
        calls.push('--version')
        return version
      },
      runHelp: async (_bin, args) => {
        calls.push(args.join(' '))
        return help
      },
      store,
      now: () => new Date('2026-12-12T00:00:00Z'),
      ...over
    }
  }
}

describe('the manifest defaults (every gated capability off until its unit lands; E3 wired resume and launch)', () => {
  it('claims nothing that is not wired', () => {
    expect(ANTIGRAVITY_MANIFEST_DEFAULTS).toEqual({
      provider: 'antigravity',
      testedRange: { min: '1.5.30', max: '1.5.30' },
      withinTestedRange: true,
      mintsSessionId: false,
      resume: true,
      fork: false,
      transcriptTruth: false,
      usage: 'none',
      toolRestriction: 'none',
      toolRestrictionExact: false,
      toolCallGate: 'per-call', // E4 D-7, while Harnu's hook group is installed
      instructionInjection: 'none',
      mcpRegistration: 'none',
      headless: false,
      answersApprovals: true, // E4, while Harnu's hook group is installed
      externalSessions: 'none',
      receivesMessages: false,
      subagents: 'none',
      liveness: { firstEventMs: 10_000, countsFrom: 'first-prompt' },
      launch: {
        models: 'free-text',
        effort: true,
        postures: ['ask', 'accept-edits', 'auto', 'plan', 'bypass']
      },
      extensions: []
    })
  })

  it('names the client Antigravity CLI and declares no resume command yet', () => {
    expect(ANTIGRAVITY_CLIENT_STATICS.displayName).toBe('Antigravity CLI')
    expect(ANTIGRAVITY_CLIENT_STATICS.resumeCommand).toBeNull()
  })
})

describe('the gates', () => {
  it('switch resume, approvals, injection, effort and postures off', () => {
    const on = {
      ...ANTIGRAVITY_MANIFEST_DEFAULTS,
      resume: true,
      answersApprovals: true,
      toolCallGate: 'per-call' as const,
      instructionInjection: 'append' as const,
      launch: { models: 'free-text' as const, effort: true, postures: ['auto' as const] }
    }
    const off = applyAntigravityGates(on, [
      'resume',
      'answersApprovals',
      'toolCallGate',
      'instructionInjection',
      'launch.effort',
      'launch.postures'
    ])
    expect(off.resume).toBe(false)
    expect(off.answersApprovals).toBe(false)
    expect(off.toolCallGate).toBe('none')
    expect(off.instructionInjection).toBe('none')
    expect(off.launch).toEqual({ models: 'free-text', effort: false, postures: [] })
    // A new object: the defaults are untouched.
    expect(on.resume).toBe(true)
  })
})

describe('the probe', () => {
  it('reads the version and the help once, and reports the version', async () => {
    const f = fake()
    const m = await createAntigravityProber(f.deps).probe(ANTIGRAVITY_MANIFEST_DEFAULTS)
    expect(m.cliVersion).toBe('1.5.30')
    expect(m.withinTestedRange).toBe(true)
    expect(m.unchecked).toBeUndefined()
    expect(f.calls).toEqual(['--version', '--help'])
  })

  it('an unchanged binary runs no process on the next probe (one stat only)', async () => {
    const f = fake()
    const prober = createAntigravityProber(f.deps)
    await prober.probe(ANTIGRAVITY_MANIFEST_DEFAULTS)
    await prober.probe(ANTIGRAVITY_MANIFEST_DEFAULTS)
    expect(f.calls).toEqual(['--version', '--help'])
  })

  it('a later boot with the same binary reads the store and runs nothing', async () => {
    const f = fake()
    await createAntigravityProber(f.deps).probe(ANTIGRAVITY_MANIFEST_DEFAULTS)
    f.calls.length = 0
    const again = await createAntigravityProber(f.deps).probe(ANTIGRAVITY_MANIFEST_DEFAULTS)
    expect(f.calls).toEqual([])
    expect(again.cliVersion).toBe('1.5.30')
  })

  it('a binary replaced in place is probed once more, and its new version reported', async () => {
    const f = fake()
    const prober = createAntigravityProber(f.deps)
    await prober.probe(ANTIGRAVITY_MANIFEST_DEFAULTS)
    f.setStamp('/u/.local/bin/agy|120|2')
    f.setVersion('1.5.31')
    const m = await prober.probe(ANTIGRAVITY_MANIFEST_DEFAULTS)
    expect(m.cliVersion).toBe('1.5.31')
    expect(m.withinTestedRange).toBe(false)
    expect(f.calls).toEqual(['--version', '--help', '--version', '--help'])
    await prober.probe(ANTIGRAVITY_MANIFEST_DEFAULTS)
    expect(f.calls).toHaveLength(4)
  })

  it('a declared flag missing from the help switches its capability off', async () => {
    const f = fake()
    f.setHelp(TOP.replace(/^ {2}--effort .*$/m, ''))
    const on = {
      ...ANTIGRAVITY_MANIFEST_DEFAULTS,
      launch: { ...ANTIGRAVITY_MANIFEST_DEFAULTS.launch, effort: true }
    }
    const m = await createAntigravityProber(f.deps).probe(on)
    expect(m.launch.effort).toBe(false)
  })

  // One test per declared flag: each goes red when that flag's gate is dropped from the contract.
  // The manifest starts with every gated capability on, so the one that goes off is the flag's own,
  // and the others staying on shows that nothing else was switched off with it.
  const ALL_ON = {
    ...ANTIGRAVITY_MANIFEST_DEFAULTS,
    resume: true,
    answersApprovals: true,
    toolCallGate: 'per-call' as const,
    instructionInjection: 'append' as const,
    launch: {
      ...ANTIGRAVITY_MANIFEST_DEFAULTS.launch,
      effort: true,
      postures: ['auto' as const]
    }
  }
  it.each([
    ['--conversation', { resume: false }],
    ['--effort', { launch: { ...ALL_ON.launch, effort: false } }],
    ['--mode', { launch: { ...ALL_ON.launch, postures: [] } }],
    ['--dangerously-skip-permissions', { launch: { ...ALL_ON.launch, postures: [] } }]
  ])('without %s in the help, only its own capability goes off', async (flag, off) => {
    const f = fake()
    const line = new RegExp(`^ {2}${flag} .*$`, 'm')
    expect(TOP).toMatch(line)
    f.setHelp(TOP.replace(line, ''))
    const m = await createAntigravityProber(f.deps).probe(ALL_ON)
    expect(m.unchecked).toBeUndefined()
    expect({
      resume: m.resume,
      answersApprovals: m.answersApprovals,
      toolCallGate: m.toolCallGate,
      instructionInjection: m.instructionInjection,
      launch: m.launch
    }).toEqual({
      resume: true,
      answersApprovals: true,
      toolCallGate: 'per-call',
      instructionInjection: 'append',
      launch: ALL_ON.launch,
      ...off
    })
  })

  it('without --settings in the help, only the Ask posture goes away (T545 E7)', async () => {
    const f = fake()
    const line = /^ {2}--settings .*$/m
    expect(TOP).toMatch(line)
    f.setHelp(TOP.replace(line, ''))
    const m = await createAntigravityProber(f.deps).probe(ANTIGRAVITY_MANIFEST_DEFAULTS)
    expect(m.launch.postures).toEqual(['accept-edits', 'auto', 'plan', 'bypass'])
  })

  it('no agy: not-installed, and nothing runs', async () => {
    const f = fake({ resolveCommand: async () => null })
    const m = await createAntigravityProber(f.deps).probe(ANTIGRAVITY_MANIFEST_DEFAULTS)
    expect(m).toMatchObject({ cliVersion: null, unchecked: 'not-installed' })
    expect(f.calls).toEqual([])
  })

  it('a binary that vanished is not-installed', async () => {
    const f = fake()
    f.setStamp(null)
    const m = await createAntigravityProber(f.deps).probe(ANTIGRAVITY_MANIFEST_DEFAULTS)
    expect(m).toMatchObject({ cliVersion: null, unchecked: 'not-installed' })
  })

  it('an unreadable help is probe-failed, not every flag dropped, and is asked again', async () => {
    const f = fake()
    f.setHelp('garbage')
    const prober = createAntigravityProber(f.deps)
    const m = await prober.probe(ANTIGRAVITY_MANIFEST_DEFAULTS)
    expect(m).toMatchObject({ cliVersion: '1.5.30', unchecked: 'probe-failed' })
    expect(f.store.text).toBeNull()
    f.setHelp(TOP)
    const again = await prober.probe(ANTIGRAVITY_MANIFEST_DEFAULTS)
    expect(again.unchecked).toBeUndefined()
  })

  it('a version that cannot be read is probe-failed with no version', async () => {
    const f = fake()
    f.setVersion(null)
    const m = await createAntigravityProber(f.deps).probe(ANTIGRAVITY_MANIFEST_DEFAULTS)
    expect(m).toMatchObject({ cliVersion: null, unchecked: 'probe-failed' })
  })

  it("keeps the other providers' entries in the shared store", async () => {
    const f = fake()
    f.store.text = JSON.stringify({ copilot: { key: 'k', version: '1.0.124', missing: [] } })
    await createAntigravityProber(f.deps).probe(ANTIGRAVITY_MANIFEST_DEFAULTS)
    const doc = JSON.parse(f.store.text!)
    expect(Object.keys(doc).sort()).toEqual(['antigravity', 'copilot'])
    expect(doc.antigravity.version).toBe('1.5.30')
  })
})

describe('the detailed probe result (T545 E6)', () => {
  it('is empty when the help lists every declared item', async () => {
    const f = fake()
    f.setHelp(TOP_SERVER)
    const r = await createAntigravityProber(f.deps).probeDetailed(ANTIGRAVITY_MANIFEST_DEFAULTS)
    expect(r.missing).toEqual([])
    expect(r.manifest.cliVersion).toBe('1.5.30')
  })

  it('names --no-server on the 1.5.30 help, and switches nothing off for it', async () => {
    const f = fake()
    const prober = createAntigravityProber(f.deps)
    const r = await prober.probeDetailed(ANTIGRAVITY_MANIFEST_DEFAULTS)
    expect(r.missing).toEqual(['--no-server'])
    expect(r.manifest).toEqual({ ...ANTIGRAVITY_MANIFEST_DEFAULTS, cliVersion: '1.5.30' })
    // One probe serves both: no extra process.
    expect(await prober.probe(ANTIGRAVITY_MANIFEST_DEFAULTS)).toEqual(r.manifest)
    expect(f.calls).toEqual(['--version', '--help'])
  })

  it('is null when the probe failed', async () => {
    const f = fake()
    f.setVersion(null)
    const r = await createAntigravityProber(f.deps).probeDetailed(ANTIGRAVITY_MANIFEST_DEFAULTS)
    expect(r.missing).toBeNull()
  })

  it('is null when there is no agy', async () => {
    const f = fake({ resolveCommand: async () => null })
    const r = await createAntigravityProber(f.deps).probeDetailed(ANTIGRAVITY_MANIFEST_DEFAULTS)
    expect(r.missing).toBeNull()
  })
})

describe('the adapter', () => {
  it('probes through the prober; launches and resumes (E3, tests/antigravity-adapter.test.ts) but never forks', async () => {
    const f = fake()
    const adapter = createAntigravityAdapter({ prober: f.deps })
    expect(adapter.id).toBe('antigravity')
    expect((await adapter.probe()).cliVersion).toBe('1.5.30')
    expect(adapter.resume).toBeDefined()
    expect(adapter.fork).toBeUndefined()
  })
})
