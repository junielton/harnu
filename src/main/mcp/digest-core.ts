/**
 * Pure core for the automatic session digest (T79 S2; memory U1, spec
 * `docs/specs/2026-11-04-memory-u1-capture/spec.md`): git-evidence parsing, the
 * hook-edge trigger ({@link digestTriggerFor}), the commit-or-turns planner
 * ({@link planDigest}) and the digest body ({@link renderDigest}). `hot.md` is the typed handoff
 * of `./handoff-core.ts` (memory U2).
 *
 * Framework-free + side-effect-free per ADR-0001 (pure-core / thin-shell): NO
 * `fs`, `child_process`, `electron`, or clock. The engine (`./digest-engine.ts`)
 * reads the transcript and probes git through injected deps and feeds the bytes +
 * an injected `now` in here, so every gate/format decision is deterministic and
 * lands in the coverage surface (`tests/mcp-digest-core.test.ts`).
 *
 * Design contract (PRD §3.4 + §5):
 *  - The digest is EVIDENCE-linked — commits, file stats, what was asked and
 *    answered, the CLI's own recap — NOT a narrative self-report. The
 *    `## Evidence` block is hard git truth; the session's own words are quoted
 *    verbatim and the recap is framed as self-report, never presented as fact.
 *  - The gate is a commit, or enough user turns ({@link DIGEST_GATE}), a single
 *    pinned config rather than a magic number.
 *
 * Content is written in English by default (T85 rule — project-memory language
 * follows the app locale; `en` is the default). The shell does not translate;
 * the labels here are the persisted vocabulary.
 */

import { createHash } from 'node:crypto'
import * as path from 'node:path'
import { isChainParticipant } from '../transcript-truth'
import type { CaptureIgnore } from './capture-ignore'
import { cutText, type TranscriptFacts } from './digest-transcript'
import { contentBlocks, isObj, type Obj } from './memory-typed-core'
import { typedText } from './prompt-index-core'
import { maskCapture } from './prompt-mask-core'

// ---- Constants (all tunable knobs live here, pinned by tests) ----------------

/** 8-char session-id prefix used in the digest filename (`YYYY-MM-DD-<id8>.md`). */
export const SESSION_ID_SHORT_LEN = 8

/** Chars of a commit hash shown in the body (git's abbreviated length). */
export const SHORT_HASH_LEN = 8

/** Max commits listed in a digest body before eliding (bounds the write). */
export const DIGEST_COMMIT_CAP = 20

/** Max files listed in a digest body before eliding. */
export const DIGEST_FILE_CAP = 40

/** Cap for the free-text recap fields folded into a digest (chars). */
const RECAP_MAX_CHARS = 1500

/** Cap for the single "left off" / "next" line (chars). */
const LINE_MAX_CHARS = 500

// ---- Git evidence parsing (pure — shell runs git, this reads the bytes) ------

/** One commit parsed from the `git log` the shell runs. */
export interface DigestCommit {
  /** Full 40-char hash. */
  hash: string
  /** Abbreviated hash for display ({@link SHORT_HASH_LEN} chars). */
  shortHash: string
  /** Committer date, unix SECONDS (git `%ct`). */
  committedAt: number
  /** Commit subject line (`%s`). */
  subject: string
}

/** ASCII unit-separator between the `git log --format` fields. */
export const GIT_LOG_SEP = '\x1f'

/**
 * The exact `--format` the shell MUST pass so {@link parseGitLog} can read it:
 * `<hash>\x1f<committer-unix>\x1f<subject>`. A separator no commit subject can
 * contain, so the parse never mis-splits a subject with spaces/tabs.
 */
export const GIT_LOG_FORMAT = `%H${GIT_LOG_SEP}%ct${GIT_LOG_SEP}%s`

/**
 * Parse `git log --format=GIT_LOG_FORMAT` output into commits, newest-first (git's
 * own order). Malformed/blank lines are skipped, never thrown on.
 */
