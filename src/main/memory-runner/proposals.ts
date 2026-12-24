/**
 * Memory U3 S-5 — the proposal log, `<memory>/proposals/<YYYY-MM>.jsonl`, and what the operator
 * does with a proposal. The log is append-only, one line per state change, and is not a page
 * directory: no search or read of the memory returns a line of it. A proposal's text is in its
 * `proposed` and `parked` lines only; a `refused` line carries a code and never the text.
 *
 * A page and its log line are separate writes, so each path has an order a restart can finish (K7):
 *  - runner: every `proposed` line of a reply, then per proposal the page, the mark on what it
 *    replaces and the `applied` line. A proposal left at `proposed` is settled from its line, with
 *    no second call ({@link unsettled}).
 *  - accept: the page, the mark, the `accepted` line. A `parked` proposal whose page exists is
 *    finished by {@link reconcile}.
 *  - revert: `retracted:` on the page, the `reverted` line. {@link reconcile} logs one that has
 *    only the first.
 */

import { constants, promises as fs } from 'node:fs'
import path from 'node:path'
import type { MemoryAuthor } from '../mcp/memory-core'
import { retractedIds, normalizeWatch } from '../mcp/memory-entries'
import { parseTypedPage, type TypedPage, type TypedPageKind } from '../mcp/memory-pages-core'
import {
  appendMemoryEntry,
  findMemoryEntry,
  finishSupersede,
  readTypedPages,
  retractTypedPage,
  withPageFileLock,
  type AppendResult
} from '../mcp/memory-store'
import {
  bodyHash,
  evidenceLinks,
  matchSupersede,
  normalizedTitle,
  stripHidden,
  type LiveTarget,
  type ParkReason,
  type Refusal,
  type ValidProposal
} from './core'
import { readLiveTargets } from './stage'

export type ProposalState =
  'proposed' | 'applied' | 'parked' | 'refused' | 'accepted' | 'rejected' | 'edited' | 'reverted'

/** The states in which a proposal has a page the operator can still take back. */
const WRITTEN: readonly ProposalState[] = ['applied', 'accepted', 'edited']

export interface ProposalLine {
  id: string
  at: string
  actor: 'runner' | 'operator'
  state: ProposalState
  /** The digest it came from, `sessions/<name>`. */
  digest?: string
  /** The spans it cites in that digest's staged input. */
  spans?: string[]
  // ---- the text, on `proposed` and `parked` lines only
  kind?: TypedPageKind
  title?: string
  body?: string
  watches?: string[]
  supersedes?: string
  taint?: 'tool-output'
  /** The digest's date: the page's `valid_from`. */
  date?: string
  sessionId?: string
  /** Why it parked. */
  reason?: ParkReason
  /** Why it was refused. */
  code?: Refusal | 'PROPOSAL_LIMIT' | 'DUPLICATE' | 'WRITE_FAILED' | 'TICK_FAILED'
  /** The page it was written as. */
  page?: string
  /** The entry an accept retired, or null when it retired none. */
  replaced?: string | null
}

export type NewLine = Omit<ProposalLine, 'at'>

export interface Proposal {
  id: string
  state: ProposalState
  /** Its `proposed` line: what the model said, after validation. */
  content: ProposalLine
  reason?: ParkReason
  page?: string
  /** Where its last state change sits in the log: a later one is higher. */
  order: number
  /** Another row of the log has this id too: nothing is done with either. */
  shared?: boolean
}

// ---- the log ------------------------------------------------------------------

const logDir = (memoryDir: string): string => path.join(memoryDir, 'proposals')
const monthOf = (at: string): string => at.slice(0, 7)

const listeners = new Set<() => void>()

