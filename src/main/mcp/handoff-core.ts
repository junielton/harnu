/**
 * The typed handoff (memory U2, spec F-4): what `hot.md` holds once it is derived instead of
 * written. Pure: the shell (`memory-handoff.ts`) reads git, the memory files, the mission record
 * and the PR cache, and everything that decides what the page says lives here.
 *
 * Two rules hold over the whole page. No user prompt is ever copied: `Last session` and its
 * `Next action` rung read the digest's `Open questions` and `Last message` only, never its
 * `Recap` or `Left off`. And a copied value stays on its own line, so a branch name or a card
 * title can neither open a section nor close the Notes block.
 */

import en from '../handoff-labels/en.json'
import ptBR from '../handoff-labels/pt-BR.json'
import { createHash } from 'node:crypto'
import { entryMatches, isLive, type ParsedEntry } from './memory-entries'
import { sanitizeQuoted } from './secret-patterns'

export interface HandoffLabels {
  title: string
  branch: string
  pullRequest: string
  filesTouched: string
  nextAction: string
  lastSession: string
  openQuestions: string
  failedApproaches: string
  recentDecisions: string
  branchesInFlight: string
  notes: string
  base: string
  commitsAhead: string
  uncommitted: string
  last: string
  lastKnown: string
  ci: string
  minAgo: string
  hoursAgo: string
  daysAgo: string
  you: string
}

export interface HandoffBranch {
  name: string
  base: string
  ahead: number
  uncommitted: number
  lastCommit?: { shortHash: string; subject: string; at: string }
}

export interface HandoffPr {
  number: number
  title: string
  state: 'open' | 'merged' | 'closed'
  ci: 'green' | 'red' | 'running' | 'unknown'
  observedAt: string
}

export type NextSource = 'mission' | 'card' | 'pr' | 'uncommitted' | 'session'

export interface LastSession {
  conclusion: string
  questions: string[]
  page: string
  /** When it was written; set only on a quote borrowed from an earlier session. */
  at?: string
}

export interface HandoffInput {
  now: string
  sessionId: string
  locale: string
  labels: HandoffLabels
  branch?: HandoffBranch
  pr?: HandoffPr
  files: Array<{ path: string; added: number; deleted: number }>
  next: { text: string; source: NextSource } | null
  lastSession?: LastSession
  questions: Array<{ id: string; text: string; origin: string }>
  failed: Array<{ text: string; ref: string }>
  /** `page` is where the decision is written; `decisions` when not set. */
  decisions: Array<{ id: string; text: string; page?: string }>
  inFlight: Array<{ branch: string; card: string; title: string; pr?: number }>
  notes: string
}

export interface NextSources {
  mission?: { id: string; step: string; title: string; ask?: string }
  card?: { slug: string; line: string }
  pr?: HandoffPr
  uncommitted: number
  lastSession?: LastSession
}

export const HANDOFF_MAX_CHARS = 7_000
export const NOTES_BEGIN = '<!-- harnu:notes:begin -->'
export const NOTES_END = '<!-- harnu:notes:end -->'
/** The Notes block's cap (JavaScript string length). */
export const NOTES_MAX_CHARS = 1_200

/** Row caps of the F-4 sections, and what the overflow order cuts two of them to. */
const FILES_MAX = 15
const FILES_CUT = 5
const QUESTIONS_MAX = 5
const QUESTIONS_CUT = 2
const FAILED_MAX = 3
const DECISIONS_MAX = 5
const IN_FLIGHT_MAX = 5
/** The last overflow step: every line outside Notes. */
const LINE_CUT = 160
/** `Next action` is two lines at most. */
const NEXT_MAX = 320
/** The `Last session` quote, and the `Next action` it can stand in for (quotes included). */
const CONCLUSION_MAX = 300
const SESSION_NEXT_MAX = 160
/** How far the overflow order goes. */
const OVERFLOW_STEPS = 7

const LABELS: Record<string, HandoffLabels> = { en, 'pt-BR': ptBR }

/** The label file of `locale`; an unknown locale is `en`. */
export function handoffLabelsFor(locale: string): { locale: string; labels: HandoffLabels } {
  return Object.hasOwn(LABELS, locale)
    ? { locale, labels: LABELS[locale] }
    : { locale: 'en', labels: LABELS.en }
}

/** A copied value made fit for one line: no newline, no HTML comment edge. */
function line(text: string): string {
  return text
    .replace(/\s*[\r\n]+\s*/g, ' ')
    .replace(/<!--|-->/g, ' ')
    .trim()
}

