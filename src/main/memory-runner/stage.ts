/**
 * Memory U3 S-3 — what the runner reads. To consolidate: the memory's `sessions/` digests and the
 * transcripts they point to, and nothing else. To match against: `decisions.md` and `pages/`.
 * Never a bot home, and nothing here writes.
 *
 * A digest and a memory page are files any agent can edit, so neither is trusted to choose what is
 * read: a transcript is staged only for a session of this repository, a linked file is skipped, and
 * nothing is read through a linked directory of the memory or from a bot home.
 */

import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseProvenanceLine, resolveMemoryCheckout, type MemoryAuthor } from '../mcp/memory-core'
import { localDate, parseEntries } from '../mcp/memory-entries'
import { parseTypedPage, TYPED_TITLE_MAX, typedPageKind } from '../mcp/memory-pages-core'
import type { TranscriptEntry } from '../transcript-truth'
import {
  bodyHash,
  buildTickInput,
  type LiveTarget,
  type StagedInput,
  type TickSignals,
  liveOn
} from './core'
import { answeredElsewhere } from './models'
import { fleetProjectsRoot, getFleetFolders, readFrom, readLastMessageAt } from './seam'

/**
 * How much of a transcript is read, from its end, one size after the other until the input is full.
 * A transcript can be hundreds of MiB, and what is read is parsed in one go in the app's main
 * process: 24 MiB of short turns holds it for about 200 ms. The first size fills the input of nearly
 * every transcript. The last is the most ever read: on 148 local transcripts long enough to reach
 * the cap (2026-12-23), it was reached at most 19.6 MiB from the end.
 */
const TRANSCRIPT_TAIL_BYTES = [2, 8, 24].map((mib) => mib * 1024 * 1024)

const DIGEST_FILE = /^(\d{4}-\d{2}-\d{2})-[A-Za-z0-9]+\.md$/

const isMissing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ENOENT'

const inBotHome = (p: string): boolean =>
  (p + path.sep).includes(`${path.sep}.harnu${path.sep}bots${path.sep}`)

/** Whether there is a regular file here to read. A linked file is skipped. */
async function isPlain(file: string): Promise<boolean> {
  try {
    return (await fs.lstat(file)).isFile() && !inBotHome(await fs.realpath(file))
  } catch (err) {
    if (isMissing(err)) return false
    throw err
  }
}

/**
 * Whether `p`, under the memory, is where its name says: no link on the way leads elsewhere, and
 * it is not in a bot home. The memory itself may be reached through a link. Throws when missing.
 */
async function isOfMemory(memoryDir: string, p: string): Promise<boolean> {
  const real = await fs.realpath(p)
  const named = path.join(await fs.realpath(memoryDir), path.relative(memoryDir, p))
  return real === named && !inBotHome(real)
}

/** The text of a regular file of the memory, or null. */
async function readPage(memoryDir: string, file: string): Promise<string | null> {
  try {
    return (await isOfMemory(memoryDir, file)) && (await isPlain(file))
      ? await fs.readFile(file, 'utf8')
      : null
  } catch (err) {
    if (isMissing(err)) return null
    throw err
  }
}

/** The names of the regular files directly in a directory of the memory, sorted. */
async function filesIn(memoryDir: string, sub: string): Promise<string[]> {
  const dir = path.join(memoryDir, sub)
  try {
    if (!(await isOfMemory(memoryDir, dir))) return []
    const entries = await fs.readdir(dir, { withFileTypes: true })
    return entries
      .filter((e) => e.isFile())
      .map((e) => e.name)
      .sort()
  } catch (err) {
    if (isMissing(err)) return []
    throw err
  }
}

/** The session digests, oldest first (date, then id prefix). A rollup page is not one. */
export async function listDigests(memoryDir: string): Promise<string[]> {
  const names = await filesIn(memoryDir, 'sessions')
  return names.filter((name) => DIGEST_FILE.test(name))
}

/**
 * A `decisions.md` entry's identity as a proposal states one: what follows its title line. An entry
 * that is a title line and nothing else is known by it.
 */
function entryHash(lines: string[]): string {
  const body = bodyHash(lines.slice(1).join('\n'))
  return bodyHash(body === bodyHash('') ? lines.join('\n') : lines.slice(1).join('\n'))
}

const authorOf = (author: MemoryAuthor | undefined): LiveTarget['author'] =>
  author === 'human' || author === 'worker' ? author : 'agent'

/** The targets of `memoryDir` still there on `day`. */
export async function readLiveTargets(
  memoryDir: string,
  day = localDate(Date.now())
): Promise<LiveTarget[]> {
  return liveOn(await readStandingTargets(memoryDir), day)
}

