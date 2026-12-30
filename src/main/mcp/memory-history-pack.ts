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
  if (await fs.stat(restoreLockOf(gitDir)).catch(() => null)) return
  const size = /^size: (\d+)/m.exec(await git(['count-objects', '-v']))?.[1]
  // Only the loose ones are packed here; `gc` joins the packs once there are many of them.
  if (Number(size) > limit) await git([...CAPS, 'repack', '-d', '-q'])
  await git([...CAPS, 'gc', '--auto', '-q'])
}
