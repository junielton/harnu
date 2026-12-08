import { describe, it, expect } from 'vitest'
import {
  CLAUDE_DECLARED_COMMANDS,
  CLAUDE_DECLARED_FLAGS,
  CLAUDE_DECLARED_HOOK_EVENTS,
  CLAUDE_TESTED_RANGE,
  CLAUDE_TESTED_VERSION
} from '../src/main/providers/claude/contract/contract'
import {
  buildSurface,
  diffSurface,
  hasAdditions,
  hasBreak,
  hasCommand,
  missingDeclared,
  parseHelp,
  parseHookEvents,
  type ClaudeSurface
} from '../src/main/providers/claude/contract/surface'
import {
  driftIssueMarker,
  driftIssueTitle,
  driftIssues,
  driftSummary
} from '../src/main/providers/claude/contract/drift-report'
import { claudeLaunchArgs, claudeSessionArgs } from '../src/main/providers/claude/adapter'
import { buildClaudeArgs } from '../src/main/claude-args'
import { CLAUDE_HEADLESS_FLAG } from '../src/main/claude-headless'
import { buildHookConfig } from '../src/main/hook-installer'
import type { Posture } from '../src/shared/agent-adapter'
import { claudeSurfaceSnapshot } from './helpers/claude-help'

/**
 * Claude's contract (T545 C7, spec §5.11 layer 2), run on every PR: the declared usage is in the
 * surface snapshot, and the code that talks to the CLI uses nothing it does not declare. The
 * drift watcher compares the latest release with the same snapshot every day.
 */

const snapshot = claudeSurfaceSnapshot()
const declaredFlags = new Set(CLAUDE_DECLARED_FLAGS.map((f) => f.flag))

function flagsOf(argv: readonly string[]): string[] {
  const out: string[] = []
  for (const t of argv) {
    if (t === '--') break // everything after the end of options is a value
    if (/^--?[A-Za-z]/.test(t)) out.push(t)
  }
  return out
}

describe('the contract matches its snapshot', () => {
  it('the snapshot is of the tested version, inside the tested range', () => {
    expect(snapshot.version).toBe(CLAUDE_TESTED_VERSION)
    expect(CLAUDE_TESTED_RANGE.max).toBe(CLAUDE_TESTED_VERSION)
    expect(snapshot.hookEvents).not.toBeNull()
  })

  it('every declared flag, command and hook event is in the snapshot', () => {
    expect(missingDeclared(snapshot)).toEqual([])
  })

  it('an unlisted flag is really unlisted (flip `listed` when the CLI starts listing it)', () => {
    for (const f of CLAUDE_DECLARED_FLAGS.filter((x) => x.listed === false)) {
      expect(snapshot.options).not.toContain(f.flag)
    }
  })

  it('declares each item once', () => {
    expect(declaredFlags.size).toBe(CLAUDE_DECLARED_FLAGS.length)
    expect(new Set(CLAUDE_DECLARED_COMMANDS.map((c) => c.command)).size).toBe(
      CLAUDE_DECLARED_COMMANDS.length
    )
  })
})

