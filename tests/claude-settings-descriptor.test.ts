/**
 * T545 D5 (plan Task 3): Claude's launch catalog and config descriptor live with its adapter, and
 * say exactly what the form, the argv builder and the settings.json allowlist did before the move.
 */
import { describe, it, expect } from 'vitest'
import { CLAUDE_LAUNCH_CATALOG } from '../src/main/providers/claude/launch-catalog'
import { claudeConfigDescriptor } from '../src/main/providers/claude/config-descriptor'
import { CLAUDE_CLIENT_STATICS } from '../src/main/providers/claude/adapter'
import {
  DENYLISTED_FLAGS,
  ACCUMULATE_LIST_KEYS,
  ACCUMULATE_TEXT_KEYS
} from '../src/main/claude-args'
import { ALLOWED_SETTINGS_PATHS } from '../src/main/claude-settings'

const rows = CLAUDE_LAUNCH_CATALOG.sections.flatMap((s) => s.rows)

describe("Claude's launch catalog", () => {
  it('keeps the sections and fields of the form, in order', () => {
    expect(
      CLAUDE_LAUNCH_CATALOG.sections.map((s) => [s.eyebrow, s.rows.map((r) => r.key)])
    ).toEqual([
      ['model', ['model', 'effort', 'permissionMode']],
      ['integrations', ['chrome', 'ide']],
      ['context', ['appendSystemPrompt', 'systemPrompt', 'prePrompt', 'addDirs']],
      ['tools', ['allowedTools', 'disallowedTools']],
      ['mcp', ['mcpConfig', 'strictMcpConfig']],
      ['session', ['agent', 'name', 'fromPr', 'settings', 'settingSources']],
      ['advanced', ['verbose', 'bare', 'safeMode', 'extraArgs']],
      ['danger', ['dangerouslySkipPermissions']]
    ])
  })

  it('reserves the flags the argv builder strips', () => {
    expect(CLAUDE_LAUNCH_CATALOG.reservedFlags).toEqual([...DENYLISTED_FLAGS])
  })

  it('marks the accumulating fields the argv merge adds to the inherited value', () => {
    expect(
      rows
        .filter((r) => r.accumulate)
        .map((r) => r.key)
        .sort()
    ).toEqual([...ACCUMULATE_TEXT_KEYS, ...ACCUMULATE_LIST_KEYS].sort())
  })

  it("declares the six permission modes in today's order, each with its posture", () => {
    const mode = rows.find((r) => r.key === 'permissionMode')
    expect(mode?.normalized).toBe('posture')
    expect(mode?.options).toEqual([
      { value: 'acceptEdits', posture: 'accept-edits' },
      { value: 'auto', posture: 'auto' },
      { value: 'bypassPermissions', posture: 'bypass' },
      { value: 'manual', posture: 'ask' },
      { value: 'dontAsk', posture: null },
      { value: 'plan', posture: 'plan' }
    ])
  })

  it('takes a custom endpoint and rides the client list', () => {
    expect(CLAUDE_LAUNCH_CATALOG.endpoints).toBe(true)
    expect(CLAUDE_CLIENT_STATICS.settings?.launch).toBe(CLAUDE_LAUNCH_CATALOG)
  })
})

describe("Claude's config descriptor", () => {
  const d = claudeConfigDescriptor('/home/user')

  it('names ~/.claude/settings.json as JSON', () => {
    expect(d.files).toEqual([
      { id: 'settings', path: '/home/user/.claude/settings.json', format: 'json' }
    ])
  })

  it('writes exactly the paths the allowlist always allowed', () => {
    expect([...d.writable].sort()).toEqual([...ALLOWED_SETTINGS_PATHS].sort())
    expect(d.known.map((k) => k.path).sort()).toEqual([...d.writable].sort())
  })

  it('never lets a Harnu-owned key be written', () => {
    expect(d.ownedKeys).toEqual([
      'hooks',
      'statusLine',
      'statusLine_harnu',
      'statusLine_capy',
      'statusLine_om2tab'
    ])
    for (const k of d.ownedKeys)
      expect(d.writable.some((w) => w === k || w.startsWith(`${k}.`))).toBe(false)
  })
})
