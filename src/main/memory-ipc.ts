import { BrowserWindow, ipcMain } from 'electron'
import path from 'node:path'
import { basename, resolve } from 'node:path'
import { isPathAllowed } from './settings'
import {
  getUserProjectHandoffInjection,
  getUserProjectMemoryApproval,
  readUserProjects,
  setUserProjectHandoffInjection,
  setUserProjectMemoryApproval
} from './user-projects'
import { scanFolders } from './claude-reader'
import { lastInjection, type InjectionRecord } from './handoff-injection'
import { dismissMemoryFlag, memoryCheckList, type CheckList, type CheckRow } from './memory-checks'
import { onMemoryNote } from './mcp/memory-write-note'
import { claimMemoryAnnouncement } from './memory-announce'
import {
  eraseRefusedPrompts,
  forgetKeptPrompts,
  keptPromptSessions,
  promptEraseOwed
} from './mcp/prompt-index'
import { forgetCopies } from './memory-forget-copies'
import { folderExists } from './memory-digest'
import {
  captureByDefault,
  SessionDigestsUnreadable,
  sessionDigestSetting,
  setCaptureByDefault,
  setSessionDigests
} from './session-digests'
import {
  readMemoryForFolder,
  readMemoryGraph,
  digestPagesOf,
  readMemoryPage,
  resolveMemoryLocation,
  type MemoryGraph,
  type MemoryPaneData
} from './mcp/memory-store'
import { MemoryNotFollowedError } from './mcp/memory-folder-link'
import {
  acceptProposal as acceptGlobalProposal,
  globalRoot,
  listGlobal,
  onGlobalChanged,
  rejectProposal as rejectGlobalProposal,
  retireGlobalPage,
  type GlobalRefusal
} from './mcp/memory-global-store'
import { parseGlobalPage } from './mcp/memory-global-core'
import {
  acceptProposal,
  laneCounts,
  listLane,
  onProposalsChanged,
  rejectProposal,
  revertProposal,
  type Accept,
  type ActionResult,
  type Lane
} from './memory-runner/proposals'
import {
  memoryConsolidationView,
  setMemoryConsolidation,
  type ConsolidationView
} from './memory-runner/runtime'

/**
 * Confined project-memory reader for the renderer (T79 S3). The memory UI (the
 * folder-hover cue + the Memory pane, §4.2) hands us a folder path; we resolve it
 * to the repo's shared `.harnu/memory/` (`readMemoryForFolder` — §3.1) and return
 * the hot/decisions/timeline bundle ONLY when the folder is one of Harnu's *known
 * folders* (the pinned folders + the scanned `~/.claude` roots — the SAME policy
 * source the MCP gate uses in `server.ts` and the T74 markdown reader uses in
 * `markdown-read.ts`).
 *
 * This is the renderer's read-only twin of the `memory_read` MCP verb: the verb
 * is gated by the agent allowlist (an agent discloses project content), this is
 * gated by known-folder containment (a compromised renderer can't read an
 * arbitrary `.harnu/memory/` off disk). Reads never scaffold, so a repo with no
 * memory yet returns `{ ok:true, data:{ exists:false, … } }` — an honest empty
 * state, never an error.
 */

/** Machine-readable denial reasons — the renderer maps each to a localized steer. */
export type MemoryDenyCode = 'invalid-path' | 'outside-roots'

export type MemoryReadResult =
  { ok: true; data: MemoryPaneData } | { ok: false; code: MemoryDenyCode }

/**
 * The live known-folder roots: pinned user folders + scanned roots. Same policy
 * source as the MCP gate and the markdown reader, so a folder the operator can
 * see in the sidebar is exactly one the memory UI can read from.
 */
async function knownRoots(): Promise<string[]> {
  const [projectsFile, folders] = await Promise.all([readUserProjects(), scanFolders()])
  return [...projectsFile.projects.map((p) => p.path), ...folders.map((f) => f.path)]
}

/** `rawFolder` as an absolute known folder, or the reason it is refused. */
export async function confine(
  rawFolder: string
): Promise<{ ok: true; folder: string } | { ok: false; code: MemoryDenyCode }> {
  if (typeof rawFolder !== 'string' || rawFolder.length === 0) {
    return { ok: false, code: 'invalid-path' }
  }
  const folder = resolve(rawFolder)
  if (!isPathAllowed(folder, await knownRoots())) return { ok: false, code: 'outside-roots' }
  return { ok: true, folder }
}

