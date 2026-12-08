import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  adapterFor,
  MANIFEST_WARM_DELAY_MS,
  warmProviderManifests
} from '../src/main/adapter-registry'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import {
  applyGates,
  contractFingerprint,
  createClaudeProber,
  gatesOff,
  withinRange,
  type ClaudeProbeDeps,
  type ProbeStore
} from '../src/main/providers/claude/probe'
import { CLAUDE_MANIFEST_DEFAULTS, createClaudeAdapter } from '../src/main/providers/claude/adapter'
import { createJsonFileStore } from '../src/main/providers/probe-store'
import { parseClaudeVersion, type ClaudeVersion } from '../src/main/claude-cli-version'
import type { ClaudeSurface } from '../src/main/providers/claude/contract/surface'
import { claudeSurfaceSnapshot, helpRunnerFor } from './helpers/claude-help'
import { mkRealTmpAsync } from './helpers/tmp'

/**
 * The probed manifest (T545 C7, ADR-0028 §9 and §10): the defaults minus what the installed CLI
 * no longer lists, probed once per CLI binary and version and kept between boots.
 */

const BIN = '/usr/local/bin/claude'
const snapshot = claudeSurfaceSnapshot()

function v(s: string): ClaudeVersion {
  return parseClaudeVersion(s)!
}

function memoryStore(
  initial: string | null = null
): ProbeStore & { text: string | null; writes: number } {
  const store = {
    text: initial,
    writes: 0,
    async read() {
      return store.text
    },
    async write(text: string) {
      store.writes++
      store.text = text
    }
  }
  return store
}

function deps(
  over: Partial<ClaudeProbeDeps> & { surface?: ClaudeSurface } = {}
): ClaudeProbeDeps & {
  calls: string[][]
} {
  const runner = helpRunnerFor(over.surface ?? snapshot)
  const calls: string[][] = []
  return {
    calls,
    resolveCommand: async () => BIN,
    resolveVersion: async () => v(snapshot.version),
    store: memoryStore(),
    now: () => new Date('2026-12-06T12:00:00Z'),
    ...over,
    runHelp:
      over.runHelp ??
      (async (bin, args) => {
        calls.push(args)
        return runner(bin, args)
      })
  }
}

function without(edit: (s: ClaudeSurface) => void): ClaudeSurface {
  const s = structuredClone(snapshot)
  edit(s)
  return s
}

describe('the probe against the tested version', () => {
  it('keeps every default, sets the version and is inside the tested range', async () => {
    const d = deps()
    const m = await createClaudeProber(d).probe(CLAUDE_MANIFEST_DEFAULTS)
    expect(m).toEqual({
      ...CLAUDE_MANIFEST_DEFAULTS,
      cliVersion: '2.1.337',
      withinTestedRange: true
    })
    expect(d.calls).toEqual([['--help'], ['plugin', '--help']])
  })

  it('a version outside the tested range is flagged, capabilities kept', async () => {
    for (const ver of ['2.1.292', '2.2.0', '2.1.337-beta.1']) {
      const m = await createClaudeProber(deps({ resolveVersion: async () => v(ver) })).probe(
        CLAUDE_MANIFEST_DEFAULTS
      )
      expect(m.withinTestedRange, ver).toBe(false)
      expect(m.cliVersion).toBe(ver)
      expect(m.fork).toBe(true)
    }
  })

  it('no CLI installed: cliVersion null, nothing run', async () => {
    const d = deps({ resolveVersion: async () => null, resolveCommand: async () => null })
    const m = await createClaudeProber(d).probe(CLAUDE_MANIFEST_DEFAULTS)
    expect(m).toEqual({ ...CLAUDE_MANIFEST_DEFAULTS, cliVersion: null })
    expect(d.calls).toEqual([])
  })

  it('a version but no binary: the defaults, nothing run', async () => {
    const d = deps({ resolveCommand: async () => null })
    const m = await createClaudeProber(d).probe(CLAUDE_MANIFEST_DEFAULTS)
    expect(m).toEqual({ ...CLAUDE_MANIFEST_DEFAULTS, cliVersion: '2.1.337' })
    expect(d.calls).toEqual([])
  })
})

