/**
 * What of a command and of what it printed may be kept. Pure: no file is touched.
 *
 * Harnu leaves out the output of commands that it knows to read secret files or to print settings,
 * and hides what looks like a secret in the rest. It cannot know every command. Where it cannot
 * tell, it leaves the output out: a lost output costs little, a kept secret a lot. The command
 * itself is always kept, masked.
 */

import { basename } from 'node:path'
import { cutText } from './digest-transcript'
import { maskCapture } from './prompt-mask-core'
import { keyBlockEnd, leavesKeyBlockOpen } from './secret-patterns'

/** The most characters kept of a command. */
export const COMMAND_MAX_CHARS = 500
/** The most bytes kept of an output, its head and its tail. */
export const OUTPUT_MAX_BYTES = 2_000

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

export const masked = (text: string): string => maskCapture(untagged(text))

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

// ---- Names ----------------------------------------------------------------------

/** A part of a name that says what it names is secret. */
const SECRET_PART =
  /^(?:secrets?|passw\w*|pass|credentials?|tokens?|apikeys?|privatekeys?|auth|authentication|vault|pat|dsn|pw|sk|jwt|pgpass)$/

/** Whether a word holds such a part, split at what is no letter or digit and at camel case. */
function holdsSecretName(word: string): boolean {
  const parts = word
    .split(/[^A-Za-z0-9]+/)
    .flatMap((part) => part.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/))
    .filter(Boolean)
    .map((part) => part.toLowerCase())
  return parts.some(
    (part, i) =>
      SECRET_PART.test(part) ||
      ((part === 'api' || part === 'private') && /^keys?$/.test(parts[i + 1] ?? ''))
  )
}

/** Source code and documents: what their names say is what they are about, not what they hold. */
const SOURCE_PATH =
  /\.(?:[cm]?[jt]sx?|vue|svelte|php|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|sh|md|mdx|rst|adoc|html?|css|scss|less)(?::[\d:,-]+)?$/i

const SECRET_DIRS: ReadonlySet<string> = new Set(['.ssh', '.aws', '.kube'])
const SECRET_NAME =
  /^(?:\.env|id_|\.?credentials|\.netrc$|_netrc$|\.npmrc$|\.pypirc$|\.pgpass$|\.git-credentials$|\.secrets?$|\.vault|\.htpasswd$|\.my\.cnf$)|credentials[^.]*\.json$|\.(?:pem|key|tfstate|tfvars)(?:\.json)?$|^secrets?\.(?:json|ya?ml|env|txt|toml|ini|properties)$/
/** `process.env` is code, not a file. */
const ENV_FILE = /^(?!(?:process|import\.meta|deno|bun)\.env$).*\.env$/
const SECRET_PATH =
  /\.docker\/config\.json$|(?:^|\/)gh\/hosts\.yml$|^\/proc\/[^/]+\/environ$|(?:^|\/)etc\/shadow$|(?:^|\/)run\/secrets\//
/** What a copy of a file is called: it holds the same. */
const BACKUP = /(?:\.(?:bak|old|orig|swp|swo|save|backup)|~|[.-]\d+)$/

function isSecretFile(word: string): boolean {
  let path = word.toLowerCase()
  for (let bare = path.replace(BACKUP, ''); bare !== path; bare = path.replace(BACKUP, '')) {
    if (!bare || bare.endsWith('/')) break
    path = bare
  }
  const parts = path.split('/')
  const name = parts[parts.length - 1]
  return (
    SECRET_NAME.test(name) ||
    ENV_FILE.test(name) ||
    (name.startsWith('env.') && !SOURCE_PATH.test(name)) ||
    SECRET_PATH.test(path) ||
    parts.some((part) => SECRET_DIRS.has(part))
  )
}

/** A path an output shows: a secret file by its name, the words in its own name counted. */
const secretPath = (path: string): boolean =>
  isSecretFile(path) || (!SOURCE_PATH.test(path) && holdsSecretName(basename(path)))

// ---- What an output shows -------------------------------------------------------

