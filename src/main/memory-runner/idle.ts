/**
 * Memory U3 S-4 — the idle gate. A tick waits while someone works in the repository or one of its
 * worktrees: a session with a transcript that is `working`, or whose transcript (a subagent's
 * included) moved in the last {@link QUIET_MS}. A run without session persistence has no
 * transcript, so the fleet model never lists it and it holds nothing back, the runner's own call
 * among them.
 */

import path from 'node:path'
import type { FolderEntry } from '../folder-model'
import { resolveMemoryCheckout } from '../mcp/memory-core'
import { getFleetFolders, getTaskState } from './seam'

/** How long a repository must have been quiet before a tick starts (D-3). */
export const QUIET_MS = 10 * 60_000

export type Activity = 'repo-working' | 'repo-recently-active'

function inRepo(folder: FolderEntry, checkout: string): boolean {
  if (folder.repoId) return resolveMemoryCheckout(folder.path, folder.repoId) === checkout
  return (folder.path + path.sep).startsWith(checkout + path.sep)
}

/** The folders of the repository the fleet model lists, its worktrees among them. */
export async function repoFolders(checkout: string): Promise<FolderEntry[]> {
  return (await getFleetFolders()).filter((folder) => inRepo(folder, checkout))
}

/** Why the repository whose main checkout is `checkout` is busy, or null when it is idle. */
export async function repoActivity(checkout: string, now: number): Promise<Activity | null> {
  const sessions = (await repoFolders(checkout)).flatMap((folder) => folder.sessions)
  if (sessions.some((s) => getTaskState(s.sessionId) === 'working')) return 'repo-working'
  const moved = sessions.some((s) =>
    [s, ...(s.agents ?? [])].some((t) => now - t.fileMtime < QUIET_MS)
  )
  return moved ? 'repo-recently-active' : null
}
