/**
 * Soft-wrap policy (spec D-1): prose wraps, code does not. Prose is Markdown and plain text;
 * everything else (code, config, logs, extensionless files) scrolls horizontally.
 */
export function shouldWrap(filePath: string): boolean {
  return /\.(md|markdown|mdx|txt|text)$/i.test(filePath)
}
