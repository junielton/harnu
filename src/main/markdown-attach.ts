import { ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { MAX_MARKDOWN_BYTES, PROSE_EXTENSIONS, type MarkdownDenyCode } from './markdown-core'
import { createHomeFile, inHomeFolder, isBadHome } from './bots/files'
import { markdownGate } from './markdown-read'
import { imageExtForMime } from './canvas-assets'
import { mkdirDataDir } from './data-dir'

/**
 * Paste / drop an image into a markdown file (the VS Code "paste image" idiom).
 *
 * The editor hands the clipboard bytes here; this module writes them to an
 * `assets/` folder NEXT TO the markdown file and returns the relative path the
 * editor inserts as `![image](assets/<file>)`.
 *
 * Why "next to the file" and nothing smarter: the folder inherits the file's own
 * git status. A daily note lives in `.harnu/notes/` (excluded from git), so its
 * images land in `.harnu/notes/assets/` and are never tracked either; a versioned
 * `docs/guide.md` gets `docs/assets/`, which is what you commit with it.
 *
 * Confinement mirrors the writer's, and adds nothing looser:
 *  - the markdown file goes through {@link markdownGate} (known roots, plus the
 *    Quick-notes exception, symlinks refused) — the renderer cannot aim the
 *    write at an arbitrary directory;
 *  - the destination filename is generated here (`image-<timestamp>.<ext>`),
 *    never taken from the renderer; only the MIME type picks the extension;
 *  - an `assets` entry that is a symlink is refused, so a link cannot redirect
 *    the write out of the folder; in a bot's home, where a link can appear at any
 *    moment, each folder is opened through `bots/files.ts`;
 *  - the create is exclusive (`wx`), so a paste never overwrites an earlier one;
 *  - the cap is the reader's {@link MAX_MARKDOWN_BYTES}, so everything we write
 *    is something the preview can read back.
 */

export type MarkdownAttachCode = MarkdownDenyCode | 'not-image'

export interface MarkdownAttachOk {
  ok: true
  /** Path relative to the markdown file, with forward slashes: `assets/<file>`. */
  src: string
  /** The absolute path that was written. */
  path: string
  bytes: number
}
export interface MarkdownAttachErr {
  ok: false
  code: MarkdownAttachCode
  /** English fallback; the renderer localizes by `code`. */
  error: string
}
export type MarkdownAttachResult = MarkdownAttachOk | MarkdownAttachErr

const DENY_MESSAGE: Record<MarkdownAttachCode, string> = {
  'invalid-path': 'invalid path',
  'outside-roots': 'refusing to write outside the known Harnu folders',
  binary: 'refusing to write binary content',
  'too-large': 'image is too large to attach',
  'not-found': 'file not found',
  'read-failed': 'failed to read file',
  'write-failed': 'failed to save the image',
  symlink: 'refusing to write through a symlink at this path',
  'not-image': 'the pasted data is not a supported image'
}

function deny(code: MarkdownAttachCode): MarkdownAttachErr {
  return { ok: false, code, error: DENY_MESSAGE[code] }
}

/** The folder, next to the markdown file, that holds its pasted images. */
export const ATTACH_ASSETS_DIR = 'assets'

const pad = (n: number): string => String(n).padStart(2, '0')

/** `image-20261217-143005` — local time, sortable, no characters that need escaping in a link. */
export function attachFilenameStem(now: Date): string {
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `image-${date}-${time}`
}

export async function attachMarkdownImage(
  rawPath: string,
  mime: string,
  bytes: Uint8Array,
  now: Date = new Date()
): Promise<MarkdownAttachResult> {
  if (typeof rawPath !== 'string' || rawPath.length === 0) return deny('invalid-path')
  const mdPath = resolve(rawPath)
  if (!(PROSE_EXTENSIONS as readonly string[]).includes(extname(mdPath).toLowerCase())) {
    return deny('invalid-path')
  }
  const ext = imageExtForMime(mime)
  if (ext === null) return deny('not-image')
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? [])
  if (data.byteLength === 0) return deny('not-image')
  if (data.byteLength > MAX_MARKDOWN_BYTES) return deny('too-large')

  const gate = await markdownGate(mdPath)
  if (!gate.ok) return deny(gate.code)

  const assetsDir = join(dirname(mdPath), ATTACH_ASSETS_DIR)
  try {
    if ((await fs.lstat(assetsDir)).isSymbolicLink()) return deny('symlink')
  } catch {
    // Absent: created below.
  }

  const stem = attachFilenameStem(now)
  const writeWith = async (
    create: (filename: string) => Promise<void>
  ): Promise<MarkdownAttachResult> => {
    for (let n = 0; n < 1000; n++) {
      const filename = `${stem}${n === 0 ? '' : `-${n}`}${ext}`
      try {
        await create(filename)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue
        throw err
      }
      return {
        ok: true,
        src: `${ATTACH_ASSETS_DIR}/${filename}`,
        path: join(assetsDir, filename),
        bytes: data.byteLength
      }
    }
    return deny('write-failed')
  }
  try {
    if (gate.bot) {
      const { home, file } = gate.bot
      const assets = join(dirname(file), ATTACH_ASSETS_DIR)
      // Made only when it is missing: `mkdir` goes by name, unlike the write.
      const there = await fs.lstat(assets).catch(() => null)
      if (!there) {
        await inHomeFolder(home, dirname(file), (at) =>
          fs.mkdir(join(at, ATTACH_ASSETS_DIR), { recursive: true })
        )
      }
      return await writeWith((name) => createHomeFile({ home, file: join(assets, name) }, data))
    }
    await mkdirDataDir(assetsDir)
    return await writeWith((name) =>
      fs.writeFile(join(assetsDir, name), data, { flag: 'wx', mode: 0o644 })
    )
  } catch (e) {
    return deny(isBadHome(e) ? 'symlink' : 'write-failed')
  }
}

export function registerMarkdownAttachHandlers(): void {
  ipcMain.handle(
    'markdown:attachImage',
    (
      _e,
      args: { path: string; mime: string; bytes: Uint8Array }
    ): Promise<MarkdownAttachResult> => {
      const { path, mime, bytes } =
        args ?? ({} as { path: string; mime: string; bytes: Uint8Array })
      return attachMarkdownImage(path, mime, bytes)
    }
  )
}
