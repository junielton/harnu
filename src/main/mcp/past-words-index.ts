/**
 * The pieces of {@link ./past-words-core} that are held in memory (search spec S-5): of the command
 * log, and of the prompts and replies. Nothing of them is written anywhere, and they are dropped when
 * not asked for a while, as the pages are.
 *
 * The log's pieces cover a run of its bytes. What they do not cover, the search reads as before: all
 * of it until the first build is done, the lines appended since the last one, and the oldest lines
 * when the pieces would take more than their budget. A log that is not the file the pieces were made
 * of, byte for byte up to where they end, drops them all, so an erased record is not looked up.
 *
 * The pieces live under the pages' ceiling, not beside it: they take what the pages leave, up to
 * {@link LOG_BYTES_MAX}, the log's oldest giving way first. Pages are never dropped for them.
 */

import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import type { FileHandle } from 'fs/promises'
import type { Within } from './command-search-core'
import { onPagesGrown, pageCacheBytes } from './memory-page-cache'
import type { PromptWords } from './prompt-index-core'
import { PIECE_LINES, pieceBytes, pieceMaker, type Piece } from './past-words-core'

/** As the pages: dropped when nothing asked for this long. */
const IDLE_MS = 30 * 60_000
/** Over all logs and prompts, counted. */
const LOG_BYTES_MAX = 35e6
/** What everything the search keeps may take (AC-5). */
const CEILING = 200e6
/** The process grows by somewhat more than the pages count. */
const PAGE_GROWTH = 1.1
/** Less room than this and nothing is made. */
const ROOM_MIN = 1e6
/** Pieces cut for room are made again once this much more is free. */
const ROOM_BACK = 5e6
/** How much of the log one piece covers: what is made in one slice of the process. */
const PIECE_BYTES = 1 << 19
/** How much before the end of what is covered tells that the file only grew. */
const TAIL = 4096
/** How much text of prompts goes into one piece. */
const PROMPT_CHARS = 1 << 19

export interface LogPiece {
  /** Where its lines start in the log, and where the last one ends. */
  at: number
  end: number
  piece: Piece
  /** Of each line: its time, where it starts from `at` and, after the last, where it ends. */
  times: Float64Array
  starts: Uint32Array
  /** Of each line: the numbers in `dirs` of the folders it names; 0 for none. */
  folders: Uint16Array
  cwds: Uint16Array
}

export interface Covered {
  pieces: readonly LogPiece[]
  dirs: readonly string[]
  from: number
  to: number
}

export interface LogWordsDeps {
  within: Within
  /** The time of the line that starts at `start`, as the search orders records. */
  timeAt: (chunk: Buffer, start: number) => number
  /** The folder a record names and the one it ran in, as its line holds them. */
  foldersOf: (line: Buffer) => readonly [string | undefined, string | undefined]
  pause: () => Promise<unknown>
  closed: () => boolean
}

interface State {
  ino: number
  born: number
  to: number
  mtimeMs: number
  tail: Buffer
  pieces: LogPiece[]
  dirs: string[]
  bytes: number
  /** The room there was when lines were left out for it. */
  cut?: number
  idle?: NodeJS.Timeout
}

const bytesOf = (held: LogPiece): number =>
  pieceBytes(held.piece) +
  held.times.byteLength +
  held.starts.byteLength +
  held.folders.byteLength +
  held.cwds.byteLength

type Maker = ReturnType<typeof pieceMaker>

/** The builds under way: what a test or a measurement waits for. */
const building = new Set<Promise<void>>()
export const pastBuilds = async (): Promise<void> => {
  while (building.size) await Promise.all(building)
}

const DEFAULTS = {
  bytes: LOG_BYTES_MAX,
  ceiling: CEILING,
  least: ROOM_MIN,
  piece: PIECE_BYTES,
  idleMs: IDLE_MS
}
let limits = DEFAULTS
/** Other limits, for a test or a measurement; with none, the app's. The prompts' pieces go. */
export function configurePastWords(next: Partial<typeof limits> = {}): void {
  limits = { ...DEFAULTS, ...next }
  dropPrompts()
  promptNeed = 0
}

/** What the pieces of the prompts take, and what they last needed, held or not. */
let promptBytes = 0
let promptNeed = 0
/** What the pieces may take now, pages being kept. */
const allowed = (): number =>
  Math.max(0, Math.min(limits.bytes, limits.ceiling - pageCacheBytes() * PAGE_GROWTH))
/** Whether there is room for the pieces of prompts. */
const promptsFit = (): boolean => allowed() > Math.max(limits.least, promptNeed)
/** What is left for the pieces of logs. */
const room = (): number => Math.max(0, allowed() - promptBytes)
let held: () => number = () => 0
/** What the pieces take, counted: of the logs, and of everything. */
export const pastLogBytes = (): number => held()
export const pastBytes = (): number => promptBytes + held()

