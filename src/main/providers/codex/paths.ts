/**
 * Where Codex CLI keeps its state, and the home Harnu gives it for a probe (T545 F4). Path
 * arithmetic only.
 *
 * Codex writes under its home even for `--version` (its `arg0` helper links), so a probe never runs
 * against the operator's `~/.codex`: it runs with both `CODEX_HOME` and `HOME` inside userData.
 */
import { posix, win32 } from 'node:path'

/** `$CODEX_HOME` when set and non-empty, else `<home>/.codex`. */
export function codexHome(
  env: Readonly<Record<string, string | undefined>>,
  home: string,
  platform: NodeJS.Platform
): string {
  return env.CODEX_HOME || (platform === 'win32' ? win32 : posix).join(home, '.codex')
}

export interface CodexProbeHome {
  codexHome: string
  home: string
}

/** The two folders under `userData` a probe runs in. */
export function codexProbeHome(
  userData: string,
  platform: NodeJS.Platform = process.platform
): CodexProbeHome {
  const path = platform === 'win32' ? win32 : posix
  const root = path.join(userData, 'codex', 'probe-home')
  return { codexHome: root, home: path.join(root, 'home') }
}
