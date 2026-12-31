/**
 * T545 F4: the probed Codex manifest. A probe is keyed by the binary's stamp, so an unchanged
 * binary runs no process at all. Nothing here runs `codex`: every dep is a fake.
 */
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CODEX_MANIFEST_DEFAULTS } from '../src/main/providers/codex/adapter'
import {
  missingCodexDeclared,
  type CodexSurface
} from '../src/main/providers/codex/contract/surface'
import snapshot from '../src/main/providers/codex/contract/surface.json'
import {
  applyCodexGates,
  codexOffGates,
  createCodexProber,
  type CodexProbeDeps,
  type ProbeStore
} from '../src/main/providers/codex/probe'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

const page = (name: string): string =>
  readFileSync(join(__dirname, 'fixtures/codex/0.180.0', name), 'utf8')

const PAGES: Record<string, string> = {
  '--help': page('help.txt'),
  'app-server --help': page('help-app-server.txt'),
  'exec --help': page('help-exec.txt'),
  'resume --help': page('help-resume.txt')
}

function memoryStore(): ProbeStore & { text: string | null } {
  return {
    text: null,
    async read() {
      return this.text
    },
    async write(t) {
      this.text = t
    }
  }
}

function fake(store = memoryStore()) {
  const state = {
    stamp: '/b/codex|100|1',
    version: '0.180.0' as string | null,
    edit: (text: string): string => text
  }
  const calls: string[] = []
  const deps: CodexProbeDeps = {
    resolveCommand: async () => '/b/codex',
    stamp: async () => state.stamp,
    readVersion: async () => {
      calls.push('--version')
      return state.version
    },
    runHelp: async (_bin, args) => {
      calls.push(args.join(' '))
      return state.edit(PAGES[args.join(' ')] ?? '')
    },
    store,
    now: () => new Date('2026-12-26T00:00:00Z')
  }
  return { deps, calls, store, state }
}

const PROBE_CALLS = ['--version', '--help', 'app-server --help', 'exec --help', 'resume --help']

