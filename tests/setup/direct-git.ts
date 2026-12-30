/**
 * macOS only: the folder of the git that `/usr/bin/git` starts.
 *
 * `/usr/bin/git` is a small launcher that asks Xcode's `xcrun` for the active developer folder on
 * every call and then runs the git in it. That lookup costs about three times what a short git
 * command takes, and the real-git tests make thousands of them. Putting the folder it finds just
 * before `/usr/bin` in the PATH runs the same binary without the detour. A git the developer put
 * earlier in the PATH (Homebrew) still comes first, and a test that sets its own PATH keeps the
 * launcher. The folder also holds other developer tools (make, python3), which skip their launcher too.
 */
import { execFileSync } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { delimiter, dirname } from 'node:path'

const LAUNCHER_DIR = '/usr/bin'

/** Null off macOS, or when no developer tools answer: the tests then run git as they always did. */
export function findGitBehindLauncher(platform: NodeJS.Platform = process.platform): string | null {
  if (platform !== 'darwin') return null
  try {
    const git = execFileSync('/usr/bin/xcrun', ['--find', 'git'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 30_000
    }).trim()
    accessSync(git, constants.X_OK)
    return dirname(git)
  } catch {
    return null
  }
}

/** `path` with `dir` just before the launcher's folder; unchanged when that folder is not there. */
export function withDirectGit(path: string, dir: string): string {
  const dirs = path.split(delimiter)
  const at = dirs.findIndex((d) => d.replace(/\/+$/, '') === LAUNCHER_DIR)
  if (at === -1 || dirs.includes(dir)) return path
  return [...dirs.slice(0, at), dir, ...dirs.slice(at)].join(delimiter)
}
