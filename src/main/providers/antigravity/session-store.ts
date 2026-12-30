/**
 * Antigravity CLI's conversations on disk (T545 E5, E0 study P-7 and P-10).
 *
 * `agy` keeps one folder per conversation, `brain/<conversationId>/`, created at the conversation's
 * first prompt. The workspace folder is in no plain file under it, only in `agy`'s SQLite, which
 * Harnu never reads (plan D-11: no native module, no undocumented schema). So this module never
 * discovers conversations: it is handed the ones Harnu bound, with the folder Harnu launched them in,
 * and only checks their folders exist. Read-only, async, one read of the store's folder names and a
 * `stat` for the conversations worth another look ({@link ConversationIndex}), in batches (P1), never
 * a state.
 *
 * The store root is always a parameter, so nothing here resolves a home folder.
 */
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { SessionSummary } from '../../../shared/agent-adapter'
import { sameFolder } from '../../../shared/same-folder'
import { adapterOwner, withOwner } from '../../monitor/stall-owner'
import { INDEX_COLD_ROUNDS, INDEX_HOT, runInBatches } from '../copilot/session-store'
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

/**
 * The folder times the last listing found, so the 30 s refresh does not ask about every conversation
 * again. Each listing reads the store's folder names once, which shows a new or deleted folder at
 * once, and asks for the time of: every conversation it holds no time for, the newest
 * {@link INDEX_HOT} (as many as the fleet shows), and one in {@link INDEX_COLD_ROUNDS} of the rest,
 * so an old one is looked at every that many listings. One Harnu starts or resumes counts as new from
 * its launch.
 */
export interface ConversationIndex {
  /** The store the times came from. */
  root: string | null
  /** Conversation → its folder's time. One that could not be read is left out, so it is asked again. */
  times: Map<string, number>
  /** Which tenth of the old conversations the next listing asks about. */
  round: number
}

export const createConversationIndex = (): ConversationIndex => ({
  root: null,
  times: new Map(),
  round: 0
})

/** Which listing in {@link INDEX_COLD_ROUNDS} looks at an old conversation: fixed by its id. */
const roundOf = (id: string): number => parseInt(id.slice(-4), 16) % INDEX_COLD_ROUNDS

/** The conversations this listing asks about, of those whose folder is there. */
function toCheck(index: ConversationIndex, present: OwnedConversation[]): string[] {
  const fresh: string[] = []
  const known: Array<{ id: string; at: number }> = []
  for (const c of present) {
    const time = index.times.get(c.nativeId)
    if (time === undefined) fresh.push(c.nativeId)
    else known.push({ id: c.nativeId, at: Math.max(time, c.boundAt) })
  }
  known.sort((a, b) => b.at - a.at)
  const round = index.round
  index.round = (round + 1) % INDEX_COLD_ROUNDS
  const again = known.filter((k, n) => n < INDEX_HOT || roundOf(k.id) === round)
  return [...fresh, ...again.map((k) => k.id)]
}

/** The time of conversation `id`'s folder, or undefined when it is no folder or cannot be read. */
async function folderTime(root: string, id: string): Promise<number | undefined> {
  try {
    const st = await stat(join(root, id))
    return st.isDirectory() ? Math.round(st.mtimeMs) : undefined
  } catch {
    return undefined
  }
}

/** `stat` calls one batch of a listing issues, all at once. */
const STAT_BATCH = 1_000

/**
 * One page of the conversations Harnu bound, under `root` (`~/.gemini/antigravity-cli/brain`). A
 * missing store is an empty page ("none"); a store Harnu cannot read throws ("could not look"), so
 * the caller keeps what it showed rather than reading every conversation as gone. `index` is what the
 * caller keeps between listings; without one, every conversation is asked about.
 */
export async function listAntigravitySessions(
  root: string,
  owned: readonly OwnedConversation[],
  req: { cwd?: string; cursor?: string; limit?: number },
  platform: NodeJS.Platform = process.platform,
  index: ConversationIndex = createConversationIndex()
): Promise<{ sessions: SessionSummary[]; cursor: string }> {
  let folders: Set<string>
  try {
    folders = new Set(await readdir(root))
  } catch (err) {
    if (isMissing(err)) return { sessions: [], cursor: '' }
    throw err
  }
  const unique = new Map<string, OwnedConversation>()
  for (const c of owned) if (UUID_RE.test(c.nativeId)) unique.set(c.nativeId, c)
  const { asked, times } = withOwner(adapterOwner(ANTIGRAVITY_PROVIDER_ID, 'list'), 'job', () => {
    if (index.root !== root) Object.assign(index, createConversationIndex(), { root })
    const present = [...unique.values()].filter((c) => folders.has(c.nativeId))
    const asked = toCheck(index, present)
    // This listing's own copy: another one may run meanwhile.
    const times = new Map<string, number>()
    for (const { nativeId } of present) {
      const time = index.times.get(nativeId)
      if (time !== undefined) times.set(nativeId, time)
    }
    // A conversation dropped, or whose folder went, is forgotten here.
    index.times = new Map(times)
    return { asked, times }
  })
  // P1: ten thousand `stat` calls issued at once held the main thread 70 ms at reference scale, so
  // they go in batches with the loop idle between them, each batch issued at once (the helper's 16 ms
  // limit per batch and 8 ms pause stay). Every pause costs CPU, and a larger batch makes the busy run
  // and another file read's wait longer. The first listing after start asks about every conversation;
  // a later one about 1,000 and a tenth of the rest, normally two batches.
  await runInBatches(
    asked,
    async (id) => {
      const time = await folderTime(root, id)
      for (const known of [times, index.times]) {
        if (time === undefined) known.delete(id)
        else known.set(id, time)
      }
    },
    { batch: STAT_BATCH, concurrency: STAT_BATCH }
  )
  return withOwner(adapterOwner(ANTIGRAVITY_PROVIDER_ID, 'list'), 'job', () => {
    const summaries = [...unique.values()].map((c): SessionSummary => {
      const time = times.get(c.nativeId)
      // No time: not written yet (a conversation's folder appears at its first prompt), or unreadable
      // this once. The row still lists, so a bound row is never lost, and is not offered for resume.
      return {
        nativeId: c.nativeId,
        cwd: c.cwd,
        modifiedAt: time ?? c.boundAt,
        resumable: time !== undefined
      }
    })
    const all = summaries
      .filter((s) => req.cwd === undefined || sameFolder(s.cwd, req.cwd, platform))
      .sort((a, b) => b.modifiedAt - a.modifiedAt || a.nativeId.localeCompare(b.nativeId))
    const after = req.cursor ? all.filter((s) => before(s, req.cursor as string)) : all
    const page = after.slice(0, Math.max(1, req.limit ?? LIST_LIMIT_DEFAULT))
    return { sessions: page, cursor: page.length > 0 ? cursorOf(page[page.length - 1]) : '' }
  })
}
