/**
 * The one list of credential shapes project memory knows (memory S-1b), and the two ways it is
 * used:
 *
 *  - {@link findSecret} — the write path's lint (`memory-core.lintSecrets`). Fail-closed: an entry
 *    with a match is refused, naming the kind and never the value. `memory_append`, the board and
 *    every other writer keep refusing.
 *  - {@link redactSecrets} / {@link sanitizeQuoted} — the session digest's path only. Transcript
 *    text a digest quotes has each match replaced by `[redacted:<kind>]` BEFORE any length cut, so
 *    a session where a token was pasted still gets its digest and a cut can never leave a piece of
 *    a token that no pattern recognizes. Whatever survives is still refused by the write lint.
 *
 * Every marker is chosen so that no pattern matches it: redaction is idempotent and a redacted
 * text passes the lint. A replaced value can uncover one that stood right against it, so the list
 * runs until it finds nothing more: one call hides what two would.
 *
 * Linear time (delta 1, D-1): redaction runs on whole assistant messages in the main process, so
 * no rule may backtrack over a long run more than once. The two rules a regex cannot keep linear
 * (the URL password and the JWT) are small scanners.
 *
 * Anchors (D-2): a token is found after any non-letter (a digit, `_`, punctuation) and after an
 * escaped `\n`, `\t` or `\r` (pasted JSON), and it needs no word boundary after it.
 *
 * Zero-width characters (D-4): U+200B, U+2060 and U+FEFF are removed from quoted text. U+200C to
 * U+200F belong to real text (emoji sequences, Persian, right-to-left scripts) and stay, but a
 * token split by one of them is still found: matching runs on the text without them.
 *
 * Not shared with `transcript-redact.ts` (the `get_session` / terminal scrubber): that one is a
 * disclosure scrubber with its own `<redacted>` marker, home-path aliasing and a broad
 * `KEY=VALUE` rule tuned for env dumps, and its behavior is pinned by the terminal and session
 * verbs. This list is tuned for memory, where a false positive refuses a write.
 *
 * Best-effort, not a security boundary: a credential in a shape not listed here passes through.
 * Pure (ADR-0001): no I/O.
 */

/** A region of the text to replace with a marker, `[start, end)`. */
interface Span {
  start: number
  end: number
}

/** One credential shape. */
interface SecretPattern {
  /** Named in the marker and in a write refusal. Never the value. */
  kind: string
  /** The regions to replace, in order and not overlapping. */
  find(text: string): Generator<Span>
}

/**
 * Where a token may start: after anything but a letter, or right after an escaped `\n`, `\t` or
 * `\r` (whose last character is a letter).
 */
const LEAD = String.raw`(?:(?<![A-Za-z])|(?<=\\[nrt]))`

/**
 * A rule written as a regex. When it has a capture group 1, that group is kept and only the rest
 * of the match is replaced. Every regex here fails within a bounded distance or matches and
 * consumes what it scanned, so `matchAll` stays linear.
 */
function regexPattern(kind: string, source: string, flags = ''): SecretPattern {
  const re = new RegExp(source, flags + 'g')
  return {
    kind,
    *find(text) {
      for (const m of text.matchAll(re)) {
        const keep = typeof m[1] === 'string' ? m[1].length : 0
        yield { start: (m.index ?? 0) + keep, end: (m.index ?? 0) + m[0].length }
      }
    }
  }
}

/**
 * A key that is a word of its own, from its prefix to its last character. The prefixes are looked
 * for first: most text holds none, and a plain search is far cheaper than the shape's.
 */
function vendorKey(kind: string, prefixes: string, shape: string): SecretPattern {
  const key = regexPattern(
    kind,
    String.raw`(?:(?<![A-Za-z0-9_])|(?<=\\[nrt]))(?:${shape})(?![A-Za-z0-9_])`
  )
  const starts = prefixes.split(' ')
  return {
    kind,
    *find(text) {
      if (starts.some((start) => text.includes(start))) yield* key.find(text)
    }
  }
}

/** The characters of a URL scheme. */
const SCHEME_CHAR = /[A-Za-z0-9+.-]/

/**
 * After `://`: the user, a colon, the password up to the LAST `@` before a space, `/`, `?` or `#`.
 * A URL's userinfo holds none of `/?#` (RFC 3986), so `host:443?email=a@b.com` is a port. The
 * password stops at a quote, angle bracket, backtick or backslash too, so `"api":"http://h:3000",
 * "owner":"a@b.com"` is JSON, not a credential.
 */
const URL_CREDENTIALS = /([^\s:/?#@]+:)(?!\[redacted:)([^\s"'`<>\\/?#]+)(?=@)/y

/** A password that is a documentation placeholder, not a secret (D-6). */
const PLACEHOLDER =
  /^(?:password|passwd|pass|pwd|secret|token|<[^<>]*>|\*+|x{3,}|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?)$/i

/**
 * The password of `scheme://user:password@host`; the user and the host stay. Scans each `://`
 * once: the regions after two of them do not overlap (a password holds no `/`), so it is linear.
 */
const urlPassword: SecretPattern = {
  kind: 'url-password',
  *find(text) {
    for (let i = text.indexOf('://'); i !== -1; i = text.indexOf('://', i + 3)) {
      if (i === 0 || !SCHEME_CHAR.test(text[i - 1])) continue
      URL_CREDENTIALS.lastIndex = i + 3
      const m = URL_CREDENTIALS.exec(text)
      // A password equal to its user (`postgres:postgres`, `guest:guest`) is a local default.
      if (!m || PLACEHOLDER.test(m[2]) || m[2] === m[1].slice(0, -1)) continue
      const start = i + 3 + m[1].length
      yield { start, end: start + m[2].length }
    }
  }
}

const JWT_START = new RegExp(LEAD + 'eyJ', 'g')
const JWT_FULL = /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/y
const JWT_SEGMENT = /[A-Za-z0-9_-]*/y

/**
 * `eyJ<header>.<payload>.<signature>`. A start that fails fails for every later `eyJ` inside the
 * same header run too (they share what follows it), so the scan skips past that run: linear.
 */
const jwt: SecretPattern = {
  kind: 'jwt',
  *find(text) {
    JWT_START.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = JWT_START.exec(text)) !== null) {
      const at = m.index
      JWT_FULL.lastIndex = at
      const full = JWT_FULL.exec(text)
      if (full) {
        yield { start: at, end: at + full[0].length }
        JWT_START.lastIndex = at + full[0].length
        continue
      }
      JWT_SEGMENT.lastIndex = at + 3
      JWT_SEGMENT.exec(text)
      JWT_START.lastIndex = Math.max(JWT_SEGMENT.lastIndex, at + 1)
    }
  }
}

