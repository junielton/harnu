/**
 * Memory U3 S-1 — the typed page model, pure.
 *
 * A typed page is one file, `pages/<kind>-<slug>.md`: a decision, gotcha, rule or concept with a
 * fixed frontmatter and a markdown body that ends with the usual `> provenance:` stamp.
 *
 * A leaf module: it has no runtime import, so the page gate (`memory-core.ts`) and the supersede chain
 * (`memory-entries.ts`) can both depend on it.
 */

import type { MemoryAuthor } from './memory-core'

export const TYPED_PAGE_KINDS = ['decision', 'gotcha', 'rule', 'concept'] as const
export type TypedPageKind = (typeof TYPED_PAGE_KINDS)[number]

/** Most evidence links a page carries (and it carries at least one). */
export const EVIDENCE_MAX = 5

/** Longest title, in characters. */
export const TYPED_TITLE_MAX = 120

/** `<kind>-<slug>`: the slug is lowercase ASCII words joined by single dashes. */
const TYPED_NAME = new RegExp(`^(${TYPED_PAGE_KINDS.join('|')})-[a-z0-9]+(?:-[a-z0-9]+)*$`)

/** The kind a page name (no directory, no `.md`) belongs to, or null when it is not a typed page. */
export function typedPageKind(name: string): TypedPageKind | null {
  return (TYPED_NAME.exec(name)?.[1] as TypedPageKind | undefined) ?? null
}

// ---- Slug -------------------------------------------------------------------

/** Longest slug, before a `-2` suffix. */
export const TYPED_SLUG_MAX = 60

/**
 * A title as a slug: lowercased, accents dropped, every run of anything else folded to one `-`,
 * trimmed of `-` and cut to {@link TYPED_SLUG_MAX}. A title with no letter or digit left (another
 * script, punctuation only) is `untitled`, so it still names a file.
 */
export function slugForTitle(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, TYPED_SLUG_MAX)
    .replace(/-+$/, '')
  return slug || 'untitled'
}

/** `<kind>-<slug>` for a title, with `-2`, `-3`, … when the name is taken. */
export function pickPageName(
  kind: TypedPageKind,
  title: string,
  taken: ReadonlySet<string>
): string {
  const base = `${kind}-${slugForTitle(title)}`
  let name = base
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}`
  return name
}

// ---- The file format ----------------------------------------------------------

/** The frontmatter of a typed page. The keys are the file's, and this is their order. */
export interface TypedPageFields {
  /** `e-<8 hex>`: what a later `supersedes` names. */
  id: string
  kind: TypedPageKind
  title: string
  /** `YYYY-MM-DD`. */
  valid_from: string
  author: MemoryAuthor
  /** 1..5 `[[<page id>]]` links. */
  evidence: string[]
  watches?: string[]
  supersedes?: string
  /** Written only by a later supersede. */
  superseded_by?: string
  /** `YYYY-MM-DD`, written only by a revert. A retracted page is never recalled. */
  retracted?: string
  proposal?: string
  taint?: 'tool-output'
}

/** A parsed typed page. */
export interface TypedPage {
  fields: TypedPageFields
  /** Everything after the frontmatter and its blank line. */
  body: string
  /** 1-indexed line of the `title:` key, where a hit on this page points. */
  titleLine: number
  /** Lines in the file. */
  lines: number
}

/** A plain `value` a YAML tool would read as null, a boolean or a number. */
const readsAsNonString = (value: string): boolean =>
  /^(true|false|null|yes|no|on|off|y|n|~)$/i.test(value) ||
  /^[+.]?\d[\d_.:eE+-]*$/.test(value) ||
  /^(0x[\da-f_]+|0o[0-7_]+|0b[01_]+|[+-]?\.(inf|nan))$/i.test(value)

/** A YAML scalar: plain when YAML would read it back as the same string, else double-quoted. */
function scalar(value: string): string {
  const plain =
    /^[^\s\-?:,[\]{}#&*!|>'"%@`]/.test(value) &&
    !/: |\s#|:$|\s$|[\p{Cc}\p{Zl}\p{Zp}]/u.test(value) &&
    !readsAsNonString(value)
  if (plain) return value
  // JSON leaves U+2028/U+2029 as they are, and the parser's `.` stops at them: escape them too.
  return JSON.stringify(value).replace(
    /[\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16)}`
  )
}

const singleQuoted = (value: string): string => `'${value.replace(/'/g, "''")}'`

/** An item of a flow list: a plain path or word as it is, anything else quoted. */
const flowItem = (value: string): string =>
  /^[A-Za-z0-9._/][A-Za-z0-9._/-]*$/.test(value) && !readsAsNonString(value)
    ? value
    : singleQuoted(value)

/** Render a typed page: the frontmatter, a blank line, then `body`. */
export function renderTypedPage(fields: TypedPageFields, body: string): string {
  const out = [
    '---',
    `id: ${fields.id}`,
    `kind: ${fields.kind}`,
    `title: ${scalar(fields.title)}`,
    `valid_from: ${fields.valid_from}`,
    `author: ${fields.author}`,
    `evidence: [${fields.evidence.map(singleQuoted).join(', ')}]`
  ]
  if (fields.watches?.length) out.push(`watches: [${fields.watches.map(flowItem).join(', ')}]`)
  if (fields.supersedes) out.push(`supersedes: ${fields.supersedes}`)
  if (fields.superseded_by) out.push(`superseded_by: ${fields.superseded_by}`)
  if (fields.retracted) out.push(`retracted: ${fields.retracted}`)
  if (fields.proposal) out.push(`proposal: ${fields.proposal}`)
  if (fields.taint) out.push(`taint: ${fields.taint}`)
  out.push('---')
  return `${out.join('\n')}\n\n${body}`
}

