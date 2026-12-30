/**
 * Text quoted inside one of Harnu's fences (the handoff, the brief, the recap). Pure.
 *
 * A quoted text must not be able to open or close a fence of Harnu's, or the reminder the CLI wraps
 * a hook's context in: whatever stood after it would read as Harnu's own words, or the operator's.
 */

import { stripControlChars } from './secret-patterns'

/** Characters a reader does not see, which some text keeps on purpose (joiners, direction marks). */
const UNSEEN = /\p{Default_Ignorable_Code_Point}/gu
// The second `\s*` follows a `/` only: two that can meet grow with the square of the blanks.
const FENCE_TAG = /^<\s*(?:\/\s*)?(?:harnu-|system-reminder)/i

/** Text that goes inside a fence: no control characters, and no way to open or close one. */
export function fenced(text: string): string {
  // A tag is judged by what is seen of it, so nothing unseen inside it lets it through.
  return stripControlChars(text).replace(/<[^<>]*/g, (at) =>
    FENCE_TAG.test(at.replace(UNSEEN, '')) ? `‹${at.slice(1)}` : at
  )
}
