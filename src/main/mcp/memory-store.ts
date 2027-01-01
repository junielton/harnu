/**
 * Env-bound shell for Project Memory (T79 S1): the fs + git-probe marshaling
 * around the pure {@link ../mcp/memory-core} decisions. Resolves a folder to the
 * checkout that OWNS its `.harnu/memory/`, lazily scaffolds the layout on first
 * write, serializes writes through the main process (so the multi-writer problem
 * vaults solve with lock-scripts never exists — §3.3), and regenerates the
 * deterministic `index.md` after every write.
 *
 * env-bound (`node:fs` + `probeGitMeta`) ⇒ e2e-only per ADR-0001; the accept/
 * reject/format math lives in `memory-core.ts` and is unit-tested. This module
 * only does the effect.
 */

import { dropEndedDecisions, notesPage, replaceNotes, unmarkDecisionRows } from './handoff-core'
import { constants, promises as fs, type Dirent, type Stats } from 'node:fs'
import * as path from 'node:path'
import { probeGitMeta } from '../git-probe'
import { serializeByKey } from '../roadmap-core'
import { resolveEffectiveMemoryConfig } from '../memory-location'
import {
  annotateSuperseded,
  entriesOf,
  isEntryId,
  isExpired,
  isLive,
  isStanding,
  localDate,
  markSuperseded,
  mintEntryId,
  normalizeWatch,
  parseEntries,
  recallEntries,
  retractedIds,
  type AnnotatedMatch,
  type EntryMeta,
  type ParsedEntry,
  type RecallHit,
  type RecallQuery
} from './memory-entries'
import {
  buildListAnswer,
  buildMemoryIndex,
  buildMemoryReadAnswer,
  buildMemoryWrite,
  renderProvenance,
  buildTimeline,
  cardListItem,
  decodeCursor,
  digestListItem,
  LIST_LIMIT_DEFAULT,
  LIST_LIMIT_MAX,
  learningListItem,
  typedListItem,
  type ListItem,
  type ListView,
  parseDigestMeta,
  sortCards,
  sortDigestNames,
  sortLearningNames,
  buildWhereBacklink,
  extractHotPreview,
  formatMemoryDate,
  parseCardMeta,
  parseMemoryPage,
  resolveMemoryCheckout,
  resolveMemoryDir,
  resolvePageFile,
  validateEntry,
  validateTypedPage,
  WHERE_FILE,
  type DigestFile,
  type DigestMeta,
  type IndexCard,
  type MemoryAuthor,
  type MemoryFile,
  type MemoryLocationConfig,
  type MemoryStorageMode,
  type Provenance,
  isCentralMemoryFolderName,
  type GlobalSummary
} from './memory-core'
import {
  isCalendarDate,
  markPageRetracted,
  markPageSuperseded,
  parseTypedPage,
  pickPageName,
  renderTypedPage,
  typedPageKind,
  type TypedPageFields,
  type TypedPageKind
} from './memory-pages-core'
import { mergeRanked, readAlso } from './memory-also-core'
import {
  QUERY_LIMIT_DEFAULT,
  coldBefore,
  digestDay,
  QUERY_LIMIT_MAX,
  rankList,
  rankMemoryQuery,
  type RankedList,
  type PageHits,
  type RankInput,
  type RankedAnswer,
  type RankedMatch,
  type RankedPage,
  type PageScope
} from './memory-rank-core'
import {
  PAGES_PER_PAUSE,
  pageText,
  wordSearch,
  type Looked,
  type WordSearch
} from './memory-words-core'
import { globalPageFiles, readGlobalPages, type GlobalPage } from './memory-global-store'
import {
  dropStaleRoots,
  keepLinkIndex,
  keptPages,
  turn,
  type CachedPage,
  type KeptLinks,
  type KeptPages,
  type PageFile
} from './memory-page-cache'
import type { PromptAnswer } from './prompt-index-core'
import {
  assembleIndex,
  isGraphPage,
  parseLinkIndex,
  parsePage,
  renderLinkIndex,
  type LinkIndex,
  type PageEntry
} from './memory-links-core'
import { dataDirReady, mkdirDataDir, copyHeldBack, DATA_DIR } from '../data-dir'
import { memoryClosedMessage } from '../../shared/memory-closed'
import { atomicWriteFile, createPageFile, writePageFile } from './atomic-write'
import { noteMemoryClosed, noteMemoryResolved, noteMemoryWrite } from './memory-write-note'
import { MemoryNotFollowedError, memoryNotFollowed, type NotFollowed } from './memory-folder-link'

/** Where a folder's project memory lives, plus the branch to stamp on writes. */
export interface MemoryLocation {
  /** Absolute memory dir serving this folder (in-project `.harnu/memory/` or a central folder). */
  memoryDir: string
  /** The folder's git branch (for provenance), when on one. */
  branch?: string
  /** The repo's MAIN checkout path (source project) — for `where.md` + migration. */
  checkout: string
  /** Where {@link memoryDir} lives relative to the repo (T89). */
  mode: MemoryStorageMode
}

/**
 * Resolve the folder to the memory dir that serves it (§3.1 + T89), collapsing
 * any worktree onto its main checkout via the git common-dir and then consulting
 * the effective memory-location config (per-project override → global default).
 * `in-project` keeps memory at `<checkout>/.harnu/memory/` (unchanged); `central`
 * redirects it to a collision-proof folder under the configured root. Also returns
 * the folder's branch so the caller can stamp it into provenance.
 */
export async function resolveMemoryLocation(folder: string): Promise<MemoryLocation> {
  const out = await memoryPlace(folder)
  // A memory whose older folder was not copied yet is closed too, never an empty one.
  const inProject = out.memoryDir === path.join(out.checkout, DATA_DIR, 'memory')
  const closed =
    (inProject ? copyHeldBack(out.checkout) : null) ?? (await memoryNotFollowed(out.memoryDir))
  if (closed) {
    noteMemoryClosed({ ...closed, checkout: out.checkout })
    throw new MemoryNotFollowedError(closed, out)
  }
  noteMemoryResolved(out.memoryDir)
  return out
}

/**
 * Where the folder's memory would be, with NO look at whether it may be read: only to show where it
 * is or to find the checkout. Whatever reads or writes a page asks {@link resolveMemoryLocation}.
 */
export async function memoryPlace(folder: string): Promise<MemoryLocation> {
  const meta = await probeGitMeta(folder)
  const checkout = resolveMemoryCheckout(folder, meta.repoId)
  // A repo that was never pinned (so the boot pass never saw it) gets its legacy
  // `.capy/` copied the first time its memory is resolved.
  await dataDirReady(checkout)
  const config = await resolveEffectiveMemoryConfig(checkout)
  const out: MemoryLocation = {
    memoryDir: resolveMemoryDir(folder, meta.repoId, config),
    checkout,
    mode: config.mode
  }
  if (meta.gitBranch) out.branch = meta.gitBranch
  return out
}

// ---- Small fs helpers -------------------------------------------------------

