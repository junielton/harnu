/**
 * The prompts people typed in past sessions, pure (ADR-0001: no `fs`, no clock): which record of a
 * transcript is one, how it is masked and cut, what Claude answered to it, how a repository's index
 * is written down, and which prompts a query finds. `prompt-index.ts` reads the files.
 *
 * Every prompt and reply is masked ({@link maskCapture}) as a whole before
 * anything cuts it, so no cut can leave half a key that no pattern recognizes. A new pattern or rule
 * needs a new {@link PROMPT_INDEX_SCHEMA}: what is already on disk was masked with the old ones.
 */

import { isChainParticipant, isNoiseEntry } from '../transcript-truth'
import type { CommandHit } from './command-log'
import {
  holdsWord,
  lineScanner,
  mergeLists,
  PREFIX_FROM,
  ranking,
  unionOf
} from './command-search-core'
import { canLookUp, lookUp, type Piece } from './past-words-core'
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
import { maskCapture } from './prompt-mask-core'
import { keyBlockEnd, leavesKeyBlockOpen, stripControlChars } from './secret-patterns'

export const PROMPT_INDEX_SCHEMA = 7
/** The most characters kept of one prompt. */
export const PROMPT_MAX_CHARS = 16_000
/** The most characters kept of the reply to one prompt. */
export const REPLY_MAX_CHARS = 2_000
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
export const ASKING_WORDS: ReadonlySet<string> = new Set(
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
  /** The last thing Claude said before the next typed prompt. */
  reply?: string
  /** When that was said. */
  replyAt?: string
}

/** What has been read of one transcript. */
export interface SessionRead {
  /** Oldest first, at most {@link SESSION_PROMPTS_MAX}. */
  prompts: Prompt[]
  /** The time of the first message of a person or of Claude: when the session began. */
  firstAt: string | null
  /** The time of the last one. */
  lastAt: string | null
  /** The message whose text left a private-key block open: its next part goes on inside it. */
  keyOpen?: string
  /** The reply as read so far, unmasked, until {@link endRead} or the next prompt takes it. */
  said?: { text: string; at: string }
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
  /** Around what Claude answered, when that holds a word that was searched for. */
  reply?: string
  missing?: string[]
}

/** What `memory_query` adds to its answer. */
export interface PromptAnswer {
  prompts?: PromptHit[]
  /** What past commands printed, best match first. */
  commands?: CommandHit[]
  /** Only when the list may be incomplete. */
  promptIndex?: 'building' | 'unavailable'
}

// ---- What a person typed --------------------------------------------------------

/** Beyond what {@link userParts} knows: a slash command and a shell line are no prompt. */
const WRAPPERS = [...NOT_A_TURN, '<bash-input']
const PASTE_TAG = /<\/?pasted_content\b/g

const pasteTags = (text: string): number => text.match(PASTE_TAG)?.length ?? 0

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
  const masked = maskCapture(written)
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

/** Keeps what `entry` says to the person, when it is a reply of the main conversation. */
function foldReply(entry: Obj, into: SessionRead): void {
  if (!isChainParticipant(entry) || entry.type !== 'assistant') return
  if (entry.isSidechain === true || entry.isMeta === true) return
  const message = isObj(entry.message) ? entry.message : {}
  // The CLI's own lines, such as an API error, are nobody's reply.
  if (message.model === '<synthetic>') return
  let part = stripControlChars(
    contentBlocks(entry)
      .map((b) => (b.type === 'text' && typeof b.text === 'string' ? b.text : ''))
      .filter(Boolean)
      .join('\n\n')
  ).trim()
  if (!part) return
  const id = typeof message.id === 'string' ? message.id : ''
  // The rest of a key block has no BEGIN line for the mask to find: it is dropped here.
  if (into.keyOpen === id) {
    const end = keyBlockEnd(part)
    if (end === -1) return
    part = part.slice(end).trim()
  }
  if (leavesKeyBlockOpen(part)) into.keyOpen = id
  else delete into.keyOpen
  if (part) into.said = { text: part, at: timeOf(entry) ?? '' }
}

