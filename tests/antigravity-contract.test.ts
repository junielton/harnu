/**
 * Antigravity CLI's contract (T545 E2, spec §5.11 layer 2), run on every PR: the declared usage is
 * in the surface snapshot of the tested version (1.6.2), the help parser reads `agy`'s Go-flag
 * pages, every declared hook event has a committed payload from E0, and a release that drops a
 * declared flag is a `provider-break` naming the capability it gates. `agy` is closed source: the
 * snapshot is observation only.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  ANTIGRAVITY_BEHAVIOUR_PINS,
  ANTIGRAVITY_DECLARED_COMMANDS,
  ANTIGRAVITY_DECLARED_CONFIG_KEYS,
  ANTIGRAVITY_DECLARED_FLAGS,
  ANTIGRAVITY_DECLARED_HOOK_EVENTS,
  ANTIGRAVITY_PROBE_SUBCOMMANDS,
  ANTIGRAVITY_SURFACE_SUBCOMMANDS,
  ANTIGRAVITY_TESTED_RANGE,
  ANTIGRAVITY_TESTED_VERSION
} from '../src/main/providers/antigravity/contract/contract'
import {
  buildAntigravitySurface,
  diffAntigravitySurface,
  missingAntigravityDeclared,
  parseAntigravityHelp,
  type AntigravitySurface
} from '../src/main/providers/antigravity/contract/surface'
import { antigravityConfigDescriptor } from '../src/main/providers/antigravity/config-descriptor'
import { antigravityDrift } from '../src/main/providers/antigravity/contract/drift-report'
import {
  ANTIGRAVITY_EFFORTS,
  ANTIGRAVITY_POSTURES,
  antigravityLaunchArgs
} from '../src/main/providers/antigravity/launch-args'

const DIR = join(__dirname, 'fixtures/antigravity/1.6.2')
const fixture = (name: string): string => readFileSync(join(DIR, name), 'utf8')
const TOP = fixture('help.txt')
// The hook payloads are E0's recordings on 1.5.30: the help pages list no hook.
const HOOKS_DIR = join(__dirname, 'fixtures/antigravity/1.5.30/hooks')
const SUBS = {
  plugin: fixture('help-plugin.txt'),
  mcp: fixture('help-mcp.txt'),
  conversations: fixture('help-conversations.txt')
}

const SCHEMA = readFileSync(join(__dirname, 'fixtures/antigravity/settings-schema-v1.json'), 'utf8')

const snapshot = JSON.parse(
  readFileSync(join(__dirname, '../src/main/providers/antigravity/contract/surface.json'), 'utf8')
) as AntigravitySurface

describe('the help parser', () => {
  it('reads the options and subcommands of `agy --help`', () => {
    const top = parseAntigravityHelp(TOP)
    expect(top.options).toContain('--conversation')
    expect(top.options).toContain('--prompt-interactive')
    expect(top.options).toContain('-r')
    expect(top.options).not.toContain('--version')
    expect(top.commands).toContain('changelog')
    expect(top.commands).toContain('plugin')
    // A description that mentions a flag is not an option.
    expect(top.options).not.toContain('--project then')
  })

  it("reads `plugin`'s Commands: section, skipping its wrapped description lines", () => {
    expect(parseAntigravityHelp(SUBS.plugin).commands).toEqual([
      'disable',
      'enable',
      'help',
      'import',
      'install',
      'list',
      'uninstall',
      'validate'
    ])
  })

  it('reads a Flags: section as options', () => {
    expect(parseAntigravityHelp(fixture('help-install.txt')).options).toEqual([
      '--dir',
      '--help',
      '--skip-aliases',
      '--skip-path',
      '-h'
    ])
  })

  it('reads nothing from a page it does not recognize', () => {
    expect(parseAntigravityHelp('something else\n  --x  y\n')).toEqual({
      options: [],
      commands: []
    })
  })
})

describe('the contract matches its snapshot', () => {
  it('the snapshot is of the tested version, inside the tested range', () => {
    expect(fixture('version.txt').trim()).toBe(ANTIGRAVITY_TESTED_VERSION)
    expect(snapshot.version).toBe(ANTIGRAVITY_TESTED_VERSION)
    // `{}` denied a call before 1.5.30 (vendor changelog), so the range starts there.
    expect(ANTIGRAVITY_TESTED_RANGE).toEqual({ min: '1.5.30', max: '1.6.2' })
    expect(snapshot.hookEvents).toBeNull()
  })

  it('the snapshot is what the fixtures parse to', () => {
    expect(
      buildAntigravitySurface({
        version: '1.6.2',
        topHelp: TOP,
        subcommandHelp: SUBS,
        settingsSchema: SCHEMA
      })
    ).toEqual(snapshot)
    expect(Object.keys(SUBS).sort()).toEqual([...ANTIGRAVITY_SURFACE_SUBCOMMANDS].sort())
  })

  it('every declared flag and command is in the snapshot', () => {
    // `--no-server` arrived in 1.6.0 (T545 E6): a CLI at the range's floor does not list it.
    expect(missingAntigravityDeclared(snapshot)).toEqual([])
    expect(ANTIGRAVITY_DECLARED_FLAGS.filter((f) => f.since).map((f) => [f.flag, f.since])).toEqual(
      [['--no-server', '1.6.0']]
    )
  })

  it('--no-server gates nothing: a help without it only stops it being passed', () => {
    expect(ANTIGRAVITY_DECLARED_FLAGS.find((f) => f.flag === '--no-server')?.gates).toBeUndefined()
  })

  it('declares each item once, and only flags the tested help or E0 recorded', () => {
    const flags = ANTIGRAVITY_DECLARED_FLAGS.map((f) => f.flag)
    expect(new Set(flags).size).toBe(flags.length)
    expect(flags.sort()).toEqual(
      [
        '--add-dir',
        '--agent',
        '--sandbox',
        '--conversation',
        '--dangerously-skip-permissions',
        '--effort',
        '--mode',
        '--model',
        '--no-server',
        '--prompt-interactive',
        '--settings',
        '--version'
      ].sort()
    )
    expect(ANTIGRAVITY_DECLARED_COMMANDS.map((c) => c.command)).toEqual(['changelog'])
  })

  it('declares the settings keys once each: the tab, the Ask posture and the read-only two', () => {
    const keys = ANTIGRAVITY_DECLARED_CONFIG_KEYS.map((c) => c.key)
    expect(new Set(keys).size).toBe(keys.length)
    expect([...keys].sort()).toEqual(
      [...antigravityConfigDescriptor().writable, 'permissions', 'trustedWorkspaces'].sort()
    )
    const usedBy = (key: string): string =>
      ANTIGRAVITY_DECLARED_CONFIG_KEYS.find((c) => c.key === key)!.usedBy
    for (const key of ['agentMode', 'toolPermission']) {
      expect(usedBy(key)).toContain('config-descriptor.ts')
      expect(usedBy(key)).toContain('ask posture')
    }
    expect(usedBy('permissions')).toContain('read-only')
  })

  it("every declared settings key is in the vendor schema's keys", () => {
    expect(snapshot.configKeys).toEqual(
      expect.arrayContaining(ANTIGRAVITY_DECLARED_CONFIG_KEYS.map((c) => c.key))
    )
  })

  it('a schema that drops a declared key is a provider-break naming it', () => {
    const latest = {
      ...snapshot,
      version: '1.5.32',
      configKeys: snapshot.configKeys!.filter((k) => k !== 'verbosity')
    }
    expect(diffAntigravitySurface(snapshot, latest).removedDeclared).toEqual([
      expect.objectContaining({ kind: 'config', name: 'verbosity' })
    ])
  })

  it.each([null, [] as string[]])('a schema that was not read (%j) removes no key', (keys) => {
    const latest = { ...snapshot, version: '1.5.32', configKeys: keys }
    expect(diffAntigravitySurface(snapshot, latest).removedDeclared).toEqual([])
  })

  it('the runtime probe reads only `--help` (every declared command is top level)', () => {
    expect(ANTIGRAVITY_PROBE_SUBCOMMANDS).toEqual([])
  })

  it('gates resume, effort and postures on their flags', () => {
    const gatesOf = (flag: string): string[] =>
      ANTIGRAVITY_DECLARED_FLAGS.find((f) => f.flag === flag)?.gates ?? []
    expect(gatesOf('--conversation')).toEqual(['resume'])
    expect(gatesOf('--effort')).toEqual(['launch.effort'])
    expect(gatesOf('--mode')).toEqual(['launch.postures'])
    expect(gatesOf('--dangerously-skip-permissions')).toEqual(['launch.postures'])
  })
})

describe('hook events (observation only: the help lists none)', () => {
  const payloads = readdirSync(HOOKS_DIR).map(
    (f) => JSON.parse(readFileSync(join(HOOKS_DIR, f), 'utf8')) as Record<string, unknown>
  )

  it('declares the events E0 saw fire', () => {
    expect(ANTIGRAVITY_DECLARED_HOOK_EVENTS.map((h) => h.event).sort()).toEqual(
      [
        'PostInvocation',
        'PostToolUse',
        'PreInvocation',
        'PreToolUse',
        'SessionStart',
        'Stop'
      ].sort()
    )
  })

  it('every declared event has a committed payload naming it and its conversation', () => {
    for (const { event } of ANTIGRAVITY_DECLARED_HOOK_EVENTS) {
      const body = payloads.find((p) => p.hookEventName === event)
      expect(body, event).toBeDefined()
      expect(typeof body!.conversationId, event).toBe('string')
    }
  })

  it('the payloads are scrubbed: no real home folder', () => {
    for (const p of payloads) {
      const text = JSON.stringify(p)
      expect(text).not.toMatch(/\/Users\/(?!example\/)/)
      expect(text).not.toMatch(/\/home\//)
    }
  })
})

describe('behaviour pins', () => {
  it('pins each behaviour the adapter will rest on, with its evidence and version', () => {
    const ids = ANTIGRAVITY_BEHAVIOUR_PINS.map((p) => p.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of [
      'auto-approve-grants-past-policy',
      'deny-blocks-before-execution',
      'auto-approve-overrides-ask-rule',
      'session-start-inject-steps',
      'session-start-on-first-prompt',
      'pre-tool-use-fails-open',
      'reply-table',
      'no-session-start-on-resume'
    ]) {
      expect(ids).toContain(id)
    }
    for (const pin of ANTIGRAVITY_BEHAVIOUR_PINS) {
      expect(pin.evidence.length, pin.id).toBeGreaterThan(0)
      expect(pin.version, pin.id).toMatch(/^1\.5\.(25|30)$/)
    }
  })
})

describe('drift', () => {
  it('a release older than a flag does not count it as dropped', () => {
    expect(diffAntigravitySurface(snapshot, snapshot).removedDeclared).toEqual([])
    const patch = {
      ...snapshot,
      version: '1.5.32',
      options: snapshot.options.filter((o) => o !== '--no-server')
    }
    expect(diffAntigravitySurface(snapshot, patch).removedDeclared).toEqual([])
  })

  it('a release from that version on that lacks --no-server is a provider-break', () => {
    const latest: AntigravitySurface = {
      ...snapshot,
      version: '1.7.0',
      options: snapshot.options.filter((o) => o !== '--no-server')
    }
    expect(diffAntigravitySurface(snapshot, latest).removedDeclared.map((m) => m.name)).toEqual([
      '--no-server'
    ])
  })
  it('a release that drops --conversation is a provider-break naming resume', () => {
    const latest: AntigravitySurface = {
      ...snapshot,
      version: '1.5.31',
      options: snapshot.options.filter((o) => o !== '--conversation')
    }
    const diff = diffAntigravitySurface(snapshot, latest)
    expect(diff.removedDeclared).toEqual([
      expect.objectContaining({ kind: 'flag', name: '--conversation', gates: ['resume'] })
    ])
    const issues = antigravityDrift.driftIssues(diff)
    expect(issues.map((i) => i.label)).toContain('provider-break')
    expect(issues[0].title).toContain('Antigravity CLI')
  })

  it('a new subcommand is a provider-new-capability, not a break', () => {
    const latest: AntigravitySurface = {
      ...snapshot,
      version: '1.5.31',
      commands: { ...snapshot.commands, '': [...snapshot.commands[''], 'fork'].sort() }
    }
    const diff = diffAntigravitySurface(snapshot, latest)
    expect(diff.removedDeclared).toEqual([])
    expect(diff.added.commands).toEqual(['fork'])
    expect(antigravityDrift.driftIssues(diff).map((i) => i.label)).toEqual([
      'provider-new-capability'
    ])
  })
})

describe('the argv the adapter builds (T545 E3)', () => {
  const ID = '16c52828-cdf5-4d3b-a5a2-6135902006f7'
  const REQ = { harnuSessionId: 'row', cwd: '/w', model: 'm', prompt: 'say hi' }
  const argvs = [
    ...ANTIGRAVITY_POSTURES.map((posture) =>
      antigravityLaunchArgs({ kind: 'new' }, { ...REQ, posture, effort: 'high' })
    ),
    ...ANTIGRAVITY_EFFORTS.map((effort) =>
      antigravityLaunchArgs({ kind: 'new' }, { ...REQ, effort })
    ),
    antigravityLaunchArgs(
      { kind: 'resume', nativeId: ID },
      { harnuSessionId: 'row', cwd: '/w', model: 'm', effort: 'max', posture: 'bypass' }
    )
  ]

  it('declares --no-server, which a standalone launch or resume emits first', () => {
    for (const start of [{ kind: 'new' }, { kind: 'resume', nativeId: ID }] as const) {
      const [first] = antigravityLaunchArgs(
        start,
        { harnuSessionId: 'row', cwd: '/w' },
        { standalone: true }
      )
      expect(first).toBe('--no-server')
    }
    expect(ANTIGRAVITY_DECLARED_FLAGS.map((f) => f.flag)).toContain('--no-server')
  })

  it('uses only declared flags, each listed in the tested help', () => {
    const declared = new Set(ANTIGRAVITY_DECLARED_FLAGS.map((f) => f.flag))
    const listed = new Set(parseAntigravityHelp(TOP).options)
    // A `--flag=value` argument is its flag; the value is not a flag.
    for (const argv of argvs)
      for (const a of argv.filter((x) => x.startsWith('-'))) {
        expect(declared).toContain(a.split('=')[0])
        expect(listed).toContain(a.split('=')[0])
      }
  })

  it('passes only the effort levels and --mode values the help lists', () => {
    const effortLine = TOP.split('\n').find((l) => /^ {2}--effort /.test(l))!
    for (const e of ANTIGRAVITY_EFFORTS) expect(effortLine).toContain(e)
    const modeLine = TOP.split('\n').find((l) => /^ {2}--mode /.test(l))!
    for (const argv of argvs)
      for (const a of argv.filter((x) => x.startsWith('--mode=')))
        expect(modeLine).toContain(a.slice('--mode='.length))
  })
})
