import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Where Antigravity CLI keeps its files: the ONE place these paths are spelled (T545 E2).
 *
 * Pure path arithmetic: no fs call, no cache. Everything `agy` keeps, the sign-in included,
 * follows `$HOME`, and no flag or variable relocates it (E0, P-2, probed on 1.5.30). Nothing in
 * this unit reads or writes there; E4 writes Harnu's own group in {@link antigravityHooksFile}
 * (plan D-1), E5 and E7 read under {@link antigravityCliDir}.
 */

/** `$HOME/.gemini`. */
export function antigravityHome(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): string {
  const fromEnv = env.HOME
  return join(fromEnv && fromEnv.length > 0 ? fromEnv : home, '.gemini')
}

/** `~/.gemini/config`: the global config, `hooks.json` among it. */
export function antigravityConfigDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): string {
  return join(antigravityHome(env, home), 'config')
}

/** `~/.gemini/config/hooks.json`: the global hooks file (named groups, merged in order). */
export function antigravityHooksFile(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): string {
  return join(antigravityConfigDir(env, home), 'hooks.json')
}

/** `~/.gemini/antigravity-cli`: conversations (`brain/<id>/`), settings and caches. */
export function antigravityCliDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): string {
  return join(antigravityHome(env, home), 'antigravity-cli')
}

/** `~/.gemini/antigravity-cli/brain`: one folder per conversation, created at its first prompt (P-10). */
export function antigravityBrainDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): string {
  return join(antigravityCliDir(env, home), 'brain')
}