describe('the code uses only declared usage', () => {
  it("the adapter's launch, resume and fork argv", () => {
    const id = '0b9d2f64-6c1e-4a52-9d0e-3f6a8c1b7e21'
    const postures: Posture[] = ['ask', 'accept-edits', 'auto', 'read-only', 'plan', 'bypass']
    const starts = [
      { kind: 'new' as const, nativeId: id },
      { kind: 'resume' as const, nativeId: id },
      { kind: 'fork' as const, fromNativeId: id }
    ]
    for (const start of starts) {
      for (const posture of postures) {
        const argv = claudeLaunchArgs(start, {
          harnuSessionId: 'row',
          cwd: '/work/example-web',
          model: 'sonnet',
          effort: 'high',
          posture,
          instructions: 'Harnu environment'
        })
        for (const f of flagsOf(argv)) expect(declaredFlags, f).toContain(f)
      }
      for (const f of flagsOf(claudeSessionArgs(start))) expect(declaredFlags, f).toContain(f)
    }
  })

  it('every boot-config field the launch form offers', () => {
    const argv = buildClaudeArgs([], {
      model: 'opus',
      effort: 'high',
      permissionMode: 'plan',
      agent: 'reviewer',
      fromPr: '12',
      name: 'n',
      settings: '{}',
      settingSources: 'user',
      systemPrompt: 's',
      appendSystemPrompt: 'a',
      addDirs: ['/work/x'],
      allowedTools: ['Read'],
      disallowedTools: ['Bash'],
      mcpConfig: ['/work/mcp.json'],
      chrome: true,
      ide: true,
      verbose: true,
      bare: true,
      safeMode: true,
      strictMcpConfig: true,
      dangerouslySkipPermissions: true,
      remoteControl: true
    })
    const used = flagsOf(argv)
    expect(used.length).toBeGreaterThan(15)
    for (const f of used) expect(declaredFlags, f).toContain(f)
    for (const f of flagsOf(buildClaudeArgs([], { chrome: false }))) {
      expect(declaredFlags, f).toContain(f)
    }
  })

  it('every headless flag', () => {
    for (const f of Object.values(CLAUDE_HEADLESS_FLAG).filter((x) => x !== '--')) {
      expect(declaredFlags, f).toContain(f)
    }
  })

  it('the hook events the installer subscribes to are exactly the declared ones', () => {
    const installed = Object.keys(buildHookConfig(1, 't')).sort()
    expect(installed).toEqual(CLAUDE_DECLARED_HOOK_EVENTS.map((h) => h.event).sort())
  })
})

describe('parseHelp', () => {
  const help = [
    'Usage: claude [options] [command] [prompt]',
    '',
    'Arguments:',
    '  prompt                                Your prompt',
    '',
    'Options:',
    '  --add-dir <directories...>            More directories',
    '  --allowedTools, --allowed-tools <tools...>',
    '      Comma or space-separated list (e.g. "Bash(git *)',
    '      Edit") and --not-a-flag in prose',
    '  -p, --print                           Print response and exit (see --output-format)',
    '  --bg, --background                    Start in the background',
    '',
    'Commands:',
    '  plugin|plugins                        Manage plugins',
    '  stop|kill <id>                        Stop a background session',
    '  init|new [options] <name>             Scaffold'
  ].join('\n')

  it('reads option and command names, aliases included, and ignores prose', () => {
    expect(parseHelp(help)).toEqual({
      options: [
        '--add-dir',
        '--allowed-tools',
        '--allowedTools',
        '--background',
        '--bg',
        '--print',
        '-p'
      ],
      commands: ['init', 'kill', 'new', 'plugin', 'plugins', 'stop']
    })
  })

  it('a page with no sections reads as empty', () => {
    expect(parseHelp('error: unknown option')).toEqual({ options: [], commands: [] })
  })
})

describe('parseHookEvents', () => {
  it('reads the HOOK_EVENTS tuple of sdk.d.ts', () => {
    const dts = "export declare const HOOK_EVENTS: readonly ['Stop', 'PreToolUse', \"Stop\"];"
    expect(parseHookEvents(dts)).toEqual(['PreToolUse', 'Stop'])
  })
  it('null when there is no list', () => {
    expect(parseHookEvents('export {}')).toBeNull()
    expect(parseHookEvents('HOOK_EVENTS: readonly []')).toBeNull()
  })
})

