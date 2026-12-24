/**
 * How a proposal is compared with a page it may only repeat. The main process decides with it, and
 * the Proposed lane says what Accept will do to an edit with the same functions.
 */

/** Every way of ending a line, so nothing hides a fence or a command behind a bare CR. */
const LINE_BREAKS = /\r\n?|[\v\f\u0085\u2028\u2029]/g

export const normalizeBreaks = (text: string): string => text.replace(LINE_BREAKS, '\n')

/**
 * What a person cannot see and would still read into a page: direction controls, other invisible
 * format characters (tag characters included) and controls that are no line break or tab. The
 * joiners and variation selectors stay, since emoji and several scripts are written with them.
 */
const HIDDEN =
  /[\p{Bidi_Control}\u00AD\u180E\u200B\u2060-\u2064\u206A-\u206F\uFEFF\u{E0000}-\u{E007F}]|(?![\t\n\v\f\r\x85])\p{Cc}/gu

export const stripHidden = (text: string): string => text.replace(HIDDEN, '')

export const normalizedTitle = (title: string): string =>
  title
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\p{P}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()

/** A text without the lines Harnu stamps under it, on one line. */
export const comparedBody = (body: string): string =>
  normalizeBreaks(body)
    .split('\n')
    .filter((line) => !/^\s*> (?:provenance|entry):/.test(line))
    .join('\n')
    .replace(/\s+/g, ' ')
    .trim()
