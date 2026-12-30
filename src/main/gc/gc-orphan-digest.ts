// Digests the sessions of orphaned transcripts into their owning repo's memory before Cleanup can
// trash them (memory U1 S-5; spec `docs/specs/2026-11-04-memory-u1-capture/spec.md`, S-5). A
// worktree that was removed takes its folder, never its `~/.claude/projects/<slug>/` transcripts;
// those transcripts are the only record of what the sessions did. This file holds the pure
// decisions (the owning repo, which sessions to digest, how many per gather) over injected I/O;
// `gc-orphan-shell.ts` supplies the real ones. Nothing here ever touches the gone folder.

import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import {
  DIGEST_GATE,
  briefSource,
  digestWorth,
  type DigestRefusal,
  type DigestSource,
  type DigestWorth,
  type HasDigest,
  type HeldBrief
} from '../mcp/digest-core'
import { listSubagentTranscripts, readTranscriptFacts } from '../mcp/digest-io'
import { gitWindows } from '../mcp/digest-transcript'
import type { OrphanTranscriptItem } from './gc-orphan-transcripts'

/** The most sessions one gather digests, across every item. */
export const ORPHAN_DIGEST_PER_GATHER = 20

/** The existence checks `ownerRepoFor` needs. */
export interface OwnerProbe {
  exists(p: string): Promise<boolean>
  /** Whether `p` is a git checkout (`git rev-parse --git-common-dir` succeeds there). */
  isCheckout(p: string): Promise<boolean>
}

const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '')

const isUnder = (child: string, parent: string): boolean =>
  child === parent || child.startsWith(`${parent}/`)

const dirOf = (p: string): string => p.slice(0, Math.max(0, p.lastIndexOf('/')))

const nameOf = (p: string): string => p.slice(p.lastIndexOf('/') + 1)

/** A probe that never throws: a failed look is "no". */
async function yes(check: () => Promise<boolean>): Promise<boolean> {
  try {
    return await check()
  } catch {
    return false
  }
}

/**
 * The repo whose memory should hold the digests of a removed folder's sessions: the longest known
 * repo that contains the folder and still exists; else the repo above a `.claude/worktrees`
 * folder, when that is a git checkout; else the sibling a `<repo>-worktrees` (or
 * `<repo>.worktrees`) parent names, when that is a git checkout; else `null`. The gone folder, and
 * any path under it, is never the answer.
 */
export async function ownerRepoFor(
  folder: string,
  repoPaths: readonly string[],
  probe: OwnerProbe
): Promise<string | null> {
  const gone = norm(folder)
  if (gone === '') return null
  const known = repoPaths
    .filter((r) => {
      const n = norm(r)
      return n !== '' && isUnder(gone, n) && !isUnder(n, gone)
    })
    .sort((a, b) => norm(b).length - norm(a).length)
  for (const r of known) {
    if (await yes(() => probe.exists(r))) return r
  }

  const marker = '/.claude/worktrees/'
  const at = gone.indexOf(marker)
  if (at > 0) {
    const parent = gone.slice(0, at)
    if ((await yes(() => probe.exists(parent))) && (await yes(() => probe.isCheckout(parent)))) {
      return parent
    }
  }

  const parentDir = dirOf(gone)
  const suffixed = /^(.+?)[-.]worktrees$/.exec(nameOf(parentDir))
  if (suffixed) {
    const sibling = `${dirOf(parentDir)}/${suffixed[1]}`
    if (
      !isUnder(sibling, gone) &&
      (await yes(() => probe.exists(sibling))) &&
      (await yes(() => probe.isCheckout(sibling)))
    ) {
      return sibling
    }
  }
  return null
}

/** A top-level transcript of an orphaned project. */
export interface OrphanSessionFile {
  sessionId: string
  transcriptPath: string
  mtimeMs: number
  /** The transcript's size in bytes: with the time, what says it did not change. */
  size?: number
}

