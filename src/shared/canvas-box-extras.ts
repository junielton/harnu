/**
 * The three things a canvas `box` holds beside its name: a text, links and a planned model
 * (spec `docs/specs/2026-12-30-canvas-links-text/spec.md`, S-1). This is the only module that
 * knows the keys `props.text`, `props.links` and `props.run`: what is shown, what is kept without
 * being understood, the order, the limits and the measures of the row at the bottom of the box.
 * The main process and the pane both import it, so it has no DOM, no library and no file access.
 *
 * The one rule everything here follows: what a session did not write, and what this version does
 * not understand, is never changed or dropped by a session. It stays in its place.
 */

export const BOX_EXTRA_KEYS = ['text', 'links', 'run'] as const
export type BoxExtraKey = (typeof BOX_EXTRA_KEYS)[number]

export const EXTRA_AUTHORS = ['operator', 'agent'] as const
export type ExtraAuthor = (typeof EXTRA_AUTHORS)[number]

export const LINK_KINDS = ['card', 'pr', 'file', 'url'] as const
export type LinkKind = (typeof LINK_KINDS)[number]

export const RUN_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type RunEffort = (typeof RUN_EFFORTS)[number]

export interface TextPart {
  by: ExtraAuthor
  body: string
}
export interface BoxLink {
  kind: LinkKind
  ref: string
  by: ExtraAuthor
}
export interface BoxRun {
  model?: string
  effort?: RunEffort
  by: ExtraAuthor
}

export const MAX_PART_CHARS = 4000
export const MAX_PARTS = 20
export const MAX_TEXT_CHARS = 16000
export const MAX_LINKS = 12
/** A session fills a box only this far, whoever wrote what is in it: the rest is the operator's. */
export const MAX_SESSION_PARTS = 16
export const MAX_SESSION_TEXT_CHARS = 12000
export const MAX_SESSION_LINKS = 8

const MAX_FILE_REF_CHARS = 1000
const MAX_URL_REF_CHARS = 2000
/** The longest model name a session or the popover writes. */
const MAX_MODEL_CHARS = 64
const MODEL_RE = new RegExp(`^[A-Za-z0-9._:/[\\]-]{1,${MAX_MODEL_CHARS}}$`)

/** The row at the bottom of a box that holds an extra, in board units. */
export const ROW_HEIGHT = 24
export const ROW_PADDING = 10
/** Free right of the planned model's words: where a right-aligned name of a box ends. */
export const ROW_WORDS_END = 12
export const ROW_GAP = 8
export const ROW_TEXT_BUTTON_WIDTH = 30
/** The one "+n" chip the least width of a box with links counts. */
export const ROW_MORE_CHIP_WIDTH = 28
export const ROW_NAME_CHARS = 14
/** A link's chip in the row: its height, the space inside it and its glyph's width. */
export const ROW_CHIP_HEIGHT = 16
export const ROW_CHIP_PADDING = 4
export const ROW_CHIP_GLYPH = 12

type Props = Readonly<Record<string, unknown>>

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isAuthor = (v: unknown): v is ExtraAuthor => (EXTRA_AUTHORS as readonly unknown[]).includes(v)
const isKind = (v: unknown): v is LinkKind => (LINK_KINDS as readonly unknown[]).includes(v)
const isEffort = (v: unknown): v is RunEffort => (RUN_EFFORTS as readonly unknown[]).includes(v)
const isModelName = (v: unknown): v is string => typeof v === 'string' && v.length > 0

