/**
 * Antigravity CLI's launch options (T545 E7), read from `agy --help` 1.5.30 and 1.6.1. As Copilot's
 * (`../copilot/launch-catalog.ts`): the form renders these rows generically, and `buildCatalogArgs`
 * turns the ones that name a flag into argv. Every such flag is declared in `contract/contract.ts`
 * so the drift watcher sees it.
 *
 * Model, effort and posture are the launch request's normalized fields (`launch-args.ts` writes
 * their flags). `agy` has no flag for a tool allow or deny list, so there is no such row.
 */
import type { LaunchCatalog, LaunchRow } from '../../../shared/client-settings'

const P = 'clientLaunch.antigravity.fields'
const row = (r: Omit<LaunchRow, 'labelKey' | 'hintKey'>): LaunchRow => ({
  ...r,
  labelKey: `${P}.${r.key}.label`,
  hintKey: `${P}.${r.key}.hint`
})

/** `agy`'s short flags that take a value: `-i` (--prompt-interactive) and `-r` (--conversation). */
export const ANTIGRAVITY_VALUE_SHORT_FLAGS: readonly string[] = ['-i', '-r']

/** The flags Harnu does not own, by whether the next argument is their value (1.5.30 help). */
export const ANTIGRAVITY_USER_VALUE_FLAGS: readonly string[] = [
  '--add-dir',
  '--agent',
  '--effort',
  '--log-file',
  '--mode',
  '--model',
  '--project'
]
export const ANTIGRAVITY_USER_BOOL_FLAGS: readonly string[] = [
  '--dangerously-skip-permissions',
  '--disable-slash-commands',
  '--new-project',
  '--sandbox'
]

export const ANTIGRAVITY_LAUNCH_CATALOG: LaunchCatalog = {
  endpoints: false,
  eyebrowPrefix: 'clientLaunch.sections',
  reservedFlags: [
    // Harnu's own launch: resume, the first prompt, the Ask posture and the shared server.
    '--conversation',
    '-r',
    '--resume',
    '-c',
    '--continue',
    '--prompt-interactive',
    '-i',
    '--settings',
    '--server',
    '--no-server',
    // Every mode that is not an interactive terminal session.
    '-p',
    '--print',
    '--prompt',
    '--print-timeout',
    '--output-format',
    '--input-format',
    '--json-schema',
    '--hub',
    '--hub-port',
    '--remote-agent',
    '--remote-control',
    // The rest.
    '--version',
    '--help',
    '-h'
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
          options: ['none', 'low', 'medium', 'high', 'xhigh', 'max'].map((value) => ({ value }))
        }),
        row({
          key: 'posture',
          type: 'select',
          normalized: 'posture',
          options: [
            { value: 'ask', posture: 'ask', labelKey: 'clients.posture.ask' },
            {
              value: 'accept-edits',
              posture: 'accept-edits',
              labelKey: 'clients.posture.accept-edits'
            },
            { value: 'auto', posture: 'auto', labelKey: 'clients.posture.auto' },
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
        row({ key: 'agent', type: 'text', flag: '--agent' })
      ]
    },
    {
      eyebrow: 'tools',
      rows: [row({ key: 'sandbox', type: 'bool', flag: '--sandbox' })]
    },
    {
      eyebrow: 'advanced',
      rows: [row({ key: 'extraArgs', type: 'extra', normalized: 'extraArgs' })]
    }
  ]
}
