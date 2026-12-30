import { app, ipcMain, type BrowserWindow } from 'electron'
import * as path from 'node:path'
import {
  getSessionArchive,
  openSessionArchive,
  setSessionArchive,
  type SessionArchiveStore
} from './session-archive-core'
import { planArchiveSession } from './mcp/archive-session-core'
import { workerHoldsSession } from './automations/worker-holds'
import { getTaskStates } from './hook-bridge'
import { liveSessionKeys } from './pty'
import { holdsTarget, yourMoveGuardStore } from './your-move/guard'
import type { ArchivedSessions } from './gc/gc-gatherer'

/**
 * IPC shell for the main-process archive store (T655). The renderer hydrates its archive
 * set from `sessionArchive:get`, writes menu actions through `sessionArchive:set`, sends its
 * old `localStorage` ids once to `sessionArchive:importLegacy`, and listens for
 * `sessionArchive:changed` (the FULL set, so a missed event can never leave it stale).
 * The `archive_session` MCP verb reaches the same store through `getSessionArchive()`.
 */

const FILE_NAME = 'archived-sessions.json'
/** A sane ceiling on one renderer payload: it comes from `localStorage`, never trusted. */
const MAX_IDS_PER_CALL = 50_000

function idsOf(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_IDS_PER_CALL) return null
  return value.filter((v): v is string => typeof v === 'string' && v.length > 0)
}

export function registerSessionArchive(getWindow: () => BrowserWindow | null): void {
  const ready: Promise<SessionArchiveStore> = openSessionArchive(
    path.join(app.getPath('userData'), FILE_NAME)
  ).then((store) => {
    setSessionArchive(store)
    store.onChange(() => {
      const win = getWindow()
      if (win && !win.isDestroyed()) {
        win.webContents.send('sessionArchive:changed', { ids: [...store.ids()] })
      }
    })
    return store
  })

  ipcMain.handle('sessionArchive:get', async () => {
    const store = await ready
    return { ids: [...store.ids()], legacyImported: store.legacyImported() }
  })

  ipcMain.handle('sessionArchive:set', async (_e, payload: unknown) => {
    const p = payload as { sessionIds?: unknown; archived?: unknown } | null
    const sessionIds = idsOf(p?.sessionIds)
    if (!sessionIds || typeof p?.archived !== 'boolean') return { ok: false as const }
    const store = await ready
    // Automations P6: a live worker's session stays, whoever asks. The window says so itself.
    if (p.archived) await store.archive(sessionIds.filter((id) => !workerHoldsSession(id)))
    else await store.unarchive(sessionIds)
    return { ok: true as const, ids: [...store.ids()] }
  })

  ipcMain.handle('sessionArchive:importLegacy', async (_e, payload: unknown) => {
    const p = payload as { sessionIds?: unknown } | null
    const sessionIds = idsOf(p?.sessionIds)
    if (!sessionIds) return { ok: false as const }
    const store = await ready
    const res = await store.importLegacy(sessionIds)
    return { ok: true as const, imported: res.imported, ids: [...store.ids()] }
  })
}

/** How long an archive waits for the session's process to end before its bundle is put back. */
const ARCHIVE_SETTLE_MS = 10_000

/**
 * Archives idle sessions on Harnu's own behalf, as Cleanup does for the session that opened a merged
 * or closed PR (clean-worktree-on-pr-merge, R-3):
 * the same store, and the same refusals decided inside its write, as `archive_session` (working or
 * waiting for input, an open Your move card). Then waits up to {@link ARCHIVE_SETTLE_MS} for each
 * archived session's process to end, and says which ones still run.
 */
export async function archiveIdleSessions(sessionIds: string[]): Promise<ArchivedSessions> {
  const store = getSessionArchive()
  if (!store || sessionIds.length === 0) return { archived: new Set(), running: new Set() }
  const guard = await yourMoveGuardStore()
  const plan = await store.transact((archived) => {
    const states = getTaskStates()
    const withCard = new Set(
      guard
        ? guard
            .state()
            .cards.filter(holdsTarget)
            .flatMap((c) => (c.sessionId ? [c.sessionId] : []))
        : []
    )
    const p = planArchiveSession(sessionIds, false, {
      archived,
      // The gather found each one open in a known worktree; the folder gate is the MCP verb's.
      folderOf: () => '',
      isDenied: () => false,
      taskStateOf: (id) => {
        const st = states.get(id)
        // `needs-input` is as busy as `working` here: it is waiting on the operator.
        return st === 'needs-input' ? 'working' : st
      },
      hasOpenCard: (id) => withCard.has(id)
    })
    return { archive: p.toArchive, unarchive: [], result: p }
  })
  const done = new Set(plan.toArchive)
  const deadline = Date.now() + ARCHIVE_SETTLE_MS
  while ([...done].some((id) => liveSessionKeys().has(id)) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250))
  }
  const live = liveSessionKeys()
  return { archived: done, running: new Set([...done].filter((id) => live.has(id))) }
}