/** Read a UTF-8 file as it was saved, or `null` when it does not exist (other errors rethrow). */
async function readAsSaved(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/** {@link readAsSaved} without the byte order mark. */
async function readMaybe(file: string): Promise<string | null> {
  // An editor may save a page behind a byte order mark, which would hide its front matter.
  return (await readAsSaved(file))?.replace(/^\uFEFF/, '') ?? null
}

/** `.md` filenames directly inside `dir` (sorted); `[]` when the dir is absent. */
async function listMd(dir: string): Promise<string[]> {
  try {
    const names = await fs.readdir(dir)
    return names.filter((n) => n.endsWith('.md')).sort()
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
}

/** Write a file only if it does not already exist (user files stay sovereign). */
async function writeIfAbsent(file: string, content: string): Promise<void> {
  // Looked at first: this runs on every write, and the page is nearly always there.
  if (await lstatMaybe(file)) return
  await createPageFile(file, content)
}

// ---- Weekly rollups (memory U3) ---------------------------------------------

/** A week's rollup page. It lives beside the digests it lists and is not one of them. */
const ROLLUP_PAGE = /^rollup-\d{4}-W\d{2}\.md$/
/** A digest's page id, in `sessions/` or in `archive/`, where a rollup moves it under its name. */
const DIGEST_PAGE = /^(sessions|archive)\/(\d{4}-\d{2}-\d{2}-[A-Za-z0-9]+)$/
/** What `link` fails with on a disk that has no hard links. */
const NO_HARD_LINKS = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK'])

/** The session digests under `sessions/`: every page there but the rollups. */
async function listSessions(memoryDir: string): Promise<string[]> {
  const names = await listMd(path.join(memoryDir, 'sessions'))
  return names.filter((n) => !ROLLUP_PAGE.test(n))
}

async function lstatMaybe(file: string): Promise<Stats | null> {
  try {
    return await fs.lstat(file)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/**
 * Makes `archive/` ready for a rollup, before anything is written. A link there is refused: it
 * could point anywhere.
 */
export async function readyArchive(memoryDir: string): Promise<void> {
  const dir = path.join(memoryDir, 'archive')
  if (!(await lstatMaybe(dir))) await mkdirDataDir(dir)
  if (!(await fs.lstat(dir)).isDirectory()) throw new Error('archive/ is not a directory')
}

/**
 * The archive name a digest moves to: its own, or the first `-2`, `-3`… that is free or already
 * holds its bytes.
 */
export async function archiveName(memoryDir: string, stem: string): Promise<string> {
  const bytes = await fs.readFile(path.join(memoryDir, 'sessions', `${stem}.md`))
  for (let n = 1; ; n++) {
    const name = n === 1 ? stem : `${stem}-${n}`
    const file = path.join(memoryDir, 'archive', `${name}.md`)
    const there = await lstatMaybe(file)
    if (!there || (there.isFile() && bytes.equals(await fs.readFile(file)))) return name
  }
}

/** A copy that never replaces a file, for a disk without hard links. */
async function copyExclusive(from: string, to: string): Promise<void> {
  const bytes = await fs.readFile(from)
  try {
    await fs.writeFile(to, bytes, { flag: 'wx' })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') await fs.unlink(to).catch(() => {})
    throw err
  }
}

/**
 * The files a digest's name stands for, archived copies first; empty when there is none. A weekly
 * rollup may have moved it to `archive/`, under a `-2` name where the first one was taken, and no
 * name says which copy a link meant.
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

/**
 * Moves `sessions/<stem>.md` to `archive/<as>.md`. The destination is created, never given other
 * bytes, and the source goes only once the destination holds its own, so a stop in between loses
 * nothing.
 */
export async function archiveDigest(memoryDir: string, stem: string, as: string): Promise<void> {
  const from = path.join(memoryDir, 'sessions', `${stem}.md`)
  const to = path.join(memoryDir, 'archive', `${as}.md`)
  await withPageFileLock(from, async () => {
    try {
      await fs.link(from, to)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? ''
      if (NO_HARD_LINKS.has(code)) await copyExclusive(from, to)
      else if (code !== 'EEXIST') throw err
    }
    if (!(await fs.readFile(from)).equals(await fs.readFile(to))) {
      throw new Error(`archive/${as}.md holds other content`)
    }
    // Two names of one file: dropping one loses nothing. A separate copy is replaced by the source
    // itself, so that what another program appended since the compare moves with it.
    const [source, copy] = await Promise.all([
      fs.lstat(from, { bigint: true }),
      fs.lstat(to, { bigint: true })
    ])
    if (source.dev === copy.dev && source.ino === copy.ino) await fs.unlink(from)
    else await fs.rename(from, to)
  })
  noteMemoryWrite(memoryDir)
}

/** Rewrites a week's rollup page from what it holds now; `build` returns null to leave it. */
export async function updateRollupPage(
  memoryDir: string,
  week: string,
  build: (existing: string | null) => string | null
): Promise<boolean> {
  const file = path.join(memoryDir, 'sessions', `rollup-${week}.md`)
  return withPageFileLock(file, async () => {
    const there = await lstatMaybe(file)
    if (there && !there.isFile()) throw new Error(`sessions/rollup-${week}.md is not a file`)
    const next = build(there ? await fs.readFile(file, 'utf8') : null)
    if (next === null) return false
    await writePageFile(file, next, { newMode: 0o644 })
    noteMemoryWrite(memoryDir)
    return true
  })
}

/** A page the runner rewrote itself: whole or not at all, its link and mode kept. */
export async function rewritePage(memoryDir: string, file: string, content: string): Promise<void> {
  await writePageFile(file, content, { newMode: 0o644 })
  noteMemoryWrite(memoryDir)
}

// ---- Typed pages (memory U3) ------------------------------------------------

/** File names under `pages/` that are typed pages, sorted; `[]` without the directory. */
async function listTypedPages(memoryDir: string): Promise<string[]> {
  const names = await listMd(path.join(memoryDir, 'pages'))
  return names.filter((n) => typedPageKind(n.slice(0, -3)) !== null)
}

/** The typed pages as {@link MemoryFile}s (`pages/<kind>-<slug>`). */
export async function readTypedPages(memoryDir: string): Promise<MemoryFile[]> {
  const out: MemoryFile[] = []
  for (const name of await listTypedPages(memoryDir)) {
    const content = await readMaybe(path.join(memoryDir, 'pages', name))
    if (content !== null) out.push({ page: `pages/${name.slice(0, -3)}`, content })
  }
  return out
}

/**
 * The pages a session that only reads may see: `decisions` and the typed pages, each a file of its
 * own. A link is not followed: what it points to may be a page such a session must not read.
 */
export async function listDurablePages(memoryDir: string): Promise<string[]> {
  const typed = await listTypedPages(memoryDir)
  const ids = ['decisions', ...typed.map((n) => `pages/${n.slice(0, -3)}`)]
  const own = await Promise.all(
    ids.map(async (id) => (await lstatMaybe(path.join(memoryDir, `${id}.md`)))?.isFile() === true)
  )
  const pagesDir = await lstatMaybe(path.join(memoryDir, 'pages'))
  return ids.filter((id, i) => own[i] && (id === 'decisions' || pagesDir?.isDirectory() === true))
}

/** The `decisions` entry or typed page an id names, for the operator who approves replacing it. */
export async function findMemoryEntry(
  memoryDir: string,
  id: string
): Promise<{ page: string; title: string } | null> {
  const decisions = (await readMaybe(path.join(memoryDir, 'decisions.md'))) ?? ''
  const files = [{ page: 'decisions', content: decisions }, ...(await readTypedPages(memoryDir))]
  for (const file of files) {
    const entry = entriesOf(file).find((e) => e.meta.id === id)
    if (entry) return { page: file.page, title: entry.title }
  }
  return null
}

// ---- Scaffold (lazy, on first write) ---------------------------------------

export const HOT_SEED =
  '# Harnu — hot (where we left off)\n' +
  '> Derived by Harnu · add a note with memory_append(page:hot).\n\n' +
  '_(memory just created — no state recorded yet)_\n'

export const DECISIONS_SEED =
  '# Harnu — decisions (append-only, most recent at the bottom)\n' +
  '> Each entry: date · decision · why · provenance (stamped by Harnu). Do not edit old entries — only append at the bottom.\n'

/**
 * Lazily scaffold the memory layout on first write (§3.1): create the memory +
 * `sessions/` dirs and seed `hot.md`/`decisions.md`/`index.md` if absent.
 * Idempotent and non-destructive — an existing file is never touched. When
 * `backlink` is given (central storage, T89) a `where.md` is also seeded so a
 * human browsing the central root — and Harnu — can find the source project.
 */
export async function ensureScaffold(
  memoryDir: string,
  now: number,
  backlink?: { sourcePath: string }
): Promise<void> {
  await mkdirDataDir(path.join(memoryDir, 'sessions'))
  await writeIfAbsent(path.join(memoryDir, 'hot.md'), HOT_SEED)
  await writeIfAbsent(path.join(memoryDir, 'decisions.md'), DECISIONS_SEED)
  if (backlink) {
    await writeIfAbsent(
      path.join(memoryDir, WHERE_FILE),
      buildWhereBacklink({ sourcePath: backlink.sourcePath, generatedAt: formatMemoryDate(now) })
    )
  }
  // Runs ahead of every write: an index that would say the same is left alone.
  await regenerateIndex(memoryDir, now, true)
}

/** Roadmap cards read in small batches: a repo can hold thousands, and fds are finite. */
const CARD_READ_BATCH = 32

/** Parse every roadmap card's frontmatter into an {@link IndexCard} (page order as listed). */
async function loadCards(memoryDir: string, names?: string[]): Promise<IndexCard[]> {
  const files = names ?? (await listMd(path.join(memoryDir, 'roadmap')))
  const cards: IndexCard[] = []
  for (let i = 0; i < files.length; i += CARD_READ_BATCH) {
    const batch = await Promise.all(
      files.slice(i, i + CARD_READ_BATCH).map(async (name) => {
        const content = await readMaybe(path.join(memoryDir, 'roadmap', name))
        const meta = content ? parseCardMeta(content) : {}
        return { ...meta, page: `roadmap/${name.replace(/\.md$/, '')}` }
      })
    )
    cards.push(...batch)
  }
  return cards
}

// ---- Index regeneration (deterministic, on every write) ---------------------

/**
 * Regenerate the Harnu-managed `index.md` by scanning the memory dir (§3.4).
 * Deterministic + cheap; the user's other files stay sovereign — the index is
 * purely derived, so deleting/editing by hand never corrupts anything.
 */
export async function regenerateIndex(
  memoryDir: string,
  now: number,
  onlyIfChanged = false
): Promise<void> {
  const [hot, decisions, cardFiles, sessions, archive, learning, pages] = await Promise.all([
    readMaybe(path.join(memoryDir, 'hot.md')),
    readMaybe(path.join(memoryDir, 'decisions.md')),
    listMd(path.join(memoryDir, 'roadmap')),
    listSessions(memoryDir),
    listMd(path.join(memoryDir, 'archive')),
    listMd(path.join(memoryDir, 'learning')),
    listTypedPages(memoryDir)
  ])

  const cards = await loadCards(memoryDir, cardFiles)

  const index = buildMemoryIndex({
    hasHot: hot !== null,
    hasDecisions: decisions !== null,
    cards,
    sessions,
    archive,
    learning,
    pages: pages.length,
    generatedAt: formatMemoryDate(now)
  })
  const file = path.join(memoryDir, 'index.md')
  // A read-only index is not left alone: writing it is what refuses the append, before it lands.
  if (onlyIfChanged && (await readAsSaved(file)) === index && (await mayWrite(file))) return
  await writePageFile(file, index, { refuseReadOnly: true })
}

const mayWrite = (file: string): Promise<boolean> =>
  fs.access(file, constants.W_OK).then(
    () => true,
    () => false
  )

/** For an index that follows a write already made: a failure is said, never the write's. */
export async function indexAfterWrite(memoryDir: string, now: number): Promise<void> {
  await regenerateIndex(memoryDir, now).catch(warnIndex)
}

function warnIndex(err: unknown): void {
  console.warn('[memory] index.md was not updated:', (err as Error).message)
}

// ---- Read -------------------------------------------------------------------

/**
 * The page-less `memory_read` (U2 F-1): `hot`, the in-progress and ready cards and the counts,
 * under the byte cap (see `buildMemoryReadAnswer`). Returns `null` when no memory exists yet for
 * the folder (a fresh repo). Neither the index body nor the page ids are read or returned.
 */
export async function readMemoryDefault(
  memoryDir: string,
  global?: GlobalSummary,
  now = Date.now()
): Promise<{
  ok: true
  memory: Record<string, unknown>
  global?: GlobalSummary
} | null> {
  const [hot, decisions, root, cardNames, sessions, archive, learning, pages] = await Promise.all([
    readMaybe(path.join(memoryDir, 'hot.md')),
    readMaybe(path.join(memoryDir, 'decisions.md')),
    listMd(memoryDir),
    listMd(path.join(memoryDir, 'roadmap')),
    listSessions(memoryDir),
    listMd(path.join(memoryDir, 'archive')),
    listMd(path.join(memoryDir, 'learning')),
    listTypedPages(memoryDir)
  ])
  const pageCount =
    root.length +
    cardNames.length +
    sessions.length +
    archive.length +
    learning.length +
    pages.length
  if (hot === null && pageCount === 0) return null
  return buildMemoryReadAnswer({
    // Stored at the last derivation: a decision may have ended since.
    hot: hot === null ? null : dropEndedDecisions(hot, localDate(now)),
    cards: await loadCards(memoryDir, cardNames),
    sessions: sessions.length,
    decisions: decisions ? parseEntries(decisions).length : 0,
    archive: archive.length,
    learning: learning.length,
    pages: pages.length,
    ...(global ? { global } : {})
  })
}

/** Outcome of a paginated list view (`page: 'cards'` / `'sessions'` / `'learning'` / `'pages'`). */
export type ListReadResult =
  ReturnType<typeof buildListAnswer> | { ok: false; error: 'BAD_CURSOR'; detail: string }

/**
 * A paginated list view (U2 F-2). Cards sort by status order then page id and may be filtered by
 * `status`; sessions are the digests newest first, and only the window being returned is read
 * from disk; learning is the `learning/*` page ids in name order (no file is read); pages is the
 * typed pages in name order with their titles, only the window read. A cursor from another view or
 * filter is refused `BAD_CURSOR`.
 */
export async function readMemoryList(
  memoryDir: string,
  opts: {
    view: ListView
    status?: string
    limit?: number
    cursor?: string
    /** `pages` view only: the pages the caller may see; the others are neither listed nor counted. */
    only?: ReadonlySet<string>
  }
): Promise<ListReadResult> {
  const limit = Math.min(
    LIST_LIMIT_MAX,
    Math.max(1, Number.isInteger(opts.limit) ? (opts.limit as number) : LIST_LIMIT_DEFAULT)
  )
  const status = opts.view === 'cards' && opts.status ? opts.status : undefined
  let offset = 0
  if (opts.cursor) {
    const decoded = decodeCursor(opts.cursor, opts.view, status)
    if (!decoded.ok) return { ok: false, error: 'BAD_CURSOR', detail: decoded.detail }
    offset = decoded.offset
  }

  if (opts.view === 'cards') {
    const all = sortCards(await loadCards(memoryDir))
    const rows = status ? all.filter((c) => (c.status ?? 'no-status').trim() === status) : all
    const items = rows.slice(offset, offset + limit).map(cardListItem)
    return buildListAnswer({ view: 'cards', items, total: rows.length, offset, status })
  }

  if (opts.view === 'learning') {
    const names = sortLearningNames(await listMd(path.join(memoryDir, 'learning')))
    const items = names.slice(offset, offset + limit).map(learningListItem)
    return buildListAnswer({ view: 'learning', items, total: names.length, offset })
  }

  if (opts.view === 'pages') {
    const all = await listTypedPages(memoryDir)
    const names = opts.only ? all.filter((n) => opts.only!.has(`pages/${n.slice(0, -3)}`)) : all
    const items: ListItem[] = []
    for (const name of names.slice(offset, offset + limit)) {
      const content = await readMaybe(path.join(memoryDir, 'pages', name))
      if (content !== null) items.push(typedListItem(name, content))
    }
    return buildListAnswer({ view: 'pages', items, total: names.length, offset })
  }

  const names = sortDigestNames(await listSessions(memoryDir))
  const items: ListItem[] = []
  for (const name of names.slice(offset, offset + limit)) {
    const content = await readMaybe(path.join(memoryDir, 'sessions', name))
    if (content !== null) items.push(digestListItem(parseDigestMeta(name, content)))
  }
  return buildListAnswer({ view: 'sessions', items, total: names.length, offset })
}

/** Read outcome for a single memory page. */
export type ReadPageResult =
  | { ok: true; page: string; content: string }
  | { ok: false; error: 'BAD_PAGE' | 'PAGE_NOT_FOUND'; detail: string }

/**
 * A digest asked for by the name it was written under: every file that name stands for, each under
 * its page name where there is more than one. Null when there is none.
 */
async function readDigestCopies(memoryDir: string, page: string): Promise<ReadPageResult | null> {
  const copies: MemoryFile[] = []
  for (const at of await digestPagesOf(memoryDir, page)) {
    const content = await readMaybe(path.join(memoryDir, `${at}.md`))
    if (content !== null) copies.push({ page: at, content })
  }
  if (copies.length < 2) return copies[0] ? { ok: true, ...copies[0] } : null
  const content = copies.map((c) => `${c.page}\n\n${c.content}`).join('\n---\n\n')
  return { ok: true, page, content }
}

/** Read one named memory page's content (traversal-safe via the page gate). */
export async function readMemoryPage(memoryDir: string, page: string): Promise<ReadPageResult> {
  const parsed = parseMemoryPage(page)
  if (!parsed.ok) return { ok: false, error: 'BAD_PAGE', detail: parsed.detail }
  const file = resolvePageFile(memoryDir, parsed.value)
  if (!file) return { ok: false, error: 'BAD_PAGE', detail: 'page escapes the memory directory' }
  if (DIGEST_PAGE.exec(parsed.value.page)?.[1] === 'sessions') {
    const answer = await readDigestCopies(memoryDir, parsed.value.page)
    if (answer) return answer
  }
  const content = await readMaybe(file)
  if (content === null) {
    // A link to a digest reads on either side of its move.
    const digest = DIGEST_PAGE.exec(parsed.value.page)
    if (digest) {
      const moved = `${digest[1] === 'sessions' ? 'archive' : 'sessions'}/${digest[2]}`
      const elsewhere = await readMaybe(path.join(memoryDir, `${moved}.md`))
      if (elsewhere !== null) return { ok: true, page: moved, content: elsewhere }
    }
    return {
      ok: false,
      error: 'PAGE_NOT_FOUND',
      detail: `page "${parsed.value.page}" does not exist yet`
    }
  }
  return { ok: true, page: parsed.value.page, content }
}

// ---- UI read (the memory pane + folder-hover, T79 S3) -----------------------

/**
 * Everything the memory UI (§4.2) needs for a folder in one confined read: the
 * full `hot.md` + `decisions.md`, a trimmed `hotPreview` for the 1s folder-hover
 * cue, and the parsed `timeline` of `sessions/` digests (newest first, with
 * provenance). Resolves the folder to the repo's shared memory like every verb
 * (§3.1), so a worktree sees the SAME spotlight. `exists` is false for a repo
 * that has no memory yet — the UI renders an honest empty state, never an error.
 */
export interface MemoryPaneData {
  /** Whether any memory content exists yet for this repo. */
  exists: boolean
  /** Absolute `.harnu/memory/` path serving this folder (for display/debug). */
  memoryDir: string
  /** The folder's git branch, when on one (for the pane header context). */
  branch?: string
  /** Full `hot.md`, or `null` when absent. */
  hot: string | null
  /** Trimmed top of `hot.md` for the folder-hover card (`''` when no content). */
  hotPreview: string
  /** Full `decisions.md`, or `null` when absent. */
  decisions: string | null
  /** Parsed session digests, newest first. */
  timeline: DigestMeta[]
  /** The memory is closed, so none of the above was read. */
  notFollowed?: NotFollowed
}

/**
 * Read the UI-facing memory bundle for a folder (T79 S3). Env-bound (git probe +
 * fs) ⇒ e2e-only per ADR-0001; the trimming/parsing math lives in `memory-core`
 * (`extractHotPreview` / `buildTimeline`) and is unit-tested. Non-destructive —
 * a read never scaffolds (unlike a write): an absent memory yields `exists:false`.
 */
export async function readMemoryForFolder(folder: string): Promise<MemoryPaneData> {
  let location: MemoryLocation
  try {
    location = await resolveMemoryLocation(folder)
  } catch (err) {
    if (!(err instanceof MemoryNotFollowedError)) throw err
    return {
      exists: false,
      notFollowed: err.closed,
      memoryDir: err.place.memoryDir,
      ...(err.place.branch ? { branch: err.place.branch } : {}),
      hot: null,
      hotPreview: '',
      decisions: null,
      timeline: []
    }
  }
  const { memoryDir, branch } = location
  const [hot, decisions, digestNames] = await Promise.all([
    readMaybe(path.join(memoryDir, 'hot.md')),
    readMaybe(path.join(memoryDir, 'decisions.md')),
    // Without the weekly pages: a Timeline row opens a session, and it has no way to open a page.
    listSessions(memoryDir)
  ])

  const digestFiles: DigestFile[] = []
  for (const name of digestNames) {
    const content = await readMaybe(path.join(memoryDir, 'sessions', name))
    if (content !== null) digestFiles.push({ name, content })
  }
  const timeline = buildTimeline(digestFiles)

  const data: MemoryPaneData = {
    exists: hot !== null || decisions !== null || timeline.length > 0,
    memoryDir,
    hot,
    hotPreview: hot ? extractHotPreview(hot) : '',
    decisions,
    timeline
  }
  if (branch) data.branch = branch
  return data
}

// ---- Append (the serialized mutation) --------------------------------------

/** Per-page-file write queues for {@link appendMemoryEntry}. */
const memoryPageLocks = new Map<string, Promise<unknown>>()

/**
 * Run `fn` (a read → write of one page file) with no other writer of that file in between. A roadmap
 * card is a page: an append here and Harnu's own writes of the card's fields share this lock, so
 * neither can overwrite the other with what it read before (BUG-296). Not re-entrant.
 */
export function withPageFileLock<T>(file: string, fn: () => Promise<T>): Promise<T> {
  return serializeByKey(memoryPageLocks, path.resolve(file), fn)
}

/** Outcome of a `memory_append`. */
export type AppendResult =
  | {
      ok: true
      page: string
      file: string
      bytes: number
      /** Campaign ch.6: the `e-<hex>` id of the entry written (a `decisions` append only). */
      entryId?: string
    }
  | {
      ok: false
      error: 'BAD_PAGE' | 'BAD_ENTRY' | 'PAGE_NOT_FOUND' | 'PATH_ESCAPE' | 'SUPERSEDES_NOT_FOUND'
      detail: string
    }

/**
 * Append (or, for `hot.md`, replace) a body entry with server-stamped
 * provenance (§3.3). Body-only: YAML frontmatter/`status` is never touched
 * (card frontmatter mutation is T80). `author` is derived from the authenticated
 * caller — NEVER from the entry content. Serialized through the main process, so
 * concurrent writers can't corrupt the file. Regenerates `index.md` and refreshes the link index on
 * success, unless the caller refreshes it itself.
 */
export async function appendMemoryEntry(input: MemoryEntryInput): Promise<AppendResult> {
  const result = await writeMemoryEntry(input)
  // Awaited, so it is over when the write is; it never turns a write that landed into a failure.
  if (result.ok && input.linkIndex !== 'later') {
    await refreshLinkIndex(input.memoryDir, input.now).catch(warnLinkIndex)
  }
  return result
}

/** What a `memory_append` writes. */
export interface MemoryEntryInput {
  memoryDir: string
  page: string
  entry: string
  author: MemoryAuthor
  branch?: string
  sessionId?: string
  now: number
  /** The date the entry's stamp carries, when it is not the day it is written (an import). */
  stampAt?: number
  /** Central storage (T89): seed `where.md` pointing back at this source project. */
  backlink?: { sourcePath: string }
  /** Campaign ch.6: the mission this entry is recorded for — stamped into `provenance.mission`. */
  mission?: string
  /** Campaign ch.6: paths/topics the entry is about; recall matches them against a new mission's scope. */
  watches?: string[]
  /** Campaign ch.6: the id of the entry this one replaces (same page). */
  supersedes?: string
  /** Safe store S-7: the last day the entry holds, `YYYY-MM-DD`. */
  expires?: string
  /** Safe store S-7: the id of an entry this one disagrees with and does not replace. */
  contradicts?: string
  /** Memory U3, typed pages: the title the file is named after. */
  title?: string
  /** Memory U3, typed pages: 1..5 `[[<page id>]]` links. */
  evidence?: string[]
  /** Memory U3, typed pages: the date the page holds from, when it is not today. */
  validFrom?: string
  /** Memory U3, typed pages: the proposal that wrote it. */
  proposal?: string
  /** Memory U3, typed pages: set when Harnu computed taint. */
  taint?: 'tool-output'
  /** The caller brings the link index up to date: an import does it once for all its pages. */
  linkIndex?: 'later'
}

/**
 * Why `expires` or `contradicts` cannot be written, or null. Reads only, and runs before anything
 * is created, so a refused append leaves the memory as it was. `addressable`: the page holds
 * entries with ids.
 */
async function refuseEntryFields(
  { memoryDir, now, expires, contradicts, supersedes }: MemoryEntryInput,
  addressable: boolean
): Promise<string | null> {
  if (expires === undefined && contradicts === undefined) return null
  if (!addressable) {
    return 'expires and contradicts apply to the decisions page and to a typed page only'
  }
  if (expires !== undefined) {
    if (!isCalendarDate(expires)) {
      return 'expires is a calendar date written YYYY-MM-DD, with no time, e.g. 2027-03-31'
    }
    // Born expired, it would never be recalled: a mistyped year, not an entry anybody wants.
    const today = localDate(now)
    if (expires < today) {
      return `expires is already past: write ${today} (today) or a later date, or leave it out. To end an entry that exists, supersede it`
    }
  }
  if (contradicts === undefined) return null
  if (!isEntryId(contradicts)) {
    return "contradicts is one entry id like e-1a2b3c4d, from a `> entry:` line or a typed page's `id:`"
  }
  if (contradicts === supersedes) {
    return 'contradicts and supersedes name the same entry: replacing it settles the disagreement, so send supersedes alone'
  }
  const decisions = (await readMaybe(path.join(memoryDir, 'decisions.md'))) ?? ''
  const files = [{ page: 'decisions', content: decisions }, ...(await readTypedPages(memoryDir))]
  const found = files.flatMap(entriesOf).find((e) => e.meta.id === contradicts)
  if (!found) {
    return `no entry "${contradicts}" in this memory: memory_query shows entry ids (\`> entry: e-…\`)`
  }
  if (!isStanding(found, retractedIds(files))) {
    return `entry "${contradicts}" was replaced or retracted: name the one that holds now (memory_query shows its successor)`
  }
  return null
}

async function writeMemoryEntry(input: MemoryEntryInput): Promise<AppendResult> {
  const parsed = parseMemoryPage(input.page)
  if (!parsed.ok) return { ok: false, error: 'BAD_PAGE', detail: parsed.detail }
  const check = validateEntry(parsed.value, input.entry)
  if (!check.ok) return { ok: false, error: 'BAD_ENTRY', detail: check.detail }
  const kind = parsed.value.page.startsWith('pages/')
    ? typedPageKind(parsed.value.page.slice('pages/'.length))
    : null
  if (kind) {
    const typed = validateTypedPage(input)
    if (!typed.ok) return { ok: false, error: 'BAD_ENTRY', detail: typed.detail }
  }

  const refused = await refuseEntryFields(input, parsed.value.page === 'decisions' || !!kind)
  if (refused) return { ok: false, error: 'BAD_ENTRY', detail: refused }

  await ensureScaffold(input.memoryDir, input.now, input.backlink)
  if (kind) return writeTypedPage(input, kind)

  const file = resolvePageFile(input.memoryDir, parsed.value)
  if (!file) return { ok: false, error: 'PATH_ESCAPE', detail: 'page escapes the memory directory' }

  // Campaign ch.6 (review): read → mark superseded → write is one critical section per page file,
  // so two concurrent appends can neither drop an entry nor lose a `superseded_by` mark.
  return withPageFileLock(file, async (): Promise<AppendResult> => {
    const existing = await readMaybe(file)
    if (parsed.value.requireExists && existing === null) {
      return {
        ok: false,
        error: 'PAGE_NOT_FOUND',
        detail: `card "${parsed.value.page}" does not exist — creating cards is not available via memory_append (that is the roadmap-kanban path)`
      }
    }

    const provenance: Provenance = {
      author: input.author,
      at: formatMemoryDate(input.stampAt ?? input.now)
    }
    if (input.branch) provenance.branch = input.branch
    if (input.sessionId) provenance.sessionId = input.sessionId
    if (input.mission) provenance.mission = input.mission

    // Campaign ch.6: a `decisions` entry is addressable — it gets an id, a validity date and its
    // `watches`, so a later one can supersede it and recall can find it.
    let meta: EntryMeta | undefined
    let previous = existing ?? ''
    if (parsed.value.page === 'decisions') {
      const taken = new Set(parseEntries(previous).map((e) => e.meta.id))
      const pages = await readTypedPages(input.memoryDir)
      for (const p of pages) {
        const id = parseTypedPage(p.content)?.fields.id
        if (id) taken.add(id)
      }
      meta = {
        id: mintEntryId(input.entry, provenance.at, taken),
        validFrom: provenance.at,
        ...(input.expires ? { expires: input.expires } : {}),
        ...(input.watches?.length ? { watches: input.watches } : {}),
        ...(input.contradicts ? { contradicts: input.contradicts } : {}),
        ...(input.supersedes ? { supersedes: input.supersedes } : {})
      }
      if (input.supersedes) {
        const marked = markSuperseded(previous, input.supersedes, meta.id, retractedIds(pages))
        if (marked === null) {
          return {
            ok: false,
            error: 'SUPERSEDES_NOT_FOUND',
            detail: `no live entry "${input.supersedes}" on page "${parsed.value.page}" — memory_query shows entry ids (\`> entry: e-…\`); an entry that already has a successor cannot be superseded again`
          }
        }
        previous = marked
      }
    }

    // `hot.md` is derived: an append replaces the text between its Notes markers and nothing
    // else. A page from before the handoff has none, and becomes a Notes-only page. A row that
    // came back with the mark it was read with is stored without it: the flag may be gone by now.
    const notes = unmarkDecisionRows(input.entry.trim())
    const content =
      parsed.value.mode === 'replace'
        ? (replaceNotes(previous, notes) ??
          `${notesPage(notes)}\n${renderProvenance(provenance)}\n`)
        : buildMemoryWrite({
            existing: previous,
            entry: input.entry,
            provenance,
            mode: parsed.value.mode,
            ...(meta ? { meta } : {})
          })

    await mkdirDataDir(path.dirname(file))
    // A card was always replaced, read-only or not; every other page was written in place.
    await writePageFile(file, content, { refuseReadOnly: !parsed.value.requireExists })
    noteMemoryWrite(input.memoryDir)
    await indexAfterWrite(input.memoryDir, input.now)

    return {
      ok: true,
      page: parsed.value.page,
      file: parsed.value.file,
      bytes: Buffer.byteLength(content),
      ...(meta ? { entryId: meta.id } : {})
    }
  })
}

/**
 * Run `create` and mark `oldId` as replaced by `newId`, under the lock of the page that holds it:
 * a `> entry:` line on `decisions.md`, or a typed page's frontmatter. Returns what `create` did, or
 * null, having run nothing, when `oldId` is not live anywhere. A mark that fails runs `undo`, so the
 * write that was reported as failed leaves nothing for a retry to duplicate.
 */
async function createSuperseding<T>(
  memoryDir: string,
  oldId: string,
  newId: string,
  pages: readonly MemoryFile[],
  create: () => Promise<T>,
  undo: (made: T) => Promise<void>
): Promise<T | null> {
  const retracted = retractedIds(pages)
  const targets = [
    {
      file: path.join(memoryDir, 'decisions.md'),
      mark: (content: string) => markSuperseded(content, oldId, newId, retracted)
    },
    ...pages
      .filter((p) => parseTypedPage(p.content)?.fields.id === oldId)
      .map((p) => ({
        file: path.join(memoryDir, `${p.page}.md`),
        mark: (content: string) => markPageSuperseded(content, newId, retracted)
      }))
  ]
  for (const target of targets) {
    const done = await withPageFileLock(target.file, async () => {
      // Marking a page rewrites it: a byte order mark it was saved with stays.
      const saved = (await readAsSaved(target.file)) ?? ''
      const bom = saved.startsWith('\uFEFF') ? '\uFEFF' : ''
      const marked = target.mark(saved.slice(bom.length))
      if (marked === null) return null
      // The new page first: a crash between the two leaves both live, never pointing nowhere.
      const out = await create()
      try {
        await writePageFile(target.file, bom + marked)
      } catch (err) {
        await undo(out).catch(() => {})
        throw err
      }
      return { out }
    })
    if (done) return done.out
  }
  return null
}

/**
 * Mark `oldId` as replaced by the page `newId` when a write got no further than that page: the mark
 * a crash lost. Nothing is written when `oldId` has a live successor already, or is not there.
 */
export async function finishSupersede(
  memoryDir: string,
  oldId: string,
  newId: string
): Promise<void> {
  const pages = await readTypedPages(memoryDir)
  const marked = await createSuperseding(
    memoryDir,
    oldId,
    newId,
    pages,
    async () => true,
    async () => {}
  )
  if (!marked) return
  noteMemoryWrite(memoryDir)
  await indexAfterWrite(memoryDir, Date.now())
}

/**
 * Retract a typed page (memory U3): it stays on disk and leaves search and recall, and what it
 * replaced reads as live again. False when `page` is not a typed page still standing.
 */
export async function retractTypedPage(
  memoryDir: string,
  page: string,
  now: number
): Promise<boolean> {
  const parsed = parseMemoryPage(page)
  if (!parsed.ok || !parsed.value.page.startsWith('pages/')) return false
  const file = path.join(memoryDir, parsed.value.file)
  const done = await withPageFileLock(file, async () => {
    const content = await readMaybe(file)
    const next = content === null ? null : markPageRetracted(content, formatMemoryDate(now))
    if (next === null) return false
    await writePageFile(file, next)
    return true
  })
  if (done) {
    noteMemoryWrite(memoryDir)
    await indexAfterWrite(memoryDir, now)
  }
  return done
}

/**
 * Write a NEW typed page (memory U3). The page id the caller gave names the kind; the file is
 * named after the title, with `-2`, `-3` when taken, so no typed page is ever overwritten.
 * Typed writes are serialized per memory, which keeps both the names and the ids unique.
 */
async function writeTypedPage(input: MemoryEntryInput, kind: TypedPageKind): Promise<AppendResult> {
  const dir = path.join(input.memoryDir, 'pages')
  return withPageFileLock(dir, async (): Promise<AppendResult> => {
    const title = (input.title ?? '').trim()
    const at = formatMemoryDate(input.now)
    const validFrom = input.validFrom ?? at

    const pages = await readTypedPages(input.memoryDir)
    const decisions = await readMaybe(path.join(input.memoryDir, 'decisions.md'))
    const ids = new Set(parseEntries(decisions ?? '').map((e) => e.meta.id))
    for (const p of pages) {
      const id = parseTypedPage(p.content)?.fields.id
      if (id) ids.add(id)
    }
    const id = mintEntryId(`${title}\n${input.entry}`, validFrom, ids)

    const watches = (input.watches ?? []).map(normalizeWatch).filter(Boolean)
    const fields: TypedPageFields = {
      id,
      kind,
      title,
      valid_from: validFrom,
      ...(input.expires ? { expires: input.expires } : {}),
      author: input.author,
      evidence: input.evidence ?? [],
      ...(watches.length > 0 ? { watches } : {}),
      ...(input.contradicts ? { contradicts: input.contradicts } : {}),
      ...(input.supersedes ? { supersedes: input.supersedes } : {}),
      ...(input.proposal ? { proposal: input.proposal } : {}),
      ...(input.taint ? { taint: input.taint } : {})
    }
    const provenance: Provenance = { author: input.author, at }
    if (input.branch) provenance.branch = input.branch
    if (input.sessionId) provenance.sessionId = input.sessionId
    if (input.mission) provenance.mission = input.mission
    const content = renderTypedPage(
      fields,
      buildMemoryWrite({ existing: '', entry: input.entry, provenance, mode: 'append' })
    )

    await mkdirDataDir(dir)
    const create = async (): Promise<string> => {
      const taken = new Set((await listMd(dir)).map((n) => n.slice(0, -3)))
      let name = pickPageName(kind, title, taken)
      while (!(await createPageFile(path.join(dir, `${name}.md`), content))) {
        taken.add(name)
        name = pickPageName(kind, title, taken)
      }
      return name
    }
    const undo = (made: string): Promise<void> => fs.rm(path.join(dir, `${made}.md`))
    const name = input.supersedes
      ? await createSuperseding(input.memoryDir, input.supersedes, id, pages, create, undo)
      : await create()
    if (name === null) {
      return {
        ok: false,
        error: 'SUPERSEDES_NOT_FOUND',
        detail: `no live entry or typed page "${input.supersedes}" — memory_query shows entry ids (\`> entry: e-…\`) and a typed page's \`id:\`; one that already has a successor, or is retracted, cannot be superseded`
      }
    }
    noteMemoryWrite(input.memoryDir)
    await indexAfterWrite(input.memoryDir, input.now)

    return {
      ok: true,
      page: `pages/${name}`,
      file: `pages/${name}.md`,
      bytes: Buffer.byteLength(content),
      entryId: id
    }
  })
}

/**
 * The handoff's own write of `hot.md`: the same page lock and index regeneration as
 * {@link appendMemoryEntry}, without its per-entry caps. `build` sees the page on disk (null
 * when there is none) inside the lock, so a note written meanwhile is not lost, and returns the
 * new page, or null to leave it. Returns what was written.
 */
export async function writeHandoffPage(input: {
  memoryDir: string
  now: number
  backlink?: { sourcePath: string }
  build: (existing: string | null) => string | null
}): Promise<string | null> {
  const file = path.join(input.memoryDir, 'hot.md')
  // Read before the scaffold, so a fresh memory is derived over no page rather than its seed.
  await mkdirDataDir(path.join(input.memoryDir, 'sessions'))
  return withPageFileLock(file, async () => {
    // A page rewritten with CRLF endings (an editor, a synced root) is still the same page, and
    // `readMaybe` has already dropped a byte order mark.
    const existing = await readMaybe(file)
    const content = input.build(existing === null ? null : existing.replace(/\r\n/g, '\n'))
    if (content === null) return null
    await writePageFile(file, content, { newMode: 0o644 })
    noteMemoryWrite(input.memoryDir)
    await ensureScaffold(input.memoryDir, input.now, input.backlink).catch(warnIndex)
    return content
  })
}

// ---- The pages of a memory --------------------------------------------------

/**
 * Every page id of a memory, in the order a query reads them: the root pages, the typed pages
 * (before the episodic folders, so the match cap never drops them for digests), then each folder;
 * file-name order in each.
 */
async function listPagesInReadOrder(memoryDir: string): Promise<string[]> {
  const ids = (dir: string, names: string[]): string[] =>
    names.map((n) => `${dir}${n.replace(/\.md$/, '')}`)
  const out = ids('', await listMd(memoryDir))
  out.push(...ids('pages/', await listTypedPages(memoryDir)))
  for (const dir of ['roadmap', 'sessions', 'archive', 'learning']) {
    out.push(...ids(`${dir}/`, await listMd(path.join(memoryDir, dir))))
  }
  return out
}

/** Every page of a memory, sorted by page id. Another directory of pages is added here. */
export async function listMemoryPages(memoryDir: string): Promise<string[]> {
  return (await listPagesInReadOrder(memoryDir)).sort()
}

/**
 * The pages the graph is drawn from, and so the only ones a node can name: every page of a memory
 * but the catalog and the backlink. The read exception of central storage admits the same list.
 */
export async function listGraphPages(memoryDir: string): Promise<string[]> {
  return (await listMemoryPages(memoryDir)).filter(isGraphPage)
}

// ---- Link index (memory U4) -------------------------------------------------

/** The derived `.index/links.json` and how this call got it. */
export interface LinkIndexRefresh {
  index: LinkIndex
  /** Nothing stored was used: the file was missing or unusable, or a rebuild was asked for. */
  rebuilt: boolean
  /** Pages parsed by this call. */
  parsed: number
}

/** Pages looked at together; the event loop turns between one lot and the next. */
const LINK_READ_BATCH = 32

const linkIndexLocks = new Map<string, Promise<unknown>>()

/** Where one link index is built from, and how its files are made. */
interface IndexSource {
  root: string
  ids: () => Promise<string[]>
  /** The file of a page id. */
  fileOf: (page: string) => string
  /**
   * The global pages a link may name. Undefined keeps the ones the stored index already names, so a
   * write that knows nothing of the global layer does not drop its edges.
   */
  globalPages?: readonly string[]
  fileMode: number
  /** Unset: what the process gives a new folder. */
  dirMode?: number
}

const repoSource = (memoryDir: string, globalPages?: readonly string[]): IndexSource => ({
  root: memoryDir,
  ids: () => listGraphPages(memoryDir),
  fileOf: (page) => path.join(memoryDir, `${page}.md`),
  globalPages,
  fileMode: 0o644
})

/** The global pages an index links to. */
const globalTargets = (index: LinkIndex | null): string[] => [
  ...new Set(index?.edges.map((e) => e.to).filter((to) => to.startsWith('global/')))
]

/** The global layer's own index, under its root and as closed as everything there. */
function refreshGlobalIndex(
  root: string,
  pages: readonly string[],
  now: number,
  opts: { persist: boolean; full?: boolean }
): Promise<LinkIndexRefresh> {
  return serializeByKey(linkIndexLocks, path.resolve(root), () =>
    updateLinkIndex(globalSource(root, pages), now, opts.full ?? false, opts.persist)
  )
}

const globalSource = (root: string, pages: readonly string[]): IndexSource => ({
  root,
  ids: async () => [...pages],
  fileOf: (page) => path.join(root, `${page.slice('global/'.length)}.md`),
  globalPages: pages,
  fileMode: 0o600,
  dirMode: 0o700
})

/**
 * Bring the link index up to the files: parse the pages that are new or whose time or size changed,
 * drop the ones gone, resolve every link again. Writes only when the result differs from the file.
 */
export function refreshLinkIndex(
  memoryDir: string,
  now: number,
  opts: { persist?: boolean; globalPages?: readonly string[] } = {}
): Promise<LinkIndexRefresh> {
  return serializeByKey(linkIndexLocks, path.resolve(memoryDir), () =>
    updateLinkIndex(repoSource(memoryDir, opts.globalPages), now, false, opts.persist ?? true)
  )
}

/** Parse every page again and write the index. */
export function rebuildLinkIndex(
  memoryDir: string,
  now: number,
  opts: { globalPages?: readonly string[] } = {}
): Promise<LinkIndexRefresh> {
  return serializeByKey(linkIndexLocks, path.resolve(memoryDir), () =>
    updateLinkIndex(repoSource(memoryDir, opts.globalPages), now, true)
  )
}

async function updateLinkIndex(
  from: IndexSource,
  now: number,
  full: boolean,
  persist = true,
  /** The pages already read and parsed: none is looked at here. */
  known?: ReadonlyMap<string, PageEntry>,
  /** Told when the stored file is left holding exactly this index. */
  onStored?: () => void
): Promise<LinkIndexRefresh> {
  const dir = path.join(from.root, '.index')
  const file = path.join(dir, 'links.json')
  // A link where the directory should be could point anywhere: nothing is read or written there.
  const there = await fs.lstat(dir).catch(() => null)
  const text =
    full || !there?.isDirectory() ? null : await fs.readFile(file, 'utf8').catch(() => null)
  const stored = text === null ? null : parseLinkIndex(text)

  const ids = known ? [] : await from.ids()
  const globals = from.globalPages ?? globalTargets(stored)
  const entries = new Map<string, PageEntry>(known)
  let parsed = 0
  for (let i = 0; i < ids.length; i += LINK_READ_BATCH) {
    await Promise.all(
      ids.slice(i, i + LINK_READ_BATCH).map(async (page) => {
        try {
          const source = from.fileOf(page)
          // `lstat`: a link is not a page of the graph, and what it points to is never read.
          const stat = await fs.lstat(source)
          if (!stat.isFile()) return
          const last = stored && Object.hasOwn(stored.pages, page) ? stored.pages[page] : null
          if (last && last.mtimeMs === stat.mtimeMs && last.size === stat.size) {
            entries.set(page, last)
            return
          }
          const content = await fs.readFile(source, 'utf8')
          const { mtimeMs, size } = stat
          entries.set(page, parsePage({ page, content, mtimeMs, size }))
          parsed++
        } catch {
          // Gone between the listing and the read, or unreadable: left out of this pass.
        }
      })
    )
  }

  const builtAt = new Date(now).toISOString()
  const rebuilt = stored === null
  if (entries.size === 0) {
    if (persist && there?.isDirectory()) await fs.rm(file, { force: true }).catch(warnLinkIndex)
    return { index: assembleIndex(entries, builtAt), rebuilt, parsed }
  }
  const index = assembleIndex(entries, stored?.builtAt ?? builtAt, globals)
  if (stored && renderLinkIndex(index) === text) {
    if (persist) await ignoreItself(dir, from.fileMode).catch(warnLinkIndex)
    onStored?.()
    return { index, rebuilt, parsed }
  }
  index.builtAt = builtAt
  if (persist) await writeLinkIndex(dir, file, renderLinkIndex(index), from).catch(warnLinkIndex)
  return { index, rebuilt, parsed }
}

/** The directory ignores itself in any repository. An empty file is a write cut short. */
async function ignoreItself(dir: string, mode: number): Promise<void> {
  const file = path.join(dir, '.gitignore')
  if (!(await readMaybe(file))) await atomicWriteFile(file, '*\n', mode)
}

/** The index is a cache: losing a write loses nothing, so it is only said. */
function warnLinkIndex(err: unknown): void {
  console.warn('[memory] the link index was not updated:', (err as Error).message)
}

async function writeLinkIndex(
  dir: string,
  file: string,
  text: string,
  modes: Pick<IndexSource, 'fileMode' | 'dirMode'>
): Promise<void> {
  // Not recursive: a memory that is gone is not brought back for its index.
  await fs.mkdir(dir, { mode: modes.dirMode }).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'EEXIST') throw err
  })
  if (!(await fs.lstat(dir)).isDirectory()) throw new Error('.index is not a directory')
  // Written before the file it hides.
  await ignoreItself(dir, modes.fileMode)
  await atomicWriteFile(file, text, modes.fileMode)
}

/**
 * The link index of pages kept in memory: built again only when a page changed, and the file looked
 * at again only when somebody else wrote it.
 */
function keptLinkIndex(from: IndexSource, kept: KeptPages, persist: boolean): Promise<LinkIndex> {
  return serializeByKey(linkIndexLocks, path.resolve(from.root), async () => {
    const dir = path.join(from.root, '.index')
    const seen = await fs.lstat(path.join(dir, 'links.json')).then(
      (s) => `${s.ino} ${s.size} ${s.mtimeMs} ${s.ctimeMs}`,
      () => ''
    )
    const held = kept.memo.links
    const globals = from.globalPages?.join('\n')
    const unchanged =
      held &&
      held.version === kept.version &&
      held.globals === globals &&
      // A caller that writes nothing needs the file only for the global pages it names.
      (held.seen === seen || (!persist && globals !== undefined))
    if (unchanged) {
      if (persist && (await fs.lstat(dir).catch(() => null))?.isDirectory()) {
        await ignoreItself(dir, from.fileMode).catch(warnLinkIndex)
      }
      if (held.index) return held.index
    }
    const graph = kept.pages.filter((p) => p.regular && isGraphPage(p.page))
    const known = new Map(graph.map((p) => [p.page, p.entry]))
    // Not kept for lack of room, and nothing changed: built again, the file left alone.
    if (unchanged) return assembleIndex(known, held.builtAt, held.named)
    const memo: KeptLinks = { version: kept.version, globals, named: [], builtAt: '' }
    const onStored = (): void => void (memo.seen = seen)
    const { index } = await updateLinkIndex(from, Date.now(), false, persist, known, onStored)
    const named = from.globalPages ?? globalTargets(index)
    keepLinkIndex(kept, Object.assign(memo, { named, builtAt: index.builtAt, index }))
    return index
  })
}

// ---- The graph read (memory U4) ---------------------------------------------

/** One page of the graph. `file` is relative to the memory dir. */
export interface MemoryGraphNode {
  id: string
  kind: string
  title: string
  /** Links with this page at one end, counted as unique `{ from, to }` pairs. */
  degree: number
  scope: PageScope
  /** Relative to the memory dir; a global page's is absolute. */
  file: string
}

/** What `read` gives of the global layer, or `none`: one that cannot be read fails no read. */
async function ofGlobal<T>(none: T, read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (err) {
    console.warn('[memory] the global memory was not read:', (err as Error).message)
    return none
  }
}

const globalPagesOf = (root: string | undefined): Promise<GlobalPage[]> =>
  root ? ofGlobal<GlobalPage[]>([], () => readGlobalPages(root)) : Promise.resolve([])

/** Two indexes as one graph: their page ids never meet. */
const joinIndexes = (repo: LinkIndex, global: LinkIndex): LinkIndex => ({
  ...repo,
  pages: { ...repo.pages, ...global.pages },
  edges: [...repo.edges, ...global.edges],
  unresolved: [...repo.unresolved, ...global.unresolved]
})

export interface MemoryGraph {
  memoryDir: string
  nodes: MemoryGraphNode[]
  edges: { from: string; to: string }[]
  /** Pages that qualified, kept or not. */
  totalNodes: number
  truncated: boolean
  unresolved: number
}

export const MEMORY_GRAPH_CAP = 300

/** Pages drawn with or without a link. */
const ALWAYS_IN_GRAPH = new Set(['decisions', 'hot'])

/** The folder of a page id, `''` for the memory folder itself. */
const folderOf = (id: string): string => id.slice(0, Math.max(0, id.indexOf('/')))

/**
 * The folders of pages a central memory holds through a link. The read exception follows no link
 * under the central root, so a click on their pages would be refused. In a project it opens.
 */
async function linkedFolders(memoryDir: string, ids: string[]): Promise<Set<string>> {
  if (!isCentralMemoryFolderName(path.basename(memoryDir))) return new Set()
  const linked = await Promise.all(
    [...new Set(['', ...ids.map(folderOf)])].map(async (folder) =>
      (await lstatMaybe(path.join(memoryDir, folder)))?.isSymbolicLink() ? folder : null
    )
  )
  return new Set(linked.filter((folder) => folder !== null))
}

/**
 * The pages that link to each other: every page with a link, plus `hot` and `decisions`, at most
 * {@link MEMORY_GRAPH_CAP} of them, the most linked first and then by id. Only pages a click opens.
 */
export async function readMemoryGraph(
  memoryDir: string,
  opts: { now: number; rebuild?: boolean; globalRoot?: string }
): Promise<MemoryGraph> {
  const refresh = opts.rebuild ? rebuildLinkIndex : refreshLinkIndex
  const globals = (await globalPagesOf(opts.globalRoot)).map((p) => p.page)
  const known = opts.globalRoot ? { globalPages: globals } : {}
  const repo = (await refresh(memoryDir, opts.now, known)).index
  const index =
    opts.globalRoot && globals.length > 0
      ? joinIndexes(
          repo,
          (
            await refreshGlobalIndex(opts.globalRoot, globals, opts.now, {
              persist: true,
              full: opts.rebuild
            })
          ).index
        )
      : repo

  const linked = await linkedFolders(memoryDir, Object.keys(repo.pages))
  // A linked memory folder holds every page. The global layer is not in it.
  const drawn = (id: string): boolean =>
    id.startsWith('global/') || (!linked.has('') && !linked.has(folderOf(id)))

  const pairs = new Map<string, { from: string; to: string }>()
  for (const { from, to } of index.edges) {
    if (from !== to && drawn(from) && drawn(to)) pairs.set(`${from}\n${to}`, { from, to })
  }
  const degree = new Map<string, number>()
  for (const { from, to } of pairs.values()) {
    degree.set(from, (degree.get(from) ?? 0) + 1)
    degree.set(to, (degree.get(to) ?? 0) + 1)
  }

  const qualified = Object.keys(index.pages)
    .filter((id) => drawn(id) && (degree.has(id) || ALWAYS_IN_GRAPH.has(id)))
    .map((id) => ({ id, degree: degree.get(id) ?? 0 }))
    .sort((a, b) => b.degree - a.degree || (a.id < b.id ? -1 : 1))
  const nodes = qualified.slice(0, MEMORY_GRAPH_CAP).map(({ id, degree }): MemoryGraphNode => {
    const { kind, title } = index.pages[id]
    const global = id.startsWith('global/') && opts.globalRoot
    return {
      id,
      kind,
      title,
      degree,
      scope: global ? 'global' : 'repo',
      file: global ? path.join(global, `${id.slice('global/'.length)}.md`) : `${id}.md`
    }
  })
  const kept = new Set(nodes.map((n) => n.id))

  return {
    memoryDir,
    nodes,
    edges: [...pairs.values()].filter((e) => kept.has(e.from) && kept.has(e.to)),
    totalNodes: qualified.length,
    truncated: qualified.length > nodes.length,
    unresolved: index.unresolved.length
  }
}

// ---- Query ------------------------------------------------------------------

/** Read every page of the memory, or only those named, into {@link MemoryFile}s for grep. */
async function readAllMemoryFiles(
  memoryDir: string,
  only?: ReadonlySet<string>
): Promise<MemoryFile[]> {
  const out: MemoryFile[] = []
  for (const page of await listPagesInReadOrder(memoryDir)) {
    if (only && !only.has(page)) continue
    const content = await readMaybe(path.join(memoryDir, `${page}.md`))
    if (content !== null) out.push({ page, content })
  }
  return out
}

/** Give the event loop a turn. */
/** How long a search waits for the link index before it answers without links. */
const INDEX_BUDGET_MS = 2_000

/**
 * The prompts, or `unavailable` when they fail or take longer than the link index may: a switch,
 * `git` or `stat` that hangs never holds a search.
 */
async function promptsInTime(ask: MemoryQueryOptions['prompts']): Promise<PromptAnswer> {
  if (!ask) return {}
  const unavailable: PromptAnswer = { promptIndex: 'unavailable' }
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<PromptAnswer>((resolve) => {
    timer = setTimeout(() => resolve(unavailable), INDEX_BUDGET_MS)
    timer.unref()
  })
  const answer = Promise.resolve()
    .then(ask)
    .catch(() => unavailable)
  try {
    return await Promise.race([answer, late])
  } finally {
    clearTimeout(timer)
  }
}

type QueryMatch = RankedMatch & Pick<AnnotatedMatch, 'supersededBy'>

/** The answer `memory_query` gives, without its `ok` and `query`. */
export interface MemoryQueryAnswer extends PromptAnswer {
  /** `unavailable`: the index could not be built in time, so no page was added by a link. */
  graph: 'on' | 'off' | 'unavailable'
  pages: RankedPage[]
  matches: QueryMatch[]
  truncated: boolean
}

export interface MemoryQueryOptions {
  /** Add the pages one link away. Default true. */
  graph?: boolean
  /** The most pages returned (default 10). */
  limit?: number
  /** Further phrasings of the query (search spec S-4), at most five: each is ranked as it is. */
  also?: readonly string[]
  /** Store the refreshed index. False for a caller that may write nothing. Default true. */
  persist?: boolean
  indexBudgetMs?: number
  /** The prompts of past sessions that answer the query, added beside the pages. */
  prompts?: () => Promise<PromptAnswer>
  /** Which memories are searched. Default `all`. */
  scope?: 'repo' | 'global' | 'all'
  /** The global memory; without it only the repository is searched. */
  globalRoot?: string
  /** The pages of the repository that are searched; a link to any other is not followed. */
  only?: ReadonlySet<string>
  /** The folder that asks, so that its memory is dropped once it is blocked. */
  folder?: string
  /** Whether a folder is blocked for agents. */
  denied?: (folder: string) => boolean
}

/** The refreshed index, or null when it failed or took too long: a search never fails on it. */
async function indexForQuery(
  building: Promise<LinkIndex>,
  budgetMs: number
): Promise<LinkIndex | null> {
  let timer: NodeJS.Timeout | undefined
  // A refresh still running after the budget goes on, and serves the next search.
  const refresh = building.catch((err) => {
    warnLinkIndex(err)
    return null
  })
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), budgetMs)
  })
  try {
    return await Promise.race([refresh, late])
  } finally {
    clearTimeout(timer)
  }
}

