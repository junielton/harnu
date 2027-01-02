/**
 * Codex CLI's launch options (T545 F8). Harnu starts the thread over the app-server and the terminal
 * attaches with `--remote`, where most options of `codex resume` do nothing or end the terminal. Here
 * are only those seen to take effect in such a session (`evals/t545-codex/settings.mjs`, checks O).
 *
 * Model, effort and posture go with the thread (`thread-params.ts`). They are a new session's alone: a
 * conversation that is opened again keeps its own, and a posture sent with it would replace a
 * read-only one (checks K). What Codex forgets of them, Harnu gives back (`saved-settings.ts`).
 *
 * There is no extra-arguments row: nothing that is left takes effect. The reserved flags still guard
 * the terminal's argv (`server-spec.ts`).
 */
import {
  buildCatalogArgs,
  type ClientLaunchConfig,
  type LaunchCatalog,
  type LaunchRow
} from '../../../shared/client-settings'

const P = 'clientLaunch.codex.fields'
const row = (r: Omit<LaunchRow, 'labelKey' | 'hintKey'>): LaunchRow => ({
  ...r,
  labelKey: `${P}.${r.key}.label`,
  hintKey: `${P}.${r.key}.hint`
})

/** Codex CLI's short flags that take a value (`codex resume --help`, 0.180.0). */
export const CODEX_VALUE_SHORT_FLAGS: readonly string[] = ['-c', '-i', '-m', '-p', '-s', '-C', '-a']

export const CODEX_LAUNCH_CATALOG: LaunchCatalog = {
  endpoints: false,
  eyebrowPrefix: 'clientLaunch.sections',
  reservedFlags: [
    // Harnu's own: the server, the thread and its folder.
    '--remote',
    '--remote-auth-token-env',
    '--no-daemon',
    '--cd',
    '-C',
    '--worktree',
    '--last',
    '--all',
    // They go with the thread.
    '--model',
    '-m',
    // What Codex may do is the posture's and the operator's to say, never an argument's.
    '--sandbox',
    '-s',
    '--ask-for-approval',
    '-a',
    '--approve-for-me',
    '--dangerously-bypass-approvals-and-sandbox',
    '--dangerously-bypass-hook-trust',
    '--add-dir',
    '--search',
    '--config',
    '-c',
    '--profile',
    '-p',
    '--enable',
    '--disable',
    // Not a session.
    '--help',
    '-h',
    '--version',
    '-V'
  ],
  sections: [
    {
      eyebrow: 'model',
      rows: [
        row({ key: 'model', type: 'text', normalized: 'model', newOnly: true }),
        // Each model advertises its own levels, so any word is taken.
        row({
          key: 'effort',
          type: 'text',
          normalized: 'effort',
          suggestions: ['low', 'medium', 'high', 'xhigh'],
          newOnly: true
        }),
        row({
          key: 'posture',
          type: 'select',
          normalized: 'posture',
          newOnly: true,
          options: [
            { value: 'ask', posture: 'ask', labelKey: 'clients.posture.ask' },
            {
              value: 'read-only',
              posture: 'read-only',
              labelKey: 'clients.posture.read-only',
              noteKey: 'sessionLimits.readOnlyRules'
            },
            {
              value: 'bypass',
              posture: 'bypass',
              labelKey: 'clients.posture.bypass',
              danger: true,
              operatorOnly: true,
              riskKey: 'clientLaunch.codex.bypassRisk'
            }
          ]
        })
      ]
    },
    {
      eyebrow: 'advanced',
      rows: [row({ key: 'noAltScreen', type: 'bool', flag: '--no-alt-screen' })]
    }
  ]
}

/**
 * The terminal's options from the saved ones. `unlisted` is what the installed Codex's help no longer
 * lists: an option it does not know ends the terminal. Null, when nobody could say, passes none.
 */
export function codexCatalogArgs(
  options: ClientLaunchConfig,
  unlisted: readonly string[] | null
): string[] {
  if (unlisted === null) return []
  return buildCatalogArgs(CODEX_LAUNCH_CATALOG, options).filter(
    (arg) => !unlisted.includes(arg.split('=')[0])
  )
}
