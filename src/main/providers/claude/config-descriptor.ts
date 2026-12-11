/**
 * Claude Code's config descriptor (T545 D5, spec §5.13): `~/.claude/settings.json`, the keys the
 * Claude config tab edits, and the keys Harnu manages there. Moved verbatim from the renderer's
 * former `SETTINGS_CATALOG` (issue #16).
 *
 * Claude publishes no machine-readable schema, so this list is hand-curated: a missing entry
 * degrades to "less pretty" (the raw block), never "lost setting". The write boundary stays
 * `claude-settings.ts#ALLOWED_SETTINGS_PATHS`, which the main process enforces on every patch;
 * `writable` is that set, and `tests/claude-settings-descriptor.test.ts` pins that `known` matches it.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ConfigDescriptor, ConfigKeyDef } from '../../../shared/client-settings'
import { ALLOWED_SETTINGS_PATHS } from '../../claude-settings'

const DOCS = 'https://docs.claude.com/en/docs/claude-code/settings'

const KNOWN: ConfigKeyDef[] = [
  {
    path: 'model',
    group: 'general',
    type: 'text',
    labelKey: 'claudeConfig.fields.model.label',
    descKey: 'claudeConfig.fields.model.desc',
    docs: DOCS
  },
  {
    path: 'cleanupPeriodDays',
    group: 'general',
    type: 'number',
    labelKey: 'claudeConfig.fields.cleanupPeriodDays.label',
    descKey: 'claudeConfig.fields.cleanupPeriodDays.desc',
    default: 30,
    min: 1,
    max: 3650,
    docs: DOCS
  },
  {
    path: 'includeCoAuthoredBy',
    group: 'general',
    type: 'toggle',
    labelKey: 'claudeConfig.fields.includeCoAuthoredBy.label',
    descKey: 'claudeConfig.fields.includeCoAuthoredBy.desc',
    default: true,
    docs: DOCS
  },
  {
    path: 'permissions.defaultMode',
    group: 'permissions',
    type: 'select',
    labelKey: 'claudeConfig.fields.defaultMode.label',
    descKey: 'claudeConfig.fields.defaultMode.desc',
    default: 'default',
    options: [
      { value: 'default', labelKey: 'claudeConfig.fields.defaultMode.optDefault' },
      { value: 'acceptEdits', labelKey: 'claudeConfig.fields.defaultMode.optAcceptEdits' },
      { value: 'plan', labelKey: 'claudeConfig.fields.defaultMode.optPlan' },
      { value: 'dontAsk', labelKey: 'claudeConfig.fields.defaultMode.optDontAsk' }
    ],
    docs: DOCS
  },
  {
    path: 'tui',
    group: 'interface',
    type: 'select',
    labelKey: 'claudeConfig.fields.tui.label',
    descKey: 'claudeConfig.fields.tui.desc',
    default: 'default',
    options: [
      { value: 'default', labelKey: 'claudeConfig.fields.tui.optDefault' },
      { value: 'fullscreen', labelKey: 'claudeConfig.fields.tui.optFullscreen' }
    ],
    docs: DOCS
  }
]

/** The status line and hooks are installed by Harnu; the `statusLine_*` keys are its backups (old names included). */
const OWNED_KEYS = [
  'hooks',
  'statusLine',
  'statusLine_harnu',
  'statusLine_capy',
  'statusLine_om2tab'
]

export function claudeConfigDescriptor(home: string = homedir()): ConfigDescriptor {
  return {
    files: [{ id: 'settings', path: join(home, '.claude', 'settings.json'), format: 'json' }],
    groups: ['general', 'permissions', 'interface'],
    known: KNOWN,
    ownedKeys: OWNED_KEYS,
    writable: [...ALLOWED_SETTINGS_PATHS]
  }
}
