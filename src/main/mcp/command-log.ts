/**
 * What past commands printed: one JSONL per repository in a `command-log/` folder beside the prompt
 * index, one line per Bash call of a session and of its subagents, built from the transcripts.
 * {@link createCommandLog} is driven by the prompt index, which places the sessions in their
 * repository, asks the digest switch, holds the lock and runs Forget.
 *
 * A command and its output are masked as a whole before anything cuts them; a text too long for
 * that is masked at its two ends, and nothing near the place the reading stopped is kept. An output
 * that comes from a secret file or an environment dump is not kept at all ({@link withholdsOutput}).
 *
 * The log grows by appending. It is written anew only to erase (the switch, Forget) and, past the
 * size cap, to drop the oldest.
 */

import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { atomicWriteFile } from './atomic-write'
import { digestTargetAllowed, type DigestRefusal } from './digest-core'
import { readTranscriptLines } from './digest-io'
import { cutText } from './digest-transcript'
import { contentBlocks, isObj, type Obj } from './memory-typed-core'
import { queryWords } from './memory-words-core'
import { ASKING_WORDS, lineField, PROMPT_INDEX_SCHEMA } from './prompt-index-core'
import { maskCapture } from './prompt-mask-core'
import { keyBlockEnd, leavesKeyBlockOpen } from './secret-patterns'

export const COMMAND_LOG_SCHEMA = 1
/** The most characters kept of a command. */
export const COMMAND_MAX_CHARS = 500
/** The most bytes kept of an output, its head and its tail. */
export const OUTPUT_MAX_BYTES = 2_000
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

// ---- Masked, then cut ------------------------------------------------------------

/**
 * Where only an end of a long text is read, a secret that crosses the place the reading stopped has
 * no shape left. Nothing this close to it, counted in the masked text, is kept.
 */
const CUT_GUARD = 16_384
const GAP = '\n…\n'

/** A mask never runs over the tag of a paste (the rule for typed text), so no tag is left here. */
const untagged = (text: string): string =>
  text.replace(/<(\/?)pasted_content\b/g, '<$1pasted-content')

const masked = (text: string): string => maskCapture(untagged(text))

/** The masked start of `text`, enough for `keep` characters of it. */
function maskedHead(text: string, keep: number): string {
  const window = keep + 2 * CUT_GUARD
  return text.length <= window ? masked(text) : masked(text.slice(0, window)).slice(0, -CUT_GUARD)
}

/** The masked end of a `text` longer than that window. */
function maskedTail(text: string, keep: number): string {
  const from = text.length - keep - 2 * CUT_GUARD
  const part = text.slice(from)
  // A key block open where the reading starts has no BEGIN line there for the mask to find.
  if (leavesKeyBlockOpen(text.slice(0, from))) {
    const end = keyBlockEnd(part)
    return end < 0 ? '' : masked(part.slice(end))
  }
  return masked(part).slice(CUT_GUARD)
}

function firstBytes(text: string, max: number): string {
  let used = 0
  let end = 0
  for (const char of text.slice(0, max)) {
    used += Buffer.byteLength(char)
    if (used > max) break
    end += char.length
  }
  return text.slice(0, end)
}

function lastBytes(text: string, max: number): string {
  // The slice may start in the middle of a pair: that half is no character.
  const chars = Array.from(text.slice(-max).replace(/^[\uDC00-\uDFFF]/, ''))
  let used = 0
  let start = chars.length
  while (start > 0 && used + Buffer.byteLength(chars[start - 1]) <= max) {
    used += Buffer.byteLength(chars[--start])
  }
  return chars.slice(start).join('')
}

/**
 * At most {@link OUTPUT_MAX_BYTES} of an output, masked first: whole, or its head and its tail.
 * `headOnly` is for an output that was already cut before it got here, whose end is no end.
 */
