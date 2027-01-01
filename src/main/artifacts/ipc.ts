/**
 * The index's side of main (spec docs/specs/2026-12-30-artifacts, S-4 and S-5): the listing, the reopen, the dot,
 * Remove, the preview, and the `artifacts:changed` event that keeps the seal and an open index current with no polling.
 *
 * S-7 adds "Keep artifacts local": which checkouts it covers and what the adapters that can block
 * publishing say about them. It names no CLI.
 */
import { ipcMain } from 'electron'
import { stat, realpath } from 'node:fs/promises'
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

const GIT = { timeout: 10_000, maxBuffer: 1 << 20 }

const gitLine = (dir: string, ...args: string[]): Promise<string | null> =>
  runFile('git', ['-C', dir, ...args], GIT).then(
    ({ stdout }) => stdout.trim() || null,
    () => null
  )

const realOrNull = (p: string): Promise<string | null> => realpath(p).catch(() => null)

async function gitPath(dir: string, flag: string): Promise<string | null> {
  const out = await gitLine(dir, 'rev-parse', flag)
  return out ? realOrNull(path.resolve(dir, out)) : null
}

interface MainCheckout {
  /** Null for a bare repository, which has none, or when it cannot be found. */
  main: string | null
  /** The git directory of a repository whose main checkout git keeps no record of. */
  unfound: string | null
}

/**
 * The main checkout of `folder`'s repo. Not `mainCheckoutRoot`: that answers a linked worktree with
 * itself when the git directory sits elsewhere (a submodule, `--separate-git-dir`).
 */
async function mainCheckoutOf(folder: string, common: string): Promise<MainCheckout> {
  const found = (main: string): MainCheckout => ({ main, unfound: null })
  // Asked from the main checkout, or a folder inside it: git knows where it stands.
  if ((await gitPath(folder, '--absolute-git-dir')) === common) {
    const top = await gitLine(folder, 'rev-parse', '--show-toplevel')
    if (top) return found(path.resolve(top))
  }
  const config = (key: string): Promise<string | null> =>
    gitLine(folder, `--git-dir=${common}`, 'config', '--get', key)
  // A submodule's git directory names its checkout; an ordinary one sits inside it.
  const named = await config('core.worktree')
  const candidate = named
    ? path.resolve(common, named)
    : path.basename(common) === '.git'
      ? path.dirname(common)
      : null
  if (candidate && (await gitPath(candidate, '--git-common-dir')) === common) {
    return found(candidate)
  }
  return { main: null, unfound: (await config('core.bare')) === 'true' ? null : common }
}

interface Checkouts extends MainCheckout {
  /** The main checkout and every worktree that exists, or the folder itself outside git. */
  dirs: string[]
}

async function checkoutsOf(folder: string): Promise<Checkouts> {
  const common = await gitPath(folder, '--git-common-dir')
  if (!common) {
    if (mainCheckoutRoot(folder)) throw new Error('git cannot read this repository')
    return { main: folder, unfound: null, dirs: [folder] }
  }
  const { stdout } = await runFile('git', ['-C', folder, 'worktree', 'list', '--porcelain'], GIT)
  const { main, unfound } = await mainCheckoutOf(folder, common)
  // The first entry is the main worktree (or the bare repo): `main` stands for it, since git names
  // a submodule's main worktree by its git directory.
  const linked = parseWorktreeList(stdout)
    .slice(1)
    .map((w) => w.path)
  const dirs = main ? [main] : []
  for (const dir of linked) if (dir !== main && (await isDirectory(dir))) dirs.push(dir)
  // Empty in a bare repository with no worktree yet: there is no checkout to protect.
  return { main, unfound, dirs }
}

export async function keepLocalState(
  folder: string,
  adapters: AgentAdapter[] = registeredAdapters()
): Promise<KeepLocalState> {
  const guards = guardsOf(adapters)
  if (guards.length === 0) return { available: false, on: false, clients: [] }
  const clients = guards.map((g) => g.displayName)
  try {
    const { dirs, unfound } = await checkoutsOf(folder)
    const states = await Promise.all(guards.map((g) => g.readCloudPublishGuard(dirs)))
    // Never "on" while a checkout of the repo is out of sight.
    return { available: true, on: !unfound && states.every((s) => s.on), clients }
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
  const { dirs: checkouts, unfound } = await checkoutsOf(folder)
  if (checkouts.length === 0) {
    return on ? { ok: false, reason: 'unavailable', paths: [folder] } : { ok: true }
  }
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
  // The main checkout was left out: its git directory is all there is to name.
  if (unfound) left.add(unfound)
  return left.size > 0 ? { ok: false, reason: 'write-failed', paths: [...left] } : { ok: true }
}

/**
 * A worktree just created, or just brought back, gets what the main checkout has. `from` is any
 * folder of the repo. Returns the warning to show when it could not: the worktree is kept, and
 * publishing is not blocked in it.
 */
export async function inheritKeepLocal(
  from: string,
  worktree: string,
  adapters: AgentAdapter[] = registeredAdapters()
): Promise<string | null> {
  const guards = guardsOf(adapters)
  if (guards.length === 0) return null
  // The main checkout decides. With none to ask (a bare repository, or one git keeps no record of),
  // any other checkout that has the values does.
  const asked = await checkoutsOf(from).then(
    ({ main, dirs }) => (main ? [main] : dirs.filter((dir) => dir !== worktree)),
    () => [from]
  )
  for (const guard of guards) {
    let why: string
    try {
      const have: string[] = []
      for (const dir of asked) {
        if ((await guard.readCloudPublishGuard([dir])).on) have.push(dir)
      }
      if (have.length === 0) continue
      // With the ones that have it, so a seed step's link to their file counts as blocked.
      const result = await guard.setCloudPublishGuard([...have, worktree], true)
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
