/**
 * Antigravity CLI's conversations on disk (T545 E5, E0 study P-7 and P-10).
 *
 * `agy` keeps one folder per conversation, `brain/<conversationId>/`, created at the conversation's
 * first prompt. The workspace folder is in no plain file under it, only in `agy`'s SQLite, which
 * Harnu never reads (plan D-11: no native module, no undocumented schema). So this module never
 * discovers conversations: it is handed the ones Harnu bound, with the folder Harnu launched them in,
 * and only checks their folders exist. Read-only, async, one `stat` per conversation, in batches (P1),
 * never a state.
 *
 * The store root is always a parameter, so nothing here resolves a home folder.
 */
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { SessionSummary } from '../../../shared/agent-adapter'
import { sameFolder } from '../../../shared/same-folder'
import { adapterOwner, withOwner } from '../../monitor/stall-owner'
import { runInBatches } from '../copilot/session-store'
import { ANTIGRAVITY_PROVIDER_ID } from './provider-id'

/** `conversationId` is a UUID in every hook E0 recorded; anything else is never a path segment. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const LIST_LIMIT_DEFAULT = 200

/** A conversation Harnu bound to one of its rows, and the folder it launched that row in. */
export interface OwnedConversation {
  nativeId: string
  cwd: string
  /** Epoch ms of the launch: the row's time until `agy` writes its folder. */
  boundAt: number
}

const isMissing = (err: unknown): boolean => {
  const code = (err as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/**
 * Whether conversation `id` has its folder under `root`: one `stat`. False for a missing folder or
 * store, `unknown` when Harnu cannot look.
 */
export async function antigravitySessionExists(
  root: string,
  id: string
): Promise<boolean | 'unknown'> {
  if (!UUID_RE.test(id)) return false
  try {
    return (await stat(join(root, id))).isDirectory()
  } catch (err) {
    return isMissing(err) ? false : 'unknown'
  }
}

const cursorOf = (s: SessionSummary): string => `${s.modifiedAt}:${s.nativeId}`

/** Newest first, then by id; a cursor is the last `modifiedAt:id` of the previous page. */
function before(s: SessionSummary, cursor: string): boolean {
  const i = cursor.indexOf(':')
  const at = Number(cursor.slice(0, i))
  const id = cursor.slice(i + 1)
  return s.modifiedAt < at || (s.modifiedAt === at && s.nativeId > id)
}

async function summarize(root: string, c: OwnedConversation): Promise<SessionSummary> {
  try {
    const st = await stat(join(root, c.nativeId))
    if (st.isDirectory()) {
      return {
        nativeId: c.nativeId,
        cwd: c.cwd,
        modifiedAt: Math.round(st.mtimeMs),
        resumable: true
      }
    }
  } catch {
    // Not written yet (a conversation's folder appears at its first prompt), or unreadable this
    // once: the row still lists, so a bound row is never lost, and it is not offered for resume.
  }
  return { nativeId: c.nativeId, cwd: c.cwd, modifiedAt: c.boundAt, resumable: false }
}

/** `stat` calls one batch of a listing issues, all at once. */
const STAT_BATCH = 1_000

/**
 * One page of the conversations Harnu bound, under `root` (`~/.gemini/antigravity-cli/brain`). A
 * missing store is an empty page ("none"); a store Harnu cannot read throws ("could not look"), so
 * the caller keeps what it showed rather than reading every conversation as gone.
 */
export async function listAntigravitySessions(
  root: string,
  owned: readonly OwnedConversation[],
  req: { cwd?: string; cursor?: string; limit?: number },
  platform: NodeJS.Platform = process.platform
): Promise<{ sessions: SessionSummary[]; cursor: string }> {
  try {
    await stat(root)
  } catch (err) {
    if (isMissing(err)) return { sessions: [], cursor: '' }
    throw err
  }
  const unique = new Map<string, OwnedConversation>()
  for (const c of owned) if (UUID_RE.test(c.nativeId)) unique.set(c.nativeId, c)
  // P1: ten thousand `stat` calls issued at once held the main thread 70 ms at reference scale, so
  // they go in batches with the loop idle between them, each batch issued at once (the helper's 16 ms
  // limit per batch and 8 ms pause stay). The size is bounded on both sides, measured at 10,000: every
  // pause costs CPU (batches of 200 spent 250 to 310 ms of the 250 ms budget), and a larger batch
  // makes the busy run and another file read's wait longer. At 1,000: 8 to 10 ms busy, 160 to 180 ms
  // of CPU, and about 9 ms for that other read at worst in a typical refresh. Up to 1,000
  // conversations there is normally one batch and no pause; on a slow machine the 16 ms limit can end
  // a batch early.
  const asked = [...unique.values()]
  const summaries = new Array<SessionSummary>(asked.length)
  await runInBatches(
    [...asked.keys()],
    async (i) => {
      summaries[i] = await summarize(root, asked[i])
    },
    { batch: STAT_BATCH, concurrency: STAT_BATCH }
  )
  return withOwner(adapterOwner(ANTIGRAVITY_PROVIDER_ID, 'list'), 'job', () => {
    const all = summaries
      .filter((s) => req.cwd === undefined || sameFolder(s.cwd, req.cwd, platform))
      .sort((a, b) => b.modifiedAt - a.modifiedAt || a.nativeId.localeCompare(b.nativeId))
    const after = req.cursor ? all.filter((s) => before(s, req.cursor as string)) : all
    const page = after.slice(0, Math.max(1, req.limit ?? LIST_LIMIT_DEFAULT))
    return { sessions: page, cursor: page.length > 0 ? cursorOf(page[page.length - 1]) : '' }
  })
}
