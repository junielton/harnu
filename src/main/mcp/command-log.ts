/**
 * What past commands printed: one JSONL per repository in a `command-log/` folder beside the prompt
 * index, one line per Bash call of a session and of its subagents, built from the transcripts.
 * {@link createCommandLog} is driven by the prompt index, which places the sessions in their
 * repository, asks the digest switch, holds the lock and runs Forget.
 *
 * What of a command and its output may be kept is `command-withhold.ts`: Harnu leaves out the output
 * of commands that it knows to read secret files or to print settings, and hides what looks like a
 * secret in the rest. It cannot know every command.
 *
 * A command that names a path of `.harnu/capture-ignore` is not recorded at all, and an output that
 * shows one is left out (`capture-ignore.ts`).
 *
 * The log grows by appending. It is written anew only to erase (the switch, Forget) and, past the
 * size cap, to drop the oldest.
 */

import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { atomicWriteFile } from './atomic-write'
import { createCaptureIgnore, type CaptureIgnore } from './capture-ignore'
import { loadCaptureIgnore } from './capture-ignore-read'
import {
  lineScanner,
  mergeLists,
  RANKED_MAX,
  ranking,
  unionOf,
  type Ranked,
  type Within
} from './command-search-core'
import { canLookUp, lookUp } from './past-words-core'
import { createLogWords, type LogPiece } from './past-words-index'
import { keptOutput, masked, maskedCommand, withholdsOutput } from './command-withhold'
import { digestTargetAllowed, type DigestRefusal } from './digest-core'
import { readTranscriptLines } from './digest-io'
import { contentBlocks, isObj, type Obj } from './memory-typed-core'
import { queryWords } from './memory-words-core'
import { ASKING_WORDS, lineField, PROMPT_INDEX_SCHEMA } from './prompt-index-core'
import { maskCapture } from './prompt-mask-core'

export {
  COMMAND_MAX_CHARS,
  excerptOutput,
  maskedCommand,
  OUTPUT_MAX_BYTES,
  withholdsOutput
} from './command-withhold'

export const COMMAND_LOG_SCHEMA = 1
/** The most commands one answer gives. */
export const ANSWER_COMMANDS_MAX = 3
/** The most a repository's log takes on disk; past it, the oldest go. */
export const LOG_MAX_BYTES = 100 * 1024 * 1024

export interface CommandRecord {
  sessionId: string
  /** The folder of the session. */
  folder: string
  toolUseId: string
  /** When the command was run. */
  at: string
  command: string
  output: string
  failed: boolean
  cut: boolean
  /** Where it ran, when that is not the session's folder. */
  cwd?: string
  /** The transcript it was read from; empty once no transcript holds it. */
  from: string
}

export interface CommandHit {
  sessionId: string
  at: string
  command: string
  output: string
  failed: boolean
}

// ---- What a transcript says --------------------------------------------------------

/** A call whose result has not been read yet. */
interface OpenCall {
  id: string
  at: string
  /** The message it is part of, and the chain that message is in. */
  msg: string
  chain: string
  command: string
  cut: boolean
  withheld?: true
  cwd?: string
}

interface Transcript {
  path: string
  sessionId: string
  folder: string
}

type Printed = { output: string; cut: boolean }

/** A command as it was written, which what is kept of it is masked and cut from. */
const asWritten = new WeakMap<OpenCall, string>()

/** `keptOutput`, unless what was printed shows a left-out path. */
type Keep = (text: string, headOnly: boolean) => Printed

/** What the call printed, as its result line holds it. */
function printedBy(entry: Obj, block: Obj, keep: Keep): Printed {
  const result = entry.toolUseResult
  if (isObj(result) && typeof result.stdout === 'string') {
    if (result.isImage === true) return { output: '', cut: false }
    const text = [result.stdout, result.stderr].filter((s) => typeof s === 'string' && s).join('\n')
    // Claude Code keeps only the start of a long output in the transcript.
    return keep(text, result.persistedOutputPath !== undefined)
  }
  const content =
    typeof block.content === 'string'
      ? block.content
      : Array.isArray(block.content)
        ? block.content
            .filter(isObj)
            .map((b) => (b.type === 'text' && typeof b.text === 'string' ? b.text : ''))
            .join('\n')
        : ''
  if (!content.startsWith('<persisted-output>')) return keep(content, false)
  const preview = /\nPreview \(first [^)\n]*\):\n/.exec(content)
  if (!preview) return { output: '', cut: true }
  const shown = content
    .slice(preview.index + preview[0].length)
    .replace(/(?:\n\.\.\.)?\n<\/persisted-output>\s*$/, '')
  // The preview stops anywhere: its last line may be half of something.
  const end = Math.max(shown.lastIndexOf('\n'), 0) || Math.max(shown.lastIndexOf(' '), 0)
  return { output: keep(shown.slice(0, end), false).output, cut: true }
}

const recordOf = (
  call: OpenCall,
  about: Transcript,
  printed: Printed,
  failed: boolean
): CommandRecord => ({
  sessionId: about.sessionId,
  folder: about.folder,
  toolUseId: call.id,
  at: call.at,
  command: call.command,
  output: call.withheld ? '' : printed.output,
  failed,
  cut: call.cut || (!call.withheld && printed.cut),
  ...(call.cwd ? { cwd: call.cwd } : {}),
  from: about.path
})

/** What is left of a result that was not read. */
const UNREAD: Printed = { output: '', cut: true }

