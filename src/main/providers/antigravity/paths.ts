import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

/**
 * Where Antigravity CLI keeps its files: the ONE place these paths are spelled (T545 E2).
 *
 * Pure path arithmetic: no fs call, no cache. Everything `agy` keeps, the sign-in included,
 * follows `$HOME`, and no flag or variable relocates it (E0, P-2, probed on 1.5.30). On Windows it is
 * `%USERPROFILE%`, Go's home folder there, and `HOME` is not read (T545 E10, unverified). Nothing in
 * this unit reads or writes there; E4 writes Harnu's own group in {@link antigravityHooksFile}
 * (plan D-1), E5 and E7 read under {@link antigravityCliDir}.
 */

const joinOn = (platform: NodeJS.Platform): typeof posix.join =>
  platform === 'win32' ? win32.join : posix.join

/** `$HOME/.gemini`, or `%USERPROFILE%\.gemini` on Windows. */
export function antigravityHome(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform
): string {
  const fromEnv = platform === 'win32' ? env.USERPROFILE : env.HOME
  return joinOn(platform)(fromEnv && fromEnv.length > 0 ? fromEnv : home, '.gemini')
}

/** `~/.gemini/config`: the global config, `hooks.json` among it. */
export function antigravityConfigDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform
): string {
  return joinOn(platform)(antigravityHome(env, home, platform), 'config')
}

/** `~/.gemini/config/hooks.json`: the global hooks file (named groups, merged in order). */
export function antigravityHooksFile(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform
): string {
  return joinOn(platform)(antigravityConfigDir(env, home, platform), 'hooks.json')
}

/** `~/.gemini/antigravity-cli`: conversations (`brain/<id>/`), settings and caches. */
export function antigravityCliDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform
): string {
  return joinOn(platform)(antigravityHome(env, home, platform), 'antigravity-cli')
}

/** `~/.gemini/antigravity-cli/brain`: one folder per conversation, created at its first prompt (P-10). */
export function antigravityBrainDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform
): string {
  return joinOn(platform)(antigravityCliDir(env, home, platform), 'brain')
}