/** A copied value that sits between backticks. */
const code = (text: string): string => `\`${line(text).replace(/`/g, "'")}\``

/** `text` within `max` characters; a cut one ends in an ellipsis. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…`
}

/** Like {@link clip}, but the cut falls on a word boundary when there is one. */
function clipWords(text: string, max: number): string {
  if (text.length <= max) return text
  const head = text.slice(0, max)
  const space = head.lastIndexOf(' ')
  return space > 0 && space < max ? `${head.slice(0, space)}…` : clip(text, max)
}

const isoSeconds = (at: string): string => new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z')
const clock = (at: string): string => new Date(at).toISOString().slice(11, 16)

/** `<n> min ago` under an hour, `<n> h ago` under two days, else `<n> d ago`. */
function age(at: string, now: string, labels: HandoffLabels): string {
  const minutes = Math.max(0, Math.floor((Date.parse(now) - Date.parse(at)) / 60_000))
  if (minutes < 60) return `${minutes} ${labels.minAgo}`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours} ${labels.hoursAgo}`
  return `${Math.floor(hours / 24)} ${labels.daysAgo}`
}

function branchLine(b: HandoffBranch, input: HandoffInput): string {
  const { labels } = input
  const parts = [code(b.name)]
  if (b.base) parts.push(`${labels.base} ${code(b.base)}`, `${b.ahead} ${labels.commitsAhead}`)
  if (b.lastCommit) {
    const c = b.lastCommit
    parts.push(
      `${labels.last} ${code(c.shortHash)} ${line(c.subject)} (${age(c.at, input.now, labels)})`
    )
  }
  parts.push(`${b.uncommitted} ${labels.uncommitted}`)
  return parts.join(' · ')
}

function prLine(pr: HandoffPr, labels: HandoffLabels): string {
  const ci = pr.ci === 'unknown' ? '' : ` · ${labels.ci} ${pr.ci}`
  return `#${pr.number} ${line(pr.title)} — ${pr.state}${ci} (${labels.lastKnown} ${clock(pr.observedAt)})`
}

/** The page at overflow step `step` (0 cuts nothing). */
function render(input: HandoffInput, step: number): string {
  const { labels } = input
  const sections: string[] = []
  const add = (heading: string, lines: string[], always = false): void => {
    if (lines.length === 0 && !always) return
    const shown = step >= OVERFLOW_STEPS ? lines.map((l) => clip(l, LINE_CUT)) : lines
    sections.push(`## ${heading}\n\n${shown.join('\n')}`)
  }
  const last = input.lastSession

  if (input.branch) add(labels.branch, [branchLine(input.branch, input)])
  if (input.pr) add(labels.pullRequest, [prLine(input.pr, labels)])
  add(
    labels.filesTouched,
    input.files
      .slice(0, step >= 5 ? FILES_CUT : FILES_MAX)
      .map((f) => `- ${line(f.path)} (+${f.added} −${f.deleted})`)
  )
  add(labels.nextAction, [`- ${input.next ? clip(line(input.next.text), NEXT_MAX) : '—'}`], true)
  if (step < 4 && last && line(last.conclusion)) {
    const old = last.at ? ` · ${age(last.at, input.now, labels)}` : ''
    add(labels.lastSession, [
      `> ${clipWords(line(last.conclusion), CONCLUSION_MAX)} ([[${line(last.page)}]])${old}`
    ])
  }
  const questions = [
    ...input.questions,
    ...(last?.questions ?? []).map((text) => ({ id: '', text, origin: 'session' }))
  ]
  add(
    labels.openQuestions,
    questions
      .slice(0, step >= 6 ? QUESTIONS_CUT : QUESTIONS_MAX)
      .map((q) => `- ${q.id ? `${line(q.id)} ` : ''}${line(q.text)} (${line(q.origin)})`)
  )
  if (step < 3)
    add(
      labels.failedApproaches,
      input.failed
        .slice(0, FAILED_MAX)
        .map((f) => `- ${line(f.text)}${f.text.includes(f.ref) ? '' : ` (${line(f.ref)})`}`)
    )
  if (step < 2)
    add(
      labels.recentDecisions,
      input.decisions
        .slice(0, DECISIONS_MAX)
        .map((d) => `- ${d.id} · ${line(d.text)} ([[${d.page ?? 'decisions'}]])`)
    )
  if (step < 1)
    add(
      labels.branchesInFlight,
      input.inFlight.slice(0, IN_FLIGHT_MAX).map((r) => {
        const about = line(`${r.card} ${r.title}`)
        const pr = r.pr === undefined ? '' : ` · PR #${r.pr}`
        return `- ${line(r.branch)}${about ? ` — ${about}` : ''}${pr}`
      })
    )

  const date = isoSeconds(input.now).slice(0, 10)
  const title = input.branch
    ? `${labels.title} — ${line(input.branch.name)} · ${date}`
    : `${labels.title} — ${date}`
  const notes = [NOTES_BEGIN, ...(input.notes ? [input.notes] : []), NOTES_END].join('\n')
  const head = step >= OVERFLOW_STEPS ? clip(`# ${title}`, LINE_CUT) : `# ${title}`
  return [head, ...sections, `## ${labels.notes}\n\n${notes}`].join('\n\n') + '\n'
}