export function parseGitLog(raw: string): DigestCommit[] {
  const out: DigestCommit[] = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    const parts = line.split(GIT_LOG_SEP)
    if (parts.length < 3) continue
    const hash = parts[0].trim()
    const committedAt = Number(parts[1])
    // A subject can't contain the separator, but rejoin defensively.
    const subject = parts.slice(2).join(GIT_LOG_SEP).trim()
    if (!hash || !Number.isFinite(committedAt)) continue
    out.push({ hash, shortHash: hash.slice(0, SHORT_HASH_LEN), committedAt, subject })
  }
  return out
}

/**
 * Filter to commits at or after `sinceUnixSec` (the session's start). Used when
 * there is no in-run baseline HEAD to diff against. A non-finite `since` returns
 * every commit (degrade to "all recent" rather than dropping everything).
 */
export function commitsSince(
  commits: readonly DigestCommit[],
  sinceUnixSec: number
): DigestCommit[] {
  if (!Number.isFinite(sinceUnixSec)) return [...commits]
  return commits.filter((c) => c.committedAt >= sinceUnixSec)
}

/**
 * Return the commits NEWER than `baselineHash` (exclusive). `commits` is
 * newest-first, so we take from the top until the baseline appears. Used for the
 * incremental digest: only the work done since the last digest this run. An empty
 * baseline returns every commit; a baseline not present returns every commit
 * (the whole log is "new" relative to an unknown point).
 */
export function commitsAfter(
  commits: readonly DigestCommit[],
  baselineHash: string
): DigestCommit[] {
  if (!baselineHash) return [...commits]
  const out: DigestCommit[] = []
  for (const c of commits) {
    if (
      c.hash === baselineHash ||
      c.hash.startsWith(baselineHash) ||
      baselineHash.startsWith(c.hash)
    )
      break
    out.push(c)
  }
  return out
}

/** One file's churn parsed from `git diff --numstat`. */
export interface DigestFileStat {
  /** Lines added (0 for a binary file, where git prints `-`). */
  added: number
  /** Lines deleted (0 for a binary file). */
  deleted: number
  /** The file path (a rename shows as `old => new`, kept verbatim). */
  file: string
  /** git has no line counts for it: the zeros above are no measure. */
  binary?: true
}

/**
 * Parse `git diff --numstat` output (`<added>\t<deleted>\t<file>`) into file
 * stats. Binary files print `-`/`-` for the counts → treated as 0. Malformed
 * lines are skipped.
 */
export function parseNumstat(raw: string): DigestFileStat[] {
  const out: DigestFileStat[] = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    const parts = line.split('\t')
    if (parts.length < 3) continue
    const added = parts[0] === '-' ? 0 : Number(parts[0])
    const deleted = parts[1] === '-' ? 0 : Number(parts[1])
    const file = parts.slice(2).join('\t').trim()
    if (!file) continue
    out.push({
      added: Number.isFinite(added) ? added : 0,
      deleted: Number.isFinite(deleted) ? deleted : 0,
      file,
      ...(parts[0] === '-' && parts[1] === '-' ? { binary: true as const } : {})
    })
  }
  return out
}

/** Roll up a file-stat list into a one-line churn summary. */
export function summarizeStats(stats: readonly DigestFileStat[]): {
  files: number
  added: number
  deleted: number
} {
  let added = 0
  let deleted = 0
  for (const s of stats) {
    added += s.added
    deleted += s.deleted
  }
  return { files: stats.length, added, deleted }
}

// ---- Filename / slug --------------------------------------------------------

/** The 8-char session-id prefix used in filenames + labels. */
export function shortSessionId(sessionId: string): string {
  return sessionId.slice(0, SESSION_ID_SHORT_LEN)
}

/**
 * The digest page slug: `YYYY-MM-DD-<sessionId8>` — matches the `DIGEST_NAME`
 * convention `memory-core.ts` parses for the timeline (§3.2). The shell targets
 * `sessions/<slug>` via `appendMemoryEntry`.
 */
export function digestSlug(date: string, sessionId: string): string {
  return `${date}-${shortSessionId(sessionId)}`
}

// ---- Digest body helpers ----------------------------------------------------

/** The uncommitted-changes line of the Evidence block. */
function dirtyLine(dirtyCount: number): string {
  return `_${dirtyCount} uncommitted change${dirtyCount === 1 ? '' : 's'} in the working tree (not in the commits above)._`
}