export function createLogWords(deps: LogWordsDeps): {
  /** The pieces of `file` as `log`, opened on it, still holds them; null when there are none. */
  covered(file: string, log: FileHandle): Promise<Covered | null>
  /** Brings the pieces of `file` up to what it holds. */
  build(file: string): Promise<void>
  /** Drops the pieces of `file` if it is gone or is not what they were made of. */
  check(file: string): Promise<void>
  /** Whether lines were left out of `file` for room that there is now. */
  wantsMore(file: string): boolean
  drop(file: string): void
} {
  /** By log, the one used longest ago first. */
  const logs = new Map<string, State>()
  const builds = new Map<string, Promise<void>>()
  /** One build at a time: each starts when the one before it is done. */
  let last: Promise<unknown> = Promise.resolve()

  const drop = (file: string): void => {
    clearTimeout(logs.get(file)?.idle)
    logs.delete(file)
  }

  function used(file: string, state: State): void {
    clearTimeout(logs.get(file)?.idle)
    logs.delete(file)
    logs.set(file, state)
    state.idle = setTimeout(() => drop(file), limits.idleMs)
    state.idle.unref()
  }

  const roomier = (state: State | undefined): boolean =>
    state?.cut !== undefined && room() > state.cut + ROOM_BACK

  /** Over the room, the oldest lines of the log asked longest ago are read again as before. */
  function trim(): void {
    let all = 0
    for (const state of logs.values()) all += state.bytes
    for (const state of logs.values()) {
      while (all > room() && state.pieces.length) {
        const gone = bytesOf(state.pieces.shift()!)
        state.bytes -= gone
        all -= gone
        state.cut = room()
      }
    }
    if (promptBytes > allowed()) dropPrompts()
  }
  onPagesGrown(trim)
  held = () => [...logs.values()].reduce((all, state) => all + state.bytes, 0)

  const bytesAt = async (log: FileHandle, from: number, length: number): Promise<Buffer> => {
    const bytes = Buffer.alloc(length)
    const { bytesRead } = await log.read(bytes, 0, length, from)
    return bytes.subarray(0, bytesRead)
  }

  /** Whether `log` is the file the pieces were made of, unchanged up to where they end. */
  async function same(state: State, log: FileHandle): Promise<boolean> {
    const stat = await log.stat()
    if (stat.ino !== state.ino || stat.birthtimeMs !== state.born || stat.size < state.to) {
      return false
    }
    if (stat.size === state.to) return stat.mtimeMs === state.mtimeMs
    return state.tail.equals(await bytesAt(log, state.to - state.tail.length, state.tail.length))
  }

  /** One piece of the whole lines that `bytes`, found at `at`, holds. */
  function pieceOf(make: Maker, bytes: Buffer, at: number, dirs: string[]): LogPiece {
    const piece = make(bytes)
    const times = new Float64Array(piece.lines)
    const starts = new Uint32Array(piece.lines + 1)
    const folders = new Uint16Array(piece.lines)
    const cwds = new Uint16Array(piece.lines)
    const number = (dir: string | undefined): number => {
      if (dir === undefined) return 0
      const known = dirs.indexOf(dir)
      return known < 0 ? dirs.push(dir) - 1 : known
    }
    for (let line = 0, start = 0; line < piece.lines; line++) {
      const end = bytes.indexOf(10, start)
      const text = bytes.subarray(start, end)
      const [folder, cwd] = deps.foldersOf(text)
      starts[line] = start
      times[line] = deps.timeAt(text, 0)
      folders[line] = number(folder)
      cwds[line] = number(cwd)
      start = end + 1
      starts[line + 1] = start
    }
    return { at, end: at + bytes.length, piece, times, starts, folders, cwds }
  }

  async function run(file: string): Promise<void> {
    // One for each build: its working memory holds the text it was made of.
    const make = pieceMaker(deps.within)
    const log = await fs.open(file, 'r')
    try {
      let state = logs.get(file)
      if (!state || roomier(state) || !(await same(state, log))) {
        const { ino, birthtimeMs: born } = await log.stat()
        state = {
          ino,
          born,
          to: 0,
          mtimeMs: 0,
          tail: Buffer.alloc(0),
          pieces: [],
          dirs: [''],
          bytes: 0
        }
      }
      const pieces = [...state.pieces]
      const dirs = [...state.dirs]
      let from = state.to
      let bytes = pieces.reduce((all, held) => all + bytesOf(held), 0)
      let cut = state.cut
      // A small last piece is made again with what was appended to it.
      const last = pieces.at(-1)
      if (last && last.end - last.at < limits.piece / 2) {
        from = last.at
        bytes -= bytesOf(pieces.pop()!)
      }
      let buffer = Buffer.allocUnsafe(limits.piece)
      while (!deps.closed()) {
        const { bytesRead } = await log.read(buffer, 0, buffer.length, from)
        let end = buffer.lastIndexOf(10, bytesRead - 1) + 1
        if (!bytesRead || !end) {
          // A line longer than the buffer, or one still being written.
          if (bytesRead < buffer.length) break
          buffer = Buffer.allocUnsafe(buffer.length * 2)
          continue
        }
        // The first line of the file is its head.
        const skip = from === 0 ? buffer.indexOf(10) + 1 : 0
        for (let lines = 0, at = skip; at < end; lines++) {
          if (lines === PIECE_LINES) end = at
          else at = buffer.indexOf(10, at) + 1
        }
        if (end > skip) {
          const made = pieceOf(make, buffer.subarray(skip, end), from + skip, dirs)
          pieces.push(made)
          bytes += bytesOf(made)
          while (bytes > room() && pieces.length) {
            bytes -= bytesOf(pieces.shift()!)
            cut = room()
          }
        }
        from += end
        await deps.pause()
      }
      const tail = await bytesAt(log, Math.max(0, from - TAIL), Math.min(TAIL, from))
      const { mtimeMs } = await log.stat()
      // Written anew while it was read: what was made of the old file is not held.
      if ((await fs.stat(file)).ino !== state.ino) return drop(file)
      used(file, { ...state, to: from, mtimeMs, tail, pieces, dirs, bytes, cut })
      trim()
    } finally {
      await log.close()
    }
  }

  return {
    async covered(file, log) {
      const state = logs.get(file)
      if (!state) return null
      if (!(await same(state, log))) {
        drop(file)
        return null
      }
      used(file, state)
      trim()
      const { pieces, dirs, to } = state
      return pieces.length ? { pieces: [...pieces], dirs, from: pieces[0].at, to } : null
    },
    build(file) {
      let running = builds.get(file)
      if (!running && room() < limits.least) return Promise.resolve()
      if (!running) {
        running = last
          .then(() => (deps.closed() ? undefined : run(file)))
          .catch(() => drop(file))
          .finally(() => {
            builds.delete(file)
            building.delete(running!)
          })
        last = running
        builds.set(file, running)
        building.add(running)
      }
      return running
    },
    async check(file) {
      const state = logs.get(file)
      if (!state) return
      const log = await fs.open(file, 'r').catch(() => null)
      try {
        if (!log || !(await same(state, log))) drop(file)
      } finally {
        await log?.close()
      }
    },
    wantsMore: (file) => roomier(logs.get(file)),
    drop
  }
}

