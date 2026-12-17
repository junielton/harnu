import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { join } from 'node:path'
import { MAX_MARKDOWN_BYTES } from '../src/main/markdown-core'

/**
 * Paste an image into a markdown file: the bytes land in `assets/` next to the file, under the
 * writer's confinement, and the preview can read them back — including a Quick note's images
 * when only a worktree of the repo is a known root. Everything here is asserted on BYTES ON
 * DISK against a real temp directory (and a real git worktree for the notes case).
 */
const h = vi.hoisted(() => ({ roots: [] as string[] }))

vi.mock('electron', () => ({
  app: { getPath: (): string => realTmpdir() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('../src/main/user-projects', () => ({
  readUserProjects: async (): Promise<{ projects: { path: string }[] }> => ({
    projects: h.roots.map((p) => ({ path: p }))
  })
}))
vi.mock('../src/main/claude-reader', () => ({
  scanFolders: async (): Promise<unknown[]> => []
}))

import { attachFilenameStem, attachMarkdownImage } from '../src/main/markdown-attach'
import { readMarkdownFile } from '../src/main/markdown-read'
import { isNotesAssetPath } from '../src/main/notes-core'
import { clearRootCache } from '../src/main/data-dir'
import { realTmpdir } from './helpers/tmp'

/** A real 1x1 PNG. */
const PNG = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  )
)
const NOW = new Date(2026, 11, 17, 14, 30, 5)

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

let tmp: string

beforeEach(async () => {
  clearRootCache()
  tmp = await realpath(await mkdtemp(join(realTmpdir(), 'md-attach-')))
})
afterEach(() => rm(tmp, { recursive: true, force: true }))

describe('attachFilenameStem', () => {
  it('is local, sortable and link-safe', () => {
    expect(attachFilenameStem(NOW)).toBe('image-20261217-143005')
  })
})

describe('attachMarkdownImage — a document inside a known root', () => {
  let doc: string
  beforeEach(async () => {
    await mkdir(join(tmp, 'docs'))
    doc = join(tmp, 'docs', 'guide.md')
    await writeFile(doc, '# guide\n')
    h.roots = [tmp]
  })

  it('writes the bytes to assets/ next to the file and returns the relative src', async () => {
    const res = await attachMarkdownImage(doc, 'image/png', PNG, NOW)
    expect(res).toMatchObject({ ok: true, src: 'assets/image-20261217-143005.png' })
    const written = await readFile(join(tmp, 'docs', 'assets', 'image-20261217-143005.png'))
    expect(new Uint8Array(written)).toEqual(PNG)
  })

  it('never overwrites an earlier paste made in the same second', async () => {
    const a = await attachMarkdownImage(doc, 'image/png', PNG, NOW)
    const b = await attachMarkdownImage(doc, 'image/png', new Uint8Array([...PNG, 0]), NOW)
    expect(a.ok && b.ok).toBe(true)
    if (a.ok && b.ok) {
      expect(b.src).toBe('assets/image-20261217-143005-1.png')
      expect(new Uint8Array(await readFile(a.path))).toEqual(PNG)
    }
    expect((await readdir(join(tmp, 'docs', 'assets'))).length).toBe(2)
  })

  it('takes the extension from the MIME type, never from a name', async () => {
    const res = await attachMarkdownImage(doc, 'image/jpeg; charset=binary', PNG, NOW)
    expect(res).toMatchObject({ ok: true, src: 'assets/image-20261217-143005.jpg' })
  })

  it('refuses a non-image MIME, empty bytes and an oversized image without writing', async () => {
    expect(await attachMarkdownImage(doc, 'text/html', PNG, NOW)).toMatchObject({
      ok: false,
      code: 'not-image'
    })
    expect(await attachMarkdownImage(doc, 'image/png', new Uint8Array(), NOW)).toMatchObject({
      ok: false,
      code: 'not-image'
    })
    expect(
      await attachMarkdownImage(doc, 'image/png', new Uint8Array(MAX_MARKDOWN_BYTES + 1), NOW)
    ).toMatchObject({ ok: false, code: 'too-large' })
    expect(await readdir(join(tmp, 'docs'))).toEqual(['guide.md'])
  })

  it('refuses a file that is not markdown', async () => {
    const res = await attachMarkdownImage(join(tmp, 'docs', 'run.sh'), 'image/png', PNG, NOW)
    expect(res).toMatchObject({ ok: false, code: 'invalid-path' })
  })

  it('refuses a markdown file outside every known root, and writes nothing there', async () => {
    const outside = await realpath(await mkdtemp(join(realTmpdir(), 'md-attach-out-')))
    try {
      const res = await attachMarkdownImage(join(outside, 'x.md'), 'image/png', PNG, NOW)
      expect(res).toMatchObject({ ok: false, code: 'outside-roots' })
      expect(await readdir(outside)).toEqual([])
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('refuses an assets entry that is a symlink', async () => {
    const elsewhere = join(tmp, 'elsewhere')
    await mkdir(elsewhere)
    await symlink(elsewhere, join(tmp, 'docs', 'assets'))
    const res = await attachMarkdownImage(doc, 'image/png', PNG, NOW)
    expect(res).toMatchObject({ ok: false, code: 'symlink' })
    expect(await readdir(elsewhere)).toEqual([])
  })

  it('lets the preview read the pasted image back as a data URL', async () => {
    const res = await attachMarkdownImage(doc, 'image/png', PNG, NOW)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const read = await readMarkdownFile(res.src, join(tmp, 'docs'))
    expect(read).toMatchObject({ ok: true, kind: 'image' })
    if (read.ok) expect(read.content.startsWith('data:image/png;base64,')).toBe(true)
  })
})

describe('attachMarkdownImage — a Quick note', () => {
  let main: string
  let wt: string
  let note: string

  beforeEach(async () => {
    main = join(tmp, 'main')
    wt = join(tmp, 'wt')
    await mkdir(main)
    git(main, 'init', '-q')
    git(
      main,
      '-c',
      'user.email=t@t',
      '-c',
      'user.name=t',
      'commit',
      '--allow-empty',
      '-q',
      '-m',
      'i'
    )
    git(main, 'worktree', 'add', '-q', wt, '-b', 'wt')
    await mkdir(join(main, '.harnu', 'notes'), { recursive: true })
    note = join(main, '.harnu', 'notes', '2026-12-17.md')
    await writeFile(note, '# note\n')
    h.roots = [wt] // only the worktree is a known root
  })

  it('puts the image in .harnu/notes/assets/ and the preview can read it from the worktree', async () => {
    const res = await attachMarkdownImage(note, 'image/png', PNG, NOW)
    expect(res).toMatchObject({ ok: true, src: 'assets/image-20261217-143005.png' })
    const read = await readMarkdownFile(
      'assets/image-20261217-143005.png',
      join(main, '.harnu', 'notes')
    )
    expect(read).toMatchObject({ ok: true, kind: 'image' })
  })

  it('admits images in notes/assets for reading only — not text, not other folders', async () => {
    const notesDir = join(main, '.harnu', 'notes')
    expect(isNotesAssetPath(join(notesDir, 'assets', 'a.png'), [wt])).toBe(true)
    expect(isNotesAssetPath(join(notesDir, 'assets', 'a.md'), [wt])).toBe(false)
    expect(isNotesAssetPath(join(notesDir, 'other', 'a.png'), [wt])).toBe(false)
    expect(isNotesAssetPath(join(notesDir, 'assets', 'deep', 'a.png'), [wt])).toBe(false)
    await mkdir(join(notesDir, 'assets'), { recursive: true })
    await writeFile(join(notesDir, 'assets', 'secret.txt'), 'x')
    expect(await readMarkdownFile(join(notesDir, 'assets', 'secret.txt'))).toMatchObject({
      ok: false,
      code: 'outside-roots'
    })
  })

  it('refuses to read through a symlinked assets folder', async () => {
    const target = join(tmp, 'secret-images')
    await mkdir(target)
    await writeFile(join(target, 'a.png'), PNG)
    await symlink(target, join(main, '.harnu', 'notes', 'assets'))
    expect(await readMarkdownFile(join(main, '.harnu', 'notes', 'assets', 'a.png'))).toMatchObject({
      ok: false,
      code: 'symlink'
    })
  })
})
