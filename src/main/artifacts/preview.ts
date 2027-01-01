/**
 * The preview of an artifact (spec docs/specs/2026-12-30-artifacts, S-5): what the index's preview reads when it
 * asks, and the two still pictures made in the background after a recording. A canvas is drawn by the route
 * `view_canvas` uses; a page is captured from a tab that shows it. Nothing here reads through a link out of the
 * store, a source the snapshot's copy rule refuses, or the network.
 */
import { constants, promises as fs } from 'node:fs'
import { basename, dirname, extname, join, relative } from 'node:path'
import type { ArtifactRecord } from '../../shared/artifacts'
import { secretFileReason } from '../browser/upload-plan'
import { parseCanvasDocument } from '../canvas-core'
import type { CommandBridge } from '../command-bridge'
import { requestCanvasPicture } from '../mcp/canvas-picture'
import { createWalkStore } from '../walk/walk-store'
import { removedWorktrees } from './list'
import {
  copyRule,
  createArtifactStore,
  MAX_SNAPSHOT_BYTES,
  onArtifactContent,
  pictureTicket,
  PREVIEW_FILE,
  savePicture
} from './store'

export type ArtifactPreview =
  /** `base`: the directory the document's relative images and links resolve against. */
  | { kind: 'doc'; text: string; markdown: boolean; base: string }
  /** A `data:` URL: the image itself, or the still picture of a canvas or a page. */
  | { kind: 'image' | 'canvas' | 'page'; url: string }
  | { kind: 'walk'; done: number; total: number; checks: Array<{ title: string; done: boolean }> }
  | { kind: 'none' }

/** A document's preview is rendered from its head alone. */
export const PREVIEW_DOC_BYTES = 64 * 1024

const NOTHING: ArtifactPreview = { kind: 'none' }

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml'
}

const realOf = (path: string): Promise<string> => fs.realpath(path).catch(() => path)

/** `path`, a file of the store `dir`, only where it says it is: no link leads out below the store. */
async function keptFile(dir: string, path: string): Promise<string | null> {
  if (secretFileReason(basename(path))) return null
  try {
    const wanted = join(await fs.realpath(dir), relative(dir, path))
    return (await fs.realpath(path)) === wanted ? wanted : null
  } catch {
    return null
  }
}

/** Up to `max` bytes of a regular file. A pipe or a device left at its path is not read. */
async function readHead(file: string, max: number): Promise<{ data: Buffer; size: number } | null> {
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  try {
    const st = await handle.stat()
    if (!st.isFile()) return null
    const buffer = Buffer.alloc(Math.min(st.size, max))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return { data: buffer.subarray(0, bytesRead), size: st.size }
  } finally {
    await handle.close()
  }
}

/** The whole file as a `data:` URL, or `null` over the size a snapshot may have. */
async function dataUrl(file: string | null, type: string | undefined): Promise<string | null> {
  if (!file || !type) return null
  const read = await readHead(file, MAX_SNAPSHOT_BYTES)
  if (!read || read.size > MAX_SNAPSHOT_BYTES || read.data.length === 0) return null
  return `data:${type};base64,${read.data.toString('base64')}`
}

/**
 * The file a doc or an image previews, the one reopening it shows: its source while it stands and a snapshot may
 * take it, else its snapshot.
 */
async function shownFile(
  folder: string,
  dir: string,
  record: ArtifactRecord
): Promise<{ file: string; base: string } | null> {
  const { source, snapshot } = record
  if (source && !(await (await removedWorktrees(folder))(source.worktree))) {
    const path = join(source.worktree, source.path)
    const real = await (await copyRule(path, folder)).may(path)
    if (real) return { file: real, base: dirname(path) }
  }
  if (!snapshot) return null
  const kept = await keptFile(dir, join(dir, snapshot))
  return kept ? { file: kept, base: dirname(kept) } : null
}

async function walkPreview(folder: string, walkId: string): Promise<ArtifactPreview> {
  const walks = createWalkStore(folder)
  const walk = await walks.readWalk(walkId)
  if (!walk) return NOTHING
  const runId = walk.live?.runId ?? walk.lastRun?.runId
  const run = runId ? await walks.readRun(walkId, runId) : (await walks.listRuns(walkId)).at(-1)
  const titles = new Map(walk.script.checks.map((c) => [c.id, c.title]))
  const checks = run
    ? run.run.checks
        .filter((c) => c.countable)
        .map((c) => ({ title: titles.get(c.id) ?? c.id, done: c.state === 'verified' }))
    : walk.script.checks.map((c) => ({ title: c.title, done: false }))
  return { kind: 'walk', done: checks.filter((c) => c.done).length, total: checks.length, checks }
}

async function preview(id: string, folder: string): Promise<ArtifactPreview> {
  const store = createArtifactStore(folder)
  const record = (await store.read()).find((r) => r.id === id)
  if (!record) return NOTHING
  if (record.walk) return walkPreview(folder, record.walk.walkId)
  const { kind } = record
  if (kind === 'canvas' || kind === 'page') {
    const still = await keptFile(store.dir, join(store.dir, id, PREVIEW_FILE))
    const url = await dataUrl(still, 'image/png')
    return url ? { kind, url } : NOTHING
  }
  const shown = await shownFile(folder, store.dir, record)
  if (!shown) return NOTHING
  if (kind === 'image') {
    const url = await dataUrl(shown.file, IMAGE_TYPES[extname(shown.file).toLowerCase()])
    return url ? { kind, url } : NOTHING
  }
  const read = await readHead(shown.file, PREVIEW_DOC_BYTES)
  if (!read || read.data.includes(0)) return NOTHING
  // `stream` leaves out a character the 64 KiB cut in half.
  const text = new TextDecoder().decode(read.data, { stream: true })
  if (!text.trim()) return NOTHING
  return {
    kind: 'doc',
    text,
    markdown: /\.(md|markdown|mdx)$/i.test(shown.file),
    base: shown.base
  }
}

