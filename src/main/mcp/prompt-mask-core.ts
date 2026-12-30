/**
 * The wide mask, pure (ADR-0001): shapes that `secret-patterns.ts` does not know, mostly because
 * only their context gives them away. {@link maskCapture} runs both, before any cut, on every text
 * Harnu copies out of a transcript or git: into memory, state, the prompt index, an injected block
 * or a consolidation input.
 *
 * It is apart from the shared list on purpose. There a false hit refuses a memory write; here it
 * costs one masked word in a quote, so these rules are far wider. It knows common shapes, not
 * every secret.
 *
 * Each rule masks the value and keeps what names it. No mask is masked again (idempotent), and no
 * rule rescans a long run (linear time).
 */

import { findSecret, redactionMarker, redactSecrets, stripControlChars } from './secret-patterns'

const MASK = redactionMarker('credential')

/**
 * In a URL's user position the mask holds no `:`: the shared list would read `[redacted:…]@` there
 * as a user and a password, and mask it again when the answer passes through it.
 */
const USER_MASK = '[redacted]'

/** A region to mask, `[start, end)`, and what to put there when not {@link MASK}. */
type Span = [start: number, end: number, mask?: string]
/** The regions one rule finds, in order and not overlapping. */
type Rule = (text: string) => Iterable<Span>

/** The tag of a paste: a mask never runs over one, or pasted text would read as typed. */
const PASTE_TAG = /<\/?pasted_content\b/

/**
 * The whole of `value` is a mask, so there is nothing to do. With anything before or after it, the
 * shared list took only a part of the value, and the value is masked whole.
 */
const isMask = (value: string): boolean => /^\[redacted(?::[a-z-]+)?\]$/.test(value)

/** The match of a sticky `re` at `at`. */
function at(re: RegExp, text: string, index: number): RegExpExecArray | null {
  re.lastIndex = index
  return re.exec(text)
}

// ---- A name, then `=` or `:` ---------------------------------------------------

/** Whole parts of a name that say its value is a secret. */
const NAME_PARTS = new Set(
  'pass pwd sshpass apikey appkey accesskey privatekey credential credentials auth senha senhas'.split(
    ' '
  )
)
/** Endings that say it however the name is glued: `PGPASSWORD`, `authtoken`. */
const NAME_ENDINGS = /(?:password|passwords|passwd|passphrase|secret|secrets|token|tokens|apikey)$/
const PAIRS = new Set(['apikey', 'appkey', 'accesskey', 'privatekey'])
/** A last part that says the value describes a secret: `TOKEN_FILE`, `secretName`, `token_type`. */
const ABOUT_A_SECRET = /^(?:limit|length|len|count|size|name|file|path|type|sock)$/
/** Where one part of a name ends: a sign, or a change of case (`apiKey`, `APIToken`). */
const PART = /[_.-]+|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/

function isSecretName(name: string, before: string): boolean {
  const parts = name
    .split(PART)
    .filter(Boolean)
    .map((part) => part.toLowerCase())
  if (parts.length > 1 && ABOUT_A_SECRET.test(parts[parts.length - 1])) return false
  // "API key", written apart.
  if (parts[0] === 'key' && /\b(?:api|app|access|private)[ \t]+$/i.test(before)) return true
  return parts.some(
    (part, i) =>
      NAME_PARTS.has(part) || NAME_ENDINGS.test(part) || PAIRS.has(part + (parts[i + 1] ?? ''))
  )
}

/**
 * A name and what assigns to it. After the name, a closing quote (and a bracket, as in
 * `config['x']`) or the marks of bold; after the sign, bold marks that close before a space.
 */