/** A repository's pages, in the order a query reads them. */
async function repoPageFiles(memoryDir: string): Promise<PageFile[]> {
  return (await listPagesInReadOrder(memoryDir)).map((page) => {
    const file = path.join(memoryDir, `${page}.md`)
    return { page, file, read: () => readMaybe(file) }
  })
}

/** The global pages under `root`, kept; none when the global memory cannot be read. */
async function keptGlobalPages(root: string | undefined, asker?: string): Promise<KeptPages> {
  const none: KeptPages = { pages: [], version: 0, memo: {} }
  if (!root) return none
  return ofGlobal(none, async () => {
    const files = (await globalPageFiles(root)).map(({ page, file, read, unseen }) => ({
      page,
      file,
      unseen,
      read: async () => {
        const found = await read()
        return found && found.content
      }
    }))
    return keptPages(root, files, asker)
  })
}

/** The day each kept page's digest is of, read once for as long as the page is kept. */
const digestDays = new WeakMap<CachedPage, string | undefined>()

/**
 * S-11: whether a page is cold on `today`, a typed page by the entry it is and a digest by its
 * day. Asked at each query, so a page grows cold without being read again.
 */
function coldOn(
  today: string,
  pageOf: (page: string) => CachedPage | undefined,
  sole: (page: string) => ParsedEntry | undefined
): (page: string) => boolean {
  const before = coldBefore(today)
  return (page) => {
    if (page.startsWith('pages/')) {
      const entry = sole(page)
      return !!entry && isExpired(entry.meta, today)
    }
    const found = pageOf(page)
    if (!found) return false
    if (!digestDays.has(found)) {
      const { kept, content } = found
      digestDays.set(found, digestDay(page, kept?.data.subarray(0, kept.textEnd) ?? content!))
    }
    const day = digestDays.get(found)
    return day !== undefined && day < before
  }
}

