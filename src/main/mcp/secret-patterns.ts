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
 * text passes the lint.
 *
 * Not shared with `transcript-redact.ts` (the `get_session` / terminal scrubber): that one is a
 * disclosure scrubber with its own `<redacted>` marker, home-path aliasing and a broad
 * `KEY=VALUE` rule tuned for env dumps, and its behavior is pinned by the terminal and session
 * verbs. This list is tuned for memory, where a false positive refuses a write.
 *
 * Best-effort, not a security boundary: a credential in a shape not listed here passes through.
 * Pure (ADR-0001): no I/O.
 */

/** One credential shape. */
interface SecretPattern {
  /** Named in the marker and in a write refusal. Never the value. */
  kind: string
  /** Non-global. When it has a capture group 1, that group is kept and only the rest replaced. */
  re: RegExp
}

/**
 * The shapes, in the order they are tried. A private-key block goes first so its base64 body cannot
 * trip anything else; a specific prefix (`sk-ant-`, `sk-proj-`) before the generic one it extends.
 */
const SECRET_PATTERNS: readonly SecretPattern[] = [
  // From the BEGIN line to its END line, or to the end of the text when the END line is missing.
  {
    kind: 'private-key-block',
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/
  },
  { kind: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { kind: 'openai-project-key', re: /\bsk-proj-[A-Za-z0-9_-]{20,}/ },
  { kind: 'openai-key', re: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { kind: 'stripe-key', re: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{20,}\b/ },
  { kind: 'aws-access-key-id', re: /\bA(?:KIA|SIA)[0-9A-Z]{16}\b/ },
  { kind: 'github-fine-grained-token', re: /\bgithub_pat_[A-Za-z0-9_]{22,}/ },
  { kind: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { kind: 'gitlab-token', re: /\bglpat-[A-Za-z0-9_-]{20,}/ },
  { kind: 'npm-token', re: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { kind: 'pypi-token', re: /\bpypi-[A-Za-z0-9_-]{50,}/ },
  { kind: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { kind: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { kind: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  // A token after `Bearer`: at least 20 characters with a digit, so "a Bearer token" or
  // "Bearer authentication" in prose is not one.
  {
    kind: 'bearer-token',
    re: /(\b[Bb]earer[ \t]+)(?=[A-Za-z0-9._~+/-]*[0-9])[A-Za-z0-9._~+/-]{20,}=*/
  },
  // The password of `scheme://user:password@host`; the user and the host stay. Up to the LAST `@`
  // of the token, so a password holding an `@` goes whole. `host:port/path` has no `@`.
  {
    kind: 'url-password',
    re: /(\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s:/@]+:)(?!\[redacted:)[^\s/]+(?=@)/
  },
  {
    kind: 'credential-assignment',
    re: /(\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|client[_-]?secret|private[_-]?key)\b\s*[:=]\s*["']?)[A-Za-z0-9/+_=.-]{12,}/i
  }
]

/** The marker a redacted match becomes. No pattern matches it. */
export function redactionMarker(kind: string): string {
  return `[redacted:${kind}]`
}

/** The kind of the first credential shape in `text`, or null when there is none. */
export function findSecret(text: string): string | null {
  for (const { kind, re } of SECRET_PATTERNS) {
    if (re.test(text)) return kind
  }
  return null
}

/** Every pattern as a global regex, built once. */
const GLOBAL_PATTERNS = SECRET_PATTERNS.map((p) => ({
  kind: p.kind,
  re: new RegExp(p.re.source, p.re.flags + 'g')
}))

/**
 * Replaces every credential shape in `text` with `[redacted:<kind>]` (a pattern with a kept
 * prefix keeps it). Returns the text and the kinds found, one entry per replacement. Idempotent.
 */
export function redactSecrets(text: string): { text: string; kinds: string[] } {
  const kinds: string[] = []
  let out = text
  for (const { kind, re } of GLOBAL_PATTERNS) {
    re.lastIndex = 0
    out = out.replace(re, (_m: string, keep?: unknown) => {
      kinds.push(kind)
      return (typeof keep === 'string' ? keep : '') + redactionMarker(kind)
    })
  }
  return { text: out, kinds }
}

/**
 * C0 controls but tab and newline, DEL, C1 controls, and the bidi embeddings, overrides and
 * isolates (U+202A–U+202E, U+2066–U+2069): what can hide or reorder text a digest quotes.
 */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g

/** `text` without control characters (tab and newline kept) and bidi overrides. */
export function stripControlChars(text: string): string {
  return text.replace(CONTROL_CHARS, '')
}

/**
 * Text a digest quotes, made safe to write: control characters out first (so one cannot split a
 * token and hide it), then every secret redacted. Call it before any length cut.
 */
export function sanitizeQuoted(text: string): string {
  return redactSecrets(stripControlChars(text)).text
}
