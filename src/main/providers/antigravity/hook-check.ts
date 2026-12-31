/**
 * The Windows self-check of Harnu's hook (T545 E10, delta 2). `hooks.json` can read `installed` while
 * the script never runs or cannot work (a Group Policy execution policy, Constrained Language Mode, a
 * missing PowerShell), and `agy` fails OPEN on a hook that fails. So Harnu runs the hook once: event
 * `PreToolUse`, no Harnu row, empty stdin. The script answers that with exactly `{}` and exit 0;
 * anything else means Harnu does not claim to answer approvals.
 *
 * What it proves: this PowerShell, with these arguments, runs this script to a reply. What it does
 * not: it goes neither through `agy` nor through `cmd.exe`, and makes no request to the bridge.
 *
 * A launch waits for a run in flight ({@link HookCheck.wait}), so no session starts on a pending
 * answer; the run gets 5 s, a third of what `agy` allows the whole hook. Boot and probes never wait.
 *
 * A pass is kept for the run of the app, per PowerShell path, script path and script content. A
 * failure is tried again at the next launch or app start, or by a probe once
 * {@link HOOK_CHECK_RETRY_MS} has passed: the listing timer probes every 30 s.
 */
import { sanitizeSpawnEnv } from '../../appimage-env'
import { adapterOwner, withOwner } from '../../monitor/stall-owner'
import { runFile } from '../../spawn-runner'
import {
  ANTIGRAVITY_HOOK_PS1,
  ANTIGRAVITY_ROW_ENV,
  HARNU_ANTIGRAVITY_ENDPOINT_ENV
} from './hook-script'
import { ANTIGRAVITY_PROVIDER_ID } from './provider-id'

export type HookCheckState = 'pending' | 'passed' | 'failed'

/** Runs a program to its end; rejects on a spawn error, a time-out or an exit that is not 0. */
export type HookRunner = (
  file: string,
  args: string[],
  opts: { env: NodeJS.ProcessEnv; cwd: string; stdin: string; timeout: number }
) => Promise<{ stdout: string }>

/** How long a probe leaves a failed check before it runs PowerShell again. */
export const HOOK_CHECK_RETRY_MS = 5 * 60_000

/** How long one run may take, and so the longest a launch is held. */
export const HOOK_CHECK_TIMEOUT_MS = 5_000

/** The real runner: the shared spawn runner (P11). */
export const runHookOnce: HookRunner = (file, args, opts) => runFile(file, args, opts)

/** Harnu's environment for the run, without a row or an endpoint it may itself have inherited. */
function checkEnv(): NodeJS.ProcessEnv {
  const env = { ...sanitizeSpawnEnv(process.env, { execPath: process.execPath }) }
  delete env[ANTIGRAVITY_ROW_ENV]
  delete env[HARNU_ANTIGRAVITY_ENDPOINT_ENV]
  return env
}

export interface HookCheckDeps {
  run: HookRunner
  /** A run has ended and {@link HookCheck.state} says how. */
  settled: () => void
  log: (line: string) => void
  now?: () => number
}

export interface HookCheck {
  /** Start a run when one is due. Returns at once. `retryNow`: a launch is asking. */
  request(command: { file: string; args: string[] }, cwd: string, retryNow: boolean): void
  state(): HookCheckState
  /** Resolves when the run in flight, if any, has ended. */
  idle(): Promise<void>
  /** {@link idle}, but never later than {@link HOOK_CHECK_TIMEOUT_MS}: what a launch awaits. */
  wait(): Promise<void>
}

export function createHookCheck(deps: HookCheckDeps): HookCheck {
  const now = deps.now ?? Date.now
  const owner = adapterOwner(ANTIGRAVITY_PROVIDER_ID, 'hook-check')
  let key: string | null = null
  let state: HookCheckState = 'pending'
  let failedAt = 0
  let flight: Promise<void> | null = null

  function settle(of: string, passed: boolean, why: string): void {
    // A run for a command no longer asked about says nothing.
    if (of !== key) return
    withOwner(owner, 'job', () => {
      state = passed ? 'passed' : 'failed'
      if (!passed) {
        failedAt = now()
        deps.log(
          `[antigravity] Harnu's hook did not run as it should (${why}): approvals stay in the client`
        )
      }
      deps.settled()
    })
  }

  function start(of: string, command: { file: string; args: string[] }, cwd: string): void {
    const run = withOwner(owner, 'job', () =>
      deps.run(command.file, command.args, {
        env: checkEnv(),
        cwd,
        stdin: '',
        timeout: HOOK_CHECK_TIMEOUT_MS
      })
    )
    const mine: Promise<void> = run
      .then(
        (r) =>
          settle(of, r.stdout === '{}', `it printed ${JSON.stringify(r.stdout.slice(0, 200))}`),
        (err: unknown) => settle(of, false, String(err).slice(0, 300))
      )
      .finally(() => {
        if (flight === mine) flight = null
      })
    flight = mine
  }

  return {
    request(command, cwd, retryNow) {
      const next = [command.file, ...command.args, ANTIGRAVITY_HOOK_PS1].join('\0')
      if (next !== key) {
        key = next
        state = 'pending'
        start(next, command, cwd)
      } else if (
        state === 'failed' &&
        !flight &&
        (retryNow || now() - failedAt >= HOOK_CHECK_RETRY_MS)
      ) {
        start(next, command, cwd)
      }
    },
    state: () => state,
    idle: () => flight ?? Promise.resolve(),
    wait() {
      const run = flight
      if (!run) return Promise.resolve()
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, HOOK_CHECK_TIMEOUT_MS)
        const done = (): void => {
          clearTimeout(timer)
          resolve()
        }
        void run.then(done, done)
      })
    }
  }
}
