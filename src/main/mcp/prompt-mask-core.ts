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

import {
  cannotBeSecret,
  credentialDefault,
  findSecret,
  isPlainSetting,
  isSecretName,
  LOOKS_LIKE_KEY,
  PLAIN_MAX,
  redactionMarker,
  redactSecrets,
  STAND_IN,
  stripControlChars,
  trimMarks
} from './secret-patterns'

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
const isMask = (value: string): boolean => has(/^\[redacted(?::[a-z-]+)?\]$/, value)

// ---- One reader ----------------------------------------------------------------

/**
 * Every character a rule of this file looks at is counted here, or by the hand-written scans
 * beside their loops. A test holds the count to the size of the text, and fails on a regex that is
 * run anywhere else.
 */
export const reading = { steps: 0 }

/** The match of a sticky `re` at `index`. */
function at(re: RegExp, text: string, index: number): RegExpExecArray | null {
  re.lastIndex = index
  const found = re.exec(text)
  reading.steps += found ? found[0].length + 1 : 1
  return found
}

/** The next match of `re`: a global one from where it last ended, another from the start. */
function next(re: RegExp, text: string): RegExpExecArray | null {
  const from = re.global ? re.lastIndex : 0
  const found = re.exec(text)
  reading.steps += (found ? found.index + found[0].length : text.length) - from + 1
  return found
}

/** Whether `re`, neither global nor sticky, matches `text`. */
function has(re: RegExp, text: string): boolean {
  reading.steps += text.length + 1
  return re.test(text)
}

/** Every match of the global `re` in `text`. */
function all(re: RegExp, text: string): Iterable<RegExpExecArray> {
  reading.steps += text.length + 1
  return text.matchAll(re)
}

// ---- A name, then `=` or `:` ---------------------------------------------------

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
    if (quote.length > 1 || slashes % 2 === 0) {
      reading.steps += i + 1
      return from + i
    }
  }
  reading.steps += line.length + 1
  return -1
}

/**
 * `DEPLOY_KEY`, `GH_PAT`, `JWT_SIGNING`, an env variable's name: its value is a secret when it looks
 * like one. A public key is not.
 */
