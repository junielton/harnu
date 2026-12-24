/**
 * The prompts people typed in past sessions, pure (ADR-0001: no `fs`, no clock): which record of a
 * transcript is one, how it is masked and cut, how a repository's index is written down, and which
 * prompts a query finds. `prompt-index.ts` reads the files.
 *
 * Every prompt is masked ({@link sanitizeQuoted}, then `prompt-mask-core.ts`) as a whole before
 * anything cuts it, so no cut can leave half a key that no pattern recognizes. A new pattern or rule
 * needs a new {@link PROMPT_INDEX_SCHEMA}: what is already on disk was masked with the old ones.
 */

import { isChainParticipant, isNoiseEntry } from '../transcript-truth'
import { cutText, NOT_A_TURN } from './digest-transcript'
import { compareFound } from './memory-rank-core'
import {
  contentBlocks,
  fromOperator,
  isObj,
  queuedMessage,
  userParts,
  type Obj
} from './memory-typed-core'
import { PAGES_PER_PAUSE, queryWords, wordSearch } from './memory-words-core'
import { maskPrompt } from './prompt-mask-core'
import { sanitizeQuoted } from './secret-patterns'

export const PROMPT_INDEX_SCHEMA = 4
/** The most characters kept of one prompt. */
export const PROMPT_MAX_CHARS = 2_000
/** The most prompts kept of one session, the newest. */
export const SESSION_PROMPTS_MAX = 200
/** The most prompts one answer gives, one per session. */
export const ANSWER_PROMPTS_MAX = 5
/** The most characters an answer quotes of one. */
export const ANSWER_TEXT_MAX = 240
/**
 * Words about asking, sessions and time, as folded (no accents). "What did I ask about X last
 * week" is a search for X: for prompts they do not count unless the query has nothing else.
 */
const ASKING_WORDS: ReadonlySet<string> = new Set(
  (
    'ask asked asking asks session sessions last week weeks yesterday today ' +
    'pedi pediu pedimos perguntei perguntou perguntamos sessao sessoes ' +
    'semana semanas passada ultima ultimo ontem hoje'
  ).split(' ')
)
/** How much of a long line is quoted before the word that was found. */
const LEAD_CHARS = 80

export interface Prompt {
  at: string
  text: string
}

/** What has been read of one transcript. */
export interface SessionRead {
  /** Oldest first, at most {@link SESSION_PROMPTS_MAX}. */
  prompts: Prompt[]
  /** The time of the first message of a person or of Claude: when the session began. */
  firstAt: string | null
  /** The time of the last one. */
  lastAt: string | null
}

export interface IndexedSession extends SessionRead {
  sessionId: string
  /** The transcript. */
  path: string
  /** The folder the session ran in. */
  folder: string
  size: number
  mtimeMs: number
  /** When the transcript was created. */
  born: number
  /** Where the next read starts: after the last whole line. */
  offset: number
  /** A fingerprint of what was read, so a rewritten file is not taken for a grown one. */
  mark: string
  /** The digest switch refused it: nothing of it is kept, and it is read whole once allowed. */
  refused?: true
}

export interface PromptHit {
  sessionId: string
  at: string
  text: string
  missing?: string[]
}

/** What `memory_query` adds to its answer. */
export interface PromptAnswer {
  prompts?: PromptHit[]
  /** Only when the list may be incomplete. */
  promptIndex?: 'building' | 'unavailable'
}

// ---- What a person typed --------------------------------------------------------

/** Beyond what {@link userParts} knows: a slash command and a shell line are no prompt. */
const WRAPPERS = [...NOT_A_TURN, '<bash-input']
const PASTE_TAG = /<\/?pasted_content\b/g

const pasteTags = (text: string): number => text.match(PASTE_TAG)?.length ?? 0

/** Both masks, the shared list and the prompts' own. Before any cut. */
const masking = (text: string): string => maskPrompt(sanitizeQuoted(text))