/** Folds transcript lines: a call joins `open`, and leaves it for `out` with its result. */
function foldCommandLines(
  lines: readonly string[],
  about: Transcript,
  open: Map<string, OpenCall>,
  seen: Set<string>,
  out: CommandRecord[],
  ignoredIn: (cwd: string) => CaptureIgnore
): void {
  const done = (call: OpenCall, printed: Printed, failed: boolean): void => {
    open.delete(call.id)
    // A path may have been listed since a call that waited was read, in an earlier pass.
    const cwd = call.cwd ?? about.folder
    if (!asWritten.has(call) && ignoredIn(cwd).command(call.command, cwd) === 'out') return
    out.push(recordOf(call, about, printed, failed))
  }
  for (const raw of lines) {
    if (!raw.includes('tool_') && !raw.includes('"assistant"')) continue
    let entry: unknown
    try {
      entry = JSON.parse(raw)
    } catch {
      continue
    }
    if (!isObj(entry) || typeof entry.uuid !== 'string') continue
    const chain =
      typeof entry.agentId === 'string' ? entry.agentId : entry.isSidechain === true ? '*' : ''
    if (entry.type === 'assistant') {
      const msg =
        isObj(entry.message) && typeof entry.message.id === 'string' ? entry.message.id : ''
      // Results come before the next message: a call still open lost the line that held its own.
      for (const call of [...open.values()]) {
        if (call.chain === chain && call.msg !== msg) done(call, UNREAD, false)
      }
      for (const block of contentBlocks(entry)) {
        const { id, input } = block
        if (block.type !== 'tool_use' || block.name !== 'Bash' || typeof id !== 'string') continue
        if (!isObj(input) || typeof input.command !== 'string') continue
        const ms = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN
        if (!Number.isFinite(ms)) continue
        seen.add(id)
        const cwd = typeof entry.cwd === 'string' ? entry.cwd : about.folder
        const verdict = ignoredIn(cwd).command(input.command, cwd)
        if (verdict === 'out') continue
        const { command, cut } = maskedCommand(input.command)
        const call: OpenCall = {
          id,
          at: new Date(ms).toISOString(),
          msg,
          chain,
          command,
          cut,
          ...(verdict === 'no-output' || withholdsOutput(input.command)
            ? { withheld: true as const }
            : {}),
          ...(cwd !== about.folder ? { cwd } : {})
        }
        asWritten.set(call, input.command)
        open.set(id, call)
      }
    } else if (entry.type === 'user') {
      for (const block of contentBlocks(entry)) {
        if (block.type !== 'tool_result') continue
        const call = open.get(block.tool_use_id as string)
        if (!call) continue
        const result = entry.toolUseResult
        const cwd = call.cwd ?? about.folder
        const keep: Keep = (text, headOnly) => {
          const kept = keptOutput(text, headOnly)
          const written = asWritten.get(call) ?? call.command
          return ignoredIn(cwd).shows(text, kept.output, written, cwd)
            ? { output: '', cut: false }
            : kept
        }
        done(
          call,
          call.withheld ? { output: '', cut: false } : printedBy(entry, block, keep),
          block.is_error === true || (isObj(result) && result.interrupted === true)
        )
      }
    }
  }
}

// ---- The files ----------------------------------------------------------------------

/** Where a transcript was read up to. */
interface Cursor {
  sessionId: string
  folder: string
  size: number
  mtimeMs: number
  offset: number
  mark: string
  open: OpenCall[]
}

interface State {
  /** Nothing run at or before this is taken in: it was dropped for size. */
  floor: string
  cursors: Record<string, Cursor>
}

/** What the switch is asked of one record. */
interface Judged {
  folder: string
  at: string
  cwd?: string
}

/** What the log holds, without the text. */
interface LogIndex {
  key: string
  schema: number
  masks: number
  ids: Set<string>
  /** Transcript, then call id, then session. */
  from: Map<string, Map<string, string>>
  /** Each pair of folders a record is judged by, with its oldest time. */
  dirs: Map<string, Judged>
  bytes: number
  damaged: boolean
}

export interface CommandSearch {
  commands: CommandHit[]
  /** Something found is refused now, and still to be erased. */
  stale: boolean
  incomplete: boolean
}

type AskSwitch = (
  folder: string,
  checkout: string,
  lastAt: string | null,
  elsewhere?: boolean
) => Promise<DigestRefusal | null>

/** A file a later Harnu wrote: nothing is added to it, and it is not replaced. */
export class NewerFile extends Error {}

export interface CommandLogDeps {
  dir(): string
  /** The digest switch, as the prompt index asks it; `elsewhere` as {@link DigestSource} says. */
  refusal: AskSwitch
  refusalOf: AskSwitch
  /** Changes when a switch does; left out, a switch is taken not to turn during a build. */
  switchStamp?(): Promise<string>
  /** The prompt index's lock of one repository. */
  locked<T>(hash: string, work: () => Promise<T>): Promise<T>
  /** A fingerprint of a transcript up to `offset`. */
  markOf(path: string, offset: number): Promise<string>
  pause(): Promise<unknown>
  closed(): boolean
  maxBytes?: number
}

/** Records gathered before they are written. */
const BATCH = 500
/** Words about commands and what they print: they say nothing about which one is meant. */
const TALK_WORDS: ReadonlySet<string> = new Set([
  ...ASKING_WORDS,
  ...'command commands shell output outputs print printed prints run ran running show showed'.split(
    ' '
  )
])

export const hashOf = (checkout: string): string =>
  createHash('sha256').update(checkout).digest('hex').slice(0, 24)

export const statOrNull = (
  path: string
): Promise<{ size: number; mtimeMs: number; birthtimeMs: number; ino: number } | null> =>
  fs.stat(path).catch(() => null)

/** Not there at all: a path that cannot be looked at may well be. */
export const gone = (path: string): Promise<boolean> =>
  fs.stat(path).then(
    () => false,
    (err: NodeJS.ErrnoException) => err.code === 'ENOENT' || err.code === 'ENOTDIR'
  )

/**
 * Which of these calls have a result among the lines read, between `from` and `to`: a line too long
 * for the reader is one it never gave.
 */
async function answered(path: string, from: number, to: number, ids: string[]): Promise<string[]> {
  if (!ids.length || to <= from) return []
  const found = new Set<string>()
  let rest = ''
  for await (const chunk of createReadStream(path, {
    encoding: 'utf8',
    start: from,
    end: to - 1
  })) {
    const text = rest + (chunk as string)
    for (const id of ids) if (text.includes(`"tool_use_id":"${id}"`)) found.add(id)
    rest = text.slice(-200)
  }
  return [...found]
}

