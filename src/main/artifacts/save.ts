/**
 * `save_artifact` (spec "The verb"): what may be saved, and the writing of it. The argument rules that need no
 * disk are `parseSaveArtifact` in `mcp/validate.ts`; opening the saved thing is the handler's.
 */
import { promises as fs } from 'node:fs'
import { join, resolve } from 'node:path'
import { artifactKindOfFile } from '../../shared/artifact-rule'
import type { ArtifactRecord } from '../../shared/artifacts'
import { isInsideFolder } from '../browser/page-url'
import { viewerCanRead, type ArtifactAsk } from './record'
import { createArtifactStore, mayRecord, snapshotRootOf } from './store'

const MAX_NAME_CHARS = 60
/** A file name is limited in bytes, and the temporary file it is written through adds some 50 to it. */
const MAX_NAME_BYTES = 200
/** Names Windows keeps for devices, with or without an extension. */
const DEVICE_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/

/**
 * The file a new artifact's content goes in, named after its title: lower case, words joined by hyphens, at
 * most 60 characters and 200 bytes, `artifact` when nothing is left. A title is a caller's text, so this stays
 * linear.
 */
export function contentFileName(title: string, kind: 'doc' | 'page'): string {
  const words = title.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  const ext = kind === 'page' ? '.html' : '.md'
  let cut = ''
  let bytes = ext.length
  // Whole code points only.
  for (const char of Array.from(words.join('-')).slice(0, MAX_NAME_CHARS)) {
    bytes += Buffer.byteLength(char)
    if (bytes > MAX_NAME_BYTES) break
    cut += char
  }
  const stem = (cut.endsWith('-') ? cut.slice(0, -1) : cut) || 'artifact'
  return `${DEVICE_NAME_RE.test(stem) ? `artifact-${stem}` : stem}${ext}`
}

export type Saved =
  /** `file` is what the pane opens and the answer names: the source of a path, the copy of a content. */
  | { ok: true; record: ArtifactRecord; file: string }
  /** `error` starts with its code. Nothing was written. */
  | { ok: false; error: string }

const failed = (err: unknown): Saved => ({
  ok: false,
  error: `ARTIFACT_SAVE_FAILED: ${err instanceof Error ? err.message : String(err)}`
})

export async function saveContent(
  ask: ArtifactAsk,
  args: { kind: 'doc' | 'page'; title: string; content: string; artifactId?: string }
): Promise<Saved> {
  try {
    const store = createArtifactStore(ask.folder)
    const written = await store.saveContent({
      worktree: ask.folder,
      sessionId: ask.sessionId,
      sessionName: ask.sessionName,
      fileName: contentFileName(args.title, args.kind),
      ...args
    })
    if (written.ok) {
      return {
        ok: true,
        record: written.record,
        file: join(store.dir, written.record.snapshot!)
      }
    }
    if (written.error === 'KIND') {
      return {
        ok: false,
        error: `BAD_ARGS: that artifact is a "${written.kind}" and an update keeps its kind`
      }
    }
    return {
      ok: false,
      error:
        'ARTIFACT_NOT_FOUND: no artifact of this repository made from `content` has that artifactId. Leave it out to make a new one.'
    }
  } catch (err) {
    return failed(err)
  }
}

const NOT_KEPT =
  'PATH_NOT_ALLOWED: Harnu keeps no copy of this file: its name marks it as a secret, it is in a folder the operator blocked, in an artifact store, or behind a link that leaves your projects.'

/** `file` is already confined to the known roots by the caller, as `open_file` confines it. */
export async function saveFile(
  ask: ArtifactAsk,
  args: { title: string; file: string }
): Promise<Saved> {
  try {
    const file = resolve(args.file)
    if (!(await fs.stat(file).catch(() => null))?.isFile()) {
      return { ok: false, error: 'BAD_ARGS: there is no file at that path' }
    }
    if (!(await mayRecord(ask.folder, file))) return { ok: false, error: NOT_KEPT }
    const store = createArtifactStore(ask.folder)
    // A file of a store updates its own record, so it must really be one of this repository's.
    if (snapshotRootOf(file)) {
      const real = await fs.realpath(file)
      const own = await fs.realpath(store.dir).catch(() => null)
      if (own === null || !isInsideFolder(own, real)) return { ok: false, error: NOT_KEPT }
    }
    if (artifactKindOfFile(file) === 'doc' && !(await viewerCanRead(file))) {
      return { ok: false, error: 'BAD_ARGS: that is a binary file the viewer cannot show' }
    }
    const record = await store.record({
      worktree: ask.folder,
      via: ask.via,
      sessionId: ask.sessionId,
      sessionName: ask.sessionName,
      target: { file },
      title: args.title
    })
    return record ? { ok: true, record, file } : { ok: false, error: NOT_KEPT }
  } catch (err) {
    return failed(err)
  }
}
