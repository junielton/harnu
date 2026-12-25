/**
 * Automations P8 S-7: the pure part of a bot's screen (design.md §6 "Bot detail"). What a suggestion changes is
 * worked out here from the change itself, never from the bot's own title, and text a bot wrote is split so that
 * nothing in it stays hidden. No Vue import, so it unit-tests in the plain `node` vitest environment.
 */
import type { AutomationView, BotRow } from '../../../preload'
import { describeTrigger, type AutomationTrigger, type Translate } from './automations-view'

// ── Text with nothing hidden ─────────────────────────────────────────────────────────────────────

export interface TextPart {
  text: string
  /** `text` is the code of a character that shows as nothing, or as something else than it is. */
  hidden?: true
  /** One letter of another alphabet inside a word of Latin ones; `text` is its code. */
  alike?: true
  /** Words that run from right to left, or digits that would move with them: they stand alone. */
  alone?: 'rtl' | 'ltr'
}

/**
 * A whole emoji (it may hold joiners and selectors), or one character the screen would not show for what it is.
 * Built from a string: the `v` flag is newer than the compile target.
 */
const PIECES = new RegExp(
  String.raw`\p{RGI_Emoji}|\r\n|(?<bad>(?<=\p{M}{3})\p{M}|[[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}]--[\n\t ]]|\u{2800}|\u{1D159}|\u{16FE4})`,
  'gv'
)

const codeOf = (c: string): string =>
  `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`

const WORD = /[\p{L}\p{M}]+/gu
const LATIN = /\p{Script=Latin}/u
/** The alphabets with letters that look like Latin ones. */
const ALIKE =
  /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}\p{Script=Coptic}\p{Script=Lisu}]/gu
/** Digits and number signs that do not run from right to left themselves, but change places beside what does. */
const NUMBER = String.raw`[\u0660-\u0669\u066b\u066c\u06f0-\u06f9\u{10d30}-\u{10d39}\u{10d40}-\u{10d49}\u{10e60}-\u{10e7e}]`
/**
 * Anything else of the blocks that Unicode keeps for writing from right to left: letters, digits, punctuation and
 * signs. Every character of the classes R, AL and AN is in them, but U+200F, which is drawn as its code.
 */
const RTL = String.raw`(?:(?!${NUMBER})[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefe\u{10800}-\u{10fff}\u{1e800}-\u{1efff}])`
const ALONE = new RegExp(String.raw`(?<rtl>${RTL}(?:[\p{M} ]*${RTL})*)|${NUMBER}+`, 'gu')

/** Text with no hidden character: what stands alone in it, and what only looks like a Latin letter. */
function plainParts(text: string): TextPart[] {
  const marks: { at: number; length: number; part: TextPart }[] = []
  for (const w of text.matchAll(WORD)) {
    if (!LATIN.test(w[0])) continue
    for (const m of w[0].matchAll(ALIKE))
      marks.push({
        at: w.index + m.index,
        length: m[0].length,
        part: { text: codeOf(m[0]), alike: true }
      })
  }
  for (const m of text.matchAll(ALONE))
    marks.push({
      at: m.index,
      length: m[0].length,
      part: { text: m[0], alone: m.groups?.rtl ? 'rtl' : 'ltr' }
    })
  marks.sort((a, b) => a.at - b.at)
  const parts: TextPart[] = []
  let from = 0
  for (const { at, length, part } of marks) {
    if (at > from) parts.push({ text: text.slice(from, at) })
    parts.push(part)
    from = at + length
  }
  if (from < text.length) parts.push({ text: text.slice(from) })
  return parts
}

export function visibleParts(text: string): TextPart[] {
  const parts: TextPart[] = []
  let plain = 0
  let run: { part: TextPart; code: string; n: number; end: number } | undefined
  for (const m of text.matchAll(PIECES)) {
    const bad = m.groups?.bad
    if (!bad) continue
    if (m.index > plain) parts.push(...plainParts(text.slice(plain, m.index)))
    plain = m.index + bad.length
    const code = codeOf(bad)
    if (run && run.end === m.index && run.code === code) {
      run.n++
      run.part.text = `${code} ×${run.n}`
      run.end = plain
      continue
    }
    const part: TextPart = { text: code, hidden: true }
    run = { part, code, n: 1, end: plain }
    parts.push(part)
  }
  if (plain < text.length) parts.push(...plainParts(text.slice(plain)))
  return parts
}

