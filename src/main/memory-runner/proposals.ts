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
import { retractedIds } from '../mcp/memory-entries'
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
const locked = <T>(memoryDir: string, work: () => Promise<T>): Promise<T> =>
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

/** Appends one line per change, in one write. */
export async function appendLines(memoryDir: string, lines: NewLine[]): Promise<void> {
  if (lines.length === 0) return
  const at = new Date().toISOString()
  const file = path.join(logDir(memoryDir), `${monthOf(at)}.jsonl`)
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
  for (const file of [`proposals/${monthOf(new Date().toISOString())}.jsonl`, 'proposals']) {
    try {
      await fs.access(path.join(memoryDir, file), constants.W_OK)
      return null
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return file
    }
  }
  return null
}

async function readLines(memoryDir: string): Promise<ProposalLine[]> {
  const dir = logDir(memoryDir)
  const names = await fs.readdir(dir).catch((err: NodeJS.ErrnoException): string[] => {
    if (err.code === 'ENOENT') return []
    throw new LogUnreadable('proposals')
  })
  const out: ProposalLine[] = []
  for (const name of names.filter((n) => n.endsWith('.jsonl')).sort()) {
    const text = await fs.readFile(path.join(dir, name), 'utf8').catch(() => {
      throw new LogUnreadable(`proposals/${name}`)
    })
    for (const line of text.split('\n')) {
      try {
        const read = JSON.parse(line) as ProposalLine
        if (typeof read?.id === 'string' && typeof read.state === 'string') out.push(read)
      } catch {
        // A blank or a cut line says nothing.
      }
    }
  }
  return out
}