/** Gives the reply read so far to the prompt it answers, masked as a whole and then cut. */
export function endRead(into: SessionRead): SessionRead {
  const last = into.prompts.at(-1)
  if (last && into.said) {
    const reply = cutText(maskCapture(into.said.text), REPLY_MAX_CHARS)
    into.prompts[into.prompts.length - 1] = { ...last, reply, replyAt: into.said.at }
  }
  delete into.said
  return into
}

/** A kept prompt, under the masks of this version. */
const remasked = ({ at, text, reply, replyAt }: Prompt): Prompt => ({
  at,
  text: cutText(maskCapture(text), PROMPT_MAX_CHARS),
  ...(reply !== undefined ? { reply: cutText(maskCapture(reply), REPLY_MAX_CHARS) } : {}),
  ...(replyAt !== undefined ? { replyAt } : {})
})

/** Two records this far apart at most, with the same words, are one prompt. */
const SAME_PROMPT_MS = 2_000

/**
 * `into`, with the prompts of `other` it does not have, oldest first and the newest
 * {@link SESSION_PROMPTS_MAX}. `into` is what was just read and `other` what was already held.
 *
 * Two prompts are one when they have the same time, or the same words {@link SAME_PROMPT_MS} apart
 * at most, and each stands for one only. The words of `into` win; the reply that was said later
 * does.
 */
export function withKept<T extends SessionRead>(into: T, other: SessionRead): T {
  const rest = [...other.prompts]
  const twins: (Prompt | undefined)[] = []
  const near = (a: string, b: string): boolean =>
    Math.abs(Date.parse(a) - Date.parse(b)) <= SAME_PROMPT_MS
  const rules: ((a: Prompt, b: Prompt) => boolean)[] = [
    (a, b) => a.at === b.at && a.text === b.text,
    (a, b) => a.at === b.at,
    (a, b) => a.text === b.text && near(a.at, b.at)
  ]
  for (const same of rules) {
    into.prompts.forEach((prompt, i) => {
      if (twins[i]) return
      const found = rest.findIndex((old) => same(prompt, old))
      if (found >= 0) [twins[i]] = rest.splice(found, 1)
    })
  }
  const merged = into.prompts.map((prompt, i) => {
    const twin = twins[i]
    if (twin?.reply === undefined) return prompt
    if (prompt.reply !== undefined && (twin.replyAt ?? '') <= (prompt.replyAt ?? '')) return prompt
    const { reply, replyAt } = remasked(twin)
    return { ...prompt, reply, ...(replyAt !== undefined ? { replyAt } : {}) }
  })
  const prompts = [...merged, ...rest.map(remasked)]
    .sort((a, b) => byText(a.at, b.at))
    .slice(-SESSION_PROMPTS_MAX)
  const times = (...all: (string | null)[]): string[] =>
    all.filter((t): t is string => t !== null).sort()
  return {
    ...into,
    prompts,
    firstAt: times(into.firstAt, other.firstAt)[0] ?? null,
    lastAt: times(into.lastAt, other.lastAt).at(-1) ?? null
  }
}

/**
 * `record` without what `held`, the prompts its transcripts hold now, do not hold: a prompt, or its
 * reply. `only` says whether that was text no transcript brings back. Nothing is ever added.
 */
export function stillHeld<T extends SessionRead>(
  record: T,
  held: readonly Prompt[]
): { left: T; only: boolean } {
  // A prompt an older schema kept is its start alone.
  const holds = (now: string, kept: string): boolean =>
    now === kept || (kept.endsWith('…') && now.startsWith(kept.slice(0, -1)))
  const rest = [...held]
  const twins: (Prompt | undefined)[] = []
  for (const apart of [0, SAME_PROMPT_MS]) {
    record.prompts.forEach((kept, i) => {
      if (twins[i]) return
      const found = rest.findIndex(
        (now) =>
          holds(now.text, kept.text) && Math.abs(Date.parse(now.at) - Date.parse(kept.at)) <= apart
      )
      if (found >= 0) [twins[i]] = rest.splice(found, 1)
    })
  }
  // When the transcripts hold as many newer prompts as are kept, the size limit takes an older one.
  const times = [...new Set(held.map((p) => p.at))].sort()
  const floor = times.at(-SESSION_PROMPTS_MAX) ?? ''
  const prompts: Prompt[] = []
  let changed = false
  let only = false
  record.prompts.forEach((kept, i) => {
    const now = twins[i]
    if (!now) {
      changed = true
      only ||= kept.at >= floor
      return
    }
    const { reply, replyAt, ...words } = kept
    if (reply === undefined || holds(now.reply ?? '', reply)) {
      prompts.push(kept)
      return
    }
    changed = true
    // A later reply in the transcript has taken its place.
    only ||= (now.replyAt ?? '') <= (replyAt ?? '')
    prompts.push(words)
  })
  return { left: changed ? { ...record, prompts } : record, only }
}

