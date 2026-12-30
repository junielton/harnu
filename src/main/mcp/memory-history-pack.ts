/**
 * The disk a memory's history takes (memory safe store S-2): git packs by the number of loose
 * objects, and a big page written often leaves hundreds of megabytes of them long before that. So a
 * history is packed by their size, with a cap on the memory git may use for it, and never while a
 * restore is at work on it.
 */

import { promises as fs } from 'node:fs'
import * as path from 'node:path'

/** Its lock, beside the history's own: one restore at a time, over every Harnu. */
export const restoreLockOf = (gitDir: string): string => path.join(gitDir, 'harnu-restore.lock')

/**
 * A lock of a history older than this is nobody's, whatever process has its number now: the
 * snapshot's lock and the restore's alike.
 */
export const STALE_LOCK_MS = 5 * 60_000

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The process that wrote a lock, when the lock says one and it is gone. */
export async function lockOwnerGone(lock: string): Promise<boolean> {
  const pid = Number(await fs.readFile(lock, 'utf8').catch(() => ''))
  return pid > 0 && !isPidAlive(pid)
}

/** Whether a restore holds this history. A lock left by one that died is removed. */
export async function restoreAtWork(gitDir: string): Promise<boolean> {
  const lock = restoreLockOf(gitDir)
  const stat = await fs.stat(lock).catch(() => null)
  if (!stat) return false
  if (Date.now() - stat.mtimeMs < STALE_LOCK_MS && !(await lockOwnerGone(lock))) return true
  await fs.unlink(lock).catch(() => {})
  return false
}

/** What loose objects may take on disk before they are packed, in KiB. */
const LOOSE_LIMIT_KIB = 64 * 1024

const CAPS = [
  'pack.threads=1',
  'pack.windowMemory=64m',
  'pack.deltaCacheSize=32m',
  'core.deltaBaseCacheLimit=32m',
  'core.packedGitWindowSize=32m',
  'core.packedGitLimit=256m'
].flatMap((c) => ['-c', c])

/** After a commit. `git` runs on the history at `gitDir`. */
export async function packHistory(
  gitDir: string,
  git: (args: string[]) => Promise<string>,
  limit = LOOSE_LIMIT_KIB
): Promise<void> {
  if (await restoreAtWork(gitDir)) return
  const size = /^size: (\d+)/m.exec(await git(['count-objects', '-v']))?.[1]
  // Only the loose ones are packed here; `gc` joins the packs once there are many of them.
  if (Number(size) > limit) await git([...CAPS, 'repack', '-d', '-q'])
  await git([...CAPS, 'gc', '--auto', '-q'])
}
