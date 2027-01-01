/**
 * How a proposal is compared with a page it may only repeat. The main process decides with it, and
 * the Proposed lane says what Accept will do to an edit with the same functions.
 */

/** Every way of ending a line, so nothing hides a fence or a command behind a bare CR. */
const LINE_BREAKS = /\r\n?|[\v\f\u0085\u2028\u2029]/g

export const normalizeBreaks = (text: string): string => text.replace(LINE_BREAKS, '\n')

/** The scripts written with joiners: the cursive ones, then those of India and their kin. */
const JOINING_SCRIPTS = (
  'Arabic Syriac Nko Adlam Hanifi_Rohingya Mandaic Manichaean Psalter_Pahlavi Sogdian ' +
  'Old_Uyghur Chorasmian Phags_Pa Mongolian ' +
  'Devanagari Bengali Gurmukhi Gujarati Oriya Tamil Telugu Kannada Malayalam Sinhala Myanmar ' +
  'Khmer Tibetan Balinese Javanese Sundanese Cham Tai_Tham Newa Tirhuta Grantha Sharada Brahmi ' +
  'Modi Siddham Takri Khojki Kaithi Meetei_Mayek Saurashtra Syloti_Nagri Lepcha Limbu Chakma'
)
  .split(' ')
  .map((script) => `\\p{Script_Extensions=${script}}`)
  .join('')

/**
 * One letter or mark of such a script that is drawn. Some of their marks are not, and a joiner
 * leaning on one would outlive it: any number of joiners could then sit behind one letter.
 */
const JOINABLE = `(?!\\p{Default_Ignorable_Code_Point})(?=[\\p{L}\\p{M}])[${JOINING_SCRIPTS}]`

/**
 * Where a character no screen draws is part of the text. Each leans on a character that is drawn
 * and stays, so what can be said unseen is bounded by what is seen, never a sentence behind one
 * character: three states (none, or one of two) on a letter or mark of a joining script and on
 * `#`, `*`, a digit or a flag letter, five on a pictograph, none on any other character.
 */
const NEEDED = [
  // The selector that picks the text or the emoji form.
  String.raw`(?<=\p{Emoji})[\uFE0E\uFE0F]`,
  // The joiner between two parts of an emoji.
  String.raw`(?<=\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]?)\u200D(?=\p{Extended_Pictographic})`,
  // A joiner or a non-joiner inside a word of a script that shapes by them.
  String.raw`(?<=${JOINABLE})[\u200C\u200D](?=${JOINABLE})`
].join('|')

/**
 * What a person cannot see and would still read into a page: everything Unicode says is drawn as
 * nothing by default, the annotation marks, and the controls that are no line break or tab.
 */
const HIDDEN = new RegExp(
  `(?!${NEEDED})[\\p{Default_Ignorable_Code_Point}\\uFFF9-\\uFFFB]|(?![\\t\\n\\v\\f\\r\\x85])\\p{Cc}`,
  'gu'
)

export const stripHidden = (text: string): string => text.replace(HIDDEN, '')

export const normalizedTitle = (title: string): string =>
  stripHidden(title)
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\p{P}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()

/** A text without the lines Harnu stamps under it, on one line. */
export const comparedBody = (body: string): string =>
  normalizeBreaks(stripHidden(body))
    .split('\n')
    .filter((line) => !/^\s*> (?:provenance|entry):/.test(line))
    .join('\n')
    .replace(/\s+/g, ' ')
    .trim()