describe('the probe turns off what the CLI no longer lists', () => {
  it('no --fork-session: fork off, resume kept', async () => {
    const surface = without((s) => (s.options = s.options.filter((o) => o !== '--fork-session')))
    const lines: string[] = []
    const m = await createClaudeProber(deps({ surface, log: (l) => lines.push(l) })).probe(
      CLAUDE_MANIFEST_DEFAULTS
    )
    expect(m).toEqual({ ...CLAUDE_MANIFEST_DEFAULTS, cliVersion: '2.1.337', fork: false })
    expect(lines.join('\n')).toContain('--fork-session')
  })

  it('no `plugin test`: the companion mod goes, the other extensions stay', async () => {
    const surface = without(
      (s) => (s.commands.plugin = s.commands.plugin.filter((c) => c !== 'test'))
    )
    const m = await createClaudeProber(deps({ surface })).probe(CLAUDE_MANIFEST_DEFAULTS)
    expect(m.extensions).toEqual(['bundled-skills', 'mods-audit', 'status-line'])
  })

  it('no --tools, --append-system-prompt, --mcp-config, --effort, --permission-mode, --resume', async () => {
    const gone = [
      '--tools',
      '--append-system-prompt',
      '--mcp-config',
      '--effort',
      '--permission-mode',
      '--resume',
      '-r'
    ]
    const surface = without((s) => (s.options = s.options.filter((o) => !gone.includes(o))))
    const m = await createClaudeProber(deps({ surface })).probe(CLAUDE_MANIFEST_DEFAULTS)
    expect(m).toMatchObject({
      resume: false,
      fork: false,
      toolRestriction: 'none',
      toolRestrictionExact: false,
      instructionInjection: 'none',
      mcpRegistration: 'none',
      launch: { models: 'free-text', effort: false, postures: [] },
      mintsSessionId: true,
      headless: true
    })
  })

  it('never turns on what the defaults leave off', () => {
    const base = { ...CLAUDE_MANIFEST_DEFAULTS, fork: false, extensions: [] }
    expect(applyGates(base, [])).toEqual(base)
    expect(applyGates(base, ['extension:companion-mod']).extensions).toEqual([])
  })

  it('every gate maps to a manifest change, and the defaults are never mutated', () => {
    const before = structuredClone(CLAUDE_MANIFEST_DEFAULTS)
    const all = gatesOff([
      {
        kind: 'hook',
        name: 'x',
        usedBy: '',
        gates: [
          'mintsSessionId',
          'headless',
          'answersApprovals',
          'toolCallGate',
          'extension:bundled-skills',
          'extension:mods-audit',
          'toolRestrictionExact'
        ]
      }
    ])
    const m = applyGates(CLAUDE_MANIFEST_DEFAULTS, all)
    expect(m).toMatchObject({
      mintsSessionId: false,
      headless: false,
      answersApprovals: false,
      toolCallGate: 'none',
      toolRestrictionExact: false,
      extensions: ['companion-mod', 'status-line']
    })
    expect(CLAUDE_MANIFEST_DEFAULTS).toEqual(before)
  })
})

describe('cost: once per CLI version, kept between boots', () => {
  it('a second probe in the same boot runs nothing', async () => {
    const d = deps()
    const p = createClaudeProber(d)
    await Promise.all([p.probe(CLAUDE_MANIFEST_DEFAULTS), p.probe(CLAUDE_MANIFEST_DEFAULTS)])
    await p.probe(CLAUDE_MANIFEST_DEFAULTS)
    expect(p.runs()).toBe(1)
    expect(d.calls.length).toBe(2)
  })

  it('the next boot with the same CLI reads the result back and runs nothing', async () => {
    const store = memoryStore()
    const surface = without((s) => (s.options = s.options.filter((o) => o !== '--fork-session')))
    await createClaudeProber(deps({ store, surface })).probe(CLAUDE_MANIFEST_DEFAULTS)
    expect(store.writes).toBe(1)
    const stored = JSON.parse(store.text!)
    expect(stored.claude).toMatchObject({
      version: '2.1.337',
      probedAt: '2026-12-06T12:00:00.000Z',
      key: `${BIN}@2.1.337#${contractFingerprint()}`
    })

    const nextBoot = deps({ store })
    const p = createClaudeProber(nextBoot)
    const m = await p.probe(CLAUDE_MANIFEST_DEFAULTS)
    expect(p.runs()).toBe(0)
    expect(nextBoot.calls).toEqual([])
    expect(m.fork).toBe(false)
  })

  it('a new CLI version probes again', async () => {
    const store = memoryStore()
    await createClaudeProber(deps({ store })).probe(CLAUDE_MANIFEST_DEFAULTS)
    const p = createClaudeProber(deps({ store, resolveVersion: async () => v('2.1.400') }))
    await p.probe(CLAUDE_MANIFEST_DEFAULTS)
    expect(p.runs()).toBe(1)
    expect(JSON.parse(store.text!).claude.version).toBe('2.1.400')
  })

  it('keeps other providers’ entries in the file', async () => {
    const store = memoryStore(JSON.stringify({ opencode: { key: 'k' } }))
    await createClaudeProber(deps({ store })).probe(CLAUDE_MANIFEST_DEFAULTS)
    expect(Object.keys(JSON.parse(store.text!)).sort()).toEqual(['claude', 'opencode'])
  })
})

