/**
 * T545 D5 (spec §5.13): what a launch form shows is what the adapter declares, cut by the probed
 * manifest. A field whose gate is off is absent (never disabled), and a posture the CLI no longer
 * has is never shown or mapped to a near one.
 */
import { describe, it, expect } from 'vitest'
import {
  visibleLaunchSections,
  type ClientSettings,
  type LaunchSection
} from '../src/shared/client-settings'
import { capabilityGates, ALL_OFF_MANIFEST } from '../src/shared/capability-gates'
import { CLAUDE_MANIFEST_DEFAULTS } from '../src/main/providers/claude/adapter'
import type { CapabilityManifest } from '../src/shared/agent-adapter'

const SECTIONS: LaunchSection[] = [
  {
    eyebrow: 'model',
    rows: [
      { key: 'model', type: 'text', normalized: 'model', labelKey: 'l.model' },
      { key: 'effort', type: 'select', normalized: 'effort', labelKey: 'l.effort', options: [] },
      {
        key: 'mode',
        type: 'select',
        normalized: 'posture',
        labelKey: 'l.mode',
        options: [
          { value: 'manual', posture: 'ask' },
          { value: 'plan', posture: 'plan' },
          { value: 'dontAsk', posture: null }
        ]
      }
    ]
  },
  {
    eyebrow: 'context',
    rows: [{ key: 'append', type: 'textarea', normalized: 'instructions', labelKey: 'l.append' }]
  },
  {
    eyebrow: 'tools',
    rows: [
      { key: 'allow', type: 'list', normalized: 'toolAllow', labelKey: 'l.allow' },
      { key: 'deny', type: 'list', normalized: 'toolDeny', labelKey: 'l.deny' }
    ]
  },
  { eyebrow: 'mcp', rows: [{ key: 'mcp', type: 'list', normalized: 'mcp', labelKey: 'l.mcp' }] },
  { eyebrow: 'integrations', rows: [{ key: 'chrome', type: 'bool', labelKey: 'l.chrome' }] }
]
const SETTINGS: ClientSettings = {
  launch: { sections: SECTIONS, reservedFlags: [], endpoints: false },
  config: null
}

function manifest(patch: Partial<CapabilityManifest>): CapabilityManifest {
  return { ...structuredClone(CLAUDE_MANIFEST_DEFAULTS), ...patch }
}
const keys = (secs: LaunchSection[]): string[] => secs.flatMap((s) => s.rows.map((r) => r.key))

describe('visibleLaunchSections', () => {
  it('keeps every row the adapter declares when every gate is on', () => {
    expect(keys(visibleLaunchSections(SETTINGS, capabilityGates(manifest({}))))).toEqual([
      'model',
      'effort',
      'mode',
      'append',
      'allow',
      'deny',
      'mcp',
      'chrome'
    ])
  })

  it('removes the effort row when effortField is off, rather than disabling it', () => {
    const m = manifest({})
    m.launch = { ...m.launch, effort: false }
    expect(keys(visibleLaunchSections(SETTINGS, capabilityGates(m)))).not.toContain('effort')
  })

  it('hides a posture option the probe turned off and keeps a client-only one', () => {
    const m = manifest({})
    m.launch = { ...m.launch, postures: ['ask'] }
    const row = visibleLaunchSections(SETTINGS, capabilityGates(m))
      .flatMap((s) => s.rows)
      .find((r) => r.key === 'mode')
    expect(row?.options?.map((o) => o.value)).toEqual(['manual', 'dontAsk'])
  })

  it('drops the tool allow and deny rows when toolFields is off, with their section', () => {
    const secs = visibleLaunchSections(
      SETTINGS,
      capabilityGates(manifest({ toolRestriction: 'none' }))
    )
    expect(secs.map((s) => s.eyebrow)).not.toContain('tools')
  })

  it('drops instructions and MCP rows when environmentDoc and mcpVerbs are off, with their sections', () => {
    const m = manifest({
      instructionInjection: 'none',
      mcpRegistration: 'none',
      toolRestriction: 'none'
    })
    const secs = visibleLaunchSections(SETTINGS, capabilityGates(m))
    expect(secs.map((s) => s.eyebrow)).toEqual(['model', 'integrations'])
  })

  it('never drops a row that names no normalized field', () => {
    const secs = visibleLaunchSections(SETTINGS, capabilityGates(ALL_OFF_MANIFEST))
    expect(keys(secs)).toContain('chrome')
    expect(keys(secs)).toContain('model')
  })

  it('does not mutate the declared catalog', () => {
    const before = structuredClone(SETTINGS)
    const m = manifest({ toolRestriction: 'none' })
    m.launch = { ...m.launch, postures: [] }
    visibleLaunchSections(SETTINGS, capabilityGates(m))
    expect(SETTINGS).toEqual(before)
  })
})