describe('diffSurface and the drift report', () => {
  function release(edit: (s: ClaudeSurface) => void): ClaudeSurface {
    const s = structuredClone(snapshot)
    s.version = '2.1.400'
    edit(s)
    return s
  }

  it('the snapshot against itself: no break, nothing added, no issue', () => {
    const d = diffSurface(snapshot, snapshot)
    expect(hasBreak(d)).toBe(false)
    expect(hasAdditions(d)).toBe(false)
    expect(driftIssues(d)).toEqual([])
    expect(driftSummary(d, snapshot.hookEventsSource)).toContain('No change to the declared usage')
  })

  it('a removed declared flag, command and hook is a provider-break naming its capability', () => {
    const latest = release((s) => {
      s.options = s.options.filter((o) => o !== '--fork-session')
      s.commands.plugin = s.commands.plugin.filter((c) => c !== 'test')
      s.hookEvents = s.hookEvents!.filter((h) => h !== 'PermissionRequest')
    })
    const d = diffSurface(snapshot, latest)
    expect(d.removedDeclared.map((m) => `${m.kind}:${m.name}`)).toEqual([
      'flag:--fork-session',
      'command:plugin test',
      'hook:PermissionRequest'
    ])
    expect(d.removedOther).toEqual({ options: [], commands: [], hookEvents: [] })
    const [issue] = driftIssues(d, 'https://example.invalid/run/1')
    expect(issue.label).toBe('provider-break')
    expect(issue.title).toBe(driftIssueTitle('2.1.400', 'provider-break'))
    expect(issue.body).toContain('`--fork-session`')
    expect(issue.body).toContain('fork')
    expect(issue.body).toContain('answersApprovals')
    expect(issue.body).toContain('Run: https://example.invalid/run/1')
  })

  it('an addition is a provider-new-capability; a removal outside the usage files nothing', () => {
    const latest = release((s) => {
      s.options = [...s.options.filter((o) => o !== '--brief'), '--shiny'].sort()
      s.commands[''] = [...s.commands[''], 'teleport']
      s.hookEvents = [...s.hookEvents!, 'NewHook']
    })
    const d = diffSurface(snapshot, latest)
    expect(hasBreak(d)).toBe(false)
    expect(d.added).toEqual({
      options: ['--shiny'],
      commands: ['teleport'],
      hookEvents: ['NewHook']
    })
    expect(d.removedOther.options).toEqual(['--brief'])
    const issues = driftIssues(d)
    expect(issues.map((i) => i.label)).toEqual(['provider-new-capability'])
    expect(issues[0].body).toContain('`--shiny`')
    const summary = driftSummary(d, null)
    expect(summary).toContain('`--brief`')
    expect(summary).toContain('hooks not compared')
  })

  it('the same drift in a later release carries the same fingerprint; new drift a new one', () => {
    const drop = (s: ClaudeSurface): void => {
      s.options = s.options.filter((o) => o !== '--fork-session')
      s.options = [...s.options, '--shiny'].sort()
    }
    const first = driftIssues(diffSurface(snapshot, release(drop)))
    const later = release(drop)
    later.version = '2.1.401'
    const again = driftIssues(diffSurface(snapshot, later))
    expect(again.map((i) => i.title)).not.toEqual(first.map((i) => i.title))
    expect(again.map((i) => i.fingerprint)).toEqual(first.map((i) => i.fingerprint))
    expect(first[0].fingerprint).not.toBe(first[1].fingerprint)
    for (const issue of first) {
      expect(issue.fingerprint).toMatch(/^[0-9a-f]{16}$/)
      expect(issue.marker).toBe(driftIssueMarker(issue.label, issue.fingerprint))
      expect(issue.body).toContain(issue.marker)
    }
    const more = release((s) => {
      drop(s)
      s.options = [...s.options, '--shinier'].sort()
    })
    const [, added] = driftIssues(diffSurface(snapshot, more))
    expect(added.fingerprint).not.toBe(first[1].fingerprint)
  })

  it('a release whose hook list could not be read reports no hook removal', () => {
    const latest = release((s) => {
      s.hookEvents = null
      s.hookEventsSource = null
    })
    const d = diffSurface(snapshot, latest)
    expect(d.removedDeclared).toEqual([])
    expect(d.removedOther.hookEvents).toEqual([])
    expect(d.added.hookEvents).toEqual([])
  })

  it('buildSurface keeps every subcommand page under its own path', () => {
    const s = buildSurface({
      version: '1.0.0',
      topHelp: 'Options:\n  --x  y\nCommands:\n  plugin  p\n',
      subcommandHelp: { plugin: 'Commands:\n  list  l\n' }
    })
    expect(s.commands).toEqual({ '': ['plugin'], plugin: ['list'] })
    expect(hasCommand(s, 'plugin list')).toBe(true)
    expect(hasCommand(s, 'plugin test')).toBe(false)
    expect(hasCommand(s, 'mcp serve')).toBe(false)
    expect(s.hookEvents).toBeNull()
  })
})
