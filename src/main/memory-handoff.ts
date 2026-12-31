/**
 * The shell of the typed handoff (memory U2): gathers what `deriveHandoff` renders and writes
 * `hot.md`. It reads local git in the session's own folder, the repo's memory (cards, decisions,
 * digests), the mission record, the spec a card names and the last-known PR list. It never runs
 * `gh` and never fetches.
 *
 * Every write of `hot.md` also stores the page as a snapshot of its branch under `userData`, the
 * newest {@link SNAPSHOTS_KEPT} per memory, so a session starting on a branch can be given that
 * branch's page. A snapshot is named by a hash of the branch: the raw name is stored nowhere.
 *
 * A digest quotes a session's conversation, so none is quoted from a session whose folder has
 * session digests off (`./session-digests`). The rest of the page comes from git, mission and
 * board facts and is written all the same.
 *
 * Every copied value is sanitized (control characters out, secrets masked) before the core sees
 * it. The mask and the write lint give one answer, so no row is checked a second time.
 */

import { createHash } from 'node:crypto'
import { readFileSync, promises as fs } from 'node:fs'
import * as path from 'node:path'
import { app } from 'electron'
import { repoRoot } from './data-dir'
import { loadCaptureIgnore } from './mcp/capture-ignore-read'
import { atomicWriteFile } from './mcp/atomic-write'
import { shortSessionId } from './mcp/digest-core'
import {
  branchKeyOf,
  branchWords,
  deriveHandoff,
  dropSessionQuotes,
  dropQuotesMark,
  quotesMark,
  handoffGenerated,
  handoffLabelsFor,
  handoffNotes,
  isTypedHandoff,
  lastConclusionFromDigest,
  NOTES_BEGIN,
  replaceNotes,
  digestMark,
  isImportedDigest,
  isRecoveredDigest,
  lastSessionFromDigest,
  type HandoffLabels,
  type LastSession,
  pickNext,
  rankDecisions,
  type DecisionEntry,
  type HandoffBranch,
  type HandoffInput,
  type HandoffPr,
  type NextSources
} from './mcp/handoff-core'
import {
  formatMemoryDate,
  isDigestName,
  parseCardMeta,
  parseProvenanceLine,
  renderProvenance,
  splitFrontmatter,
  type Provenance
} from './mcp/memory-core'
import { entriesOf, localDate, parseEntries } from './mcp/memory-entries'
import { readTypedPages, resolveMemoryLocation, writeHandoffPage } from './mcp/memory-store'
import { checkMemoryWithIds, type PageIds } from './memory-checks'
import { baseDetail, type MemoryFlag } from './mcp/memory-checks-core'
import { maskCapture } from './mcp/prompt-mask-core'
import { MemoryNotFollowedError } from './mcp/memory-folder-link'
import { cachedPrInputs, landedPrs } from './missions/facts'
import { openEntry } from './missions/guard'
import type { MissionLink, MissionV4, StepV4 } from './missions/model'
import { listMissionRecords } from './missions/record-store'
import { deriveStepResults, waitingListV4 } from './missions/waiting'
import type { PrEntry } from './pr-stack-core'
import { sessionDigestSetting } from './session-digests'
import { runFile } from './spawn-runner'

export interface HandoffDeps {
  now: () => number
  locale: () => string
  /** The repo's last-known PRs, whatever their state, without asking GitHub. */
  prs: (folder: string) => Promise<{ prs: PrEntry[]; at: number } | null>
  log: (message: string) => void
  /**
   * The folder a session ran in, when the fleet model knows it: a quote borrowed from a sibling
   * worktree follows that folder's switch. Absent or unknown: the folder the handoff is written for.
   */
  folderOfSession?: (sessionId: string) => Promise<string | undefined>
}

export interface HandoffWriteOptions {
  /** A debounced write: skipped when the page would not change. */
  trailing?: boolean
  /** Work to wait for before deriving (the digest of the same edge). */
  after?: Promise<unknown>
}

export type HandoffWriter = (
  folder: string,
  sessionId: string,
  opts?: HandoffWriteOptions
) => Promise<void>

/** How long git is given to say that `hot.md` was never committed, when a snapshot is written. */
const NOTES_CHECK_MS = 2_000
/**
 * The last line of a snapshot whose Notes were typed on this machine. Only the writer of the snapshot
 * adds it, after the page's own last line, so nothing inside the page can put it there.
 */
const NOTES_LOCAL = '<!-- harnu:notes:this-machine -->\n'
/** Branch snapshots kept per memory. */
export const SNAPSHOTS_KEPT = 20
/** The newest digests read for branches that have no card. */
const DIGESTS_SCANNED = 40
const GIT_TIMEOUT_MS = 4_000
const GIT_MAX_BUFFER = 8 << 20

