/**
 * T545 D7: the bounded envelope a message travels in (spec §5.15, the AI forum's envelope rule).
 *
 * What another client's session sees is never the body: it is a kind, a one-line title, an origin
 * alias and an id, plus a fixed instruction to read the body with a tool call. Every field is built
 * or checked here, so an adapter only ever receives fields that already passed, and builds its line
 * from them itself. Pure: no I/O, no clock, no randomness of its own.
 */

/** The kinds of message Harnu sends. `message_session` sends only `peer`; T197 may add others. */
export const MESSAGE_KINDS = ['peer'] as const
export type MessageKind = (typeof MESSAGE_KINDS)[number]

export function isMessageKind(v: unknown): v is MessageKind {
  return (MESSAGE_KINDS as readonly unknown[]).includes(v)
}

/** The longest title, after trimming. */
export const MESSAGE_TITLE_MAX = 80

/** The title when the sender gives none. Never derived from the body: that would inject body text. */
export const DEFAULT_MESSAGE_TITLE = 'A message from another session'

/** The alias when the sender cannot be named. */
export const UNKNOWN_ORIGIN = 'an agent session'

/** The longest folder part of an origin alias. */
export const ORIGIN_FOLDER_MAX = 40

/** `msg-` and 8 lowercase hex characters. */
export const MESSAGE_ID_RE = /^msg-[0-9a-f]{8}$/

/**
 * Anything that is not plain text on one line: control and format characters (`\p{C}`: newlines,
 * escape, zero-width joiners, bidi overrides, unassigned code points) and the line and paragraph
 * separators and every space other than the ordinary one.
 */
const UNSAFE_IN_LINE = /[\p{C}\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u

export type TitleCheck = { ok: true; title: string } | { ok: false; reason: string }

/** The title a message carries, or why the one given cannot be used. */
export function validateTitle(raw: string | undefined): TitleCheck {
  if (raw === undefined) return { ok: true, title: DEFAULT_MESSAGE_TITLE }
  if (UNSAFE_IN_LINE.test(raw)) {
    return {
      ok: false,
      reason: 'a title is one line of plain text: no line breaks, tabs or control characters'
    }
  }
  // The notice line wraps the title in straight quotes and separates fields with `·`: a title that
  // held either could close its own quotes and forge a field (review of #563).
  if (/["·]/.test(raw)) {
    return {
      ok: false,
      reason: 'a title cannot hold a straight double quote (") or a middle dot (·)'
    }
  }
  const title = raw.trim()
  if (title === '') return { ok: false, reason: 'a title cannot be empty' }
  if (title.length > MESSAGE_TITLE_MAX) {
    return {
      ok: false,
      reason: `a title is at most ${MESSAGE_TITLE_MAX} characters (this one is ${title.length})`
    }
  }
  return { ok: true, title }
}

/** The basename of a path, on either separator. */
function basename(p: string): string {
  const parts = p.split(/[\\/]+/).filter((s) => s !== '')
  return parts[parts.length - 1] ?? ''
}

/**
 * The origin alias Harnu shows for a sender: its folder's basename reduced to `[A-Za-z0-9._-]` and
 * the first 8 characters of its id, or {@link UNKNOWN_ORIGIN} when the sender is not known. The
 * caller supplies a session it resolved in the fleet, never a string of its own.
 */
export function originAlias(sender: { folder: string; sessionId: string } | null): string {
  if (!sender) return UNKNOWN_ORIGIN
  const folder = basename(sender.folder)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, ORIGIN_FOLDER_MAX)
  const id = sender.sessionId
    .replace(/^[a-z]+:/, '')
    .replace(/[^0-9a-fA-F]/g, '')
    .slice(0, 8)
  if (folder === '' && id === '') return UNKNOWN_ORIGIN
  return [folder, id].filter((s) => s !== '').join(' · ')
}

/** A message id from 8 hex characters of randomness the caller supplies. */
export function mintMessageId(randomHex: () => string): string {
  const hex = randomHex()
    .toLowerCase()
    .replace(/[^0-9a-f]/g, '')
    .slice(0, 8)
    .padEnd(8, '0')
  return `msg-${hex}`
}

/** The envelope as an adapter receives it. Plain data: it crosses the adapter line. */
export interface MessageEnvelope {
  kind: MessageKind
  /** One line, already checked by {@link validateTitle}. */
  title: string
  /** Built by {@link originAlias}. */
  origin: string
  /** {@link MESSAGE_ID_RE}. */
  id: string
}

/** Throws unless every field is one {@link buildEnvelope} could have made. Adapters call it first. */
export function assertEnvelope(e: MessageEnvelope): void {
  if (!isMessageKind(e.kind)) throw new Error(`"${String(e.kind)}" is not a message kind`)
  const title = validateTitle(e.title)
  if (!title.ok || title.title !== e.title)
    throw new Error('the envelope title is not a checked title')
  if (!MESSAGE_ID_RE.test(e.id)) throw new Error('the envelope id is not a message id')
  if (
    e.origin !== UNKNOWN_ORIGIN &&
    !/^(?:[A-Za-z0-9._-]{1,40}(?: · [0-9a-fA-F]{1,8})?|[0-9a-fA-F]{1,8})$/.test(e.origin)
  ) {
    throw new Error('the envelope origin is not an alias Harnu built')
  }
}