/** Folds transcript lines into `into`, which it returns. {@link endRead} closes the read. */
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
    foldReply(entry, into)
    const text = typedText(entry)
    if (text === null || at === null) continue
    endRead(into)
    into.prompts.push({ at, text: cutText(text, PROMPT_MAX_CHARS) })
    if (into.prompts.length > SESSION_PROMPTS_MAX) into.prompts.shift()
  }
  return into
}

// ---- The file -------------------------------------------------------------------

const isPrompt = (v: unknown): boolean =>
  isObj(v) &&
  typeof v.at === 'string' &&
  typeof v.text === 'string' &&
  (v.reply === undefined || typeof v.reply === 'string')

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
        ...(s.keyOpen !== undefined ? { keyOpen: s.keyOpen } : {}),
        ...(s.refused ? { refused: true } : {}),
        // Last, so a line cut short still says which folder it came from.
        prompts: s.prompts.map(({ at, text, reply, replyAt }) => ({
          at,
          text,
          ...(reply !== undefined ? { reply } : {}),
          ...(replyAt !== undefined ? { replyAt } : {})
        }))
      })
    )
  }
  return `${out.join('\n')}\n`
}

/** A record an older schema wrote, masked again. What it lacks is read again from the transcript. */
function upgraded(v: unknown): IndexedSession | null {
  if (!isObj(v) || !Array.isArray(v.prompts) || !v.prompts.every(isPrompt)) return null
  const { sessionId, path, folder, born, firstAt, lastAt } = v
  if (typeof sessionId !== 'string' || typeof path !== 'string' || typeof folder !== 'string') {
    return null
  }
  const prompts = (v.prompts as Prompt[]).map(remasked)
  return {
    sessionId,
    path,
    folder,
    size: -1,
    mtimeMs: -1,
    born: typeof born === 'number' ? born : 0,
    offset: 0,
    mark: '',
    firstAt: typeof firstAt === 'string' ? firstAt : (prompts[0]?.at ?? null),
    lastAt: typeof lastAt === 'string' ? lastAt : (prompts.at(-1)?.at ?? null),
    prompts
  }
}

/** A text field of one line of an index file, also when the line was cut short after it. */
export function lineField(line: string, key: string): string | null {
  const found = new RegExp(`"${key}":("(?:[^"\\\\]|\\\\.)*")`).exec(line)
  try {
    return found ? (JSON.parse(found[1]) as string) : null
  } catch {
    return null
  }
}

