/**
 * Whether Claude Code's sandbox can start on this computer (ADR-0030). A bot runs commands only where it
 * can: macOS with `sandbox-exec`, Linux with `bwrap` and `socat` and a `bwrap` that starts. Native
 * Windows has none.
 */

import { execFile } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import * as path from 'node:path'

export type SandboxCheck =
  { ok: true } | { ok: false; why: 'missing' | 'cannot-start' | 'windows'; command?: string }

export interface SandboxProbeDeps {
  platform: NodeJS.Platform
  /** Whether an executable of that name (or absolute path) exists. */
  has: (name: string) => Promise<boolean>
  /** Whether the command ends with exit code 0. */
  runs: (cmd: string, args: string[]) => Promise<boolean>
}

const RUN_TIMEOUT_MS = 5_000

async function hasExecutable(name: string): Promise<boolean> {
  const candidates = path.isAbsolute(name)
    ? [name]
    : (process.env.PATH ?? '')
        .split(path.delimiter)
        .filter(Boolean)
        .map((dir) => path.join(dir, name))
  for (const c of candidates) {
    try {
      await access(c, constants.X_OK)
      return true
    } catch {
      // not here
    }
  }
  return false
}

const REAL_DEPS: SandboxProbeDeps = {
  platform: process.platform,
  has: hasExecutable,
  runs: (cmd, args) =>
    new Promise((resolve) => {
      execFile(cmd, args, { timeout: RUN_TIMEOUT_MS }, (err) => resolve(!err))
    })
}

/** The install command per package manager, tried in this order (contracts §4). */
const INSTALL: readonly [string, string][] = [
  ['apt-get', 'sudo apt-get install bubblewrap socat'],
  ['dnf', 'sudo dnf install bubblewrap socat'],
  ['pacman', 'sudo pacman -S bubblewrap socat'],
  ['zypper', 'sudo zypper install bubblewrap socat']
]

export async function checkSandbox(deps: SandboxProbeDeps = REAL_DEPS): Promise<SandboxCheck> {
  if (deps.platform === 'win32') return { ok: false, why: 'windows' }
  if (deps.platform === 'darwin') {
    return (await deps.has('/usr/bin/sandbox-exec')) ? { ok: true } : { ok: false, why: 'missing' }
  }
  if (!(await deps.has('bwrap')) || !(await deps.has('socat'))) {
    for (const [manager, command] of INSTALL) {
      if (await deps.has(manager)) return { ok: false, why: 'missing', command }
    }
    return { ok: false, why: 'missing' }
  }
  const started = await deps.runs('bwrap', ['--ro-bind', '/', '/', '--unshare-net', 'true'])
  return started ? { ok: true } : { ok: false, why: 'cannot-start' }
}
