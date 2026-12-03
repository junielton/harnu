import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import type { Extension } from '@codemirror/state'
import { tags as t } from '@lezer/highlight'

/**
 * Syntax colours (design.md §9 "Syntax"). Every colour is a `--color-syntax-*` token declared in
 * `themes.css` for every theme and read by the browser at paint time, so a theme switch recolours
 * a live editor without rebuilding it. Operators, punctuation and plain names keep the editor's
 * body colour (`--color-text-2`), which is why there is no token for them.
 */
const color = (name: string): string => `var(--color-syntax-${name})`

export const codeHighlightStyle = HighlightStyle.define([
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: color('comment') },
  {
    tag: [
      t.keyword,
      t.controlKeyword,
      t.operatorKeyword,
      t.definitionKeyword,
      t.moduleKeyword,
      t.modifier,
      t.self
    ],
    color: color('keyword')
  },
  {
    tag: [t.string, t.special(t.string), t.regexp, t.character, t.docString, t.url],
    color: color('string')
  },
  {
    tag: [t.number, t.bool, t.null, t.atom, t.escape, t.constant(t.name), t.unit],
    color: color('constant')
  },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName],
    color: color('function')
  },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName)], color: color('type') },
  { tag: [t.propertyName, t.definition(t.propertyName)], color: color('property') },
  { tag: [t.tagName, t.angleBracket], color: color('tag') },
  { tag: [t.attributeName], color: color('attribute') },
  { tag: t.attributeValue, color: color('string') },
  // Markup (Markdown source, HTML text): headings and emphasis ride the same tokens.
  { tag: t.heading, color: color('keyword'), fontWeight: '600' },
  { tag: t.strong, fontWeight: '600' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.link, color: color('function'), textDecoration: 'underline' },
  { tag: t.quote, color: color('comment') },
  { tag: [t.monospace, t.contentSeparator], color: color('string') },
  { tag: [t.processingInstruction, t.meta], color: color('comment') },
  { tag: t.invalid, color: 'var(--color-red)' }
])

/** The highlighter every editor view mounts; languages only decide which tags a file produces. */
export const codeHighlighting: Extension = syntaxHighlighting(codeHighlightStyle)
