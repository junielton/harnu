/**
 * Memory U3 S-2 — the memory runner's decisions, as pure functions: what the model is shown, which
 * proposals are valid, what a proposal replaces, whether it applies by itself or waits for the
 * operator, and which weeks roll up. No clock, no file system, no environment: `today` and every
 * date are arguments. Spec: `docs/specs/2026-11-04-memory-u3-consolidation/spec.md`.
 *
 * Transcripts are untrusted. Nothing the model writes can lower a taint, skip a check or choose
 * `auto`: Harnu decides all three here.
 */

import { createHash } from 'node:crypto'
import {
  lintSecrets,
  MEMORY_ENTRY_MAX_CHARS,
  renderProvenance,
  type DigestMeta
} from '../mcp/memory-core'
import {
  looksLikePath,
  mintEntryId,
  normalizeWatch,
  WATCHES_MAX,
  WATCH_MAX_CHARS
} from '../mcp/memory-entries'
import {
  EVIDENCE_MAX,
  pickPageName,
  TYPED_PAGE_KINDS,
  TYPED_TITLE_MAX,
  type TypedPageKind
} from '../mcp/memory-pages-core'
import type { TranscriptEntry } from '../transcript-truth'
import {
  comparedBody,
  isChainParticipant,
  isNoiseEntry,
  normalizeBreaks,
  normalizedTitle,
  stripHidden
} from './seam'

export type Kind = TypedPageKind

export interface TickSignals {
  stopFailure: boolean
  noCommits: boolean
  unmetCriteria: boolean
  repeatDispatch: boolean
}

export type SpanSource = 'operator' | 'assistant' | 'tool' | 'digest'

export interface StagedInput {
  text: string
  digestPage: string
  date: string
  spans: Record<string, { source: SpanSource; text: string }>
  /** Transcript spans left out to fit the cap. */
  dropped: number
}

export interface LiveTarget {
  id: string
  page: string
  kind: Kind
  title: string
  watches: string[]
  author: 'human' | 'agent' | 'worker'
  validFrom: string
  bodyHash: string
}

/** A proposal as the reply carries it. Nothing in it is trusted, its types included. */
export interface RawProposal {
  kind: string
  title: string
  body: string
  evidence: string[]
  watches?: string[]
  supersedes?: string
}

export interface ValidProposal extends RawProposal {
  kind: Kind
  /** Computed by {@link validateProposal}, never read from the model. */
  taint?: 'tool-output'
}

export type ParkReason =
  | 'taken-back'
  | 'approval-on'
  | 'tainted'
  | 'rule'
  | 'risky-body'
  | 'supersedes-human-or-agent'
  | 'weak-match'

export type Refusal =
  | 'BAD_KIND'
  | 'BAD_TITLE'
  | 'BAD_BODY'
  | 'SECRET'
  | 'NO_EVIDENCE'
  | 'TOO_MUCH_EVIDENCE'
  | 'UNKNOWN_SPAN'
  | 'DUPLICATE'
  | 'PROPOSAL_LIMIT'

export interface SweepOutcome {
  digestPage: string
  proposal: RawProposal
  result: 'auto' | 'park' | 'refuse'
  reason: ParkReason | Refusal | 'clean'
  /** What it replaces (or would, once accepted). */
  targetId?: string
  /** The id of the page an `auto` outcome writes. */
  newId?: string
}

/** Most proposals of one reply that are considered. */
export const PROPOSALS_MAX = 8
/** Most characters of one staged input, header and digest included. */
export const TICK_INPUT_MAX_CHARS = 96_000
/** Most characters of one tool span. */
export const TOOL_SPAN_MAX_CHARS = 2_000
/** Most candidate targets named in the header. */
export const CANDIDATES_MAX = 30

// ---- The staged form ----------------------------------------------------------

/** What a reader does not see: ignorable code points and control characters, newline and tab aside. */
const INVISIBLE = /\p{Default_Ignorable_Code_Point}|(?![\n\t])\p{Cc}/gu

/** The CLI expands `@path` into the file, even inside a fence: a space after every `@` stops it. */
const noMentions = (text: string): string => text.replace(/@/g, '@ ')