/**
 * Resolve + confine `rawFolder`, then read its repo memory. A relative input is
 * resolved with `path.resolve`; the FINAL absolute path is confined against the
 * known roots (a folder is contained by itself — `rel === ''` — so a sidebar
 * root passes).
 */
export async function readMemory(rawFolder: string): Promise<MemoryReadResult> {
  const at = await confine(rawFolder)
  if (!at.ok) return at
  return { ok: true, data: await readMemoryForFolder(at.folder) }
}

export type LastInjectionResult =
  { ok: true; last: InjectionRecord | null } | { ok: false; code: MemoryDenyCode }

export type HandoffInjectionResult =
  { ok: true; enabled: boolean } | { ok: false; code: MemoryDenyCode }

export type SessionDigestsResult =
  | { ok: true; enabled: boolean }
  | { ok: false; code: MemoryDenyCode }
  | { ok: false; code: 'switch-unreadable'; file: string }

export type CaptureDefaultResult =
  /** `erasing`: it is being turned off, and what that refuses is not all erased yet. */
  /** `eraseFailed`: it is off, and an earlier erase left text behind that is still there. */
  | { ok: true; enabled: boolean; erasing?: true; eraseFailed?: true }
  /** `erase-failed`: it is off, and some of what that refuses is still there. */
  | { ok: false; code: 'save-failed' | 'erase-failed' }
  | { ok: false; code: 'switch-unreadable'; file: string }

/** The newest boot injection of this folder's memory (memory U2, F-6). */
export async function readLastInjection(rawFolder: string): Promise<LastInjectionResult> {
  const at = await confine(rawFolder)
  if (!at.ok) return at
  const { memoryDir } = await resolveMemoryLocation(at.folder)
  return { ok: true, last: await lastInjection(memoryDir) }
}

/** Whether a session starting in this folder is given the handoff. */
export async function readHandoffInjection(rawFolder: string): Promise<HandoffInjectionResult> {
  const at = await confine(rawFolder)
  if (!at.ok) return at
  return { ok: true, enabled: await getUserProjectHandoffInjection(at.folder) }
}

export async function writeHandoffInjection(
  rawFolder: string,
  enabled: boolean
): Promise<HandoffInjectionResult> {
  if (typeof enabled !== 'boolean') return { ok: false, code: 'invalid-path' }
  const at = await confine(rawFolder)
  if (!at.ok) return at
  await setUserProjectHandoffInjection(at.folder, enabled)
  return { ok: true, enabled }
}

/** A switch file that cannot be read is an answer the menu and the pane can say, not a throw. */
async function sayingUnreadable<T>(
  answer: () => Promise<T>
): Promise<T | { ok: false; code: 'switch-unreadable'; file: string }> {
  try {
    return await answer()
  } catch (err) {
    if (!(err instanceof SessionDigestsUnreadable)) throw err
    return { ok: false, code: 'switch-unreadable', file: err.file }
  }
}

/** Whether the sessions of this folder leave a digest. */
export async function readSessionDigests(rawFolder: string): Promise<SessionDigestsResult> {
  const at = await confine(rawFolder)
  if (!at.ok) return at
  return sayingUnreadable(async () => ({
    ok: true,
    enabled: (await sessionDigestSetting(at.folder)).enabled
  }))
}

export async function writeSessionDigests(
  rawFolder: string,
  enabled: boolean
): Promise<SessionDigestsResult> {
  if (typeof enabled !== 'boolean') return { ok: false, code: 'invalid-path' }
  const at = await confine(rawFolder)
  if (!at.ok) return at
  return sayingUnreadable(async () => {
    await setSessionDigests(at.folder, enabled)
    return { ok: true, enabled }
  })
}

/** The last change of the default asked for, while it has not ended. */
let changing: Promise<CaptureDefaultResult> | null = null

/**
 * Whether a folder with no value of its own is captured. `untilEnd` waits for a change in the
 * making, whose answer also says when the erase failed.
 */
export async function readCaptureDefault(untilEnd = false): Promise<CaptureDefaultResult> {
  if (untilEnd && changing) return changing
  return sayingUnreadable(async () => {
    const enabled = await captureByDefault()
    if (enabled) return { ok: true, enabled }
    if (changing) return { ok: true, enabled, erasing: true as const }
    return { ok: true, enabled, ...(promptEraseOwed() ? { eraseFailed: true as const } : {}) }
  })
}

