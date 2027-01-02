/**
 * Codex CLI's config descriptor (T545 F8): `$CODEX_HOME/config.toml`, and the keys the Config tab shows.
 *
 * **Harnu never writes this file** (decision D-8). Codex can (`config/value/write`), and Harnu would use
 * it if it changed the edited key alone. On 0.180.0 it turns CRLF into LF in the whole file, drops the
 * comments above a removed key, and rewrites an inline table (`evals/t545-codex/settings.mjs`, checks W).
 *
 * Codex checks the type of every key below (checks C), so each is one it knows. A text that can be long
 * or private, such as `developer_instructions`, is not among them. A switch that Codex has on when nobody
 * sets it says so with `default` (read in the source of 0.180.0); the others are off then.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ConfigDescriptor, ConfigKeyDef } from '../../../shared/client-settings'
import { codexHome } from './paths'

const P = 'clientConfig.codex.fields'
/** `history.persistence` is `historyPersistence` in the locale files, where a dot is a level. */
const name = (path: string): string =>
  path.replace(/[._]([a-z])/g, (_, c: string) => c.toUpperCase())
const key = (k: Omit<ConfigKeyDef, 'labelKey' | 'descKey'>): ConfigKeyDef => ({
  ...k,
  labelKey: `${P}.${name(k.path)}.label`,
  descKey: `${P}.${name(k.path)}.desc`
})
const choices = (...values: string[]): Array<{ value: string }> =>
  values.map((value) => ({ value }))

export const CODEX_KNOWN_KEYS: readonly ConfigKeyDef[] = [
  key({ path: 'model', group: 'general', type: 'text' }),
  key({ path: 'model_reasoning_effort', group: 'general', type: 'text' }),
  key({
    path: 'model_reasoning_summary',
    group: 'general',
    type: 'select',
    options: choices('auto', 'concise', 'detailed', 'none')
  }),
  key({
    path: 'model_verbosity',
    group: 'general',
    type: 'select',
    options: choices('low', 'medium', 'high')
  }),
  key({
    path: 'history.persistence',
    group: 'general',
    type: 'select',
    options: choices('save-all', 'none')
  }),
  key({ path: 'check_for_update_on_startup', group: 'general', type: 'toggle', default: true }),
  key({
    path: 'approval_policy',
    group: 'permissions',
    type: 'select',
    options: [{ value: 'on-request' }, { value: 'never', danger: true }]
  }),
  key({
    path: 'approvals_reviewer',
    group: 'permissions',
    type: 'select',
    options: choices('user', 'auto_review')
  }),
  // It wins over the sandbox keys below (checks P). It can also name a profile of the operator's own.
  key({
    path: 'default_permissions',
    group: 'permissions',
    type: 'select',
    options: [
      { value: ':read-only' },
      { value: ':workspace' },
      { value: ':danger-full-access', danger: true }
    ]
  }),
  key({
    path: 'sandbox_mode',
    group: 'permissions',
    type: 'select',
    notUsedWith: 'default_permissions',
    options: [
      { value: 'read-only' },
      { value: 'workspace-write' },
      { value: 'danger-full-access', danger: true }
    ]
  }),
  key({
    path: 'sandbox_workspace_write.network_access',
    group: 'permissions',
    type: 'toggle',
    notUsedWith: 'default_permissions'
  }),
  key({
    path: 'sandbox_workspace_write.writable_roots',
    group: 'permissions',
    type: 'text',
    notUsedWith: 'default_permissions'
  }),
  key({
    path: 'web_search',
    group: 'permissions',
    type: 'select',
    options: choices('disabled', 'cached', 'indexed', 'live')
  }),
  key({ path: 'hide_agent_reasoning', group: 'interface', type: 'toggle' }),
  key({ path: 'tui.notifications', group: 'interface', type: 'toggle', default: true }),
  key({
    path: 'tui.alternate_screen',
    group: 'interface',
    type: 'select',
    options: choices('auto', 'always', 'never')
  })
]

export function codexConfigDescriptor(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): ConfigDescriptor {
  return {
    files: [
      {
        id: 'config',
        path: join(codexHome(env, home, process.platform), 'config.toml'),
        format: 'toml'
      }
    ],
    groups: ['general', 'permissions', 'interface'],
    known: [...CODEX_KNOWN_KEYS],
    ownedKeys: [],
    writable: [],
    readOnlyKey: 'clientConfig.codex.readOnly'
  }
}