/** A line that starts with three backticks, invisible characters before them or not. */
const FENCE_START = /^(?=(?:(?!\n)[\p{Cc}\p{Cf}])*```)/gmu

/** `text` without the half of a surrogate pair or the lone `@` a length cut can leave at its end. */
function cut(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max).replace(/[\uD800-\uDBFF@]$/, '')
}

/** A text as the model reads it and as every overlap check compares it. */
function stagedText(text: string, max = Infinity): string {
  return noMentions(cut(normalizeBreaks(text), max)).replace(FENCE_START, ' ')
}

/** A header value: staged, on one line. */
const headerValue = (text: string): string => noMentions(normalizeBreaks(text).replace(/\n+/g, ' '))

// ---- Spans --------------------------------------------------------------------

interface Span {
  id: string
  source: SpanSource
  text: string
}

/** A transcript span as it was said. Staging it is work, and a long transcript drops most spans. */
interface Said {
  id: string
  source: 'operator' | 'assistant' | 'tool'
  raw: string
}

const stagedSpan = ({ id, source, raw }: Said): Span => ({
  id,
  source,
  text: stagedText(raw, source === 'tool' ? TOOL_SPAN_MAX_CHARS : Infinity)
})

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Text that reaches a user line without the operator writing it: a command's output, a background
 * job's notice, another agent's message, or a turn Harnu injected (`[capy-…]` in older
 * transcripts), some of which carry what a page wrote. It is staged as tool output.
 */
const WRITTEN_BY_SOMETHING_ELSE =
  /^\s*(?:<(?:local-command-stdout|local-command-stderr|bash-stdout|bash-stderr|task-notification|teammate-message)\b|Another Claude session sent a message\b|\[(?:harnu|capy)-[a-z-]+\])/

/**
 * A multi-line paste as the CLI records it, inside a turn the operator otherwise typed. Harnu
 * pastes its own turns the same way, and what a person pastes can be a web page or a log, so none
 * of it counts as typed. The two tags carry one random id: the text inside cannot close it, and a
 * paste with no closing tag runs to the end. Splitting on it leaves the typed parts at every third
 * index and the pasted text two further on.
 */
const PASTE = /<pasted_content\b([^>]*)>([\s\S]*?)(?:<\/pasted_content\1>|$)/

/** A user turn's text as the parts the operator typed and the parts that are tool output. */
function userParts(text: string, typed: boolean): [source: 'operator' | 'tool', text: string][] {
  if (!typed || WRITTEN_BY_SOMETHING_ELSE.test(text)) return [['tool', text]]
  const split = text.split(PASTE)
  const parts: [source: 'operator' | 'tool', text: string][] = []
  for (let i = 0; i < split.length; i += 3) {
    const own = split[i].trim()
    parts.push([WRITTEN_BY_SOMETHING_ELSE.test(own) ? 'tool' : 'operator', own])
    parts.push(['tool', (split[i + 2] ?? '').trim()])
  }
  return parts
}

/**
 * Whether the CLI records the entry as typed by the operator (older lines record nothing). A
 * scheduled turn and a prompt a program sent carry no `origin` either, and nobody typed them: the
 * first was stored earlier, often by the model itself.
 */
function fromOperator(entry: Obj): boolean {
  if (entry.turnOrigin === 'scheduled') return false
  const origin = entry.origin
  if (origin === undefined || origin === null) return entry.turnOrigin !== 'sdk'
  return isObj(origin) && origin.kind === 'human'
}

function blocksOf(content: unknown): Obj[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  return Array.isArray(content) ? content.filter(isObj) : []
}

function contentBlocks(entry: Obj): Obj[] {
  return blocksOf(isObj(entry.message) ? entry.message.content : undefined)
}

/**
 * A message that arrived while the session was working is not a turn: it is an attachment. The same
 * record carries notices nobody typed, so it is the operator's only when it says so.
 */
function queuedMessage(entry: Obj): { blocks: Obj[]; typed: boolean } | null {
  const a = entry.type === 'attachment' && entry.uuid ? entry.attachment : null
  if (!isObj(a) || a.type !== 'queued_command') return null
  const typed =
    a.commandMode === 'prompt' && a.isMeta !== true && isObj(a.origin) && a.origin.kind === 'human'
  return { blocks: blocksOf(a.prompt), typed }
}

/** The text of a tool result: a string, or its `text` items. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(isObj)
    .map((b) => (b.type === 'text' && typeof b.text === 'string' ? b.text : ''))
    .filter(Boolean)
    .join('\n')
}

/**
 * The transcript as spans, in order: operator text, assistant text and tool results of the chain,
 * and the messages queued mid-turn. `tool_use` inputs and thinking are never staged. A subagent's
 * lines, the CLI's own injections and compact summaries say nothing anyone said, but their tool
 * results are still tool output.
 */
function transcriptSpans(transcript: readonly TranscriptEntry[]): Said[] {
  const spans: Said[] = []
  const counters = { operator: 0, assistant: 0, tool: 0 }
  const push = (source: keyof typeof counters, raw: string): void => {
    if (!raw.trim()) return
    spans.push({ id: `${source[0] === 'o' ? 'u' : source[0]}${++counters[source]}`, source, raw })
  }
  for (const entry of transcript) {
    const queued = queuedMessage(entry)
    if (!queued && (!isChainParticipant(entry) || entry.type === 'system')) continue
    if (isNoiseEntry(entry)) continue
    const unsaid =
      entry.isSidechain === true || entry.isMeta === true || entry.isCompactSummary === true
    const typed = queued ? queued.typed : fromOperator(entry)
    for (const block of queued?.blocks ?? contentBlocks(entry)) {
      if (block.type === 'tool_result' && entry.type === 'user') {
        push('tool', resultText(block.content))
      } else if (block.type === 'text' && typeof block.text === 'string' && !unsaid) {
        if (entry.type === 'assistant') push('assistant', block.text)
        else for (const [source, part] of userParts(block.text, typed)) push(source, part)
      }
    }
  }
  return spans
}

/** A turn nobody typed, at the start of any line. */
const NOT_TYPED_LINE = new RegExp(WRITTEN_BY_SOMETHING_ELSE.source, 'm')

/** A digest section's lines without the marks that quote, head or list them. */
const unquoted = (section: string): string =>
  normalizeBreaks(section).replace(/^[ \t]*(?:(?:[>#]|-(?=[ \t]))[ \t]*)+/gm, '')

/** A title and the lines that follow it up to the header line the writer puts under one. */
const TITLE_BLOCK = /^# [^\n]*(?:\n(?!_Session `)[^\n]*)*?(?=\n\n_Session `)/gm

/**
 * The digest split on its `## ` headings; the text before the first one is the title section.
 *
 * A section that can hold pasted text is staged as tool output, so it taints. `Left off` is the
 * session's last prompt; so is `Recap` when the writer had no summary (then no `Left off` follows
 * it); and the title can be that prompt, so it is always marked. The CLI records the last prompt
 * without the wrapper of a paste, so no marker is left to look for in these. Elsewhere a paste
 * wrapper, or a quoted turn nobody typed, marks the section. A line break inside a title opens no
 * section: the title is put back on one line first.
 *
 * A page holds one digest per write of the day, each with its own title, so each is judged on its
 * own, and the title of a later one falls in the last section of the one before it.
 */