async function changeCaptureDefault(enabled: boolean): Promise<CaptureDefaultResult> {
  try {
    await setCaptureByDefault(enabled)
  } catch (err) {
    if (err instanceof SessionDigestsUnreadable) {
      return { ok: false, code: 'switch-unreadable', file: err.file }
    }
    console.warn('[memory] the capture default was not saved', err)
    return { ok: false, code: 'save-failed' }
  }
  if (!enabled) {
    try {
      await eraseRefusedPrompts()
    } catch (err) {
      console.warn('[memory] kept text not erased', (err as Error).message)
      return { ok: false, code: 'erase-failed' }
    }
  }
  return { ok: true, enabled }
}

/** Sets the default; off also erases what is kept of folders that are not on. One at a time. */
export function writeCaptureDefault(enabled: boolean): Promise<CaptureDefaultResult> {
  if (typeof enabled !== 'boolean') return Promise.resolve({ ok: false, code: 'save-failed' })
  const run = (changing ?? Promise.resolve()).then(() => changeCaptureDefault(enabled))
  changing = run
  void run.finally(() => {
    if (changing === run) changing = null
  })
  return run
}

export type ConsolidationSetResult =
  { ok: true; enabled: boolean } | { ok: false; code: MemoryDenyCode }
export type ConsolidationViewResult =
  { ok: true; data: ConsolidationView } | { ok: false; code: MemoryDenyCode }

export type ApprovalSetResult = { ok: true; on: boolean } | { ok: false; code: MemoryDenyCode }
export type ProposalsResult = { ok: true; data: Lane } | { ok: false; code: MemoryDenyCode }
export type ProposalActionResult = ActionResult | { ok: false; code: MemoryDenyCode }
export type MemoryGraphResult =
  { ok: true; data: MemoryGraph } | { ok: false; error: MemoryDenyCode | 'read-failed' }
export type MemoryPageResult = { ok: true; content: string } | { ok: false }
export type MemoryChecksResult =
  | { ok: true; data: CheckList & { dirs: string[] } }
  | { ok: false; code: MemoryDenyCode | 'read-failed' }
export type MemoryChecksDismissResult =
  { ok: true } | { ok: false; code: MemoryDenyCode | 'bad-args' | 'write-failed' }

/** A repository with proposals waiting: one "Needs you" row. */
export interface WaitingRepo {
  folder: string
  alias: string
  count: number
  /** Epoch ms of the oldest one. */
  since: number
}

/** Every pinned repository with a parked proposal, its switch on or off. */
async function waitingRepos(): Promise<WaitingRepo[]> {
  const { projects } = await readUserProjects()
  const seen = new Map<string, WaitingRepo>()
  for (const project of projects) {
    try {
      const { memoryDir, checkout } = await resolveMemoryLocation(project.path)
      if (seen.has(memoryDir)) continue
      const { waiting, since } = await laneCounts(memoryDir)
      const alias = projects.find((p) => p.path === checkout)?.alias ?? basename(checkout)
      seen.set(memoryDir, { folder: checkout, alias, count: waiting, since })
    } catch (err) {
      console.warn('[memory] could not count proposals:', (err as Error).message)
    }
  }
  return [...seen.values()].filter((r) => r.count > 0)
}

/** A typed page or a digest of a repository's memory, and nothing else. */
async function readEvidencePage(memoryDir: string, page: string): Promise<MemoryPageResult> {
  if (typeof page !== 'string' || !/^(pages|sessions)\/[^/\\]+$/.test(page)) return { ok: false }
  // Only a file that is there: a link under a digest's name is not followed.
  if (page.startsWith('sessions/') && (await digestPagesOf(memoryDir, page)).length === 0) {
    return { ok: false }
  }
  const read = await readMemoryPage(memoryDir, page)
  return read.ok ? { ok: true, content: read.content } : { ok: false }
}

/** One lane call: the folder confined, then the repository's memory. */
function onMemory<A extends { folder: string }, T>(
  channel: string,
  work: (memoryDir: string, args: A, checkout: string) => Promise<T>
): void {
  ipcMain.handle(channel, async (_e, args: A) => {
    const at = await confine(args?.folder)
    if (!at.ok) return at
    const { memoryDir, checkout } = await resolveMemoryLocation(at.folder)
    return work(memoryDir, args, checkout)
  })
}

// ---- The checks of the "review" tab (safe store S-10) -------------------------

const ENTRY_ID = /^e-[0-9a-f]{8}$/
const CHECK_KINDS = new Set(['expired', 'code-gone', 'clash'])

