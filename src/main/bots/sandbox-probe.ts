/**
 * Whether Claude Code's sandbox can start on this computer (ADR-0030). A bot runs commands only where it
 * can: macOS with `sandbox-exec`, Linux with `bwrap` and `socat`, a `bwrap` that starts, and a user
 * namespace that can be made inside it. Native Windows has none.
 */

import { access, constants } from 'node:fs/promises'
import * as path from 'node:path'
import { runFile } from '../spawn-runner'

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
    runFile(cmd, args, { timeout: RUN_TIMEOUT_MS }).then(
      () => true,
      () => false
    )
}

/** The install command per package manager, tried in this order (contracts §4). */
const INSTALL: readonly [string, string][] = [
  ['apt-get', 'sudo apt-get install bubblewrap socat'],
  ['dnf', 'sudo dnf install bubblewrap socat'],
  ['pacman', 'sudo pacman -S bubblewrap socat'],
  ['zypper', 'sudo zypper install bubblewrap socat']
]

/**
 * What Claude Code does once bubblewrap has started: its helper makes a user namespace of its own inside, to get
 * a pid and a mount namespace for the command (sandbox-runtime 0.0.84, `apply-seccomp`). A system can let
 * bubblewrap start and refuse that. Ubuntu's AppArmor rule for bubblewrap does (`bwrap-userns-restrict`: what
 * bubblewrap starts holds no capability), and every command of a bot then ends with "apply-seccomp: write
 * /proc/self/setgroups (nested userns is capability-restricted; [...])" (measured on Ubuntu 26.04 with 2.1.358).
 */
const INSIDE = [
  ...['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc'],
  ...['--unshare-user', '--unshare-pid', '--unshare-net'],
  ...['unshare', '--user', '--map-root-user', '--pid', '--fork', 'true']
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
  if (!started) return { ok: false, why: 'cannot-start' }
  // Without `unshare` (util-linux) there is nothing to ask with, and bubblewrap starting is all that is known.
  if (!(await deps.has('unshare'))) return { ok: true }
  return (await deps.runs('bwrap', INSIDE)) ? { ok: true } : { ok: false, why: 'cannot-start' }
}
