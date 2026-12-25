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

export function visibleParts(text: string): TextPart[] {
  const parts: TextPart[] = []
  let plain = 0
  let run: { part: TextPart; code: string; n: number; end: number } | undefined
  for (const m of text.matchAll(PIECES)) {
    const bad = m.groups?.bad
    if (!bad) continue
    if (m.index > plain) parts.push({ text: text.slice(plain, m.index) })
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
  if (plain < text.length) parts.push({ text: text.slice(plain) })
  return parts
}

/** The same as plain text, for a tooltip. */
export const visibleText = (text: string): string =>
  visibleParts(text)
    .map((p) => p.text)
    .join('')

/** White space that a change adds or takes away, with a sign for each one. */
export const showSpaces = (s: string): string =>
  s.trim() === '' ? s.replace(/ /g, '·').replace(/\t/g, '→\t').replace(/\r?\n/g, '↵\n') : s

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
    pairs: fields.map(([label, before, after]) =>
      pairOf(before ?? '', after, fields.length > 1 ? label : undefined)
    ),
    fits: a !== undefined && fields.every(([, before]) => before !== undefined)
  }
}

/** The lines of the longest value. */
export const linesOf = (change: ShownChange): number =>
  Math.max(
    0,
    ...change.pairs.flatMap((p) => [p.before, p.after]).map((v) => v.join('').split('\n').length)
  )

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
