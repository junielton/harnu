import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

const SHARED = '.format-cache'
const SCRATCH_SUFFIX = '.tmp'
const STALE_SCRATCH_MS = 60 * 60 * 1000

/**
 * Lends a run its own copy of the shared cache and publishes it with an atomic rename. Prettier
 * writes its cache in place and refuses to start on one that is not valid JSON, so without this a
 * run stopped halfway through the write would fail every later format check in the checkout.
 */
export function openCache(dir, pid = process.pid) {
  const shared = join(dir, SHARED)
  const scratch = join(dir, `${SHARED}.${pid}${SCRATCH_SUFFIX}`)
  mkdirSync(dir, { recursive: true })
  for (const name of readdirSync(dir)) {
    if (name.endsWith(SCRATCH_SUFFIX) && isStale(join(dir, name)))
      rmSync(join(dir, name), { force: true })
  }
  const cached = readValid(shared)
  if (cached !== null) writeFileSync(scratch, cached)

  return {
    scratch,
    /** A failed check is published too: Prettier never caches a file it found unformatted. */
    close() {
      if (readValid(scratch) !== null) renameSync(scratch, shared)
      rmSync(scratch, { force: true })
    }
  }
}

function readValid(path) {
  try {
    const text = readFileSync(path, 'utf8')
    JSON.parse(text)
    return text
  } catch {
    return null
  }
}

function isStale(path) {
  const stat = statSync(path, { throwIfNoEntry: false })
  return stat !== undefined && Date.now() - stat.mtimeMs > STALE_SCRATCH_MS
}