export interface OrphanDigestDeps {
  /** Known repo checkouts (the orphan gather's `repoPaths`). */
  repoPaths: readonly string[]
  probe: OwnerProbe
  sessionsOf(item: OrphanTranscriptItem): Promise<OrphanSessionFile[]>
  inspect(file: OrphanSessionFile): Promise<SessionInfo>
  /** What `home`'s memory holds of the session: a digest, only a brief page, or nothing. */
  hasDigest(home: string, sessionId: string): Promise<HasDigest>
  /** The session's brief page. Absent: a brief page is taken to tell the session as it is. */
  heldBrief?(home: string, sessionId: string): Promise<HeldBrief | null>
  /**
   * Why a session gets no digest (its folder's switch), so that the gather asks for none and can
   * say so. The digest write refuses on its own either way.
   */
  refusal?(source: DigestSource): Promise<DigestRefusal | null>
  /**
   * What a session under the turn gate is worth, its commits read in the owning repo. Absent: a git
   * call stands for a commit.
   */
  worth?(args: {
    sessionId: string
    transcriptPath: string
    folder: string
    memoryFolder: string
    branch: string | null
    mtimeMs: number
  }): Promise<DigestWorth | null>
  /** The commit `branch` points at in `home`; null without one. What `worth` may change with. */
  tip?(home: string, branch: string): Promise<string | null>
  /** Digests one session into `memoryFolder`'s memory. Absent: the gather only counts. */
  digest?(args: {
    sessionId: string
    transcriptPath: string
    folder: string
    memoryFolder: string
    branch: string | null
    mtimeMs: number
  }): Promise<void>
  /** Default {@link DIGEST_GATE}'s `minUserTurns`. */
  minUserTurns?: number
  /** Default {@link ORPHAN_DIGEST_PER_GATHER}. */
  maxPerGather?: number
}

/** What the gather reads of one transcript. */
export interface SessionInfo {
  userTurns: number
  gitBranch: string | null
  /** A git call that could make a commit, and a typed prompt with its answer. */
  ranGit?: boolean
  answered?: boolean
  /** The session has subagent transcripts, which may have run git themselves. */
  subagents?: boolean
  /** What a brief entry would be written from now. */
  source?: string
  /** The session's last activity; absent or null when the transcript does not say. */
  lastAt?: string | null
}

interface Pending {
  row: number
  file: OrphanSessionFile
  branch: string | null
  home: string
  worth: DigestWorth
  source: string | undefined
}

/**
 * What short sessions turned out to be worth where git had to be asked, by everything that decides
 * it: the transcript's path, size and time, the owning repo and where its branch points. Memory
 * only, so a gather that finds nothing new reads no transcript again. In the order of use.
 */
const worths = new Map<string, { worth: DigestWorth | null; gather: number }>()
const WORTHS_MAX = 2_000
let gathers = 0

function recall(key: string, gather: number): DigestWorth | null | undefined {
  const kept = worths.get(key)
  if (!kept) return undefined
  // Entered again, which keeps the map in the order of use.
  worths.delete(key)
  worths.set(key, { worth: kept.worth, gather })
  return kept.worth
}

/**
 * Past the bound, the answer unused for longest goes. One this gather used stays, and the new one
 * is not kept: dropping it would have the next gather ask about every session again.
 */
function remember(key: string, worth: DigestWorth | null, gather: number): void {
  if (worths.size >= WORTHS_MAX) {
    const [oldest, kept] = worths.entries().next().value!
    if (kept.gather === gather) return
    worths.delete(oldest)
  }
  worths.set(key, { worth, gather })
}

/**
 * The gather step (D-4): for every item, finds its owning repo, counts the sessions worth a page
 * ({@link digestWorth}) and those that already have it there, then digests the rest, at most
 * `maxPerGather` across all items, full ones first and then oldest transcript first. The returned
 * items carry
 * `digest: { done, total, home }`, counted after the digests landed; an item with no owning repo
 * keeps `done: 0`. A failure on one session never stops the others.
 */
