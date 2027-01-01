/**
 * The disk a memory's history takes (memory safe store S-2): git packs by the number of loose
 * objects, and a big page written often leaves hundreds of megabytes of them long before that. So a
 * history is packed by their size, with a cap on the memory git may use for it, and never while a
 * restore is at work on it.
 */

import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { createPageFile } from './atomic-write'
import { rawRm } from '../raw-fs'

/** Its lock, beside the history's own: one restore at a time, over every Harnu. */
export const restoreLockOf = (gitDir: string): string => path.join(gitDir, 'harnu-restore.lock')

/** A whole git directory of ours carries this file: it is written last. */
export const READY_FILE = 'harnu-ready'

/** What a Clear history builds, and where the old history stands while the two change places. */
export const nextOf = (gitDir: string): string => `${gitDir}.next`
export const oldOf = (gitDir: string): string => `${gitDir}.old`
/** Its mark, beside the history and not in it, while the two change places. */
export const clearMarkOf = (gitDir: string): string => `${gitDir}.clearing`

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

/** Whether a Clear history is at work on this history, here or in another Harnu. */
export async function clearAtWork(gitDir: string): Promise<boolean> {
  const mark = clearMarkOf(gitDir)
  const stat = await fs.stat(mark).catch(() => null)
  return !!stat && Date.now() - stat.mtimeMs < STALE_LOCK_MS && !(await lockOwnerGone(mark))
}

const isThere = (file: string): Promise<boolean> =>
  fs.stat(file).then(
    () => true,
    () => false
  )

const isWhole = (gitDir: string): Promise<boolean> => isThere(path.join(gitDir, READY_FILE))

const remove = (dir: string): Promise<void> => rawRm(dir, { recursive: true, force: true })

/** The half-written marks of a Harnu that was killed as it made one. */
async function dropHalfMarks(gitDir: string): Promise<void> {
  const root = path.dirname(gitDir)
  // As `createPageFile` names them: the mark's name, the writer's pid, then its own.
  const start = `.${path.basename(clearMarkOf(gitDir))}.`
  for (const name of await fs.readdir(root).catch((): string[] => [])) {
    if (!name.startsWith(start) || isPidAlive(Number(name.slice(start.length).split('.')[0]))) {
      continue
    }
    await fs.unlink(path.join(root, name)).catch(() => {})
  }
}

/**
 * Finish, or undo, a Clear history that was cut short: the old history or the new one stands, whole,
 * and nothing of the other is left.
 */
export async function finishClear(gitDir: string): Promise<void> {
  await dropHalfMarks(gitDir)
  const [mark, old, next] = [clearMarkOf(gitDir), oldOf(gitDir), nextOf(gitDir)]
  const left = await Promise.all([mark, old, next].map(isThere))
  if (!left.includes(true) || (await clearAtWork(gitDir))) return
  // Ours while we tidy, so that no Clear history starts under our feet.
  await fs.unlink(mark).catch(() => {})
  if (!(await createPageFile(mark, `${process.pid}\n`, 0o600))) return
  try {
    if ((await isThere(old)) && !(await isWhole(gitDir))) {
      // Only an empty folder someone started there: nothing with a file in it is removed.
      await fs.rmdir(gitDir).catch(() => {})
      await fs.rename((await isWhole(next)) ? next : old, gitDir).catch(() => {})
    }
    if (!(await isWhole(gitDir))) return
    await remove(old)
    await remove(next)
  } finally {
    await fs.unlink(mark).catch(() => {})
  }
}

/** What loose objects may take on disk before they are packed, in KiB. */
const LOOSE_LIMIT_KIB = 64 * 1024

/** The memory and the processor a `git` that packs may take. */
export const CAPS = [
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