// ---- Prompts --------------------------------------------------------------------

/** The pieces of one session's prompts, and the digest of what they were made of. */
interface Kept {
  of: string
  pieces: readonly Piece[]
}

/** The sessions of the last search of a repository, and when they are let go. */
interface Repository {
  sessions: Map<string, Kept>
  idle: NodeJS.Timeout
}

const prompts = new Map<string, Repository>()

function weighPrompts(): void {
  let bytes = 0
  for (const { sessions } of prompts.values()) {
    for (const { pieces } of sessions.values()) {
      for (const piece of pieces) bytes += pieceBytes(piece)
    }
  }
  promptBytes = bytes
}

function dropRepository(checkout: string): void {
  clearTimeout(prompts.get(checkout)?.idle)
  prompts.delete(checkout)
  weighPrompts()
}

function dropPrompts(): void {
  for (const checkout of [...prompts.keys()]) dropRepository(checkout)
}

/** The pieces of one session's prompts, in their order, one line each as `lineOf` gives it. */
async function piecesOf<T>(
  held: readonly T[],
  lineOf: (prompt: T) => string,
  pause: () => Promise<unknown>
): Promise<Piece[]> {
  const make = pieceMaker()
  const pieces: Piece[] = []
  let lines: string[] = []
  let length = 0
  const cut = async (): Promise<void> => {
    pieces.push(make(Buffer.from(lines.join(''))))
    lines = []
    length = 0
    await pause()
  }
  for (const prompt of held) {
    const line = lineOf(prompt)
    lines.push(line)
    length += line.length
    if (length >= PROMPT_CHARS) await cut()
  }
  if (lines.length) await cut()
  return pieces
}

const digestOf = (held: readonly { text: string; reply?: string }[]): string => {
  const digest = createHash('sha1')
  for (const { text, reply } of held) digest.update(`${text}\0${reply ?? ''}\0`)
  return digest.digest('base64')
}

/**
 * The pieces one search of `checkout` looks its prompts up in. A session's are made again when its
 * prompts or replies are not the ones they were made of, and let go when they are not; those of a
 * session that was not asked this time are let go too. A search reads the kept file anew each time,
 * so they are told apart by what they say, not by which objects say it.
 */
export function promptWords(checkout: string): PromptWords {
  const before = prompts.get(checkout)?.sessions
  const now = new Map<string, Kept>()
  return {
    fit: promptsFit,
    async pieces(session, held, lineOf, pause) {
      const of = digestOf(held)
      const known = before?.get(session)
      const pieces = known?.of === of ? known.pieces : await piecesOf(held, lineOf, pause)
      now.set(session, { of, pieces })
      return pieces
    },
    keep(session, held) {
      const known = before?.get(session)
      if (known && known.of === digestOf(held)) now.set(session, known)
    },
    done() {
      dropRepository(checkout)
      if (!now.size) return
      const idle = setTimeout(() => dropRepository(checkout), limits.idleMs)
      idle.unref()
      prompts.set(checkout, { sessions: now, idle })
      weighPrompts()
      promptNeed = promptBytes
      if (promptBytes > allowed()) dropPrompts()
    }
  }
}
