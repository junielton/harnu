/**
 * One temp directory per test run, removed when the run ends.
 *
 * Hundreds of test files make fixtures with `mkdtemp` and many never remove them: the suite had
 * left over a million folders in one machine's `$TMPDIR`. Instead of a cleanup in every file, this
 * global setup points the temp directory of the whole run (`TMPDIR`; `TEMP`/`TMP` on Windows) at a
 * root of its own before the first worker starts, so `os.tmpdir()`, `realTmpdir()` and every child
 * process land inside it, and removes that root at teardown.
 *
 * Used as `globalSetup` by the vitest configs (unit, perf) and by Playwright: both run it in the
 * parent process, hand its environment to the workers and call the returned function at the end.
 *
 * Roots are `<base>/hvt-<uid>/<pid>-XXXXXX`. The pid tells a root in use from one an interrupted
 * run left behind; the shared parent keeps that sweep from listing a crowded temp directory.
 */
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { readdir, rm } from 'node:fs/promises'
import * as os from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { findGitBehindLauncher } from './direct-git'

/** A root's name; anything else under the parent is not ours to remove. */
const ROOT_NAME = /^(\d+)-[A-Za-z0-9]{6}$/

/** Make this process's root under `base`. The path is resolved, and short: sockets live below it. */
export function createRunRoot(base: string): string {
  const parent = join(base, `hvt-${process.getuid?.() ?? 'u'}`)
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  return realpathSync(mkdtempSync(join(parent, `${process.pid}-`)))
}

/** True while the process runs. EPERM means it runs as somebody else. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Remove a root, including folders a test left without write permission. */
export async function removeRoot(root: string): Promise<void> {
  const remove = (): Promise<void> =>
    rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  try {
    await remove()
  } catch (err) {
    if (process.platform === 'win32') throw err
    await promisify(execFile)('chmod', ['-R', 'u+rwX', root]).catch(() => {})
    await remove()
  }
}

/** Remove the roots whose run is over. A root another run is using has a live pid and stays. */
export async function sweepStaleRoots(parent: string): Promise<void> {
  for (const name of await readdir(parent)) {
    const pid = ROOT_NAME.exec(name)?.[1]
    if (pid === undefined || isAlive(Number(pid))) continue
    // Another run may be sweeping the same root.
    await removeRoot(join(parent, name)).catch(() => {})
  }
}

/** macOS: `/tmp`, since `$TMPDIR` is 25 bytes longer and a socket path is capped at 104. */
function openRoot(): string {
  if (process.platform === 'darwin') {
    try {
      return createRunRoot('/tmp')
    } catch {
      // Not writable here (a sandbox): the normal temp directory still works.
    }
  }
  return createRunRoot(os.tmpdir())
}

export default async function setup(): Promise<() => Promise<void>> {
  const root = openRoot()
  await sweepStaleRoots(join(root, '..'))
  for (const name of ['TMPDIR', 'TEMP', 'TMP', 'HARNU_TEST_TMP_ROOT']) process.env[name] = root
  // Looked up once per run; `isolate-machine.ts` puts it in the PATH of the unit suite only.
  const gitDir = findGitBehindLauncher()
  if (gitDir) process.env.HARNU_TEST_GIT_DIR = gitDir
  return async () => {
    await removeRoot(root).catch((err) => console.warn(`[tmp-root] ${root} was not removed:`, err))
  }
}