/** The same as plain text, for a tooltip: there a pair of marks keeps the words that stand alone apart. */
export const visibleText = (text: string): string =>
  visibleParts(text)
    .map((p) => (p.alone ? `${p.alone === 'rtl' ? '\u2067' : '\u2066'}${p.text}\u2069` : p.text))
    .join('')

// ── What a suggestion changes ────────────────────────────────────────────────────────────────────

type Proposal = BotRow['proposals'][number]

/** A value in three pieces: what is the same before, the part that differs, what is the same after. */
export type Marked = [same: string, differs: string, same: string]

export interface ChangePair {
  /** The field, when the change has more than one. */
  label?: string
  before: Marked
  after: Marked
}

export interface ShownChange {
  /** The routine it changes, by its present name; none for `bot.md`, '' for a routine that is gone. */
  routine?: string
  /** The fields of the routine it changes. */
  fields?: string[]
  pairs: ChangePair[]
  /** Whether it can be applied to what is there now; undefined while that is not read. */
  fits?: boolean
}

/** Cut both values where they start and stop to differ, at white space. */
function pairOf(before: string, after: string, label?: string): ChangePair {
  const most = Math.min(before.length, after.length)
  let start = 0
  while (start < most && before[start] === after[start]) start++
  while (start > 0 && !/\s/.test(before[start - 1])) start--
  let end = 0
  while (end < most - start && before.at(-1 - end) === after.at(-1 - end)) end++
  while (end > 0 && !/\s/.test(before[before.length - end])) end--
  const cut = (s: string): Marked => [
    s.slice(0, start),
    s.slice(start, s.length - end),
    s.slice(s.length - end)
  ]
  return { ...(label ? { label } : {}), before: cut(before), after: cut(after) }
}

function rulesChange(find: string, replace: string, who: string | undefined): ShownChange {
  const at = who?.indexOf(find) ?? -1
  if (who === undefined || at < 0 || at !== who.lastIndexOf(find)) {
    return { pairs: [pairOf(find, replace)], ...(who === undefined ? {} : { fits: false }) }
  }
  const from = who.lastIndexOf('\n', at - 1) + 1
  const stop = at + find.length
  // A text that ends its line has the whole of it already.
  const next = find.endsWith('\n') ? stop : who.indexOf('\n', stop)
  const to = next < 0 ? who.length : next
  return {
    pairs: [pairOf(who.slice(from, to), who.slice(from, at) + replace + who.slice(stop, to))],
    fits: true
  }
}

export function changeOf(
  change: Proposal['change'],
  /** The text of `bot.md`; undefined while it is not read. */
  who: string | undefined,
  automations: readonly AutomationView[],
  t: Translate
): ShownChange {
  if (change.target === 'bot.md') return rulesChange(change.find, change.replace, who)
  const { days, at, everyMinutes, prompt, enabled } = change.set
  const a = automations.find((x) => x.id === change.routineId)
  const fields: [label: string, before: string | undefined, after: string][] = []

  const kind = days || at ? 'times' : everyMinutes !== undefined ? 'interval' : undefined
  if (kind) {
    const same = a?.triggers.filter((x) => x.kind === kind) ?? []
    const now = same.length === 1 ? same[0] : undefined
    const next = {
      kind,
      ...(kind === 'times' ? { days: [0, 1, 2, 3, 4, 5, 6], at: [] } : {}),
      ...now,
      ...(days ? { days } : {}),
      ...(at ? { at } : {}),
      ...(everyMinutes !== undefined ? { everyMinutes } : {})
    } as AutomationTrigger
    fields.push([
      t('automations.form.when'),
      now && describeTrigger(now, t),
      describeTrigger(next, t)
    ])
  }
  if (prompt !== undefined)
    fields.push([
      t('automations.form.do'),
      a?.do.kind === 'prompt' ? a.do.prompt : undefined,
      prompt
    ])
  if (enabled !== undefined) {
    const word = (on: boolean): string =>
      t(on ? 'automations.detail.enabled' : 'automations.state.off')
    fields.push([t('automations.bot.onOff'), a && word(a.enabled), word(enabled)])
  }
  return {
    routine: a?.name ?? '',
    fields: fields.map(([label]) => label),
    pairs: fields.map(([label, before, after]) =>
      pairOf(before ?? '', after, fields.length > 1 ? label : undefined)
    ),
    fits: a !== undefined && fields.every(([, before]) => before !== undefined)
  }
}