/** A flag as a row sent it back, or null when it is not one. */
function asFlag(flag: unknown): CheckRow['flag'] | null {
  const { entryId, kind, detail, other } = (flag ?? {}) as Record<string, unknown>
  const id = (value: unknown): boolean => typeof value === 'string' && ENTRY_ID.test(value)
  if (!id(entryId) || (other !== undefined && !id(other))) return null
  if (typeof kind !== 'string' || !CHECK_KINDS.has(kind)) return null
  if (typeof detail !== 'string' || detail.length > 1000) return null
  return { entryId, kind, detail, other } as CheckRow['flag']
}

function registerCheckHandlers(): void {
  onMemory('memory:checks:list', async (memoryDir, _a, checkout): Promise<MemoryChecksResult> => {
    try {
      const list = await memoryCheckList(memoryDir, checkout)
      // The memories a write to which concerns this pane: its own and the global one.
      const dirs = [memoryDir, globalRoot()].map((d) => resolve(d))
      return { ok: true, data: { ...list, dirs } }
    } catch {
      return { ok: false, code: 'read-failed' }
    }
  })
  onMemory<{ folder: string; flag: unknown }, MemoryChecksDismissResult>(
    'memory:checks:dismiss',
    async (memoryDir, a) => {
      const flag = asFlag(a.flag)
      if (!flag) return { ok: false, code: 'bad-args' }
      try {
        await dismissMemoryFlag(memoryDir, flag)
      } catch (err) {
        console.warn('[memory] could not dismiss a flag:', (err as Error).message)
        return { ok: false, code: 'write-failed' }
      }
      return { ok: true }
    }
  )
  // A write of Harnu's to any memory: a pane of that memory asks again.
  onMemoryNote({
    written: (dir) => {
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send('memory:checks:changed', dir)
      }
    }
  })
}

// ---- The global memory (the operator's doors, IPC only) -----------------------

/** A door's refusal: a code, a sentence, and the kinds and fields a privacy refusal matched. */
export interface GlobalDoorError {
  ok: false
  error: string
  detail: string
  kinds?: string[]
  where?: string[]
}
type Listed = Awaited<ReturnType<typeof listGlobal>>
export type GlobalListResult =
  | {
      ok: true
      /** An accepted row also names its file, for the pane that opens it. */
      data: {
        pending: Listed['pending']
        accepted: (Listed['accepted'][number] & { file: string })[]
      }
    }
  | GlobalDoorError
export type GlobalAcceptResult =
  { ok: true; data: { page: string; uncleared?: true } } | GlobalDoorError
export type GlobalRejectResult = { ok: true; data: { id: string; file: string } } | GlobalDoorError
export type GlobalRetireResult =
  { ok: true; data: { page: string; file: string } } | GlobalDoorError

const PROPOSAL_ID = /^p-[0-9a-f]{8}$/

const badArgs = (detail: string): { ok: false; error: 'BAD_ARGS'; detail: string } => ({
  ok: false,
  error: 'BAD_ARGS',
  detail
})

/** A store answer in the envelope the pane reads: its fields under `data`. */
async function door<T extends object>(
  work: () => Promise<({ ok: true } & T) | GlobalRefusal>
): Promise<{ ok: true; data: Omit<T, 'ok'> } | GlobalRefusal> {
  const answer = await work()
  if (!answer.ok) return answer as GlobalRefusal
  const { ok, ...data } = answer as { ok: true } & T
  return { ok, data: data as Omit<T, 'ok'> }
}

/** The Accept and Reject doors take a proposal id; Accept also the version that was on screen. */
function onProposalDoor<T extends object>(
  channel: string,
  work: (
    root: string,
    id: string,
    version: string | undefined
  ) => Promise<({ ok: true } & T) | GlobalRefusal>
): void {
  ipcMain.handle(channel, async (_e, args: { id?: unknown; version?: unknown } | undefined) => {
    const id = args?.id
    if (typeof id !== 'string' || !PROPOSAL_ID.test(id)) return badArgs('not a proposal id')
    const version = typeof args?.version === 'string' ? args.version : undefined
    return door(() => work(globalRoot(), id, version))
  })
}

