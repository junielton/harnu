/**
 * The history of a memory for the Memory pane (memory safe store S-3 and S-5): its status, its list
 * of changes, the two restores, Accept removal, the backup file and Clear history. Each call names a
 * known folder, or `global`.
 */

import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import * as path from 'node:path'
import { acceptRemoval, historyStatus } from './mcp/memory-history-core'
import type { HeldPage, HistoryStatus, SnapshotOutcome } from './mcp/memory-history-core'
import { globalRoot } from './mcp/memory-global-store'
import { resolveMemoryLocation } from './mcp/memory-store'
import {
  clearHistory,
  loadBackup,
  saveBackup,
  type ClearHistoryAnswer,
  type LoadBackupAnswer,
  type SaveBackupAnswer
} from './memory-backup'
import { confine, type MemoryDenyCode } from './memory-ipc'
import {
  listHistory,
  restoreMemory,
  restorePage,
  type HistoryList,
  type RestoreMemoryAnswer,
  type RestorePageAnswer,
  type RestoreSource
} from './memory-history-restore'

/** Whose memory: a known folder's, or the global one. */
export type MemoryScope = { folder: string } | { global: true }

export type HistoryDenied = { ok: false; why: MemoryDenyCode }

/** A confirmation also names the project the folder is in (null for the global memory). */
type Named<T> = T extends { source: RestoreSource }
  ? T & { source: RestoreSource & { checkout: string | null } }
  : T

export type HistoryStatusResult = { ok: true; status: HistoryStatus } | HistoryDenied
export type HistoryListResult = ({ ok: true } & HistoryList) | HistoryDenied
export type RestorePageResult = Named<RestorePageAnswer> | HistoryDenied
export type RestoreMemoryResult = Named<RestoreMemoryAnswer> | HistoryDenied
/** `canceled`: the person closed the file dialog. */
type Canceled = { ok: true; canceled: true }
export type SaveBackupResult = SaveBackupAnswer | Canceled | HistoryDenied
export type LoadBackupResult = Named<LoadBackupAnswer> | Canceled | HistoryDenied
export type ClearHistoryResult = ClearHistoryAnswer | HistoryDenied
export type AcceptRemovalResult =
  | { ok: true; outcome: Exclude<SnapshotOutcome, 'confirm'> }
  /** More or less is held than was seen: nothing was accepted. `token` is for the next call. */
  | { ok: false; why: 'confirm'; token: string; would: { path: string; what: HeldPage['why'] }[] }
  | HistoryDenied

function handle<A extends object, T>(
  channel: string,
  work: (
    memoryDir: string,
    args: A,
    checkout: string | null,
    event: IpcMainInvokeEvent
  ) => Promise<T>
): void {
  ipcMain.handle(channel, async (event, args: MemoryScope & A): Promise<T | HistoryDenied> => {
    if (args && 'global' in args && args.global === true) {
      return work(globalRoot(), args, null, event)
    }
    const at = await confine((args as { folder?: string } | undefined)?.folder as string)
    if (!at.ok) return { ok: false, why: at.code }
    const { memoryDir, checkout } = await resolveMemoryLocation(at.folder)
    return work(memoryDir, args, checkout, event)
  })
}

/** The files chosen for a load that asked a question: the pane gives the token, never a path. */
const asked = new Map<string, { dir: string; file: string }>()

const windowOf = (event: IpcMainInvokeEvent): BrowserWindow | null =>
  BrowserWindow.fromWebContents(event.sender)

const BUNDLE_FILES = [{ name: 'Git bundle', extensions: ['bundle'] }]

function backupName(checkout: string | null): string {
  const whose = checkout ? path.basename(checkout) : 'every-project'
  // The day where the person is.
  const day = new Date().toLocaleDateString('en-CA')
  return `harnu-memory-${whose}-${day}.bundle`
}

const named = <T extends object>(answer: T, checkout: string | null): Named<T> =>
  ('source' in answer
    ? { ...answer, source: { ...(answer.source as RestoreSource), checkout } }
    : answer) as Named<T>

export function registerMemoryHistoryHandlers(): void {
  handle('memoryHistory:status', async (dir) => ({ ok: true, status: await historyStatus(dir) }))
  handle('memoryHistory:list', async (dir, args: { page?: string; cursor?: string }) => ({
    ok: true,
    ...(await listHistory(dir, { page: args.page, cursor: args.cursor }))
  }))
  handle(
    'memoryHistory:restorePage',
    async (dir, args: { commit: string; page: string; confirm?: string }, checkout) =>
      named(await restorePage(dir, args), checkout)
  )
  handle('memoryHistory:restoreMemory', async (dir, args: { confirm?: string }, checkout) =>
    named(await restoreMemory(dir, { confirm: args.confirm }), checkout)
  )
  handle('memoryHistory:saveBackup', async (dir, args: { title?: string }, checkout, event) => {
    const options = {
      title: args.title,
      defaultPath: backupName(checkout),
      filters: BUNDLE_FILES,
      properties: ['showOverwriteConfirmation' as const]
    }
    const win = windowOf(event)
    const chosen = await (win
      ? dialog.showSaveDialog(win, options)
      : dialog.showSaveDialog(options))
    if (chosen.canceled || !chosen.filePath) return { ok: true, canceled: true }
    return saveBackup(dir, chosen.filePath, { global: checkout === null })
  })
  handle(
    'memoryHistory:loadBackup',
    async (dir, args: { title?: string; confirm?: string }, checkout, event) => {
      const known = args.confirm ? asked.get(args.confirm) : undefined
      let file = known?.dir === dir ? known.file : undefined
      const confirm = file ? args.confirm : undefined
      if (!file) {
        const options = {
          title: args.title,
          filters: BUNDLE_FILES,
          properties: ['openFile' as const]
        }
        const win = windowOf(event)
        const chosen = await (win
          ? dialog.showOpenDialog(win, options)
          : dialog.showOpenDialog(options))
        file = chosen.canceled ? undefined : chosen.filePaths[0]
      }
      if (!file) return { ok: true, canceled: true }
      const answer = await loadBackup(dir, file, { global: checkout === null, confirm })
      asked.clear()
      if (!answer.ok && answer.why === 'confirm') asked.set(answer.token, { dir, file })
      return named(answer, checkout)
    }
  )
  handle('memoryHistory:clear', async (dir, args: { confirm?: string }) =>
    clearHistory(dir, { confirm: args.confirm })
  )
  handle('memoryHistory:acceptRemoval', async (dir, args: { token?: string }) => {
    // A call that does not say what was seen accepts nothing.
    const seen = typeof args?.token === 'string' ? args.token : ''
    const outcome = await acceptRemoval(dir, seen)
    if (outcome !== 'confirm') return { ok: true, outcome }
    const { held, heldToken } = await historyStatus(dir)
    const would = held.map(({ path, why }) => ({ path, what: why }))
    return { ok: false, why: 'confirm', token: heldToken, would }
  })
}
