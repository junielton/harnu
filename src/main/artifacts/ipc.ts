/**
 * The index's side of main (spec docs/specs/2026-12-30-artifacts, S-4 and S-5): the listing, the reopen, the dot,
 * Remove, the preview, and the `artifacts:changed` event that keeps the seal and an open index current with no polling.
 */
import { ipcMain } from 'electron'
import { ARTIFACT_ID_RE, type ArtifactList } from '../../shared/artifacts'
import { listArtifacts } from './list'
import { artifactFile, openArtifact, type OpenArtifactDeps } from './open'
import { readPreview } from './preview'
import { removeArtifact, type RemoveDeps } from './remove'
import { createArtifactStore, onArtifactsChanged, onPictureSaved } from './store'

export type ArtifactIpcDeps = OpenArtifactDeps &
  RemoveDeps & {
    send: (channel: 'artifacts:changed', payload: { id: string; reason: string }) => void
    isTrusted: (url: string) => boolean
  }

const folderOf = (v: unknown): string | null =>
  typeof v === 'string' && v !== '' && v.length <= 4096 ? v : null

function ask(args: unknown): { id: string; folder: string } | null {
  const { id, folder } = (args ?? {}) as { id?: unknown; folder?: unknown }
  const at = folderOf(folder)
  return typeof id === 'string' && ARTIFACT_ID_RE.test(id) && at ? { id, folder: at } : null
}

const BAD_ARGS = { ok: false, error: 'BAD_ARGS' } as const

/** Returns a function that stops the change event. */
export function registerArtifactIpc(deps: ArtifactIpcDeps): () => void {
  const handle = (channel: string, run: (args: unknown) => unknown): void => {
    ipcMain.handle(channel, (e, args: unknown) =>
      deps.isTrusted(e.senderFrame?.url ?? '') ? run(args) : { ok: false, error: 'NOT_THE_APP' }
    )
  }
  handle('artifacts:list', async (args): Promise<ArtifactList> => {
    const folder = folderOf((args as { folder?: unknown } | null)?.folder)
    const empty = { artifacts: [], counts: { session: 0, project: 0 } }
    if (!folder) return empty
    return listArtifacts({ folder, scope: 'project' }).catch(() => empty)
  })
  handle('artifacts:open', (args) => {
    const at = ask(args)
    return at ? openArtifact(at, deps) : BAD_ARGS
  })
  handle('artifacts:file', (args) => {
    const at = ask(args)
    return at ? artifactFile(at) : BAD_ARGS
  })
  handle('artifacts:seen', async (args) => {
    const at = ask(args)
    if (at) await createArtifactStore(at.folder).seen(at.id)
    return at ? { ok: true } : BAD_ARGS
  })
  handle('artifacts:remove', (args) => {
    const at = ask(args)
    return at ? removeArtifact(at, deps) : BAD_ARGS
  })
  handle('artifacts:preview', (args) => {
    const at = ask(args)
    return at ? readPreview(at) : { kind: 'none' }
  })
  const stops = [
    onArtifactsChanged(({ id, reason }) => deps.send('artifacts:changed', { id, reason })),
    // A still picture is drawn after the record it belongs to: an open preview asks again.
    onPictureSaved((id) => deps.send('artifacts:changed', { id, reason: 'picture' }))
  ]
  return () => {
    for (const stop of stops) stop()
  }
}
