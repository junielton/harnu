/**
 * Generic atomic file write: write to a sibling temp file in the SAME
 * directory, then `rename()` over the target. On POSIX, `rename()` within one
 * filesystem is atomic — a concurrent reader that opens the target path
 * mid-write either sees the complete PRIOR content (the temp file hasn't been
 * renamed yet) or the complete NEW content (the rename already landed); it can
 * never observe a partial/truncated file.
 *
 * Extracted out of `mcp/server.ts` (T123 §3.1 AC15 / BUG-32) so the atomicity
 * itself is unit-testable without electron. Kept framework-free (node fs +
 * path + crypto only, no electron) so it runs in the `node` vitest env
 * (`tests/mcp-atomic-write.test.ts`), per ADR-0001 (pure-core / thin-shell) —
 * this module is the "near-pure" shell half: it does touch the filesystem,
 * but nothing electron- or app-state-dependent.
 */

import { constants, promises as fs } from 'node:fs'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'

/**
 * A temporary file of ours: `.<name>.<pid>.<uuid>.tmp`, or a card's
 * `<name>.harnu-tmp-<pid>-<n>.tmp` (without the last `.tmp` in an older Harnu).
 */
const TEMP_NAME =
  /(^\..*\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp|\.harnu-tmp-\d+-\d+(\.tmp)?)$/
/** Older than this, a temporary file belongs to a write that died, not to another instance's. */
const STALE_TEMP_MS = 60 * 60 * 1000
const SWEEP_EVERY_MS = 10 * 60 * 1000
const MAX_LINK_HOPS = 40

// The name is cut short so that a long page name does not push it past the file system's limit.
const tempFor = (target: string): string =>
  path.join(
    path.dirname(target),
    `.${path.basename(target).slice(0, 64)}.${process.pid}.${randomUUID()}.tmp`
  )

const codeOf = (err: unknown): string | undefined => (err as NodeJS.ErrnoException).code

/**
 * Write `body` to `targetPath` atomically. The temp file is created with
 * `mode` BEFORE the rename, so the target never exists — even momentarily —
 * with looser permissions than requested (the rename preserves the temp
 * file's own mode bits; it does not re-apply the destination's prior mode).
 * The `mode` passed to `writeFile` is masked by the process umask on POSIX
 * (same caveat the original non-atomic writer worked around), so an explicit
 * `chmod` re-asserts the exact bits on the temp file before it's renamed into
 * place — the target is never briefly world/group-readable.
 *
 * @param targetPath - absolute path of the final file.
 * @param body - full file content to write.
 * @param mode - POSIX file mode applied to the temp file (e.g. `0o600`).
 */
export async function atomicWriteFile(
  targetPath: string,
  body: string,
  mode: number
): Promise<void> {
  await replaceFile(targetPath, body, mode)
}

/** {@link atomicWriteFile}; without a `mode` the file gets what the umask gives. */
async function replaceFile(
  targetPath: string,
  body: string,
  mode: number | undefined,
  tmp = tempFor(targetPath)
): Promise<void> {
  // The initial write itself is inside the try — a hard failure partway
  // through (ENOSPC, EACCES, a killed write) can still leave a partial temp
  // file on disk, and that leak must be cleaned up exactly like a failed
  // chmod/rename below. Only a failure BEFORE any bytes landed (e.g. the
  // directory doesn't exist) makes the unlink a no-op, which `.catch(() => {})`
  // already tolerates.
  try {
    await fs.writeFile(tmp, body, mode === undefined ? {} : { mode })
    if (mode !== undefined) await fs.chmod(tmp, mode)
    await fs.rename(tmp, targetPath)
  } catch (err) {
    await fs.unlink(tmp).catch(() => {})
    throw err
  }
}

// ---- Memory pages -----------------------------------------------------------

/** Where a write to `file` lands: `file` itself, or what it links to, made yet or not. */
async function linkTarget(file: string, hops = 0): Promise<string> {
  const to = await fs.readlink(file).catch(() => null)
  if (to === null) return file
  if (hops === MAX_LINK_HOPS) {
    throw Object.assign(new Error(`ELOOP: too many links at ${file}`), { code: 'ELOOP' })
  }
  // A relative link counts from where its folder really is.
  return linkTarget(path.resolve(await fs.realpath(path.dirname(file)), to), hops + 1)
}

const swept = new Map<string, number>()

/** Removes the temporary files that writes which died with their process left in `dir`. */
async function sweepTemps(dir: string): Promise<void> {
  const now = Date.now()
  if (now - (swept.get(dir) ?? -Infinity) < SWEEP_EVERY_MS) return
  swept.set(dir, now)
  for (const name of await fs.readdir(dir).catch((): string[] => [])) {
    if (!TEMP_NAME.test(name)) continue
    const file = path.join(dir, name)
    const stat = await fs.lstat(file).catch(() => null)
    if (stat?.isFile() && now - stat.mtimeMs > STALE_TEMP_MS) await fs.unlink(file).catch(() => {})
  }
}

/**
 * Replace a page with `body`, whole or not at all. A link is written through and stays a link, a
 * page that is there keeps its mode, and a new one gets `newMode`, or what the umask gives.
 */
export async function writePageFile(
  file: string,
  body: string,
  newMode?: number,
  /** A temporary name of the caller's own, beside the target; {@link TEMP_NAME} must match it. */
  temp: (target: string) => string = tempFor
): Promise<void> {
  const target = await linkTarget(file)
  const there = await fs.stat(target).catch((err) => {
    if (codeOf(err) === 'ENOENT') return null
    throw err
  })
  // A page made read-only stays as it is: a rename would replace it.
  if (there) await fs.access(target, constants.W_OK)
  await sweepTemps(path.dirname(target))
  await replaceFile(target, body, there ? there.mode & 0o777 : newMode, temp(target))
}

/**
 * Create `file` with `body`, whole or not at all, and never over anything: written aside, then
 * hard-linked to its name. False when the name is taken.
 */
export async function createPageFile(file: string, body: string, mode?: number): Promise<boolean> {
  await sweepTemps(path.dirname(file))
  const tmp = tempFor(file)
  const options = { flag: 'wx', ...(mode === undefined ? {} : { mode }) }
  try {
    await fs.writeFile(tmp, body, options)
    if (mode !== undefined) await fs.chmod(tmp, mode)
    try {
      await fs.link(tmp, file)
    } catch (err) {
      if (codeOf(err) === 'EEXIST') return false
      // A file system with no hard links: an exclusive create overwrites nothing either.
      try {
        await fs.writeFile(file, body, options)
      } catch (failed) {
        if (codeOf(failed) === 'EEXIST') return false
        await fs.unlink(file).catch(() => {})
        throw failed
      }
      if (mode !== undefined) await fs.chmod(file, mode)
    }
    return true
  } finally {
    await fs.unlink(tmp).catch(() => {})
  }
}
