/**
 * The history of a memory for the Memory pane (memory safe store S-3): its status, its list of
 * changes, the two restores and Accept removal. Each call names a known folder, or `global`.
 */

import { ipcMain } from 'electron'
import { acceptRemoval, historyStatus } from './mcp/memory-history-core'
import type { HeldPage, HistoryStatus, SnapshotOutcome } from './mcp/memory-history-core'
import { globalRoot } from './mcp/memory-global-store'
import { resolveMemoryLocation } from './mcp/memory-store'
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
export type AcceptRemovalResult =
  | { ok: true; outcome: Exclude<SnapshotOutcome, 'confirm'> }
  /** More or less is held than was seen: nothing was accepted. `token` is for the next call. */
  | { ok: false; why: 'confirm'; token: string; would: { path: string; what: HeldPage['why'] }[] }
  | HistoryDenied

function handle<A extends object, T>(
  channel: string,
  work: (memoryDir: string, args: A, checkout: string | null) => Promise<T>
): void {
  ipcMain.handle(channel, async (_e, args: MemoryScope & A): Promise<T | HistoryDenied> => {
    if (args && 'global' in args && args.global === true) return work(globalRoot(), args, null)
    const at = await confine((args as { folder?: string } | undefined)?.folder as string)
    if (!at.ok) return { ok: false, why: at.code }
    const { memoryDir, checkout } = await resolveMemoryLocation(at.folder)
    return work(memoryDir, args, checkout)
  })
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
