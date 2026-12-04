/**
 * The OS temp directory, with symlinks resolved.
 *
 * On macOS `os.tmpdir()` is `/var/folders/...`, and `/var` is a symlink to `/private/var`.
 * Production code realpaths folders before comparing them (`normalizePath`, `git worktree list`,
 * a child's `cwd`), so a fixture built under the unresolved spelling compares unequal to the
 * same folder seen through production. On Linux `/tmp` is real and this is a no-op.
 *
 * Tests build fixtures through this helper; `tests/no-bare-tmpdir.test.ts` bans a bare
 * `tmpdir()` elsewhere in `tests/`.
 */

import { mkdtempSync, realpathSync } from 'node:fs'
import { mkdtemp, realpath } from 'node:fs/promises'
import * as os from 'node:os'
import { join } from 'node:path'

/** `os.tmpdir()` with symlinks resolved (`/private/var/...` on macOS). */
export function realTmpdir(): string {
  return realpathSync(os.tmpdir())
}

/** A fresh temp directory under the real tmpdir; the returned path is itself resolved. */
export function mkRealTmp(prefix: string): string {
  return realpathSync(mkdtempSync(join(realTmpdir(), prefix)))
}

/** Async twin of {@link mkRealTmp}. */
export async function mkRealTmpAsync(prefix: string): Promise<string> {
  return realpath(await mkdtemp(join(realTmpdir(), prefix)))
}
