/**
 * The text of a picture (canvas map S-4). A picture is the graph's SVG read back as XML, and XML
 * refuses some characters outright: one of them in any label, and no picture could be made of the
 * board. A session that pastes coloured terminal output sends exactly those.
 */

/** Everything outside XML 1.0's `Char`: control characters, half a surrogate pair, U+FFFE, U+FFFF. */
const NOT_XML = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu

/** `text` without them. For the picture only: the board keeps what was sent. */
export function xmlSafe(text: string): string {
  return text.replace(NOT_XML, '')
}