function registerGlobalMemoryHandlers(): void {
  onGlobalChanged(() => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('memory:global:changed')
    }
  })
  ipcMain.handle('memory:global:list', async () => {
    try {
      const root = globalRoot()
      const { accepted, pending } = await listGlobal(root)
      const fileOf = (page: string): string =>
        `${path.join(root, ...page.slice('global/'.length).split('/'))}.md`
      return {
        ok: true as const,
        data: { pending, accepted: accepted.map((a) => ({ ...a, file: fileOf(a.page) })) }
      }
    } catch (err) {
      return { ok: false as const, error: 'read-failed', detail: (err as Error).message }
    }
  })
  onProposalDoor('memory:global:accept', (root, id, version) =>
    acceptGlobalProposal(root, id, { now: new Date(), version })
  )
  onProposalDoor('memory:global:reject', (root, id) => rejectGlobalProposal(root, id))
  ipcMain.handle('memory:global:retire', async (_e, args: { page?: unknown } | undefined) => {
    const parsed = typeof args?.page === 'string' ? parseGlobalPage(args.page) : null
    if (!parsed?.ok) return badArgs('not a global page id')
    return door(() => retireGlobalPage(globalRoot(), parsed.value.page))
  })
}

export type KeptCountResult =
  { ok: true; count: number | 'forgetting' } | { ok: false; code: MemoryDenyCode }
/** A `null` count: something could not be read, so not all of the text is known to be gone. */
export type KeptForgetResult =
  { ok: true; count: number | null } | { ok: false; code: MemoryDenyCode }

/** The repository of a folder's kept prompts (a worktree's are its checkout's), or the refusal. */
async function keptCheckout(
  rawFolder: string
): Promise<{ ok: true; checkout: string } | { ok: false; code: MemoryDenyCode }> {
  const at = await confine(rawFolder)
  if (!at.ok) return at
  // Kept prompts are not in the memory: a closed one still lets them be counted and forgotten.
  const location = await resolveMemoryLocation(at.folder).catch((err: unknown) => {
    if (err instanceof MemoryNotFollowedError) return err.place
    throw err
  })
  return { ok: true, checkout: location.checkout }
}

/** How long a count waits for a running Forget before it says that it is still forgetting. */
const SLOW_FORGET_MS = 30_000

/** The Forgets that have not ended, each with the repository it turns out to be on. */
const forgets = new Set<{
  at: ReturnType<typeof keptCheckout>
  ended: Promise<unknown>
  overdue: Promise<unknown>
}>()

/**
 * The prompt index and command log, then the other copies under `userData`, each erased whatever
 * happens to the other. A copy that could not be erased is a `null` count: some text may remain.
 */
async function forgetAll(checkout: string): Promise<number | null> {
  const [index, copies] = await Promise.allSettled([
    forgetKeptPrompts(checkout),
    forgetCopies(checkout)
  ])
  if (index.status === 'rejected') throw index.reason
  if (copies.status === 'fulfilled') return index.value
  console.warn('[memory:forget] a copy was not erased', copies.reason)
  return null
}

/** Noted before the first await, so a count asked right after it cannot overtake it. */
function forgetKept(rawFolder: string): Promise<KeptForgetResult> {
  const at = keptCheckout(rawFolder)
  const answer = at.then(async (on): Promise<KeptForgetResult> =>
    on.ok ? { ok: true, count: await forgetAll(on.checkout) } : on
  )
  const ended = answer.catch(() => null)
  let timer: ReturnType<typeof setTimeout>
  const overdue = new Promise((resolve) => (timer = setTimeout(resolve, SLOW_FORGET_MS)))
  const running = { at, ended, overdue }
  forgets.add(running)
  void ended.then(() => {
    clearTimeout(timer)
    forgets.delete(running)
  })
  return answer
}

/**
 * What is left once every Forget asked before this count, on the same repository, has ended: the
 * index answers a count while it erases, and that number would name text that is going away. One
 * that has run for {@link SLOW_FORGET_MS} is answered `forgetting` instead, so that a Forget
 * which never ends holds no count for ever; `untilEnd` asks for the number however long it takes.
 */
async function countKept(rawFolder: string, untilEnd: boolean): Promise<KeptCountResult> {
  const before = [...forgets]
  const on = await keptCheckout(rawFolder)
  if (!on.ok) return on
  for (const forget of before) {
    const other = await forget.at.catch(() => null)
    if (!other?.ok || other.checkout !== on.checkout) continue
    const ends = [forget.ended.then(() => false)]
    if (!untilEnd) ends.push(forget.overdue.then(() => true))
    if (await Promise.race(ends)) return { ok: true, count: 'forgetting' }
  }
  return { ok: true, count: await keptPromptSessions(on.checkout) }
}