/** stdout of a git command in `cwd`, or null on any failure. */
async function git(cwd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await runFile('git', ['--no-optional-locks', '-C', cwd, ...args], {
      timeout: GIT_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: GIT_MAX_BUFFER
    })
    return stdout
  } catch {
    return null
  }
}

async function read(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8')
  } catch {
    return null
  }
}

/** The `.md` names in a directory; `[]` when it is missing. */
async function listPages(dir: string): Promise<string[]> {
  try {
    return (await fs.readdir(dir)).filter((n) => n.endsWith('.md'))
  } catch {
    return []
  }
}

/** A copied value fit to write: masked. */
const clean = (text: string): string => maskCapture(text)

// ---- Git ----------------------------------------------------------------------

interface GitState {
  /** The raw branch name; `''` on a detached HEAD. */
  branch: string
  base: string
  ahead: number
  uncommitted: number
  lastCommit?: HandoffBranch['lastCommit']
  files: HandoffInput['files']
  filesNote?: string
  reverts: HandoffInput['failed']
}

const churnOf = (f: HandoffInput['files'][number]): number => (f.added ?? 0) + (f.deleted ?? 0)

/** Memory's own files are Harnu's bookkeeping, not the session's work. */
const ownFile = (p: string): boolean => p.startsWith('.harnu/') || p.startsWith('.capy/')

/** The ref `base` resolves to here, the remote's first; null when neither exists. */
export async function refOf(folder: string, base: string): Promise<string | null> {
  for (const ref of [`refs/remotes/origin/${base}`, `refs/heads/${base}`]) {
    if ((await git(folder, ['rev-parse', '--verify', '-q', ref])) !== null) return ref
  }
  return null
}

export async function defaultBase(folder: string): Promise<string> {
  const head = await git(folder, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])
  const named = head?.trim().replace(/^refs\/remotes\/origin\//, '')
  if (named) return named
  for (const name of ['main', 'master']) if (await refOf(folder, name)) return name
  return ''
}

/** Local git only; null outside a work tree. `prBase` wins over the default branch. */
async function gatherGit(
  folder: string,
  prBaseOf: (branch: string) => string | undefined
): Promise<GitState | null> {
  if ((await git(folder, ['rev-parse', '--is-inside-work-tree']))?.trim() !== 'true') return null
  const branch = (await git(folder, ['symbolic-ref', '--short', '-q', 'HEAD']))?.trim() ?? ''
  const base = prBaseOf(branch) || (await defaultBase(folder))
  const baseRef = base ? await refOf(folder, base) : null
  const fork = baseRef ? (await git(folder, ['merge-base', 'HEAD', baseRef]))?.trim() : undefined
  const ahead = fork
    ? Number((await git(folder, ['rev-list', '--count', `${fork}..HEAD`]))?.trim() ?? 0)
    : 0

  const state: GitState = {
    branch,
    base: fork ? base : '',
    ahead,
    uncommitted: 0,
    files: [],
    reverts: []
  }

  const last = await git(folder, ['log', '-1', '--format=%h%x00%cI%x00%s'])
  if (last) {
    const [shortHash, at, subject] = last.replace(/\n$/, '').split('\0')
    state.lastCommit = { shortHash, at, subject: clean(subject ?? '') }
  }

  const files = new Map<string, Omit<HandoffInput['files'][number], 'path'>>()
  const numstat = await git(folder, [
    'diff',
    '--numstat',
    '-z',
    '--no-renames',
    fork ?? 'HEAD',
    '--'
  ])
  for (const entry of (numstat ?? '').split('\0')) {
    const [added, deleted, ...name] = entry.split('\t')
    const file = name.join('\t')
    // git prints `-` for both counts of a binary file.
    const count = (n: string): number | null => (n === '-' ? null : Number(n) || 0)
    if (file) files.set(file, { added: count(added), deleted: count(deleted) })
  }
  const status = await git(folder, [
    'status',
    '--porcelain',
    '-z',
    '--no-renames',
    '--untracked-files=all'
  ])
  for (const entry of (status ?? '').split('\0')) {
    const file = entry.slice(3)
    if (!file || ownFile(file)) continue
    state.uncommitted++
    if (files.has(file)) continue
    // Missing from the diff and tracked: its content is the base's again.
    files.set(
      file,
      entry.startsWith('??')
        ? { added: null, deleted: null, untracked: true }
        : { added: 0, deleted: 0 }
    )
  }
  const ignore = await loadCaptureIgnore(folder, repoRoot(folder))
  if (ignore.broken) state.filesNote = ignore.broken
  state.files = [...files]
    .filter(([file]) => !ownFile(file) && !ignore.file(file))
    .map(([file, churn]) => ({ path: clean(file), ...churn }))
    .sort((a, b) => churnOf(b) - churnOf(a) || a.path.localeCompare(b.path))

  if (fork) {
    const log = await git(folder, ['log', '--format=%h%x00%s%x00%b%x1e', `${fork}..HEAD`])
    for (const record of (log ?? '').split('\x1e')) {
      const [hash, subject, body] = record.replace(/^\n/, '').split('\0')
      const of = /^Revert "(.*)"$/.exec(subject ?? '')
      if (!of) continue
      const ref = /This reverts commit ([0-9a-f]{7,40})/.exec(body ?? '')?.[1].slice(0, 7) ?? hash
      state.reverts.push({ text: `Reverted \`${ref}\` ${clean(of[1])}`, ref })
    }
  }
  return state
}

