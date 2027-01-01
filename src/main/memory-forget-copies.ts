/**
 * Forget, for the copies of session text under `userData` that are not the prompt index or the
 * command log: the handoff snapshots, the digest state and Your move. A session counts as gone
 * when no transcript of Claude's holds its id. `hot.md` and the session summaries stay.
 *
 * Not erased, since they hold no transcript text: the injection record, the memory runner's state,
 * the turn, parity and audit ledgers.
 */
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { app } from 'electron'
import { probeGitMeta } from './git-probe'
import { shortSessionId } from './mcp/digest-core'
import { isDigestName, resolveMemoryCheckout } from './mcp/memory-core'
import { MemoryNotFollowedError } from './mcp/memory-folder-link'
import { resolveMemoryLocation } from './mcp/memory-store'
import { adapterFor } from './adapter-registry'
import { forgetSnapshotQuotes } from './memory-handoff'
import type { YourMoveCard } from './your-move/core'
import { LABELS_FILE, STATE_FILE, forgetYourMove, getYourMoveStore } from './your-move/store'

const missing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ENOENT'

const names = (dir: string): Promise<string[]> =>
  fs.readdir(dir).catch((err) => {
    if (missing(err)) return []
    throw err
  })

/** The ids of every transcript there is. Rejects when they cannot be listed. */
async function transcriptIds(): Promise<Set<string>> {
  const listed = await adapterFor().transcriptIds?.()
  // "Could not look" must never read as "nothing is there".
  if (!listed) throw new Error('the transcripts could not be listed')
  return new Set(listed)
}

/** Where the memory is; a closed one still has its copies erased, and none of its pages listed. */
async function memoryOf(checkout: string): Promise<{ memoryDir: string; open: boolean }> {
  try {
    return { memoryDir: (await resolveMemoryLocation(checkout)).memoryDir, open: true }
  } catch (err) {
    if (err instanceof MemoryNotFollowedError)
      return { memoryDir: err.place.memoryDir, open: false }
    throw err
  }
}

export async function forgetCopies(checkout: string): Promise<void> {
  const present = await transcriptIds()
  const present8 = new Set([...present].map(shortSessionId))
  const { memoryDir, open } = await memoryOf(checkout)
  // The sessions this repository's memory has a summary of, as `<date>-<id8>.md`.
  const summarized = new Set<string>()
  for (const dir of open ? ['sessions', 'archive'] : []) {
    for (const name of await names(path.join(memoryDir, dir))) {
      if (isDigestName(name)) summarized.add(name.slice(11).replace(/(-\d+)?\.md$/, ''))
    }
  }
  const ofRepo = new Map<string, boolean>()
  const inRepo = async (folder: string): Promise<boolean> =>
    resolveMemoryCheckout(folder, (await probeGitMeta(folder)).repoId) === checkout

  const userData = app.getPath('userData')
  const done = await Promise.allSettled([
    forgetSnapshotQuotes(memoryDir, (id8) => present8.has(id8)),
    import('./memory-digest').then(({ forgetDigestText }) =>
      forgetDigestText((id) => !present.has(id) && summarized.has(shortSessionId(id)))
    ),
    (async () => {
      for (const card of getYourMoveStore()?.state().cards ?? []) {
        if (!ofRepo.has(card.folder)) ofRepo.set(card.folder, await inRepo(card.folder))
      }
      // A removed worktree's folder places nowhere; its summary still says whose session it was.
      const gone = (card: YourMoveCard): boolean =>
        !!card.sessionId &&
        !present.has(card.sessionId) &&
        (summarized.has(shortSessionId(card.sessionId)) || ofRepo.get(card.folder) === true)
      await forgetYourMove(
        { state: path.join(userData, STATE_FILE), labels: path.join(userData, LABELS_FILE) },
        gone
      )
    })()
  ])
  const failed = done.find((d) => d.status === 'rejected')
  if (failed) throw failed.reason
}