/** Where a diff or `head` names the file whose lines follow. */
const HEADER = /^(?:diff --git|\+\+\+|---|==>)[ \t]+"?([^\s"]{1,300})(?:[ \t]+([^\s"]{1,300}))?/gm
/** The `name:<line>:` and `name-<line>-` of a search, and the name alone over its numbered lines. */
const NUMBERED = /^([^\s:]{1,300}):\d+[:-]|^([^\s:]{1,300}?)-\d+-|^([^\s:]{1,300})\r?\n\d+[:-]/gm
const PREFIX = /^([^\s:]{1,300}):/gm

/** Whether an output shows lines of a secret file, as a search or a diff prints them. */
function showsSecretFile(output: string): boolean {
  for (const [, first, second] of output.matchAll(HEADER)) {
    if (secretPath(first) || (second !== undefined && secretPath(second))) return true
  }
  for (const [, ...paths] of output.matchAll(NUMBERED)) {
    if (paths.some((path) => path !== undefined && secretPath(path))) return true
  }
  for (const [, path] of output.matchAll(PREFIX)) {
    // With no line number, `token: x` is a setting printed, not a file.
    if (isSecretFile(path) || (/[./]/.test(path) && secretPath(path))) return true
  }
  return false
}

/** What Claude Code writes where it cut a long output short: the last bytes may be half a secret. */
const CUT_SHORT = /truncated\][ .]*$/

const KEY_LINE = /-----(BEGIN|END) [A-Z0-9 ]{0,40}PRIVATE KEY/

/** The end of a key block with no beginning: the lines over it are the key, with no shape left. */
const holdsKeyTail = (output: string): boolean => KEY_LINE.exec(output)?.[1] === 'END'

/** What is kept of an output whose command keeps it. */
export function keptOutput(text: string, headOnly: boolean): { output: string; cut: boolean } {
  return showsSecretFile(text) || holdsKeyTail(text)
    ? { output: '', cut: false }
    : excerptOutput(text, headOnly || CUT_SHORT.test(text.trimEnd().slice(-80)))
}

// ---- A command read as words ------------------------------------------------------

interface Word {
  text: string
  /** Holds a variable or a substitution: what it stands for is not known. */
  expands: boolean
  /** Variables it names. */
  vars: string[]
  /** An unquoted glob or brace. */
  glob: boolean
  brace: boolean
  /** Quoted or escaped before its `=`: a word, never an assignment. */
  odd?: boolean
}

const blank = (text = ''): Word => ({ text, expands: false, vars: [], glob: false, brace: false })

/** Where a simple command stands. */
interface Place {
  /** The operators since the one before it. */
  before: string
  /** Inside a substitution or parentheses. */
  nested: boolean
}

interface Heredoc {
  end: string
  quoted: boolean
  owner: Word[]
}

/** A command's simple commands as words, its substitutions apart; null when it cannot be read. */
function shellParts(command: string): {
  parts: Word[][]
  places: Map<Word[], Place>
  bodies: Heredoc[]
  text: string[]
} | null {
  const parts: Word[][] = []
  const places = new Map<Word[], Place>()
  let ops = ''
  let parens = 0
  const bodies: Heredoc[] = []
  const text: string[] = []
  const pending: Heredoc[] = []
  const frames: { part: Word[]; word: Word | null; quote: string; close: string; ops: string }[] =
    []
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
    if (part.length) {
      parts.push(part)
      places.set(part, { before: ops, nested: frames.length > 0 || parens > 0 })
      ops = ''
    }
    part = []
  }
  const open = (close: string): void => {
    here().expands = true
    // The word stands for something not known, also where it is read again as a command.
    here().text += '$_'
    frames.push({ part, word, quote, close, ops })
    ops = ''
    part = []
    word = null
    quote = ''
  }
  const shut = (): void => {
    cut()
    const outer = frames.pop()!
    ops = outer.ops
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
      if (next !== '\n') {
        if (!here().text.includes('=')) here().odd = true
        here().text += next
      }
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
      if (!here().text.includes('=')) here().odd = true
    } else if (c === ')' && frames[frames.length - 1]?.close === ')') {
      shut()
    } else if ('|;&()\n'.includes(c)) {
      cut()
      // The `&` of a redirection is no operator.
      if (!(c === '&' && (/[<>]/.test(command[i - 1] ?? '') || next === '>'))) ops += c
      if (c === '(') parens++
      if (c === ')') parens = Math.max(0, parens - 1)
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
  return { parts, places, bodies, text }
}

const namesOf = (words: readonly Word[]): string[] => words.map((w) => basename(w.text))

const SHELLS = /^(?:(?:ba|z|da|k|fi)?sh|su)$/
const INTERPRETERS =
  /^(?:node|nodejs|bun|deno|tsx|ts-node|python[\d.]*|ruby|php[\d.]*|perl|rails|artisan|irb|Rscript|lua)$/
/** After one of these, `env` or a tool's name is a word, not a command. */
const ABOUT_WORDS: ReadonlySet<string> = new Set(
  'grep egrep fgrep rg ag ls echo printf which type man cd git find mkdir rm cp mv touch test'.split(
    ' '
  )
)

// ---- A command inside a command -----------------------------------------------------

/** How many commands inside one another are still read. */
const MAX_NESTING = 4
/** Options of `ssh` and `watch` that take the next word. */
const SSH_VALUE = /^-[bcDEeFIiJLlmOopQRSWw]$/
const WATCH_VALUE = /^(?:-n|--interval)$/

/** The strings a simple command runs as commands of their own. */
function innerCommands(words: readonly Word[]): string[] {
  const names = namesOf(words)
  const out: string[] = []
  const shell = names.findIndex((name) => SHELLS.test(name))
  if (shell >= 0) {
    const flag = words.findIndex((w, i) => i > shell && /^-[a-z]*c[a-z]*$/.test(w.text))
    const script = words[flag + 1]?.text === '--' ? words[flag + 2] : words[flag + 1]
    if (flag >= 0 && script) out.push(script.text)
  }
  if (ABOUT_WORDS.has(names[0]) && names[0] !== 'find') return out
  const rest = (from: number): void => {
    const joined = words
      .slice(from)
      .map((w) => w.text)
      .join(' ')
    if (joined) out.push(joined)
  }
  /** The first word after `at` that is no option. */
  const operand = (at: number, takesValue: RegExp): number => {
    let i = at + 1
    while (words[i]?.text.startsWith('-')) i += takesValue.test(words[i].text) ? 2 : 1
    return i
  }
  const evaluated = names.indexOf('eval')
  if (evaluated >= 0) rest(evaluated + 1)
  const remote = names.indexOf('ssh')
  if (remote >= 0) rest(operand(remote, SSH_VALUE) + 1)
  const watched = names.indexOf('watch')
  if (watched >= 0) rest(operand(watched, WATCH_VALUE))
  return out
}

// ---- The environment, and settings -------------------------------------------------

/** What code calls the environment. */
const ENVIRONMENT =
  /\bENV\b|\benviron\b|getenv|process\.env|(?:Deno|Bun)\.env|\$_(?:ENV|SERVER)\b|%ENV\b|\$ENV\{/

/** An interpreter whose code, given on the line, reads the environment: one variable or all. */
function readsEnvironment(words: readonly Word[]): boolean {
  return (
    namesOf(words).some((name) => INTERPRETERS.test(name)) &&
    words.some((w) => ENVIRONMENT.test(w.text))
  )
}

/** Whether one simple command, its quotes taken off, dumps the environment. */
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

/**
 * A printed secret, or the whole environment, named anywhere in a command: said or run, it cannot
 * be told, so it counts.
 */
const PHRASES: readonly RegExp[][] = [
  [/\bgh auth token\b/],
  [/\bgh auth status\b/, /(?:\s-t\b|--show-token)/]
]
const ANY_INTERPRETER = /\b(?:node|bun|deno|tsx|python3?|ruby|php)\b/
const WHOLE_ENVIRONMENT = /\b(?:process\.env|os\.environ)\b(?![.[\w])/

/**
 * Commands whose output is a configuration, a state or a stored secret: a tool, then what its
 * arguments must all hold. One line a tool, or a line a use of it.
 */
const PRINTERS: readonly (readonly [tool: RegExp, ...args: RegExp[]])[] = [
  [/^(?:terraform|tofu)$/, / (?:output|show|state pull) /],
  [
    /^aws$/,
    / (?:configure (?:get|list|export-credentials)|secretsmanager get-secret-value|ssm get-parameters?|sts (?:get-session-token|assume-role)) /
  ],
  [/^gcloud$/, / secrets |print-(?:access|identity)-token/],
  [/^az$/, / (?:keyvault|account get-access-token) /],
  [/^(?:bw|op|pass|sops|ansible-vault|htpasswd|secret-tool|vault|doppler)$/],
  [/^heroku$/, / config(?::\S*)? /],
  [/^supabase$/, / status /],
  [/^redis-cli$/, / config get /i],
  [/^artisan$/, / (?:config:show|tinker)[ :]/],
  [/^composer$/, / config /],
  [/^(?:npm|pnpm|yarn|pip3?)$/, / config /],
  [/^openssl$/, / (?:rand|enc|pkey|rsa) /],
  [/^(?:docker|podman)$/, / inspect /],
  [/^(?:docker|podman)$/, / compose /, / config /],
  [/^(?:docker|podman)-compose$/, / config /],
  [/^helm$/, / get values /],
  [/^gpg2?$/, / (?:-d|--decrypt) /],
  [/^git$/, / config /, / (?:-l|--list) /],
  [/^curl$/, / (?:-[A-Za-z]*v[A-Za-z]*|--verbose|--trace\S*) /],
  [/^(?:kubectl|kubecolor|oc|k)$/, / get /, /[ ,]secrets?[ ,./]/],
  [/^(?:kubectl|kubecolor|oc|k)$/, / create token /],
  [/^(?:kubectl|kubecolor|oc|k)$/, / config view /, / --raw /],
  [/^security$/, / find-(?:generic|internet)-password /]
]

function printsSettings(words: readonly Word[]): boolean {
  const names = namesOf(words)
  if (ABOUT_WORDS.has(names[0]) && !['git', 'find', 'echo'].includes(names[0])) return false
  if (names[0] === 'echo' || names[0] === 'printf') return false
  // Each tool's arguments are put together once, so a long command stays linear to read.
  const seen = new Set<string>()
  return names.some((name, i) => {
    if (seen.has(name) || !PRINTERS.some(([tool]) => tool.test(name))) return false
    seen.add(name)
    const args = ` ${words
      .slice(i + 1)
      .map((w) => w.text)
      .join(' ')} `
    return PRINTERS.some(([tool, ...all]) => tool.test(name) && all.every((re) => re.test(args)))
  })
}

// ---- A read that cannot be told -----------------------------------------------------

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

const SEARCHERS = /^(?:grep|egrep|fgrep|zgrep|rg|ag|ack)$/
/** Commands that print what a file holds. */
const READERS: ReadonlySet<string> = new Set(
  (
    'cat tac head tail less more most bat batcat nl grep egrep fgrep zgrep zcat rg ag ack awk gawk ' +
    'mawk sed cut sort uniq tee strings xxd od hexdump base64 base32 jq yq diff cmp comm paste ' +
    'fold column rev pr view vim nvim vi nano openssl gpg'
  ).split(' ')
)
const SECRET_VARIABLE = /KEY|TOKEN|SECRET|PASS|PWD|CRED|AUTH/i
const secretVariable = (name: string): boolean =>
  SECRET_VARIABLE.test(name) && !/^(?:OLD)?PWD$/.test(name)

/**
 * A search through more than one file told to leave the names out: nothing then says whether a line
 * it prints comes from a secret one.
 */
function unnamedSearch(words: readonly Word[]): boolean {
  const names = namesOf(words)
  const at = names.findIndex((name) => SEARCHERS.test(name))
  if (at < 0) return false
  const end = words.findIndex((w, i) => i > at && w.text === '--')
  const args = words.slice(at + 1, end < 0 ? undefined : end)
  // `-h` is help to rg and ag, `-I` is "skip binary files" to grep.
  const grep = /grep$/.test(names[at])
  const short = grep ? /^-[A-Za-z]*h[A-Za-z]*$/ : /^-[A-Za-z]*I[A-Za-z]*$/
  if (!args.some((w) => w.text === '--no-filename' || short.test(w.text))) return false
  return (
    !grep ||
    names[at - 1] === 'git' ||
    args.some((w) => w.glob || /^--(?:dereference-)?recursive$|^-[A-Za-z]*[rR]/.test(w.text))
  )
}

/** Whether a simple command prints a file or a variable that cannot be told apart from a secret. */
function reads(words: readonly Word[]): boolean {
  const names = namesOf(words)
  if (
    unnamedSearch(words) ||
    words.some((w) => /(?:^|\/)\.[^/]*[*?[]/.test(w.text) && globsSecret(w.text)) ||
    words.some((w) => w.text.includes('${!'))
  ) {
    return true
  }
  // A file fed in by a name that is not known may be any file.
  if (words.some((w, i) => w.text === '<' && words[i + 1]?.expands)) return true
  const reader = names.some((n) => READERS.has(n)) || names[0] === 'source' || names[0] === '.'
  const prints = reader || names.some((n) => ['echo', 'printf', 'print'].includes(n))
  if (
    (prints || words.some((w) => w.text === '<<<')) &&
    words.some((w) => w.vars.some(secretVariable))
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

// ---- A secret's name in the command ---------------------------------------------------

/** Options of a search that take the next word, which is not what it looks for. */
const SEARCH_VALUE = /^-[ABCmfdDgt]$/
const FIND_PATTERN = /^-(?:i?name|i?path|i?regex|i?wholename)$/
const TEST_TOOLS = /^(?:vitest|jest|pytest|phpunit|pest|mocha|rspec)$/
const TEST_HOSTS = /^(?:npm|pnpm|yarn|bun|go|cargo|rails|artisan|dotnet|make|playwright)$/
const WRAPPERS =
  /^(?:sudo|doas|env|time|nohup|nice|timeout|command|exec|xargs|watch|rtk|proxy|npx|\d+[smh]?|-.*|[A-Za-z_]\w*=.*)$/

/** Where a test run starts: what follows it are the runner's filters and options. */
function testRun(names: readonly string[]): number {
  const at = names.findIndex((name, i) => {
    if (TEST_TOOLS.test(name)) return true
    if (!TEST_HOSTS.test(name)) return false
    const next = names[i + 1] === 'run' ? names[i + 2] : names[i + 1]
    return /^(?:test(?::.*)?|t)$/.test(next ?? '')
  })
  return at < 0 ? names.length : at
}

/** The words of a simple command that are only looked for, not read. */
function sought(words: readonly Word[]): ReadonlySet<number> {
  const names = namesOf(words)
  const out = new Set<number>()
  const search = names.findIndex((name) => SEARCHERS.test(name))
  if (search >= 0) {
    let pattern = false
    for (let i = search + 1; i < words.length; i++) {
      const { text } = words[i]
      if (text === '-e' || text === '--regexp') {
        out.add(++i)
        pattern = true
      } else if (/^--(?:regexp|include|exclude|exclude-dir|glob)=/.test(text)) {
        out.add(i)
      } else if (SEARCH_VALUE.test(text)) {
        i++
      } else if (!text.startsWith('-') && !pattern) {
        out.add(i)
        pattern = true
      }
    }
  }
  words.forEach((w, i) => {
    if (FIND_PATTERN.test(w.text)) out.add(i + 1)
  })
  return out
}

/** Whether a word of a simple command names something secret. */
function namesSecret(words: readonly Word[]): boolean {
  const names = namesOf(words)
  const looked = sought(words)
  const filters = testRun(names)
  // What is run is not a document to read: `mint-token.sh` prints one.
  const run = new Set<number>()
  const command = words.findIndex((w) => !WRAPPERS.test(w.text))
  run.add(command)
  if (SHELLS.test(names[command] ?? '') || INTERPRETERS.test(names[command] ?? '')) {
    run.add(words.findIndex((w, i) => i > command && !w.text.startsWith('-')))
  }
  return words.some(
    (w, i) =>
      i <= filters &&
      !looked.has(i) &&
      (run.has(i) || !SOURCE_PATH.test(w.text)) &&
      holdsSecretName(w.text)
  )
}

// ---- A variable the command sets itself -----------------------------------------------

/** What may stand before the name of a command. */
const LEADERS: ReadonlySet<string> = new Set(
  '! { } - then do else elif if while until time builtin command noglob nocorrect fi done esac'.split(
    ' '
  )
)
const OPENERS: ReadonlySet<string> = new Set(['if', 'while', 'until', 'for', 'select', 'case', '{'])
const CLOSERS: ReadonlySet<string> = new Set(['fi', 'done', 'esac', '}'])
/** After one of these, what any variable holds cannot be told. */
const UNSETTLES = /^(?:eval|source|\.|set|shopt|trap|let|coproc|enable|case)$/
/** These set the variables they are given by name. */
const SETS_BY_NAME =
  /^(?:read|mapfile|readarray|getopts|unset|export|readonly|declare|typeset|local)$/
/** The shell sets or changes these by itself. */
const SHELL_OWN =
  /^(?:_|REPLY|OPTARG|OPTIND|RANDOM|SRANDOM|SECONDS|LINENO|EPOCH\w*|BASH\w*|FUNCNAME|PIPESTATUS|UID|EUID|PPID|HOSTNAME|SHLVL)$/
/** Folders whose name says nothing of a secret. */
const HARMLESS_FOLDERS = ['HOME', 'PWD', 'OLDPWD', 'TMPDIR']
const A_FOLDER = '/d'
/** zsh changes a value where it is used: `$F:r` drops an extension, `$F[1,5]` cuts a piece. */
const CHANGED_IN_USE = /\$[A-Za-z_]\w*(?::[A-Za-z&]|\[)/
const ASSIGNMENT = /^([A-Za-z_]\w*)(\+?)=/
const REFERENCE = /\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g
/** The most words one word with loop variables in it is taken to stand for. */
const MOST_VALUES = 64

type Known = ReadonlyMap<string, readonly string[]>

/**
 * Every text a word with variables in it may stand for; null when one of them is not known, or when
 * the word holds anything else that expands.
 */
function expanded(text: string, refs: number | null, known: Known): string[] | null {
  const names = [...text.matchAll(REFERENCE)].map((m) => m[1] ?? m[2])
  if ((refs !== null && names.length !== refs) || !names.every((name) => known.has(name))) {
    return null
  }
  if (CHANGED_IN_USE.test(text)) return null
  let out = ['']
  let last = 0
  for (const match of text.matchAll(REFERENCE)) {
    const values = known.get(match[1] ?? match[2])!
    if (out.length * values.length > MOST_VALUES) return null
    const between = text.slice(last, match.index)
    out = out.flatMap((head) => values.map((value) => head + between + value))
    last = match.index + match[0].length
  }
  const tail = text.slice(last)
  out = out.map((head) => head + tail)
  return out.some((word) => word.includes('$')) ? null : out
}

/** The word as the shell would read it, or as it is where that cannot be told. */
function written(word: Word, known: Known): Word[] {
  if (!word.expands) return [word]
  const texts = expanded(word.text, word.vars.length, known)
  if (!texts) return [word]
  const typedBrace = word.brace && /\{/.test(word.text.replace(REFERENCE, ''))
  return texts.map((text) => ({
    text,
    expands: false,
    vars: [],
    glob: word.glob || /[*?[]/.test(text),
    brace: typedBrace
  }))
}

/** A glob is only believed where what it matches is named to be code or a document. */
const plainText = (value: string): boolean =>
  value.split(/\s+/).every((piece) => !/[*?[]/.test(piece) || SOURCE_PATH.test(basename(piece)))

/** What an assignment gives its variable; null when that cannot be told. */
function valueOf(word: Word, known: Known): string | null {
  let value = word.text.slice(word.text.indexOf('=') + 1)
  if (word.expands) {
    // How many of the word's `$` are its value's cannot be told apart, so all must be its own.
    const texts = expanded(value, word.vars.length, known)
    if (texts?.length !== 1) return null
    value = texts[0]
  } else if (value.includes('$')) return null
  value = value.replace(/^~(?=\/|$)/, A_FOLDER)
  return plainText(value) ? value : null
}

/** The values `for NAME in …` gives, whose words must all be plain. */
function loopValues(words: readonly Word[], known: Known): string[] | null {
  const given = words.flatMap((word) => written(word, known))
  if (given.some((w) => w.expands || w.brace || !plainText(w.text))) return null
  const values = given.flatMap((w) => w.text.split(/\s+/)).filter(Boolean)
  return values.length && values.length <= MOST_VALUES ? values : null
}

/** The text of every `((…))` and `$[…]`: to the end of the command where one does not close. */
function arithmetic(command: string): string[] {
  const out: string[] = []
  for (const { 0: opener, index } of command.matchAll(/\(\(|\$\[/g)) {
    const [up, down] = opener === '((' ? ['(', ')'] : ['[', ']']
    let depth = 0
    let end = index
    while (end < command.length) {
      if (command[end] === up) depth++
      if (command[end] === down && --depth === 0) break
      end++
    }
    out.push(command.slice(index, end))
  }
  return out
}

/** How often each name is set, and every other word, which may set one by name. */
function settings(
  command: string,
  parts: readonly Word[][]
): { set: Map<string, number>; bare: Set<string> } {
  const set = new Map<string, number>()
  const bare = new Set<string>()
  const count = (name: string, by = 1): void => void set.set(name, (set.get(name) ?? 0) + by)
  for (const part of parts) {
    const header = part.findIndex((w) => !LEADERS.has(w.text))
    const loop = part[header]?.text === 'for' ? header + 1 : -1
    part.forEach((word, i) => {
      const assigned = ASSIGNMENT.exec(word.text)
      const element = /^([A-Za-z_]\w*)\[/.exec(word.text)
      // `+=` adds to what was there, which is a second setting; so is an element of an array.
      if (assigned) count(assigned[1], assigned[2] ? 2 : 1)
      else if (element) count(element[1], 2)
      else if (i === loop) count(word.text)
      else bare.add(word.text)
    })
  }
  // Arithmetic can set any name written in it.
  for (const span of arithmetic(command)) {
    for (const [name] of span.matchAll(/[A-Za-z_]\w*/g)) bare.add(name)
  }
  // `${F:=x}` sets, and the other forms make something else of the value.
  for (const [, name] of command.matchAll(/\$\{[#!]?([A-Za-z_]\w*)(?![\w}])/g)) count(name, 2)
  return { set, bare }
}

/** How a simple command is joined to the one before it. */
function joint(before: string): 'and' | 'or' | 'pipe' | 'new' | 'same' {
  const operators = before.replace(/[()]/g, '')
  if (operators.includes('&&')) return 'and'
  if (operators.includes('||')) return 'or'
  if (operators.includes('|')) return 'pipe'
  return /[;&\n]/.test(operators) ? 'new' : 'same'
}

/** Whether what stands before `after` runs apart from the shell that goes on. */
const runsApart = (before: string): boolean =>
  before.replace(/\|\|/g, '').includes('|') || before.replace(/&&/g, '').includes('&')

const REDIRECTION = /^(?:<|>|<<<)$/

/** Where the name of a command is, past keywords, options of theirs, assignments and redirections. */
function nameAt(words: readonly Word[]): number {
  let led = false
  for (let i = 0; i < words.length; i++) {
    const { text } = words[i]
    if (REDIRECTION.test(text)) {
      // `>>` is two words, and then comes what is written to.
      while (REDIRECTION.test(words[i + 1]?.text ?? '')) i++
      i++
    } else if (LEADERS.has(text)) led = true
    else if (!ASSIGNMENT.test(text) && !/^(?:\d+|<<)$/.test(text) && !(led && text[0] === '-')) {
      return i
    }
  }
  return -1
}

/**
 * The command's words with the variables it sets itself written in, or null where none is. A
 * variable is believed only when the command sets it once, before the use, outside every branch,
 * loop, subshell and function, to plain text or to other such variables; and never one whose name
 * says it holds a secret.
 */
function withKnownValues(
  command: string,
  read: { parts: Word[][]; places: Map<Word[], Place> }
): Word[][] | null {
  const { set, bare } = settings(command, read.parts)
  const known = new Map<string, readonly string[]>()
  for (const name of HARMLESS_FOLDERS) {
    if (!set.has(name) && !bare.has(name)) known.set(name, [A_FOLDER])
  }
  const believed = (name: string): boolean =>
    set.get(name) === 1 &&
    !bare.has(name) &&
    !SHELL_OWN.test(name) &&
    !HARMLESS_FOLDERS.includes(name) &&
    !secretVariable(name) &&
    !holdsSecretName(name)
  // Set behind an `&&`: known only as far as that list goes.
  const passing = new Set<string>()
  const expire = (): void => {
    for (const name of passing) known.delete(name)
    passing.clear()
  }
  const give = (name: string, values: readonly string[], conditional: boolean): void => {
    if (!believed(name)) return
    known.set(name, values)
    if (conditional) passing.add(name)
  }
  let depth = 0
  let chain: 'sure' | 'conditional' | 'dead' = 'sure'
  let onlySets = true
  let changed = false
  const out: Word[][] = []
  for (const [n, part] of read.parts.entries()) {
    const { before, nested } = read.places.get(part)!
    if (!nested) {
      const how = joint(before)
      if (how === 'new') {
        expire()
        chain = 'sure'
      } else if (how === 'or') {
        expire()
        chain = 'dead'
      } else if (how === 'and' && !onlySets && chain === 'sure') chain = 'conditional'
    }
    // Inside a substitution nothing that a list may still take away is used.
    const seen = nested ? new Map([...known].filter(([name]) => !passing.has(name))) : known
    const words = part.flatMap((word) => written(word, seen))
    changed ||= words.some((word) => !part.includes(word))
    out.push(words)

    const start = nameAt(words)
    const name = words[start]
    // What a subshell or a substitution runs cannot set the shell's variables, whatever it is.
    if (name && ((name.expands && !nested) || UNSETTLES.test(name.text))) return null
    if (part.some((w) => /^IFS(?:\+?=|$)/.test(w.text))) return null
    if (name && (SETS_BY_NAME.test(name.text) || /^printf?$/.test(name.text))) {
      const rest = words.slice(start + 1)
      const prints = /^printf?$/.test(name.text)
      const byName = !prints || rest.some((w) => w.text.startsWith('-v'))
      // A name may be written into its option (`-vNAME`, `-aNAME`), where it is not seen.
      const attached = prints ? /^-v./ : /^-[A-Za-z]*a./
      if (byName && rest.some((w) => attached.test(w.text))) return null
      // A name that is not written out may be any name; an option may change what is set.
      if (byName && rest.some((w) => w.expands && !ASSIGNMENT.test(w.text))) return null
      if (/^(?:declare|typeset|local)$/.test(name.text) && rest.some((w) => w.text[0] === '-')) {
        return null
      }
    }

    const sets = /^(?:export|readonly)$/.test(part[0].text) ? part.slice(1) : part
    const assigns = sets.length > 0 && sets.every((w) => !w.odd && ASSIGNMENT.test(w.text))
    // After `()` stands the body of a function, which has not run.
    if (!nested && depth === 0 && chain !== 'dead' && !before.includes('()')) {
      const next = read.parts.slice(n + 1).find((p) => !read.places.get(p)!.nested)
      const apart = joint(before) === 'pipe' || runsApart(next ? read.places.get(next)!.before : '')
      const conditional = chain === 'conditional'
      if (assigns && !apart) {
        for (const word of sets) {
          const value = valueOf(word, known)
          if (value !== null) give(ASSIGNMENT.exec(word.text)![1], [value], conditional)
        }
      } else if (part[0].text === 'for' && part[2]?.text === 'in') {
        const values = loopValues(part.slice(3), known)
        if (values) give(part[1].text, values, conditional)
      }
    }
    // `&&` after anything that can fail, a subshell or a substitution too, is a branch.
    onlySets = !nested && assigns && !sets.some((w) => w.text.includes('$_'))

    for (const { text } of part) {
      if (OPENERS.has(text)) depth++
      if (CLOSERS.has(text)) depth--
      if (!LEADERS.has(text)) break
    }
    if (part[0].text === 'function' && part.some((w) => w.text === '{')) depth++
    if (depth < 0) return null
  }
  return changed ? out : null
}

// ---- The rule ------------------------------------------------------------------------

export type WithholdReason =
  'secret-file' | 'settings' | 'environment' | 'unreadable' | 'unknown-read' | 'secret-name'

/** Whether a word of the command names a secret file. */
function namesSecretFile(flat: string): boolean {
  const words = flat.split(/[\s|;&<>()`{}=,:@$[\]]+/).filter(Boolean)
  return (
    words.some(isSecretFile) ||
    (words.some((w) => w.split('/').includes('.docker')) &&
      words.some((w) => basename(w) === 'config.json'))
  )
}

/**
 * Why the output of `command` is left out; null when it may be kept. The command is read to its end:
 * what it hands to a shell is judged as a command of its own.
 */
export function withholdReason(command: string, depth = 0): WithholdReason | null {
  const flat = command.replace(/\\\n/g, '').replace(/["'\\]/g, '')
  const said = flatReason(flat)
  if (said) return said
  const read = shellParts(command)
  if (!read) return 'unreadable'
  const known = withKnownValues(command, read)
  if (!known) return partsReason(read, read.parts, depth)
  const spaced = known.some((part) => part.some((w) => !w.expands && /\s/.test(w.text)))
  // A value with blanks in it is one word quoted and several bare: both are judged.
  const split = (part: Word[]): Word[] =>
    part.flatMap((w) =>
      /\s/.test(w.text) && !w.expands
        ? w.text
            .split(/\s+/)
            .filter(Boolean)
            .map((text) => ({ ...w, text }))
        : [w]
    )
  for (const parts of spaced ? [known, known.map(split)] : [known]) {
    const why =
      flatReason(parts.map((part) => part.map((w) => w.text).join(' ')).join('\n')) ??
      partsReason(read, parts, depth)
    if (why) return why
  }
  return null
}

/** What a command's text says without being taken apart. */
function flatReason(flat: string): WithholdReason | null {
  if (namesSecretFile(flat)) return 'secret-file'
  const segments = flat.split(/[|;&\n()`]|\$\(/)
  if (segments.some(dumps)) return 'environment'
  if (ANY_INTERPRETER.test(flat) && WHOLE_ENVIRONMENT.test(flat)) return 'environment'
  if (segments.some((line) => PHRASES.some((each) => each.every((re) => re.test(line))))) {
    return 'settings'
  }
  return null
}

/** What the simple commands say, and what they hand on. */
function partsReason(
  read: { bodies: Heredoc[]; text: string[] },
  parts: readonly Word[][],
  depth: number
): WithholdReason | null {
  if (parts.some(printsSettings)) return 'settings'
  if (parts.some(readsEnvironment)) return 'environment'
  for (const inner of parts.flatMap(innerCommands)) {
    if (depth >= MAX_NESTING) return 'unreadable'
    const why = withholdReason(inner, depth + 1)
    if (why) return why
  }
  for (const [i, doc] of read.bodies.entries()) {
    const body = read.text[i]
    const owners = namesOf(doc.owner)
    if (owners.some((n) => INTERPRETERS.test(n)) && ENVIRONMENT.test(body)) return 'environment'
    const shell = owners.some((n) => SHELLS.test(n) || n === 'ssh')
    if (shell || (!doc.quoted && /\$\(|`/.test(body))) {
      if (depth >= MAX_NESTING) return 'unreadable'
      const why = withholdReason(body, depth + 1)
      if (why) return why
    } else if (!doc.quoted) {
      const used = [...body.matchAll(/\$\{?([A-Za-z_]\w*)/g)]
      if (used.some(([, name]) => secretVariable(name))) return 'unknown-read'
    }
  }
  if (parts.some(reads)) return 'unknown-read'
  return parts.some(namesSecret) ? 'secret-name' : null
}

export const withholdsOutput = (command: string): boolean => withholdReason(command) !== null