/**
 * The Evidence lines for a commit-backed digest: the capped commit list, the
 * files line and the uncommitted line, as the pre-U1 digest wrote them (spec
 * Formats §3).
 */
function commitEvidenceLines(
  commits: readonly DigestCommit[],
  fileStats: readonly DigestFileStat[],
  dirtyCount: number
): string[] {
  const lines: string[] = [`**Commits (${commits.length})**`]
  if (commits.length === 0) {
    lines.push('- _(none)_')
  } else {
    for (const c of commits.slice(0, DIGEST_COMMIT_CAP)) {
      lines.push(`- \`${c.shortHash}\` ${c.subject || '(no subject)'}`)
    }
    const hiddenCommits = commits.length - DIGEST_COMMIT_CAP
    if (hiddenCommits > 0) lines.push(`- _…and ${hiddenCommits} more_`)
  }

  if (fileStats.length > 0) {
    const sum = summarizeStats(fileStats)
    lines.push('')
    const counted = fileStats.some((s) => !s.binary)
    const churn = counted ? `, +${sum.added}/−${sum.deleted}` : ''
    lines.push(`**Files (${sum.files}${churn})**`)
    const shown = fileStats.slice(0, DIGEST_FILE_CAP).map((s) => `\`${s.file}\``)
    const hiddenFiles = fileStats.length - DIGEST_FILE_CAP
    const suffix = hiddenFiles > 0 ? ` _(+${hiddenFiles} more)_` : ''
    lines.push(shown.join(', ') + suffix)
  }

  if (dirtyCount > 0) {
    lines.push('')
    lines.push(dirtyLine(dirtyCount))
  }
  return lines
}

/** A git evidence's commit subjects and file paths, made safe to quote (S-1b). */
function sanitizeCommits(commits: readonly DigestCommit[]): DigestCommit[] {
  return commits.map((c) => ({ ...c, subject: maskCapture(c.subject) }))
}

// ---- Memory U1 (S-1): shared types, trigger, planner, digest body ------------

/** What the shell learned from git for one session's folder. */
export type GitEvidence =
  | {
      kind: 'repo'
      head: string | null
      commits: DigestCommit[]
      fileStats: DigestFileStat[]
      dirtyCount: number
      /** A query did not get git's answer: what is here may not be so. */
      failed?: true
    }
  | { kind: 'not-a-repo'; failed?: true }
  | { kind: 'unavailable' } // the folder is gone (orphan); S-5
  | { kind: 'branch-gone' } // an import: the session's branch no longer resolves
  | { kind: 'not-found' } // an import: it ran git, and its branch holds no commit of its own

/** Why a digest is being written; picks the header verb. */
export type DigestReason = 'ended' | 'idle' | 'compact' | 'catch-up' | 'orphan' | 'import'

/** The relevance gate: a commit, or enough operator turns (D-1). */
export interface DigestGate {
  minCommits: number
  minUserTurns: number
}

/** The default gate: one commit, or three user turns (D-1, PRD §3.1). */
export const DIGEST_GATE: DigestGate = { minCommits: 1, minUserTurns: 3 }

export type DigestWorth = 'full' | 'brief'

/** What a memory holds of a session: a digest (`true`), only a brief page, or nothing. */
export type HasDigest = boolean | 'brief'

/**
 * What a session is worth, the one answer for every path that asks: the live edges, the catch-up,
 * the import and Cleanup's orphan digest (capture gaps S-2). `committed` is a commit of its own,
 * or, where commits are not read, a git call that could make one.
 */
export function digestWorth(
  session: { committed: boolean; userTurns: number; answered?: boolean },
  gate: DigestGate = DIGEST_GATE
): DigestWorth | null {
  if (session.committed || session.userTurns >= gate.minUserTurns) return 'full'
  return session.answered ? 'brief' : null
}

// ---- The one entry of a brief page (capture gaps S-2) -------------------------

/** The line a digest entry opens with, under its title. */
const ENTRY_HEADER = /^_Session `[0-9a-f]+`.* · auto-digest · evidence: /

