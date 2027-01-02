/**
 * Text of a client on a row the operator decides by (design.md §6 "Needs you rows"). A control, format or
 * filler character, a space that is not the plain one, and a character no font has to know (private use,
 * unassigned, U+FFFC) can make one command read as another, so it is shown as an escape. PURE: the main
 * process judges with it, the renderer draws with it.
 *
 * It goes by the kind of character, not by what a font draws. Look-alike letters are not marked, and the
 * order in which right-to-left text is drawn is not either.
 *
 * Left alone: newline and tab, which the row draws; the Arabic, Syriac and Kaithi number and verse signs,
 * format characters that do draw; and an emoji with the joiners and selectors that are part of it.
 */

// An emoji comes first, so what belongs to it is passed over with it.
const EMOJI_OR_HIDDEN =
  /\p{RGI_Emoji}|([[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Zs}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\u{2800}\u{FFFC}]--[\n\t \u{600}-\u{605}\u{6DD}\u{70F}\u{890}\u{891}\u{8E2}\u{110BD}\u{110CD}]])/gv

/** The text with every such character as `\u{202E}`. */
export function visibleText(text: string): string {
  return text.replace(EMOJI_OR_HIDDEN, (match, hidden?: string) =>
    hidden === undefined ? match : `\\u{${hidden.codePointAt(0)!.toString(16).toUpperCase()}}`
  )
}

const LOST_IN_A_LINE = /[\n\t]|(?<=^| ) | (?= |$)/g

/**
 * A path or a name drawn within a line, which draws a newline or a tab as a space, two spaces as one, and
 * none at an end: each of those is an escape too, so no path reads as another.
 */
export function visiblePath(path: string): string {
  return visibleText(path).replace(
    LOST_IN_A_LINE,
    (c) => `\\u{${c.charCodeAt(0).toString(16).toUpperCase()}}`
  )
}

export const hasHiddenChars = (text: string): boolean => visibleText(text) !== text

/**
 * Lines a diff has of its own, always with a bare newline: they say nothing about the file. Codex ends the
 * diff of a file it also moves with the new path. That is the last line only: each line of the file has a
 * sign before it, and a path with a line break in it is left in, so its diff counts as mixed.
 */
const DIFF_OWN =
  /(?<![^\n])@@ -[\d,]+ \+[\d,]+ @@.*\n|\n\\ No newline at end of file(?:\n|$)|(?<!\r)\n\nMoved to: .*$/g

/**
 * The text of a file with plain newlines, when every line ending in it is a CRLF; null when one is not, or
 * when there is none. A carriage return that is not part of one stays. Whoever draws the result says that
 * the endings are CRLF.
 */
export function fromCrlf(text: string, isDiff = false): string | null {
  // The break before that marker is the diff's, so a carriage return there ends no line of the file.
  if (isDiff && text.includes('\r\n\\ No newline at end of file')) return null
  const ofFile = isDiff ? text.replace(DIFF_OWN, '') : text
  if (!ofFile.includes('\r\n') || /(?<!\r)\n/.test(ofFile)) return null
  return text.replaceAll('\r\n', '\n')
}
