/**
 * The index's side of main (spec docs/specs/2026-12-30-artifacts, S-4 and S-5): the listing, the reopen, the dot,
 * Remove, the preview, and the `artifacts:changed` event that keeps the seal and an open index current with no polling.
 *
 * S-7 adds "Keep artifacts local": which checkouts it covers and what the adapters that can block
 * publishing say about them. It names no CLI.
 */
import { ipcMain } from 'electron'
import { stat } from 'node:fs/promises'
import * as path from 'node:path'
import type { AgentAdapter, KeepLocalResult, KeepLocalState } from '../../shared/agent-adapter'
import { ARTIFACT_ID_RE, type ArtifactList } from '../../shared/artifacts'
import { adapterFor, knownProviders } from '../adapter-registry'
import { mainCheckoutRoot } from '../data-dir'
import { runFile } from '../spawn-runner'
import { parseWorktreeList } from '../worktree-core'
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

type Guard = AgentAdapter &
  Required<Pick<AgentAdapter, 'readCloudPublishGuard' | 'setCloudPublishGuard'>>

const registeredAdapters = (): AgentAdapter[] => knownProviders().map((id) => adapterFor(id))

const guardsOf = (adapters: AgentAdapter[]): Guard[] =>
  adapters.filter((a): a is Guard => !!a.readCloudPublishGuard && !!a.setCloudPublishGuard)

const isDirectory = (dir: string): Promise<boolean> =>
  stat(dir).then(
    (s) => s.isDirectory(),
    () => false
  )

/** The main checkout and every worktree that exists, or the folder itself outside git. */
async function checkoutsOf(folder: string): Promise<string[]> {
  const root = mainCheckoutRoot(folder)
  if (!root) return [folder]
  const { stdout } = await runFile('git', ['-C', root, 'worktree', 'list', '--porcelain'], {
    windowsHide: true,
    timeout: 10_000,
    maxBuffer: 1 << 20
  })
  // The first entry is the main worktree (or the bare repo): `root` stands for it, since git names
  // a submodule's main worktree by its git directory.
  const linked = parseWorktreeList(stdout)
    .slice(1)
    .map((w) => w.path)
  const found = [root]
  for (const dir of linked) if (dir !== root && (await isDirectory(dir))) found.push(dir)
  return found
}

export async function keepLocalState(
  folder: string,
  adapters: AgentAdapter[] = registeredAdapters()
): Promise<KeepLocalState> {
  const guards = guardsOf(adapters)
  if (guards.length === 0) return { available: false, on: false, clients: [] }
  const clients = guards.map((g) => g.displayName)
  try {
    const checkouts = await checkoutsOf(folder)
    const states = await Promise.all(guards.map((g) => g.readCloudPublishGuard(checkouts)))
    return { available: true, on: states.every((s) => s.on), clients }
  } catch {
    return { available: true, on: false, clients }
  }
}

export async function setKeepLocal(
  folder: string,
  on: boolean,
  adapters: AgentAdapter[] = registeredAdapters()
): Promise<KeepLocalResult> {
  const guards = guardsOf(adapters)
  if (guards.length === 0 || !path.isAbsolute(folder) || !(await isDirectory(folder))) {
    return { ok: false, reason: 'unavailable', paths: [] }
  }
  const checkouts = await checkoutsOf(folder)
  // Every adapter reads before any writes, so one bad file stops all of them.
  const states = await Promise.all(guards.map((g) => g.readCloudPublishGuard(checkouts)))
  const filesOf = (dirs: string[], file: string): string[] => dirs.map((d) => path.join(d, file))
  const unreadable = states.flatMap((s) => filesOf(s.unreadable, s.file))
  if (unreadable.length > 0) return { ok: false, reason: 'unreadable', paths: unreadable }

  const left = new Set<string>()
  for (const [i, guard] of guards.entries()) {
    const result = await guard.setCloudPublishGuard(checkouts, on)
    if (result.ok) continue
    if (result.reason === 'unreadable') {
      return { ok: false, reason: 'unreadable', paths: filesOf(result.failed, states[i].file) }
    }
    for (const dir of result.failed) left.add(dir)
  }
  return left.size > 0 ? { ok: false, reason: 'write-failed', paths: [...left] } : { ok: true }
}

/**
 * A worktree just created gets what the main checkout has. Returns the warning to show when it could
 * not: the worktree is kept, and publishing is not blocked in it.
 */
export async function inheritKeepLocal(
  mainCheckout: string,
  worktree: string,
  adapters: AgentAdapter[] = registeredAdapters()
): Promise<string | null> {
  for (const guard of guardsOf(adapters)) {
    let why: string
    try {
      if (!(await guard.readCloudPublishGuard([mainCheckout])).on) continue
      // With the main checkout, so a seed step's link to its file counts as blocked.
      const result = await guard.setCloudPublishGuard([mainCheckout, worktree], true)
      if (result.ok) continue
      why = result.reason === 'unreadable' ? 'read' : 'written'
    } catch {
      why = 'written'
    }
    return `Keep artifacts local: publishing is not blocked in ${worktree} (its ${guard.displayName} settings could not be ${why}).`
  }
  return null
}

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
  handle('artifacts:keepLocalRead', (args) => {
    const folder = folderOf((args as { folder?: unknown } | null)?.folder)
    return folder ? keepLocalState(folder) : { available: false, on: false, clients: [] }
  })
  handle('artifacts:keepLocalSet', async (args) => {
    const { folder, on } = (args ?? {}) as { folder?: unknown; on?: unknown }
    const at = folderOf(folder)
    if (!at || typeof on !== 'boolean') return BAD_ARGS
    return setKeepLocal(at, on)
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
