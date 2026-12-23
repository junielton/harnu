/**
 * One real run of the closed call, for the two live tests (memory U3 AC-17, AC-38). The runtime
 * that spawns it in the app is a later slice; this is the same argv and environment.
 */

import { spawn } from 'node:child_process'
import {
  CLOSED_CALL_TIMEOUT_MS,
  closedCallArgv,
  closedCallEnv
} from '../../../../src/main/memory-runner/policy'
import { HARDCODED_ROUTING_DEFAULTS } from '../../../../src/main/routing-policy'

/** The app's environment, without what marks the test's own shell as a Claude Code session. */
const appEnv = (): Record<string, string | undefined> =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) =>
        !/^(CLAUDECODE$|CLAUDE_EFFORT$|CLAUDE_PID$|CLAUDE_CODE_(SESSION|CHILD|MESSAGING|ENTRYPOINT|BRIDGE|SUBAGENT|EXECPATH))/.test(
          k
        )
    )
  )

/** The environment a tick runs with. */
export const tickEnv = (): Record<string, string> => closedCallEnv(appEnv())

/** What the CLI printed, or `''` when it never ran. */
export function runClosedCall(
  input: string,
  cwd: string,
  env: Record<string, string> = tickEnv()
): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn('claude', closedCallArgv(HARDCODED_ROUTING_DEFAULTS.scout), {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: CLOSED_CALL_TIMEOUT_MS
    })
    let stdout = ''
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('close', () => resolve(stdout))
    child.on('error', () => resolve(stdout))
  })
}