/** The log folded: each proposal that got as far as `proposed`, at its last state. */
function fold(lines: ProposalLine[]): Map<string, Proposal> {
  const out = new Map<string, Proposal>()
  lines.forEach((line, order) => {
    if (line.state === 'proposed') {
      out.set(line.id, { id: line.id, state: 'proposed', content: line, order })
      return
    }
    const known = out.get(line.id)
    if (!known) return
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
  return [...(await readProposals(memoryDir)).values()].filter((p) => p.state === 'proposed')
}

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

async function typedPages(memoryDir: string): Promise<{
  all: Page[]
  /** The id of a proposal → the page it was written as. */
  of: Map<string, Page>
  retracted: Set<string>
}> {
  const files = await readTypedPages(memoryDir)
  const all = files.flatMap((f) => {
    const parsed = parseTypedPage(f.content)
    return parsed ? [{ name: f.page, parsed }] : []
  })
  const of = new Map(
    all.flatMap((p) => (p.parsed.fields.proposal ? [[p.parsed.fields.proposal, p] as const] : []))
  )
  return { all, of, retracted: retractedIds(files) }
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

/** Logs what reached a page and never reached the log, and finishes the mark it left out. */
async function reconcile(memoryDir: string): Promise<void> {
  const known = [...(await readProposals(memoryDir)).values()].filter(
    (p) => p.state === 'parked' || WRITTEN.includes(p.state)
  )
  if (known.length === 0) return
  const { of } = await typedPages(memoryDir)
  for (const p of known) {
    const page = of.get(p.id)
    if (!page) continue
    const { fields } = page.parsed
    const about = {
      id: p.id,
      actor: 'operator' as const,
      digest: p.content.digest,
      page: page.name
    }
    if (p.state === 'parked') {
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
      await appendLines(memoryDir, [{ ...about, state: 'reverted' }])
    }
  }
}

// ---- what the lane shows ----------------------------------------------------------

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
  replaces: { id: string; title: string } | null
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

/** The file of a digest, which a weekly rollup may have moved to `archive/`; null when gone. */
export async function digestPageOf(memoryDir: string, digest: string): Promise<string | null> {
  const name = digest.slice(digest.indexOf('/') + 1)
  for (const dir of ['sessions', 'archive']) {
    const at = await fs.lstat(path.join(memoryDir, dir, `${name}.md`)).catch(() => null)
    if (at?.isFile()) return `${dir}/${name}`
  }
  return null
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
    await reconcile(memoryDir)
    const proposals = await readProposals(memoryDir)
    const pages = await typedPages(memoryDir)
    const live = await readLiveTargets(memoryDir)
    const named = async (id: string): Promise<string> =>
      (await findMemoryEntry(memoryDir, id))?.title ?? id
    const about = async (
      p: Proposal
    ): Promise<Pick<LaneRow, 'id' | 'digest' | 'digestMissing' | 'spans'>> => ({
      id: p.id,
      digest: p.content.digest!,
      digestMissing: (await digestPageOf(memoryDir, p.content.digest!)) === null,
      spans: p.content.spans ?? []
    })

    const parked: LaneRow[] = []
    for (const p of [...proposals.values()].filter((x) => x.state === 'parked')) {
      const match = matchSupersede(asProposal(p.content), live)
      const target = targetOf(match)
      parked.push({
        ...(await about(p)),
        title: p.content.title!,
        body: p.content.body!,
        kind: p.content.kind!,
        duplicate: match !== null && 'duplicate' in match,
        reason: p.reason,
        replaces: target ? { id: target.id, title: target.title } : null,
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
          ? { id: fields.supersedes, title: await named(fields.supersedes) }
          : null,
        replacedBy:
          successor && !pages.retracted.has(successor) ? { title: await named(successor) } : null,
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
    await reconcile(memoryDir)
    const proposals = [...(await readProposals(memoryDir)).values()]
    if (proposals.length === 0) return none
    const { of } = await typedPages(memoryDir)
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
  | 'DUPLICATE'
  /** A newer page replaced it: revert that one first. */
  | 'REPLACED'
  /** The text is empty, too long or holds a secret. */
  | 'BAD_ENTRY'
  | 'FAILED'

export type ActionResult = { ok: true } | { ok: false; code: ActionCode }

const no = (code: ActionCode): ActionResult => ({ ok: false, code })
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
  edit?: { title: string; body: string }
  /** A weak match only: write the page beside the one it matched. */
  keepBoth?: boolean
}

export function acceptProposal(memoryDir: string, a: Accept): Promise<ActionResult> {
  return act(memoryDir, async () => {
    const p = (await readProposals(memoryDir)).get(a.id)
    if (p?.state !== 'parked') return no('GONE')
    const live = await readLiveTargets(memoryDir)
    const proposal = asProposal(p.content)
    const match = matchSupersede(proposal, live)
    const target = targetOf(match)
    if ((target?.id ?? null) !== a.replaces) return no('CHANGED')
    // Keep both is the way out of a weak match, and of no other.
    if (a.keepBoth && !isWeak(match)) return no('CHANGED')

    const title = a.edit?.title.trim() ?? proposal.title
    const body = a.edit?.body.trim() ?? proposal.body
    const twin = matchSupersede({ ...proposal, title, body }, live)
    if (twin && 'duplicate' in twin) return no('DUPLICATE')

    const supersedes = a.keepBoth ? undefined : target?.id
    const written = await writePage(memoryDir, p, {
      author: 'human',
      title,
      body,
      supersedes,
      now: Date.now()
    })
    if (!written.ok) {
      if (written.error === 'SUPERSEDES_NOT_FOUND') return no('CHANGED')
      return no(written.error === 'BAD_ENTRY' ? 'BAD_ENTRY' : 'FAILED')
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
    if (!p || !WRITTEN.includes(p.state)) return no('GONE')
    const pages = await typedPages(memoryDir)
    const page = pages.of.get(id)
    if (!page || page.parsed.fields.retracted) return no('GONE')
    // K2: only the live end of a chain, or recall would answer one question twice.
    const successor = page.parsed.fields.superseded_by
    if (successor && !pages.retracted.has(successor)) return no('REPLACED')
    if (!(await retractTypedPage(memoryDir, page.name, Date.now()))) return no('FAILED')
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