export function registerMemoryReadHandlers(): void {
  ipcMain.handle(
    'memory:kept:count',
    (_e, args: { folder: string; untilEnd?: boolean }): Promise<KeptCountResult> =>
      countKept(args?.folder ?? '', args?.untilEnd === true)
  )
  ipcMain.handle('memory:kept:forget', (_e, args: { folder: string }): Promise<KeptForgetResult> =>
    forgetKept(args?.folder ?? '')
  )
  ipcMain.handle('memory:claimAnnouncement', () => claimMemoryAnnouncement())
  ipcMain.handle('memory:folderExists', (_e, folder: string) => folderExists(folder))
  registerGlobalMemoryHandlers()
  registerCheckHandlers()
  ipcMain.handle('memory:captureDefault:get', (_e, args?: { untilEnd?: boolean }) =>
    readCaptureDefault(args?.untilEnd === true)
  )
  ipcMain.handle('memory:captureDefault:set', (_e, args: { enabled: boolean }) =>
    writeCaptureDefault(args?.enabled)
  )
  ipcMain.handle('memory:sessionDigests:get', (_e, args: { folder: string }) =>
    readSessionDigests(args?.folder ?? '')
  )
  ipcMain.handle('memory:sessionDigests:set', (_e, args: { folder: string; enabled: boolean }) =>
    writeSessionDigests(args?.folder ?? '', args?.enabled)
  )
  ipcMain.handle(
    'memory:graph',
    async (_e, args: { folder: string; rebuild?: boolean }): Promise<MemoryGraphResult> => {
      const at = await confine(args?.folder)
      if (!at.ok) return { ok: false, error: at.code }
      try {
        const { memoryDir } = await resolveMemoryLocation(at.folder)
        const rebuild = args.rebuild === true
        const opts = { now: Date.now(), rebuild, globalRoot: globalRoot() }
        return { ok: true, data: await readMemoryGraph(memoryDir, opts) }
      } catch {
        return { ok: false, error: 'read-failed' }
      }
    }
  )
  onProposalsChanged(() => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('memory:proposals:changed')
    }
  })
  onMemory('memory:proposals:list', async (memoryDir) => ({
    ok: true,
    data: await listLane(memoryDir)
  }))
  onMemory<Accept & { folder: string }, ActionResult>('memory:proposals:accept', (memoryDir, a) =>
    acceptProposal(memoryDir, a)
  )
  onMemory<{ folder: string; id: string }, ActionResult>('memory:proposals:reject', (dir, a) =>
    rejectProposal(dir, a.id)
  )
  onMemory<{ folder: string; id: string }, ActionResult>('memory:proposals:revert', (dir, a) =>
    revertProposal(dir, a.id)
  )
  onMemory<{ folder: string; page: string }, MemoryPageResult>('memory:page:read', (dir, a) =>
    readEvidencePage(dir, a.page)
  )
  ipcMain.handle('memory:proposals:waiting', async () => ({
    ok: true,
    data: await waitingRepos()
  }))
  ipcMain.handle(
    'memory:approval:set',
    async (_e, args: { folder: string; on: boolean }): Promise<ApprovalSetResult> => {
      const at = await confine(args?.folder)
      if (!at.ok) return at
      await setUserProjectMemoryApproval(at.folder, args.on === true)
      return { ok: true, on: await getUserProjectMemoryApproval(at.folder) }
    }
  )
  ipcMain.handle(
    'memory:consolidation:set',
    async (_e, args: { folder: string; on: boolean }): Promise<ConsolidationSetResult> => {
      const at = await confine(args?.folder)
      if (!at.ok) return at
      return { ok: true, enabled: await setMemoryConsolidation(at.folder, args.on === true) }
    }
  )
  ipcMain.handle(
    'memory:consolidation:view',
    async (_e, args: { folder: string }): Promise<ConsolidationViewResult> => {
      const at = await confine(args?.folder)
      if (!at.ok) return at
      return { ok: true, data: await memoryConsolidationView(at.folder) }
    }
  )
  ipcMain.handle('memory:read', (_e, args: { folder: string }): Promise<MemoryReadResult> => {
    const folder = args?.folder ?? ''
    return readMemory(folder)
  })
  ipcMain.handle('memory:lastInjection', (_e, args: { folder: string }) =>
    readLastInjection(args?.folder ?? '')
  )
  ipcMain.handle('memory:handoffInjection:get', (_e, args: { folder: string }) =>
    readHandoffInjection(args?.folder ?? '')
  )
  ipcMain.handle('memory:handoffInjection:set', (_e, args: { folder: string; enabled: boolean }) =>
    writeHandoffInjection(args?.folder ?? '', args?.enabled)
  )
}