describe('the Codex probe', () => {
  it('the CLI runs once per installed version', async () => {
    const f = fake()
    const prober = createCodexProber(f.deps)
    await prober.probe(CODEX_MANIFEST_DEFAULTS)
    await prober.probe(CODEX_MANIFEST_DEFAULTS)
    expect(f.calls).toEqual(PROBE_CALLS)

    f.state.stamp = '/b/codex|100|2'
    await prober.probe(CODEX_MANIFEST_DEFAULTS)
    expect(f.calls).toEqual([...PROBE_CALLS, ...PROBE_CALLS])

    const restarted = fake(f.store)
    restarted.state.stamp = '/b/codex|100|2'
    const m = await createCodexProber(restarted.deps).probe(CODEX_MANIFEST_DEFAULTS)
    expect(restarted.calls).toEqual([])
    expect(m).toMatchObject({ cliVersion: '0.180.0', withinTestedRange: true })
  })

  it('a version outside the range reads withinTestedRange: false', async () => {
    const f = fake()
    f.state.version = '0.181.0'
    const m = await createCodexProber(f.deps).probe(CODEX_MANIFEST_DEFAULTS)
    expect(m).toMatchObject({ cliVersion: '0.181.0', withinTestedRange: false })
  })

  it('a missing flag turns its gate off', async () => {
    const f = fake()
    // `--remote <ADDR>` is listed at the top level and under `resume`.
    f.state.edit = (text) => text.replaceAll('--remote <ADDR>', '--elsewhere <ADDR>')
    await createCodexProber(f.deps).probe(CODEX_MANIFEST_DEFAULTS)
    const { missing } = JSON.parse(f.store.text!).codex
    expect(missing.map((m: { name: string }) => m.name)).toEqual(['--remote'])
    expect(codexOffGates(missing)).toContain('resume')
  })

  it('switches off what a gate names', () => {
    const on = structuredClone(CODEX_MANIFEST_DEFAULTS)
    on.resume = true
    on.answersApprovals = true
    on.launch = { models: 'free-text', effort: true, postures: ['plan'] }
    const off = applyCodexGates(on, [
      'resume',
      'answersApprovals',
      'launch.effort',
      'launch.postures'
    ])
    expect(off).toMatchObject({
      resume: false,
      answersApprovals: false,
      launch: { effort: false, postures: [] }
    })
  })

  it.each([
    ['--remote', (s: CodexSurface) => (s.options = s.options.filter((o) => o !== '--remote'))],
    [
      'resume',
      (s: CodexSurface) => (s.commands[''] = s.commands[''].filter((c) => c !== 'resume'))
    ],
    [
      'thread/fork',
      (s: CodexSurface) =>
        (s.protocol.clientRequests = s.protocol.clientRequests.filter((m) => m !== 'thread/fork'))
    ]
  ])('fork is off without %s, which it needs (task 4.2)', (_, drop) => {
    const surface = structuredClone(snapshot) as CodexSurface
    drop(surface)
    const gates = codexOffGates(missingCodexDeclared(surface))
    expect(CODEX_MANIFEST_DEFAULTS.fork).toBe(true)
    expect(applyCodexGates(CODEX_MANIFEST_DEFAULTS, gates).fork).toBe(false)
  })

  it.each(['--json', '--ephemeral', '--ignore-rules', '--approvals-reviewer', 'exec'])(
    'a headless run is off without %s (T545 F9)',
    (name) => {
      const surface = structuredClone(snapshot) as CodexSurface
      surface.options = surface.options.filter((o) => o !== name)
      surface.commands[''] = surface.commands[''].filter((c) => c !== name)
      const gates = codexOffGates(missingCodexDeclared(surface))
      expect(CODEX_MANIFEST_DEFAULTS.headless).toBe(true)
      expect(applyCodexGates(CODEX_MANIFEST_DEFAULTS, gates).headless).toBe(false)
    }
  )

  it.each([
    ['serverRequests', 'item/commandExecution/requestApproval'],
    ['serverRequests', 'item/fileChange/requestApproval'],
    ['serverRequests', 'item/permissions/requestApproval'],
    ['notifications', 'serverRequest/resolved']
  ] as const)('answering from the Inbox is off without %s %s (T545 F5)', (list, method) => {
    const surface = structuredClone(snapshot) as CodexSurface
    surface.protocol[list] = surface.protocol[list].filter((m) => m !== method)
    const gates = codexOffGates(missingCodexDeclared(surface))
    expect(CODEX_MANIFEST_DEFAULTS.answersApprovals).toBe(true)
    expect(applyCodexGates(CODEX_MANIFEST_DEFAULTS, gates).answersApprovals).toBe(false)
  })

  it('a failed probe falls back to the defaults, unchecked, and is not stored', async () => {
    const f = fake()
    f.state.edit = () => ''
    const prober = createCodexProber(f.deps)
    const m = await prober.probe(CODEX_MANIFEST_DEFAULTS)
    expect(m).toEqual({
      ...CODEX_MANIFEST_DEFAULTS,
      unchecked: 'probe-failed',
      cliVersion: '0.180.0',
      withinTestedRange: true
    })
    expect(f.store.text).toBeNull()
    await prober.probe(CODEX_MANIFEST_DEFAULTS)
    expect(f.calls.filter((c) => c === '--version')).toHaveLength(2)
  })

  it('an absent CLI reads not-installed and runs nothing', async () => {
    const f = fake()
    f.deps.resolveCommand = async () => null
    const m = await createCodexProber(f.deps).probe(CODEX_MANIFEST_DEFAULTS)
    expect(m).toMatchObject({ unchecked: 'not-installed', cliVersion: null })
    expect(f.calls).toEqual([])
  })
})