// ---- Whether a value can be a secret --------------------------------------------

/** A value longer than this is not read for what it is: a name that says secret points at it. */
export const PLAIN_MAX = 200

/** Literals, type names and the words that stand for a secret: `useAuth: false`, `token: string`. */
const NOT_A_SECRET =
  /^(?:true|false|null|undefined|none|nil|yes|no|on|off|string|number|boolean|str|int|bool|unknown|any|never|object|await|new|yield|readonly|inherit|required|optional|passwords?|passwd|secrets?|tokens?|changeme|redacted)$/i
/** `your-api-key-here`, `<key>`, `xxxx`, `:apiKey`. */
const PLACEHOLDER_VALUE =
  /^(?:your[-_].*|.*[-_]here|<[^<>]*>(?:\|<[^<>]*>){0,8}|<[A-Za-z_-]*|x{3,}|\*{3,}|(?:[A-Za-z]{1,8}[_-])?(?:…|\.{3})|:[A-Za-z_]\w*)$/i
/** A CSS variable or a flag: `--surface`. */
const FLAG_NAME = /^--[a-z][a-z0-9-]*$/
/**
 * Unquoted code: a regex literal, `!name`, `++name`, the `_name` a destructuring drops, a tagged
 * template.
 */
const EXPRESSION = /^(?:\/(?:\^|\[|\(|\\)|(?:!|\+\+|_)[A-Za-z]+$|[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*`)/
/** A number with more of a structure after it: `77,after:16},`. */
const COUNTED = /^\d{1,6}[,}\])]/
/** Code in Markdown's backticks: words and no digit. */
const BACKTICKED =
  /^(?:--.*|[^\d]{1,3}|[A-Za-z]+(?:(?:[-._/ ]|: ?)[A-Za-z]+)*|[\w.-]+\.(?:log|json|md|ts|js|ya?ml|txt))$/
/** `$NAME`, `${a.b}`, `${{ x }}`, `$(cmd)`, `%NAME%`: they point at a value and hold none. */
const REFERENCE = /^(?:\$(?:\{[A-Za-z_][\w.]*\}|[A-Z_][A-Z0-9_]*|[a-z_]+)$|\$\{\{|\$\(|%\w+%$)/
/** A validation rule: `required|min:8|confirmed`. */
const VALIDATION = /^[a-z_]+(?::[\w,]+)?(?:\|[a-z_]+(?::[\w,]+)?)+$/
/** An environment accessor: `process.env.X`, `import.meta.env.X`. */
const ENV_ACCESSOR = /^(?:process\.env|import\.meta\.env)(?:\.[A-Za-z_]\w*)+\)*$/
/** Names joined as code joins them: `user.password`, `os.environ["X"]`, `$request->key`. */
const CHAIN = /^!?\$?[A-Za-z_]\w*(?:(?:\?\.|\.|->|::)\$?[A-Za-z_]\w*|\[[^[\]]*\]|\(\))+!?$/
/** A call, also one a space cut short: `getToken()`, `env('X',`, `Hash::make($x`. */
const CALL =
  /^!?\$?[A-Za-z_]\w*(?:(?:\?\.|\.|->|::)\$?[A-Za-z_]\w*)*(?:\?\.)?\((?:$|[()"'`$[{]|\d+(?:[,)]|$)|[A-Za-z_]+$|[A-Za-z_]\w*(?:[.,)([]|->|::))/
/** `Record<string,`, `computed<Split>(`, `string[]`. */
const TYPE = /^(?:[A-Z][A-Za-z]*<|[A-Za-z_]\w*<[A-Z]|[A-Za-z_]\w*(?:\[\])+)/
/** The start of a list, an object or a bracketed expression: `['required',`, `{`, `+(a.`. */
const STRUCTURE = /^[+!~-]?[[{(](?:["'`[\]{}()]|\.{3}|[A-Za-z_]\w*[\]}),:.]|[A-Za-z_]*$)/
/** A file or folder path: `/etc/app/pw`, `~/.ssh/key`. */
const PATH = /^(?:\.{1,2}|~)?\/[\w.@-]*(?:\/[\w.@-]*)+$/
/** Where one word of an identifier ends. */
const WORD_END = /_|(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/
/** What tells a sentence in quotes from a passphrase: `'Enter it.'`, `"{n} cache reads"`. */
const SENTENCE_LIKE = /^(?:\p{Lu}|an? |the )|[.!?…]$|\{\w*\}|^(?:\S+ +){4}/u
/** A translation's key: `auth.password.label`. */
const TEXT_KEY = /^(?:[a-z][A-Za-z]*\.)+(?:label|title|hint|placeholder|message|error|help)s?$/
/** A name whose value is a text or a place about a secret: `passwordHint`, `resetPasswordRoute`. */
const ABOUT_TEXT = /(?:Label|Hint|Placeholder|Title|Message|Route|Grant)$|[_-](?:label|hint|route)$/
/** A label: one capitalised word, `"Tokens"`. */
const LABEL = /^\p{Lu}\p{Ll}+$/u
/** More words after the value, on its line. */
const GOES_ON = /[`'")\]*]{0,4}[ \t]{1,8}(?:=[ \t]{0,4})?["'`(<\\${]{0,5}[\p{L}\p{N}]/uy
/** `name = value`, written with spaces, as code and prose are and an env file is not. */
const SPACED = /[ \t](?:=|:=)[ \t]{1,8}$/
/** A file's path: `src/styles/theme.css`. */
const FILE_PATH = /^[a-z][\w.-]*(?:\/[\w.@-]+)+\.[a-z]{1,5}(?= |$)/
/** `name: Type = …`. */
const ANNOTATED = /[ \t]{1,8}=(?![=>])/y
/** A value the structure around it closes: `NAME: OTHER_NAME })`. */
const CLOSED = /[ \t]{0,8}[,})\]]/y
/** What follows a ternary's condition, also on the next line. */
const TERNARY_MARK = /[ \t\r\n]{1,16}\?(?=[ \t\r\n]|$)/y
/** A word that is no word. */
const MIXED_WORD = /^(?=.{8})(?=.*\p{L})(?=.*\p{N})/u
/** What a value in a sentence must be to still be the secret: not a word. */
const MIXED = /^(?=.{8})(?=.*\p{L})(?=.*\p{N})|^(?=.{6})(?=.*[^\p{L}\p{N}_.'’/:()-])/u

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
const ABOUT_A_SECRET = /^(?:limit|length|len|count|size|name|file|path|type|sock|max|min|ms|rate)$/
/** Where one part of a name ends: a sign, or a change of case (`apiKey`, `APIToken`). */
const PART = /[_.-]+|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/

/** Whether a name says its value is a secret. `before`: what stands just before the name. */
export function isSecretName(name: string, before: string): boolean {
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

/** `passwordSchema`, `user_token`, `API_KEY`: words joined, no digit. */
function isIdentifier(value: string): boolean {
  const words = value.split(WORD_END)
  return words.length > 1 && words.every((w) => /^(?:[a-z]{2,}|[A-Z][a-z]{2,}|[A-Z]{2,})$/.test(w))
}

/** `value` without the characters of `marks` at its end: a walk, linear on any run. */
export function trimMarks(value: string, marks: string): string {
  let end = value.length
  while (end > 0 && marks.includes(value[end - 1])) end--
  return value.slice(0, end)
}

/** A name that asks for a password. */
const PASSWORD_KEY = /pass|pwd|senha/i

/**
 * A quoted value after a password's name that reads as a label or as a file's path and is the
 * password: one long word that is not the name's own words, or slashes and dots around both cases
 * and a digit.
 */
function isPasswordLiteral(value: string, name: string): boolean {
  if (!PASSWORD_KEY.test(name) || /\s/.test(value)) return false
  if (/[./]/.test(value)) return /^(?=.*\p{Ll})(?=.*\p{Lu})(?=.*\p{N})/u.test(value)
  if (!/^\p{L}{12,}$/u.test(value)) return false
  let rest = value.toLowerCase()
  for (const word of name.split(PART))
    if (word.length > 1) rest = rest.split(word.toLowerCase()).join('')
  return rest !== ''
}

/** Where the value stands: what assigns it, and what its line says around it. */
export interface Assigned {
  /** `=`, `:`, `:=` or `=>`. */
  separator: string
  /** Between quotes: a literal, so never code. */
  quoted: boolean
  /** After an upper-case env name (`DB_PASSWORD`), where a lone value is the secret. */
  env: boolean
  /** What names the value. */
  name: string
}

/**
 * Whether the value at `[start, end)`, which a name that says secret points at, can not be one:
 * code, a type, a path, a placeholder, or a word of a sentence. The write lint and the capture mask
 * both ask it, so a page the mask made is never refused. A long value is not asked about.
 */
export function cannotBeSecret(
  text: string,
  start: number,
  end: number,
  { separator, quoted, env, name }: Assigned
): boolean {
  if (end - start > PLAIN_MAX) return false
  const value = text.slice(start, end)
  const listed = /[,;]$/.test(value)
  const bare = trimMarks(value, ',;.')
  if (!/[\p{L}\p{N}]/u.test(bare)) return true
  // What follows a mask is the rest of a value the list took only in part.
  if (bare.startsWith('[redacted')) return false
  const word = trimMarks(bare.replace(/^["'`([{]{1,4}/, ''), `"'\`)]}!?:`)
  if (NOT_A_SECRET.test(word) || VALIDATION.test(word) || FLAG_NAME.test(bare)) return true
  if (PLACEHOLDER_VALUE.test(bare) || PLACEHOLDER_VALUE.test(word) || COUNTED.test(bare))
    return true
  // A template that holds no digit of its own: `session:${id}`.
  if (REFERENCE.test(bare) || (bare.includes('${') && !/\d/.test(bare.replace(/\$\{[^}]*\}/g, ''))))
    return true
  // Backticks are code in Markdown and in a template, so what is in them is read as code is.
  const backticked = quoted && text[start - 1] === '`'
  if (backticked && BACKTICKED.test(value)) return true
  if (quoted && !backticked) {
    if (!env && TEXT_KEY.test(value)) return true
    // A path, or words with no digit, in such a name.
    if (ABOUT_TEXT.test(name) && (value.includes('/') || !/\d/.test(value))) return true
    if (env || isPasswordLiteral(value, name)) return false
    if (FILE_PATH.test(value)) return true
    // A sentence or a label: no word of it mixes letters and digits as a password does.
    if (value.split(' ').some((part) => MIXED_WORD.test(part))) return false
    return LABEL.test(value) || (/\p{L}[^ ]* +[^ ]/u.test(value) && SENTENCE_LIKE.test(value))
  }
  // The condition of a ternary: `token = isCi ? …`.
  TERNARY_MARK.lastIndex = end
  if (/^\p{L}+$/u.test(bare) && TERNARY_MARK.test(text)) return true
  if (ENV_ACCESSOR.test(bare) || CALL.test(bare) || TYPE.test(bare) || EXPRESSION.test(bare))
    return true
  if (STRUCTURE.test(bare) || PATH.test(bare)) return true
  // A dotted path with a digit is not surely code: `a1.b2.c3` has a secret's shape.
  if (CHAIN.test(bare) && (!/\d/.test(bare) || /->|::|\[|\(/.test(bare))) return true
  CLOSED.lastIndex = end
  const closed = separator === ':' && CLOSED.test(text)
  if ((!env || listed || closed) && isIdentifier(bare)) return true
  if (!env && closed && /^[a-z]+$/.test(bare)) return true
  ANNOTATED.lastIndex = end
  if (separator === ':' && /^[A-Z][A-Za-z]*$/.test(bare) && ANNOTATED.test(text)) return true
  // After `=` only a plain word written with spaces can be a sentence's.
  if (separator !== ':') {
    if (env || !/^\p{Ll}+$/u.test(bare) || !SPACED.test(text.slice(Math.max(0, start - 12), start)))
      return false
  }
  GOES_ON.lastIndex = end
  if (GOES_ON.test(text) && !MIXED.test(bare)) return true
  // `auth: fix`, `contains_secret: card`.
  return !env && /^\p{Ll}{1,5}$/u.test(bare)
}

const CREDENTIAL_ASSIGNMENT = new RegExp(
  '(' +
    LEAD +
    String.raw`(?:password|passwd|secret|api[_-]?key|access[_-]?token|client[_-]?secret|private[_-]?key)\b\s*[:=]\s*(["']?))([A-Za-z0-9/+_=.-]{12,})`,
  'gi'
)

/** The env name, or what is left of one, that ends where the keyword starts. */
const NAME_BEFORE = /[A-Za-z0-9_]{0,60}$/
/** The rest of an unquoted value, as far as it is read to tell code from a secret. */
const RUN_AT = new RegExp(String.raw`\S{0,${PLAIN_MAX + 1}}`, 'y')

/**
 * `password: <12+ characters>` and its kin; the keyword and the separator stay. A value that cannot
 * be a secret is skipped ({@link cannotBeSecret}: code, a type, a path, a sentence's word), and the
 * scan resumes inside it (delta 2, D-9). Linear: one regex pass plus bounded checks on each value.
 */
const credentialAssignment: SecretPattern = {
  kind: 'credential-assignment',
  *find(text) {
    const re = new RegExp(CREDENTIAL_ASSIGNMENT.source, CREDENTIAL_ASSIGNMENT.flags)
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      const at = m.index
      const valueAt = at + m[1].length
      const quoted = m[2] !== ''
      let end = at + m[0].length
      // A `(` or `<` after the value: the whole run says what it is.
      if (!quoted && (text[end] === '(' || text[end] === '<')) {
        RUN_AT.lastIndex = valueAt
        end = valueAt + RUN_AT.exec(text)![0].length
      }
      const name = NAME_BEFORE.exec(text.slice(Math.max(0, at - 60), at))![0] + m[1]
      const separator = m[1].includes('=') ? '=' : ':'
      const env = /^[A-Z][A-Z0-9_]*[=:]/.test(name)
      const key = /^[\w-]*/.exec(name)![0]
      if (cannotBeSecret(text, valueAt, end, { separator, quoted, env, name: key })) {
        // The skipped value can hold a keyword of its own (`config.password = "…"`): the scan goes
        // on from its start, not past it. It holds no space, `:` or `=`, so a match found inside it
        // takes its value from after it: each is scanned at most twice, which stays linear.
        re.lastIndex = valueAt
        continue
      }
      yield { start: valueAt, end: at + m[0].length }
    }
  }
}

// ---- A default written beside code that reads a secret --------------------------

/**
 * What stands before a written default: `??`, `?:`, `||`, `or`, a ternary's `:`, a getter's `,` or
 * `, default=`. Then the quote that opens the literal, on the same line or the next.
 */
// No look-around here: the engine then skips to the next candidate on long text.
const DEFAULT_AT =
  /(\?\?|\?:|\|\||or|,[ \t\r\n]{0,20}default[ \t]{0,2}=|[:,])[ \t]{0,4}(?:\r?\n[ \t]{0,32})?(["'`])/g
/** The shell's `${NAME:-value}`. */
const SHELL_DEFAULT = /\$\{([A-Za-z_]\w{0,79}):?[-=](["']?)/g
const LITERAL = /[^"'`\n]{0,200}/y
const SHELL_LITERAL = /[^}"'`\n]{0,200}/y
/** As far back as the expression before a default is read. */
const LOOKBACK = 200
/**
 * No name in reach says secret without one of these: asked first, so most text costs nothing. A
 * `key` alone is no secret's name.
 */
const SECRET_HINT =
  /pass|pwd|secret|token|auth|credential|senha|(?:api|app|access|private|get|read|load|fetch|lookup|resolve)\w{0,40}?[_.-]?key/i
/** Words a developer writes where the real value comes from somewhere else. */
export const STAND_IN =
  /^(?:test|testing|dev|development|local|localhost|example|sample|demo|dummy|fake|default|none|empty|root|admin|guest|placeholder|change[-_]?me|changeit)$/i
/** A URL or a path. A password in a URL is the URL rule's. */
const ADDRESS = /^(?:[a-z][\w+.-]{0,20}:\/\/|\.{0,2}\/|~\/)/i
/** A name, with the chain it stands at the end of. */
const CHAINED = /[A-Za-z_$][\w$]*(?:(?:\?\.|\.|->|::)\$?[A-Za-z_]\w*)*/g
/** `isSecret`, `showToken`: a yes or no about a secret, not one. */
const PREDICATE = /^(?:is|has|show|hide|should|needs?|use|can|require)(?=[A-Z_])/
/** A last part that names a setting of a login, not its secret: `AUTH_GUARD`, `tokenAlgorithm`. */
const SETTING =
  /^(?:guard|expiry|expires|expiration|ttl|algorithm|alg|cookie|scope|scopes|mode|driver|provider|prefix|header|url|uri)$/i
/** The call that ends here. */
const CALLEE = /[A-Za-z_$][\w$]*(?:(?:\.|->|::)[A-Za-z_]\w*)*$/
/** A call that takes a default for what it reads. */
const PLAIN_GETTER = /^(?:env|getenv|getEnv|get|fetch|config)$/
/** A call named for the secret it reads: `readKey`, `secret`. */
const NAMED_GETTER =
  /^(?:(?:get|read|load|fetch|lookup|resolve)\w*(?:key|secret|token|password|passwd|credential)\w*|(?:api_?key|secret|token|password)s?)$/i
/** What the call reads: its first argument. */
const FIRST_ARGUMENT = /^[ \t\r\n]{0,40}["']([^"'\n]{1,80})["']/
/** The name a call's answer is assigned to. */
const ASSIGNED_TO = /([A-Za-z_$][\w$]*)["'\]]{0,2}[ \t]*(?:=>|:=|=|:)[ \t]*$/

/** Whether a literal written as a default is a value, not a stand-in for one. */
function isWrittenSecret(value: string): boolean {
  if (value.length < 4 || /\s/.test(value) || VALIDATION.test(value)) return false
  if (value.includes('${') || value.includes('[redacted') || /^\$\w+$/.test(value)) return false
  if (NOT_A_SECRET.test(value) || STAND_IN.test(value) || PLACEHOLDER_VALUE.test(value))
    return false
  if (REFERENCE.test(value) || ADDRESS.test(value) || /^[\d.,_:+-]+$/.test(value)) return false
  // Letters alone: a mode, or the name of a key, unless it is long.
  return !/^[\p{L}_.-]+$/u.test(value) || (value.length >= 12 && !isSecretName(value, ''))
}

/** What a value must be where its name alone does not say a secret is written. */
export const LOOKS_LIKE_KEY = /^(?=[^\s/#=]{16,}$)(?=.*\p{L})(?=.*\p{N})/u

/** A host, a URL or a path, with no user before the host. */
const PLAIN_ADDRESS =
  /^(?:[a-z][a-z0-9+.-]{0,20}:\/\/[^\s@/?#]*(?:[/?#]\S*)?|(?:localhost|(?:[a-z0-9-]{1,63}\.)+[a-z]{2,24})(?::\d{1,5})?(?:\/\S*)?|(?:\$\w+|\.{1,2}|~)?\/[\w./{}:@%-]*(?:\?\S*)?|[a-z][a-z0-9_-]*(?:\/[a-z0-9_{}:-]+)+\/?)$/
/** Words and what separates them: a scope, a header's name, a label. */
const PLAIN_WORDS =
  /^(?:[A-Z]+|[A-Z]?[a-z]+(?:[A-Z][a-z]{2,})*)(?:[ _.:,-]+(?:[A-Z]+|[A-Z]?[a-z]+(?:[A-Z][a-z]{2,})*))*$/

/**
 * A setting of a login, `AUTH_HEADER`, beside a value that is no secret by its look: a short one,
 * an address or plain words.
 */
export function isPlainSetting(name: string, value: string): boolean {
  if (!SETTING.test(name.split(PART).pop()!)) return false
  return value.length < 16 || PLAIN_ADDRESS.test(value) || PLAIN_WORDS.test(value)
}

/** Whether a name says `value`, written as its default, is a secret. */
function holdsSecret(name: string, value: string): boolean {
  if (PREDICATE.test(name) || !isSecretName(name, '')) return false
  return !isPlainSetting(name, value)
}

/** Whether a name in `code` says secret: the last part of each chain. */
function readsSecret(code: string, value: string): boolean {
  for (const [chain] of code.matchAll(CHAINED)) {
    const last = chain
      .split(/\?\.|\.|->|::/)
      .pop()!
      .replace('$', '')
    if (holdsSecret(last, value)) return true
  }
  return false
}

/** A line that starts, or ends, as one half of an expression does. */
const GOES_ON_FROM = /[ \t]{0,32}(?:[+-][ \t]{0,32})?(?:\|\||\?\?|\?|:|or\b)/y
const GOES_ON_TO = /(?:\|\||\?\?|\?|=|\(|\bor)[ \t\r]*$/

/** Whether the line break at `i` is inside one expression. */
function continues(text: string, i: number): boolean {
  GOES_ON_FROM.lastIndex = i + 1
  return GOES_ON_FROM.test(text) || GOES_ON_TO.test(text.slice(Math.max(0, i - 8), i))
}

/** Where the expression that ends at `at` starts: after a `;`, or a `,` or `{` outside it. */
function expressionStart(text: string, at: number): number {
  let depth = 0
  let i = at - 1
  for (; i >= 0 && i >= at - LOOKBACK; i--) {
    const c = text[i]
    if (c === ';' || (c === '\n' && !continues(text, i))) break
    if (c === ')' || c === ']' || c === '}') depth++
    else if (c === '(' || c === '[' || c === '{') {
      if (depth > 0) depth--
      else if (c === '{') break
    } else if (c === ',' && depth === 0) break
  }
  return i + 1
}

/** The `(` of the call whose argument list holds `at`, or -1. */
function callOpen(text: string, at: number): number {
  let depth = 0
  for (let i = at - 1; i >= 0 && i >= at - LOOKBACK; i--) {
    const c = text[i]
    if (c === ';') return -1
    if (c === ')' || c === ']' || c === '}') depth++
    else if (c === '(' || c === '[' || c === '{') {
      if (depth > 0) depth--
      else return c === '(' ? i : -1
    }
  }
  return -1
}

/** Whether the literal after the `,` at `at` is the default of a getter that reads a secret. */
function isGetterDefault(text: string, at: number, value: string): boolean {
  const open = callOpen(text, at)
  if (open < 0) return false
  const from = Math.max(0, open - 80)
  const before = text.slice(from, open)
  const callee = CALLEE.exec(before)
  if (!callee) return false
  const name = callee[0].split(/\.|->|::/).pop()!
  if (NAMED_GETTER.test(name)) return true
  if (!PLAIN_GETTER.test(name)) return false
  const read = FIRST_ARGUMENT.exec(text.slice(open + 1, at))?.[1]
  if (read && holdsSecret(read.split('.').pop()!, value)) return true
  const assigned = ASSIGNED_TO.exec(before.slice(0, callee.index))?.[1]
  return !!assigned && holdsSecret(assigned, value)
}

/** `or` as a word of its own, and a `:` that is no part of `::` or `?:`. */
function isOperator(text: string, at: number, operator: string): boolean {
  if (operator === 'or') return /^[ \t]or[ \t]$/.test(text.slice(at - 1, at + 3))
  return operator !== ':' || (text[at - 1] !== ':' && text[at - 1] !== '?')
}

/** Whether the literal after `operator` at `at` stands as a default for something secret. */
function isDefaultOfSecret(text: string, at: number, operator: string, value: string): boolean {
  if (operator.startsWith(',')) return isGetterDefault(text, at, value)
  const code = text.slice(expressionStart(text, at), at)
  if (operator !== ':') return readsSecret(code, value)
  // A ternary's second branch: the first one, or what the whole is assigned to, names the secret.
  const mark = code.search(/\?(?![.?:\]])/)
  if (mark < 0) return false
  if (readsSecret(code.slice(mark + 1), value)) return true
  const assigned = /([A-Za-z_$][\w$]*)["'\]]{0,2}[ \t]*(?:=(?!=)|:)/.exec(code.slice(0, mark))?.[1]
  return !!assigned && holdsSecret(assigned, value)
}

/** The literal that opens with `quote` at `from`, when its line closes it. */
function literalAt(text: string, from: number, quote: string, body: RegExp): string | null {
  body.lastIndex = from
  const value = body.exec(text)![0]
  const next = text[from + value.length]
  return next === quote || (quote === '' && next === '}') ? value : null
}

/**
 * Reading a secret is not a secret; the default written beside it is. Only the literal goes, so the
 * code around it stays. Linear: two regex passes, each match reading a bounded stretch behind it.
 */
export const credentialDefault: SecretPattern = {
  kind: 'credential-default',
  *find(text) {
    // A default is quoted, but in the shell's `${NAME:-value}`.
    if (!/["'`]|\$\{/.test(text)) return
    const found: Span[] = []
    for (const m of text.matchAll(DEFAULT_AT)) {
      if (!isOperator(text, m.index, m[1])) continue
      const start = m.index + m[0].length
      // Nothing that says `or` quotes a literal in backticks: that is prose.
      if (m[1] === 'or' && m[2] === '`') continue
      const value = literalAt(text, start, m[2], LITERAL)
      if (value === null || !isWrittenSecret(value)) continue
      const end = start + value.length
      // A getter's default is its last argument.
      if (m[1].startsWith(',') && !/^,?[ \t\r\n]{0,40}\)/.test(text.slice(end + 1, end + 48)))
        continue
      if (!SECRET_HINT.test(text.slice(Math.max(0, m.index - LOOKBACK), m.index))) continue
      if (isDefaultOfSecret(text, m.index, m[1], value)) found.push({ start, end })
    }
    for (const m of text.includes('${') ? text.matchAll(SHELL_DEFAULT) : []) {
      const start = m.index + m[0].length
      const value = literalAt(text, start, m[2], SHELL_LITERAL)
      if (value !== null && isWrittenSecret(value) && isSecretName(m[1], ''))
        found.push({ start, end: start + value.length })
    }
    let last = 0
    for (const span of found.sort((a, b) => a.start - b.start)) {
      if (span.start < last) continue
      last = span.end
      yield span
    }
  }
}

// ---- Harnu's own bearer ----------------------------------------------------------

const SCOPED_RUN = /[A-Za-z0-9_-]*/y
const SCOPED_MAC = /\.[0-9a-f]{32,}/y

/** The bearer Harnu mints for a session it spawns (`mcp/scope.ts`): `scp_<base64url>.<hex mac>`. */
const scopedBearer: SecretPattern = {
  kind: 'harnu-scoped-bearer',
  *find(text) {
    for (let i = text.indexOf('scp_'); i !== -1;) {
      SCOPED_RUN.lastIndex = i + 4
      SCOPED_RUN.exec(text)
      let next = SCOPED_RUN.lastIndex
      SCOPED_MAC.lastIndex = next
      const mac = next - i - 4 >= 16 ? SCOPED_MAC.exec(text) : null
      if (mac) {
        next += mac[0].length
        yield { start: i, end: next }
      }
      // A later `scp_` inside a run that failed ends where it does, and is shorter.
      i = text.indexOf('scp_', next)
    }
  }
}

/**
 * The shapes, in the order they are tried. A private-key block goes first so its base64 body cannot
 * trip anything else; a specific prefix (`sk-ant-`, `sk-proj-`) before the generic one it extends.
 */
const SECRET_PATTERNS: readonly SecretPattern[] = [
  // From the BEGIN line to its END line, or to the end of the text when the END line is missing.
  regexPattern(
    'private-key-block',
    String.raw`-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)`
  ),
  regexPattern('anthropic-key', LEAD + String.raw`sk-ant-[A-Za-z0-9_-]{20,}`),
  regexPattern('openai-project-key', LEAD + String.raw`sk-proj-[A-Za-z0-9_-]{20,}`),
  regexPattern('openai-key', LEAD + String.raw`sk-[A-Za-z0-9]{20,}`),
  regexPattern('stripe-key', LEAD + String.raw`[rs]k_(?:live|test)_[A-Za-z0-9]{20,}`),
  regexPattern('aws-access-key-id', LEAD + String.raw`A(?:KIA|SIA)[0-9A-Z]{16}(?![0-9A-Z])`),
  regexPattern('github-fine-grained-token', LEAD + String.raw`github_pat_[A-Za-z0-9_]{22,}`),
  regexPattern('github-token', LEAD + String.raw`gh[pousr]_[A-Za-z0-9]{20,}`),
  regexPattern('gitlab-token', LEAD + String.raw`glpat-[A-Za-z0-9_-]{20,}`),
  regexPattern('npm-token', LEAD + String.raw`npm_[A-Za-z0-9]{36}`),
  regexPattern('pypi-token', LEAD + String.raw`pypi-[A-Za-z0-9_-]{50,}`),
  regexPattern('slack-token', LEAD + String.raw`xox[baprs]-[A-Za-z0-9-]{10,}`),
  regexPattern('google-api-key', LEAD + String.raw`AIza[0-9A-Za-z_-]{35}`),
  // A bot token, bare or in the path of an API URL (`…/bot<token>/…`).
  regexPattern(
    'telegram-bot-token',
    String.raw`(?:(?<![A-Za-z0-9])|(?<=bot)|(?<=\\[nrt]))\d{8,10}:AA[A-Za-z0-9_-]{30,}`
  ),
  regexPattern('sendgrid-key', LEAD + String.raw`SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{30,}`),
  // 34 characters, no more: a longer run is an identifier.
  regexPattern('huggingface-token', LEAD + String.raw`hf_[A-Za-z0-9]{34}(?![A-Za-z0-9])`),
  regexPattern('stripe-webhook-secret', LEAD + String.raw`whsec_[A-Za-z0-9]{24,}`),
  regexPattern('google-oauth-secret', LEAD + String.raw`GOCSPX-[A-Za-z0-9_-]{20,}`),
  regexPattern('google-access-token', LEAD + String.raw`ya29\.[A-Za-z0-9_-]{30,}`),
  // Vendor keys with a prefix and a length their vendors document; a longer run is something else.
  vendorKey('twilio-api-key', 'SK', 'SK[0-9a-f]{32}'),
  vendorKey('shopify-token', 'shpat_ shpca_ shppa_ shpss_', 'shp(?:at|ca|pa|ss)_[A-Fa-f0-9]{32}'),
  vendorKey('digitalocean-token', 'dop_v1_ doo_v1_ dor_v1_', 'do[opr]_v1_[a-f0-9]{64}'),
  vendorKey('databricks-token', 'dapi', 'dapi[a-f0-9]{32}'),
  vendorKey(
    'age-secret-key',
    'AGE-SECRET-KEY-1',
    'AGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}'
  ),
  vendorKey('linear-key', 'lin_api_', 'lin_api_[A-Za-z0-9]{40}'),
  vendorKey('newrelic-user-key', 'NRAK-', 'NRAK-[A-Z0-9]{27}'),
  vendorKey('grafana-service-token', 'glsa_', 'glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}'),
  vendorKey('doppler-token', 'dp.pt.', String.raw`dp\.pt\.[A-Za-z0-9]{43}`),
  vendorKey('postman-key', 'PMAK-', 'PMAK-[A-Fa-f0-9]{24}-[A-Fa-f0-9]{34}'),
  vendorKey('rubygems-key', 'rubygems_', 'rubygems_[a-f0-9]{48}'),
  vendorKey('sentry-user-token', 'sntryu_', 'sntryu_[a-f0-9]{64}'),
  vendorKey('perplexity-key', 'pplx-', 'pplx-[A-Za-z0-9]{48}'),
  vendorKey('shippo-token', 'shippo_', 'shippo_(?:live|test)_[A-Fa-f0-9]{40}'),
  vendorKey('heroku-key', 'HRKU-AA', 'HRKU-AA[A-Za-z0-9_-]{58}'),
  vendorKey(
    'gitlab-other-token',
    'gldt- glrt- glft- glsoat-',
    'gl(?:dt|rt|ft|soat)-[A-Za-z0-9_-]{20}'
  ),
  // A webhook URL is its own credential: the host stays, the path that posts goes.
  regexPattern(
    'slack-webhook',
    // The team's id first: `services/your-workspace/your-channel` is a placeholder.
    String.raw`(hooks\.slack\.com/(?:services|workflows|triggers)/)T[A-Z0-9]{6,}/[A-Za-z0-9_/+-]{12,}`
  ),
  regexPattern(
    'discord-webhook',
    String.raw`(discord(?:app)?\.com/api(?:/v\d{1,2})?/webhooks/\d{1,24}/)[A-Za-z0-9_-]{20,}`
  ),
  regexPattern('azure-account-key', String.raw`(AccountKey=)[A-Za-z0-9+/]{40,}={0,2}`),
  jwt,
  // A token after `Bearer`: at least 20 characters with a digit, so "a Bearer token" or
  // "Bearer authentication" in prose is not one (pinned by D-7).
  regexPattern(
    'bearer-token',
    '(' + LEAD + String.raw`[Bb]earer[ \t]+)(?=[A-Za-z0-9._~+/-]*[0-9])[A-Za-z0-9._~+/-]{20,}=*`
  ),
  urlPassword,
  credentialDefault,
  credentialAssignment,
  scopedBearer
]

/** The kind of every shape above: what the write lint refuses, and the mask hides. */
export const secretKinds: readonly string[] = SECRET_PATTERNS.map((p) => p.kind)

/** The marker a redacted match becomes. No pattern matches it. */
export function redactionMarker(kind: string): string {
  return `[redacted:${kind}]`
}

/** Zero-width characters that real text uses and that therefore stay, but never split a match. */
const KEPT_ZERO_WIDTH = /[\u200C-\u200F]/
const KEPT_ZERO_WIDTH_G = /[\u200C-\u200F]/g

/** `text` folded for matching: without U+200C to U+200F, plus where those characters were. */
interface Folded {
  folded: string
  /** Their indexes in the original text, ascending. Empty when the text has none. */
  removed: number[]
}

function foldZeroWidth(text: string): Folded {
  if (!KEPT_ZERO_WIDTH.test(text)) return { folded: text, removed: [] }
  const removed: number[] = []
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c >= 0x200c && c <= 0x200f) removed.push(i)
  }
  return { folded: text.replace(KEPT_ZERO_WIDTH_G, ''), removed }
}

/**
 * Maps folded indexes back to the original, for indexes asked in ascending order (spans come in
 * order), in one pass over the removed positions.
 */
function originalIndexer(removed: readonly number[]): (k: number) => number {
  let j = 0
  return (k) => {
    while (j < removed.length && removed[j] <= k + j) j++
    return k + j
  }
}

/** The kind of the first credential shape in `text`, or null when there is none. */
export function findSecret(text: string): string | null {
  const t = stripControlChars(text).replace(KEPT_ZERO_WIDTH_G, '')
  for (const p of SECRET_PATTERNS) {
    if (!p.find(t).next().done) return p.kind
  }
  return null
}

/** Passes over one text, at most: each one after the first needs the one before it to find. */
const MAX_PASSES = 4

/**
 * Replaces every credential shape in `text` with `[redacted:<kind>]` (a pattern with a kept
 * prefix keeps it). Returns the text and the kinds found, one entry per replacement. Idempotent.
 */
export function redactSecrets(text: string): { text: string; kinds: string[] } {
  const kinds: string[] = []
  let out = text
  // Folded once, and again only after a pattern changed the text.
  let fold = foldZeroWidth(out)
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const before = kinds.length
    for (const p of SECRET_PATTERNS) {
      const toOriginal = originalIndexer(fold.removed)
      let rebuilt = ''
      let last = 0
      for (const span of p.find(fold.folded)) {
        const start = toOriginal(span.start)
        const end = toOriginal(span.end - 1) + 1
        rebuilt += out.slice(last, start) + redactionMarker(p.kind)
        last = end
        kinds.push(p.kind)
      }
      if (last > 0) {
        out = rebuilt + out.slice(last)
        fold = foldZeroWidth(out)
      }
    }
    if (kinds.length === before) break
  }
  return { text: out, kinds }
}

/**
 * C0 controls but tab and newline, DEL, C1 controls, the bidi embeddings, overrides and isolates
 * (U+202A–U+202E, U+2066–U+2069), and the zero-width space, word joiner and byte-order mark
 * (U+200B, U+2060, U+FEFF), and the tag characters (U+E0000–U+E007F): what can hide, split or
 * reorder text a digest quotes.
 */
const CONTROL_CHARS =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B\u202A-\u202E\u2060\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu

/**
 * Whole terminal escape sequences, so colour codes do not leave `[32m` glued to a token: OSC
 * (`ESC ] … BEL` or `… ESC \`), CSI (`ESC [ params final`), nF (`ESC`, intermediates, final, as in
 * `ESC ( B`) and two-character Fe/Fp/Fs (`ESC` plus one of `0-~`). An unterminated OSC is left to
 * the lone-ESC strip below, so it cannot swallow the text after it.
 */
const ESCAPE_SEQUENCES =
  // eslint-disable-next-line no-control-regex
  /\u001B\][^\u0007\u001B]{0,4096}(?:\u0007|\u001B\\)|\u001B\[[0-?]*[ -/]*[@-~]|\u001B[ -/]+[0-~]|\u001B[0-~]/g

/** `text` without escape sequences and control characters (tab and newline kept), bidi overrides and zero-width spaces. */
export function stripControlChars(text: string): string {
  return text.replace(ESCAPE_SEQUENCES, '').replace(CONTROL_CHARS, '')
}

/**
 * Text a digest quotes, made safe to write: control characters out first (so one cannot split a
 * token and hide it), then every secret redacted. Call it before any length cut.
 */
export function sanitizeQuoted(text: string): string {
  return redactSecrets(stripControlChars(text)).text
}

const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g
const PEM_END = /-----END [A-Z0-9 ]*PRIVATE KEY-----/g

/** The index just past the first private-key END line in `text`, or -1 when it has none. */
export function keyBlockEnd(text: string): number {
  PEM_END.lastIndex = 0
  const e = PEM_END.exec(text)
  return e ? e.index + e[0].length : -1
}

/**
 * Whether `text` ends inside a private-key block: a BEGIN line no END line closes, as the
 * redaction rule pairs them (each BEGIN with the first END after it). A text read in parts uses
 * it to carry the open block into the next part (D-3).
 */
export function leavesKeyBlockOpen(text: string): boolean {
  let pos = 0
  for (;;) {
    PEM_BEGIN.lastIndex = pos
    const b = PEM_BEGIN.exec(text)
    if (!b) return false
    PEM_END.lastIndex = b.index + b[0].length
    const e = PEM_END.exec(text)
    if (!e) return true
    pos = e.index + e[0].length
  }
}
