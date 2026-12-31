/**
 * Antigravity CLI's config descriptor (T545 E7, plan E7-2): `~/.gemini/antigravity-cli/settings.json`
 * and the keys the config tab edits, a short and safe set. Types, values and defaults are the
 * vendor's schema (antigravity.google/schemas/v1/settings.json, read 2026-12-21), narrowed to what
 * `agy` 1.6.1 accepts (docs/studies/T545-E7-antigravity-settings-probe.md). Every known key is
 * declared usage, so a key the schema drops shows up as drift.
 *
 * `permissions` and `trustedWorkspaces` are never written: they are shown read-only in the raw
 * block. Every other key is kept byte for byte by the span writer (`client-config-writer.ts`).
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ConfigDescriptor, ConfigKeyDef } from '../../../shared/client-settings'
import { antigravityCliDir } from './paths'

const P = 'clientConfig.antigravity.fields'
const key = (k: Omit<ConfigKeyDef, 'labelKey' | 'descKey'>): ConfigKeyDef => ({
  ...k,
  labelKey: `${P}.${k.path}.label`,
  descKey: `${P}.${k.path}.desc`
})
const choices = (...values: string[]): Array<{ value: string }> =>
  values.map((value) => ({ value }))

const KNOWN: ConfigKeyDef[] = [
  key({ path: 'model', group: 'general', type: 'text' }),
  key({
    path: 'agentMode',
    group: 'permissions',
    type: 'select',
    default: 'auto',
    options: [
      { value: '', labelKey: 'clientConfig.antigravity.options.agentModeDefault' },
      ...choices('accept-edits', 'auto', 'plan')
    ]
  }),
  key({
    path: 'toolPermission',
    group: 'permissions',
    type: 'select',
    default: 'request-review',
    options: [
      ...choices('request-review', 'proceed-in-sandbox', 'strict'),
      { value: 'always-proceed', danger: true }
    ]
  }),
  key({ path: 'allowNonWorkspaceAccess', group: 'permissions', type: 'toggle', default: false }),
  key({ path: 'enableTerminalSandbox', group: 'permissions', type: 'toggle', default: false }),
  key({ path: 'notifications', group: 'interface', type: 'toggle', default: false }),
  key({ path: 'showThinking', group: 'interface', type: 'toggle', default: false }),
  key({
    path: 'verbosity',
    group: 'interface',
    type: 'select',
    default: 'medium',
    options: choices('high', 'medium', 'low')
  }),
  // A select, not a text field: `agy` 1.6.1 refuses a name outside these, although the schema allows
  // a custom one. A value already in the file that is not listed still shows.
  key({
    path: 'colorScheme',
    group: 'interface',
    type: 'select',
    default: 'terminal',
    options: choices(
      'terminal',
      'adaptive',
      'light',
      'dark',
      'tokyo night',
      'solarized light',
      'solarized dark',
      'colorblind-friendly light',
      'colorblind-friendly dark'
    )
  }),
  key({
    path: 'editorMode',
    group: 'interface',
    type: 'select',
    default: 'default',
    options: choices('default', 'vim')
  }),
  key({ path: 'historySize', group: 'interface', type: 'number', default: 2000, min: -1 })
]

export function antigravityConfigDescriptor(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): ConfigDescriptor {
  return {
    files: [
      { id: 'settings', path: join(antigravityCliDir(env, home), 'settings.json'), format: 'json' }
    ],
    groups: ['general', 'permissions', 'interface'],
    known: KNOWN,
    ownedKeys: [],
    writable: KNOWN.map((k) => k.path)
  }
}
