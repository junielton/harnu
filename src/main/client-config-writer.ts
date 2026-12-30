import {
  chmod,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { dirname } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { getNodeValue, parse, parseTree, type Node, type ParseError } from 'jsonc-parser'
import { withSettingsLock } from './claude-settings'

/**
 * Another client's config file, edited one key at a time (T545 D5, plan D-8, spec §5.13).
 *
 * Claude's `settings.json` keeps its own writer (`claude-settings.ts`). A client whose file may
 * hold comments, trailing commas or keys Harnu has never heard of (Copilot's `settings.json`) is
 * written through `jsonc-parser`: each change is a text edit over the span of that one value, so
 * every other byte — comments, spacing, line ends, unknown keys — stays as it was.
 *
 * The same guarantees as Claude's writer: a per-path lock (shared with it), an atomic tmp + rename,
 * the previous bytes kept as `<file>.backup`, and an unparseable file is never written. The file
 * keeps its mode (a new one is 0600) and a symlink stays a symlink. Every path
 * must be in the descriptor's `writable` list; one outside it refuses the whole patch.
 */

export interface ClientConfigRead {
  path: string
  settings: Record<string, unknown>
  exists: boolean
  /** The file exists but does not parse to an object: the tab stays read-only. */
  corrupt: boolean
}

export interface ClientConfigPatch {
  /** dot-path → new value */
  set?: Record<string, unknown>
  /** dot-paths to delete */
  unset?: string[]
}

export interface ClientConfigPatchResult {
  ok: boolean
  settings?: Record<string, unknown>
  error?: string
}

const PARSE_OPTIONS = { allowTrailingComma: true, disallowComments: false }

function parseObject(raw: string): Record<string, unknown> | null {
  if (raw.trim() === '') return {}
  const errors: ParseError[] = []
  const value = parse(raw, errors, PARSE_OPTIONS) as unknown
  if (errors.length || !value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

async function readRaw(path: string): Promise<{ raw: string | null; error: boolean }> {
  try {
    return { raw: await readFile(path, 'utf8'), error: false }
  } catch (err) {
    return { raw: null, error: (err as NodeJS.ErrnoException).code !== 'ENOENT' }
  }
}

/** Read and classify a client's config file for the tab. Never throws. */
export async function readClientConfig(path: string): Promise<ClientConfigRead> {
  const { raw, error } = await readRaw(path)
  // An unreadable file reads as corrupt, so the tab never offers edits against an unknown state.
  if (error) return { path, settings: {}, exists: true, corrupt: true }
  if (raw === null) return { path, settings: {}, exists: false, corrupt: false }
  const parsed = parseObject(raw)
  return parsed
    ? { path, settings: parsed, exists: true, corrupt: false }
    : { path, settings: {}, exists: true, corrupt: true }
}

type Destination = { target: string; mode: number } | { error: string }

/**
 * Where a write to `path` lands and the mode it must have. A symlink (a config kept in a dotfiles
 * repo) is written through, so the link stays; a dangling one is refused. A new file is private.
 */
async function destinationOf(path: string): Promise<Destination> {
  let target = path
  try {
    if ((await lstat(path)).isSymbolicLink()) {
      try {
        target = await realpath(path)
      } catch {
        return { error: 'symlink target is missing: not written' }
      }
    }
    return { target, mode: (await stat(target)).mode & 0o777 }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { target, mode: 0o600 }
    return { error: 'unreadable' }
  }
}

async function atomicWrite(path: string, content: string, mode: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
  try {
    // Private until it has its mode; `chmod`, so the umask cannot change what was asked for.
    await writeFile(tmp, content, { encoding: 'utf8', mode: 0o600 })
    await chmod(tmp, mode)
    await rename(tmp, path)
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}

// ── One key, one span ──────────────────────────────────────────────────────────────────────────
// Not `jsonc-parser`'s `modify`: with formatting it re-lays out the whole line beside the edit, so
// a neighbour written on one line (`"trustedWorkspaces": ["/w"]`) came out on three.

/** The file's own line end and indent unit, so an added key looks like its neighbours. */
function layoutOf(text: string): { eol: string; unit: string } {
  return {
    eol: text.includes('\r\n') ? '\r\n' : '\n',
    unit: /\n([ \t]+)"/.exec(text)?.[1] ?? '  '
  }
}

const lineStart = (text: string, at: number): number => text.lastIndexOf('\n', at - 1) + 1
const lineEnd = (text: string, at: number): number => {
  const i = text.indexOf('\n', at)
  return i === -1 ? text.length : i
}
const indentAt = (text: string, at: number): string =>
  /^[ \t]*/.exec(text.slice(lineStart(text, at), at))![0]
const splice = (text: string, from: number, to: number, insert = ''): string =>
  text.slice(0, from) + insert + text.slice(to)

/** The next character at or after `from` that is not whitespace or a comment. */
function nextToken(text: string, from: number): number {
  const trivia = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\//y
  let at = from
  for (trivia.lastIndex = at; trivia.test(text); trivia.lastIndex = at) at = trivia.lastIndex
  return at
}

/** A value on one line, with a space after colons and commas when its neighbours have one. */
function inline(value: unknown, spaced: boolean): string {
  const comma = spaced ? ', ' : ','
  if (Array.isArray(value)) return `[${value.map((v) => inline(v ?? null, spaced)).join(comma)}]`
  if (value && typeof value === 'object') {
    const colon = spaced ? ': ' : ':'
    const entries = Object.entries(value).filter(([, v]) => v !== undefined)
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}${colon}${inline(v, spaced)}`).join(comma)}}`
  }
  return JSON.stringify(value)
}

const block = (value: unknown, indent: string, l: { eol: string; unit: string }): string =>
  JSON.stringify(value, null, l.unit).replace(/\n/g, l.eol + indent)

/** An edit Harnu will not make; its message is what the operator reads. */
class Refusal extends Error {}

/** The property named `key`. A key written twice is refused: which one is meant is not ours to guess. */
function propertyOf(node: Node, key: string): Node | undefined {
  const found = node.children?.filter((p) => p.children?.[0].value === key) ?? []
  if (found.length > 1) {
    throw new Refusal(
      `"${key}" is written more than once in the file: remove the extra one by hand, then try again`
    )
  }
  return found[0]
}

const spacedAfterColon = (text: string, property: Node): boolean => {
  const [key, value] = property.children!
  return /:\s/.test(text.slice(key.offset + key.length, value.offset))
}

/** Add `key` to the object `node`, after its last property. */
function insert(
  text: string,
  node: Node,
  key: string,
  value: unknown,
  spacedParent: boolean
): string {
  const l = layoutOf(text)
  const open = node.offset
  const close = node.offset + node.length - 1
  // Just after the last thing inside the braces: a property, its comma or a comment.
  let end = close
  while (/\s/.test(text[end - 1])) end--
  const closingOnItsLine = text.slice(end, close).includes('\n')
  const properties = node.children ?? []
  const last = properties.at(-1)
  const name = JSON.stringify(key)

  if (!last) {
    const inner = text.slice(open + 1, close)
    const alone = text.slice(lineStart(text, open), open).trim() === ''
    if (inner.includes('\n') || alone) {
      const base = indentAt(text, open)
      const indent = base + l.unit
      const line = `${l.eol}${indent}${name}: ${block(value, indent, l)}`
      return splice(text, end, end, closingOnItsLine ? line : `${line}${l.eol}${base}`)
    }
    const colon = spacedParent ? ': ' : ':'
    const gap = text[end - 1] === '{' ? '' : ' '
    return splice(text, end, end, `${gap}${name}${colon}${inline(value, spacedParent)}`)
  }

  const valueEnd = last.offset + last.length
  const hasComma = text[nextToken(text, valueEnd)] === ','
  const multiline =
    text.slice(open, properties[0].offset).includes('\n') ||
    text.slice(valueEnd, close).includes('\n')
  const spaced = spacedAfterColon(text, last)
  let added: string
  if (multiline) {
    const indent = indentAt(text, last.offset)
    added = `${l.eol}${indent}${name}: ${block(value, indent, l)}`
  } else {
    added = `${spaced ? ' ' : ''}${name}${spaced ? ': ' : ':'}${inline(value, spaced)}`
  }
  if (hasComma) return splice(text, end, end, `${added},`)
  // The comma goes right after the value, before any comment on its line.
  return splice(splice(text, end, end, added), valueEnd, valueEnd, ',')
}

function setAt(text: string, path: string[], value: unknown): string {
  let node = parseTree(text, [], PARSE_OPTIONS)!
  let spaced = true
  for (let i = 0; i < path.length; i++) {
    const property = propertyOf(node, path[i])
    if (!property) {
      const nested = path.slice(i + 1).reduceRight<unknown>((v, k) => ({ [k]: v }), value)
      return insert(text, node, path[i], nested, spaced)
    }
    const current = property.children![1]
    if (i === path.length - 1) {
      // Unchanged: keep the bytes, however the value is laid out.
      const old = JSON.parse(JSON.stringify(getNodeValue(current))) as unknown
      if (isDeepStrictEqual(old, value)) return text
      const from = current.offset
      const to = from + current.length
      const next =
        value === null || typeof value !== 'object'
          ? JSON.stringify(value)
          : text.slice(from, to).includes('\n')
            ? block(value, indentAt(text, from), layoutOf(text))
            : inline(value, spacedAfterColon(text, property))
      return splice(text, from, to, next)
    }
    if (current.type !== 'object') {
      throw new Error(`"${path.slice(0, i + 1).join('.')}" is not an object`)
    }
    spaced = spacedAfterColon(text, property)
    node = current
  }
  return text
}

/** Cut one token, and the line it was on when nothing else is left of it. */
function cutToken(text: string, from: number, to: number): string {
  let out = splice(text, from, to)
  const start = lineStart(out, from)
  if (out.slice(start, from).trim() === '') {
    let next = from
    while (/[ \t]/.test(out[next] ?? '')) next++
    out = splice(out, from, next)
  }
  let end = lineEnd(out, start)
  // The cut left the end of its line: the space that led up to it goes too.
  const at = Math.min(from, end)
  if (out.slice(at, end).trim() === '') {
    let back = at
    while (back > start && /[ \t]/.test(out[back - 1])) back--
    out = splice(out, back, at)
    end -= at - back
  }
  return out.slice(start, end).trim() === '' && end < out.length ? splice(out, start, end + 1) : out
}

/** Delete one property with its comma. Comments stay. */
function removeAt(text: string, path: string[]): string {
  let node: Node = parseTree(text, [], PARSE_OPTIONS)!
  for (const key of path.slice(0, -1)) {
    const value = propertyOf(node, key)?.children![1]
    if (value?.type !== 'object') return text
    node = value
  }
  const property = propertyOf(node, path[path.length - 1])
  if (!property) return text
  const properties = node.children!
  const index = properties.indexOf(property)
  let from = property.offset
  let to = from + property.length
  const commaAt = nextToken(text, to)
  const hasComma = text[commaAt] === ','
  if (hasComma) to = commaAt + 1
  // The last property without a trailing comma takes the comma before it instead.
  let previousComma = -1
  if (!hasComma && index > 0) {
    const before = properties[index - 1]
    previousComma = nextToken(text, before.offset + before.length)
  }

  // A comment between the property's parts, or before its comma, stays: cut the parts one by one.
  const [name, value] = property.children!
  const nameEnd = name.offset + name.length
  const gaps =
    text.slice(nameEnd, value.offset) +
    text.slice(value.offset + value.length, hasComma ? commaAt : value.offset + value.length)
  if (/\/[/*]/.test(gaps)) {
    const colonAt = nextToken(text, nameEnd)
    const spans: [number, number][] = [
      [name.offset, nameEnd],
      [colonAt, colonAt + 1],
      [value.offset, value.offset + value.length]
    ]
    if (hasComma) spans.push([commaAt, commaAt + 1])
    else if (previousComma !== -1) spans.unshift([previousComma, previousComma + 1])
    return spans.reduceRight((out, [a, b]) => cutToken(out, a, b), text)
  }

  const start = lineStart(text, from)
  const end = lineEnd(text, to)
  const clean = text.slice(start, from).trim() === ''
  const rest = text.slice(to, end).trim()
  if (clean && rest === '') {
    // The whole line, with the line break after it (or before it, on the last line).
    if (end < text.length) [from, to] = [start, end + 1]
    else [from, to] = [Math.max(0, start - (text[start - 2] === '\r' ? 2 : 1)), end]
  } else if (clean && rest.startsWith('//')) {
    while (/[ \t]/.test(text[to])) to++
  } else if (properties.length === 1) {
    const open = node.offset + 1
    const close = node.offset + node.length - 1
    if (text.slice(open, from).trim() === '' && text.slice(to, close).trim() === '') {
      ;[from, to] = [open, close]
    }
  } else if (hasComma) {
    while (/[ \t]/.test(text[to])) to++
  } else {
    while (/[ \t]/.test(text[from - 1])) from--
  }

  const out = splice(text, from, to)
  return previousComma === -1 ? out : splice(out, previousComma, previousComma + 1)
}

/** `current` with `patch` applied as data: what the edited text must parse to. */
function intended(
  current: Record<string, unknown>,
  patch: ClientConfigPatch
): Record<string, unknown> {
  const out = structuredClone(current)
  const apply = (path: string, value: unknown): void => {
    const keys = path.split('.')
    const last = keys.pop()!
    let node = out
    for (const key of keys) {
      if (node[key] === undefined) {
        if (value === undefined) return
        node[key] = {}
      }
      node = node[key] as Record<string, unknown>
    }
    if (value === undefined) delete node[last]
    else node[last] = JSON.parse(JSON.stringify(value))
  }
  for (const [path, value] of Object.entries(patch.set ?? {})) apply(path, value)
  for (const path of patch.unset ?? []) apply(path, undefined)
  return out
}

/**
 * Apply `patch` to the file at `path`, one span per key. Refused, with the file untouched, when a
 * path is not `writable`, the file does not parse, or `readOnly` (the client's version is unknown
 * or outside the range Harnu was tested against; a string says which). `backup: false` (T545 E4) leaves no `<file>.backup` beside a file Harnu
 * shares with the operator, where it may add nothing but its own key.
 */
export async function patchClientConfig(
  path: string,
  writable: readonly string[],
  patch: ClientConfigPatch,
  opts: { readOnly?: boolean | string; backup?: boolean } = {}
): Promise<ClientConfigPatchResult> {
  if (opts.readOnly) {
    const why = typeof opts.readOnly === 'string' ? opts.readOnly : null
    return { ok: false, error: why ?? 'read-only: outside the tested range' }
  }
  const allowed = new Set(writable)
  const paths = [...Object.keys(patch.set ?? {}), ...(patch.unset ?? [])]
  const refused = paths.filter((p) => !allowed.has(p))
  if (refused.length) return { ok: false, error: `not writable: ${refused.join(', ')}` }

  return withSettingsLock(path, async () => {
    const to = await destinationOf(path)
    if ('error' in to) return { ok: false, error: to.error }
    const { raw, error } = await readRaw(path)
    if (error) return { ok: false, error: 'unreadable' }
    const before = raw ?? ''
    if (parseObject(before) === null) return { ok: false, error: 'corrupt: not written' }

    let text = before.trim() === '' ? '{}\n' : before
    try {
      for (const [p, value] of Object.entries(patch.set ?? {})) {
        text = value === undefined ? removeAt(text, p.split('.')) : setAt(text, p.split('.'), value)
      }
      for (const p of patch.unset ?? []) text = removeAt(text, p.split('.'))
    } catch (err) {
      if (err instanceof Refusal) return { ok: false, error: `${err.message}. Not written.` }
      throw err
    }

    const settings = parseObject(text)
    if (settings === null) return { ok: false, error: 'edit produced invalid JSON: not written' }
    // The last guard: what would be written must hold the asked change and nothing else.
    if (!isDeepStrictEqual(settings, intended(parseObject(before)!, patch))) {
      return { ok: false, error: 'the edit did not make the intended change: not written' }
    }
    if (text === before) return { ok: true, settings }
    if (raw !== null && opts.backup !== false)
      // Its source's mode, so a backup is never more open than the file it copies.
      await atomicWrite(`${path}.backup`, raw, to.mode).catch(() => {})
    await atomicWrite(to.target, text, to.mode)
    return { ok: true, settings }
  })
}