// ---- Cards and specs ----------------------------------------------------------

interface InProgressCard {
  id: string
  title: string
  branch: string
  content: string
}

/** The repo's in-progress cards that a dispatch stamped a branch on, by id. */
async function inProgressCards(memoryDir: string): Promise<InProgressCard[]> {
  const dir = path.join(memoryDir, 'roadmap')
  const cards: InProgressCard[] = []
  for (const name of await listPages(dir)) {
    const content = await read(path.join(dir, name))
    if (content === null) continue
    const meta = parseCardMeta(content)
    if (meta.status !== 'in-progress' || !meta.executedIn) continue
    const id = meta.id ?? name.replace(/\.md$/, '')
    cards.push({ id, title: meta.title ?? '', branch: meta.executedIn, content })
  }
  return cards.sort((a, b) => a.id.localeCompare(b.id))
}

/** The card's first unchecked box, from its body. */
function uncheckedLine(content: string): string | undefined {
  return /^\s*[-*] \[ \] (.+)$/m.exec(splitFrontmatter(content).body)?.[1]
}

/** The open rows of the `## Open decisions` table of the spec a card names. */
async function specQuestions(
  folder: string,
  card: InProgressCard | undefined
): Promise<HandoffInput['questions']> {
  const named = card && /^spec:[ \t]*["']?([^"'\n]+?)["']?[ \t]*$/m.exec(card.content)?.[1]
  if (!named || named === 'null') return []
  const file = path.resolve(folder, named)
  // A card is data: the path it names is read only inside the session's folder, links followed.
  // On Windows a path on another drive or a share stays absolute instead of starting with `..`.
  const real = (p: string): Promise<string | null> => fs.realpath(p).catch(() => null)
  const [root, target] = await Promise.all([real(folder), real(file)])
  if (root === null || target === null) return []
  const rel = path.relative(root, target)
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return []
  const spec = await read(target)
  if (spec === null) return []
  const slug =
    path.basename(file) === 'spec.md'
      ? path.basename(path.dirname(file))
      : path.basename(file, '.md')
  const lines = spec.split(/\r?\n/)
  const start = lines.findIndex((l) => /^## Open decisions\b/.test(l))
  if (start === -1) return []
  const out: HandoffInput['questions'] = []
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('## ')) break
    if (!line.startsWith('|')) continue
    const cells = line
      .split(/(?<!\\)\|/)
      .slice(1, -1)
      .map((c) => c.trim())
    if (cells.length < 3 || !cells.at(-1)!.toLowerCase().startsWith('open')) continue
    out.push({ id: clean(cells[0]), text: clean(cells[1]), origin: `spec ${clean(slug)}, open` })
  }
  return out
}

// ---- Missions -----------------------------------------------------------------

interface MissionView {
  next?: NextSources['mission']
  questions: HandoffInput['questions']
  surprises: HandoffInput['failed']
}

/** The `surprise` entries of a mission Log, newest first. */
function surprises(log: string): HandoffInput['failed'] {
  const found: { at: string; text: string; ref: string }[] = []
  const lines = log.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const head = /^### (\S+) · surprise(?: · (\S+))?$/.exec(lines[i].trim())
    if (!head) continue
    let j = i + 1
    while (j < lines.length && !lines[j].trim()) j++
    const text = lines[j]?.startsWith('### ') ? '' : (lines[j]?.trim() ?? '')
    if (text) found.push({ at: head[1], text: clean(text), ref: head[2] ?? 'mission' })
  }
  return found.sort((a, b) => b.at.localeCompare(a.at)).map(({ text, ref }) => ({ text, ref }))
}

/**
 * The open mission this work belongs to: the one the ending session is attached to (the ones it
 * leads first), else one linked to this worktree or pull request.
 */