const ENV_KEY = /^[A-Z][A-Z0-9_]*_(?:KEY|PAT|SK|SIGNING)$/
/** These also end patterns, sort keys and switches: only a value that looks like a key is one. */
const LOOSE_KEY = /_(?:PAT|SK|SIGNING)$/
/** A connection string: only the password inside it is a secret. */
const DSN_NAME = /^[A-Z][A-Z0-9_]*_DSN$/
/** `user:password@`, in a DSN that is no URL; the URL rule has the others. */
const DSN_USER = /\\?["'`]?[^:\s/@"'`]{1,256}:(?!\/\/)/y
const DSN_PASSWORD = /[^\s@"'`]{1,200}(?=@)/y

function dsnPassword(text: string, from: number): Span | undefined {
  const user = at(DSN_USER, text, from)
  if (!user) return undefined
  const start = from + user[0].length
  const password = at(DSN_PASSWORD, text, start)?.[0]
  return password && !isMask(password) ? [start, start + password.length] : undefined
}
/** `DB_PW`, `PGPASS`: a password's name the shared list does not have. */
const PW_NAME = /^(?:[A-Z][A-Z0-9_]*_PW|PGPASS)$/
/** A format, not a value: `API_TOKEN=%s`. */
const FORMAT = /^%[-+0-9.]{0,4}[a-z](?:\\[nrt]){0,2}$/

const namesSecret = (name: string, before: string): boolean =>
  has(PW_NAME, name) || isSecretName(name, before)
const KEY_VALUE = /^(?=.{8})(?=.*[A-Za-z])(?=.*\d)/
/** A longer value is masked whatever it holds: the scan goes on inside one left, and stays linear. */
const KEY_VALUE_MAX = 200

/** A `_KEY` that names a cache entry or a ticket: `users:list:v2`, `om2tab.theme`, `PROJ-12`. */
const KEY_NAMESPACE =
  /^(?:[a-z][a-z0-9]{0,11}(?:[.:][a-z][A-Za-z0-9_-]{0,23})+|[A-Z]{2,10}-\d{1,6})$/
/** A count, not a secret: `max_tokens=4096`, `"token_expires_in": 3600`. */
const COUNT = /^\d[\d,._]*[km]?$/i
const DECIMAL = /^\d+\.\d+$/
const PASSWORD_NAME = /pass|pwd|pin|senha|_pw$/i
/** A line and column after a file's name: `token.ts:7:15`. */
const SOURCE_FILE =
  /\.(?:[cm]?[jt]sx?|vue|php|py|rb|go|rs|java|kt|swift|cs|cpp|h|md|json|ya?ml|sh|sql|css)$/i
const LINE = /^\d+(?::\d+)*$/
const TERNARY = /\?[ \t]*["'`]$/
/** `'auth:sanctum'`, quoted whole: a driver's name. */
const SELECTOR = /^[a-z]+(?:[,.-][a-z]+)*$/

/** `ENV_NAME`'s kind of name, whose value alone is the secret. */
const isEnvName = (name: string): boolean => has(/^[A-Z][A-Z0-9_]*$/, name)

const assignments: Rule = function* (text) {
  const re = new RegExp(ASSIGNMENT)
  let m: RegExpExecArray | null
  const value = (found: RegExpExecArray): string =>
    at(/[^\s&#"'`<>]{0,200}/y, text, found.index + found[0].length)![0]
  // Up to where, by the stop that read it, an unquoted value holds no digit: a `tokens` inside it,
  // read by the same stop, holds none either. A blank is the widest stop, so it covers the others.
  const noDigit = new Map<string, number>()
  while ((m = next(re, text)) !== null) {
    const [whole, name, nameQuote, separator] = m
    // `=>` is an entry of a table only after a quoted name; elsewhere it is an arrow.
    if (separator === '=>' && !nameQuote) continue
    const around = text[m.index - 1]
    // `sig` is a secret only as a query field, where it signs the URL.
    const named =
      namesSecret(name, text.slice(Math.max(0, m.index - 12), m.index)) ||
      // A query's `sig` signs the URL; its `key` is one when it looks like one.
      ((around === '?' || around === '&') &&
        (name.toLowerCase() === 'sig' || (name === 'key' && has(TOKEN_LIKE, value(m)))))
    const envKey = !named && has(ENV_KEY, name) && !name.includes('PUBLIC')
    if (!named && !envKey) {
      const inside = has(DSN_NAME, name) && dsnPassword(text, m.index + whole.length)
      if (inside) yield inside
      continue
    }
    let start = m.index + whole.length
    const quote = at(QUOTE, text, start)?.[0]
    let end = -1
    if (quote) {
      start += quote.length
      end = closingQuote(text, start, quote)
    }
    const loose = envKey && has(LOOSE_KEY, name)
    // These also end patterns, sort keys and switches: only a value that looks like a key is one.
    if (loose && end >= 0 && !has(LOOKS_LIKE_KEY, text.slice(start, end))) continue
    // `tokens` is a count or a list, not one secret, unless it holds a digit.
    const counted = has(/tokens$/i, name) && !isEnvName(name)
    // What ends an unquoted value: a query's next field, the quote around it, or a blank.
    const bound =
      around === '?' || around === '&'
        ? '&'
        : around === '"' || around === "'" || around === '`'
          ? around
          : ''
    const unquoted = end < 0
    if (unquoted) {
      // A line of `tokens=`, glued, would be read once for each.
      const read = Math.max(noDigit.get('') ?? 0, noDigit.get(bound) ?? 0)
      if (counted && start < read) continue
      // Inside quotes the value ends at the closing one; in a query, at the next field.
      const stop =
        bound === '&'
          ? /[^\s&#"'`<>]*/y
          : bound
            ? new RegExp(`(?:(?!${bound}|</?pasted_content)\\S)*`, 'y')
            : /(?:(?!<\/?pasted_content)\S)*/y
      // A line of such names, glued, would be read once for each: its start says enough.
      if (loose) {
        const head = text.slice(start, start + KEY_VALUE_MAX + 1)
        if (!has(LOOKS_LIKE_KEY, at(stop, head, 0)![0])) continue
      }
      end = start + at(stop, text, start)![0].length
    }
    const found = text.slice(start, end)
    // Left as it is, the value is still scanned: a secret may be assigned inside it.
    if (envKey && found.length <= KEY_VALUE_MAX) {
      if (!has(KEY_VALUE, found) || has(KEY_NAMESPACE, found)) continue
    }
    if (has(FORMAT, trimMarks(found, QUOTE_MARKS))) continue
    const word = found.length <= PLAIN_MAX ? core(found) : ''
    if (separator === ':' && has(SOURCE_FILE, name) && has(LINE, word)) continue
    // One or two digits are a count whatever the name: `pass = 0`, `minPassRate: 70`.
    const short =
      word.length <= 2 || has(DECIMAL, word) || (word.length <= 6 && !has(PASSWORD_NAME, name))
    if (has(COUNT, word) && (short || has(/tokens$/i, name))) continue
    const quotedWhole = around === '"' || around === "'"
    if (name === 'auth' && separator === ':' && quotedWhole && has(SELECTOR, word)) continue
    // `ok ? 'PASS' : 'FAIL'` picks between two words.
    if (separator === ':' && has(TERNARY, text.slice(Math.max(0, m.index - 4), m.index))) continue
    if (counted && !has(/\d/, found)) {
      if (unquoted) noDigit.set(bound, end)
      continue
    }
    if (found.length === 1) continue
    const env = isEnvName(name)
    if (cannotBeSecret(text, start, end, { separator, quoted: !!quote, env, name })) continue
    re.lastIndex = Math.max(end, re.lastIndex)
    if (!found || isMask(found)) continue
    if (has(/^(?:OLD)?PWD$/i, name) && has(FOLDER_VALUE, found)) continue
    // `PGPASS` is often where the password file is.
    if (name === 'PGPASS' && has(/^(?:~|\.{1,2})?\//, found)) continue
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
  while (next(re, text) !== null) {
    let start = re.lastIndex
    let word = at(WORD, text, start)?.[0]
    if (!word) continue
    const next = at(NEXT_WORD, text, start + word.length)
    // Any scheme: the credential is the word after it.
    if (next && (has(SCHEME, word) || has(CREDENTIAL_LIKE, next[1]))) {
      start += word.length + next[0].length - next[1].length
      word = next[1]
    } else if (has(SCHEME, word)) {
      continue
    }
    re.lastIndex = start + word.length
    const end = start + word.length
    const how = { separator: ':', quoted: true, env: false, name: 'authorization' }
    if (cannotBeSecret(text, start, end, how)) continue
    if (!isMask(word)) yield [start, end]
  }
}

/** `<password>` in a usage line, or punctuation and no value at all. */
const isUsage = (value: string): boolean =>
  has(/^(?:<[A-Za-z_ -]*>|[ \t])/, value) || !has(/[\p{L}\p{N}]/u, value)

// ---- `Cookie:` and netrc --------------------------------------------------------

const COOKIE = /(?<![\p{L}\p{N}_])(?:set-)?cookie(?:\\?["'`]\]?)?[ \t]*:[ \t]*(?:\\?["'`])?/giu
/** `name=value`, and more of them after a `;`. */
const COOKIE_PAIRS = /[^=;\s"'`\\]{1,256}=[^;\s"'`\\]*(?:;[ \t]*[^=;\s"'`\\]{1,256}=[^;\s"'`\\]*)*/y

const cookies: Rule = function* (text) {
  const re = new RegExp(COOKIE)
  while (next(re, text) !== null) {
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
  while (next(re, text) !== null) {
    const start = re.lastIndex
    const value = at(/(?:(?!<\/?pasted_content)\S)*/y, text, start)![0]
    re.lastIndex = start + value.length
    if (value && !isMask(value) && !isUsage(value)) yield [start, start + value.length]
  }
}

// ---- A URL's user and password -------------------------------------------------

/** One run with no space, quote or bracket: a URL is inside one. */
const RUN = /[^\s"'`<>\\]+/g
/** A run that is a token and no name. */
const TOKEN_LIKE = /^(?=[A-Za-z0-9_-]{20,}$)(?=.*[A-Za-z])(?=.*\d)/
/** A shorter one mixes both cases and digits, as `app_user_2024` does not. */
const MIXED_TOKEN = /^(?=[A-Za-z0-9_-]{12,}$)(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/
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
  for (const cut of all(NEXT_URL, run)) {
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
  for (const run of all(RUN, text)) {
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
        const userName = user[0].slice(0, -1)
        if (has(TOKEN_LIKE, userName) || has(MIXED_TOKEN, userName))
          yield [base + i + 3, base + from - 1, USER_MASK]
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
  while ((m = next(re, text)) !== null) {
    const [whole, quote, quoted, bare] = m
    const user = quoted ?? bare ?? ''
    let start = m.index + whole.length
    // Quoted whole, or the password alone: it runs to the closing quote, spaces and all.
    const own = quote ? null : at(QUOTE, text, start)?.[0]
    if (own) start += own.length
    const closing = quote ?? own
    let end = closing ? closingQuote(text, start, closing) : -1
    if (end < 0) end = start + at(/[^\s"']*/y, text, start)![0].length
    re.lastIndex = Math.max(end, start)
    const password = text.slice(start, end)
    // `<user:password>` is a usage line.
    if (user.startsWith('<') || isMask(password)) continue
    // `-u <key>:` sends the key as the user.
    if (!password) {
      const from = m.index + whole.lastIndexOf(user)
      if (has(TOKEN_LIKE, user)) yield [from, from + user.length]
      continue
    }
    // `1000:1000` and `$(id -u):$(id -g)` are a user and a group id.
    if (has(/^\d+$/, user) && has(/^\d+$/, password)) continue
    if (user.startsWith('$') && password.startsWith('$')) continue
    yield [start, end]
  }
}

// ---- A password a command takes -------------------------------------------------

/*
 * Two readers. PASSWORD_FLAGS here and the pipe in PLACES are the first mask's rules, for mysql,
 * sshpass, redis-cli, docker login and `--password-stdin`. The reader of TOOLS only adds to them.
 *
 * The closed list: the only values the first mask hid and this one shows, and why.
 *  - Wholly a form that cannot hold a secret, outside single quotes: the shell reads it, so it says
 *    where the password comes from ({@link fromTheShell}).
 *  - The `%s` of a format: the argument after it holds the value ({@link FORMAT}).
 *  - Beside a setting's name, `AUTH_URL`, `AUTH_HEADER`: a value under 16 characters, an address
 *    or a path with no user, or plain words (`isPlainSetting`).
 *  - `--password-stdin <word>`: the flag takes no value, a host or a file follows it.
 *  - The harmless lines of BUG-395, in `tests/capture-mask-commands.test.ts`: a stand-in, a
 *    setting's default, code that reads a value.
 * `tests/capture-mask-old.test.ts` fails on anything else.
 */

/** A variable: `$NAME`, `${NAME}`, the special ones. */
const SIMPLE = String.raw`\$(?:\w+|[@*#?!$]|\{\w+\})`
/** A variable from end to end, with a message, or a default that is empty or a variable again. */
const VARIABLE = new RegExp(
  String.raw`^(?:${SIMPLE}|\$\{\w+(?::?\?[^{}\n]*|:?[-=+](?:${SIMPLE})?)\}|%\w+%)$`
)
/** A `${ }` that writes a value out, when it is no {@link VARIABLE}. */
const HAS_DEFAULT = /^\$\{\w+:?[-=+]/
/** Between backticks: a command and its words, or a program's path. One bare word is neither. */
const RUNS = /^(?=[\w$/(]|(?:\.{1,2}|~)\/)(?:[^`\n]*[ \t]|(?:\$\w+|\.{1,2}|~)?\/)/
/** `echo` or `printf`, and what it is given. */
const ECHOED = /(?<![\w-])(?:echo|printf)[ \t]+([^|;&<>)`\n]*)/g
/** What writes nothing of its own: a flag, a format, a variable. */
const NO_LITERAL = /^(?:-[neE]+|(?:%[-+ #0-9.]{0,8}[a-z]|\\[nrt]|\$\w+|\$\{\w+\})*)$/

/** Whether a command in `code` writes out a word typed there: `$(echo <password>)`. */
function writesLiteral(code: string): boolean {
  for (const [, args] of all(ECHOED, code)) {
    for (const word of args.split(/[ \t]+/)) {
      let bare = trimMarks(word, QUOTE_MARKS)
      while (bare && QUOTE_MARKS.includes(bare[0])) bare = bare.slice(1)
      // What follows is the inner command's.
      if (bare.startsWith('$(')) break
      if (!has(NO_LITERAL, bare)) return true
    }
  }
  return false
}

/** Whether the text between two backticks is a command the password comes from. */
const comesFromCommand = (inside: string): boolean => has(RUNS, inside) && !writesLiteral(inside)

/** Whether the whole of `value` is a form that cannot hold a secret: the shell reads it. */
function fromTheShell(value: string): boolean {
  if (has(VARIABLE, value)) return true
  if (value.startsWith('$(') && value.endsWith(')')) return !writesLiteral(value)
  if (value.length < 2 || !value.startsWith('`') || !value.endsWith('`')) return false
  return comesFromCommand(value.slice(1, -1))
}

/** A CI expression that is only a name: `${{ secrets.TOKEN }}`. */
const CI_REFERENCE = /^\$\{\{[ \t]*[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)+[ \t]*\}\}$/

/**
 * Whether the value at `from` is no password. It vetoes the first mask's rules too, so it may only
 * name forms that cannot hold a secret.
 */
function isNoPassword(from: string, quote: string | undefined, value: string): boolean {
  if (has(FORMAT, value)) return true
  if (quote?.endsWith("'")) return false
  // The close of a stretch of prose is no command either, so what follows it is hidden.
  if (quote?.endsWith('`')) return comesFromCommand(value)
  if (!quote && has(CI_REFERENCE, value)) return true
  return fromTheShell(trimMarks(from, `"'`))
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
  { command: /\bredis-cli\b/g, flag: /(?<=\s)-a[ \t]*(?=\S)/g },
  {
    command: /\bdocker[ \t]+login\b/g,
    flag: /(?<=\s)(?:-p[ \t]*|--password[ \t=]+)(?=[^\s-])/g
  }
]

/** `mysql -p<password>`, `sshpass -p`, `redis-cli -a`, `docker login -p`. */
const commandPasswords = PASSWORD_FLAGS.map(
  ({ command, flag, repeats }): Rule =>
    function* (text) {
      const commands = new RegExp(command)
      const flags = new RegExp(flag)
      let from = 0
      // A line that ends in `\` goes on: its command's flags may be on the next.
      reading.steps += text.length
      for (const line of text.split(/(?<!\\\r?)\n/)) {
        commands.lastIndex = 0
        // Both searches only move on, so a line is read once by each.
        while (next(commands, line) !== null) {
          flags.lastIndex = commands.lastIndex
          let flagged = next(flags, line) !== null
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
            if (end < 0) {
              end = start + at(/\S*/y, line, start)![0].length
              // A quote at its end closes what the whole command sits in.
              while (end > start && QUOTE_MARKS.includes(line[end - 1])) end--
            }
            // A `$( )` or a `${ }` holds blanks and quotes: the value is all of it.
            end = Math.max(end, expansionEnd(line, start))
            flags.lastIndex = read = Math.max(end, flags.lastIndex)
            const value = line.slice(start, end)
            if (value && !isMask(value) && !isUsage(value) && !isNoPassword(value, quote, value))
              yield [from + start, from + end]
            flagged = !!repeats && next(flags, line) !== null
          }
          if (repeats) break
          commands.lastIndex = Math.max(read, commands.lastIndex)
        }
        from += line.length + 1
      }
    }
)

// ---- A command read word by word ------------------------------------------------

/** A word of a command line, or a piece of one, without the quotes around it. */
interface Part {
  from: number
  to: number
  value: string
}

/** One command of a line: its words, the word after its `<<<`, and the command it pipes into. */
interface Command {
  words: Part[]
  here?: Part
  into?: Command
}

const QUOTE_MARKS = '"\'`'
/** More arguments than this is prose that names a command, not the command. */
const ARGS_MAX = 64
/** No person types a longer word: it is not read here, and the rules above still see it. */
const WORD_MAX = 4_000
/** A `$( )` longer than this is read as words. */
const SUBSTITUTION_MAX = 200
/** A string in a substitution in a string: deeper than this is nobody's typing. */
const DEPTH_MAX = 4
const CONTINUATION = /\\\r?\n/y

/** `[from, to)` without its quotes, or the closing quote of the line it stands in. */
function part(text: string, from: number, to: number): Part {
  const quote = at(QUOTE, text, from)?.[0]
  if (quote && from + quote.length <= to) {
    from += quote.length
    if (to - quote.length >= from && text.startsWith(quote, to - quote.length)) to -= quote.length
  }
  while (to > from && QUOTE_MARKS.includes(text[to - 1])) to--
  return { from, to, value: text.slice(from, to) }
}

/** Where the quote at `i` closes on its line and before `end`, or -1. */
function quoteEnd(text: string, i: number, end: number): number {
  const quote = text[i]
  const max = Math.min(end, i + QUOTED_MAX)
  let j = i + 1
  while (j < max && text[j] !== '\n' && text[j] !== quote)
    j += quote !== "'" && text[j] === '\\' ? 2 : 1
  reading.steps += j - i
  return j < max && text[j] === quote ? j : -1
}

/** Where the `$(` or `${` at `i` closes on its line and before `end`, or -1. */
function substitutionEnd(text: string, i: number, end: number): number {
  const max = Math.min(end, i + SUBSTITUTION_MAX)
  let depth = 0
  let j = i + 1
  const [open, shut] = text[i + 1] === '{' ? '{}' : '()'
  for (; j < max && text[j] !== '\n'; j++) {
    if (text[j] === open) depth++
    else if (text[j] === shut && --depth === 0) break
  }
  reading.steps += j - i
  return j < max && text[j] === shut ? j : -1
}

/** Past the `$( )` or `${ }` that starts at `i`, or `i`. */
function expansionEnd(text: string, i: number): number {
  if (text[i] !== '$' || (text[i + 1] !== '(' && text[i + 1] !== '{')) return i
  return substitutionEnd(text, i, text.length) + 1 || i
}

/**
 * Where the word that starts at `start` ends: quotes and `$( )` hold spaces and operators. What
 * they hold is added to `inside`. A `'` after a letter is an apostrophe, but in a flag or a value.
 */
function wordEnd(text: string, start: number, end: number, inside?: [number, number][]): number {
  let i = start
  while (i < end) {
    const c = text[i]
    if (c === '\n' || ' \t\r|;&<>'.includes(c)) break
    reading.steps++
    if (QUOTE_MARKS.includes(c)) {
      const apostrophe =
        c === "'" &&
        has(/\p{L}/u, text[i - 1] ?? '') &&
        text[start] !== '-' &&
        !text.slice(Math.max(start, i - 40), i).includes('=')
      const close = apostrophe ? -1 : quoteEnd(text, i, end)
      if (close >= 0) inside?.push([i + 1, close])
      i = close < 0 ? i + 1 : close + 1
      continue
    }
    if (c === '\\') {
      if (i + 1 >= end || text[i + 1] === '\n' || text[i + 1] === '\r') break
      i += 2
      continue
    }
    if (c === '$' && text[i + 1] === '(') {
      const close = substitutionEnd(text, i, end)
      if (close >= 0) inside?.push([i + 2, close])
      i = close < 0 ? i + 2 : close + 1
      continue
    }
    i++
  }
  return Math.min(i, end)
}

/**
 * The commands of `[from, end)`, then those written inside its strings and substitutions. Each
 * character is read once at each depth.
 */
function commandsOf(text: string, from: number, end: number, depth = 0): Command[] {
  const out: Command[] = []
  const inside: [number, number][] = []
  let words: Part[] = []
  let here: Part | undefined
  let piped: Command | undefined
  const close = (pipes = false): void => {
    if (!words.length && !here) return
    const command: Command = { words, here }
    if (piped) piped.into = command
    piped = pipes ? command : undefined
    out.push(command)
    words = []
    here = undefined
  }
  const word = (i: number): [Part, number] => {
    const to = wordEnd(text, i, end, depth < DEPTH_MAX ? inside : undefined)
    const long = to - i > WORD_MAX
    return [long ? { from: i, to: i, value: '' } : part(text, i, to), to]
  }
  const blanks = (i: number): number => {
    for (;;) {
      CONTINUATION.lastIndex = i
      if (text[i] === ' ' || text[i] === '\t') i++
      else if (at(CONTINUATION, text, i)) i = CONTINUATION.lastIndex
      else return i
    }
  }
  let i = from
  while (i < end) {
    reading.steps++
    const c = text[i]
    CONTINUATION.lastIndex = i
    if (c === ' ' || c === '\t' || c === '\r') i++
    else if (c === '\\' && at(CONTINUATION, text, i)) i = CONTINUATION.lastIndex
    else if (c === '\n' || c === ';') {
      // A pipe at the end of a line goes on in the next.
      close()
      if (c === ';') piped = undefined
      i++
    } else if (c === '|') {
      const or = text[i + 1] === '|'
      close(!or)
      if (or) piped = undefined
      i += or || text[i + 1] === '&' ? 2 : 1
    } else if (c === '&' && text[i + 1] !== '>') {
      close()
      piped = undefined
      i += text[i + 1] === '&' ? 2 : 1
    } else if (text.startsWith('<<<', i)) {
      ;[here, i] = word(blanks(i + 3))
    } else if (c === '<' || c === '>' || c === '&') {
      // A redirect and its file, with the number before it: none of them is an argument.
      if (has(/^\d$/, words[words.length - 1]?.value ?? '') && words[words.length - 1].to === i)
        words.pop()
      while (i < end && '<>&|'.includes(text[i])) i++
      i = wordEnd(text, blanks(i), end)
    } else {
      const [next, to] = word(i)
      if (to > i) words.push(next)
      i = Math.max(to, i + 1)
    }
  }
  close()
  for (const [start, stop] of inside) {
    // Only what holds more than one word can hold a command and its argument.
    if (has(/\s/, text.slice(start, Math.min(stop, start + WORD_MAX))))
      for (const command of commandsOf(text, start, stop, depth + 1)) out.push(command)
  }
  return out
}

/** The tools whose words are read: those of TOOLS, and what can give a password to a command. */
const READ =
  /^(?:mysql(?:dump|admin|import)?|mariadb(?:-dump)?|sshpass|redis-cli|7z[arz]?|zip|unzip|openssl|ldap(?:search|add|modify|delete|whoami|passwd|compare|modrdn|exop)|mongo(?:sh|dump|restore|export|import)?|smbclient|rpcclient|smbget|smbcacls|net|htpasswd|curl|npm|pnpm|yarn|aws|git|printf|echo|sudo|docker|gh)$/
const NAME = /(?:^|[/\\({`])([a-z0-9][a-z0-9-]*)(?:\.exe)?["'`]*$/

/** The tool a word names, by its last part: `zip`, `/usr/bin/zip`, `(zip`. */
function toolName(text: string, word: Part): string | undefined {
  // A string is a name only as the path of a program.
  const quoted = QUOTE_MARKS.includes(text[word.from - 1] ?? ' ')
  if (quoted && has(/\s/, word.value) && !has(/^(?:[A-Za-z]:|[/~.])/, word.value)) return
  const name = next(NAME, word.value.slice(-40))?.[1]
  return name && has(READ, name) ? name : undefined
}

/** The value of each flag `flag` matches: what follows it in its word, or the next word. */
function flagValue(
  text: string,
  args: Part[],
  flag: RegExp,
  { attached = false, every = false } = {}
): (Part | undefined)[] {
  const out: (Part | undefined)[] = []
  for (let i = 0; i < args.length && (every || !out.length); i++) {
    const { from, to, value } = args[i]
    // Each flag is anchored at its start, so no more than what it matched is looked at.
    const found = at(flag, value, 0)?.[0]
    if (found === undefined) continue
    if (value.length > found.length) out.push(part(text, from + found.length, to))
    else if (!attached) out.push(args[i + 1])
  }
  return out
}

/** The arguments that are no flag; `takes` are the flags whose next word is theirs. */
function positionals(args: Part[], takes?: RegExp): Part[] {
  const out: Part[] = []
  for (let i = 0; i < args.length; i++) {
    if (takes && has(takes, args[i].value)) i++
    else if (!args[i].value.startsWith('-')) out.push(args[i])
  }
  return out
}

/** `… set KEY VALUE`: the value, when the key's last part says secret by `secret`. */
function settingValue(
  key: Part | undefined,
  value: Part | undefined,
  secret: (name: string) => boolean
): (Part | undefined)[] {
  const name = key?.value.split(/[.:/]/).pop() ?? ''
  return secret(name) && !has(/^(?:true|false|null|\d{1,3})$/i, value?.value ?? '') ? [value] : []
}

/** A key of `git config` that is a secret's name, not one that only holds the word. */
const GIT_SECRET =
  /^(?:pass|pwd|password|passwd|passphrase|secret|token|apikey|api[-_]key|smtppass|(?:api|auth|access|refresh|oauth|client|private)[-_]?(?:token|secret|key))$/i

/**
 * `printf 'API_TOKEN=%s\n' VALUE`: each argument put where its `%` stands, and the rule for
 * `name=value` asked what it would hide there.
 */
function formatValues([format, ...values]: Part[]): Part[] {
  if (!format?.value.includes('%')) return []
  // `\n` of a format ends a line, it is no part of a value; two blanks keep every place.
  const written = format.value.replace(/\\[nrt]/g, '  ')
  const spots: [from: number, to: number, value: Part][] = []
  let filled = ''
  let last = 0
  let n = 0
  for (const m of all(/%(?:%|[-+ #0-9.]{0,8}[a-z])/g, written)) {
    if (m[0] === '%%') continue
    const value = values[n++]
    if (!value) break
    const shown = value.value.slice(0, 200)
    filled += written.slice(last, m.index)
    spots.push([filled.length, filled.length + shown.length, value])
    filled += shown
    last = m.index + m[0].length
  }
  filled += written.slice(last)
  reading.steps += filled.length
  const out: Part[] = []
  for (const [start] of assignments(filled)) {
    const spot = spots.find(([from, to]) => start >= from && start < to)
    if (spot) out.push(spot[2])
  }
  return out
}

/** A port and where it is published: what `-p` is to `docker run`, after an image's name. */
const PORTS = /^(?:[\d.]{7,15}:)?\d{2,5}:\d{2,5}(?:\/[a-z]{3})?$/

/**
 * The tools that take a password in the command itself: which one, where it stands, and why that
 * place means a password there and nowhere else. `find` gets the words after the tool's name.
 */
const TOOLS: readonly {
  tool: RegExp
  why: string
  find: (text: string, args: Part[]) => (Part | undefined)[]
}[] = [
  // The first four also have rules above: here they add the value on a broken line.
  {
    tool: /^(?:mysql(?:dump|admin|import)?|mariadb(?:-dump)?)$/,
    why: '-p with nothing between; what follows a space is a database',
    find: (text, args) => flagValue(text, args, /^-p(?=.)|^-p$/, { attached: true, every: true })
  },
  {
    // With `-e`, `-f` or `-d` the password comes from elsewhere, and a later `-p` is not its own.
    tool: /^sshpass$/,
    why: '-p is the password; the first one, a later -p is the port of what it runs',
    find: (text, args) => (has(/^-[efd]/, args[0]?.value ?? '') ? [] : flagValue(text, args, /^-p/))
  },
  {
    tool: /^redis-cli$/,
    why: '-a authenticates',
    find: (text, args) => flagValue(text, args, /^-a/)
  },
  {
    tool: /^docker$/,
    why: 'login -p is the password; run -p is a port',
    find: (text, args) =>
      args.some((a) => a.value === 'login')
        ? flagValue(text, args, /^(?:-p|--password(?:=|$))/)
        : []
  },
  {
    tool: /^7z[arz]?$/,
    why: '-p holds the archive password; alone, it asks',
    find: (text, args) => flagValue(text, args, /^-p/, { attached: true })
  },
  {
    tool: /^(?:zip|unzip)$/,
    why: '-P is the archive password',
    find: (text, args) => flagValue(text, args, /^-[A-Za-z]{0,6}P/)
  },
  {
    tool: /^openssl$/,
    why: '-k and -K are the key; -pass pass: writes the password out',
    find: (text, args) => [
      ...flagValue(text, args, /^-[kK]$/),
      ...flagValue(text, args, /^-pass(?:in|out)?$/, { every: true }).map((p) =>
        p?.value.startsWith('pass:') ? part(text, p.from + 5, p.to) : undefined
      )
    ]
  },
  {
    tool: /^ldap[a-z]+$/,
    why: '-w is the bind password; -W asks',
    find: (text, args) => flagValue(text, args, /^-[xvncZM]{0,4}w/)
  },
  {
    tool: /^mongo(?:sh|dump|restore|export|import)?$/,
    why: '-p is the password; --port is written long',
    find: (text, args) =>
      flagValue(text, args, /^(?:-p|--password(?:=|$))/).filter((p) => !has(PORTS, p?.value ?? ''))
  },
  {
    tool: /^(?:smbclient|rpcclient|smbget|smbcacls|net)$/,
    why: '-U user%password',
    find: (text, args) =>
      flagValue(text, args, /^(?:-U|--user(?:=|$))/).map((p) => {
        const sign = p?.value.indexOf('%') ?? -1
        return p && sign >= 0 ? part(text, p.from + sign + 1, p.to) : undefined
      })
  },
  {
    tool: /^net$/,
    why: 'use \\\\server\\share password, before or after /user:; `*` asks',
    find: (_, args) => {
      if (args[0]?.value !== 'use') return []
      const share = args.findIndex((a) => a.value.startsWith('\\\\'))
      if (share < 0) return []
      return [args.slice(share + 1).find((a) => !a.value.startsWith('/') && a.value !== '*')]
    }
  },
  {
    tool: /^htpasswd$/,
    why: '-b takes the password as its last argument, after the file unless -n',
    find: (_, args) => {
      const given = (flag: RegExp): boolean => args.some((a) => has(flag, a.value))
      if (!given(/^-[A-Za-z]*b/)) return []
      return [positionals(args, /^-[Cr]$/)[given(/^-[A-Za-z]*n/) ? 1 : 2]]
    }
  },
  {
    tool: /^curl$/,
    why: '-u user:password',
    find: (text, args) =>
      flagValue(text, args, /^(?:--user(?:=|$)|-[A-Za-z]{0,5}u)/).map((p) => {
        const sign = p?.value.indexOf(':') ?? -1
        return p && sign >= 0 ? part(text, p.from + sign + 1, p.to) : undefined
      })
  },
  {
    tool: /^curl$/,
    why: '-b with name=value is a cookie; without, a file',
    find: (text, args) =>
      flagValue(text, args, /^(?:--cookie(?:=|$)|-[A-Za-z]{0,4}b$)/, { every: true }).filter(
        (p) => has(/^[^=\s]+=(?![$`])[^\s]/, p?.value ?? '') && !p!.value.startsWith('[')
      )
  },
  {
    tool: /^(?:npm|pnpm|yarn)$/,
    why: 'config set writes the key to a file',
    find: (_, args) => {
      const words = positionals(args)
      const set = words.findIndex((w) => w.value === 'set')
      const secret = (name: string): boolean =>
        isSecretName(name, '') || has(/(?:pass|pwd)$/i, name)
      return set < 0 ? [] : settingValue(words[set + 1], words[set + 2], secret)
    }
  },
  {
    tool: /^aws$/,
    why: 'configure set writes these two keys to a file',
    find: (_, args) => {
      const words = positionals(args, /^--(?:profile|region)$/)
      const set = words.findIndex(
        (w, i) => w.value === 'set' && words[i - 1]?.value === 'configure'
      )
      const secret = (name: string): boolean =>
        has(/^aws_(?:secret_access_key|session_token)$/i, name)
      return set < 0 ? [] : settingValue(words[set + 1], words[set + 2], secret)
    }
  },
  {
    tool: /^git$/,
    why: 'config KEY VALUE writes the key to a file',
    find: (_, args) => {
      if (args.some((a) => has(/^(?:--get|--unset|--list$|-l$)/, a.value))) return []
      const words = positionals(args, /^(?:-[Ccf]|--file|--type)$/)
      if (words[0]?.value !== 'config') return []
      const key = words[1]?.value === 'set' ? 2 : 1
      return settingValue(words[key], words[key + 1], (name) => has(GIT_SECRET, name))
    }
  },
  {
    tool: /^printf$/,
    why: 'the format names the secret, an argument holds it',
    find: (_, args) => formatValues(args)
  }
]

/** What a person pipes to answer a question. */
const ANSWER = /^(?:y|yes|n|no|ok|\d{1,3})(?:\\[rn])*$/i
const SHELL = /^(?:sh|bash|zsh|dash|ksh|fish)$/

/** Whether the command these words start reads its input itself: no file, no `-c`. */
function readsItsInput([program = '', ...args]: string[]): boolean {
  const name = program.slice(program.lastIndexOf('/') + 1)
  if (name === 'tee' || name === 'xargs') return true
  if (name === 'cat') return args.every((a) => a.startsWith('-'))
  if (name === 'dd') return !args.some((a) => a.startsWith('if='))
  return has(SHELL, name) && args.every((a) => a.startsWith('-') && !has(/^-[A-Za-z]*c/, a))
}

/**
 * Whether these words say their command reads `value` from its input as a password:
 * `--password-stdin`, `--with-token`, or a `sudo` with `-S` among its own flags. `sudo` takes the
 * first line, so only an answer, and a text on its way to a command that reads it, are none.
 */
function readsPassword(words: string[], value: string): boolean {
  if (words.some((w) => w === '--password-stdin' || w === '--with-token')) return true
  for (let i = 0; i < words.length; i++) {
    if (!has(/(?:^|\/)sudo$/, words[i])) continue
    let flag = false
    let j = i + 1
    for (; words[j]?.startsWith('-'); j++) {
      if (has(/^(?:-[A-Za-z]{0,8}S|--stdin$)/, words[j])) flag = true
      if (has(/^-[pug]$/, words[j])) j++
    }
    if (flag) return !has(ANSWER, value) && !(has(/\s/, value) && readsItsInput(words.slice(j)))
  }
  return false
}

/** What `echo` or `printf`, the word at `from`, writes into a command that reads a password. */
function pipedValue(text: string, tool: string, command: Command, from: number): Part | undefined {
  if (!command.into || (tool !== 'echo' && tool !== 'printf')) return
  const args = command.words.slice(from + 1, from + 1 + ARGS_MAX)
  while (tool === 'echo' && has(/^-[neE]+$/, args[0]?.value ?? '')) args.shift()
  if (tool === 'printf' && args.length > 1 && args[0].value.includes('%')) args.shift()
  if (!args.length) return
  const value = args.length > 1 ? part(text, args[0].from, args[args.length - 1].to) : args[0]
  const words = command.into.words.slice(0, ARGS_MAX).flatMap((w) => w.value.split(/\s+/))
  return value.value.length <= WORD_MAX && readsPassword(words, value.value) ? value : undefined
}

/** Not the value but where it comes from: `$PW`, `$(pass show x)`, a backtick, `%PW%`. */
const COMES_FROM = /^(?:\$[\w({@*#?!]|`|%\w+%)/

/** A `${PW:-x}` or a `$(echo x)` says where the value comes from, and holds it. */
const holdsLiteral = (value: string): boolean =>
  has(HAS_DEFAULT, value) ? !has(VARIABLE, value) : value.startsWith('$(') && writesLiteral(value)

/**
 * A value written out, so neither a flag nor a word that stands for one. A `,` or a closing bracket
 * first is the code around a string.
 */
const isWritten = (value: string): boolean =>
  !has(/^(?:[-,)\]}]|x{3,}$|\{[\w.-]{0,40}\}$)/i, value) &&
  (!has(COMES_FROM, value) || holdsLiteral(value)) &&
  !isMask(value) &&
  !isUsage(value)

/**
 * A password in a command's own text: after a flag of the tool that reads it, at its place among
 * the arguments, or piped into what asks for one. A line is read into words once, and the tools
 * are looked up among them.
 */
const toolPasswords: Rule = function* (text) {
  const found: Part[] = []
  const keep = (value: Part | undefined): void => {
    if (!value) return
    // A command between backticks is where the password comes from.
    const run = text[value.from - 1] === '`' && comesFromCommand(value.value)
    if (!run && isWritten(value.value)) found.push(value)
  }
  for (const command of commandsOf(text, 0, text.length)) {
    // What is asked of a whole command is asked once: each of its words asking again is a line
    // read once for every word.
    let tooled = false
    let echoed = false
    for (let i = 0; i < command.words.length; i++) {
      const tool = toolName(text, command.words[i])
      if (!tool) continue
      tooled = true
      const args = command.words.slice(i + 1, i + 1 + ARGS_MAX)
      reading.steps += args.length + 1
      TOOLS.filter((t) => has(t.tool, tool))
        .flatMap((t) => t.find(text, args))
        .forEach(keep)
      if (echoed || (tool !== 'echo' && tool !== 'printf')) continue
      echoed = true
      keep(pipedValue(text, tool, command, i))
    }
    if (!tooled || !command.here) continue
    const words = command.words.slice(0, ARGS_MAX).map((w) => toolName(text, w) ?? w.value)
    if (readsPassword(words, command.here.value)) keep(command.here)
  }
  let last = 0
  for (const { from, to } of found.sort((a, b) => a.from - b.from)) {
    if (from < last) continue
    last = to
    yield [from, to]
  }
}

// ---- A value, or a word of the sentence -----------------------------------------

/** A digit, or a sign inside the word: not a plain word, so likely the value itself. */
const NOT_A_WORD = /\p{N}|[^\p{L}\p{N}'’-]/u
const OPENING = '"\'`([{'
const CLOSING = '"\'`)]}.,;:!?…'
const QUOTES = '"\'`'

/** The word inside the punctuation around it. */
function core(value: string): string {
  let start = 0
  while (start < value.length && OPENING.includes(value[start])) start++
  return trimMarks(value.slice(start), CLOSING)
}

// ---- `--password X` ------------------------------------------------------------

const FLAG = /(?<![\p{L}\p{N}_-])--([\p{L}\p{N}][\p{L}\p{N}_.-]{0,78})[ \t]+/gu
const FLAG_QUOTE = /\\?["']/y
/** Unquoted, these start another flag, a shell variable, a substitution or an operator. */
const NOT_A_VALUE = /^(?:[-$`<>|&;()#]|%\w+%|\\$)/
const PASSWORD_FLAG = /(?:password|passwd|passphrase)$/i
/** Nothing more on the line, or the next flag. */
const ENDS = /[ \t]*(?:\r?\n|-|$)/y
/** Inside double quotes the shell still reads these; inside single quotes they are the value. */
const EXPANDED = /^(?:\$\(|\$\{|\$[A-Za-z_]\w*$|`|%\w+%$)/

/** A flag whose name says secret, a space, its value. Unquoted, a plain word is a sentence's. */
const flagValues: Rule = function* (text) {
  const re = new RegExp(FLAG)
  let m: RegExpExecArray | null
  while ((m = next(re, text)) !== null) {
    // `--password-stdin` and `--with-token` take no value: what follows is a host or a file.
    if (!isSecretName(m[1], '') || has(/stdin$|^with-token$/i, m[1])) continue
    let start = re.lastIndex
    const quote = at(FLAG_QUOTE, text, start)?.[0]
    const closing = quote ? closingQuote(text, start + quote.length, quote) : -1
    let value: string
    if (quote && closing >= 0) {
      start += quote.length
      value = text.slice(start, closing)
      re.lastIndex = closing
      if (quote.endsWith('"') && has(EXPANDED, value)) continue
    } else {
      start += quote?.length ?? 0
      const run = at(/(?:(?!<\/?pasted_content)\S)*/y, text, start)![0]
      re.lastIndex = start + run.length
      // A quote at its end closes what the whole command sits in.
      value = trimMarks(run, QUOTES)
      const word = core(value)
      if (has(NOT_A_VALUE, value) || !has(/[\p{L}\p{N}]/u, word)) continue
      // Letters only is a value where the command ends; more words make it a sentence.
      const alone =
        has(PASSWORD_FLAG, m[1]) && has(/^\p{L}{6,}$/u, value) && at(ENDS, text, re.lastIndex)
      if (!has(NOT_A_WORD, word) && !alone) continue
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
  for (const m of all(PHRASE, text)) {
    let from = m.index + m[0].length
    // Inside the quotes of the one before.
    if (from < done) continue
    const quote = at(QUOTE, text, from)?.[0]
    const closing = quote ? closingQuote(text, from + quote.length, quote) : -1
    let value: string
    if (quote && closing >= 0) {
      from += quote.length
      value = text.slice(from, closing)
      if (!has(NOT_WORDS, value)) continue
    } else {
      value = at(/(?:(?!<\/?pasted_content)\S)*/y, text, from)![0]
      if (!has(NOT_A_WORD, core(value))) continue
    }
    if (isMask(value)) continue
    done = from + value.length
    yield [from, done]
  }
}

// ---- Values only their place gives away ----------------------------------------

/**
 * What stands right before such a value. A captured name must say secret; with none, the place
 * says it.
 */
const PLACES: readonly RegExp[] = [
  // `env('NAME', 'value')`, PHP's `define`, `os.getenv`.
  /(?<![\p{L}\p{N}_])(?:env|getenv|define|environ\.get)\([ \t]*["']([\p{L}\p{N}_.-]{2,80})["'][ \t]*,[ \t]*(?=["'])/gu,
  // `ENV NAME value` of a Dockerfile.
  /^[ \t]{0,16}ENV[ \t]+([A-Z][A-Z0-9_]{1,79})[ \t]+(?!=)/gm,
  // Kubernetes: `- name: NAME` above its `value:`.
  /(?<![\p{L}\p{N}_])name:[ \t]*["']?([A-Z][A-Z0-9_]{1,79})["']?[ \t]*(?:\r?\n|\\n)[ \t]*value:[ \t]*/gu,
  /\bgh[ \t]+secret[ \t]+set[ \t][^\n]{0,200}?(?<=[ \t])(?:--body|-b)[ \t=]+/g,
  // SQL, with the role's other options between `WITH` and `PASSWORD`.
  /\b(?:WITH(?:[ \t]+(?:(?:UN)?ENCRYPTED|(?:NO)?(?:LOGIN|SUPERUSER|CREATEDB|CREATEROLE|INHERIT|REPLICATION)|CONNECTION[ \t]+LIMIT[ \t]+\d{1,9}|VALID[ \t]+UNTIL[ \t]+'[^'\n]{0,40}')){0,8}[ \t]+PASSWORD|IDENTIFIED[ \t]+BY)[ \t]+(?=')/gi,
  // A value piped into a command that reads it from stdin.
  /\b(?:echo|printf)[ \t]+(?:-[A-Za-z]{1,4}[ \t]+)?(?:["']%s(?:\\n)?["'][ \t]+)?(?=(?:"[^"\n]{1,200}"|'[^'\n]{1,200}'|[^\s|"']{1,200})[ \t]{0,8}\|[^\n|]{0,200}?--(?:password-stdin|with-token))/g,
  // fish: `set -x NAME value`.
  /\bset[ \t]+(?=(?:-[A-Za-z]{1,8}[ \t]+){0,3}(?:-[A-Za-wyz]{0,4}x[A-Za-z]{0,4}|--export)[ \t])(?:--?[A-Za-z]{1,8}[ \t]+){1,4}([A-Za-z_]\w{1,79})[ \t]+(?!-)/gu,
  // A netrc's `password` line with its machine elsewhere.
  /^[ \t]*password[ \t]+(?=\S*[^\p{L}\s,;.:])(?=\S+[ \t\r]*$)/gmu,
  // `<password>value</password>`.
  /<[\w.-]{0,40}?(?:password|passwd|secret|token|api[_-]?key)>(?=[^<\n]{1,200}<\/)/gi
]

const placed = PLACES.map(
  (place): Rule =>
    function* (text) {
      const re = new RegExp(place)
      let m: RegExpExecArray | null
      while ((m = next(re, text)) !== null) {
        const name = m[1]
        const envKey = !!name && has(ENV_KEY, name) && !name.includes('PUBLIC')
        if (name && has(DSN_NAME, name)) {
          const inside = dsnPassword(text, re.lastIndex)
          if (inside) yield inside
          continue
        }
        if (name && !envKey && !namesSecret(name, '')) continue
        let start = re.lastIndex
        const tag = m[0].endsWith('>')
        const quote = tag ? undefined : at(QUOTE, text, start)?.[0]
        let end = -1
        if (quote) {
          start += quote.length
          end = closingQuote(text, start, quote)
        }
        if (end < 0) end = start + at(tag ? /[^<\n]*/y : /[^\s"'`]*/y, text, start)![0].length
        re.lastIndex = Math.max(end, re.lastIndex)
        const value = text.slice(start, end)
        if (!value || isMask(value) || (envKey && !has(KEY_VALUE, value))) continue
        if (envKey && has(LOOSE_KEY, name) && !has(LOOKS_LIKE_KEY, value)) continue
        // A getter's second argument is a written default, where a stand-in word or a setting stays.
        if (
          has(/^(?:get)?env|^environ/, m[0]) &&
          (has(STAND_IN, value) || isPlainSetting(name, value))
        )
          continue
        const how = { separator: '=', quoted: !!quote, env: true, name: name ?? '' }
        if (cannotBeSecret(text, start, end, how)) continue
        yield [start, end]
      }
    }
)

/** `password: |` of YAML: the value is the indented lines under it. */
const BLOCK =
  /^([ \t]{0,32})(?:-[ \t]+)?["']?([\p{L}\p{N}_.-]{2,80})["']?:[ \t]*[|>][+-]?[ \t]*\r?\n/gmu

const blockScalar: Rule = function* (text) {
  const re = new RegExp(BLOCK)
  let m: RegExpExecArray | null
  while ((m = next(re, text)) !== null) {
    if (!isSecretName(m[2], '')) continue
    let from = re.lastIndex
    while (from < text.length) {
      const [line, indent, value] = at(/([ \t]*)([^\r\n]*)\r?\n?/y, text, from)!
      if (value && indent.length <= m[1].length) break
      if (value && !isMask(value)) yield [from + indent.length, from + indent.length + value.length]
      from += line.length
    }
    re.lastIndex = from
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
  while ((m = next(re, text)) !== null) {
    const rest = at(TOKEN_REST, text, re.lastIndex)![0]
    const end = m.index + m[0].length + rest.length
    re.lastIndex = end
    const half = at(SECOND_HALF, text, end)
    if (!half || rest.length < HEAD_MIN || !has(/\d/, rest + half[2])) continue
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
  for (const m of all(CUT_AFTER_MASK, text)) {
    const [, mask, rest] = m
    if (!has(/\d/, rest) || !has(/[A-Za-z]/, rest)) continue
    yield [m.index + mask.length, m.index + mask.length + rest.length]
  }
}

/** The written defaults again: a mask above can move where the expression around one starts. */
const defaultsAfterMask: Rule = function* (text) {
  for (const { start, end } of credentialDefault.find(text)) yield [start, end]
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
  toolPasswords,
  blockScalar,
  ...placed,
  assignments,
  flagValues,
  phrases
]

function apply(text: string, rule: Rule): string {
  let out = ''
  let last = 0
  for (const [start, end, mask = MASK] of rule(text)) {
    const tag = next(PASTE_TAG, text.slice(start, end))?.index ?? -1
    const to = tag < 0 ? end : start + tag
    if (to <= start) continue
    out += text.slice(last, start) + mask
    last = to
  }
  return last ? out + text.slice(last) : text
}

/** `text` with the values of the shapes above masked. Call it after `sanitizeQuoted`. */
export function maskPrompt(text: string): string {
  const out = RULES.reduce(apply, text)
  // Text nothing changed was already asked for its written defaults, by the shared list.
  return out === text ? out : apply(out, defaultsAfterMask)
}

/**
 * The one mask on every copy: the shared list, then the wide rules. Code that reads a secret stays.
 * It redacts and never refuses, so call it before any cut on whatever is about to be kept.
 */
export function maskCapture(text: string): string {
  return maskPrompt(redactSecrets(stripControlChars(text)).text)
}

/**
 * {@link maskCapture} for a reader with rules of its own for invisible characters: `text` as it was
 * when the mask found nothing to hide.
 */
export function maskFound(text: string): string {
  const out = maskCapture(text)
  return out === stripControlChars(text) ? text : out
}
