/**
 * The I/O of the prompt index: one file per repository under Harnu's own settings folder (never
 * under `.harnu/`, which can be committed), built from the transcripts and nothing else, so
 * deleting it costs a rebuild. One build runs at a time, in short pieces; a query answers from the
 * file that is there and asks for a build when it looks old.
 *
 * The digest switch decides whose prompts exist, and it is asked again for every answer. No
 * Electron here: what only the app knows comes in as {@link PromptIndexDeps}.
 */

import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { probeGitIdentity } from '../git-probe'
import { atomicWriteFile } from './atomic-write'
import { digestTargetAllowed, type DigestRefusal, type DigestSource } from './digest-core'
import { readTranscriptLines } from './digest-io'
import { resolveMemoryCheckout } from './memory-core'
import {
  ANSWER_PROMPTS_MAX,
  foldPromptLines,
  parseIndex,
  quotePrompt,
  searchPrompts,
  serializeIndex,
  type IndexedSession,
  type PromptAnswer,
  type PromptHit,
  type SessionRead
} from './prompt-index-core'
import { ownersOfRemovedFolders } from './removed-folder-owner'

export type { PromptAnswer } from './prompt-index-core'

export interface PromptSession {
  sessionId: string
  transcriptPath: string
  /** The folder the session ran in. */
  folder: string
}

export interface PromptIndexDeps {
  /** The folder the index files live in. */
  dir(): string
  /** Every session Harnu lists, of every repository. */
  sessions(): Promise<readonly PromptSession[]>
  /** The digest switch, asked as a digest write asks it; throws when it cannot be read. */
  refusal(source: DigestSource): Promise<DigestRefusal | null>
  /** Changes whenever the switch does. */
  switchStamp(): Promise<string>
  now?(): number
  /** Gives the process back between two pieces of work. */
  pause?(): Promise<unknown>
}

export interface PromptSearchOptions {
  /** Ask for a build when the index looks old. False for a caller that may write nothing. */
  build?: boolean
  /** Folders blocked for agents: nothing of their sessions is answered. */
  denied?: (folder: string) => boolean
}

export interface PromptIndex {
  /** Bring one repository's index up to date, or every one. */
  refresh(checkout?: string): Promise<void>
  /** Bring up to date the repository `folder` belongs to. */
  refreshFolder(folder: string): Promise<void>
  search(checkout: string, query: string, opts?: PromptSearchOptions): Promise<PromptAnswer>
  /** Resolves once no build is waiting or running. */
  settled(): Promise<void>
  /** Ends the build in progress without writing, and takes no other. */
  close(): void
}

/** After this long an index is looked at again, for a session it has not heard of. */
const OLD_AFTER_MS = 5 * 60_000
/** How long a folder's repository is remembered. */
const PLACE_TTL_MS = 10 * 60_000
/** Bytes at each end of what was read that tell a grown file from a rewritten one. */
const MARK_BYTES = 4_096
const EVERY = '*'
const INDEX_FILE = /^[0-9a-f]{24}\.jsonl$/

const fileName = (checkout: string): string =>
  `${createHash('sha256').update(checkout).digest('hex').slice(0, 24)}.jsonl`

const inBotHome = (folder: string): boolean =>
  (folder + sep).includes(`${sep}.harnu${sep}bots${sep}`)

const statOrNull = (
  path: string
): Promise<{ size: number; mtimeMs: number; birthtimeMs: number } | null> =>
  fs.stat(path).catch(() => null)

async function readOrNull(path: string): Promise<string | null> {
  try {
    return await fs.readFile(path, 'utf8')
  } catch {
    return null
  }
}

/** The first and last bytes before `offset`, hashed. */
async function markOf(path: string, offset: number): Promise<string> {
  const length = Math.min(offset, MARK_BYTES)
  const hash = createHash('sha256')
  let file: fs.FileHandle | null = null
  try {
    file = await fs.open(path, 'r')
    for (const position of [0, offset - length]) {
      const buffer = Buffer.alloc(length)
      await file.read(buffer, 0, length, position)
      hash.update(buffer)
    }
  } catch {
    return ''
  } finally {
    await file?.close().catch(() => undefined)
  }
  return hash.digest('hex').slice(0, 24)
}

/** The sessions of one repository, and those git could not place this time. */
interface Repo {
  sessions: Map<string, PromptSession>
  unplaced: Set<string>
}

/** What a repository's index was last built from. */
interface Looked {
  at: number
  stamp: string
  /** The folders the transcripts are in, by their time: a new file moves it. */
  dirs: Map<string, number>
}