export async function queryMemory(
  memoryDir: string,
  query: string,
  opts: MemoryQueryOptions = {}
): Promise<MemoryQueryAnswer> {
  const graph = opts.graph ?? true
  const phrasings = readAlso(query, opts.also)
  if (!phrasings.ok) throw new Error(phrasings.detail)
  // Alongside the pages, never able to fail them, and on a clock that starts now.
  const asked = promptsInTime(opts.prompts)
  const scope = opts.scope ?? 'all'
  const persist = opts.persist ?? true
  const budget = opts.indexBudgetMs ?? INDEX_BUDGET_MS
  dropStaleRoots([memoryDir, opts.globalRoot], opts.denied)
  // The pages as they are now: the answer is made of these, whoever writes meanwhile.
  const global = await keptGlobalPages(opts.globalRoot, opts.folder)
  const globalIds = global.pages.map((p) => p.page)
  const known = opts.globalRoot ? { globalPages: globalIds } : {}
  const repo =
    scope === 'global'
      ? null
      : await keptPages(memoryDir, await repoPageFiles(memoryDir), opts.folder)
  const [repoIndex, globalIndex] = await Promise.all([
    repo
      ? indexForQuery(
          keptLinkIndex(repoSource(memoryDir, known.globalPages), repo, persist),
          budget
        )
      : null,
    scope === 'repo' || !opts.globalRoot || globalIds.length === 0
      ? null
      : indexForQuery(
          keptLinkIndex(globalSource(opts.globalRoot, globalIds), global, persist),
          budget
        )
  ])
  const index =
    repoIndex && globalIndex ? joinIndexes(repoIndex, globalIndex) : (repoIndex ?? globalIndex)
  // With no global page to search, there is nothing to link: an empty index, not a failed one.
  const linkless = scope === 'global' && globalIds.length === 0
  // `only` narrows what is searched, never what is kept: the cache holds the whole memory.
  const own = (repo?.pages ?? []).filter((p) => !opts.only || opts.only.has(p.page))
  const pages = [...own, ...(scope === 'repo' ? [] : global.pages)]

  // One pass over the pages of this one read: each page is read by the query and then by each
  // phrasing, which share what they look up on it.
  const searched = new Map<string, CachedPage>()
  // The entries of the pages that can hold one.
  const entries = new Map<string, ParsedEntry[]>()
  const searchFor = (text: string): WordSearch =>
    wordSearch(text, undefined, { longByPassage: true, forms: true })
  const main = searchFor(query)
  const searches = [main, ...phrasings.also.map(searchFor)]
  // What the searches of one page looked up, emptied for the next; none when one search reads it.
  const seen: Looked | undefined = searches.length > 1 ? new Map() : undefined
  let reads = 0
  for (const page of pages) {
    if (page.entries) {
      entries.set(page.page, page.entries)
      // A retracted page is out of search (it can still be read by name); the chain is still
      // resolved over every entry.
      if (page.entries.some((e) => e.retracted)) continue
    }
    searched.set(page.page, page)
    seen?.clear()
    for (const search of searches) {
      // Between two searches too: what stops the process is the reads in a row.
      if (reads && reads % PAGES_PER_PAUSE === 0) await turn()
      reads++
      if (page.kept) search.readKept(page.page, page.kept, page.entry, seen)
      else search.read({ page: page.page, content: page.content! })
    }
  }

  // A page that is one decision can have ended: replaced, or past the last day it holds.
  const today = localDate(Date.now())
  const retracted = new Set<string>()
  const pageOfEntry = new Map<string, string>()
  for (const [page, of] of entries) {
    for (const each of of) {
      pageOfEntry.set(each.meta.id, page)
      if (each.retracted) retracted.add(each.meta.id)
    }
  }
  const sole = (page: string): ParsedEntry | undefined => {
    const of = entries.get(page)
    return of?.length === 1 ? of[0] : undefined
  }
  const ended = (page: string): boolean => {
    const entry = sole(page)
    return !!entry && !isLive(entry, retracted, today)
  }
  const successorOf = (page: string): string | undefined => {
    const entry = sole(page)
    if (!entry || isStanding(entry, retracted)) return undefined
    const successor = pageOfEntry.get(entry.meta.supersededBy!)
    return successor === page ? undefined : successor
  }

  const entryOf = (page: string): PageEntry => searched.get(page)!.entry
  const cold = coldOn(today, (page) => searched.get(page), sole)
  const rankInput = async (search: WordSearch, limit?: number): Promise<RankInput> => {
    const hits: PageHits[] = (await search.found(entryOf, turn)).map((found) => {
      const { kind, title } = entryOf(found.page)
      // The hit is the target, so no page is quoted here: a spread of it would quote every one.
      return Object.assign(found, { kind, title })
    })
    return {
      hits,
      index,
      // Only a page a link added is shown from its content.
      contentOf: (page) => {
        const found = searched.get(page)
        return found?.kept ? pageText(found.kept) : found?.content
      },
      searched: (page) => searched.has(page),
      graph,
      limit,
      missingOf: search.missingOf,
      // An exact title or path is the query's to claim, not a phrasing's.
      query: search === main ? query : undefined,
      ended,
      successorOf,
      // With `also` the lists know no age: the merge orders the chosen pages by it (S-11).
      cold: phrasings.also.length ? undefined : cold
    }
  }

  let ranked: RankedAnswer
  if (!phrasings.also.length) ranked = rankMemoryQuery(await rankInput(main, opts.limit))
  else {
    // Each list goes as deep as an answer can, whatever the answer's own limit.
    const lists: RankedList[] = []
    for (const search of searches) {
      await turn()
      // The merge takes the successor step, once: a list's ranks are those without it.
      const input = await rankInput(search, QUERY_LIMIT_MAX)
      lists.push(rankList({ ...input, successorOf: undefined }))
    }
    const limit = opts.limit ?? QUERY_LIMIT_DEFAULT
    ranked = mergeRanked(lists, limit, main.missingOf, successorOf, cold)
  }
  return {
    graph: !graph ? 'off' : index || linkless ? 'on' : 'unavailable',
    pages: ranked.pages,
    // Campaign ch.6: a hit inside a superseded decision names the entry that replaced it. The
    // annotation keeps every other field of a match.
    matches: annotateSuperseded(
      [...entries.keys()].map((page) => ({ page, content: '' })),
      ranked.matches,
      (file) => entries.get(file.page)!
    ) as QueryMatch[],
    truncated: ranked.truncated,
    ...(await asked)
  }
}