describe('a probe that fails falls back to the defaults and is not kept', () => {
  it('the CLI throws', async () => {
    const store = memoryStore()
    const lines: string[] = []
    const p = createClaudeProber(
      deps({
        store,
        log: (l) => lines.push(l),
        runHelp: async () => {
          throw new Error('timed out')
        }
      })
    )
    const m = await p.probe(CLAUDE_MANIFEST_DEFAULTS)
    expect(m).toEqual({ ...CLAUDE_MANIFEST_DEFAULTS, cliVersion: '2.1.337' })
    expect(store.writes).toBe(0)
    expect(lines.join()).toContain('failed')
    // Not retried in the same boot.
    await p.probe(CLAUDE_MANIFEST_DEFAULTS)
    expect(p.runs()).toBe(1)
  })

  it('the help page lists no option', async () => {
    const store = memoryStore()
    const m = await createClaudeProber(deps({ store, runHelp: async () => 'error: oops' })).probe(
      CLAUDE_MANIFEST_DEFAULTS
    )
    expect(m.fork).toBe(true)
    expect(store.writes).toBe(0)
  })

  it('an unreadable or corrupt store, or a failing write, only costs a probe', async () => {
    for (const store of [
      memoryStore('not json'),
      memoryStore('[1]'),
      {
        read: async () => {
          throw new Error('EACCES')
        },
        write: async () => {
          throw new Error('EROFS')
        }
      }
    ]) {
      const p = createClaudeProber(deps({ store }))
      const m = await p.probe(CLAUDE_MANIFEST_DEFAULTS)
      expect(m.cliVersion).toBe('2.1.337')
      expect(p.runs()).toBe(1)
    }
  })
})

describe('withinRange', () => {
  it('inclusive on both ends; an empty bound is open', () => {
    expect(withinRange(v('2.1.5'), { min: '2.1.5', max: '2.1.5' })).toBe(true)
    expect(withinRange(v('2.1.4'), { min: '2.1.5', max: '' })).toBe(false)
    expect(withinRange(v('9.0.0'), { min: '2.1.5', max: '' })).toBe(true)
    expect(withinRange(v('0.0.1'), { min: '', max: '' })).toBe(true)
  })
})

describe('the adapter probes through the prober', () => {
  it('createClaudeAdapter.probe uses the injected help runner and store', async () => {
    const store = memoryStore()
    const adapter = createClaudeAdapter({
      resolveCommand: async () => BIN,
      resolveVersion: async () => v('2.1.337'),
      runHelp: helpRunnerFor(snapshot),
      probeStore: store
    })
    expect(await adapter.probe()).toEqual({
      ...CLAUDE_MANIFEST_DEFAULTS,
      cliVersion: '2.1.337'
    })
    expect(store.writes).toBe(1)
  })
})

describe('the JSON file store', () => {
  let dir: string | null = null
  afterEach(async () => {
    if (dir) await fs.rm(dir, { recursive: true, force: true })
    dir = null
  })

  it('reads null before the first write, then what was written; no temp file is left', async () => {
    dir = await mkRealTmpAsync('harnu-probe-store-')
    const path = join(dir, 'nested', 'provider-manifests.json')
    const store = createJsonFileStore(() => path)
    expect(await store.read()).toBeNull()
    await store.write('{"a":1}\n')
    await store.write('{"a":2}\n')
    expect(await store.read()).toBe('{"a":2}\n')
    expect(await fs.readdir(join(dir, 'nested'))).toEqual(['provider-manifests.json'])
  })
})

describe('warmProviderManifests', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('probes each provider once after the delay, and a cancel stops it', async () => {
    vi.useFakeTimers()
    const adapter = adapterFor('claude')
    const probe = vi.spyOn(adapter, 'probe').mockRejectedValue(new Error('no claude here'))

    const cancel = warmProviderManifests(1000)
    cancel()
    await vi.advanceTimersByTimeAsync(5000)
    expect(probe).not.toHaveBeenCalled()

    warmProviderManifests(1000)
    await vi.advanceTimersByTimeAsync(999)
    expect(probe).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(probe).toHaveBeenCalledTimes(1)
    expect(MANIFEST_WARM_DELAY_MS).toBeGreaterThanOrEqual(10_000)
  })
})
