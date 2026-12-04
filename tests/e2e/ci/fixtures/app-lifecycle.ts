import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { expect, type ElectronApplication, type Locator } from '@playwright/test'

/**
 * What an e2e spec needs to know that the app is ready and that it is gone, instead of guessing with a fixed
 * wait. Shared by the tabs shell specs (`agent-tabs`, `fleet-arrival`, `tab-groups`, `tab-panes`).
 */

/** The prompt of the shell the specs start: no user shell, no rc file, no first-run wizard eating a key. */
export const TEST_PROMPT = 'e2e-ready$ '

/**
 * Environment that makes a terminal pane run `/bin/sh` with {@link TEST_PROMPT}. Harnu starts `$SHELL` with no
 * arguments (an interactive, non-login shell), so `/bin/sh` reads no profile; `ENV` is emptied so it reads no rc
 * file either, and keeps the `PS1` it is given.
 */
export const TEST_SHELL_ENV: Record<string, string> = {
  SHELL: '/bin/sh',
  PS1: TEST_PROMPT,
  ENV: ''
}

/** Wait until the terminal shows the shell's prompt: from then on, typed keys reach the shell. */
export async function waitForPrompt(xterm: Locator, timeout = 20_000): Promise<void> {
  await expect
    .poll(
      async () => (await xterm.locator('.xterm-rows').innerText()).includes(TEST_PROMPT.trim()),
      {
        timeout
      }
    )
    .toBe(true)
}

/** Every process in the tree under `root` (the root included), read from `ps`. Empty when `ps` is unavailable. */
function processTree(root: number): number[] {
  let out: string
  try {
    out = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' })
  } catch {
    return [root]
  }
  const children = new Map<number, number[]>()
  for (const line of out.split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number)
    if (!pid || ppid === undefined || Number.isNaN(ppid)) continue
    const list = children.get(ppid) ?? []
    list.push(pid)
    children.set(ppid, list)
  }
  const tree: number[] = []
  const queue = [root]
  while (queue.length > 0) {
    const pid = queue.shift()!
    tree.push(pid)
    queue.push(...(children.get(pid) ?? []))
  }
  return tree
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Quit the app and wait until every process it started is gone: the renderer, the GPU and utility processes and
 * the shells of its terminals, which outlive a killed parent and keep writing in the temporary home (their
 * history, the app's last saves). The tree is read before the quit, while the parent links still point at it.
 */
export async function quitApp(app: ElectronApplication | undefined): Promise<void> {
  if (!app) return
  const proc = app.process()
  const tree = proc.pid ? processTree(proc.pid) : []
  // A live session or terminal keeps the app asking before it quits: stop waiting after a while.
  await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 10_000))])
  if (proc.exitCode === null) proc.kill('SIGKILL')
  for (const pid of tree) {
    if (alive(pid)) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // Gone between the check and the kill.
      }
    }
  }
  const deadline = Date.now() + 10_000
  while (tree.some(alive) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

/** Delete a spec's temporary home. A cleanup never turns a passed test red: a delete that still fails only logs. */
export function removeHome(home: string | undefined): void {
  if (!home) return
  try {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch (err) {
    console.warn(`e2e cleanup: could not delete ${home}: ${(err as Error).message}`)
  }
}