/**
 * Campaign ch.6 (AC-6.3): the live memory entries whose `watches` overlap what a new mission or
 * campaign is about. Reads the same files `memory_query` greps; an absent memory dir recalls nothing.
 * `now` decides what has expired.
 */
export async function recallForScope(
  memoryDir: string,
  query: RecallQuery,
  now: number = Date.now()
): Promise<RecallHit[]> {
  if (query.paths.length === 0 && query.topics.length === 0) return []
  return recallEntries(await readAllMemoryFiles(memoryDir), query, undefined, localDate(now))
}

// ---- Assisted migration (T89) ----------------------------------------------

/** Machine-readable outcome of a single-repo memory move (the renderer localizes). */
export type MigrationCode =
  'moved' | 'nothing-to-move' | 'same-location' | 'target-exists' | 'failed'

/** Report of one repo's memory migration — fs move + verify (T89 guardrail). */
export interface MemoryMigrationReport {
  ok: boolean
  code: MigrationCode
  /** Absolute source memory dir. */
  from: string
  /** Absolute destination memory dir. */
  to: string
  /** Relative file paths moved (only when `code === 'moved'`). */
  movedFiles: string[]
  /** Human-readable extra context (errors, verify failures). */
  detail?: string
}

/** Relative paths of every file under `dir` (recursive); `[]` when absent. */
async function listAllFilesRel(dir: string, base: string = dir): Promise<string[]> {
  let entries: Dirent[]
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  const out: string[] = []
  for (const e of entries) {
    const abs = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...(await listAllFilesRel(abs, base)))
    else out.push(path.relative(base, abs))
  }
  return out
}

