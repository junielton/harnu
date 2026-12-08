/**
 * Automations P1 (D-10) — "the same news is announced once", the pure core.
 *
 * `notify` takes an optional `key`. The same key in the same folder is silent for
 * {@link NOTICE_KEY_TTL_MS}. The scope is the folder, not the worker, because a tick's MCP calls
 * cannot be traced back to the worker that started it: read-only ticks share one credential per
 * folder (`tickMcpConfigFor` → `observerConfigWriter({ role: 'observer', folder })`). A prompt that
 * wants its own silence picks a distinct key. No key is today's behaviour: never deduped.
 *
 * Measured on one install before this: one worker sent 181 notices about the same finding.
 *
 * Pure, per ADR-0001; the file-backed shell is `notice-keys.ts`.
 */

/** How long a key stays silent after the notice that used it. */
export const NOTICE_KEY_TTL_MS = 7 * 24 * 60 * 60_000

/** The longest key accepted. A key is an id, not a message. */
export const NOTICE_KEY_MAX = 200

/** `<folder>\u0000<key>` → epoch-ms of the last notice that went out under it. */
export type NoticeKeyEntries = Readonly<Record<string, number>>

function entryId(folder: string, key: string): string {
  return `${folder}\u0000${key}`
}

/** Whether a notice under `key` in `folder` would be silent at `now`. */
export function isNoticeDeduped(
  entries: NoticeKeyEntries,
  folder: string,
  key: string,
  now: number
): boolean {
  const at = entries[entryId(folder, key)]
  return typeof at === 'number' && now - at < NOTICE_KEY_TTL_MS && now >= at
}

/**
 * Claim `key` in `folder` at `now`. `deduped: true` means a notice under that key went out less
 * than seven days ago, and this one must stay silent; the entries are then unchanged (the
 * window runs from the notice that was SENT, so a key repeated every hour still speaks once a
 * week, not never). Otherwise the key is recorded and expired entries are dropped.
 */
export function claimNoticeKey(
  entries: NoticeKeyEntries,
  folder: string,
  key: string,
  now: number
): { deduped: boolean; entries: NoticeKeyEntries } {
  if (isNoticeDeduped(entries, folder, key, now)) return { deduped: true, entries }
  return {
    deduped: false,
    entries: { ...pruneNoticeKeys(entries, now), [entryId(folder, key)]: now }
  }
}

/** Undo a claim whose notice never went out, so the next try is not silenced by it. */
export function releaseNoticeKey(
  entries: NoticeKeyEntries,
  folder: string,
  key: string,
  claimedAt: number
): NoticeKeyEntries {
  const id = entryId(folder, key)
  if (entries[id] !== claimedAt) return entries
  const { [id]: _gone, ...rest } = entries
  void _gone
  return rest
}

/** Drop every entry whose window has closed. */
export function pruneNoticeKeys(entries: NoticeKeyEntries, now: number): NoticeKeyEntries {
  const out: Record<string, number> = {}
  for (const [id, at] of Object.entries(entries)) {
    if (now - at < NOTICE_KEY_TTL_MS) out[id] = at
  }
  return out
}

/** Read the entries off disk: anything that is not a finite number is dropped. */
export function parseNoticeKeys(text: string): NoticeKeyEntries {
  try {
    const doc = JSON.parse(text) as { entries?: unknown }
    if (!doc || typeof doc.entries !== 'object' || doc.entries === null) return {}
    const out: Record<string, number> = {}
    for (const [id, at] of Object.entries(doc.entries as Record<string, unknown>)) {
      if (typeof at === 'number' && Number.isFinite(at)) out[id] = at
    }
    return out
  } catch {
    return {}
  }
}

export function serializeNoticeKeys(entries: NoticeKeyEntries): string {
  return JSON.stringify({ version: 1, entries }, null, 2)
}