const onlyKeys = (v: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(v).every((k) => keys.includes(k))

// ---- what is shown ---------------------------------------------------------

function shownPart(v: unknown): TextPart | undefined {
  if (!isRecord(v) || !isAuthor(v.by) || typeof v.body !== 'string') return undefined
  return { by: v.by, body: v.body }
}

function shownLink(v: unknown): BoxLink | undefined {
  if (!isRecord(v) || !isAuthor(v.by) || !isKind(v.kind) || typeof v.ref !== 'string') {
    return undefined
  }
  return { kind: v.kind, ref: v.ref, by: v.by }
}

function shownList<T>(v: unknown, one: (entry: unknown) => T | undefined): T[] {
  if (!Array.isArray(v)) return []
  return v.flatMap((entry) => {
    const shown = one(entry)
    return shown === undefined ? [] : [shown]
  })
}

/** The parts this version can draw and read out, in reading order. */
export const shownParts = (text: unknown): TextPart[] => shownList(text, shownPart)
/** The links this version can draw and read out, in the order of the list. */
export const shownLinks = (links: unknown): BoxLink[] => shownList(links, shownLink)

/** The planned model and effort, as far as this version understands them. */
export function shownRun(run: unknown): BoxRun | undefined {
  if (!isRecord(run) || !isAuthor(run.by)) return undefined
  const model = isModelName(run.model) ? run.model : undefined
  const effort = isEffort(run.effort) ? run.effort : undefined
  if (model === undefined && effort === undefined) return undefined
  return {
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    by: run.by
  }
}

/** Is a box this high enough for a row? A lower one draws none, and keeps what it holds. */
export const rowFits = (height: number): boolean => height >= ROW_HEIGHT

/** Does the box have a row: is there anything to show in it? */
export function hasBoxRow(props: Props | undefined): boolean {
  return (
    shownParts(props?.text).length > 0 ||
    shownLinks(props?.links).length > 0 ||
    shownRun(props?.run) !== undefined
  )
}

// ---- whose it is -----------------------------------------------------------

/** A session may change or remove this part: it is an agent's and nothing in it is unknown. */
const isSessionPart = (v: unknown): boolean =>
  shownPart(v)?.by === 'agent' && onlyKeys(v as Record<string, unknown>, ['by', 'body'])

const sameLink = (a: unknown, b: { kind?: unknown; ref?: unknown }): boolean =>
  isRecord(a) && a.kind === b.kind && a.ref === b.ref

const isSessionLink = (v: unknown): boolean =>
  shownLink(v)?.by === 'agent' && onlyKeys(v as Record<string, unknown>, ['kind', 'ref', 'by'])

function isSessionRun(v: unknown): boolean {
  return (
    isRecord(v) &&
    v.by === 'agent' &&
    onlyKeys(v, ['model', 'effort', 'by']) &&
    (v.model === undefined || isModelName(v.model)) &&
    (v.effort === undefined || isEffort(v.effort))
  )
}

/** Is the value under `key` of the key's own type, so that a session may write it? */
function hasKeyType(key: BoxExtraKey, value: unknown): boolean {
  return value === undefined || (key === 'run' ? isRecord(value) : Array.isArray(value))
}

/**
 * Does the box hold anything only the operator may take away: a part, a link or a `run` of theirs,
 * or anything this version does not understand. Such a box is not removed and survives `clear`.
 */
export function holdsOperatorContent(props: Props | undefined): boolean {
  if (!props) return false
  const { text, links, run } = props
  if (!hasKeyType('text', text) || !hasKeyType('links', links)) return true
  if ((text as unknown[] | undefined)?.some((p) => !isSessionPart(p))) return true
  if ((links as unknown[] | undefined)?.some((l) => !isSessionLink(l))) return true
  return run !== undefined && !isSessionRun(run)
}

// ---- references ------------------------------------------------------------

/** Why `ref` cannot be written as a link of `kind`, or `null` when it can. */
export function linkRefProblem(kind: unknown, ref: unknown): string | null {
  if (!isKind(kind)) return `"kind" must be one of ${LINK_KINDS.join(', ')}`
  if (typeof ref !== 'string' || ref.trim() === '') return '"ref" must be a non-empty string'
  switch (kind) {
    case 'card':
      return /^[A-Za-z]+-?\d+$/.test(ref) ? null : 'a card is its id, such as T1028 or BUG-12'
    case 'pr':
      return /^\d{1,7}$/.test(ref) ? null : 'a pull request is its number, 1 to 7 digits'
    case 'file': {
      const steps = ref.split(/[/\\]/)
      const absolute = /^([/\\]|[A-Za-z]:)/.test(ref)
      const leaves = steps.includes('..') || steps.some((s) => s.toLowerCase() === '.git')
      return ref.length <= MAX_FILE_REF_CHARS && !absolute && !leaves && !ref.includes('\0')
        ? null
        : `a file is a path from the root of the board's folder, at most ${MAX_FILE_REF_CHARS} characters, not absolute, with no ".." and no ".git"`
    }
    case 'url':
      return ref.length <= MAX_URL_REF_CHARS && /^https?:\/\/[^\s]+$/i.test(ref) && canParse(ref)
        ? null
        : `a url is an http or https address, at most ${MAX_URL_REF_CHARS} characters`
  }
}

function canParse(url: string): boolean {
  try {
    new URL(url)
    return true
  } catch {
    return false
  }
}

// ---- the row ---------------------------------------------------------------

/** What a reader calls characters, so that no cut splits an emoji or an accented letter. */
const seen = new Intl.Segmenter()

/** A name in the row, of a model or a link: past 14 characters, 13 and an ellipsis. */
export function rowName(name: string): string {
  if (name.length <= ROW_NAME_CHARS) return name
  const kept: string[] = []
  for (const { segment } of seen.segment(name)) {
    if (kept.length === ROW_NAME_CHARS) return `${kept.slice(0, -1).join('')}…`
    kept.push(segment)
  }
  return name
}

/**
 * A model's name where it is shown whole. Only a hand-written file holds one over the limit a
 * session and the popover have, and that one is cut to the limit.
 */
export function shownModel(name: string): string {
  if (name.length <= MAX_MODEL_CHARS) return name
  let kept = ''
  for (const { segment } of seen.segment(name)) {
    if (kept.length + segment.length >= MAX_MODEL_CHARS) break
    kept += segment
  }
  return `${kept}…`
}

const joinRun = (model: string | undefined, effort: string | undefined): string =>
  [model, effort].filter((word) => word !== undefined).join(' · ')

/** The planned model in words, as the tooltip of the row's words says it. */
export function runTitle(run: { model?: string; effort?: string }): string {
  return joinRun(run.model === undefined ? undefined : shownModel(run.model), run.effort)
}

/** "sonnet · high", or the one of the two that is set, as the row writes it. */
export function runWords(run: { model?: string; effort?: string }): string {
  const model = run.model === undefined ? undefined : rowName(shownModel(run.model))
  return joinRun(model, run.effort)
}

/** The widest the model's words may be in a box `width` wide: what the text button and "+n" leave. */
export function runRoom(width: number, text: boolean, links: boolean): number {
  const taken =
    (text ? ROW_TEXT_BUTTON_WIDTH + ROW_GAP : 0) + (links ? ROW_MORE_CHIP_WIDTH + ROW_GAP : 0)
  return Math.max(0, width - ROW_PADDING - ROW_WORDS_END - taken)
}

/**
 * The least width a box's row needs, 0 when it has none. `measure` gives the width of a word at
 * the size of the subtitle: the pane measures it, the main process estimates it.
 */
export function leastRowWidth(props: Props | undefined, measure: (text: string) => number): number {
  const widths: number[] = []
  if (shownParts(props?.text).length > 0) widths.push(ROW_TEXT_BUTTON_WIDTH)
  if (shownLinks(props?.links).length > 0) widths.push(ROW_MORE_CHIP_WIDTH)
  const run = shownRun(props?.run)
  if (run) widths.push(measure(runWords(run)))
  if (widths.length === 0) return 0
  const between = ROW_GAP * (widths.length - 1)
  const ends = ROW_PADDING + (run ? ROW_WORDS_END : ROW_PADDING)
  return Math.ceil(widths.reduce((sum, w) => sum + w, ends + between))
}

// ---- the link chips --------------------------------------------------------

/** What a link is called where there is room for all of it: the tooltip and accessible name. */
export function linkLabel(link: Pick<BoxLink, 'kind' | 'ref'>): string {
  return link.kind === 'pr' ? `#${link.ref}` : link.ref
}

/** A link's short name in the row: the card's id, `#743`, the file's name or the page's host. */
export function chipName(link: Pick<BoxLink, 'kind' | 'ref'>): string {
  const { kind, ref } = link
  if (kind === 'file') return rowName(ref.split(/[/\\]/).filter(Boolean).at(-1) ?? ref)
  if (kind !== 'url') return rowName(linkLabel(link))
  let host = ''
  try {
    host = new URL(ref).host
  } catch {
    // Written by another program: the chip says what the file says.
  }
  return rowName(host || ref)
}

/** The width of a chip whose name is `nameWidth` wide. */
export const chipWidth = (nameWidth: number): number =>
  3 * ROW_CHIP_PADDING + ROW_CHIP_GLYPH + nameWidth

export interface ChipFit {
  /** The left edge of each chip that shows, from the box's left edge: the first of the links. */
  at: number[]
  /** The "+n" chip, {@link ROW_MORE_CHIP_WIDTH} wide, and how many links it stands for. */
  more: { at: number; hidden: number } | null
}

/**
 * Which chips fit a box `width` wide: as many whole ones as there is room for, and the rest counted
 * in one "+n"; none at all when "+n" alone has no room. `reserved` is kept free at the right end,
 * for what the row puts there.
 */
export function fitChips(
  width: number,
  chips: readonly number[],
  text: boolean,
  reserved = 0
): ChipFit {
  const start = ROW_PADDING + (text ? ROW_TEXT_BUTTON_WIDTH + ROW_GAP : 0)
  const end = width - (reserved > 0 ? ROW_WORDS_END + reserved + ROW_GAP : ROW_PADDING)
  const at: number[] = []
  let next = start
  for (const chip of chips) {
    at.push(next)
    next += chip + ROW_GAP
  }
  if (chips.length === 0 || next - ROW_GAP <= end) return { at, more: null }
  for (let shown = chips.length - 1; shown >= 0; shown--) {
    if (at[shown] + ROW_MORE_CHIP_WIDTH <= end) {
      return { at: at.slice(0, shown), more: { at: at[shown], hidden: chips.length - shown } }
    }
  }
  return { at: [], more: null }
}

// ---- the links the operator adds and removes -------------------------------

const linkList = (props: Props | undefined): unknown[] =>
  Array.isArray(props?.links) ? (props.links as unknown[]) : []

/** Is `links` not a list: made by a newer Harnu, so that nothing here writes on it? */
export function linksAreForeign(props: Props | undefined): boolean {
  return !hasKeyType('links', props?.links)
}

/** The links a person opens and removes, each with its place in the whole list. */
export function linkEntries(props: Props | undefined): { at: number; link: BoxLink }[] {
  return linkList(props).flatMap((entry, at) => {
    const link = shownLink(entry)
    return link === undefined ? [] : [{ at, link }]
  })
}

/** Can no link be added any more? */
export function linksFull(props: Props | undefined): boolean {
  return linkList(props).length >= MAX_LINKS
}

function withLinks(
  props: Record<string, unknown> | undefined,
  links: unknown[]
): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = { ...props }
  if (links.length === 0) delete out.links
  else out.links = links
  return Object.keys(out).length === 0 ? undefined : out
}

