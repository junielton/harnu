/**
 * Copilot CLI's drift watcher, the script half (T545 D1, spec §5.11 layer 3). Run with vite-node:
 *
 *   # Record the surface of an installed CLI (refreshes the contract's snapshot):
 *   npx vite-node scripts/provider-drift/copilot-drift.ts -- capture \
 *     --bin "$(command -v copilot)" --out src/main/providers/copilot/contract/surface.json
 *
 *   # Compare an installed CLI with the snapshot (what the scheduled workflow runs):
 *   npx vite-node scripts/provider-drift/copilot-drift.ts -- check \
 *     --bin <copilot> --out-dir <dir> [--run-url <url>]
 *
 * `check` writes `<out-dir>/surface.json`, `diff.json`, `summary.md` and `issues.json`, and exits 0
 * whatever it finds: drift is a report, never a failed run. It exits non-zero only when it cannot
 * read the CLI at all.
 *
 * The CLI runs with an empty temporary HOME and COPILOT_HOME and the auto-updater off, so it reads
 * no account, no settings and no credentials (the user's `~/.copilot` is never touched), and the
 * surface matches what a logged-out machine sees. No secret is read or needed. Copilot's help names
 * no hook list, so hook events are never compared.
 *
 * `check` also runs one interactive session, signed out, under a pseudo-terminal (`python3`'s `pty`:
 * the job installs with `--ignore-scripts`, so node-pty is not built), to check the undocumented
 * session lock the adapter's liveness rests on: claimed at spawn, gone at exit. A release that drops
 * it files a `provider-break` like a removed flag.
 */
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import {
  COPILOT_SESSION_LOCK,
  COPILOT_SURFACE_SUBCOMMANDS
} from '../../src/main/providers/copilot/contract/contract'
import { copilotDrift } from '../../src/main/providers/copilot/contract/drift-report'
import {
  buildCopilotSurface,
  diffCopilotSurface,
  type CopilotSurface
} from '../../src/main/providers/copilot/contract/surface'
import {
  sessionLockBreaks,
  withBehaviourBreaks,
  type SessionLockProbe
} from '../../src/main/providers/copilot/contract/session-lock'
import { parseCopilotVersion } from '../../src/main/providers/copilot/version'

const SNAPSHOT = resolve(__dirname, '../../src/main/providers/copilot/contract/surface.json')

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}

