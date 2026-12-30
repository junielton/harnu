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
/** A word that is no word. */
const MIXED_WORD = /^(?=.{8})(?=.*\p{L})(?=.*\p{N})/u
/** What a value in a sentence must be to still be the secret: not a word. */
const MIXED = /^(?=.{8})(?=.*\p{L})(?=.*\p{N})|^(?=.{6})(?=.*[^\p{L}\p{N}_.'’/:()-])/u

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

/** Where the value stands: what assigns it, and what its line says around it. */
export interface Assigned {
  /** `=`, `:`, `:=` or `=>`. */
  separator: string
  /** Between quotes: a literal, so never code. */
  quoted: boolean
  /** After an upper-case env name (`DB_PASSWORD`), where a lone value is the secret. */
  env: boolean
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
  { separator, quoted, env }: Assigned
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
    if (env) return false
    if (FILE_PATH.test(value)) return true
    // A sentence or a label: no word of it mixes letters and digits as a password does.
    if (value.split(' ').some((part) => MIXED_WORD.test(part))) return false
    return LABEL.test(value) || (/\p{L}[^ ]* +[^ ]/u.test(value) && SENTENCE_LIKE.test(value))
  }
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
      if (cannotBeSecret(text, valueAt, end, { separator, quoted, env })) {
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
  credentialAssignment
]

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
