/**
 * The I/O of the prompt index: one file per repository under Harnu's own settings folder (never
 * under `.harnu/`, which can be committed), built from the transcripts. One build runs at a time,
 * in short pieces; a query answers from the file that is there and asks for a build when it looks
 * old.
 *
 * A record outlives its transcript, and is then the only copy of what a person typed. It leaves by
 * three doors: Forget, the digest switch and the size limits. What a build reads can add to it, mask
 * it again or replace a prompt with the same prompt; what a build does not find is no reason to drop
 * it. A file that cannot be read is never written over, and one with a row that does not parse is
 * set aside. Another Harnu may write the same files, so a file is replaced only under its lock and
 * only if it is still the one that was read.
 *
 * The digest switch, a folder's own or the default for one that has none, decides whose prompts
 * exist, and it is asked again for every answer. No
 * Electron here: what only the app knows comes in as {@link PromptIndexDeps}.
 *
 * The command log (`command-log.ts`) is built, answered, erased and forgotten from here, so one
 * switch, one lock and one Forget hold for both.
 */

import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { withLockFile } from '../gc/repo-lock-shell'
import { probeGitIdentity } from '../git-probe'
import { atomicWriteFile } from './atomic-write'
import {
  createCommandLog,
  gone,
  hashOf,
  NewerFile,
  statOrNull,
  type CommandSearch
} from './command-log'
import { digestTargetAllowed, type DigestRefusal, type DigestSource } from './digest-core'
import { readTranscriptLines } from './digest-io'
import { resolveMemoryCheckout } from './memory-core'
import {
  ANSWER_PROMPTS_MAX,
  endRead,
  foldPromptLines,
  lineField,
  parseIndex,
  PROMPT_INDEX_SCHEMA,
  quotePrompt,
  quoteReply,
  rankPrompts,
  serializeIndex,
  stillHeld,
  withKept,
  type FoundPrompt,
  type IndexedSession,
  type Prompt,
  type PromptAnswer,
  type PromptHit,
  type SessionRead
} from './prompt-index-core'
import { promptWords } from './past-words-index'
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
  /** Whether a folder with no value of its own is captured; taken for yes when left out. */
  captureByDefault?(): Promise<boolean>
  now?(): number
  /** The most a repository's command log takes; {@link LOG_MAX_BYTES} when left out. */
  commandLogMaxBytes?: number
  /** How long into a search commands are still looked for; {@link COMMAND_BUDGET_MS} left out. */
  commandBudgetMs?: number
  /** Gives the process back between two pieces of work. */
  pause?(): Promise<unknown>
}

export interface PromptSearchOptions {
  /** Ask for a build when the index looks old. False for a caller that may write nothing. */
  build?: boolean
  /** Folders blocked for agents: nothing of their sessions is answered. */
  denied?: (folder: string) => boolean
  /** The query asked in other words: each is searched and the lists are merged. */
  also?: readonly string[]
}