/** Harnu's own derived files: they move with a memory and are not what it holds. */
const isDerived = (rel: string): boolean => rel.startsWith(`.index${path.sep}`)

/** Whether `dir`, holding `entries`, holds its index directory and nothing else. */
async function onlyIndex(dir: string, entries: string[]): Promise<boolean> {
  if (entries.length !== 1 || entries[0] !== '.index') return false
  return (await fs.lstat(path.join(dir, '.index'))).isDirectory()
}

/** Names directly under `dir` (non-recursive); `[]` when absent. */
async function dirEntries(dir: string): Promise<string[]> {
  try {
    return await fs.readdir(dir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
}

/**
 * Move a repo's memory dir from `fromDir` to `toDir` (T89 assisted migration):
 * refuse to clobber a non-empty destination, prefer an atomic `rename`, fall back
 * to copy+remove across filesystems (Drive/external disk are commonly a different
 * device), then VERIFY every source file landed. Never silently orphans — every
 * outcome is reported with a machine code.
 */
export async function moveMemoryDir(
  fromDir: string,
  toDir: string
): Promise<MemoryMigrationReport> {
  const base: MemoryMigrationReport = {
    ok: false,
    code: 'failed',
    from: fromDir,
    to: toDir,
    movedFiles: []
  }
  if (path.resolve(fromDir) === path.resolve(toDir)) {
    return { ...base, ok: true, code: 'same-location' }
  }

  const srcFiles = (await listAllFilesRel(fromDir)).filter((f) => !isDerived(f))
  if (srcFiles.length === 0) return { ...base, ok: true, code: 'nothing-to-move' }

  const destEntries = await dirEntries(toDir)
  if (destEntries.length > 0 && !(await onlyIndex(toDir, destEntries))) {
    return { ...base, code: 'target-exists', detail: 'destination already holds memory' }
  }

  try {
    await mkdirDataDir(path.dirname(toDir))
    // Remove an empty stub destination so `rename` doesn't collide on it.
    await fs.rm(toDir, { recursive: true, force: true })
    try {
      await fs.rename(fromDir, toDir)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EXDEV') {
        // Cross-device: copy then remove the source.
        await fs.cp(fromDir, toDir, { recursive: true })
        await fs.rm(fromDir, { recursive: true, force: true })
      } else {
        throw err
      }
    }
    // Verify: every source file exists at the destination.
    const destFiles = new Set(await listAllFilesRel(toDir))
    const missing = srcFiles.filter((f) => !destFiles.has(f))
    if (missing.length > 0) {
      return { ...base, code: 'failed', detail: `verify failed: ${missing.length} file(s) missing` }
    }
    noteMemoryWrite(toDir)
    return { ok: true, code: 'moved', from: fromDir, to: toDir, movedFiles: srcFiles }
  } catch (err) {
    return { ...base, code: 'failed', detail: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Migrate ONE repo's memory between two configs (T89). Probes git once to resolve
 * both the source and destination memory dirs (so a worktree collapses to its
 * checkout), then delegates to {@link moveMemoryDir}. Used when a per-project
 * override changes, and per-repo inside the global batch.
 */
export async function migrateMemory(input: {
  folder: string
  from: MemoryLocationConfig
  to: MemoryLocationConfig
}): Promise<MemoryMigrationReport> {
  const meta = await probeGitMeta(input.folder)
  const fromDir = resolveMemoryDir(input.folder, meta.repoId, input.from)
  const toDir = resolveMemoryDir(input.folder, meta.repoId, input.to)
  // Neither end of a move goes through a link that is not followed.
  for (const dir of [fromDir, toDir]) {
    const closed = await memoryNotFollowed(dir)
    if (closed) {
      const detail = memoryClosedMessage(closed)
      return { ok: false, code: 'failed', from: fromDir, to: toDir, movedFiles: [], detail }
    }
  }
  return moveMemoryDir(fromDir, toDir)
}
