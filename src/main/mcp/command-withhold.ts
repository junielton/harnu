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
  /^(?:\.env|id_|\.?credentials|\.netrc$|_netrc$|\.npmrc$|\.pypirc$|\.pgpass$|\.git-credentials$|\.secrets?$|\.vault|\.htpasswd$|\.my\.cnf$|kubeconfig$|wp-config\.php$)|(?:credentials|creds)[^.]*\.json$|(?:^|[_.-])pwd\.(?:txt|json|ya?ml|env|ini|conf)$|\.(?:pem|key|tfstate|tfvars|jks|keystore|p12|pfx)(?:\.json)?$|^(?:secrets?|creds)\.(?:json|ya?ml|env|txt|toml|ini|properties)$/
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
const HEADER =
  /^(?:diff(?:[ \t]+-{1,2}[\w=-]+)*|\+\+\+|---|==>)[ \t]+"?([^\s"]{1,300})(?:[ \t]+([^\s"]{1,300}))?/gm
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

/** The paths an output names over or before lines of a file, as a search or a diff prints them. */
export function* shownPaths(output: string): Generator<string> {
  for (const shape of [HEADER, NUMBERED, PREFIX]) {
    for (const [, ...paths] of output.matchAll(shape)) {
      for (const path of paths) if (path !== undefined) yield path
    }
  }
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

export interface Word {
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
export function shellParts(command: string): {
  parts: Word[][]
  /** The simple commands that are fed by a pipe. */
  piped: Set<Word[]>
  bodies: Heredoc[]
  text: string[]
} | null {
  const parts: Word[][] = []
  const piped = new Set<Word[]>()
  let ops = ''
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
    if (part.length) {
      parts.push(part)
      if (/(?<!\|)\|&?\n*$/.test(ops)) piped.add(part)
      ops = ''
    }
    part = []
  }
  const open = (close: string): void => {
    here().expands = true
    // The word stands for something not known, also where it is read again as a command.
    here().text += '$_'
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
    } else if (c === '$' && /[A-Za-z_0-9{@*?#!'"=~^+]/.test(next)) {
      here().expands = true
      const name = /^\$\{?[#=~^+]*([A-Za-z_]\w*)/.exec(command.slice(i, i + 80))?.[1]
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
      ops += c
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
  return { parts, piped, bodies, text }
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
    const flag = words.findIndex((w, i) => i > shell && /^-[A-Za-z]*c[A-Za-z]*$/.test(w.text))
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

/*
 * In the three readings below a flag the rule does not know means the output is left out, never that
 * the command is of another kind.
 */

/**
 * Where a command of this name stands in the words, behind any wrapper and its flags and assignments;
 * -1 where there is none, or it is only a word of a command that takes words.
 */
function runAt(words: readonly Word[], name: RegExp): number {
  for (const [i, { text }] of words.entries()) {
    if (text.includes('=')) continue
    const base = basename(text)
    if (name.test(base)) return i
    if (ABOUT_WORDS.has(base) && base !== 'find') break
  }
  return -1
}

const XARGS = /^xargs$/
/** Short flags of xargs that take nothing, and those that take a value, joined or as the next word. */
const XARGS_ALONE = '0ortxp'
const XARGS_VALUED = 'adEILnPsJRS'
const XARGS_LONG =
  /^--(?:null|no-run-if-empty|verbose|interactive|exit|open-tty|show-limits|(?:max-args|max-procs|max-lines|max-chars|delimiter|arg-file|eof|process-slot-var)(?:=.*)?)$/

/**
 * The name xargs puts each line in place of, where it is told one; {@link UNKNOWN_FLAG} where its
 * flags are not all known.
 */
function placeholder(words: readonly Word[]): string | null {
  const at = runAt(words, XARGS)
  if (at < 0) return null
  let name: string | null = null
  for (let i = at + 1; i < words.length; i++) {
    const { text } = words[i]
    if (text === '--' || !text.startsWith('-')) break
    if (text.startsWith('--')) {
      const replaced = /^--replace(?:=(.*))?$/.exec(text)
      if (replaced) name = replaced[1] || '{}'
      else if (!XARGS_LONG.test(text)) return UNKNOWN_FLAG
      // A long flag written without `=` takes the next word.
      else if (/^--(?:max-args|max-procs|delimiter|arg-file|max-chars)$/.test(text)) i++
      continue
    }
    for (let j = 1; j < text.length; j++) {
      const flag = text[j]
      const joined = text.slice(j + 1)
      if (XARGS_ALONE.includes(flag)) continue
      if (XARGS_VALUED.includes(flag)) {
        const value = joined || words[++i]?.text || ''
        if (flag === 'I' || flag === 'J') name = value || UNKNOWN_FLAG
      } else if (flag === 'i') name = joined || '{}'
      else if (flag !== 'e' && flag !== 'l') return UNKNOWN_FLAG
      break
    }
  }
  return name
}
const UNKNOWN_FLAG = '\0'

const DIFF = /^(?:color)?diff$/
/** Flags of `diff` that keep it to the two files it is given. */
const DIFF_FLAT =
  /^(?:-[abBcCdeEFiIlLnNpPqstTuUvwWyZ]*\d*|--(?:brief|unified|context|side-by-side|width|color|palette|minimal|new-file|report-identical-files|text|normal|label|show-c-function|show-function-line|strip-trailing-cr|suppress-common-lines|suppress-blank-empty|left-column|expand-tabs|initial-tab|tabsize|speed-large-files|horizon-lines|ed|rcs|paginate|binary|no-dereference|ignore-[a-z-]+)(?:=.*)?)$/

/** A `diff` that may go through folders prints whatever it finds in them. */
function diffsFolders(words: readonly Word[]): boolean {
  const at = runAt(words, DIFF)
  if (at < 0) return false
  const rest = words.slice(at + 1).map((w) => w.text)
  const end = rest.indexOf('--')
  return rest
    .slice(0, end < 0 ? rest.length : end)
    .some((text) => text.length > 1 && text.startsWith('-') && !DIFF_FLAT.test(text))
}

const SCRIPTED = new RegExp(`${SHELLS.source}|${INTERPRETERS.source}`)
/** Names that mean the script is what the shell is fed. */
const STDIN = /^(?:-|\/dev\/stdin|\/dev\/fd\/0|\/proc\/self\/fd\/0)$/
const SHELL_ALONE =
  /^(?:-[abefhiklmnprtuvxBCEHPT]+|--(?:norc|noprofile|posix|login|verbose|restricted|debugger)|--[\w-]+=.*)$/
/** A cluster that ends in `-o` or `-O`, and the long flags that take the next word. */
const SHELL_VALUED = /^(?:[-+][abefhiklmnprtuvxBCEHPT]*[oO]|--(?:rcfile|init-file))$/
/** Code or a module given on the line: `-c`, `-e` and the like, alone or closing a cluster. */
const CODE_GIVEN: [RegExp, RegExp][] = [
  [SHELLS, /^-[A-Za-z]*c[A-Za-z]*$/],
  [/^python/, /^-[bBdEhiIOPqRsSuvVx]*[cm]/],
  [/^(?:node|nodejs|bun|tsx|ts-node)$/, /^(?:-[ep]|-pe|--eval|--print)/],
  [/^(?:perl|ruby)/, /^-[0-9alnpswW]*[eE]/],
  [/^php/, /^-[rBRF]/],
  [/^lua$/, /^-e/]
]
/** Short flags that take no value, known one program at a time: `php -d` and `node -r` take one. */
const INTERPRETER_ALONE: [RegExp, RegExp][] = [
  [/^python/, /^-[bBdEhiIOPqRsSuvVx]+$/],
  [/^(?:perl|ruby)/, /^-[lnpsvw]+$/]
]
/** A long flag that takes no next word. */
const LONG_ALONE = /^--(?:no-warnings|[\w-]+=.*)$/

/**
 * Where a shell or an interpreter takes its script from: what it is fed, or a place that cannot be
 * told; null where there is none, or it names its own script or code.
 */
function scriptFrom(words: readonly Word[]): { shell: boolean } | 'untold' | null {
  const at = runAt(words, SCRIPTED)
  if (at < 0) return null
  const name = basename(words[at].text)
  const shell = SHELLS.test(name)
  const given = CODE_GIVEN.find(([program]) => program.test(name))?.[1]
  const alone = shell ? SHELL_ALONE : INTERPRETER_ALONE.find(([program]) => program.test(name))?.[1]
  for (let i = at + 1; i < words.length; i++) {
    const { text } = words[i]
    if (text === '<<<' || text === '<<') break
    if (text === '<' || text === '>') i++
    else if (/^\d+$/.test(text)) continue
    else if (STDIN.test(text) || (shell && text === '-s')) break
    else if (given?.test(text)) return null
    else if (shell ? SHELL_VALUED.test(text) : false) i++
    else if (alone?.test(text) || (!shell && LONG_ALONE.test(text))) continue
    else if (/^[-+]./.test(text) || name === 'su') return 'untold'
    else return null
  }
  return { shell }
}

/**
 * What is piped or given to a shell or an interpreter is its script. What it prints is judged by
 * what `echo` or `printf` hands it; a script from anywhere else cannot be read.
 */
function fedReason(
  read: { parts: Word[][]; piped: Set<Word[]> },
  depth: number
): WithholdReason | null {
  for (const [i, words] of read.parts.entries()) {
    const given = words.findIndex((w) => w.text === '<<<')
    const file = words.some((w) => w.text === '<')
    if (given < 0 && !file && !read.piped.has(words)) continue
    const from = scriptFrom(words)
    if (from === null) continue
    if (from === 'untold' || (given < 0 && file)) return 'unreadable'
    let script: readonly Word[] = words.slice(given + 1)
    if (given < 0) {
      const source = read.parts[i - 1] ?? []
      if (!/^(?:echo|printf)$/.test(source[0]?.text ?? '')) return 'unreadable'
      script = source.slice(1)
    }
    const code = script.map((w) => w.text).join(' ')
    if (from.shell) {
      if (depth >= MAX_NESTING) return 'unreadable'
      const why = withholdReason(code, depth + 1)
      if (why) return why
    } else if (ENVIRONMENT.test(code)) return 'environment'
  }
  return null
}

// ---- The environment, and settings -------------------------------------------------

/** What code calls the environment. */
const ENVIRONMENT =
  /\bENV\b|\benviron\b|getenv|process\.env|(?:Deno|Bun)\.env|\$_(?:ENV|SERVER)\b|%ENV\b|\$ENV\{/

const AWK = /^[gmn]?awk$/
const AWK_ENVIRONMENT = /\bENVIRON\b/
/** jq's `$ENV` and `env`; `.env` is a field and `env.json` a file. */
const JQ_ENVIRONMENT = /\$ENV\b|(?<![.\w$/-])env(?:\.[A-Z_]\w*)?(?![\w.(/-])/

/** An interpreter whose code, given on the line, reads the environment: one variable or all. */
function readsEnvironment(words: readonly Word[]): boolean {
  const names = namesOf(words)
  const holds = (code: RegExp): boolean => words.some((w) => code.test(w.text))
  return (
    (names.some((name) => INTERPRETERS.test(name)) && holds(ENVIRONMENT)) ||
    (names.some((name) => AWK.test(name)) && holds(AWK_ENVIRONMENT)) ||
    (names.includes('jq') && holds(JQ_ENVIRONMENT))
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
  [/^aws$/, / configure /, / (?:get|list|export-credentials) /],
  [
    /^aws$/,
    / (?:secretsmanager get-secret-value|ssm get-parameters?|sts (?:get-session-token|assume-role)) /
  ],
  [/^gcloud$/, / secrets |print-(?:access|identity)-token/],
  [/^az$/, / (?:keyvault|account get-access-token) /],
  [/^(?:bw|op|pass|sops|ansible-vault|htpasswd|secret-tool|vault|doppler)$/],
  [/^heroku$/, / config(?::\S*)? /],
  [/^supabase$/, / status /],
  [/^redis-cli$/, / config get /i],
  [/^artisan$/, / (?:config:show|tinker)[ :]/],
  [/^composer$/, / config /],
  [/^(?:npm|pnpm|yarn|pip3?)$/, / (?:c|config) /],
  [/^openssl$/, / (?:rand|enc|pkey|rsa) /],
  [/^(?:docker|podman)$/, / inspect /],
  [/^(?:docker|podman)$/, / compose /, / (?:config|convert) /],
  [/^(?:docker|podman)-compose$/, / (?:config|convert) /],
  [/^helm$/, / get values /],
  [/^gpg2?$/, / (?:-[A-Za-z]*d[A-Za-z]*|--decrypt) /],
  [/^git$/, / config /, / (?:-l|--list|list) /],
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
export const READERS: ReadonlySet<string> = new Set(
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

/** What stands before a command's name without being one. */
const KEYWORDS: ReadonlySet<string> = new Set('! { then do else elif if while until'.split(' '))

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
  // What a command named by a variable alone does with its arguments cannot be told.
  const run = words.find((w) => !WRAPPERS.test(w.text) && !KEYWORDS.has(w.text))
  const reader =
    names.some((n) => READERS.has(n)) ||
    names[0] === 'source' ||
    names[0] === '.' ||
    (run !== undefined && run.expands && /^\$\{?[A-Za-z_]\w*\}?$/.test(run.text))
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
        // A glob may mean any file, unless its end says it is code or a document.
        (w.glob && !w.text.startsWith('-') && w.text !== '[' && !SOURCE_PATH.test(w.text))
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

/*
 * A variable is followed only through a command made of nothing but these forms:
 *  - simple commands joined by `;`, `&&`, `||`, `|` or a line break, and comments;
 *  - `for NAME in plain words; do … done`, its body simple commands that set nothing;
 *  - words of plain characters, quotes with nothing expanded in them, `$NAME` and `${NAME}`
 *    (and `$?`, which stays unknown), no glob in the value of a variable;
 *  - the redirections `<`, `>`, `>>`, `>&n` and `&>`;
 *  - a program of {@link PROGRAMS}, or one named by its path.
 * Anything else anywhere in it leaves every variable unknown.
 */
const NAME_AT = String.raw`\$(?:\{[A-Za-z_]\w*\}|[A-Za-z_]\w*(?![\w[{(]|:[A-Za-z&])|\?)`
const PIECES = new RegExp(
  [
    String.raw`(?<blank>(?:[ \t]|\\\n)+)`,
    String.raw`(?<end>&&|\|\||\|(?![|&])|;(?!;)|\n)`,
    String.raw`(?<to>\d?>&\d|&>>?|\d?>>?(?![>&|(])|<(?![<(&>]))`,
    String.raw`(?<plain>[\w./,:@%+=*?~^!#-]+)`,
    String.raw`'(?<single>[^']*)'`,
    String.raw`"(?<double>(?:[^"$\`\\]|\\[^$\`]|\$(?=[\s"])|${NAME_AT})*)"`,
    `(?<name>${NAME_AT})`
  ].join('|'),
  'y'
)
/** Programs that cannot set a variable of the shell that runs them. */
const PROGRAMS: ReadonlySet<string> = new Set(
  (
    'awk aws basename bat batcat bun cargo cat cd chmod chown cmp column comm composer cp curl cut ' +
    'date deno df diff dirname docker du echo egrep env eslint false fgrep file find fold gh git go ' +
    'gpg grep gzip head hexdump jq kubectl less ln ls make md5sum mkdir mktemp more mv mysql nice ' +
    'nl nohup node npm npx od paste php pnpm popd pr prettier printenv ps psql pushd pwd pytest ' +
    'python python3 readlink realpath rev rg rm rmdir rsync rtk seq sed sha256sum sleep sort ' +
    'sqlite3 stat strings sudo tac tail tar tee terraform timeout touch tr tree true tsc uniq ' +
    'unzip uptime vitest wc wget which xargs xxd yarn yq zip'
  ).split(' ')
)
/** A first word of another shape, such as `D+=x`, is no program. */
const PROGRAM = /^[\w./-]+$/
/** The shell gives these a meaning of its own. */
const SHELL_OWN =
  /^(?:_|REPLY|reply|OPTARG|OPTIND|RANDOM|SRANDOM|SECONDS|LINENO|EPOCH\w*|BASH\w*|FUNCNAME|PIPESTATUS|UID|EUID|PPID|HOSTNAME|SHLVL|MATCH|match|argv|status|pipestatus|path|fpath|cdpath|mapfile|options|commands|functions|aliases)$/
/** Folders whose name says nothing of a secret. */
const HARMLESS_FOLDERS = ['HOME', 'PWD', 'OLDPWD', 'TMPDIR']
const A_FOLDER = '/d'
/** The most words one word with loop variables in it is taken to stand for. */
const MOST_VALUES = 64

/** A word as written: its pieces, what it starts with unquoted, and whether it holds a glob. */
interface Written {
  pieces: (string | { name: string })[]
  head: string
  glob: boolean
}

/** A simple command of the plain forms, and what stands after it. */
interface Plain {
  words: Written[]
  end: string
}

/** One piece of a double-quoted text: an escape, a variable, or plain text. */
const QUOTED = /\\[\s\S]|\$\{[A-Za-z_]\w*\}|\$(?:[A-Za-z_]\w*|\?)|[^\\$]+|\$/g

/** A variable where it is written; `$?` is left as text. */
const named = (text: string): Written['pieces'][number] =>
  text === '$?' ? text : { name: text.replace(/[${}]/g, '') }

/** The command as plain simple commands, or null when anything in it is of another form. */
function plainCommands(command: string): Plain[] | null {
  const out: Plain[] = []
  let words: Written[] = []
  let word: Written | null = null
  const here = (): Written => (word ??= { pieces: [], head: '', glob: false })
  const flush = (): void => {
    if (word) words.push(word)
    word = null
  }
  for (let at = 0; at <= command.length;) {
    if (!word && command[at] === '#') {
      const stop = command.indexOf('\n', at)
      at = stop < 0 ? command.length : stop
    }
    PIECES.lastIndex = at
    const found = at < command.length ? PIECES.exec(command)?.groups : { end: '\n' }
    if (!found) return null
    at = at < command.length ? PIECES.lastIndex : at + 1
    if (found.blank !== undefined) flush()
    else if (found.end !== undefined) {
      flush()
      if (words.length) out.push({ words, end: found.end })
      else if (found.end !== '\n' && found.end !== ';') return null
      words = []
    } else if (found.to !== undefined) {
      flush()
      words.push({ pieces: [found.to.includes('<') ? '<' : '>'], head: '', glob: false })
    } else if (found.plain !== undefined) {
      if (!word) here().head = found.plain
      here().pieces.push(found.plain)
      if (/[*?]/.test(found.plain)) here().glob = true
    } else if (found.single !== undefined) here().pieces.push(found.single)
    else if (found.name !== undefined) here().pieces.push(named(found.name))
    else {
      const { pieces } = here()
      for (const [text] of found.double.matchAll(QUOTED)) {
        if (text[0] === '\\') pieces.push('"\\'.includes(text[1]) ? text[1] : text)
        else pieces.push(text.length > 1 && text[0] === '$' ? named(text) : text)
      }
    }
  }
  return out
}

/** What a word stands for, as the shell would read it; itself where that cannot be told. */
function standsFor(word: Written, known: ReadonlyMap<string, readonly string[]>): Word[] {
  let texts = ['']
  const vars: string[] = []
  let expands = false
  for (const piece of word.pieces) {
    let values: readonly string[]
    if (typeof piece === 'string') {
      values = [piece]
      expands ||= piece === '$?'
    } else {
      values = known.get(piece.name) ?? [`$${piece.name}`]
      if (!known.has(piece.name)) vars.push(piece.name)
      expands ||= !known.has(piece.name) || texts.length * values.length > MOST_VALUES
      if (texts.length * values.length > MOST_VALUES) values = ['$_']
    }
    texts = texts.flatMap((head) => values.map((value) => head + value))
  }
  return texts.map((text) => ({ text, expands, vars, glob: word.glob, brace: false }))
}

/** `NAME=` at the start of a word, written bare. */
const assigned = (word: Written | undefined): string | undefined =>
  /^([A-Za-z_]\w*)=/.exec(word?.head ?? '')?.[1]

/**
 * The command's simple commands with the variables it sets itself written in, or null where it holds
 * anything the plain forms do not name, or nothing to write in. A variable is believed where it is
 * set once, to plain text, before the use: at the head of a list, or to the end of that list.
 */
export function withKnownValues(command: string): Word[][] | null {
  const commands = plainCommands(command)
  if (!commands) return null
  const known = new Map<string, readonly string[]>(HARMLESS_FOLDERS.map((n) => [n, [A_FOLDER]]))
  const seen = new Set<string>()
  // Set where an earlier command of the list may have failed: known to the end of that list.
  const passing = new Set<string>()
  let sure = true
  let dead = false
  let loop: string | null = null
  let before = ';'
  let changed = false
  const out: Word[][] = []
  const set = (name: string, values: readonly string[] | null): void => {
    const believed =
      values !== null &&
      !dead &&
      !seen.has(name) &&
      !SHELL_OWN.test(name) &&
      !HARMLESS_FOLDERS.includes(name) &&
      !secretVariable(name) &&
      !holdsSecretName(name)
    if (believed) known.set(name, values)
    else known.delete(name)
    if (believed && !sure) passing.add(name)
    seen.add(name)
  }

  for (const { words, end } of commands) {
    if (before === ';' || before === '\n') [sure, dead] = [true, false]
    if (before !== '&&' && before !== '|') {
      passing.forEach((name) => known.delete(name))
      passing.clear()
      dead ||= before === '||'
    }
    const read = words.flatMap((word) => standsFor(word, known))
    changed ||= words.some((w) => w.pieces.some((p) => typeof p !== 'string' && known.has(p.name)))

    const at = loop !== null && read[0]?.text === 'do' ? 1 : 0
    const first = read[at]?.text
    if (first === 'done') {
      if (loop === null) return null
      known.delete(loop)
      loop = null
    } else if (first === 'for') {
      const [name, keyword] = [words[1]?.head ?? '', words[2]?.head]
      const given = words.slice(3).flatMap((word) => standsFor(word, known))
      if (loop !== null || at || !/^[A-Za-z_]\w*$/.test(name) || keyword !== 'in') return null
      if ((end !== ';' && end !== '\n') || given.some((w) => w.expands || w.glob)) return null
      loop = name
      set(name, given.length && given.length <= MOST_VALUES ? given.map((w) => w.text) : null)
    } else {
      const exported = first === 'export'
      let i = exported ? at + 1 : at
      const sets: [string, Word][] = []
      for (let name = assigned(words[i]); name; name = assigned(words[++i])) {
        sets.push([name, standsFor(words[i], known)[0]])
      }
      if (sets.some(([name, w]) => name === 'IFS' || /[*?[]/.test(w.text))) return null
      if (i === words.length) {
        // Nothing runs: these set the shell's own variables.
        if (sets.length ? loop !== null : exported) return null
        for (const [name, w] of sets) {
          const value = w.text.slice(name.length + 1).replace(/^~(?=\/|$)/, A_FOLDER)
          const plain = !w.expands && !value.includes('$') && before !== '|' && end !== '|'
          set(name, plain ? [value] : null)
        }
      } else {
        const rest = read.slice(i)
        const program = rest[0]
        if (exported || !program || program.expands || !PROGRAM.test(program.text)) return null
        if (!program.text.includes('/') && !PROGRAMS.has(program.text)) return null
        if (innerCommands(rest).length || placeholder(rest) !== null) return null
        sure = false
      }
    }
    out.push(read)
    before = end
  }
  return loop === null && changed ? out : null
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
  const fed = fedReason(read, depth)
  if (fed) return fed
  const known = withKnownValues(command)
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
  for (const words of parts) {
    const filled = placeholder(words)
    if (filled === UNKNOWN_FLAG) return 'unreadable'
    for (const inner of innerCommands(words)) {
      if (depth >= MAX_NESTING) return 'unreadable'
      // Where xargs writes each line, the string holds a name nobody knows.
      const why = withholdReason(filled ? inner.split(filled).join('$_') : inner, depth + 1)
      if (why) return why
    }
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
  if (parts.some(diffsFolders) || parts.some(reads)) return 'unknown-read'
  return parts.some(namesSecret) ? 'secret-name' : null
}

export const withholdsOutput = (command: string): boolean => withholdReason(command) !== null
