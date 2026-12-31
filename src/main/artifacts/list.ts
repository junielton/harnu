/**
 * The listing of a repo's artifacts (spec "Listing" and the record table). It reads and never writes: a
 * record whose files or walk are gone is left out, and comes back when they do.
 */
import { promises as fs } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { ArtifactList, ArtifactListItem, ArtifactRecord } from '../../shared/artifacts'
import { canonicalSessionId } from '../../shared/session-id'
import { counts } from '../../shared/walk-machine'
import { repoRoot } from '../data-dir'
import { readGitIdentity } from '../git-probe'
import { createWalkStore, type WalkStore } from '../walk/walk-store'
import { createArtifactStore, eachLimited } from './store'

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

export async function listArtifacts(query: ListArtifactsQuery): Promise<ArtifactList> {
  const store = createArtifactStore(query.folder)
  const records = await store.read()
  const listed = records.length > 0 ? await listedCheckouts(repoRoot(query.folder)) : null
  const walks = createWalkStore(query.folder)

  const removed = new Map<string, Promise<boolean>>()
  const isRemoved = (path: string): Promise<boolean> => {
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