async function missionView(
  folder: string,
  sessionId: string,
  branch: string,
  pr: number | undefined,
  prs: readonly PrEntry[],
  labels: HandoffLabels
): Promise<MissionView> {
  const none: MissionView = { questions: [], surprises: [] }
  const { records } = await listMissionRecords(repoRoot(folder))
  const open = records
    .filter((r) => r.record.status === 'open')
    .sort((a, b) => a.record.id.localeCompare(b.record.id))

  const here = (link: MissionLink): boolean =>
    (link.kind === 'worktree' &&
      (link.ref === folder || link.ref === path.basename(folder) || link.ref === branch)) ||
    (link.kind === 'pr' && pr !== undefined && link.ref.replace(/^#/, '') === String(pr))
  const linkedStep = (record: MissionV4): StepV4 | undefined =>
    record.steps.find((s) => s.links.some(here))

  const attached = open.filter((r) => openEntry(r.record, sessionId))
  const picked =
    attached.find((r) => openEntry(r.record, sessionId)!.role === 'leads') ??
    attached[0] ??
    open.find((r) => r.record.links.some(here) || linkedStep(r.record))
  if (!picked) return none

  const { record, log } = picked
  // Only what the cached list answers: the derivation runs on every handoff and never calls `gh`.
  const inputs = cachedPrInputs(record, prs)
  const results = deriveStepResults(record, inputs)
  const stoppedAt = openEntry(record, sessionId)?.stoppedAt?.step
  const landed = Object.fromEntries(record.steps.map((s) => [s.id, landedPrs(s, prs)]))
  // A step that is done, or whose pull request has merged, is not what comes next, unless a linked
  // follow-up is still open after the merge.
  const ahead = record.steps.filter(
    (s) =>
      landed[s.id].followUp !== undefined ||
      (results[s.id].state !== 'done' && inputs[s.id]?.pr !== 'merged')
  )
  // The step this session was linked to, the started one first.
  const mine = ahead.filter((s) => s.links.some((l) => l.kind === 'session' && l.ref === sessionId))
  const step =
    ahead.find((s) => s.links.some(here)) ??
    mine.find((s) => results[s.id].state !== 'todo') ??
    mine[0] ??
    ahead.find((s) => s.id === stoppedAt) ??
    ahead.find((s) => results[s.id].state !== 'todo') ??
    ahead[0]
  const waiting = waitingListV4(record, { findings: [], inputs })
  const followUp = step && landed[step.id].followUp
  // A follow-up keeps a step the waiting list may have moved past, so there the ask is shown only
  // when it is that step's.
  const item = waiting.next
  const about =
    !!item &&
    ('stepIds' in item
      ? item.stepIds.includes(step?.id ?? '')
      : 'stepId' in item && item.stepId === step?.id)
  const ask = followUp && !about ? undefined : item?.ask
  // A merged step is no longer `Next action`, so a second session's check still open on it is said.
  // In one row, or a delivery's unchecked steps would push the real questions out.
  const [unchecked, ...more] = record.steps.filter(
    (s) => landed[s.id].merged && results[s.id].open.some((c) => c.by === 'session')
  )
  const rest = more.length > 0 ? ` (+${more.length})` : ''
  return {
    ...(step
      ? {
          next: {
            id: record.id,
            step: step.id,
            title: clean(step.title),
            ...(followUp ? { pr: followUp } : {}),
            ...(ask ? { ask: clean(ask) } : {})
          }
        }
      : {}),
    questions: [
      ...waiting.items
        .filter((item) => item.kind === 'unblock' || item.kind === 'settle')
        .map((item) => clean(item.ask)),
      ...(unchecked ? [`${clean(unchecked.title)}: ${labels.checkOpen}${rest}`] : [])
    ].map((text) => ({ id: '', text, origin: `mission ${record.id}` })),
    surprises: surprises(log)
  }
}

// ---- Snapshots ----------------------------------------------------------------

/** Where this memory's branch snapshots live. */
function snapshotDir(memoryDir: string): string {
  const key = createHash('sha256').update(path.resolve(memoryDir)).digest('hex').slice(0, 12)
  return path.join(app.getPath('userData'), 'handoff-snapshots', key)
}

/** A stored snapshot as it is on disk; undefined when there is none for that branch. */
function storedSnapshot(memoryDir: string, branchKey: string): string | undefined {
  if (!/^(?:_|[0-9a-f]{12})$/.test(branchKey)) return undefined
  try {
    return readFileSync(path.join(snapshotDir(memoryDir), `${branchKey}.md`), 'utf8')
  } catch {
    return undefined
  }
}

/** A stored snapshot's page, and whether it says its Notes are this machine's. */
function parseSnapshot(stored: string): { page: string; notesLocal: boolean } {
  const notesLocal = stored.endsWith(NOTES_LOCAL)
  return {
    page: dropQuotesMark(notesLocal ? stored.slice(0, -NOTES_LOCAL.length) : stored),
    notesLocal
  }
}

/** The page of a branch's snapshot; undefined when this machine has none for that branch. */
export function readBranchSnapshot(memoryDir: string, branchKey: string): string | undefined {
  const stored = storedSnapshot(memoryDir, branchKey)
  return stored === undefined ? undefined : parseSnapshot(stored).page
}

/** Whether this machine holds any snapshot of a memory. */
export async function hasSnapshot(memoryDir: string): Promise<boolean> {
  return (await listPages(snapshotDir(memoryDir))).length > 0
}

/** The newest snapshot of a memory as it is on disk, of whatever branch. */
async function newestSnapshot(memoryDir: string): Promise<string | undefined> {
  const dir = snapshotDir(memoryDir)
  const stored = await Promise.all(
    (await listPages(dir)).map(async (name) => ({
      file: path.join(dir, name),
      at: (await fs.stat(path.join(dir, name))).mtimeMs
    }))
  )
  const newest = stored.sort((a, b) => b.at - a.at)[0]
  return newest ? ((await read(newest.file)) ?? undefined) : undefined
}

/**
 * Whether git says that this repository's handoff page, the legacy data dir's included, is in no
 * commit of any ref and not in the index, whatever the case of its name. A repository may have
 * brought the Notes of such a page with it. No answer in time, or an error, is a no.
 */
async function handoffPageNeverCommitted(memoryDir: string): Promise<boolean> {
  const until = Date.now() + NOTES_CHECK_MS
  const ask = async (args: string[]): Promise<string> =>
    (
      await runFile('git', ['--no-optional-locks', '-C', memoryDir, ...args], {
        // What is left of the time all the calls share; 0 would mean no limit.
        timeout: Math.max(1, until - Date.now()),
        windowsHide: true,
        maxBuffer: GIT_MAX_BUFFER
      })
    ).stdout.trim()
  try {
    const prefix = await ask(['rev-parse', '--show-prefix'])
    const legacy = prefix.replace(/\.harnu\/memory\/$/i, '.capy/memory/')
    const pages = [...new Set([prefix, legacy])].map((dir) => `:(top,icase,literal)${dir}hot.md`)
    const [indexed, committed] = await Promise.all([
      ask(['ls-files', '--', ...pages]),
      ask(['log', '--all', '--full-history', '-1', '--format=%H', '--', ...pages])
    ])
    return !indexed && !committed
  } catch {
    return false
  }
}

/**
 * Whether this memory is in central storage, a folder you picked outside the project: no clone or
 * pull of the project can have put a page there. Both paths are read through their links, and a
 * record that says central and names no folder resolves inside the project, so it is not one.
 */
async function isCentralMemory(loc: MemoryLocation): Promise<boolean> {
  if (loc.mode !== 'central') return false
  const real = (p: string): Promise<string> => fs.realpath(p).catch(() => path.resolve(p))
  const from = path.relative(await real(loc.checkout), await real(loc.memoryDir))
  return from.split(path.sep)[0] === '..' || path.isAbsolute(from)
}

/**
 * The page a session Harnu did not launch is given: the branch's snapshot, else the newest of the
 * repository, never `hot.md`. Its Notes are left out unless the snapshot says they are this
 * machine's. No git runs here: what a snapshot says was settled when it was written.
 */
export async function readLocalSnapshot(
  memoryDir: string,
  branch?: string
): Promise<string | undefined> {
  const stored =
    storedSnapshot(memoryDir, branchKeyOf(branch ?? '')) ?? (await newestSnapshot(memoryDir))
  if (stored === undefined) return undefined
  const { page, notesLocal } = parseSnapshot(stored)
  return notesLocal ? page : (replaceNotes(page, '') ?? page.split(NOTES_BEGIN)[0])
}

async function storeSnapshot(
  memoryDir: string,
  branchKey: string,
  page: string,
  now: number
): Promise<void> {
  const dir = snapshotDir(memoryDir)
  await fs.mkdir(dir, { recursive: true })
  const file = path.join(dir, `${branchKey}.md`)
  await atomicWriteFile(file, page, 0o600)
  // The write's own time orders the prune, so two writes in one filesystem tick stay ordered.
  await fs.utimes(file, now / 1000, now / 1000)
  const stored = await Promise.all(
    (await listPages(dir)).map(async (name) => ({
      file: path.join(dir, name),
      at: (await fs.stat(path.join(dir, name))).mtimeMs
    }))
  )
  stored.sort((a, b) => b.at - a.at)
  for (const old of stored.slice(SNAPSHOTS_KEPT)) await fs.rm(old.file, { force: true })
}

/**
 * Takes out of a memory's snapshots what they quote of sessions `kept` does not know (Forget). The
 * file keeps its time, which orders the snapshots. Rejects when one cannot be read or written.
 */
export async function forgetSnapshotQuotes(
  memoryDir: string,
  kept: (id8: string) => boolean
): Promise<void> {
  // A write under way would put its quote back.
  await pendingHandoffWrite(memoryDir)?.catch(() => undefined)
  const dir = snapshotDir(memoryDir)
  const names = await fs.readdir(dir).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return [] as string[]
    throw err
  })
  for (const name of names) {
    const file = path.join(dir, name)
    // What a write cut short left behind is a whole copy of a page.
    if (name.endsWith('.tmp')) await fs.rm(file, { force: true })
    if (!name.endsWith('.md')) continue
    const stored = await fs.readFile(file, 'utf8')
    const next = dropSessionQuotes(stored, kept)
    if (next === stored) continue
    const { atime, mtime } = await fs.stat(file)
    await atomicWriteFile(file, next, 0o600)
    await fs.utimes(file, atime, mtime)
  }
}

