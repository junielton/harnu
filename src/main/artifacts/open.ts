/**
 * Reopening from the index (spec docs/specs/2026-12-30-artifacts, S-4): the source while it exists, else the
 * snapshot, shown by the pane its kind has, in the artifact's own worktree when there is one. A walk is handed back
 * to the renderer, which opens it by the rule of the Walks list.
 */
import { promises as fs } from 'node:fs'
import { basename, join } from 'node:path'
import type { ArtifactRecord, OpenArtifactResult } from '../../shared/artifacts'
import type { OpenPageResult } from '../browser/open-page'
import { createWalkStore } from '../walk/walk-store'
import { removedWorktrees } from './list'
import { createArtifactStore } from './store'

export interface OpenArtifactDeps {
  /** The command bridge: the renderer's ack of a pane command. */
  dispatch: (
    command: 'pane.openMarkdown' | 'pane.browser',
    payload: Record<string, unknown>
  ) => Promise<unknown>
  /** The live panel `browser_open({ path })` gives, as the operator's. */
  openPage: (args: {
    folder: string
    file: string
    ownerSessionId: string | null
  }) => Promise<OpenPageResult>
  /** Whether the sidebar has this folder: a tab needs one that does. */
  knownFolder: (path: string) => Promise<boolean>
}

const isFile = (path: string): Promise<boolean> =>
  fs.stat(path).then(
    (s) => s.isFile(),
    () => false
  )

async function recordOf(folder: string, id: string): Promise<ArtifactRecord | null> {
  return (await createArtifactStore(folder).read()).find((r) => r.id === id) ?? null
}

/** The file a record opens: its source, else its snapshot, else `null`. */
async function openedFile(
  folder: string,
  record: ArtifactRecord,
  removed: (path: string) => Promise<boolean>
): Promise<{ file: string; source: boolean } | null> {
  if (record.source && !(await removed(record.source.worktree))) {
    const file = join(record.source.worktree, record.source.path)
    if (await isFile(file)) return { file, source: true }
  }
  if (!record.snapshot) return null
  const file = join(createArtifactStore(folder).dir, record.snapshot)
  return (await isFile(file)) ? { file, source: false } : null
}

/** What Show in files and Copy path act on: the opened file, or a walk's own directory. */
export async function artifactFile(args: {
  id: string
  folder: string
}): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const record = await recordOf(args.folder, args.id)
  if (!record) return { ok: false, error: 'NOT_FOUND' }
  if (record.walk) {
    return { ok: true, path: createWalkStore(args.folder).walkDir(record.walk.walkId) }
  }
  const found = await openedFile(args.folder, record, await removedWorktrees(args.folder))
  return found ? { ok: true, path: found.file } : { ok: false, error: 'FILE_GONE' }
}

/** The pane id the renderer answered with, or why there is none. */
function acked(result: unknown, folder: string): OpenArtifactResult {
  const ack = (result ?? {}) as { paneId?: unknown; error?: unknown }
  return typeof ack.paneId === 'string'
    ? { ok: true, folder, paneId: ack.paneId }
    : { ok: false, error: typeof ack.error === 'string' ? ack.error : 'NOT_SHOWN' }
}

export async function openArtifact(
  args: { id: string; folder: string },
  deps: OpenArtifactDeps
): Promise<OpenArtifactResult> {
  const record = await recordOf(args.folder, args.id)
  if (!record) return { ok: false, error: 'NOT_FOUND' }
  const removed = await removedWorktrees(args.folder)
  const own = record.worktree.path
  const folder = !(await removed(own)) && (await deps.knownFolder(own)) ? own : args.folder
  const owner = record.sessionId

  if (record.walk) {
    return {
      ok: true,
      folder,
      walk: { walkId: record.walk.walkId, ownerSessionId: owner, artifactId: record.id }
    }
  }

  const found = await openedFile(args.folder, record, removed)
  if (!found) return { ok: false, error: 'FILE_GONE' }
  // The kept copy follows the source the operator is about to see; the store applies the rule of every copy.
  if (found.source) await createArtifactStore(args.folder).refresh(record.id)

  const common = {
    worktreePath: folder,
    ...(owner ? { ownerSessionId: owner } : {}),
    artifactId: record.id,
    reopen: true
  }
  try {
    if (record.kind !== 'page') {
      return acked(
        await deps.dispatch('pane.openMarkdown', {
          ...common,
          filePath: found.file,
          cwd: folder
        }),
        folder
      )
    }
    const page = await deps.openPage({ folder, file: found.file, ownerSessionId: owner })
    if (!page.ok) return { ok: false, error: page.error }
    return acked(
      await deps.dispatch('pane.browser', {
        ...common,
        paneId: page.paneId,
        name: basename(page.pagePath),
        url: page.url,
        openedBy: 'operator',
        partition: 'operator',
        pagePath: page.pagePath,
        ...(page.pageRoot ? { pageRoot: page.pageRoot } : {})
      }),
      folder
    )
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