const parsedLine = (line: string): unknown => {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

export interface ParsedIndex {
  schema: number
  sessions: IndexedSession[]
  /** A row could not be read: the sessions are the others. */
  damaged: boolean
}

/**
 * The sessions of an index of `checkout`, or null for what is not one. An older schema's are masked
 * again and marked to be read again; a newer one's are not read at all.
 */
export async function parseIndex(
  text: string,
  checkout: string,
  pause: () => Promise<unknown>
): Promise<ParsedIndex | null> {
  const lines = text.split('\n')
  // A last line with no end was cut short.
  let damaged = lines.pop() !== ''
  const head = parsedLine(lines[0] ?? '')
  if (!isObj(head) || typeof head.schema !== 'number' || head.checkout !== checkout) return null
  const { schema } = head
  const sessions: IndexedSession[] = []
  if (schema > PROMPT_INDEX_SCHEMA) return { schema, sessions, damaged: false }
  for (let i = 1; i < lines.length; i++) {
    if (i % PAGES_PER_PAUSE === 0) await pause()
    const row = parsedLine(lines[i])
    const session = schema < PROMPT_INDEX_SCHEMA ? upgraded(row) : isSession(row) ? row : null
    if (session) sessions.push(session)
    else damaged = true
  }
  return { schema, sessions, damaged }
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

/** The words of each phrasing that count. */
const wordsOfEach = (phrasings: readonly string[]): string[][] =>
  phrasings.map((phrasing) => queryWords(phrasing, ASKING_WORDS).keys)

/** How much of the prompts and replies is searched between two pauses. */
const SCAN_CHARS = 1 << 19

/** How many prompts are looked up between two pauses. */
const PROMPTS_PER_PAUSE = 1000

/** A JSON line, so a line break of the text is an escape and one record is one line. */
const asLine = (text: string): string => `${JSON.stringify(text)}\n`

/** The pieces a caller holds of the prompts: looked up, they spare the text being searched. */
export interface PromptWords {
  /** Whether there is room to hold them. */
  fit(): boolean
  /** The pieces of one session's prompts, in order, one line a prompt as `lineOf` gives it. */
  pieces<T extends { text: string; reply?: string }>(
    session: string,
    prompts: readonly T[],
    lineOf: (prompt: T) => string,
    pause: () => Promise<unknown>
  ): Promise<readonly Piece[]>
  /** For a session whose pieces are not looked at: what is held stays only if still of these. */
  keep(session: string, prompts: readonly { text: string; reply?: string }[]): void
  /** Every session of this search has been asked. */
  done(): void
}

/**
 * The prompts close to the query and to its other phrasings, best first, searched with what Claude
 * answered to each. The query's prompts that hold every word stay where {@link searchPrompts} has
 * them, at the top; every other follows by how rare the words are that its prompt and reply hold.
 *
 * One entry is one text, with every record that asked it, the older session first.
 */
export async function rankPrompts(
  sessions: readonly IndexedSession[],
  query: string,
  also: readonly string[],
  pause: () => Promise<unknown>,
  index?: PromptWords
): Promise<FoundPrompt[][]> {
  const asked = [query, ...also]
  const { words, queries } = unionOf(wordsOfEach(asked))
  const shown = queryWords(query, ASKING_WORDS).shown
  const own = queries[0]

  const records: { session: IndexedSession; prompt: Prompt }[] = []
  const ranked = ranking<number>(words.length, queries)
  const masks = new Map<number, number[]>()
  const needles = words.map((word) => Buffer.from(word))
  const look = !!index && canLookUp(needles) && index.fit()
  const width = Math.max(1, Math.ceil(words.length / 32))
  const scan = lineScanner(words)
  const lineOf = (prompt: Prompt): string =>
    asLine(prompt.reply === undefined ? prompt.text : `${prompt.text}\n${prompt.reply}`)
  const add = (record: number, mask: Uint32Array): void => {
    masks.set(record, Array.from(mask))
    ranked.add(mask, Date.parse(records[record].prompt.at), record)
  }
  let lines: string[] = []
  let length = 0
  let scanned = 0
  /** Searches the records not yet searched: a few at a time, so the process is given back. */
  const search = async (): Promise<void> => {
    const first = scanned
    // The lines at hand, not the records gathered: a session may go on past this batch.
    scanned += lines.length
    ranked.count(
      scan(Buffer.from(lines.join('')), (line, _start, _end, mask) => add(first + line, mask))
    )
    lines = []
    length = 0
    await pause()
  }
  let looked = 0
  for (const session of sessions) {
    let record = records.length
    for (const prompt of session.prompts) records.push({ session, prompt })
    if (!look) {
      // No pieces, a word longer than they keep, or no room: the text itself is searched.
      index?.keep(session.path, session.prompts)
      for (const prompt of session.prompts) {
        const line = lineOf(prompt)
        lines.push(line)
        length += line.length
        if (length >= SCAN_CHARS) await search()
      }
      continue
    }
    for (const piece of await index!.pieces(session.path, session.prompts, lineOf, pause)) {
      const held = new Uint32Array(piece.lines * width)
      lookUp(piece, needles, held, width)
      for (let line = 0; line < piece.lines; line++, record++) {
        const mask = held.subarray(line * width, (line + 1) * width)
        if (mask.some(Boolean)) add(record, mask)
      }
      ranked.count(piece.lines)
      looked += piece.lines
    }
    if (looked >= PROMPTS_PER_PAUSE) {
      looked = 0
      await pause()
    }
  }
  if (lines.length) await search()
  index?.done()

  interface Group {
    holders: FoundPrompt[]
    full: boolean
  }
  const groupsOf = (list: { record: number; full: boolean }[], taken: Set<string>): Group[] => {
    const groups = new Map<string, Group>()
    for (const { record, full } of list) {
      const { session, prompt } = records[record]
      if (taken.has(prompt.text)) continue
      const mask = masks.get(record)!
      const missing = shown.filter((_, at) => !holdsWord(mask, own[at]))
      const found = { session, prompt, line: 0, ...(missing.length ? { missing } : {}) }
      const group = groups.get(prompt.text)
      if (!group) groups.set(prompt.text, { holders: [found], full })
      else group.holders.push(found)
    }
    for (const group of groups.values()) {
      group.holders.sort((a, b) => older(a.session, b.session))
    }
    return [...groups.values()]
  }

  const leading = (await searchPrompts(sessions, query, pause)).filter(
    (holders) => !holders[0].missing
  )
  const taken = new Set(leading.map((holders) => holders[0].prompt.text))
  const [first, ...others] = await ranked.lists(pause)
  const lists: Group[][] = [
    [...leading.map((holders) => ({ holders, full: true })), ...groupsOf(first, taken)]
  ]
  for (const list of others) {
    // Each list may be long: the process is given back between them.
    await pause()
    lists.push(groupsOf(list, new Set()))
  }
  await pause()
  return mergeLists(
    lists,
    (group) => group.holders[0].prompt.text,
    (group) => group.full
  ).map((group) => group.holders)
}

/** The line of `text` that holds the most of `words`, from 1; 0 when none holds any. */
function bestLine(text: string, words: readonly string[]): number {
  if (!words.length) return 0
  let best = 0
  let most = 0
  const chunk = Buffer.from(text.split(/\r?\n/).map(asLine).join(''))
  lineScanner(words)(chunk, (line, _start, _end, mask) => {
    const held = words.filter((_, word) => holdsWord(mask, word)).length
    if (held > most) [best, most] = [line + 1, held]
  })
  return best
}

/** Whether a reply holds a word of the query or of another phrasing: what gets it quoted. */
export const repliesTo = (reply: string | undefined, asked: readonly string[]): boolean =>
  !!reply && quoteReply(reply, asked) !== null

/** Around the reply's words of the query, or else of another phrasing; nothing without one. */
function quoteReply(reply: string, asked: readonly string[]): string | null {
  const masked = maskCapture(reply)
  for (const phrasing of asked) {
    const line = bestLine(masked, queryWords(phrasing, ASKING_WORDS).keys)
    if (line) return cutText(maskCapture(around(masked, line, phrasing)), ANSWER_TEXT_MAX)
  }
  return null
}

/** Where in `line` the first word of the query stands, in characters. */
function firstWordAt(line: string, query: string): number {
  const keys = new Set(queryWords(query, ASKING_WORDS).keys)
  let at = -1
  const starts = (word: string): boolean =>
    keys.has(word) || [...keys].some((key) => key.length >= PREFIX_FROM && word.startsWith(key))
  for (const word of line.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
    if (queryWords(word[0]).keys.some(starts)) {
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

/** One found prompt as the answer gives it, with `also` the other phrasings it was searched by. */
export function quotePrompt(
  found: FoundPrompt,
  query: string,
  also: readonly string[] = []
): PromptHit {
  const text = maskCapture(found.prompt.text)
  // A prompt the ranking found has no line yet.
  const line = found.line || bestLine(text, queryWords(query, ASKING_WORDS).keys) || 1
  const quoted = around(text, line, query)
  const reply = found.prompt.reply ? quoteReply(found.prompt.reply, [query, ...also]) : null
  return {
    sessionId: found.session.sessionId,
    at: found.prompt.at,
    text: cutText(maskCapture(quoted), ANSWER_TEXT_MAX),
    ...(reply ? { reply } : {}),
    ...(found.missing ? { missing: found.missing } : {})
  }
}