/** Told after every change of the log. */
export function onProposalsChanged(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

/** One thing at a time on a repository's log, so that no state change is logged twice. */
export const locked = <T>(memoryDir: string, work: () => Promise<T>): Promise<T> =>
  withPageFileLock(logDir(memoryDir), work)

/** Whether the file ends in the middle of a line: a write a crash cut. */
async function isCut(file: string): Promise<boolean> {
  const handle = await fs.open(file, 'r').catch(() => null)
  if (!handle) return false
  try {
    const { size } = await handle.stat()
    if (size === 0) return false
    const { buffer } = await handle.read(Buffer.alloc(1), 0, 1, size - 1)
    return buffer[0] !== 0x0a
  } finally {
    await handle.close()
  }
}

/**
 * The month a line written now goes to: never one older than the newest the log has, so that a
 * clock set back cannot put a change of a row before the row itself.
 */
async function monthFor(memoryDir: string, at: string): Promise<string> {
  const names = await fs.readdir(logDir(memoryDir)).catch((): string[] => [])
  const months = names.filter((n) => /^\d{4}-\d{2}\.jsonl$/.test(n)).map((n) => n.slice(0, 7))
  return [monthOf(at), ...months].sort().at(-1)!
}

/** Appends one line per change, in one write. */
export async function appendLines(memoryDir: string, lines: NewLine[]): Promise<void> {
  if (lines.length === 0) return
  const at = new Date().toISOString()
  const file = path.join(logDir(memoryDir), `${await monthFor(memoryDir, at)}.jsonl`)
  await fs.mkdir(logDir(memoryDir), { recursive: true })
  const text = lines.map(({ id, ...rest }) => JSON.stringify({ id, at, ...rest }) + '\n').join('')
  await fs.appendFile(file, (await isCut(file)) ? `\n${text}` : text)
  for (const listener of listeners) listener()
}

/** A part of the log that cannot be read: nothing is decided from what is left of it. */
class LogUnreadable extends Error {
  constructor(readonly file: string) {
    super(`${file} cannot be read`)
  }
}

/**
 * The part of the log that cannot be read or written, as `proposals/…`, or null. While there is
 * one, no model is called and no proposal is shown or answered.
 */
export async function logProblem(memoryDir: string): Promise<string | null> {
  try {
    await readLines(memoryDir)
  } catch (err) {
    if (err instanceof LogUnreadable) return err.file
    throw err
  }
  // A month that reads and cannot be written would take a page and lose its line.
  const month = await monthFor(memoryDir, new Date().toISOString())
  for (const file of [`proposals/${month}.jsonl`, 'proposals']) {
    try {
      await fs.access(path.join(memoryDir, file), constants.W_OK)
      return null
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return file
    }
  }
  return null
}

/**
 * A month is parsed once, and again only when its file changes on disk. The log grows for years
 * and every count reads it; the copy is keyed by the file's stat, so the log stays the only truth.
 */
const months = new Map<string, { key: string; lines: ProposalLine[] }>()

async function monthLines(file: string): Promise<ProposalLine[]> {
  // Taken before the read: a change in between is seen by the next one.
  const at = await fs.stat(file)
  const key = `${at.ino}:${at.size}:${at.mtimeMs}:${at.ctimeMs}`
  const held = months.get(file)
  if (held?.key === key) return held.lines
  const lines: ProposalLine[] = []
  for (const line of (await fs.readFile(file, 'utf8')).split('\n')) {
    try {
      const read = JSON.parse(line) as ProposalLine
      if (typeof read?.id === 'string' && typeof read.state === 'string') lines.push(read)
    } catch {
      // A blank or a cut line says nothing.
    }
  }
  months.set(file, { key, lines })
  return lines
}

async function readLines(memoryDir: string): Promise<ProposalLine[]> {
  const dir = logDir(memoryDir)
  const names = await fs.readdir(dir).catch((err: NodeJS.ErrnoException): string[] => {
    if (err.code === 'ENOENT') return []
    throw new LogUnreadable('proposals')
  })
  const out: ProposalLine[] = []
  for (const name of names.filter((n) => n.endsWith('.jsonl')).sort()) {
    const lines = await monthLines(path.join(dir, name)).catch(() => {
      throw new LogUnreadable(`proposals/${name}`)
    })
    for (const line of lines) out.push(line)
  }
  return out
}

/**
 * The ids two rows of the log have. Every line of a row carries its digest, and only one is
 * `proposed`, so another digest or a second `proposed` is another row under the same id.
 */
function sharedIds(lines: ProposalLine[]): Set<string> {
  const first = new Map<string, string | undefined>()
  const proposed = new Set<string>()
  const shared = new Set<string>()
  for (const line of lines) {
    if (!first.has(line.id)) first.set(line.id, line.digest)
    else if (line.digest !== first.get(line.id)) shared.add(line.id)
    if (line.state !== 'proposed') continue
    if (proposed.has(line.id)) shared.add(line.id)
    proposed.add(line.id)
  }
  return shared
}

/** The log folded: each proposal that got as far as `proposed`, at its last state. */
function fold(lines: ProposalLine[]): Map<string, Proposal> {
  const out = new Map<string, Proposal>()
  const shared = sharedIds(lines)
  lines.forEach((line, order) => {
    if (line.state === 'proposed') {
      const mark = shared.has(line.id) ? { shared: true } : {}
      out.set(line.id, { id: line.id, state: 'proposed', content: line, order, ...mark })
      return
    }
    const known = out.get(line.id)
    // Another row's line says nothing about this one.
    if (!known || line.digest !== known.content.digest) return
    known.state = line.state
    known.order = order
    if (line.reason) known.reason = line.reason
    if (line.page) known.page = line.page
  })
  return out
}

const readProposals = async (memoryDir: string): Promise<Map<string, Proposal>> =>
  fold(await readLines(memoryDir))

/** What a restart, or a switch flipped in the middle of a tick, left to settle: oldest first. */
export async function unsettled(memoryDir: string): Promise<Proposal[]> {
  const all = [...(await readProposals(memoryDir)).values()]
  return all.filter((p) => p.state === 'proposed' && !p.shared)
}

/** The highest number an id of `day` has in the log; 0 when none. */
export async function highestId(memoryDir: string, day: string): Promise<number> {
  const prefix = `p-${day}-`
  let high = 0
  for (const { id } of await readLines(memoryDir)) {
    if (id.startsWith(prefix)) high = Math.max(high, Number(id.slice(prefix.length)) || 0)
  }
  return high
}

/**
 * Whether a proposal says what the operator rejected or reverted: the same kind, and the title
 * test {@link matchSupersede} uses, on the title proposed and on the one its page had. A later
 * accept of that title lets it through again.
 */
export async function takenBack(memoryDir: string): Promise<(p: ValidProposal) => boolean> {
  const rows = [...(await readProposals(memoryDir)).values()].sort((a, b) => a.order - b.order)
  const titles = rows.some((p) => p.state === 'reverted')
    ? (await typedPages(memoryDir)).of
    : new Map<string, Page>()
  const gone = new Set<string>()
  const key = (kind: string, title: string): string => `${kind}\n${normalizedTitle(title)}`
  for (const p of rows) {
    const said = [p.content.title!, titles.get(p.id)?.parsed.fields.title]
      .filter((t): t is string => !!t && normalizedTitle(t) !== '')
      .map((t) => key(p.content.kind!, t))
    if (p.state === 'rejected' || p.state === 'reverted') said.forEach((k) => gone.add(k))
    else if (WRITTEN.includes(p.state)) said.forEach((k) => gone.delete(k))
  }
  return (p) => gone.has(key(p.kind, p.title))
}

/** The state a row is in now, or undefined when the log has no such row. */
export const stateOf = async (memoryDir: string, id: string): Promise<ProposalState | undefined> =>
  (await readProposals(memoryDir)).get(id)?.state

/** The pages already written from these digests: a reply is not judged against its own pages. */
export async function pagesFrom(memoryDir: string, digests: Set<string>): Promise<Set<string>> {
  const lines = await readLines(memoryDir)
  return new Set(
    lines.flatMap((l) => (l.page && l.digest && digests.has(l.digest) ? [l.page] : []))
  )
}

/** The digests the log already holds proposals of: none of them is put to the model again. */
export async function loggedDigests(memoryDir: string): Promise<Set<string>> {
  const lines = await readLines(memoryDir)
  return new Set(lines.flatMap((l) => (l.digest ? [l.digest] : [])))
}

// ---- a proposal as a page -------------------------------------------------------

export const asProposal = (line: ProposalLine): ValidProposal => ({
  kind: line.kind!,
  title: line.title!,
  body: line.body!,
  evidence: line.spans ?? [],
  ...(line.watches ? { watches: line.watches } : {}),
  ...(line.supersedes ? { supersedes: line.supersedes } : {}),
  ...(line.taint ? { taint: line.taint } : {})
})

const targetOf = (match: ReturnType<typeof matchSupersede>): LiveTarget | null =>
  match && 'target' in match ? match.target : null
const isWeak = (match: ReturnType<typeof matchSupersede>): boolean =>
  !!match && 'target' in match && match.weak === true

/** Writes a proposal as a typed page. */
export function writePage(
  memoryDir: string,
  p: Proposal,
  as: { author: MemoryAuthor; title?: string; body?: string; supersedes?: string; now: number }
): Promise<AppendResult> {
  const line = p.content
  return appendMemoryEntry({
    memoryDir,
    page: `pages/${line.kind}-page`,
    entry: as.body ?? line.body!,
    title: as.title ?? line.title!,
    author: as.author,
    sessionId: line.sessionId,
    now: as.now,
    watches: line.watches,
    supersedes: as.supersedes,
    evidence: evidenceLinks(asProposal(line), line.digest!),
    validFrom: line.date,
    proposal: p.id,
    taint: line.taint
  })
}

interface Page {
  name: string
  parsed: TypedPage
}

/** Pages parsed before the event loop gets a turn: thousands in one pass would hold it. */
const PARSE_SLICE = 200

interface Pages {
  all: Page[]
  /** The id of a proposal → the page it was written as. */
  of: Map<string, Page>
  retracted: Set<string>
}

async function typedPages(memoryDir: string): Promise<Pages> {
  const files = await readTypedPages(memoryDir)
  const all: Page[] = []
  const retracted = new Set<string>()
  for (let i = 0; i < files.length; i += PARSE_SLICE) {
    await new Promise<void>((turn) => setImmediate(turn))
    const slice = files.slice(i, i + PARSE_SLICE)
    for (const f of slice) {
      const parsed = parseTypedPage(f.content)
      if (parsed) all.push({ name: f.page, parsed })
    }
    for (const id of retractedIds(slice)) retracted.add(id)
  }
  const of = new Map(
    all.flatMap((p) => (p.parsed.fields.proposal ? [[p.parsed.fields.proposal, p] as const] : []))
  )
  return { all, of, retracted }
}

/** The id of a proposal → the page it was written as, live or not. */
export async function pagesByProposal(memoryDir: string): Promise<Map<string, string>> {
  const { of } = await typedPages(memoryDir)
  return new Map([...of].map(([id, page]) => [id, page.name]))
}

/** A page's own text, without the stamp Harnu put under it. */
const textOf = (body: string): string =>
  body
    .split('\n')
    .filter((line) => !line.startsWith('> provenance:'))
    .join('\n')
    .trim()

// ---- finishing what a restart cut -----------------------------------------------

/**
 * Logs what reached a page and never reached the log, and finishes the mark it left out. Needs no
 * runner, so it also holds with consolidation off, held or over budget. Returns the pages it read
 * when it changed nothing, so the caller does not read them all again.
 */
async function reconcile(memoryDir: string): Promise<Pages | undefined> {
  const known = [...(await readProposals(memoryDir)).values()].filter(
    (p) =>
      !p.shared && (p.state === 'proposed' || p.state === 'parked' || WRITTEN.includes(p.state))
  )
  if (known.length === 0) return
  const read = await typedPages(memoryDir)
  let changed = false
  for (const p of known) {
    const page = read.of.get(p.id)
    if (!page) continue
    const { fields } = page.parsed
    const about = {
      id: p.id,
      actor: 'operator' as const,
      digest: p.content.digest,
      page: page.name
    }
    if (p.state === 'proposed') {
      // Only the runner writes a page for a row in this state.
      changed = true
      if (fields.supersedes) await finishSupersede(memoryDir, fields.supersedes, fields.id)
      await appendLines(memoryDir, [
        { ...about, actor: 'runner', state: 'applied', spans: p.content.spans }
      ])
    } else if (p.state === 'parked') {
      changed = true
      if (fields.supersedes) await finishSupersede(memoryDir, fields.supersedes, fields.id)
      const same =
        fields.title === p.content.title && bodyHash(page.parsed.body) === bodyHash(p.content.body!)
      await appendLines(memoryDir, [
        {
          ...about,
          state: same ? 'accepted' : 'edited',
          spans: p.content.spans,
          replaced: fields.supersedes ?? null
        }
      ])
    } else if (fields.retracted) {
      changed = true
      await appendLines(memoryDir, [{ ...about, state: 'reverted' }])
    }
  }
  return changed ? undefined : read
}

// ---- what the lane shows ----------------------------------------------------------

/**
 * The live pages of one lane read, found by what a proposal can match them on, so that a long
 * queue is not compared with every page for every row. `matchSupersede` answers the same.
 */
export function liveIndex(live: LiveTarget[]): (p: ValidProposal) => LiveTarget[] {
  const by = new Map<string, LiveTarget[]>()
  const add = (key: string, t: LiveTarget): void => {
    const held = by.get(key)
    if (held) held.push(t)
    else by.set(key, [t])
  }
  for (const t of live) {
    add(`${t.kind} id ${t.id}`, t)
    add(`${t.kind} title ${normalizedTitle(t.title)}`, t)
    for (const w of t.watches) add(`${t.kind} watch ${normalizeWatch(w)}`, t)
  }
  return (p) => {
    const keys = [
      `${p.kind} id ${p.supersedes}`,
      `${p.kind} title ${normalizedTitle(p.title)}`,
      ...(p.watches ?? []).map((w) => `${p.kind} watch ${normalizeWatch(w)}`)
    ]
    return [...new Set(keys.flatMap((key) => by.get(key) ?? []))]
  }
}

/** A target's title and text, as far as an accept compares them. */
const seenAs = (t: LiveTarget): string => `${t.bodyHash}\n${t.title}`

/** Applied proposals the lane lists (the spec's last 50). */
export const APPLIED_MAX = 50

export interface LaneRow {
  id: string
  title: string
  body: string
  kind: TypedPageKind
  /** The source digest, `sessions/<name>`. */
  digest: string
  digestMissing: boolean
  spans: string[]
  /** Parked only: a live page has this title and text already. */
  duplicate: boolean
  reason?: ParkReason
  /**
   * `entry`: it is a line of `decisions.md`, not a page. `seen` (parked only) is its title and
   * text as this row shows them, which an accept sends back.
   */
  replaces: { id: string; title: string; entry: boolean; seen?: string } | null
  /** Parked only: too little says `replaces` is the page it replaces, so both can be kept. */
  weak: boolean
  /** Applied only: the live page that replaced it, which takes the revert away. */
  replacedBy: { title: string } | null
  page?: string
}

export interface Lane {
  parked: LaneRow[]
  applied: LaneRow[]
  /** The part of the log that cannot be read or written; both lists are empty then. */
  unreadable?: string
}

/**
 * The files a digest's name stands for, archived copies first; empty when gone. A weekly rollup
 * may have moved it to `archive/`, under a `-2` name where the first one was taken, and no name
 * says which copy a proposal cited.
 */
export async function digestPagesOf(memoryDir: string, digest: string): Promise<string[]> {
  const name = digest.slice(digest.indexOf('/') + 1)
  const isFile = async (page: string): Promise<boolean> =>
    (await fs.lstat(path.join(memoryDir, `${page}.md`)).catch(() => null))?.isFile() === true
  const out: string[] = []
  if (await isFile(`archive/${name}`)) {
    out.push(`archive/${name}`)
    for (let n = 2; await isFile(`archive/${name}-${n}`); n++) out.push(`archive/${name}-${n}`)
  }
  if (await isFile(`sessions/${name}`)) out.push(`sessions/${name}`)
  return out
}

/** The revertible ones, newest first: written, their page still there and standing. */
function written(
  proposals: Iterable<Proposal>,
  of: Map<string, Page>
): { p: Proposal; page: Page }[] {
  return [...proposals]
    .filter((p) => WRITTEN.includes(p.state))
    .sort((a, b) => b.order - a.order)
    .flatMap((p) => {
      const page = of.get(p.id)
      return page && !page.parsed.fields.retracted ? [{ p, page }] : []
    })
    .slice(0, APPLIED_MAX)
}

export function listLane(memoryDir: string): Promise<Lane> {
  return locked(memoryDir, async () => {
    const unreadable = await logProblem(memoryDir)
    if (unreadable) return { parked: [], applied: [], unreadable }
    const read = await reconcile(memoryDir)
    const proposals = await readProposals(memoryDir)
    const pages = read ?? (await typedPages(memoryDir))
    const candidates = liveIndex(await readLiveTargets(memoryDir))
    const named = async (id: string): Promise<{ title: string; entry: boolean }> => {
      const found = await findMemoryEntry(memoryDir, id)
      return { title: found?.title ?? id, entry: found?.page === 'decisions' }
    }
    const about = async (
      p: Proposal
    ): Promise<Pick<LaneRow, 'id' | 'digest' | 'digestMissing' | 'spans'>> => ({
      id: p.id,
      digest: p.content.digest!,
      digestMissing: (await digestPagesOf(memoryDir, p.content.digest!)).length === 0,
      spans: p.content.spans ?? []
    })

    const parked: LaneRow[] = []
    for (const p of [...proposals.values()].filter((x) => x.state === 'parked')) {
      const proposal = asProposal(p.content)
      const match = matchSupersede(proposal, candidates(proposal))
      const target = targetOf(match)
      parked.push({
        ...(await about(p)),
        title: p.content.title!,
        body: p.content.body!,
        kind: p.content.kind!,
        duplicate: match !== null && 'duplicate' in match,
        reason: p.reason,
        replaces: target
          ? {
              id: target.id,
              title: target.title,
              entry: target.page === 'decisions',
              seen: seenAs(target)
            }
          : null,
        weak: isWeak(match),
        replacedBy: null
      })
    }

    const applied: LaneRow[] = []
    for (const { p, page } of written(proposals.values(), pages.of)) {
      const { fields, body } = page.parsed
      const successor = fields.superseded_by
      applied.push({
        ...(await about(p)),
        title: fields.title,
        body: textOf(body),
        kind: fields.kind,
        duplicate: false,
        weak: false,
        replaces: fields.supersedes
          ? { id: fields.supersedes, ...(await named(fields.supersedes)) }
          : null,
        replacedBy:
          successor && !pages.retracted.has(successor)
            ? { title: (await named(successor)).title }
            : null,
        page: page.name
      })
    }
    return { parked, applied }
  })
}

/** What waits for the operator (`since`: the oldest of it), and what they can still take back. */
export function laneCounts(
  memoryDir: string
): Promise<{ waiting: number; applied: number; since: number; unreadable: string | null }> {
  return locked(memoryDir, async () => {
    const none = { waiting: 0, applied: 0, since: 0, unreadable: null }
    const unreadable = await logProblem(memoryDir)
    if (unreadable) return { ...none, unreadable }
    const read = await reconcile(memoryDir)
    const proposals = [...(await readProposals(memoryDir)).values()]
    if (proposals.length === 0) return none
    const { of } = read ?? (await typedPages(memoryDir))
    const parked = proposals.filter((p) => p.state === 'parked')
    return {
      unreadable: null,
      waiting: parked.length,
      applied: written(proposals, of).length,
      since: parked.length ? Math.min(...parked.map((p) => Date.parse(p.content.at))) : 0
    }
  })
}

// ---- what the operator does ---------------------------------------------------------

export type ActionCode =
  /** Answered, taken back or gone already. */
  | 'GONE'
  /** What it would replace is not what the row showed. */
  | 'CHANGED'
  /** The page or entry it would retire has other text than the row showed. */
  | 'OLD_CHANGED'
  | 'DUPLICATE'
  /** A newer page replaced it: revert that one first. */
  | 'REPLACED'
  /** Two rows of the log have this id: which one was meant cannot be told. */
  | 'SHARED_ID'
  /** The text is empty, too long or holds a secret. */
  | 'BAD_ENTRY'
  | 'FAILED'

/** `file`: what could not be written, relative to the memory. */
export type ActionResult = { ok: true } | { ok: false; code: ActionCode; file?: string }

const no = (code: ActionCode, file?: string): ActionResult => ({
  ok: false,
  code,
  ...(file ? { file } : {})
})
const done: ActionResult = { ok: true }

/** One operator action on a repository's log, after finishing what an earlier one left. */
function act(memoryDir: string, work: () => Promise<ActionResult>): Promise<ActionResult> {
  return locked(memoryDir, async () => {
    try {
      // No page is written that the log could not then say.
      if (await logProblem(memoryDir)) return no('FAILED')
      await reconcile(memoryDir)
      return await work()
    } catch (err) {
      console.warn('[memory-runner] proposal action failed:', (err as Error).message)
      return no('FAILED')
    }
  })
}

export interface Accept {
  id: string
  /** What the row said it replaces: an id, or null. */
  replaces: string | null
  /** The row's `replaces.seen`: nothing is retired whose title or text is no longer that. */
  seen?: string
  edit?: { title: string; body: string }
  /** A weak match only: write the page beside the one it matched. */
  keepBoth?: boolean
}

export function acceptProposal(memoryDir: string, a: Accept): Promise<ActionResult> {
  return act(memoryDir, async () => {
    const p = (await readProposals(memoryDir)).get(a.id)
    if (p?.shared) return no('SHARED_ID')
    if (p?.state !== 'parked') return no('GONE')
    const live = await readLiveTargets(memoryDir)
    const proposal = asProposal(p.content)
    const match = matchSupersede(proposal, live)
    const target = targetOf(match)
    if ((target?.id ?? null) !== a.replaces) return no('CHANGED')
    // Keep both is the way out of a weak match, and of no other.
    if (a.keepBoth && !isWeak(match)) return no('CHANGED')

    if (target && !a.keepBoth && a.seen !== seenAs(target)) return no('OLD_CHANGED')

    const title = a.edit ? stripHidden(a.edit.title).trim() : proposal.title
    const body = a.edit ? stripHidden(a.edit.body).trim() : proposal.body
    const twin = matchSupersede({ ...proposal, title, body }, live)
    if (twin && 'duplicate' in twin) return no('DUPLICATE')

    const supersedes = a.keepBoth ? undefined : target?.id
    const written = await writePage(memoryDir, p, {
      author: 'human',
      title,
      body,
      supersedes,
      now: Date.now()
    }).catch(() => null)
    if (!written) return no('FAILED', 'pages/')
    if (!written.ok) {
      if (written.error === 'SUPERSEDES_NOT_FOUND') return no('CHANGED')
      return written.error === 'BAD_ENTRY' ? no('BAD_ENTRY') : no('FAILED', 'pages/')
    }
    await appendLines(memoryDir, [
      {
        id: p.id,
        actor: 'operator',
        state: a.edit ? 'edited' : 'accepted',
        digest: p.content.digest,
        spans: p.content.spans,
        page: written.page,
        replaced: supersedes ?? null
      }
    ])
    return done
  })
}

export function rejectProposal(memoryDir: string, id: string): Promise<ActionResult> {
  return act(memoryDir, async () => {
    const p = (await readProposals(memoryDir)).get(id)
    if (p?.shared) return no('SHARED_ID')
    if (p?.state !== 'parked') return no('GONE')
    await appendLines(memoryDir, [
      { id, actor: 'operator', state: 'rejected', digest: p.content.digest, spans: p.content.spans }
    ])
    return done
  })
}

/** Takes an applied proposal back: its page is retracted, and no file is removed. */
export function revertProposal(memoryDir: string, id: string): Promise<ActionResult> {
  return act(memoryDir, async () => {
    const p = (await readProposals(memoryDir)).get(id)
    if (p?.shared) return no('SHARED_ID')
    if (!p || !WRITTEN.includes(p.state)) return no('GONE')
    const pages = await typedPages(memoryDir)
    const page = pages.of.get(id)
    if (!page || page.parsed.fields.retracted) return no('GONE')
    // K2: only the live end of a chain, or recall would answer one question twice.
    const successor = page.parsed.fields.superseded_by
    if (successor && !pages.retracted.has(successor)) return no('REPLACED')
    const retracted = await retractTypedPage(memoryDir, page.name, Date.now()).catch(() => false)
    if (!retracted) return no('FAILED', `${page.name}.md`)
    await appendLines(memoryDir, [
      {
        id,
        actor: 'operator',
        state: 'reverted',
        digest: p.content.digest,
        spans: p.content.spans,
        page: page.name
      }
    ])
    return done
  })
}