/**
 * `props` with this link as the operator's, after their others and before the agents'. One an
 * agent set becomes theirs. A link they have already, a full list, or `links` this version cannot
 * write on, give back `props` itself.
 */
export function addOperatorLink(
  props: Record<string, unknown> | undefined,
  link: Pick<BoxLink, 'kind' | 'ref'>
): Record<string, unknown> | undefined {
  if (linksAreForeign(props)) return props
  const list = linkList(props)
  const at = list.findIndex((entry) => sameLink(entry, link))
  if (at >= 0 && !isSessionLink(list[at])) return props
  if (at < 0 && list.length >= MAX_LINKS) return props
  const entry =
    at < 0
      ? { kind: link.kind, ref: link.ref, by: 'operator' }
      : { ...(list[at] as Record<string, unknown>), by: 'operator' }
  const rest = at < 0 ? list : list.filter((_, i) => i !== at)
  const agents = rest.findIndex(isSessionLink)
  const next = [...rest]
  next.splice(agents < 0 ? rest.length : agents, 0, entry)
  return withLinks(props, next)
}

/** `props` without the link at place `at` of the list; the key goes with the last one. */
export function removeOperatorLink(
  props: Record<string, unknown> | undefined,
  at: number
): Record<string, unknown> | undefined {
  if (linksAreForeign(props) || shownLink(linkList(props)[at]) === undefined) return props
  return withLinks(
    props,
    linkList(props).filter((_, i) => i !== at)
  )
}