/** The lines of a file, a chunk read at a time. */
async function* linesOf(path: string): AsyncGenerator<string> {
  let rest = ''
  const stream = createReadStream(path, { encoding: 'utf8', highWaterMark: 1 << 18 })
  for await (const chunk of stream) {
    const lines = (rest + (chunk as string)).split('\n')
    rest = lines.pop()!
    yield* lines
  }
  if (rest) yield rest
}

async function headOf(path: string): Promise<Obj | null> {
  for await (const line of linesOf(path)) {
    try {
      const head: unknown = JSON.parse(line)
      return isObj(head) && typeof head.schema === 'number' ? head : null
    } catch {
      return null
    }
  }
  return null
}

function parseRecord(line: string): CommandRecord | null {
  try {
    const v: unknown = JSON.parse(line)
    return isObj(v) &&
      ['sessionId', 'folder', 'toolUseId', 'at', 'command', 'output', 'from'].every(
        (key) => typeof v[key] === 'string'
      )
      ? (v as unknown as CommandRecord)
      : null
  } catch {
    return null
  }
}

function add(index: LogIndex, record: CommandRecord): void {
  index.ids.add(record.toolUseId)
  let held = index.from.get(record.from)
  if (!held) index.from.set(record.from, (held = new Map()))
  held.set(record.toolUseId, record.sessionId)
  const { folder, cwd, at } = record
  const pair = `${folder}\0${cwd ?? ''}`
  const oldest = index.dirs.get(pair)
  if (!oldest || at < oldest.at) index.dirs.set(pair, { folder, cwd, at })
}

/** How much of the log is read at a time. */
const READ_BYTES = 1 << 20
/** How often a log written anew while it was read is read again. */
const READS = 3

/** The command and what it printed: the rest of a record's line says nothing about which one. */
export const commandAndOutput: Within = (view, start, end) => {
  const line = view.subarray(start, end)
  const command = line.indexOf('"command":"')
  const output = line.indexOf('","output":"', command)
  const after = line.lastIndexOf(',"failed":')
  if (command < 0 || output < 0 || after < 0) return null
  return {
    from: start + command + '"command":"'.length,
    gap: start + output,
    skip: '","output":"'.length,
    to: start + after
  }
}

/** A field of the record that starts at `start`, as its line holds it; undefined when not there. */
function fieldIn(line: Buffer, key: string): string | undefined {
  const at = line.indexOf(`"${key}":"`)
  if (at < 0) return undefined
  let end = at + key.length + 4
  while (end < line.length && line[end] !== 34) end += line[end] === 92 ? 2 : 1
  try {
    return JSON.parse(line.toString('utf8', at + key.length + 3, end + 1)) as string
  } catch {
    return undefined
  }
}

/**
 * The time of the record that starts at `start`, as a number that orders as times do: the digits of
 * its `at` without the century. Read from the bytes, as a full log has a hundred thousand.
 */
function timeAt(chunk: Buffer, start: number): number {
  let time = 0
  const from = chunk.indexOf('"at":"', start) + '"at":"20'.length
  for (let i = from; i < from + 22; i++) {
    const digit = chunk[i] - 48
    if (digit >= 0 && digit <= 9) time = time * 10 + digit
  }
  return time
}

/** The folders of the record a line holds; the folder stands near its start, `cwd` near its end. */
const foldersOf = (line: Buffer): [string | undefined, string | undefined] => [
  fieldIn(line.subarray(0, 1024), 'folder'),
  fieldIn(line.subarray(-2048), 'cwd')
]

/** Where a line stands in the log, the time it was found with, and whose folders it names. */
interface Place {
  offset: number
  length: number
  time: number
  folder: number
  cwd: number
}

/** A time as {@link timeAt} gives it, written out again. */
function written(time: number): string {
  const d = String(time).padStart(15, '0')
  const at = (from: number, to: number): string => d.slice(from, to)
  return `20${at(0, 2)}-${at(2, 4)}-${at(4, 6)}T${at(6, 8)}:${at(8, 10)}:${at(10, 12)}.${at(12, 15)}Z`
}

/** `refused` is erased and not taken in; `unknown` is not taken in, and stays where it is. */
type Refused = (record: Judged) => Promise<'refused' | 'unknown' | null>