/** The masked text a person typed in one record, or null when it holds none. */
export function typedText(entry: Obj): string | null {
  const queued = queuedMessage(entry)
  if (!queued && (!isChainParticipant(entry) || entry.type !== 'user')) return null
  if (isNoiseEntry(entry)) return null
  if (entry.isSidechain === true || entry.isMeta === true || entry.isCompactSummary === true) {
    return null
  }
  if (!(queued ? queued.typed : fromOperator(entry))) return null
  const written = (queued?.blocks ?? contentBlocks(entry))
    .map((b) => (b.type === 'text' && typeof b.text === 'string' ? b.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim()
  if (!written || WRAPPERS.some((prefix) => written.startsWith(prefix))) return null
  const masked = masking(written)
  // A mask that ran over a paste's tag would leave pasted text reading as typed.
  if (pasteTags(masked) !== pasteTags(written)) return null
  const own = userParts(masked, true)
    .filter(([source, part]) => source === 'operator' && part)
    .map(([, part]) => part)
    .join('\n')
    .trim()
  return own && !WRAPPERS.some((prefix) => own.startsWith(prefix)) ? own : null
}

function timeOf(entry: Obj): string | null {
  const ms = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

/** Folds transcript lines into `into`, which it returns. */
export function foldPromptLines(lines: Iterable<string>, into: SessionRead): SessionRead {
  for (const raw of lines) {
    let entry: unknown
    try {
      entry = JSON.parse(raw)
    } catch {
      continue
    }
    if (!isObj(entry)) continue
    const at = timeOf(entry)
    const message = entry.type === 'user' || entry.type === 'assistant'
    if (at && message && entry.isMeta !== true && entry.isSidechain !== true) {
      if (into.firstAt === null || at < into.firstAt) into.firstAt = at
      if (into.lastAt === null || at > into.lastAt) into.lastAt = at
    }
    const text = typedText(entry)
    if (text === null || at === null) continue
    into.prompts.push({ at, text: cutText(text, PROMPT_MAX_CHARS) })
    if (into.prompts.length > SESSION_PROMPTS_MAX) into.prompts.shift()
  }
  return into
}

// ---- The file -------------------------------------------------------------------

const isPrompt = (v: unknown): boolean =>
  isObj(v) && typeof v.at === 'string' && typeof v.text === 'string'

function isSession(v: unknown): v is IndexedSession {
  return (
    isObj(v) &&
    ['sessionId', 'path', 'folder', 'mark'].every((key) => typeof v[key] === 'string') &&
    ['size', 'mtimeMs', 'born', 'offset'].every((key) => typeof v[key] === 'number') &&
    ['firstAt', 'lastAt'].every((key) => v[key] === null || typeof v[key] === 'string') &&
    Array.isArray(v.prompts) &&
    v.prompts.every(isPrompt)
  )
}

/**
 * The index as lines of JSON, one session each, so writing and reading a large one can give the
 * process back between them. The same sessions always give the same bytes.
 */
export async function serializeIndex(
  checkout: string,
  sessions: readonly IndexedSession[],
  pause: () => Promise<unknown>
): Promise<string> {
  const ordered = [...sessions].sort((a, b) => (a.sessionId < b.sessionId ? -1 : 1))
  const out = [JSON.stringify({ schema: PROMPT_INDEX_SCHEMA, checkout })]
  for (let i = 0; i < ordered.length; i++) {
    if (i && i % PAGES_PER_PAUSE === 0) await pause()
    const s = ordered[i]
    out.push(
      JSON.stringify({
        sessionId: s.sessionId,
        path: s.path,
        folder: s.folder,
        size: s.size,
        mtimeMs: s.mtimeMs,
        born: s.born,
        offset: s.offset,
        mark: s.mark,
        firstAt: s.firstAt,
        lastAt: s.lastAt,
        ...(s.refused ? { refused: true } : {}),
        prompts: s.prompts.map(({ at, text }) => ({ at, text }))
      })
    )
  }
  return `${out.join('\n')}\n`
}

/** The sessions of an index of `checkout`, or null for anything else: it is then built again. */
export async function parseIndex(
  text: string,
  checkout: string,
  pause: () => Promise<unknown>
): Promise<IndexedSession[] | null> {
  const lines = text.split('\n')
  if (lines.pop() !== '') return null
  const out: IndexedSession[] = []
  try {
    const head: unknown = JSON.parse(lines[0] ?? '')
    if (!isObj(head) || head.schema !== PROMPT_INDEX_SCHEMA || head.checkout !== checkout) {
      return null
    }
    for (let i = 1; i < lines.length; i++) {
      if (i % PAGES_PER_PAUSE === 0) await pause()
      const session: unknown = JSON.parse(lines[i])
      if (!isSession(session)) return null
      out.push(session)
    }
  } catch {
    return null
  }
  return out
}

// ---- Search ---------------------------------------------------------------------

/** A prompt the query found, not yet quoted. */
export interface FoundPrompt {
  session: IndexedSession
  prompt: Prompt
  /** The best matching line, 1-indexed. */
  line: number
  missing?: string[]
}

/**
 * The session that began first. A fork begins with a copy of its parent's records, times included,
 * so between the two the transcript created first is the older.
 */
const older = (a: IndexedSession, b: IndexedSession): number =>
  byText(a.firstAt ?? '', b.firstAt ?? '') || a.born - b.born || byText(a.sessionId, b.sessionId)

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/**
 * The prompts close to the query, best first, matched and ordered by the word rule pages are found
 * by. A prompt is close when it lacks at most half of the words that count, or holds the query as
 * written: a list filled with weaker ones is mostly noise. The prompts are weighed among
 * themselves, so no page's score moves.
 *
 * Each entry is one text, however many sessions hold it: its holders, the older session first. A
 * fork repeats what its parent was asked, and the same question takes one place.
 */
export async function searchPrompts(
  sessions: readonly IndexedSession[],
  query: string,
  pause: () => Promise<unknown>
): Promise<FoundPrompt[][]> {
  const search = wordSearch(query, ASKING_WORDS)
  const all: { session: IndexedSession; prompt: Prompt }[] = []
  for (const session of sessions) {
    for (const prompt of session.prompts) {
      if (all.length && all.length % PAGES_PER_PAUSE === 0) await pause()
      search.read({ page: String(all.length), content: prompt.text })
      all.push({ session, prompt })
    }
  }
  const hits = await search.found(() => ({ title: '', headings: [] }), pause)
  const counted = queryWords(query, ASKING_WORDS).keys.length
  const ranked = hits
    .filter((hit) => hit.asWritten || (hit.missing?.length ?? 0) * 2 <= counted)
    .map((hit) => ({ hit, ...all[Number(hit.page)] }))
    .sort(
      (a, b) =>
        compareFound(a.hit, b.hit) ||
        byText(b.prompt.at, a.prompt.at) ||
        byText(a.session.sessionId, b.session.sessionId)
    )
  const texts = new Map<string, FoundPrompt[]>()
  for (const { hit, session, prompt } of ranked) {
    let holders = texts.get(prompt.text)
    if (!holders) texts.set(prompt.text, (holders = []))
    holders.push({
      session,
      prompt,
      line: hit.matches[0]?.line ?? 1,
      ...(hit.missing ? { missing: hit.missing } : {})
    })
  }
  return [...texts.values()].map((holders) => holders.sort((a, b) => older(a.session, b.session)))
}

/** Where in `line` the first word of the query stands, in characters. */
function firstWordAt(line: string, query: string): number {
  const keys = new Set(queryWords(query, ASKING_WORDS).keys)
  let at = -1
  for (const word of line.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
    if (queryWords(word[0]).keys.some((key) => keys.has(key))) {
      at = word.index
      break
    }
  }
  if (at < 0) at = Math.max(0, line.toLowerCase().indexOf(query.trim().toLowerCase()))
  return Array.from(line.slice(0, at)).length
}

/** At most {@link ANSWER_TEXT_MAX} characters around the best line: the lines beside it while they
 *  fit, or a window of it when it is longer than that alone. */
function around(text: string, line: number, query: string): string {
  const lines = text.split(/\r?\n/)
  const best = Math.min(line, lines.length) - 1
  const size = (s: string): number => Array.from(s).length
  let out = lines[best].trim()
  if (size(out) > ANSWER_TEXT_MAX) {
    const chars = Array.from(out)
    // Two places are kept for the marks of what was left out.
    const room = ANSWER_TEXT_MAX - 2
    const end = Math.min(chars.length, Math.max(0, firstWordAt(out, query) - LEAD_CHARS) + room)
    const start = Math.max(0, end - room)
    return `${start ? '…' : ''}${chars.slice(start, end).join('')}${end < chars.length ? '…' : ''}`
  }
  for (let above = best - 1, below = best + 1; above >= 0 || below < lines.length;) {
    const next = below < lines.length ? `${out}\n${lines[below]}` : `${lines[above]}\n${out}`
    if (size(next) > ANSWER_TEXT_MAX) break
    out = next
    if (below < lines.length) below++
    else above--
  }
  return out.trim()
}

/** One found prompt as the answer gives it. */
export function quotePrompt(found: FoundPrompt, query: string): PromptHit {
  const quoted = around(masking(found.prompt.text), found.line, query)
  return {
    sessionId: found.session.sessionId,
    at: found.prompt.at,
    text: cutText(masking(quoted), ANSWER_TEXT_MAX),
    ...(found.missing ? { missing: found.missing } : {})
  }
}
