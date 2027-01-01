import { ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { isPathAllowed } from './settings'
import { keybindingsFilePath } from './keybindings'
import { readUserProjects } from './user-projects'
import { scanFolders } from './claude-reader'
import { probeGitMetaBatch } from './git-probe'
import {
  readGlobalMemoryConfig,
  resolveEffectiveMemoryConfig,
  sanitizeMemoryConfig
} from './memory-location'
import {
  isCentralMemoryFolderName,
  resolveMemoryCheckout,
  resolveMemoryDir
} from './mcp/memory-core'
import { listGraphPages } from './mcp/memory-store'
import { parseGlobalPage } from './mcp/memory-global-core'
import { globalRoot } from './mcp/memory-global-store'
import {
  isNotesAssetPath,
  isNotesAssetSymlink,
  isNotesFilePath,
  isNotesSymlink
} from './notes-core'
import {
  MAX_MARKDOWN_BYTES,
  BINARY_SNIFF_BYTES,
  classifyFileKind,
  imageMimeType,
  type MarkdownDenyCode
} from './markdown-core'

/**
 * Confined file reader (T74 S1; broadened by Cluster G to ANY text file). A
 * renderer/agent hands us an absolute path; we read its UTF-8 contents ONLY
 * when the path is contained by one of Harnu's *known folders* (the pinned
 * folders + the scanned `~/.claude` roots — the SAME source the MCP gate uses
 * in `server.ts`), fits under a size cap, and doesn't look binary (a NUL-byte
 * sniff of the first {@link BINARY_SNIFF_BYTES} bytes — Cluster G).
 *
 * This follows the precedent shape of `session:digest` (`session-ops.ts`): an
 * absolute path → confine → `{ ok, ... }` envelope. It is deliberately NOT the
 * same reader: digest confines to a single hardcoded root
 * (`~/.claude/projects/`) and tails JSONL; here the allowed roots are dynamic
 * (whatever the operator pinned / Harnu discovered) and we read the whole file.
 *
 * Containment reuses the pure, already-tested helpers from `settings.ts`
 * (`isPathAllowed` → `isPathWithinRoot` → `path.relative`), so `..` traversal,
 * absolute re-roots, and false-positive prefixes (`projects-other/`) are all
 * rejected without a bespoke check. Cluster G retired the `.md`/`.markdown`/
 * `.txt` extension ALLOWLIST that used to gate admission here — any file can be
 * opened as text now; only its CONTENT (binary sniff) and size still refuse it.
 * The size cap + deny vocabulary + binary sniff live in the pure
 * `markdown-core.ts` (shared with the confined writer and the `open_file` MCP
 * validator); they are re-exported here so the existing S1 containment tests
 * keep their import surface.
 */

export {
  PROSE_EXTENSIONS,
  CANVAS_SUFFIX,
  MAX_MARKDOWN_BYTES,
  BINARY_SNIFF_BYTES,
  isProseExt,
  isCanvasPath,
  looksBinary,
  classifyFileKind,
  imageMimeType,
  type MarkdownDenyCode
} from './markdown-core'

export interface MarkdownReadOk {
  ok: true
  /** The resolved absolute path actually read (relative `base` inputs are resolved here). */
  path: string
  /**
   * How `content` is encoded: `text` = full UTF-8 file contents; `image` = a
   * `data:<mime>;base64,…` URL for an `<img>` src (the image fast-path —
   * common image extensions render inline instead of the binary refusal; the
   * renderer CSP already allows `img-src data:`, while `file://` would be
   * blocked).
   */
  kind: 'text' | 'image'
  /** Full UTF-8 file contents (`kind: 'text'`) or a data: URL (`kind: 'image'`). */
  content: string
  /**
   * The file opens for reading only: nothing can write it, and nothing watches it. Set for a memory
   * page in central storage, which lies outside every known root (memory U4).
   */
  readOnly?: true
}
export interface MarkdownReadErr {
  ok: false
  code: MarkdownDenyCode
  /** Short human-readable reason (English fallback; the renderer localizes by `code`). */
  error: string
}
export type MarkdownReadResult = MarkdownReadOk | MarkdownReadErr

/**
 * Pure gate — is this ALREADY-RESOLVED absolute path allowed to be read?
 * Cluster G narrowed this to root-containment ONLY — the extension allowlist
 * that used to live here (`hasAllowedMarkdownExt`) is gone; any path can be
 * opened as text now, and only the binary sniff (content, checked once the
 * bytes are on hand) or the size cap can still refuse it. Exported for unit
 * tests (containment: `..`, absolute, false-positive prefix).
 *
 * `allowExact` (T1 P5) is a single absolute path that passes the gate even when
 * it lives outside every known root — `keybindings.json`, which the editor pane
 * reaches through `markdown:read` / `markdown:write` / `markdown:watch`. Only
 * those three channels pass it; the MCP `open_file` validator calls this with
 * two args, so an agent still cannot read the file.
 */
export function checkMarkdownReadAllowed(
  resolvedPath: string,
  roots: string[],
  allowExact?: string | null
): { ok: true } | { ok: false; code: Extract<MarkdownDenyCode, 'outside-roots'> } {
  if (allowExact && path.resolve(allowExact) === resolvedPath) return { ok: true }
  if (!isPathAllowed(resolvedPath, roots)) return { ok: false, code: 'outside-roots' }
  return { ok: true }
}

/**
 * True when `resolvedPath` is admitted *only* by the exact-path exception
 * (T1 P5) AND the file on disk is a symlink. `checkMarkdownReadAllowed` skips
 * the known-roots containment for the exact path, so without this a symlink
 * planted at `keybindings.json` would let `fs.readFile` / `fs.writeFile`
 * (which follow links) resolve to a target outside every known root. The
 * reader and writer both refuse in that case; the watcher already sets
 * chokidar's `followSymlinks: false`.
 */
export async function isExactPathSymlink(
  resolvedPath: string,
  allowExact?: string | null
): Promise<boolean> {
  if (!allowExact || path.resolve(allowExact) !== resolvedPath) return false
  try {
    return (await fs.lstat(resolvedPath)).isSymbolicLink()
  } catch {
    return false // absent / unreadable — the normal open path reports that
  }
}

/**
 * The full gate the renderer-facing read / write / watch channels share: known-roots
 * containment (plus the `allowExact` exception), widened to admit Quick-notes files
 * (`<main checkout>/.harnu/notes/YYYY-MM-DD.md`) when only a worktree of that repo
 * is a known root. Symlinks are refused (`allowExact` file; a note file or its
 * notes dir). Computed per call, nothing stored. The MCP `open_file` validator does
 * NOT use this — it keeps calling `checkMarkdownReadAllowed` directly.
 */
export async function markdownGate(
  resolved: string,
  allowExact?: string | null
): Promise<
  { ok: true } | { ok: false; code: Extract<MarkdownDenyCode, 'outside-roots' | 'symlink'> }
> {
  const roots = await markdownKnownRoots()
  const notes = isNotesFilePath(resolved, roots)
  if (!checkMarkdownReadAllowed(resolved, roots, allowExact).ok && !notes) {
    return { ok: false, code: 'outside-roots' }
  }
  if (await isExactPathSymlink(resolved, allowExact)) return { ok: false, code: 'symlink' }
  if (notes && (await isNotesSymlink(resolved))) return { ok: false, code: 'symlink' }
  return { ok: true }
}

/**
 * {@link markdownGate} for READS only: the same gate, plus the images pasted next to a
 * Quick note (`<main checkout>/.harnu/notes/assets/<image>`), so the preview can show them
 * when only a worktree of the repo is a known root, plus the pages of a memory kept in central
 * storage ({@link centralMemoryPageGate}) and the accepted pages of the global memory
 * ({@link globalMemoryPageGate}). Never used by the writer or the watcher.
 */
export async function markdownReadGate(
  resolved: string,
  allowExact?: string | null
): Promise<
  | { ok: true; readOnly?: true }
  | { ok: false; code: Extract<MarkdownDenyCode, 'outside-roots' | 'symlink'> }
> {
  const gate = await markdownGate(resolved, allowExact)
  if (gate.ok || gate.code !== 'outside-roots') return gate
  const global = await globalMemoryPageGate(resolved)
  if (global) return global
  const roots = await markdownKnownRoots()
  if (!isNotesAssetPath(resolved, roots)) return centralMemoryPageGate(resolved, roots)
  if (await isNotesAssetSymlink(resolved)) return { ok: false, code: 'symlink' }
  return { ok: true }
}

/**
 * Admits, read only, an accepted page of the global memory: `rules/<slug>.md` or
 * `gotchas/<slug>.md` under its root, with no link from the root down. What waits, what was turned
 * down and the two maps beside them are no page. Null for a path of another shape.
 */
async function globalMemoryPageGate(
  resolved: string
): Promise<{ ok: true; readOnly: true } | { ok: false; code: 'symlink' } | null> {
  const root = globalRoot()
  if (!resolved.endsWith('.md') || !resolved.startsWith(root + path.sep)) return null
  const id = path.relative(root, resolved).split(path.sep).join('/').slice(0, -'.md'.length)
  if (!parseGlobalPage(`global/${id}`).ok) return null
  for (let at = resolved; at !== path.dirname(root); at = path.dirname(at)) {
    const stat = await fs.lstat(at).catch(() => null)
    if (stat?.isSymbolicLink()) return { ok: false, code: 'symlink' }
  }
  return { ok: true, readOnly: true }
}

/** The folders of a memory that hold pages. */
const PAGE_FOLDERS = new Set(['pages', 'roadmap', 'sessions', 'archive', 'learning'])

/** The central memory folder and page id `resolved` would be, judged by its shape alone. */
function centralPage(resolved: string): { dir: string; id: string } | null {
  if (!resolved.endsWith('.md') || resolved.includes('\0')) return null
  // A page is one or two segments deep: `hot.md`, `pages/<slug>.md`.
  for (const dir of [path.dirname(resolved), path.dirname(path.dirname(resolved))]) {
    if (!isCentralMemoryFolderName(path.basename(dir))) continue
    const segments = path.relative(dir, resolved).split(path.sep)
    if (segments.some((s) => s.startsWith('.'))) continue
    if (segments.length === 2 && !PAGE_FOLDERS.has(segments[0])) continue
    return { dir, id: segments.join('/').slice(0, -'.md'.length) }
  }
  return null
}

/**
 * Admits, read only, exactly what the memory graph draws in the central memory folder of a folder
 * Harnu knows: a page in {@link listGraphPages}, whatever its name, so no node is drawn and then
 * refused. The same text is already readable through `memory_read` and the Memory pane. No link is
 * followed from the central root down. A path of the shape of a page where nothing is there passes,
 * so that the reader can say the page is gone. A path of another shape, or under no configured
 * central root, costs no more than a refusal did.
 */
async function centralMemoryPageGate(
  resolved: string,
  roots: string[]
): Promise<{ ok: true; readOnly: true } | { ok: false; code: 'outside-roots' | 'symlink' }> {
  const refused = { ok: false, code: 'outside-roots' } as const
  const page = centralPage(resolved)
  if (!page) return refused
  const { dir, id } = page
  const centralRoot = path.dirname(dir)
  const [globalConfig, { projects }] = await Promise.all([
    readGlobalMemoryConfig(),
    readUserProjects()
  ])
  // A record edited by hand may say `central` and name no root: it configures nothing.
  const configured = [globalConfig, ...projects.map((p) => p.memoryOverride)]
    .map(sanitizeMemoryConfig)
    .some(
      (c) =>
        c.mode === 'central' && path.join(c.root, path.sep) === path.join(centralRoot, path.sep)
    )
  if (!configured) return refused

  // The same resolution the memory store does, read from each repo's `.git`: no git per folder.
  const metas = await probeGitMetaBatch(roots)
  const seen = new Set<string>()
  for (const root of roots) {
    const repoId = metas.get(root)?.repoId
    const checkout = resolveMemoryCheckout(root, repoId)
    // The folder's name carries the checkout's hash, so most repos end here.
    const named = resolveMemoryDir(root, repoId, { mode: 'central', root: centralRoot })
    if (named !== dir || seen.has(checkout)) continue
    seen.add(checkout)
    const config = await resolveEffectiveMemoryConfig(checkout)
    if (resolveMemoryDir(root, repoId, config) !== dir) continue
    for (let at = resolved; at !== centralRoot; at = path.dirname(at)) {
      const stat = await fs.lstat(at).catch(() => null)
      if (stat?.isSymbolicLink()) return { ok: false, code: 'symlink' }
    }
    const there = await fs.lstat(resolved).then(
      () => true,
      (err: NodeJS.ErrnoException) => err.code !== 'ENOENT'
    )
    // Listed last: it is the one step that costs with the size of the memory.
    if (there && !(await listGraphPages(dir).catch((): string[] => [])).includes(id)) return refused
    return { ok: true, readOnly: true }
  }
  return refused
}

/** English fallbacks — the renderer keys its own localized copy off `code`. */
const DENY_MESSAGE: Record<MarkdownDenyCode, string> = {
  'invalid-path': 'invalid path',
  'outside-roots': 'refusing to read outside the known Harnu folders',
  binary: 'refusing to open a binary file as text',
  'too-large': 'file is too large to preview',
  'not-found': 'file not found',
  'read-failed': 'failed to read file',
  'write-failed': 'failed to write file',
  symlink: 'refusing to follow a symlink at this path'
}

function deny(code: MarkdownDenyCode): MarkdownReadErr {
  return { ok: false, code, error: DENY_MESSAGE[code] }
}

/**
 * The live known-folder roots: pinned user folders + scanned roots. Same policy
 * source as the MCP gate (`readUserProjects()` + `scanFolders()`), so a folder
 * the operator can see in the sidebar is exactly one the viewer can read from.
 * Exported so the confined WRITER (`markdown-write.ts`) and the `open_file` MCP
 * verb (`mcp/server.ts`) confine against the exact same root set as the reader.
 */
export async function markdownKnownRoots(): Promise<string[]> {
  const [projectsFile, folders] = await Promise.all([readUserProjects(), scanFolders()])
  return [...projectsFile.projects.map((p) => p.path), ...folders.map((f) => f.path)]
}

/**
 * Read `rawPath` (optionally resolved against `base` when it is a relative link
 * from an already-open document). Returns the confined `{ ok, kind, content,
 * path }` envelope. Any relative `base` input is resolved with `path.resolve`,
 * then the FINAL resolved path is re-confined — a malicious `base` can't escape
 * the roots. Cluster G: any (non-binary, under-cap) file is readable now — the
 * content is sniffed for a NUL byte in its first {@link BINARY_SNIFF_BYTES}
 * bytes and refused as `binary` before it's ever decoded as UTF-8. Image
 * fast-path: a common image extension skips the sniff and comes back as
 * `kind: 'image'` with a base64 data: URL (same size cap), so the viewer can
 * render it instead of refusing.
 */
export async function readMarkdownFile(
  rawPath: string,
  base?: string,
  allowExact?: string | null
): Promise<MarkdownReadResult> {
  if (typeof rawPath !== 'string' || rawPath.length === 0) return deny('invalid-path')
  const resolved =
    typeof base === 'string' && base.length > 0
      ? path.resolve(base, rawPath)
      : path.resolve(rawPath)

  const gate = await markdownReadGate(resolved, allowExact)
  if (!gate.ok) return deny(gate.code)

  let size: number
  try {
    const stat = await fs.stat(resolved)
    if (!stat.isFile()) return deny('not-found')
    size = stat.size
  } catch {
    return deny('not-found')
  }
  if (size > MAX_MARKDOWN_BYTES) return deny('too-large')

  let buf: Buffer
  try {
    buf = await fs.readFile(resolved)
  } catch {
    return deny('read-failed')
  }
  const kind = classifyFileKind(resolved, buf.subarray(0, Math.min(buf.length, BINARY_SNIFF_BYTES)))
  if (kind === 'binary') return deny('binary')
  if (kind === 'image') {
    // The size cap above already bounds the payload (2 MB → ~2.7 MB base64).
    const mime = imageMimeType(resolved) as string
    return {
      ok: true,
      path: resolved,
      kind,
      content: `data:${mime};base64,${buf.toString('base64')}`
    }
  }
  // `text` and `canvas` both come back as UTF-8 text: this envelope's `kind`
  // describes the ENCODING the renderer must decode, not which pane hosts the
  // file. Canvas ROUTING happens before this reader is ever reached (the
  // suffix match in the renderer's pane host, T218 U4), and `DiagramPane` reads
  // its document through the confined `canvas:read` gate — so a canvas path
  // that does arrive here (an explicit text read) still reads as text rather
  // than being refused.
  const content = buf.toString('utf8')
  return {
    ok: true,
    path: resolved,
    kind: 'text',
    content,
    ...(gate.readOnly && { readOnly: true })
  }
}

export function registerMarkdownReadHandlers(): void {
  ipcMain.handle(
    'markdown:read',
    (_e, args: { path: string; base?: string }): Promise<MarkdownReadResult> => {
      const { path: raw, base } = args ?? ({} as { path: string; base?: string })
      // T1 P5: the editor pane reads `keybindings.json` through this channel; it
      // lives outside every known root, so pass it as the exact-path exception.
      return readMarkdownFile(raw, base, keybindingsFilePath())
    }
  )
}