export function createPromptIndex(deps: PromptIndexDeps): PromptIndex {
  const now = deps.now ?? (() => Date.now())
  const pause = deps.pause ?? (() => new Promise((resolve) => setImmediate(resolve)))
  const looked = new Map<string, Looked>()
  const places = new Map<string, { at: number; checkout: string }>()
  /** A removed folder's repository does not change, so it is asked of git once. */
  const owners = new Map<string, string>()
  const answers = new Map<string, DigestRefusal | null>()
  let answersOf = ''
  /** A build that could not finish, and when: a search asks for no other until this is old. */
  const failed = new Map<string, number>()
  let closed = false

  /** The switch's answer, remembered until the switch changes: asking can cost a git process. */
  async function refusal(
    folder: string,
    checkout: string,
    lastAt: string | null
  ): Promise<DigestRefusal | null> {
    const stamp = await deps.switchStamp()
    if (stamp !== answersOf) {
      answers.clear()
      answersOf = stamp
    }
    const key = [folder, checkout, lastAt].join('\0')
    let answer = answers.get(key)
    if (answer === undefined) {
      answer = await deps.refusal({ folder, ownerRepo: checkout, lastAt })
      // The switch may have changed while this was asked: an answer from before is not kept.
      if (stamp === answersOf) answers.set(key, answer)
    }
    return answer
  }

  /** Why nothing of this session may be kept or answered, or null when it may. */
  async function refusalOf(
    folder: string,
    checkout: string,
    lastAt: string | null
  ): Promise<DigestRefusal | null> {
    const folderWide = await refusal(folder, checkout, null)
    return folderWide === 'before-on' ? refusal(folder, checkout, lastAt) : folderWide
  }

  /** The repository each session's folder belongs to; with `only`, that one's sessions. */
  async function byRepository(
    listed: readonly PromptSession[],
    only: string | null
  ): Promise<Map<string, Repo>> {
    const folders = [...new Set(listed.map((s) => s.folder))].filter((f) => !inBotHome(f))
    const checkoutOf = new Map<string, string>()
    const unplaced = new Map<string, string[]>()
    const gone: string[] = []
    for (const folder of folders) {
      if (closed) break
      if (!(await statOrNull(folder))) {
        const known = owners.get(folder)
        if (known) checkoutOf.set(folder, known)
        else gone.push(folder)
        continue
      }
      const placed = places.get(folder)
      if (placed && now() - placed.at < PLACE_TTL_MS) {
        checkoutOf.set(folder, placed.checkout)
        continue
      }
      const probe = await probeGitIdentity(folder)
      // Git did not answer: the folder is placed nowhere this time, and a build of one repository
      // keeps what it holds of it.
      if (probe.state === 'unknown') {
        unplaced.set(folder, only ? [only] : [])
        continue
      }
      const checkout = resolveMemoryCheckout(folder, probe.meta.repoId)
      places.set(folder, { at: now(), checkout })
      checkoutOf.set(folder, checkout)
    }
    const found = await ownersOfRemovedFolders(gone, {
      ...(only ? { of: only } : {}),
      cancelled: () => closed
    })
    for (const [folder, owner] of found) {
      if (owner.kind === 'owner') {
        owners.set(folder, owner.checkout)
        checkoutOf.set(folder, owner.checkout)
      } else if (owner.kind === 'unchecked') unplaced.set(folder, owner.checkouts)
    }

    const repos = new Map<string, Repo>()
    const repo = (checkout: string): Repo => {
      let out = repos.get(checkout)
      if (!out) repos.set(checkout, (out = { sessions: new Map(), unplaced: new Set() }))
      return out
    }
    if (only) repo(only)
    for (const session of listed) {
      const checkout = checkoutOf.get(session.folder)
      if (checkout && (!only || checkout === only)) {
        repo(checkout).sessions.set(session.sessionId, session)
      }
      for (const maybe of unplaced.get(session.folder) ?? []) {
        if (!only || maybe === only) repo(maybe).unplaced.add(session.sessionId)
      }
    }
    return repos
  }

  /** One session's record as a build keeps it, reading only what is new of its transcript. */
  async function lookAt(
    session: PromptSession,
    old: IndexedSession | undefined,
    checkout: string
  ): Promise<IndexedSession | null> {
    const { sessionId, transcriptPath: path, folder } = session
    if ((await refusal(folder, checkout, null)) === 'off') return null
    // Taken before the read: what is written meanwhile shows as a change next time.
    const stat = await statOrNull(path)
    if (!stat) return null
    const { size, mtimeMs, birthtimeMs: born } = stat
    const about = { sessionId, path, folder, size, mtimeMs, born }
    const refusedRecord = (lastAt: string | null): IndexedSession => ({
      ...about,
      offset: 0,
      mark: '',
      firstAt: null,
      lastAt,
      refused: true,
      prompts: []
    })
    const same = old?.path === path && old.folder === folder ? old : undefined
    if (same && same.size === stat.size && same.mtimeMs === stat.mtimeMs) {
      if (await refusalOf(folder, checkout, same.lastAt)) return refusedRecord(same.lastAt)
      if (!same.refused) return same
    }
    const grown =
      !!same &&
      !same.refused &&
      same.offset > 0 &&
      stat.size > same.size &&
      (await markOf(path, same.offset)) === same.mark
    const read: SessionRead = grown
      ? { prompts: [...same.prompts], firstAt: same.firstAt, lastAt: same.lastAt }
      : { prompts: [], firstAt: null, lastAt: null }
    const offset = await readTranscriptLines(path, grown ? same.offset : 0, (lines) => {
      foldPromptLines(lines, read)
    })
    if (offset === null) return same ?? null
    if (await refusalOf(folder, checkout, read.lastAt)) return refusedRecord(read.lastAt)
    return { ...about, offset, mark: await markOf(path, offset), ...read }
  }

  async function buildRepository(checkout: string, repo: Repo): Promise<void> {
    const file = join(deps.dir(), fileName(checkout))
    if (!digestTargetAllowed(checkout, homedir())) return fs.rm(file, { force: true })
    const stamp = await deps.switchStamp()
    const raw = await readOrNull(file)
    const old = new Map(
      ((raw === null ? null : await parseIndex(raw, checkout, pause)) ?? []).map((s) => [
        s.sessionId,
        s
      ])
    )
    const dirs = new Map<string, number>()
    for (const { transcriptPath } of repo.sessions.values()) {
      const dir = dirname(transcriptPath)
      if (!dirs.has(dir)) dirs.set(dir, (await statOrNull(dir))?.mtimeMs ?? 0)
    }
    const next: IndexedSession[] = []
    for (const session of repo.sessions.values()) {
      await pause()
      if (closed) return
      const record = await lookAt(session, old.get(session.sessionId), checkout)
      if (record) next.push(record)
    }
    for (const id of repo.unplaced) {
      const kept = old.get(id)
      if (kept && !repo.sessions.has(id)) next.push(kept)
    }
    const text = await serializeIndex(checkout, next, pause)
    if (closed) return
    if (text !== raw) {
      await fs.mkdir(deps.dir(), { recursive: true, mode: 0o700 })
      await atomicWriteFile(file, text, 0o600)
    }
    looked.set(checkout, { at: now(), stamp, dirs })
    failed.delete(checkout)
  }

  /** The files of repositories with no session left, and what an interrupted write left behind. */
  async function sweepFiles(repos: ReadonlyMap<string, Repo>): Promise<void> {
    const kept = new Set([...repos.keys()].map(fileName))
    for (const name of await fs.readdir(deps.dir()).catch((): string[] => [])) {
      if ((INDEX_FILE.test(name) && !kept.has(name)) || name.endsWith('.tmp')) {
        await fs.rm(join(deps.dir(), name), { force: true })
      }
    }
  }

  async function build(key: string): Promise<void> {
    const only = key === EVERY ? null : key
    const listed = await deps.sessions()
    const repos = await byRepository(listed, only)
    for (const [checkout, repo] of repos) {
      if (closed) return
      try {
        await buildRepository(checkout, repo)
      } catch (err) {
        failed.set(checkout, now())
        console.warn('[prompt-index] not built', (err as Error).message)
      }
    }
    // An empty list is more likely a scan that failed than a machine with no session.
    if (!only && listed.length && !closed) await sweepFiles(repos)
  }

  // ---- One build at a time -------------------------------------------------------

  let tail: Promise<void> = Promise.resolve()
  /** Asked for and not yet started: a second request is the same one. */
  const waiting = new Map<string, Promise<void>>()
  /** Waiting or running, by key. */
  const pending = new Map<string, number>()

  function refresh(checkout: string = EVERY): Promise<void> {
    if (closed) return Promise.resolve()
    const queued = waiting.get(checkout)
    if (queued) return queued
    pending.set(checkout, (pending.get(checkout) ?? 0) + 1)
    const run = tail.then(async () => {
      waiting.delete(checkout)
      try {
        if (!closed) await build(checkout)
      } catch (err) {
        console.warn('[prompt-index] build failed', (err as Error).message)
      } finally {
        const left = pending.get(checkout)! - 1
        if (left) pending.set(checkout, left)
        else pending.delete(checkout)
      }
    })
    waiting.set(checkout, run)
    tail = run
    return run
  }

  // ---- Search ------------------------------------------------------------------

  /** Whether something shows that the index no longer says what the transcripts say. */
  async function isOld(checkout: string, sessions: readonly IndexedSession[]): Promise<boolean> {
    const last = looked.get(checkout)
    if (!last || now() - last.at > OLD_AFTER_MS) return true
    if ((await deps.switchStamp()) !== last.stamp) return true
    for (const [dir, mtimeMs] of last.dirs) {
      if (((await statOrNull(dir))?.mtimeMs ?? 0) !== mtimeMs) return true
    }
    for (const s of sessions) {
      const stat = await statOrNull(s.path)
      if (!stat || stat.size !== s.size || stat.mtimeMs !== s.mtimeMs) return true
    }
    return false
  }

  async function search(
    checkout: string,
    query: string,
    { build: mayBuild = true, denied }: PromptSearchOptions = {}
  ): Promise<PromptAnswer> {
    if (!digestTargetAllowed(checkout, homedir())) return {}
    // The switch first: unreadable, nothing is answered.
    await refusal(checkout, checkout, null)
    const raw = await readOrNull(join(deps.dir(), fileName(checkout)))
    const sessions = raw === null ? null : await parseIndex(raw, checkout, pause)
    // On a disk that takes no write, each search would read every transcript again for nothing.
    const failing = now() - (failed.get(checkout) ?? -Infinity) < OLD_AFTER_MS
    const ask = mayBuild && !failing
    if (!sessions) {
      if (ask) void refresh(checkout)
      return { promptIndex: ask ? 'building' : 'unavailable' }
    }
    let old = await isOld(checkout, sessions)
    const allowed: IndexedSession[] = []
    for (const session of sessions) {
      if (await refusalOf(session.folder, checkout, session.lastAt)) {
        // Entries the switch now refuses are dropped at this look.
        if (session.prompts.length) old = true
      } else if (!denied?.(session.folder)) allowed.push(session)
    }
    const prompts: PromptHit[] = []
    const answered = new Set<string>()
    for (const holders of await searchPrompts(allowed, query, pause)) {
      if (prompts.length === ANSWER_PROMPTS_MAX) break
      for (const found of holders) {
        // A transcript that is gone is not answered; the next holder of the same text is.
        if (!(await statOrNull(found.session.path))) {
          old = true
          continue
        }
        // Its session may be in the answer already, with a better text.
        if (!answered.has(found.session.sessionId)) {
          answered.add(found.session.sessionId)
          prompts.push(quotePrompt(found, query))
        }
        break
      }
    }
    if (old && ask) void refresh(checkout)
    const building = pending.has(checkout) || pending.has(EVERY)
    const incomplete = building ? 'building' : old && failing ? 'unavailable' : null
    return {
      ...(prompts.length ? { prompts } : {}),
      ...(incomplete ? { promptIndex: incomplete } : {})
    }
  }

  return {
    refresh: (checkout) => refresh(checkout),
    async refreshFolder(folder) {
      const probe = await probeGitIdentity(folder)
      if (probe.state !== 'unknown') {
        await refresh(resolveMemoryCheckout(folder, probe.meta.repoId))
      }
    },
    async search(checkout, query, opts) {
      try {
        return await search(checkout, query, opts)
      } catch (err) {
        console.warn('[prompt-index] not answered', (err as Error).message)
        return { promptIndex: 'unavailable' }
      }
    },
    async settled() {
      let last: Promise<void> | null = null
      while (last !== tail) await (last = tail)
    },
    close() {
      closed = true
    }
  }
}

// ---- The app's one index --------------------------------------------------------

let live: PromptIndex | null = null

export function setPromptIndex(index: PromptIndex | null): void {
  live = index
}

/** What `memory_query` adds for this repository; nothing where no index was set up. */
export function searchPromptIndex(
  checkout: string,
  query: string,
  opts?: PromptSearchOptions
): Promise<PromptAnswer> {
  return live ? live.search(checkout, query, opts) : Promise.resolve({})
}