// ---- the model the operator plans ------------------------------------------

/** Is `run` not an object: made by a newer Harnu, so that nothing here writes on it? */
export function runIsForeign(props: Props | undefined): boolean {
  return !hasKeyType('run', props?.run)
}

/**
 * `props` with this half of the planned model set, or taken away (`undefined`), by the operator.
 * What is written is the model, the effort and whose it is, from what was on the screen: nothing
 * else of the old `run` survives. With neither half left it is removed. Nothing to take away, or a
 * `run` this version cannot write on, gives back `props` itself.
 */
export function writeOperatorRun(
  props: Record<string, unknown> | undefined,
  field: 'model' | 'effort',
  value: string | undefined
): Record<string, unknown> | undefined {
  if (runIsForeign(props)) return props
  const shown = shownRun(props?.run)
  if (value === undefined && shown?.[field] === undefined) return props
  const model = field === 'model' ? value : shown?.model
  const effort = field === 'effort' ? value : shown?.effort
  const out: Record<string, unknown> = { ...props }
  if (model === undefined && effort === undefined) delete out.run
  else {
    out.run = {
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
      by: 'operator'
    }
  }
  return Object.keys(out).length === 0 ? undefined : out
}

// ---- what the operator writes ----------------------------------------------

const listOf = (props: Props | undefined): unknown[] =>
  Array.isArray(props?.text) ? (props.text as unknown[]) : []