export function createCommandLog(deps: CommandLogDeps): {
  build(checkout: string, sessions: ReadonlyMap<string, readonly Listed[]>): Promise<void>
  /**
   * The commands that answer `query` or another phrasing of it, best first. Looks until `deadline`
   * (`performance.now`); `incomplete` when the log was not all looked at.
   */
  search(
    checkout: string,
    query: string,
    denied: ((folder: string) => boolean) | undefined,
    deadline: number,
    also?: readonly string[]
  ): Promise<CommandSearch>
  /** Lets go of what is held in memory of a log that was written anew; with `all`, of any. */
  release(checkout: string, all: boolean): Promise<void>
  /** The sessions with a command that no transcript holds any more. */
  kept(checkout: string): Promise<string[]>
  /** Erases those commands, and resolves with their sessions. */
  forget(checkout: string, sessions: ReadonlyMap<string, readonly Listed[]>): Promise<string[]>
  /** The repositories with a file here. */
  hashes(): Promise<string[]>
  checkoutOf(hash: string): Promise<string | null>
} {
  const indexes = new Map<string, LogIndex>()
  const logWords = createLogWords({
    within: commandAndOutput,
    timeAt,
    foldersOf,
    pause: deps.pause,
    closed: deps.closed
  })
  const logOf = (checkout: string): string => join(deps.dir(), `${hashOf(checkout)}.jsonl`)
  const stateOf = (checkout: string): string => join(deps.dir(), `${hashOf(checkout)}.state.json`)
  const headLine = (checkout: string): string =>
    JSON.stringify({ schema: COMMAND_LOG_SCHEMA, masks: PROMPT_INDEX_SCHEMA, checkout })
  const filesOf = async (hash: string): Promise<string[]> =>
    (await fs.readdir(deps.dir()).catch((): string[] => [])).filter((name) =>
      name.replace(/^\./, '').startsWith(`${hash}.`)
    )

  /**
   * What the switch says of a record, asked once per folder and boundary: what is refused at one
   * time is refused at every earlier one.
   */
  function judge(checkout: string): Refused {
    const known = new Map<string, { no: string; yes: string; unknown?: true }>()
    const at = async (dir: string, time: string, elsewhere: boolean): ReturnType<Refused> => {
      const key = `${elsewhere}\0${dir}`
      let edge = known.get(key)
      if (!edge) known.set(key, (edge = { no: '', yes: '~' }))
      if (edge.unknown) return 'unknown'
      if (time <= edge.no) return 'refused'
      if (time >= edge.yes) return null
      const said = await deps.refusalOf(dir, checkout, time, elsewhere)
      if (said === 'unknown') {
        edge.unknown = true
        return 'unknown'
      }
      if (said) edge.no = time
      else edge.yes = time
      return said ? 'refused' : null
    }
    return async ({ folder, at: time, cwd }) => {
      const own = await at(folder, time, false)
      if (own === 'refused' || cwd === undefined) return own
      return (await at(cwd, time, !cwd.startsWith(folder + sep))) ?? own
    }
  }

  /** What the log holds, read again only when the file changed; null when there is none. */
  async function indexOf(checkout: string): Promise<LogIndex | null> {
    const file = logOf(checkout)
    const stat = await statOrNull(file)
    if (!stat) return null
    const key = `${stat.size}:${stat.mtimeMs}:${stat.ino}`
    const cached = indexes.get(checkout)
    if (cached?.key === key) return cached
    const index: LogIndex = {
      key,
      schema: 0,
      masks: 0,
      ids: new Set(),
      from: new Map(),
      dirs: new Map(),
      bytes: stat.size,
      damaged: false
    }
    let first = true
    for await (const line of linesOf(file)) {
      if (first) {
        first = false
        const head = await headOf(file)
        if (head?.checkout !== checkout) break
        index.schema = head.schema as number
        index.masks = Number(head.masks)
        continue
      }
      const record = parseRecord(line)
      if (record) add(index, record)
      else index.damaged = true
    }
    indexes.set(checkout, index)
    return index
  }

  /** Writes a file of records anew, keeping what `keep` gives of each line, unless `void_`. */
  async function rewrite(
    file: string,
    head: string,
    keep: (line: string) => Promise<string | null>,
    void_?: () => Promise<boolean>
  ): Promise<void> {
    const tmp = join(dirname(file), `.${basename(file)}.${randomUUID()}.tmp`)
    const out = await fs.open(tmp, 'wx', 0o600)
    try {
      let buffer = `${head}\n`
      let first = true
      for await (const line of linesOf(file)) {
        if (first) {
          first = false
          continue
        }
        const left = await keep(line)
        if (left !== null) buffer += `${left}\n`
        if (buffer.length > 1 << 18) {
          await out.write(buffer)
          buffer = ''
        }
      }
      await out.write(buffer)
      await out.close()
      if (await void_?.()) await fs.rm(tmp, { force: true })
      else {
        await fs.rename(tmp, file)
        logWords.drop(file)
      }
    } catch (err) {
      await out.close().catch(() => undefined)
      await fs.rm(tmp, { force: true })
      throw err
    }
  }

  const allowed =
    (refused: Refused) =>
    async (line: string): Promise<string | null> => {
      const folder = lineField(line, 'folder')
      if (folder === null) return null
      const cwd = lineField(line, 'cwd') ?? undefined
      const said = await refused({ folder, cwd, at: lineField(line, 'at') ?? '0' })
      return said === 'refused' ? null : line
    }

  async function holdsRefused(path: string, refused: Refused): Promise<boolean> {
    const keep = allowed(refused)
    for await (const line of linesOf(path)) {
      if (!line.startsWith('{"schema"') && (await keep(line)) === null) return true
    }
    return false
  }

  /**
   * Takes out of the files what the switch refuses now, and masks again what older masks wrote.
   * Copies a crash left go.
   */
  async function settle(checkout: string, refused: Refused): Promise<void> {
    // What is left out was refused by the switch as it was; turned since, the build asks anew.
    const stamp = await deps.switchStamp?.()
    const turned = async (): Promise<boolean> => (await deps.switchStamp?.()) !== stamp
    const names = await filesOf(hashOf(checkout))
    if (!names.length) return
    await deps.locked(hashOf(checkout), async () => {
      const file = logOf(checkout)
      for (const name of await filesOf(hashOf(checkout))) {
        const path = join(deps.dir(), name)
        // Written only under this lock: one found here was left behind.
        if (name.endsWith('.tmp')) await fs.rm(path, { force: true })
        else if (name.endsWith('.aside') && (await holdsRefused(path, refused))) {
          await rewrite(path, headLine(checkout), allowed(refused), turned)
        }
      }
      const index = await indexOf(checkout)
      if (!index) return
      if (!index.schema) {
        // Not one of ours: set aside, never written over.
        await fs.rename(file, `${file}.${randomUUID()}.aside`)
        await fs.rm(stateOf(checkout), { force: true })
        return
      }
      let dirty = index.damaged
      for (const pair of index.dirs.values()) dirty ||= (await refused(pair)) === 'refused'
      if (index.schema > COMMAND_LOG_SCHEMA) {
        const head = JSON.stringify(await headOf(file))
        if (dirty) await rewrite(file, head, allowed(refused), turned)
        throw new NewerFile('the command log was written by a newer Harnu')
      }
      const stale = index.masks < PROMPT_INDEX_SCHEMA
      if (!dirty && !stale) return
      const keep = allowed(refused)
      await rewrite(
        file,
        headLine(checkout),
        async (line) => {
          const record = parseRecord(line)
          if (!record || (await keep(line)) === null) return null
          if (!stale) return line
          const { command, output } = record
          return JSON.stringify({ ...record, command: masked(command), output: masked(output) })
        },
        turned
      )
      indexes.delete(checkout)
    })
  }

  async function readState(checkout: string): Promise<State> {
    const fresh: State = { floor: '', cursors: {} }
    // With no log, what a cursor passed is not there: everything is read again.
    if (!(await statOrNull(logOf(checkout)))) return fresh
    try {
      const v: unknown = JSON.parse(await fs.readFile(stateOf(checkout), 'utf8'))
      if (!isObj(v) || v.schema !== COMMAND_LOG_SCHEMA || v.checkout !== checkout) return fresh
      return { floor: String(v.floor), cursors: isObj(v.cursors) ? (v.cursors as never) : {} }
    } catch {
      return fresh
    }
  }

  const writeState = (checkout: string, state: State): Promise<void> =>
    atomicWriteFile(
      stateOf(checkout),
      JSON.stringify({ schema: COMMAND_LOG_SCHEMA, checkout, ...state }),
      0o600
    )

  /** Drops the oldest until a tenth of the room is free again. */
  async function trim(checkout: string, state: State): Promise<void> {
    const file = logOf(checkout)
    const sizes: [at: string, bytes: number][] = []
    for await (const line of linesOf(file)) {
      const record = parseRecord(line)
      if (record) sizes.push([record.at, Buffer.byteLength(line) + 1])
    }
    sizes.sort((a, b) => (a[0] < b[0] ? 1 : -1))
    let room = (deps.maxBytes ?? LOG_MAX_BYTES) * 0.9
    const first = sizes.find(([, bytes]) => (room -= bytes) < 0)
    if (!first) return
    state.floor = first[0]
    await rewrite(file, headLine(checkout), async (line) => {
      const record = parseRecord(line)
      return record && record.at > state.floor ? line : null
    })
    indexes.delete(checkout)
  }

  /** Adds the records the log does not hold; `lost` are transcripts that hold less than it. */
  async function write(
    checkout: string,
    state: State,
    records: readonly CommandRecord[],
    lost: ReadonlyMap<string, ReadonlySet<string>>
  ): Promise<void> {
    await deps.locked(hashOf(checkout), async () => {
      if (deps.closed()) return
      await fs.mkdir(deps.dir(), { recursive: true, mode: 0o700 })
      await fs.chmod(deps.dir(), 0o700)
      const file = logOf(checkout)
      if (!(await statOrNull(file))) {
        await fs.writeFile(file, `${headLine(checkout)}\n`, { flag: 'wx', mode: 0o600 })
      }
      if (lost.size) {
        await rewrite(file, headLine(checkout), async (line) => {
          const record = parseRecord(line)
          const seen = record && lost.get(record.from)
          if (!record || !seen || seen.has(record.toolUseId)) return line
          return JSON.stringify({ ...record, from: '' })
        })
        indexes.delete(checkout)
      }
      const index = (await indexOf(checkout))!
      let text = ''
      for (const [i, record] of records.entries()) {
        if (i % BATCH === BATCH - 1) await deps.pause()
        if (index.ids.has(record.toolUseId)) continue
        add(index, record)
        text += `${JSON.stringify(record)}\n`
      }
      if (text) {
        // A crash may have left half a line: what follows starts on its own.
        const handle = await fs.open(file, 'r')
        const last = Buffer.alloc(1)
        await handle.read(last, 0, 1, (await handle.stat()).size - 1)
        await handle.close()
        await fs.appendFile(file, last[0] === 0x0a ? text : `\n${text}`)
        const stat = await fs.stat(file)
        index.bytes = stat.size
        index.key = `${stat.size}:${stat.mtimeMs}:${stat.ino}`
        if (index.bytes > (deps.maxBytes ?? LOG_MAX_BYTES)) await trim(checkout, state)
      }
      await writeState(checkout, state)
    })
  }

  /** The transcripts of the subagents of a session, those of its workflows included. */
  async function subagentsOf({ sessionId, transcriptPath }: Listed): Promise<string[]> {
    const root = join(dirname(transcriptPath), sessionId, 'subagents')
    const names = await fs.readdir(root, { recursive: true }).catch((): string[] => [])
    return names.filter((name) => name.endsWith('.jsonl')).map((name) => join(root, name))
  }

  async function build(
    checkout: string,
    sessions: ReadonlyMap<string, readonly Listed[]>
  ): Promise<void> {
    if (!digestTargetAllowed(checkout, homedir())) return
    const refused = judge(checkout)
    await fs.chmod(deps.dir(), 0o700).catch(() => undefined)
    await settle(checkout, refused)
    const state = await readState(checkout)
    const said = (folder: string): Promise<DigestRefusal | null> =>
      deps.refusal(folder, checkout, null)
    let changed = false

    // What waits for its result is kept text too.
    for (const [path, cursor] of Object.entries(state.cursors)) {
      if ((await said(cursor.folder)) === 'off') {
        delete state.cursors[path]
        changed = true
        continue
      }
      const open: OpenCall[] = []
      for (const call of cursor.open) {
        if ((await refused({ folder: cursor.folder, ...call })) !== 'refused') open.push(call)
      }
      changed ||= open.length !== cursor.open.length
      cursor.open = open
    }

    const files = new Map<string, Transcript>()
    for (const [sessionId, listed] of sessions) {
      for (const session of listed) {
        const { transcriptPath, folder } = session
        for (const path of [transcriptPath, ...(await subagentsOf(session))]) {
          files.set(path, { path, sessionId, folder })
        }
      }
    }
    // A transcript no listing names is looked at where it was.
    for (const [path, { sessionId, folder }] of Object.entries(state.cursors)) {
      if (!files.has(path)) files.set(path, { path, sessionId, folder })
    }

    const present: (Transcript & { size: number; mtimeMs: number; born: number })[] = []
    for (const file of files.values()) {
      const stat = await statOrNull(file.path)
      if (stat) {
        const { size, mtimeMs, birthtimeMs: born } = stat
        present.push({ ...file, size, mtimeMs, born })
      } else if (state.cursors[file.path]) {
        delete state.cursors[file.path]
        changed = true
      }
    }
    // Oldest first, so a call a fork carries a copy of is its parent's.
    present.sort((a, b) => a.born - b.born || (a.path < b.path ? -1 : 1))

    // Asked once per folder and working directory for the whole pass.
    const lists = new Map<string, CaptureIgnore>()
    const load = async (folder: string, cwd: string): Promise<CaptureIgnore> => {
      const key = `${folder}\0${cwd}`
      let list = lists.get(key)
      if (!list) lists.set(key, (list = await loadCaptureIgnore(folder, checkout, cwd)))
      return list
    }
    /** For a list not yet loaded: no list. If the real one says anything, the part is read again. */
    const unasked = createCaptureIgnore(null, { roots: [], home: '', caseless: false })

    let records: CommandRecord[] = []
    let lost = new Map<string, Set<string>>()
    const flush = async (): Promise<void> => {
      await write(checkout, state, records, lost)
      records = []
      lost = new Map()
      changed = false
    }
    for (const file of present) {
      const { path, sessionId, folder, size, mtimeMs } = file
      const cursor = state.cursors[path]
      const same = cursor?.sessionId === sessionId && cursor.folder === folder
      if (same && cursor.size === size && cursor.mtimeMs === mtimeMs) continue
      const switched = await said(folder)
      // Unknown is left unread too: its cursor does not move, so it is read once git can tell.
      if (switched === 'off' || switched === 'unknown') continue
      // A list that cannot be applied leaves everything out: nothing is read, so that what is
      // there is read once the list is put right.
      if ((await load(folder, folder)).all) continue
      await deps.pause()
      if (deps.closed()) return
      const grown =
        same &&
        size > cursor.size &&
        cursor.offset > 0 &&
        (await deps.markOf(path, cursor.offset)) === cursor.mark
      // The list of each folder a command ran in has its say before the cursor moves on.
      let open: Map<string, OpenCall>
      let seen: Set<string>
      let found: CommandRecord[]
      let offset: number | null
      let held = false
      for (;;) {
        const wanted = new Set<string>()
        const listFor = (cwd: string): CaptureIgnore => {
          const list = lists.get(`${folder}\0${cwd}`)
          if (!list) wanted.add(cwd)
          else held ||= list.all
          return list ?? unasked
        }
        open = new Map((grown ? cursor.open : []).map((call) => [call.id, call]))
        seen = new Set()
        found = []
        offset = await readTranscriptLines(path, grown ? cursor.offset : 0, (lines) => {
          if (!deps.closed()) foldCommandLines(lines, file, open, seen, found, listFor)
        })
        if (!wanted.size || deps.closed()) break
        let again = false
        for (const cwd of wanted) {
          const list = await load(folder, cwd)
          again ||= list.active
        }
        // Read again only where a list has something to say: a project without one pays nothing.
        if (!again) break
      }
      if (deps.closed()) return
      // A broken one holds this transcript where it is: nothing is lost once it is mended.
      if (offset === null || held) continue
      for (const id of await answered(path, grown ? cursor.offset : 0, offset, [...open.keys()])) {
        found.push(recordOf(open.get(id)!, file, UNREAD, false))
        open.delete(id)
      }
      // Read from the start, it may hold less than was taken from it.
      if (!grown) {
        const held = (await indexOf(checkout))?.from.get(path)
        if (held && [...held.keys()].some((id) => !seen.has(id))) lost.set(path, seen)
      }
      for (const [i, record] of found.entries()) {
        if (i % BATCH === BATCH - 1) await deps.pause()
        if (record.at > state.floor && (await refused(record)) === null) records.push(record)
      }
      const waiting: OpenCall[] = []
      const waited = new Set(cursor?.open.map((call) => call.id))
      for (const call of open.values()) {
        const verdict = await refused({ folder, ...call })
        // One that was already waiting is kept text: not being able to tell takes it away from no one.
        if (verdict === null || (verdict === 'unknown' && waited.has(call.id))) waiting.push(call)
      }
      const mark = await deps.markOf(path, offset)
      state.cursors[path] = { sessionId, folder, size, mtimeMs, offset, mark, open: waiting }
      changed = true
      if (records.length >= BATCH) await flush()
    }
    if (changed || records.length || !(await statOrNull(logOf(checkout)))) {
      if (present.length || changed) await flush()
    }
  }

  /**
   * One read of the open log, ranked. `whole` is false when the deadline or the app's end stopped it.
   */
  async function rank(
    checkout: string,
    file: string,
    log: FileHandle,
    words: readonly string[],
    queries: readonly (readonly number[])[],
    deadline: number,
    denied: ((folder: string) => boolean) | undefined
  ): Promise<{ lists: Ranked<Place>[][]; read: number; whole: boolean; stale: boolean }> {
    // Read and looked up from the log's end back, so that what a search has no time for is old.
    const ranked = ranking<Place>(words.length, queries, RANKED_MAX, true)
    /** The folders records name, by number; 0 is none. */
    const names = ['']
    const numbers = new Map<string, number>()
    const numberOf = (dir: string | undefined): number => {
      if (dir === undefined) return 0
      let number = numbers.get(dir)
      if (number === undefined) numbers.set(dir, (number = names.push(dir) - 1))
      return number
    }
    /** Of each line that was read: its folders and its time. */
    const read1: number[] = []
    const read2: number[] = []
    const readTimes: number[] = []
    const scan = lineScanner(words)
    const width = Math.max(1, Math.ceil(words.length / 32))
    /** The bits of the one match being added, which the ranking copies. */
    const one = new Uint32Array(width)
    let buffer = Buffer.allocUnsafe(READ_BYTES)
    let whole = true
    const late = (): boolean => {
      if (!deps.closed() && performance.now() < deadline) return false
      whole = false
      return true
    }
    /**
     * Reads the whole lines from `from`, the start of one, to `to`, the ones at the end first. A line
     * still being written at the end of the log is left out.
     */
    const readBack = async (from: number, to: number): Promise<void> => {
      let end = to
      while (end > from && !late()) {
        const start = Math.max(from, end - buffer.length)
        const { bytesRead } = await log.read(buffer, 0, end - start, start)
        if (!bytesRead) break
        const chunk = buffer.subarray(0, bytesRead)
        // A chunk that does not start at `from` starts inside a line, which the next one reads.
        let first = start > from ? chunk.indexOf(10) + 1 : 0
        if (start > from && (!first || first === bytesRead)) {
          // A line longer than the buffer.
          buffer = Buffer.allocUnsafe(buffer.length * 2)
          continue
        }
        end = start + first
        // The first line of the file is its head.
        if (!end) first = chunk.indexOf(10) + 1
        // Moved to the buffer's start: folding goes four bytes at a time from an aligned one.
        const lines = buffer.subarray(0, buffer.copy(buffer, 0, first, chunk.lastIndexOf(10) + 1))
        const before = readTimes.length
        for (let at = 0; at < lines.length;) {
          const stop = lines.indexOf(10, at)
          const text = lines.subarray(at, stop)
          const [folder, cwd] = foldersOf(text)
          read1.push(numberOf(folder))
          read2.push(numberOf(cwd))
          readTimes.push(timeAt(text, 0))
          at = stop + 1
        }
        // The matches of this chunk, added from its end once all are found.
        const found: Place[] = []
        const bits: number[] = []
        scan(
          lines,
          (line, at, stop, mask) => {
            const i = before + line
            for (let slot = 0; slot < width; slot++) bits.push(mask[slot])
            found.push({
              offset: start + first + at,
              length: stop - at,
              time: readTimes[i],
              folder: read1[i],
              cwd: read2[i]
            })
          },
          commandAndOutput
        )
        for (let i = found.length - 1; i >= 0; i--) {
          for (let slot = 0; slot < width; slot++) one[slot] = bits[i * width + slot]
          ranked.add(one, found[i].time, found[i])
        }
        await deps.pause()
      }
    }

    // What the pieces in memory hold is looked up there; what they do not is read.
    const needles = words.map((word) => Buffer.from(word))
    const covered = canLookUp(needles) ? await logWords.covered(file, log) : null
    const { size } = await log.stat()
    /** The pieces that were looked at, with the numbers here of the folders they name. */
    const looked: { piece: LogPiece; here: number[] }[] = []
    // The lines appended since the pieces were made, or all of the log with none.
    await readBack(covered?.to ?? 0, size)
    if (covered) {
      const here = covered.dirs.map((dir) => numberOf(dir || undefined))
      for (let number = covered.pieces.length - 1; number >= 0; number--) {
        if (late()) break
        const held = covered.pieces[number]
        const { at, piece, times, starts, folders, cwds } = held
        const masks = new Uint32Array(piece.lines * width)
        lookUp(piece, needles, masks, width)
        for (let line = piece.lines - 1; line >= 0; line--) {
          let any = 0
          for (let slot = 0; slot < width; slot++) any |= masks[line * width + slot]
          if (!any) continue
          ranked.add(masks.subarray(line * width, (line + 1) * width), times[line], {
            offset: at + starts[line],
            length: starts[line + 1] - starts[line] - 1,
            time: times[line],
            folder: here[folders[line]],
            cwd: here[cwds[line]]
          })
        }
        looked.push({ piece: held, here })
        await deps.pause()
      }
      await readBack(0, covered.from)
    }
    // The next search looks up what this one had to read, or what room there is for again.
    if (!covered || size > covered.to || logWords.wantsMore(file)) void logWords.build(file)

    /** Every line looked at: its folders and its time. */
    const each = (line: (folder: number, cwd: number, time: number) => void): void => {
      for (const { piece, here } of looked) {
        const { times, folders, cwds } = piece
        for (let i = 0; i < times.length; i++) line(here[folders[i]], here[cwds[i]], times[i])
      }
      for (let i = 0; i < readTimes.length; i++) line(read1[i], read2[i], readTimes[i])
    }
    // Who may be seen is decided now, folder by folder and by this query, before anything is
    // counted: a record that may not be seen takes no place and weighs on no word.
    const judged = await judgeFolders(checkout, names, each)
    const blocked = names.map((dir, number) => number > 0 && !!denied?.(dir))
    /** As `judge` gives it: the session folder's refusal, else what the working directory says. */
    const verdict = (folder: number, cwd: number, time: number): ReturnType<typeof verdictOf> => {
      const [own, at] = judged(folder, cwd)
      const said = verdictOf(own, time)
      return said === 'refused' ? said : (verdictOf(at, time) ?? said)
    }
    let shown = 0
    each((folder, cwd, time) => {
      if (!verdict(folder, cwd, time) && !blocked[folder] && !blocked[cwd]) shown++
    })
    ranked.count(shown)
    let stale = false
    const lists = await ranked.lists(deps.pause, ({ folder, cwd, time }) => {
      // The switch first, so that what it refuses is erased also where the asker is blocked. Only
      // what a build would erase makes the log look old.
      const said = verdict(folder, cwd, time)
      stale ||= said === 'refused'
      return !said && !blocked[folder] && !blocked[cwd]
    })
    return { lists, read: size, whole, stale }
  }

  /** What the switch says of one folder of this query's records. */
  interface Seen {
    /** The time its records are seen from: 0 all of them, Infinity none. */
    from: number
    /** Git cannot tell: none is seen, and none is to be erased. */
    unknown: boolean
  }

  const verdictOf = ({ from, unknown }: Seen, time: number): 'refused' | 'unknown' | null =>
    time >= from ? null : unknown ? 'unknown' : 'refused'

  /**
   * For a record's folder and working directory, what the switch says of each, as `judge` asks it:
   * a directory outside the session folder is one elsewhere. Each is asked about once; one whose
   * switch was turned back on, for where that was.
   */
  async function judgeFolders(
    checkout: string,
    names: readonly string[],
    each: (line: (folder: number, cwd: number, time: number) => void) => void
  ): Promise<(folder: number, cwd: number) => readonly [Seen, Seen]> {
    const all: Seen = { from: 0, unknown: false }
    /** By folder number, twice over: as the session folder or under it, and as one elsewhere. */
    const said: Seen[] = []
    const pairs = new Map<number, readonly [number, number]>()
    const keysOf = (folder: number, cwd: number): readonly [number, number] => {
      const pair = folder * names.length + cwd
      let keys = pairs.get(pair)
      if (!keys) {
        const elsewhere = cwd > 0 && !names[cwd].startsWith(names[folder] + sep)
        pairs.set(pair, (keys = [folder * 2, cwd * 2 + (elsewhere ? 1 : 0)]))
      }
      return keys
    }
    each(keysOf)
    for (const key of new Set([...pairs.values()].flat())) {
      const number = key >> 1
      if (!number) continue
      const dir = names[number]
      const elsewhere = key % 2 === 1
      const answer = await deps.refusalOf(dir, checkout, null, elsewhere)
      if (answer !== 'before-on') {
        said[key] = answer ? { from: Infinity, unknown: answer === 'unknown' } : all
        continue
      }
      const times: number[] = []
      each((folder, cwd, time) => {
        const [own, at] = keysOf(folder, cwd)
        if (own === key || at === key) times.push(time)
      })
      times.sort((a, b) => a - b)
      let low = 0
      let high = times.length
      while (low < high) {
        const middle = (low + high) >> 1
        const then = written(times[middle])
        if ((await deps.refusalOf(dir, checkout, then, elsewhere)) === null) high = middle
        else low = middle + 1
      }
      said[key] = { from: times[low] ?? Infinity, unknown: false }
    }
    return (folder, cwd) => {
      const [own, at] = keysOf(folder, cwd)
      return [said[own] ?? all, said[at] ?? all]
    }
  }

  async function search(
    checkout: string,
    query: string,
    denied: ((folder: string) => boolean) | undefined,
    deadline: number,
    also: readonly string[] = []
  ): Promise<CommandSearch> {
    const { words, queries } = unionOf(
      [query, ...also].map((asked) => queryWords(asked, TALK_WORDS).keys)
    )
    const out: CommandSearch = { commands: [], stale: false, incomplete: false }
    const file = logOf(checkout)
    // Also for a search that looks nothing up: what the log no longer holds is let go.
    await logWords.check(file)
    if (!words.length || !(await statOrNull(file))) return out
    const head = await headOf(file)
    if (head?.checkout !== checkout) return out
    // A log a later Harnu wrote is not read: what it holds is not in the answer.
    if (Number(head.schema) > COMMAND_LOG_SCHEMA) return { ...out, incomplete: true }

    for (let reads = 0; reads < READS; reads++) {
      const log = await fs.open(file, 'r').catch(() => null)
      if (!log) return out
      try {
        const ran = await rank(checkout, file, log, words, queries, deadline, denied)
        const { lists, read, whole } = ran
        const merged = mergeLists(
          lists,
          (item) => item.record.offset,
          (item) => item.full
        )
        const refused = judge(checkout)
        const commands: CommandHit[] = []
        let { stale } = ran
        for (const { record: place } of merged) {
          if (commands.length === ANSWER_COMMANDS_MAX) break
          const bytes = Buffer.allocUnsafe(place.length + 1)
          await log.read(bytes, 0, place.length + 1, place.offset)
          // A record that is not where it was found is not quoted.
          if (bytes[place.length] !== 10 || timeAt(bytes, 0) !== place.time) continue
          const record = parseRecord(bytes.toString('utf8', 0, place.length))
          if (!record) continue
          const verdict = await refused(record)
          if (verdict) {
            stale ||= verdict === 'refused'
            continue
          }
          if (denied?.(record.folder) || (record.cwd !== undefined && denied?.(record.cwd))) {
            continue
          }
          const { sessionId, at, command, output, failed } = record
          commands.push({
            sessionId,
            at,
            command: maskCapture(command),
            output: maskCapture(output),
            failed
          })
        }
        // Every erasing puts a new file in the old one's place: what was just read may be erased.
        const [was, is] = [await log.stat(), await statOrNull(file)]
        if (is && is.ino === was.ino && is.size >= read) {
          return { commands, stale, incomplete: !whole }
        }
      } finally {
        await log.close()
      }
    }
    return { ...out, incomplete: true }
  }

  /** The transcripts that are gone, with the sessions of what was taken from them. */
  async function goneFrom(checkout: string): Promise<{ paths: Set<string>; sessions: string[] }> {
    const paths = new Set<string>()
    const sessions = new Set<string>()
    const index = await indexOf(checkout)
    if (index && index.schema > COMMAND_LOG_SCHEMA) {
      throw new NewerFile('the command log was written by a newer Harnu')
    }
    for (const [path, held] of index?.from ?? []) {
      if (path && !(await gone(path))) continue
      paths.add(path)
      for (const sessionId of held.values()) sessions.add(sessionId)
    }
    return { paths, sessions: [...sessions] }
  }

  async function forget(
    checkout: string,
    listed: ReadonlyMap<string, readonly Listed[]>
  ): Promise<string[]> {
    // First up to date, so a transcript rewritten since is seen to hold less.
    await build(checkout, listed)
    const { paths, sessions } = await goneFrom(checkout)
    if (!(await filesOf(hashOf(checkout))).length) return sessions
    await deps.locked(hashOf(checkout), async () => {
      for (const name of await filesOf(hashOf(checkout))) {
        if (/\.(tmp|aside)$/.test(name)) await fs.rm(join(deps.dir(), name), { force: true })
      }
      if (!paths.size) return
      const state = await readState(checkout)
      await rewrite(logOf(checkout), headLine(checkout), async (line) => {
        const record = parseRecord(line)
        return record && !paths.has(record.from) ? line : null
      })
      indexes.delete(checkout)
      // Read again from the start: a call a transcript still here shares with a gone one returns.
      await writeState(checkout, { floor: state.floor, cursors: {} })
    })
    return sessions
  }

  return {
    build,
    search,
    async release(checkout, all) {
      if (all) logWords.drop(logOf(checkout))
      else await logWords.check(logOf(checkout))
    },
    kept: async (checkout) => (await goneFrom(checkout)).sessions,
    forget,
    async hashes() {
      const names = await fs.readdir(deps.dir()).catch((): string[] => [])
      return [...new Set(names.flatMap((name) => /^\.?([0-9a-f]{24})\./.exec(name)?.[1] ?? []))]
    },
    async checkoutOf(hash) {
      for (const name of await filesOf(hash)) {
        const head = await headOf(join(deps.dir(), name))
        if (typeof head?.checkout === 'string' && hashOf(head.checkout) === hash) {
          return head.checkout
        }
      }
      return null
    }
  }
}

/** A session as the prompt index lists it. */
interface Listed {
  sessionId: string
  transcriptPath: string
  folder: string
}