export async function digestOrphans(
  items: readonly OrphanTranscriptItem[],
  deps: OrphanDigestDeps
): Promise<OrphanTranscriptItem[]> {
  const min = deps.minUserTurns ?? DIGEST_GATE.minUserTurns
  const max = deps.maxPerGather ?? ORPHAN_DIGEST_PER_GATHER
  const rows = items.map((item) => ({
    item,
    home: null as string | null,
    total: 0,
    done: 0,
    refused: undefined as { why: DigestRefusal; sessions: number } | undefined
  }))
  const pending: Pending[] = []
  const gather = ++gathers
  /** Each branch's tip, asked once a gather. */
  const tips = new Map<string, Promise<string | null>>()
  const tipOf = (home: string, branch: string): Promise<string | null> => {
    const key = `${home}\0${branch}`
    let tip = tips.get(key)
    if (!tip) {
      tip = deps.tip ? deps.tip(home, branch).catch(() => null) : Promise.resolve(null)
      tips.set(key, tip)
    }
    return tip
  }
  // A brief page is the one due only while it tells the session as it is. An idle gather looks
  // each such page up once.
  const has = async (
    home: string,
    sessionId: string,
    worth: DigestWorth,
    source: string | undefined
  ): Promise<boolean> => {
    if (worth === 'brief' && deps.heldBrief) {
      const held = await deps.heldBrief(home, sessionId).catch(() => null)
      if (held && (held.full || held.from === source)) return true
    }
    const page = await deps.hasDigest(home, sessionId).catch(() => false as const)
    return page === true || (worth === 'brief' && !deps.heldBrief && page === 'brief')
  }

  for (const [i, row] of rows.entries()) {
    row.home = await ownerRepoFor(row.item.folder, deps.repoPaths, deps.probe).catch(() => null)
    let files: OrphanSessionFile[]
    try {
      files = await deps.sessionsOf(row.item)
    } catch {
      // The sessions could not even be listed: fail closed, as if every one were undigested.
      row.total = row.item.sessionCount
      continue
    }
    for (const file of files) {
      let info: SessionInfo
      try {
        info = await deps.inspect(file)
      } catch {
        continue
      }
      const { userTurns, answered, gitBranch: branch, source } = info
      const guess = (): DigestWorth | null =>
        digestWorth(
          { committed: !!info.ranGit, userTurns, answered },
          { ...DIGEST_GATE, minUserTurns: min }
        )
      const args = row.home && {
        sessionId: file.sessionId,
        transcriptPath: file.transcriptPath,
        folder: row.item.folder,
        memoryFolder: row.home,
        branch,
        mtimeMs: file.mtimeMs
      }
      // Without a git command of its own or of a subagent, nothing more can be learnt by asking.
      let worth: DigestWorth | null | undefined
      if (userTurns < min && args && deps.worth && (info.ranGit || info.subagents)) {
        const { transcriptPath, memoryFolder, mtimeMs } = args
        const tip = branch ? await tipOf(memoryFolder, branch) : null
        const key = [transcriptPath, file.size, mtimeMs, memoryFolder, branch, tip].join('\0')
        worth = recall(key, gather)
        if (worth === undefined) {
          // A session whose git cannot be asked is guessed at, and asked again: that fails closed.
          worth = await deps.worth(args).then(
            (known) => {
              remember(key, known, gather)
              return known
            },
            () => undefined
          )
        }
      }
      if (worth === undefined) worth = guess()
      if (!worth) continue
      row.total++
      if (!row.home) continue
      if (await has(row.home, file.sessionId, worth, source)) {
        row.done++
        continue
      }
      const why = await deps
        .refusal?.({ folder: row.item.folder, ownerRepo: row.home, lastAt: info.lastAt ?? null })
        .catch(() => null)
      if (why) row.refused = { why, sessions: (row.refused?.sessions ?? 0) + 1 }
      else pending.push({ row: i, file, branch, home: row.home, worth, source })
    }
  }

  if (deps.digest) {
    pending.sort(
      (a, b) =>
        Number(a.worth === 'brief') - Number(b.worth === 'brief') ||
        a.file.mtimeMs - b.file.mtimeMs ||
        (a.file.sessionId < b.file.sessionId ? -1 : 1)
    )
    for (const p of pending.slice(0, max)) {
      try {
        await deps.digest({
          sessionId: p.file.sessionId,
          transcriptPath: p.file.transcriptPath,
          folder: rows[p.row]!.item.folder,
          memoryFolder: p.home,
          branch: p.branch,
          mtimeMs: p.file.mtimeMs
        })
      } catch (err) {
        console.warn('[gc] orphan digest failed', err instanceof Error ? err.message : err)
      }
      // The engine skips quietly (an unsafe root, a refused write), so the file is the truth.
      if (await has(p.home, p.file.sessionId, p.worth, p.source)) rows[p.row]!.done++
    }
  }

  return rows.map((r) => ({
    ...r.item,
    digest: {
      done: r.done,
      total: r.total,
      home: r.home,
      ...(r.refused ? { refused: r.refused } : {})
    }
  }))
}