/** Is the text not a list: made by a newer Harnu, so that nothing here writes on it? */
export function textIsForeign(props: Props | undefined): boolean {
  return !hasKeyType('text', props?.text)
}

/** The parts a person reads and writes, each with its place in the whole list. */
export function textEntries(props: Props | undefined): { at: number; part: TextPart }[] {
  return listOf(props).flatMap((entry, at) => {
    const part = shownPart(entry)
    return part === undefined ? [] : [{ at, part }]
  })
}

/**
 * How many characters the part at `at`, or a new one, may hold: the room of a part and of the
 * box. Never less than it holds already, so that a part a file has past the limit is not cut.
 */
export function partRoom(props: Props | undefined, at: number | null): number {
  const list = listOf(props)
  const held = at === null ? 0 : bodyLength(list[at])
  return Math.max(held, Math.min(MAX_PART_CHARS, MAX_TEXT_CHARS - charsOf(list) + held))
}

/** Can no part be added any more? */
export function textFull(props: Props | undefined): boolean {
  const list = listOf(props)
  return list.length >= MAX_PARTS || charsOf(list) >= MAX_TEXT_CHARS
}

/**
 * `props` with the part at `at` (or, with `null`, a new one at the end) saying `body`, as the
 * operator's. Spaces only removes it. The same words, or a text this version cannot write on,
 * give back `props` itself: an agent's part the operator did not change stays the agent's.
 */
export function writeOperatorPart(
  props: Record<string, unknown> | undefined,
  at: number | null,
  body: string
): Record<string, unknown> | undefined {
  if (textIsForeign(props)) return props
  const next = [...listOf(props)]
  const blank = body.trim() === ''
  if (at === null) {
    if (blank) return props
    next.push({ by: 'operator', body })
  } else {
    const was = shownPart(next[at])
    if (was === undefined || was.body === body) return props
    if (blank) next.splice(at, 1)
    else next[at] = { ...(next[at] as Record<string, unknown>), by: 'operator', body }
  }
  const out: Record<string, unknown> = { ...props }
  if (next.length === 0) delete out.text
  else out.text = next
  return Object.keys(out).length === 0 ? undefined : out
}