export function excerptOutput(text: string, headOnly = false): { output: string; cut: boolean } {
  const whole = text.length <= 2 * (OUTPUT_MAX_BYTES + 2 * CUT_GUARD) ? masked(text) : null
  const head = whole ?? maskedHead(text, OUTPUT_MAX_BYTES)
  if (headOnly) return { output: firstBytes(head, OUTPUT_MAX_BYTES), cut: true }
  if (whole !== null && Buffer.byteLength(whole) <= OUTPUT_MAX_BYTES) {
    return { output: whole, cut: false }
  }
  const room = OUTPUT_MAX_BYTES - Buffer.byteLength(GAP)
  const tail = whole ?? maskedTail(text, OUTPUT_MAX_BYTES)
  return {
    output: firstBytes(head, Math.floor(room / 2)) + GAP + lastBytes(tail, Math.ceil(room / 2)),
    cut: true
  }
}

export function maskedCommand(command: string): { command: string; cut: boolean } {
  const head = maskedHead(command, COMMAND_MAX_CHARS)
  const kept = cutText(head, COMMAND_MAX_CHARS)
  return { command: kept, cut: kept !== head || command.length > COMMAND_MAX_CHARS + 2 * CUT_GUARD }
}

// ---- Output that comes from a secret source ----------------------------------------

const SECRET_DIRS: ReadonlySet<string> = new Set(['.ssh', '.aws', '.kube'])
const SECRET_NAME =
  /^(?:\.env|id_|\.?credentials|\.netrc$|_netrc$|\.npmrc$|\.pypirc$|\.pgpass$|\.git-credentials$)|credentials[^.]*\.json$|\.(?:pem|key|tfstate)(?:\.backup)?$|^secrets?\.(?:json|ya?ml|env|txt|toml|ini|properties)$/
/** `process.env` is code, not a file. */
const ENV_FILE = /^(?!(?:process|import\.meta|deno|bun)\.env$).*\.env$/
const SECRET_PATH = /\.docker\/config\.json$|(?:^|\/)gh\/hosts\.yml$|^\/proc\/[^/]+\/environ$/

function isSecretFile(word: string): boolean {
  const path = word.toLowerCase()
  const parts = path.split('/')
  const name = parts[parts.length - 1]
  return (
    SECRET_NAME.test(name) ||
    ENV_FILE.test(name) ||
    SECRET_PATH.test(path) ||
    parts.some((part) => SECRET_DIRS.has(part))
  )
}

/** Names a glob is tried against: it may mean one of them. */
const GLOB_TRIALS = [
  '.env',
  '.env.local',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.pgpass',
  '.git-credentials',
  'server.pem',
  'server.key',
  'id_rsa',
  'credentials',
  'credentials.json',
  'terraform.tfstate'
]

function globsSecret(pattern: string): boolean {
  // A pattern this wild may mean anything, and would take for ever to try.
  if (pattern.length > 200 || pattern.split('*').length > 5) return true
  const name = basename(pattern.toLowerCase())
    .replace(/\[[^\]]*\]/g, '?')
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*+/g, '.*')
    .replace(/\?/g, '.')
  const re = new RegExp(`^${name}$`)
  return GLOB_TRIALS.some((trial) => re.test(trial))
}

/** Commands that print what a file holds. */
const READERS: ReadonlySet<string> = new Set(
  (
    'cat tac head tail less more most bat batcat nl grep egrep fgrep zgrep zcat rg ag ack awk gawk ' +
    'mawk sed cut sort uniq tee strings xxd od hexdump base64 base32 jq yq diff cmp comm paste ' +
    'fold column rev pr view vim nvim vi nano openssl gpg'
  ).split(' ')
)
/** After one of these, `env` is a word, not a command. */
const ABOUT_WORDS: ReadonlySet<string> = new Set(
  'grep egrep fgrep rg ag ls echo printf which type man cd git find mkdir rm cp mv touch test'.split(
    ' '
  )
)
const SHELLS = /^(?:ba|z|da|fi)?sh$|^ssh$/
const SECRET_VARIABLE = /KEY|TOKEN|SECRET|PASS|PWD|CRED|AUTH/i
/**
 * Commands that print a secret by their nature, with nothing around it to name it: each row is
 * what has to be in the part, all of it. Apart, so that a long command stays linear to read.
 */
