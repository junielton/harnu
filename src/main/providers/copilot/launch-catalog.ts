/**
 * Copilot CLI's launch options (T545 D5, plan D-3..D-5), read from `copilot --help` 1.0.124. The
 * form renders these rows generically; `buildCatalogArgs` turns the ones that name a flag into
 * argv, and every such flag is declared in `contract/contract.ts` so the drift watcher sees it.
 *
 * Model, effort and posture are the launch request's normalized fields (`launch-args.ts` writes
 * their flags). Tool allow and deny rules are per-session flags here; Harnu's own tool policy is
 * not, because the manifest declares no tool-policy launch yet.
 */
import type { LaunchCatalog, LaunchRow } from '../../../shared/client-settings'

const P = 'clientLaunch.copilot.fields'
const row = (r: Omit<LaunchRow, 'labelKey' | 'hintKey'>): LaunchRow => ({
  ...r,
  labelKey: `${P}.${r.key}.label`,
  hintKey: `${P}.${r.key}.hint`
})

/**
 * Copilot CLI's short flags that take a value (`-C <directory>`, `-i`, `-n`, `-p`, `-r [<value>]`).
 * Its parser (clap-style, probed on 1.0.124) reads the rest of a short cluster as such a flag's
 * value, so `stripReserved` stops looking for reserved flags there.
 */
export const COPILOT_VALUE_SHORT_FLAGS: readonly string[] = ['-C', '-i', '-n', '-p', '-r']

export const COPILOT_LAUNCH_CATALOG: LaunchCatalog = {
  endpoints: false,
  eyebrowPrefix: 'clientLaunch.sections',
  // Harnu owns these on Copilot's command line (D-5): the session id, resume, its hook plugin, the
  // first prompt, the pinned binary, and every mode that is not an interactive terminal session.
  reservedFlags: [
    '--session-id',
    '--resume',
    '-r',
    '--continue',
    '--plugin-dir',
    '-p',
    '--prompt',
    '-i',
    '--interactive',
    '--acp',
    '--connect',
    '--output-format',
    '--no-auto-update',
    '--help',
    '-h',
    '--version',
    '-v'
  ],
  sections: [
    {
      eyebrow: 'model',
      rows: [
        row({ key: 'model', type: 'text', normalized: 'model' }),
        row({
          key: 'effort',
          type: 'select',
          normalized: 'effort',
          options: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((value) => ({
            value
          }))
        }),
        row({
          key: 'posture',
          type: 'select',
          normalized: 'posture',
          options: [
            { value: 'ask', posture: 'ask', labelKey: 'clients.posture.ask' },
            { value: 'plan', posture: 'plan', labelKey: 'clients.posture.plan' },
            { value: 'bypass', posture: 'bypass', labelKey: 'clients.posture.bypass', danger: true }
          ]
        })
      ]
    },
    {
      eyebrow: 'context',
      rows: [
        row({ key: 'addDirs', type: 'list', accumulate: true, flag: '--add-dir' }),
        row({ key: 'agent', type: 'text', flag: '--agent' }),
        row({ key: 'noCustomInstructions', type: 'bool', flag: '--no-custom-instructions' })
      ]
    },
    {
      eyebrow: 'tools',
      rows: [
        row({
          key: 'toolAllow',
          type: 'list',
          normalized: 'toolAllow',
          accumulate: true,
          flag: '--allow-tool'
        }),
        row({
          key: 'toolDeny',
          type: 'list',
          normalized: 'toolDeny',
          accumulate: true,
          flag: '--deny-tool'
        }),
        row({ key: 'disableBuiltinMcps', type: 'bool', flag: '--disable-builtin-mcps' })
      ]
    },
    {
      eyebrow: 'advanced',
      rows: [
        row({
          key: 'experimental',
          type: 'bool',
          negatable: true,
          flag: '--experimental',
          negFlag: '--no-experimental'
        }),
        row({
          key: 'logLevel',
          type: 'select',
          flag: '--log-level',
          options: ['none', 'error', 'warning', 'info', 'debug', 'all'].map((value) => ({ value }))
        }),
        row({ key: 'extraArgs', type: 'extra', normalized: 'extraArgs' })
      ]
    }
  ]
}