/**
 * The whole page: frontmatter, body and the Notes block. The `> provenance:` stamp belongs to
 * the writer. The body stays within {@link HANDOFF_MAX_CHARS} by taking the F-4 overflow steps
 * one at a time; the title, Branch, Pull request, Next action and Notes are never dropped.
 */
export function deriveHandoff(input: HandoffInput): string {
  let body = render(input, 0)
  for (let step = 1; step <= OVERFLOW_STEPS && body.trimEnd().length > HANDOFF_MAX_CHARS; step++)
    body = render(input, step)
  const frontmatter = [
    '---',
    'kind: handoff',
    'schema: 1',
    `generated: ${isoSeconds(input.now)}`,
    `session: ${line(input.sessionId)}`,
    ...(input.branch ? [`branch: ${line(input.branch.name)}`] : []),
    `locale: ${input.locale}`,
    '---'
  ].join('\n')
  return `${frontmatter}\n\n${body}`
}

/** The first sentence of `text`. */
const firstSentence = (text: string): string => /^.*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text

/**
 * `Next action`, by the F-4 priority: the mission's step, the card's first unchecked line, an
 * open PR whose CI is red or running, uncommitted changes, then what the last session left (its first
 * open question, else the first sentence of its conclusion). Null when there is none of these.
 */
export function pickNext(sources: NextSources, labels: HandoffLabels): HandoffInput['next'] {
  const { mission, card, pr, uncommitted, lastSession } = sources
  if (mission) {
    const ask = mission.ask ? ` · ${labels.you} ${mission.ask}` : ''
    return {
      source: 'mission',
      text: line(`Mission ${mission.id} step ${mission.step}: ${mission.title}${ask}`)
    }
  }
  if (card) return { source: 'card', text: line(`${card.line} (card ${card.slug})`) }
  // The source keeps merged and closed PRs too, and their checks are nothing left to act on.
  if (pr && pr.state === 'open' && (pr.ci === 'red' || pr.ci === 'running'))
    return { source: 'pr', text: line(`PR #${pr.number} ${pr.title}: ${labels.ci} ${pr.ci}`) }
  if (uncommitted > 0)
    return { source: 'uncommitted', text: `${uncommitted} ${labels.uncommitted}` }
  const said = lastSession?.questions[0] ?? firstSentence(line(lastSession?.conclusion ?? ''))
  if (!line(said)) return null
  return { source: 'session', text: `"${clipWords(line(said), SESSION_NEXT_MAX - 2)}"` }
}

/** The line a digest entry opens with, under its title. */
const DIGEST_HEADER = /^_Session `[0-9a-f]+`.* · auto-digest · evidence: /

/** The quoted lines under `## <heading>`, without their `> ` mark. */
function quoted(lines: string[], heading: string): string[] {
  const at = lines.indexOf(`## ${heading}`)
  if (at === -1) return []
  const out: string[] = []
  for (let i = at + 2; i < lines.length && lines[i].startsWith('>'); i++)
    out.push(lines[i].replace(/^> ?/, ''))
  return out
}

/**
 * What the newest entry of a session's digest page says it concluded and left open: its
 * `Last message` (the assistant's words) and its `Open questions`, masked again. Nothing else on
 * the page is read. Undefined when the entry has neither.
 */
export function lastSessionFromDigest(content: string, page: string): LastSession | undefined {
  const all = content.split(/\r?\n/)
  let start = all.length - 1
  while (start >= 0 && !DIGEST_HEADER.test(all[start])) start--
  if (start < 0) return undefined
  const lines = all.slice(start)
  const conclusion = sanitizeQuoted(quoted(lines, 'Last message').join('\n')).trim()
  const questions = quoted(lines, 'Open questions')
    .map((l) => sanitizeQuoted(l.replace(/^- /, '')).trim())
    .filter(Boolean)
  if (!conclusion && questions.length === 0) return undefined
  return { conclusion, questions, page }
}

