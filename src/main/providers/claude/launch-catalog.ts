/**
 * Claude Code's launch catalog (T545 D5, spec §5.13): the rows of the Startup form, moved verbatim
 * from `ClaudeBootForm.vue`'s former `SECTIONS`. Pure data. Claude's argv is still built by
 * `claude-args.ts#buildClaudeArgs` (its multi-value flags and the Harnu preamble do not fit a
 * one-flag-per-row builder), so these rows name no `flag`; the accumulate marks and the reserved
 * flags come from that file, so the form and the merge cannot disagree.
 */
import type { LaunchCatalog, LaunchRow } from '../../../shared/client-settings'
import { ACCUMULATE_LIST_KEYS, ACCUMULATE_TEXT_KEYS, DENYLISTED_FLAGS } from '../../claude-args'

const ACCUMULATE = new Set<string>([...ACCUMULATE_TEXT_KEYS, ...ACCUMULATE_LIST_KEYS])

function row(r: Omit<LaunchRow, 'labelKey' | 'hintKey'>): LaunchRow {
  return {
    ...r,
    ...(ACCUMULATE.has(r.key) ? { accumulate: true } : {}),
    labelKey: `claudeBoot.fields.${r.key}.label`,
    hintKey: `claudeBoot.fields.${r.key}.hint`
  }
}

/** The effort values the CLI accepts. */
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

export const CLAUDE_LAUNCH_CATALOG: LaunchCatalog = {
  endpoints: true,
  reservedFlags: [...DENYLISTED_FLAGS],
  sections: [
    {
      eyebrow: 'model',
      rows: [
        row({
          key: 'model',
          type: 'select',
          normalized: 'model',
          options: ['opus', 'sonnet', 'haiku', 'fable'].map((value) => ({ value }))
        }),
        row({
          key: 'effort',
          type: 'select',
          normalized: 'effort',
          options: EFFORTS.map((value) => ({ value }))
        }),
        // Permission-mode choices, mirrored from the installed `claude --help` (v2.1.x). No
        // `default`: the neutral "Default" pill already means "pass no flag". `dontAsk` is a mode
        // only Claude has, so it carries no Harnu posture.
        row({
          key: 'permissionMode',
          type: 'select',
          normalized: 'posture',
          options: [
            { value: 'acceptEdits', posture: 'accept-edits' },
            { value: 'auto', posture: 'auto' },
            { value: 'bypassPermissions', posture: 'bypass' },
            { value: 'manual', posture: 'ask' },
            { value: 'dontAsk', posture: null },
            { value: 'plan', posture: 'plan' }
          ]
        })
      ]
    },
    {
      eyebrow: 'integrations',
      rows: [
        row({ key: 'chrome', type: 'bool', negatable: true }),
        row({ key: 'ide', type: 'bool' })
      ]
    },
    {
      eyebrow: 'context',
      rows: [
        row({ key: 'appendSystemPrompt', type: 'textarea', normalized: 'instructions' }),
        row({ key: 'systemPrompt', type: 'textarea' }),
        row({ key: 'prePrompt', type: 'textarea' }),
        row({ key: 'addDirs', type: 'list' })
      ]
    },
    {
      eyebrow: 'tools',
      rows: [
        row({ key: 'allowedTools', type: 'list', normalized: 'toolAllow' }),
        row({ key: 'disallowedTools', type: 'list', normalized: 'toolDeny' })
      ]
    },
    {
      eyebrow: 'mcp',
      rows: [
        row({ key: 'mcpConfig', type: 'list', normalized: 'mcp' }),
        row({ key: 'strictMcpConfig', type: 'bool' })
      ]
    },
    {
      eyebrow: 'session',
      rows: [
        row({ key: 'agent', type: 'text' }),
        row({ key: 'name', type: 'text' }),
        row({ key: 'fromPr', type: 'text' }),
        row({ key: 'settings', type: 'text' }),
        row({ key: 'settingSources', type: 'text' })
      ]
    },
    {
      eyebrow: 'advanced',
      rows: [
        row({ key: 'verbose', type: 'bool' }),
        row({ key: 'bare', type: 'bool' }),
        row({ key: 'safeMode', type: 'bool' }),
        row({ key: 'extraArgs', type: 'extra', normalized: 'extraArgs' })
      ]
    },
    {
      eyebrow: 'danger',
      rows: [row({ key: 'dangerouslySkipPermissions', type: 'bool', danger: true })]
    }
  ]
}