function unquote(raw: string): string {
  const value = raw.trim()
  if (value.length > 1 && value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value) as string
    } catch {
      return value.slice(1, -1)
    }
  }
  if (value.length > 1 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'")
  }
  return value
}

/** The items of a flow list `[a, 'b, c', "d"]`. */
function flowItems(raw: string): string[] {
  const item = /\s*('(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[^,]+?)\s*(?:,|$)/y
  const inner = raw.trim().replace(/^\[/, '').replace(/\]$/, '')
  const out: string[] = []
  for (let m = item.exec(inner); m; m = item.exec(inner)) out.push(unquote(m[1]))
  return out
}

/** Where the frontmatter closes (the index of its second `---` line), or -1. */
function frontmatterEnd(lines: readonly string[]): number {
  // Some editors save with a byte order mark: read past it, and leave it in the file.
  if (lines[0]?.replace(/^\uFEFF/, '').trimEnd() !== '---') return -1
  return lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---')
}

/**
 * Parse a typed page, or null when the file is not one (no frontmatter, or without an id, a known
 * kind, a title, a date or an author). Also reads the block lists and quoting an editor may write
 * back, since memory files are the user's to edit.
 */
export function parseTypedPage(content: string): TypedPage | null {
  const lines = content.split(/\r?\n/)
  const end = frontmatterEnd(lines)
  if (end === -1) return null

  const values = new Map<string, string>()
  const blocks = new Map<string, string[]>()
  let titleLine = 0
  let open: string[] | null = null
  for (let i = 1; i < end; i++) {
    const item = /^\s*-\s+(.*)$/.exec(lines[i])
    if (item) {
      open?.push(unquote(item[1]))
      continue
    }
    const key = /^([A-Za-z_]+):(.*)$/.exec(lines[i])
    if (!key) continue
    values.set(key[1], key[2].trim())
    open = []
    blocks.set(key[1], open)
    if (key[1] === 'title') titleLine = i + 1
  }

  const text = (key: string): string => unquote(values.get(key) ?? '')
  const list = (key: string): string[] => {
    const inline = values.get(key)
    return inline ? flowItems(inline) : (blocks.get(key) ?? [])
  }

  const id = text('id')
  const kind = text('kind') as TypedPageKind
  const title = text('title')
  const validFrom = text('valid_from')
  const author = text('author') as TypedPageFields['author']
  if (!/^e-[0-9a-f]{8}$/.test(id) || !TYPED_PAGE_KINDS.includes(kind)) return null
  if (!title || !validFrom || !author) return null

  const fields: TypedPageFields = {
    id,
    kind,
    title,
    valid_from: validFrom,
    author,
    evidence: list('evidence')
  }
  const watches = list('watches')
  if (watches.length > 0) fields.watches = watches
  if (text('supersedes')) fields.supersedes = text('supersedes')
  if (text('superseded_by')) fields.superseded_by = text('superseded_by')
  if (text('retracted')) fields.retracted = text('retracted')
  if (text('proposal')) fields.proposal = text('proposal')
  if (text('taint') === 'tool-output') fields.taint = 'tool-output'

  const rest = lines.slice(end + 1)
  if (rest[0] === '') rest.shift()
  return { fields, body: rest.join('\n'), titleLine, lines: lines.length }
}

/**
 * Mark a typed page as replaced by `newId`: its `superseded_by` key is added, in its place in the
 * key order, or rewritten when the successor it named was retracted. Returns the new content, or
 * null when the page cannot be superseded: it is not a typed page, it is retracted, or it already
 * has a live successor. No other line changes.
 */
export function markPageSuperseded(
  content: string,
  newId: string,
  retracted: ReadonlySet<string>
): string | null {
  const page = parseTypedPage(content)
  if (!page || page.fields.retracted || page.fields.id === newId) return null
  const current = page.fields.superseded_by
  if (current && !retracted.has(current)) return null

  const lines = content.split('\n')
  const end = frontmatterEnd(lines)
  const line = `superseded_by: ${newId}${lines[0].endsWith('\r') ? '\r' : ''}`
  const inFrontmatter = (re: RegExp): number =>
    lines.findIndex((l, i) => i > 0 && i < end && re.test(l))
  const own = inFrontmatter(/^superseded_by:/)
  if (own !== -1) {
    lines[own] = line
  } else {
    const later = inFrontmatter(/^(retracted|proposal|taint):/)
    lines.splice(later === -1 ? end : later, 0, line)
  }
  return lines.join('\n')
}

/**
 * Retract a typed page: its `retracted: <date>` key is added, in its place in the key order. The
 * only writer of that key, and what a revert does to a page: nothing is removed. Returns the new
 * content, or null when the page is not a typed page or is retracted already. No other line changes.
 */
export function markPageRetracted(content: string, date: string): string | null {
  const page = parseTypedPage(content)
  if (!page || page.fields.retracted || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const lines = content.split('\n')
  const end = frontmatterEnd(lines)
  const later = lines.findIndex((l, i) => i > 0 && i < end && /^(proposal|taint):/.test(l))
  lines.splice(
    later === -1 ? end : later,
    0,
    `retracted: ${date}${lines[0].endsWith('\r') ? '\r' : ''}`
  )
  return lines.join('\n')
}