// ---- Last session -------------------------------------------------------------

/**
 * The digests of a memory, newest name first, each as its file under the memory directory:
 * `sessions/`, and `archive/`, where a weekly rollup moves the old ones.
 */
async function listDigestFiles(memoryDir: string): Promise<string[]> {
  const found = await Promise.all(
    ['sessions', 'archive'].map(async (dir) =>
      (await listPages(path.join(memoryDir, dir)))
        .filter(isDigestName)
        .map((name) => ({ name, file: `${dir}/${name}` }))
    )
  )
  return found
    .flat()
    .sort((a, b) => b.name.localeCompare(a.name))
    .map((d) => d.file)
}

/** What one digest page concluded; undefined when it holds no conclusion and no question. */
async function digestQuote(memoryDir: string, file: string): Promise<LastSession | undefined> {
  const content = (await read(path.join(memoryDir, file))) ?? ''
  return lastSessionFromDigest(content, file.replace(/\.md$/, ''))
}

/** The ending session's own page: its newest entry, else its newest one with a conclusion. */
async function ownQuote(memoryDir: string, file: string): Promise<LastSession | undefined> {
  const content = (await read(path.join(memoryDir, file))) ?? ''
  const page = file.replace(/\.md$/, '')
  return lastSessionFromDigest(content, page) ?? lastConclusionFromDigest(content, page)
}

