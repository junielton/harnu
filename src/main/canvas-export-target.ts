/**
 * Where an exported image of a board may be written, and writing it (canvas export). Node only,
 * no electron: the `export_canvas` verb and the pane's Save share it.
 */

import { realpathSync } from 'node:fs'
import path from 'node:path'
import { isDeniedPagePath } from './browser/page-url'
import { atomicWriteFile } from './mcp/atomic-write'
import { resolveInsideRepo } from './missions/verbs-plan'

/** `board.harnucanvas.json` → `board`; the file name an export is proposed under. */
export function exportStem(boardPath: string): string {
  return path.basename(boardPath).replace(/(\.(harnu|capy)canvas)?\.json$/i, '')
}

/** The PNG `data` holds in base64, or `null` when it is something else. */
export function decodePng(data: unknown): Buffer | null {
  if (typeof data !== 'string') return null
  const bytes = Buffer.from(data, 'base64')
  return bytes.subarray(0, 8).toString('latin1') === '\x89PNG\r\n\x1a\n' ? bytes : null
}

/** The SVG file `data` is the text of, or `null` when it is something else. */
export function decodeSvg(data: unknown): Buffer | null {
  return typeof data === 'string' && data.startsWith('<svg ') ? Buffer.from(data, 'utf8') : null
}

/** The two kinds of file a board is exported as, and how each reads what the window drew. */
export type ExportFormat = 'png' | 'svg'
export const EXPORT_DECODERS = { png: decodePng, svg: decodeSvg } as const

export type ExportTarget = { ok: true; path: string } | { ok: false; error: string }

/** `full` with the part of it that exists followed through every link; the rest stays as written. */
export function physical(full: string): string {
  const tail: string[] = []
  for (let cur = full; ; cur = path.dirname(cur)) {
    try {
      return path.join(realpathSync(cur), ...tail)
    } catch {
      if (path.dirname(cur) === cur) return full
      tail.unshift(path.basename(cur))
    }
  }
}

/**
 * The file `out` names inside `folder`, relative or absolute. It is judged where it really is, with
 * every link followed, and the answer is that place: inside the folder, not in `.git` or project
 * memory, and ending in `.<ext>`.
 */
export function resolveExportTarget(folder: string, out: string, ext: ExportFormat): ExportTarget {
  const named = (p: string): boolean => p.toLowerCase().endsWith(`.${ext}`)
  if (!named(out)) return { ok: false, error: `\`out\` must end in .${ext}: ${out}` }
  // The containment check reads a backslash as a separator, so what is written does too.
  const spelled = out.replace(/\\/g, '/')
  // In or out, links followed; a link that leads nowhere and a `..` to nowhere are out.
  if (resolveInsideRepo(folder, spelled) === null) {
    return { ok: false, error: `\`out\` must stay inside the folder, links followed: ${out}` }
  }
  const lexical = path.resolve(folder, spelled)
  const rel = path.relative(realpathSync(folder), physical(lexical))
  const segments = [rel, path.relative(folder, lexical)].map((p) => p.split(path.sep))
  if (segments.some(isDeniedPagePath)) {
    return { ok: false, error: `\`out\` may not be in .git or in project memory: ${out}` }
  }
  // A link with the right name may lead to another kind of file.
  if (!named(rel))
    return { ok: false, error: `\`out\` leads to a file that is not .${ext}: ${out}` }
  return { ok: true, path: path.join(folder, rel) }
}

/** Writes beside the target and renames over it, so a failure leaves an earlier file as it was. */
export function writeExport(target: string, bytes: Buffer): Promise<void> {
  return atomicWriteFile(target, bytes, 0o644)
}
