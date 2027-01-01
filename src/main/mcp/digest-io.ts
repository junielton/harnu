/**
 * The Node-only I/O the digest engine is given (memory U1 S-2, spec
 * `docs/specs/2026-11-04-memory-u1-capture/spec.md`, "The reader and git"): the incremental
 * whole-transcript reader, the transcript-truth recap and the git probe. No Electron, so the
 * engine and its replay run under plain vitest.
 */

import { createReadStream, promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { deriveTranscriptTruth, isNoiseEntry, type TranscriptEntry } from '../transcript-truth'
import {
  commitsAfter,
  commitsSince,
  GIT_LOG_FORMAT,
  parseGitLog,
  noteTypedAnswer,
  parseNumstat,
  readBriefPage,
  type HeldBrief,
  type DigestFileStat,
  type GitEvidence,
  type HasDigest
} from './digest-core'
import { emptyFacts, scanTranscriptLines, type TranscriptFacts } from './digest-transcript'
import { hasDigestFile } from './digest-state'
import { atomicWriteFile } from './atomic-write'
import { buildMemoryWrite, type Provenance } from './memory-core'
import { withPageFileLock } from './memory-store'
import { digestMark } from './handoff-core'
import { runFile } from '../spawn-runner'

/** A transcript line longer than this many UTF-8 bytes (newline excluded) is dropped unread. */
export const LINE_MAX_BYTES = 1_048_576

const GIT_TIMEOUT_MS = 2_000
const GIT_MAX_BUFFER = 4 << 20 // 4 MiB — a long log/numstat still fits
/** How many recent commits to read from `git log` before filtering to the session. */
const GIT_LOG_LIMIT = 80
/** A past window is already bounded by time, and a session can span months. */
const GIT_PAST_LOG_LIMIT = 1_000

const isoOf = (unixSec: number): string => new Date(unixSec * 1000).toISOString()
/** Tail bytes of the JSONL to read for the transcript-truth recap. */
const TRANSCRIPT_TAIL_BYTES = 256 * 1024

const NEWLINE = 0x0a

/**
 * The whole lines of a transcript from byte `start` on, handed over chunk by chunk. Lines are split
 * on `\n` here; a line over {@link LINE_MAX_BYTES} is skipped without its bytes being kept; a
 * trailing line with no newline yet is left for the next read. Resolves with the offset the next
 * read starts at, or null when the file cannot be read.
 */
export function readTranscriptLines(
  path: string,
  start: number,
  onLines: (lines: string[]) => void
): Promise<number | null> {
  return new Promise((resolve) => {
    /** File offset of the first byte of the line being accumulated. */
    let lineStart = start
    /** File offset of the current chunk's first byte. */
    let chunkStart = start
    let pending: Buffer[] = []
    let pendingBytes = 0
    /** The current line is over the limit: its bytes are skipped until its newline. */
    let dropping = false
    let failed = false

    const stream = createReadStream(path, { start })
    stream.on('data', (data: Buffer | string) => {
      const chunk = typeof data === 'string' ? Buffer.from(data) : data
      const complete: string[] = []
      let pos = 0
      while (pos < chunk.length) {
        const nl = chunk.indexOf(NEWLINE, pos)
        const end = nl === -1 ? chunk.length : nl
        const len = end - pos
        if (!dropping) {
          if (pendingBytes + len > LINE_MAX_BYTES) {
            dropping = true
            pending = []
            pendingBytes = 0
          } else if (nl !== -1) {
            const piece = chunk.subarray(pos, end)
            const line = pending.length ? Buffer.concat([...pending, piece]) : piece
            complete.push(line.toString('utf8'))
          } else {
            pending.push(chunk.subarray(pos, end))
            pendingBytes += len
          }
        }
        if (nl === -1) break
        dropping = false
        pending = []
        pendingBytes = 0
        lineStart = chunkStart + nl + 1
        pos = nl + 1
      }
      chunkStart += chunk.length
      if (complete.length) onLines(complete)
    })
    stream.on('error', () => {
      failed = true
      stream.destroy()
      resolve(null)
    })
    stream.on('end', () => {
      if (!failed) resolve(lineStart)
    })
  })
}

/**
 * Folds a transcript into {@link TranscriptFacts}, from `from.offset` (default 0) to the last
 * complete line ({@link readTranscriptLines}). Never throws: an unreadable file returns the input.
 */
export async function readTranscriptFacts(
  path: string,
  from?: { offset: number; facts: TranscriptFacts }
): Promise<{ facts: TranscriptFacts; offset: number }> {
  const input = { facts: from?.facts ?? emptyFacts(), offset: from?.offset ?? 0 }
  let facts = input.facts
  const offset = await readTranscriptLines(path, input.offset, (lines) => {
    facts = scanTranscriptLines(lines, facts)
    noteTypedAnswer(lines, facts)
  })
  return offset === null ? input : { facts, offset }
}

/**
 * Read the transcript-truth recap from a JSONL's tail (T91). Reads the last
 * {@link TRANSCRIPT_TAIL_BYTES}, parses the noise-filtered entries, and derives
 * `away_summary` / `task-summary` / `last-prompt` / titles. Never throws — a
 * missing/corrupt file yields the empty derivation.
 */
export async function readTranscriptTruth(
  fullPath: string
): Promise<ReturnType<typeof deriveTranscriptTruth>> {
  let fh: Awaited<ReturnType<typeof fs.open>> | null = null
  try {
    fh = await fs.open(fullPath, 'r')
    const { size } = await fh.stat()
    if (size === 0) return deriveTranscriptTruth([])
    const windowBytes = Math.min(size, TRANSCRIPT_TAIL_BYTES)
    const start = size - windowBytes
    const buf = Buffer.alloc(windowBytes)
    await fh.read(buf, 0, windowBytes, start)
    let lines = buf.toString('utf8').split('\n')
    if (start > 0 && lines.length > 0) lines = lines.slice(1) // drop partial first line
    const entries: TranscriptEntry[] = []
    for (const raw of lines) {
      if (!raw) continue
      try {
        const obj = JSON.parse(raw) as TranscriptEntry
        if (obj && typeof obj === 'object' && !isNoiseEntry(obj)) entries.push(obj)
      } catch {
        /* skip a partial/corrupt line */
      }
    }
    return deriveTranscriptTruth(entries)
  } catch {
    return deriveTranscriptTruth([])
  } finally {
    if (fh) await fh.close().catch(() => undefined)
  }
}

/** Run a git command in `cwd`; returns stdout, or `null` on ANY failure. */
async function runGit(
  cwd: string,
  args: string[],
  /** Called when git gave no answer: a timeout, a signal or a start that failed. */
  failed?: () => void
): Promise<string | null> {
  try {
    const { stdout } = await runFile('git', ['-C', cwd, ...args], {
      timeout: GIT_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: GIT_MAX_BUFFER
    })
    return stdout
  } catch (err) {
    // A plain non-zero exit is git saying no; anything else is no answer at all.
    const { code, killed } = err as { code?: unknown; killed?: boolean }
    if (typeof code !== 'number' || killed) failed?.()
    return null
  }
}

/** Count non-empty `git status --porcelain` lines (each = one changed path). */
function countPorcelain(stdout: string): number {
  return stdout.split(/\r?\n/).filter((l) => l.trim().length > 0).length
}

/**
 * Probe git for a session's evidence. A folder that is not inside a work tree (a missing one
 * included) is `not-a-repo`, and no other git command runs. Otherwise: the head of `rev`, the
 * commits after the baseline head (else since the given time, no upper bound), their aggregate
 * `--numstat` churn, and the uncommitted count. A `rev` other than `HEAD` (S-5's orphan branch)
 * reports no uncommitted changes: the checkout's working tree is not that branch's (D-10).
 */
export async function gatherGitEvidence(
  folder: string,
  sinceUnixSec: number,
  baselineHead: string | null,
  rev = 'HEAD',
  /**
   * For a session that ended long ago: only commits up to this time are read, however many have
   * landed since. The working tree of today says nothing about it, and the churn is left to the
   * caller, per commit.
   */
  untilUnixSec?: number
): Promise<GitEvidence> {
  let failure: { failed?: true } = {}
  const fail = (): void => void (failure = { failed: true })
  const inside = await runGit(folder, ['rev-parse', '--is-inside-work-tree'], fail)
  if (inside === null || inside.trim() !== 'true') return { kind: 'not-a-repo', ...failure }

  const past = untilUnixSec !== undefined
  const dirty = async (): Promise<number> => {
    if (rev !== 'HEAD' || past) return 0
    const statusRaw = await runGit(folder, ['status', '--porcelain'])
    return statusRaw ? countPorcelain(statusRaw) : 0
  }

  const headRaw = await runGit(folder, ['rev-parse', '--verify', `${rev}^{commit}`], fail)
  const head = headRaw?.trim() || null
  if (!head) {
    const none = { head: null, commits: [], fileStats: [], dirtyCount: await dirty() }
    return { kind: 'repo', ...none, ...failure }
  }

  const logRaw = await runGit(folder, [
    'log',
    '-n',
    String(past ? GIT_PAST_LOG_LIMIT : GIT_LOG_LIMIT),
    `--format=${GIT_LOG_FORMAT}`,
    ...(past ? [`--since=${isoOf(sinceUnixSec)}`, `--until=${isoOf(untilUnixSec)}`] : []),
    head
  ])
  // The log of a commit that resolved has no way to say no.
  if (logRaw === null) fail()
  const allCommits = logRaw ? parseGitLog(logRaw) : []
  const commits = baselineHead
    ? commitsAfter(allCommits, baselineHead)
    : commitsSince(allCommits, sinceUnixSec)

  let fileStats: DigestFileStat[] = []
  if (commits.length > 0 && !past) {
    // Diff from the commit BEFORE the session's oldest commit up to the head. With a known
    // baseline that's the baseline itself; otherwise the oldest commit's parent (`~1`). A root
    // commit has no parent — that call fails and the churn block is omitted.
    const oldest = commits[commits.length - 1]
    const base = baselineHead ?? `${oldest.hash}~1`
    const numstatRaw = await runGit(folder, ['diff', '--numstat', `${base}..${head}`])
    if (numstatRaw) fileStats = parseNumstat(numstatRaw)
  }

  return { kind: 'repo', head, commits, fileStats, dirtyCount: await dirty(), ...failure }
}

/**
 * The subagent transcripts of a session (memory U1 S-4): `<sessionId>/subagents/*.jsonl` next to
 * its main transcript, sorted by name. `[]` when there are none or the folder is unreadable.
 */
export async function listSubagentTranscripts(
  transcriptPath: string,
  sessionId: string
): Promise<string[]> {
  const dir = join(dirname(transcriptPath), sessionId, 'subagents')
  try {
    const names = await fs.readdir(dir, { withFileTypes: true })
    return names
      .filter((d) => d.isFile() && d.name.endsWith('.jsonl'))
      .map((d) => d.name)
      .sort()
      .map((n) => join(dir, n))
  } catch {
    return []
  }
}

/**
 * The file churn of exactly `hashes` (memory U1 S-4): each commit's `--numstat` against its
 * parent, summed per file in order of first appearance. `[]` on any git failure.
 */
export async function commitFileStats(folder: string, hashes: string[]): Promise<DigestFileStat[]> {
  // Only full or abbreviated object names reach git; with none left, `git show` would show HEAD.
  const revs = hashes.filter((h) => /^[0-9a-f]{7,64}$/.test(h))
  if (revs.length === 0) return []
  const raw = await runGit(folder, ['show', '--numstat', '--format=', '--no-color', ...revs])
  if (raw === null) return []
  const byFile = new Map<string, DigestFileStat>()
  for (const s of parseNumstat(raw)) {
    const seen = byFile.get(s.file)
    if (seen) {
      seen.added += s.added
      seen.deleted += s.deleted
      if (!s.binary) delete seen.binary
    } else {
      byFile.set(s.file, { ...s })
    }
  }
  // Path order, as `git diff --numstat` lists a range.
  return [...byFile.values()].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
}

/**
 * The file names of the memory's digests: `sessions/` and `archive/`, where old ones are moved.
 * A directory that is not there holds nothing, and neither does a 0-byte file: a write that died
 * left it, and it is not a digest. With `sessionId`, only that session's names are looked at.
 */
export async function listDigestNames(memoryDir: string, sessionId?: string): Promise<string[]> {
  const lists = await Promise.all(
    ['sessions', 'archive'].map(async (dir) => {
      let names = await fs.readdir(join(memoryDir, dir)).catch((): string[] => [])
      if (sessionId !== undefined) names = names.filter((n) => hasDigestFile([n], sessionId))
      const empty = await Promise.all(
        names.map((n) =>
          fs.stat(join(memoryDir, dir, n)).then(
            (s) => s.size === 0,
            () => false
          )
        )
      )
      return names.filter((_, i) => !empty[i])
    })
  )
  return lists.flat()
}

/** The commit `rev` points at in the folder's repository; null when it does not resolve. */
export async function branchTip(folder: string, rev: string): Promise<string | null> {
  // An option-shaped name is never handed to git.
  if (rev.startsWith('-')) return null
  const out = await runGit(folder, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`])
  return out?.trim() || null
}

/**
 * Whether the memory already holds a digest of `sessionId` (spec "Has a digest"): `true`, or
 * `'brief'` when every page of it is a brief one, which stands for no digest (capture gaps S-2).
 * A page that cannot be read counts as a digest.
 */
export async function hasSessionDigest(memoryDir: string, sessionId: string): Promise<HasDigest> {
  let brief = false
  for (const dir of ['sessions', 'archive']) {
    const names = await fs.readdir(join(memoryDir, dir)).catch((): string[] => [])
    for (const name of names) {
      if (!hasDigestFile([name], sessionId)) continue
      const page = await fs.readFile(join(memoryDir, dir, name), 'utf8').catch(() => null)
      // A 0-byte file is what a write that died left: not a digest.
      if (page === '') continue
      if (page === null || digestMark(page) !== 'brief') return true
      brief = true
    }
  }
  return brief && 'brief'
}

/** The session's brief page: the newest in `sessions/`, else in `archive/`. Null without one. */
export async function findBriefEntry(
  memoryDir: string,
  sessionId: string
): Promise<HeldBrief | null> {
  for (const dir of ['sessions', 'archive']) {
    const names = await fs.readdir(join(memoryDir, dir)).catch((): string[] => [])
    const own = names.filter((n) => hasDigestFile([n], sessionId))
    for (const name of own.sort().reverse()) {
      const content = await fs.readFile(join(memoryDir, dir, name), 'utf8').catch(() => null)
      if (content === null || digestMark(content) !== 'brief') continue
      const page = dir === 'sessions' ? `${dir}/${name.replace(/\.md$/, '')}` : null
      return { ...readBriefPage(content), page }
    }
  }
  return null
}

/**
 * Puts a brief entry in the place of the page's newest one: only on a page of brief entries, and
 * only while that one is as Harnu wrote it. False, with nothing written, in every other case and
 * for an entry that is not brief: the caller then adds it below.
 */
export async function replaceBriefEntry(
  memoryDir: string,
  page: string,
  entry: string,
  provenance: Provenance
): Promise<boolean> {
  if (readBriefPage(entry).from === null) return false
  const file = join(memoryDir, `${page}.md`)
  return withPageFileLock(file, async () => {
    const content = await fs.readFile(file, 'utf8').catch(() => null)
    if (content === null) return false
    const { full, before } = readBriefPage(content)
    if (full || before === null) return false
    const mode = (await fs.stat(file)).mode & 0o777
    const next = buildMemoryWrite({ existing: before, entry, provenance, mode: 'append' })
    await atomicWriteFile(file, next, mode)
    return true
  })
}

/** A digest's file name, whatever its session (a rollup page has another shape). */
const DIGEST_NAME = /^\d{4}-\d{2}-\d{2}-[0-9a-f]{8}(-\d+)?\.md$/

/**
 * Whether the memory holds any digest that is not a brief page: one with only those still counts as
 * having none. An unreadable page counts as a digest.
 */
export async function holdsDigest(memoryDir: string): Promise<boolean> {
  for (const dir of ['sessions', 'archive']) {
    const names = await fs.readdir(join(memoryDir, dir)).catch((): string[] => [])
    for (const name of names.filter((n) => DIGEST_NAME.test(n))) {
      const page = await fs.readFile(join(memoryDir, dir, name), 'utf8').catch(() => null)
      if (page === null || digestMark(page) !== 'brief') return true
    }
  }
  return false
}