/**
 * For an ending session that concluded nothing: what the newest digest of the same branch did, by
 * its day and then by when it was written, marked with its age. A page's branch is the one on its
 * newest entry, the entry that is quoted. `quotable` rules out a session whose words may not be
 * repeated.
 */
async function borrowedQuote(
  memoryDir: string,
  files: readonly string[],
  sameBranch: (stamp: string | undefined) => boolean,
  quotable: (sessionId: string | undefined) => Promise<boolean>
): Promise<LastSession | undefined> {
  const dated = await Promise.all(
    files.map(async (file) => ({
      file,
      day: path.basename(file).slice(0, 10),
      at: await fs.stat(path.join(memoryDir, file)).then(
        (s) => s.mtimeMs,
        () => 0
      )
    }))
  )
  dated.sort((a, b) => b.day.localeCompare(a.day) || b.at - a.at)
  for (const { file, at } of dated) {
    const content = (await read(path.join(memoryDir, file))) ?? ''
    const newest = content.slice(Math.max(0, content.lastIndexOf('\n> provenance:')))
    const stamp = parseProvenanceLine(newest)
    if (!sameBranch(stamp.branch)) continue
    const quote = await digestQuote(memoryDir, file)
    if (quote && (await quotable(stamp.sessionId))) {
      return { ...quote, at: new Date(at).toISOString() }
    }
  }
  return undefined
}

/** The newest digests the handoff reads, imported and marked ones left out. */
async function capturedDigests(memoryDir: string, files: readonly string[]): Promise<string[]> {
  const out: string[] = []
  for (const file of files) {
    if (out.length === DIGESTS_SCANNED) break
    const content = (await read(path.join(memoryDir, file))) ?? ''
    if (!isImportedDigest(content) && digestMark(content) === null) out.push(file)
  }
  return out
}

// ---- Flags for what an agent is given (memory chapter 6, S-9) ------------------

/** What a read gives the checks. Git slower than this is not waited for: a later read has it. */
const FLAGS_WAIT_MS = 150

/**
 * The flags a read hands on; none while the checks have no answer. `readable` is every page a
 * narrow caller may read: a flag that names an entry outside them is left out, and so is the count
 * of the flags behind the fifth, which could count such entries.
 */
export async function flagsForRead(
  memoryDir: string,
  checkout: string,
  { waitMs = FLAGS_WAIT_MS, readable }: { waitMs?: number; readable?: ReadonlySet<string> } = {}
): Promise<MemoryFlag[]> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<{ flags: MemoryFlag[]; ids: PageIds }>((resolve) => {
    timer = setTimeout(() => resolve({ flags: [], ids: new Map() }), Math.max(0, waitMs))
  })
  const { flags, ids } = await Promise.race([checkMemoryWithIds(memoryDir, checkout), late])
  clearTimeout(timer)
  if (!readable) return flags

  const known = new Set([...readable].flatMap((page) => ids.get(page) ?? []))
  return flags
    .filter((f) => readable.has(f.page) && (!f.other || known.has(f.other)))
    .map((f) => ({ ...f, detail: baseDetail(f.detail) }))
}

// ---- The write ----------------------------------------------------------------

const pending = new Map<string, Promise<void>>()