const PRINTS_SECRET: readonly RegExp[][] = [
  [/\bgh auth token\b/],
  [/\bgh auth status\b/, /(?:\s-t\b|--show-token)/],
  [/\bgcloud\b/, /\bprint-(?:access|identity)-token\b/],
  [/\b(?:secretsmanager get-secret-value|sts (?:get-session-token|assume-role))/],
  [/\bconfigure export-credentials\b/],
  [/\bssm get-parameters?\b/, /--with-decryption/],
  [/\b(?:op (?:read|item get)|pass show|vault (?:read|kv get)|secret-tool lookup)\b/],
  [/\bsecurity find-(?:generic|internet)-password\b/],
  [/\bkubectl\b/, /\bcreate token\b/],
  [/\bkubectl\b/, /\bconfig view\b/, /--raw/]
]

interface Word {
  text: string
  /** Holds a variable or a substitution: what it stands for is not known. */
  expands: boolean
  /** Variables it names. */
  vars: string[]
  /** An unquoted glob or brace. */
  glob: boolean
  brace: boolean
}

const blank = (text = ''): Word => ({ text, expands: false, vars: [], glob: false, brace: false })

interface Heredoc {
  end: string
  quoted: boolean
  owner: Word[]
}

/** A command's simple commands as words, its substitutions apart; null when it cannot be read. */
function shellParts(
  command: string
): { parts: Word[][]; bodies: Heredoc[]; text: string[] } | null {
  const parts: Word[][] = []
  const bodies: Heredoc[] = []
  const text: string[] = []
  const pending: Heredoc[] = []
  const frames: { part: Word[]; word: Word | null; quote: string; close: string }[] = []
  let part: Word[] = []
  let word: Word | null = null
  let quote = ''
  const here = (): Word => (word ??= blank())
  const flush = (): void => {
    if (word) part.push(word)
    word = null
  }
  const cut = (): void => {
    flush()
    if (part.length) parts.push(part)
    part = []
  }
  const open = (close: string): void => {
    here().expands = true
    frames.push({ part, word, quote, close })
    part = []
    word = null
    quote = ''
  }
  const shut = (): void => {
    cut()
    const outer = frames.pop()!
    part = outer.part
    word = outer.word
    quote = outer.quote
  }
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    const next = command[i + 1] ?? ''
    if (quote === "'") {
      if (c === "'") quote = ''
      else here().text += c
    } else if (c === '\\') {
      if (next !== '\n') here().text += next
      i++
    } else if (c === '`') {
      if (frames[frames.length - 1]?.close === '`') shut()
      else open('`')
    } else if (c === '$' && next === '(') {
      open(')')
      i++
    } else if (c === '$' && /[A-Za-z_0-9{@*?#!'"]/.test(next)) {
      here().expands = true
      const name = /^\$\{?#?([A-Za-z_]\w*)/.exec(command.slice(i, i + 80))?.[1]
      if (name) here().vars.push(name)
      here().text += c
    } else if (quote === '"') {
      if (c === '"') quote = ''
      else here().text += c
    } else if (c === '"' || c === "'") {
      quote = c
      here()
    } else if (c === ')' && frames[frames.length - 1]?.close === ')') {
      shut()
    } else if ('|;&()\n'.includes(c)) {
      cut()
      if (c !== '\n') continue
      // The bodies of the heredocs of this line follow it.
      for (const doc of pending.splice(0)) {
        const lines: string[] = []
        while (i + 1 < command.length) {
          const stop = command.indexOf('\n', i + 1)
          const line = command.slice(i + 1, stop < 0 ? undefined : stop)
          i = stop < 0 ? command.length : stop
          if (line.trim() === doc.end) break
          lines.push(line)
        }
        bodies.push(doc)
        text.push(lines.join('\n'))
      }
    } else if (c === '<' && next === '<' && command[i + 2] !== '<') {
      const found = /^<<-?[ \t]*(["'\\]?)([A-Za-z_]\w*)\1?/.exec(command.slice(i, i + 200))
      if (!found) return null
      flush()
      part.push(blank('<<'))
      pending.push({ end: found[2], quoted: !!found[1], owner: part })
      i += found[0].length - 1
    } else if (c === '<' || c === '>') {
      flush()
      const here3 = command.startsWith('<<<', i)
      part.push(blank(here3 ? '<<<' : c))
      if (here3) i += 2
    } else if (c === ' ' || c === '\t') {
      flush()
    } else if (c === '#' && !word) {
      const stop = command.indexOf('\n', i)
      i = (stop < 0 ? command.length : stop) - 1
    } else {
      if ('*?['.includes(c)) here().glob = true
      if (c === '{') here().brace = true
      here().text += c
    }
  }
  if (quote || frames.length) return null
  cut()
  return { parts, bodies, text }
}

/** Whether one simple command, its quotes taken off, dumps the environment or a stored secret. */
function dumps(part: string): boolean {
  const tokens = part.match(/\d*[<>]+&?\d*|[^\s<>]+/g) ?? []
  const words: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    if (!/^\d*[<>]/.test(tokens[i])) words.push(tokens[i])
    else if (!/\d$/.test(tokens[i])) i++
  }
  while (['{', 'then', 'do', 'else', '!'].includes(words[0])) words.shift()
  if (!words.length) return false
  const [first] = words
  const bare = words.slice(1).every((w) => w.startsWith('-') || w === '}')
  if (first === 'set' && words.length === 1) return true
  if (['export', 'declare', 'typeset'].includes(first) && bare) return true
  const line = words.join(' ')
  if (PRINTS_SECRET.some((all) => all.every((re) => re.test(line)))) return true
  if (
    words.some((w) => /^(?:kubectl|kubecolor|oc|k)$/.test(basename(w))) &&
    words.includes('get') &&
    words.some((w) => /(?:^|,)secrets?(?:$|[,./])/.test(w))
  ) {
    return true
  }
  return words.some((w, i) => {
    const name = basename(w)
    if (name !== 'env' && name !== 'printenv') return false
    if (i && ABOUT_WORDS.has(basename(first))) return false
    if (name === 'printenv') return true
    // `env` alone, or with options and values only: nothing is run, so it prints.
    let at = i + 1
    while (at < words.length && /^-|^[A-Za-z_]\w*=|^\}$/.test(words[at])) {
      at += /^(?:-u|-C|-S|--unset|--chdir)$/.test(words[at]) ? 2 : 1
    }
    return at >= words.length
  })
}

/** An interpreter given the whole environment, not one variable of it. */
const INTERPRETER = /\b(?:node|bun|deno|tsx|python3?|ruby|php)\b/
const WHOLE_ENVIRONMENT = /\b(?:process\.env|os\.environ)\b(?![.[\w])/

/** Whether a simple command prints a file or a variable that cannot be told apart from a secret. */
function reads(words: Word[]): boolean {
  const names = words.map((w) => basename(w.text))
  if (
    words.some((w) => /(?:^|\/)\.[^/]*[*?[]/.test(w.text) && globsSecret(w.text)) ||
    words.some((w) => w.vars.some((v) => /^!/.test(v)) || w.text.includes('${!'))
  ) {
    return true
  }
  // A file fed in by a name that is not known may be any file.
  if (words.some((w, i) => w.text === '<' && words[i + 1]?.expands)) return true
  const reader = names.some((n) => READERS.has(n)) || names[0] === 'source' || names[0] === '.'
  const prints = reader || names.some((n) => ['echo', 'printf', 'print'].includes(n))
  if (
    (prints || words.some((w) => w.text === '<<<')) &&
    words.some((w) => w.vars.some((v) => SECRET_VARIABLE.test(v) && !/^(?:OLD)?PWD$/.test(v)))
  ) {
    return true
  }
  if (!reader) return false
  return (
    names.includes('xargs') ||
    words.some(
      (w) =>
        w.expands ||
        (w.brace && w.text !== '{') ||
        (w.glob && !w.text.startsWith('-') && globsSecret(w.text))
    )
  )
}

/**
 * Whether the output of `command` is left out. It is asked of the whole command: any word that names
 * a secret file, any part that dumps the environment, and whatever a reading command is given that
 * cannot be told (a variable, a substitution). A command that cannot be read at all is one of them.
 */
export function withholdsOutput(command: string, depth = 0): boolean {
  const flat = command.replace(/\\\n/g, '').replace(/["'\\]/g, '')
  const words = flat.split(/[\s|;&<>()`{}=,:@$[\]]+/).filter(Boolean)
  if (words.some(isSecretFile)) return true
  if (
    words.some((w) => w.split('/').includes('.docker')) &&
    words.some((w) => basename(w) === 'config.json')
  ) {
    return true
  }
  if (flat.split(/[|;&\n()`]|\$\(/).some(dumps)) return true
  if (INTERPRETER.test(flat) && WHOLE_ENVIRONMENT.test(flat)) return true
  const read = shellParts(command)
  if (!read) return true
  if (read.parts.some(reads)) return true
  return read.bodies.some((doc, i) => {
    const body = read.text[i]
    const shell = doc.owner.some((w) => SHELLS.test(basename(w.text)))
    if ((shell || (!doc.quoted && /\$\(|`/.test(body))) && depth < 2) {
      return withholdsOutput(body, depth + 1)
    }
    if (doc.quoted) return false
    return [...body.matchAll(/\$\{?([A-Za-z_]\w*)/g)].some(
      ([, name]) => SECRET_VARIABLE.test(name) && !/^(?:OLD)?PWD$/.test(name)
    )
  })
}

const SHOWN_FILE =
  /^(?:(?:diff --git|\+\+\+|---|==>)[ \t]+"?([^\s"]{1,300})(?:[ \t]+([^\s"]{1,300}))?|([^\s:]{1,300}):)/gm

/** Whether an output shows lines of a secret file, as a search or a diff prints them. */
function showsSecretFile(output: string): boolean {
  for (const [, header, second, prefix] of output.matchAll(SHOWN_FILE)) {
    if (prefix !== undefined) {
      if (/\/|^\./.test(prefix) && isSecretFile(prefix)) return true
    } else if (isSecretFile(header) || (second !== undefined && isSecretFile(second))) {
      return true
    }
  }
  return false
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

/** What Claude Code writes where it cut a long output short: the last bytes may be half a secret. */
const CUT_SHORT = /truncated\][ .]*$/

const kept = (text: string, headOnly: boolean): Printed =>
  showsSecretFile(text)
    ? { output: '', cut: false }
    : excerptOutput(text, headOnly || CUT_SHORT.test(text.trimEnd().slice(-80)))

/** What the call printed, as its result line holds it. */
function printedBy(entry: Obj, block: Obj): Printed {
  const result = entry.toolUseResult
  if (isObj(result) && typeof result.stdout === 'string') {
    if (result.isImage === true) return { output: '', cut: false }
    const text = [result.stdout, result.stderr].filter((s) => typeof s === 'string' && s).join('\n')
    // Claude Code keeps only the start of a long output in the transcript.
    return kept(text, result.persistedOutputPath !== undefined)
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
  if (!content.startsWith('<persisted-output>')) return kept(content, false)
  const preview = /\nPreview \(first [^)\n]*\):\n/.exec(content)
  if (!preview) return { output: '', cut: true }
  const shown = content
    .slice(preview.index + preview[0].length)
    .replace(/(?:\n\.\.\.)?\n<\/persisted-output>\s*$/, '')
  // The preview stops anywhere: its last line may be half of something.
  const end = Math.max(shown.lastIndexOf('\n'), 0) || Math.max(shown.lastIndexOf(' '), 0)
  return { output: kept(shown.slice(0, end), false).output, cut: true }
}

/** Folds transcript lines: a call joins `open`, and leaves it for `out` with its result. */
function foldCommandLines(
  lines: readonly string[],
  about: Transcript,
  open: Map<string, OpenCall>,
  seen: Set<string>,
  out: CommandRecord[]
): void {
  const done = (call: OpenCall, printed: Printed, failed: boolean): void => {
    open.delete(call.id)
    out.push({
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
        if (call.chain === chain && call.msg !== msg) done(call, { output: '', cut: true }, false)
      }
      for (const block of contentBlocks(entry)) {
        const { id, input } = block
        if (block.type !== 'tool_use' || block.name !== 'Bash' || typeof id !== 'string') continue
        if (!isObj(input) || typeof input.command !== 'string') continue
        const ms = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN
        if (!Number.isFinite(ms)) continue
        seen.add(id)
        const { command, cut } = maskedCommand(input.command)
        const cwd = typeof entry.cwd === 'string' ? entry.cwd : about.folder
        open.set(id, {
          id,
          at: new Date(ms).toISOString(),
          msg,
          chain,
          command,
          cut,
          ...(withholdsOutput(input.command) ? { withheld: true as const } : {}),
          ...(cwd !== about.folder ? { cwd } : {})
        })
      }
    } else if (entry.type === 'user') {
      for (const block of contentBlocks(entry)) {
        if (block.type !== 'tool_result') continue
        const call = open.get(block.tool_use_id as string)
        if (!call) continue
        const result = entry.toolUseResult
        done(
          call,
          call.withheld ? { output: '', cut: false } : printedBy(entry, block),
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

/** What the log holds, without the text. */
interface LogIndex {
  key: string
  schema: number
  masks: number
  ids: Set<string>
  /** Transcript, then call id, then session. */
  from: Map<string, Map<string, string>>
  /** Each folder a record is judged by, with its oldest time. */
  dirs: Map<string, string>
  bytes: number
  damaged: boolean
}

export interface CommandLogDeps {
  dir(): string
  /** The digest switch, as the prompt index asks it. */
  refusal(folder: string, checkout: string, lastAt: string | null): Promise<DigestRefusal | null>
  refusalOf(folder: string, checkout: string, lastAt: string | null): Promise<DigestRefusal | null>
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

const hashOf = (checkout: string): string =>
  createHash('sha256').update(checkout).digest('hex').slice(0, 24)

const statOrNull = (
  path: string
): Promise<{ size: number; mtimeMs: number; birthtimeMs: number; ino: number } | null> =>
  fs.stat(path).catch(() => null)

const gone = (path: string): Promise<boolean> =>
  fs.stat(path).then(
    () => false,
    (err: NodeJS.ErrnoException) => err.code === 'ENOENT' || err.code === 'ENOTDIR'
  )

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
  for (const dir of [record.folder, record.cwd]) {
    if (dir === undefined) continue
    const oldest = index.dirs.get(dir)
    if (oldest === undefined || record.at < oldest) index.dirs.set(dir, record.at)
  }
}

/**
 * Lower case, without accents, as the words of a query are. Only a line with letters that may carry
 * one is taken apart: the ellipsis of a cut output, a box or a check mark is none of them.
 */
const plain = (text: string): string =>
  /[\u00c0-\u1fff]/.test(text)
    ? text
        .normalize('NFD')
        .replace(/\p{M}+/gu, '')
        .toLowerCase()
    : text.toLowerCase()

type Refused = (record: { folder: string; at: string; cwd?: string }) => Promise<boolean>

export function createCommandLog(deps: CommandLogDeps): {
  build(checkout: string, sessions: ReadonlyMap<string, readonly Listed[]>): Promise<void>
  search(
    checkout: string,
    query: string,
    denied?: (folder: string) => boolean
  ): Promise<{ commands: CommandHit[]; stale: boolean }>
  /** The sessions with a command that no transcript holds any more. */
  kept(checkout: string): Promise<string[]>
  /** Erases those commands, and resolves with their sessions. */
  forget(checkout: string, sessions: ReadonlyMap<string, readonly Listed[]>): Promise<string[]>
  /** The repositories with a file here. */
  hashes(): Promise<string[]>
  checkoutOf(hash: string): Promise<string | null>
} {
  const indexes = new Map<string, LogIndex>()
  const logOf = (checkout: string): string => join(deps.dir(), `${hashOf(checkout)}.jsonl`)
  const stateOf = (checkout: string): string => join(deps.dir(), `${hashOf(checkout)}.state.json`)
  const headLine = (checkout: string): string =>
    JSON.stringify({ schema: COMMAND_LOG_SCHEMA, masks: PROMPT_INDEX_SCHEMA, checkout })
  const filesOf = async (hash: string): Promise<string[]> =>
    (await fs.readdir(deps.dir()).catch((): string[] => [])).filter((name) =>
      name.replace(/^\./, '').startsWith(`${hash}.`)
    )

  /**
   * Whether the switch refuses a record, asked once per folder and boundary: what is refused at one
   * time is refused at every earlier one.
   */
  function judge(checkout: string): Refused {
    const known = new Map<string, { no: string; yes: string }>()
    const at = async (dir: string, time: string): Promise<boolean> => {
      let edge = known.get(dir)
      if (!edge) known.set(dir, (edge = { no: '', yes: '~' }))
      if (time <= edge.no) return true
      if (time >= edge.yes) return false
      const refused = (await deps.refusalOf(dir, checkout, time)) !== null
      if (refused) edge.no = time
      else edge.yes = time
      return refused
    }
    return async ({ folder, at: time, cwd }) =>
      (await at(folder, time)) || (cwd !== undefined && (await at(cwd, time)))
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

  /** Writes a file of records anew, keeping what `keep` gives of each line. */
  async function rewrite(
    file: string,
    head: string,
    keep: (line: string) => Promise<string | null>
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
      await fs.rename(tmp, file)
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
      return (await refused({ folder, cwd, at: lineField(line, 'at') ?? '0' })) ? null : line
    }

  /**
   * Takes out of the files what the switch refuses now, and masks again what older masks wrote.
   * Copies a crash left go.
   */
  async function settle(checkout: string, refused: Refused): Promise<void> {
    const names = await filesOf(hashOf(checkout))
    if (!names.length) return
    await deps.locked(hashOf(checkout), async () => {
      const file = logOf(checkout)
      for (const name of await filesOf(hashOf(checkout))) {
        const path = join(deps.dir(), name)
        // Written only under this lock: one found here was left behind.
        if (name.endsWith('.tmp')) await fs.rm(path, { force: true })
        else if (name.endsWith('.aside')) {
          await rewrite(path, headLine(checkout), allowed(refused))
        }
      }
      indexes.delete(checkout)
      const index = await indexOf(checkout)
      if (!index) return
      if (!index.schema) {
        // Not one of ours: set aside, never written over.
        await fs.rename(file, `${file}.${randomUUID()}.aside`)
        await fs.rm(stateOf(checkout), { force: true })
        return
      }
      let dirty = index.damaged
      for (const [folder, at] of index.dirs) dirty ||= await refused({ folder, at })
      if (index.schema > COMMAND_LOG_SCHEMA) {
        const head = JSON.stringify(await headOf(file))
        if (dirty) await rewrite(file, head, allowed(refused))
        throw new Error('the command log was written by a newer Harnu')
      }
      const stale = index.masks < PROMPT_INDEX_SCHEMA
      if (!dirty && !stale) return
      const keep = allowed(refused)
      await rewrite(file, headLine(checkout), async (line) => {
        const record = parseRecord(line)
        if (!record || (await keep(line)) === null) return null
        if (!stale) return line
        const { command, output } = record
        return JSON.stringify({ ...record, command: masked(command), output: masked(output) })
      })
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
      for (const record of records) {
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
    await settle(checkout, refused)
    const state = await readState(checkout)
    const off = async (folder: string): Promise<boolean> =>
      (await deps.refusal(folder, checkout, null)) === 'off'
    let changed = false

    // What waits for its result is kept text too.
    for (const [path, cursor] of Object.entries(state.cursors)) {
      if (await off(cursor.folder)) {
        delete state.cursors[path]
        changed = true
        continue
      }
      const open: OpenCall[] = []
      for (const call of cursor.open) {
        if (!(await refused({ folder: cursor.folder, ...call }))) open.push(call)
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
      if (await off(folder)) continue
      await deps.pause()
      if (deps.closed()) return
      const grown =
        same &&
        size > cursor.size &&
        cursor.offset > 0 &&
        (await deps.markOf(path, cursor.offset)) === cursor.mark
      const open = new Map((grown ? cursor.open : []).map((call) => [call.id, call]))
      const seen = new Set<string>()
      const found: CommandRecord[] = []
      const offset = await readTranscriptLines(path, grown ? cursor.offset : 0, (lines) => {
        if (!deps.closed()) foldCommandLines(lines, file, open, seen, found)
      })
      if (deps.closed()) return
      if (offset === null) continue
      // Read from the start, it may hold less than was taken from it.
      if (!grown) {
        const held = (await indexOf(checkout))?.from.get(path)
        if (held && [...held.keys()].some((id) => !seen.has(id))) lost.set(path, seen)
      }
      for (const record of found) {
        if (record.at > state.floor && !(await refused(record))) records.push(record)
      }
      const waiting: OpenCall[] = []
      for (const call of open.values()) {
        if (!(await refused({ folder, ...call }))) waiting.push(call)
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

  async function search(
    checkout: string,
    query: string,
    denied?: (folder: string) => boolean
  ): Promise<{ commands: CommandHit[]; stale: boolean }> {
    const keys = queryWords(query, TALK_WORDS).keys
    const best: CommandRecord[] = []
    let stale = false
    const file = logOf(checkout)
    if (keys.length && (await statOrNull(file))) {
      const refused = judge(checkout)
      const head = await headOf(file)
      const readable = head?.checkout === checkout && (head.schema as number) <= COMMAND_LOG_SCHEMA
      const holds = (text: string): boolean => {
        const low = plain(text)
        return keys.every((key) => low.includes(key))
      }
      for await (const line of readable ? linesOf(file) : []) {
        if (deps.closed()) break
        if (!holds(line)) continue
        const record = parseRecord(line)
        if (!record) continue
        if (best.length === ANSWER_COMMANDS_MAX && record.at <= best[best.length - 1].at) continue
        if (!holds(`${record.command}\n${record.output}`)) continue
        if (await refused(record)) {
          stale = true
          continue
        }
        if (denied?.(record.folder) || (record.cwd !== undefined && denied?.(record.cwd))) continue
        best.push(record)
        best.sort((a, b) => (a.at < b.at ? 1 : -1))
        best.length = Math.min(best.length, ANSWER_COMMANDS_MAX)
      }
    }
    const commands = best.map(({ sessionId, at, command, output, failed }) => ({
      sessionId,
      at,
      command: maskCapture(command),
      output: maskCapture(output),
      failed
    }))
    return { commands, stale }
  }

  /** The transcripts that are gone, with the sessions of what was taken from them. */
  async function goneFrom(checkout: string): Promise<{ paths: Set<string>; sessions: string[] }> {
    const paths = new Set<string>()
    const sessions = new Set<string>()
    const index = await indexOf(checkout)
    if (index && index.schema > COMMAND_LOG_SCHEMA) {
      throw new Error('the command log was written by a newer Harnu')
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
