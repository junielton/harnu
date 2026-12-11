import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Where Copilot CLI keeps its files on this machine: the ONE place these paths are spelled (T545 D1).
 *
 * Pure path arithmetic: no fs call, no cache. Harnu READS under this directory (session listing)
 * and writes only `settings.json`, one known key at a time, when the operator edits it in the config
 * tab (T545 D5, `client-config-writer.ts`). Harnu's own hook config lives in Harnu's user-data directory and
 * reaches a session through `--plugin-dir` (spec §5.11: owned config writes only).
 */

/** `$COPILOT_HOME`, else `~/.copilot` (`copilot help environment`). */
export function copilotHome(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): string {
  const fromEnv = env.COPILOT_HOME
  return fromEnv && fromEnv.length > 0 ? fromEnv : join(home, '.copilot')
}

/** `<copilotHome>/session-state`: one folder per session, named by its id. */
export function copilotSessionStateRoot(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): string {
  return join(copilotHome(env, home), 'session-state')
}