/** The handoff write now running for this memory, to wait for; undefined when none is. */
export function pendingHandoffWrite(memoryDir: string): Promise<void> | undefined {
  return pending.get(path.resolve(memoryDir))
}

/** Pages parsed before the event loop gets a turn: thousands in one pass would hold it. */
const PARSE_SLICE = 200

/**
 * The decisions of a memory, live or not: the typed pages of kind decision, then the entries of
 * `decisions.md`, since `rankDecisions` breaks a tie of dates for the later one. `retracted`
 * holds every retracted page, of any kind, since one of any kind may have replaced a decision.
 */
async function decisionsOf(
  memoryDir: string
): Promise<{ entries: DecisionEntry[]; retracted: Set<string> }> {
  const written = parseEntries((await read(path.join(memoryDir, 'decisions.md'))) ?? '')
  const entries: DecisionEntry[] = []
  const retracted = new Set<string>()
  const pages = await readTypedPages(memoryDir)
  for (let i = 0; i < pages.length; i += PARSE_SLICE) {
    await new Promise<void>((turn) => setImmediate(turn))
    for (const file of pages.slice(i, i + PARSE_SLICE)) {
      const decision = file.page.startsWith('pages/decision-')
      // Another kind matters only when it is retracted, so most are never parsed.
      if (!decision && !file.content.includes('\nretracted:')) continue
      for (const e of entriesOf(file)) {
        if (e.retracted) retracted.add(e.meta.id)
        if (decision) entries.push({ ...e, page: file.page })
      }
    }
  }
  return { entries: [...entries, ...written.map((e) => ({ ...e, page: 'decisions' }))], retracted }
}

type MemoryLocation = Awaited<ReturnType<typeof resolveMemoryLocation>>