function runCopilot(bin: string, args: string[], home: string): string {
  return execFileSync(bin, args, {
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      HOME: home,
      COPILOT_HOME: join(home, '.copilot'),
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      COPILOT_AUTO_UPDATE: 'false',
      // A fixed width, so the help wraps the same way on every machine.
      COLUMNS: '80'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

function readSurface(bin: string): CopilotSurface {
  const home = mkdtempSync(join(tmpdir(), 'harnu-drift-home-'))
  try {
    const version = parseCopilotVersion(runCopilot(bin, ['--version'], home))
    if (!version) throw new Error('`copilot --version` printed no version')
    const subcommandHelp: Record<string, string> = {}
    for (const sub of COPILOT_SURFACE_SUBCOMMANDS) {
      subcommandHelp[sub] = runCopilot(bin, [sub, '--help'], home)
    }
    const surface = buildCopilotSurface({
      version,
      topHelp: runCopilot(bin, ['--help'], home),
      subcommandHelp,
      // T545 D5: the config keys, so a key the config tab edits that Copilot drops is a break.
      configHelp: runCopilot(bin, ['help', 'config'], home)
    })
    if (surface.options.length === 0) throw new Error('`copilot --help` listed no options')
    if (surface.configKeys?.length === 0) {
      throw new Error('`copilot help config` listed no config keys')
    }
    return surface
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

/**
 * Runs argv[1:] in a pseudo-terminal and throws its output away. The first SIGTERM hangs the child
 * up (as closing a terminal does); if it is still running 10 s later, it is killed.
 */
const PTY_HELPER = `
import os, pty, sys, signal, select, fcntl, termios, struct
pid, fd = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], sys.argv[1:])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 120, 0, 0))
def hangup(*_):
    os.kill(pid, signal.SIGHUP)
    signal.signal(signal.SIGALRM, lambda *_: os.kill(pid, signal.SIGKILL))
    signal.alarm(10)
signal.signal(signal.SIGTERM, hangup)
while True:
    try:
        r, _, _ = select.select([fd], [], [], 0.2)
        if r:
            os.read(fd, 65536)
    except (OSError, InterruptedError):
        pass
    try:
        done, _ = os.waitpid(pid, os.WNOHANG)
    except ChildProcessError:
        break
    if done:
        break
`

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * Starts one interactive session of `bin`, signed out, and reports whether it claimed its session
 * folder with the pinned lock and dropped it at exit. Throws only when the probe cannot run at all.
 */
export async function probeSessionLock(
  bin: string,
  opts: { claimMs?: number; exitMs?: number } = {}
): Promise<SessionLockProbe> {
  const claimMs = opts.claimMs ?? 30_000
  const exitMs = opts.exitMs ?? 20_000
  const home = mkdtempSync(join(tmpdir(), 'harnu-drift-lock-'))
  const id = randomUUID()
  const dir = join(home, '.copilot', 'session-state', id)
  const locks = (): string[] => {
    try {
      return readdirSync(dir).filter((n) => COPILOT_SESSION_LOCK.pattern.test(n))
    } catch {
      return []
    }
  }
  const child = spawn('python3', ['-c', PTY_HELPER, bin, '--session-id', id, '--no-auto-update'], {
    env: {
      HOME: home,
      COPILOT_HOME: join(home, '.copilot'),
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      COPILOT_AUTO_UPDATE: 'false',
      TERM: 'xterm-256color'
    },
    stdio: 'ignore'
  })
  let exited = false
  let failed: Error | null = null
  child.on('exit', () => (exited = true))
  child.on('error', (e) => ((failed = e), (exited = true)))
  try {
    let claimed = false
    for (const t0 = Date.now(); !exited && Date.now() - t0 < claimMs; await sleep(25)) {
      if (locks().length > 0) {
        claimed = true
        break
      }
    }
    if (failed) throw new Error(`could not start the pty helper: ${(failed as Error).message}`)
    child.kill('SIGTERM')
    for (const t0 = Date.now(); !exited && Date.now() - t0 < exitMs;) await sleep(50)
    if (!exited) {
      child.kill('SIGKILL')
      throw new Error('the probed session did not exit')
    }
    return { claimed, released: locks().length === 0 }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n'
}

async function main(argv: string[]): Promise<void> {
  const mode = argv.find((a) => a === 'capture' || a === 'check')
  const bin = arg(argv, '--bin')
  if (!mode || !bin) {
    console.error('usage: copilot-drift.ts capture|check --bin <copilot> ...')
    process.exit(2)
  }
  const surface = readSurface(bin)

  if (mode === 'capture') {
    writeFileSync(arg(argv, '--out') ?? SNAPSHOT, json(surface))
    console.log(`Recorded the surface of Copilot CLI ${surface.version}.`)
    return
  }

  const outDir = arg(argv, '--out-dir')
  if (!outDir) {
    console.error('check needs --out-dir')
    process.exit(2)
  }
  mkdirSync(outDir, { recursive: true })
  const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as CopilotSurface
  const lock = await probeSessionLock(bin)
  const diff = withBehaviourBreaks(diffCopilotSurface(snapshot, surface), sessionLockBreaks(lock))
  const issues =
    diff.from === diff.to && diff.removedDeclared.length === 0
      ? []
      : copilotDrift.driftIssues(diff, arg(argv, '--run-url'))
  writeFileSync(join(outDir, 'surface.json'), json(surface))
  writeFileSync(join(outDir, 'diff.json'), json(diff))
  writeFileSync(join(outDir, 'session-lock.json'), json(lock))
  writeFileSync(join(outDir, 'summary.md'), copilotDrift.driftSummary(diff, null))
  writeFileSync(join(outDir, 'issues.json'), json(issues))
  console.log(
    `Copilot CLI ${surface.version}: ${diff.removedDeclared.length} declared item(s) gone, ` +
      `${issues.length} issue(s) to file.`
  )
}

// Imported by a test, where it must not run.
if (!process.env.VITEST) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
}