// ---- what a session writes -------------------------------------------------

/** The four fields of `add_node` / `update_node`, as the caller sent them. */
export interface BoxExtraFields {
  addText?: unknown
  replaceText?: unknown
  links?: unknown
  run?: unknown
}
export const BOX_EXTRA_FIELDS = ['addText', 'replaceText', 'links', 'run'] as const

export type BoxExtraCode = 'BAD_ARGS' | 'BAD_PROPS' | 'OPERATOR_OWNED'
export type BoxExtraResult =
  | { ok: true; props: Record<string, unknown> | undefined }
  | { ok: false; code: BoxExtraCode; error: string }

class Refusal {
  constructor(
    readonly code: BoxExtraCode,
    readonly error: string
  ) {}
}
const refuse = (error: string, code: BoxExtraCode = 'BAD_PROPS'): never => {
  throw new Refusal(code, error)
}

/** What a caller is told when they name a key of the file instead of a field of the verb. */
export const BOX_EXTRA_FIELD_HINTS: Readonly<Record<BoxExtraKey, string>> = {
  text: 'add to it with "addText" or "replaceText"',
  links: 'set them with the "links" field',
  run: 'set it with the "run" field'
}

const NO_BY = 'takes no "by": Harnu marks what a session writes as an agent\'s'

function listAt(props: Props | undefined, key: 'text' | 'links'): unknown[] {
  const value = props?.[key]
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    return refuse(`the box's "${key}" was made by a newer Harnu and cannot be written`)
  }
  return value
}

const charsOf = (parts: readonly unknown[]): number =>
  parts.reduce<number>((sum, p) => sum + (shownPart(p)?.body.length ?? bodyLength(p)), 0)
const bodyLength = (v: unknown): number =>
  isRecord(v) && typeof v.body === 'string' ? v.body.length : 0

function writeText(props: Props | undefined, fields: BoxExtraFields): unknown[] {
  const before = listAt(props, 'text')
  const replacing = fields.replaceText !== undefined
  const name = replacing ? 'replaceText' : 'addText'
  const body = replacing ? fields.replaceText : fields.addText
  const clears = replacing && body === null
  if (!clears && (typeof body !== 'string' || body.trim() === '')) {
    refuse(`"${name}" must be a non-empty string${replacing ? ' or null' : ''}`)
  }
  if (!clears && (body as string).length > MAX_PART_CHARS) {
    refuse(`"${name}" is past ${MAX_PART_CHARS} characters, the most one part holds`)
  }
  const after = replacing ? before.filter((p) => !isSessionPart(p)) : [...before]
  if (!clears) after.push({ by: 'agent', body })
  const tooMany = after.length > MAX_SESSION_PARTS && after.length > before.length
  const tooLong = charsOf(after) > MAX_SESSION_TEXT_CHARS && charsOf(after) > charsOf(before)
  if (tooMany || tooLong) {
    refuse(
      `"${name}" would pass what a session may fill a box with: ${MAX_SESSION_PARTS} parts and ${MAX_SESSION_TEXT_CHARS} characters, the operator's counted`
    )
  }
  return after
}