/**
 * What a proposal can repeat or replace: the addressable entries of `decisions.md` and the typed
 * pages, without the retracted ones and the ones a live successor replaced. One that ended is
 * among them: {@link liveOn} judges that by the date of the digest.
 */
export async function readStandingTargets(memoryDir: string): Promise<LiveTarget[]> {
  const found: { target: LiveTarget; supersededBy?: string }[] = []
  const retracted = new Set<string>()

  const decisions = (await readPage(memoryDir, path.join(memoryDir, 'decisions.md'))) ?? ''
  const lines = decisions.split(/\r?\n/)
  for (const entry of parseEntries(decisions)) {
    // `endLine` is the entry's own provenance stamp.
    const stamp = parseProvenanceLine(lines[entry.endLine - 1])
    found.push({
      supersededBy: entry.meta.supersededBy,
      target: {
        expires: entry.meta.expires,
        id: entry.meta.id,
        page: 'decisions',
        kind: 'decision',
        title: entry.title.slice(0, TYPED_TITLE_MAX),
        watches: entry.meta.watches ?? [],
        author: authorOf(stamp.author),
        validFrom: entry.meta.validFrom ?? stamp.at ?? '',
        bodyHash: entryHash(lines.slice(entry.startLine - 1, entry.endLine))
      }
    })
  }

  const pages = path.join(memoryDir, 'pages')
  for (const name of await filesIn(memoryDir, 'pages')) {
    const stem = name.replace(/\.md$/, '')
    if (stem === name || !typedPageKind(stem)) continue
    const page = parseTypedPage((await readPage(memoryDir, path.join(pages, name))) ?? '')
    if (!page) continue
    const f = page.fields
    if (f.retracted) {
      retracted.add(f.id)
      continue
    }
    found.push({
      supersededBy: f.superseded_by,
      target: {
        expires: f.expires,
        id: f.id,
        page: `pages/${stem}`,
        kind: f.kind,
        title: f.title,
        watches: f.watches ?? [],
        author: authorOf(f.author),
        validFrom: f.valid_from,
        bodyHash: bodyHash(page.body)
      }
    })
  }

  return found.filter((s) => !s.supersededBy || retracted.has(s.supersededBy)).map((s) => s.target)
}

/**
 * Whether a fleet folder belongs to the repository at `checkout`. A folder git no longer answers
 * for (a removed worktree) counts when it sits inside the checkout. A bot home never does.
 */
function inRepo(folder: { path: string; repoId?: string }, checkout: string): boolean {
  if (inBotHome(folder.path)) return false
  if (folder.repoId) return resolveMemoryCheckout(folder.path, folder.repoId) === checkout
  return (folder.path + path.sep).startsWith(checkout + path.sep)
}

/**
 * Where the fleet model lists the transcript of a session, in a folder that `from` takes; null when
 * it lists none. A bot home's is never read.
 */
async function listedTranscript(
  sessionId: string,
  from: (folder: { path: string; repoId?: string }) => boolean
): Promise<string | null> {
  if (!sessionId) return null
  for (const folder of await getFleetFolders()) {
    if (inBotHome(folder.path) || !from(folder)) continue
    const session = folder.sessions.find((s) => s.sessionId === sessionId)
    if (session) return session.fullPath
  }
  return null
}

/** When a session of this repository was last talked in; null when no transcript says. */
export async function lastMessageOfSession(
  sessionId: string,
  checkout: string
): Promise<number | null> {
  const main = resolveMemoryCheckout(checkout)
  const listed = await listedTranscript(sessionId, (folder) => inRepo(folder, main))
  return listed && (await isPlain(listed).catch(() => false)) ? readLastMessageAt(listed) : null
}

/** The folders the sidebar lists a session in; none for one it does not know. */
export async function foldersOfSession(sessionId: string): Promise<string[]> {
  if (!sessionId) return []
  return (await getFleetFolders())
    .filter((folder) => folder.sessions.some((s) => s.sessionId === sessionId))
    .map((folder) => folder.path)
}

/** The shape of a session id: an id comes from a page, and only one of this shape names a file. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** How the CLI names the project folder of a directory under `.harnu/bots/`. */
const BOT_SLUG = '--harnu-bots-'

const isGone = (err: unknown): boolean =>
  isMissing(err) || (err as NodeJS.ErrnoException).code === 'ENOTDIR'

/** The project folders under the transcripts root; null when nobody could look. */
async function projectFolders(): Promise<string[] | null> {
  const root = fleetProjectsRoot()
  try {
    return (await fs.readdir(root)).map((name) => path.join(root, name))
  } catch (err) {
    return isGone(err) ? [] : null
  }
}

/**
 * What one file says of its session: nothing against it (none is there, or Anthropic answered
 * it), to be left out, or that nobody could look, because its folder cannot be entered.
 */
