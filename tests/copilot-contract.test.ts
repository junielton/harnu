/**
 * Copilot CLI's contract (T545 D1, spec §5.11 layer 2), run on every PR: the declared usage is in
 * the surface snapshot of the tested version, the help parser reads Copilot's clap-shaped pages,
 * and a release that drops a declared flag is a `provider-break` naming the capability it gates.
 * For a closed-source CLI the snapshot is observation only: the vendor promises none of it.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  COPILOT_BEHAVIOUR_PINS,
  COPILOT_DECLARED_COMMANDS,
  COPILOT_DECLARED_CONFIG_KEYS,
  COPILOT_DECLARED_FLAGS,
  COPILOT_DECLARED_HOOK_EVENTS,
  COPILOT_SURFACE_SUBCOMMANDS,
  COPILOT_TESTED_RANGE,
  COPILOT_TESTED_VERSION
} from '../src/main/providers/copilot/contract/contract'
import {
  buildCopilotSurface,
  diffCopilotSurface,
  missingCopilotDeclared,
  parseCopilotConfigHelp,
  parseCopilotHelp,
  type CopilotSurface
} from '../src/main/providers/copilot/contract/surface'
import { copilotDrift } from '../src/main/providers/copilot/contract/drift-report'
import { copilotLaunchArgs } from '../src/main/providers/copilot/launch-args'

const fixture = (name: string): string =>
  readFileSync(join(__dirname, 'fixtures/copilot', name), 'utf8')
const TOP = fixture('help-1.0.124.txt')
const PLUGIN = fixture('help-plugin-1.0.124.txt')
const CONFIG = fixture('help-config-1.0.124.txt')

const snapshot = JSON.parse(
  readFileSync(join(__dirname, '../src/main/providers/copilot/contract/surface.json'), 'utf8')
) as CopilotSurface

describe('the contract matches its snapshot', () => {
  it('the snapshot is of the tested version, inside the tested range', () => {
    expect(snapshot.version).toBe(COPILOT_TESTED_VERSION)
    expect(COPILOT_TESTED_RANGE).toEqual({ min: '1.0.124', max: '1.0.124' })
    // Copilot's help names no hook list: hooks are observation only.
    expect(snapshot.hookEvents).toBeNull()
  })

  it('the snapshot is what the fixtures parse to', () => {
    expect(
      buildCopilotSurface({
        version: '1.0.124',
        topHelp: TOP,
        subcommandHelp: { plugin: PLUGIN },
        configHelp: CONFIG
      })
    ).toEqual(snapshot)
  })

  it('every declared flag and command is in the snapshot', () => {
    expect(missingCopilotDeclared(snapshot)).toEqual([])
  })

  it('declares each item once', () => {
    const flags = COPILOT_DECLARED_FLAGS.map((f) => f.flag)
    expect(new Set(flags).size).toBe(flags.length)
    const events = COPILOT_DECLARED_HOOK_EVENTS.map((h) => h.event)
    expect(new Set(events).size).toBe(events.length)
    expect(COPILOT_DECLARED_COMMANDS.map((c) => c.command)).toEqual(['plugin', 'plugin list'])
    expect(COPILOT_SURFACE_SUBCOMMANDS).toEqual(['plugin'])
  })

  it('declares the hook events D1 subscribes to', () => {
    expect(COPILOT_DECLARED_HOOK_EVENTS.map((h) => h.event).sort()).toEqual(
      [
        'agentStop',
        'permissionRequest',
        'postToolUse',
        'preToolUse',
        'sessionEnd',
        'sessionStart',
        'userPromptSubmitted'
      ].sort()
    )
  })

  it('pins the behaviours that contradict the vendor page, each with its evidence', () => {
    expect(COPILOT_BEHAVIOUR_PINS.length).toBeGreaterThanOrEqual(3)
    for (const pin of COPILOT_BEHAVIOUR_PINS) {
      expect(pin.observed.length).toBeGreaterThan(0)
      // A study or a live check of a track D unit (D1, D7): never an unsourced claim.
      expect(pin.evidence).toMatch(/A4|D\d/)
      expect(pin.version).toBe(COPILOT_TESTED_VERSION)
    }
  })
})

describe('the argv the adapter builds', () => {
  it('uses only declared flags', () => {
    const declared = new Set(COPILOT_DECLARED_FLAGS.map((f) => f.flag))
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e'
    const req = { harnuSessionId: 's', cwd: '/w', model: 'm', effort: 'high' }
    const argvs = [
      copilotLaunchArgs({ kind: 'new', nativeId: id }, { ...req, posture: 'plan' }, null),
      copilotLaunchArgs({ kind: 'resume', nativeId: id }, { ...req, posture: 'bypass' }, null),
      copilotLaunchArgs({ kind: 'new', nativeId: id }, { ...req, prompt: 'say hi' }, null),
      // T545 D7: an agent's session and its message tool.
      copilotLaunchArgs(
        { kind: 'new', nativeId: id },
        { ...req, messageTool: { configPath: '/u/r.json' } },
        null
      )
    ]
    // A `--flag=value` argument is its flag; the value is not a flag.
    for (const argv of argvs)
      for (const a of argv.filter((x) => x.startsWith('-')))
        expect(declared).toContain(a.split('=')[0])
  })
})

describe('parseCopilotHelp', () => {
  it('reads the options of copilot --help, short and long', () => {
    const { options } = parseCopilotHelp(TOP)
    for (const o of ['--session-id', '--plugin-dir', '--available-tools', '--resume', '-r'])
      expect(options).toContain(o)
    expect(options).toContain('-C')
    expect(options).toContain('--help')
    expect(options).toContain('-h')
  })

  it('ignores flags named inside descriptions and examples', () => {
    const { options } = parseCopilotHelp(TOP)
    // `--allow-all-tools` is a real option; `-p/--prompt` inside prose is not a separate token.
    expect(options).not.toContain('-p/--prompt')
    expect(options.every((o) => /^--?[A-Za-z][\w-]*$/.test(o))).toBe(true)
  })

  it('reads the commands and not the help topics', () => {
    const { commands } = parseCopilotHelp(TOP)
    expect(commands).toContain('plugin')
    expect(commands).toContain('sessions')
    expect(commands).not.toContain('hooks') // a help topic, not a command
  })

  it('reads the plugin subcommands', () => {
    expect(parseCopilotHelp(PLUGIN).commands).toEqual(
      expect.arrayContaining(['install', 'list', 'uninstall'])
    )
  })

  it('a page with no sections reads as empty', () => {
    expect(parseCopilotHelp('nothing here\n')).toEqual({ options: [], commands: [] })
  })
})

describe('diffCopilotSurface and the drift report', () => {
  const without = (flag: string): CopilotSurface => ({
    ...snapshot,
    version: '1.0.125',
    options: snapshot.options.filter((o) => o !== flag)
  })

  it('the snapshot against itself: no break, nothing added, no issue', () => {
    const diff = diffCopilotSurface(snapshot, snapshot)
    expect(diff.removedDeclared).toEqual([])
    expect(copilotDrift.driftIssues(diff)).toEqual([])
  })

  it('a removed --plugin-dir is a provider-break switching approvals off', () => {
    const diff = diffCopilotSurface(snapshot, without('--plugin-dir'))
    expect(diff.removedDeclared).toEqual([
      expect.objectContaining({
        kind: 'flag',
        name: '--plugin-dir',
        gates: expect.arrayContaining(['answersApprovals', 'toolCallGate'])
      })
    ])
    const [issue] = copilotDrift.driftIssues(diff)
    expect(issue.label).toBe('provider-break')
    expect(issue.title).toBe('[provider-drift] Copilot CLI 1.0.125 drops something Harnu uses')
    expect(issue.marker).toMatch(/^<!-- provider-drift:copilot:provider-break:[0-9a-f]{16} -->$/)
    expect(issue.body).toContain('src/main/providers/copilot/contract/contract.ts')
  })

  it('an added option is a provider-new-capability', () => {
    const diff = diffCopilotSurface(snapshot, {
      ...snapshot,
      version: '1.0.125',
      options: [...snapshot.options, '--new-thing'].sort()
    })
    expect(diff.added.options).toEqual(['--new-thing'])
    expect(copilotDrift.driftIssues(diff).map((i) => i.label)).toEqual(['provider-new-capability'])
  })
})

describe('config keys (T545 D5, plan D-9)', () => {
  it('reads every key `copilot help config` documents', () => {
    const keys = parseCopilotConfigHelp(CONFIG)
    expect(keys).toContain('theme')
    expect(keys).toContain('subagents.maxConcurrency')
    expect(keys).toEqual([...keys].sort())
    expect(new Set(keys).size).toBe(keys.length)
    expect(snapshot.configKeys).toEqual(keys)
  })

  it('declares every key the config tab edits, and each is in the snapshot', async () => {
    const { copilotConfigDescriptor } =
      await import('../src/main/providers/copilot/config-descriptor')
    const known = copilotConfigDescriptor({}, '/home/user').known.map((k) => k.path)
    expect(COPILOT_DECLARED_CONFIG_KEYS.map((k) => k.key).sort()).toEqual([...known].sort())
    for (const k of COPILOT_DECLARED_CONFIG_KEYS) expect(snapshot.configKeys).toContain(k.key)
  })

  it('a release that drops a declared key is a provider-break', () => {
    const latest = {
      ...snapshot,
      version: '1.0.125',
      configKeys: snapshot.configKeys!.filter((k) => k !== 'theme')
    }
    const diff = diffCopilotSurface(snapshot, latest)
    expect(diff.removedDeclared).toContainEqual(
      expect.objectContaining({ kind: 'config', name: 'theme' })
    )
  })

  it('a surface read without the config page reports no config removal', () => {
    const latest = { ...snapshot, configKeys: null }
    expect(missingCopilotDeclared(latest).filter((m) => m.kind === 'config')).toEqual([])
  })

  it('a config page that parses to no keys is absent evidence, not every key removed', () => {
    const latest = { ...snapshot, configKeys: [] }
    expect(missingCopilotDeclared(latest).filter((m) => m.kind === 'config')).toEqual([])
  })
})