function writeLinks(props: Props | undefined, sent: unknown): unknown[] {
  const before = listAt(props, 'links')
  if (sent !== null && !Array.isArray(sent))
    refuse('"links" must be a list of {kind, ref}, or null')
  const kept = before.filter((l) => !isSessionLink(l))
  const own = before.filter(isSessionLink)
  const after = [...kept]
  let added = false
  for (const [i, link] of ((sent ?? []) as unknown[]).entries()) {
    const at = `links[${i}]`
    if (!isRecord(link)) refuse(`${at} must be an object {kind, ref}`)
    const entry = link as Record<string, unknown>
    if ('by' in entry) refuse(`${at} ${NO_BY}`)
    if (!onlyKeys(entry, ['kind', 'ref'])) refuse(`${at} takes "kind" and "ref" only`)
    const problem = linkRefProblem(entry.kind, entry.ref)
    if (problem) refuse(`${at}: ${problem}`)
    if (after.some((l) => sameLink(l, entry))) continue
    added ||= !own.some((l) => sameLink(l, entry))
    after.push({ kind: entry.kind, ref: entry.ref, by: 'agent' })
  }
  // A call that only takes links away is always allowed, however full the box is.
  if (added && after.length > MAX_SESSION_LINKS) {
    refuse(
      `"links" would pass what a session may fill a box with: ${MAX_SESSION_LINKS} links, the operator's counted`
    )
  }
  return after
}

function writeRun(props: Props | undefined, sent: unknown): Record<string, unknown> | undefined {
  const before = props?.run
  if (!hasKeyType('run', before)) {
    refuse('the box\'s "run" was made by a newer Harnu and cannot be written')
  }
  if (sent !== null) {
    if (!isRecord(sent)) refuse('"run" must be an object {model?, effort?}, or null')
    const patch = sent as Record<string, unknown>
    if ('by' in patch) refuse(`"run" ${NO_BY}`)
    if (Object.keys(patch).length === 0 || !onlyKeys(patch, ['model', 'effort'])) {
      refuse('"run" takes "model", "effort" or both')
    }
    const { model, effort } = patch
    if (
      model !== undefined &&
      model !== null &&
      !(typeof model === 'string' && MODEL_RE.test(model))
    ) {
      refuse('"run.model" must be 1 to 64 characters from A-Z a-z 0-9 . _ : / [ ] -, or null')
    }
    if (effort !== undefined && effort !== null && !isEffort(effort)) {
      refuse(`"run.effort" must be one of ${RUN_EFFORTS.join(', ')}, or null`)
    }
  }
  if (before !== undefined && !isSessionRun(before)) {
    refuse(
      "the box's planned model was set by the operator and a session cannot change it",
      'OPERATOR_OWNED'
    )
  }
  if (sent === null) return undefined
  const old = (before ?? {}) as Record<string, unknown>
  const patch = sent as Record<string, unknown>
  const merged = (key: 'model' | 'effort'): unknown => (key in patch ? patch[key] : old[key])
  const model = merged('model') ?? undefined
  const effort = merged('effort') ?? undefined
  if (model === undefined && effort === undefined) return undefined
  return {
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    by: 'agent'
  }
}

/**
 * Apply a session's fields to a box's `props`. Returns new props (`undefined` when nothing is
 * left) or the refusal; `props` is never mutated. A key that ends empty is removed, and one the
 * fields do not name is left exactly as it was.
 */
export function writeBoxExtras(
  props: Record<string, unknown> | undefined,
  fields: BoxExtraFields
): BoxExtraResult {
  try {
    if (fields.addText !== undefined && fields.replaceText !== undefined) {
      refuse('send "addText" or "replaceText", not both', 'BAD_ARGS')
    }
    const next: Record<string, unknown> = { ...props }
    // Assigned, not spread: a key the box already has keeps its place in the file.
    const set = (key: BoxExtraKey, value: unknown): void => {
      const empty = value === undefined || (Array.isArray(value) && value.length === 0)
      if (empty) delete next[key]
      else next[key] = value
    }
    if (fields.addText !== undefined || fields.replaceText !== undefined) {
      const text = writeText(props, fields)
      if (text.length > 0 || props?.text !== undefined) set('text', text)
    }
    if (fields.links !== undefined) {
      const links = writeLinks(props, fields.links)
      if (links.length > 0 || props?.links !== undefined) set('links', links)
    }
    if (fields.run !== undefined) set('run', writeRun(props, fields.run))
    return { ok: true, props: Object.keys(next).length === 0 ? undefined : next }
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, code: e.code, error: e.error }
    throw e
  }
}