export interface PromptIndex {
  /** Bring one repository's index up to date, or every one. */
  refresh(checkout?: string): Promise<void>
  /** Bring up to date the repository `folder` belongs to. */
  refreshFolder(folder: string): Promise<void>
  search(checkout: string, query: string, opts?: PromptSearchOptions): Promise<PromptAnswer>
  /**
   * How many sessions of this repository have text that only the index still holds: their
   * transcript is gone, or no longer holds it. Rejects when the index or the switch cannot be read.
   */
  keptSessions(checkout: string): Promise<number>
  /**
   * For a query that reads no past session: what is held in memory of one is let go once the switch
   * or what it was made of has changed. Never rejects.
   */
  release(): Promise<void>
  /**
   * Erases that text, and resolves with how many sessions had some: null when a file did not parse
   * or a transcript could not be read, whose record stays as it is. Rejects when nothing could be
   * written; it is then as it was.
   */
  forget(checkout: string): Promise<number | null>
  /**
   * Erases, of every repository, what the switch refuses now. Rejects when a part could not be
   * written: that part then still holds it, until a later build gets through.
   */
  eraseRefused(): Promise<void>
  /**
   * With capture off by default, whether an erase, of the switch or of a later build, left text
   * behind that no build since has erased.
   */
  eraseOwed(): boolean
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

/** The most askings of one text whose reply is looked at for a query, the newest first. */
const REPLIES_MAX = 200
/** How much of the replies is looked at between two pauses. */
const REPLY_CHARS_PER_PAUSE = 1 << 15
/**
 * How long into a search the command log is still read. What was found by then is answered, so the
 * time to put it into the answer comes after this.
 */
const COMMAND_BUDGET_MS = 1_200
/**
 * Past that: the last piece of the log and the answer. Then the commands are given up, counted from
 * the start of the search: 300 ms under what `memory_query` gives past sessions, for what is still
 * to be done with the prompts, so that waiting for the command log never costs them.
 */
const COMMAND_GRACE_MS = 500
/** A file of one repository: its index, a temporary copy, one set aside, or its lock. */
const OWN_FILE = /^\.?([0-9a-f]{24})\./
const LOCK_FILE = /\.lock(\.reclaim)?$/
/** How often a build starts again because another writer got there first. */
const WRITE_TRIES = 3
/** A lock is held for one read and one write; an older one was left by a process that died. */
const LOCK_STALE_MS = 60_000
const LOCK_WAIT_MS = 15_000
/** Writing the holder into a new lock takes no time: one still empty after this has none. */
const LOCK_EMPTY_STALE_MS = 3_000

const keptName = (checkout: string): string => `${hashOf(checkout)}.kept.jsonl`
/** Schema 5 and before. Its own name since, so a Harnu that old cannot write over what is kept. */
const legacyName = (checkout: string): string => `${hashOf(checkout)}.jsonl`

const inBotHome = (folder: string): boolean =>
  (folder + sep).includes(`${sep}.harnu${sep}bots${sep}`)

/** Null only for a file that is not there: one that cannot be read must not be written over. */
async function readIfThere(path: string): Promise<string | null> {
  try {
    return await fs.readFile(path, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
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

/**
 * A record that holds more than one transcript of its own says: the next read of it is from the
 * start, as reading on would add again what that transcript gains back.
 */
const fromStart = (record: IndexedSession): IndexedSession => ({ ...record, offset: 0, mark: '' })

/** Whether `held` has a prompt that did not come from `read`. */
const addsTo = (held: SessionRead, read: SessionRead): boolean =>
  held.prompts.some((prompt) => !read.prompts.includes(prompt))

/** The sessions of one repository, and those git could not place this time. */
interface Repo {
  /** A session listed twice has two transcripts. */
  sessions: Map<string, PromptSession[]>
  unplaced: Set<string>
}

const noSessions = (): Repo => ({ sessions: new Map(), unplaced: new Set() })

/** What a repository's files hold. */
interface Disk {
  /** The index and the file of an older schema, as they were read. */
  texts: (string | null)[]
  records: Map<string, IndexedSession>
  /** Which of the two do not parse, whole or in part. */
  broken: string[]
  /** A newer Harnu wrote one: nothing here may replace it. */
  newer: boolean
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
  /** The questions answered `unknown`: each build asks them again, as git may tell by then. */
  const unsure = new Set<string>()
  let owed = false
  /** A build that could not finish, and when: a search asks for no other until this is old. */
  const failed = new Map<string, number>()
  /** Further transcripts of a listed session, as their prompts went into its record. */
  const copiesRead = new Set<string>()
  /** The switch every kept file was last looked at under; null until the first build. */
  let visited: string | null = null
  let closed = false

  /** The switch's answer, remembered until the switch changes: asking can cost a git process. */
  async function refusal(
    folder: string,
    checkout: string | undefined,
    lastAt: string | null,
    elsewhere = false
  ): Promise<DigestRefusal | null> {
    const stamp = await deps.switchStamp()
    if (stamp !== answersOf) {
      answers.clear()
      answersOf = stamp
    }
    const key = [folder, checkout, lastAt, elsewhere].join('\0')
    let answer = answers.get(key)
    if (answer === undefined) {
      answer = await deps.refusal({ folder, ownerRepo: checkout, lastAt, elsewhere })
      // The switch may have changed while this was asked: an answer from before is not kept.
      if (stamp === answersOf) answers.set(key, answer)
      if (answer === 'unknown') unsure.add(key)
    }
    return answer
  }

  /** Why nothing of this session may be kept or answered, or null when it may. */
  async function refusalOf(
    folder: string,
    checkout: string | undefined,
    lastAt: string | null,
    elsewhere?: boolean
  ): Promise<DigestRefusal | null> {
    const folderWide = await refusal(folder, checkout, null, elsewhere)
    return folderWide === 'before-on' ? refusal(folder, checkout, lastAt, elsewhere) : folderWide
  }

  /** Whether what is already kept of this session stays: refused is erased, unknown is not. */
  async function keeps(
    folder: string,
    checkout: string | undefined,
    lastAt: string | null
  ): Promise<boolean> {
    const said = await refusalOf(folder, checkout, lastAt)
    return said === null || said === 'unknown'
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
      if (!out) repos.set(checkout, (out = noSessions()))
      return out
    }
    if (only) repo(only)
    for (const session of listed) {
      const checkout = checkoutOf.get(session.folder)
      if (checkout && (!only || checkout === only)) {
        const { sessions } = repo(checkout)
        sessions.set(session.sessionId, [...(sessions.get(session.sessionId) ?? []), session])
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
    /** The record as it is, the only copy left, unless the switch refuses it. */
    const kept = async (): Promise<IndexedSession | null> =>
      old?.prompts.length && (await keeps(old.folder, checkout, old.lastAt)) ? old : null
    // Nothing is read of it here; what was kept may come from a folder that is on.
    const switched = await refusal(folder, checkout, null)
    if (switched === 'off' || switched === 'unknown') return kept()
    // Taken before the read: what is written meanwhile shows as a change next time.
    const stat = await statOrNull(path)
    if (!stat) return kept()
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
    // What was kept is judged by the folder it came from, before anything is added to it.
    const prior = await kept()
    const same = old?.path === path && old.folder === folder ? old : undefined
    if (same && same.size === stat.size && same.mtimeMs === stat.mtimeMs) {
      const said = await refusalOf(folder, checkout, same.lastAt)
      if (said === 'unknown') return prior
      if (said) return refusedRecord(same.lastAt)
      if (!same.refused) return same
    }
    const grown =
      !!same &&
      !same.refused &&
      same.offset > 0 &&
      stat.size > same.size &&
      (await markOf(path, same.offset)) === same.mark
    const read: SessionRead = grown
      ? {
          prompts: [...same.prompts],
          firstAt: same.firstAt,
          lastAt: same.lastAt,
          ...(same.keyOpen !== undefined ? { keyOpen: same.keyOpen } : {})
        }
      : { prompts: [], firstAt: null, lastAt: null }
    const offset = await readTranscriptLines(path, grown ? same.offset : 0, (lines) => {
      foldPromptLines(lines, read)
    })
    if (offset === null) return prior
    endRead(read)
    // Read from the start, the transcript may hold less than what was kept of it.
    const held = !grown && prior ? withKept(read, prior) : read
    const said = await refusalOf(folder, checkout, held.lastAt)
    // Nothing new is taken in, and what was there stays.
    if (said === 'unknown') return prior
    if (said) return refusedRecord(held.lastAt)
    const record = { ...about, offset, mark: await markOf(path, offset), ...held }
    return addsTo(held, read) ? fromStart(record) : record
  }

  /** `record`, with what one more transcript of its session holds. */
  async function withCopy(
    record: IndexedSession,
    { transcriptPath, folder }: PromptSession,
    checkout: string
  ): Promise<IndexedSession> {
    const read: SessionRead = { prompts: [], firstAt: null, lastAt: null }
    const offset = await readTranscriptLines(transcriptPath, 0, (lines) => {
      foldPromptLines(lines, read)
    })
    if (offset === null) return record
    endRead(read)
    if (await refusalOf(folder, checkout, read.lastAt)) return record
    const held = withKept(record, read)
    return addsTo(held, record) ? fromStart(held) : held
  }

  /** Both files of a repository; the newer format wins where both hold a session. */
  async function load(checkout: string): Promise<Disk> {
    const disk: Disk = { texts: [], records: new Map(), broken: [], newer: false }
    for (const name of [keptName(checkout), legacyName(checkout)]) {
      const raw = await readIfThere(join(deps.dir(), name))
      disk.texts.push(raw)
      if (raw === null) continue
      const parsed = await parseIndex(raw, checkout, pause)
      if (!parsed || parsed.damaged) disk.broken.push(name)
      if (!parsed) continue
      if (parsed.schema > PROMPT_INDEX_SCHEMA) disk.newer = true
      for (const s of parsed.sessions) {
        const first = disk.records.get(s.sessionId)
        disk.records.set(s.sessionId, first ? fromStart(withKept(first, s)) : s)
      }
    }
    return disk
  }

  /** Whether both files are still as `disk` read them. */
  async function unchanged(checkout: string, disk: Disk): Promise<boolean> {
    for (const [i, name] of [keptName(checkout), legacyName(checkout)].entries()) {
      if ((await readIfThere(join(deps.dir(), name))) !== disk.texts[i]) return false
    }
    return true
  }

  /** Runs `work` while no other writer, of this or of another Harnu, touches that repository. */
  async function locked<T>(hash: string, work: () => Promise<T>): Promise<T> {
    await fs.mkdir(deps.dir(), { recursive: true, mode: 0o700 })
    const lock = join(deps.dir(), `${hash}.lock`)
    const until = Date.now() + LOCK_WAIT_MS
    for (;;) {
      const held = await withLockFile(lock, work, {
        staleMs: LOCK_STALE_MS,
        emptyStaleMs: LOCK_EMPTY_STALE_MS
      })
      if (held.ok) return held.value
      if (held.reason === 'unavailable') throw new Error(held.message)
      if (Date.now() > until) throw new Error('another Harnu is writing the index')
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }

  const commands = createCommandLog({
    dir: () => join(dirname(deps.dir()), 'command-log'),
    refusal,
    refusalOf,
    switchStamp: () => deps.switchStamp(),
    locked,
    markOf,
    pause,
    closed: () => closed,
    maxBytes: deps.commandLogMaxBytes
  })

  /**
   * Brings one repository's index up to date. `complete` says that `repo` lists every session the
   * repository has; `unlisted`, that the file is only here for what was kept.
   */
  async function buildRepository(
    checkout: string,
    repo: Repo,
    complete: boolean,
    unlisted = false
  ): Promise<void> {
    if (!digestTargetAllowed(checkout, homedir())) return
    const file = join(deps.dir(), keptName(checkout))
    for (let tries = 0; tries < WRITE_TRIES; tries++) {
      const stamp = await deps.switchStamp()
      const disk = await load(checkout)
      if (disk.newer) throw new NewerFile('written by a newer Harnu')
      const dirs = new Map<string, number>()
      for (const { transcriptPath } of [...repo.sessions.values()].flat()) {
        const dir = dirname(transcriptPath)
        if (!dirs.has(dir)) dirs.set(dir, (await statOrNull(dir))?.mtimeMs ?? 0)
      }
      const wanted = new Map(repo.sessions)
      // A record no listing names is looked at where it says it came from.
      for (const { sessionId, path, folder } of disk.records.values()) {
        if (wanted.has(sessionId) || repo.unplaced.has(sessionId)) continue
        wanted.set(sessionId, [{ sessionId, transcriptPath: path, folder }])
      }
      const next: IndexedSession[] = []
      const copied: string[] = []
      for (const [sessionId, listed] of wanted) {
        await pause()
        if (closed) return
        const old = disk.records.get(sessionId)
        const main = listed.find((s) => s.transcriptPath === old?.path) ?? listed[listed.length - 1]
        let record = await lookAt(main, old, checkout)
        for (const copy of listed) {
          if (copy.transcriptPath === main.transcriptPath) continue
          const stat = await statOrNull(copy.transcriptPath)
          if (!stat) continue
          const key = [checkout, copy.transcriptPath, stat.size, stat.mtimeMs, stamp].join('\0')
          // Its prompts are already in the record on disk.
          if (old?.prompts.length && copiesRead.has(key)) continue
          record ??= await lookAt(copy, undefined, checkout)
          if (!record || record.refused) continue
          record = await withCopy(record, copy, checkout)
          copied.push(key)
        }
        if (record) next.push(record)
      }
      for (const id of repo.unplaced) {
        const old = disk.records.get(id)
        if (!old || repo.sessions.has(id)) continue
        if (await keeps(old.folder, checkout, old.lastAt)) next.push(old)
      }
      const text = await serializeIndex(checkout, next, pause)
      if (closed) return
      const written = await locked(hashOf(checkout), async () => {
        // What is left out was refused by the switch as it was; one turned since is asked again.
        if ((await deps.switchStamp()) !== stamp) return false
        if (!(await unchanged(checkout, disk))) return false
        for (const name of disk.broken) {
          const path = join(deps.dir(), name)
          await fs.rename(path, `${path}.${randomUUID()}.aside`)
        }
        if (unlisted && !next.length) await fs.rm(file, { force: true })
        else if (disk.broken.length || text !== disk.texts[0]) {
          await atomicWriteFile(file, text, 0o600)
        }
        await fs.rm(join(deps.dir(), legacyName(checkout)), { force: true })
        return true
      })
      if (!written) continue
      for (const key of copied) copiesRead.add(key)
      // A file only passed by, with no listing for it, is not thereby up to date.
      if (!unlisted || complete) looked.set(checkout, { at: now(), stamp, dirs })
      failed.delete(checkout)
      return
    }
    throw new Error('the index keeps changing')
  }

  async function filesOf(hash: string): Promise<string[]> {
    const names = await fs.readdir(deps.dir()).catch((): string[] => [])
    return names.filter((name) => OWN_FILE.exec(name)?.[1] === hash && !LOCK_FILE.test(name))
  }

  /** The repository a hash stands for, as its own files say. */
  async function checkoutOfFiles(hash: string): Promise<string | null> {
    for (const name of await filesOf(hash)) {
      const head = (await readIfThere(join(deps.dir(), name)))?.split('\n', 1)[0]
      const checkout = head ? lineField(head, 'checkout') : null
      if (checkout && hashOf(checkout) === hash) return checkout
    }
    return null
  }

  /** Takes out of a file that is not an index what the switch refuses, line by line. */
  async function scrub(name: string, checkout: string | null): Promise<void> {
    const file = join(deps.dir(), name)
    const raw = await readIfThere(file)
    if (raw === null) return
    const stamp = await deps.switchStamp()
    const left: string[] = []
    let rows = 0
    let refused = false
    // Off by default, a row that says no folder is not known to be of one that is on.
    const dropsUnplaced = (await deps.captureByDefault?.()) === false
    for (const line of raw.split('\n').filter(Boolean)) {
      const folder = lineField(line, 'folder')
      if (folder === null) {
        // What cannot be placed goes with whatever is refused; the head line stays.
        if (lineField(line, 'checkout') !== null) left.push(line)
        else refused ||= dropsUnplaced
        // With no head to say the repository, a folder git cannot place is not known to be off.
      } else if (!(await keeps(folder, checkout ?? undefined, lineField(line, 'lastAt')))) {
        refused = true
      } else {
        left.push(line)
        rows++
      }
    }
    // A switch turned since: the build runs again and asks anew.
    if (!refused || (await deps.switchStamp()) !== stamp) return
    if (!rows) await fs.rm(file, { force: true })
    else await atomicWriteFile(file, `${left.join('\n')}\n`, 0o600)
  }

  /** What is left beside an index: copies a crash left, files set aside, a newer Harnu's own. */
  async function tidy(hash: string, checkout: string | null): Promise<void> {
    await locked(hash, async () => {
      for (const name of await filesOf(hash)) {
        const path = join(deps.dir(), name)
        // Written only under this lock: one found here was left behind.
        if (name.endsWith('.tmp')) await fs.rm(path, { force: true })
        else if (name.endsWith('.aside') || !checkout) await scrub(name, checkout)
        else {
          const head = (await readIfThere(path))?.split('\n', 1)[0] ?? ''
          if (Number(/"schema":(\d+)/.exec(head)?.[1]) > PROMPT_INDEX_SCHEMA) {
            await scrub(name, checkout)
          }
        }
      }
    })
  }

  /**
   * A switch turned during a build has not been asked of what was written before it. True when
   * everything was looked at and written.
   */
  async function build(key: string): Promise<boolean> {
    let whole = false
    try {
      whole = await buildSteady(key)
      return whole
    } finally {
      await noteErased(key, whole)
    }
  }

  /** What a build with capture off left behind, until one of every repository leaves nothing. */
  async function noteErased(key: string, whole: boolean): Promise<void> {
    // A whole build with nothing owed changes nothing, so the switch is not read for it.
    if (closed || !deps.captureByDefault || (whole && !owed)) return
    // A switch that cannot be read says so itself; what was owed stays owed.
    const on = await deps.captureByDefault().catch(() => null)
    if (on === null) return
    if (on) owed = false
    else if (!whole) owed = true
    else if (key === EVERY) owed = false
  }

  async function buildSteady(key: string): Promise<boolean> {
    for (let tries = 0; tries < WRITE_TRIES && !closed; tries++) {
      const stamp = await deps.switchStamp()
      const whole = await buildOnce(key)
      if ((await deps.switchStamp()) === stamp) return whole
    }
    return false
  }

  async function buildOnce(key: string): Promise<boolean> {
    for (const asked of unsure) answers.delete(asked)
    unsure.clear()
    const only = key === EVERY ? null : key
    const listed = await deps.sessions()
    const repos = await byRepository(listed, only)
    // An empty list is more likely a scan that failed than a machine with no session.
    const complete = listed.length > 0
    let whole = true
    const attempt = async (checkout: string, work: () => Promise<void>): Promise<void> => {
      try {
        await work()
      } catch (err) {
        // A newer Harnu's file is cut of what is refused by `tidy`, which fails for itself.
        whole &&= err instanceof NewerFile
        failed.set(checkout, now())
        console.warn('[prompt-index] not built', (err as Error).message)
      }
    }
    // Apart, so that a command log that cannot be written stops no prompt.
    const attemptCommands = async (
      checkout: string,
      sessions: ReadonlyMap<string, readonly PromptSession[]>
    ): Promise<void> => {
      try {
        await commands.build(checkout, sessions)
      } catch (err) {
        // A newer command log was cut of what is refused before it said so.
        whole &&= err instanceof NewerFile
        console.warn('[command-log] not built', (err as Error).message)
      }
    }
    const built = new Map<string, string>()
    for (const [checkout, repo] of repos) {
      if (closed) return false
      built.set(hashOf(checkout), checkout)
      await attempt(checkout, () => buildRepository(checkout, repo, complete))
      await attemptCommands(checkout, repo.sessions)
    }

    // A repository that lists no session is looked at only here: by every pass of all of them, and
    // by the first build after the start and after the switch changes.
    const stamp = await deps.switchStamp()
    if (only && stamp === visited) return whole
    const names = await fs.readdir(deps.dir()).catch((): string[] => [])
    const hashes = [
      ...names.flatMap((name) => OWN_FILE.exec(name)?.[1] ?? []),
      ...(await commands.hashes())
    ]
    for (const hash of new Set(hashes)) {
      if (closed) return false
      await attempt(hash, async () => {
        const checkout =
          built.get(hash) ??
          (await checkoutOfFiles(hash)) ??
          (await commands.checkoutOf(hash).catch(() => null))
        if (checkout && !built.has(hash)) {
          await attempt(checkout, () =>
            buildRepository(checkout, noSessions(), !only && complete, true)
          )
          await attemptCommands(checkout, new Map())
        }
        await tidy(hash, checkout)
      })
    }
    if (whole) visited = stamp
    return whole
  }

  /** The prompts these transcripts hold now; null when one of them cannot be read. */
  async function promptsIn(paths: readonly string[]): Promise<Prompt[] | null> {
    const held: Prompt[] = []
    for (const path of paths) {
      const read: SessionRead = { prompts: [], firstAt: null, lastAt: null }
      const offset = await readTranscriptLines(path, 0, (lines) => {
        foldPromptLines(lines, read)
      })
      if (offset === null) return null
      held.push(...endRead(read).prompts)
    }
    return held
  }

  /**
   * Takes what only the index holds out of the records: `left` is them without it, `only` those
   * that had some. `unread` says a transcript could not be read, and its record is left whole.
   */
  async function apart(
    records: Iterable<IndexedSession>,
    listed: readonly PromptSession[]
  ): Promise<{ left: IndexedSession[]; only: IndexedSession[]; unread: boolean }> {
    const paths = new Map<string, string[]>()
    for (const s of listed) {
      paths.set(s.sessionId, [...(paths.get(s.sessionId) ?? []), s.transcriptPath])
    }
    const left: IndexedSession[] = []
    const only: IndexedSession[] = []
    let unread = false
    for (const record of records) {
      await pause()
      if (closed) throw new Error('the index is closed')
      const present: string[] = []
      for (const path of new Set([record.path, ...(paths.get(record.sessionId) ?? [])])) {
        if (!(await gone(path))) present.push(path)
      }
      if (!present.length) {
        if (record.prompts.length) only.push(record)
        continue
      }
      // Built from the one transcript there is, as it is now, and holding no more than it: nothing
      // to read. A record that does hold more has no offset.
      const stat = present.length === 1 && record.offset ? await statOrNull(record.path) : null
      const asBuilt =
        present[0] === record.path && stat?.size === record.size && stat.mtimeMs === record.mtimeMs
      const held = asBuilt || !record.prompts.length ? undefined : await promptsIn(present)
      if (held === null) unread = true
      const rest = held ? stillHeld(record, held) : null
      if (rest?.only) only.push(record)
      // A shortened record is read again, also when the file it came from returns unchanged.
      left.push(rest && rest.left !== record ? { ...fromStart(rest.left), size: -1 } : record)
    }
    return { left, only, unread }
  }

  /** How many sessions Forget would take text from, whatever the switch says of them now. */
  async function keptSessions(checkout: string): Promise<number> {
    if (!digestTargetAllowed(checkout, homedir())) return 0
    // Asked only so that a switch that cannot be read rejects the count.
    await refusal(checkout, checkout, null)
    const [typed, ran] = await Promise.allSettled([keptTyped(checkout), commands.kept(checkout)])
    const count = new Set([
      ...(typed.status === 'fulfilled' ? typed.value : []),
      ...(ran.status === 'fulfilled' ? ran.value : [])
    ]).size
    // Nothing counted and one side unknown: zero would say there is nothing to forget.
    const broken = [typed, ran].find((side) => side.status === 'rejected')
    if (!count && broken) throw broken.reason
    return count
  }

  /** The sessions whose typed text is kept here and nowhere else. */
  async function keptTyped(checkout: string): Promise<string[]> {
    const disk = await load(checkout)
    if (disk.newer) throw new NewerFile('written by a newer Harnu')
    const { only } = await apart(disk.records.values(), await deps.sessions())
    return only.map((r) => r.sessionId)
  }

  async function erase(checkout: string): Promise<number | null> {
    if (closed) throw new Error('the index is closed')
    if (!digestTargetAllowed(checkout, homedir())) return 0
    const listed = await deps.sessions()
    const repo = (await byRepository(listed, checkout)).get(checkout)
    // Each of the two is erased whatever happens to the other.
    const [typed] = await Promise.allSettled([eraseTyped(checkout, listed)])
    const [ran] = await Promise.allSettled([commands.forget(checkout, repo?.sessions ?? new Map())])
    if (typed.status === 'rejected' || ran.status === 'rejected') {
      throw new Error(notErased(typed, ran))
    }
    return typed.value === null ? null : new Set([...typed.value, ...ran.value]).size
  }

  /** What is left to say when one of the two could not be erased, or neither. */
  function notErased(
    typed: PromiseSettledResult<unknown>,
    ran: PromiseSettledResult<unknown>
  ): string {
    const why = (side: PromiseSettledResult<unknown>): string =>
      side.status === 'rejected' ? (side.reason as Error).message : 'some text may remain'
    // A null typed side ran and could not read everything: nothing is said to be erased of it.
    if (typed.status === 'fulfilled' && typed.value !== null) {
      return `the command log could not be erased (${why(ran)}); the typed prompts were erased`
    }
    if (ran.status === 'fulfilled') {
      return `the typed prompts could not be erased (${why(typed)}); the command log was erased`
    }
    return `the typed prompts could not be erased (${why(typed)}), and the command log could not be erased (${why(ran)})`
  }

  /** The sessions typed text was taken from; null when a part could not be read. */
  async function eraseTyped(
    checkout: string,
    listed: readonly PromptSession[]
  ): Promise<string[] | null> {
    for (let tries = 0; tries < WRITE_TRIES; tries++) {
      // Transcripts are read before the lock is taken: it is held for one read and one write.
      const disk = await load(checkout)
      if (disk.newer) throw new NewerFile('written by a newer Harnu')
      const { left, only, unread } = await apart(disk.records.values(), listed)
      const text = disk.texts.some((t) => t !== null)
        ? await serializeIndex(checkout, left, pause)
        : null
      const done = await locked(hashOf(checkout), async () => {
        if (!(await unchanged(checkout, disk))) return false
        if (text !== null) {
          const file = join(deps.dir(), keptName(checkout))
          if (disk.texts[1] === null) await atomicWriteFile(file, text, 0o600)
          else {
            // Through the old file's name and then over the other one: stopped anywhere, no file
            // still holds what another has already lost.
            const legacy = join(deps.dir(), legacyName(checkout))
            await atomicWriteFile(legacy, text, 0o600)
            await fs.rename(legacy, file)
          }
        }
        // A copy left by a crash or set aside may hold the same text.
        for (const name of await filesOf(hashOf(checkout))) {
          if (/\.(tmp|aside)$/.test(name)) await fs.rm(join(deps.dir(), name), { force: true })
        }
        return true
      })
      if (!done) continue
      // A further transcript of a session is read again: what it gave may be out now.
      copiesRead.clear()
      return disk.broken.length || unread ? null : only.map((r) => r.sessionId)
    }
    throw new Error('the index keeps changing')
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

  /** In the builds' own line, so that none of them writes back what `work` just erased. */
  function inLine<T>(work: () => Promise<T>): Promise<T> {
    const run = tail.then(work)
    tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  /** Raised by each erase: what a search made of the files before it is not kept. */
  let erasures = 0

  /**
   * After an erase: the prompts' pieces held of past sessions go. The command log's go with the
   * rewrite that erases from it.
   */
  function letGo(): void {
    erasures++
    for (const checkout of readAt.keys()) promptWords(checkout).done()
  }

  const forget = (checkout: string): Promise<number | null> =>
    inLine(() => erase(checkout).finally(letGo))

  /** A build of every repository is what erases what the switch refuses. */
  const eraseRefused = (): Promise<void> =>
    inLine(async () => {
      const whole = !closed && (await build(EVERY).finally(letGo))
      if (!whole) throw new Error('not everything could be erased')
    })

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
      // A transcript that is gone says nothing new: what was kept of it is all there is.
      const stat = await statOrNull(s.path)
      if (stat && (stat.size !== s.size || stat.mtimeMs !== s.mtimeMs)) return true
    }
    return false
  }

  /** The commands found; none, and `incomplete`, where the log fails or takes too long. */
  async function commandsInTime(
    checkout: string,
    query: string,
    { denied, also = [] }: PromptSearchOptions,
    started: number
  ): Promise<CommandSearch> {
    const none: CommandSearch = { commands: [], stale: false, incomplete: true }
    const deadline = started + (deps.commandBudgetMs ?? COMMAND_BUDGET_MS)
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<CommandSearch>((resolve) => {
      const left = Math.max(0, deadline + COMMAND_GRACE_MS - performance.now())
      timer = setTimeout(() => resolve(none), left)
      timer.unref()
    })
    const answer = commands.search(checkout, query, denied, deadline, also).catch((err) => {
      console.warn('[command-log] not answered', (err as Error).message)
      return none
    })
    try {
      return await Promise.race([answer, late])
    } finally {
      clearTimeout(timer)
    }
  }

  /** The kept file as it stands: another one after each write. */
  async function identityOf(path: string): Promise<string> {
    const stat = await statOrNull(path)
    return stat ? `${stat.ino}:${stat.size}:${stat.mtimeMs}` : ''
  }

  interface Quoted {
    hit: PromptHit
    path: string
    at: string
    text: string
  }

  const repliedAt = (prompt: IndexedSession['prompts'][number]): string =>
    prompt.replyAt ?? prompt.at

  const newestFirst = (a: FoundPrompt, b: FoundPrompt): number => {
    const [first, second] = [repliedAt(a.prompt), repliedAt(b.prompt)]
    return first < second ? 1 : first > second ? -1 : 0
  }

  async function quotes(
    checkout: string,
    allowed: IndexedSession[],
    query: string,
    also: readonly string[]
  ): Promise<Quoted[]> {
    const asked = [query, ...also]
    const out: Quoted[] = []
    const answered = new Set<string>()
    // A short prompt is asked thousands of times: each reply is masked once for a query, the
    // process is given back while they are, and each transcript is looked for once.
    const read = new Map<string, string | null>()
    let since = 0
    const quoteOf = async (reply: string): Promise<string | null> => {
      let quote = read.get(reply)
      if (quote !== undefined) return quote
      if (since >= REPLY_CHARS_PER_PAUSE) {
        since = 0
        await pause()
      }
      since += reply.length
      read.set(reply, (quote = quoteReply(reply, asked)))
      return quote
    }
    const there = new Map<string, boolean>()
    const resumable = async (path: string): Promise<boolean> => {
      let is = there.get(path)
      if (is === undefined) there.set(path, (is = !!(await statOrNull(path))))
      return is
    }
    for (const holders of await rankPrompts(allowed, query, also, pause, promptWords(checkout))) {
      if (out.length === ANSWER_PROMPTS_MAX) break
      // The newest reply that holds a word of the query is the one quoted; without one among the
      // newest askings, the oldest prompt. Of those, one whose transcript is still there, which
      // can be resumed.
      const newest = [...holders].sort(newestFirst)
      let reply: string | undefined
      let quote: string | null = null
      for (const { prompt } of newest.slice(0, REPLIES_MAX)) {
        if (prompt.reply) quote = await quoteOf(prompt.reply)
        if (quote !== null) {
          reply = prompt.reply
          break
        }
      }
      const choice =
        reply === undefined ? holders : newest.filter(({ prompt }) => prompt.reply === reply)
      let best = choice[0]
      for (const found of choice) {
        if (await resumable(found.session.path)) {
          best = found
          break
        }
      }
      // Its session may be in the answer already, with a better text.
      if (answered.has(best.session.sessionId)) continue
      answered.add(best.session.sessionId)
      const { at, text } = best.prompt
      const hit = quotePrompt(best, query, also, quote)
      out.push({ hit, path: best.session.path, at, text })
    }
    return out
  }

  /** The quotes whose prompt the kept file still holds: it may have been erased meanwhile. */
  async function stillKept(
    checkout: string,
    identity: string,
    quoted: readonly Quoted[]
  ): Promise<PromptHit[]> {
    const kept = join(deps.dir(), keptName(checkout))
    if (!quoted.length || (await identityOf(kept)) === identity) return quoted.map((q) => q.hit)
    const raw = await readIfThere(kept).catch(() => null)
    const parsed = raw === null ? null : await parseIndex(raw, checkout, pause)
    const sessions = new Map(parsed?.sessions.map((s) => [s.path, s.prompts]))
    return quoted
      .filter((q) => sessions.get(q.path)?.some((p) => p.at === q.at && p.text === q.text))
      .map((q) => q.hit)
  }

  /** What the switch said and what was kept when a past search last read each repository. */
  const readAt = new Map<string, { stamp: string; kept: string }>()

  async function release(): Promise<void> {
    if (!readAt.size) return
    const stamp = await deps.switchStamp()
    for (const [checkout, then] of readAt) {
      const switched = stamp !== then.stamp
      const kept = join(deps.dir(), keptName(checkout))
      if (switched || (await identityOf(kept)) !== then.kept) promptWords(checkout).done()
      await commands.release(checkout, switched)
      if (switched) readAt.delete(checkout)
    }
  }

  async function search(
    checkout: string,
    query: string,
    opts: PromptSearchOptions = {}
  ): Promise<PromptAnswer> {
    const { build: mayBuild = true, denied, also = [] } = opts
    if (!digestTargetAllowed(checkout, homedir())) return {}
    const started = performance.now()
    const erasedBefore = erasures
    // The switch first: unreadable, nothing is answered.
    await refusal(checkout, checkout, null)
    const kept = join(deps.dir(), keptName(checkout))
    // Looked at before it is read, so a write that follows is seen at the end.
    const identity = await identityOf(kept)
    readAt.set(checkout, { stamp: await deps.switchStamp(), kept: identity })
    const raw = await readIfThere(kept).catch(() => null)
    const parsed = raw === null ? null : await parseIndex(raw, checkout, pause)
    const sessions = parsed?.schema === PROMPT_INDEX_SCHEMA ? parsed.sessions : null
    // On a disk that takes no write, each search would read every transcript again for nothing.
    const failing = now() - (failed.get(checkout) ?? -Infinity) < OLD_AFTER_MS
    const ask = mayBuild && !failing
    if (!sessions) {
      // Nothing kept: what was made of it goes.
      promptWords(checkout).done()
      if (ask) void refresh(checkout)
      const { commands: found } = await commandsInTime(checkout, query, opts, started)
      return {
        ...(found.length ? { commands: found } : {}),
        promptIndex: ask ? 'building' : 'unavailable'
      }
    }
    let old = parsed!.damaged || (await isOld(checkout, sessions))
    const allowed: IndexedSession[] = []
    for (const session of sessions) {
      const said = await refusalOf(session.folder, checkout, session.lastAt)
      if (said) {
        // Entries the switch now refuses are dropped at this look; unknown ones stay as they are.
        if (said !== 'unknown' && session.prompts.length) old = true
      } else if (!denied?.(session.folder)) allowed.push(session)
    }
    // The prompts and the commands answer apart: a fault in one leaves the other.
    let quoted: Quoted[] = []
    let failedPrompts = false
    try {
      quoted = await quotes(checkout, allowed, query, also)
    } catch (err) {
      console.warn('[prompt-index] prompts not answered', (err as Error).message)
      failedPrompts = true
    }
    // After the prompts, which a slow or broken command log must not cost.
    const ran = await commandsInTime(checkout, query, opts, started)
    old ||= ran.stale
    if (old && ask) void refresh(checkout)
    const building = pending.has(checkout) || pending.has(EVERY)
    const unread = (old && failing) || ran.incomplete || failedPrompts
    const prompts = await stillKept(checkout, identity, quoted)
    // An erase ran meanwhile: what this search made may still hold what was erased.
    if (erasures !== erasedBefore) promptWords(checkout).done()
    const incomplete = building ? 'building' : unread ? 'unavailable' : null
    return {
      ...(prompts.length ? { prompts } : {}),
      ...(ran.commands.length ? { commands: ran.commands } : {}),
      ...(incomplete ? { promptIndex: incomplete } : {})
    }
  }

  return {
    keptSessions,
    async release() {
      try {
        await release()
      } catch (err) {
        console.warn('[prompt-index] not released', (err as Error).message)
      }
    },
    forget,
    eraseRefused,
    eraseOwed: () => owed,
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

/** {@link PromptIndex.keptSessions} of the app's index; none where no index was set up. */
export function keptPromptSessions(checkout: string): Promise<number> {
  return live ? live.keptSessions(checkout) : Promise.resolve(0)
}

/** {@link PromptIndex.forget} of the app's index; rejects where nothing can be erased. */
export function forgetKeptPrompts(checkout: string): Promise<number | null> {
  return live ? live.forget(checkout) : Promise.reject(new Error('there is no prompt index'))
}

/** {@link PromptIndex.eraseRefused} of the app's index; rejects where nothing can be erased. */
export function eraseRefusedPrompts(): Promise<void> {
  return live ? live.eraseRefused() : Promise.reject(new Error('there is no prompt index'))
}

/** {@link PromptIndex.eraseOwed} of the index that is set up. */
export function promptEraseOwed(): boolean {
  return live?.eraseOwed() ?? false
}

/** {@link PromptIndex.release} of the app's index. */
export function releasePastSearch(): Promise<void> {
  return live ? live.release() : Promise.resolve()
}

/** What `memory_query` adds for this repository; nothing where no index was set up. */
export function searchPromptIndex(
  checkout: string,
  query: string,
  opts?: PromptSearchOptions
): Promise<PromptAnswer> {
  return live ? live.search(checkout, query, opts) : Promise.resolve({})
}
