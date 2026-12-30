/**
 * What the global install may give a session Harnu did not launch (memory chapter 6, S-4). The route
 * checks the folder switch, then asks here.
 *
 * A claim is an empty file under `~/.harnu/handoff-claims/`, shared by every Harnu instance of this
 * machine: one instance creates it, and the others find it there.
 */

import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { resolveMemoryLocation } from './mcp/memory-store'
import { hasSnapshot } from './memory-handoff'
import { isSafeSessionId, sessionOrigin } from './session-records'

/** Which of the two hooks is about to answer. */
export type StartKind = 'boot' | 'recap'

/** A claim older than this was left by a crash, or is of an earlier compaction. */
const CLAIM_STALE_MS = 10_000
/** When a claim file is removed: well past stale, so none is taken away while two ask for it. */
const CLAIM_KEPT_MS = 60_000

/**
 * May the global hook answer this start at all? Only for a session no agent started, and only where
 * this machine has written a handoff for the repository.
 */
export async function globalStartAllowed({
  cwd,
  sessionId
}: {
  cwd: string
  sessionId: string
}): Promise<boolean> {
  if ((await sessionOrigin(sessionId)) !== 'yours') return false
  return hasSnapshot((await resolveMemoryLocation(cwd)).memoryDir)
}

/**
 * Take the one claim of this start, so two Harnu instances do not both answer it. A claim that went
 * stale is not replaced but followed by the next number, so two that both find it stale still ask for
 * the same new file, and one gets it. A claim that cannot be made is not given.
 */
export async function claimStart(
  sessionId: string,
  source: string,
  kind: StartKind
): Promise<boolean> {
  // Both go into a file name.
  if (!isSafeSessionId(sessionId) || !/^[a-z]+$/.test(source)) return false
  const dir = path.join(os.homedir(), '.harnu', 'handoff-claims')
  const key = `${sessionId}.${source}.${kind}.`
  try {
    await fs.mkdir(dir, { recursive: true })
    const claims = await Promise.all(
      (await fs.readdir(dir)).map(async (name) => ({
        name,
        // One removed since the listing was long stale.
        at: await fs.stat(path.join(dir, name)).then(
          (s) => s.mtimeMs,
          () => 0
        )
      }))
    )
    const mine = claims
      .filter((c) => c.name.startsWith(key))
      .map((c) => ({ n: Number(c.name.slice(key.length)) || 0, at: c.at }))
      .sort((a, b) => b.n - a.n)[0]
    const now = Date.now()
    if (mine && Math.abs(now - mine.at) < CLAIM_STALE_MS) return false
    await fs.writeFile(path.join(dir, `${key}${(mine?.n ?? 0) + 1}`), '', {
      flag: 'wx',
      mode: 0o600
    })
    await Promise.all(
      claims
        .filter((c) => Math.abs(now - c.at) > CLAIM_KEPT_MS)
        .map((c) => fs.rm(path.join(dir, c.name), { force: true }).catch(() => {}))
    )
    return true
  } catch {
    return false
  }
}