/** What the index's preview shows for one record. Read only when it asks, and it writes nothing. */
export const readPreview = (args: { id: string; folder: string }): Promise<ArtifactPreview> =>
  preview(args.id, args.folder).catch(() => NOTHING)

/* ---- The still pictures ------------------------------------------------------------------------ */

/** A tab with a live view that shows a page served from a file. */
export interface PageTab {
  paneId: string
  tabId: string
  /** The folder the pane belongs to, whose store records its page. */
  folder: string
  /** The absolute path of the file the tab is at. */
  file: string
  loading: boolean
}

export interface PreviewPages {
  showing(): PageTab[]
  /** Called when a tab that shows a page has finished loading. */
  onLoaded(listener: (tab: PageTab) => void): () => void
  /** A PNG of what the tab shows, or `null` while it has nothing painted. */
  capture(paneId: string, tabId: string): Promise<Buffer | null>
}

export interface PreviewMakerDeps {
  bridge: CommandBridge
  pages: PreviewPages
  /** How long a loaded page has to paint before it is captured. */
  settleMs?: number
  /** How long to wait before a capture that gave nothing is tried again. */
  retryMs?: number
}

const CAPTURE_TRIES = 3

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Whether `file`, what a tab is at, is this page: its snapshot, or its source while a snapshot may take it. */
async function isThePage(dir: string, record: ArtifactRecord, file: string): Promise<boolean> {
  const { source, snapshot } = record
  const at = await realOf(file)
  if (snapshot && at === (await keptFile(dir, join(dir, snapshot)))) return true
  if (!source) return false
  const path = join(source.worktree, source.path)
  if ((await realOf(path)) !== at) return false
  return (await (await copyRule(path, record.worktree.path)).may(path)) !== null
}

/** Starts making the still pictures. Returns a function that stops it. */
export function startArtifactPreviews(deps: PreviewMakerDeps): () => void {
  const { bridge, pages, settleMs = 600, retryMs = 1000 } = deps
  const capturing = new Set<string>()

  async function drawCanvas(dir: string, record: ArtifactRecord): Promise<void> {
    const ticket = pictureTicket(dir, record.id)
    if (!record.snapshot) return
    const file = await keptFile(dir, join(dir, record.snapshot))
    if (!file) return
    const read = await readHead(file, MAX_SNAPSHOT_BYTES)
    if (!read) return
    const parsed = parseCanvasDocument(read.data.toString('utf8'))
    if (!parsed.ok) return
    const picture = await requestCanvasPicture(bridge, file, parsed.doc)
    if (picture.ok) {
      await savePicture(dir, record.id, ticket, Buffer.from(picture.data, 'base64'))
    }
  }

  async function capturePage(dir: string, id: string, tab: PageTab): Promise<void> {
    const ticket = pictureTicket(dir, id)
    const job = `${dir}\0${id}\0${ticket}`
    // A page that reloads over and over is captured once at a time.
    if (capturing.has(job)) return
    capturing.add(job)
    try {
      for (let attempt = 0; attempt < CAPTURE_TRIES; attempt++) {
        await wait(attempt ? retryMs : settleMs)
        // The tab may have closed, moved on or started to load again while this waited.
        const now = pages.showing().find((t) => t.paneId === tab.paneId && t.tabId === tab.tabId)
        if (!now || now.loading || now.file !== tab.file) return
        const png = await pages.capture(tab.paneId, tab.tabId).catch(() => null)
        if (png?.length) {
          await savePicture(dir, id, ticket, png)
          return
        }
      }
    } finally {
      capturing.delete(job)
    }
  }

  /** The record was written: a canvas is drawn now, a page is captured if a tab already shows it. */
  async function recorded(dir: string, record: ArtifactRecord): Promise<void> {
    if (record.kind === 'canvas') return drawCanvas(dir, record)
    if (record.kind !== 'page') return
    for (const tab of pages.showing()) {
      if (!tab.loading && (await isThePage(dir, record, tab.file))) {
        return capturePage(dir, record.id, tab)
      }
    }
  }

  async function loaded(tab: PageTab): Promise<void> {
    const store = createArtifactStore(tab.folder)
    for (const record of await store.read()) {
      if (record.kind === 'page' && (await isThePage(store.dir, record, tab.file))) {
        return capturePage(store.dir, record.id, tab)
      }
    }
  }

  // Made in the background: a picture that cannot be made fails neither the verb nor the recording.
  const quietly = (job: Promise<void>): void =>
    void job.catch((err: unknown) => console.warn('[artifacts] no preview picture:', err))

  const stops = [
    onArtifactContent(({ dir, record }) => quietly(recorded(dir, record))),
    pages.onLoaded((tab) => quietly(loaded(tab)))
  ]
  return () => {
    for (const stop of stops) stop()
  }
}
