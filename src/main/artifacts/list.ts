/**
 * The listing of a repo's artifacts (spec "Listing" and the record table). It reads and never writes: a
 * record whose files or walk are gone is left out, and comes back when they do.
 */
import { promises as fs } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { ipcMain } from 'electron'
import type {
  ArtifactList,
  ArtifactListItem,
  ArtifactMatchAsk,
  ArtifactRecord
} from '../../shared/artifacts'
import { canonicalSessionId } from '../../shared/session-id'
import { counts } from '../../shared/walk-machine'
import { repoRoot } from '../data-dir'
import { readGitIdentity } from '../git-probe'
import { createWalkStore, type WalkStore } from '../walk/walk-store'
import { createArtifactStore, eachLimited, type MatchAsk } from './store'

export interface ListArtifactsQuery {
  folder: string
  scope: 'session' | 'project'
  sessionId?: string | null
}

const exists = (path: string): Promise<boolean> =>
  fs.stat(path).then(
    () => true,
    () => false
  )

const real = (path: string): Promise<string> => fs.realpath(path).catch(() => resolve(path))

/** The checkouts git lists for the repo of `root`, or `null` when it is no repo. */
async function listedCheckouts(root: string): Promise<Set<string> | null> {
  const git = await readGitIdentity(root)
  if (git.kind !== 'repo') return null
  const out = new Set([await real(root)])
  const dir = join(git.repoId, 'worktrees')
  for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
    const link = await fs.readFile(join(dir, name, 'gitdir'), 'utf8').catch(() => '')
    if (link.trim()) out.add(await real(dirname(resolve(dir, name, link.trim()))))
  }
  return out
}

async function progressOf(
  walks: WalkStore,
  walkId: string
): Promise<{ done: number; total: number } | null> {
  const walk = await walks.readWalk(walkId)
  if (!walk) return null
  if (!walk.live && walk.lastRun) {
    return { done: walk.lastRun.verified, total: walk.lastRun.total }
  }
  const run = walk.live
    ? await walks.readRun(walkId, walk.live.runId)
    : (await walks.listRuns(walkId)).at(-1)
  const tally = run ? counts(run.run) : null
  return { done: tally?.verified ?? 0, total: tally?.total ?? walk.script.checks.length }
}

/**
 * Whether a worktree of `folder`'s repo is gone: no directory, or git no longer lists it. Asked once per path.
 */
export async function removedWorktrees(
  folder: string
): Promise<(path: string) => Promise<boolean>> {
  const listed = await listedCheckouts(repoRoot(folder))
  const removed = new Map<string, Promise<boolean>>()
  return (path) => {
    let answer = removed.get(path)
    if (!answer) {
      answer = exists(path).then(async (there) => {
        if (!there) return true
        return listed !== null && !listed.has(await real(path))
      })
      removed.set(path, answer)
    }
    return answer
  }
}

export async function listArtifacts(query: ListArtifactsQuery): Promise<ArtifactList> {
  const store = createArtifactStore(query.folder)
  const records = await store.read()
  const walks = createWalkStore(query.folder)
  const isRemoved =
    records.length > 0 ? await removedWorktrees(query.folder) : async (): Promise<boolean> => false

  /** The record table: `null` when this record has left the list. */
  const item = async (record: ArtifactRecord): Promise<ArtifactListItem | null> => {
    const snapshot = record.snapshot ? join(store.dir, record.snapshot) : null
    let progress: { done: number; total: number } | undefined
    if (record.walk) {
      const found = await progressOf(walks, record.walk.walkId)
      if (!found) return null
      progress = found
    } else if (record.source) {
      const source = join(record.source.worktree, record.source.path)
      if (!(await exists(source)) && !(snapshot && (await exists(snapshot)))) return null
    } else if (!(snapshot && (await exists(snapshot)))) return null
    return {
      ...record,
      worktree: { ...record.worktree, removed: await isRemoved(record.worktree.path) },
      ...(progress ? { progress } : {})
    }
  }

  const live = (await eachLimited(records, item)).filter((i): i is ArtifactListItem => i !== null)
  const asked = query.sessionId ? canonicalSessionId(query.sessionId) : null
  const mine = asked ? live.filter((i) => i.sessionId === asked) : []
  return {
    artifacts: query.scope === 'session' ? mine : live,
    counts: { session: mine.length, project: live.length }
  }
}

/** More tabs than one folder's layout holds. */
const MAX_MATCH_ASKS = 500

const text = (v: unknown): v is string => typeof v === 'string' && v !== '' && v.length <= 4096

/**
 * Which record each of a folder's tabs shows: the tabs saved before a tab stored its id, and those whose
 * recording failed, are matched by their source. Answers only the ids a tab does not already have.
 */
export async function matchTabs(
  folder: string,
  tabs: readonly ArtifactMatchAsk[]
): Promise<Record<string, string>> {
  const asked: Array<{ tabId: string; ask: MatchAsk }> = []
  for (const t of tabs.slice(0, MAX_MATCH_ASKS)) {
    if (!text(t?.tabId)) continue
    const target = text(t.walkId)
      ? { walkId: t.walkId, title: '' }
      : text(t.file)
        ? { file: t.file }
        : null
    if (!target) continue
    const artifactId = text(t.artifactId) ? t.artifactId : undefined
    asked.push({ tabId: t.tabId, ask: { artifactId, target } })
  }
  if (asked.length === 0) return {}
  const ids = await createArtifactStore(folder).match(asked.map((a) => a.ask))
  const out: Record<string, string> = {}
  asked.forEach(({ tabId, ask }, i) => {
    const id = ids[i]
    if (id && id !== ask.artifactId) out[tabId] = id
  })
  return out
}

export function registerArtifactTabHandlers(): void {
  ipcMain.handle('artifacts:match', (_e, args: { folder?: unknown; tabs?: unknown }) => {
    const { folder, tabs } = args ?? {}
    if (!text(folder) || !Array.isArray(tabs)) return {}
    return matchTabs(folder, tabs as ArtifactMatchAsk[]).catch(() => ({}))
  })
}