/** The real session lister: the top-level transcripts of `<projectsRoot>/<slug>/`. */
export function fsOrphanSessions(
  projectsRoot: string
): (item: OrphanTranscriptItem) => Promise<OrphanSessionFile[]> {
  return async (item) => {
    // The slug is a plain folder name of the transcripts root, never a path.
    if (item.slug === '' || item.slug !== path.basename(item.slug)) return []
    const dir = path.join(projectsRoot, item.slug)
    const out: OrphanSessionFile[] = []
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      if (!e.isFile() || !e.name.endsWith('.jsonl')) continue
      const transcriptPath = path.join(dir, e.name)
      const st = await fs.stat(transcriptPath).catch(() => null)
      if (!st) continue
      out.push({
        sessionId: e.name.slice(0, -'.jsonl'.length),
        transcriptPath,
        mtimeMs: st.mtimeMs,
        size: st.size
      })
    }
    return out
  }
}

const HEAD_BYTES = 64 * 1024

/** The first non-empty string `gitBranch` among the lines of a transcript head. */
export function gitBranchFromHead(head: string): string | null {
  for (const line of head.split('\n')) {
    if (!line.includes('"gitBranch"')) continue
    try {
      const branch = (JSON.parse(line) as { gitBranch?: unknown }).gitBranch
      if (typeof branch === 'string' && branch.trim() !== '') return branch.trim()
    } catch {
      // a partial last line of the head
    }
  }
  return null
}

const inspected = new Map<string, SessionInfo>()
const INSPECTED_MAX = 2_000

/**
 * The real inspector: a transcript's user turns and last activity (a full read with the digest
 * reader) and its `gitBranch`. A transcript is frozen once its folder is gone, so the answer is kept for as long as
 * the file is the same one (path and modification time): Cleanup gathers often.
 */
export async function inspectOrphanTranscript(file: OrphanSessionFile): Promise<SessionInfo> {
  const key = `${file.transcriptPath}\0${file.size}\0${file.mtimeMs}`
  const known = inspected.get(key)
  if (known) return known
  const { facts } = await readTranscriptFacts(file.transcriptPath)
  let gitBranch: string | null = null
  let fh: import('node:fs/promises').FileHandle | undefined
  try {
    fh = await fs.open(file.transcriptPath, 'r')
    const buf = Buffer.alloc(HEAD_BYTES)
    const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0)
    gitBranch = gitBranchFromHead(buf.toString('utf8', 0, bytesRead))
  } catch {
    gitBranch = null
  } finally {
    await fh?.close().catch(() => undefined)
  }
  const { userTurns, answered, lastAt } = facts
  const ranGit = gitWindows(facts, Date.now()).length > 0
  const source = briefSource(facts)
  const subagents = (await listSubagentTranscripts(file.transcriptPath, file.sessionId)).length > 0
  const answer = { userTurns, gitBranch, ranGit, answered, subagents, source, lastAt }
  if (inspected.size >= INSPECTED_MAX) inspected.clear()
  inspected.set(key, answer)
  return answer
}
