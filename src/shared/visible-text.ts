/**
 * Text of a client on a row the operator decides by (design.md §6 "Needs you rows"). A character that draws
 * nothing, turns the direction of the text or only looks like a space can make one command read as another,
 * so it is shown as an escape. PURE: the main process judges with it, the renderer draws with it.
 *
 * Left alone: newline and tab, which the row draws; the Arabic, Syriac and Kaithi number and verse signs,
 * format characters that do draw; and an emoji with the joiners and selectors that are part of it.
 */

// An emoji comes first, so what belongs to it is passed over with it.
const EMOJI_OR_HIDDEN =
  /\p{RGI_Emoji}|([[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}\u{2800}]--[\n\t \u{600}-\u{605}\u{6DD}\u{70F}\u{890}\u{891}\u{8E2}\u{110BD}\u{110CD}]])/gv

/** The text with every such character as `\u{202E}`. */
export function visibleText(text: string): string {
  return text.replace(EMOJI_OR_HIDDEN, (match, hidden?: string) =>
    hidden === undefined ? match : `\\u{${hidden.codePointAt(0)!.toString(16).toUpperCase()}}`
  )
}

export const hasHiddenChars = (text: string): boolean => visibleText(text) !== text