// ── The change as it is drawn ────────────────────────────────────────────────────────────────────

/** A sign for white space: for each one, or only for what would not be noticed in a text. */
function showSpaces(s: string, every: boolean, ends: boolean): string {
  const dots = (run: string): string => '·'.repeat(run.length)
  let out = s
  if (every) out = out.replace(/ /g, '·')
  else out = out.replace(/ {2,}|(?<=^|[\n\t]) | (?=[\r\n\t])/g, dots)
  if (!every && ends) out = out.replace(/ $/, '·')
  out = out.replace(/\t/g, '→\t')
  // A carriage return before the line end gets its code, for it stands alone then.
  if (every) return out.replace(/\n/g, '↵\n')
  return ends ? out.replace(/(?:\r?\n)+$/, (run) => run.replace(/\n/g, '↵\n')) : out
}

const bare = (s: string): string => s.replace(/\s/g, '')

/** A run of text that is drawn in one way. */
export interface DrawnText extends TextPart {
  differs?: true
}
/** A stretch of a value that is small enough to be whole on the screen. */
export type ChangePart = DrawnText[]

const PART_LINES = 4
const PART_LENGTH = 160
/** With no space to stop at, a part ends here. */
const PART_MOST = 200
const LETTERS = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
/** About how many columns it takes. */
const widthOf = (letter: string): number =>
  letter === '\t' ? 8 : letter.charCodeAt(0) < 0x1100 ? 1 : 2

function cutInParts(texts: readonly DrawnText[]): ChangePart[] {
  const parts: ChangePart[] = []
  let part: ChangePart = []
  let lines = 0
  let length = 0
  const close = (): void => {
    if (part.length > 0) parts.push(part)
    part = []
    lines = 0
    length = 0
  }
  for (const whole of texts) {
    if (whole.hidden || whole.alike) {
      part.push(whole)
      length += whole.text.length + 1
      if (length >= PART_MOST) close()
      continue
    }
    let text = ''
    const flush = (): void => {
      if (text) part.push({ ...whole, text })
      text = ''
    }
    for (const { segment } of LETTERS.segment(whole.text)) {
      text += segment
      length += widthOf(segment)
      if (segment.endsWith('\n')) lines++
      const stop = length >= PART_LENGTH && /\s$/.test(segment)
      if (lines < PART_LINES && !stop && length < PART_MOST) continue
      flush()
      close()
    }
    flush()
  }
  close()
  return parts
}

/** Both values as they are drawn, cut in parts. A value with nothing in it has none. */
export function drawPair({ before, after }: ChangePair): {
  before: ChangePart[]
  after: ChangePart[]
} {
  const every = bare(before[1]) === bare(after[1])
  const draw = ([start, differs, end]: Marked): ChangePart[] =>
    cutInParts([
      ...visibleParts(start),
      ...visibleParts(showSpaces(differs, every, end === '')).map((p) => ({
        ...p,
        differs: true as const
      })),
      ...visibleParts(end)
    ])
  return { before: draw(before), after: draw(after) }
}

// ── Today ────────────────────────────────────────────────────────────────────────────────────────

const MINUTE = 60_000

/** "in 20 minutes", "in 4 hours". */
export function comesIn(at: number, now: number, t: Translate): string {
  const minutes = Math.max(1, Math.round((at - now) / MINUTE))
  const hours = Math.floor(minutes / 60)
  if (minutes === 1) return t('automations.bot.inMinute')
  if (hours < 1) return t('automations.bot.inMinutes', { n: minutes })
  return hours === 1 ? t('automations.bot.inHour') : t('automations.bot.inHours', { n: hours })
}

/** A routine made within the days its counts cover, with no run in them. */
export const firstTime = (
  a: Pick<AutomationView, 'days'> & { createdAt?: number },
  now: number
): boolean =>
  a.createdAt !== undefined &&
  now - a.createdAt < 14 * 24 * 60 * MINUTE &&
  a.days.every((d) => d.useful + d.nothing + d.failed + d.skipped + d.unknown === 0)