async function lookAt(file: string): Promise<'clear' | 'held' | 'closed'> {
  try {
    await fs.lstat(file)
  } catch (err) {
    return isGone(err) ? 'clear' : 'closed'
  }
  try {
    // A link, a directory or a bot home's is not read, so nobody can say who answered in it.
    if (path.basename(path.dirname(file)).includes(BOT_SLUG) || !(await isPlain(file)))
      return 'held'
    return (await answeredElsewhere(file)) ? 'held' : 'clear'
  } catch (err) {
    return isGone(err) ? 'clear' : 'held'
  }
}

/** A path as a shell takes it, from the home directory where it is under it. */
function fromHome(p: string): string {
  const home = os.homedir()
  return p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p
}

/**
 * `direct`: nothing on disk says otherwise. `elsewhere`: the session is left out and done with.
 * `closed`: nobody could look in this folder, so nothing is decided and it is asked again.
 */
export type Origin = 'direct' | 'elsewhere' | { closed: string }

/**
 * A check, for one tick, of who answered a session. The fleet model lists no file it cannot open,
 * no link and no `claude -p` session, so every `<session id>.jsonl` under the transcripts root is
 * judged, and the file it does list. One file that holds the session back decides it, whatever
 * else could not be looked in. This reads to hold a digest back, never to stage one. The root is
 * listed once.
 */
export function originCheck(): (sessionId: string) => Promise<Origin> {
  let folders: Promise<string[] | null> | undefined
  return async (sessionId) => {
    const listed = await listedTranscript(sessionId, () => true)
    const files = new Set(listed ? [listed] : [])
    let closed: string | undefined
    if (SESSION_ID.test(sessionId)) {
      const found = await (folders ??= projectFolders())
      if (!found) closed = fleetProjectsRoot()
      for (const folder of found ?? []) files.add(path.join(folder, `${sessionId}.jsonl`))
    }
    for (const file of files) {
      const seen = await lookAt(file)
      if (seen === 'held') return 'elsewhere'
      if (seen === 'closed') closed ??= path.dirname(file)
    }
    return closed ? { closed: fromHome(closed) } : 'direct'
  }
}

/**
 * The input built from the end of a transcript, in whole lines. Once a span is left out, what comes
 * before it would be left out too, so no more of the file is read.
 */
async function withTranscript(
  file: string | null,
  build: (transcript: TranscriptEntry[]) => StagedInput
): Promise<StagedInput> {
  if (!file) return build([])
  for (let step = 0; ; step++) {
    const tail = TRANSCRIPT_TAIL_BYTES[step]
    const read = await readFrom(file, { tail }).catch(() => null)
    // It cannot be opened: the digest is consolidated alone, and the queue goes on.
    if (!read) return build([])
    const { lines, size } = read
    const input = build(lines)
    if (input.dropped > 0 || size <= tail || step === TRANSCRIPT_TAIL_BYTES.length - 1) return input
  }
}

/**
 * The session a digest is about: the stamp Harnu appended last. The digest quotes what a session
 * said above it, and a quoted line can look like a stamp.
 */
export const sessionOf = (digest: string): string => {
  const stamps = digest.split(/\r?\n/).filter((line) => line.trim().startsWith('> provenance:'))
  return parseProvenanceLine(stamps.at(-1) ?? '').sessionId ?? ''
}

/**
 * One digest's staged input, with the transcript it points to when that is still there; alone
 * otherwise. Null when `digest` names no digest of this memory.
 */
export async function stageDigest(i: {
  memoryDir: string
  /** The repository's main checkout. */
  checkout: string
  /** A file name under `sessions/`. */
  digest: string
  signals: TickSignals
  /** The digest without a word of its transcript. */
  alone?: boolean
}): Promise<{ sessionId: string; input: StagedInput } | null> {
  const date = DIGEST_FILE.exec(i.digest)?.[1]
  if (!date) return null
  const text = await readPage(i.memoryDir, path.join(i.memoryDir, 'sessions', i.digest))
  if (text === null) return null
  const checkout = resolveMemoryCheckout(i.checkout)
  const sessionId = sessionOf(text)
  const listed = i.alone
    ? null
    : await listedTranscript(sessionId, (folder) => inRepo(folder, checkout))
  // One that cannot even be looked at is as good as not there: the digest is staged alone.
  const file = listed && (await isPlain(listed).catch(() => false)) ? listed : null
  const candidates = await readLiveTargets(i.memoryDir, date)
  const input = await withTranscript(file, (transcript) =>
    buildTickInput({
      repo: path.basename(checkout),
      sessionId,
      digestPage: `sessions/${i.digest.slice(0, -3)}`,
      date,
      digestText: text,
      transcript,
      signals: i.signals,
      candidates
    })
  )
  return { sessionId, input }
}