/**
 * The last line of a brief entry: what it was written from, a sum of its own text and, once sealed,
 * one of its provenance line. A markdown link definition, so no reader draws it.
 */
const BRIEF_STAMP = /^\[harnu-brief\]: <> "([0-9a-f]{8})\.([0-9a-f]{8})(?:\.([0-9a-f]{8}))?"$/

const sumOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 8)

/** What a brief entry is written from: another value means the session has something new. */
export function briefSource(facts: TranscriptFacts): string {
  return sumOf(JSON.stringify([facts.userTurns, facts.lastAssistantText, facts.asked]))
}

/**
 * Adds to a brief entry's stamp the sum of the provenance line it is about to be written with, so
 * that an edit of that line shows too. Any other entry is returned as it is.
 */
export function sealBriefEntry(entry: string, provenanceLine: string): string {
  return entry.replace(
    /^(\[harnu-brief\]: <> "[0-9a-f]{8}\.[0-9a-f]{8})"$/m,
    `$1.${sumOf(provenanceLine)}"`
  )
}

export interface BriefPage {
  /** What the newest entry was written from; null when its stamp is gone. */
  from: string | null
  /** The page holds a full entry too. */
  full: boolean
  /** The page above its newest entry, when that one is still as Harnu wrote it; null otherwise. */
  before: string | null
}

/** A session's brief page, and its name; null when it was rolled into `archive/`. */
export interface HeldBrief extends BriefPage {
  page: string | null
}

/** Reads a digest page, or a brief entry before it is written, as far as rewriting it needs. */
export function readBriefPage(content: string): BriefPage {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const heads = lines.flatMap((l, i) => (ENTRY_HEADER.test(l) ? [i] : []))
  const full = heads.some((i) => !lines[i]!.includes(' · brief · '))
  const head = heads.at(-1) ?? lines.length
  const at = lines.findIndex((l, i) => i > head && BRIEF_STAMP.test(l))
  if (at === -1) return { from: null, full, before: null }
  const [, from, text, seal] = BRIEF_STAMP.exec(lines[at]!)!
  // The entry starts at its title, and only its provenance line, unchanged, may follow its stamp.
  const start = head - 2
  const after = lines.slice(at + 1).filter((l) => l.trim() !== '')
  const written =
    start >= 0 &&
    lines[start]!.startsWith('# ') &&
    sumOf(lines.slice(start, at).join('\n').trim()) === text &&
    after.length === 1 &&
    sumOf(after[0]!) === seal
  return { from: from!, full, before: written ? lines.slice(0, start).join('\n') : null }
}

/**
 * Whether a session committed, by what its git can say. A git call stands in only where the commit
 * cannot be read: no repository, no folder, no branch. `not-found` was read and holds none.
 */
export function committedBy(git: GitEvidence, ranGit: boolean, gate = DIGEST_GATE): boolean {
  if (git.kind === 'repo') return git.commits.length >= gate.minCommits
  return git.kind !== 'not-found' && ranGit
}

/** Whether the line is the model answering: not a subagent, an error or a line the CLI made up. */
function isAnswer(entry: Obj): boolean {
  if (entry.type !== 'assistant' || !isChainParticipant(entry)) return false
  if (entry.isSidechain === true || entry.isApiErrorMessage === true) return false
  const message = entry.message
  if (isObj(message) && message.model === '<synthetic>') return false
  return contentBlocks(entry).some(
    (b) => b.type === 'text' && typeof b.text === 'string' && b.text.trim() !== ''
  )
}

/** Marks in `facts` a prompt the operator typed and an answer after it. */
export function noteTypedAnswer(lines: Iterable<string>, facts: TranscriptFacts): void {
  if (facts.answered) return
  for (const raw of lines) {
    let entry: unknown
    try {
      entry = JSON.parse(raw)
    } catch {
      continue
    }
    if (!isObj(entry)) continue
    if (typedText(entry) !== null) facts.typed = true
    else if (facts.typed && isAnswer(entry)) {
      facts.answered = true
      return
    }
  }
}

/** What a hook edge asks the digest engine to do. */
export type DigestTrigger = 'digest-ended' | 'digest-compact' | 'arm-idle' | 'cancel-idle' | 'none'

/**
 * Maps one hook edge to the engine's action, in a fixed order: `SessionStart` does nothing whatever
 * the task state; `PreCompact` digests whatever the
 * task state; `SessionEnd` and a completed turn digest as ended; a working or waiting session
 * cancels the idle timer; an idle one arms it; anything else does nothing.
 */
export function digestTriggerFor(edge: { event: string; taskState: string }): DigestTrigger {
  // Opening, resuming, clearing or compacting a session is not work it did. Armed on an idle
  // SessionStart, the long-idle timer rewrote the handoff with a session that was only reopened.
  if (edge.event === 'SessionStart') return 'none'
  if (edge.event === 'PreCompact') return 'digest-compact'
  if (edge.event === 'SessionEnd') return 'digest-ended'
  if (edge.taskState === 'completed') return 'digest-ended'
  if (edge.taskState === 'working' || edge.taskState === 'needs-input') return 'cancel-idle'
  if (edge.taskState === 'idle') return 'arm-idle'
  return 'none'
}

export interface DigestPlanInput {
  facts: TranscriptFacts
  git: GitEvidence
  /** What this session's previous digest saw. */
  last: { head: string | null; userTurns: number; brief?: true } | null
  /** True for a transcript whose folder is gone (S-5). */
  orphan?: boolean
  /** The session, or a subagent of it, ran a git command that can change history. */
  ranGit?: boolean
  gate?: DigestGate
}

export type DigestPlan =
  | { action: 'skip'; reason: 'insufficient' | 'unchanged' }
  | {
      action: 'write'
      evidence: 'commits' | 'no-commits' | 'no-git' | 'orphan'
      relevance: 'commits' | 'turns' | 'answer'
      /** A short session: its page says `brief` and stands for no digest. */
      brief?: true
    }

/**
 * Decides whether a session gets a digest, in the spec's fixed order: what it is worth
 * ({@link digestWorth}), then dedup against the previous digest (same head, turn count and mark),
 * then the evidence kind. Sees no MCP verb, no memory module and no file path.
 */
export function planDigest(input: DigestPlanInput): DigestPlan {
  const gate = input.gate ?? DIGEST_GATE
  const { git, facts, last } = input
  const n = git.kind === 'repo' ? git.commits.length : 0
  const committed = committedBy(git, !!input.ranGit, gate)
  const { userTurns, answered } = facts
  const worth = digestWorth({ committed, userTurns, answered }, gate)
  const brief = worth === 'brief'
  // A full page is never followed by a brief entry: the newest entry decides the page's mark.
  if (worth === null || (brief && last !== null && !last.brief)) {
    return { action: 'skip', reason: 'insufficient' }
  }
  const relevance = committed ? 'commits' : brief ? 'answer' : 'turns'

  const head = git.kind === 'repo' ? git.head : null
  // A brief entry is compared with what its page holds, not with this memory of the last one.
  if (!brief && last && !last.brief && head === last.head && userTurns === last.userTurns) {
    return { action: 'skip', reason: 'unchanged' }
  }

  let evidence: Extract<DigestPlan, { action: 'write' }>['evidence']
  if (input.orphan === true || git.kind === 'unavailable') evidence = 'orphan'
  else if (git.kind === 'not-a-repo') evidence = 'no-git'
  else evidence = n >= 1 ? 'commits' : 'no-commits'
  return { action: 'write', evidence, relevance, ...(brief ? { brief } : {}) }
}

export interface DigestRenderInput {
  /** YYYY-MM-DD, passed in. */
  date: string
  /** Cut to {@link DIGEST_TITLE_MAX} code points by renderDigest. */
  title: string
  /** Ignored when git.kind is 'not-a-repo'. */
  branch?: string
  sessionShort: string
  reason: DigestReason
  plan: Extract<DigestPlan, { action: 'write' }>
  git: GitEvidence
  facts: TranscriptFacts
  awaySummary?: string
  taskSummary?: string
  lastPrompt?: string
  /** Commits on the checkout not attributed to this session (S-4). */
  otherCommits?: number
  /** The page is marked so no consolidation sends it (capture gaps S-5). */
  localOnly?: true
  /** The paths the project leaves out, which its file list never names (capture gaps S-7). */
  ignore?: Pick<CaptureIgnore, 'file' | 'broken'>
}

/**
 * The whole digest's cap. Mirrors `memory-core.MEMORY_ENTRY_MAX_CHARS` (the cap
 * `appendMemoryEntry` checks on the entry alone, as JavaScript string length) without importing that
 * fs-bound module; a test pins the two equal.
 */
export const DIGEST_MAX_CHARS = 8_000

/** The digest title's cap (code points). */
export const DIGEST_TITLE_MAX = 200

/** What an over-long digest first shortens its `Last message` to, before dropping anything. */
const LAST_MESSAGE_KEPT = 300

/** `text` within `max` characters, cut after a whole word when there is one. */
function headWords(text: string, max: number): string {
  if (text.length <= max) return text
  const head = text.slice(0, max)
  const space = head.search(/\s+\S*$/)
  const kept = space > 0 ? head.slice(0, space) : head.slice(0, max - 1)
  return `${kept.replace(/[\uD800-\uDBFF]$/, '')}…`
}

/** The content a section is replaced with when the digest is over {@link DIGEST_MAX_CHARS}. */
export const CUT_TO_FIT = '_…cut to fit_'

const REASON_VERB: Record<Exclude<DigestReason, 'import'>, string> = {
  ended: 'ended',
  idle: 'went idle',
  compact: 'compacted',
  'catch-up': 'caught up',
  orphan: 'recovered from a removed folder'
}

const NEWLINES = /\s*\r?\n\s*/g

/** A verbatim block: every line prefixed `> `, an empty line rendered as `>`. */
function quoteBlock(text: string): string {
  return text
    .split(/\r?\n/)
    .map((l) => (l === '' ? '>' : `> ${l}`))
    .join('\n')
}

/** A one-line verbatim item: newlines collapsed to one space. */
function oneLine(text: string): string {
  return text.replace(NEWLINES, ' ')
}

/** The Evidence content for the plan's evidence kind. */
function evidenceContent(input: DigestRenderInput): string {
  const { git, plan } = input
  const lines: string[] = []
  const repo = git.kind === 'repo' ? git : null
  if (plan.evidence === 'no-git') {
    lines.push('_Not a git repository: no git evidence._')
  } else if (plan.evidence === 'orphan' && !repo) {
    lines.push('_The folder was removed; git evidence is not available._')
  } else if (git.kind === 'branch-gone') {
    // Not "none": nobody can say what the session committed.
    lines.push("_The session's branch is gone or unknown: no commits are claimed._")
  } else if (git.kind === 'not-found') {
    // A rebase, a squash or a reused branch name all look like this long after the session.
    lines.push(
      '_The session ran git, but no commit of its own is on its branch: none are claimed._'
    )
  } else if (plan.evidence === 'no-commits' && input.reason === 'import' && input.otherCommits) {
    // Made by a script, or pulled in later: long after the session nobody can say "none".
    lines.push("_No commit is known to be the session's own: none are claimed._")
  } else if (plan.evidence === 'no-commits') {
    lines.push('**Commits (0)** — none in this session')
    if (repo && repo.dirtyCount > 0) lines.push('', dirtyLine(repo.dirtyCount))
  } else {
    // 'commits', or 'orphan' with the orphan branch's repo evidence (S-5).
    lines.push(
      ...commitEvidenceLines(repo?.commits ?? [], repo?.fileStats ?? [], repo?.dirtyCount ?? 0)
    )
  }
  // A list nobody can apply is said where the files would stand.
  if (input.ignore?.broken) lines.push('', input.ignore.broken)
  const others = input.otherCommits ?? 0
  if (others > 0) {
    const noun = others === 1 ? 'commit' : 'commits'
    lines.push(
      '',
      `_${others} other ${noun} landed on this checkout during the session (not attributed to it)._`
    )
  }
  return lines.join('\n')
}

/** A string field sanitized when present. */
function sanitizeOptional(text: string | undefined): string | undefined {
  return text === undefined ? undefined : maskCapture(text)
}

/**
 * The render input with every text copied from the session or from git sanitized (S-1b): the
 * title, the recap sources, the last prompt, the asked-and-answered pairs, the open questions, the
 * last message, the commit subjects and the file paths. Runs before any cut, so a token a cap
 * would split is already a marker; whatever survives is refused by the memory write lint.
 */
function sanitizeRenderInput(input: DigestRenderInput): DigestRenderInput {
  const { facts, git } = input
  return {
    ...input,
    title: maskCapture(input.title),
    branch: sanitizeOptional(input.branch),
    awaySummary: sanitizeOptional(input.awaySummary),
    taskSummary: sanitizeOptional(input.taskSummary),
    lastPrompt: sanitizeOptional(input.lastPrompt),
    facts: {
      ...facts,
      asked: facts.asked.map((p) => ({
        question: maskCapture(p.question),
        answer: maskCapture(p.answer)
      })),
      openQuestions: facts.openQuestions.map(maskCapture),
      lastAssistantText: maskCapture(facts.lastAssistantText)
    },
    git:
      git.kind === 'repo'
        ? {
            ...git,
            commits: sanitizeCommits(git.commits),
            fileStats: git.fileStats
              .filter((f) => !input.ignore?.file(f.file))
              .map((f) => ({ ...f, file: maskCapture(f.file) }))
          }
        : git
  }
}

/**
 * Renders the digest body for `sessions/<date>-<id8>.md` (spec Formats, "The digest body"): the
 * title, the header line with its evidence token, Evidence, then the session's own words — the
 * asked-and-answered pairs, the open questions, the recap, where it left off and its last
 * message — each copied verbatim as a blockquote, never translated. Over
 * {@link DIGEST_MAX_CHARS} the last message is shortened first, then `Left off` and `Recap` are
 * cut, then the last message, then the open questions and the pairs: what the session concluded
 * outlives what it can be rebuilt from. The title, header and Evidence never are cut. Pure: the same input gives the same bytes. Provenance is added
 * by the memory writer, not here.
 */
export function renderDigest(raw: DigestRenderInput): string {
  const input = sanitizeRenderInput(raw)
  const title = cutText(input.title.trim() || `Session ${input.sessionShort}`, DIGEST_TITLE_MAX)
  const branchPart =
    input.branch && input.git.kind !== 'not-a-repo' ? ` · branch \`${input.branch}\`` : ''
  // An imported page is read long after its session, so its heading says which day it is about.
  const verb =
    input.reason === 'import' ? `imported, last active ${input.date}` : REASON_VERB[input.reason]
  // A short session's page says so in the header of its entry (S-2), and one that is never sent to
  // a model says `local only` (S-5). `brief` goes first: it is the stronger of the two marks.
  const mark = (input.plan.brief ? ' · brief' : '') + (input.localOnly ? ' · local only' : '')
  const header = `_Session \`${input.sessionShort}\`${branchPart}${mark} · ${verb} · auto-digest · evidence: ${input.plan.evidence}_`

  // Sections 4 to 8 (index 0 to 4), each null when it has nothing to show.
  const { facts } = input
  const recapSource = [input.awaySummary, input.taskSummary, input.lastPrompt].find(
    (t): t is string => typeof t === 'string' && t.trim() !== ''
  )
  const recapKey = recapSource?.trim()
  const lastPrompt = input.lastPrompt?.trim() ?? ''
  const lastText = facts.lastAssistantText.trim()
  const sections: { heading: string; content: string | null }[] = [
    {
      heading: 'Asked and answered',
      content: facts.asked.length
        ? facts.asked
            .map((p) => `> - **Q:** ${oneLine(p.question)} — **A:** ${oneLine(p.answer)}`)
            .join('\n')
        : null
    },
    {
      heading: 'Open questions',
      content: facts.openQuestions.length
        ? facts.openQuestions.map((q) => `> - ${oneLine(q)}`).join('\n')
        : null
    },
    {
      heading: 'Recap',
      content: recapKey
        ? "_The session's own summary — context, not verified fact:_\n\n" +
          quoteBlock(cutText(recapKey, RECAP_MAX_CHARS))
        : null
    },
    {
      heading: 'Left off',
      content:
        lastPrompt && lastPrompt !== recapKey
          ? quoteBlock(cutText(lastPrompt, LINE_MAX_CHARS))
          : null
    },
    {
      heading: 'Last message',
      content: lastText && lastText !== recapKey ? quoteBlock(lastText) : null
    }
  ]

  const assemble = (): string => {
    const parts = [`# ${title}`, header, `## Evidence\n\n${evidenceContent(input)}`]
    for (const s of sections) if (s.content !== null) parts.push(`## ${s.heading}\n\n${s.content}`)
    return parts.join('\n\n') + '\n'
  }

  const [asked, open, recap, leftOff, lastMessage] = sections
  const drop = (section: (typeof sections)[number]) => (): void => {
    if (section.content !== null) section.content = CUT_TO_FIT
  }
  const cuts = [
    (): void => {
      if (lastMessage.content !== null)
        lastMessage.content = quoteBlock(headWords(lastText, LAST_MESSAGE_KEPT))
    },
    drop(leftOff),
    drop(recap),
    drop(lastMessage),
    drop(open),
    drop(asked)
  ]
  let out = assemble()
  for (const cut of cuts) {
    if (out.length <= DIGEST_MAX_CHARS) break
    cut()
    out = assemble()
  }
  if (!input.plan.brief) return out
  // Summed from the facts as read, which is what a later read compares with.
  return `${out}\n[harnu-brief]: <> "${briefSource(raw.facts)}.${sumOf(out.trim())}"\n`
}

// ---- The memory-root guard (S-3) --------------------------------------------

/**
 * Whether the digest engine may write into the memory of `checkout` (the folder whose
 * `.harnu/memory/` would hold the digest). False for the home directory itself, the
 * filesystem root, and anything inside `<home>/.claude` (Claude Code's data) or
 * `<home>/.harnu` (the global memory layer, ADR-0024), so a session started in one of
 * those never gets a digest written there. Pure path math: no fs.
 */
export function digestTargetAllowed(checkout: string, home: string): boolean {
  const target = path.resolve(checkout)
  const homeDir = path.resolve(home)
  if (target === path.parse(target).root || target === homeDir) return false
  return !['.claude', '.harnu'].some((name) => isWithin(target, path.join(homeDir, name)))
}

/** Whether `target` is `dir` or a path below it (both already resolved). */
function isWithin(target: string, dir: string): boolean {
  const rel = path.relative(dir, target)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

/** How often one folder may raise a "Session summary failed" notice (spec S-8): once an hour. */
export const DIGEST_FAILURE_NOTICE_MS = 3_600_000

/**
 * Whether a digest failure in a folder may raise a notice now: true when none was raised before
 * (`lastNoticeAt` undefined) or the last one is at least {@link DIGEST_FAILURE_NOTICE_MS} old.
 * The engine keeps the times per folder; a skipped plan is not a failure and never asks.
 */
export function shouldNotifyDigestFailure(
  lastNoticeAt: number | undefined,
  nowMs: number
): boolean {
  return lastNoticeAt === undefined || nowMs - lastNoticeAt >= DIGEST_FAILURE_NOTICE_MS
}

/** Why no digest is written: the folder's digests are off, or the session ran before they went back on. */
/** `unknown`: git cannot say whose the folder is. Nothing is written, and nothing is erased. */
export type DigestRefusal = 'off' | 'before-on' | 'unknown'

/** A session a digest would be written for. */
export interface DigestSource {
  /** The folder the session ran in. */
  folder: string
  /** The repository that takes over for a folder that is gone and has no value of its own. */
  ownerRepo?: string
  /** The session's last activity; null when the transcript does not say. */
  lastAt: string | null
  /**
   * The operator asked for this digest by name (the import of older sessions): a session from
   * before the switch went back on is not refused. A switch that is off still refuses.
   */
  requested?: true
  /** `folder` is one the session only ran a command in, not one it ran in or under. */
  elsewhere?: boolean
}
