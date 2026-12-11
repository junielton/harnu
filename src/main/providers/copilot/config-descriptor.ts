/**
 * Copilot CLI's config descriptor (T545 D5, plan D-7): `$COPILOT_HOME/settings.json`, and the keys
 * the config tab edits, read from `copilot help config` 1.0.124. Every known key is declared usage:
 * the contract test checks each against the surface's `configKeys`, so a key Copilot drops shows up
 * as drift instead of a row that silently does nothing.
 *
 * Harnu owns no key here (its hooks reach a session through `--plugin-dir`), and `hooks` is never
 * edited from the tab: it is shown read-only in the raw block. Unknown keys, comments and spacing
 * are kept byte for byte by the span writer (`client-config-writer.ts`).
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ConfigDescriptor, ConfigKeyDef } from '../../../shared/client-settings'
import { copilotHome } from './paths'

const P = 'clientConfig.copilot.fields'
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
    path: 'effortLevel',
    group: 'general',
    type: 'select',
    options: choices('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max')
  }),
  key({
    path: 'defaultPermissionMode',
    group: 'permissions',
    type: 'select',
    default: 'manual',
    options: [{ value: 'manual' }, { value: 'assisted' }, { value: 'allow-all', danger: true }]
  }),
  key({ path: 'includeCoAuthoredBy', group: 'general', type: 'toggle', default: true }),
  key({ path: 'memory', group: 'general', type: 'toggle', default: true }),
  key({ path: 'autoUpdate', group: 'general', type: 'toggle', default: true }),
  key({
    path: 'theme',
    group: 'interface',
    type: 'select',
    default: 'github',
    options: choices('default', 'github', 'dim', 'high-contrast', 'colorblind')
  }),
  key({
    path: 'banner',
    group: 'interface',
    type: 'select',
    default: 'once',
    options: choices('always', 'never', 'once')
  }),
  key({ path: 'renderMarkdown', group: 'interface', type: 'toggle', default: true }),
  key({ path: 'beep', group: 'interface', type: 'toggle', default: false }),
  key({ path: 'notifications', group: 'interface', type: 'toggle', default: false })
]

export function copilotConfigDescriptor(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): ConfigDescriptor {
  return {
    files: [
      { id: 'settings', path: join(copilotHome(env, home), 'settings.json'), format: 'json' }
    ],
    groups: ['general', 'permissions', 'interface'],
    known: KNOWN,
    ownedKeys: [],
    writable: KNOWN.map((k) => k.path)
  }
}
