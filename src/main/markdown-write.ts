import { ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { inHomeFolder, isBadHome, saveNote } from './bots/files'
import { MAX_MARKDOWN_BYTES, type MarkdownDenyCode } from './markdown-core'
import { markdownGate } from './markdown-read'
import { keybindingsFilePath } from './keybindings'
import { suppressNextChange } from './markdown-watch'

/**
 * Confined file WRITER (T74 phase 2 — edit/create files in the app; broadened
 * by Cluster G to any text file, not just markdown). Writing is the most
 * sensitive surface of this feature, so it MIRRORS the read containment
 * exactly (same known-folder roots, same size cap) and adds nothing looser
 * beyond the notes rule below:
 *
 *  - **Containment** goes through `markdownGate` from the reader — a single source
 *    of truth: `checkMarkdownReadAllowed` + `markdownKnownRoots`, plus one narrow
 *    exception, a Quick-notes file (`<main checkout>/.harnu/notes/YYYY-MM-DD.md`)
 *    of a repo whose worktree is a known root, refused if symlinked. `..` traversal,
 *    absolute re-roots, and false-positive prefixes (`harnu-secrets/`) are rejected
 *    before a single byte is written; any other path outside the known folders can
 *    NEVER be created or overwritten.
 *  - **Extension** is NO LONGER gated (Cluster G) — the writer always persists a
 *    UTF-8 string from the editor, so there's no binary content to refuse here
 *    (the binary sniff only applies to READS of pre-existing files).
 *  - **Size cap** — refuse to persist more than {@link MAX_MARKDOWN_BYTES} so the
 *    viewer stays reproducible and a runaway buffer can't fill the disk.
 *  - **Atomic** — write to a `.tmp` sibling of this save's own then `rename` (like
 *    `helpers-store`), so a crash mid-write never truncates the operator's file and two
 *    saves at once never touch each other's. A note in a bot's home is the one exception:
 *    `saveNote` (`bots/files.ts`) writes into the file itself, and says why.
 *
 * The writer is INTENTIONALLY narrow: it takes a single absolute path + the full
 * new UTF-8 content and replaces the file. It creates a NEW file (used by the
 * "New markdown" flow) or overwrites an EXISTING one in place; it never appends,
 * moves, or deletes, and never touches anything outside the known roots.
 */

export interface MarkdownWriteOk {
  ok: true
  /** The resolved absolute path actually written. */
  path: string
  /** Bytes written (UTF-8). */
  bytes: number
}
export interface MarkdownWriteErr {
  ok: false
  code: MarkdownDenyCode
  /** Short human-readable reason (English fallback; the renderer localizes by `code`). */
  error: string
}
export type MarkdownWriteResult = MarkdownWriteOk | MarkdownWriteErr

/** English fallbacks — the renderer keys its own localized copy off `code`. */
const DENY_MESSAGE: Record<MarkdownDenyCode, string> = {
  'invalid-path': 'invalid path',
  'outside-roots': 'refusing to write outside the known Harnu folders',
  binary: 'refusing to write binary content',
  'too-large': 'refusing to write a file this large',
  'not-found': 'file not found',
  'read-failed': 'failed to read file',
  'write-failed': 'failed to write file',
  symlink: 'refusing to write through a symlink at this path'
}

function deny(code: MarkdownDenyCode): MarkdownWriteErr {
  return { ok: false, code, error: DENY_MESSAGE[code] }
}

/**
 * Write `content` to `rawPath` when — and only when — the resolved path is
 * contained by the known Harnu folders and the content fits under the size cap
 * (Cluster G: no extension gate — any path can be written). Returns the confined `{ ok, path, bytes }`
 * envelope (or `{ ok:false, code, error }`). Creates the file if absent,
 * overwrites in place if present; both cases go through the SAME containment.
 */
export async function writeMarkdownFile(
  rawPath: string,
  content: string,
  allowExact?: string | null
): Promise<MarkdownWriteResult> {
  if (typeof rawPath !== 'string' || rawPath.length === 0) return deny('invalid-path')
  if (typeof content !== 'string') return deny('invalid-path')
  const resolved = resolve(rawPath)

  const gate = await markdownGate(resolved, allowExact)
  if (!gate.ok) return deny(gate.code)

  const bytes = Buffer.byteLength(content, 'utf8')
  if (bytes > MAX_MARKDOWN_BYTES) return deny('too-large')

  // Atomic replace: write a sibling temp, then rename over the target. A crash
  // between the two leaves the original intact (never a half-written file).
  const replaceIn = async (folder: string): Promise<void> => {
    const tmp = join(folder, `.harnu-${randomUUID()}.tmp`)
    // `wx`: never through a link. It throws before the `try`, so only a file of this save is removed.
    const handle = await fs.open(tmp, 'wx')
    try {
      try {
        await handle.writeFile(content, 'utf8')
      } finally {
        await handle.close()
      }
      suppressNextChange(resolved)
      await fs.rename(tmp, join(folder, basename(gate.bot?.file ?? resolved)))
    } catch (e) {
      await fs.unlink(tmp).catch(() => {})
      throw e
    }
  }
  try {
    if (!gate.bot) await replaceIn(dirname(resolved))
    // `bot.md` is never half-written: no bot can swap the home itself.
    else if (dirname(gate.bot.file) === gate.bot.home) {
      await inHomeFolder(gate.bot.home, gate.bot.home, replaceIn)
    } else {
      await saveNote(gate.bot, content, () => suppressNextChange(resolved))
    }
    return { ok: true, path: resolved, bytes }
  } catch (e) {
    return deny(isBadHome(e) ? 'symlink' : 'write-failed')
  }
}

export function registerMarkdownWriteHandlers(): void {
  ipcMain.handle(
    'markdown:write',
    (_e, args: { path: string; content: string }): Promise<MarkdownWriteResult> => {
      const { path, content } = args ?? ({} as { path: string; content: string })
      // T1 P5: same exact-path exception as `markdown:read` — the editor pane
      // saves `keybindings.json` back through this channel.
      return writeMarkdownFile(path, content, keybindingsFilePath())
    }
  )
}