async function derive(
  deps: HandoffDeps,
  loc: MemoryLocation,
  folder: string,
  sessionId: string,
  trailing: boolean
): Promise<void> {
  const { memoryDir } = loc
  const known = await deps.prs(folder).catch(() => null)
  const prsOf = (branch: string): PrEntry[] =>
    (known?.prs ?? []).filter((p) => p.branch === branch).sort((a, b) => b.number - a.number)
  const prOf = (branch: string): PrEntry | undefined =>
    branch ? (prsOf(branch).find((p) => p.state === 'OPEN') ?? prsOf(branch)[0]) : undefined

  const state = await gatherGit(folder, (b) => {
    const open = prOf(b)
    return open?.state === 'OPEN' ? open.base : undefined
  })
  const raw = state?.branch ?? ''
  const label = raw ? clean(raw) : ''

  const found = prOf(raw)
  const ci = { passing: 'green', failing: 'red', pending: 'running', unknown: 'unknown' } as const
  const pr: HandoffPr | undefined = found && {
    number: found.number,
    title: clean(found.title),
    state: found.state.toLowerCase() as HandoffPr['state'],
    ci: ci[found.ci],
    observedAt: new Date(known!.at).toISOString()
  }

  const cards = await inProgressCards(memoryDir)
  const card = raw ? cards.find((c) => c.branch === raw) : undefined
  const line = card && uncheckedLine(card.content)
  const { locale, labels } = handoffLabelsFor(deps.locale())
  const prs = known?.prs ?? []
  const mission = await missionView(folder, sessionId, raw, found?.number, prs, labels)

  const digests = await listDigestFiles(memoryDir)
  const own = digests.find((f) => f.endsWith(`-${shortSessionId(sessionId)}.md`))
  // On a detached HEAD, or under a masked label two branches share, nothing is borrowed.
  const sameBranch = (stamp: string | undefined): boolean =>
    state ? !!raw && !!stamp && !label.includes('[redacted:') && clean(stamp) === label : !stamp
  // A switch that cannot be read quotes nothing.
  const quotable = async (id: string | undefined): Promise<boolean> => {
    try {
      const at = (id ? await deps.folderOfSession?.(id) : undefined) ?? folder
      return (await sessionDigestSetting(at)).enabled
    } catch {
      return false
    }
  }
  const captured = await capturedDigests(memoryDir, digests)
  // A later session's model reads what `hot.md` quotes: never from a page kept local (S-5).
  const marked = !!own && digestMark((await read(path.join(memoryDir, own))) ?? '') !== null
  const lastSession =
    (own && !marked && (await quotable(sessionId)) ? await ownQuote(memoryDir, own) : undefined) ??
    (await borrowedQuote(
      memoryDir,
      captured.filter((f) => f !== own),
      sameBranch,
      quotable
    ))

  const inFlight: HandoffInput['inFlight'] = cards
    .filter((c) => c.branch !== raw)
    .map((c) => {
      const number = prOf(c.branch)?.number
      return {
        branch: clean(c.branch),
        card: clean(c.id),
        title: clean(c.title),
        ...(number !== undefined ? { pr: number } : {})
      }
    })
  const listed = new Set(inFlight.map((r) => r.branch))
  for (const file of captured) {
    const content = (await read(path.join(memoryDir, file))) ?? ''
    const stamp = parseProvenanceLine(content).branch
    if (!stamp || isRecoveredDigest(content)) continue
    const branch = clean(stamp)
    // Two branches can be masked to one label, so a masked label never merges two rows.
    const masked = branch.includes('[redacted:')
    if (masked ? file === own : branch === label || listed.has(branch)) continue
    listed.add(branch)
    const number = masked ? undefined : prOf(branch)?.number
    inFlight.push({ branch, card: '', title: '', ...(number !== undefined ? { pr: number } : {}) })
  }

  const memory = await decisionsOf(memoryDir)
  const decisions = rankDecisions(
    memory.entries,
    memory.retracted,
    { paths: state?.files.map((f) => f.path) ?? [], topics: branchWords(label) },
    localDate(deps.now())
  )

  const next = pickNext(
    {
      mission: mission.next,
      ...(card && line ? { card: { slug: clean(card.id), line: clean(line) } } : {}),
      pr,
      uncommitted: state?.uncommitted ?? 0,
      lastSession
    },
    labels
  )
  const questions = [...mission.questions, ...(await specQuestions(folder, card))]
  const now = deps.now()
  const input: HandoffInput = {
    now: new Date(now).toISOString(),
    sessionId,
    locale,
    labels,
    ...(state && raw
      ? {
          branch: {
            name: label,
            // On the default branch the base is the branch itself and says nothing.
            base: state.base === raw ? '' : clean(state.base),
            ahead: state.ahead,
            uncommitted: state.uncommitted,
            ...(state.lastCommit ? { lastCommit: state.lastCommit } : {})
          }
        }
      : {}),
    ...(pr ? { pr } : {}),
    files: state?.files ?? [],
    ...(state?.filesNote ? { filesNote: state.filesNote } : {}),
    next,
    lastSession,
    questions,
    failed: [...mission.surprises, ...(state?.reverts ?? [])],
    decisions: decisions.map((d) => ({ ...d, text: clean(d.text) })),
    inFlight,
    notes: ''
  }

  const stamp: Omit<Provenance, 'at'> = {
    author: 'harnu',
    ...(label ? { branch: label } : {}),
    sessionId
  }
  const page = (notes: string, at: string): string =>
    `${deriveHandoff({ ...input, now: at, notes })}\n${renderProvenance({ ...stamp, at: formatMemoryDate(Date.parse(at)) })}\n`

  const written = await writeHandoffPage({
    memoryDir,
    now,
    ...(loc.mode === 'central' ? { backlink: { sourcePath: loc.checkout } } : {}),
    build: (existing) => {
      const typed = existing !== null && isTypedHandoff(existing)
      // A page from before the handoff starts with empty Notes.
      const notes = typed ? handoffNotes(existing) : ''
      const generated = typed ? handoffGenerated(existing) : null
      // "Would not change": the same page as the one on disk, derived at its own time.
      if (trailing && generated && page(notes, generated) === existing) return null
      return page(notes, input.now)
    }
  })
  if (written === null) return
  deps.log(
    `[memory:handoff] hot.md derived — ${label || '_'} (session ${shortSessionId(sessionId)})`
  )
  // Asked after the page was read, so a page pulled in while this ran is not taken for your own.
  const notesLocal =
    handoffNotes(written) !== '' &&
    ((await isCentralMemory(loc)) || (await handoffPageNeverCommitted(memoryDir)))
  await storeSnapshot(
    memoryDir,
    branchKeyOf(raw),
    `${written}${quotesMark(lastSession)}${notesLocal ? NOTES_LOCAL : ''}`,
    now
  )
}

/**
 * A writer of the typed handoff. Writes to one memory run one at a time, in the order asked, and
 * a failed one is logged, never thrown: the caller is a hook edge.
 */
export function createHandoffWriter(deps: HandoffDeps): HandoffWriter {
  return async (folder, sessionId, opts = {}) => {
    // A closed memory is written nothing; the operator is told once, by the notice.
    const locate = (): Promise<MemoryLocation | null> =>
      resolveMemoryLocation(folder).catch((err: unknown) => {
        if (err instanceof MemoryNotFollowedError) return null
        throw err
      })
    const loc = await locate()
    if (!loc) return
    const key = path.resolve(loc.memoryDir)
    const previous = pending.get(key)
    const settled = opts.after?.then(
      () => undefined,
      () => undefined
    )
    const write: Promise<void> = (async () => {
      await previous
      await settled
      // The wait can be long: the memory is asked again before it is written.
      if (!(await locate())) return
      await derive(deps, loc, folder, sessionId, opts.trailing === true)
    })()
      .catch((err) => console.error('[memory:handoff] write failed', err))
      .finally(() => {
        if (pending.get(key) === write) pending.delete(key)
      })
    pending.set(key, write)
    await write
  }
}
