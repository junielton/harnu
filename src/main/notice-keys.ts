/**
 * Automations P1 (D-10) — the file-backed store behind `notify`'s optional `key`.
 *
 * One small JSON file in `userData` (`notice-keys.json`). Every claim reads, decides and writes
 * inside one serialized section, so two `notify` calls with the same key that land together
 * produce one Activity row, not two. The decision itself is `notice-keys-core.ts`.
 *
 * Shared by the `notify` verb and the Scheduler's own failure and pause notices, so both obey
 * the same seven-day window.
 */

import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { atomicWriteFile } from './mcp/atomic-write'
import {
  claimNoticeKey,
  parseNoticeKeys,
  releaseNoticeKey,
  serializeNoticeKeys,
  type NoticeKeyEntries
} from './notice-keys-core'

export interface NoticeKeyStore {
  /**
   * Claim `key` in `folder`. `deduped: true` means stay silent. Otherwise the key is recorded,
   * and `release` undoes it when the notice could not be delivered after all.
   */
  claim(
    folder: string,
    key: string,
    now?: number
  ): Promise<{ deduped: boolean; release(): Promise<void> }>
}

/** A store over `filePath`. Exported for tests; production code uses {@link noticeKeys}. */
export function createNoticeKeyStore(filePath: string): NoticeKeyStore {
  let cache: NoticeKeyEntries | null = null
  let queue: Promise<unknown> = Promise.resolve()

  async function load(): Promise<NoticeKeyEntries> {
    if (cache) return cache
    cache = await fs
      .readFile(filePath, 'utf8')
      .then(parseNoticeKeys)
      .catch(() => ({}))
    return cache
  }

  async function save(entries: NoticeKeyEntries): Promise<void> {
    cache = entries
    // Best-effort: a write that fails keeps the in-memory window, which is still right for
    // this run of the app.
    await atomicWriteFile(filePath, serializeNoticeKeys(entries), 0o600).catch(() => {})
  }

  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = queue.then(fn, fn)
    queue = next.catch(() => {})
    return next
  }

  return {
    claim(folder, key, now = Date.now()) {
      return serial(async () => {
        const out = claimNoticeKey(await load(), folder, key, now)
        if (out.deduped) return { deduped: true, release: async () => {} }
        await save(out.entries)
        return {
          deduped: false,
          release: () =>
            serial(async () => {
              await save(releaseNoticeKey(await load(), folder, key, now))
            })
        }
      })
    }
  }
}

let shared: NoticeKeyStore | null = null

/** The app's one store, in `userData/notice-keys.json`. */
export function noticeKeys(): NoticeKeyStore {
  if (!shared) shared = createNoticeKeyStore(join(app.getPath('userData'), 'notice-keys.json'))
  return shared
}

/** Test seam: replace the shared store (`null` restores the default). */
export function setNoticeKeyStore(store: NoticeKeyStore | null): void {
  shared = store
}
