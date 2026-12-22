import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser'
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
 * the previous bytes kept as `<file>.backup`, and an unparseable file is never written. Every path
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

async function atomicWrite(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmp, content, 'utf8')
  try {
    await rename(tmp, path)
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}

/** The file's own line end and indent, so an added key looks like its neighbours. */
function formatOf(raw: string): { eol: string; tabSize: number; insertSpaces: boolean } {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  const indent = /\n([ \t]+)"/.exec(raw)?.[1] ?? '  '
  return indent.startsWith('\t')
    ? { eol, tabSize: 1, insertSpaces: false }
    : { eol, tabSize: indent.length, insertSpaces: true }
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
    const { raw, error } = await readRaw(path)
    if (error) return { ok: false, error: 'unreadable' }
    const before = raw ?? ''
    if (parseObject(before) === null) return { ok: false, error: 'corrupt: not written' }

    let text = before.trim() === '' ? '{}\n' : before
    const formattingOptions = formatOf(text)
    const edit = (p: string, value: unknown): void => {
      text = applyEdits(text, modify(text, p.split('.'), value, { formattingOptions }))
    }
    for (const [p, value] of Object.entries(patch.set ?? {})) edit(p, value)
    for (const p of patch.unset ?? []) edit(p, undefined)

    const settings = parseObject(text)
    if (settings === null) return { ok: false, error: 'edit produced invalid JSON: not written' }
    if (text === before) return { ok: true, settings }
    if (raw !== null && opts.backup !== false)
      await writeFile(`${path}.backup`, raw, 'utf8').catch(() => {})
    await atomicWrite(path, text)
    return { ok: true, settings }
  })
}