function digestSpans(digest: string): Span[] {
  // On `\n` only, the break the writer quotes by: no other one in a prompt opens a section.
  const pieces = digest
    .replace(TITLE_BLOCK, (title) => title.replace(/\n+/g, ' '))
    .split(/(?<=\n)(?=##? )/)
  const heads = pieces.map((piece) => piece.split('\n', 1)[0].trim())
  const isTitle = (head: string): boolean => head.startsWith('# ')

  const prompt = pieces.map(() => false)
  for (let start = 0, end = 0; start < pieces.length; start = end) {
    end = start + 1
    while (end < pieces.length && !isTitle(heads[end])) end++
    const own = heads.slice(start, end)
    const leftOff = own.indexOf('## Left off')
    own.forEach((head, i) => {
      prompt[start + i] =
        isTitle(head) || head === '## Left off' || (head === '## Recap' && leftOff < i)
    })
  }

  const sections: { text: string; pasted: boolean }[] = []
  pieces.forEach((piece, i) => {
    const pasted =
      prompt[i] || piece.includes('<pasted_content') || NOT_TYPED_LINE.test(unquoted(piece))
    const open = sections.at(-1)
    if (open && !heads[i].startsWith('## ')) {
      open.text += piece
      open.pasted ||= pasted
    } else {
      sections.push({ text: piece, pasted })
    }
  })

  return sections
    .map((section) => ({ ...section, text: section.text.trim() }))
    .filter((section) => section.text)
    .map((section, i) => ({
      id: `d${i + 1}`,
      source: section.pasted ? 'tool' : 'digest',
      text: stagedText(section.text)
    }))
}

// ---- Candidate targets ----------------------------------------------------------

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

/** Shortest title word that counts as shared: shorter ones are in any digest. */
const SHARED_WORD_MIN = 4

const byNewest = (a: LiveTarget, b: LiveTarget): number =>
  b.validFrom.localeCompare(a.validFrom) || a.id.localeCompare(b.id)

/** Whether `text` (lowercased) names the watch: a path or a topic, never a piece of a longer one. */
function namesWatch(text: string, watch: string): boolean {
  const needle = watch.toLowerCase().replace(/\/+$/, '')
  if (!needle) return false
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(
    `(?<![\\p{L}\\p{N}_./-])${escaped}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`,
    'u'
  ).test(text)
}

/**
 * The call has no search, so this list is the model's only view of memory: the targets that share a
 * watch or a title word with the digest first, newest first, then the newest of the rest.
 */
function rankCandidates(candidates: readonly LiveTarget[], digest: string): LiveTarget[] {
  const text = digest.toLowerCase()
  const words = new Set(wordsOf(digest))
  const shares = new Map(
    candidates.map((c) => [
      c,
      c.watches.some((w) => namesWatch(text, w)) ||
        wordsOf(c.title).some((w) => w.length >= SHARED_WORD_MIN && words.has(w))
    ])
  )
  return [...candidates]
    .sort((a, b) => Number(shares.get(b)) - Number(shares.get(a)) || byNewest(a, b))
    .slice(0, CANDIDATES_MAX)
}

// ---- The staged input -----------------------------------------------------------

const BLOCK_SEPARATOR = '\n\n'

const fenced = (span: Span): string =>
  `\`\`\`untrusted id=${span.id} source=${span.source}\n${span.text}\n\`\`\``

/**
 * One tick's input, as the call receives it on stdin: a header, the digest spans, then the
 * transcript spans. Over the cap the oldest transcript spans go first; a digest that is still too
 * big loses its last sections. Span ids are numbered before anything is left out.
 */
export function buildTickInput(i: {
  repo: string
  sessionId: string
  digestPage: string
  date: string
  digestText: string
  transcript: TranscriptEntry[]
  signals: TickSignals
  candidates: LiveTarget[]
}): StagedInput {
  const rows = rankCandidates(i.candidates, i.digestText).map(
    (c) => `- ${headerValue(c.id)} · ${cut(headerValue(c.title), TYPED_TITLE_MAX)}`
  )
  const s = i.signals
  const header = (dropped: number, sectionsCut: number, shortened: boolean): string =>
    [
      `repo: ${headerValue(i.repo)}`,
      `session: ${headerValue(i.sessionId)}`,
      `digest: ${headerValue(i.digestPage)}`,
      `signals: stopFailure=${s.stopFailure} noCommits=${s.noCommits} unmetCriteria=${s.unmetCriteria} repeatDispatch=${s.repeatDispatch}`,
      `dropped transcript spans: ${dropped}`,
      ...(sectionsCut ? [`digest sections cut: ${sectionsCut}`] : []),
      ...(shortened ? ['digest section d1 shortened to fit'] : []),
      rows.length ? 'candidates (id · title):' : 'candidates: none',
      ...rows
    ].join('\n')

  const digest = digestSpans(i.digestText)
  const transcript = transcriptSpans(i.transcript)
  const sizeOf = (span: Span): number => fenced(span).length + BLOCK_SEPARATOR.length
  let digestSize = digest.reduce((n, span) => n + sizeOf(span), 0)
  let transcriptSize = 0
  let dropped = transcript.length
  let sectionsCut = 0
  let shortened = false
  const excess = (): number =>
    header(dropped, sectionsCut, shortened).length +
    digestSize +
    transcriptSize -
    TICK_INPUT_MAX_CHARS

  // The oldest spans are the ones left out, so they are taken from the newest until one no longer
  // fits, and the rest are never staged.
  const newest: Span[] = []
  while (dropped > 0) {
    const span = stagedSpan(transcript[dropped - 1])
    const size = header(dropped - 1, 0, false).length + digestSize + transcriptSize + sizeOf(span)
    if (size > TICK_INPUT_MAX_CHARS) break
    newest.push(span)
    transcriptSize += sizeOf(span)
    dropped--
  }
  while (sectionsCut < digest.length - 1 && excess() > 0) {
    digestSize -= sizeOf(digest[digest.length - 1 - sectionsCut++])
  }
  const kept = digest.slice(0, digest.length - sectionsCut)
  if (kept.length && excess() > 0) {
    shortened = true
    const only = kept[0]
    kept[0] = { ...only, text: cut(only.text, Math.max(0, only.text.length - excess())) }
  }

  const spans = [...kept, ...newest.reverse()]
  return {
    text: [header(dropped, sectionsCut, shortened), ...spans.map(fenced)].join(BLOCK_SEPARATOR),
    digestPage: i.digestPage,
    date: i.date,
    spans: Object.fromEntries(spans.map(({ id, source, text }) => [id, { source, text }])),
    dropped
  }
}

// ---- Validation -----------------------------------------------------------------

/** Shortest title, in characters, after the trim. */
const TITLE_MIN = 8
/** A title or body that shares this many characters with a tool span taints the proposal. */
const TAINT_RUN = 40

/** A text as overlap is measured: staged, without invisible characters, whitespace collapsed. */
const comparable = (text: string): string =>
  normalizeBreaks(noMentions(text)).replace(INVISIBLE, '').replace(/\s+/g, ' ').trim()

/** Whether one of `texts` shares a run of {@link TAINT_RUN} characters with any tool span. */
function sharesToolText(texts: readonly string[], staged: StagedInput): boolean {
  const runs = new Set<string>()
  for (const span of Object.values(staged.spans)) {
    if (span.source !== 'tool') continue
    const text = comparable(span.text)
    for (let i = 0; i + TAINT_RUN <= text.length; i++) runs.add(text.slice(i, i + TAINT_RUN))
  }
  return texts.map(comparable).some((text) => {
    for (let i = 0; i + TAINT_RUN <= text.length; i++) {
      if (runs.has(text.slice(i, i + TAINT_RUN))) return true
    }
    return false
  })
}

/**
 * A path or one word, as written: no space, no separator, nothing a reader does not see. A watch is
 * stored and recalled like a title, so a sentence is not one: what is no path is shorter than the
 * run that taints, and a path is checked for such a run.
 */
const isWatch = (watch: string): boolean =>
  watch.length <= (/[/.]/.test(watch) ? WATCH_MAX_CHARS : TAINT_RUN - 1) &&
  !/[\s,·]/.test(watch) &&
  watch.search(INVISIBLE) === -1

/**
 * Check one proposal of a reply against the input that was staged. The result is built field by
 * field, so nothing else the model wrote about its own proposal survives, and `taint` is computed
 * here: it cites a tool span, or its title, its body or a watch repeats one. A refusal never echoes
 * the text.
 */
export function validateProposal(
  raw: RawProposal,
  staged: StagedInput
): { ok: true; proposal: ValidProposal } | { ok: false; code: Refusal; reason: string } {
  const no = (code: Refusal, reason: string): { ok: false; code: Refusal; reason: string } => ({
    ok: false,
    code,
    reason
  })
  const given: Obj = isObj(raw) ? raw : {}

  const kind = TYPED_PAGE_KINDS.find((k) => k === given.kind)
  if (!kind) return no('BAD_KIND', `kind is one of ${TYPED_PAGE_KINDS.join(', ')}`)
  const title = typeof given.title === 'string' ? stripHidden(given.title).trim() : ''
  if (
    title.length < TITLE_MIN ||
    title.length > TYPED_TITLE_MAX ||
    normalizeBreaks(title).includes('\n')
  ) {
    return no('BAD_TITLE', `a title is one line of ${TITLE_MIN} to ${TYPED_TITLE_MAX} characters`)
  }
  const body = typeof given.body === 'string' ? stripHidden(given.body) : ''
  if (!body.trim() || body.length > MEMORY_ENTRY_MAX_CHARS) {
    return no('BAD_BODY', `a body is 1 to ${MEMORY_ENTRY_MAX_CHARS} characters`)
  }
  const asWritten = Array.isArray(given.watches)
    ? given.watches.filter((w): w is string => typeof w === 'string')
    : []
  // What is not a watch is dropped, never a reason to refuse the proposal.
  // One that normalizes to nothing is out before the cap, so every watch kept is one checked.
  const paths = [...new Set(asWritten.map((w) => w.trim()).filter(isWatch))].filter(normalizeWatch)
  const watches = paths.map(normalizeWatch).slice(0, WATCHES_MAX)
  // The watches as written, the dropped ones too: a secret anywhere refuses the proposal.
  for (const text of [title, body, asWritten.join('\n')]) {
    const secret = lintSecrets(text)
    if (!secret.ok) return no('SECRET', `it looks like it holds a secret (${secret.kind})`)
  }
  const cited: unknown[] = Array.isArray(given.evidence) ? given.evidence : []
  if (cited.length === 0) return no('NO_EVIDENCE', 'it cites no span')
  if (cited.length > EVIDENCE_MAX) {
    return no('TOO_MUCH_EVIDENCE', `it cites more than ${EVIDENCE_MAX} spans`)
  }
  const evidence = cited.filter(
    (id): id is string => typeof id === 'string' && Object.hasOwn(staged.spans, id)
  )
  if (evidence.length !== cited.length) return no('UNKNOWN_SPAN', 'it cites a span not staged')

  const tainted =
    evidence.some((id) => staged.spans[id].source === 'tool') ||
    sharesToolText([title, body, ...paths.slice(0, WATCHES_MAX)], staged)
  return {
    ok: true,
    proposal: {
      kind,
      title,
      body,
      evidence,
      ...(watches.length ? { watches } : {}),
      ...(typeof given.supersedes === 'string' && given.supersedes
        ? { supersedes: given.supersedes }
        : {}),
      ...(tainted ? { taint: 'tool-output' as const } : {})
    }
  }
}

// ---- What a proposal replaces ---------------------------------------------------

/**
 * A body's identity: the provenance stamp (and a `decisions.md` entry's meta line) stripped,
 * whitespace collapsed, sha256 hex. Every builder of a {@link LiveTarget} uses it.
 */
export function bodyHash(body: string): string {
  return createHash('sha256').update(comparedBody(body)).digest('hex')
}

export { normalizedTitle, stripHidden }

/** A live target a proposal replaces, and how it was found. */
export interface SupersedeMatch {
  target: LiveTarget
  via: 'named' | 'title' | 'watches'
  /**
   * Too little says this is the page being replaced: the titles differ and one watch is shared,
   * a topic word or a path that other live pages of the kind also have. Not enumerable: what a
   * match is, is its target and how it was found.
   */
  readonly weak?: boolean
}

/**
 * The live target a proposal replaces, or the one it merely repeats. The model's `supersedes` is a
 * hint: it counts only when that target is live, of the same kind, and also matches by title or by
 * a shared watch. Else the same-kind target with an equal title, else the one sharing the most
 * watches; ties go to the newest.
 */
export function matchSupersede(
  p: ValidProposal,
  live: LiveTarget[]
): SupersedeMatch | { duplicate: LiveTarget } | null {
  const sameKind = live.filter((t) => t.kind === p.kind).sort(byNewest)
  const title = normalizedTitle(p.title)
  const sameTitle = (t: LiveTarget): boolean => title !== '' && normalizedTitle(t.title) === title

  const hash = bodyHash(p.body)
  const duplicate = sameKind.find((t) => sameTitle(t) && t.bodyHash === hash)
  if (duplicate) return { duplicate }

  const watches = new Set((p.watches ?? []).map(normalizeWatch))
  const has = (t: LiveTarget, watch: string): boolean =>
    t.watches.map(normalizeWatch).includes(watch)
  const sharedWatches = (t: LiveTarget): string[] => [...watches].filter((w) => has(t, w))
  const shared = (t: LiveTarget): number => sharedWatches(t).length

  const matched = (target: LiveTarget, via: SupersedeMatch['via']): SupersedeMatch => {
    const [only, ...more] = sharedWatches(target)
    const weak =
      !sameTitle(target) &&
      only !== undefined &&
      more.length === 0 &&
      (!looksLikePath(only) || sameKind.filter((t) => has(t, only)).length > 1)
    return Object.defineProperty<SupersedeMatch>({ target, via }, 'weak', { value: weak })
  }

  const named = sameKind.find((t) => t.id === p.supersedes)
  if (named && (sameTitle(named) || shared(named) > 0)) return matched(named, 'named')
  const titled = sameKind.find(sameTitle)
  if (titled) return matched(titled, 'title')
  // The sort is stable, so equal counts keep the newest first.
  const [watched] = [...sameKind].sort((a, b) => shared(b) - shared(a))
  return watched && shared(watched) > 0 ? matched(watched, 'watches') : null
}

// ---- Apply or park --------------------------------------------------------------

/** What an injected directive needs: a URL, a command line, a tool-call shape, a code block. */
const RISKY: readonly RegExp[] = [
  /https?:\/\/|www\./i,
  /^\s*(\$|#|>|PS>)\s/m,
  /mcp__|Bash\(|<\/?tool/,
  /^\s*(```|~~~)/m
]

/** Full-width and invisible characters must not spell past the patterns. */
function isRisky(text: string): boolean {
  const plain = normalizeBreaks(text).normalize('NFKC').replace(INVISIBLE, '')
  return RISKY.some((pattern) => pattern.test(plain))
}

/**
 * Whether a proposal writes itself or waits for the operator. Each condition is checked in order and
 * the first that fails names the park. The caller refuses a duplicate before asking.
 */
export function applyDecision(
  p: ValidProposal,
  match: ReturnType<typeof matchSupersede>,
  ctx: { approvalOn: boolean; takenBack?: boolean }
): { decision: 'auto'; reason: 'clean' } | { decision: 'park'; reason: ParkReason } {
  const park = (reason: ParkReason): { decision: 'park'; reason: ParkReason } => ({
    decision: 'park',
    reason
  })
  // The operator said no to this once: that is what they need to hear, whatever else holds it.
  if (ctx.takenBack) return park('taken-back')
  if (ctx.approvalOn) return park('approval-on')
  if (p.taint) return park('tainted')
  if (p.kind === 'rule') return park('rule')
  // A watch is stored with `-` for every space, so a command line is looked for with the spaces back.
  const watches = (p.watches ?? []).flatMap((w) => [w, w.replace(/-/g, ' ')])
  if ([p.title, p.body, ...watches].some(isRisky)) return park('risky-body')
  // Consolidation never silently retires what a person or a session wrote (D-7).
  if (match && 'target' in match && match.target.author !== 'worker') {
    return park('supersedes-human-or-agent')
  }
  // Last, so that no proposal that parks for another reason changes it.
  if (match && 'target' in match && match.weak) return park('weak-match')
  return { decision: 'auto', reason: 'clean' }
}

/** The links a page is written with: its digest. The span ids stay in the proposal log. */
export function evidenceLinks(_p: ValidProposal, digestPage: string): string[] {
  return [`[[${digestPage}]]`]
}

/**
 * Several ticks in a row, in memory: each step's proposals are decided against one snapshot of the
 * live targets, and what applied by itself is live, in place of what it replaced, for the next step.
 */
export function simulateSweep(
  steps: { staged: StagedInput; raw: RawProposal[] }[],
  live: LiveTarget[],
  ctx: { approvalOn: boolean }
): SweepOutcome[] {
  const outcomes: SweepOutcome[] = []
  // Ids and file names stay taken after a supersede: nothing is ever removed.
  const ids = new Set(live.map((t) => t.id))
  const names = new Set(live.map((t) => t.page.replace(/^pages\//, '')))
  let snapshot = [...live]

  for (const { staged, raw } of steps) {
    const written: LiveTarget[] = []
    const replaced = new Set<string>()
    // One snapshot per reply, so a proposal the reply makes twice is caught here.
    const seen = new Set<string>()
    raw.forEach((proposal, index) => {
      const outcome = (
        result: SweepOutcome['result'],
        reason: SweepOutcome['reason'],
        extra: Pick<SweepOutcome, 'targetId' | 'newId'> = {}
      ): void => {
        outcomes.push({ digestPage: staged.digestPage, proposal, result, reason, ...extra })
      }
      if (index >= PROPOSALS_MAX) return outcome('refuse', 'PROPOSAL_LIMIT')
      const checked = validateProposal(proposal, staged)
      if (!checked.ok) return outcome('refuse', checked.code)
      const p = checked.proposal
      const twin = [p.kind, normalizedTitle(p.title), bodyHash(p.body)].join('\n')
      const match = matchSupersede(p, snapshot)
      if (seen.has(twin) || (match && 'duplicate' in match)) return outcome('refuse', 'DUPLICATE')
      seen.add(twin)
      const decided = applyDecision(p, match, ctx)
      const extra = match ? { targetId: match.target.id } : {}
      if (decided.decision === 'park') return outcome('park', decided.reason, extra)

      const id = mintEntryId(`${p.title}\n${p.body}`, staged.date, ids)
      const name = pickPageName(p.kind, p.title, names)
      ids.add(id)
      names.add(name)
      if (match) replaced.add(match.target.id)
      written.push({
        id,
        page: `pages/${name}`,
        kind: p.kind,
        title: p.title,
        watches: p.watches ?? [],
        author: 'worker',
        validFrom: staged.date,
        bodyHash: bodyHash(p.body)
      })
      outcome('auto', decided.reason, { ...extra, newId: id })
    })
    snapshot = [...snapshot.filter((t) => !replaced.has(t.id)), ...written]
  }
  return outcomes
}

// ---- Weekly rollups -------------------------------------------------------------

/** A week rolls up once its last day is more than this many days before today (D-5). */
const ROLLUP_AFTER_DAYS = 30
const DAY_MS = 86_400_000
const DIGEST_FILE = /^(\d{4}-\d{2}-\d{2})-[A-Za-z0-9]+$/

/** A digest named by file, path or page id, as its file name without `.md`. */
const stemOf = (name: string): string => name.slice(name.lastIndexOf('/') + 1).replace(/\.md$/, '')

/** A calendar date as days since 1970-01-01, or null when it is not one. */
function dayNumber(date: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const ms = Date.parse(`${date}T00:00:00Z`)
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== date ? null : ms / DAY_MS
}

/** The ISO week a day is in, and that week's Sunday. A week belongs to its Thursday's year. */
function isoWeek(day: number): { week: string; lastDay: number } {
  // Day 0 was a Thursday; Monday is 0 here.
  const thursday = day - ((day + 3) % 7) + 3
  const year = new Date(thursday * DAY_MS).getUTCFullYear()
  const number = Math.floor((thursday - Date.UTC(year, 0, 1) / DAY_MS) / 7) + 1
  return { week: `${year}-W${String(number).padStart(2, '0')}`, lastDay: thursday + 3 }
}

/**
 * The weeks to fold into one page each, oldest first, with the page ids of their digests. A week is
 * taken when it closed more than 30 days ago and none of its digests still waits to be
 * consolidated: past the watermark and dated `backfillFrom` or later. Only `YYYY-MM-DD-<id>` files
 * are digests, so a rollup page is never taken.
 */
export function planRollup(
  digests: DigestMeta[],
  i: { today: string; watermark: string | null; backfillFrom: string }
): { week: string; digests: string[] }[] {
  const today = dayNumber(i.today)
  if (today === null) return []
  const watermark = i.watermark === null ? null : stemOf(i.watermark)
  const weeks = new Map<string, { lastDay: number; pages: string[]; waits: boolean }>()
  for (const d of digests) {
    const stem = stemOf(d.file)
    const date = DIGEST_FILE.exec(stem)?.[1]
    const day = date ? dayNumber(date) : null
    if (date === undefined || day === null) continue
    const { week, lastDay } = isoWeek(day)
    const found = weeks.get(week) ?? { lastDay, pages: [], waits: false }
    found.pages.push(`sessions/${stem}`)
    if ((watermark === null || stem > watermark) && date >= i.backfillFrom) found.waits = true
    weeks.set(week, found)
  }
  return [...weeks]
    .filter(([, w]) => !w.waits && today - w.lastDay > ROLLUP_AFTER_DAYS)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([week, w]) => ({ week, digests: w.pages.sort() }))
}

/** One digest's line of a week's page, and the archived file it links. */
const ROLLUP_ROW = /^- \d{4}-\d{2}-\d{2} · .* · \[\[(archive\/[^\]]+)\]\]\s*$/
const NO_BRANCH = 'no branch'

const oneLine = (text: string): string => normalizeBreaks(text).replace(/\n+/g, ' ')

const rollupRow = (d: DigestMeta): string =>
  [
    `- ${d.date}`,
    d.sessionShort,
    oneLine(d.title),
    oneLine(d.branch ?? NO_BRANCH),
    `[[archive/${stemOf(d.file)}]]`
  ].join(' · ')

/** The counts, read off the lines themselves: a title may hold the separator, a branch cannot. */
function rollupHeading(week: string, rows: readonly string[]): string {
  const branches = new Set(rows.map((row) => row.split(' · ').at(-2)))
  branches.delete(NO_BRANCH)
  const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`
  return `# Rollup ${week} · ${count(rows.length, 'digest', 'digests')} · ${count(branches.size, 'branch', 'branches')}`
}

/** A week's page: the counts, one line per digest linking its archived file, and the stamp. */
export function renderRollup(week: string, digests: DigestMeta[], at: string): string {
  const rows = [...digests]
    .sort((a, b) => stemOf(a.file).localeCompare(stemOf(b.file)))
    .map(rollupRow)
  return [
    rollupHeading(week, rows),
    '',
    ...rows,
    '',
    renderProvenance({ author: 'worker', at }),
    ''
  ].join('\n')
}

/** The archived files a week's page links, one per digest it lists. */
export const rollupLinks = (page: string): string[] =>
  page.split(/\r?\n/).flatMap((line) => ROLLUP_ROW.exec(line)?.[1] ?? [])

/**
 * The week's page with these digests in it: each one it does not link yet gains a line, in date
 * order, the heading counts again, and every line it held stays. Null when it lists them all.
 */
export function mergeRollup(
  existing: string | null,
  week: string,
  digests: DigestMeta[],
  at: string
): string | null {
  if (existing === null) return renderRollup(week, digests, at)
  const eol = existing.includes('\r\n') ? '\r\n' : '\n'
  const lines = existing.split(/\r?\n/)
  const listed = new Set(rollupLinks(existing))
  const added = digests
    .filter((d) => !listed.has(`archive/${stemOf(d.file)}`))
    .map(rollupRow)
    .sort()
  if (added.length === 0) return null

  const rows = lines.filter((line) => ROLLUP_ROW.test(line))
  const merged: string[] = []
  let next = 0
  let seen = 0
  for (const line of lines) {
    const isRow = ROLLUP_ROW.test(line)
    while (isRow && next < added.length && added[next] < line) merged.push(added[next++])
    merged.push(line)
    if (isRow && ++seen === rows.length) while (next < added.length) merged.push(added[next++])
  }
  const heading = rollupHeading(week, [...rows, ...added])
  const top = merged.findIndex((line) => line.startsWith('# Rollup '))
  if (top >= 0) merged[top] = heading
  if (rows.length === 0)
    merged.splice(top + 1, 0, ...(top >= 0 ? [''] : [heading, '']), ...added, '')
  else if (top < 0) merged.unshift(heading, '')
  return merged.join(eol)
}