const ASSIGNMENT =
  /(?<![\p{L}\p{N}_.-])([\p{L}\p{N}_.-]{2,80})(?:(\\?["'`])\]?|\*{1,3})?[ \t]*(=>|:=|=(?![=>])|:(?![:=]))(?:\*{1,3}(?=[ \t]))?[ \t]*/gu
const QUOTE = /\\?["'`]/y
/** The most a quoted value is searched for its closing quote. */
const QUOTED_MAX = 2_000
/** `PWD=/home/x` is a folder. */
const FOLDER_VALUE = /^(?:[/~.]|[A-Za-z]:\\)/

/** The end of the value that opens with `quote` at `from`, or -1 when its line never closes it. */
function closingQuote(text: string, from: number, quote: string): number {
  const window = text.slice(from, from + QUOTED_MAX)
  const newline = window.indexOf('\n')
  const line = newline < 0 ? window : window.slice(0, newline)
  for (let i = line.indexOf(quote); i >= 0; i = line.indexOf(quote, i + 1)) {
    let slashes = 0
    while (line[i - 1 - slashes] === '\\') slashes++
    // `\"` closes a `\"`, and is inside a `"`.
    if (quote.length > 1 || slashes % 2 === 0) return from + i
  }
  return -1
}

/**
 * `DEPLOY_KEY`, an env variable's name: its value is a secret when it looks like one. A public key
 * is not.
 */
const ENV_KEY = /^[A-Z][A-Z0-9_]*_KEY$/
const KEY_VALUE = /^(?=.{8})(?=.*[A-Za-z])(?=.*\d)/
/** A longer value is masked whatever it holds: the scan goes on inside one left, and stays linear. */
const KEY_VALUE_MAX = 200

/** A literal or a type's name, never a secret: `useAuth: false`, `password: string`. */
const NOT_A_SECRET =
  /^(?:true|false|null|undefined|none|nil|string|number|boolean|str|int|bool|unknown|any|never|object|await|new|yield)$/i
/** `$NAME` and `${NAME}` point at a value and hold none. */
const REFERENCE = /^\$(?:\{[A-Za-z_]\w*\}|[A-Z_][A-Z0-9_]*|[a-z_]+)$/
/** Code that reads a secret: an environment accessor, or a call. */
const CODE =
  /^(?:(?:process\.env|import\.meta\.env)(?:\.[A-Za-z_]\w*)+\)*|[A-Za-z_]+(?:\.[A-Za-z_]+)*\(.*\))$/
/** Only a short value is read as code: the scan goes on inside one, and must stay linear. */
const CODE_MAX = 120
/** After `pass`, `auth` or `token`, a plain word or a count that goes on as a sentence. */
const PROSE_NAME = /^(?:pass|auth|token)$/i
const PROSE_WORD = /^(?:\p{L}[\p{L}'’-]*|\d{1,4})[,;.]?$/u
const GOES_ON = /[ \t]+[\p{L}\p{N}]/uy

/** Whether the value at `[start, end)` says of itself, or of its line, that it is no secret. */
function isPlain(
  text: string,
  end: number,
  value: string,
  { name, separator, quoted }: { name: string; separator: string; quoted: boolean }
): boolean {
  const bare = trimEnd(value, ',;')
  if (NOT_A_SECRET.test(core(value)) || REFERENCE.test(bare)) return true
  // `max_tokens=4096` counts; `pass: 12 of 12` and `auth: add the login screen` are sentences.
  if (/tokens$/i.test(name) && /^\d[\d,._]*[km]?$/i.test(core(value))) return true
  if (quoted) return false
  if (bare.length <= CODE_MAX && CODE.test(bare)) return true
  return (
    separator === ':' &&
    PROSE_NAME.test(name) &&
    PROSE_WORD.test(value) &&
    at(GOES_ON, text, end) !== null
  )
}

const assignments: Rule = function* (text) {
  const re = new RegExp(ASSIGNMENT)
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const [whole, name, nameQuote, separator] = m
    // `=>` is an entry of a table only after a quoted name; elsewhere it is an arrow.
    if (separator === '=>' && !nameQuote) continue
    const around = text[m.index - 1]
    // `sig` is a secret only as a query field, where it signs the URL.
    const named =
      isSecretName(name, text.slice(Math.max(0, m.index - 12), m.index)) ||
      (name.toLowerCase() === 'sig' && (around === '?' || around === '&'))
    const envKey = !named && ENV_KEY.test(name) && !name.includes('PUBLIC')
    if (!named && !envKey) continue
    let start = m.index + whole.length
    const quote = at(QUOTE, text, start)?.[0]
    let end = -1
    if (quote) {
      start += quote.length
      end = closingQuote(text, start, quote)
    }
    if (end < 0) {
      // Inside quotes the value ends at the closing one; in a query, at the next field.
      const stop =
        around === '?' || around === '&'
          ? /[^\s&#"'`<>]*/y
          : around === '"' || around === "'" || around === '`'
            ? new RegExp(`(?:(?!${around}|</?pasted_content)\\S)*`, 'y')
            : /(?:(?!<\/?pasted_content)\S)*/y
      end = start + at(stop, text, start)![0].length
    }
    const value = text.slice(start, end)
    // Left as it is, the value is still scanned: a secret may be assigned inside it.
    if (envKey && value.length <= KEY_VALUE_MAX && !KEY_VALUE.test(value)) continue
    if (isPlain(text, end, value, { name, separator, quoted: !!quote })) continue
    re.lastIndex = Math.max(end, re.lastIndex)
    if (!value || isMask(value)) continue
    if (/^(?:OLD)?PWD$/i.test(name) && FOLDER_VALUE.test(value)) continue
    yield [start, end]
  }
}

// ---- `Authorization:` ----------------------------------------------------------

const AUTHORIZATION =
  /(?<!\p{L})(?:proxy-)?authorization(?:\\?["'`]\]?|\*{1,3})?[ \t]*(?:=>|=(?![=>])|:(?![:=]))(?:\*{1,3}(?=[ \t]))?[ \t]*(?:\\?["'`])?/giu
const WORD = /[^\s"'`\\,;<>]+/y
const NEXT_WORD = /[ \t]+([^\s"'`\\,;<>]+)/y
const SCHEME = /^(?:basic|bearer|token|digest|apikey|api-key|oauth|key|jwt|negotiate|ntlm|hmac)$/i
/** Long enough and not a plain word. */
const CREDENTIAL_LIKE = /^(?=.{8})(?=.*(?:\p{N}|[^\p{L}\p{N}'’.-]))/u

const authorization: Rule = function* (text) {
  const re = new RegExp(AUTHORIZATION)
  while (re.exec(text) !== null) {
    let start = re.lastIndex
    let word = at(WORD, text, start)?.[0]
    if (!word) continue
    const next = at(NEXT_WORD, text, start + word.length)
    // Any scheme: the credential is the word after it.
    if (next && (SCHEME.test(word) || CREDENTIAL_LIKE.test(next[1]))) {
      start += word.length + next[0].length - next[1].length
      word = next[1]
    }
    re.lastIndex = start + word.length
    if (!isMask(word)) yield [start, start + word.length]
  }
}

// ---- `Cookie:` and netrc --------------------------------------------------------

const COOKIE = /(?<![\p{L}\p{N}_])(?:set-)?cookie(?:\\?["'`]\]?)?[ \t]*:[ \t]*(?:\\?["'`])?/giu
/** `name=value`, and more of them after a `;`. */
const COOKIE_PAIRS = /[^=;\s"'`\\]{1,256}=[^;\s"'`\\]*(?:;[ \t]*[^=;\s"'`\\]{1,256}=[^;\s"'`\\]*)*/y

const cookies: Rule = function* (text) {
  const re = new RegExp(COOKIE)
  while (re.exec(text) !== null) {
    const start = re.lastIndex
    const pairs = at(COOKIE_PAIRS, text, start)?.[0]
    if (!pairs) continue
    re.lastIndex = start + pairs.length
    yield [start, start + pairs.length]
  }
}

/** `machine <host> login <user> password <value>`, on one line or on several. */
const NETRC =
  /(?<![\p{L}\p{N}_-])(?:machine[ \t\r\n]+\S{1,255}|default)[ \t\r\n]+(?:(?:login|account)[ \t\r\n]+\S{1,255}[ \t\r\n]+){1,2}password[ \t\r\n]+/gu

const netrc: Rule = function* (text) {
  const re = new RegExp(NETRC)
  while (re.exec(text) !== null) {
    const start = re.lastIndex
    const value = at(/(?:(?!<\/?pasted_content)\S)*/y, text, start)![0]
    re.lastIndex = start + value.length
    if (value && !isMask(value)) yield [start, start + value.length]
  }
}

// ---- A URL's user and password -------------------------------------------------

/** One run with no space, quote or bracket: a URL is inside one. */
const RUN = /[^\s"'`<>\\]+/g
/** A token alone as the user, masks and all. Short ones (`git@`) are names. */
// The second form is the shared list's own mask of a mask, which it leaves in this position.
const LONE_USER =
  /(?:\[redacted(?::[a-z-]+)?\]|\[redacted:(?=\[redacted)|[^\s:/?#@"'`<>\\[\]])+(?=@)/y
const LONE_USER_MIN = 8
const USER = /[^\s:/?#@[\]]{0,256}:/y
const PORT = /\d+(?:[/?#]|$)/y
/** A password that is already a mask, then its host: no other `@` before the path. */
const MASKED_PASSWORD = /\[redacted(?::[a-z-]+)?\]@[^@/?#]*(?:[/?#]|$)/y
/** What a path, a query or a fragment starts with: the shared rule stops at them. */
const BEFORE_SIGN = /[^/?#]*/y
/** Between two URLs written together. */
const NEXT_URL = /[,;](?=[a-z][\w+.-]*:\/\/)/gi

/** A run cut into the URLs written together in it, each with where it starts. */
function* urlsOf(run: string): Iterable<[offset: number, url: string]> {
  let start = 0
  let nextAt = run.indexOf('@')
  for (const cut of run.matchAll(NEXT_URL)) {
    // Cut only after an `@`: before one, the `,` may be inside the password.
    if (nextAt < 0 || nextAt > cut.index) continue
    yield [start, run.slice(start, cut.index)]
    start = cut.index + 1
    nextAt = run.indexOf('@', start)
  }
  yield [start, run.slice(start)]
}

/**
 * `https://<token>@host`, and the passwords the shared rule leaves: one that holds a `/`, `?` or
 * `#`, one with no user, and the rest of one it masked in part.
 */
const urlCredentials: Rule = function* (text) {
  for (const run of text.matchAll(RUN)) {
    if (!run[0].includes('://')) continue
    for (const [offset, word] of urlsOf(run[0])) {
      const base = run.index + offset
      const lastAt = word.lastIndexOf('@')
      // Looked for once a URL: a search from each `://` would read it again and again.
      const lastMask = word.lastIndexOf('[redacted')
      for (let i = word.indexOf('://'); i >= 0 && i + 3 < lastAt; i = word.indexOf('://', i + 3)) {
        const lone = at(LONE_USER, word, i + 3)
        if (lone && lone[0].length >= LONE_USER_MIN && !isMask(lone[0])) {
          yield [base + i + 3, base + i + 3 + lone[0].length, USER_MASK]
          continue
        }
        const user = at(USER, word, i + 3)
        if (!user) continue
        const from = i + 3 + user[0].length
        const noUser = user[0] === ':'
        // A number there is a port, and what follows it is not a password: `host:3000/users/@me`.
        if (from >= lastAt || (!noUser && (at(PORT, word, from) || word[from] === '/'))) continue
        if (at(MASKED_PASSWORD, word, from)) continue
        const sign = from + at(BEFORE_SIGN, word, from)![0].length
        if (!noUser && !(lastMask >= from) && sign >= lastAt) continue
        yield [base + from, base + lastAt]
        break
      }
    }
  }
}

// ---- Command lines -------------------------------------------------------------

/**
 * `-u user:password`, `--user`, also among other short flags (`-su`). The user is quoted (spaces
 * inside), bare, or none; the shared list may have masked it. No user starts with `+`, which is
 * `date -u +%H:%M`, or with `)`, which closes `$(id -u)`; a quoted one starts with no space, so a
 * closing quote opens none.
 */
const CURL_USER =
  /(?<!\S)(?:--user|-[A-Za-z]{0,5}u)(?:[ \t=]*(["'])(?![+\- \t])((?:\[redacted:[a-z-]+\]|[^:"'\n[]){0,128})|[ \t=]*((?:\[redacted:[a-z-]+\]|[^\s:"'`=+\-[\]){}/\\])(?:\[redacted:[a-z-]+\]|[^\s:"'`[\]/]){0,127})|[ \t=]+):/g

const curlUser: Rule = function* (text) {
  const re = new RegExp(CURL_USER)
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const [whole, quote, quoted, bare] = m
    const user = quoted ?? bare ?? ''
    const start = m.index + whole.length
    // Quoted, the password runs to the closing quote, spaces and all.
    let end = quote ? closingQuote(text, start, quote) : -1
    if (end < 0) end = start + at(/[^\s"']*/y, text, start)![0].length
    re.lastIndex = Math.max(end, start)
    const password = text.slice(start, end)
    if (!password || isMask(password)) continue
    // `1000:1000` and `$(id -u):$(id -g)` are a user and a group id.
    if (/^\d+$/.test(user) && /^\d+$/.test(password)) continue
    if (user.startsWith('$') && password.startsWith('$')) continue
    yield [start, end]
  }
}

/** A command, and its flag for a password. `repeats`: every such flag of its line is one. */
const PASSWORD_FLAGS: readonly { command: RegExp; flag: RegExp; repeats?: boolean }[] = [
  // Nothing may stand between `-p` and the value here: what follows a space is a database.
  {
    command: /\b(?:mysql(?:dump|admin|import)?|mariadb(?:-dump)?)\b/g,
    flag: /(?<=\s)-p(?=\S)/g,
    repeats: true
  },
  // The first flag after the command is its own; a later `-p` is the port of what it runs.
  // With `-e`, `-f` or `-d` the password comes from elsewhere, and a later `-p` is not its own.
  { command: /\bsshpass(?![ \t]+-[efd])(?=[ \t])/g, flag: /(?<=\s)-p[ \t]*(?=\S)/g },
  { command: /\bredis-cli\b/g, flag: /(?<=\s)-a[ \t]*(?=\S)/g }
]

/** `mysql -p<password>`, `sshpass -p <password>`, `redis-cli -a <password>`. */
const commandPasswords = PASSWORD_FLAGS.map(
  ({ command, flag, repeats }): Rule =>
    function* (text) {
      const commands = new RegExp(command)
      const flags = new RegExp(flag)
      let from = 0
      // A line that ends in `\` goes on: its command's flags may be on the next.
      for (const line of text.split(/(?<!\\\r?)\n/)) {
        commands.lastIndex = 0
        // Both searches only move on, so a line is read once by each.
        while (commands.exec(line) !== null) {
          flags.lastIndex = commands.lastIndex
          let flagged = flags.exec(line) !== null
          // No flag after this command, so none after a later one: stop, or each reads the rest.
          if (!flagged) break
          let read = flags.lastIndex
          while (flagged) {
            let start = flags.lastIndex
            const quote = at(QUOTE, line, start)?.[0]
            let end = -1
            if (quote) {
              start += quote.length
              end = closingQuote(line, start, quote)
            }
            if (end < 0) end = start + at(/\S*/y, line, start)![0].length
            flags.lastIndex = read = Math.max(end, flags.lastIndex)
            const value = line.slice(start, end)
            if (value && !isMask(value)) yield [from + start, from + end]
            flagged = !!repeats && flags.exec(line) !== null
          }
          if (repeats) break
          commands.lastIndex = Math.max(read, commands.lastIndex)
        }
        from += line.length + 1
      }
    }
)

// ---- A value, or a word of the sentence -----------------------------------------

/** A digit, or a sign inside the word: not a plain word, so likely the value itself. */
const NOT_A_WORD = /\p{N}|[^\p{L}\p{N}'’-]/u
const OPENING = '"\'`([{'
const CLOSING = '"\'`)]}.,;:!?…'
const QUOTES = '"\'`'

/**
 * `value` without the characters of `marks` at its end. A walk, not a `[…]+$` pattern: that one
 * starts over at every character of a long run that something else ends.
 */
function trimEnd(value: string, marks: string): string {
  let end = value.length
  while (end > 0 && marks.includes(value[end - 1])) end--
  return value.slice(0, end)
}

/** The word inside the punctuation around it. */
function core(value: string): string {
  let start = 0
  while (start < value.length && OPENING.includes(value[start])) start++
  return trimEnd(value.slice(start), CLOSING)
}

// ---- `--password X` ------------------------------------------------------------

const FLAG = /(?<![\p{L}\p{N}_-])--([\p{L}\p{N}][\p{L}\p{N}_.-]{0,78})[ \t]+/gu
const FLAG_QUOTE = /\\?["']/y
/** Unquoted, these start another flag, a shell variable, a substitution or an operator. */
const NOT_A_VALUE = /^(?:[-$`<>|&;()#]|%\w+%|\\$)/
/** Inside double quotes the shell still reads these; inside single quotes they are the value. */
const EXPANDED = /^(?:\$\(|\$\{|\$[A-Za-z_]\w*$|`|%\w+%$)/

/** A flag whose name says secret, a space, its value. Unquoted, a plain word is a sentence's. */
const flagValues: Rule = function* (text) {
  const re = new RegExp(FLAG)
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    if (!isSecretName(m[1], '')) continue
    let start = re.lastIndex
    const quote = at(FLAG_QUOTE, text, start)?.[0]
    const closing = quote ? closingQuote(text, start + quote.length, quote) : -1
    let value: string
    if (quote && closing >= 0) {
      start += quote.length
      value = text.slice(start, closing)
      re.lastIndex = closing
      if (quote.endsWith('"') && EXPANDED.test(value)) continue
    } else {
      start += quote?.length ?? 0
      const run = at(/(?:(?!<\/?pasted_content)\S)*/y, text, start)![0]
      re.lastIndex = start + run.length
      // A quote at its end closes what the whole command sits in.
      value = trimEnd(run, QUOTES)
      const word = core(value)
      if (NOT_A_VALUE.test(value) || !NOT_A_WORD.test(word) || !/[\p{L}\p{N}]/u.test(word)) continue
    }
    if (value && !isMask(value)) yield [start, start + value.length]
  }
}

// ---- "the password is X" -------------------------------------------------------

const PHRASE =
  /(?<![\p{L}\p{N}_])(?:password|passwd|passphrase|senha)[ \t]+(?:is|é|e)(?:[ \t]*[:=][ \t]*|[ \t]+)/giu
/** A digit or a sign. Between quotes a space is no sign: `"too short"` is a sentence's. */
const NOT_WORDS = /\p{N}|[^\p{L}\p{N}\s'’-]/u
const phrases: Rule = function* (text) {
  let done = 0
  for (const m of text.matchAll(PHRASE)) {
    let from = m.index + m[0].length
    // Inside the quotes of the one before.
    if (from < done) continue
    const quote = at(QUOTE, text, from)?.[0]
    const closing = quote ? closingQuote(text, from + quote.length, quote) : -1
    let value: string
    if (quote && closing >= 0) {
      from += quote.length
      value = text.slice(from, closing)
      if (!NOT_WORDS.test(value)) continue
    } else {
      value = at(/(?:(?!<\/?pasted_content)\S)*/y, text, from)![0]
      if (!NOT_A_WORD.test(core(value))) continue
    }
    if (isMask(value)) continue
    done = from + value.length
    yield [from, done]
  }
}

// ---- A token cut in two --------------------------------------------------------

/** How the tokens of the shared list start. */
const TOKEN_START = new RegExp(
  String.raw`(?<![A-Za-z])(sk-(?:ant-(?:api\d\d-)?|proj-)?|[rs]k_(?:live|test)_|github_pat_|gh[pousr]_|glpat-|npm_|pypi-|xox[baprs]-|AIza|A[KS]IA|eyJ)`,
  'g'
)
const TOKEN_REST = /[A-Za-z0-9_.-]*/y
/** One line break or one space, then what may be the rest of the token. */
const SECOND_HALF = /(\r?\n| )([A-Za-z0-9_.-]+)/y
/** Fewer characters after the start than this is the prefix being talked about. */
const HEAD_MIN = 6

/** A token one line break or one space cut: the two parts joined have a shape of the shared list. */
const splitToken: Rule = function* (text) {
  const re = new RegExp(TOKEN_START)
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const rest = at(TOKEN_REST, text, re.lastIndex)![0]
    const end = m.index + m[0].length + rest.length
    re.lastIndex = end
    const half = at(SECOND_HALF, text, end)
    if (!half || rest.length < HEAD_MIN || !/\d/.test(rest + half[2])) continue
    const head = text.slice(m.index, end)
    if (findSecret(head) || !findSecret(head + half[2])) continue
    yield [m.index, end + half[0].length]
    re.lastIndex = end + half[0].length
  }
}

/** A token long enough to be masked before the cut, whose rest is still there. */
const CUT_AFTER_MASK =
  /(\[redacted:(?:anthropic-key|openai-project-key|openai-key|stripe-key|github-fine-grained-token|github-token|gitlab-token|pypi-token|slack-token|jwt|bearer-token)\](?:\r?\n| ))([A-Za-z0-9_.-]{16,})/g

const restAfterMask: Rule = function* (text) {
  for (const m of text.matchAll(CUT_AFTER_MASK)) {
    const [, mask, rest] = m
    if (!/\d/.test(rest) || !/[A-Za-z]/.test(rest)) continue
    yield [m.index + mask.length, m.index + mask.length + rest.length]
  }
}

// ---------------------------------------------------------------------------------

/** Cut tokens first: another rule could mask one half and leave the other. */
const RULES: readonly Rule[] = [
  splitToken,
  restAfterMask,
  authorization,
  cookies,
  netrc,
  urlCredentials,
  curlUser,
  ...commandPasswords,
  assignments,
  flagValues,
  phrases
]

function apply(text: string, rule: Rule): string {
  let out = ''
  let last = 0
  for (const [start, end, mask = MASK] of rule(text)) {
    const tag = text.slice(start, end).search(PASTE_TAG)
    const to = tag < 0 ? end : start + tag
    if (to <= start) continue
    out += text.slice(last, start) + mask
    last = to
  }
  return last ? out + text.slice(last) : text
}

/** `text` with the values of the shapes above masked. Call it after `sanitizeQuoted`. */
export function maskPrompt(text: string): string {
  return RULES.reduce(apply, text)
}

/**
 * The one mask on every copy: the shared list, then the wide rules. Code that reads a secret stays.
 * It redacts and never refuses, so call it before any cut on whatever is about to be kept.
 */
export function maskCapture(text: string): string {
  return maskPrompt(redactSecrets(stripControlChars(text), { keepCode: true }).text)
}

/**
 * {@link maskCapture} for a reader with rules of its own for invisible characters: `text` as it was
 * when the mask found nothing to hide.
 */
export function maskFound(text: string): string {
  const out = maskCapture(text)
  return out === stripControlChars(text) ? text : out
}