/** Branch words that say nothing about the work. */
const BRANCH_STOPWORDS = new Set(['card', 'feat', 'fix', 'chore', 'docs'])

/** The words of a branch name that can match a decision's topic watches. */
export function branchWords(name: string): string[] {
  return name
    .split(/[/\-_.]/)
    .map((w) => w.toLowerCase())
    .filter((w) => w.length > 2 && !/^\d+$/.test(w) && !BRANCH_STOPWORDS.has(w))
}

/** One decision of the memory: an entry of `decisions.md`, or a typed decision page. */
export type DecisionEntry = ParsedEntry & { page: string }

/**
 * The live decisions, at most five: those whose `watches` overlap the files or the branch words
 * first, then the newest. A replaced entry appears again once its replacement is in `retracted`.
 */
export function rankDecisions(
  decisions: readonly DecisionEntry[],
  retracted: ReadonlySet<string>,
  query: { paths: string[]; topics: string[] }
): HandoffInput['decisions'] {
  return decisions
    .map((e, at) => ({
      e,
      at,
      matched: !!e.meta.watches && entryMatches(e.meta.watches, query)
    }))
    .filter(({ e }) => isLive(e, retracted))
    .sort(
      (a, b) =>
        Number(b.matched) - Number(a.matched) ||
        (b.e.meta.validFrom ?? '').localeCompare(a.e.meta.validFrom ?? '') ||
        b.at - a.at
    )
    .slice(0, DECISIONS_MAX)
    .map(({ e }) => ({ id: e.meta.id, text: e.title, page: e.page }))
}

/** The key a branch's snapshot is stored under; `_` with no branch. Never holds the name. */
export function branchKeyOf(rawName: string): string {
  if (!rawName || rawName === 'HEAD') return '_'
  return createHash('sha256').update(rawName).digest('hex').slice(0, 12)
}

/** Where the Notes markers sit, or null on a page without both. */
function notesAt(page: string): { from: number; to: number } | null {
  const begin = page.indexOf(NOTES_BEGIN)
  const to = page.lastIndexOf(NOTES_END)
  return begin === -1 || to < begin ? null : { from: begin + NOTES_BEGIN.length, to }
}

/** The text between the Notes markers, verbatim; `''` when there is none. */
export function handoffNotes(page: string): string {
  const at = notesAt(page)
  return at ? page.slice(at.from, at.to).replace(/^\n/, '').replace(/\n$/, '') : ''
}

/** `page` with only the Notes text replaced; null when it has no Notes block. */
export function replaceNotes(page: string, notes: string): string | null {
  const at = notesAt(page)
  return at ? `${page.slice(0, at.from)}\n${notes}\n${page.slice(at.to)}` : null
}

/** A typed page holding nothing but Notes: what a note leaves before the first derivation. */
export function notesPage(notes: string): string {
  return `---\nkind: handoff\nschema: 1\n---\n\n## Notes\n\n${NOTES_BEGIN}\n${notes}\n${NOTES_END}\n`
}

/** Whether a page is a derived handoff. */
export function isTypedHandoff(page: string): boolean {
  return /^---\n(?:.*\n)*?kind: handoff\n/.test(page)
}

/** The `generated` time of a typed page, or null. */
export function handoffGenerated(page: string): string | null {
  return isTypedHandoff(page) ? (/^generated: (\S+)$/m.exec(page)?.[1] ?? null) : null
}

/**
 * The few lines that say where the work stands, for a preview card: what comes next, the
 * branch, the pull request and what the last session concluded. Empty when the page has none.
 */
export function handoffPreview(page: string, maxLines: number): string {
  const { labels } = handoffLabelsFor(/^locale: (\S+)$/m.exec(page)?.[1] ?? 'en')
  const lines = page.split(/\r?\n/)
  const under = (heading: string): string[] => {
    const start = lines.indexOf(`## ${heading}`)
    if (start === -1) return []
    const rest = lines.slice(start + 1)
    const end = rest.findIndex((l) => l.startsWith('## '))
    return (end === -1 ? rest : rest.slice(0, end)).filter((l) => l !== '')
  }
  return [labels.nextAction, labels.branch, labels.pullRequest, labels.lastSession]
    .map((h) => under(h).join('\n'))
    .filter(Boolean)
    .join('\n\n')
    .split('\n')
    .slice(0, maxLines)
    .join('\n')
    .trimEnd()
}
