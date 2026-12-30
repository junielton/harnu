import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync
} from 'node:fs'
import { join } from 'node:path'

const STALE_SCRATCH_MS = 60 * 60 * 1000

/**
 * Names the build info after everything the compiler does not track by itself. TypeScript records
 * the content hash of every source file and its own version, but knows nothing of vue-tsc: a
 * different vue-tsc generates different code for the same `.vue` text, and the old build info
 * would still call that file unchanged. So any other installed package, tsconfig or Node version
 * gets a new, cold cache.
 *
 * @param {string[]} inputs contents of the files (and versions) the cache depends on, in order
 */
export function cacheKey(inputs) {
  const hash = createHash('sha256')
  for (const input of inputs) hash.update(`${Buffer.byteLength(input)}:`).update(input)
  return hash.digest('hex').slice(0, 16)
}

/**
 * Lends a run its own copy of the shared build info, and publishes it with an atomic rename.
 * Two typechecks in one checkout (a hook and a session, say) can therefore never read a file the
 * other has half written; the last one to finish wins, and each wrote a complete result.
 */
export function openCache(dir, project, key, pid = process.pid) {
  const shared = join(dir, `${project}.${key}.tsbuildinfo`)
  const scratch = join(dir, `${project}.${key}.${pid}.tmp.tsbuildinfo`)
  mkdirSync(dir, { recursive: true })
  if (existsSync(shared)) copyFileSync(shared, scratch)

  return {
    scratch,
    publish() {
      if (existsSync(scratch)) renameSync(scratch, shared)
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (!name.startsWith(`${project}.`) || path === shared) continue
        const isScratch = name.endsWith('.tmp.tsbuildinfo')
        if (!isScratch || isStale(path)) rmSync(path, { force: true })
      }
    },
    discard() {
      rmSync(scratch, { force: true })
    }
  }
}

function isStale(path) {
  const stat = statSync(path, { throwIfNoEntry: false })
  return stat !== undefined && Date.now() - stat.mtimeMs > STALE_SCRATCH_MS
}
