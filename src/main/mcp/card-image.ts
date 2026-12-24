/**
 * Reading an image an agent names, for a card (Automations P8 S-3).
 *
 * Harnu reads it with the operator's rights and puts the bytes where the agent can read them, so a path in
 * the repository must not lead to a file outside it. A name is judged by where it really is, and then
 * opened in a way that follows no link, so nothing can be swapped in between.
 */
import { constants, promises as fs, type Stats } from 'node:fs'
import * as path from 'node:path'
import { CARD_ASSET_MAX_BYTES } from '../roadmap-core'

export type ImageRead =
  | { ok: true; bytes: Buffer }
  | { ok: false; why: 'missing' | 'outside' | 'not-plain' }
  | { ok: false; why: 'too-large'; size: number }

/** macOS: no part of the path may be a link, not only the last. Node has no name for it. */
const O_NOFOLLOW_ANY = process.platform === 'darwin' ? 0x20000000 : 0
const FLAGS =
  constants.O_RDONLY | (O_NOFOLLOW_ANY || (constants.O_NOFOLLOW ?? 0)) | (constants.O_NONBLOCK ?? 0)

/** Read `source`, a plain file with one name, whose real place is in one of `roots`. */
export async function readCardImage(source: string, roots: readonly string[]): Promise<ImageRead> {
  let real: string
  let seen: Stats
  try {
    real = await fs.realpath(source)
    seen = await fs.lstat(real)
  } catch {
    return { ok: false, why: 'missing' }
  }
  const places = await Promise.all(roots.map((r) => fs.realpath(r).catch(() => null)))
  if (!places.some((r) => r !== null && real.startsWith(r + path.sep)))
    return { ok: false, why: 'outside' }

  const file = await fs.open(real, FLAGS).catch(() => null)
  if (!file) return { ok: false, why: 'not-plain' }
  try {
    const is = await file.stat()
    if (!is.isFile() || is.nlink !== 1 || is.ino !== seen.ino || is.dev !== seen.dev)
      return { ok: false, why: 'not-plain' }
    // Linux names the file that was really opened, so a folder swapped for a link shows here.
    if (process.platform === 'linux' && (await fs.readlink(`/proc/self/fd/${file.fd}`)) !== real)
      return { ok: false, why: 'outside' }
    if (is.size > CARD_ASSET_MAX_BYTES) return { ok: false, why: 'too-large', size: is.size }
    // No more than was measured, whatever is appended meanwhile.
    const bytes = Buffer.alloc(is.size)
    const { bytesRead } = await file.read(bytes, 0, is.size, 0)
    return { ok: true, bytes: bytes.subarray(0, bytesRead) }
  } catch {
    return { ok: false, why: 'not-plain' }
  } finally {
    await file.close()
  }
}
